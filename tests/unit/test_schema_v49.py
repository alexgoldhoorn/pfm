"""Schema v49: portfolios.custody_country and foreign_declarations."""

import sqlite3

import pytest

from portf_manager.database import DATABASE_VERSION, Database


def _make_v48_db(path) -> int:
    """A v48 database with one portfolio, without the v49 column and table."""
    db = Database(path)
    pid = db.create_portfolio("Example Broker", base_currency="EUR")
    raw = sqlite3.connect(path)
    raw.execute("DROP TABLE foreign_declarations")
    raw.execute("ALTER TABLE portfolios DROP COLUMN custody_country")
    raw.execute("DELETE FROM database_version")
    raw.execute("INSERT INTO database_version (version) VALUES (48)")
    raw.commit()
    raw.close()
    return pid


def test_migration_adds_an_unset_column_and_the_empty_table(tmp_path):
    path = str(tmp_path / "t.db")
    pid = _make_v48_db(path)
    db = Database(path)
    assert db.get_portfolio(pid)["custody_country"] is None
    assert db.list_foreign_declarations() == []
    with db.get_connection() as conn:
        version = conn.execute("SELECT MAX(version) FROM database_version").fetchone()[
            0
        ]
    assert version == DATABASE_VERSION == 49


def test_rerunning_the_migration_is_harmless(tmp_path):
    db = Database(str(tmp_path / "t.db"))
    pid = db.create_portfolio("Example Broker", custody_country="DE")
    db.upsert_foreign_declaration(2026, "securities", 61000.0)
    with db.get_connection() as conn:
        db._migrate_to_v49(conn)
    assert db.get_portfolio(pid)["custody_country"] == "DE"
    assert len(db.list_foreign_declarations()) == 1


def test_update_portfolio_sets_and_clears_the_country(tmp_path):
    db = Database(str(tmp_path / "t.db"))
    pid = db.create_portfolio("Example Broker")
    assert db.get_portfolio(pid)["custody_country"] is None
    assert db.update_portfolio(pid, custody_country="NL") is True
    assert db.get_portfolio(pid)["custody_country"] == "NL"
    assert db.update_portfolio(pid, custody_country=None) is True
    assert db.get_portfolio(pid)["custody_country"] is None


def test_upsert_replaces_the_row_of_a_year_and_block(tmp_path):
    db = Database(str(tmp_path / "t.db"))
    db.upsert_foreign_declaration(2026, "accounts", 52000.0)
    db.upsert_foreign_declaration(
        2026, "accounts", 53000.0, filed_on="2027-02-01", note="second"
    )
    db.upsert_foreign_declaration(2025, "crypto", 70000.0)
    assert db.list_foreign_declarations() == [
        {
            "year": 2025,
            "block": "crypto",
            "value_eur": 70000.0,
            "filed_on": None,
            "note": None,
        },
        {
            "year": 2026,
            "block": "accounts",
            "value_eur": 53000.0,
            "filed_on": "2027-02-01",
            "note": "second",
        },
    ]


def test_an_unknown_block_is_refused(tmp_path):
    db = Database(str(tmp_path / "t.db"))
    with pytest.raises(ValueError, match="unknown block"):
        db.upsert_foreign_declaration(2026, "property", 1.0)


def test_delete_reports_whether_a_row_went(tmp_path):
    db = Database(str(tmp_path / "t.db"))
    db.upsert_foreign_declaration(2026, "accounts", 52000.0)
    assert db.delete_foreign_declaration(2026, "accounts") is True
    assert db.delete_foreign_declaration(2026, "accounts") is False
