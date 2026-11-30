"""Tests for the Indexa account valuation client and its refresh."""

from types import SimpleNamespace

import pytest

from portf_manager.services import indexa
from portf_manager.services.price_updater import run_price_update


def test_fetch_portfolio_reads_total_and_cash(monkeypatch):
    seen = {}

    def fake_get(path, token):
        seen["args"] = (path, token)
        return {
            "portfolio": {"total_amount": 10000, "cash_amount": 400},
            "date": "2026-10-15T08:00:00",
        }

    monkeypatch.setattr(indexa, "_get", fake_get)
    out = indexa.fetch_portfolio("EXAMPLE1", "tok")
    assert out == {"value": 10000.0, "cash": 400.0, "as_of": "2026-10-15"}
    assert seen["args"][1] == "tok" and "EXAMPLE1" in seen["args"][0]


def test_fetch_portfolio_defaults_cash_and_date(monkeypatch):
    monkeypatch.setattr(
        indexa, "_get", lambda p, t: {"portfolio": {"total_amount": 5000}}
    )
    out = indexa.fetch_portfolio("EXAMPLE1", "tok")
    assert out["cash"] == 0.0 and len(out["as_of"]) == 10


def _seed(db):
    pid = db.create_portfolio("Example Broker", base_currency="EUR")
    db.upsert_account_valuation(
        pid, "indexa", "EXAMPLE1", 9000.0, 100.0, "EUR", "2026-10-01", "x"
    )
    return pid


def test_refresh_updates_row(tmp_path, monkeypatch):
    from portf_manager.database import Database

    db = Database(str(tmp_path / "t.db"))
    pid = _seed(db)
    monkeypatch.setattr(
        indexa,
        "_get",
        lambda p, t: {
            "portfolio": {"total_amount": 9500, "cash_amount": 50},
            "date": "2026-10-16",
        },
    )
    res = indexa.refresh_account_valuations(db, "tok")
    # The fake returns a dict for the cash-transactions path too, so the fee
    # sync fails on its own without touching the valuation.
    assert res[0]["portfolio_id"] == pid
    assert (res[0]["ok"], res[0]["error"]) == (True, None)
    assert res[0]["fees_added"] == 0 and res[0]["fee_error"]
    row = db.get_account_valuation(pid)
    assert (row["value"], row["cash"], row["as_of"]) == (9500.0, 50.0, "2026-10-16")
    assert row["last_error"] is None


def test_refresh_keeps_previous_value_on_error(tmp_path, monkeypatch):
    from portf_manager.database import Database

    db = Database(str(tmp_path / "t.db"))
    pid = _seed(db)

    def boom(path, token):
        raise RuntimeError("HTTP 500")

    monkeypatch.setattr(indexa, "_get", boom)
    res = indexa.refresh_account_valuations(db, "tok")
    assert res[0]["ok"] is False and "HTTP 500" in res[0]["error"]
    row = db.get_account_valuation(pid)
    assert (row["value"], row["as_of"]) == (9000.0, "2026-10-01")
    assert "HTTP 500" in row["last_error"] and row["fetched_at"] != "x"


@pytest.mark.parametrize("token", [None, ""])
def test_refresh_without_token_does_nothing(tmp_path, monkeypatch, token):
    from portf_manager.database import Database

    db = Database(str(tmp_path / "t.db"))
    _seed(db)

    def boom(path, token):
        raise AssertionError("must not be called")

    monkeypatch.setattr(indexa, "_get", boom)
    assert indexa.refresh_account_valuations(db, token) == []


class _Client:
    def fetch_latest_prices(self, symbols):
        return {}

    def get_fx_rate(self, a, b):
        return None

    def get_quote_currency(self, s):
        return None


def test_run_price_update_reports_valuations(test_database, monkeypatch):
    monkeypatch.setattr("portf_manager.api_client.get_client", lambda: _Client())
    monkeypatch.setattr(
        "portf_server.settings.get_settings",
        lambda: SimpleNamespace(indexa_token="tok"),
    )
    _seed(test_database)
    test_database.create_asset("EXA", "Example Corp", "stock", currency="EUR")
    monkeypatch.setattr(
        indexa,
        "_get",
        lambda p, t: (
            []
            if p.endswith("/cash-transactions")
            else {"portfolio": {"total_amount": 9100}}
        ),
    )
    result = run_price_update(test_database)
    assert result["valuations_refreshed"] == 1
    assert result["valuation_errors"] == []


