"""The EUR gain of an open position split into price, exchange rate and costs.

Invented assets and round numbers.
"""

from datetime import date

import pytest

from portf_manager.database import Database
from portf_manager.positions import (
    eur_cost_positions,
    gain_split,
    native_positions,
)

# EUR per unit on a day; anything else falls back to the 1.0 default.
RATES = {
    ("USD", "2026-01-05"): 0.80,
    ("USD", "2026-03-02"): 0.90,
    ("GBP", "2026-01-05"): 1.20,
}


@pytest.fixture(autouse=True)
def historic_fx(monkeypatch):
    """Trade-date rates from a fixed table, never the network."""

    def on(_db, currency: str, day: date):
        return RATES[(currency, day.isoformat())], False

    monkeypatch.setattr("portf_manager.market.get_fx_eur_on", on)


@pytest.fixture
def db(tmp_path) -> Database:
    return Database(str(tmp_path / "split.db"))


def _asset(db, symbol, currency) -> tuple:
    pid = db.get_or_create_portfolio("Example Broker", base_currency="EUR")
    aid = db.create_asset(symbol, "Example Corp", "stock", currency=currency)
    return pid, aid


def _tx(db, pid, aid, kind, qty, total, day, currency, fees=0.0):
    db.create_transaction(
        aid,
        kind,
        qty,
        total / qty,
        total,
        day,
        fees=fees,
        currency=currency,
        portfolio_id=pid,
    )


class TestGainSplit:
    def test_parts_add_up_to_the_total(self):
        # 10 units bought for USD 1,010 (10 of it fees) at 0.80; now worth
        # USD 1,200 at 0.90.
        out = gain_split(
            value_native=1200.0,
            cost_native=1010.0,
            cost_eur=808.0,
            fees_eur=8.0,
            fx_now=0.90,
        )

        assert out["total_eur"] == pytest.approx(1080.0 - 808.0)
        # (1200 - 1010) at 0.90, plus the fees taken back out of the price
        assert out["price_eur"] == pytest.approx(171.0 + 8.0)
        # USD 1,010 is worth 909 now and cost 808
        assert out["fx_eur"] == pytest.approx(101.0)
        assert out["costs_eur"] == pytest.approx(-8.0)
        assert out["price_eur"] + out["fx_eur"] + out["costs_eur"] == pytest.approx(
            out["total_eur"]
        )

    def test_a_euro_position_has_no_exchange_part(self):
        out = gain_split(1100.0, 1000.0, 1000.0, 5.0, 1.0)

        assert out["fx_eur"] == 0.0
        assert (out["price_eur"], out["costs_eur"]) == (105.0, -5.0)
        assert out["total_eur"] == 100.0


