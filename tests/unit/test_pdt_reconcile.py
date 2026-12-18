"""pfm against PDT: units, values, stale prices, cash. Invented data only."""

import json
from datetime import date

import pytest

from portf_manager.database import Database
from portf_manager.services import pdt_api, pdt_reconcile
from portf_manager.services.action_items import checks_for_tests

TODAY = date(2026, 6, 15)
ISIN = "US0000000001"


def _pfm(symbol=ISIN, quantity=10.0, value=1000.0, price_date="2026-06-14", aid=1):
    return {
        "asset_id": aid,
        "symbol": symbol,
        "name": "Example Corp",
        "quantity": quantity,
        "value_eur": value,
        "price_date": price_date,
    }


def _pdt(isin=ISIN, units=10.0, value=1000.0, price_date="2026-06-14", **over):
    row = {
        "symbolType": "pdt-common-stock",
        "symbolName": "Example Corp",
        "isin": isin,
        "symbolQuoteId": 500,
        "unrealisedBoughtShares": units,
        "currentWorthLocal": {"value": f"{value:.2f}", "currency": "EUR"},
        "currentPriceDate": price_date,
    }
    row.update(over)
    return row


def _one(pfm, pdt, quote_map=None):
    out = pdt_reconcile.compare([pfm], [pdt], quote_map or {}, TODAY)
    assert len(out["rows"]) == 1
    return out, out["rows"][0]


class TestCompare:
    def test_equal_positions_have_no_flags(self):
        out, row = _one(_pfm(), _pdt())

        assert row["flags"] == []
        assert out["summary"]["unit_mismatches"] == []
        assert out["totals"] == {
            "matched": 1,
            "pfm_value_eur": 1000.0,
            "pdt_value_eur": 1000.0,
            "diff_eur": 0.0,
        }

    def test_any_unit_difference_is_flagged(self):
        out, row = _one(_pfm(quantity=59), _pdt(units=62, value=1050.0))

        assert "units" in row["flags"]
        assert (row["pfm_units"], row["pdt_units"]) == (59, 62)
        assert out["summary"]["unit_mismatches"] == [ISIN]

    def test_export_rounding_is_not_a_unit_difference(self):
        _out, row = _one(_pfm(quantity=147.72), _pdt(units=147.7200000001))

        assert "units" not in row["flags"]

    def test_a_bond_is_compared_in_nominal(self):
        """PDT holds 5.2 lots of 100; pfm holds 520 of nominal."""
        _out, row = _one(
            _pfm(quantity=520.0, value=520.0),
            _pdt(units=5.2, value=400.0, symbolType="pdt-bond"),
        )

        assert row["pdt_units"] == pytest.approx(520.0)
        assert "units" not in row["flags"]
        assert "value" in row["flags"]
        assert row["diff_eur"] == -120.0

    @pytest.mark.parametrize(
        "pfm_value, pdt_value, flagged",
        [
            # 49.99 EUR on 10,000: under both thresholds
            (10000.0, 10049.99, False),
            # 50 EUR: over the amount threshold
            (10000.0, 10050.0, True),
            # 3% of a small position, 6 EUR: over the percentage and the floor
            (200.0, 206.2, True),
            # 20% of dust, 1 EUR: under the floor
            (5.0, 4.0, False),
        ],
    )
    def test_value_thresholds(self, pfm_value, pdt_value, flagged):
        _out, row = _one(_pfm(value=pfm_value), _pdt(value=pdt_value))

        assert ("value" in row["flags"]) is flagged

    def test_stale_prices_are_flagged_per_side(self):
        _out, row = _one(_pfm(price_date="2026-06-01"), _pdt(price_date="2025-12-03"))
        assert {"pdt_stale", "pfm_stale"} <= set(row["flags"])

        _out, row = _one(_pfm(price_date="2026-06-08"), _pdt(price_date="2026-06-08"))
        assert row["flags"] == []

    def test_no_pfm_price_at_all_is_stale(self):
        _out, row = _one(_pfm(price_date=None), _pdt())

        assert "pfm_stale" in row["flags"]

    def test_a_coin_is_matched_through_the_stored_quote(self):
        pfm = _pfm(symbol="EXCOIN", aid=7)
        pdt = _pdt(isin=None, symbolQuoteId=900, symbolName="Example Coin")

        out = pdt_reconcile.compare([pfm], [pdt], {"7": 900}, TODAY)

        assert len(out["rows"]) == 1
        assert out["only_in_pfm"] == [] and out["only_in_pdt"] == []

    def test_unmatched_positions_are_listed_on_their_side(self):
        out = pdt_reconcile.compare([_pfm(symbol="US0000000002")], [_pdt()], {}, TODAY)

        assert out["rows"] == []
        assert [r["symbol"] for r in out["only_in_pfm"]] == ["US0000000002"]
        assert [r["isin"] for r in out["only_in_pdt"]] == [ISIN]
        assert out["summary"]["only_in_pfm"] == 1
        assert out["summary"]["only_in_pdt"] == 1

    def test_cash_is_listed_and_a_negative_balance_named(self):
        cash = [
            {
                "symbolType": "pdt-cash",
                "currentPrice": {"value": "1.00", "currency": "USD"},
                "currentWorth": {"value": "-250.00", "currency": "USD"},
                "currentWorthLocal": {"value": "-200.00", "currency": "EUR"},
            },
            {
                "symbolType": "pdt-cash",
                "currentPrice": {"value": "1.00", "currency": "EUR"},
                "currentWorth": {"value": "900.00", "currency": "EUR"},
                "currentWorthLocal": {"value": "900.00", "currency": "EUR"},
            },
        ]

        out = pdt_reconcile.compare([_pfm()], [_pdt(), *cash], {}, TODAY)

        assert out["cash"][0] == {
            "currency": "USD",
            "balance": -250.0,
            "value_eur": -200.0,
        }
        assert out["summary"]["negative_cash"] == ["USD"]
        assert out["only_in_pdt"] == []

    def test_flagged_rows_come_first(self):
        fine = _pfm(symbol="US0000000002", aid=2)
        off = _pfm(quantity=9)
        out = pdt_reconcile.compare(
            [fine, off],
            [_pdt(isin="US0000000002", symbolQuoteId=501), _pdt()],
            {},
            TODAY,
        )

        assert [r["symbol"] for r in out["rows"]] == [ISIN, "US0000000002"]


