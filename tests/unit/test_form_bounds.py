"""Server-side bounds on form bodies (422 with a plain msg) and a robust IRR."""

import json
from datetime import date, timedelta
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from pydantic import BaseModel
from pydantic import ValidationError

from portf_manager.database import Database
from portf_manager.services.performance import (
    IRR_BAD_AMOUNT,
    IRR_DATE_OUT_OF_RANGE,
    IRR_NO_FLOWS,
    IRR_NO_SOLUTION,
    IRR_OVERFLOW,
    compute_performance,
    money_weighted_irr,
    money_weighted_irr_with_reason,
)
from portf_server.schemas import bounds
from portf_server.schemas.bounds import (
    CalendarDate,
    Currency,
    DateString,
    Finite,
    NonNegative,
    Positive,
)

_KEY = "test-key-bounds-abc123"
HEADERS = {"X-API-Key": _KEY}
MAX_DAY = bounds.max_date().isoformat()
RANGE_MSG = f"Date must be between 1970-01-01 and {MAX_DAY}."


@pytest.fixture
def client_db(tmp_path):
    from portf_server.app import app
    from portf_server.auth_middleware import APIKeyManager
    from portf_server.dependencies import get_api_key_manager, get_database

    database = Database(str(tmp_path / "bounds.db"))
    km = APIKeyManager(database)
    km.create_api_key(key_name="test", description="test key", raw_key=_KEY)
    app.dependency_overrides[get_database] = lambda: database
    app.dependency_overrides[get_api_key_manager] = lambda: km
    yield TestClient(app), database
    app.dependency_overrides.clear()


def _only_error(resp) -> dict:
    assert resp.status_code == 422, resp.text
    detail = resp.json()["detail"]
    assert len(detail) == 1, detail
    return detail[0]


# ── The bounds module ────────────────────────────────────────────────────────


class _Model(BaseModel):
    total_amount: Finite = 0.0
    fees: NonNegative = 0.0
    amount: Positive = 1.0
    transaction_date: DateString = "2025-01-02"
    as_of: CalendarDate = date(2025, 1, 2)
    currency: Currency = "EUR"


def _error(**kwargs) -> dict:
    with pytest.raises(ValidationError) as exc:
        _Model(**kwargs)
    errors = exc.value.errors()
    assert len(errors) == 1
    return errors[0]


class TestBoundsModule:
    def test_max_date_is_one_year_ahead(self):
        assert bounds.max_date(date(2026, 11, 29)) == date(2027, 11, 29)
        assert bounds.max_date(date(2028, 2, 29)) == date(2029, 2, 28)

    def test_labels_from_field_names(self):
        assert bounds.label_for("total_amount") == "Total amount"
        assert bounds.label_for("target_amount_eur") == "Target amount"
        assert bounds.label_for("transaction_date") == "Date"
        assert bounds.label_for("annual_rate_pct") == "Interest rate"

    @pytest.mark.parametrize(
        "kwargs, loc, msg",
        [
            ({"total_amount": float("nan")}, "total_amount", "must be a finite"),
            ({"total_amount": float("inf")}, "total_amount", "must be a finite"),
            ({"total_amount": -2e12}, "total_amount", "is too large"),
            ({"fees": -0.01}, "fees", "must be 0 or more"),
            ({"amount": 0}, "amount", "must be more than 0"),
            ({"as_of": date(1969, 12, 31)}, "as_of", "must be between"),
            ({"currency": "EURO"}, "currency", "3-letter code"),
        ],
    )
    def test_rejections(self, kwargs, loc, msg):
        err = _error(**kwargs)
        assert err["loc"] == (loc,)
        assert msg in err["msg"]
        assert not err["msg"].startswith("Value error")

    def test_exact_messages(self):
        assert _error(fees=-1)["msg"] == "Fees must be 0 or more."
        assert _error(amount=-1)["msg"] == "Amount must be more than 0."
        assert _error(total_amount=1e13)["msg"] == "Total amount is too large."
        assert (
            _error(total_amount=float("nan"))["msg"]
            == "Total amount must be a finite number."
        )
        assert _error(transaction_date="2999-01-01")["msg"] == RANGE_MSG
        assert (
            _error(transaction_date="31/01/2026")["msg"]
            == "Date must be a date like 2026-01-31."
        )
        assert (
            _error(currency="E1R")["msg"]
            == "Currency must be a 3-letter code like EUR."
        )

    def test_accepts_normal_values_and_time_part(self):
        m = _Model(
            total_amount=-1500.5,
            fees=0,
            amount=0.01,
            transaction_date=" 2025-03-04T18:14:15 ",
            currency="usd",
        )
        assert m.transaction_date == "2025-03-04T18:14:15"
        assert m.currency == "USD"
        assert _Model(transaction_date="1970-01-01").transaction_date == "1970-01-01"
        assert _Model(transaction_date=MAX_DAY).transaction_date == MAX_DAY

    def test_invalid_calendar_day_is_a_format_error(self):
        err = _error(transaction_date="2025-02-30")
        assert err["type"] == "date_format"

    def test_tx_rules_by_type(self):
        assert bounds.check_tx_quantity(0, "dividend") == 0
        assert bounds.check_tx_price(-3.5, "dividend") == -3.5
        assert bounds.check_tx_price(-3.5, "interest") == -3.5
        with pytest.raises(Exception, match="Quantity must be more than 0."):
            bounds.check_tx_quantity(0, "split")
        with pytest.raises(Exception, match="Price must be 0 or more."):
            bounds.check_tx_price(-1, "buy")


