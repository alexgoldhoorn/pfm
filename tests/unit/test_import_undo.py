"""Undo import: remove exactly the rows one import wrote (import_undo).

Example data only.
"""

import io

import pytest
from fastapi.testclient import TestClient

from portf_manager.database import Database
from portf_manager.services import import_undo

_KEY = "test-key-import-undo-abc123"
HEADERS = {"X-API-Key": _KEY}


def _make_client(tmp_path):
    from portf_server.app import app
    from portf_server.auth_middleware import APIKeyManager
    from portf_server.dependencies import get_api_key_manager, get_database

    db = Database(str(tmp_path / "import_undo.db"))
    km = APIKeyManager(db)
    km.create_api_key(key_name="test", description="test key", raw_key=_KEY)
    app.dependency_overrides[get_database] = lambda: db
    app.dependency_overrides[get_api_key_manager] = lambda: km
    return TestClient(app), db


@pytest.fixture(autouse=True)
def _clear_overrides(monkeypatch):
    # the GBX check would ask Yahoo about every symbol
    monkeypatch.setattr("portf_manager.currency_utils.is_gbx", lambda *a, **k: False)
    yield
    from portf_server.app import app

    app.dependency_overrides.clear()


def _tx(symbol="EXCO", date="2026-01-05", qty=10, price=100.0, fees=1.0, **kw):
    row = {
        "symbol": symbol,
        "name": kw.pop("name", "Example Corp"),
        "asset_type": kw.pop("asset_type", "stock"),
        "tx_type": kw.pop("tx_type", "buy"),
        "date": date,
        "quantity": qty,
        "price": price,
        "currency": "EUR",
        "fees": fees,
    }
    row.update(kw)
    return row


def _save(client, body):
    r = client.post("/api/v1/import/save", json=body, headers=HEADERS)
    assert r.status_code == 200, r.text
    return r.json()


def _undo(client, batch_id):
    return client.post(f"/api/v1/import/undo/{batch_id}", headers=HEADERS)


def _tx_ids(db, pid):
    with db.get_connection() as conn:
        return sorted(
            r[0]
            for r in conn.execute(
                "SELECT id FROM transactions WHERE portfolio_id = ?", (pid,)
            ).fetchall()
        )


def test_broker_undo_removes_exactly_what_the_import_created(tmp_path):
    client, db = _make_client(tmp_path)
    pid = db.create_portfolio("Example Broker", base_currency="EUR")
    # stored before the import: never touched by its undo
    other = db.create_asset(symbol="EXOT", name="Example Other", asset_type="stock")
    before_tx = db.create_transaction(
        asset_id=other,
        transaction_type="buy",
        quantity=1,
        price=50,
        total_amount=50,
        currency="EUR",
        transaction_date="2025-12-01",
        portfolio_id=pid,
    )
    before_bk = db.create_booking(
        date="2025-12-01",
        action="Deposit",
        amount=500,
        currency="EUR",
        portfolio_id=pid,
    )

    res = _save(
        client,
        {
            "portfolio_id": pid,
            "transactions": [_tx(), _tx(date="2026-01-06", qty=5, price=110.0)],
            "bookings": [
                {
                    "date": "2026-01-02",
                    "action": "Deposit",
                    "amount": 2000,
                    "currency": "EUR",
                }
            ],
        },
    )
    assert res["saved"] == 2 and res["saved_bookings"] == 1
    undo = res["undo"]
    assert undo["kind"] == "broker"
    assert undo["counts"]["transactions"] == 2
    assert undo["counts"]["bookings"] == 1
    assert db.get_asset_by_symbol("EXCO") is not None

    listed = client.get("/api/v1/import/undo", headers=HEADERS).json()
    assert [b["batch_id"] for b in listed["batches"]] == [undo["batch_id"]]

    r = _undo(client, undo["batch_id"])
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["done"] is True
    assert out["removed"] == {
        "transactions": 2,
        "bookings": 1,
        "deposits": 0,
        "bank_rows": 0,
        "assets": 1,
    }
    assert out["problems"] == []
    assert _tx_ids(db, pid) == [before_tx]
    assert [b["id"] for b in db.get_all_bookings()] == [before_bk]
    # the asset the import created goes too; the one it found stays
    assert db.get_asset_by_symbol("EXCO") is None
    assert db.get_asset(other) is not None
    # once undone, it cannot be undone again
    assert _undo(client, undo["batch_id"]).status_code == 404
    assert client.get("/api/v1/import/undo", headers=HEADERS).json()["batches"] == []