class TestEurCostPositions:
    def test_usd_buy_is_costed_at_its_own_days_rate(self, db):
        pid, aid = _asset(db, "US0000000001", "USD")
        _tx(db, pid, aid, "buy", 10, 1010.0, "2026-01-05", "USD", fees=10.0)

        pos = eur_cost_positions(db, db.get_all_transactions())[aid]

        assert pos["quantity"] == 10
        assert pos["cost_eur"] == pytest.approx(808.0)
        assert pos["fees_eur"] == pytest.approx(8.0)
        assert pos["approximate"] is False

    def test_two_buys_at_different_rates_add_up(self, db):
        pid, aid = _asset(db, "US0000000001", "USD")
        _tx(db, pid, aid, "buy", 10, 1000.0, "2026-01-05", "USD", fees=10.0)
        _tx(db, pid, aid, "buy", 10, 1000.0, "2026-03-02", "USD", fees=10.0)

        pos = eur_cost_positions(db, db.get_all_transactions())[aid]

        assert pos["cost_eur"] == pytest.approx(800.0 + 900.0)
        assert pos["fees_eur"] == pytest.approx(8.0 + 9.0)

    def test_a_partial_sale_takes_its_share_of_cost_and_fees(self, db):
        pid, aid = _asset(db, "US0000000001", "USD")
        _tx(db, pid, aid, "buy", 10, 1010.0, "2026-01-05", "USD", fees=10.0)
        _tx(db, pid, aid, "sell", 4, 500.0, "2026-03-02", "USD", fees=3.0)

        pos = eur_cost_positions(db, db.get_all_transactions())[aid]

        assert pos["quantity"] == 6
        assert pos["cost_eur"] == pytest.approx(808.0 * 0.6)
        # the selling fee is not in the cost of what is left
        assert pos["fees_eur"] == pytest.approx(8.0 * 0.6)

    def test_a_usd_listing_bought_in_eur_costs_the_euros_paid(self, db):
        pid, aid = _asset(db, "IE0000000001", "USD")
        _tx(db, pid, aid, "buy", 10, 800.0, "2026-01-05", "EUR", fees=2.0)
        txs = db.get_all_transactions()

        pos = eur_cost_positions(db, txs)[aid]
        native, _ = native_positions(db, txs)

        assert pos["cost_eur"] == pytest.approx(800.0)
        assert pos["fees_eur"] == pytest.approx(2.0)
        # EUR 800 at 0.80 on the day is USD 1,000 of cost
        assert native[aid]["cost"] == pytest.approx(1000.0)
        # worth USD 1,100 at 0.90 today: price +90, rate +100, of which 2 fees
        out = gain_split(1100.0, native[aid]["cost"], 800.0, 2.0, 0.90)
        assert out["total_eur"] == pytest.approx(190.0)
        assert out["price_eur"] == pytest.approx(92.0)
        assert out["fx_eur"] == pytest.approx(100.0)

    def test_a_pence_trade_is_a_hundredth_of_a_pound(self, db):
        pid, aid = _asset(db, "GB0000000001", "GBX")
        _tx(db, pid, aid, "buy", 5, 50000.0, "2026-01-05", "GBX", fees=500.0)

        pos = eur_cost_positions(db, db.get_all_transactions())[aid]

        # 50,000 pence is GBP 500, at 1.20
        assert pos["cost_eur"] == pytest.approx(600.0)
        assert pos["fees_eur"] == pytest.approx(6.0)

    def test_a_fallback_rate_is_flagged(self, db, monkeypatch):
        monkeypatch.setattr(
            "portf_manager.market.get_fx_eur_on", lambda _db, _c, _d: (0.85, True)
        )
        pid, aid = _asset(db, "US0000000001", "USD")
        _tx(db, pid, aid, "buy", 10, 1000.0, "2026-01-05", "USD")

        pos = eur_cost_positions(db, db.get_all_transactions())[aid]

        assert pos["approximate"] is True


class TestHoldingsEndpoint:
    @pytest.mark.asyncio
    async def test_holdings_carry_the_split_and_its_totals(
        self, async_test_client, auth_headers, test_database, monkeypatch
    ):
        from portf_server.routers import portfolios

        monkeypatch.setattr(
            portfolios,
            "_get_fx_info",
            lambda currency: {"rate": 0.90 if currency == "USD" else 1.0},
        )
        pid, aid = _asset(test_database, "US0000000001", "USD")
        _tx(test_database, pid, aid, "buy", 10, 1010.0, "2026-01-05", "USD", fees=10.0)
        test_database.create_price(aid, 120.0, "2026-06-14", source="yfinance")

        resp = await async_test_client.get(
            "/api/v1/portfolios/holdings", headers=auth_headers
        )
        # off by default: the plain call looks up no trade-date rate
        assert "pnl_eur" not in resp.json()["holdings"][0]
        assert "pnl_eur" not in resp.json()["summary"]

        resp = await async_test_client.get(
            "/api/v1/portfolios/holdings?gain_split=true", headers=auth_headers
        )

        assert resp.status_code == 200
        body = resp.json()
        h = next(x for x in body["holdings"] if x["asset_id"] == aid)
        assert h["cost_basis_eur_paid"] == 808.0
        assert h["pnl_eur"] == 272.0
        assert (h["pnl_price_eur"], h["pnl_fx_eur"], h["pnl_costs_eur"]) == (
            179.0,
            101.0,
            -8.0,
        )
        # the fields that were there keep their meaning
        assert h["cost_basis"] == 1010.0 and h["pnl_amount"] == 190.0
        s = body["summary"]
        assert (s["pnl_eur"], s["pnl_price_eur"], s["pnl_fx_eur"]) == (
            272.0,
            179.0,
            101.0,
        )
        assert s["pnl_costs_eur"] == -8.0