# ── Transactions ─────────────────────────────────────────────────────────────


def _asset(database: Database) -> int:
    return database.create_asset("EXMP", "Example Corp", "stock", currency="EUR")


def _tx_body(asset_id: int, **over) -> dict:
    body = {
        "asset_id": asset_id,
        "transaction_type": "buy",
        "quantity": 10,
        "price": 12.5,
        "total_amount": 126.0,
        "fees": 1.0,
        "transaction_date": "2025-01-02",
    }
    body.update(over)
    return body


class TestTransactionCreate:
    def test_normal_row_is_created(self, client_db):
        client, database = client_db
        r = client.post(
            "/api/v1/transactions/", json=_tx_body(_asset(database)), headers=HEADERS
        )
        assert r.status_code == 200
        assert r.json()["id"] > 0

    @pytest.mark.parametrize(
        "over, field, msg",
        [
            ({"price": -1}, "price", "Price must be 0 or more."),
            ({"fees": -1}, "fees", "Fees must be 0 or more."),
            ({"tax": -0.5}, "tax", "Tax must be 0 or more."),
            ({"quantity": 0}, "quantity", "Quantity must be more than 0."),
            ({"quantity": -5}, "quantity", "Quantity must be more than 0."),
            ({"quantity": 1e15}, "quantity", "Quantity is too large."),
            (
                {"transaction_type": "split", "quantity": 0, "price": 0},
                "quantity",
                "Quantity must be more than 0.",
            ),
            ({"transaction_date": "2999-01-01"}, "transaction_date", RANGE_MSG),
            ({"transaction_date": "0001-01-01"}, "transaction_date", RANGE_MSG),
            (
                {"transaction_type": "swap"},
                "transaction_type",
                "Type must be one of: buy, sell, dividend, interest, split, "
                "transfer_in, transfer_out.",
            ),
        ],
    )
    def test_rejected_with_plain_message(self, client_db, over, field, msg):
        client, database = client_db
        r = client.post(
            "/api/v1/transactions/",
            json=_tx_body(_asset(database), **over),
            headers=HEADERS,
        )
        err = _only_error(r)
        assert err["loc"] == ["body", field]
        assert err["msg"] == msg

    def test_nan_price_rejected(self, client_db):
        client, database = client_db
        raw = json.dumps(_tx_body(_asset(database))).replace(
            '"price": 12.5', '"price": NaN'
        )
        r = client.post(
            "/api/v1/transactions/",
            content=raw,
            headers={**HEADERS, "Content-Type": "application/json"},
        )
        err = _only_error(r)
        assert err["loc"] == ["body", "price"]
        assert err["msg"] == "Price must be a finite number."

    def test_dividend_reversal_and_zero_quantity_dividend_allowed(self, client_db):
        client, database = client_db
        aid = _asset(database)
        reversal = _tx_body(
            aid,
            transaction_type="dividend",
            quantity=1,
            price=-4.2,
            total_amount=-4.2,
            fees=0,
        )
        zero_qty = _tx_body(
            aid,
            transaction_type="dividend",
            quantity=0,
            price=0,
            total_amount=20,
            fees=0,
        )
        for body in (reversal, zero_qty):
            r = client.post("/api/v1/transactions/", json=body, headers=HEADERS)
            assert r.status_code == 200, r.text

    def test_import_time_part_kept(self, client_db):
        client, database = client_db
        body = _tx_body(_asset(database), transaction_date="2025-01-02T18:14:15")
        r = client.post("/api/v1/transactions/", json=body, headers=HEADERS)
        assert r.status_code == 200
        assert r.json()["transaction_date"] == "2025-01-02T18:14:15"


