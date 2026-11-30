"""MyInvestor cash-account statement import is exact: count-aware matching.

Two identical statement lines on one day (a real double credit) against one
stored row add exactly one, two cancellations are both stored, and importing
the same file again adds nothing. Both paths are covered: the one-call
``/import/import-file`` and the web preview (``/import/upload``) followed by
``/import/save``. Example data only.
"""

import io

import pytest
from fastapi.testclient import TestClient

from portf_manager.database import Database

_KEY = "test-key-myinvestor-exact-abc123"
HEADERS = {"X-API-Key": _KEY}
HEADER = "Fecha de operación;Fecha de valor;Concepto;Importe;Divisa\n"
DIV = "26/10/2026;26/10/2026;EXAMPLE CORP @ 5;4,24;EUR\n"
ANUL = "27/10/2026;26/10/2026;ANUL EXAMPLE CORP @ 5;-4,24;EUR\n"
INTEREST = "31/10/2026;31/10/2026;Liq. intereses octubre;1,50;EUR\n"
DEPOSIT = "02/10/2026;02/10/2026;INVEST;100,00;EUR\n"


def _make_client(tmp_path):
    from portf_server.app import app
    from portf_server.auth_middleware import APIKeyManager
    from portf_server.dependencies import get_api_key_manager, get_database

    db = Database(str(tmp_path / "myinvestor_exact.db"))
    km = APIKeyManager(db)
    km.create_api_key(key_name="test", description="test key", raw_key=_KEY)
    app.dependency_overrides[get_database] = lambda: db
    app.dependency_overrides[get_api_key_manager] = lambda: km
    return TestClient(app), db


@pytest.fixture(autouse=True)
def _clear_overrides(monkeypatch):
    # the GBX check would ask Yahoo about every new symbol
    monkeypatch.setattr("portf_manager.currency_utils.is_gbx", lambda *a, **k: False)
    # settling bookings against bank rows is not what these tests are about
    monkeypatch.setattr(
        "portf_server.routers.imports.settle_after_bookings", lambda d: None
    )
    yield
    from portf_server.app import app

    app.dependency_overrides.clear()


def _import_file(client, pid, text):
    return client.post(
        "/api/v1/import/import-file",
        data={"portfolio_id": str(pid), "format": "myinvestor"},
        files={"file": ("m.csv", io.BytesIO(text.encode()), "text/csv")},
        headers=HEADERS,
    )


def _rows(db, table="transactions"):
    with db.get_connection() as conn:
        if table == "transactions":
            q = "SELECT transaction_type, quantity * price FROM transactions"
        else:
            q = "SELECT action, amount FROM bookings"
        return sorted((r[0], round(r[1], 2)) for r in conn.execute(q).fetchall())


# ── /import-file ─────────────────────────────────────────────────────────────


def test_double_credit_against_one_stored_row_adds_exactly_one(tmp_path):
    client, db = _make_client(tmp_path)
    pid = db.create_portfolio("Example Account")

    r = _import_file(client, pid, HEADER + DIV)
    assert r.status_code == 200, r.text
    assert r.json()["imported"] == 1

    # The bank paid it twice: the second line is new
    r = _import_file(client, pid, HEADER + DIV + DIV)
    assert r.status_code == 200, r.text
    d = r.json()
    assert (d["imported"], d["duplicates_skipped"]) == (1, 1)
    assert _rows(db) == [("dividend", 4.24), ("dividend", 4.24)]

    # The same file again adds nothing
    d = _import_file(client, pid, HEADER + DIV + DIV).json()
    assert (d["imported"], d["duplicates_skipped"]) == (0, 2)
    assert len(_rows(db)) == 2


def test_two_cancellations_are_both_stored_and_kept_on_reimport(tmp_path):
    client, db = _make_client(tmp_path)
    pid = db.create_portfolio("Example Account")
    text = HEADER + DIV + DIV + ANUL + ANUL

    d = _import_file(client, pid, text).json()
    assert (d["imported"], d["duplicates_skipped"]) == (4, 0)
    assert _rows(db) == [
        ("dividend", -4.24),
        ("dividend", -4.24),
        ("dividend", 4.24),
        ("dividend", 4.24),
    ]

    d = _import_file(client, pid, text).json()
    assert (d["imported"], d["duplicates_skipped"]) == (0, 4)
    assert len(_rows(db)) == 4


