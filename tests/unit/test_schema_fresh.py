"""Fresh-DB schema checks for v35+: every table/column/index each version added.

The migration-from-previous-version and rerun tests stay in the per-version
``test_schema_vNN.py`` modules; this file only covers what a brand-new database
must contain.
"""

import pytest

from portf_manager.database import DATABASE_VERSION, Database


@pytest.fixture(scope="module")
def fresh_schema(tmp_path_factory) -> dict:
    """Tables -> columns/indexes and the stored version of one fresh database."""
    db = Database(str(tmp_path_factory.mktemp("fresh") / "t.db"))
    with db.get_connection() as conn:
        tables = [
            r[0]
            for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
        ]
        schema = {
            t: {
                "columns": {r[1] for r in conn.execute(f"PRAGMA table_info({t})")},
                "indexes": {r[1] for r in conn.execute(f"PRAGMA index_list({t})")},
            }
            for t in tables
        }
        version = conn.execute("SELECT MAX(version) FROM database_version").fetchone()[
            0
        ]
    return {"tables": schema, "version": version}


# (version that added it, table, columns that must exist, indexes that must exist)
FRESH_SCHEMA_CASES = [
    (35, "manual_assets", {"as_of"}, set()),
    (35, "loans", set(), set()),
    (35, "account_valuations", set(), set()),
    (35, "retirement_incomes", set(), set()),
    (36, "goals", {"start_networth_eur", "notes"}, set()),
    (37, "wealth_scenarios", set(), set()),
    (38, "portfolios", {"is_managed"}, set()),
    (38, "decisions", set(), set()),
    (39, "research_history", set(), {"idx_research_history_symbol"}),
    (
        40,
        "position_caps",
        {"scope", "key", "max_pct", "note", "created_at", "updated_at"},
        set(),
    ),
    (41, "spending_transactions", {"transfer_source"}, set()),
    (42, "spending_categories", {"essentiality"}, set()),
    (
        42,
        "reports",
        {"id", "title", "content_md", "source_session_id", "created_at", "updated_at"},
        set(),
    ),
    (43, "spending_transactions", {"one_off"}, set()),
    (43, "budget_lines", {"period", "rollover"}, set()),
    (44, "budget_lines", {"link_type"}, set()),
    (
        45,
        "loan_rate_periods",
        {
            "id",
            "loan_id",
            "from_date",
            "annual_rate_pct",
            "balance_eur",
            "note",
            "created_at",
        },
        set(),
    ),
    (
        46,
        "planned_items",
        {
            "id",
            "date",
            "description",
            "amount",
            "currency",
            "kind",
            "portfolio_id",
            "done",
            "notes",
            "created_at",
            "updated_at",
        },
        set(),
    ),
    (47, "networth_snapshots", set(), set()),
    (47, "recurring_resolutions", set(), set()),
    (47, "month_closes", set(), set()),
    (48, "portfolios", {"exclude_from_performance"}, set()),
    (
        48,
        "portfolio_snapshot_parts",
        {"snapshot_date", "portfolio_id", "value_eur", "cost_eur"},
        set(),
    ),
    (49, "portfolios", {"custody_country"}, set()),
    (
        49,
        "foreign_declarations",
        {"year", "block", "value_eur", "filed_on", "note"},
        set(),
    ),
]


@pytest.mark.parametrize(
    "version,table,columns,indexes",
    FRESH_SCHEMA_CASES,
    ids=[f"v{v}-{t}" for v, t, _, _ in FRESH_SCHEMA_CASES],
)
def test_fresh_db_is_current_and_has_schema_object(
    fresh_schema: dict, version: int, table: str, columns: set, indexes: set
) -> None:
    """A fresh DB is at DATABASE_VERSION and carries what version N added."""
    assert DATABASE_VERSION >= version
    assert fresh_schema["version"] == DATABASE_VERSION
    assert table in fresh_schema["tables"]
    assert columns <= fresh_schema["tables"][table]["columns"]
    assert indexes <= fresh_schema["tables"][table]["indexes"]


def test_fresh_reports_table_has_exactly_its_columns(fresh_schema: dict) -> None:
    """v42's reports table has no stray columns (the cases above only check
    that the listed ones are present)."""
    assert fresh_schema["tables"]["reports"]["columns"] == {
        "id",
        "title",
        "content_md",
        "source_session_id",
        "created_at",
        "updated_at",
    }