class _FakeClient:
    def __init__(self, holdings=None, error=None):
        self.holdings = holdings or []
        self.error = error

    def get(self, path, **_params):
        assert path == "/portfolio/holdings"
        if self.error:
            raise self.error
        return {"data": self.holdings}


@pytest.fixture
def db(tmp_path) -> Database:
    return Database(str(tmp_path / "recon.db"))


def _held(db: Database, units: float = 10) -> int:
    pid = db.get_or_create_portfolio("Example Broker", base_currency="EUR")
    aid = db.create_asset(ISIN, "Example Corp", "stock", currency="EUR")
    db.create_transaction(
        aid,
        "buy",
        units,
        100,
        units * 100,
        "2026-01-05",
        currency="EUR",
        portfolio_id=pid,
    )
    db.create_price(aid, 100.0, "2026-06-14", source="yfinance")
    return aid


class TestReconcile:
    def test_reads_pfm_positions_and_stores_the_summary(self, db):
        _held(db)
        client = _FakeClient([_pdt(units=13, value=1300.0)])

        out = pdt_reconcile.reconcile(db, client, today=TODAY)

        row = out["rows"][0]
        assert (row["pfm_units"], row["pdt_units"]) == (10, 13)
        assert row["pfm_value_eur"] == 1000.0
        assert row["pfm_price_date"] == "2026-06-14"
        stored = json.loads(db.get_setting(pdt_reconcile.LAST_KEY))
        assert stored["as_of"] == "2026-06-15"
        assert stored["unit_mismatches"] == [ISIN]

    def test_synthetic_assets_are_left_out(self, db):
        pid = db.get_or_create_portfolio("Example Broker", base_currency="EUR")
        pool = db.create_asset("MINTOS", "Mintos P2P", "bond", currency="EUR")
        db.create_transaction(
            pool, "buy", 50, 1, 50, "2026-01-05", currency="EUR", portfolio_id=pid
        )

        out = pdt_reconcile.reconcile(db, _FakeClient([]), today=TODAY)

        assert out["only_in_pfm"] == []

    def test_a_pdt_failure_is_raised_and_nothing_stored(self, db):
        _held(db)
        client = _FakeClient(error=pdt_api.PDTApiError("down", status=503))

        with pytest.raises(pdt_api.PDTApiError):
            pdt_reconcile.reconcile(db, client, today=TODAY)

        assert db.get_setting(pdt_reconcile.LAST_KEY) is None


class TestActionItems:
    def test_one_item_per_unit_mismatch(self, db):
        _held(db)
        pdt_reconcile.reconcile(db, _FakeClient([_pdt(units=13)]), today=TODAY)

        items = pdt_reconcile.check_pdt_reconcile(db, today=TODAY)

        assert [i["id"] for i in items] == [f"pdt_reconcile:units:{ISIN}"]
        assert items[0]["category"] == "data_quality"

    def test_nothing_without_a_run_or_from_an_old_one(self, db):
        assert pdt_reconcile.check_pdt_reconcile(db, today=TODAY) == []
        _held(db)
        pdt_reconcile.reconcile(db, _FakeClient([_pdt(units=13)]), today=TODAY)

        later = date(2026, 6, 30)
        assert pdt_reconcile.check_pdt_reconcile(db, today=later) == []

    def test_the_check_is_registered(self):
        assert pdt_reconcile.check_pdt_reconcile in checks_for_tests()


class TestEndpoint:
    @pytest.mark.asyncio
    async def test_without_a_token_it_is_a_400(
        self, async_test_client, auth_headers, monkeypatch
    ):
        monkeypatch.delenv("PDT_API_TOKEN", raising=False)

        resp = await async_test_client.get(
            "/api/v1/analytics/dq/pdt-reconcile", headers=auth_headers
        )

        assert resp.status_code == 400
        assert "PDT_API_TOKEN" in resp.json()["detail"]

    @pytest.mark.asyncio
    async def test_returns_the_comparison(
        self, async_test_client, auth_headers, monkeypatch
    ):
        monkeypatch.setattr(pdt_api, "client_from_env", lambda: _FakeClient([_pdt()]))

        resp = await async_test_client.get(
            "/api/v1/analytics/dq/pdt-reconcile", headers=auth_headers
        )

        assert resp.status_code == 200
        body = resp.json()
        assert body["rows"] == []
        assert [r["isin"] for r in body["only_in_pdt"]] == [ISIN]

    @pytest.mark.asyncio
    async def test_a_pdt_failure_is_a_502(
        self, async_test_client, auth_headers, monkeypatch
    ):
        down = _FakeClient(error=pdt_api.PDTApiError("down", status=503, code="X"))
        monkeypatch.setattr(pdt_api, "client_from_env", lambda: down)

        resp = await async_test_client.get(
            "/api/v1/analytics/dq/pdt-reconcile", headers=auth_headers
        )

        assert resp.status_code == 502
        assert resp.json()["detail"]["message"] == "PDT API: down"
