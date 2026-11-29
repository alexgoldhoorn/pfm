"""FX staleness: a failed, slow or wild live FX fetch never silently changes
valuations, and every EUR figure in one response uses one rate per currency.

Regression for 2026-11-29: right after a worker reload, the router's L1 FX
cache served hard-coded seed rates as fresh for 30 minutes, so the first
/analytics/performance after the reload valued USD holdings at a months-old
rate. All yfinance access is mocked at ``market._fetch_fx_live`` (or
``market.yf.Ticker``); no test reaches the network.
"""

import time
from datetime import date

import pytest

from portf_manager import market
from portf_manager.database import Database
from portf_server import fx_context
from portf_server.routers import portfolios as portfolios_router


@pytest.fixture
def db(tmp_path):
    return Database(str(tmp_path / "fx.db"))


@pytest.fixture
def cold_router(db, monkeypatch):
    """The router's FX layer as after a worker start: empty L1, shared DB."""
    portfolios_router._FX_L1.clear()
    monkeypatch.setattr(portfolios_router, "_SHARED_DB", db)
    yield
    portfolios_router._FX_L1.clear()


def _store_rate(db, cur: str, rate: float, age_s: float) -> None:
    """Put a last good live rate *age_s* seconds old in the kv_cache."""
    db.cache_set(
        f"mkt:fx:{cur}",
        {"rate": rate, "fetched_at": time.time() - age_s},
        3600 * 24 * 400,
    )


def _live(monkeypatch, value=None, exc=None, delay=0.0):
    """Mock the live fetch; returns the list of currencies it was called for."""
    calls = []

    def fake(cur):
        calls.append(cur)
        if delay:
            time.sleep(delay)
        if exc is not None:
            raise exc
        return value

    monkeypatch.setattr(market, "_fetch_fx_live", fake)
    return calls


