"""Tests for the analytics router and service."""

import pytest
from datetime import date
from datetime import date as _date
from decimal import Decimal
from types import SimpleNamespace
from httpx import AsyncClient
from fastapi import status

from portf_manager.services.analytics_service import (
    current_year_savings_base,
    irpf_savings_tax,
    dividend_income,
    money_weighted_irr,
)
from portf_server.routers import analytics as analytics_router


class TestAnalyticsService:
    def test_irpf_brackets(self):
        assert irpf_savings_tax(0) == 0
        assert irpf_savings_tax(6000) == round(6000 * 0.19, 2)
        # 10k = 6000*.19 + 4000*.21
        assert irpf_savings_tax(10000) == round(6000 * 0.19 + 4000 * 0.21, 2)
        assert irpf_savings_tax(-500) == 0

    def test_dividend_income_aggregation(self):
        txns = [
            {
                "transaction_type": "dividend",
                "transaction_date": "2025-03-01",
                "total_amount": 10,
                "symbol": "AAA",
            },
            {
                "transaction_type": "dividend",
                "transaction_date": "2025-06-01",
                "total_amount": 15,
                "symbol": "AAA",
            },
            {
                "transaction_type": "buy",
                "transaction_date": "2025-01-01",
                "total_amount": 1000,
                "symbol": "BBB",
            },
        ]
        result = dividend_income(txns, lambda cur, d: 1.0)
        assert result["total"] == 25
        assert result["by_year"]["2025"] == 25
        assert result["by_symbol"]["AAA"] == 25

    def test_irr_basic(self):
        # Invest 1000 one year ago, now worth 1100 → ~10% IRR
        flows = [
            (date(date.today().year - 1, date.today().month, date.today().day), -1000.0)
        ]
        irr = money_weighted_irr(flows, 1100.0)
        assert irr is not None
        assert 8 < irr < 12


class TestAnalyticsRouter:
    @pytest.mark.asyncio
    async def test_dividends_endpoint(
        self, async_test_client: AsyncClient, auth_headers
    ):
        resp = await async_test_client.get(
            "/api/v1/analytics/dividends", headers=auth_headers
        )
        assert resp.status_code == status.HTTP_200_OK
        d = resp.json()
        assert "total" in d and "by_year" in d and "yield_on_cost" in d

    @pytest.mark.asyncio
    async def test_tax_estimate_endpoint(
        self, async_test_client: AsyncClient, auth_headers
    ):
        resp = await async_test_client.get(
            "/api/v1/analytics/tax-estimate", headers=auth_headers
        )
        assert resp.status_code == status.HTTP_200_OK
        d = resp.json()
        assert "estimated_tax_eur" in d and "harvest_candidates" in d

    @pytest.mark.asyncio
    async def test_networth_history_endpoint(
        self, async_test_client: AsyncClient, auth_headers
    ):
        resp = await async_test_client.get(
            "/api/v1/analytics/networth-history", headers=auth_headers
        )
        assert resp.status_code == status.HTTP_200_OK
        assert "snapshots" in resp.json()

    @pytest.mark.asyncio
    async def test_snapshot_endpoint(
        self, async_test_client: AsyncClient, auth_headers
    ):
        resp = await async_test_client.post(
            "/api/v1/analytics/snapshot", headers=auth_headers
        )
        assert resp.status_code == status.HTTP_200_OK
        assert "total_value_eur" in resp.json()

    @pytest.mark.asyncio
    async def test_lifetime_fields_in_perf_response(
        self, async_test_client: AsyncClient, auth_headers
    ):
        resp = await async_test_client.get(
            "/api/v1/analytics/performance", headers=auth_headers
        )
        assert resp.status_code == status.HTTP_200_OK
        d = resp.json()
        # Empty DB → no cash flows → None values are expected
        assert d["inception_date"] is None
        assert d["annualised_twr_pct"] is None
        assert d["total_return_pct"] is None
        assert d["benchmark"] == "VWCE.DE"
        assert "cagr_pct" not in d and "annualized_gain_eur" not in d

    @pytest.mark.asyncio
    async def test_risk_has_sortino_calmar_fields(
        self, async_test_client: AsyncClient, auth_headers
    ):
        resp = await async_test_client.get(
            "/api/v1/analytics/risk", headers=auth_headers
        )
        assert resp.status_code == status.HTTP_200_OK
        d = resp.json()
        assert "sortino_ratio" in d
        assert "calmar_ratio" in d
        # Empty DB → insufficient snapshots → null
        assert d["sortino_ratio"] is None
        assert d["calmar_ratio"] is None

    @pytest.mark.asyncio
    async def test_risk_has_beta_alpha_fields(
        self, async_test_client: AsyncClient, auth_headers
    ):
        resp = await async_test_client.get(
            "/api/v1/analytics/risk?benchmark=%5EGSPC", headers=auth_headers
        )
        assert resp.status_code == status.HTTP_200_OK
        d = resp.json()
        assert "beta" in d
        assert "alpha_pct" in d
        assert d["beta"] is None
        assert d["alpha_pct"] is None