def test_interest_and_deposits_are_count_aware_too(tmp_path):
    client, db = _make_client(tmp_path)
    pid = db.create_portfolio("Example Account")

    _import_file(client, pid, HEADER + INTEREST + DEPOSIT)
    d = _import_file(client, pid, HEADER + INTEREST + INTEREST + DEPOSIT + DEPOSIT)
    d = d.json()
    assert (d["imported"], d["bookings_imported"]) == (1, 1)
    assert _rows(db) == [("interest", 1.5), ("interest", 1.5)]
    assert _rows(db, "bookings") == [("Deposit", 100.0), ("Deposit", 100.0)]


# ── web preview + save ───────────────────────────────────────────────────────


def _upload(client, text):
    r = client.post(
        "/api/v1/import/upload",
        data={"broker": "myinvestor"},
        files={"file": ("m.csv", io.BytesIO(text.encode()), "text/csv")},
        headers=HEADERS,
    )
    assert r.status_code == 200, r.text
    return r.json()


def _save_ticked(client, preview):
    """Save what the web preview leaves ticked, as the web client does."""
    txs, bks = preview["transactions"], preview["bookings"]
    body = {
        "transactions": [t for t in txs if not t["is_duplicate"] and not t["skip"]],
        "bookings": [b for b in bks if not b["is_duplicate"]],
        "duplicate_action": "skip",
        "claimed_transaction_ids": [
            t["duplicate_of"] for t in txs if t["is_duplicate"]
        ],
        "claimed_booking_ids": [b["duplicate_of"] for b in bks if b["is_duplicate"]],
    }
    r = client.post("/api/v1/import/save", json=body, headers=HEADERS)
    assert r.status_code == 200, r.text
    return r.json()


def test_preview_flags_only_as_many_rows_as_are_stored(tmp_path):
    client, db = _make_client(tmp_path)
    db.create_portfolio("MyInvestor")
    _save_ticked(client, _upload(client, HEADER + DIV + DEPOSIT))

    p = _upload(client, HEADER + DIV + DIV + DEPOSIT + DEPOSIT)
    flags = [t["is_duplicate"] for t in p["transactions"]]
    assert flags == [True, False]
    assert p["transactions"][0]["duplicate_of"] is not None
    assert p["transactions"][1]["duplicate_of"] is None
    assert [b["is_duplicate"] for b in p["bookings"]] == [True, False]
    assert p["duplicate_count"] == 2

    saved = _save_ticked(client, p)
    assert (saved["saved"], saved["saved_bookings"]) == (1, 1)
    assert _rows(db) == [("dividend", 4.24), ("dividend", 4.24)]
    assert len(_rows(db, "bookings")) == 2

    # Re-import: every row is flagged, nothing is ticked
    p = _upload(client, HEADER + DIV + DIV + DEPOSIT + DEPOSIT)
    assert all(t["is_duplicate"] for t in p["transactions"])
    assert all(b["is_duplicate"] for b in p["bookings"])


def test_without_claimed_ids_the_ticked_twin_is_skipped(tmp_path):
    # Why the claim exists: the save alone can't know the unticked twin
    # already stands for the stored row, so it pairs the ticked one with it.
    client, db = _make_client(tmp_path)
    db.create_portfolio("MyInvestor")
    _save_ticked(client, _upload(client, HEADER + DIV))

    p = _upload(client, HEADER + DIV + DIV)
    ticked = [t for t in p["transactions"] if not t["is_duplicate"]]
    r = client.post(
        "/api/v1/import/save",
        json={"transactions": ticked, "duplicate_action": "skip"},
        headers=HEADERS,
    )
    assert r.json()["saved"] == 0
    assert r.json()["duplicates_skipped"] == 1