class TestTransactionUpdate:
    def _create(self, client, database, **over) -> int:
        r = client.post(
            "/api/v1/transactions/",
            json=_tx_body(_asset(database), **over),
            headers=HEADERS,
        )
        assert r.status_code == 200, r.text
        return r.json()["id"]

    def test_normal_update(self, client_db):
        client, database = client_db
        tx_id = self._create(client, database)
        r = client.put(
            f"/api/v1/transactions/{tx_id}",
            json={"quantity": 12, "price": 13.0, "fees": 0},
            headers=HEADERS,
        )
        assert r.status_code == 200
        assert database.get_transaction(tx_id)["quantity"] == 12

    @pytest.mark.parametrize(
        "body, field, msg",
        [
            ({"price": -1}, "price", "Price must be 0 or more."),
            ({"fees": -1}, "fees", "Fees must be 0 or more."),
            ({"quantity": 0}, "quantity", "Quantity must be more than 0."),
            ({"quantity": 1e15}, "quantity", "Quantity is too large."),
            ({"transaction_date": "2999-01-01"}, "transaction_date", RANGE_MSG),
            ({"transaction_date": "0001-01-01"}, "transaction_date", RANGE_MSG),
            (
                {"transaction_type": "buy", "quantity": -2},
                "quantity",
                "Quantity must be more than 0.",
            ),
        ],
    )
    def test_rejected_with_plain_message(self, client_db, body, field, msg):
        client, database = client_db
        tx_id = self._create(client, database)
        r = client.put(f"/api/v1/transactions/{tx_id}", json=body, headers=HEADERS)
        err = _only_error(r)
        assert err["loc"] == ["body", field]
        assert err["msg"] == msg
        assert database.get_transaction(tx_id)["quantity"] == 10

    def test_stored_dividend_reversal_can_be_edited(self, client_db):
        client, database = client_db
        tx_id = self._create(
            client,
            database,
            transaction_type="dividend",
            quantity=1,
            price=-4.2,
            total_amount=-4.2,
            fees=0,
        )
        r = client.put(
            f"/api/v1/transactions/{tx_id}",
            json={"quantity": 1, "price": -4.2, "description": "Reversal"},
            headers=HEADERS,
        )
        assert r.status_code == 200, r.text

    def test_nan_rejected(self, client_db):
        client, database = client_db
        tx_id = self._create(client, database)
        r = client.put(
            f"/api/v1/transactions/{tx_id}",
            content='{"fees": NaN}',
            headers={**HEADERS, "Content-Type": "application/json"},
        )
        err = _only_error(r)
        assert err["loc"] == ["body", "fees"]
        assert err["msg"] == "Fees must be a finite number."


# ── Bookings ─────────────────────────────────────────────────────────────────


def _booking(**over) -> dict:
    body = {"date": "2025-01-02", "action": "Deposit", "amount": 500.0}
    body.update(over)
    return body


class TestBookingCreate:
    def test_normal_booking(self, client_db):
        client, _ = client_db
        r = client.post(
            "/api/v1/bookings/", json=_booking(currency="usd"), headers=HEADERS
        )
        assert r.status_code == 201, r.text
        assert r.json()["currency"] == "USD"

    @pytest.mark.parametrize(
        "over, field, msg",
        [
            ({"amount": 0}, "amount", "Amount must be more than 0."),
            ({"amount": -10}, "amount", "Amount must be more than 0."),
            ({"amount": 1e15}, "amount", "Amount is too large."),
            ({"date": "2999-01-01"}, "date", RANGE_MSG),
            ({"date": "0001-01-01"}, "date", RANGE_MSG),
            (
                {"currency": "EURO"},
                "currency",
                "Currency must be a 3-letter code like EUR.",
            ),
        ],
    )
    def test_rejected_with_plain_message(self, client_db, over, field, msg):
        client, _ = client_db
        r = client.post("/api/v1/bookings/", json=_booking(**over), headers=HEADERS)
        err = _only_error(r)
        assert err["loc"] == ["body", field]
        assert err["msg"] == msg

    def test_nan_amount_rejected(self, client_db):
        client, _ = client_db
        r = client.post(
            "/api/v1/bookings/",
            content='{"date": "2025-01-02", "action": "Deposit", "amount": NaN}',
            headers={**HEADERS, "Content-Type": "application/json"},
        )
        err = _only_error(r)
        assert err["loc"] == ["body", "amount"]
        assert err["msg"] == "Amount must be a finite number."


# ── Other forms ──────────────────────────────────────────────────────────────