class TestPeriodReturn:
    def test_period_start_date(self):
        from datetime import date
        from portf_manager.services.analytics_service import period_start_date

        ref = date(2026, 6, 15)
        assert period_start_date("ytd", ref) == date(2026, 1, 1)
        assert period_start_date("1y", ref) == date(2025, 6, 15)
        assert period_start_date("all", ref) is None

    def test_period_return(self, monkeypatch):
        from datetime import date

        from portf_manager.services import analytics_service
        from portf_manager.services.analytics_service import period_return

        class FixedDate(date):
            @classmethod
            def today(cls):
                return date(2026, 6, 1)

        # The snapshots are from 2026, so "ytd" must mean 2026 in any year.
        monkeypatch.setattr(analytics_service, "date", FixedDate)
        snaps = [
            {"snapshot_date": "2026-01-01", "total_value_eur": 100000},
            {"snapshot_date": "2026-06-01", "total_value_eur": 130000},
        ]
        assert period_return(snaps, 130000, "ytd") == 30.0
        assert period_return(snaps, 130000, "all") == 30.0
        # No snapshot inside a 1-day window far in the future → None
        assert period_return([], 130000, "ytd") is None

    def test_period_return_sell_is_not_a_loss(self):
        from portf_manager.services.analytics_service import period_return

        # Half sold at market on day 2 (basis 400, proceeds 500), rest +10%.
        snaps = [
            {
                "snapshot_date": "2026-01-01",
                "total_value_eur": 1000,
                "total_cost_eur": 800,
            },
            {
                "snapshot_date": "2026-01-02",
                "total_value_eur": 500,
                "total_cost_eur": 400,
            },
            {
                "snapshot_date": "2026-01-03",
                "total_value_eur": 550,
                "total_cost_eur": 400,
            },
        ]
        realised = {"2026-01-02": 100.0}
        assert period_return(snaps, 550, "all", realised=realised) == 10.0
        # Without the realised gain the sale's profit reads as a loss.
        assert period_return(snaps, 550, "all") < 0


class TestPublicView:
    @pytest.mark.asyncio
    async def test_public_disabled_by_default(self, async_test_client):
        # No PORTF_PUBLIC_VIEW env in tests → 404
        import os

        os.environ.pop("PORTF_PUBLIC_VIEW", None)
        resp = await async_test_client.get("/api/v1/public/summary")
        assert resp.status_code == 404

    @pytest.mark.asyncio
    async def test_public_enabled_no_amounts(self, async_test_client, monkeypatch):
        monkeypatch.setenv("PORTF_PUBLIC_VIEW", "true")
        resp = await async_test_client.get("/api/v1/public/summary")
        assert resp.status_code == 200
        d = resp.json()
        assert "allocation_by_type_pct" in d
        assert "total_return_pct" in d
        # Must NOT expose any absolute monetary fields
        keys = " ".join(d.keys()).lower()
        assert "eur" not in keys and "value" not in keys and "cost" not in keys


