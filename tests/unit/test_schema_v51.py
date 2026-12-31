"""Schema v51: utility bills, on a fresh and on an upgraded database."""

import sqlite3

import pytest

from portf_manager.database import DATABASE_VERSION, Database, DatabaseError

BILL = {
    "kind": "water",
    "supplier": "Example Water",
    "period_start": "2026-01-01",
    "period_end": "2026-03-31",
    "usage": 12.0,
    "unit": "m3",
    "total_eur": 60.0,
}


def _columns(path) -> set:
    with sqlite3.connect(path) as conn:
        return {r[1] for r in conn.execute("PRAGMA table_info(utility_bills)")}


def test_an_upgrade_gives_the_same_table_as_a_fresh_database(tmp_path):
    fresh, old = tmp_path / "fresh.db", tmp_path / "old.db"
    Database(str(fresh))
    Database(str(old))
    with sqlite3.connect(old) as conn:
        conn.execute("DROP TABLE utility_bills")
        conn.execute("DELETE FROM database_version")
        conn.execute("INSERT INTO database_version (version) VALUES (50)")
    db = Database(str(old))
    assert _columns(old) == _columns(fresh) != set()
    with db.get_connection() as conn:
        version = conn.execute(
            "SELECT version FROM database_version ORDER BY version DESC LIMIT 1"
        ).fetchone()[0]
    assert version == DATABASE_VERSION
    assert db.get_utility_bill(db.create_utility_bill(**BILL))["usage"] == 12.0


@pytest.mark.parametrize(
    "over",
    [{"kind": "internet"}, {"unit": "litre"}, {"period_end": "2025-12-31"}],
)
def test_the_table_refuses_impossible_bills(tmp_path, over):
    db = Database(str(tmp_path / "x.db"))
    with pytest.raises(DatabaseError):
        db.create_utility_bill(**{**BILL, **over})
