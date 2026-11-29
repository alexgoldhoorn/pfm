"""Trade currency vs asset currency in the position / cost-basis math.

Regression coverage for EUR trades recorded on an asset priced in USD or GBP
(an ISIN resolved to a London listing): the EUR amounts used to be summed into
a cost basis read as being in the asset's currency, so avg cost and P/L were
wrong. All data is invented; FX is mocked at the ``market`` seam.
"""

from datetime import date as _date

import pytest

from portf_manager import market
from portf_manager.database import Database
from portf_manager.positions import (
    compute_positions,
    native_positions,
    native_transactions,
    to_asset_currency,
)
from portf_manager.tax_calculator import TaxCalculator
from portf_server.routers import portfolios as portfolios_router

# EUR per unit of currency, by (currency, date).
RATES = {
    ("USD", "2025-01-10"): 0.90,
    ("USD", "2025-03-10"): 0.95,
    ("USD", "2025-06-10"): 0.85,
    ("GBP", "2025-01-10"): 1.20,
    ("GBP", "2025-03-10"): 1.25,
    ("GBP", "2025-06-10"): 1.15,
}


def _fx_on(currency, day):
    if currency == "EUR":
        return 1.0, False
    return RATES[(currency, day)], False


def _tx(i, day, ttype, qty, total, currency, asset_id=1, price=None):
    return {
        "id": i,
        "asset_id": asset_id,
        "transaction_date": day,
        "transaction_type": ttype,
        "quantity": qty,
        "price": price if price is not None else total / qty,
        "total_amount": total,
        "fees": 0.0,
        "currency": currency,
    }


def _asset_cur(cur):
    return lambda tx: cur