class TestNewMetrics:
    def test_sortino_ratio_basic(self):
        from portf_manager.services.analytics_service import sortino_ratio

        # Mix of positive and negative daily returns
        rets = [0.01, -0.02, 0.015, -0.005, 0.008, -0.003, 0.012, -0.007, 0.01, -0.001]
        result = sortino_ratio(rets)
        assert result is not None
        assert isinstance(result, float)

    def test_sortino_uses_downside_deviation_over_all_periods(self):
        from portf_manager.services.analytics_service import sortino_ratio

        # Sortino & Price (1994): RMS of the shortfalls over ALL periods.
        rets = [0.02, -0.01, 0.03, -0.03]
        dd = (((0.01**2) + (0.03**2)) / 4) ** 0.5
        expected = (sum(rets) / 4 * 12) / (dd * 12**0.5)
        assert sortino_ratio(rets, periods_per_year=12) == round(expected, 2)

    def test_sortino_subtracts_risk_free(self):
        from portf_manager.services.analytics_service import sortino_ratio

        rets = [0.02, -0.01, 0.03, -0.03]
        assert sortino_ratio(rets, 12, risk_free=0.12) < sortino_ratio(rets, 12)

    def test_sortino_ratio_none_when_no_downside(self):
        from portf_manager.services.analytics_service import sortino_ratio

        # All positive → fewer than 2 downside observations
        assert sortino_ratio([0.01, 0.02, 0.005]) is None
        # Only 1 negative → stdev undefined
        assert sortino_ratio([0.01, -0.01, 0.02, 0.005]) is None
        assert sortino_ratio([]) is None

    def test_calmar_ratio_basic(self):
        from portf_manager.services.analytics_service import calmar_ratio

        # cagr=10%, drawdown=-15% → calmar = 10/15 ≈ 0.67
        result = calmar_ratio(10.0, -15.0)
        assert result is not None
        assert abs(result - 0.67) < 0.01

    def test_calmar_ratio_none_cases(self):
        from portf_manager.services.analytics_service import calmar_ratio

        assert calmar_ratio(None, -15.0) is None
        assert calmar_ratio(10.0, None) is None
        assert calmar_ratio(10.0, 0.0) is None  # no drawdown recorded
        assert calmar_ratio(10.0, 2.0) is None  # positive drawdown (impossible, guard)

    def test_compute_beta_alpha(self):
        from portf_manager.services.analytics_service import compute_beta_alpha

        # Portfolio returns ≈ 1.2× benchmark → beta ≈ 1.2
        bench = [
            0.01,
            -0.02,
            0.015,
            -0.005,
            0.008,
            -0.003,
            0.012,
            -0.007,
            0.01,
            -0.001,
            0.005,
            -0.008,
            0.02,
            -0.01,
            0.003,
        ]
        port = [r * 1.2 for r in bench]
        beta, alpha = compute_beta_alpha(port, bench, 0.10, 0.08)
        assert beta is not None
        assert abs(beta - 1.2) < 0.05
        # alpha = (0.10 - 1.2 * 0.08) * 100 = 0.4%
        assert alpha is not None
        assert abs(alpha - 0.4) < 0.2
        # Jensen's alpha with rf=2%: (0.10-0.02) - 1.2*(0.08-0.02) = 0.8%
        _, alpha_rf = compute_beta_alpha(port, bench, 0.10, 0.08, risk_free=0.02)
        assert alpha_rf == pytest.approx(0.8, abs=0.01)

    def test_compute_beta_alpha_none_cases(self):
        from portf_manager.services.analytics_service import compute_beta_alpha

        assert compute_beta_alpha([], [], None, None) == (None, None)
        short = [0.01] * 5
        assert compute_beta_alpha(short, short, None, None) == (None, None)
        # alpha None when cagrs not available
        bench = [0.01] * 15
        beta, alpha = compute_beta_alpha(bench, bench, None, None)
        assert beta is not None
        assert alpha is None

    def test_period_start_date_3y_5y(self):
        from datetime import date
        from portf_manager.services.analytics_service import period_start_date

        ref = date(2026, 6, 19)
        assert period_start_date("3y", ref) == date(2023, 6, 19)
        assert period_start_date("5y", ref) == date(2021, 6, 19)

    def test_period_start_date_5y_day_capped(self):
        from datetime import date
        from portf_manager.services.analytics_service import period_start_date

        # Jan 31 → day capped at 28 for Feb compatibility
        ref = date(2026, 1, 31)
        assert period_start_date("5y", ref) == date(2021, 1, 28)