class TestGetFxEurInfo:
    def test_fresh_cache_needs_no_fetch(self, db, monkeypatch):
        _store_rate(db, "USD", 0.91, age_s=60)
        calls = _live(monkeypatch, exc=AssertionError("must not fetch"))
        info = market.get_fx_eur_info(db, "USD", max_age=1800)
        assert (info["rate"], info["stale"], info["source"]) == (0.91, False, "cache")
        assert info["as_of"] is not None
        assert calls == []

    def test_live_fetch_is_stored(self, db, monkeypatch):
        _store_rate(db, "USD", 0.91, age_s=7200)
        _live(monkeypatch, value=0.92)
        info = market.get_fx_eur_info(db, "USD", max_age=1800)
        assert (info["rate"], info["stale"], info["source"]) == (0.92, False, "live")
        assert db.cache_get("mkt:fx:USD")["rate"] == 0.92

    def test_failure_serves_last_good_flagged_stale(self, db, monkeypatch):
        _store_rate(db, "USD", 0.91, age_s=7200)
        _live(monkeypatch, exc=RuntimeError("yahoo down"))
        info = market.get_fx_eur_info(db, "USD", max_age=1800)
        assert info["rate"] == 0.91
        assert info["stale"] is True
        assert info["source"] == "last_good"
        assert "yahoo down" in info["reason"]
        assert info["as_of"] is not None
        # The last good rate is left untouched.
        assert db.cache_get("mkt:fx:USD")["rate"] == 0.91

    def test_timeout_serves_last_good(self, db, monkeypatch):
        _store_rate(db, "USD", 0.91, age_s=7200)
        monkeypatch.setattr(market, "_FX_LIVE_TIMEOUT", 0.05)
        _live(monkeypatch, value=0.92, delay=0.5)
        start = time.monotonic()
        info = market.get_fx_eur_info(db, "USD", max_age=1800)
        assert time.monotonic() - start < 0.4
        assert (info["rate"], info["stale"]) == (0.91, True)
        assert "TimeoutError" in info["reason"]

    @pytest.mark.parametrize("bad", [None, 0, 0.0, -1.0, float("nan")])
    def test_empty_or_nonsense_value_is_a_failure(self, db, monkeypatch, bad):
        _store_rate(db, "USD", 0.91, age_s=7200)
        _live(monkeypatch, value=bad)
        info = market.get_fx_eur_info(db, "USD", max_age=1800)
        assert (info["rate"], info["stale"]) == (0.91, True)
        assert db.cache_get("mkt:fx:USD")["rate"] == 0.91

    def test_wild_value_rejected_for_a_major(self, db, monkeypatch, caplog):
        _store_rate(db, "USD", 0.91, age_s=7200)
        # 0.80 is -12 % vs 0.91: outside the 10 % band for a major.
        _live(monkeypatch, value=0.80)
        info = market.get_fx_eur_info(db, "USD", max_age=1800)
        assert (info["rate"], info["stale"], info["source"]) == (
            0.91,
            True,
            "last_good",
        )
        assert "rejected" in info["reason"]
        assert db.cache_get("mkt:fx:USD")["rate"] == 0.91
        assert any("rejected" in r.message for r in caplog.records)

    def test_move_inside_the_band_is_accepted(self, db, monkeypatch):
        _store_rate(db, "USD", 0.91, age_s=7200)
        # +8.8 %: inside the 10 % band.
        _live(monkeypatch, value=0.99)
        info = market.get_fx_eur_info(db, "USD", max_age=1800)
        assert (info["rate"], info["stale"]) == (0.99, False)

    def test_non_major_gets_the_wider_band(self, db, monkeypatch):
        _store_rate(db, "TRY", 0.030, age_s=7200)
        # -20 %: rejected for a major, accepted for a non-major.
        _live(monkeypatch, value=0.024)
        info = market.get_fx_eur_info(db, "TRY", max_age=1800)
        assert (info["rate"], info["stale"]) == (0.024, False)

    def test_old_last_good_does_not_veto(self, db, monkeypatch):
        # A genuine big move is accepted once the last good rate is > 7 days old.
        _store_rate(db, "USD", 0.91, age_s=8 * 86400)
        _live(monkeypatch, value=0.70)
        info = market.get_fx_eur_info(db, "USD", max_age=1800)
        assert (info["rate"], info["stale"]) == (0.70, False)

    def test_last_good_from_stored_daily_closes(self, db, monkeypatch):
        year = date.today().year
        db.cache_set(
            f"mkt:fxhist:USD:{year}",
            {"rates": {f"{year}-01-02": 0.90, f"{year}-01-03": 0.905}},
            3600,
        )
        _live(monkeypatch, exc=RuntimeError("yahoo down"))
        info = market.get_fx_eur_info(db, "USD", max_age=1800)
        assert (info["rate"], info["stale"], info["source"]) == (
            0.905,
            True,
            "last_good",
        )
        assert info["as_of"].startswith(f"{year}-01-03")

    def test_nothing_stored_uses_default_flagged(self, db, monkeypatch):
        _live(monkeypatch, exc=RuntimeError("yahoo down"))
        info = market.get_fx_eur_info(db, "USD", max_age=1800)
        assert info["rate"] == market._FX_FALLBACK["USD"]
        assert info["stale"] is True
        assert info["source"] == "default"
        assert info["as_of"] is None

    def test_get_fx_eur_wrapper(self, db, monkeypatch):
        _store_rate(db, "USD", 0.91, age_s=7200)
        _live(monkeypatch, exc=RuntimeError("yahoo down"))
        assert market.get_fx_eur(db, "USD", max_age=1800) == (0.91, True)

    def test_plausibility_helper(self):
        assert market.fx_move_plausible("USD", 0.95, 0.91)
        assert not market.fx_move_plausible("USD", 1.02, 0.91)
        assert market.fx_move_plausible("XYZ", 1.10, 0.91)