def test_overwritten_duplicates_get_their_previous_values_back(tmp_path):
    client, db = _make_client(tmp_path)
    pid = db.create_portfolio("Example Broker", base_currency="EUR")
    _save(client, {"portfolio_id": pid, "transactions": [_tx(fees=1.0)]})
    (tid,) = _tx_ids(db, pid)
    before = db.get_transaction(tid)

    res = _save(
        client,
        {
            "portfolio_id": pid,
            "transactions": [_tx(fees=3.0, notes="corrected")],
            "duplicate_action": "overwrite",
        },
    )
    assert res["overwritten"] == 1 and res["saved"] == 0
    assert db.get_transaction(tid)["fees"] == 3.0
    assert res["undo"]["counts"]["overwritten"] == 1

    out = _undo(client, res["undo"]["batch_id"]).json()
    assert out["restored"] == 1
    assert out["removed"]["transactions"] == 0
    after = db.get_transaction(tid)
    # the row stays (it existed before) with its earlier values
    for field in ("fees", "total_amount", "description"):
        assert after[field] == before[field], field


def test_a_row_edited_after_the_import_is_kept_and_named(tmp_path):
    client, db = _make_client(tmp_path)
    pid = db.create_portfolio("Example Broker", base_currency="EUR")
    res = _save(
        client,
        {"portfolio_id": pid, "transactions": [_tx(), _tx(date="2026-01-09", qty=2)]},
    )
    first, second = _tx_ids(db, pid)
    db.update_transaction(second, quantity=3)

    out = _undo(client, res["undo"]["batch_id"]).json()
    assert out["done"] is True
    assert out["removed"]["transactions"] == 1
    assert out["kept"] >= 1
    assert any(f"transaction #{second}" in p for p in out["problems"])
    assert _tx_ids(db, pid) == [second]
    # its asset is still used by the kept row
    assert db.get_asset_by_symbol("EXCO") is not None
    assert any("still used" in p for p in out["problems"])


def test_an_asset_type_the_import_corrected_is_put_back(tmp_path):
    client, db = _make_client(tmp_path)
    pid = db.create_portfolio("Example Broker", base_currency="EUR")
    aid = db.create_asset(symbol="EXFD", name="Example Fund", asset_type="stock")
    res = _save(
        client,
        {
            "portfolio_id": pid,
            "transactions": [_tx(symbol="EXFD", name="Example Fund", asset_type="etf")],
        },
    )
    assert db.get_asset(aid)["asset_type"] == "etf"
    out = _undo(client, res["undo"]["batch_id"]).json()
    assert db.get_asset(aid)["asset_type"] == "stock"
    # the asset existed before: kept
    assert out["removed"]["assets"] == 0
    assert db.get_asset(aid) is not None


def test_fixed_deposits_from_an_import_are_removed(tmp_path):
    client, db = _make_client(tmp_path)
    pid = db.create_portfolio("Example Broker", base_currency="EUR")
    res = _save(
        client,
        {
            "portfolio_id": pid,
            "transactions": [],
            "deposits": [
                {
                    "name": "Example Deposit",
                    "principal": 1000,
                    "interest_rate": 2.5,
                    "start_date": "2026-01-01",
                    "maturity_date": "2027-01-01",
                }
            ],
        },
    )
    assert res["saved_deposits"] == 1
    assert res["undo"]["counts"]["deposits"] == 1
    out = _undo(client, res["undo"]["batch_id"]).json()
    assert out["removed"]["deposits"] == 1
    assert db.get_fixed_deposits() == []