def test_run_price_update_reports_fee_sync_errors(test_database, monkeypatch):
    monkeypatch.setattr("portf_manager.api_client.get_client", lambda: _Client())
    monkeypatch.setattr(
        "portf_server.settings.get_settings",
        lambda: SimpleNamespace(indexa_token="tok"),
    )
    _seed(test_database)
    test_database.create_asset("EXA", "Example Corp", "stock", currency="EUR")
    monkeypatch.setattr(
        indexa, "_get", lambda p, t: {"portfolio": {"total_amount": 9100}}
    )
    result = run_price_update(test_database)
    assert result["valuations_refreshed"] == 1
    assert result["valuation_errors"] == [
        "fees: cash-transactions response is not a list"
    ]


def test_run_price_update_survives_valuation_failure(test_database, monkeypatch):
    monkeypatch.setattr("portf_manager.api_client.get_client", lambda: _Client())

    def broken():
        raise RuntimeError("settings broke")

    monkeypatch.setattr("portf_server.settings.get_settings", broken)
    test_database.create_asset("EXA", "Example Corp", "stock", currency="EUR")
    result = run_price_update(test_database)
    assert result["valuations_refreshed"] == 0
    assert result["valuation_errors"] == ["settings broke"]


# ── Cash fees ────────────────────────────────────────────────────────────────

# Invented movements in the shape of GET /accounts/{n}/cash-transactions.
CASH_TXS = [
    {
        "date": "2026-01-02",
        "amount": 1000.0,
        "currency": "EUR",
        "operation_type": "TRANSFERENCIA SEPA",
        "status": "closed",
        "reference": "R1",
    },
    {
        "date": "2026-01-05",
        "amount": -990.0,
        "currency": "EUR",
        "operation_type": "SUSCRIPCIÓN FONDOS INVERSIÓN SF",
        "status": "closed",
        "reference": "R2",
    },
    {
        "date": "2026-04-01",
        "amount": -12.34,
        "currency": "EUR",
        "operation_type": "CARGO COMISION GESTION",
        "status": "closed",
        "reference": "R3",
    },
    {
        "date": "2026-04-07",
        "amount": -3.21,
        "currency": "EUR",
        "operation_type": "CUSTODIA INVERSIS",
        "status": "closed",
        "reference": "R4",
    },
    {
        "date": "2026-05-10",
        "amount": 0.5,
        "currency": "EUR",
        "operation_type": "DIF.REDONDEO FONDOS",
        "status": "closed",
        "reference": "R5",
    },
    {
        "date": "2026-07-01",
        "amount": -9.99,
        "currency": "EUR",
        "operation_type": "CARGO COMISION GESTION",
        "status": "pending",
        "reference": "R6",
    },
]


def _fake_api(cash_txs):
    def fake_get(path, token):
        if path.endswith("/cash-transactions"):
            return cash_txs
        return {"portfolio": {"total_amount": 9500, "cash_amount": 50}}

    return fake_get


def test_fee_bookings_keeps_only_settled_fees():
    assert indexa.fee_bookings(CASH_TXS) == [
        {
            "date": "2026-04-01",
            "action": "Withdrawal",
            "amount": 12.34,
            "currency": "EUR",
        },
        {
            "date": "2026-04-07",
            "action": "Withdrawal",
            "amount": 3.21,
            "currency": "EUR",
        },
        {"date": "2026-05-10", "action": "Deposit", "amount": 0.5, "currency": "EUR"},
    ]


@pytest.mark.parametrize(
    "label,expected",
    [
        ("CARGO COMISION GESTION", True),
        ("CUSTODIA INVERSIS", True),
        ("DIF.REDONDEO FONDOS", True),
        ("Cargo comisión de gestión", True),
        ("TRANSFERENCIA SEPA", False),
        ("SUSCRIPCIÓN FONDOS INVERSIÓN SF", False),
        ("", False),
    ],
)
def test_is_fee_operation(label, expected):
    assert indexa.is_fee_operation(label) is expected


def test_fetch_cash_transactions_rejects_non_list(monkeypatch):
    monkeypatch.setattr(indexa, "_get", lambda p, t: {"error": "nope"})
    with pytest.raises(ValueError):
        indexa.fetch_cash_transactions("EXAMPLE1", "tok")


