"""Tests for the retirement plan and income endpoints."""

from fastapi.testclient import TestClient

from portf_manager.database import Database

_TEST_API_KEY = "test-key-retire-abc123"
HEADERS = {"X-API-Key": _TEST_API_KEY}
INCOME = {
    "name": "Example State Pension",
    "owner": "self",
    "monthly_eur": 1500,
    "from_age": 67,
}


def _make_client(tmp_path):
    from portf_server.app import app
    from portf_server.auth_middleware import APIKeyManager
    from portf_server.dependencies import get_api_key_manager, get_database

    db = Database(str(tmp_path / "api_test.db"))
    km = APIKeyManager(db)
    km.create_api_key(key_name="test", description="test key", raw_key=_TEST_API_KEY)
    app.dependency_overrides[get_database] = lambda: db
    app.dependency_overrides[get_api_key_manager] = lambda: km
    return TestClient(app)


def test_plan_defaults(tmp_path):
    client = _make_client(tmp_path)
    plan = client.get("/api/v1/retirement/plan", headers=HEADERS).json()
    assert plan["retirement_age"] == 65 and plan["horizon_age"] == 95
    assert plan["excluded_categories"] == [
        "Income Tax",
        "Social Security",
        "Invest",
        "House purchase",
    ]


def test_plan_put_merges_and_persists(tmp_path):
    client = _make_client(tmp_path)
    r = client.put(
        "/api/v1/retirement/plan",
        json={"retirement_age": 62, "birth_date": "1980-05-01", "bogus": 1},
        headers=HEADERS,
    )
    assert r.status_code == 200
    plan = client.get("/api/v1/retirement/plan", headers=HEADERS).json()
    assert plan["retirement_age"] == 62 and plan["birth_date"] == "1980-05-01"
    assert plan["horizon_age"] == 95 and "bogus" not in plan


def test_plan_put_rejects_bad_ages(tmp_path):
    client = _make_client(tmp_path)
    r = client.put("/api/v1/retirement/plan", json={"horizon_age": 60}, headers=HEADERS)
    assert r.status_code == 422
    assert (
        client.get("/api/v1/retirement/plan", headers=HEADERS).json()["horizon_age"]
        == 95
    )


def test_income_crud_and_validation(tmp_path):
    client = _make_client(tmp_path)
    r = client.post("/api/v1/retirement/incomes", json=INCOME, headers=HEADERS)
    assert r.status_code == 200
    iid = r.json()["id"]
    row = client.get("/api/v1/retirement/incomes", headers=HEADERS).json()[0]
    assert row["indexed"] is True and row["to_age"] is None
    r = client.put(
        f"/api/v1/retirement/incomes/{iid}",
        json={**INCOME, "indexed": False, "to_age": 80},
        headers=HEADERS,
    )
    assert r.status_code == 200
    row = client.get("/api/v1/retirement/incomes", headers=HEADERS).json()[0]
    assert row["indexed"] is False and row["to_age"] == 80
    r = client.put(
        f"/api/v1/retirement/incomes/{iid}",
        json={**INCOME, "to_age": None},
        headers=HEADERS,
    )
    assert r.status_code == 200
    row = client.get("/api/v1/retirement/incomes", headers=HEADERS).json()[0]
    assert row["to_age"] is None
    assert (
        client.put(
            "/api/v1/retirement/incomes/999", json=INCOME, headers=HEADERS
        ).status_code
        == 404
    )
    assert (
        client.delete(f"/api/v1/retirement/incomes/{iid}", headers=HEADERS).status_code
        == 200
    )
    assert client.get("/api/v1/retirement/incomes", headers=HEADERS).json() == []

    for bad in ({"to_age": 67}, {"owner": "child"}, {"from_age": 130}):
        r = client.post(
            "/api/v1/retirement/incomes", json={**INCOME, **bad}, headers=HEADERS
        )
        assert r.status_code == 422, bad


def test_plan_put_rejects_non_numeric_and_null(tmp_path):
    client = _make_client(tmp_path)
    for bad in (
        {"retirement_age": "65"},
        {"retirement_age": None},
        {"retirement_age": True},
        {"real_return_pct": "abc"},
        {"excluded_categories": "Tax"},
    ):
        r = client.put("/api/v1/retirement/plan", json=bad, headers=HEADERS)
        assert r.status_code == 422, bad
    plan = client.get("/api/v1/retirement/plan", headers=HEADERS).json()
    assert plan["retirement_age"] == 65 and plan["real_return_pct"] == 3.0


def test_plan_put_ignores_unknown_and_null_clears_birth_date(tmp_path):
    client = _make_client(tmp_path)
    url = "/api/v1/retirement/plan"
    client.put(url, json={"birth_date": "1980-05-01"}, headers=HEADERS)
    r = client.put(url, json={"birth_date": None, "bogus": 1}, headers=HEADERS)
    assert r.status_code == 200
    plan = client.get(url, headers=HEADERS).json()
    assert plan["birth_date"] is None and "bogus" not in plan


