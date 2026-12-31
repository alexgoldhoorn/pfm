"""Utilities API. Every bill and bank row here is invented."""

import pytest
from fastapi.testclient import TestClient

from portf_manager.database import Database
from portf_manager.parsers.utility_bills import parse_text
from tests.unit.test_utility_bill_parser import ONE_TARIFF

_KEY = "test-key-utilities-123"
HEADERS = {"X-API-Key": _KEY}
URL = "/api/v1/utilities"

BILL = {
    "kind": "gas",
    "supplier": "Example Gas",
    "invoice_ref": "G-1",
    "due_on": "2026-02-10",
    "period_start": "2025-12-01",
    "period_end": "2026-01-31",
    "usage": 400.0,
    "variable_eur": 30.0,
    "fixed_eur": 10.0,
    "tax_eur": 8.0,
    "other_eur": 0.0,
    "total_eur": 48.0,
}


@pytest.fixture
def env(tmp_path):
    from portf_server.app import app
    from portf_server.auth_middleware import APIKeyManager
    from portf_server.dependencies import get_api_key_manager, get_database

    db = Database(str(tmp_path / "utilities_api.db"))
    km = APIKeyManager(db)
    km.create_api_key(key_name="test", description="test", raw_key=_KEY)
    app.dependency_overrides[get_database] = lambda: db
    app.dependency_overrides[get_api_key_manager] = lambda: km
    yield TestClient(app, headers=HEADERS), db
    app.dependency_overrides.clear()


def _create(client, **over) -> dict:
    resp = client.post(f"{URL}/bills", json={**BILL, **over})
    assert resp.status_code == 201, resp.text
    return resp.json()


def _pay(db, day="2026-02-11", amount=-48.0, text="EXAMPLE GAS SA") -> int:
    bank = db.get_or_create_portfolio("Example Bank", "EUR", account_type="bank")
    return db.create_spending_transaction(
        portfolio_id=bank, date=day, description=text, amount=amount
    )


def test_a_bill_can_be_saved_listed_changed_and_deleted(env):
    client, _db = env
    bill = _create(client)
    assert (bill["unit"], bill["days"], bill["unit_cost"]) == ("kWh", 62, 0.12)
    assert (bill["status"], bill["warnings"]) == ("waiting", [])

    assert [b["id"] for b in client.get(f"{URL}/bills").json()] == [bill["id"]]
    assert client.get(f"{URL}/bills?kind=water").json() == []
    assert len(client.get(f"{URL}/bills?year=2025").json()) == 1
    assert client.get(f"{URL}/bills?year=2024").json() == []

    changed = client.put(f"{URL}/bills/{bill['id']}", json={**BILL, "usage": 480.0})
    assert changed.status_code == 200
    assert changed.json()["unit_cost"] == 0.1

    assert client.delete(f"{URL}/bills/{bill['id']}").status_code == 200
    assert client.delete(f"{URL}/bills/{bill['id']}").status_code == 404


def test_saving_the_same_bill_twice_is_a_409_with_its_id(env):
    client, _db = env
    bill = _create(client)
    resp = client.post(f"{URL}/bills", json={**BILL, "supplier": "EXAMPLE GAS"})
    assert resp.status_code == 409
    assert resp.json()["detail"]["id"] == bill["id"]


def test_without_a_number_the_period_tells_bills_apart(env):
    client, _db = env
    _create(client, invoice_ref=None)
    again = client.post(f"{URL}/bills", json={**BILL, "invoice_ref": " "})
    assert again.status_code == 409
    other = _create(client, invoice_ref=None, period_end="2026-01-30")
    assert "overlaps a saved bill" in other["warnings"][0]