class TestRouterColdStart:
    """The incident: a fresh worker must not value FX with hard-coded rates."""

    def test_no_hard_coded_seed(self):
        assert not hasattr(portfolios_router, "_FX_CACHE")

    def test_cold_start_uses_stored_rate_not_a_seed(self, db, cold_router, monkeypatch):
        _store_rate(db, "USD", 0.9114, age_s=600)
        _live(monkeypatch, exc=AssertionError("fresh kv_cache: no fetch"))
        assert portfolios_router._get_fx_rate("USD") == 0.9114

    def test_cold_start_with_yahoo_down_uses_last_good(
        self, db, cold_router, monkeypatch
    ):
        _store_rate(db, "USD", 0.9114, age_s=3 * 3600)
        calls = _live(monkeypatch, exc=RuntimeError("yahoo down"))
        info = portfolios_router._get_fx_info("USD")
        assert (info["rate"], info["stale"]) == (0.9114, True)
        # The stale answer is kept briefly in L1: no fetch per position.
        for _ in range(5):
            assert portfolios_router._get_fx_rate("USD") == 0.9114
        assert calls == ["USD"]

    def test_stale_l1_entry_expires_sooner(self, db, cold_router, monkeypatch):
        _store_rate(db, "USD", 0.9114, age_s=3 * 3600)
        _live(monkeypatch, exc=RuntimeError("yahoo down"))
        portfolios_router._get_fx_info("USD")
        expires, _ = portfolios_router._FX_L1["USD"]
        assert expires - time.time() <= portfolios_router._FX_STALE_TTL + 1


class TestOneRatePerRequest:
    def test_rate_is_pinned_inside_a_scope(self, cold_router, monkeypatch):
        rates = iter([0.90, 0.95])
        monkeypatch.setattr(
            market,
            "get_fx_eur_info",
            lambda db, cur, max_age=3600: {
                "currency": cur,
                "rate": next(rates),
                "stale": False,
                "as_of": "2026-11-29T09:00:00+00:00",
                "source": "live",
                "reason": None,
            },
        )
        with fx_context.fx_scope():
            first = portfolios_router._get_fx_rate("USD")
            # The L1 entry expires mid-request: the request keeps its rate.
            portfolios_router._FX_L1.clear()
            assert portfolios_router._get_fx_rate("USD") == first == 0.90
        # A new request may see the new rate.
        assert portfolios_router._get_fx_rate("USD") == 0.95

    def test_today_on_date_uses_the_pinned_rate(self, db, cold_router, monkeypatch):
        _store_rate(db, "USD", 0.91, age_s=60)
        monkeypatch.setattr(
            market,
            "get_fx_eur_on",
            lambda *a: (_ for _ in ()).throw(AssertionError("no second lookup")),
        )
        from portf_server.routers import analytics

        with fx_context.fx_scope():
            now = portfolios_router._get_fx_rate("USD")
            assert portfolios_router._get_fx_rate_on(db, "USD", date.today()) == now
            assert analytics._fx_on(db, "USD", date.today().isoformat()) == now

    def test_nested_scope_joins_the_outer_one(self):
        with fx_context.fx_scope() as outer:
            with fx_context.fx_scope() as inner:
                assert inner is outer


class TestScopeMeta:
    def _info(self, cur, rate, stale, source, as_of):
        return {
            "currency": cur,
            "rate": rate,
            "stale": stale,
            "as_of": as_of,
            "source": source,
            "reason": None,
        }

    def test_fresh_rates_no_note(self):
        scope = fx_context.FxScope()
        scope.rates["EUR"] = self._info("EUR", 1.0, False, "identity", None)
        scope.rates["USD"] = self._info(
            "USD", 0.91, False, "live", "2026-11-29T09:00:00+00:00"
        )
        meta = scope.meta()
        assert meta["fx_stale"] is False
        assert meta["fx_note"] is None
        assert meta["fx_as_of"] == "2026-11-29T09:00:00+00:00"
        assert list(meta["fx_rates"]) == ["USD"]

    def test_stale_rate_gives_a_note_and_oldest_as_of(self):
        scope = fx_context.FxScope()
        scope.rates["USD"] = self._info(
            "USD", 0.91, True, "last_good", "2026-11-28T20:00:00+00:00"
        )
        scope.rates["GBP"] = self._info(
            "GBP", 1.19, False, "live", "2026-11-29T09:00:00+00:00"
        )
        meta = scope.meta()
        assert meta["fx_stale"] is True
        assert meta["fx_stale_currencies"] == ["USD"]
        assert meta["fx_as_of"] == "2026-11-28T20:00:00+00:00"
        assert "USD uses the last good rate from 2026-11-28 20:00 UTC" in (
            meta["fx_note"]
        )

    def test_default_rate_is_called_approximate(self):
        scope = fx_context.FxScope()
        scope.rates["USD"] = self._info("USD", 0.92, True, "default", None)
        meta = scope.meta()
        assert "built-in approximate rate" in meta["fx_note"]
        assert meta["fx_as_of"] is None

    def test_decorator_adds_keys_without_overwriting(self):
        @fx_context.fx_scoped
        def endpoint(x: int) -> dict:
            portfolios_router._get_fx_rate("USD")
            return {"x": x, "fx_note": "mine"}

        out = endpoint(x=1)
        assert out["x"] == 1
        assert out["fx_note"] == "mine"
        assert out["fx_stale"] is False
        assert out["fx_rates"]["USD"]["rate"] == pytest.approx(0.858)

    def test_decorator_rejects_async(self):
        async def endpoint() -> dict:
            return {}

        with pytest.raises(TypeError):
            fx_context.fx_scoped(endpoint)


