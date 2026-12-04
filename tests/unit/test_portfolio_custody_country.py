"""Custody country on the portfolio API (schema v49). Invented brokers only."""

import pytest
from fastapi.testclient import TestClient

from portf_manager.database import Database

_KEY = "test-key-custody-123"
HEADERS = {"X-API-Key": _KEY}


@pytest.fixture
def client(tmp_path):
    from portf_server.app import app
    from portf_server.auth_middleware import APIKeyManager
    from portf_server.dependencies import get_api_key_manager, get_database

    db = Database(str(tmp_path / "custody.db"))
    km = APIKeyManager(db)
    km.create_api_key(key_name="test", description="test", raw_key=_KEY)
    app.dependency_overrides[get_database] = lambda: db
    app.dependency_overrides[get_api_key_manager] = lambda: km
    yield TestClient(app)
    app.dependency_overrides.clear()


def _row(client, pid: int) -> dict:
    rows = client.get("/api/v1/portfolios/", headers=HEADERS).json()
    return next(r for r in rows if r["id"] == pid)


def test_create_normalises_the_country(client):
    resp = client.post(
        "/api/v1/portfolios/",
        json={"name": "Example Broker", "custody_country": " de "},
        headers=HEADERS,
    )
    assert resp.status_code == 201
    assert resp.json()["custody_country"] == "DE"
    assert _row(client, resp.json()["id"])["custody_country"] == "DE"


def test_update_sets_then_clears_with_null(client):
    pid = client.post(
        "/api/v1/portfolios/", json={"name": "Example Broker"}, headers=HEADERS
    ).json()["id"]
    resp = client.put(
        f"/api/v1/portfolios/{pid}", json={"custody_country": "nl"}, headers=HEADERS
    )
    assert resp.status_code == 200
    assert _row(client, pid)["custody_country"] == "NL"
    resp = client.put(
        f"/api/v1/portfolios/{pid}", json={"custody_country": None}, headers=HEADERS
    )
    assert resp.status_code == 200
    assert _row(client, pid)["custody_country"] is None


def test_an_empty_string_means_not_set(client):
    pid = client.post(
        "/api/v1/portfolios/",
        json={"name": "Example Broker", "custody_country": "ES"},
        headers=HEADERS,
    ).json()["id"]
    client.put(
        f"/api/v1/portfolios/{pid}", json={"custody_country": ""}, headers=HEADERS
    )
    assert _row(client, pid)["custody_country"] is None


def test_a_country_name_is_refused(client):
    pid = client.post(
        "/api/v1/portfolios/", json={"name": "Example Broker"}, headers=HEADERS
    ).json()["id"]
    resp = client.put(
        f"/api/v1/portfolios/{pid}",
        json={"custody_country": "Germany"},
        headers=HEADERS,
    )
    assert resp.status_code == 422
    resp = client.post(
        "/api/v1/portfolios/",
        json={"name": "Other Broker", "custody_country": "D1"},
        headers=HEADERS,
    )
    assert resp.status_code == 422


def test_a_known_broker_gets_a_suggestion_not_a_value(client):
    pid = client.post(
        "/api/v1/portfolios/", json={"name": "Degiro"}, headers=HEADERS
    ).json()["id"]
    row = _row(client, pid)
    assert row["custody_country"] is None
    assert row["custody_country_suggested"] == "NL"


def test_an_unknown_broker_has_no_suggestion(client):
    pid = client.post(
        "/api/v1/portfolios/", json={"name": "Example Broker"}, headers=HEADERS
    ).json()["id"]
    assert _row(client, pid)["custody_country_suggested"] is None