@pytest.mark.parametrize(
    "over, status, text",
    [
        ({"period_end": "2025-11-01"}, 400, "ends before it starts"),
        ({"period_end": "2027-03-01"}, 400, "cannot cover more than"),
        ({"tax_eur": None}, 400, "all four cost parts"),
        ({"tax_eur": 9.0}, 400, "add up to 49.00"),
        ({"supplier": "  "}, 400, "Supplier is required"),
        ({"usage": -1}, 422, "0 or more"),
        ({"kind": "internet"}, 422, "electricity"),
        (
            {
                "usage_lines": [
                    {
                        "from": "2025-12-01",
                        "to": "2026-01-31",
                        "band": "all",
                        "usage": 300,
                        "unit_price": 0.1,
                    }
                ]
            },
            400,
            "usage lines add up to 300.0",
        ),
    ],
)
def test_figures_that_do_not_fit_are_refused(env, over, status, text):
    client, db = env
    resp = client.post(f"{URL}/bills", json={**BILL, **over})
    assert resp.status_code == status
    assert text in resp.text
    assert db.list_utility_bills() == []


def test_total_usage_and_period_are_enough(env):
    client, _db = env
    bill = _create(
        client, variable_eur=None, fixed_eur=None, tax_eur=None, other_eur=None
    )
    assert bill["variable_eur"] is None


def test_the_charge_is_linked_when_the_bill_is_saved(env):
    client, db = env
    row = _pay(db)
    bill = _create(client)
    assert (bill["status"], bill["spending_id"]) == ("linked", row)
    assert bill["linked_account"] == "Example Bank"


def test_the_charge_is_linked_when_the_statement_is_imported(env):
    client, db = env
    bill = _create(client)
    bank = db.get_or_create_portfolio("Example Bank", "EUR", account_type="bank")
    resp = client.post(
        "/api/v1/spending/save",
        json={
            "account_portfolio_id": bank,
            "rows": [
                {
                    "date": "2026-02-11",
                    "description": "EXAMPLE GAS SA",
                    "amount": -48.0,
                }
            ],
            "duplicate_action": "skip",
        },
    )
    assert resp.status_code == 200
    assert client.get(f"{URL}/bills").json()[0]["status"] == "linked"
    assert db.get_utility_bill(bill["id"])["link_source"] == "auto"


def test_a_linking_problem_never_fails_an_import(env, monkeypatch):
    client, db = env
    bank = db.get_or_create_portfolio("Example Bank", "EUR", account_type="bank")

    def broken(_db):
        raise RuntimeError("no")

    monkeypatch.setattr("portf_manager.services.utilities.link_bills", broken)
    resp = client.post(
        "/api/v1/spending/save",
        json={
            "account_portfolio_id": bank,
            "rows": [{"date": "2026-02-11", "description": "X", "amount": -1.0}],
            "duplicate_action": "skip",
        },
    )
    assert resp.status_code == 200
    assert resp.json()["saved"] == 1


def test_a_link_can_be_chosen_and_removed_by_hand(env):
    client, db = env
    bill = _create(client)
    row = _pay(db, text="LEGAL NAME SA")
    url = f"{URL}/bills/{bill['id']}"
    (candidate,) = client.get(f"{url}/candidates").json()
    assert candidate == {
        "id": row,
        "date": "2026-02-11",
        "merchant": "LEGAL NAME SA",
        "account": "Example Bank",
        "amount": -48.0,
        "names_supplier": False,
    }
    linked = client.put(f"{url}/link", json={"spending_id": row}).json()
    assert (linked["status"], linked["link_source"]) == ("linked", "manual")
    removed = client.put(f"{url}/link", json={"spending_id": None}).json()
    assert (removed["spending_id"], removed["link_source"]) == (None, "rejected")


