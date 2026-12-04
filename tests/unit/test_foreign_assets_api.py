"""API of the assets-abroad check (Modelo 720 / 721). Invented data only."""

from datetime import date

import pytest
from fastapi.testclient import TestClient

from portf_manager.database import Database
from portf_manager.services.action_items import checks_for_tests
from portf_manager.services.foreign_assets import NOTE, check_foreign_assets

_KEY = "test-key-foreign-assets-123"
HEADERS = {"X-API-Key": _KEY}
URL = "/api/v1/analytics/foreign-assets"
LAST_YEAR = date.today().year - 1


@pytest.fixture
def env(tmp_path, monkeypatch):
    """(TestClient, db) with FX at 1."""
    from portf_server.app import app
    from portf_server.auth_middleware import APIKeyManager
    from portf_server.dependencies import get_api_key_manager, get_database
    from portf_server.routers import analytics

    db = Database(str(tmp_path / "fa_api.db"))
    km = APIKeyManager(db)
    km.create_api_key(key_name="test", description="test", raw_key=_KEY)
    monkeypatch.setattr(analytics, "_fx_on", lambda _db, c, d: 1.0)
    app.dependency_overrides[get_database] = lambda: db
    app.dependency_overrides[get_api_key_manager] = lambda: km
    yield TestClient(app), db
    app.dependency_overrides.clear()


def _hold_abroad(db, value: float) -> None:
    pid = db.create_portfolio("Example Broker DE", "EUR", custody_country="DE")
    aid = db.create_asset("US0000000001", "Example Corp", "stock", currency="EUR")
    db.create_price(aid, value, f"{LAST_YEAR}-12-30")
    db.create_transaction(
        aid, "buy", 1, 10.0, 10.0, f"{LAST_YEAR}-03-01", portfolio_id=pid
    )


def test_an_empty_database_returns_three_quiet_blocks(env):
    client, _db = env
    resp = client.get(URL, headers=HEADERS)
    assert resp.status_code == 200
    data = resp.json()
    assert data["year"] == date.today().year
    assert [b["key"] for b in data["blocks"]] == ["accounts", "securities", "crypto"]
    assert [b["verdict"] for b in data["blocks"]] == ["no_need"] * 3
    assert data["note"] == NOTE


def test_a_year_can_be_asked_for(env):
    client, db = env
    _hold_abroad(db, 60000.0)
    data = client.get(f"{URL}?year={LAST_YEAR}", headers=HEADERS).json()
    assert data["as_of"] == f"{LAST_YEAR}-12-31"
    securities = data["blocks"][1]
    assert securities["value_eur"] == 60000.0
    assert securities["verdict"] == "file"


def test_a_future_year_is_refused(env):
    client, _db = env
    assert client.get(f"{URL}?year=2999", headers=HEADERS).status_code == 422


def test_the_api_key_is_required(env):
    client, _db = env
    assert client.get(URL).status_code == 401


def test_a_recorded_declaration_becomes_the_next_years_baseline(env):
    client, db = env
    _hold_abroad(db, 60000.0)
    resp = client.put(
        f"{URL}/declarations/{LAST_YEAR - 1}/securities",
        json={"value_eur": 55000.0, "filed_on": f"{LAST_YEAR}-02-10", "note": "x"},
        headers=HEADERS,
    )
    assert resp.status_code == 200
    assert resp.json() == {
        "year": LAST_YEAR - 1,
        "block": "securities",
        "value_eur": 55000.0,
        "filed_on": f"{LAST_YEAR}-02-10",
        "note": "x",
    }
    securities = client.get(f"{URL}?year={LAST_YEAR}", headers=HEADERS).json()[
        "blocks"
    ][1]
    assert securities["last_declared"] == {
        "year": LAST_YEAR - 1,
        "value_eur": 55000.0,
    }
    assert securities["verdict"] == "no_need"


def test_an_unknown_block_or_a_negative_value_is_refused(env):
    client, _db = env
    resp = client.put(
        f"{URL}/declarations/2025/property", json={"value_eur": 1.0}, headers=HEADERS
    )
    assert resp.status_code == 422
    resp = client.put(
        f"{URL}/declarations/2025/accounts", json={"value_eur": -1.0}, headers=HEADERS
    )
    assert resp.status_code == 422


def test_a_declaration_can_be_removed_once(env):
    client, _db = env
    path = f"{URL}/declarations/2025/accounts"
    client.put(path, json={"value_eur": 51000.0}, headers=HEADERS)
    assert client.delete(path, headers=HEADERS).status_code == 204
    assert client.delete(path, headers=HEADERS).status_code == 404


def test_the_action_item_check_is_registered():
    assert check_foreign_assets in checks_for_tests()