def test_income_bounds(tmp_path):
    client = _make_client(tmp_path)
    for bad in ({"to_age": 130}, {"monthly_eur": -1}):
        r = client.post(
            "/api/v1/retirement/incomes", json={**INCOME, **bad}, headers=HEADERS
        )
        assert r.status_code == 422, bad


def test_readiness_endpoint_four_scenarios_and_warnings(tmp_path):
    client = _make_client(tmp_path)
    from portf_server.app import app
    from portf_server.dependencies import get_database

    db = app.dependency_overrides[get_database]()
    pid = db.get_or_create_portfolio("Example Bank", account_type="bank")
    year, month = 2026, 9
    for _ in range(12):
        db.create_spending_transaction(
            pid, f"{year}-{month:02d}-05", "Rent", -1000.0, category="Rent"
        )
        db.create_spending_transaction(
            pid, f"{year}-{month:02d}-06", "Pay", 3000.0, category="Salary"
        )
        month -= 1
        if month == 0:
            year, month = year - 1, 12
    r = client.put(
        "/api/v1/retirement/plan", json={"birth_date": "1975-03-01"}, headers=HEADERS
    )
    assert r.status_code == 200
    r = client.get("/api/v1/retirement/readiness", headers=HEADERS)
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert len(body["scenarios"]) == 4
    assert any("No state pension" in w for w in body["warnings"])
    assert client.get("/api/v1/retirement/readiness").status_code == 401


def test_readiness_endpoint_needs_setup(tmp_path):
    client = _make_client(tmp_path)
    r = client.get("/api/v1/retirement/readiness", headers=HEADERS)
    assert r.status_code == 200
    assert r.json()["status"] == "needs_setup"


def test_plan_percentages_are_bounded(tmp_path):
    client = _make_client(tmp_path)
    r = client.put(
        "/api/v1/retirement/plan", json={"real_return_pct": 60}, headers=HEADERS
    )
    assert r.status_code == 422


def test_spending_adjustments_change_the_target_not_savings(tmp_path):
    client = _make_client(tmp_path)
    from portf_server.app import app
    from portf_server.dependencies import get_database

    db = app.dependency_overrides[get_database]()
    pid = db.get_or_create_portfolio("Example Bank", account_type="bank")
    year, month = 2026, 9
    for _ in range(12):
        db.create_spending_transaction(
            pid, f"{year}-{month:02d}-05", "Rent", -1000.0, category="Rent"
        )
        db.create_spending_transaction(
            pid, f"{year}-{month:02d}-06", "Pay", 3000.0, category="Salary"
        )
        month -= 1
        if month == 0:
            year, month = year - 1, 12
    client.put(
        "/api/v1/retirement/plan", json={"birth_date": "1975-03-01"}, headers=HEADERS
    )
    before = client.get("/api/v1/retirement/readiness", headers=HEADERS).json()
    r = client.put(
        "/api/v1/retirement/plan",
        json={
            "spending_adjustments": [{"label": "Children leave", "monthly_eur": -250}]
        },
        headers=HEADERS,
    )
    assert r.status_code == 200
    assert r.json()["spending_adjustments"] == [
        {"label": "Children leave", "monthly_eur": -250.0}
    ]
    after = client.get("/api/v1/retirement/readiness", headers=HEADERS).json()
    i0, i1 = before["inputs"], after["inputs"]
    assert i1["spending_measured_monthly_eur"] == i0["spending_target_monthly_eur"]
    assert i1["spending_target_monthly_eur"] == i0["spending_target_monthly_eur"] - 250
    assert i1["savings_now_yearly_eur"] == i0["savings_now_yearly_eur"]
    s0 = before["scenarios"][0]["sustainable_monthly_eur"]
    assert (
        after["scenarios"][0]["gap_monthly_eur"]
        < before["scenarios"][0]["gap_monthly_eur"]
    )
    assert s0 is not None


def test_spending_adjustments_validation(tmp_path):
    client = _make_client(tmp_path)
    for bad in (
        [{"label": "", "monthly_eur": -10}],
        [{"label": "x", "monthly_eur": "lots"}],
        [{"label": "x", "monthly_eur": 1e9}],
        [{"monthly_eur": 5}],
    ):
        r = client.put(
            "/api/v1/retirement/plan",
            json={"spending_adjustments": bad},
            headers=HEADERS,
        )
        assert r.status_code == 422, bad
    plan = client.get("/api/v1/retirement/plan", headers=HEADERS).json()
    assert plan["spending_adjustments"] == []