class TestOtherForms:
    def test_deposit_rate_and_dates(self, client_db):
        client, _ = client_db
        body = {
            "name": "Example Deposit",
            "principal": 1000,
            "interest_rate": 150,
            "start_date": "2025-01-02",
            "maturity_date": "2026-01-02",
        }
        err = _only_error(client.post("/api/v1/deposits/", json=body, headers=HEADERS))
        assert err["loc"] == ["body", "interest_rate"]
        assert err["msg"] == "Interest rate must be between 0 and 100."
        body.update(interest_rate=2.5, maturity_date="2026-13-01")
        err = _only_error(client.post("/api/v1/deposits/", json=body, headers=HEADERS))
        assert err["loc"] == ["body", "maturity_date"]
        body.update(maturity_date="2030-01-02")
        r = client.post("/api/v1/deposits/", json=body, headers=HEADERS)
        assert r.status_code == 200, r.text

    def test_watchlist_negative_buy_below(self, client_db):
        client, _ = client_db
        r = client.post(
            "/api/v1/watchlist/",
            json={"symbol": "EXMP", "buy_below": -1},
            headers=HEADERS,
        )
        err = _only_error(r)
        assert err["loc"] == ["body", "buy_below"]
        assert err["msg"] == "Buy-below price must be 0 or more."


# ── IRR ──────────────────────────────────────────────────────────────────────


class TestIrrRobustness:
    def test_normal_case_unchanged(self):
        today = date(2026, 1, 1)
        flows = [(date(2025, 1, 1), -1000.0)]
        irr, reason = money_weighted_irr_with_reason(flows, 1100.0, today)
        assert reason is None
        assert irr == money_weighted_irr(flows, 1100.0, today)
        assert 9.5 < irr < 10.5

    def test_no_flows(self):
        assert money_weighted_irr_with_reason([], 0.0) == (None, IRR_NO_FLOWS)

    @pytest.mark.parametrize("day", [date(1, 1, 1), date(2999, 1, 1)])
    def test_out_of_range_date(self, day):
        # Before the fix these raised ZeroDivisionError / OverflowError.
        flows = [(day, -1000.0), (date(2025, 1, 1), -10.0)]
        assert money_weighted_irr_with_reason(flows, 1100.0) == (
            None,
            IRR_DATE_OUT_OF_RANGE,
        )
        assert money_weighted_irr(flows, 1100.0) is None

    def test_overflowing_amounts(self):
        flows = [(date(2025, 1, 1), 1e308), (date(2025, 6, 1), 1e308)]
        assert money_weighted_irr_with_reason(flows, 1e308) == (None, IRR_OVERFLOW)

    def test_power_overflow_is_caught(self):
        flows = [(date(2025, 1, 1), -1000.0)]
        with (
            patch("portf_manager.services.performance._IRR_MIN_DATE", date(1, 1, 1)),
            patch("portf_manager.services.performance._IRR_MAX_DAYS_AHEAD", 10**6),
        ):
            assert money_weighted_irr_with_reason(
                [(date(1, 1, 1), -1000.0)] + flows, 1100.0, date(2026, 1, 1)
            ) == (None, IRR_OVERFLOW)

    def test_nan_amount(self):
        flows = [(date(2025, 1, 1), float("nan"))]
        assert money_weighted_irr_with_reason(flows, 1.0) == (None, IRR_BAD_AMOUNT)

    def test_no_sign_change(self):
        flows = [(date(2025, 1, 1), 100.0)]
        assert money_weighted_irr_with_reason(flows, 50.0) == (None, IRR_NO_SOLUTION)

    def test_compute_performance_carries_reason(self, tmp_path):
        db = Database(str(tmp_path / "perf.db"))
        perf = compute_performance(db, lambda c: 1.0, lambda c, d: 1.0)
        assert perf["money_weighted_irr_pct"] is None
        assert perf["money_weighted_irr_reason"] == IRR_NO_FLOWS


class TestPerformanceEndpointOddDates:
    @pytest.mark.parametrize("odd_day", ["0001-01-01", "2999-12-31"])
    def test_no_500_with_out_of_range_row(self, client_db, monkeypatch, odd_day):
        from portf_server.routers import analytics

        client, database = client_db
        aid = _asset(database)
        start = (date.today() - timedelta(days=30)).isoformat()
        database.create_transaction(aid, "buy", 10, 100, 1000, start, currency="EUR")
        # Written straight to the DB, as an old import could have.
        database.create_transaction(aid, "buy", 1, 100, 100, odd_day, currency="EUR")
        database.create_price(aid, 110.0, date.today().isoformat())
        monkeypatch.setattr(analytics, "_fx_on", lambda db, c, d: 1.0)
        with patch.object(
            analytics.yf, "download", side_effect=RuntimeError("offline")
        ):
            r = client.get("/api/v1/analytics/performance", headers=HEADERS)
        assert r.status_code == 200, r.text
        d = r.json()
        assert d["money_weighted_irr_pct"] is None
        assert d["money_weighted_irr_reason"] == IRR_DATE_OUT_OF_RANGE