def test_links_that_make_no_sense_are_refused(env):
    client, db = env
    bill = _create(client)
    url = f"{URL}/bills/{bill['id']}/link"
    assert client.put(url, json={}).status_code == 422
    assert client.put(url, json={"spending_id": 999}).status_code == 404
    small = _pay(db, amount=-1.0)
    assert client.put(url, json={"spending_id": small}).status_code == 400
    transfer = _pay(db, text="A")
    db.update_spending_transaction(transfer, is_transfer=True)
    assert client.put(url, json={"spending_id": transfer}).status_code == 400

    row = _pay(db, text="B")
    assert client.put(url, json={"spending_id": row}).status_code == 200
    second = _create(client, invoice_ref="G-2")
    taken = client.put(f"{URL}/bills/{second['id']}/link", json={"spending_id": row})
    assert taken.status_code == 409
    assert client.put(f"{URL}/bills/999/link", json={"spending_id": 1}).status_code == (
        404
    )


def test_changing_the_total_drops_the_link(env):
    client, db = env
    _pay(db)
    bill = _create(client)
    body = {**BILL, "tax_eur": 9.0, "total_eur": 49.0}
    changed = client.put(f"{URL}/bills/{bill['id']}", json=body).json()
    assert changed["spending_id"] is None


def test_a_bill_never_touches_the_spending_rows(env):
    client, db = env
    row = _pay(db)
    before = db.get_spending_transaction(row)
    bill = _create(client)
    client.delete(f"{URL}/bills/{bill['id']}")
    assert db.get_spending_transaction(row) == before


def _parse(client, monkeypatch, text):
    monkeypatch.setattr(
        "portf_manager.parsers.utility_bills.parse_pdf", lambda _c: parse_text(text)
    )
    return client.post(f"{URL}/parse", files={"file": ("bill.pdf", b"%PDF-")})


def test_a_preview_can_be_saved_as_it_is(env, monkeypatch):
    client, db = env
    resp = _parse(client, monkeypatch, ONE_TARIFF)
    assert resp.status_code == 200
    out = resp.json()
    assert (out["problems"], out["warnings"], out["duplicate_id"]) == ([], [], None)
    assert db.list_utility_bills() == []
    # nothing personal leaves the parser
    assert "Example, Person" not in resp.text

    saved = client.post(f"{URL}/bills", json=out["bill"])
    # the invented bill lies past the "one year ahead" date limit
    assert saved.status_code == 422
    text = ONE_TARIFF.replace("/2030", "/2026")
    bill = _parse(client, monkeypatch, text).json()["bill"]
    saved = client.post(f"{URL}/bills", json=bill)
    assert saved.status_code == 201
    assert saved.json()["usage_lines"][0]["from"] == "2026-02-01"
    again = _parse(client, monkeypatch, text).json()
    assert again["duplicate_id"] == saved.json()["id"]


def test_figures_that_disagree_come_back_empty(env, monkeypatch):
    client, _db = env
    text = ONE_TARIFF.replace("Bo social 1,00", "Bo social 4,00")
    out = _parse(client, monkeypatch, text).json()
    assert out["bill"]["variable_eur"] is None
    assert out["bill"]["total_eur"] == 61.0
    assert "add up to 64.00" in out["problems"][0]


def test_a_file_that_is_no_bill_is_a_422_with_a_reason(env):
    client, _db = env
    resp = client.post(f"{URL}/parse", files={"file": ("x.pdf", b"hello")})
    assert resp.status_code == 422
    assert resp.json()["detail"] == "The file is not a PDF."


def test_the_summary_lists_only_utilities_with_bills(env):
    client, _db = env
    assert client.get(f"{URL}/summary").json() == {"utilities": []}
    _create(client)
    (gas,) = client.get(f"{URL}/summary?months=1").json()["utilities"]
    assert (gas["kind"], gas["unit"], gas["bills"]) == ("gas", "kWh", 1)
    assert [m["month"] for m in gas["months"]] == ["2026-01"]
    assert gas["months"][0]["estimated"] is True


def test_the_api_key_is_required(env):
    client, _db = env
    client.headers.pop("X-API-Key")
    assert client.get(f"{URL}/summary").status_code == 401
