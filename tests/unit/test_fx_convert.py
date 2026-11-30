"""services.fx_convert: one helper converts transaction amounts to EUR.

Invented data only: "Example Corp" pays in USD, and USD is worth 0.5 EUR.
"""

from __future__ import annotations

import json
from datetime import date
from decimal import Decimal

from portf_manager.models import Portfolio, Transaction, TransactionType
from portf_manager.services import fx_convert
from portf_manager.services.analytics_service import (
    dividend_income,
    dividend_ttm_enrichment,
)
from portf_manager.services.fx_convert import amount_eur


def _usd_half(cur, d):
    assert cur == "USD", f"unexpected lookup for {cur}"
    return 0.5


class TestAmountEur:
    def test_eur_row_is_returned_without_a_lookup(self):
        def boom(cur, d):
            raise AssertionError("EUR must not look up a rate")

        assert amount_eur({"total_amount": 12.34, "currency": "EUR"}, boom) == 12.34
        assert amount_eur({"total_amount": 7, "currency": None}, boom) == 7.0

    def test_foreign_row_converts_at_its_own_date(self):
        seen = []

        def fx(cur, d):
            seen.append((cur, d))
            return 0.5

        tx = {
            "total_amount": 200,
            "currency": "usd",
            "transaction_date": "2025-03-04",
        }
        assert amount_eur(tx, fx) == 100.0
        assert seen == [("USD", "2025-03-04")]

    def test_other_fields_and_objects(self):
        tx = Transaction(
            id=1,
            asset_id=1,
            transaction_type=TransactionType.BUY,
            quantity=Decimal("1"),
            price=Decimal("100"),
            total_amount=Decimal("100"),
            currency="USD",
            fees=Decimal("4"),
        )
        assert amount_eur(tx, _usd_half) == 50.0
        assert amount_eur(tx, _usd_half, "fees") == 2.0


class TestFxOn:
    def setup_method(self):
        fx_convert.FX_HIST_MEMO.clear()

    def teardown_method(self):
        fx_convert.FX_HIST_MEMO.clear()

    def test_history_is_memoised_and_today_uses_the_current_rate(self, monkeypatch):
        calls = []

        def fake_on(db, cur, d):
            calls.append(d)
            return 0.5, False

        monkeypatch.setattr(fx_convert.market, "get_fx_eur_on", fake_on)
        assert fx_convert.fx_on(None, "USD", "2024-06-03") == 0.5
        assert fx_convert.fx_on(None, "USD", "2024-06-03 10:00:00") == 0.5
        assert calls == [date(2024, 6, 3)]
        assert fx_convert.fx_on(None, "USD", date.today(), lambda c: 0.25) == 0.25
        assert fx_convert.fx_on(None, "EUR", "2024-06-03") == 1.0

    def test_stale_rate_is_not_memoised(self, monkeypatch):
        monkeypatch.setattr(
            fx_convert.market, "get_fx_eur_on", lambda db, c, d: (0.4, True)
        )
        assert fx_convert.fx_on(None, "USD", "2024-06-03") == 0.4
        assert ("USD", "2024-06-03") not in fx_convert.FX_HIST_MEMO


class TestDividendIncomeConverts:
    TXNS = [
        {
            "transaction_type": "dividend",
            "transaction_date": "2025-05-01",
            "total_amount": 100,
            "currency": "USD",
            "symbol": "EXMP",
        },
        {
            "transaction_type": "dividend",
            "transaction_date": "2025-05-02",
            "total_amount": 10,
            "currency": "EUR",
            "symbol": "EXEU",
        },
    ]

    def test_mixed_currencies_add_up_in_eur(self):
        out = dividend_income(self.TXNS, _usd_half)
        assert out["total"] == 60.0
        assert out["by_symbol"] == {"EXMP": 50.0, "EXEU": 10.0}
        assert out["by_month"]["2025-05"] == 60.0

    def test_ttm_converts_too(self):
        recent = [
            {**t, "transaction_date": date.today().isoformat()} for t in self.TXNS
        ]
        out = dividend_ttm_enrichment(recent, {"EXMP": 1000.0}, lambda c, d: 0.5)
        assert out["ttm_by_symbol"]["EXMP"] == 50.0
        assert out["yield_on_cost"]["EXMP"] == 5.0


class TestLegacyCashFlows:
    def test_cash_flows_are_in_eur(self):
        rows = [
            Transaction(
                id=1,
                asset_id=1,
                transaction_type=TransactionType.BUY,
                quantity=Decimal("2"),
                price=Decimal("100"),
                total_amount=Decimal("200"),
                currency="USD",
                transaction_date=date(2025, 1, 2),
            ),
            Transaction(
                id=2,
                asset_id=2,
                transaction_type=TransactionType.DIVIDEND,
                quantity=Decimal("1"),
                price=Decimal("10"),
                total_amount=Decimal("10"),
                currency="EUR",
                transaction_date=date(2025, 2, 2),
            ),
        ]
        p = Portfolio(id=1, name="Example")
        p.get_all_transactions = lambda: rows
        flows = p.calculate_cash_flows(fx_on=_usd_half)
        assert flows["buys"] == Decimal("100.0")
        assert flows["dividends"] == Decimal("10")
        assert flows["total_outflows"] == Decimal("100.0")
        assert flows["total_inflows"] == Decimal("10")
        assert flows["net_cash_flow"] == Decimal("-90.0")


def test_tax_estimate_chat_tool_converts_income(test_database, monkeypatch):
    """The chat tool's dividend and interest income are EUR, not raw USD."""
    from portf_server import chat_tools

    db = test_database
    pid = db.get_or_create_portfolio("Example Broker", base_currency="EUR")
    aid = db.create_asset(
        symbol="EXMP", name="Example Corp", asset_type="stock", currency="USD"
    )
    yr = date.today().year
    for tx_type in ("dividend", "interest"):
        db.create_transaction(
            asset_id=aid,
            portfolio_id=pid,
            transaction_type=tx_type,
            quantity=1,
            price=100,
            total_amount=100,
            currency="USD",
            transaction_date=date(yr, 1, 15),
        )
    monkeypatch.setattr(fx_convert, "fx_on", lambda db, c, d, cr=None: 0.5)

    out = json.loads(chat_tools._get_tax_estimate(db, yr))
    assert out["dividend_income_eur"] == 50.0
    assert out["interest_income_eur"] == 50.0