def test_an_import_that_writes_nothing_keeps_the_previous_undo(tmp_path):
    client, db = _make_client(tmp_path)
    pid = db.create_portfolio("Example Broker", base_currency="EUR")
    first = _save(client, {"portfolio_id": pid, "transactions": [_tx()]})
    again = _save(client, {"portfolio_id": pid, "transactions": [_tx()]})
    assert again["duplicates_skipped"] == 1
    assert again["undo"] is None
    assert _undo(client, first["undo"]["batch_id"]).status_code == 200


def test_the_next_import_replaces_the_undo(tmp_path):
    client, db = _make_client(tmp_path)
    pid = db.create_portfolio("Example Broker", base_currency="EUR")
    first = _save(client, {"portfolio_id": pid, "transactions": [_tx()]})
    second = _save(
        client, {"portfolio_id": pid, "transactions": [_tx(date="2026-02-01")]}
    )
    r = _undo(client, first["undo"]["batch_id"])
    assert r.status_code == 404
    assert "no longer be undone" in r.json()["detail"]
    assert _undo(client, second["undo"]["batch_id"]).status_code == 200
    assert len(_tx_ids(db, pid)) == 1


def test_an_expired_undo_is_refused(tmp_path, monkeypatch):
    client, db = _make_client(tmp_path)
    pid = db.create_portfolio("Example Broker", base_currency="EUR")
    res = _save(client, {"portfolio_id": pid, "transactions": [_tx()]})
    real = import_undo.time.time
    monkeypatch.setattr(
        import_undo.time, "time", lambda: real() + import_undo.UNDO_WINDOW_S + 5
    )
    monkeypatch.setattr("time.time", lambda: real() + import_undo.UNDO_WINDOW_S + 5)
    assert _undo(client, res["undo"]["batch_id"]).status_code == 404


def test_a_failure_part_way_is_an_error_and_the_batch_stays(tmp_path, monkeypatch):
    client, db = _make_client(tmp_path)
    pid = db.create_portfolio("Example Broker", base_currency="EUR")
    res = _save(
        client,
        {"portfolio_id": pid, "transactions": [_tx(), _tx(date="2026-01-07")]},
    )
    real = db.delete_transaction
    calls = []

    def flaky(tid):
        calls.append(tid)
        if len(calls) == 1:
            raise RuntimeError("disk is busy")
        return real(tid)

    monkeypatch.setattr(db, "delete_transaction", flaky)
    r = _undo(client, res["undo"]["batch_id"])
    assert r.status_code == 500
    assert "disk is busy" in r.json()["detail"]
    # tried again: the row already removed counts as removed
    monkeypatch.setattr(db, "delete_transaction", real)
    again = _undo(client, res["undo"]["batch_id"])
    assert again.status_code == 200
    assert again.json()["removed"]["transactions"] == 2
    assert _tx_ids(db, pid) == []


def test_broker_import_file_offers_the_undo(tmp_path):
    client, db = _make_client(tmp_path)
    pid = db.create_portfolio("Example Broker", base_currency="EUR")
    csv = (
        "date,symbol,name,type,quantity,price,currency,fees,asset_type\n"
        "2026-01-05,EXCO,Example Corp,buy,10,100,EUR,1,stock\n"
    )
    r = client.post(
        "/api/v1/import/import-file",
        data={"portfolio_id": str(pid)},
        files={"file": ("s.csv", io.BytesIO(csv.encode()), "text/csv")},
        headers=HEADERS,
    )
    assert r.status_code == 200, r.text
    undo = r.json()["undo"]
    assert undo["counts"]["transactions"] == 1
    assert _undo(client, undo["batch_id"]).status_code == 200
    assert _tx_ids(db, pid) == []


# ── Bank statements ──────────────────────────────────────────────────────


def _bank_save(client, pid, rows, action="skip"):
    r = client.post(
        "/api/v1/spending/save",
        json={"account_portfolio_id": pid, "rows": rows, "duplicate_action": action},
        headers=HEADERS,
    )
    assert r.status_code == 200, r.text
    return r.json()