def test_dividend_ttm_enrichment_basic():
    """dividend_ttm_enrichment computes ttm_by_symbol and yield_on_cost."""
    import pytest
    from datetime import date
    from portf_manager.services.analytics_service import dividend_ttm_enrichment

    today = date.today()
    txns = [
        {
            "transaction_type": "dividend",
            "transaction_date": today.isoformat(),
            "total_amount": 100.0,
            "symbol": "AAPL",
        }
    ]
    cost_by_symbol = {"AAPL": 1000.0}
    result = dividend_ttm_enrichment(txns, cost_by_symbol, lambda cur, d: 1.0)
    assert result["ttm"] == pytest.approx(100.0)
    assert result["ttm_by_symbol"]["AAPL"] == pytest.approx(100.0)
    assert result["projected_annual"] == pytest.approx(100.0)
    assert result["yield_on_cost"]["AAPL"] == pytest.approx(10.0)


def test_dividend_ttm_enrichment_excludes_old():
    """Dividends older than 12 months are excluded from TTM."""
    import pytest
    from portf_manager.services.analytics_service import dividend_ttm_enrichment

    txns = [
        {
            "transaction_type": "dividend",
            "transaction_date": "2020-01-01",
            "total_amount": 999.0,
            "symbol": "OLD",
        }
    ]
    result = dividend_ttm_enrichment(txns, {}, lambda cur, d: 1.0)
    assert result["ttm"] == pytest.approx(0.0)
    assert result["ttm_by_symbol"] == {}


class TestTaxRatesAndReport:
    def test_tax_rates_module(self):
        from portf_manager.services.tax_rates import progressive_tax

        assert progressive_tax(0) == 0
        assert progressive_tax(10000) == round(6000 * 0.19 + 4000 * 0.21, 2)
        # Unknown jurisdiction falls back to default (ES)
        assert progressive_tax(10000, "ZZ") == progressive_tax(10000, "ES")

    @pytest.mark.asyncio
    async def test_tax_report_shape(self, async_test_client, auth_headers):
        resp = await async_test_client.get(
            "/api/v1/analytics/tax-report?year=2026", headers=auth_headers
        )
        assert resp.status_code == 200
        d = resp.json()
        assert "realised_lots" in d
        assert "dividend_withholding_eur" in d
        assert "realised_gain_total" in d

    @pytest.mark.asyncio
    async def test_tax_report_pdf_endpoint(self, async_test_client, auth_headers):
        resp = await async_test_client.get(
            "/api/v1/analytics/tax-report/pdf?year=2026", headers=auth_headers
        )
        assert resp.status_code == 200
        assert resp.headers["content-type"] == "application/pdf"
        assert resp.content.startswith(b"%PDF")
        assert "irpf_tax_report_2026.pdf" in resp.headers["content-disposition"]


