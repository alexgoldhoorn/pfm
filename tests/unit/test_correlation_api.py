"""Tests for GET /api/v1/analytics/correlation (matrix plus value weights)."""

from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from portf_manager.database import Database

_TEST_API_KEY = "test-key-corr-abc123"
HEADERS = {"X-API-Key": _TEST_API_KEY}


@pytest.fixture
def client_db(tmp_path):
    from portf_server.app import app
    from portf_server.auth_middleware import APIKeyManager
    from portf_server.dependencies import get_api_key_manager, get_database

    db = Database(str(tmp_path / "corr.db"))
    km = APIKeyManager(db)
    km.create_api_key(key_name="test", description="test key", raw_key=_TEST_API_KEY)
    app.dependency_overrides[get_database] = lambda: db
    app.dependency_overrides[get_api_key_manager] = lambda: km
    yield TestClient(app), db
    app.dependency_overrides.clear()


def _seed_asset(db: Database, pid: int, symbol: str, qty: float, prices: list) -> None:
    aid = db.create_asset(symbol, f"{symbol} Example Corp", "etf", currency="EUR")
    start = date.today() - timedelta(days=len(prices) - 1)
    db.create_transaction(
        aid,
        "buy",
        qty,
        prices[0],
        qty * prices[0],
        start.isoformat(),
        portfolio_id=pid,
        currency="EUR",
    )
    for i, p in enumerate(prices):
        db.create_price(aid, p, (start + timedelta(days=i)).isoformat())


def test_weights_follow_market_value(client_db):
    client, db = client_db
    pid = db.get_or_create_portfolio("Test", base_currency="EUR")
    up = [100.0 + i + (i % 3) for i in range(20)]
    down = [100.0 - i * 0.5 + (i % 2) for i in range(20)]
    # Value weight = quantity times the last price, as a share of the total.
    _seed_asset(db, pid, "AAA", 3, up)
    _seed_asset(db, pid, "BBB", 1, down)
    r = client.get("/api/v1/analytics/correlation", headers=HEADERS)
    assert r.status_code == 200
    d = r.json()
    assert d["symbols"] == ["AAA", "BBB"]
    assert len(d["weights"]) == 2
    total = 3 * up[-1] + down[-1]
    assert d["weights"][0] == pytest.approx(3 * up[-1] / total * 100, abs=0.01)
    assert d["weights"][1] == pytest.approx(down[-1] / total * 100, abs=0.01)
    assert d["matrix"][0][0] == 1.0


def test_empty_response_has_weights_key(client_db):
    client, _ = client_db
    r = client.get("/api/v1/analytics/correlation", headers=HEADERS)
    assert r.status_code == 200
    assert r.json()["weights"] == []
