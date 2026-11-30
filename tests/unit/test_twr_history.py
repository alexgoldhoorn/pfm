"""Snapshot history and TWR: Yahoo guard, unpriced at cost, self-healing
history, the read-only history check and the "since funded" TWR.

Invented assets and amounts only.
"""

from datetime import date, timedelta

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from portf_manager.database import Database
from portf_manager.services.performance import (
    FUNDED_THRESHOLD,
    benchmark_return_from,
    compute_performance,
    early_period,
    funded_since,
    snapshot_history_check,
    standard_windows,
    twr_from,
)
from portf_manager.services.price_updater import run_price_update, yahoo_priceable

_KEY = "test-key-twr-history-123"
HEADERS = {"X-API-Key": _KEY}


@pytest.fixture
def db(tmp_path) -> Database:
    return Database(str(tmp_path / "twr.db"))


def _days_ago(n: int) -> str:
    return (date.today() - timedelta(days=n)).isoformat()


class _RecordingYahoo:
    """Stands in for ``yf.Ticker``: records the symbols asked for and returns
    a flat 100.0 close for each, so a wrong lookup would show up as a value."""

    asked: list[str] = []

    def __init__(self, symbol: str):
        _RecordingYahoo.asked.append(symbol)
        self.fast_info = type("FI", (), {"currency": "EUR"})()

    def history(self, start, end):
        days = pd.date_range(start, end - timedelta(days=1), freq="D")
        return pd.DataFrame({"Close": [100.0] * len(days)}, index=days)


@pytest.fixture
def yahoo(monkeypatch):
    from portf_server.routers import analytics

    _RecordingYahoo.asked = []
    monkeypatch.setattr(analytics.yf, "Ticker", _RecordingYahoo)
    monkeypatch.setattr(analytics, "_fx_on", lambda _db, c, d: 1.0)
    return _RecordingYahoo


# ── 1. Yahoo guard ───────────────────────────────────────────────────────────


class TestYahooGuard:
    @pytest.mark.parametrize(
        "asset, expected",
        [
            ({"asset_type": "stock"}, True),
            ({"asset_type": "etf", "auto_price": 1}, True),
            ({"asset_type": "mutual_fund"}, True),
            ({"asset_type": "bond"}, False),
            ({"asset_type": "cash"}, False),
            ({"asset_type": "bond", "ticker": "EXBD.XX"}, True),
            ({"asset_type": "stock", "auto_price": 0}, False),
            ({"asset_type": "bond", "ticker": "EXBD.XX", "auto_price": 0}, False),
            (None, False),
        ],
    )
    def test_yahoo_priceable(self, asset, expected):
        assert yahoo_priceable(asset) is expected

    def test_backfill_never_asks_yahoo_for_a_bond(self, db, yahoo):
        from portf_server.routers import analytics

        d0 = _days_ago(3)
        stock = db.create_asset("EXST", "Example Corp", "stock", currency="EUR")
        bond = db.create_asset("EXBOND1", "Example Bond", "bond", currency="EUR")
        db.create_transaction(stock, "buy", 1, 50, 50, d0, currency="EUR")
        db.create_transaction(bond, "buy", 10, 10, 100, d0, currency="EUR")
        analytics._run_backfill(db, force=True)

        assert yahoo.asked == ["EXST"]
        snaps = {s["snapshot_date"]: s for s in db.get_snapshots()}
        # Stock at the Yahoo close (100), bond at cost (100): no fake jump.
        assert snaps[d0]["total_value_eur"] == 200.0

    def test_stress_symbol_is_blank_for_a_bond(self):
        from portf_server.routers import analytics

        assert analytics._yf_symbol({"asset_type": "bond", "symbol": "EXB"}) == ""
        assert analytics._yf_symbol({"asset_type": "stock", "symbol": "EXS"}) == "EXS"

    def test_price_update_skips_auto_priced_bond_without_ticker(
        self, test_database, monkeypatch
    ):
        asked: list = []

        class _Client:
            def fetch_latest_prices(self, symbols):
                asked.extend(symbols)
                return {}

            def get_fx_rate(self, a, b):
                return 1.0

            def get_quote_currency(self, s):
                return "EUR"

        monkeypatch.setattr("portf_manager.api_client.get_client", lambda: _Client())
        test_database.create_asset("EXST", "Example Corp", "stock", currency="EUR")
        test_database.create_asset("EXBD", "Example Bond", "bond", currency="EUR")
        run_price_update(test_database)
        assert asked == ["EXST"]