class TestToAssetCurrency:
    def test_eur_buys_on_usd_asset_convert_at_trade_date(self):
        txs = [
            _tx(1, "2025-01-10", "buy", 10, 900.0, "EUR"),
            _tx(2, "2025-03-10", "buy", 10, 950.0, "EUR"),
        ]
        pos, _ = compute_positions(to_asset_currency(txs, _asset_cur("USD"), _fx_on))
        # 900 EUR / 0.90 = 1000 USD; 950 / 0.95 = 1000 USD.
        assert pos[1]["cost"] == pytest.approx(2000.0)
        assert pos[1]["cost"] / pos[1]["quantity"] == pytest.approx(100.0)
        assert pos[1]["cost_approximate"] is False

    def test_eur_buys_on_gbp_asset(self):
        txs = [_tx(1, "2025-01-10", "buy", 4, 600.0, "EUR")]
        converted = to_asset_currency(txs, _asset_cur("GBP"), _fx_on)
        # 600 EUR × 1/1.20 = 500 GBP, price 150 EUR → 125 GBP.
        assert converted[0]["total_amount"] == pytest.approx(500.0)
        assert converted[0]["price"] == pytest.approx(125.0)
        assert converted[0]["currency"] == "GBP"
        assert converted[0]["original_currency"] == "EUR"
        assert converted[0]["fx_converted"] is True

    def test_mixed_currency_trades_on_one_asset(self):
        txs = [
            _tx(1, "2025-01-10", "buy", 10, 1000.0, "USD"),
            _tx(2, "2025-03-10", "buy", 10, 950.0, "EUR"),
        ]
        pos, _ = compute_positions(to_asset_currency(txs, _asset_cur("USD"), _fx_on))
        # USD row untouched (1000) + 950 EUR / 0.95 = 1000 USD.
        assert pos[1]["cost"] == pytest.approx(2000.0)
        assert pos[1]["quantity"] == 20

    def test_sell_books_realised_gain_in_asset_currency(self):
        txs = [
            _tx(1, "2025-01-10", "buy", 10, 900.0, "EUR"),
            # Sold 5 for 595 EUR at 0.85 → 700 USD; avg cost 100 USD/share.
            _tx(2, "2025-06-10", "sell", 5, 595.0, "EUR"),
        ]
        pos, realised = compute_positions(
            to_asset_currency(txs, _asset_cur("USD"), _fx_on)
        )
        assert realised == pytest.approx(700.0 - 500.0)
        assert pos[1]["quantity"] == 5
        assert pos[1]["cost"] == pytest.approx(500.0)

    def test_cross_currency_trade_uses_both_rates(self):
        # A USD trade on a GBP asset converts via EUR: × 0.90 / 1.20.
        txs = [_tx(1, "2025-01-10", "buy", 1, 120.0, "USD")]
        out = to_asset_currency(txs, _asset_cur("GBP"), _fx_on)
        assert out[0]["total_amount"] == pytest.approx(120.0 * 0.90 / 1.20)

    def test_gbx_trades_on_gbp_asset_divide_by_100_without_fx(self):
        def no_fx(currency, day):
            raise AssertionError("pence → pounds needs no FX lookup")

        txs = [_tx(1, "2025-01-10", "buy", 10, 15000.0, "GBX")]
        out = to_asset_currency(txs, _asset_cur("GBP"), no_fx)
        assert out[0]["total_amount"] == pytest.approx(150.0)
        assert out[0]["price"] == pytest.approx(15.0)

    def test_eur_trade_on_gbx_quoted_asset_is_in_pence(self):
        # An asset priced in pence: 120 EUR at 1.20 EUR/GBP = 100 GBP = 10000p.
        txs = [_tx(1, "2025-01-10", "buy", 1, 120.0, "EUR")]
        out = to_asset_currency(txs, _asset_cur("GBp"), _fx_on)
        assert out[0]["total_amount"] == pytest.approx(10000.0)

    def test_same_currency_rows_are_returned_untouched(self):
        def no_fx(currency, day):
            raise AssertionError("same-currency rows need no FX lookup")

        txs = [
            _tx(1, "2025-01-10", "buy", 10, 1000.0, "USD"),
            _tx(2, "2025-03-10", "sell", 5, 600.0, "USD"),
            _tx(3, "2025-03-10", "dividend", 1, 50.0, "EUR"),
        ]
        out = to_asset_currency(txs, _asset_cur("USD"), no_fx)
        assert all(a is b for a, b in zip(out, txs))
        assert compute_positions(out) == compute_positions(txs)

    def test_stale_rate_flags_cost_approximate(self):
        def stale_fx(currency, day):
            return 0.9, True

        txs = [_tx(1, "2025-01-10", "buy", 10, 900.0, "EUR")]
        pos, _ = compute_positions(to_asset_currency(txs, _asset_cur("USD"), stale_fx))
        assert pos[1]["cost_approximate"] is True

    def test_missing_rate_keeps_amount_and_flags(self):
        txs = [_tx(1, "2025-01-10", "buy", 10, 900.0, "EUR")]
        out = to_asset_currency(txs, _asset_cur("USD"), lambda c, d: (0.0, True))
        assert out[0]["total_amount"] == 900.0
        assert out[0]["fx_approximate"] is True

    def test_closing_the_position_clears_the_flag(self):
        def stale_fx(currency, day):
            return 0.9, True

        txs = [
            _tx(1, "2025-01-10", "buy", 10, 900.0, "EUR"),
            _tx(2, "2025-03-10", "sell", 10, 900.0, "USD"),
            _tx(3, "2025-06-10", "buy", 1, 100.0, "USD"),
        ]
        pos, _ = compute_positions(to_asset_currency(txs, _asset_cur("USD"), stale_fx))
        assert pos[1]["cost_approximate"] is False


@pytest.fixture
def db(tmp_path, monkeypatch):
    database = Database(str(tmp_path / "test.db"))

    def fake_fx_on(db_arg, cur, on_date):
        return RATES[(cur, on_date.isoformat())], False

    monkeypatch.setattr(market, "get_fx_eur_on", fake_fx_on)
    # Today's (valuation) rate, deliberately unlike any trade-date rate.
    monkeypatch.setattr(
        portfolios_router,
        "_get_fx_rate",
        lambda cur: {"EUR": 1.0, "USD": 0.80, "GBP": 1.10}[cur],
    )
    yield database


def _buy(db, pid, aid, day, qty, total, currency, ttype="buy"):
    db.create_transaction(
        portfolio_id=pid,
        asset_id=aid,
        transaction_type=ttype,
        quantity=qty,
        price=total / qty,
        total_amount=total,
        transaction_date=day,
        currency=currency,
    )