def test_bank_undo_removes_the_rows_and_keeps_older_ones(tmp_path):
    client, db = _make_client(tmp_path)
    pid = db.create_portfolio("Example Bank", account_type="bank")
    old = db.create_spending_transaction(
        portfolio_id=pid, date="2025-12-01", description="EXAMPLE OLD", amount=-5
    )
    res = _bank_save(
        client,
        pid,
        [
            {"date": "2026-01-05", "description": "EXAMPLE MARKET", "amount": -24.5},
            {"date": "2026-01-06", "description": "EXAMPLE COFFEE", "amount": -3.0},
        ],
    )
    assert res["saved"] == 2
    assert res["undo"]["kind"] == "bank"
    assert res["undo"]["counts"]["bank_rows"] == 2

    out = _undo(client, res["undo"]["batch_id"]).json()
    assert out["removed"]["bank_rows"] == 2
    assert [r["id"] for r in db.list_spending_transactions(portfolio_id=pid)] == [old]


def test_bank_overwrite_undo_restores_the_category(tmp_path):
    client, db = _make_client(tmp_path)
    pid = db.create_portfolio("Example Bank", account_type="bank")
    sid = db.create_spending_transaction(
        portfolio_id=pid,
        date="2026-01-05",
        description="EXAMPLE MARKET",
        amount=-24.5,
        category="uncategorized",
    )
    res = _bank_save(
        client,
        pid,
        [
            {
                "date": "2026-01-05",
                "description": "EXAMPLE MARKET",
                "amount": -24.5,
                "category": "Transfer",
            }
        ],
        action="overwrite",
    )
    assert res["overwritten"] == 1
    assert db.get_spending_transaction(sid)["category"] == "Transfer"
    out = _undo(client, res["undo"]["batch_id"]).json()
    assert out["restored"] == 1
    row = db.get_spending_transaction(sid)
    assert row["category"] == "uncategorized"
    assert not row["is_transfer"]
    # it existed before: never deleted
    assert out["removed"]["bank_rows"] == 0


def test_bank_undo_unlinks_the_far_leg_of_a_transfer(tmp_path):
    client, db = _make_client(tmp_path)
    a = db.create_portfolio("Example Bank A", account_type="bank")
    b = db.create_portfolio("Example Bank B", account_type="bank")
    far = db.create_spending_transaction(
        portfolio_id=a,
        date="2026-02-01",
        description="EXAMPLE TRANSFER IN",
        amount=250.0,
        category="Income",
    )
    before = import_undo.spending_state(db.get_spending_transaction(far))
    res = _bank_save(
        client,
        b,
        [
            {
                "date": "2026-02-01",
                "description": "EXAMPLE TRANSFER OUT",
                "amount": -250.0,
            }
        ],
    )
    linked = db.get_spending_transaction(far)
    if not linked["transfer_link_id"]:
        pytest.skip("the matcher did not pair these example rows")
    out = _undo(client, res["undo"]["batch_id"]).json()
    assert out["done"] is True
    assert import_undo.spending_state(db.get_spending_transaction(far)) == before


def test_bank_import_file_offers_the_undo(tmp_path):
    client, db = _make_client(tmp_path)
    pid = db.create_portfolio("Example Bank", account_type="bank")
    csv = "date,description,amount\n2026-01-05,EXAMPLE MARKET,-24.50\n"
    r = client.post(
        "/api/v1/spending/import-file",
        data={"portfolio_id": str(pid)},
        files={"file": ("s.csv", io.BytesIO(csv.encode()), "text/csv")},
        headers=HEADERS,
    )
    assert r.status_code == 200, r.text
    undo = r.json()["undo"]
    assert undo["counts"]["bank_rows"] == 1
    assert _undo(client, undo["batch_id"]).status_code == 200
    assert db.list_spending_transactions(portfolio_id=pid) == []


def test_unknown_batch_is_404(tmp_path):
    client, _db = _make_client(tmp_path)
    assert _undo(client, "0123456789abcdef").status_code == 404