# ── 2. Unpriced positions at cost ────────────────────────────────────────────


class TestUnpricedAtCost:
    def test_compute_performance_values_unpriced_at_cost(self, db):
        aid = db.create_asset("EXNP", "Example Note", "bond", currency="EUR")
        db.create_transaction(aid, "buy", 10, 50, 500, "2025-01-02", currency="EUR")
        perf = compute_performance(db, lambda c: 1.0, lambda c, d: 1.0)
        assert perf["current_value_eur"] == 500.0
        assert perf["unrealised_pnl_eur"] == 0.0

    def test_live_snapshot_values_unpriced_at_cost(self, tmp_path, monkeypatch):
        client, database = _client(tmp_path, monkeypatch)
        aid = database.create_asset("EXNP", "Example Note", "bond", currency="EUR")
        database.create_transaction(
            aid, "buy", 10, 50, 500, "2025-01-02", currency="EUR"
        )
        r = client.post("/api/v1/analytics/snapshot", headers=HEADERS)
        assert r.json()["total_value_eur"] == 500.0
        assert r.json()["history_repair"] is None


# ── 3. Self-healing history ──────────────────────────────────────────────────


class TestDirtyMark:
    def test_create_update_delete_keep_the_earliest_past_date(self, db):
        aid = db.create_asset("EXST", "Example Corp", "stock", currency="EUR")
        assert db.get_history_dirty() is None
        t1 = db.create_transaction(aid, "buy", 1, 10, 10, _days_ago(5))
        assert db.get_history_dirty()["from"] == _days_ago(5)
        db.create_transaction(aid, "buy", 1, 10, 10, _days_ago(2))
        assert db.get_history_dirty()["from"] == _days_ago(5)
        db.update_transaction(t1, transaction_date=_days_ago(9))
        assert db.get_history_dirty()["from"] == _days_ago(9)

        db.clear_history_dirty(db.get_history_dirty()["raw"])
        db.delete_transaction(t1)
        assert db.get_history_dirty()["from"] == _days_ago(9)

    def test_today_and_future_dates_do_not_mark(self, db):
        aid = db.create_asset("EXST", "Example Corp", "stock", currency="EUR")
        db.create_transaction(aid, "buy", 1, 10, 10, date.today().isoformat())
        db.create_transaction(
            aid, "buy", 1, 10, 10, (date.today() + timedelta(days=3)).isoformat()
        )
        assert db.get_history_dirty() is None

    def test_clear_refuses_when_a_newer_mark_arrived(self, db):
        db.mark_history_dirty(_days_ago(4))
        seen = db.get_history_dirty()["raw"]
        # A later-dated edit during a rebuild keeps the date, renews the stamp.
        db.mark_history_dirty(_days_ago(1))
        assert db.get_history_dirty()["from"] == _days_ago(4)
        assert db.clear_history_dirty(seen) is False
        assert db.get_history_dirty() is not None
        assert db.clear_history_dirty(db.get_history_dirty()["raw"]) is True
        assert db.get_history_dirty() is None

    def test_delete_by_portfolio_marks_its_first_date(self, db):
        pid = db.get_or_create_portfolio("Example Broker")
        aid = db.create_asset("EXST", "Example Corp", "stock", currency="EUR")
        db.create_transaction(aid, "buy", 1, 10, 10, _days_ago(7), portfolio_id=pid)
        db.clear_history_dirty(db.get_history_dirty()["raw"])
        db.delete_transactions_by_portfolio(pid)
        assert db.get_history_dirty()["from"] == _days_ago(7)