class TestHoldingsEndpoint:
    def test_eur_buys_on_gbp_asset_show_gbp_cost_and_true_pnl(self, db):
        pid = db.get_or_create_portfolio("Example Broker")
        aid = db.create_asset(
            symbol="EXMP.L", name="Example Corp", asset_type="etf", currency="GBP"
        )
        # 3 buys of 1 share, 120 / 125 / 115 EUR → 100 GBP each.
        _buy(db, pid, aid, "2025-01-10", 1, 120.0, "EUR")
        _buy(db, pid, aid, "2025-03-10", 1, 125.0, "EUR")
        _buy(db, pid, aid, "2025-06-10", 1, 115.0, "EUR")
        db.insert_price_record(symbol="EXMP.L", price=110.0, fetched_ts="2025-07-01")

        out = portfolios_router.get_holdings(portfolio_id=None, database=db)
        row = out["holdings"][0]
        assert row["currency"] == "GBP"
        assert row["avg_price"] == pytest.approx(100.0)
        assert row["cost_basis"] == pytest.approx(300.0)
        assert row["pnl_pct"] == pytest.approx(10.0)
        assert row["cost_approximate"] is False
        # EUR total = native cost × today's GBP rate.
        assert out["summary"]["total_cost"] == pytest.approx(330.0)
        assert out["summary"]["cost_approximate_count"] == 0

    def test_same_currency_asset_unchanged(self, db, monkeypatch):
        def no_fx(db_arg, cur, on_date):
            raise AssertionError("same-currency trades need no historical FX")

        monkeypatch.setattr(market, "get_fx_eur_on", no_fx)
        pid = db.get_or_create_portfolio("Example Broker")
        aid = db.create_asset(
            symbol="EXUS", name="Example Inc", asset_type="stock", currency="USD"
        )
        _buy(db, pid, aid, "2025-01-10", 10, 1000.0, "USD")
        _buy(db, pid, aid, "2025-03-10", 5, 600.0, "USD", ttype="sell")
        db.insert_price_record(symbol="EXUS", price=120.0, fetched_ts="2025-07-01")

        row = portfolios_router.get_holdings(portfolio_id=None, database=db)[
            "holdings"
        ][0]
        assert row["avg_price"] == pytest.approx(100.0)
        assert row["cost_basis"] == pytest.approx(500.0)
        assert row["pnl_pct"] == pytest.approx(20.0)

    def test_native_positions_matches_values_endpoint_eur_cost(self, db):
        pid = db.get_or_create_portfolio("Example Broker")
        aid = db.create_asset(
            symbol="EXUS", name="Example Inc", asset_type="stock", currency="USD"
        )
        _buy(db, pid, aid, "2025-01-10", 10, 900.0, "EUR")
        pos, _ = native_positions(db, db.get_all_transactions())
        assert pos[aid]["cost"] == pytest.approx(1000.0)
        # Each native row, converted back at its own date, is the EUR paid.
        rows = native_transactions(db, db.get_all_transactions())
        assert rows[0]["total_amount"] * 0.90 == pytest.approx(900.0)


class TestTaxFifoInAssetCurrency:
    def test_eur_lots_on_usd_asset_give_eur_paid_and_received(self, db):
        pid = db.get_or_create_portfolio("Example Broker")
        aid = db.create_asset(
            symbol="EXUS", name="Example Inc", asset_type="stock", currency="USD"
        )
        _buy(db, pid, aid, "2025-01-10", 10, 900.0, "EUR")
        _buy(db, pid, aid, "2025-06-10", 4, 340.0, "EUR", ttype="sell")

        report = TaxCalculator(db).calculate_tax_report(
            user_id=1, start_date=_date(2025, 1, 1), end_date=_date(2025, 12, 31)
        )
        lot = report["EXUS"][0]
        # Native (USD): proceeds 340/0.85 = 400, cost 4 × 100 = 400.
        assert float(lot.sell_amount) == pytest.approx(400.0)
        assert float(lot.purchase_amount) == pytest.approx(400.0)
        # IRPF EUR: back at each leg's own date = 340 received, 360 paid.
        assert float(lot.sell_amount) * 0.85 == pytest.approx(340.0)
        assert float(lot.purchase_amount) * 0.90 == pytest.approx(360.0)
