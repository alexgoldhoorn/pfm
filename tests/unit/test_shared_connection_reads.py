"""Read-heavy aggregates run in one shared connection, and the per-day cost
replay is one pass (UX round 7, load time)."""

import inspect
import random
from datetime import date

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from portf_manager.database import Database
from portf_manager.positions import compute_positions, positions_by_day
from portf_manager.services.balance_sheet import build_balance_sheet
from portf_manager.services.performance import snapshot_history_check
from portf_server.dependencies import reuses_connection


@pytest.fixture
def db(tmp_path):
    return Database(str(tmp_path / "shared.db"))


def _count_opens(db, monkeypatch):
    opened = []
    real = db._open_connection

    def counting():
        conn = real()
        opened.append(conn)
        return conn

    monkeypatch.setattr(db, "_open_connection", counting)
    return opened


def _seed(db):
    pid = db.get_or_create_portfolio("Example Broker", base_currency="EUR")
    for sym in ("EXA", "EXB", "EXC"):
        aid = db.create_asset(sym, f"Example {sym} Corp", "stock", currency="EUR")
        db.create_transaction(
            portfolio_id=pid,
            asset_id=aid,
            transaction_type="buy",
            quantity=10,
            price=10.0,
            total_amount=100.0,
            transaction_date="2026-01-05",
            currency="EUR",
        )
    return pid


def test_build_balance_sheet_opens_one_connection(db, monkeypatch):
    _seed(db)
    opened = _count_opens(db, monkeypatch)
    sheet = build_balance_sheet(
        db, date(2026, 10, 18), fx=lambda c: 1.0, fx_on=lambda c, d: 1.0
    )
    assert len(opened) == 1
    assert sheet["totals"]["net_worth_eur"] is not None


def test_build_balance_sheet_reuses_an_outer_block(db, monkeypatch):
    _seed(db)
    with db.reuse_connection():
        opened = _count_opens(db, monkeypatch)
        build_balance_sheet(
            db, date(2026, 10, 18), fx=lambda c: 1.0, fx_on=lambda c, d: 1.0
        )
    assert opened == []


def test_build_balance_sheet_takes_a_db_without_reuse_connection(db):
    class Plain:
        def __getattr__(self, name):
            if name == "reuse_connection":
                raise AttributeError(name)
            return getattr(db, name)

    _seed(db)
    a = build_balance_sheet(
        Plain(), date(2026, 10, 18), fx=lambda c: 1.0, fx_on=lambda c, d: 1.0
    )
    b = build_balance_sheet(
        db, date(2026, 10, 18), fx=lambda c: 1.0, fx_on=lambda c, d: 1.0
    )
    assert a == b


def test_reuses_connection_keeps_the_signature_and_shares_one_connection(
    db, monkeypatch
):
    def get_db():
        return db

    @reuses_connection
    def endpoint(limit: int = 3, database: Database = Depends(get_db)) -> dict:
        with database.get_connection() as a:
            pass
        with database.get_connection() as b:
            pass
        return {"same": a is b, "limit": limit}

    assert list(inspect.signature(endpoint).parameters) == ["limit", "database"]
    app = FastAPI()
    app.get("/x")(endpoint)
    opened = _count_opens(db, monkeypatch)
    resp = TestClient(app).get("/x?limit=5")
    assert resp.status_code == 200
    assert resp.json() == {"same": True, "limit": 5}
    assert len(opened) == 1


def test_reuses_connection_without_a_database_argument_just_calls():
    @reuses_connection
    def endpoint(limit: int = 3) -> int:
        return limit * 2

    assert endpoint(limit=4) == 8


def test_reuses_connection_refuses_async_endpoints():
    async def endpoint():
        return 1

    with pytest.raises(TypeError):
        reuses_connection(endpoint)


def _random_transactions(seed: int) -> list[dict]:
    rnd = random.Random(seed)
    rows = []
    for i in range(120):
        day = f"2025-{rnd.randint(1, 12):02d}-{rnd.randint(1, 28):02d}"
        kind = rnd.choice(["buy", "buy", "sell", "split", "dividend"])
        qty = rnd.choice([0.5, 2.0]) if kind == "split" else rnd.uniform(1, 20)
        rows.append(
            {
                "id": i + 1,
                "asset_id": rnd.randint(1, 5),
                "transaction_type": kind,
                "quantity": qty,
                "total_amount": rnd.uniform(10, 500),
                # Some rows carry a time, as stored dates sometimes do.
                "transaction_date": day + (" 10:30:00" if i % 7 == 0 else ""),
            }
        )
    return rows


@pytest.mark.parametrize("seed", [1, 2, 3])
def test_positions_by_day_matches_compute_positions_on_each_prefix(seed):
    rows = _random_transactions(seed)
    seen = []
    for day, positions in positions_by_day(rows, lambda t: t["transaction_date"][:10]):
        expected, _ = compute_positions(
            [t for t in rows if t["transaction_date"][:10] <= day]
        )
        assert positions == expected
        seen.append(day)
    assert seen == sorted({t["transaction_date"][:10] for t in rows})


def test_positions_by_day_of_nothing_yields_nothing():
    assert list(positions_by_day([], lambda t: t["transaction_date"])) == []


def _old_cost_on(rows: list[dict]) -> dict[str, float]:
    """The replay the one-pass version replaced, as the reference."""
    out = {}
    for day in sorted({t["transaction_date"][:10] for t in rows}):
        positions, _ = compute_positions(
            [t for t in rows if t["transaction_date"][:10] <= day]
        )
        out[day] = sum(p["cost"] for p in positions.values() if p["quantity"] > 0)
    return out


@pytest.mark.parametrize("seed", [4, 5])
def test_snapshot_history_check_matches_the_full_replay(seed):
    rows = _random_transactions(seed)
    cost_on = _old_cost_on(rows)
    days = sorted(cost_on)
    # One snapshot a day from the first trade, every third one off by 5 %.
    snaps = []
    stale_expected = 0
    first_stale = None
    for n, day in enumerate(days):
        cost = cost_on[day]
        if n % 3 == 0 and cost > 0:
            cost *= 1.05
            stale_expected += 1
            first_stale = first_stale or day
        snaps.append({"snapshot_date": day, "total_cost_eur": cost})
    out = snapshot_history_check(snaps, rows, rows)
    assert out["checked_days"] == len(days)
    assert out["stale_days"] == stale_expected
    assert out["first_stale_date"] == first_stale