class TestHistoricalFxHelpers:
    @pytest.fixture(autouse=True)
    def _clear_fx_memo(self):
        """Keep the module-level FX memo isolated across tests in this class."""
        analytics_router._FX_HIST_MEMO.clear()
        yield
        analytics_router._FX_HIST_MEMO.clear()

    def _patch_rates(self, monkeypatch, table):
        """Route _fx_on through a {(cur, 'YYYY-MM-DD'): rate} lookup table."""

        def fake(db, cur, on_date):
            key = (cur.upper(), str(on_date)[:10])
            return table.get(key, 1.0)

        monkeypatch.setattr(analytics_router, "_fx_on", fake)

    def test_savings_income_eur_converts_per_transaction(self, monkeypatch):
        self._patch_rates(
            monkeypatch,
            {("USD", "2025-03-01"): 0.9, ("USD", "2025-05-01"): 0.8},
        )
        txns = [
            {
                "transaction_type": "dividend",
                "transaction_date": "2025-03-01",
                "total_amount": 100,
                "currency": "USD",
            },
            {
                "transaction_type": "dividend",
                "transaction_date": "2025-04-01",
                "total_amount": 50,
                "currency": "EUR",
            },
            {
                "transaction_type": "interest",
                "transaction_date": "2025-05-01",
                "total_amount": 20,
                "currency": "USD",
            },
            # Wrong year — must be ignored.
            {
                "transaction_type": "dividend",
                "transaction_date": "2024-03-01",
                "total_amount": 999,
                "currency": "USD",
            },
            # Not income — must be ignored.
            {
                "transaction_type": "buy",
                "transaction_date": "2025-03-01",
                "total_amount": 999,
                "currency": "USD",
            },
        ]
        div, interest = analytics_router._savings_income_eur(None, txns, 2025)
        assert div == pytest.approx(100 * 0.9 + 50)
        assert interest == pytest.approx(20 * 0.8)

    def test_withholding_includes_interest_transactions(self, monkeypatch):
        """Withholding at source on interest (e.g. Mintos) counts too."""
        self._patch_rates(monkeypatch, {("USD", "2025-03-01"): 0.9})
        txns = [
            {
                "transaction_type": "dividend",
                "transaction_date": "2025-03-01",
                "total_amount": 100,
                "tax": 15,
                "currency": "USD",
            },
            {
                "transaction_type": "interest",
                "transaction_date": "2025-05-01",
                "total_amount": 20,
                "tax": 4.18,
                "currency": "EUR",
            },
            # Wrong year — must be ignored.
            {
                "transaction_type": "interest",
                "transaction_date": "2024-05-01",
                "total_amount": 20,
                "tax": 2.89,
                "currency": "EUR",
            },
        ]
        div_gross, div_wh, int_wh = analytics_router._year_withholding_eur(
            None, txns, _date(2025, 1, 1), _date(2025, 12, 31)
        )
        assert div_gross == pytest.approx(100 * 0.9)
        assert div_wh == pytest.approx(15 * 0.9)
        assert int_wh == pytest.approx(4.18)

    def test_lot_eur_amounts_uses_both_dates(self, monkeypatch):
        self._patch_rates(
            monkeypatch,
            {("USD", "2024-01-10"): 0.9, ("USD", "2024-06-01"): 0.8},
        )
        lot = SimpleNamespace(
            sell_date=_date(2024, 6, 1),
            purchase_date=_date(2024, 1, 10),
            sell_amount=Decimal("750"),
            purchase_amount=Decimal("500"),
        )
        proceeds_eur, cost_eur = analytics_router._lot_eur_amounts(None, "USD", lot)
        assert proceeds_eur == pytest.approx(750 * 0.8)
        assert cost_eur == pytest.approx(500 * 0.9)

    def test_fx_on_eur_is_one_without_any_lookup(self):
        # db=None would crash any real lookup — EUR must short-circuit first.
        assert analytics_router._fx_on(None, "EUR", "2024-06-01") == 1.0

    def test_fx_on_parses_string_dates(self, monkeypatch):
        seen = {}

        def fake_market_fx(db, cur, on_date):
            seen["on_date"] = on_date
            return 0.77, False

        monkeypatch.setattr(analytics_router.market, "get_fx_eur_on", fake_market_fx)
        assert analytics_router._fx_on(None, "usd", "2024-06-01 15:30:00") == 0.77
        assert seen["on_date"] == _date(2024, 6, 1)

    def test_fx_on_bad_date_falls_back_to_current(self, monkeypatch):
        monkeypatch.setattr(analytics_router, "_fx", lambda cur: 0.5)
        assert analytics_router._fx_on(None, "USD", "not-a-date") == 0.5

    def test_fx_on_memoizes_non_stale_rate_and_skips_second_lookup(self, monkeypatch):
        # First call: a non-stale rate is returned and must be memoised.
        monkeypatch.setattr(
            analytics_router.market, "get_fx_eur_on", lambda db, cur, d: (0.7, False)
        )
        assert analytics_router._fx_on(None, "USD", "2024-06-01") == 0.7
        assert analytics_router._FX_HIST_MEMO[("USD", "2024-06-01")] == 0.7

        # Second call for the same (currency, date): if the memo hit didn't
        # skip the live lookup, this would blow up instead of returning 0.7.
        def _boom(db, cur, d):
            raise AssertionError(
                "market.get_fx_eur_on should not be called on a memo hit"
            )

        monkeypatch.setattr(analytics_router.market, "get_fx_eur_on", _boom)
        assert analytics_router._fx_on(None, "USD", "2024-06-01") == 0.7

    def test_fx_on_does_not_memoize_stale_rate(self, monkeypatch):
        monkeypatch.setattr(
            analytics_router.market, "get_fx_eur_on", lambda db, cur, d: (0.6, True)
        )
        assert analytics_router._fx_on(None, "USD", "2024-07-15") == 0.6
        assert ("USD", "2024-07-15") not in analytics_router._FX_HIST_MEMO