class TestEndpointsReportStaleness:
    @pytest.fixture
    def usd_holding(self, db):
        pid = db.get_or_create_portfolio("Example Broker")
        aid = db.create_asset(
            symbol="US0000000001",
            name="Example Corp",
            asset_type="stock",
            currency="USD",
        )
        db.create_transaction(
            portfolio_id=pid,
            asset_id=aid,
            transaction_type="buy",
            quantity=10,
            price=100.0,
            total_amount=1000.0,
            transaction_date="2024-01-02",
            currency="USD",
        )
        db.insert_price_record(symbol="US0000000001", price=110.0, fetched_ts="2024")
        return db

    def _stale_usd(self, monkeypatch):
        portfolios_router._FX_L1["USD"] = (
            time.time() + 300,
            {
                "currency": "USD",
                "rate": 0.9,
                "stale": True,
                "as_of": "2026-11-28T20:00:00+00:00",
                "source": "last_good",
                "reason": "live fetch failed (RuntimeError: yahoo down)",
            },
        )
        monkeypatch.setattr(
            portfolios_router.market,
            "get_fx_eur_on",
            lambda db, cur, d: (0.8, False),
        )

    def test_holdings_flags_stale_fx(self, usd_holding, monkeypatch):
        self._stale_usd(monkeypatch)
        out = portfolios_router.get_holdings(portfolio_id=None, database=usd_holding)
        assert out["holdings"][0]["total_value_eur"] == pytest.approx(990.0)
        assert out["fx_stale"] is True
        assert out["fx_stale_currencies"] == ["USD"]
        assert out["fx_as_of"] == "2026-11-28T20:00:00+00:00"
        assert "USD" in out["fx_note"]

    def test_values_flags_stale_fx(self, usd_holding, monkeypatch):
        self._stale_usd(monkeypatch)
        out = portfolios_router.get_portfolio_values(database=usd_holding)
        assert out["total_value_eur"] == pytest.approx(990.0)
        assert out["fx_stale"] is True

    def test_holdings_fresh_fx_not_flagged(self, usd_holding):
        out = portfolios_router.get_holdings(portfolio_id=None, database=usd_holding)
        assert out["fx_stale"] is False
        assert out["fx_note"] is None
        assert out["fx_rates"]["USD"]["rate"] == pytest.approx(0.858)

    def test_performance_flags_stale_fx(self, usd_holding, monkeypatch):
        from portf_server.routers import analytics

        self._stale_usd(monkeypatch)
        monkeypatch.setattr(analytics.market, "get_fx_eur_on", lambda *a: (0.8, False))
        monkeypatch.setattr(
            analytics,
            "_benchmark_closes_eur",
            lambda db, t, start: ([], analytics.benchmark_info(t)),
        )
        out = analytics.get_performance(
            benchmark="VWCE.DE", period="all", db=usd_holding, api_key_info={}
        )
        assert out["current_value_eur"] == pytest.approx(990.0)
        assert out["fx_stale"] is True
        assert out["fx_stale_currencies"] == ["USD"]