class TestSelfHealingBackfill:
    def _seed(self, db):
        aid = db.create_asset("EXST", "Example Corp", "stock", currency="EUR")
        db.create_transaction(aid, "buy", 1, 100, 100, _days_ago(6), currency="EUR")
        for n in range(6, -1, -1):
            # Stale history: cost 100 everywhere, value a stale 90.
            db.record_snapshot(_days_ago(n), 90.0, 100.0)
        return aid

    def test_recomputes_from_the_mark_and_clears_it(self, db, yahoo):
        from portf_server.routers import analytics

        aid = self._seed(db)
        db.clear_history_dirty(db.get_history_dirty()["raw"])
        # A late import: a second buy three days ago.
        db.create_transaction(aid, "buy", 1, 100, 100, _days_ago(3), currency="EUR")
        assert db.get_history_dirty()["from"] == _days_ago(3)

        analytics._run_backfill(db, force=False)

        snaps = {s["snapshot_date"]: s for s in db.get_snapshots()}
        assert snaps[_days_ago(4)]["total_value_eur"] == 90.0
        assert snaps[_days_ago(3)]["total_cost_eur"] == 200.0
        assert snaps[_days_ago(3)]["total_value_eur"] == 200.0
        assert db.get_history_dirty() is None

    def test_a_failed_run_keeps_the_mark(self, db, yahoo, monkeypatch):
        from portf_server.routers import analytics

        self._seed(db)

        def boom(*_a, **_k):
            raise RuntimeError("disk full")

        monkeypatch.setattr(db, "record_snapshot", boom)
        analytics._run_backfill(db, force=False)
        assert analytics._BACKFILL["error"] == "disk full"
        assert db.get_history_dirty()["from"] == _days_ago(6)

    def test_daily_snapshot_starts_the_repair(self, tmp_path, monkeypatch):
        from portf_server.routers import analytics

        client, database = _client(tmp_path, monkeypatch)
        monkeypatch.setenv("PORTF_HISTORY_AUTOREPAIR", "1")
        started = []
        monkeypatch.setattr(
            analytics,
            "_start_backfill",
            lambda db, force: started.append(force) or True,
        )
        aid = database.create_asset("EXST", "Example Corp", "stock", currency="EUR")
        database.create_transaction(aid, "buy", 1, 10, 10, _days_ago(4))
        r = client.post("/api/v1/analytics/snapshot", headers=HEADERS)
        assert r.json()["history_repair"] == _days_ago(4)
        assert started == [False]


class TestHistoryCheck:
    def test_counts_stale_and_missing_days(self):
        txs = [
            {
                "asset_id": 1,
                "transaction_type": "buy",
                "transaction_date": "2025-03-01",
                "quantity": 1,
                "total_amount": 100.0,
                "currency": "EUR",
            },
            {
                "asset_id": 1,
                "transaction_type": "buy",
                "transaction_date": "2025-03-03",
                "quantity": 1,
                "total_amount": 100.0,
                "currency": "EUR",
            },
        ]
        snaps = [
            {"snapshot_date": "2025-03-01", "total_cost_eur": 100.0},
            {"snapshot_date": "2025-03-02", "total_cost_eur": 100.0},
            # Written before the second buy was imported.
            {"snapshot_date": "2025-03-03", "total_cost_eur": 100.0},
            {"snapshot_date": "2025-03-05", "total_cost_eur": 200.5},
        ]
        out = snapshot_history_check(snaps, txs, txs)
        assert out["checked_days"] == 4
        assert out["stale_days"] == 1
        assert out["first_stale_date"] == "2025-03-03"
        assert out["missing_days"] == 1
        assert out["tolerance_pct"] == 1.0

    def test_data_freshness_reports_history(self, tmp_path, monkeypatch):
        client, database = _client(tmp_path, monkeypatch)
        aid = database.create_asset("EXST", "Example Corp", "stock", currency="EUR")
        database.create_transaction(aid, "buy", 1, 10, 10, "2025-03-01", currency="EUR")
        database.record_snapshot("2025-03-01", 10.0, 5.0)
        r = client.get("/api/v1/analytics/data-freshness", headers=HEADERS)
        h = r.json()["history"]
        assert h["stale_days"] == 1
        assert h["repair_pending_from"] == "2025-03-01"


