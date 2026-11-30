"""Schema v48: portfolios.exclude_from_performance and portfolio_snapshot_parts."""

import sqlite3

from portf_manager.database import DATABASE_VERSION, Database


def _make_v47_db(path) -> int:
    """A v47 database with one portfolio, without the v48 column and table."""
    db = Database(path)
    pid = db.create_portfolio("Example Broker", base_currency="EUR")
    raw = sqlite3.connect(path)
    raw.execute("DROP TABLE portfolio_snapshot_parts")
    raw.execute("ALTER TABLE portfolios DROP COLUMN exclude_from_performance")
    raw.execute("DELETE FROM database_version")
    raw.execute("INSERT INTO database_version (version) VALUES (47)")
    raw.commit()
    raw.close()
    return pid


def test_migration_adds_the_column_off_and_the_empty_table(tmp_path):
    path = str(tmp_path / "t.db")
    pid = _make_v47_db(path)
    db = Database(path)
    assert db.get_portfolio(pid)["exclude_from_performance"] == 0
    assert db.get_performance_excluded_portfolios() == []
    assert db.get_snapshot_parts() == []
    with db.get_connection() as conn:
        version = conn.execute("SELECT MAX(version) FROM database_version").fetchone()[
            0
        ]
    assert version == DATABASE_VERSION == 48


def test_new_portfolios_default_to_included(tmp_path):
    db = Database(str(tmp_path / "t.db"))
    pid = db.create_portfolio("Example Broker")
    assert db.get_portfolio(pid)["exclude_from_performance"] == 0
    emp = db.create_portfolio("Example Employer", exclude_from_performance=True)
    assert db.get_performance_excluded_portfolios() == [
        {"id": emp, "name": "Example Employer"}
    ]


def test_rerunning_the_migration_is_harmless(tmp_path):
    db = Database(str(tmp_path / "t.db"))
    pid = db.create_portfolio("Example Employer", exclude_from_performance=True)
    db.record_snapshot_parts("2027-01-05", {pid: (100.0, 90.0)})
    with db.get_connection() as conn:
        db._migrate_to_v48(conn)
    assert db.get_portfolio(pid)["exclude_from_performance"] == 1
    assert db.get_snapshot_parts() == [
        {
            "snapshot_date": "2027-01-05",
            "portfolio_id": pid,
            "value_eur": 100.0,
            "cost_eur": 90.0,
        }
    ]


def test_snapshot_parts_replace_the_whole_day(tmp_path):
    db = Database(str(tmp_path / "t.db"))
    db.record_snapshot_parts("2027-01-05", {1: (10.0, 10.0), 2: (5.0, 4.0)})
    db.record_snapshot_parts("2027-01-05", {1: (11.0, 10.0)})
    db.record_snapshot_parts("2027-01-06", {1: (12.0, 10.0)})
    assert [
        (r["snapshot_date"], r["portfolio_id"]) for r in db.get_snapshot_parts()
    ] == [
        ("2027-01-05", 1),
        ("2027-01-06", 1),
    ]
    assert db.get_snapshot_parts([2]) == []
    assert db.get_snapshot_part_dates() == {"2027-01-05", "2027-01-06"}
