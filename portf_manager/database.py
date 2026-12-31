"""
Portfolio Management Database Module

This module provides SQLite database functionality for portfolio management,
including asset tracking, transaction recording, price history, and configuration.
"""

import json
import math
import os
import sqlite3
import threading
import re
import logging
from contextlib import contextmanager
from datetime import date, datetime, timezone
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple
from pathlib import Path

from portf_manager.services.merchant import fold_for_search, normalize_merchant

# Database version for migration tracking
DATABASE_VERSION = 51

# ``prices.source`` of a close the snapshot backfill took from Yahoo's history,
# as opposed to one the daily price update fetched on its day.
BACKFILL_PRICE_SOURCE = "yfinance-backfill"

# Two import paths can round one cash amount differently (a statement's cents
# vs quantity x a rounded price); a stored transaction within this many units
# of the incoming cash amount is the same row. The extra 1e-7 absorbs float
# error so that exactly one cent still matches.
CASH_MATCH_TOLERANCE = 0.0100001


# black
def _add_column_if_missing(conn, table, column, ddl):
    # Query column list
    try:
        cols = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})")}
        if column not in cols:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")
    except sqlite3.OperationalError as e:
        if "no such table" not in str(e).lower():
            raise
        # Table doesn't exist yet (fresh DB creates it with the column included).


def _like_prefix(prefix: str) -> str:
    """Return a LIKE pattern (``ESCAPE '\\'``) matching *prefix* literally."""
    escaped = prefix.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return escaped + "%"


# Legal-form words that brokers add to or drop from a company name
_LEGAL_SUFFIXES = frozenset(
    {
        "nv",
        "sa",
        "plc",
        "ag",
        "se",
        "inc",
        "corp",
        # Some brokers abbreviate "corp" to "cp"
        "cp",
        "corporation",
        "ltd",
        "limited",
        "spa",
        "sab",
        "asa",
        "oyj",
        "ab",
        "kgaa",
        "bv",
        "llc",
        "co",
    }
)


def normalize_asset_name(name: Optional[str]) -> str:
    """Return an asset name reduced for loose matching.

    Lower-cases, drops dots (so "N.V." becomes "nv"), turns other punctuation
    into spaces and removes trailing legal-form words. Share-class words such
    as ACC or DIST are kept: they name different securities.

    Args:
        name: The asset name.

    Returns:
        The normalised name, "" when nothing is left.
    """
    if not name:
        return ""
    text = re.sub(r"[^0-9a-z ]+", " ", str(name).casefold().replace(".", ""))
    words = text.split()
    while len(words) > 1 and words[-1] in _LEGAL_SUFFIXES:
        words.pop()
    return " ".join(words)


# Database paths whose journal mode this process has already set to WAL.
_WAL_SET: set[str] = set()

# Where a copy of the database goes right before a schema migration runs.
# Unset = no copy (tests, worktrees, other installs). Set but unusable = the
# migration is refused, so a live DB is never migrated without its safety copy.
MIGRATION_BACKUP_ENV = "PFM_MIGRATION_BACKUP_DIR"
MIGRATION_BACKUP_KEEP = 10


class DatabaseError(Exception):
    """Custom exception for database-related errors."""