# ── 4. Since-funded TWR ─────────────────────────────────────────────────────


def _snaps(values: list[float], costs: list[float], start: date) -> list[dict]:
    return [
        {
            "snapshot_date": (start + timedelta(days=i)).isoformat(),
            "total_value_eur": v,
            "total_cost_eur": c,
        }
        for i, (v, c) in enumerate(zip(values, costs))
    ]


class TestFundedTwr:
    def test_funded_since_is_first_day_at_threshold(self):
        snaps = _snaps([10, 6, 150, 1000], [10, 10, 160, 1000], date(2025, 1, 1))
        assert FUNDED_THRESHOLD == 0.10
        assert funded_since(snaps, 1000.0) == "2025-01-03"
        assert funded_since(snaps, 0.0) is None
        assert funded_since([], 1000.0) is None

    def test_twr_from_skips_the_small_early_base(self):
        # A tiny first holding halves; then a big deposit that gains 10%.
        snaps = _snaps([10, 5, 1005, 1105.5], [10, 10, 1010, 1010], date(2025, 1, 1))
        total, _ = twr_from(snaps, {}, "2025-01-03")
        assert total == pytest.approx(10.0, abs=0.01)
        lifetime, _ = twr_from(snaps, {}, "2025-01-01")
        assert lifetime < 0

    def test_early_period_names_the_small_start_and_its_holding(self):
        # 80 days of one small holding that halves, then a big deposit.
        start = date(2025, 1, 1)
        values = [10 - 5 * i / 79 for i in range(80)] + [1005, 1105.5]
        costs = [10] * 80 + [1010, 1010]
        snaps = _snaps(values, costs, start)
        funded = (start + timedelta(days=80)).isoformat()
        txs = [
            {
                "asset_id": 1,
                "transaction_type": "buy",
                "transaction_date": "2025-01-01",
                "total_amount": 10.0,
                "currency": "EUR",
            },
            {
                "asset_id": 2,
                "transaction_type": "buy",
                "transaction_date": funded,
                "total_amount": 1000.0,
                "currency": "EUR",
            },
        ]
        out = early_period(
            snaps, {}, txs, "2025-01-01", funded, asset_names={1: "Example Corp"}
        )
        assert out["start"] == "2025-01-01" and out["end"] == funded
        assert out["twr_pct"] == pytest.approx(-50.0, abs=0.5)
        # Only buys before the funded day count: Example Corp is all of them.
        assert out["top_holding"] == "Example Corp"
        assert out["top_share_pct"] == 100.0

    def test_early_period_none_when_short_or_missing(self):
        snaps = _snaps([10, 5, 1005], [10, 10, 1010], date(2025, 1, 1))
        assert early_period(snaps, {}, [], "2025-01-01", "2025-01-03") is None
        assert early_period(snaps, {}, [], "2025-01-01", None) is None

    def test_early_period_converts_foreign_buys(self):
        start = date(2025, 1, 1)
        snaps = _snaps([10] * 70 + [1000], [10] * 70 + [1000], start)
        funded = (start + timedelta(days=70)).isoformat()
        txs = [
            {
                "asset_id": 1,
                "transaction_type": "buy",
                "transaction_date": "2025-01-01",
                "total_amount": 30.0,
                "currency": "USD",
            },
            {
                "asset_id": 2,
                "transaction_type": "buy",
                "transaction_date": "2025-01-02",
                "total_amount": 20.0,
                "currency": "EUR",
            },
        ]
        out = early_period(
            snaps,
            {},
            txs,
            "2025-01-01",
            funded,
            fx_on=lambda cur, day: 0.5,
            asset_names={1: "A", 2: "B"},
        )
        # 30 USD x 0.5 = 15 EUR < 20 EUR: B is the larger holding.
        assert out["top_holding"] == "B"
        assert out["top_share_pct"] == pytest.approx(57.1, abs=0.1)

    def test_benchmark_return_from(self):
        closes = [("2025-01-01", 100.0), ("2025-01-03", 110.0), ("2025-01-05", 121.0)]
        # A start between closes is valued at the last close before it, so
        # the first trading day's move counts (as the portfolio's does).
        assert benchmark_return_from(closes, "2025-01-02") == 21.0
        assert benchmark_return_from(closes, "2025-01-03") == 10.0
        # The end is capped at the window's last day.
        assert benchmark_return_from(closes, "2025-01-02", "2025-01-04") == 10.0
        # A series that starts after the window does: its first close.
        assert benchmark_return_from(closes, "2024-12-01") == 21.0
        assert benchmark_return_from(closes, "2025-01-05") is None
        assert benchmark_return_from([], "2025-01-01") is None

    def test_endpoint_returns_funded_fields(self, tmp_path, monkeypatch):
        from unittest.mock import patch

        from portf_server.routers import analytics

        client, database = _client(tmp_path, monkeypatch)
        start = date.today() - timedelta(days=100)
        aid = database.create_asset("EXST", "Example Corp", "stock", currency="EUR")
        database.create_transaction(
            aid, "buy", 1, 10, 10, start.isoformat(), currency="EUR"
        )
        big = start + timedelta(days=70)
        database.create_transaction(
            aid, "buy", 99, 10, 990, big.isoformat(), currency="EUR"
        )
        database.create_price(aid, 11.0, date.today().isoformat())
        for i in range(101):
            day = start + timedelta(days=i)
            cost = 10.0 if day < big else 1000.0
            # Early base halves, then everything rises 10% by today.
            value = (5.0 if i > 0 else 10.0) if day < big else 1000.0
            if i == 100:
                value = 1100.0
            database.record_snapshot(day.isoformat(), value, cost)
        days = [start, big, date.today()]
        frame = pd.DataFrame(
            {"Close": [100.0, 100.0, 105.0]}, index=pd.to_datetime(days)
        )
        with patch.object(analytics.yf, "download", return_value=frame):
            r = client.get(
                "/api/v1/analytics/performance?benchmark=VWCE.DE&period=ytd",
                headers=HEADERS,
            )
        d = r.json()
        assert d["funded_since"] == big.isoformat()
        assert d["funded_twr_pct"] == pytest.approx(10.0, abs=0.01)
        assert d["funded_twr_annualised_pct"] is None
        assert d["funded_benchmark_return_pct"] == 5.0
        assert d["twr_since_inception_pct"] < d["funded_twr_pct"]
        # The standard set is there whatever the period asked for.
        keys = [w["key"] for w in d["standard_windows"]]
        assert keys == ["inception", "ytd", "1y", "3y"]
        incep = d["standard_windows"][0]
        assert incep["twr_pct"] == d["twr_since_inception_pct"]
        assert incep["benchmark_return_pct"] == 5.0
        assert d["standard_windows"][3]["reason"] == "younger"