class TestTaxEstimateFx:
    @pytest.mark.asyncio
    async def test_usd_dividend_converted_at_transaction_date_fx(
        self, async_test_client, auth_headers, monkeypatch
    ):
        # Any USD lookup resolves at 0.5 so conversion is unmistakable.
        monkeypatch.setattr(
            analytics_router,
            "_fx_on",
            lambda db, cur, d: 0.5 if cur.upper() == "USD" else 1.0,
        )
        p = await async_test_client.post(
            "/api/v1/portfolios",
            json={"name": "FX Div Broker", "base_currency": "EUR"},
            headers=auth_headers,
        )
        portfolio_id = p.json()["id"]
        a = await async_test_client.post(
            "/api/v1/assets",
            json={
                "symbol": "FXDIV",
                "name": "Example Corp",
                "asset_type": "stock",
                "currency": "USD",
            },
            headers=auth_headers,
        )
        asset_id = a.json()["id"]
        year = _date.today().year
        r = await async_test_client.post(
            "/api/v1/transactions",
            json={
                "asset_id": asset_id,
                "transaction_type": "dividend",
                "quantity": 1,
                "price": 100.0,
                "total_amount": 100.0,
                "transaction_date": f"{year}-02-15",
                "portfolio_id": portfolio_id,
                "currency": "USD",
                "user_id": 1,
            },
            headers=auth_headers,
        )
        assert r.status_code == 200

        resp = await async_test_client.get(
            f"/api/v1/analytics/tax-estimate?year={year}", headers=auth_headers
        )
        assert resp.status_code == 200
        # $100 at 0.5 → €50, not €100 (the old raw-sum bug).
        assert resp.json()["dividend_income_eur"] == pytest.approx(50.0)

    @pytest.mark.asyncio
    async def test_extracted_helper_matches_endpoint_savings_base(
        self, async_test_client, auth_headers, monkeypatch, test_database
    ):
        """Regression guard for the current_year_savings_base extraction.

        Same fixture as test_usd_dividend_converted_at_transaction_date_fx
        (one USD dividend, FX pinned at 0.5): the endpoint's savings_base_eur
        and a direct call to the extracted helper must agree, for the
        extraction to be a true no-behavior-change refactor.
        """
        monkeypatch.setattr(
            analytics_router,
            "_fx_on",
            lambda db, cur, d: 0.5 if cur.upper() == "USD" else 1.0,
        )
        p = await async_test_client.post(
            "/api/v1/portfolios",
            json={"name": "FX Div Broker 2", "base_currency": "EUR"},
            headers=auth_headers,
        )
        portfolio_id = p.json()["id"]
        a = await async_test_client.post(
            "/api/v1/assets",
            json={
                "symbol": "FXDIV2",
                "name": "Example Corp Two",
                "asset_type": "stock",
                "currency": "USD",
            },
            headers=auth_headers,
        )
        asset_id = a.json()["id"]
        year = _date.today().year
        r = await async_test_client.post(
            "/api/v1/transactions",
            json={
                "asset_id": asset_id,
                "transaction_type": "dividend",
                "quantity": 1,
                "price": 100.0,
                "total_amount": 100.0,
                "transaction_date": f"{year}-02-15",
                "portfolio_id": portfolio_id,
                "currency": "USD",
                "user_id": 1,
            },
            headers=auth_headers,
        )
        assert r.status_code == 200

        resp = await async_test_client.get(
            f"/api/v1/analytics/tax-estimate?year={year}", headers=auth_headers
        )
        assert resp.status_code == 200
        endpoint_savings_base = resp.json()["savings_base_eur"]

        helper_savings_base = current_year_savings_base(test_database, year=year)

        assert round(helper_savings_base, 2) == pytest.approx(endpoint_savings_base)
        # And pinned to the known fixture value, not just self-consistent.
        assert endpoint_savings_base == pytest.approx(50.0)

    @pytest.mark.asyncio
    async def test_savings_base_equals_sum_of_its_reported_components(
        self, async_test_client, auth_headers, monkeypatch
    ):
        """The parts and the total come from one pass, so they must add up.

        ``realised_gain_eur``/``dividend_income_eur``/``interest_income_eur``
        and ``savings_base_eur`` used to be two separate runs of the same
        FIFO/income logic (the inline block plus a second call into
        ``current_year_savings_base``), which could silently drift apart.
        They are now one ``current_year_savings_components`` call; this is
        the invariant that keeps it that way.
        """
        monkeypatch.setattr(
            analytics_router,
            "_fx_on",
            lambda db, cur, d: 0.5 if cur.upper() == "USD" else 1.0,
        )
        p = await async_test_client.post(
            "/api/v1/portfolios",
            json={"name": "Savings Base Broker", "base_currency": "EUR"},
            headers=auth_headers,
        )
        portfolio_id = p.json()["id"]
        a = await async_test_client.post(
            "/api/v1/assets",
            json={
                "symbol": "SBCOMP",
                "name": "Example Components Corp",
                "asset_type": "stock",
                "currency": "USD",
            },
            headers=auth_headers,
        )
        asset_id = a.json()["id"]
        year = _date.today().year
        # One dividend and one interest row, so at least two legs are nonzero.
        for tx_type, amount in (("dividend", 100.0), ("interest", 40.0)):
            r = await async_test_client.post(
                "/api/v1/transactions",
                json={
                    "asset_id": asset_id,
                    "transaction_type": tx_type,
                    "quantity": 1,
                    "price": amount,
                    "total_amount": amount,
                    "transaction_date": f"{year}-03-10",
                    "portfolio_id": portfolio_id,
                    "currency": "USD",
                    "user_id": 1,
                },
                headers=auth_headers,
            )
            assert r.status_code == 200

        resp = await async_test_client.get(
            f"/api/v1/analytics/tax-estimate?year={year}", headers=auth_headers
        )
        assert resp.status_code == 200
        d = resp.json()

        assert d["dividend_income_eur"] == pytest.approx(50.0)
        assert d["interest_income_eur"] == pytest.approx(20.0)
        assert d["savings_base_eur"] == pytest.approx(
            d["realised_gain_eur"]
            + d["dividend_income_eur"]
            + d["interest_income_eur"],
            # Each field is independently rounded to 2dp in the response, so
            # allow for that (never for a genuinely different computation).
            abs=0.02,
        )