class Database:
    """
    SQLite database manager for portfolio management.

    Provides connection management, schema creation, migrations,
    and CRUD operations for all portfolio-related tables.

    Implements the DatabaseAdapter protocol for use with domain models.
    """

    def __init__(self, db_path: str = "portfolio.db"):
        """
        Initialize database manager.

        Args:
            db_path: Path to SQLite database file
        """
        self.db_path = Path(db_path)
        self.logger = logging.getLogger(__name__)

        # Ensure database directory exists
        self.db_path.parent.mkdir(parents=True, exist_ok=True)

        # Initialize database if it doesn't exist
        self._initialize_database()

    def _initialize_database(self):
        """Initialize database with schema and version tracking."""
        try:
            with self.get_connection() as conn:
                # Create version table first
                self._create_version_table(conn)

                # Check current version
                current_version = self._get_database_version(conn)

                if current_version == 0:
                    # Fresh database - create all tables
                    self._create_all_tables(conn)
                    self._set_database_version(conn, DATABASE_VERSION)
                    self.logger.info(
                        f"Created new database with version {DATABASE_VERSION}"
                    )
                elif current_version < DATABASE_VERSION:
                    # Run migrations, after a safety copy of the file
                    self._pre_migration_backup(current_version)
                    self._run_migrations(conn, current_version)
                    self.logger.info(
                        f"Migrated database from version {current_version} to {DATABASE_VERSION}"
                    )
                elif current_version > DATABASE_VERSION:
                    raise DatabaseError(
                        f"Database version {current_version} is newer than supported version {DATABASE_VERSION}"
                    )

        except Exception as e:
            self.logger.error(f"Failed to initialize database: {e}")
            raise DatabaseError(f"Database initialization failed: {e}")

    def _pre_migration_backup(self, from_version: int) -> Optional[Path]:
        """Copy the database (SQLite backup API) before migrating it.

        Writes ``portfolio.pre-v<from>-to-v<to>-<ts>.db`` into
        $PFM_MIGRATION_BACKUP_DIR and keeps the newest MIGRATION_BACKUP_KEEP.
        Returns the copy's path, or None when the variable is unset. Raises
        DatabaseError when it is set but the copy fails: no migration without it.
        Restore = stop the API, copy the file back over the database, start it.
        """
        target = os.environ.get(MIGRATION_BACKUP_ENV, "").strip()
        if not target:
            return None
        out_dir = Path(target)
        ts = datetime.now().strftime("%Y%m%d-%H%M%S")
        out = out_dir / (
            f"{self.db_path.stem}.pre-v{from_version}-to-v{DATABASE_VERSION}-{ts}.db"
        )
        try:
            if not out_dir.is_dir():
                raise OSError(f"{out_dir} is not a directory")
            src = sqlite3.connect(str(self.db_path))
            try:
                dst = sqlite3.connect(str(out))
                try:
                    src.backup(dst)
                finally:
                    dst.close()
            finally:
                src.close()
        except (OSError, sqlite3.Error) as e:
            out.unlink(missing_ok=True)
            raise DatabaseError(
                f"pre-migration backup to {out_dir} failed ({e}); refusing to "
                f"migrate v{from_version} -> v{DATABASE_VERSION}. Fix the directory "
                f"or unset {MIGRATION_BACKUP_ENV}."
            ) from e
        self.logger.warning(
            "Pre-migration backup v%s -> v%s: %s", from_version, DATABASE_VERSION, out
        )
        old = sorted(
            out_dir.glob(f"{self.db_path.stem}.pre-v*-to-v*-*.db"),
            key=lambda f: f.stat().st_mtime,
        )
        for stale in old[:-MIGRATION_BACKUP_KEEP]:
            try:
                stale.unlink()
            except OSError:
                pass
        return out

    def _open_connection(self) -> sqlite3.Connection:
        """Open and configure a new connection (row factory, pragmas, fold)."""
        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        # Accent- and case-insensitive search helper (see fold_for_search).
        conn.create_function("pfm_fold", 1, fold_for_search, deterministic=True)
        # Enable foreign key constraints
        conn.execute("PRAGMA foreign_keys = ON")
        # WAL lets readers and a writer run concurrently (vs. the default
        # rollback journal, which blocks readers during a write) — needed
        # because the server runs multiple gunicorn workers against one DB.
        # The mode is stored in the database file, so it is set once per
        # path per process: setting it on every connection cost ~1.5 ms
        # each, and one /action-items request opens thousands.
        # busy_timeout makes a connection wait (rather than immediately
        # raising "database is locked") when another holds the write lock.
        path_key = str(self.db_path)
        if path_key not in _WAL_SET:
            conn.execute("PRAGMA journal_mode = WAL")
            _WAL_SET.add(path_key)
        conn.execute("PRAGMA busy_timeout = 5000")
        return conn

    def _shared_state(self) -> threading.local:
        state = self.__dict__.get("_shared_conn_state")
        if state is None:
            state = threading.local()
            self.__dict__["_shared_conn_state"] = state
        return state

    @contextmanager
    def reuse_connection(self):
        """Hand out one connection per thread for the duration of the block.

        Each new SQLite connection re-reads the schema (~1.4 ms here), and a
        read-heavy aggregate such as the action-items checks opens thousands.
        Inside this block ``get_connection()`` yields the same connection
        instead of opening and closing one per call. Nested blocks reuse the
        outer one. Meant for read-mostly work; writes still commit explicitly
        as they do today.
        """
        state = self._shared_state()
        if getattr(state, "conn", None) is not None:
            yield
            return
        state.conn = self._open_connection()
        try:
            yield
        finally:
            conn, state.conn = state.conn, None
            conn.close()

    @contextmanager
    def get_connection(self):
        """
        Context manager for database connections.

        Yields:
            sqlite3.Connection: Database connection with row factory. Inside
            ``reuse_connection()`` this is the shared connection, which stays
            open after the call.
        """
        shared = getattr(self._shared_state(), "conn", None)
        if shared is not None:
            try:
                yield shared
            except Exception as e:
                shared.rollback()
                self.logger.error(f"Database connection error: {e}")
                raise DatabaseError(f"Database connection failed: {e}")
            return
        conn = None
        try:
            conn = self._open_connection()
            yield conn
        except Exception as e:
            if conn:
                conn.rollback()
            self.logger.error(f"Database connection error: {e}")
            raise DatabaseError(f"Database connection failed: {e}")
        finally:
            if conn:
                conn.close()

    def _create_version_table(self, conn: sqlite3.Connection):
        """Create database version tracking table."""
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS database_version (
                version INTEGER PRIMARY KEY,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )

    def _get_database_version(self, conn: sqlite3.Connection) -> int:
        """Get current database version."""
        cursor = conn.execute(
            "SELECT version FROM database_version ORDER BY version DESC LIMIT 1"
        )
        result = cursor.fetchone()
        return result[0] if result else 0

    def _set_database_version(self, conn: sqlite3.Connection, version: int):
        """Set database version."""
        conn.execute("INSERT INTO database_version (version) VALUES (?)", (version,))
        conn.commit()

    def _create_all_tables(self, conn: sqlite3.Connection):
        """Create all database tables."""
        # Users table
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                salt TEXT NOT NULL,
                full_name TEXT,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                last_login TIMESTAMP,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )

        # Entities table
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS entities (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                entity_type TEXT NOT NULL CHECK (entity_type IN ('broker', 'bank', 'platform', 'other')),
                website TEXT,
                description TEXT,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
                UNIQUE (user_id, name)
            )
        """
        )

        # Portfolios table
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS portfolios (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                base_currency TEXT NOT NULL DEFAULT 'USD',
                entity_id INTEGER,
                user_id INTEGER,
                description TEXT,
                website TEXT,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                account_type TEXT NOT NULL DEFAULT 'brokerage'
                    CHECK (account_type IN ('brokerage', 'bank')),
                is_managed INTEGER NOT NULL DEFAULT 0,
                exclude_from_performance INTEGER NOT NULL DEFAULT 0,
                custody_country TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (entity_id) REFERENCES entities (id) ON DELETE SET NULL,
                FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
            )
        """
        )

        # Assets table
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS assets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                asset_type TEXT NOT NULL CHECK (asset_type IN ('stock', 'bond', 'crypto', 'etf', 'index', 'mutual_fund', 'commodity', 'cash')),
                exchange TEXT,
                currency TEXT NOT NULL DEFAULT 'USD',
                sector TEXT,
                description TEXT,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                auto_price INTEGER NOT NULL DEFAULT 1,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                ticker TEXT
            )
        """
        )

        # Transactions table
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS transactions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id INTEGER NOT NULL,
                portfolio_id INTEGER,
                user_id INTEGER,
                transaction_type TEXT NOT NULL CHECK (transaction_type IN ('buy', 'sell', 'dividend', 'interest', 'split', 'transfer_in', 'transfer_out')),
                quantity REAL NOT NULL,
                price REAL NOT NULL,
                total_amount REAL NOT NULL,
                fees REAL DEFAULT 0,
                tax REAL DEFAULT 0,
                currency TEXT,
                transaction_date DATE NOT NULL,
                description TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE,
                FOREIGN KEY (portfolio_id) REFERENCES portfolios (id) ON DELETE SET NULL,
                FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
            )
        """
        )

        # Bookings table (deposits and withdrawals — no asset involved)
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS bookings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                portfolio_id INTEGER,
                date DATE NOT NULL,
                action TEXT NOT NULL CHECK (action IN ('Deposit', 'Withdrawal')),
                amount REAL NOT NULL,
                currency TEXT NOT NULL DEFAULT 'EUR',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (portfolio_id) REFERENCES portfolios (id) ON DELETE SET NULL
            )
        """
        )

        # Prices table
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS prices (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id INTEGER NOT NULL,
                price REAL NOT NULL,
                price_date DATE NOT NULL,
                price_type TEXT NOT NULL DEFAULT 'close' CHECK (price_type IN ('open', 'high', 'low', 'close', 'adjusted_close')),
                volume INTEGER,
                source TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE,
                UNIQUE(asset_id, price_date, price_type)
            )
        """
        )

        # Portfolio configuration table
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS portfolio_config (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                config_key TEXT NOT NULL UNIQUE,
                config_value TEXT NOT NULL,
                config_type TEXT NOT NULL DEFAULT 'string' CHECK (config_type IN ('string', 'integer', 'float', 'boolean', 'json')),
                description TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )

        # API Keys table for authentication
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS api_keys (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                key_name TEXT NOT NULL,
                key_hash TEXT NOT NULL UNIQUE,
                key_prefix TEXT NOT NULL,
                is_active BOOLEAN NOT NULL DEFAULT 1,
                description TEXT,
                last_used DATETIME,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                expires_at DATETIME
            )
        """
        )

        # Create indexes for better performance
        conn.execute("CREATE INDEX idx_users_username ON users (username)")
        conn.execute("CREATE INDEX idx_users_email ON users (email)")
        conn.execute("CREATE INDEX idx_entities_name ON entities (name)")
        conn.execute("CREATE INDEX idx_entities_type ON entities (entity_type)")
        conn.execute("CREATE INDEX idx_entities_user_id ON entities (user_id)")
        conn.execute("CREATE INDEX idx_portfolios_name ON portfolios (name)")
        conn.execute("CREATE INDEX idx_portfolios_entity_id ON portfolios (entity_id)")
        conn.execute("CREATE INDEX idx_portfolios_user_id ON portfolios (user_id)")
        conn.execute("CREATE INDEX idx_assets_symbol ON assets (symbol)")
        conn.execute("CREATE INDEX idx_assets_type ON assets (asset_type)")
        conn.execute(
            "CREATE INDEX idx_transactions_asset_id ON transactions (asset_id)"
        )
        conn.execute(
            "CREATE INDEX idx_transactions_portfolio_id ON transactions (portfolio_id)"
        )
        conn.execute(
            "CREATE INDEX idx_transactions_date ON transactions (transaction_date)"
        )
        conn.execute(
            "CREATE INDEX idx_transactions_type ON transactions (transaction_type)"
        )
        conn.execute("CREATE INDEX idx_transactions_user_id ON transactions (user_id)")
        conn.execute("CREATE INDEX idx_prices_asset_id ON prices (asset_id)")
        conn.execute("CREATE INDEX idx_prices_date ON prices (price_date)")
        conn.execute(
            "CREATE INDEX idx_portfolio_config_key ON portfolio_config (config_key)"
        )

        # API keys indexes
        conn.execute("CREATE INDEX idx_api_keys_key_hash ON api_keys (key_hash)")
        conn.execute("CREATE INDEX idx_api_keys_prefix ON api_keys (key_prefix)")
        conn.execute("CREATE INDEX idx_api_keys_active ON api_keys (is_active)")

        # Bookings indexes
        conn.execute(
            "CREATE INDEX idx_bookings_portfolio_id ON bookings (portfolio_id)"
        )
        conn.execute("CREATE INDEX idx_bookings_date ON bookings (date)")

        # Allocation targets, price targets, research reports (v7)
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS allocation_targets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_type TEXT NOT NULL,
                target_pct REAL NOT NULL CHECK (target_pct >= 0 AND target_pct <= 100),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(asset_type)
            )
        """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS price_targets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id INTEGER NOT NULL UNIQUE,
                buy_below REAL,
                sell_above REAL,
                fair_value REAL,
                notes TEXT,
                alert_sent_at TIMESTAMP,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
            )
        """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS research_reports (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id INTEGER NOT NULL UNIQUE,
                symbol TEXT NOT NULL,
                fair_value REAL,
                recommendation TEXT,
                confidence TEXT,
                summary TEXT,
                report_json TEXT,
                generated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
            )
        """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS research_notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id INTEGER,
                symbol TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                thesis TEXT,
                conviction INTEGER,
                method TEXT,
                assumptions TEXT,
                fair_value REAL,
                buy_below REAL,
                sell_above REAL,
                price_at_save REAL,
                llm_summary TEXT,
                sources TEXT,
                FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
            )
        """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS research_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id INTEGER NOT NULL
                    REFERENCES assets(id) ON DELETE CASCADE,
                symbol TEXT NOT NULL,
                generated_at TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'llm',
                recommendation TEXT,
                confidence TEXT,
                fair_value REAL,
                buy_below REAL,
                sell_above REAL,
                currency TEXT,
                price_at_report REAL,
                horizon_months INTEGER NOT NULL DEFAULT 12
            )
        """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_research_history_symbol "
            "ON research_history (asset_id, generated_at)"
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS portfolio_snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                snapshot_date DATE NOT NULL UNIQUE,
                total_value_eur REAL NOT NULL,
                total_cost_eur REAL NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )
        self._create_snapshot_parts_table(conn)
        self._create_foreign_declarations_table(conn)
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS watchlist (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL UNIQUE,
                name TEXT,
                asset_type TEXT,
                buy_below REAL,
                notes TEXT,
                alert_sent_at TIMESTAMP,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS goals (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                target_amount_eur REAL NOT NULL,
                target_date DATE NOT NULL,
                monthly_contribution_eur REAL DEFAULT 0,
                expected_return_pct REAL DEFAULT 7.0,
                start_networth_eur REAL,
                notes TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )

        # Generic key/value cache (yfinance sector/country, fundamentals,
        # benchmark history) — persists across restarts. expires_at is epoch
        # seconds; NULL = never expires.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS kv_cache (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                expires_at REAL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )

        # Manual assets & liabilities outside the brokerage (cash, property,
        # pension, mortgage, loans …) so net worth can reflect the whole
        # picture, not just tracked investments. amount is always positive;
        # is_liability flips the sign when totalling net worth.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS manual_assets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT 'other',
                amount REAL NOT NULL DEFAULT 0,
                currency TEXT NOT NULL DEFAULT 'EUR',
                is_liability INTEGER NOT NULL DEFAULT 0,
                notes TEXT,
                as_of TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS loans (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                lender TEXT,
                principal REAL NOT NULL,
                currency TEXT NOT NULL DEFAULT 'EUR',
                annual_rate_pct REAL NOT NULL,
                rate_as_of TEXT,
                balance_as_of REAL,
                start_date TEXT NOT NULL,
                term_months INTEGER NOT NULL,
                extra_payment_eur REAL NOT NULL DEFAULT 0,
                notes TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS loan_rate_periods (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                loan_id INTEGER NOT NULL
                    REFERENCES loans(id) ON DELETE CASCADE,
                from_date TEXT NOT NULL,
                annual_rate_pct REAL NOT NULL,
                balance_eur REAL,
                note TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (loan_id, from_date)
            )
        """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS planned_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date TEXT NOT NULL,
                description TEXT NOT NULL,
                amount REAL NOT NULL CHECK (amount != 0),
                currency TEXT NOT NULL DEFAULT 'EUR',
                kind TEXT NOT NULL
                    CHECK (kind IN ('spending', 'savings', 'income')),
                portfolio_id INTEGER
                    REFERENCES portfolios(id) ON DELETE SET NULL,
                done INTEGER NOT NULL DEFAULT 0,
                notes TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                CHECK (
                    (kind = 'income' AND amount > 0)
                    OR (kind != 'income' AND amount < 0)
                )
            )
        """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS networth_snapshots (
                snapshot_date TEXT PRIMARY KEY,
                net_worth_eur REAL NOT NULL,
                investments_eur REAL NOT NULL,
                cash_eur REAL NOT NULL,
                property_eur REAL NOT NULL,
                other_assets_eur REAL NOT NULL,
                liabilities_eur REAL NOT NULL,
                detail TEXT,
                warnings TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS recurring_resolutions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                portfolio_id INTEGER NOT NULL,
                merchant TEXT NOT NULL,
                status TEXT NOT NULL
                    CHECK (status IN ('cancelled', 'paid_elsewhere')),
                since TEXT NOT NULL,
                note TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (portfolio_id, merchant)
            )
        """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS month_closes (
                month TEXT PRIMARY KEY,
                closed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                figures TEXT,
                checklist TEXT,
                report_id INTEGER,
                notes TEXT
            )
        """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS account_valuations (
                portfolio_id INTEGER PRIMARY KEY
                    REFERENCES portfolios(id) ON DELETE CASCADE,
                provider TEXT NOT NULL,
                account_ref TEXT NOT NULL,
                value REAL NOT NULL,
                cash REAL NOT NULL DEFAULT 0,
                currency TEXT NOT NULL DEFAULT 'EUR',
                as_of TEXT NOT NULL,
                fetched_at TEXT NOT NULL,
                last_error TEXT
            )
        """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS retirement_incomes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                owner TEXT NOT NULL CHECK (owner IN ('self', 'partner')),
                monthly_eur REAL NOT NULL,
                from_age INTEGER NOT NULL,
                to_age INTEGER,
                indexed INTEGER NOT NULL DEFAULT 1,
                source TEXT,
                as_of TEXT,
                notes TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS wealth_scenarios (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                description TEXT,
                is_primary INTEGER NOT NULL DEFAULT 0,
                params TEXT NOT NULL,
                baseline_date TEXT NOT NULL,
                baseline_net_worth_eur REAL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS decisions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                decided_on TEXT NOT NULL,
                symbol TEXT,
                asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
                action TEXT NOT NULL
                    CHECK (action IN ('buy', 'sell', 'hold', 'dca', 'rebalance',
                                      'traspaso', 'other')),
                title TEXT NOT NULL,
                rationale TEXT,
                expectation TEXT,
                review_on TEXT,
                price_at_decision REAL,
                currency TEXT,
                outcome TEXT,
                outcome_rating TEXT
                    CHECK (outcome_rating IS NULL OR outcome_rating IN
                           ('good', 'bad', 'neutral', 'unclear')),
                reviewed_at TIMESTAMP,
                source TEXT NOT NULL DEFAULT 'web',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS position_caps (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                scope TEXT NOT NULL
                    CHECK (scope IN ('symbol', 'sector', 'asset_type')),
                key TEXT NOT NULL,
                max_pct REAL NOT NULL CHECK (max_pct > 0 AND max_pct <= 100),
                note TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (scope, key)
            )
        """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS fixed_deposits (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                portfolio_id INTEGER REFERENCES portfolios(id),
                principal REAL NOT NULL,
                currency TEXT NOT NULL DEFAULT 'EUR',
                interest_rate REAL NOT NULL,
                start_date TEXT NOT NULL,
                maturity_date TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'matured', 'closed')),
                interest_paid REAL,
                notes TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS monthly_cashflow (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                label       TEXT NOT NULL,
                category    TEXT NOT NULL CHECK(category IN
                                ('salary','other_income','mortgage','loan','rest')),
                amount      REAL NOT NULL DEFAULT 0,
                currency    TEXT NOT NULL DEFAULT 'EUR',
                notes       TEXT,
                created_at  TEXT DEFAULT CURRENT_TIMESTAMP
            )
            """
        )

        # Price-update run history (Diagnostics page). See _migrate_to_v17.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS price_update_runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                started_at TIMESTAMP,
                finished_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                duration_seconds REAL,
                source TEXT DEFAULT 'cron',
                updated_count INTEGER DEFAULT 0,
                skipped_count INTEGER DEFAULT 0,
                error_count INTEGER DEFAULT 0,
                skipped_symbols TEXT,
                error_symbols TEXT,
                api_errors TEXT
            )
        """
        )

        # Persistent app settings (key/value, no TTL). See _migrate_to_v21.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS app_settings (
                key        TEXT PRIMARY KEY,
                value      TEXT NOT NULL,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            )
            """
        )

        # Web Push subscriptions (browser push notification endpoints). See _migrate_to_v22.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS push_subscriptions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                endpoint TEXT UNIQUE NOT NULL,
                p256dh TEXT NOT NULL,
                auth TEXT NOT NULL,
                created_at TEXT DEFAULT (datetime('now'))
            )
            """
        )

        # Named chat threads with persistent message history. See _migrate_to_v24.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS chat_sessions (
                id               TEXT PRIMARY KEY,
                name             TEXT NOT NULL,
                created_at       TEXT NOT NULL DEFAULT (datetime('now')),
                last_message_at  TEXT NOT NULL DEFAULT (datetime('now')),
                message_count    INTEGER DEFAULT 0,
                messages         TEXT DEFAULT '[]'
            )
            """
        )

        # Categorized bank-account transactions (spending/income), separate from
        # the asset-shaped `transactions` table. See _migrate_to_v25.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS spending_transactions (
                id                 INTEGER PRIMARY KEY AUTOINCREMENT,
                portfolio_id       INTEGER NOT NULL,
                date               DATE NOT NULL,
                description        TEXT NOT NULL,
                amount             REAL NOT NULL,
                currency           TEXT NOT NULL DEFAULT 'EUR',
                category           TEXT NOT NULL DEFAULT 'uncategorized',
                is_transfer        INTEGER NOT NULL DEFAULT 0,
                transfer_link_type TEXT CHECK (transfer_link_type IN ('spending', 'booking')),
                transfer_link_id   INTEGER,
                source             TEXT,
                balance            REAL,
                merchant           TEXT,
                transfer_source    TEXT CHECK (transfer_source IN ('match', 'pattern', 'manual', 'rejected')),
                one_off            INTEGER NOT NULL DEFAULT 0,
                created_at         TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (portfolio_id) REFERENCES portfolios (id) ON DELETE CASCADE
            )
            """
        )

        # Description → category rules for spending_transactions. The pattern is
        # a case-insensitive substring of the description or the merchant;
        # optional conditions narrow it to one account, one sign and an
        # absolute-amount range. Lowest priority first, then oldest id. See
        # _migrate_to_v25 and _migrate_to_v32.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS spending_rules (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                pattern      TEXT NOT NULL,
                category     TEXT NOT NULL,
                portfolio_id INTEGER,
                amount_sign  TEXT,
                min_amount   REAL,
                max_amount   REAL,
                priority     INTEGER NOT NULL DEFAULT 100,
                created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )

        # A lightweight name registry for spending categories, decoupled from
        # spending_transactions/spending_rules (which keep storing category
        # as a free string, unchanged) — lets a category exist (freshly
        # created, or renamed away from) even with zero transactions/rules
        # currently using it. See _migrate_to_v27.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS spending_categories (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                name       TEXT NOT NULL UNIQUE,
                parent_id  INTEGER REFERENCES spending_categories(id),
                is_root    INTEGER NOT NULL DEFAULT 0,
                essentiality TEXT
                    CHECK (essentiality IN ('fixed', 'flexible', 'optional')),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.execute(
            "INSERT INTO spending_categories (name, parent_id, is_root) VALUES ('Income', NULL, 1), ('Spend', NULL, 1)"
        )
        # Saved AI reports (Markdown, may hold chart blocks). See _migrate_to_v42.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS reports (
                id                INTEGER PRIMARY KEY AUTOINCREMENT,
                title             TEXT NOT NULL,
                content_md        TEXT NOT NULL,
                source_session_id TEXT,
                created_at        TEXT NOT NULL,
                updated_at        TEXT NOT NULL
            )
            """
        )

        # Budgets: named, open-ended monthly plans (base / best case / worst
        # case ...). Exactly one row is flagged is_active at a time -- enforced
        # by set_active_budget, not by a constraint. See _migrate_to_v29.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS budgets (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                name        TEXT NOT NULL UNIQUE,
                description TEXT,
                is_active   INTEGER NOT NULL DEFAULT 0,
                created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )

        # One planned monthly amount per budgeted thing. line_type + ref_key is
        # the same discriminator idiom as spending_transactions'
        # transfer_link_type + transfer_link_id: ref_key holds a bare spending
        # category name for income/spending/debt lines (no FK, matching how
        # spending_transactions.category stores one) and a portfolio_id as text
        # for investment lines. overrides is a JSON object of per-month
        # exceptions, {"2026-03": 450.0}. See _migrate_to_v29.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS budget_lines (
                id             INTEGER PRIMARY KEY AUTOINCREMENT,
                budget_id      INTEGER NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
                line_type      TEXT NOT NULL CHECK (line_type IN
                                   ('income', 'spending', 'debt', 'investment')),
                ref_key        TEXT NOT NULL,
                monthly_amount REAL NOT NULL DEFAULT 0,
                overrides      TEXT,
                link_id        INTEGER,
                notes          TEXT,
                period         TEXT NOT NULL DEFAULT 'monthly'
                                   CHECK (period IN ('monthly', 'yearly')),
                rollover       INTEGER NOT NULL DEFAULT 0,
                link_type      TEXT NOT NULL DEFAULT 'manual'
                                   CHECK (link_type IN ('manual', 'loan')),
                created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (budget_id, line_type, ref_key)
            )
            """
        )

        # Fund look-through profiles: one row per fund-like asset holding
        # the weight maps that break it down into asset class, region and
        # sector. Nothing is backfilled -- a fund without a profile is
        # reported as unclassified rather than guessed at. See
        # _migrate_to_v30.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS fund_profiles (
                asset_id        INTEGER PRIMARY KEY
                                    REFERENCES assets(id) ON DELETE CASCADE,
                benchmark_key   TEXT,
                source          TEXT NOT NULL DEFAULT 'benchmark'
                                    CHECK (source IN ('benchmark', 'llm', 'manual')),
                asset_class     TEXT NOT NULL DEFAULT '{}',
                regions         TEXT NOT NULL DEFAULT '{}',
                sectors         TEXT NOT NULL DEFAULT '{}',
                currency_hedged INTEGER NOT NULL DEFAULT 0,
                hedge_currency  TEXT,
                as_of           TEXT,
                notes           TEXT,
                updated_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                ongoing_charges_pct REAL
            )
            """
        )
        # What each fund holds, largest first (v50): the issuers behind a
        # fund, for per-issuer weights. See _migrate_to_v50.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS fund_constituents (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id    INTEGER NOT NULL
                                REFERENCES assets(id) ON DELETE CASCADE,
                isin        TEXT,
                name        TEXT NOT NULL,
                kind        TEXT,
                weight_pct  REAL NOT NULL,
                as_of       TEXT NOT NULL,
                source      TEXT NOT NULL DEFAULT 'pdt-xray'
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_fund_constituents_asset "
            "ON fund_constituents(asset_id)"
        )

        # One row per electricity, gas or water bill (v51). See _migrate_to_v51.
        self._create_utility_bills_table(conn)

        # Persistent application log: warnings/errors from pfm code and every
        # LLM call. See _migrate_to_v31 and portf_manager/event_log.py.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS app_logs (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at  TEXT NOT NULL,
                level       TEXT NOT NULL,
                source      TEXT NOT NULL,
                event       TEXT,
                message     TEXT NOT NULL,
                details     TEXT
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_app_logs_created ON app_logs(created_at)"
        )

        # Create triggers for updated_at timestamps
        for table in [
            "entities",
            "portfolios",
            "assets",
            "transactions",
            "portfolio_config",
        ]:
            conn.execute(
                f"""
                CREATE TRIGGER update_{table}_timestamp
                AFTER UPDATE ON {table}
                BEGIN
                    UPDATE {table} SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
                END
            """
            )

        conn.commit()

    def _run_migrations(self, conn: sqlite3.Connection, current_version: int):
        """Run database migrations from current version to latest."""
        if current_version < 2:
            self._migrate_to_v2(conn)
        if current_version < 3:
            self._migrate_to_v3(conn)
        if current_version < 4:
            self._migrate_to_v4(conn)
        if current_version < 5:
            self._migrate_to_v5(conn)
        if current_version < 6:
            self._migrate_to_v6(conn)
        if current_version < 7:
            self._migrate_to_v7(conn)
        if current_version < 8:
            self._migrate_to_v8(conn)
        if current_version < 9:
            self._migrate_to_v9(conn)
        if current_version < 10:
            self._migrate_to_v10(conn)
        if current_version < 11:
            self._migrate_to_v11(conn)
        if current_version < 12:
            self._migrate_to_v12(conn)
        if current_version < 13:
            self._migrate_to_v13(conn)
        if current_version < 14:
            self._migrate_to_v14(conn)
        if current_version < 15:
            self._migrate_to_v15(conn)
        if current_version < 16:
            self._migrate_to_v16(conn)
        if current_version < 17:
            self._migrate_to_v17(conn)
        if current_version < 18:
            self._migrate_to_v18(conn)
        if current_version < 19:
            self._migrate_to_v19(conn)
        if current_version < 20:
            self._migrate_to_v20(conn)
        if current_version < 21:
            self._migrate_to_v21(conn)
        if current_version < 22:
            self._migrate_to_v22(conn)
        if current_version < 23:
            self._migrate_to_v23(conn)
        if current_version < 24:
            self._migrate_to_v24(conn)
        if current_version < 25:
            self._migrate_to_v25(conn)
        if current_version < 26:
            self._migrate_to_v26(conn)
        if current_version < 27:
            self._migrate_to_v27(conn)
        if current_version < 28:
            self._migrate_to_v28(conn)
        if current_version < 29:
            self._migrate_to_v29(conn)
        if current_version < 30:
            self._migrate_to_v30(conn)
        if current_version < 31:
            self._migrate_to_v31(conn)
        if current_version < 32:
            self._migrate_to_v32(conn)
        if current_version < 33:
            self._migrate_to_v33(conn)
        if current_version < 34:
            self._migrate_to_v34(conn)

        if current_version < 35:
            self._migrate_to_v35(conn)
        if current_version < 36:
            self._migrate_to_v36(conn)
        if current_version < 37:
            self._migrate_to_v37(conn)
        if current_version < 38:
            self._migrate_to_v38(conn)
        if current_version < 39:
            self._migrate_to_v39(conn)
        if current_version < 40:
            self._migrate_to_v40(conn)
        if current_version < 41:
            self._migrate_to_v41(conn)
        if current_version < 42:
            self._migrate_to_v42(conn)
        if current_version < 43:
            self._migrate_to_v43(conn)
        if current_version < 44:
            self._migrate_to_v44(conn)
        if current_version < 45:
            self._migrate_to_v45(conn)
        if current_version < 46:
            self._migrate_to_v46(conn)
        if current_version < 47:
            self._migrate_to_v47(conn)
        if current_version < 48:
            self._migrate_to_v48(conn)
        if current_version < 49:
            self._migrate_to_v49(conn)
        if current_version < 50:
            self._migrate_to_v50(conn)
        if current_version < 51:
            self._migrate_to_v51(conn)

        self._set_database_version(conn, DATABASE_VERSION)

    def _migrate_to_v36(self, conn: sqlite3.Connection) -> None:
        """Migrate from v35 to v36 — goal baseline and notes.

        Adds ``goals.start_networth_eur`` (the net worth when the goal was set,
        so progress and saving pace can be measured from that point) and
        ``goals.notes``. Existing goals keep NULL: there is no net-worth
        history to backfill from, and a guessed baseline would show a fake
        pace. Guarded so a rerun is harmless.
        """
        cols = {row[1] for row in conn.execute("PRAGMA table_info(goals)")}
        # a hand-built partial test database may lack the table altogether
        if not cols:
            return
        if "start_networth_eur" not in cols:
            conn.execute("ALTER TABLE goals ADD COLUMN start_networth_eur REAL")
        if "notes" not in cols:
            conn.execute("ALTER TABLE goals ADD COLUMN notes TEXT")

    def _migrate_to_v2(self, conn: sqlite3.Connection):
        """Migrate database from v1 to v2 - add entities and portfolios support."""
        # Add entities table
        conn.execute(
            """
            CREATE TABLE entities (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                entity_type TEXT NOT NULL CHECK (entity_type IN ('broker', 'bank', 'platform', 'other')),
                website TEXT,
                description TEXT,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )

        # Add portfolios table
        conn.execute(
            """
            CREATE TABLE portfolios (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                base_currency TEXT NOT NULL DEFAULT 'USD',
                entity_id INTEGER,
                description TEXT,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (entity_id) REFERENCES entities (id) ON DELETE SET NULL
            )
        """
        )

        # Create a default portfolio for existing transactions
        conn.execute(
            """
            INSERT INTO portfolios (name, description)
            VALUES ('Default Portfolio', 'Automatically created for existing transactions')
        """
        )

        # Add portfolio_id column to transactions table
        conn.execute("ALTER TABLE transactions ADD COLUMN portfolio_id INTEGER")

        # Set all existing transactions to the default portfolio
        conn.execute(
            """
            UPDATE transactions
            SET portfolio_id = (SELECT id FROM portfolios WHERE name = 'Default Portfolio')
        """
        )

        # Add indexes for new tables
        conn.execute("CREATE INDEX idx_entities_name ON entities (name)")
        conn.execute("CREATE INDEX idx_entities_type ON entities (entity_type)")
        conn.execute("CREATE INDEX idx_portfolios_name ON portfolios (name)")
        conn.execute("CREATE INDEX idx_portfolios_entity_id ON portfolios (entity_id)")
        conn.execute(
            "CREATE INDEX idx_transactions_portfolio_id ON transactions (portfolio_id)"
        )

        # Add triggers for new tables
        for table in ["entities", "portfolios"]:
            conn.execute(
                f"""
                CREATE TRIGGER update_{table}_timestamp
                AFTER UPDATE ON {table}
                BEGIN
                    UPDATE {table} SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
                END
            """
            )

        conn.commit()

    def _migrate_to_v3(self, conn: sqlite3.Connection):
        """Migrate database from v2 to v3 - add user authentication system."""
        # Add users table
        conn.execute(
            """
            CREATE TABLE users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                salt TEXT NOT NULL,
                full_name TEXT,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                last_login TIMESTAMP,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )

        # Ensure user_id columns exist before updating data
        _add_column_if_missing(conn, "entities", "user_id", "INTEGER")
        _add_column_if_missing(conn, "portfolios", "user_id", "INTEGER")
        _add_column_if_missing(conn, "transactions", "user_id", "INTEGER")

        # Create a default user for existing data
        conn.execute(
            """
            INSERT INTO users (username, email, password_hash, salt, full_name)
            VALUES ('admin', 'admin@localhost', 'dummy_hash', 'dummy_salt', 'Default Admin User')
        """
        )

        # Set all existing entities to the default user
        try:
            cursor = conn.execute(
                """
                UPDATE entities
                SET user_id = (SELECT id FROM users WHERE username = 'admin')
            """
            )
            if cursor.rowcount == 0:
                self.logger.warning(
                    "No entities found to update with user_id during migration"
                )
        except Exception as e:
            self.logger.warning(
                f"Failed to update entities with user_id during migration: {e}"
            )

        # Set all existing portfolios to the default user
        try:
            cursor = conn.execute(
                """
                UPDATE portfolios
                SET user_id = (SELECT id FROM users WHERE username = 'admin')
            """
            )
            if cursor.rowcount == 0:
                self.logger.warning(
                    "No portfolios found to update with user_id during migration"
                )
        except Exception as e:
            self.logger.warning(
                f"Failed to update portfolios with user_id during migration: {e}"
            )

        # Set all existing transactions to the default user
        try:
            cursor = conn.execute(
                """
                UPDATE transactions
                SET user_id = (SELECT id FROM users WHERE username = 'admin')
            """
            )
            if cursor.rowcount == 0:
                self.logger.warning(
                    "No transactions found to update with user_id during migration"
                )
        except Exception as e:
            self.logger.warning(
                f"Failed to update transactions with user_id during migration: {e}"
            )

        # Add indexes for new tables and columns
        conn.execute("CREATE INDEX idx_users_username ON users (username)")
        conn.execute("CREATE INDEX idx_users_email ON users (email)")

        # Only create indexes for tables that exist
        try:
            conn.execute("CREATE INDEX idx_entities_user_id ON entities (user_id)")
        except sqlite3.OperationalError:
            # Table or column doesn't exist, skip index creation
            pass

        try:
            conn.execute("CREATE INDEX idx_portfolios_user_id ON portfolios (user_id)")
        except sqlite3.OperationalError:
            # Table or column doesn't exist, skip index creation
            pass

        try:
            conn.execute(
                "CREATE INDEX idx_transactions_user_id ON transactions (user_id)"
            )
        except sqlite3.OperationalError:
            # Table or column doesn't exist, skip index creation
            pass

        # Add foreign key constraints (recreate tables with proper constraints)
        # Note: SQLite doesn't support adding foreign key constraints to existing tables
        # For production, you might want to recreate tables with proper foreign keys

        # Add trigger for users table
        conn.execute(
            """
            CREATE TRIGGER update_users_timestamp
            AFTER UPDATE ON users
            BEGIN
                UPDATE users SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
            END
        """
        )

        conn.commit()

    def _migrate_to_v4(self, conn: sqlite3.Connection):
        """Migrate database from v3 to v4 - add API keys table."""
        # Check if api_keys table already exists
        cursor = conn.execute(
            """
            SELECT name FROM sqlite_master
            WHERE type='table' AND name='api_keys'
        """
        )

        if not cursor.fetchone():
            # Create api_keys table
            conn.execute(
                """
                CREATE TABLE api_keys (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    key_name TEXT NOT NULL,
                    key_hash TEXT NOT NULL UNIQUE,
                    key_prefix TEXT NOT NULL,
                    is_active BOOLEAN NOT NULL DEFAULT 1,
                    description TEXT,
                    last_used DATETIME,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    expires_at DATETIME
                )
            """
            )

            # Create indexes for api_keys table
            conn.execute("CREATE INDEX idx_api_keys_key_hash ON api_keys (key_hash)")
            conn.execute("CREATE INDEX idx_api_keys_prefix ON api_keys (key_prefix)")
            conn.execute("CREATE INDEX idx_api_keys_active ON api_keys (is_active)")

            self.logger.info("Added api_keys table with indexes")
        else:
            self.logger.info("api_keys table already exists, skipping creation")

        conn.commit()

    def _migrate_to_v5(self, conn: sqlite3.Connection):
        """Migrate database from v4 to v5 — add tax to transactions, add bookings table."""
        _add_column_if_missing(conn, "transactions", "tax", "REAL DEFAULT 0")

        cursor = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='bookings'"
        )
        if not cursor.fetchone():
            conn.execute(
                """
                CREATE TABLE bookings (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    portfolio_id INTEGER,
                    date DATE NOT NULL,
                    action TEXT NOT NULL CHECK (action IN ('Deposit', 'Withdrawal')),
                    amount REAL NOT NULL,
                    currency TEXT NOT NULL DEFAULT 'EUR',
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY (portfolio_id) REFERENCES portfolios (id) ON DELETE SET NULL
                )
            """
            )
            conn.execute(
                "CREATE INDEX idx_bookings_portfolio_id ON bookings (portfolio_id)"
            )
            conn.execute("CREATE INDEX idx_bookings_date ON bookings (date)")
            self.logger.info("Added bookings table")

        conn.commit()

    def _migrate_to_v6(self, conn: sqlite3.Connection):
        """Migrate database from v5 to v6 — add per-transaction currency column."""
        _add_column_if_missing(conn, "transactions", "currency", "TEXT")
        conn.commit()

    def _migrate_to_v7(self, conn: sqlite3.Connection):
        """Migrate database from v6 to v7 — add allocation_targets, price_targets, research_reports."""
        for ddl in [
            """CREATE TABLE IF NOT EXISTS allocation_targets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_type TEXT NOT NULL,
                target_pct REAL NOT NULL CHECK (target_pct >= 0 AND target_pct <= 100),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(asset_type)
            )""",
            """CREATE TABLE IF NOT EXISTS price_targets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id INTEGER NOT NULL UNIQUE,
                buy_below REAL,
                sell_above REAL,
                fair_value REAL,
                notes TEXT,
                alert_sent_at TIMESTAMP,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
            )""",
            """CREATE TABLE IF NOT EXISTS research_reports (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id INTEGER NOT NULL UNIQUE,
                symbol TEXT NOT NULL,
                fair_value REAL,
                recommendation TEXT,
                confidence TEXT,
                summary TEXT,
                report_json TEXT,
                generated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
            )""",
        ]:
            conn.execute(ddl)
        conn.commit()

    def _migrate_to_v8(self, conn: sqlite3.Connection):
        """Migrate database from v7 to v8 — add portfolio_snapshots table."""
        conn.execute(
            """CREATE TABLE IF NOT EXISTS portfolio_snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                snapshot_date DATE NOT NULL UNIQUE,
                total_value_eur REAL NOT NULL,
                total_cost_eur REAL NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )"""
        )
        conn.commit()

    def _migrate_to_v9(self, conn: sqlite3.Connection):
        """Migrate database from v8 to v9 — add watchlist and goals tables."""
        conn.execute(
            """CREATE TABLE IF NOT EXISTS watchlist (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL UNIQUE,
                name TEXT,
                asset_type TEXT,
                buy_below REAL,
                notes TEXT,
                alert_sent_at TIMESTAMP,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )"""
        )
        conn.execute(
            """CREATE TABLE IF NOT EXISTS goals (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                target_amount_eur REAL NOT NULL,
                target_date DATE NOT NULL,
                monthly_contribution_eur REAL DEFAULT 0,
                expected_return_pct REAL DEFAULT 7.0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )"""
        )
        conn.commit()

    def _migrate_to_v10(self, conn: sqlite3.Connection):
        """Migrate database from v9 to v10 — add broker website to portfolios.

        (A portfolio doubles as a broker/account; `description` already exists.)
        """
        _add_column_if_missing(conn, "portfolios", "website", "TEXT")
        conn.commit()

    def _migrate_to_v11(self, conn: sqlite3.Connection):
        """Migrate database from v10 to v11 — add assets.auto_price.

        auto_price=0 means the price cron skips the asset so a manually-entered
        price (for unlisted / P2P / illiquid holdings) is not overwritten.
        """
        _add_column_if_missing(
            conn, "assets", "auto_price", "INTEGER NOT NULL DEFAULT 1"
        )
        conn.commit()

    def _migrate_to_v12(self, conn: sqlite3.Connection):
        """Migrate from v11 to v12 — add research_notes (versioned research)."""
        conn.execute(
            """CREATE TABLE IF NOT EXISTS research_notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id INTEGER,
                symbol TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                thesis TEXT,
                conviction INTEGER,
                method TEXT,
                assumptions TEXT,
                fair_value REAL,
                buy_below REAL,
                sell_above REAL,
                price_at_save REAL,
                llm_summary TEXT,
                sources TEXT,
                FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
            )"""
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_research_notes_symbol "
            "ON research_notes (symbol, created_at)"
        )
        conn.commit()

    def _migrate_to_v13(self, conn: sqlite3.Connection):
        """Migrate from v12 to v13 — add an 'index' asset_type and use it.

        Index mutual funds (e.g. the Vanguard/Amundi/iShares funds an Indexa
        Capital portfolio is built from) were imported as 'stock' or 'etf'.
        We split them into their own 'index' bucket so they show separately in
        the diversification "By Asset Type" breakdown.

        The assets table has a CHECK constraint on asset_type that doesn't
        include 'index'; SQLite can't ALTER a CHECK in place, so we rebuild the
        table with the widened constraint (preserving ids/FKs) and then
        reclassify the index funds.
        """
        # Nothing to do if the assets table was never created (e.g. a partial
        # legacy DB migrating up). A real DB always has it by this point.
        exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='assets'"
        ).fetchone()
        if not exists:
            return
        # Widen the asset_type CHECK constraint by rebuilding the table.
        # legacy_alter_table=ON stops SQLite from rewriting child tables' FK
        # references (transactions, prices, …) to point at the renamed table —
        # otherwise they'd reference "assets_old" and dangle once it's dropped.
        # PRAGMAs must run outside a transaction, so commit any pending work
        # first. (foreign_keys is OFF on these connections by default.)
        conn.commit()
        conn.execute("PRAGMA foreign_keys=OFF")
        conn.execute("PRAGMA legacy_alter_table=ON")
        conn.execute("ALTER TABLE assets RENAME TO assets_old")
        conn.execute(
            """
            CREATE TABLE assets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                asset_type TEXT NOT NULL CHECK (asset_type IN ('stock', 'bond', 'crypto', 'etf', 'index', 'mutual_fund', 'commodity', 'cash')),
                exchange TEXT,
                currency TEXT NOT NULL DEFAULT 'USD',
                sector TEXT,
                description TEXT,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                auto_price INTEGER NOT NULL DEFAULT 1
            )
            """
        )
        # Copy only the columns present in BOTH tables — when migrating from a
        # very old schema the source may lack some (exchange, sector,
        # auto_price, …); those take their column defaults in the new table.
        new_cols = [r[1] for r in conn.execute("PRAGMA table_info(assets)")]
        old_cols = {r[1] for r in conn.execute("PRAGMA table_info(assets_old)")}
        common = [c for c in new_cols if c in old_cols]
        col_list = ", ".join(common)
        conn.execute(
            f"INSERT INTO assets ({col_list}) SELECT {col_list} FROM assets_old"
        )
        conn.execute("DROP TABLE assets_old")
        # Reclassify index funds (names carry the "Idx" marker).
        conn.execute(
            "UPDATE assets SET asset_type = 'index' "
            "WHERE name LIKE '%Idx%' AND asset_type IN ('stock', 'etf')"
        )
        conn.commit()
        conn.execute("PRAGMA legacy_alter_table=OFF")
        conn.execute("PRAGMA foreign_keys=ON")

    def _migrate_to_v14(self, conn: sqlite3.Connection):
        """Migrate from v13 to v14 — add the kv_cache table.

        Backs the yfinance cache (sector/country, fundamentals, benchmark
        history) so repeated/expensive lookups survive restarts.
        """
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS kv_cache (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                expires_at REAL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.commit()

    def _migrate_to_v15(self, conn: sqlite3.Connection):
        """Migrate from v14 to v15 — add manual_assets (off-brokerage net worth)."""
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS manual_assets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT 'other',
                amount REAL NOT NULL DEFAULT 0,
                currency TEXT NOT NULL DEFAULT 'EUR',
                is_liability INTEGER NOT NULL DEFAULT 0,
                notes TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.commit()

    def _migrate_to_v16(self, conn: sqlite3.Connection):
        """Migrate from v15 to v16 — add 'interest' to the transaction_type CHECK.

        For P2P / savings interest (e.g. Mintos), taxed like dividends in the
        Spanish savings base. SQLite can't ALTER a CHECK, so rebuild the table
        with the widened constraint (legacy_alter_table=ON so the rename leaves
        other objects alone), copying common columns and re-creating the
        updated_at trigger that gets dropped with the old table.
        """
        exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='transactions'"
        ).fetchone()
        if not exists:
            return
        conn.commit()
        conn.execute("PRAGMA foreign_keys=OFF")
        conn.execute("PRAGMA legacy_alter_table=ON")
        conn.execute("DROP TRIGGER IF EXISTS update_transactions_timestamp")
        conn.execute("ALTER TABLE transactions RENAME TO transactions_old")
        conn.execute(
            """
            CREATE TABLE transactions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id INTEGER NOT NULL,
                portfolio_id INTEGER,
                user_id INTEGER,
                transaction_type TEXT NOT NULL CHECK (transaction_type IN ('buy', 'sell', 'dividend', 'interest', 'split', 'transfer_in', 'transfer_out')),
                quantity REAL NOT NULL,
                price REAL NOT NULL,
                total_amount REAL NOT NULL,
                fees REAL DEFAULT 0,
                tax REAL DEFAULT 0,
                currency TEXT,
                transaction_date DATE NOT NULL,
                description TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE,
                FOREIGN KEY (portfolio_id) REFERENCES portfolios (id) ON DELETE SET NULL,
                FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
            )
            """
        )
        new_cols = [r[1] for r in conn.execute("PRAGMA table_info(transactions)")]
        old_cols = {r[1] for r in conn.execute("PRAGMA table_info(transactions_old)")}
        common = ", ".join(c for c in new_cols if c in old_cols)
        conn.execute(
            f"INSERT INTO transactions ({common}) SELECT {common} FROM transactions_old"
        )
        conn.execute("DROP TABLE transactions_old")
        conn.execute(
            """
            CREATE TRIGGER update_transactions_timestamp
            AFTER UPDATE ON transactions
            BEGIN
                UPDATE transactions SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
            END
            """
        )
        conn.commit()
        conn.execute("PRAGMA legacy_alter_table=OFF")
        conn.execute("PRAGMA foreign_keys=ON")

    def _migrate_to_v17(self, conn: sqlite3.Connection):
        """Migrate from v16 to v17 — add the price_update_runs table.

        Records each price-refresh run (the daily cron + manual runs) so the
        Diagnostics page can show update timings, success/skip counts and the
        per-symbol skip reasons instead of that detail being lost to stdout.
        """
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS price_update_runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                started_at TIMESTAMP,
                finished_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                duration_seconds REAL,
                source TEXT DEFAULT 'cron',
                updated_count INTEGER DEFAULT 0,
                skipped_count INTEGER DEFAULT 0,
                error_count INTEGER DEFAULT 0,
                skipped_symbols TEXT,
                error_symbols TEXT,
                api_errors TEXT
            )
            """
        )
        conn.commit()

    def _migrate_to_v18(self, conn: sqlite3.Connection):
        """Migrate from v17 to v18 — add assets.ticker.

        Stocks are stored by ISIN (e.g. US0000000013); the nullable ticker
        column holds the yfinance-style market symbol (NVDA, ASML.AS,
        BTC-EUR) so API consumers can resolve tickers to held assets.
        """
        _add_column_if_missing(conn, "assets", "ticker", "TEXT")
        conn.commit()

    def _migrate_to_v19(self, conn: sqlite3.Connection):
        """Migrate from v18 to v19 — add fixed_deposits table."""
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS fixed_deposits (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                portfolio_id INTEGER REFERENCES portfolios(id),
                principal REAL NOT NULL,
                currency TEXT NOT NULL DEFAULT 'EUR',
                interest_rate REAL NOT NULL,
                start_date TEXT NOT NULL,
                maturity_date TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'matured', 'closed')),
                interest_paid REAL,
                notes TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.commit()

    def _migrate_to_v20(self, conn: sqlite3.Connection):
        """Migrate from v19 to v20 — add monthly_cashflow table."""
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS monthly_cashflow (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                label       TEXT NOT NULL,
                category    TEXT NOT NULL CHECK(category IN
                                ('salary','other_income','mortgage','loan','rest')),
                amount      REAL NOT NULL DEFAULT 0,
                currency    TEXT NOT NULL DEFAULT 'EUR',
                notes       TEXT,
                created_at  TEXT DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.commit()

    def _migrate_to_v21(self, conn: sqlite3.Connection):
        """Migrate from v20 to v21 — add app_settings table."""
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS app_settings (
                key        TEXT PRIMARY KEY,
                value      TEXT NOT NULL,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.commit()

    def _migrate_to_v22(self, conn: sqlite3.Connection) -> None:
        """Add push_subscriptions table."""
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS push_subscriptions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                endpoint TEXT UNIQUE NOT NULL,
                p256dh TEXT NOT NULL,
                auth TEXT NOT NULL,
                created_at TEXT DEFAULT (datetime('now'))
            )
            """
        )
        conn.commit()

    def _migrate_to_v23(self, conn: sqlite3.Connection) -> None:
        """Ensure monthly_cashflow table exists (recovery: was missing on some DBs)."""
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS monthly_cashflow (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                label       TEXT NOT NULL,
                category    TEXT NOT NULL CHECK(category IN
                                ('salary','other_income','mortgage','loan','rest')),
                amount      REAL NOT NULL DEFAULT 0,
                currency    TEXT NOT NULL DEFAULT 'EUR',
                notes       TEXT,
                created_at  TEXT DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.commit()

    def _migrate_to_v24(self, conn: sqlite3.Connection) -> None:
        """Add chat_sessions table for persistent named chat threads."""
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS chat_sessions (
                id               TEXT PRIMARY KEY,
                name             TEXT NOT NULL,
                created_at       TEXT NOT NULL DEFAULT (datetime('now')),
                last_message_at  TEXT NOT NULL DEFAULT (datetime('now')),
                message_count    INTEGER DEFAULT 0,
                messages         TEXT DEFAULT '[]'
            )
            """
        )
        conn.commit()

    def _migrate_to_v25(self, conn: sqlite3.Connection) -> None:
        """Migrate from v24 to v25 — bank spending tracking.

        Adds portfolios.account_type (brokerage vs bank) plus the
        spending_transactions and spending_rules tables.
        """
        _add_column_if_missing(
            conn,
            "portfolios",
            "account_type",
            "TEXT NOT NULL DEFAULT 'brokerage' CHECK (account_type IN ('brokerage', 'bank'))",
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS spending_transactions (
                id                 INTEGER PRIMARY KEY AUTOINCREMENT,
                portfolio_id       INTEGER NOT NULL,
                date               DATE NOT NULL,
                description        TEXT NOT NULL,
                amount             REAL NOT NULL,
                currency           TEXT NOT NULL DEFAULT 'EUR',
                category           TEXT NOT NULL DEFAULT 'uncategorized',
                is_transfer        INTEGER NOT NULL DEFAULT 0,
                transfer_link_type TEXT CHECK (transfer_link_type IN ('spending', 'booking')),
                transfer_link_id   INTEGER,
                source             TEXT,
                balance            REAL,
                created_at         TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (portfolio_id) REFERENCES portfolios (id) ON DELETE CASCADE
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS spending_rules (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                pattern     TEXT NOT NULL,
                category    TEXT NOT NULL,
                created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.commit()

    def _migrate_to_v26(self, conn: sqlite3.Connection) -> None:
        """Migrate from v25 to v26 — bank-account balance tracking.

        Adds spending_transactions.balance (nullable), populated from the
        optional `balance` column in imported bank-statement CSVs, so Net
        Worth can derive a bank account's current balance from the most
        recent imported row rather than requiring manual entry.
        """
        _add_column_if_missing(conn, "spending_transactions", "balance", "REAL")
        conn.commit()

    def _migrate_to_v27(self, conn: sqlite3.Connection) -> None:
        """Migrate from v26 to v27 — spending category registry.

        A lightweight name registry for spending categories, decoupled from
        spending_transactions/spending_rules (which keep storing category
        as a free string, unchanged) — lets a category exist (freshly
        created, or renamed away from) even with zero transactions/rules
        currently using it.
        """
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS spending_categories (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                name       TEXT NOT NULL UNIQUE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.commit()

    def _migrate_to_v28(self, conn: sqlite3.Connection) -> None:
        """Migrate from v27 to v28 — category tree (Income/Spend roots + parent_id).

        Every category known today (used on a transaction, used on a rule, or
        explicitly registered) is auto-filed as a direct child of Income or
        Spend, based on the majority sign of its own past transactions (no
        transactions -> defaults to Spend). No deeper nesting is guessed.
        "uncategorized" and "Transfer" are never added to the tree.
        """
        conn.execute(
            "ALTER TABLE spending_categories ADD COLUMN parent_id INTEGER REFERENCES spending_categories(id)"
        )
        conn.execute(
            "ALTER TABLE spending_categories ADD COLUMN is_root INTEGER NOT NULL DEFAULT 0"
        )

        def _get_or_create_root(name: str) -> int:
            # A pre-existing category already named "Income"/"Spend" (created
            # via phase 1's free-text Add Category before this migration ever
            # ran) would violate the UNIQUE(name) constraint on a plain
            # INSERT -- promote it to a root in place instead.
            row = conn.execute(
                "SELECT id FROM spending_categories WHERE name = ?", (name,)
            ).fetchone()
            if row:
                conn.execute(
                    "UPDATE spending_categories SET parent_id = NULL, is_root = 1 WHERE id = ?",
                    (row[0],),
                )
                return row[0]
            return conn.execute(
                "INSERT INTO spending_categories (name, parent_id, is_root) VALUES (?, NULL, 1)",
                (name,),
            ).lastrowid

        income_id = _get_or_create_root("Income")
        spend_id = _get_or_create_root("Spend")

        names = [
            row[0]
            for row in conn.execute(
                """
                SELECT category FROM spending_transactions
                UNION SELECT category FROM spending_rules
                UNION SELECT name FROM spending_categories WHERE is_root = 0
                """
            ).fetchall()
            if row[0] not in ("uncategorized", "Transfer")
        ]
        for name in names:
            row = conn.execute(
                "SELECT SUM(CASE WHEN amount < 0 THEN 1 ELSE 0 END) AS neg, COUNT(*) AS total "
                "FROM spending_transactions WHERE category = ?",
                (name,),
            ).fetchone()
            is_spend = row[1] == 0 or row[0] >= (row[1] - row[0])
            parent_id = spend_id if is_spend else income_id
            existing = conn.execute(
                "SELECT id FROM spending_categories WHERE name = ?", (name,)
            ).fetchone()
            if existing and existing[0] in (income_id, spend_id):
                # This name IS already one of the two roots (a pre-existing
                # category literally named "Income"/"Spend" that
                # _get_or_create_root already promoted above). Leave it
                # alone -- filing it under its own majority-sign parent
                # would self-reference the root and violate
                # is_root=1 => parent_id IS NULL.
                continue
            if existing:
                conn.execute(
                    "UPDATE spending_categories SET parent_id = ? WHERE id = ?",
                    (parent_id, existing[0]),
                )
            else:
                conn.execute(
                    "INSERT INTO spending_categories (name, parent_id) VALUES (?, ?)",
                    (name, parent_id),
                )
        conn.commit()

    def _migrate_to_v29(self, conn: sqlite3.Connection) -> None:
        """Migrate from v28 to v29 — budgeting.

        Adds the budgets table (named, open-ended monthly plans, one flagged
        active) and budget_lines (one planned monthly amount per budgeted
        spending/income category, broker contribution or debt payment, with
        optional per-month overrides stored as JSON). Nothing is backfilled —
        a budget only exists once the user creates one.
        """
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS budgets (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                name        TEXT NOT NULL UNIQUE,
                description TEXT,
                is_active   INTEGER NOT NULL DEFAULT 0,
                created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS budget_lines (
                id             INTEGER PRIMARY KEY AUTOINCREMENT,
                budget_id      INTEGER NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
                line_type      TEXT NOT NULL CHECK (line_type IN
                                   ('income', 'spending', 'debt', 'investment')),
                ref_key        TEXT NOT NULL,
                monthly_amount REAL NOT NULL DEFAULT 0,
                overrides      TEXT,
                link_id        INTEGER,
                notes          TEXT,
                created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (budget_id, line_type, ref_key)
            )
            """
        )
        conn.commit()

    def _migrate_to_v30(self, conn: sqlite3.Connection) -> None:
        """Migrate from v29 to v30 — fund look-through profiles.

        Adds fund_profiles: one row per fund-like asset holding the weight maps
        that break it down into asset class, region and sector. Nothing is
        backfilled; a fund without a profile is reported as unclassified rather
        than guessed at.
        """
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS fund_profiles (
                asset_id        INTEGER PRIMARY KEY
                                    REFERENCES assets(id) ON DELETE CASCADE,
                benchmark_key   TEXT,
                source          TEXT NOT NULL DEFAULT 'benchmark'
                                    CHECK (source IN ('benchmark', 'llm', 'manual')),
                asset_class     TEXT NOT NULL DEFAULT '{}',
                regions         TEXT NOT NULL DEFAULT '{}',
                sectors         TEXT NOT NULL DEFAULT '{}',
                currency_hedged INTEGER NOT NULL DEFAULT 0,
                hedge_currency  TEXT,
                as_of           TEXT,
                notes           TEXT,
                updated_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.commit()

    def _migrate_to_v31(self, conn: sqlite3.Connection) -> None:
        """Migrate from v30 to v31 — persistent application log (app_logs).

        Written by event_log.DatabaseLogHandler: warnings/errors from pfm code
        and every LLM call (attempts, duration, outcome). Pruned by age.
        """
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS app_logs (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at  TEXT NOT NULL,
                level       TEXT NOT NULL,
                source      TEXT NOT NULL,
                event       TEXT,
                message     TEXT NOT NULL,
                details     TEXT
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_app_logs_created ON app_logs(created_at)"
        )
        conn.commit()

    def _migrate_to_v32(self, conn: sqlite3.Connection) -> None:
        """Migrate from v31 to v32 — merchant names and rule conditions.

        Adds spending_transactions.merchant (backfilled from the description
        with normalize_merchant) and the optional rule conditions
        portfolio_id/amount_sign/min_amount/max_amount plus priority on
        spending_rules. Column adds are guarded so a rerun is harmless.
        """
        tx_cols = {
            row[1] for row in conn.execute("PRAGMA table_info(spending_transactions)")
        }
        if "merchant" not in tx_cols:
            conn.execute("ALTER TABLE spending_transactions ADD COLUMN merchant TEXT")
        missing = conn.execute(
            "SELECT id, description FROM spending_transactions WHERE merchant IS NULL"
        ).fetchall()
        conn.executemany(
            "UPDATE spending_transactions SET merchant = ? WHERE id = ?",
            [(normalize_merchant(row[1]), row[0]) for row in missing],
        )
        rule_cols = {
            row[1] for row in conn.execute("PRAGMA table_info(spending_rules)")
        }
        for name, ddl in (
            ("portfolio_id", "INTEGER"),
            ("amount_sign", "TEXT"),
            ("min_amount", "REAL"),
            ("max_amount", "REAL"),
            ("priority", "INTEGER NOT NULL DEFAULT 100"),
        ):
            if name not in rule_cols:
                conn.execute(f"ALTER TABLE spending_rules ADD COLUMN {name} {ddl}")
        conn.commit()

    def _migrate_to_v33(self, conn: sqlite3.Connection) -> None:
        """Migrate from v32 to v33 — re-run v32's guarded steps.

        A half-written build once hot-reloaded and stamped a live database
        v32 without adding v32's columns. ``_migrate_to_v32`` only runs while
        the version is below 32, so such a database could never heal on its
        own. Every step in it is guarded (columns are added only when absent,
        merchants backfilled only where NULL), so running it again here is
        harmless on a correct v32 database and repairs a broken one.
        """
        self._migrate_to_v32(conn)

    def _migrate_to_v34(self, conn: sqlite3.Connection) -> None:
        """Migrate from v33 to v34 — fund_profiles.ongoing_charges_pct.

        The fund's annual ongoing charges (TER, UCITS KIID) in percent of NAV.
        NULL means unknown; nothing is backfilled. The column add is guarded
        so a rerun is harmless.
        """
        cols = {row[1] for row in conn.execute("PRAGMA table_info(fund_profiles)")}
        if "ongoing_charges_pct" not in cols:
            conn.execute(
                "ALTER TABLE fund_profiles ADD COLUMN ongoing_charges_pct REAL"
            )
        conn.commit()

    def _migrate_to_v35(self, conn: sqlite3.Connection) -> None:
        """Migrate from v34 to v35 — balance-sheet sources and retirement.

        Adds ``manual_assets.as_of`` (backfilled from the date part of
        ``updated_at`` where NULL) and the ``loans``, ``account_valuations``
        and ``retirement_incomes`` tables. Every step is guarded so a rerun is
        harmless.
        """
        cols = {row[1] for row in conn.execute("PRAGMA table_info(manual_assets)")}
        # a hand-built partial test database may lack the table altogether
        if cols:
            if "as_of" not in cols:
                conn.execute("ALTER TABLE manual_assets ADD COLUMN as_of TEXT")
            conn.execute(
                "UPDATE manual_assets SET as_of = substr(updated_at, 1, 10) "
                "WHERE as_of IS NULL"
            )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS loans (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                lender TEXT,
                principal REAL NOT NULL,
                currency TEXT NOT NULL DEFAULT 'EUR',
                annual_rate_pct REAL NOT NULL,
                rate_as_of TEXT,
                balance_as_of REAL,
                start_date TEXT NOT NULL,
                term_months INTEGER NOT NULL,
                extra_payment_eur REAL NOT NULL DEFAULT 0,
                notes TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS account_valuations (
                portfolio_id INTEGER PRIMARY KEY
                    REFERENCES portfolios(id) ON DELETE CASCADE,
                provider TEXT NOT NULL,
                account_ref TEXT NOT NULL,
                value REAL NOT NULL,
                cash REAL NOT NULL DEFAULT 0,
                currency TEXT NOT NULL DEFAULT 'EUR',
                as_of TEXT NOT NULL,
                fetched_at TEXT NOT NULL,
                last_error TEXT
            )
        """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS retirement_incomes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                owner TEXT NOT NULL CHECK (owner IN ('self', 'partner')),
                monthly_eur REAL NOT NULL,
                from_age INTEGER NOT NULL,
                to_age INTEGER,
                indexed INTEGER NOT NULL DEFAULT 1,
                source TEXT,
                as_of TEXT,
                notes TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )
        conn.commit()

    def _migrate_to_v37(self, conn: sqlite3.Connection) -> None:
        """Migrate from v36 to v37 — saved Wealth Simulator scenarios.

        Adds the ``wealth_scenarios`` table (inputs as JSON plus the baseline
        date and net worth the projection is tracked against). Guarded, so a
        rerun is harmless.
        """
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS wealth_scenarios (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                description TEXT,
                is_primary INTEGER NOT NULL DEFAULT 0,
                params TEXT NOT NULL,
                baseline_date TEXT NOT NULL,
                baseline_net_worth_eur REAL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )
        conn.commit()

    def _migrate_to_v38(self, conn: sqlite3.Connection) -> None:
        """Migrate from v37 to v38 — managed portfolios and the decision journal.

        Adds ``portfolios.is_managed`` (someone else makes the trades, e.g. a
        robo-advisor; price signals and research nags skip those holdings) and
        the ``decisions`` table (what was decided, why, what was expected, the
        price at the time, and the outcome once reviewed). Guarded, so a
        rerun is harmless.
        """
        cols = {row[1] for row in conn.execute("PRAGMA table_info(portfolios)")}
        if cols and "is_managed" not in cols:
            conn.execute(
                "ALTER TABLE portfolios ADD COLUMN is_managed INTEGER NOT NULL DEFAULT 0"
            )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS decisions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                decided_on TEXT NOT NULL,
                symbol TEXT,
                asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
                action TEXT NOT NULL
                    CHECK (action IN ('buy', 'sell', 'hold', 'dca', 'rebalance',
                                      'traspaso', 'other')),
                title TEXT NOT NULL,
                rationale TEXT,
                expectation TEXT,
                review_on TEXT,
                price_at_decision REAL,
                currency TEXT,
                outcome TEXT,
                outcome_rating TEXT
                    CHECK (outcome_rating IS NULL OR outcome_rating IN
                           ('good', 'bad', 'neutral', 'unclear')),
                reviewed_at TIMESTAMP,
                source TEXT NOT NULL DEFAULT 'web',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_decisions_review "
            "ON decisions (reviewed_at, review_on)"
        )
        conn.commit()

    @staticmethod
    def _create_foreign_declarations_table(conn: sqlite3.Connection) -> None:
        """Create ``foreign_declarations``: what was last filed per block.

        One row per (year, block) with the value declared on Modelo 720
        (``accounts``, ``securities``) or 721 (``crypto``). The 20,000 EUR
        re-filing rule compares a later year against it.
        """
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS foreign_declarations (
                year INTEGER NOT NULL,
                block TEXT NOT NULL
                    CHECK (block IN ('accounts', 'securities', 'crypto')),
                value_eur REAL NOT NULL,
                filed_on TEXT,
                note TEXT,
                PRIMARY KEY (year, block)
            )
        """
        )
        conn.commit()

    @staticmethod
    def _create_utility_bills_table(conn: sqlite3.Connection) -> None:
        """Create ``utility_bills``: usage and cost parts of one utility bill.

        The bank row (``spending_id``) stays the only source of the money
        spent: a bill never creates or changes a spending amount. Dates are
        ISO text and the period is inclusive at both ends. ``variable_eur``,
        ``fixed_eur``, ``tax_eur`` and ``other_eur`` are filled together or not
        at all. ``link_source`` ``rejected`` = the user removed the link, so it
        is never made again automatically.
        """
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS utility_bills (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                kind          TEXT NOT NULL
                                  CHECK (kind IN ('electricity', 'gas', 'water')),
                supplier      TEXT NOT NULL,
                invoice_ref   TEXT,
                issued_on     TEXT,
                due_on        TEXT,
                period_start  TEXT NOT NULL,
                period_end    TEXT NOT NULL,
                usage         REAL NOT NULL,
                unit          TEXT NOT NULL CHECK (unit IN ('kWh', 'm3')),
                usage_lines   TEXT,
                variable_eur  REAL,
                fixed_eur     REAL,
                tax_eur       REAL,
                other_eur     REAL,
                total_eur     REAL NOT NULL,
                spending_id   INTEGER
                                  REFERENCES spending_transactions(id)
                                  ON DELETE SET NULL,
                link_source   TEXT
                                  CHECK (link_source IN
                                         ('auto', 'manual', 'rejected')),
                source        TEXT NOT NULL DEFAULT 'manual'
                                  CHECK (source IN ('pdf', 'manual')),
                notes         TEXT,
                created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                CHECK (period_end >= period_start)
            )
            """
        )
        # A bill is known by its invoice number, or by its period without one.
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_utility_bills_ref "
            "ON utility_bills(kind, supplier COLLATE NOCASE, invoice_ref) "
            "WHERE invoice_ref IS NOT NULL"
        )
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_utility_bills_period "
            "ON utility_bills(kind, supplier COLLATE NOCASE, period_start, "
            "period_end) WHERE invoice_ref IS NULL"
        )
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_utility_bills_spending "
            "ON utility_bills(spending_id) WHERE spending_id IS NOT NULL"
        )

    def _migrate_to_v51(self, conn: sqlite3.Connection) -> None:
        """Migrate from v50 to v51: utility bills.

        Adds ``utility_bills``. A new table only, so a rerun is harmless.
        """
        self._create_utility_bills_table(conn)
        conn.commit()

    def _migrate_to_v50(self, conn: sqlite3.Connection) -> None:
        """Migrate from v49 to v50: fund constituents.

        Adds ``fund_constituents``: per fund the largest holdings with their
        weight in the fund (percent), as read from an outside source. A new
        table only, so a rerun is harmless.
        """
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS fund_constituents (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id    INTEGER NOT NULL
                                REFERENCES assets(id) ON DELETE CASCADE,
                isin        TEXT,
                name        TEXT NOT NULL,
                kind        TEXT,
                weight_pct  REAL NOT NULL,
                as_of       TEXT NOT NULL,
                source      TEXT NOT NULL DEFAULT 'pdt-xray'
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_fund_constituents_asset "
            "ON fund_constituents(asset_id)"
        )

    def _migrate_to_v49(self, conn: sqlite3.Connection) -> None:
        """Migrate from v48 to v49 — assets held abroad (Modelo 720 / 721).

        Adds ``portfolios.custody_country`` (ISO 3166-1 alpha-2, NULL = not
        set: the migration sets no portfolio, the user states where an account
        is held) and ``foreign_declarations``. Guarded, so a rerun is harmless.
        """
        cols = {row[1] for row in conn.execute("PRAGMA table_info(portfolios)")}
        if cols and "custody_country" not in cols:
            conn.execute("ALTER TABLE portfolios ADD COLUMN custody_country TEXT")
        self._create_foreign_declarations_table(conn)
        conn.commit()

    @staticmethod
    def _create_snapshot_parts_table(conn: sqlite3.Connection) -> None:
        """Create ``portfolio_snapshot_parts``: each portfolio's share of a day.

        One row per (day, portfolio) with that portfolio's value and EUR cost
        basis, written with the aggregate ``portfolio_snapshots`` row by the
        same builder (live snapshot and backfill). Performance subtracts the
        portfolios marked ``exclude_from_performance`` from the aggregate, so
        changing the flag needs no history rebuild.
        """
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS portfolio_snapshot_parts (
                snapshot_date TEXT NOT NULL,
                portfolio_id INTEGER NOT NULL,
                value_eur REAL NOT NULL,
                cost_eur REAL NOT NULL,
                PRIMARY KEY (snapshot_date, portfolio_id)
            )
        """
        )

    def _migrate_to_v48(self, conn: sqlite3.Connection) -> None:
        """Migrate from v47 to v48 — leave a portfolio out of performance.

        Adds ``portfolios.exclude_from_performance`` (0/1, default 0: no
        portfolio is set by the migration) and ``portfolio_snapshot_parts``
        (per-portfolio daily value and cost). The parts are not backfilled
        here: the next backfill run fills them (``_heal_history`` starts one
        while ``snapshot_parts_ready`` is unset). Guarded, so a rerun is
        harmless.
        """
        cols = {row[1] for row in conn.execute("PRAGMA table_info(portfolios)")}
        if cols and "exclude_from_performance" not in cols:
            conn.execute(
                "ALTER TABLE portfolios ADD COLUMN "
                "exclude_from_performance INTEGER NOT NULL DEFAULT 0"
            )
        self._create_snapshot_parts_table(conn)
        conn.commit()

    def _migrate_to_v47(self, conn: sqlite3.Connection) -> None:
        """Migrate from v46 to v47 — cost control round 3.

        Adds ``networth_snapshots`` (one balance-sheet row per day),
        ``recurring_resolutions`` (a series marked cancelled or paid elsewhere)
        and ``month_closes`` (a stored month close). Nothing is backfilled; the
        step is guarded so a rerun is harmless.
        """
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS networth_snapshots (
                snapshot_date TEXT PRIMARY KEY,
                net_worth_eur REAL NOT NULL,
                investments_eur REAL NOT NULL,
                cash_eur REAL NOT NULL,
                property_eur REAL NOT NULL,
                other_assets_eur REAL NOT NULL,
                liabilities_eur REAL NOT NULL,
                detail TEXT,
                warnings TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS recurring_resolutions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                portfolio_id INTEGER NOT NULL,
                merchant TEXT NOT NULL,
                status TEXT NOT NULL
                    CHECK (status IN ('cancelled', 'paid_elsewhere')),
                since TEXT NOT NULL,
                note TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (portfolio_id, merchant)
            )
        """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS month_closes (
                month TEXT PRIMARY KEY,
                closed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                figures TEXT,
                checklist TEXT,
                report_id INTEGER,
                notes TEXT
            )
        """
        )
        conn.commit()

    def _migrate_to_v46(self, conn: sqlite3.Connection) -> None:
        """Migrate from v45 to v46 — planned items for the cash-flow forecast.

        ``planned_items`` holds future one-off expenses and income entered by
        hand. Nothing is backfilled; the step is guarded so a rerun is
        harmless.
        """
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS planned_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date TEXT NOT NULL,
                description TEXT NOT NULL,
                amount REAL NOT NULL CHECK (amount != 0),
                currency TEXT NOT NULL DEFAULT 'EUR',
                kind TEXT NOT NULL
                    CHECK (kind IN ('spending', 'savings', 'income')),
                portfolio_id INTEGER
                    REFERENCES portfolios(id) ON DELETE SET NULL,
                done INTEGER NOT NULL DEFAULT 0,
                notes TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                CHECK (
                    (kind = 'income' AND amount > 0)
                    OR (kind != 'income' AND amount < 0)
                )
            )
        """
        )
        conn.commit()

    def _migrate_to_v45(self, conn: sqlite3.Connection) -> None:
        """Migrate from v44 to v45 — loan rate history.

        ``loan_rate_periods`` holds the rates a loan had before its anchor
        (``rate_as_of`` + ``balance_as_of``), so the history can be rebuilt
        from ``start_date``. Nothing is backfilled; the step is guarded so a
        rerun is harmless.
        """
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS loan_rate_periods (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                loan_id INTEGER NOT NULL
                    REFERENCES loans(id) ON DELETE CASCADE,
                from_date TEXT NOT NULL,
                annual_rate_pct REAL NOT NULL,
                balance_eur REAL,
                note TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (loan_id, from_date)
            )
        """
        )
        conn.commit()

    def _migrate_to_v44(self, conn: sqlite3.Connection) -> None:
        """Migrate from v43 to v44 — a budget debt line can link to a loan.

        ``budget_lines.link_type`` (``manual`` | ``loan``) says what
        ``link_id`` points at: a manual liability (``manual_assets``) or a row
        of ``loans``. Existing lines stay ``manual``; the step is guarded so a
        rerun is harmless.
        """
        _add_column_if_missing(
            conn,
            "budget_lines",
            "link_type",
            "TEXT NOT NULL DEFAULT 'manual' " "CHECK (link_type IN ('manual', 'loan'))",
        )
        conn.commit()

    def _migrate_to_v43(self, conn: sqlite3.Connection) -> None:
        """Migrate from v42 to v43 — one-off rows, yearly and rolling budget lines.

        ``spending_transactions.one_off`` marks a row that still counts in every
        total but is left out of averages and baselines. ``budget_lines.period``
        (``monthly`` | ``yearly``) says whether ``monthly_amount`` holds a
        monthly or a yearly figure, and ``budget_lines.rollover`` carries
        under- or overspend from earlier months of the year. Nothing is
        backfilled; every step is guarded so a rerun is harmless.
        """
        _add_column_if_missing(
            conn, "spending_transactions", "one_off", "INTEGER NOT NULL DEFAULT 0"
        )
        _add_column_if_missing(
            conn,
            "budget_lines",
            "period",
            "TEXT NOT NULL DEFAULT 'monthly' "
            "CHECK (period IN ('monthly', 'yearly'))",
        )
        _add_column_if_missing(
            conn, "budget_lines", "rollover", "INTEGER NOT NULL DEFAULT 0"
        )
        conn.commit()

    def _migrate_to_v42(self, conn: sqlite3.Connection) -> None:
        """Migrate from v41 to v42 — category essentiality and saved reports.

        ``spending_categories.essentiality`` marks a category as ``fixed``,
        ``flexible`` or ``optional`` (NULL = not marked; nothing is guessed on
        migration). ``reports`` holds Markdown reports saved from the AI chat.
        Every step is guarded so a rerun is harmless.
        """
        cols = {
            row[1] for row in conn.execute("PRAGMA table_info(spending_categories)")
        }
        # a hand-built partial test database may lack the table altogether
        if cols and "essentiality" not in cols:
            conn.execute(
                "ALTER TABLE spending_categories ADD COLUMN essentiality TEXT "
                "CHECK (essentiality IN ('fixed', 'flexible', 'optional'))"
            )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS reports (
                id                INTEGER PRIMARY KEY AUTOINCREMENT,
                title             TEXT NOT NULL,
                content_md        TEXT NOT NULL,
                source_session_id TEXT,
                created_at        TEXT NOT NULL,
                updated_at        TEXT NOT NULL
            )
            """
        )
        conn.commit()

    def _migrate_to_v41(self, conn: sqlite3.Connection) -> None:
        """Migrate from v40 to v41 — spending_transactions.transfer_source.

        Records how a row came to be a transfer (``match``, ``pattern``,
        ``manual``) or that the user rejected one (``rejected``). Backfills
        linked flagged rows as ``match`` and unlinked flagged rows as
        ``manual``, and repairs rows carrying the ``Transfer`` category
        without the flag. Every step is guarded so a rerun is harmless.
        """
        cols = {
            row[1] for row in conn.execute("PRAGMA table_info(spending_transactions)")
        }
        if "transfer_source" not in cols:
            conn.execute(
                "ALTER TABLE spending_transactions ADD COLUMN transfer_source TEXT "
                "CHECK (transfer_source IN ('match', 'pattern', 'manual', 'rejected'))"
            )
        conn.execute(
            "UPDATE spending_transactions SET transfer_source = 'match' "
            "WHERE is_transfer = 1 AND transfer_link_id IS NOT NULL "
            "AND transfer_source IS NULL"
        )
        conn.execute(
            "UPDATE spending_transactions SET transfer_source = 'manual' "
            "WHERE is_transfer = 1 AND transfer_link_id IS NULL "
            "AND transfer_source IS NULL"
        )
        conn.execute(
            "UPDATE spending_transactions SET category = 'uncategorized' "
            "WHERE category = 'Transfer' AND is_transfer = 0"
        )
        conn.commit()

    def _migrate_to_v40(self, conn: sqlite3.Connection) -> None:
        """Migrate from v39 to v40 — position, sector and asset-type caps."""
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS position_caps (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                scope TEXT NOT NULL
                    CHECK (scope IN ('symbol', 'sector', 'asset_type')),
                key TEXT NOT NULL,
                max_pct REAL NOT NULL CHECK (max_pct > 0 AND max_pct <= 100),
                note TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (scope, key)
            )
        """
        )
        conn.commit()

    def _migrate_to_v39(self, conn: sqlite3.Connection) -> None:
        """Migrate from v38 to v39 — append-only research history.

        Creates ``research_history`` and backfills one row per existing
        ``research_reports`` row (source ``backfill``). The backfill is skipped
        when the table already has rows, so a rerun is harmless.
        """
        import json

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS research_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id INTEGER NOT NULL
                    REFERENCES assets(id) ON DELETE CASCADE,
                symbol TEXT NOT NULL,
                generated_at TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'llm',
                recommendation TEXT,
                confidence TEXT,
                fair_value REAL,
                buy_below REAL,
                sell_above REAL,
                currency TEXT,
                price_at_report REAL,
                horizon_months INTEGER NOT NULL DEFAULT 12
            )
        """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_research_history_symbol "
            "ON research_history (asset_id, generated_at)"
        )
        has_reports = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' "
            "AND name IN ('research_reports', 'prices')"
        ).fetchall()
        if (
            len(has_reports) < 2
            or conn.execute("SELECT 1 FROM research_history LIMIT 1").fetchone()
        ):
            conn.commit()
            return
        reports = conn.execute(
            "SELECT r.asset_id, r.symbol, r.fair_value, r.recommendation, "
            "r.confidence, r.report_json, r.generated_at, a.currency "
            "FROM research_reports r JOIN assets a ON a.id = r.asset_id"
        ).fetchall()
        for r in reports:
            generated = str(r[6] or "")
            try:
                extra = json.loads(r[5]) if r[5] else {}
            except (TypeError, ValueError):
                extra = {}
            if not isinstance(extra, dict):
                extra = {}
            price = conn.execute(
                "SELECT price FROM prices WHERE asset_id = ? "
                "AND price_type = 'close' AND price_date <= ? "
                "ORDER BY price_date DESC LIMIT 1",
                (r[0], generated[:10]),
            ).fetchone()
            conn.execute(
                "INSERT INTO research_history (asset_id, symbol, generated_at, "
                "source, recommendation, confidence, fair_value, buy_below, "
                "sell_above, currency, price_at_report, horizon_months) "
                "VALUES (?, ?, ?, 'backfill', ?, ?, ?, ?, ?, ?, ?, 12)",
                (
                    r[0],
                    r[1],
                    generated,
                    r[3],
                    r[4],
                    r[2],
                    extra.get("buy_below"),
                    extra.get("sell_above"),
                    r[7],
                    price[0] if price else None,
                ),
            )
        conn.commit()

    # ── Application log ──────────────────────────────────────────────────────

    def log_event(
        self,
        level: str,
        source: str,
        message: str,
        event: Optional[str] = None,
        details: Optional[Dict] = None,
    ) -> int:
        """Append one entry to app_logs. ``details`` is stored as JSON."""
        import json
        from datetime import datetime, timezone

        with self.get_connection() as conn:
            cur = conn.execute(
                "INSERT INTO app_logs (created_at, level, source, event, message, "
                "details) VALUES (?, ?, ?, ?, ?, ?)",
                (
                    datetime.now(timezone.utc).isoformat(timespec="seconds"),
                    level,
                    source,
                    event,
                    message,
                    json.dumps(details, default=str) if details else None,
                ),
            )
            conn.commit()
            return cur.lastrowid

    def list_logs(
        self,
        limit: int = 200,
        min_level: Optional[str] = None,
        event: Optional[str] = None,
        source: Optional[str] = None,
    ) -> List[Dict]:
        """Newest-first log entries, with ``details`` decoded.

        Args:
            limit: Maximum rows returned.
            min_level: Lowest level to include (``"WARNING"`` → warnings and up).
            event: Exact event name, or a prefix ending in ``*`` (``"llm.*"``).
            source: Logger-name prefix, e.g. ``"portf_manager.llm_client"``.
        """
        import json

        levels = ["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]
        where, params = [], []
        if min_level and min_level.upper() in levels:
            allowed = levels[levels.index(min_level.upper()) :]
            where.append(f"level IN ({','.join('?' * len(allowed))})")
            params.extend(allowed)
        if event:
            if event.endswith("*"):
                where.append("event LIKE ?")
                params.append(event[:-1] + "%")
            else:
                where.append("event = ?")
                params.append(event)
        if source:
            where.append("source LIKE ?")
            params.append(source + "%")
        sql = "SELECT * FROM app_logs"
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += " ORDER BY id DESC LIMIT ?"
        params.append(limit)
        with self.get_connection() as conn:
            out = []
            for row in conn.execute(sql, params).fetchall():
                d = dict(row)
                try:
                    d["details"] = json.loads(d["details"]) if d["details"] else None
                except (ValueError, TypeError):
                    pass
                out.append(d)
            return out

    def prune_logs(self, older_than_days: int) -> int:
        """Delete log entries older than N days. Returns rows deleted."""
        from datetime import datetime, timedelta, timezone

        cutoff = (
            datetime.now(timezone.utc) - timedelta(days=older_than_days)
        ).isoformat(timespec="seconds")
        with self.get_connection() as conn:
            cur = conn.execute("DELETE FROM app_logs WHERE created_at < ?", (cutoff,))
            conn.commit()
            return cur.rowcount

    # ── Fund constituents ───────────────────────────────────────────────────

    def replace_fund_constituents(
        self,
        asset_id: int,
        rows: Iterable[Dict[str, Any]],
        as_of: str,
        source: str = "pdt-xray",
    ) -> int:
        """Swap one fund's constituents for a new list, in one transaction.

        Args:
            asset_id: The fund.
            rows: Dicts with ``name``, ``weight_pct`` and optional ``isin``,
                ``kind``. Rows without a name or a positive weight are skipped.
            as_of: Date the list was read, ``YYYY-MM-DD``.
            source: Where it came from.

        Returns:
            The number of rows stored.
        """
        keep = [
            (
                asset_id,
                (r.get("isin") or None),
                str(r["name"]),
                r.get("kind"),
                float(r["weight_pct"]),
                as_of,
                source,
            )
            for r in rows
            if r.get("name") and float(r.get("weight_pct") or 0) > 0
        ]
        with self.get_connection() as conn:
            conn.execute(
                "DELETE FROM fund_constituents WHERE asset_id = ?", (asset_id,)
            )
            conn.executemany(
                """
                INSERT INTO fund_constituents
                    (asset_id, isin, name, kind, weight_pct, as_of, source)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                keep,
            )
            conn.commit()
        return len(keep)

    def list_fund_constituents(self, asset_id: Optional[int] = None) -> List[Dict]:
        """Stored constituents, of one fund or of all, largest weight first."""
        query = "SELECT * FROM fund_constituents"
        params: tuple = ()
        if asset_id is not None:
            query += " WHERE asset_id = ?"
            params = (asset_id,)
        query += " ORDER BY asset_id, weight_pct DESC, id"
        with self.get_connection() as conn:
            return [dict(r) for r in conn.execute(query, params).fetchall()]

    # ── Fund look-through profiles ──────────────────────────────────────────

    def get_fund_profile(self, asset_id: int) -> Optional[Dict]:
        """Get one fund profile by asset id. JSON columns are returned raw."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM fund_profiles WHERE asset_id = ?", (asset_id,)
            ).fetchone()
            return dict(row) if row else None

    def list_fund_profiles(self) -> List[Dict]:
        """Every fund profile, joined to its asset's symbol and name."""
        with self.get_connection() as conn:
            rows = conn.execute(
                """
                SELECT f.*, a.symbol, a.name, a.asset_type, a.ticker, a.exchange
                FROM fund_profiles f
                JOIN assets a ON a.id = f.asset_id
                ORDER BY a.symbol
                """
            ).fetchall()
            return [dict(r) for r in rows]

    def upsert_fund_profile(
        self,
        asset_id: int,
        benchmark_key: Optional[str],
        source: str,
        asset_class: str,
        regions: str,
        sectors: str,
        currency_hedged: int,
        hedge_currency: Optional[str],
        as_of: str,
        notes: Optional[str] = None,
        ongoing_charges_pct: Optional[float] = None,
    ) -> Dict:
        """Insert or replace a fund profile. Weight maps arrive as JSON text."""
        with self.get_connection() as conn:
            conn.execute(
                """
                INSERT INTO fund_profiles (
                    asset_id, benchmark_key, source, asset_class, regions,
                    sectors, currency_hedged, hedge_currency, as_of, notes,
                    ongoing_charges_pct, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(asset_id) DO UPDATE SET
                    benchmark_key = excluded.benchmark_key,
                    source = excluded.source,
                    asset_class = excluded.asset_class,
                    regions = excluded.regions,
                    sectors = excluded.sectors,
                    currency_hedged = excluded.currency_hedged,
                    hedge_currency = excluded.hedge_currency,
                    as_of = excluded.as_of,
                    notes = excluded.notes,
                    ongoing_charges_pct = excluded.ongoing_charges_pct,
                    updated_at = CURRENT_TIMESTAMP
                """,
                (
                    asset_id,
                    benchmark_key,
                    source,
                    asset_class,
                    regions,
                    sectors,
                    int(currency_hedged),
                    hedge_currency,
                    as_of,
                    notes,
                    ongoing_charges_pct,
                ),
            )
            conn.commit()
        return self.get_fund_profile(asset_id)

    def delete_fund_profile(self, asset_id: int) -> bool:
        """Delete a fund profile. Returns False when there was none."""
        with self.get_connection() as conn:
            cur = conn.execute(
                "DELETE FROM fund_profiles WHERE asset_id = ?", (asset_id,)
            )
            conn.commit()
            return cur.rowcount > 0

    # ── App settings (persistent key/value) ────────────────────────────────

    def _settings_query(self, sql: str, params: tuple = (), write: bool = False):
        """Run one statement on app_settings and return its rows.

        ``app_settings`` is created by ``_create_all_tables`` and the v21
        migration. Only a missing table is healed here (create it and retry);
        any other error propagates, so a locked or broken database is never
        read as "setting not set" — startup would then regenerate the VAPID
        keys and break every push subscription.
        """
        with self.get_connection() as conn:
            for attempt in (1, 2):
                try:
                    rows = conn.execute(sql, params).fetchall()
                    if write:
                        conn.commit()
                    return rows
                except sqlite3.OperationalError as e:
                    if attempt == 2 or "no such table" not in str(e):
                        raise
                    conn.execute(
                        """
                        CREATE TABLE IF NOT EXISTS app_settings (
                            key        TEXT PRIMARY KEY,
                            value      TEXT NOT NULL,
                            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
                        )
                        """
                    )
                    conn.commit()

    def get_setting(self, key: str) -> Optional[str]:
        """Return the stored value for *key*, or None if not set."""
        rows = self._settings_query(
            "SELECT value FROM app_settings WHERE key = ?", (key,)
        )
        return rows[0]["value"] if rows else None

    def set_setting(self, key: str, value: str) -> None:
        """Upsert a persistent app setting."""
        self._settings_query(
            """
            INSERT INTO app_settings (key, value, updated_at)
            VALUES (?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value,
                                           updated_at = CURRENT_TIMESTAMP
            """,
            (key, value),
            write=True,
        )

    def delete_setting(self, key: str) -> None:
        """Remove a persistent app setting (no-op when absent)."""
        self._settings_query(
            "DELETE FROM app_settings WHERE key = ?", (key,), write=True
        )

    # ── Snapshot-history repair mark ───────────────────────────────────────
    # A transaction written, edited or deleted with a date before today makes
    # every stored daily snapshot from that date on stale. The earliest such
    # date is kept in app_settings as "YYYY-MM-DD|<stamp>"; the next history
    # backfill recomputes from it and clears the mark only if it is unchanged
    # (the stamp changes on every mark), so an edit made during the rebuild is
    # never lost.
    HISTORY_DIRTY_KEY = "history_dirty_from"

    def mark_history_dirty(self, *days: Any) -> None:
        """Record that snapshots from the earliest of *days* on are stale.

        Dates from today on are ignored (today's snapshot is rewritten by the
        daily cron). Never raises: a failure is logged and the write that
        triggered it still succeeds.

        Args:
            days: transaction dates (``YYYY-MM-DD...`` strings or dates).
        """
        today = date.today().isoformat()
        valid = []
        for d in days:
            ds = str(d or "")[:10]
            try:
                datetime.strptime(ds, "%Y-%m-%d")
            except ValueError:
                continue
            if ds < today:
                valid.append(ds)
        if not valid:
            return
        value = f"{min(valid)}|{datetime.now(timezone.utc).isoformat()}"
        try:
            # One atomic upsert: keep the earlier date, always take the new
            # stamp, so concurrent marks can't overwrite an earlier date.
            self._settings_query(
                """
                INSERT INTO app_settings (key, value, updated_at)
                VALUES (?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(key) DO UPDATE SET
                    value = CASE
                        WHEN substr(excluded.value, 1, 10)
                             < substr(app_settings.value, 1, 10)
                        THEN excluded.value
                        ELSE substr(app_settings.value, 1, 10)
                             || substr(excluded.value, 11)
                    END,
                    updated_at = CURRENT_TIMESTAMP
                """,
                (self.HISTORY_DIRTY_KEY, value),
                write=True,
            )
        except Exception as e:  # noqa: BLE001
            self.logger.warning(f"Could not mark snapshot history dirty: {e}")

    def get_history_dirty(self) -> Optional[Dict[str, str]]:
        """The pending repair mark as ``{"from": date, "raw": stored value}``."""
        raw = self.get_setting(self.HISTORY_DIRTY_KEY)
        if not raw:
            return None
        return {"from": raw[:10], "raw": raw}

    def clear_history_dirty(self, raw: str) -> bool:
        """Clear the repair mark only if it still holds *raw*.

        Returns:
            True when the mark was cleared, False when a newer mark arrived.
        """
        rows = self._settings_query(
            "DELETE FROM app_settings WHERE key = ? AND value = ? RETURNING key",
            (self.HISTORY_DIRTY_KEY, raw),
            write=True,
        )
        return bool(rows)

    def list_settings(self, prefix: str) -> Dict[str, str]:
        """Return every setting whose key starts with *prefix* as {key: value}."""
        rows = self._settings_query(
            "SELECT key, value FROM app_settings "
            "WHERE key LIKE ? ESCAPE '\\' ORDER BY key",
            (_like_prefix(prefix),),
        )
        return {r["key"]: r["value"] for r in rows}

    # ── Web Push subscriptions ─────────────────────────────────────────────

    def add_push_subscription(self, endpoint: str, p256dh: str, auth: str) -> None:
        """Upsert a push subscription by endpoint."""
        with self.get_connection() as conn:
            conn.execute(
                """INSERT INTO push_subscriptions (endpoint, p256dh, auth)
                   VALUES (?, ?, ?)
                   ON CONFLICT(endpoint) DO UPDATE SET
                       p256dh = excluded.p256dh,
                       auth = excluded.auth""",
                (endpoint, p256dh, auth),
            )
            conn.commit()

    def delete_push_subscription(self, endpoint: str) -> None:
        """Remove a push subscription by endpoint."""
        with self.get_connection() as conn:
            conn.execute(
                "DELETE FROM push_subscriptions WHERE endpoint = ?", (endpoint,)
            )
            conn.commit()

    def get_push_subscriptions(self) -> List[Dict]:
        """Return all stored push subscriptions."""
        with self.get_connection() as conn:
            rows = conn.execute(
                "SELECT endpoint, p256dh, auth FROM push_subscriptions"
            ).fetchall()
            return [dict(r) for r in rows]

    # ── Price-update run history (Diagnostics) ─────────────────────────────

    def record_price_update_run(
        self,
        started_at: str,
        duration_seconds: float,
        updated_count: int,
        skipped_count: int,
        error_count: int,
        skipped_symbols: Optional[List[str]] = None,
        error_symbols: Optional[List[str]] = None,
        api_errors: Optional[List[str]] = None,
        source: str = "cron",
    ) -> int:
        """Persist the outcome of one price-update run. Lists stored as JSON."""
        import json

        with self.get_connection() as conn:
            cur = conn.execute(
                "INSERT INTO price_update_runs (started_at, duration_seconds, "
                "source, updated_count, skipped_count, error_count, "
                "skipped_symbols, error_symbols, api_errors) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    started_at,
                    duration_seconds,
                    source,
                    updated_count,
                    skipped_count,
                    error_count,
                    json.dumps(skipped_symbols or []),
                    json.dumps(error_symbols or []),
                    json.dumps(api_errors or []),
                ),
            )
            conn.commit()
            return cur.lastrowid

    def get_price_update_runs(self, limit: int = 20) -> List[Dict]:
        """Most-recent price-update runs first, with JSON lists decoded."""
        import json

        with self.get_connection() as conn:
            rows = conn.execute(
                "SELECT * FROM price_update_runs ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
            out = []
            for r in rows:
                d = dict(r)
                for k in ("skipped_symbols", "error_symbols", "api_errors"):
                    try:
                        d[k] = json.loads(d.get(k) or "[]")
                    except (ValueError, TypeError):
                        d[k] = []
                out.append(d)
            return out

    # ── Manual assets & liabilities (off-brokerage net worth) ──────────────

    def get_manual_assets(self) -> List[Dict]:
        """All manual assets/liabilities, newest first."""
        with self.get_connection() as conn:
            rows = conn.execute(
                "SELECT * FROM manual_assets ORDER BY is_liability, id"
            ).fetchall()
            return [dict(r) for r in rows]

    def create_manual_asset(
        self,
        name: str,
        category: str = "other",
        amount: float = 0.0,
        currency: str = "EUR",
        is_liability: bool = False,
        notes: Optional[str] = None,
        as_of: Optional[str] = None,
    ) -> int:
        # as_of is the date the amount was last confirmed; default is today
        as_of = as_of or date.today().isoformat()
        with self.get_connection() as conn:
            cur = conn.execute(
                "INSERT INTO manual_assets (name, category, amount, currency, "
                "is_liability, notes, as_of) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    name,
                    category,
                    amount,
                    currency,
                    1 if is_liability else 0,
                    notes,
                    as_of,
                ),
            )
            conn.commit()
            return cur.lastrowid

    def update_manual_asset(self, asset_id: int, **fields: Any) -> bool:
        allowed = {
            "name",
            "category",
            "amount",
            "currency",
            "is_liability",
            "notes",
            "as_of",
        }
        sets = {k: v for k, v in fields.items() if k in allowed and v is not None}
        if not sets:
            return False
        if "is_liability" in sets:
            sets["is_liability"] = 1 if sets["is_liability"] else 0
        cols = ", ".join(f"{k} = ?" for k in sets)
        with self.get_connection() as conn:
            cur = conn.execute(
                f"UPDATE manual_assets SET {cols}, updated_at = CURRENT_TIMESTAMP "
                "WHERE id = ?",
                (*sets.values(), asset_id),
            )
            conn.commit()
            return cur.rowcount > 0

    def delete_manual_asset(self, asset_id: int) -> bool:
        with self.get_connection() as conn:
            cur = conn.execute("DELETE FROM manual_assets WHERE id = ?", (asset_id,))
            conn.commit()
            return cur.rowcount > 0

    # ── Loans ───────────────────────────────────────────────────────────────

    _LOAN_FIELDS = {
        "name",
        "lender",
        "principal",
        "currency",
        "annual_rate_pct",
        "rate_as_of",
        "balance_as_of",
        "start_date",
        "term_months",
        "extra_payment_eur",
        "notes",
    }

    def create_loan(
        self,
        name: str,
        principal: float,
        annual_rate_pct: float,
        start_date: str,
        term_months: int,
        currency: str = "EUR",
        lender: Optional[str] = None,
        rate_as_of: Optional[str] = None,
        balance_as_of: Optional[float] = None,
        extra_payment_eur: float = 0.0,
        notes: Optional[str] = None,
    ) -> int:
        """Create a loan and return its id."""
        with self.get_connection() as conn:
            cur = conn.execute(
                "INSERT INTO loans (name, lender, principal, currency, "
                "annual_rate_pct, rate_as_of, balance_as_of, start_date, "
                "term_months, extra_payment_eur, notes) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    name,
                    lender,
                    principal,
                    currency,
                    annual_rate_pct,
                    rate_as_of,
                    balance_as_of,
                    start_date,
                    term_months,
                    extra_payment_eur,
                    notes,
                ),
            )
            conn.commit()
            return cur.lastrowid

    def get_loans(self) -> List[Dict]:
        """All loans in creation order."""
        with self.get_connection() as conn:
            rows = conn.execute("SELECT * FROM loans ORDER BY id").fetchall()
            return [dict(r) for r in rows]

    def get_loan(self, loan_id: int) -> Optional[Dict]:
        """One loan, or None."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM loans WHERE id = ?", (loan_id,)
            ).fetchone()
            return dict(row) if row else None

    def update_loan(self, loan_id: int, **fields: Any) -> bool:
        """Update known loan columns; unknown fields are ignored.

        ``None`` is ignored except for the nullable columns ``lender``,
        ``rate_as_of``, ``balance_as_of`` and ``notes``, where an explicit
        ``None`` is written as NULL.
        """
        return self._update_row(
            "loans",
            loan_id,
            self._LOAN_FIELDS,
            fields,
            nullable={"lender", "rate_as_of", "balance_as_of", "notes"},
        )

    def delete_loan(self, loan_id: int) -> bool:
        """Delete a loan; True when a row was removed."""
        with self.get_connection() as conn:
            cur = conn.execute("DELETE FROM loans WHERE id = ?", (loan_id,))
            conn.commit()
            return cur.rowcount > 0

    # ── Loan rate periods ───────────────────────────────────────────────────

    _RATE_PERIOD_FIELDS = {"from_date", "annual_rate_pct", "balance_eur", "note"}

    def get_loan_rate_periods(self, loan_id: int) -> List[Dict]:
        """Rate periods of a loan, oldest first."""
        with self.get_connection() as conn:
            rows = conn.execute(
                "SELECT * FROM loan_rate_periods WHERE loan_id = ? "
                "ORDER BY from_date",
                (loan_id,),
            ).fetchall()
            return [dict(r) for r in rows]

    def get_loan_rate_period(self, period_id: int) -> Optional[Dict]:
        """One rate period, or None."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM loan_rate_periods WHERE id = ?", (period_id,)
            ).fetchone()
            return dict(row) if row else None

    def create_loan_rate_period(
        self,
        loan_id: int,
        from_date: str,
        annual_rate_pct: float,
        balance_eur: Optional[float] = None,
        note: Optional[str] = None,
    ) -> int:
        """Create a rate period and return its id.

        The caller checks for a duplicate ``from_date`` first: a violated
        UNIQUE constraint surfaces as ``DatabaseError``.
        """
        with self.get_connection() as conn:
            cur = conn.execute(
                "INSERT INTO loan_rate_periods "
                "(loan_id, from_date, annual_rate_pct, balance_eur, note) "
                "VALUES (?, ?, ?, ?, ?)",
                (loan_id, from_date, annual_rate_pct, balance_eur, note),
            )
            conn.commit()
            return cur.lastrowid

    def update_loan_rate_period(self, period_id: int, **fields: Any) -> bool:
        """Update rate-period columns; ``None`` clears ``balance_eur``/``note``."""
        return self._update_row(
            "loan_rate_periods",
            period_id,
            self._RATE_PERIOD_FIELDS,
            fields,
            nullable={"balance_eur", "note"},
        )

    def delete_loan_rate_period(self, period_id: int) -> bool:
        """Delete a rate period; True when a row was removed."""
        with self.get_connection() as conn:
            cur = conn.execute(
                "DELETE FROM loan_rate_periods WHERE id = ?", (period_id,)
            )
            conn.commit()
            return cur.rowcount > 0

    # ── Planned items (future one-offs for the forecast) ────────────────────

    _PLANNED_FIELDS = {
        "date",
        "description",
        "amount",
        "currency",
        "kind",
        "portfolio_id",
        "done",
        "notes",
    }

    def create_planned_item(
        self,
        date: str,
        description: str,
        amount: float,
        kind: str,
        currency: str = "EUR",
        portfolio_id: Optional[int] = None,
        notes: Optional[str] = None,
    ) -> int:
        """Create a planned item and return its id.

        The caller validates the sign against ``kind``; a violated CHECK
        surfaces as ``DatabaseError``.
        """
        with self.get_connection() as conn:
            cur = conn.execute(
                "INSERT INTO planned_items "
                "(date, description, amount, currency, kind, portfolio_id, notes) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (date, description, amount, currency, kind, portfolio_id, notes),
            )
            conn.commit()
            return cur.lastrowid

    def get_planned_item(self, item_id: int) -> Optional[Dict]:
        """One planned item, or None."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM planned_items WHERE id = ?", (item_id,)
            ).fetchone()
            return dict(row) if row else None

    def list_planned_items(self, include_done: bool = False) -> List[Dict]:
        """Planned items by date; done ones only when asked for."""
        sql = "SELECT * FROM planned_items"
        if not include_done:
            sql += " WHERE done = 0"
        with self.get_connection() as conn:
            rows = conn.execute(sql + " ORDER BY date, id").fetchall()
            return [dict(r) for r in rows]

    def update_planned_item(self, item_id: int, **fields) -> bool:
        """Update planned-item columns; ``None`` clears ``portfolio_id``/``notes``."""
        return self._update_row(
            "planned_items",
            item_id,
            self._PLANNED_FIELDS,
            fields,
            nullable={"portfolio_id", "notes"},
        )

    def delete_planned_item(self, item_id: int) -> bool:
        """Delete a planned item; True when a row was removed."""
        with self.get_connection() as conn:
            cur = conn.execute("DELETE FROM planned_items WHERE id = ?", (item_id,))
            conn.commit()
            return cur.rowcount > 0

    # ── Utility bills (electricity, gas, water; v51) ────────────────────────

    _UTILITY_BILL_FIELDS = (
        "kind",
        "supplier",
        "invoice_ref",
        "issued_on",
        "due_on",
        "period_start",
        "period_end",
        "usage",
        "unit",
        "usage_lines",
        "variable_eur",
        "fixed_eur",
        "tax_eur",
        "other_eur",
        "total_eur",
        "source",
        "notes",
    )
    _UTILITY_BILL_NULLABLE = {
        "invoice_ref",
        "issued_on",
        "due_on",
        "usage_lines",
        "variable_eur",
        "fixed_eur",
        "tax_eur",
        "other_eur",
        "notes",
    }

    def create_utility_bill(self, **fields) -> int:
        """Store a bill and return its id (``usage_lines`` as a list)."""
        values = {k: fields[k] for k in self._UTILITY_BILL_FIELDS if k in fields}
        lines = values.get("usage_lines")
        values["usage_lines"] = json.dumps(lines) if lines else None
        cols = ", ".join(values)
        marks = ", ".join("?" for _ in values)
        with self.get_connection() as conn:
            cur = conn.execute(
                f"INSERT INTO utility_bills ({cols}) VALUES ({marks})",
                tuple(values.values()),
            )
            conn.commit()
            return cur.lastrowid

    def get_utility_bill(self, bill_id: int) -> Optional[Dict]:
        """One bill, or None."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM utility_bills WHERE id = ?", (bill_id,)
            ).fetchone()
            return self._decode_json_columns(row, ("usage_lines",)) if row else None

    def list_utility_bills(self, kind: Optional[str] = None) -> List[Dict]:
        """Bills by period, oldest first, with the linked bank row's figures.

        ``linked_date``, ``linked_portfolio_id``, ``linked_merchant`` and
        ``linked_account`` are None for a bill without a bank row.
        """
        sql = (
            "SELECT b.*, s.date AS linked_date, "
            "s.portfolio_id AS linked_portfolio_id, "
            "s.merchant AS linked_merchant, p.name AS linked_account "
            "FROM utility_bills b "
            "LEFT JOIN spending_transactions s ON s.id = b.spending_id "
            "LEFT JOIN portfolios p ON p.id = s.portfolio_id"
        )
        params: tuple = ()
        if kind is not None:
            sql += " WHERE b.kind = ?"
            params = (kind,)
        sql += " ORDER BY b.period_start, b.period_end, b.id"
        with self.get_connection() as conn:
            rows = conn.execute(sql, params).fetchall()
            return [self._decode_json_columns(r, ("usage_lines",)) for r in rows]

    def find_duplicate_utility_bill(
        self,
        kind: str,
        supplier: str,
        invoice_ref: Optional[str],
        period_start: str,
        period_end: str,
        exclude_id: Optional[int] = None,
    ) -> Optional[int]:
        """Id of the stored bill with the same number, or period without one."""
        sql = (
            "SELECT id FROM utility_bills WHERE kind = ? "
            "AND supplier = ? COLLATE NOCASE AND id != ? AND "
        )
        params: tuple = (kind, supplier, exclude_id or 0)
        if invoice_ref:
            sql += "invoice_ref = ?"
            params += (invoice_ref,)
        else:
            sql += "invoice_ref IS NULL AND period_start = ? AND period_end = ?"
            params += (period_start, period_end)
        with self.get_connection() as conn:
            row = conn.execute(sql, params).fetchone()
            return row["id"] if row else None

    def update_utility_bill(self, bill_id: int, **fields) -> bool:
        """Update bill columns; ``None`` clears the optional ones."""
        if "usage_lines" in fields:
            lines = fields["usage_lines"]
            fields["usage_lines"] = json.dumps(lines) if lines else None
        return self._update_row(
            "utility_bills",
            bill_id,
            set(self._UTILITY_BILL_FIELDS),
            fields,
            nullable=self._UTILITY_BILL_NULLABLE,
        )

    def set_utility_bill_link(
        self, bill_id: int, spending_id: Optional[int], link_source: Optional[str]
    ) -> bool:
        """Point a bill at its bank row, or clear the link."""
        with self.get_connection() as conn:
            cur = conn.execute(
                "UPDATE utility_bills SET spending_id = ?, link_source = ?, "
                "updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (spending_id, link_source, bill_id),
            )
            conn.commit()
            return cur.rowcount > 0

    def delete_utility_bill(self, bill_id: int) -> bool:
        """Delete a bill; True when a row was removed."""
        with self.get_connection() as conn:
            cur = conn.execute("DELETE FROM utility_bills WHERE id = ?", (bill_id,))
            conn.commit()
            return cur.rowcount > 0

    # ------------------------------------------------------------------
    # Net-worth snapshots, recurring resolutions, month closes (v47)
    # ------------------------------------------------------------------

    @staticmethod
    def _decode_json_columns(row: Any, columns: tuple) -> Dict:
        """Row as a dict with the named JSON text columns decoded."""
        out = dict(row)
        for col in columns:
            raw = out.get(col)
            out[col] = json.loads(raw) if raw else None
        return out

    def upsert_networth_snapshot(
        self,
        snapshot_date: str,
        net_worth_eur: float,
        investments_eur: float,
        cash_eur: float,
        property_eur: float,
        other_assets_eur: float,
        liabilities_eur: float,
        detail: Optional[Dict] = None,
        warnings: Optional[List] = None,
    ) -> None:
        """Store the balance sheet for a day; a second write that day replaces it."""
        with self.get_connection() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO networth_snapshots "
                "(snapshot_date, net_worth_eur, investments_eur, cash_eur, "
                "property_eur, other_assets_eur, liabilities_eur, detail, warnings) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    snapshot_date,
                    net_worth_eur,
                    investments_eur,
                    cash_eur,
                    property_eur,
                    other_assets_eur,
                    liabilities_eur,
                    json.dumps(detail if detail is not None else {}),
                    json.dumps(warnings if warnings is not None else []),
                ),
            )
            conn.commit()

    def get_networth_snapshot(self, snapshot_date: str) -> Optional[Dict]:
        """The snapshot of one day, JSON columns decoded, or None."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM networth_snapshots WHERE snapshot_date = ?",
                (snapshot_date,),
            ).fetchone()
        return self._decode_json_columns(row, ("detail", "warnings")) if row else None

    def list_networth_snapshots(
        self, start: Optional[str] = None, end: Optional[str] = None
    ) -> List[Dict]:
        """Snapshots oldest first, optionally within ``start``..``end`` inclusive."""
        clauses: List[str] = []
        params: List[Any] = []
        if start:
            clauses.append("snapshot_date >= ?")
            params.append(start)
        if end:
            clauses.append("snapshot_date <= ?")
            params.append(end)
        sql = "SELECT * FROM networth_snapshots"
        if clauses:
            sql += " WHERE " + " AND ".join(clauses)
        with self.get_connection() as conn:
            rows = conn.execute(sql + " ORDER BY snapshot_date", params).fetchall()
        return [self._decode_json_columns(r, ("detail", "warnings")) for r in rows]

    def delete_networth_snapshot(self, snapshot_date: str) -> bool:
        """Delete a day's snapshot; True when a row was removed."""
        with self.get_connection() as conn:
            cur = conn.execute(
                "DELETE FROM networth_snapshots WHERE snapshot_date = ?",
                (snapshot_date,),
            )
            conn.commit()
            return cur.rowcount > 0

    def set_recurring_resolution(
        self,
        portfolio_id: int,
        merchant: str,
        status: str,
        since: str,
        note: Optional[str] = None,
    ) -> None:
        """Mark a series cancelled or paid elsewhere (upsert on account+merchant).

        A violated status CHECK surfaces as ``DatabaseError``.
        """
        with self.get_connection() as conn:
            conn.execute(
                "INSERT INTO recurring_resolutions "
                "(portfolio_id, merchant, status, since, note) "
                "VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT (portfolio_id, merchant) DO UPDATE SET "
                "status = excluded.status, since = excluded.since, "
                "note = excluded.note, updated_at = CURRENT_TIMESTAMP",
                (portfolio_id, merchant, status, since, note),
            )
            conn.commit()

    def list_recurring_resolutions(
        self, portfolio_id: Optional[int] = None
    ) -> List[Dict]:
        """Resolutions, optionally for one bank account."""
        sql = "SELECT * FROM recurring_resolutions"
        params: List[Any] = []
        if portfolio_id is not None:
            sql += " WHERE portfolio_id = ?"
            params.append(portfolio_id)
        with self.get_connection() as conn:
            rows = conn.execute(sql + " ORDER BY portfolio_id, merchant", params)
            return [dict(r) for r in rows.fetchall()]

    def delete_recurring_resolution(self, portfolio_id: int, merchant: str) -> bool:
        """Clear a resolution; True when a row was removed."""
        with self.get_connection() as conn:
            cur = conn.execute(
                "DELETE FROM recurring_resolutions "
                "WHERE portfolio_id = ? AND merchant = ?",
                (portfolio_id, merchant),
            )
            conn.commit()
            return cur.rowcount > 0

    def upsert_month_close(
        self,
        month: str,
        figures: Optional[Dict],
        checklist: Optional[List],
        report_id: Optional[int] = None,
        notes: Optional[str] = None,
    ) -> None:
        """Store a month close; closing again replaces the row (new ``closed_at``)."""
        with self.get_connection() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO month_closes "
                "(month, closed_at, figures, checklist, report_id, notes) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (
                    month,
                    datetime.now(timezone.utc).isoformat(timespec="seconds"),
                    json.dumps(figures if figures is not None else {}),
                    json.dumps(checklist if checklist is not None else []),
                    report_id,
                    notes,
                ),
            )
            conn.commit()

    def get_month_close(self, month: str) -> Optional[Dict]:
        """The stored close of ``YYYY-MM``, JSON columns decoded, or None."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM month_closes WHERE month = ?", (month,)
            ).fetchone()
        return self._decode_json_columns(row, ("figures", "checklist")) if row else None

    def list_month_closes(self) -> List[Dict]:
        """All stored closes, oldest month first."""
        with self.get_connection() as conn:
            rows = conn.execute("SELECT * FROM month_closes ORDER BY month").fetchall()
        return [self._decode_json_columns(r, ("figures", "checklist")) for r in rows]

    def delete_month_close(self, month: str) -> bool:
        """Reopen a month; True when a row was removed."""
        with self.get_connection() as conn:
            cur = conn.execute("DELETE FROM month_closes WHERE month = ?", (month,))
            conn.commit()
            return cur.rowcount > 0

    def _update_row(
        self,
        table: str,
        row_id: int,
        allowed: set,
        fields: Dict,
        nullable: Optional[set] = None,
    ) -> bool:
        """Shared UPDATE for tables with an ``id`` and ``updated_at`` column.

        ``None`` values are skipped, except for columns named in ``nullable``,
        which are set to NULL.
        """
        nullable = nullable or set()
        sets = {
            k: v
            for k, v in fields.items()
            if k in allowed and (v is not None or k in nullable)
        }
        if not sets:
            return False
        cols = ", ".join(f"{k} = ?" for k in sets)
        with self.get_connection() as conn:
            cur = conn.execute(
                f"UPDATE {table} SET {cols}, updated_at = CURRENT_TIMESTAMP "
                "WHERE id = ?",
                (*sets.values(), row_id),
            )
            conn.commit()
            return cur.rowcount > 0

    # ── Account valuations (provider-reported account value) ────────────────

    def upsert_account_valuation(
        self,
        portfolio_id: int,
        provider: str,
        account_ref: str,
        value: float,
        cash: float,
        currency: str,
        as_of: str,
        fetched_at: str,
        last_error: Optional[str] = None,
    ) -> None:
        """Insert or replace the single valuation row of a portfolio."""
        with self.get_connection() as conn:
            conn.execute(
                "INSERT INTO account_valuations (portfolio_id, provider, "
                "account_ref, value, cash, currency, as_of, fetched_at, "
                "last_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(portfolio_id) DO UPDATE SET "
                "provider = excluded.provider, "
                "account_ref = excluded.account_ref, value = excluded.value, "
                "cash = excluded.cash, currency = excluded.currency, "
                "as_of = excluded.as_of, fetched_at = excluded.fetched_at, "
                "last_error = excluded.last_error",
                (
                    portfolio_id,
                    provider,
                    account_ref,
                    value,
                    cash,
                    currency,
                    as_of,
                    fetched_at,
                    last_error,
                ),
            )
            conn.commit()

    def get_account_valuations(self) -> List[Dict]:
        """All account valuation rows."""
        with self.get_connection() as conn:
            rows = conn.execute(
                "SELECT * FROM account_valuations ORDER BY portfolio_id"
            ).fetchall()
            return [dict(r) for r in rows]

    def get_account_valuation(self, portfolio_id: int) -> Optional[Dict]:
        """The valuation row of one portfolio, or None."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM account_valuations WHERE portfolio_id = ?",
                (portfolio_id,),
            ).fetchone()
            return dict(row) if row else None

    def delete_account_valuation(self, portfolio_id: int) -> bool:
        """Remove a portfolio's valuation row; True when one existed."""
        with self.get_connection() as conn:
            cur = conn.execute(
                "DELETE FROM account_valuations WHERE portfolio_id = ?",
                (portfolio_id,),
            )
            conn.commit()
            return cur.rowcount > 0

    # ── Retirement incomes ──────────────────────────────────────────────────

    _RETIREMENT_INCOME_FIELDS = {
        "name",
        "owner",
        "monthly_eur",
        "from_age",
        "to_age",
        "indexed",
        "source",
        "as_of",
        "notes",
    }

    def create_retirement_income(
        self,
        name: str,
        owner: str,
        monthly_eur: float,
        from_age: int,
        to_age: Optional[int] = None,
        indexed: int = 1,
        source: Optional[str] = None,
        as_of: Optional[str] = None,
        notes: Optional[str] = None,
    ) -> int:
        """Create a retirement income stream; ``owner`` is 'self' or 'partner'."""
        with self.get_connection() as conn:
            cur = conn.execute(
                "INSERT INTO retirement_incomes (name, owner, monthly_eur, "
                "from_age, to_age, indexed, source, as_of, notes) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    name,
                    owner,
                    monthly_eur,
                    from_age,
                    to_age,
                    1 if indexed else 0,
                    source,
                    as_of,
                    notes,
                ),
            )
            conn.commit()
            return cur.lastrowid

    def get_retirement_incomes(self) -> List[Dict]:
        """All retirement income streams in creation order."""
        with self.get_connection() as conn:
            rows = conn.execute(
                "SELECT * FROM retirement_incomes ORDER BY id"
            ).fetchall()
            return [dict(r) for r in rows]

    def update_retirement_income(self, income_id: int, **fields: Any) -> bool:
        """Update known income columns; unknown fields are ignored.

        ``None`` is ignored except for the nullable columns ``to_age``,
        ``source``, ``as_of`` and ``notes``, where an explicit ``None`` is
        written as NULL.
        """
        if "indexed" in fields and fields["indexed"] is not None:
            fields["indexed"] = 1 if fields["indexed"] else 0
        return self._update_row(
            "retirement_incomes",
            income_id,
            self._RETIREMENT_INCOME_FIELDS,
            fields,
            nullable={"to_age", "source", "as_of", "notes"},
        )

    def delete_retirement_income(self, income_id: int) -> bool:
        """Delete an income stream; True when a row was removed."""
        with self.get_connection() as conn:
            cur = conn.execute(
                "DELETE FROM retirement_incomes WHERE id = ?", (income_id,)
            )
            conn.commit()
            return cur.rowcount > 0

    # ── Wealth scenarios (saved Wealth Simulator inputs) ────────────────────

    _WEALTH_SCENARIO_FIELDS = {
        "name",
        "description",
        "params",
        "baseline_date",
        "baseline_net_worth_eur",
    }

    def create_wealth_scenario(
        self,
        name: str,
        params: str,
        baseline_date: str,
        baseline_net_worth_eur: Optional[float] = None,
        description: Optional[str] = None,
        is_primary: bool = False,
    ) -> int:
        """Save a scenario; ``params`` is the JSON-encoded simulator inputs.

        Raises ``ValueError`` when the name is already taken. A primary
        scenario demotes the current one.
        """
        # get_connection() wraps any exception in DatabaseError, so the
        # duplicate name is checked first and reported outside the block.
        if self._wealth_scenario_name_taken(name):
            raise ValueError(f"A scenario named '{name}' already exists")
        with self.get_connection() as conn:
            if is_primary:
                conn.execute("UPDATE wealth_scenarios SET is_primary = 0")
            cur = conn.execute(
                "INSERT INTO wealth_scenarios (name, description, is_primary, "
                "params, baseline_date, baseline_net_worth_eur) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (
                    name,
                    description,
                    1 if is_primary else 0,
                    params,
                    baseline_date,
                    baseline_net_worth_eur,
                ),
            )
            conn.commit()
            return cur.lastrowid

    def _wealth_scenario_name_taken(
        self, name: str, except_id: Optional[int] = None
    ) -> bool:
        """True when another scenario already uses ``name``."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT id FROM wealth_scenarios WHERE name = ? "
                "AND (? IS NULL OR id != ?)",
                (name, except_id, except_id),
            ).fetchone()
            return row is not None

    def get_wealth_scenarios(self) -> List[Dict]:
        """All saved scenarios, the primary one first, then by name."""
        with self.get_connection() as conn:
            rows = conn.execute(
                "SELECT * FROM wealth_scenarios "
                "ORDER BY is_primary DESC, name COLLATE NOCASE"
            ).fetchall()
            return [dict(r) for r in rows]

    def get_wealth_scenario(self, scenario_id: int) -> Optional[Dict]:
        """One scenario row, or None."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM wealth_scenarios WHERE id = ?", (scenario_id,)
            ).fetchone()
            return dict(row) if row else None

    def update_wealth_scenario(self, scenario_id: int, **fields: Any) -> bool:
        """Update known columns; ``description``/``baseline_net_worth_eur`` may be NULL.

        Raises ``ValueError`` when renaming onto an existing name.
        """
        new_name = fields.get("name")
        if new_name is not None and self._wealth_scenario_name_taken(
            new_name, except_id=scenario_id
        ):
            raise ValueError(f"A scenario named '{new_name}' already exists")
        return self._update_row(
            "wealth_scenarios",
            scenario_id,
            self._WEALTH_SCENARIO_FIELDS,
            fields,
            nullable={"description", "baseline_net_worth_eur"},
        )

    def set_primary_wealth_scenario(self, scenario_id: Optional[int]) -> bool:
        """Make one scenario the primary (shown on the dashboard); None clears it.

        Returns False when ``scenario_id`` does not exist (nothing changes).
        """
        with self.get_connection() as conn:
            if scenario_id is not None:
                exists = conn.execute(
                    "SELECT 1 FROM wealth_scenarios WHERE id = ?", (scenario_id,)
                ).fetchone()
                if not exists:
                    return False
            conn.execute("UPDATE wealth_scenarios SET is_primary = 0")
            if scenario_id is not None:
                conn.execute(
                    "UPDATE wealth_scenarios SET is_primary = 1, "
                    "updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (scenario_id,),
                )
            conn.commit()
            return True

    def delete_wealth_scenario(self, scenario_id: int) -> bool:
        """Delete a scenario; True when a row was removed."""
        with self.get_connection() as conn:
            cur = conn.execute(
                "DELETE FROM wealth_scenarios WHERE id = ?", (scenario_id,)
            )
            conn.commit()
            return cur.rowcount > 0

    # ── Fixed Deposits ──────────────────────────────────────────────────────

    def create_fixed_deposit(
        self,
        name: str,
        principal: float,
        currency: str = "EUR",
        interest_rate: float = 0.0,
        start_date: str = "",
        maturity_date: str = "",
        portfolio_id: Optional[int] = None,
        notes: Optional[str] = None,
    ) -> int:
        """Create a fixed deposit record."""
        with self.get_connection() as conn:
            cur = conn.execute(
                """
                INSERT INTO fixed_deposits
                    (name, portfolio_id, principal, currency, interest_rate,
                     start_date, maturity_date, notes)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    name,
                    portfolio_id,
                    principal,
                    currency.upper(),
                    interest_rate,
                    start_date,
                    maturity_date,
                    notes,
                ),
            )
            conn.commit()
            return cur.lastrowid

    def get_fixed_deposit(self, deposit_id: int) -> Optional[Dict]:
        """Get a single fixed deposit by id."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM fixed_deposits WHERE id = ?", (deposit_id,)
            ).fetchone()
            return dict(row) if row else None

    def get_fixed_deposits(self, status: Optional[str] = None) -> List[Dict]:
        """List fixed deposits, optionally filtered by status."""
        with self.get_connection() as conn:
            if status:
                rows = conn.execute(
                    "SELECT * FROM fixed_deposits WHERE status = ? ORDER BY maturity_date",
                    (status,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM fixed_deposits ORDER BY maturity_date"
                ).fetchall()
            return [dict(r) for r in rows]

    def update_fixed_deposit(self, deposit_id: int, **fields: Any) -> bool:
        """Update fixed deposit fields."""
        valid = {
            "name",
            "portfolio_id",
            "principal",
            "currency",
            "interest_rate",
            "start_date",
            "maturity_date",
            "status",
            "interest_paid",
            "notes",
        }
        update = {k: v for k, v in fields.items() if k in valid}
        if not update:
            return False
        with self.get_connection() as conn:
            cols = ", ".join(f"{k} = ?" for k in update)
            vals = list(update.values()) + [deposit_id]
            cur = conn.execute(
                f"UPDATE fixed_deposits SET {cols}, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                vals,
            )
            conn.commit()
            return cur.rowcount > 0

    def delete_fixed_deposit(self, deposit_id: int) -> bool:
        """Delete a fixed deposit."""
        with self.get_connection() as conn:
            cur = conn.execute("DELETE FROM fixed_deposits WHERE id = ?", (deposit_id,))
            conn.commit()
            return cur.rowcount > 0

    # ── Monthly Cash Flow ──────────────────────────────────────────────────

    def get_monthly_cashflow(self) -> List[Dict]:
        """List all monthly cash flow entries ordered by id."""
        with self.get_connection() as conn:
            rows = conn.execute("SELECT * FROM monthly_cashflow ORDER BY id").fetchall()
            return [dict(r) for r in rows]

    def create_monthly_cashflow(
        self,
        label: str,
        category: str,
        amount: float,
        currency: str = "EUR",
        notes: Optional[str] = None,
    ) -> int:
        """Create a monthly cash flow entry, return new id."""
        with self.get_connection() as conn:
            cur = conn.execute(
                """
                INSERT INTO monthly_cashflow (label, category, amount, currency, notes)
                VALUES (?, ?, ?, ?, ?)
                """,
                (label, category, amount, currency.upper(), notes),
            )
            conn.commit()
            return cur.lastrowid

    def delete_monthly_cashflow(self, entry_id: int) -> bool:
        """Delete a monthly cash flow entry. Returns True if found."""
        with self.get_connection() as conn:
            cur = conn.execute("DELETE FROM monthly_cashflow WHERE id = ?", (entry_id,))
            conn.commit()
            return cur.rowcount > 0

    # ── Generic key/value cache ────────────────────────────────────────────

    def cache_get(self, key: str) -> Any:
        """Return the cached JSON value for *key*, or None if missing/expired."""
        import json
        import time

        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT value, expires_at FROM kv_cache WHERE key = ?", (key,)
            ).fetchone()
        if not row:
            return None
        if row["expires_at"] is not None and row["expires_at"] < time.time():
            return None
        try:
            return json.loads(row["value"])
        except (ValueError, TypeError):
            return None

    def cache_set(
        self, key: str, value: Any, ttl_seconds: Optional[float] = None
    ) -> None:
        """Cache *value* (JSON-serialisable) under *key* with an optional TTL."""
        import json
        import time

        expires = time.time() + ttl_seconds if ttl_seconds else None
        with self.get_connection() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO kv_cache (key, value, expires_at, created_at) "
                "VALUES (?, ?, ?, CURRENT_TIMESTAMP)",
                (key, json.dumps(value), expires),
            )
            conn.commit()

    def cache_delete(self, key: str) -> int:
        """Delete the one cache entry stored under exactly *key*."""
        with self.get_connection() as conn:
            cur = conn.execute("DELETE FROM kv_cache WHERE key = ?", (key,))
            conn.commit()
            return cur.rowcount

    def cache_clear(self, prefix: Optional[str] = None) -> int:
        """Delete cache entries (all, or those whose key starts with *prefix*).

        The prefix matches literally (LIKE wildcards are escaped). To drop a
        single key use ``cache_delete``: a prefix such as ``"x:1"`` also
        matches ``"x:10"``.
        """
        with self.get_connection() as conn:
            if prefix:
                cur = conn.execute(
                    "DELETE FROM kv_cache WHERE key LIKE ? ESCAPE '\\'",
                    (_like_prefix(prefix),),
                )
            else:
                cur = conn.execute("DELETE FROM kv_cache")
            conn.commit()
            return cur.rowcount

    def purge_expired_cache(self) -> int:
        """Delete expired cache rows and return how many were removed.

        ``cache_get`` already ignores expired entries on read, but never deletes
        them, so the table grows unbounded. Call this periodically (the daily
        price cron does) to reclaim the space.
        """
        import time

        with self.get_connection() as conn:
            cur = conn.execute(
                "DELETE FROM kv_cache "
                "WHERE expires_at IS NOT NULL AND expires_at < ?",
                (time.time(),),
            )
            conn.commit()
            return cur.rowcount

    # CRUD Operations for Users
    def create_user(
        self,
        username: str,
        email: str,
        password_hash: str,
        salt: str,
        full_name: Optional[str] = None,
    ) -> int:
        """Create a new user."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                INSERT INTO users (username, email, password_hash, salt, full_name)
                VALUES (?, ?, ?, ?, ?)
            """,
                (username, email, password_hash, salt, full_name),
            )
            conn.commit()
            return cursor.lastrowid

    def get_user(self, user_id: int) -> Optional[Dict]:
        """Get user by ID."""
        with self.get_connection() as conn:
            cursor = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,))
            row = cursor.fetchone()
            return dict(row) if row else None

    def get_user_by_username(self, username: str) -> Optional[Dict]:
        """Get user by username."""
        with self.get_connection() as conn:
            cursor = conn.execute("SELECT * FROM users WHERE username = ?", (username,))
            row = cursor.fetchone()
            return dict(row) if row else None

    def get_user_by_email(self, email: str) -> Optional[Dict]:
        """Get user by email."""
        with self.get_connection() as conn:
            cursor = conn.execute("SELECT * FROM users WHERE email = ?", (email,))
            row = cursor.fetchone()
            return dict(row) if row else None

    def update_user_password(self, user_id: int, password_hash: str, salt: str) -> bool:
        """Update user password."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                "UPDATE users SET password_hash = ?, salt = ? WHERE id = ?",
                (password_hash, salt, user_id),
            )
            conn.commit()
            return cursor.rowcount > 0

    def update_user_last_login(self, user_id: int) -> bool:
        """Update user's last login timestamp."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                "UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?",
                (user_id,),
            )
            conn.commit()
            return cursor.rowcount > 0

    def update_user(self, user_id: int, **kwargs: Any) -> bool:
        """Update user fields."""
        if not kwargs:
            return False

        valid_fields = {"username", "email", "full_name", "is_active"}
        update_fields = {k: v for k, v in kwargs.items() if k in valid_fields}

        if not update_fields:
            return False

        with self.get_connection() as conn:
            set_clause = ", ".join(f"{field} = ?" for field in update_fields.keys())
            values = list(update_fields.values()) + [user_id]

            cursor = conn.execute(f"UPDATE users SET {set_clause} WHERE id = ?", values)
            conn.commit()
            return cursor.rowcount > 0

    def delete_user(self, user_id: int) -> bool:
        """Delete user (soft delete by setting is_active = False)."""
        return self.update_user(user_id, is_active=False)

    # CRUD Operations for Entities
    def create_entity(
        self,
        name: str,
        entity_type: str,
        user_id: int,
        website: Optional[str] = None,
        description: Optional[str] = None,
    ) -> int:
        """Create a new entity."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                INSERT INTO entities (name, entity_type, user_id, website, description)
                VALUES (?, ?, ?, ?, ?)
            """,
                (name, entity_type, user_id, website, description),
            )
            conn.commit()
            return cursor.lastrowid

    def get_entity(self, entity_id: int) -> Optional[Dict]:
        """Get entity by ID."""
        with self.get_connection() as conn:
            cursor = conn.execute("SELECT * FROM entities WHERE id = ?", (entity_id,))
            row = cursor.fetchone()
            return dict(row) if row else None

    def get_entity_by_name(self, name: str) -> Optional[Dict]:
        """Get entity by name."""
        with self.get_connection() as conn:
            cursor = conn.execute("SELECT * FROM entities WHERE name = ?", (name,))
            row = cursor.fetchone()
            return dict(row) if row else None

    def get_all_entities(
        self, active_only: bool = True, user_id: Optional[int] = None
    ) -> List[Dict]:
        """Get all entities."""
        with self.get_connection() as conn:
            query = "SELECT * FROM entities"
            params = []
            conditions = []

            if active_only:
                conditions.append("is_active = ?")
                params.append(True)

            if user_id is not None:
                conditions.append("user_id = ?")
                params.append(user_id)

            if conditions:
                query += " WHERE " + " AND ".join(conditions)

            query += " ORDER BY name"

            cursor = conn.execute(query, params)
            return [dict(row) for row in cursor.fetchall()]

    def update_entity(self, entity_id: int, **kwargs: Any) -> bool:
        """Update entity fields."""
        if not kwargs:
            return False

        valid_fields = {"name", "entity_type", "website", "description", "is_active"}
        update_fields = {k: v for k, v in kwargs.items() if k in valid_fields}

        if not update_fields:
            return False

        with self.get_connection() as conn:
            set_clause = ", ".join(f"{field} = ?" for field in update_fields.keys())
            values = list(update_fields.values()) + [entity_id]

            cursor = conn.execute(
                f"UPDATE entities SET {set_clause} WHERE id = ?", values
            )
            conn.commit()
            return cursor.rowcount > 0

    def delete_entity(self, entity_id: int) -> bool:
        """Delete entity (soft delete by setting is_active = False)."""
        return self.update_entity(entity_id, is_active=False)

    # CRUD Operations for Portfolios
    def create_portfolio(
        self,
        name: str,
        base_currency: str = "USD",
        entity_id: Optional[int] = None,
        description: Optional[str] = None,
        user_id: Optional[int] = None,
        account_type: str = "brokerage",
        is_managed: bool = False,
        exclude_from_performance: bool = False,
        custody_country: Optional[str] = None,
    ) -> int:
        """Create a new portfolio (a portfolio doubles as a broker/bank account).

        ``is_managed`` marks an account where someone else makes the trades (a
        robo-advisor): its holdings are tracked but never raise price signals.
        ``exclude_from_performance`` leaves it out of the return figures (TWR,
        IRR, risk) while it stays in net worth, holdings and tax.
        ``custody_country`` is where the account is held (ISO 3166-1 alpha-2);
        None means not set.
        """
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                INSERT INTO portfolios
                    (name, base_currency, entity_id, description, user_id,
                     account_type, is_managed, exclude_from_performance,
                     custody_country)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
                (
                    name,
                    base_currency,
                    entity_id,
                    description,
                    user_id,
                    account_type,
                    1 if is_managed else 0,
                    1 if exclude_from_performance else 0,
                    custody_country,
                ),
            )
            conn.commit()
            return cursor.lastrowid

    def get_portfolio(self, portfolio_id: int) -> Optional[Dict]:
        """Get portfolio by ID."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                SELECT p.*, e.name as entity_name, e.entity_type,
                       e.website AS entity_website
                FROM portfolios p
                LEFT JOIN entities e ON p.entity_id = e.id
                WHERE p.id = ?
            """,
                (portfolio_id,),
            )
            row = cursor.fetchone()
            return dict(row) if row else None

    def get_portfolio_by_name(self, name: str) -> Optional[Dict]:
        """Get portfolio by name."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                SELECT p.*, e.name as entity_name, e.entity_type,
                       e.website AS entity_website
                FROM portfolios p
                LEFT JOIN entities e ON p.entity_id = e.id
                WHERE p.name = ?
            """,
                (name,),
            )
            row = cursor.fetchone()
            return dict(row) if row else None

    def get_or_create_portfolio(
        self,
        name: str,
        base_currency: str = "EUR",
        description: Optional[str] = None,
        account_type: str = "brokerage",
    ) -> int:
        """Return the portfolio ID for *name*, creating it if it does not exist.

        Args:
            name: Portfolio / broker / bank-account name.
            base_currency: Currency used when creating a new portfolio.
            description: Description used only when creating a new portfolio.
            account_type: 'brokerage' or 'bank', used only when creating.

        Returns:
            int: Portfolio ID (existing or newly created).
        """
        existing = self.get_portfolio_by_name(name)
        if existing:
            return existing["id"]
        return self.create_portfolio(
            name=name,
            base_currency=base_currency,
            description=description or "Auto-created from import",
            account_type=account_type,
        )

    def get_all_portfolios(
        self, active_only: bool = True, user_id: Optional[int] = None
    ) -> List[Dict]:
        """Get all portfolios."""
        with self.get_connection() as conn:
            query = """
                SELECT p.*, e.name as entity_name, e.entity_type,
                       e.website AS entity_website
                FROM portfolios p
                LEFT JOIN entities e ON p.entity_id = e.id
            """
            params = []
            conditions = []

            if active_only:
                conditions.append("p.is_active = ?")
                params.append(True)

            if user_id is not None:
                conditions.append("p.user_id = ?")
                params.append(user_id)

            if conditions:
                query += " WHERE " + " AND ".join(conditions)

            query += " ORDER BY p.name"

            cursor = conn.execute(query, params)
            return [dict(row) for row in cursor.fetchall()]

    def update_portfolio(self, portfolio_id: int, **kwargs: Any) -> bool:
        """Update portfolio fields."""
        if not kwargs:
            return False

        valid_fields = {
            "name",
            "base_currency",
            "entity_id",
            "description",
            "website",
            "is_active",
            "is_managed",
            "exclude_from_performance",
            "custody_country",
        }
        update_fields = {k: v for k, v in kwargs.items() if k in valid_fields}
        for flag in ("is_managed", "exclude_from_performance"):
            if flag in update_fields:
                update_fields[flag] = 1 if update_fields[flag] else 0

        if not update_fields:
            return False

        with self.get_connection() as conn:
            set_clause = ", ".join(f"{field} = ?" for field in update_fields.keys())
            values = list(update_fields.values()) + [portfolio_id]

            cursor = conn.execute(
                f"UPDATE portfolios SET {set_clause} WHERE id = ?", values
            )
            conn.commit()
            return cursor.rowcount > 0

    def delete_portfolio(self, portfolio_id: int) -> bool:
        """Delete portfolio (soft delete by setting is_active = False)."""
        return self.update_portfolio(portfolio_id, is_active=False)

    def get_transactions_by_portfolio(self, portfolio_id: int) -> List[Dict]:
        """Get all transactions for a portfolio."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                f"""
                SELECT {self._TX_COLS}, p.name as portfolio_name
                FROM transactions t
                JOIN assets a ON t.asset_id = a.id
                LEFT JOIN portfolios p ON t.portfolio_id = p.id
                WHERE t.portfolio_id = ?
                ORDER BY t.transaction_date DESC
            """,
                (portfolio_id,),
            )
            return [dict(row) for row in cursor.fetchall()]

    # CRUD Operations for Assets
    def create_asset(
        self,
        symbol: str,
        name: str,
        asset_type: str,
        exchange: Optional[str] = None,
        currency: str = "USD",
        sector: Optional[str] = None,
        description: Optional[str] = None,
    ) -> int:
        """
        Create a new asset.

        Args:
            symbol: Asset symbol (e.g., 'AAPL')
            name: Asset name (e.g., 'Apple Inc.')
            asset_type: Type of asset
            exchange: Trading exchange
            currency: Asset currency
            sector: Asset sector
            description: Asset description

        Returns:
            int: ID of created asset
        """
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                INSERT INTO assets (symbol, name, asset_type, exchange, currency, sector, description)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
                (symbol, name, asset_type, exchange, currency, sector, description),
            )
            conn.commit()
            return cursor.lastrowid

    def get_asset(self, asset_id: int) -> Optional[Dict]:
        """Get asset by ID."""
        with self.get_connection() as conn:
            cursor = conn.execute("SELECT * FROM assets WHERE id = ?", (asset_id,))
            row = cursor.fetchone()
            return dict(row) if row else None

    def get_asset_by_symbol(self, symbol: str) -> Optional[Dict]:
        """Get asset by symbol, falling back to the ticker alias (case-insensitive)."""
        with self.get_connection() as conn:
            cursor = conn.execute("SELECT * FROM assets WHERE symbol = ?", (symbol,))
            row = cursor.fetchone()
            if row is None:
                cursor = conn.execute(
                    "SELECT * FROM assets WHERE ticker = ? COLLATE NOCASE", (symbol,)
                )
                row = cursor.fetchone()
            return dict(row) if row else None

    def get_asset_by_name(self, name: str) -> Optional[Dict]:
        """Get asset by exact name match (case-insensitive). Returns the record with an
        ISIN-style symbol (12 chars) preferentially so CSV/LLM imports resolve to the
        canonical record rather than creating a name-keyed duplicate."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                "SELECT * FROM assets WHERE name = ? COLLATE NOCASE ORDER BY LENGTH(symbol) DESC LIMIT 1",
                (name,),
            )
            row = cursor.fetchone()
            if row:
                return dict(row)
            # No exact match: compare names without legal-form suffixes, so
            # "Example Bank NV" finds a stored "EXAMPLE BANK"
            key = normalize_asset_name(name)
            if not key:
                return None
            matches = [
                dict(r)
                for r in conn.execute("SELECT * FROM assets")
                if normalize_asset_name(r["name"]) == key
            ]
        # Prefer the one ISIN-keyed record; anything else ambiguous is no match
        isin_keyed = [m for m in matches if len(m.get("symbol") or "") == 12]
        if len(isin_keyed) == 1:
            return isin_keyed[0]
        return matches[0] if len(matches) == 1 else None

    def get_all_assets(self, active_only: bool = True) -> List[Dict]:
        """Get all assets."""
        with self.get_connection() as conn:
            query = "SELECT * FROM assets"
            params = []
            if active_only:
                query += " WHERE is_active = ?"
                params.append(True)
            query += " ORDER BY symbol"

            cursor = conn.execute(query, params)
            return [dict(row) for row in cursor.fetchall()]

    def update_asset(self, asset_id: int, **kwargs: Any) -> bool:
        """Update asset fields."""
        if not kwargs:
            return False

        valid_fields = {
            "name",
            "asset_type",
            "exchange",
            "currency",
            "sector",
            "description",
            "is_active",
            "auto_price",
            "ticker",
        }
        update_fields = {k: v for k, v in kwargs.items() if k in valid_fields}

        if not update_fields:
            return False

        with self.get_connection() as conn:
            set_clause = ", ".join(f"{field} = ?" for field in update_fields.keys())
            values = list(update_fields.values()) + [asset_id]

            cursor = conn.execute(
                f"UPDATE assets SET {set_clause} WHERE id = ?", values
            )
            conn.commit()
            return cursor.rowcount > 0

    def delete_asset(self, asset_id: int) -> bool:
        """Delete asset (soft delete by setting is_active = False)."""
        return self.update_asset(asset_id, is_active=False)

    # CRUD Operations for Transactions
    def find_duplicate_transaction(
        self,
        asset_id: int,
        transaction_type: str,
        quantity: float,
        price: float,
        transaction_date: str,
        portfolio_id: Optional[int] = None,
        exclude_ids: Optional[Set[int]] = None,
    ) -> Optional[Dict]:
        """Return an existing transaction that matches on all key fields, or None.

        Used before inserting to detect accidental re-imports. Matches on
        asset_id, type, quantity (±0.0001), price (±0.001%), portfolio, and date.

        Date matching is time-aware: it always matches on the calendar date, and
        *additionally* requires the same time-of-day only when BOTH the incoming
        row and the existing one carry a time component. That way two genuinely
        distinct same-day trades (different times) aren't treated as duplicates,
        while date-only data keeps matching on the date alone.

        Dividends and interest match on their cash amount (quantity x price,
        ±0.01) rather than on quantity and price separately. Buys and sells
        match on quantity (±0.0001) and price (±0.001%), or, when two import
        paths round the price differently (the Indexa API quotes 3 decimals, the
        CSV gives total / quantity), on a price within 0.1% whose cash amount
        is within ±0.01. The match ignores which path wrote the stored row.

        ``exclude_ids`` skips those rows: an import passes the ids it has
        already matched or inserted, so each stored row matches at most one
        incoming row and rows of one import are never compared with each other.
        """
        inc = str(transaction_date or "").replace("T", " ")
        inc_date = inc[:10]
        inc_time = inc[11:].strip()
        # A dividend or interest payment is one cash amount, which parsers
        # store either as 1 x amount or as shares x per-share amount. Compare
        # the cash (quantity x price) so both forms match each other.
        cash = quantity * price
        if str(transaction_type).lower() in ("dividend", "interest"):
            amount_clause = "ABS(quantity * price - ?) <= ?"
            amount_params: tuple = (cash, CASH_MATCH_TOLERANCE)
        else:
            # A zero price (dust sales) has no ratio, so match it exactly;
            # NULLIF alone made such a row never a duplicate. The third branch
            # accepts a price rounded differently by another import path as
            # long as the cash amount agrees to the cent.
            amount_clause = (
                "ABS(quantity - ?) < 0.0001"
                " AND (ABS((price - ?) / NULLIF(price, 0)) < 0.00001"
                " OR (price = 0 AND ? = 0)"
                " OR (ABS((price - ?) / NULLIF(price, 0)) < 0.001"
                " AND ABS(quantity * price - ?) <= ?))"
            )
            amount_params = (
                quantity,
                price,
                price,
                price,
                cash,
                CASH_MATCH_TOLERANCE,
            )
        with self.get_connection() as conn:
            cursor = conn.execute(
                f"""
                SELECT id, transaction_date, transaction_type, quantity, price, portfolio_id
                FROM transactions
                WHERE asset_id = ?
                  AND transaction_type = ?
                  AND substr(transaction_date, 1, 10) = ?
                  AND {amount_clause}
                  AND (portfolio_id IS ? OR portfolio_id = ?)
                """,
                (
                    asset_id,
                    transaction_type,
                    inc_date,
                    *amount_params,
                    portfolio_id,
                    portfolio_id,
                ),
            )
            for row in cursor.fetchall():
                if exclude_ids and row["id"] in exclude_ids:
                    continue
                cand = str(row["transaction_date"] or "").replace("T", " ")
                cand_time = cand[11:].strip()
                # Only the date matched so far; if both sides have a time, it
                # must also match for this to count as a duplicate.
                if inc_time and cand_time and inc_time != cand_time:
                    continue
                return dict(row)
            return None

    def create_transaction(
        self,
        asset_id: int,
        transaction_type: str,
        quantity: float,
        price: float,
        total_amount: float,
        transaction_date: str,
        portfolio_id: Optional[int] = None,
        fees: float = 0,
        tax: float = 0,
        currency: Optional[str] = None,
        description: Optional[str] = None,
        user_id: Optional[int] = None,
    ) -> int:
        """Create a new transaction."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                INSERT INTO transactions (asset_id, portfolio_id, transaction_type, quantity, price,
                                        total_amount, fees, tax, currency, transaction_date, description, user_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
                (
                    asset_id,
                    portfolio_id,
                    transaction_type,
                    quantity,
                    price,
                    total_amount,
                    fees,
                    tax,
                    currency,
                    transaction_date,
                    description,
                    user_id,
                ),
            )
            conn.commit()
        self.mark_history_dirty(transaction_date)
        return cursor.lastrowid

    # Explicit column list for transaction queries so COALESCE(t.currency, a.currency)
    # is not shadowed by t.* (sqlite3.Row dict uses the first occurrence of a column name).
    _TX_COLS = """
        t.id, t.asset_id, t.portfolio_id, t.user_id,
        t.transaction_type, t.quantity, t.price, t.total_amount,
        t.fees, t.tax, t.transaction_date, t.description,
        t.created_at, t.updated_at,
        a.symbol, a.name,
        COALESCE(t.currency, a.currency) AS currency
    """

    def get_transaction(self, transaction_id: int) -> Optional[Dict]:
        """Get transaction by ID."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                f"""
                SELECT {self._TX_COLS}
                FROM transactions t
                JOIN assets a ON t.asset_id = a.id
                WHERE t.id = ?
            """,
                (transaction_id,),
            )
            row = cursor.fetchone()
            return dict(row) if row else None

    def get_transactions_by_asset(self, asset_id: int) -> List[Dict]:
        """Get all transactions for an asset."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                f"""
                SELECT {self._TX_COLS}, p.name as portfolio_name
                FROM transactions t
                JOIN assets a ON t.asset_id = a.id
                LEFT JOIN portfolios p ON t.portfolio_id = p.id
                WHERE t.asset_id = ?
                ORDER BY t.transaction_date DESC
            """,
                (asset_id,),
            )
            return [dict(row) for row in cursor.fetchall()]

    def get_all_transactions(
        self,
        limit: Optional[int] = None,
        user_id: Optional[int] = None,
        portfolio_id: Optional[int] = None,
    ) -> List[Dict]:
        """Get all transactions."""
        with self.get_connection() as conn:
            query = f"""
                SELECT {self._TX_COLS}, p.name as portfolio_name
                FROM transactions t
                JOIN assets a ON t.asset_id = a.id
                LEFT JOIN portfolios p ON t.portfolio_id = p.id
            """
            params = []
            conditions = []

            if user_id is not None:
                conditions.append("t.user_id = ?")
                params.append(user_id)

            if portfolio_id is not None:
                conditions.append("t.portfolio_id = ?")
                params.append(portfolio_id)

            if conditions:
                query += " WHERE " + " AND ".join(conditions)

            query += " ORDER BY t.transaction_date DESC"

            if limit:
                query += " LIMIT ?"
                params.append(limit)

            cursor = conn.execute(query, params)
            return [dict(row) for row in cursor.fetchall()]

    def update_transaction(self, transaction_id: int, **kwargs: Any) -> bool:
        """Update transaction fields."""
        if not kwargs:
            return False

        valid_fields = {
            "asset_id",
            "portfolio_id",
            "transaction_type",
            "quantity",
            "price",
            "total_amount",
            "fees",
            "tax",
            "currency",
            "transaction_date",
            "description",
        }
        update_fields = {k: v for k, v in kwargs.items() if k in valid_fields}

        if not update_fields:
            return False

        with self.get_connection() as conn:
            set_clause = ", ".join(f"{field} = ?" for field in update_fields.keys())
            values = list(update_fields.values()) + [transaction_id]

            before = conn.execute(
                "SELECT transaction_date FROM transactions WHERE id = ?",
                (transaction_id,),
            ).fetchone()
            cursor = conn.execute(
                f"UPDATE transactions SET {set_clause} WHERE id = ?", values
            )
            conn.commit()
            changed = cursor.rowcount > 0
        if changed:
            self.mark_history_dirty(
                before["transaction_date"] if before else None,
                update_fields.get("transaction_date"),
            )
        return changed

    def delete_transaction(self, transaction_id: int) -> bool:
        """Delete transaction."""
        with self.get_connection() as conn:
            before = conn.execute(
                "SELECT transaction_date FROM transactions WHERE id = ?",
                (transaction_id,),
            ).fetchone()
            cursor = conn.execute(
                "DELETE FROM transactions WHERE id = ?", (transaction_id,)
            )
            conn.commit()
            deleted = cursor.rowcount > 0
        if deleted and before:
            self.mark_history_dirty(before["transaction_date"])
        return deleted

    def delete_transactions_by_portfolio(self, portfolio_id: int) -> int:
        """Delete all transactions for a portfolio. Returns number of deleted rows."""
        with self.get_connection() as conn:
            first = conn.execute(
                "SELECT MIN(transaction_date) AS d FROM transactions "
                "WHERE portfolio_id = ?",
                (portfolio_id,),
            ).fetchone()
            cursor = conn.execute(
                "DELETE FROM transactions WHERE portfolio_id = ?",
                (portfolio_id,),
            )
            conn.commit()
            deleted = cursor.rowcount
        if deleted and first:
            self.mark_history_dirty(first["d"])
        return deleted

    def delete_bookings_by_portfolio(self, portfolio_id: int) -> int:
        """Delete all bookings for a portfolio. Returns number of deleted rows."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                "DELETE FROM bookings WHERE portfolio_id = ?",
                (portfolio_id,),
            )
            conn.commit()
            return cursor.rowcount

    # CRUD Operations for Bookings (deposits and withdrawals)

    def create_booking(
        self,
        date: str,
        action: str,
        amount: float,
        currency: str,
        portfolio_id: Optional[int] = None,
    ) -> int:
        """Create a new booking (deposit or withdrawal)."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                INSERT INTO bookings (portfolio_id, date, action, amount, currency)
                VALUES (?, ?, ?, ?, ?)
            """,
                (portfolio_id, date, action, amount, currency),
            )
            conn.commit()
            return cursor.lastrowid

    def find_duplicate_booking(
        self,
        date: str,
        action: str,
        amount: float,
        currency: str,
        portfolio_id: Optional[int] = None,
    ) -> Optional[Dict]:
        """Return an existing booking matching on date, action, amount (±0.001),
        currency and portfolio, or None. Used to detect re-imported cash moves.
        """
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                SELECT id, date, action, amount, currency, portfolio_id
                FROM bookings
                WHERE date = ?
                  AND action = ?
                  AND ABS(amount - ?) < 0.001
                  AND currency = ?
                  AND (portfolio_id IS ? OR portfolio_id = ?)
                LIMIT 1
                """,
                (date, action, amount, currency, portfolio_id, portfolio_id),
            )
            row = cursor.fetchone()
            return dict(row) if row else None

    def match_existing_bookings(
        self,
        rows: List[Dict],
        window_days: int = 3,
        exclude_ids: Optional[Set[int]] = None,
    ) -> List[Optional[Dict]]:
        """Match incoming bookings to ones already stored, one to one.

        Each row is a dict with ``date``, ``action``, ``amount``, ``currency``
        and ``portfolio_id``. Returns a list aligned with ``rows``: the matched
        existing booking (with ``match`` set to ``"exact"`` or ``"near"``) or
        None.

        A same-date booking with the same action, amount, currency and
        portfolio is an exact match. Failing that, one up to ``window_days``
        away is a near match, but only when its date lies inside the span of
        dates this import covers for that portfolio. Two sources can date the
        same transfer a day apart (operation vs value date); an import that
        covers the stored booking's date and has no row on that date is
        describing it under another date. A stored booking outside the span
        belongs to a period this import doesn't describe, so a same-amount row
        near it is a new deposit (e.g. a regular transfer every few days).

        Each stored booking matches at most one row, so two genuine identical
        deposits on one day are only treated as duplicates if both are stored.
        Rows are only compared with stored bookings, never with each other.

        Args:
            rows: Incoming bookings.
            window_days: Largest date gap for a near match.
            exclude_ids: Stored bookings that match no row (a preview already
                paired them with rows the user left out of this save).

        Returns:
            One matched booking dict or None per row.
        """
        spans: Dict[Any, List[str]] = {}
        for r in rows:
            d = str(r.get("date") or "")[:10]
            if not d:
                continue
            span = spans.setdefault(r.get("portfolio_id"), [d, d])
            span[0] = min(span[0], d)
            span[1] = max(span[1], d)

        candidates: List[List[Dict]] = []
        with self.get_connection() as conn:
            for r in rows:
                d = str(r.get("date") or "")[:10]
                if not d:
                    candidates.append([])
                    continue
                pid = r.get("portfolio_id")
                cursor = conn.execute(
                    """
                    SELECT id, date, action, amount, currency, portfolio_id,
                           ABS(julianday(date) - julianday(?)) AS gap
                    FROM bookings
                    WHERE action = ?
                      AND ABS(amount - ?) < 0.005
                      AND currency = ?
                      AND (portfolio_id IS ? OR portfolio_id = ?)
                      AND ABS(julianday(date) - julianday(?)) <= ?
                    ORDER BY gap, id
                    """,
                    (
                        d,
                        r.get("action"),
                        float(r.get("amount") or 0),
                        r.get("currency"),
                        pid,
                        pid,
                        d,
                        window_days,
                    ),
                )
                candidates.append([dict(c) for c in cursor.fetchall()])

        result: List[Optional[Dict]] = [None] * len(rows)
        used: Set[int] = set(exclude_ids or ())
        # Exact dates first, so a near match can't take a booking that another
        # row matches exactly.
        for i, cands in enumerate(candidates):
            for c in cands:
                if c["gap"] == 0 and c["id"] not in used:
                    used.add(c["id"])
                    result[i] = {**c, "match": "exact"}
                    break
        for i, cands in enumerate(candidates):
            if result[i] is not None:
                continue
            span = spans.get(rows[i].get("portfolio_id"))
            for c in cands:
                if c["id"] in used or not span:
                    continue
                if span[0] <= str(c["date"])[:10] <= span[1]:
                    used.add(c["id"])
                    result[i] = {**c, "match": "near"}
                    break
        return result

    def get_booking(self, booking_id: int) -> Optional[Dict]:
        """Get a booking by ID."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                SELECT b.*, p.name as portfolio_name
                FROM bookings b
                LEFT JOIN portfolios p ON b.portfolio_id = p.id
                WHERE b.id = ?
            """,
                (booking_id,),
            )
            row = cursor.fetchone()
            return dict(row) if row else None

    def get_all_bookings(self, portfolio_id: Optional[int] = None) -> List[Dict]:
        """Get all bookings, optionally filtered by portfolio."""
        with self.get_connection() as conn:
            query = """
                SELECT b.*, p.name as portfolio_name
                FROM bookings b
                LEFT JOIN portfolios p ON b.portfolio_id = p.id
            """
            params = []
            if portfolio_id is not None:
                query += " WHERE b.portfolio_id = ?"
                params.append(portfolio_id)
            query += " ORDER BY b.date DESC"
            cursor = conn.execute(query, params)
            return [dict(row) for row in cursor.fetchall()]

    def get_portfolio_date_ranges(self) -> Dict[int, Dict[str, str]]:
        """Per-portfolio first/last transaction, booking, and spending dates.

        Returns {portfolio_id: {first_transaction_date, last_transaction_date,
        first_booking_date, last_booking_date, first_spending_date,
        last_spending_date}}. Lets the Brokers page show what period each
        broker already covers (so you know what's left to import) — the
        spending columns are the bank-account equivalent, since bank
        portfolios never populate transactions/bookings.
        """
        out: Dict[int, Dict[str, str]] = {}
        with self.get_connection() as conn:
            for row in conn.execute(
                "SELECT portfolio_id, MIN(transaction_date) AS mn, "
                "MAX(transaction_date) AS mx FROM transactions "
                "WHERE portfolio_id IS NOT NULL GROUP BY portfolio_id"
            ):
                out.setdefault(row["portfolio_id"], {}).update(
                    first_transaction_date=row["mn"], last_transaction_date=row["mx"]
                )
            for row in conn.execute(
                "SELECT portfolio_id, MIN(date) AS mn, MAX(date) AS mx "
                "FROM bookings WHERE portfolio_id IS NOT NULL GROUP BY portfolio_id"
            ):
                out.setdefault(row["portfolio_id"], {}).update(
                    first_booking_date=row["mn"], last_booking_date=row["mx"]
                )
            for row in conn.execute(
                "SELECT portfolio_id, MIN(date) AS mn, MAX(date) AS mx "
                "FROM spending_transactions WHERE portfolio_id IS NOT NULL "
                "GROUP BY portfolio_id"
            ):
                out.setdefault(row["portfolio_id"], {}).update(
                    first_spending_date=row["mn"], last_spending_date=row["mx"]
                )
        return out

    def delete_booking(self, booking_id: int) -> bool:
        """Delete a booking by ID."""
        with self.get_connection() as conn:
            cursor = conn.execute("DELETE FROM bookings WHERE id = ?", (booking_id,))
            conn.commit()
            return cursor.rowcount > 0

    # CRUD Operations for Spending Transactions (categorized bank-account rows)

    def create_spending_transaction(
        self,
        portfolio_id: int,
        date: str,
        description: str,
        amount: float,
        currency: str = "EUR",
        category: str = "uncategorized",
        source: Optional[str] = None,
        balance: Optional[float] = None,
        merchant: Optional[str] = None,
    ) -> int:
        """Create a spending transaction.

        Args:
            amount: Signed amount — negative = money out, positive = money in
                (bank-statement convention, not the bookings Deposit/Withdrawal
                text convention).
            balance: Optional running account balance as of this transaction,
                from the bank statement's own balance column when present.
                Used by Net Worth to derive a bank account's current balance
                from the most recent row that has one — see
                `get_latest_bank_balance`.
            merchant: Cleaned merchant name; derived from description with
                normalize_merchant when omitted.
        """
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                INSERT INTO spending_transactions
                    (portfolio_id, date, description, amount, currency,
                     category, source, balance, merchant)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    portfolio_id,
                    date,
                    description,
                    amount,
                    currency.upper(),
                    category,
                    source,
                    balance,
                    (
                        merchant
                        if merchant is not None
                        else normalize_merchant(description)
                    ),
                ),
            )
            conn.commit()
            return cursor.lastrowid

    def find_duplicate_spending_transaction(
        self, portfolio_id: int, date: str, amount: float, description: str
    ) -> Optional[Dict]:
        """Return an existing spending row matching portfolio+date+amount+description, or None."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                SELECT id FROM spending_transactions
                WHERE portfolio_id = ? AND date = ?
                  AND ABS(amount - ?) < 0.001 AND description = ?
                LIMIT 1
                """,
                (portfolio_id, date, amount, description),
            )
            row = cursor.fetchone()
            return dict(row) if row else None

    _SPENDING_SORT_COLUMNS = {
        "date": "s.date",
        "portfolio_name": "p.name",
        "description": "s.description",
        "category": "s.category",
        "amount": "s.amount",
    }
    _SPENDING_SORT_DIRS = {"asc": "ASC", "desc": "DESC"}

    def _spending_where_clause(
        self,
        portfolio_id: Optional[int] = None,
        category: Optional[str] = None,
        categories: Optional[List[str]] = None,
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        is_transfer: Optional[bool] = None,
        amount_sign: Optional[str] = None,
        min_abs_amount: Optional[float] = None,
        q: Optional[str] = None,
        transfer_linked: Optional[bool] = None,
        one_off: Optional[bool] = None,
    ):
        """Shared WHERE-clause builder for list/count spending transactions.

        `category` (exact match) and `categories` (IN-list match) are
        independent filters that both AND into the clause if both are
        given — in practice only one is ever passed by a given caller.
        `amount_sign` is `"negative"`/`"positive"`/`None`, mapped to a
        literal comparison, never interpolated from the caller directly.
        `q` is an accent- and case-insensitive literal substring of
        description, merchant or category name (both sides folded with
        ``pfm_fold``); `%`, `_` and `\\` are escaped after folding. A row
        also matches when `q` is in the name of a category above its own
        in the tree, the Income/Spend roots excepted.
        """
        conditions = []
        params: List = []
        if portfolio_id is not None:
            conditions.append("s.portfolio_id = ?")
            params.append(portfolio_id)
        if category is not None:
            conditions.append("s.category = ?")
            params.append(category)
        if categories:
            placeholders = ", ".join("?" for _ in categories)
            conditions.append(f"s.category IN ({placeholders})")
            params.extend(categories)
        if start_date is not None:
            conditions.append("s.date >= ?")
            params.append(start_date)
        if end_date is not None:
            conditions.append("s.date <= ?")
            params.append(end_date)
        if is_transfer is not None:
            conditions.append("s.is_transfer = ?")
            params.append(1 if is_transfer else 0)
        if transfer_linked is True:
            conditions.append("s.transfer_link_id IS NOT NULL")
        elif transfer_linked is False:
            conditions.append("s.is_transfer = 1 AND s.transfer_link_id IS NULL")
        if one_off is not None:
            conditions.append("s.one_off = ?")
            params.append(1 if one_off else 0)
        if amount_sign == "negative":
            conditions.append("s.amount < 0")
        elif amount_sign == "positive":
            conditions.append("s.amount > 0")
        if min_abs_amount is not None:
            conditions.append("ABS(s.amount) >= ?")
            params.append(min_abs_amount)
        if q:
            # Fold accents and case first, then escape LIKE metacharacters
            # so the text matches literally.
            folded = fold_for_search(q)
            escaped = (
                folded.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            )
            like = f"%{escaped}%"
            text_match = (
                "pfm_fold(s.description) LIKE ? ESCAPE '\\' "
                "OR pfm_fold(COALESCE(s.merchant, '')) LIKE ? ESCAPE '\\' "
                "OR pfm_fold(COALESCE(s.category, '')) LIKE ? ESCAPE '\\'"
            )
            params.extend([like, like, like])
            below = self._spending_categories_below_match(folded)
            if below:
                placeholders = ", ".join("?" for _ in below)
                text_match += f" OR s.category IN ({placeholders})"
                params.extend(below)
            conditions.append(f"({text_match})")
        clause = (" WHERE " + " AND ".join(conditions)) if conditions else ""
        return clause, params

    def _spending_categories_below_match(self, folded_q: str) -> List[str]:
        """Names of categories that sit under a non-root category whose
        folded name contains ``folded_q``.

        Lets a search for a parent category find rows filed under its
        children. The Income/Spend roots are skipped, or their names would
        match every categorised row.
        """
        tree = self.list_spending_categories_tree()
        by_id = {node["id"]: node for node in tree}
        names = []
        for node in tree:
            parent = by_id.get(node["parent_id"])
            # A real tree is never this deep; the bound stops a cycle.
            for _ in range(100):
                if parent is None or parent["is_root"]:
                    break
                if folded_q in fold_for_search(parent["name"]):
                    names.append(node["name"])
                    break
                parent = by_id.get(parent["parent_id"])
        return names

    def list_spending_transactions(
        self,
        portfolio_id: Optional[int] = None,
        category: Optional[str] = None,
        categories: Optional[List[str]] = None,
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        is_transfer: Optional[bool] = None,
        amount_sign: Optional[str] = None,
        min_abs_amount: Optional[float] = None,
        q: Optional[str] = None,
        limit: Optional[int] = None,
        offset: Optional[int] = None,
        sort_by: Optional[str] = None,
        sort_dir: Optional[str] = None,
        transfer_linked: Optional[bool] = None,
        one_off: Optional[bool] = None,
    ) -> List[Dict]:
        """List spending transactions with optional filters.

        Newest-first (`ORDER BY s.date DESC, s.id DESC`) unless `sort_by`
        is given, in which case that fixed ordering is replaced by
        `sort_by`/`sort_dir` (both mapped through a whitelist to real SQL
        column/direction tokens — never interpolated from the caller
        directly). `limit`/`offset` are appended as bound params when
        `limit` is given; omitted entirely (unbounded, today's behavior)
        when it isn't.
        """
        with self.get_connection() as conn:
            where_clause, params = self._spending_where_clause(
                portfolio_id,
                category,
                categories,
                start_date,
                end_date,
                is_transfer,
                amount_sign,
                min_abs_amount,
                q,
                transfer_linked,
                one_off,
            )
            query = (
                "SELECT s.*, p.name AS portfolio_name FROM spending_transactions s "
                "LEFT JOIN portfolios p ON s.portfolio_id = p.id" + where_clause
            )
            if sort_by is not None:
                column = self._SPENDING_SORT_COLUMNS[sort_by]
                direction = self._SPENDING_SORT_DIRS[sort_dir or "desc"]
                query += f" ORDER BY {column} {direction}"
            else:
                query += " ORDER BY s.date DESC, s.id DESC"
            if limit is not None:
                query += " LIMIT ? OFFSET ?"
                params = params + [limit, offset or 0]
            cursor = conn.execute(query, params)
            return [dict(row) for row in cursor.fetchall()]

    def count_spending_transactions(
        self,
        portfolio_id: Optional[int] = None,
        category: Optional[str] = None,
        categories: Optional[List[str]] = None,
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        is_transfer: Optional[bool] = None,
        amount_sign: Optional[str] = None,
        min_abs_amount: Optional[float] = None,
        q: Optional[str] = None,
        transfer_linked: Optional[bool] = None,
        one_off: Optional[bool] = None,
    ) -> int:
        """Count spending transactions matching the same filters as
        list_spending_transactions (no JOIN needed — sort/portfolio_name
        are irrelevant to a count)."""
        with self.get_connection() as conn:
            where_clause, params = self._spending_where_clause(
                portfolio_id,
                category,
                categories,
                start_date,
                end_date,
                is_transfer,
                amount_sign,
                min_abs_amount,
                q,
                transfer_linked,
                one_off,
            )
            query = "SELECT COUNT(*) FROM spending_transactions s" + where_clause
            cursor = conn.execute(query, params)
            return cursor.fetchone()[0]

    def get_spending_transaction(self, spending_id: int) -> Optional[Dict]:
        """Get a spending transaction by ID."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                "SELECT * FROM spending_transactions WHERE id = ?", (spending_id,)
            )
            row = cursor.fetchone()
            return dict(row) if row else None

    def update_spending_transaction(self, spending_id: int, **kwargs: Any) -> bool:
        """Update spending transaction fields (category, transfer fields, one_off)."""
        valid_fields = {
            "category",
            "is_transfer",
            "transfer_link_type",
            "transfer_link_id",
            "transfer_source",
            "one_off",
        }
        update_fields = {k: v for k, v in kwargs.items() if k in valid_fields}
        if not update_fields:
            return False
        with self.get_connection() as conn:
            set_clause = ", ".join(f"{field} = ?" for field in update_fields)
            values = list(update_fields.values()) + [spending_id]
            cursor = conn.execute(
                f"UPDATE spending_transactions SET {set_clause} WHERE id = ?", values
            )
            conn.commit()
            return cursor.rowcount > 0

    def list_unlinked_spending_transactions(self) -> List[Dict]:
        """List spending rows with no transfer link (flagged or not)."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                "SELECT * FROM spending_transactions WHERE transfer_link_id IS NULL"
            )
            return [dict(row) for row in cursor.fetchall()]

    def list_claimed_booking_ids(self) -> set:
        """Return the ids of bookings linked from any spending row."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                "SELECT transfer_link_id FROM spending_transactions "
                "WHERE transfer_link_type = 'booking' "
                "AND transfer_link_id IS NOT NULL"
            )
            return {row[0] for row in cursor.fetchall()}

    def get_latest_bank_balance(self, portfolio_id: int) -> Optional[Dict]:
        """Return the most recent balance-bearing spending row for an account.

        Used by Net Worth to derive a bank account's current balance without
        requiring manual entry. Ties (multiple same-day rows, as most bank
        statements produce) are broken by highest id, i.e. the last row
        inserted for that date — correct as long as a statement's rows are
        imported in their original chronological order, which the generic
        bank CSV parser preserves.

        Returns:
            Dict with `date`, `balance`, `currency`, or None if this
            portfolio has no spending_transactions row with a non-null
            balance yet.
        """
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                SELECT date, balance, currency FROM spending_transactions
                WHERE portfolio_id = ? AND balance IS NOT NULL
                ORDER BY date DESC, id DESC
                LIMIT 1
                """,
                (portfolio_id,),
            )
            row = cursor.fetchone()
            return dict(row) if row else None

    def get_bank_balance_series(self, portfolio_id: int, end_date: str) -> List[Dict]:
        """Statement rows of an account up to ``end_date``, oldest first.

        Every ``spending_transactions`` row dated on or before ``end_date``
        with its ``date``, ``balance`` (None when the statement had none) and
        ``currency``, in statement order (date, then id), so the last
        balance-bearing row of a day is that day's closing balance.
        """
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                SELECT date, balance, currency FROM spending_transactions
                WHERE portfolio_id = ? AND date <= ?
                ORDER BY date, id
                """,
                (portfolio_id, end_date),
            )
            return [dict(row) for row in cursor.fetchall()]

    def get_latest_bank_balance_before(
        self, portfolio_id: int, before_date: str
    ) -> Optional[Dict]:
        """Return the last balance-bearing row strictly before ``before_date``.

        The baseline for checking that a new statement continues where the
        previous import left off. Same tie-break as get_latest_bank_balance.
        """
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                SELECT date, balance, currency FROM spending_transactions
                WHERE portfolio_id = ? AND balance IS NOT NULL AND date < ?
                ORDER BY date DESC, id DESC
                LIMIT 1
                """,
                (portfolio_id, before_date),
            )
            row = cursor.fetchone()
            return dict(row) if row else None

    def reset_transfer_counterpart(self, spending_id: int) -> bool:
        """Un-transfer the other leg of a spending<->spending transfer pair.

        Used whenever a row stops being a transfer — deleted, recategorized
        away from "Transfer", or explicitly unmarked. Without this the
        surviving leg keeps ``is_transfer=1`` and a ``transfer_link_id``
        pointing at a row that no longer claims it, leaving it permanently
        excluded from spending totals and invisible to rescan-transfers.

        Only a genuine reciprocal link is reset (the counterpart's own
        ``transfer_link_id`` must point back at this row), never a coincidence.
        Booking-linked rows have no spending-side counterpart and are a no-op.

        Returns:
            True if a counterpart was reset.
        """
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT transfer_link_type, transfer_link_id "
                "FROM spending_transactions WHERE id = ?",
                (spending_id,),
            ).fetchone()
            if not row or row["transfer_link_type"] != "spending":
                return False
            counterpart = conn.execute(
                "SELECT id FROM spending_transactions "
                "WHERE id = ? AND transfer_link_id = ?",
                (row["transfer_link_id"], spending_id),
            ).fetchone()
            if not counterpart:
                return False
            conn.execute(
                """
                UPDATE spending_transactions
                SET is_transfer = 0,
                    transfer_link_type = NULL,
                    transfer_link_id = NULL,
                    transfer_source = NULL,
                    category = 'uncategorized'
                WHERE id = ?
                """,
                (counterpart["id"],),
            )
            conn.commit()
            return True

    def delete_spending_transaction(self, spending_id: int) -> bool:
        """Delete a spending transaction by ID (hard delete — this table has
        no soft-delete concept, consistent with bookings/spending_rules).

        If the row being deleted is one leg of a spending<->spending transfer
        pair (`transfer_link_type == "spending"`), the surviving leg would
        otherwise be left orphaned: still flagged `is_transfer=1` with a
        `transfer_link_id` pointing at a now-nonexistent row, permanently
        excluded from spending totals and invisible to rescan-transfers. The
        counterpart is reset back to an un-transferred state before the
        delete proceeds, but only when its own `transfer_link_id` genuinely
        points back at this row (a true reciprocal link, not a coincidence).
        Booking-linked rows (`transfer_link_type == "booking"`) have no
        spending-side counterpart to touch and are unaffected.
        """
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT transfer_link_type, transfer_link_id "
                "FROM spending_transactions WHERE id = ?",
                (spending_id,),
            ).fetchone()
            if row and row["transfer_link_type"] == "spending":
                counterpart = conn.execute(
                    "SELECT id FROM spending_transactions "
                    "WHERE id = ? AND transfer_link_id = ?",
                    (row["transfer_link_id"], spending_id),
                ).fetchone()
                if counterpart:
                    conn.execute(
                        """
                        UPDATE spending_transactions
                        SET is_transfer = 0,
                            transfer_link_type = NULL,
                            transfer_link_id = NULL,
                            transfer_source = NULL,
                            category = 'uncategorized'
                        WHERE id = ?
                        """,
                        (counterpart["id"],),
                    )
            cursor = conn.execute(
                "DELETE FROM spending_transactions WHERE id = ?", (spending_id,)
            )
            conn.commit()
            return cursor.rowcount > 0

    # CRUD Operations for Spending Rules (description → category matching)

    _RULE_CONDITION_FIELDS = ("portfolio_id", "amount_sign", "min_amount", "max_amount")

    def create_spending_rule(
        self,
        pattern: str,
        category: str,
        portfolio_id: Optional[int] = None,
        amount_sign: Optional[str] = None,
        min_amount: Optional[float] = None,
        max_amount: Optional[float] = None,
        priority: int = 100,
    ) -> int:
        """Create a spending category rule.

        Args:
            pattern: Case-insensitive substring of the description or merchant.
            category: Category assigned on a match.
            portfolio_id: Only match rows of this bank account.
            amount_sign: ``"negative"`` (money out) or ``"positive"`` (money in).
            min_amount: Minimum absolute amount, inclusive.
            max_amount: Maximum absolute amount, inclusive.
            priority: Lower runs first; ties fall back to the oldest rule.
        """
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                INSERT INTO spending_rules
                    (pattern, category, portfolio_id, amount_sign,
                     min_amount, max_amount, priority)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    pattern,
                    category,
                    portfolio_id,
                    amount_sign,
                    min_amount,
                    max_amount,
                    priority,
                ),
            )
            conn.commit()
            return cursor.lastrowid

    def list_spending_categories(self) -> List[str]:
        """List every known spending category — used on a transaction or
        rule, or explicitly registered — deduplicated and sorted."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                SELECT category AS name FROM spending_transactions
                UNION
                SELECT category AS name FROM spending_rules
                UNION
                SELECT name FROM spending_categories
                ORDER BY name
                """
            )
            return [row["name"] for row in cursor.fetchall()]

    def create_spending_category(
        self, name: str, parent_id: Optional[int] = None
    ) -> int:
        """Register a new, initially-unused spending category."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                "INSERT INTO spending_categories (name, parent_id) VALUES (?, ?)",
                (name, parent_id),
            )
            conn.commit()
            return cursor.lastrowid

    def get_spending_category_root(self, name: str) -> Optional[str]:
        """Walk parent_id up to the root and return 'Income'/'Spend', or
        None if name isn't in the tree (uncategorized/Transfer/unknown)."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT id, parent_id, is_root FROM spending_categories WHERE name = ?",
                (name,),
            ).fetchone()
            if not row:
                return None
            for _ in range(100):
                if row["is_root"]:
                    break
                if row["parent_id"] is None:
                    return None
                row = conn.execute(
                    "SELECT id, parent_id, is_root FROM spending_categories WHERE id = ?",
                    (row["parent_id"],),
                ).fetchone()
            else:
                # Defensive guard: a real category tree is never this deep.
                # If we get here, a cycle exists somewhere upstream (e.g. a
                # bug in reparenting) -- bail out safely instead of looping
                # forever.
                return None
            return conn.execute(
                "SELECT name FROM spending_categories WHERE id = ?", (row["id"],)
            ).fetchone()["name"]

    def list_spending_categories_tree(self) -> List[Dict]:
        """Every category with its tree position: id, name, parent_id,
        parent_name (None for roots), is_root, essentiality."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                SELECT c.id, c.name, c.parent_id, p.name AS parent_name,
                       c.is_root, c.essentiality
                FROM spending_categories c
                LEFT JOIN spending_categories p ON c.parent_id = p.id
                ORDER BY c.name
                """
            )
            return [dict(row) for row in cursor.fetchall()]

    ESSENTIALITY_LEVELS = ("fixed", "flexible", "optional")

    def set_spending_category_essentiality(
        self, name: str, essentiality: Optional[str]
    ) -> bool:
        """Mark a registered category fixed/flexible/optional, or clear it.

        Returns False when the category is not registered.

        Raises:
            ValueError: for an unknown level.
        """
        if essentiality is not None and essentiality not in self.ESSENTIALITY_LEVELS:
            raise ValueError(f"unknown essentiality {essentiality!r}")
        with self.get_connection() as conn:
            cursor = conn.execute(
                "UPDATE spending_categories SET essentiality = ? WHERE name = ?",
                (essentiality, name),
            )
            conn.commit()
            return cursor.rowcount > 0

    # ── Saved reports ─────────────────────────────────────────────────────────

    def create_report(
        self, title: str, content_md: str, source_session_id: Optional[str] = None
    ) -> int:
        """Save a Markdown report and return its id."""
        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        with self.get_connection() as conn:
            cursor = conn.execute(
                "INSERT INTO reports (title, content_md, source_session_id, "
                "created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                (title, content_md, source_session_id, now, now),
            )
            conn.commit()
            return cursor.lastrowid

    def get_report(self, report_id: int) -> Optional[Dict]:
        """One saved report, or None."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM reports WHERE id = ?", (report_id,)
            ).fetchone()
            return dict(row) if row else None

    def list_reports(self) -> List[Dict]:
        """Saved reports without their content, newest first."""
        with self.get_connection() as conn:
            rows = conn.execute(
                "SELECT id, title, source_session_id, created_at, updated_at "
                "FROM reports ORDER BY created_at DESC, id DESC"
            ).fetchall()
            return [dict(r) for r in rows]

    def update_report(
        self,
        report_id: int,
        title: Optional[str] = None,
        content_md: Optional[str] = None,
    ) -> bool:
        """Change a report's title and/or content; None leaves a field as is."""
        sets, params = [], []
        if title is not None:
            sets.append("title = ?")
            params.append(title)
        if content_md is not None:
            sets.append("content_md = ?")
            params.append(content_md)
        if not sets:
            return self.get_report(report_id) is not None
        sets.append("updated_at = ?")
        params.append(datetime.now(timezone.utc).isoformat(timespec="seconds"))
        params.append(report_id)
        with self.get_connection() as conn:
            cursor = conn.execute(
                f"UPDATE reports SET {', '.join(sets)} WHERE id = ?", params
            )
            conn.commit()
            return cursor.rowcount > 0

    def delete_report(self, report_id: int) -> bool:
        """Delete a saved report."""
        with self.get_connection() as conn:
            cursor = conn.execute("DELETE FROM reports WHERE id = ?", (report_id,))
            conn.commit()
            return cursor.rowcount > 0

    def reparent_spending_category(self, name: str, new_parent_name: str) -> None:
        # NOTE: get_connection()'s context manager catches any Exception
        # raised inside the `with` block, rolls back, and re-raises it as a
        # DatabaseError -- so a ValueError raised mid-block would arrive at
        # the caller as a DatabaseError, not a ValueError. To honor this
        # method's documented "raises ValueError on any failure" contract,
        # validation failures are recorded in `error` and only raised after
        # the `with` block has exited cleanly.
        error = None
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT id, is_root FROM spending_categories WHERE name = ?", (name,)
            ).fetchone()
            if not row:
                error = f"Category '{name}' not found"
            elif row["is_root"]:
                error = f"'{name}' is a root category and cannot be reparented"
            else:
                parent = conn.execute(
                    "SELECT id FROM spending_categories WHERE name = ?",
                    (new_parent_name,),
                ).fetchone()
                if not parent:
                    error = f"Category '{new_parent_name}' not found"
                else:
                    cursor_id = parent["id"]
                    while cursor_id is not None:
                        if cursor_id == row["id"]:
                            error = "That would make a category its own ancestor"
                            break
                        next_row = conn.execute(
                            "SELECT parent_id FROM spending_categories WHERE id = ?",
                            (cursor_id,),
                        ).fetchone()
                        cursor_id = next_row["parent_id"] if next_row else None
                    if error is None:
                        conn.execute(
                            "UPDATE spending_categories SET parent_id = ? WHERE id = ?",
                            (parent["id"], row["id"]),
                        )
                        conn.commit()
        if error is not None:
            raise ValueError(error)

    def find_spending_category_by_name(self, name: str) -> Optional[Dict]:
        """Find a registered category by exact name match."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                "SELECT * FROM spending_categories WHERE name = ?", (name,)
            )
            row = cursor.fetchone()
            return dict(row) if row else None

    def rename_spending_category(self, old_name: str, new_name: str) -> Dict[str, int]:
        """Rename a category everywhere it's used (transactions, rules, registry).

        Three mutually exclusive registry-upsert cases, checked in order:
        (1) new_name is already registered (merge case — consolidating a
        near-duplicate) — delete old_name's registry row if present, leave
        new_name's row as-is; (2) old_name is registered — rename its row;
        (3) neither is registered (purely usage-derived) — insert new_name.
        """
        # Self-rename is a no-op: don't touch the database.
        if old_name == new_name:
            return {"transactions_updated": 0, "rules_updated": 0}

        with self.get_connection() as conn:
            c1 = conn.execute(
                "UPDATE spending_transactions SET category = ? WHERE category = ?",
                (new_name, old_name),
            )
            c2 = conn.execute(
                "UPDATE spending_rules SET category = ? WHERE category = ?",
                (new_name, old_name),
            )
            if self.find_spending_category_by_name(new_name):
                old_row = conn.execute(
                    "SELECT id, parent_id FROM spending_categories WHERE name = ?",
                    (old_name,),
                ).fetchone()
                new_row = conn.execute(
                    "SELECT id FROM spending_categories WHERE name = ?", (new_name,)
                ).fetchone()
                if old_row:
                    # new_name may itself be a descendant of old_name (e.g.
                    # merging "Insurance" into its own child "Car Insurance").
                    # A blanket reparent of every child of old_name onto
                    # new_name would then also reparent the ancestor of
                    # new_name that sits directly under old_name onto
                    # new_name -- creating a self-reference (direct-child
                    # case) or a 2-node cycle (deeper case). Detect that
                    # "splice point" by walking up from new_name and route
                    # around it: the splice point is promoted onto
                    # old_name's own former parent instead, and every other
                    # child of old_name is reparented onto new_name as
                    # before.
                    splice_id = None
                    cursor_id = new_row["id"]
                    for _ in range(100):
                        if cursor_id is None:
                            break
                        row = conn.execute(
                            "SELECT parent_id FROM spending_categories WHERE id = ?",
                            (cursor_id,),
                        ).fetchone()
                        parent_id = row["parent_id"] if row else None
                        if parent_id == old_row["id"]:
                            splice_id = cursor_id
                            break
                        cursor_id = parent_id

                    if splice_id is not None:
                        conn.execute(
                            "UPDATE spending_categories SET parent_id = ? WHERE id = ?",
                            (old_row["parent_id"], splice_id),
                        )
                        conn.execute(
                            "UPDATE spending_categories SET parent_id = ? WHERE parent_id = ? AND id != ?",
                            (new_row["id"], old_row["id"], splice_id),
                        )
                    else:
                        conn.execute(
                            "UPDATE spending_categories SET parent_id = ? WHERE parent_id = ?",
                            (new_row["id"], old_row["id"]),
                        )
                conn.execute(
                    "DELETE FROM spending_categories WHERE name = ?", (old_name,)
                )
            else:
                updated = conn.execute(
                    "UPDATE spending_categories SET name = ? WHERE name = ?",
                    (new_name, old_name),
                )
                if updated.rowcount == 0:
                    conn.execute(
                        "INSERT INTO spending_categories (name) VALUES (?)",
                        (new_name,),
                    )
            conn.commit()
            return {
                "transactions_updated": c1.rowcount,
                "rules_updated": c2.rowcount,
            }

    def find_duplicate_spending_rule(
        self,
        pattern: str,
        category: str,
        portfolio_id: Optional[int] = None,
        amount_sign: Optional[str] = None,
        min_amount: Optional[float] = None,
        max_amount: Optional[float] = None,
        exclude_id: Optional[int] = None,
    ) -> Optional[Dict]:
        """Find a rule with the same pattern (case-insensitive), category and
        conditions. ``IS`` compares NULLs as equal, so an unconditioned rule
        only duplicates another unconditioned one.

        ``exclude_id`` leaves one rule id out of the search — an edit must
        never treat the rule being edited as its own duplicate, and with two
        pre-existing identical rules, filtering the *result* by id isn't
        enough: SQLite can hand back either one first, so the exclusion has
        to be in the query itself.
        """
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                SELECT * FROM spending_rules
                WHERE LOWER(pattern) = LOWER(?) AND category = ?
                  AND portfolio_id IS ? AND amount_sign IS ?
                  AND min_amount IS ? AND max_amount IS ?
                  AND (? IS NULL OR id != ?)
                """,
                (
                    pattern,
                    category,
                    portfolio_id,
                    amount_sign,
                    min_amount,
                    max_amount,
                    exclude_id,
                    exclude_id,
                ),
            )
            row = cursor.fetchone()
            return dict(row) if row else None

    def list_spending_rules(self) -> List[Dict]:
        """List all spending rules in evaluation order: priority, then oldest."""
        with self.get_connection() as conn:
            cursor = conn.execute("SELECT * FROM spending_rules ORDER BY priority, id")
            return [dict(row) for row in cursor.fetchall()]

    def get_spending_rule(self, rule_id: int) -> Optional[Dict]:
        """Get a spending category rule by ID."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                "SELECT * FROM spending_rules WHERE id = ?", (rule_id,)
            )
            row = cursor.fetchone()
            return dict(row) if row else None

    def update_spending_rule(self, rule_id: int, **kwargs: Any) -> bool:
        """Update a spending rule. A ``None`` condition value clears it."""
        valid_fields = {"pattern", "category", "priority", *self._RULE_CONDITION_FIELDS}
        update_fields = {k: v for k, v in kwargs.items() if k in valid_fields}
        if not update_fields:
            return False
        with self.get_connection() as conn:
            set_clause = ", ".join(f"{field} = ?" for field in update_fields)
            values = list(update_fields.values()) + [rule_id]
            cursor = conn.execute(
                f"UPDATE spending_rules SET {set_clause} WHERE id = ?", values
            )
            conn.commit()
            return cursor.rowcount > 0

    def delete_spending_rule(self, rule_id: int) -> bool:
        """Delete a spending rule by ID."""
        with self.get_connection() as conn:
            cursor = conn.execute("DELETE FROM spending_rules WHERE id = ?", (rule_id,))
            conn.commit()
            return cursor.rowcount > 0

    # CRUD Operations for Prices
    def create_price(
        self,
        asset_id: int,
        price: float,
        price_date: str,
        price_type: str = "close",
        volume: Optional[int] = None,
        source: Optional[str] = None,
    ) -> int:
        """Create a new price record."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                INSERT OR REPLACE INTO prices (asset_id, price, price_date, price_type, volume, source)
                VALUES (?, ?, ?, ?, ?, ?)
            """,
                (asset_id, price, price_date, price_type, volume, source),
            )
            conn.commit()
            return cursor.lastrowid

    def get_price(
        self, asset_id: int, price_date: str, price_type: str = "close"
    ) -> Optional[Dict]:
        """Get price for specific asset and date."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                SELECT p.*, a.symbol, a.name
                FROM prices p
                JOIN assets a ON p.asset_id = a.id
                WHERE p.asset_id = ? AND p.price_date = ? AND p.price_type = ?
            """,
                (asset_id, price_date, price_type),
            )
            row = cursor.fetchone()
            return dict(row) if row else None

    def get_price_history(
        self,
        asset_id: int,
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        price_type: str = "close",
    ) -> List[Dict]:
        """Get price history for an asset."""
        with self.get_connection() as conn:
            query = """
                SELECT p.*, a.symbol, a.name
                FROM prices p
                JOIN assets a ON p.asset_id = a.id
                WHERE p.asset_id = ? AND p.price_type = ?
            """
            params = [asset_id, price_type]

            if start_date:
                query += " AND p.price_date >= ?"
                params.append(start_date)
            if end_date:
                query += " AND p.price_date <= ?"
                params.append(end_date)

            query += " ORDER BY p.price_date DESC"

            cursor = conn.execute(query, params)
            return [dict(row) for row in cursor.fetchall()]

    def get_latest_price(
        self, asset_id: int, price_type: str = "close"
    ) -> Optional[Dict]:
        """Get latest price for an asset."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                SELECT p.*, a.symbol, a.name
                FROM prices p
                JOIN assets a ON p.asset_id = a.id
                WHERE p.asset_id = ? AND p.price_type = ?
                ORDER BY p.price_date DESC
                LIMIT 1
            """,
                (asset_id, price_type),
            )
            row = cursor.fetchone()
            return dict(row) if row else None

    def delete_price(
        self, asset_id: int, price_date: str, price_type: str = "close"
    ) -> bool:
        """Delete price record."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                DELETE FROM prices
                WHERE asset_id = ? AND price_date = ? AND price_type = ?
            """,
                (asset_id, price_date, price_type),
            )
            conn.commit()
            return cursor.rowcount > 0

    def add_missing_prices(
        self,
        asset_id: int,
        rows: Iterable[Tuple[str, float]],
        source: str = BACKFILL_PRICE_SOURCE,
        price_type: str = "close",
    ) -> int:
        """Store historical closes for the days that have no price yet.

        A day that already has a price keeps it, whatever its source: the
        daily update's own price and a manual one outrank a refetched history.
        Prices that are not positive finite numbers are left out.

        Args:
            asset_id: The asset.
            rows: ``(YYYY-MM-DD, price)`` pairs, in the asset's currency.
            source: Stored in ``prices.source``.
            price_type: Stored in ``prices.price_type``.

        Returns:
            How many rows were added.
        """
        params = []
        for day, price in rows:
            try:
                value = float(price)
            except (TypeError, ValueError):
                continue
            if not math.isfinite(value) or value <= 0:
                continue
            params.append((asset_id, value, str(day)[:10], price_type, source))
        if not params:
            return 0
        with self.get_connection() as conn:
            before = conn.total_changes
            conn.executemany(
                """
                INSERT OR IGNORE INTO prices
                    (asset_id, price, price_date, price_type, source)
                VALUES (?, ?, ?, ?, ?)
            """,
                params,
            )
            conn.commit()
            return conn.total_changes - before

    def insert_price_record(
        self,
        symbol: str,
        price: float,
        fetched_ts: datetime,
        source: str = "yfinance",
        price_type: str = "close",
        price_date: Optional[str] = None,
    ) -> int:
        """
        Insert price record using symbol instead of asset_id.

        This adapter function accepts a symbol and resolves it to an asset_id,
        then inserts the price record with proper timestamp handling.

        Args:
            symbol: Asset symbol to insert price for
            price: Price value
            fetched_ts: Timestamp when price was fetched
            source: Data source (default: "yfinance")
            price_type: Type of price (default: "close")
            price_date: Date for the price (default: today)

        Returns:
            int: ID of the created price record

        Raises:
            ValueError: If asset with symbol doesn't exist
        """
        from datetime import date

        # Use today's date if not provided
        if price_date is None:
            price_date = date.today().isoformat()

        # Get asset by symbol
        asset = self.get_asset_by_symbol(symbol)
        if not asset:
            raise ValueError(f"Asset with symbol '{symbol}' not found")

        # Match SQLite's CURRENT_TIMESTAMP format ("YYYY-MM-DD HH:MM:SS") so
        # readers like the data-freshness endpoint can parse this column
        # consistently regardless of insert path.
        fetched_ts_str = (
            fetched_ts.strftime("%Y-%m-%d %H:%M:%S")
            if isinstance(fetched_ts, datetime)
            else str(fetched_ts)
        )

        # Use existing transaction pattern from create_price
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                INSERT OR REPLACE INTO prices (asset_id, price, price_date, price_type, volume, source, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
                (
                    asset["id"],
                    price,
                    price_date,
                    price_type,
                    None,
                    source,
                    fetched_ts_str,
                ),
            )
            conn.commit()
            return cursor.lastrowid

    # CRUD Operations for Portfolio Configuration
    def set_config(
        self,
        config_key: str,
        config_value: Any,
        config_type: str = "string",
        description: Optional[str] = None,
    ) -> int:
        """Set configuration value."""
        # Convert value to string based on type
        if config_type == "json":
            import json

            str_value = json.dumps(config_value)
        else:
            str_value = str(config_value)

        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                INSERT OR REPLACE INTO portfolio_config (config_key, config_value, config_type, description)
                VALUES (?, ?, ?, ?)
            """,
                (config_key, str_value, config_type, description),
            )
            conn.commit()
            return cursor.lastrowid

    def get_config(self, config_key: str) -> Any:
        """Get configuration value."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                """
                SELECT config_value, config_type FROM portfolio_config WHERE config_key = ?
            """,
                (config_key,),
            )
            row = cursor.fetchone()

            if not row:
                return None

            value, config_type = row

            # Convert string back to appropriate type
            if config_type == "integer":
                return int(value)
            elif config_type == "float":
                return float(value)
            elif config_type == "boolean":
                return value.lower() in ("true", "1", "yes", "on")
            elif config_type == "json":
                import json

                return json.loads(value)
            else:
                return value

    def get_all_config(self) -> Dict[str, Any]:
        """Get all configuration values."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                "SELECT config_key, config_value, config_type FROM portfolio_config"
            )
            config = {}

            for row in cursor.fetchall():
                key, value, config_type = row

                # Convert string back to appropriate type
                if config_type == "integer":
                    config[key] = int(value)
                elif config_type == "float":
                    config[key] = float(value)
                elif config_type == "boolean":
                    config[key] = value.lower() in ("true", "1", "yes", "on")
                elif config_type == "json":
                    import json

                    config[key] = json.loads(value)
                else:
                    config[key] = value

            return config

    def delete_config(self, config_key: str) -> bool:
        """Delete configuration value."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                "DELETE FROM portfolio_config WHERE config_key = ?", (config_key,)
            )
            conn.commit()
            return cursor.rowcount > 0

    # Utility methods
    def get_portfolio_summary(self) -> Dict:
        """Get portfolio summary statistics."""
        with self.get_connection() as conn:
            # Get total assets
            cursor = conn.execute("SELECT COUNT(*) FROM assets WHERE is_active = TRUE")
            total_assets = cursor.fetchone()[0]

            # Get total transactions
            cursor = conn.execute("SELECT COUNT(*) FROM transactions")
            total_transactions = cursor.fetchone()[0]

            # Get asset types breakdown
            cursor = conn.execute(
                """
                SELECT asset_type, COUNT(*) as count
                FROM assets
                WHERE is_active = TRUE
                GROUP BY asset_type
            """
            )
            asset_types = {row[0]: row[1] for row in cursor.fetchall()}

            return {
                "total_assets": total_assets,
                "total_transactions": total_transactions,
                "asset_types": asset_types,
                "database_version": self._get_database_version(conn),
            }

    # ── Allocation Targets ────────────────────────────────────────────────────

    def get_allocation_targets(self) -> List[Dict]:
        """Return all asset-type allocation targets."""
        with self.get_connection() as conn:
            rows = conn.execute(
                "SELECT id, asset_type, target_pct, updated_at FROM allocation_targets ORDER BY asset_type"
            ).fetchall()
            return [dict(r) for r in rows]

    def set_allocation_target(self, asset_type: str, target_pct: float) -> None:
        """Upsert the target % for an asset type."""
        with self.get_connection() as conn:
            conn.execute(
                """INSERT INTO allocation_targets (asset_type, target_pct)
                   VALUES (?, ?)
                   ON CONFLICT(asset_type) DO UPDATE SET
                       target_pct = excluded.target_pct,
                       updated_at = CURRENT_TIMESTAMP""",
                (asset_type, target_pct),
            )
            conn.commit()

    def delete_allocation_target(self, asset_type: str) -> None:
        """Remove an allocation target."""
        with self.get_connection() as conn:
            conn.execute(
                "DELETE FROM allocation_targets WHERE asset_type = ?", (asset_type,)
            )
            conn.commit()

    # ── Price Targets ─────────────────────────────────────────────────────────

    def get_price_target(self, asset_id: int) -> Optional[Dict]:
        """Get price target for an asset."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM price_targets WHERE asset_id = ?", (asset_id,)
            ).fetchone()
            return dict(row) if row else None

    def get_all_price_targets(self) -> List[Dict]:
        """Get all price targets with asset symbol."""
        with self.get_connection() as conn:
            rows = conn.execute(
                """SELECT pt.*, a.symbol, a.name
                   FROM price_targets pt JOIN assets a ON pt.asset_id = a.id
                   ORDER BY a.symbol"""
            ).fetchall()
            return [dict(r) for r in rows]

    def upsert_price_target(
        self,
        asset_id: int,
        buy_below: Optional[float] = None,
        sell_above: Optional[float] = None,
        fair_value: Optional[float] = None,
        notes: Optional[str] = None,
        clear: Optional[Set[str]] = None,
    ) -> None:
        """Create or update price targets for an asset.

        Manual/partial saves (the UI's target edit form, a saved research
        note) pass ``None`` for any field left untouched. That is a COALESCE
        no-op: the existing stored value is kept, so editing one field can't
        clobber the others.

        ``clear`` says the opposite: "this field was evaluated and is
        explicitly empty", which ``None`` cannot express on its own. It
        exists for the automated/bulk research writer — an LLM run that
        declines to set e.g. ``fair_value`` on a corrected re-run must be
        able to remove a previously-written bad value, not silently leave it
        in place (COALESCE would otherwise treat the decline exactly like an
        untouched field). Name the columns to null in ``clear``; whatever
        value is passed for a cleared column is ignored.

        Args:
            asset_id: Asset to upsert the price target row for.
            buy_below: New buy-below price, or ``None`` to leave unchanged
                (unless the column is also named in ``clear``).
            sell_above: New sell-above price, or ``None`` to leave unchanged.
            fair_value: New fair-value estimate, or ``None`` to leave
                unchanged.
            notes: New notes text, or ``None`` to leave unchanged.
            clear: Column names (subset of ``buy_below``, ``sell_above``,
                ``fair_value``, ``notes``) to explicitly null instead of
                leaving untouched.

        Raises:
            ValueError: If ``clear`` names a column this table doesn't have.
        """
        clear = clear or set()
        valid_columns = {"buy_below", "sell_above", "fair_value", "notes"}
        unknown = clear - valid_columns
        if unknown:
            raise ValueError(
                f"upsert_price_target: unknown clear field(s): {sorted(unknown)}"
            )

        # A cleared column always writes NULL, regardless of what (if
        # anything) was passed in for it.
        values = {
            "buy_below": None if "buy_below" in clear else buy_below,
            "sell_above": None if "sell_above" in clear else sell_above,
            "fair_value": None if "fair_value" in clear else fair_value,
            "notes": None if "notes" in clear else notes,
        }
        set_clauses = [
            (
                f"{col} = NULL"
                if col in clear
                else f"{col} = COALESCE(excluded.{col}, {col})"
            )
            for col in ("buy_below", "sell_above", "fair_value", "notes")
        ]
        set_clauses.append("updated_at = CURRENT_TIMESTAMP")

        with self.get_connection() as conn:
            conn.execute(
                f"""INSERT INTO price_targets (asset_id, buy_below, sell_above, fair_value, notes)
                   VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT(asset_id) DO UPDATE SET
                       {", ".join(set_clauses)}""",
                (
                    asset_id,
                    values["buy_below"],
                    values["sell_above"],
                    values["fair_value"],
                    values["notes"],
                ),
            )
            conn.commit()

    # ── Research Reports ──────────────────────────────────────────────────────

    def get_research_report(self, asset_id: int) -> Optional[Dict]:
        """Get the latest research report for an asset."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM research_reports WHERE asset_id = ?", (asset_id,)
            ).fetchone()
            return dict(row) if row else None

    def create_research_note(self, **kwargs: Any) -> int:
        """Append a versioned research record (thesis + calculated targets)."""
        cols = [
            "asset_id",
            "symbol",
            "thesis",
            "conviction",
            "method",
            "assumptions",
            "fair_value",
            "buy_below",
            "sell_above",
            "price_at_save",
            "llm_summary",
            "sources",
        ]
        vals = [kwargs.get(c) for c in cols]
        with self.get_connection() as conn:
            cur = conn.execute(
                f"INSERT INTO research_notes ({', '.join(cols)}) "
                f"VALUES ({', '.join('?' for _ in cols)})",
                vals,
            )
            conn.commit()
            return cur.lastrowid

    def get_research_notes(self, symbol: str) -> List[Dict]:
        """Version history of saved research for a symbol (newest first)."""
        with self.get_connection() as conn:
            rows = conn.execute(
                "SELECT * FROM research_notes WHERE symbol = ? "
                "ORDER BY created_at DESC, id DESC",
                (symbol.upper(),),
            ).fetchall()
            return [dict(r) for r in rows]

    def get_all_research_notes(self, symbol: Optional[str] = None) -> List[Dict]:
        """Every saved research note, oldest first, optionally for one symbol."""
        query = "SELECT * FROM research_notes"
        params: list = []
        if symbol:
            query += " WHERE symbol = ?"
            params.append(symbol.upper())
        query += " ORDER BY created_at, id"
        with self.get_connection() as conn:
            return [dict(r) for r in conn.execute(query, params).fetchall()]

    def get_latest_research_notes(self) -> List[Dict]:
        """The most recent research note per symbol (for the compare table)."""
        with self.get_connection() as conn:
            rows = conn.execute(
                """SELECT rn.* FROM research_notes rn
                   JOIN (SELECT symbol, MAX(id) AS mx FROM research_notes
                         GROUP BY symbol) latest
                     ON rn.id = latest.mx
                   ORDER BY rn.created_at DESC"""
            ).fetchall()
            return [dict(r) for r in rows]

    def upsert_research_report(
        self,
        asset_id: int,
        symbol: str,
        fair_value: Optional[float],
        recommendation: str,
        confidence: str,
        summary: str,
        report_json: str,
        source: str = "llm",
        buy_below: Optional[float] = None,
        sell_above: Optional[float] = None,
        horizon_months: int = 12,
    ) -> None:
        """Store or refresh a research report and append a history row.

        Args:
            asset_id: Asset the report belongs to.
            symbol: Upper-case symbol.
            fair_value: Fair value estimate, or None.
            recommendation: BUY, HOLD, SELL or None.
            confidence: high, medium, low or None.
            summary: Plain-English summary.
            report_json: The full report as JSON text.
            source: ``llm`` (single research) or ``bulk`` (bulk refresh).
            buy_below: Buy band stored in the history only.
            sell_above: Sell band stored in the history only.
            horizon_months: Horizon the report is scored at.
        """
        from datetime import datetime, timezone

        asset = self.get_asset(asset_id)
        latest = self.get_latest_price(asset_id)
        now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
        with self.get_connection() as conn:
            conn.execute(
                """INSERT INTO research_reports
                       (asset_id, symbol, fair_value, recommendation, confidence, summary, report_json, generated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                   ON CONFLICT(asset_id) DO UPDATE SET
                       symbol = excluded.symbol,
                       fair_value = excluded.fair_value,
                       recommendation = excluded.recommendation,
                       confidence = excluded.confidence,
                       summary = excluded.summary,
                       report_json = excluded.report_json,
                       generated_at = CURRENT_TIMESTAMP""",
                (
                    asset_id,
                    symbol,
                    fair_value,
                    recommendation,
                    confidence,
                    summary,
                    report_json,
                ),
            )
            conn.execute(
                """INSERT INTO research_history
                       (asset_id, symbol, generated_at, source, recommendation,
                        confidence, fair_value, buy_below, sell_above, currency,
                        price_at_report, horizon_months)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    asset_id,
                    symbol,
                    now,
                    source,
                    recommendation,
                    confidence,
                    fair_value,
                    buy_below,
                    sell_above,
                    asset.get("currency") if asset else None,
                    latest["price"] if latest else None,
                    horizon_months,
                ),
            )
            conn.commit()

    def get_research_history(
        self, asset_id: Optional[int] = None, symbol: Optional[str] = None
    ) -> List[Dict]:
        """Append-only research history rows, oldest first.

        Args:
            asset_id: Restrict to one asset.
            symbol: Restrict to one (case-insensitive) symbol.

        Returns:
            Rows with ``asset_type`` joined from assets.
        """
        query = (
            "SELECT h.*, a.asset_type FROM research_history h "
            "JOIN assets a ON a.id = h.asset_id WHERE 1=1"
        )
        params: list = []
        if asset_id is not None:
            query += " AND h.asset_id = ?"
            params.append(asset_id)
        if symbol:
            query += " AND h.symbol = ?"
            params.append(symbol.upper())
        query += " ORDER BY h.generated_at, h.id"
        with self.get_connection() as conn:
            return [dict(r) for r in conn.execute(query, params).fetchall()]

    # ── Portfolio Snapshots ───────────────────────────────────────────────────

    def record_snapshot(
        self, snapshot_date: str, total_value_eur: float, total_cost_eur: float
    ) -> None:
        """Upsert a daily portfolio value snapshot."""
        with self.get_connection() as conn:
            conn.execute(
                """INSERT INTO portfolio_snapshots (snapshot_date, total_value_eur, total_cost_eur)
                   VALUES (?, ?, ?)
                   ON CONFLICT(snapshot_date) DO UPDATE SET
                       total_value_eur = excluded.total_value_eur,
                       total_cost_eur = excluded.total_cost_eur""",
                (snapshot_date, total_value_eur, total_cost_eur),
            )
            conn.commit()

    def record_snapshot_parts(
        self, snapshot_date: str, parts: Dict[int, Tuple[float, float]]
    ) -> None:
        """Replace a day's per-portfolio ``(value_eur, cost_eur)`` rows.

        Written next to :meth:`record_snapshot` by the same builder, so the
        parts of a day add up to its aggregate row. Every portfolio with a
        transaction up to that day gets a row (zero when it holds nothing),
        so a missing row means "not computed", never "empty".
        """
        with self.get_connection() as conn:
            conn.execute(
                "DELETE FROM portfolio_snapshot_parts WHERE snapshot_date = ?",
                (snapshot_date,),
            )
            conn.executemany(
                """INSERT INTO portfolio_snapshot_parts
                       (snapshot_date, portfolio_id, value_eur, cost_eur)
                   VALUES (?, ?, ?, ?)""",
                [
                    (snapshot_date, int(pid), float(v), float(c))
                    for pid, (v, c) in parts.items()
                ],
            )
            conn.commit()

    def get_snapshot_parts(
        self, portfolio_ids: Optional[Iterable[int]] = None
    ) -> List[Dict]:
        """Per-portfolio snapshot rows, oldest first (all portfolios when None)."""
        query = (
            "SELECT snapshot_date, portfolio_id, value_eur, cost_eur "
            "FROM portfolio_snapshot_parts"
        )
        params: list = []
        if portfolio_ids is not None:
            ids = [int(i) for i in portfolio_ids]
            if not ids:
                return []
            query += f" WHERE portfolio_id IN ({','.join('?' * len(ids))})"
            params = ids
        query += " ORDER BY snapshot_date, portfolio_id"
        with self.get_connection() as conn:
            return [dict(r) for r in conn.execute(query, params).fetchall()]

    def get_snapshot_part_dates(self) -> set:
        """Days that have per-portfolio snapshot rows."""
        with self.get_connection() as conn:
            return {
                str(r[0])[:10]
                for r in conn.execute(
                    "SELECT DISTINCT snapshot_date FROM portfolio_snapshot_parts"
                ).fetchall()
            }

    def upsert_foreign_declaration(
        self,
        year: int,
        block: str,
        value_eur: float,
        filed_on: Optional[str] = None,
        note: Optional[str] = None,
    ) -> None:
        """Record what was declared abroad for a year and block (replaces).

        Raises:
            ValueError: ``block`` is not accounts, securities or crypto.
        """
        if block not in ("accounts", "securities", "crypto"):
            raise ValueError(f"unknown block: {block}")
        with self.get_connection() as conn:
            conn.execute(
                """
                INSERT INTO foreign_declarations
                    (year, block, value_eur, filed_on, note)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (year, block) DO UPDATE SET
                    value_eur = excluded.value_eur,
                    filed_on = excluded.filed_on,
                    note = excluded.note
                """,
                (year, block, value_eur, filed_on, note),
            )
            conn.commit()

    def list_foreign_declarations(self) -> List[Dict]:
        """Every recorded foreign-assets declaration, oldest year first."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                "SELECT year, block, value_eur, filed_on, note "
                "FROM foreign_declarations ORDER BY year, block"
            )
            return [dict(row) for row in cursor.fetchall()]

    def delete_foreign_declaration(self, year: int, block: str) -> bool:
        """Remove one recorded declaration; False when there was none."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                "DELETE FROM foreign_declarations WHERE year = ? AND block = ?",
                (year, block),
            )
            conn.commit()
            return cursor.rowcount > 0

    def get_performance_excluded_portfolios(self) -> List[Dict]:
        """Portfolios marked "leave out of performance": ``[{id, name}]``.

        Inactive (soft-deleted) portfolios count too: their transactions are
        still in the history.
        """
        with self.get_connection() as conn:
            rows = conn.execute(
                "SELECT id, name FROM portfolios "
                "WHERE exclude_from_performance = 1 ORDER BY name"
            ).fetchall()
            return [{"id": r["id"], "name": r["name"]} for r in rows]

    def get_snapshots(self, limit: int = 730) -> List[Dict]:
        """Return portfolio snapshots ordered by date ascending (default ~2 years)."""
        with self.get_connection() as conn:
            rows = conn.execute(
                """SELECT snapshot_date, total_value_eur, total_cost_eur
                   FROM portfolio_snapshots ORDER BY snapshot_date DESC LIMIT ?""",
                (limit,),
            ).fetchall()
            return [dict(r) for r in reversed(rows)]

    # ── Watchlist ─────────────────────────────────────────────────────────────

    def get_watchlist(self) -> List[Dict]:
        """Return all watchlist entries."""
        with self.get_connection() as conn:
            rows = conn.execute("SELECT * FROM watchlist ORDER BY symbol").fetchall()
            return [dict(r) for r in rows]

    def add_watchlist(
        self,
        symbol: str,
        name: Optional[str] = None,
        asset_type: Optional[str] = None,
        buy_below: Optional[float] = None,
        notes: Optional[str] = None,
    ) -> int:
        """Add (or update) a watchlist symbol."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                """INSERT INTO watchlist (symbol, name, asset_type, buy_below, notes)
                   VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT(symbol) DO UPDATE SET
                       name = COALESCE(excluded.name, name),
                       asset_type = COALESCE(excluded.asset_type, asset_type),
                       buy_below = COALESCE(excluded.buy_below, buy_below),
                       notes = COALESCE(excluded.notes, notes)""",
                (symbol.upper(), name, asset_type, buy_below, notes),
            )
            conn.commit()
            return cursor.lastrowid

    def delete_watchlist(self, symbol: str) -> bool:
        """Remove a symbol from the watchlist."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                "DELETE FROM watchlist WHERE symbol = ?", (symbol.upper(),)
            )
            conn.commit()
            return cursor.rowcount > 0

    # ── Goals ─────────────────────────────────────────────────────────────────

    def get_goals(self) -> List[Dict]:
        """Return all savings goals."""
        with self.get_connection() as conn:
            rows = conn.execute("SELECT * FROM goals ORDER BY target_date").fetchall()
            return [dict(r) for r in rows]

    def get_goal(self, goal_id: int) -> Optional[Dict]:
        """Get a goal by ID."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM goals WHERE id = ?", (goal_id,)
            ).fetchone()
            return dict(row) if row else None

    def create_goal(
        self,
        name: str,
        target_amount_eur: float,
        target_date: str,
        monthly_contribution_eur: float = 0,
        expected_return_pct: float = 7.0,
        start_networth_eur: Optional[float] = None,
        notes: Optional[str] = None,
    ) -> int:
        """Create a savings goal.

        Args:
            start_networth_eur: Net worth when the goal was set; the baseline
                that progress and saving pace are measured from.
            notes: Free text — what the goal is for, assumptions.
        """
        with self.get_connection() as conn:
            cursor = conn.execute(
                """INSERT INTO goals
                       (name, target_amount_eur, target_date,
                        monthly_contribution_eur, expected_return_pct,
                        start_networth_eur, notes)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (
                    name,
                    target_amount_eur,
                    target_date,
                    monthly_contribution_eur,
                    expected_return_pct,
                    start_networth_eur,
                    notes,
                ),
            )
            conn.commit()
            return cursor.lastrowid

    def update_goal(
        self,
        goal_id: int,
        name: str,
        target_amount_eur: float,
        target_date: str,
        monthly_contribution_eur: float,
        expected_return_pct: float,
        start_networth_eur: Optional[float] = None,
        notes: Optional[str] = None,
    ) -> bool:
        """Update an existing savings goal. Returns False if not found.

        ``start_networth_eur`` and ``notes`` are left unchanged when None, so
        a client that only knows the original five fields can't wipe them.
        """
        with self.get_connection() as conn:
            cursor = conn.execute(
                """UPDATE goals
                   SET name=?, target_amount_eur=?, target_date=?,
                       monthly_contribution_eur=?, expected_return_pct=?,
                       start_networth_eur=COALESCE(?, start_networth_eur),
                       notes=COALESCE(?, notes),
                       updated_at=CURRENT_TIMESTAMP
                   WHERE id=?""",
                (
                    name,
                    target_amount_eur,
                    target_date,
                    monthly_contribution_eur,
                    expected_return_pct,
                    start_networth_eur,
                    notes,
                    goal_id,
                ),
            )
            conn.commit()
            return cursor.rowcount > 0

    def delete_goal(self, goal_id: int) -> bool:
        """Delete a goal."""
        with self.get_connection() as conn:
            cursor = conn.execute("DELETE FROM goals WHERE id = ?", (goal_id,))
            conn.commit()
            return cursor.rowcount > 0

    # ── Decision journal ─────────────────────────────────────────────────────

    DECISION_ACTIONS = ("buy", "sell", "hold", "dca", "rebalance", "traspaso", "other")
    DECISION_RATINGS = ("good", "bad", "neutral", "unclear")
    _DECISION_FIELDS = (
        "decided_on",
        "symbol",
        "asset_id",
        "action",
        "title",
        "rationale",
        "expectation",
        "review_on",
        "price_at_decision",
        "currency",
        "outcome",
        "outcome_rating",
        "reviewed_at",
        "source",
    )

    def create_decision(self, **fields: Any) -> int:
        """Insert a journal entry; keys outside ``_DECISION_FIELDS`` are ignored."""
        row = {k: v for k, v in fields.items() if k in self._DECISION_FIELDS}
        if not row.get("decided_on") or not row.get("action") or not row.get("title"):
            raise ValueError("decided_on, action and title are required")
        if row["action"] not in self.DECISION_ACTIONS:
            raise ValueError(f"unknown action {row['action']!r}")
        cols = ", ".join(row)
        marks = ", ".join("?" for _ in row)
        with self.get_connection() as conn:
            cursor = conn.execute(
                f"INSERT INTO decisions ({cols}) VALUES ({marks})", list(row.values())
            )
            conn.commit()
            return cursor.lastrowid

    def get_decision(self, decision_id: int) -> Optional[Dict]:
        """One journal entry, or None."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM decisions WHERE id = ?", (decision_id,)
            ).fetchone()
            return dict(row) if row else None

    def get_decisions(
        self, status: str = "all", symbol: Optional[str] = None
    ) -> List[Dict]:
        """Journal entries, newest decision first.

        Args:
            status: ``open`` (not yet reviewed), ``reviewed`` or ``all``.
            symbol: limit to one symbol (case-insensitive).
        """
        conditions, params = [], []
        if status == "open":
            conditions.append("reviewed_at IS NULL")
        elif status == "reviewed":
            conditions.append("reviewed_at IS NOT NULL")
        elif status != "all":
            raise ValueError(f"unknown status {status!r}")
        if symbol:
            conditions.append("UPPER(symbol) = ?")
            params.append(symbol.upper())
        query = "SELECT * FROM decisions"
        if conditions:
            query += " WHERE " + " AND ".join(conditions)
        query += " ORDER BY decided_on DESC, id DESC"
        with self.get_connection() as conn:
            return [dict(r) for r in conn.execute(query, params).fetchall()]

    def update_decision(self, decision_id: int, **fields: Any) -> bool:
        """Update the given fields of a journal entry (unknown keys ignored)."""
        row = {k: v for k, v in fields.items() if k in self._DECISION_FIELDS}
        if not row:
            return False
        if "action" in row and row["action"] not in self.DECISION_ACTIONS:
            raise ValueError(f"unknown action {row['action']!r}")
        if row.get("outcome_rating") is not None and (
            row["outcome_rating"] not in self.DECISION_RATINGS
        ):
            raise ValueError(f"unknown outcome_rating {row['outcome_rating']!r}")
        sets = ", ".join(f"{k} = ?" for k in row) + ", updated_at = CURRENT_TIMESTAMP"
        with self.get_connection() as conn:
            cursor = conn.execute(
                f"UPDATE decisions SET {sets} WHERE id = ?",
                list(row.values()) + [decision_id],
            )
            conn.commit()
            return cursor.rowcount > 0

    def delete_decision(self, decision_id: int) -> bool:
        """Delete a journal entry."""
        with self.get_connection() as conn:
            cursor = conn.execute("DELETE FROM decisions WHERE id = ?", (decision_id,))
            conn.commit()
            return cursor.rowcount > 0

    # ── Position caps ─────────────────────────────────────────────────────────

    CAP_SCOPES = ("symbol", "sector", "asset_type")

    @staticmethod
    def _cap_key(scope: str, key: str) -> str:
        """Normalise a cap key: symbols are upper-cased, the rest trimmed."""
        key = (key or "").strip()
        return key.upper() if scope == "symbol" else key

    def create_position_cap(
        self, scope: str, key: str, max_pct: float, note: Optional[str] = None
    ) -> int:
        """Insert a cap; raises ValueError on a bad scope/key/percentage."""
        if scope not in self.CAP_SCOPES:
            raise ValueError(f"unknown scope {scope!r}")
        key = self._cap_key(scope, key)
        if not key:
            raise ValueError("key is required")
        if not 0 < float(max_pct) <= 100:
            raise ValueError("max_pct must be above 0 and at most 100")
        # checked first: get_connection() turns any exception inside it,
        # IntegrityError and ValueError alike, into DatabaseError
        if any(c["key"] == key for c in self.get_position_caps(scope)):
            raise ValueError(f"a {scope} cap for {key!r} already exists")
        with self.get_connection() as conn:
            cursor = conn.execute(
                "INSERT INTO position_caps (scope, key, max_pct, note) "
                "VALUES (?, ?, ?, ?)",
                (scope, key, float(max_pct), note),
            )
            conn.commit()
            return cursor.lastrowid

    def get_position_caps(self, scope: Optional[str] = None) -> List[Dict]:
        """All caps (optionally one scope), ordered by scope then key."""
        query = "SELECT * FROM position_caps"
        params: list = []
        if scope:
            query += " WHERE scope = ?"
            params.append(scope)
        query += " ORDER BY scope, key"
        with self.get_connection() as conn:
            return [dict(r) for r in conn.execute(query, params).fetchall()]

    def get_position_cap(self, cap_id: int) -> Optional[Dict]:
        """One cap, or None."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM position_caps WHERE id = ?", (cap_id,)
            ).fetchone()
            return dict(row) if row else None

    def update_position_cap(
        self,
        cap_id: int,
        max_pct: Optional[float] = None,
        note: Optional[str] = None,
        key: Optional[str] = None,
    ) -> bool:
        """Change a cap's percentage, note or key (None leaves a field alone)."""
        current = self.get_position_cap(cap_id)
        if not current:
            return False
        sets, params = [], []
        if max_pct is not None:
            if not 0 < float(max_pct) <= 100:
                raise ValueError("max_pct must be above 0 and at most 100")
            sets.append("max_pct = ?")
            params.append(float(max_pct))
        if note is not None:
            sets.append("note = ?")
            params.append(note)
        if key is not None:
            key = self._cap_key(current["scope"], key)
            if not key:
                raise ValueError("key is required")
            if any(
                c["key"] == key and c["id"] != cap_id
                for c in self.get_position_caps(current["scope"])
            ):
                raise ValueError("a cap for that key already exists")
            sets.append("key = ?")
            params.append(key)
        if not sets:
            return False
        sets.append("updated_at = CURRENT_TIMESTAMP")
        with self.get_connection() as conn:
            cursor = conn.execute(
                f"UPDATE position_caps SET {', '.join(sets)} WHERE id = ?",
                params + [cap_id],
            )
            conn.commit()
            return cursor.rowcount > 0

    def delete_position_cap(self, cap_id: int) -> bool:
        """Delete a cap."""
        with self.get_connection() as conn:
            cursor = conn.execute("DELETE FROM position_caps WHERE id = ?", (cap_id,))
            conn.commit()
            return cursor.rowcount > 0

    # ── Budgets ───────────────────────────────────────────────────────────────

    def _touch_budget(self, conn: sqlite3.Connection, budget_id: int) -> None:
        """Bump a budget's updated_at. Called after any change to its lines.

        budgets has an updated_at column but no trigger — the trigger loop in
        _create_all_tables covers a fixed set of older tables only.
        """
        conn.execute(
            "UPDATE budgets SET updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (budget_id,),
        )

    def list_budgets(self) -> List[Dict]:
        """Return every budget, newest first, each with its line_count."""
        with self.get_connection() as conn:
            rows = conn.execute(
                """
                SELECT b.id, b.name, b.description, b.is_active,
                       b.created_at, b.updated_at,
                       (SELECT COUNT(*) FROM budget_lines l WHERE l.budget_id = b.id)
                           AS line_count
                FROM budgets b
                ORDER BY b.is_active DESC, b.name
                """
            ).fetchall()
            return [dict(r) for r in rows]

    def get_budget(self, budget_id: int) -> Optional[Dict]:
        """Get one budget by id."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM budgets WHERE id = ?", (budget_id,)
            ).fetchone()
            return dict(row) if row else None

    def get_budget_by_name(self, name: str) -> Optional[Dict]:
        """Get one budget by its (unique) name."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM budgets WHERE name = ?", (name,)
            ).fetchone()
            return dict(row) if row else None

    def get_active_budget(self) -> Optional[Dict]:
        """Get the budget currently flagged active, if any."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM budgets WHERE is_active = 1 ORDER BY id LIMIT 1"
            ).fetchone()
            return dict(row) if row else None

    def create_budget(
        self, name: str, description: Optional[str] = None, is_active: bool = False
    ) -> int:
        """Create a budget. Pass is_active to make it the active one."""
        with self.get_connection() as conn:
            if is_active:
                conn.execute("UPDATE budgets SET is_active = 0")
            cursor = conn.execute(
                "INSERT INTO budgets (name, description, is_active) VALUES (?, ?, ?)",
                (name, description, 1 if is_active else 0),
            )
            conn.commit()
            return cursor.lastrowid

    def update_budget(self, budget_id: int, **kwargs: Any) -> bool:
        """Update a budget's name/description. Returns False if nothing to do."""
        valid_fields = {"name", "description"}
        update_fields = {k: v for k, v in kwargs.items() if k in valid_fields}
        if not update_fields:
            return False
        with self.get_connection() as conn:
            set_clause = ", ".join(f"{field} = ?" for field in update_fields)
            values = list(update_fields.values()) + [budget_id]
            cursor = conn.execute(
                f"UPDATE budgets SET {set_clause}, updated_at = CURRENT_TIMESTAMP "
                f"WHERE id = ?",
                values,
            )
            conn.commit()
            return cursor.rowcount > 0

    def set_active_budget(self, budget_id: int) -> bool:
        """Make one budget active, clearing the flag on every other one.

        Both statements run inside a single connection/transaction so there is
        never a moment with zero or two active budgets.
        """
        with self.get_connection() as conn:
            exists = conn.execute(
                "SELECT 1 FROM budgets WHERE id = ?", (budget_id,)
            ).fetchone()
            if not exists:
                return False
            conn.execute("UPDATE budgets SET is_active = 0")
            conn.execute(
                "UPDATE budgets SET is_active = 1, updated_at = CURRENT_TIMESTAMP "
                "WHERE id = ?",
                (budget_id,),
            )
            conn.commit()
            return True

    def delete_budget(self, budget_id: int) -> bool:
        """Delete a budget. Its lines go with it (ON DELETE CASCADE)."""
        with self.get_connection() as conn:
            cursor = conn.execute("DELETE FROM budgets WHERE id = ?", (budget_id,))
            conn.commit()
            return cursor.rowcount > 0

    def list_budget_lines(self, budget_id: int) -> List[Dict]:
        """Return a budget's lines. ``overrides`` comes back as raw JSON text."""
        with self.get_connection() as conn:
            rows = conn.execute(
                "SELECT * FROM budget_lines WHERE budget_id = ? "
                "ORDER BY line_type, ref_key",
                (budget_id,),
            ).fetchall()
            return [dict(r) for r in rows]

    def get_budget_line(self, line_id: int) -> Optional[Dict]:
        """Get one budget line by id."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM budget_lines WHERE id = ?", (line_id,)
            ).fetchone()
            return dict(row) if row else None

    def find_budget_line(
        self, budget_id: int, line_type: str, ref_key: str
    ) -> Optional[Dict]:
        """Find a line by its (budget_id, line_type, ref_key) natural key."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM budget_lines "
                "WHERE budget_id = ? AND line_type = ? AND ref_key = ?",
                (budget_id, line_type, ref_key),
            ).fetchone()
            return dict(row) if row else None

    def create_budget_line(
        self,
        budget_id: int,
        line_type: str,
        ref_key: str,
        monthly_amount: float = 0,
        overrides: Optional[str] = None,
        link_id: Optional[int] = None,
        notes: Optional[str] = None,
        period: str = "monthly",
        rollover: bool = False,
        link_type: str = "manual",
    ) -> int:
        """Create a budget line.

        Args:
            overrides: Per-month exceptions as a JSON object string,
                ``{"2026-03": 450.0}`` — serialized by the caller, stored
                verbatim.
            period: ``monthly`` or ``yearly``; a yearly line's
                ``monthly_amount`` holds the yearly figure.
            rollover: carry under- or overspend over within the calendar year.
        """
        with self.get_connection() as conn:
            cursor = conn.execute(
                """INSERT INTO budget_lines
                       (budget_id, line_type, ref_key, monthly_amount,
                        overrides, link_id, notes, period, rollover,
                        link_type)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    budget_id,
                    line_type,
                    ref_key,
                    monthly_amount,
                    overrides,
                    link_id,
                    notes,
                    period,
                    1 if rollover else 0,
                    link_type or "manual",
                ),
            )
            self._touch_budget(conn, budget_id)
            conn.commit()
            return cursor.lastrowid

    def update_budget_line(self, line_id: int, **kwargs: Any) -> bool:
        """Update a budget line's amount/overrides/link/notes/period/rollover."""
        valid_fields = {
            "line_type",
            "ref_key",
            "monthly_amount",
            "overrides",
            "link_id",
            "notes",
            "period",
            "rollover",
            "link_type",
        }
        update_fields = {k: v for k, v in kwargs.items() if k in valid_fields}
        if "rollover" in update_fields:
            update_fields["rollover"] = 1 if update_fields["rollover"] else 0
        if not update_fields:
            return False
        with self.get_connection() as conn:
            set_clause = ", ".join(f"{field} = ?" for field in update_fields)
            values = list(update_fields.values()) + [line_id]
            cursor = conn.execute(
                f"UPDATE budget_lines SET {set_clause} WHERE id = ?", values
            )
            row = conn.execute(
                "SELECT budget_id FROM budget_lines WHERE id = ?", (line_id,)
            ).fetchone()
            if row:
                self._touch_budget(conn, row[0])
            conn.commit()
            return cursor.rowcount > 0

    def delete_budget_line(self, line_id: int) -> bool:
        """Delete a single budget line."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT budget_id FROM budget_lines WHERE id = ?", (line_id,)
            ).fetchone()
            cursor = conn.execute("DELETE FROM budget_lines WHERE id = ?", (line_id,))
            if row:
                self._touch_budget(conn, row[0])
            conn.commit()
            return cursor.rowcount > 0

    def upsert_budget_lines(self, budget_id: int, lines: List[Dict]) -> Dict[str, int]:
        """Insert-or-update many lines in one transaction (the grid save).

        Each dict needs ``line_type`` and ``ref_key`` (the natural key) plus any
        of monthly_amount/overrides/link_id/notes. Existing lines matching the
        natural key are updated in place, so ids — and anything referencing
        them, like dismissed action items — survive a bulk save.

        Returns:
            Counts as ``{"created": n, "updated": n}``.
        """
        created = updated = 0
        with self.get_connection() as conn:
            for line in lines:
                existing = conn.execute(
                    "SELECT id FROM budget_lines "
                    "WHERE budget_id = ? AND line_type = ? AND ref_key = ?",
                    (budget_id, line["line_type"], line["ref_key"]),
                ).fetchone()
                if existing:
                    conn.execute(
                        """UPDATE budget_lines
                           SET monthly_amount = ?, overrides = ?, link_id = ?,
                               notes = ?,
                               period = COALESCE(?, period),
                               rollover = COALESCE(?, rollover),
                               link_type = COALESCE(?, link_type)
                           WHERE id = ?""",
                        (
                            line.get("monthly_amount", 0),
                            line.get("overrides"),
                            line.get("link_id"),
                            line.get("notes"),
                            line.get("period"),
                            (
                                None
                                if line.get("rollover") is None
                                else int(bool(line["rollover"]))
                            ),
                            line.get("link_type"),
                            existing[0],
                        ),
                    )
                    updated += 1
                else:
                    conn.execute(
                        """INSERT INTO budget_lines
                               (budget_id, line_type, ref_key, monthly_amount,
                                overrides, link_id, notes, period, rollover,
                                link_type)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            budget_id,
                            line["line_type"],
                            line["ref_key"],
                            line.get("monthly_amount", 0),
                            line.get("overrides"),
                            line.get("link_id"),
                            line.get("notes"),
                            line.get("period") or "monthly",
                            1 if line.get("rollover") else 0,
                            line.get("link_type") or "manual",
                        ),
                    )
                    created += 1
            self._touch_budget(conn, budget_id)
            conn.commit()
        return {"created": created, "updated": updated}

    # ── Chat sessions ──────────────────────────────────────────────────────────

    def _ensure_chat_sessions(self, conn: sqlite3.Connection) -> None:
        """Create chat_sessions table if missing (defensive — migration may not have run)."""
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS chat_sessions (
                id               TEXT PRIMARY KEY,
                name             TEXT NOT NULL,
                created_at       TEXT NOT NULL,
                last_message_at  TEXT NOT NULL,
                message_count    INTEGER DEFAULT 0,
                messages         TEXT DEFAULT '[]'
            )
            """
        )
        conn.commit()

    def create_chat_session(self, id: str, name: str) -> None:
        """Create a new named chat session."""
        with self.get_connection() as conn:
            try:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO chat_sessions (id, name, created_at, last_message_at)
                    VALUES (?, ?, strftime('%Y-%m-%d %H:%M:%f', 'now'),
                                strftime('%Y-%m-%d %H:%M:%f', 'now'))
                    """,
                    (id, name),
                )
                conn.commit()
            except Exception:
                self._ensure_chat_sessions(conn)
                conn.execute(
                    """
                    INSERT OR IGNORE INTO chat_sessions (id, name, created_at, last_message_at)
                    VALUES (?, ?, strftime('%Y-%m-%d %H:%M:%f', 'now'),
                                strftime('%Y-%m-%d %H:%M:%f', 'now'))
                    """,
                    (id, name),
                )
                conn.commit()

    def get_chat_session(self, id: str) -> Optional[Dict]:
        """Return a chat session by id, or None if not found."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT id, name, created_at, last_message_at, message_count, messages "
                "FROM chat_sessions WHERE id = ?",
                (id,),
            ).fetchone()
        if row is None:
            return None
        result = dict(row)
        result["messages"] = json.loads(result.get("messages") or "[]")
        return result

    def list_chat_sessions(self) -> List[Dict]:
        """Return all chat sessions ordered by last_message_at DESC, then created_at DESC."""
        with self.get_connection() as conn:
            try:
                rows = conn.execute(
                    "SELECT id, name, created_at, last_message_at, message_count "
                    "FROM chat_sessions ORDER BY last_message_at DESC, created_at DESC"
                ).fetchall()
            except Exception:
                self._ensure_chat_sessions(conn)
                rows = []
        return [dict(r) for r in rows]

    def update_chat_session_activity(self, id: str, messages: list) -> None:
        """Persist messages list and update last_message_at + message_count."""
        with self.get_connection() as conn:
            conn.execute(
                """
                UPDATE chat_sessions
                SET messages = ?, last_message_at = datetime('now'), message_count = ?
                WHERE id = ?
                """,
                (json.dumps(messages), len(messages), id),
            )
            conn.commit()

    def delete_chat_session(self, id: str) -> bool:
        """Delete a chat session. Returns True if a row was deleted."""
        with self.get_connection() as conn:
            cursor = conn.execute("DELETE FROM chat_sessions WHERE id = ?", (id,))
            conn.commit()
        return cursor.rowcount > 0

    def rename_chat_session(self, id: str, name: str) -> bool:
        """Rename a chat session. Returns True if a row was updated."""
        with self.get_connection() as conn:
            cursor = conn.execute(
                "UPDATE chat_sessions SET name = ? WHERE id = ?", (name, id)
            )
            conn.commit()
        return cursor.rowcount > 0

    def backup_database(self, backup_path: str) -> bool:
        """Create database backup."""
        try:
            import shutil

            shutil.copy2(self.db_path, backup_path)
            self.logger.info(f"Database backed up to {backup_path}")
            return True
        except Exception as e:
            self.logger.error(f"Database backup failed: {e}")
            return False


# Convenience function to get database instance
def get_database(db_path: str = "portfolio.db") -> Database:
    """Get database instance."""
    return Database(db_path)


if __name__ == "__main__":
    # Example usage
    db = get_database()

    # Create sample asset
    asset_id = db.create_asset(
        symbol="AAPL",
        name="Apple Inc.",
        asset_type="stock",
        exchange="NASDAQ",
        sector="Technology",
    )

    # Create sample transaction
    transaction_id = db.create_transaction(
        asset_id=asset_id,
        transaction_type="buy",
        quantity=100,
        price=150.00,
        total_amount=15000.00,
        transaction_date="2024-01-15",
    )

    # Create sample price
    price_id = db.create_price(asset_id=asset_id, price=155.00, price_date="2024-01-15")

    # Set configuration
    db.set_config("default_currency", "USD", "string", "Default portfolio currency")
    db.set_config("risk_tolerance", 0.7, "float", "Risk tolerance level (0-1)")

    # Get portfolio summary
    summary = db.get_portfolio_summary()
    print(f"Portfolio Summary: {summary}")