class TestStandardWindows:
    """Since inception, YTD, 1 year and 3 years against the same benchmark."""

    TODAY = date(2026, 6, 30)

    def _daily(self, start: date, growth_per_day: float) -> list[dict]:
        days = (self.TODAY - start).days + 1
        return _snaps(
            [1000.0 * (1 + growth_per_day) ** i for i in range(days)],
            [1000.0] * days,
            start,
        )

    def _closes(self, start: date, growth_per_day: float) -> list[tuple]:
        days = (self.TODAY - start).days + 1
        return [
            ((start + timedelta(days=i)).isoformat(), 100.0 * (1 + growth_per_day) ** i)
            for i in range(days)
        ]

    def test_four_windows_with_annualised_long_ones(self):
        start = date(2022, 1, 3)
        snaps = self._daily(start, 0.0003)
        closes = self._closes(start, 0.0002)
        rows = standard_windows(snaps, {}, start, closes, today=self.TODAY)
        by = {r["key"]: r for r in rows}
        assert [r["key"] for r in rows] == ["inception", "ytd", "1y", "3y"]
        assert by["ytd"]["start"] == "2026-01-01"
        # Trailing windows start on the same calendar day (trailing_start),
        # as the Risk tab's 12 months do.
        assert by["1y"]["start"] == "2025-06-30"
        assert by["3y"]["start"] == "2023-06-30"
        # YTD and 1 year are cumulative only; 3 years and inception annualised.
        assert by["ytd"]["twr_annualised_pct"] is None
        assert by["1y"]["twr_annualised_pct"] is None
        assert by["3y"]["twr_annualised_pct"] == pytest.approx(11.6, abs=0.2)
        assert by["3y"]["benchmark_annualised_pct"] == pytest.approx(7.6, abs=0.2)
        assert by["3y"]["difference_basis"] == "annualised"
        assert by["3y"]["difference_pts"] == pytest.approx(
            by["3y"]["twr_annualised_pct"] - by["3y"]["benchmark_annualised_pct"],
            abs=0.01,
        )
        assert by["ytd"]["difference_basis"] == "cumulative"
        assert by["ytd"]["difference_pts"] == pytest.approx(
            by["ytd"]["twr_pct"] - by["ytd"]["benchmark_return_pct"], abs=0.01
        )
        assert all(r["reason"] is None for r in rows)

    def test_young_portfolio_has_no_long_windows(self):
        start = date(2026, 3, 2)
        rows = standard_windows(
            self._daily(start, 0.001), {}, start, [], today=self.TODAY
        )
        by = {r["key"]: r for r in rows}
        assert by["1y"]["reason"] == "younger" and by["1y"]["twr_pct"] is None
        assert by["3y"]["reason"] == "younger"
        # The portfolio started after 1 January: YTD is not a full window.
        assert by["ytd"]["reason"] == "younger"
        assert by["inception"]["twr_pct"] is not None
        # No benchmark closes: no benchmark and no difference, never zero.
        assert by["inception"]["benchmark_return_pct"] is None
        assert by["inception"]["difference_pts"] is None

    def test_window_without_history_is_not_a_shorter_figure(self):
        inception = date(2022, 1, 3)
        # Daily history only from March: YTD (from 1 January) is uncovered.
        snaps = self._daily(date(2026, 3, 1), 0.001)
        rows = standard_windows(snaps, {}, inception, [], today=self.TODAY)
        by = {r["key"]: r for r in rows}
        assert by["ytd"]["twr_pct"] is None and by["ytd"]["reason"] == "no_history"
        assert by["inception"]["reason"] == "no_history"

    def test_nothing_invested(self):
        rows = standard_windows([], {}, None, [], today=self.TODAY)
        assert all(r["reason"] == "no_history" for r in rows)


def _client(tmp_path, monkeypatch) -> tuple[TestClient, Database]:
    from portf_server.auth_middleware import APIKeyManager
    from portf_server.dependencies import get_api_key_manager, get_database
    from portf_server.app import app
    from portf_server.routers import analytics

    database = Database(str(tmp_path / "twr_api.db"))
    km = APIKeyManager(database)
    km.create_api_key(key_name="test", description="test key", raw_key=_KEY)
    app.dependency_overrides[get_database] = lambda: database
    app.dependency_overrides[get_api_key_manager] = lambda: km
    monkeypatch.setattr(analytics, "_fx", lambda c: 1.0)
    monkeypatch.setattr(analytics, "_fx_on", lambda _db, c, d: 1.0)
    client = TestClient(app)
    return client, database


@pytest.fixture(autouse=True)
def _clear_overrides():
    yield
    from portf_server.app import app

    app.dependency_overrides.clear()