def test_refresh_books_fees_once(tmp_path, monkeypatch):
    from portf_manager.database import Database

    db = Database(str(tmp_path / "t.db"))
    pid = _seed(db)
    monkeypatch.setattr(indexa, "_get", _fake_api(CASH_TXS))

    res = indexa.refresh_account_valuations(db, "tok")
    assert res[0]["ok"] is True
    assert (res[0]["fees_added"], res[0]["fee_error"]) == (3, None)
    stored = sorted(
        (b["date"], b["action"], b["amount"])
        for b in db.get_all_bookings(portfolio_id=pid)
    )
    assert stored == [
        ("2026-04-01", "Withdrawal", 12.34),
        ("2026-04-07", "Withdrawal", 3.21),
        ("2026-05-10", "Deposit", 0.5),
    ]

    # Idempotent: a second run adds nothing.
    res = indexa.refresh_account_valuations(db, "tok")
    assert res[0]["fees_added"] == 0
    assert len(db.get_all_bookings(portfolio_id=pid)) == 3


def test_fee_sync_skips_fee_already_booked(tmp_path, monkeypatch):
    from portf_manager.database import Database

    db = Database(str(tmp_path / "t.db"))
    pid = _seed(db)
    # Booked earlier by the Movimientos CSV import.
    db.create_booking("2026-04-01", "Withdrawal", 12.34, "EUR", portfolio_id=pid)
    monkeypatch.setattr(indexa, "_get", _fake_api(CASH_TXS))
    assert indexa.sync_cash_fees(db, pid, "EXAMPLE1", "tok") == 2


def test_fee_sync_failure_keeps_valuation(tmp_path, monkeypatch):
    from portf_manager.database import Database

    db = Database(str(tmp_path / "t.db"))
    pid = _seed(db)

    def fake_get(path, token):
        if path.endswith("/cash-transactions"):
            raise RuntimeError("HTTP 503")
        return {"portfolio": {"total_amount": 9500, "cash_amount": 50}}

    monkeypatch.setattr(indexa, "_get", fake_get)
    res = indexa.refresh_account_valuations(db, "tok")
    assert res[0]["ok"] is True and "HTTP 503" in res[0]["fee_error"]
    assert db.get_account_valuation(pid)["value"] == 9500.0


def test_reconciliation_subtracts_booked_fees(tmp_path, monkeypatch):
    """Implied cash drops by the fees the sync books."""
    from portf_server.app import app
    from portf_server.dependencies import get_database
    from tests.unit.test_retirement_api import HEADERS, _make_client

    client = _make_client(tmp_path)
    db = app.dependency_overrides[get_database]()
    pid = _seed(db)
    db.create_booking("2026-01-02", "Deposit", 1000.0, "EUR", portfolio_id=pid)

    def implied():
        body = client.get("/api/v1/analytics/dq/reconciliation", headers=HEADERS).json()
        row = next(p for p in body["portfolios"] if p["portfolio_id"] == pid)
        return row["implied_cash"]

    assert implied() == 1000.0
    monkeypatch.setattr(indexa, "_get", _fake_api(CASH_TXS))
    assert indexa.sync_cash_fees(db, pid, "EXAMPLE1", "tok") == 3
    assert implied() == pytest.approx(1000.0 - 12.34 - 3.21 + 0.5)


def test_movimientos_csv_books_fees():
    from portf_server.routers.imports import _parse_indexacapital

    csv_text = (
        "Fecha;Movimiento;Importe;Saldo\n"
        "2026-01-02;TRANSFERENCIA SEPA;1.000,00 €;1.000,00 €\n"
        "2026-01-05;SUSCRIPCIÓN FONDOS INVERSIÓN SF;-990,00 €;10,00 €\n"
        "2026-04-01;CARGO COMISION GESTION;-12,34 €;-2,34 €\n"
        "2026-04-07;CUSTODIA INVERSIS;-3,21 €;-5,55 €\n"
        "2026-05-10;DIF.REDONDEO FONDOS;0,50 €;-5,05 €\n"
    )
    trades, bookings, skipped = _parse_indexacapital(csv_text)
    assert trades == []
    assert [(b.date, b.action, b.amount) for b in bookings] == [
        ("2026-01-02", "Deposit", 1000.0),
        ("2026-04-01", "Withdrawal", 12.34),
        ("2026-04-07", "Withdrawal", 3.21),
        ("2026-05-10", "Deposit", 0.5),
    ]
    assert len(skipped) == 1 and "SUSCRIPCI" in skipped[0]["reason"]
