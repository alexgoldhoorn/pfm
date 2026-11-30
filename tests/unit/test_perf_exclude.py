"""Leave a portfolio out of performance (schema v48, ``perf_scope``).

A portfolio marked ``exclude_from_performance`` is subtracted from the daily
series behind TWR and risk and left out of the IRR, but stays in net worth,
holdings and tax. Invented portfolios, assets and amounts only.
"""

from datetime import date, timedelta

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from portf_manager.database import Database
from portf_manager.services.performance import compute_performance
from portf_manager.services.perf_scope import performance_series

_KEY = "test-key-perf-exclude-123"
HEADERS = {"X-API-Key": _KEY}


class _NoYahoo:
    def __init__(self, *_a, **_k):
        raise RuntimeError("no network in tests")


@pytest.fixture
def env(tmp_path, monkeypatch):
    """(TestClient, db) with Yahoo off, FX at 1 and a flat benchmark."""
    from portf_server.app import app
    from portf_server.auth_middleware import APIKeyManager
    from portf_server.dependencies import get_api_key_manager, get_database
    from portf_server.routers import analytics

    db = Database(str(tmp_path / "excl.db"))
    km = APIKeyManager(db)
    km.create_api_key(key_name="test", description="test", raw_key=_KEY)
    monkeypatch.setattr(analytics.yf, "Ticker", _NoYahoo)
    monkeypatch.setattr(analytics, "_fx_on", lambda _db, c, d: 1.0)

    def _download(ticker, start=None, **_k):
        days = pd.date_range(start, date.today(), freq="D")
        closes = [100.0 * (1.0002**i) for i in range(len(days))]
        return pd.DataFrame({"Close": closes}, index=days)

    monkeypatch.setattr(analytics.yf, "download", _download)
    app.dependency_overrides[get_database] = lambda: db
    app.dependency_overrides[get_api_key_manager] = lambda: km
    yield TestClient(app), db
    app.dependency_overrides.clear()


def _day(start: date, i: int) -> str:
    return (start + timedelta(days=i)).isoformat()


def _linear(a: float, b: float, n: int):
    return lambda i: a + (b - a) * i / n


def _build(db: Database, n: int = 40, excluded_flows: bool = False) -> dict:
    """Two portfolios bought on the same day.

    The included one holds 100 × Example Corp, 10 → 11 (+10 %), no trades.
    The excluded one holds 100 × Example Employer Shares, 10 → 5 (halves);
    with *excluded_flows* the price goes 10 → 14 → 5 and it buys 50 more
    on day 10 and sells 80 on day 25 (a realised gain).
    """
    start = date.today() - timedelta(days=n)
    inc = db.create_portfolio("Example Broker", base_currency="EUR")
    exc = db.create_portfolio("Example Employer", base_currency="EUR")
    x = db.create_asset("EXINC", "Example Corp", "stock", currency="EUR")
    y = db.create_asset("EXEMP", "Example Employer Shares", "stock", currency="EUR")
    px = _linear(10.0, 11.0, n)
    if excluded_flows:
        half = n // 2

        def py(i):
            return 10 + 4 * i / half if i <= half else 14 - 9 * (i - half) / (n - half)

    else:
        py = _linear(10.0, 5.0, n)
    for i in range(n + 1):
        db.create_price(x, px(i), _day(start, i))
        db.create_price(y, py(i), _day(start, i))
    db.create_transaction(
        x, "buy", 100, 10, 1000, _day(start, 0), portfolio_id=inc, currency="EUR"
    )
    db.create_transaction(
        y, "buy", 100, 10, 1000, _day(start, 0), portfolio_id=exc, currency="EUR"
    )
    if excluded_flows:
        p10, p25 = py(10), py(25)
        db.create_transaction(
            y,
            "buy",
            50,
            p10,
            50 * p10,
            _day(start, 10),
            portfolio_id=exc,
            currency="EUR",
        )
        db.create_transaction(
            y,
            "sell",
            80,
            p25,
            80 * p25,
            _day(start, 25),
            portfolio_id=exc,
            currency="EUR",
        )
    return {"start": start, "inc": inc, "exc": exc, "x": x, "y": y}


def _backfill(db: Database, force: bool = True) -> None:
    from portf_server.routers import analytics

    analytics._run_backfill(db, force=force)
    assert analytics._BACKFILL["error"] is None


def _perf(client, period: str = "all") -> dict:
    r = client.get(f"/api/v1/analytics/performance?period={period}", headers=HEADERS)
    assert r.status_code == 200, r.text
    return r.json()


# ── TWR and IRR ──────────────────────────────────────────────────────────────


def test_headline_shows_only_the_included_portfolio(env):
    client, db = env
    s = _build(db)
    _backfill(db)

    before = _perf(client)
    assert before["excluded_portfolios"] == []
    assert before["excluded_summary"] is None
    # Both together: +10 % on one half, −50 % on the other.
    assert before["twr_since_inception_pct"] == pytest.approx(-20.0, abs=0.05)

    db.update_portfolio(s["exc"], exclude_from_performance=True)
    after = _perf(client)
    assert after["twr_since_inception_pct"] == pytest.approx(10.0, abs=0.01)
    row = next(w for w in after["standard_windows"] if w["key"] == "inception")
    assert row["twr_pct"] == pytest.approx(10.0, abs=0.01)
    assert after["excluded_portfolios"] == [
        {"id": s["exc"], "name": "Example Employer"}
    ]
    # Lifetime figures cover the included portfolio only.
    assert after["current_value_eur"] == pytest.approx(1100.0)
    assert after["total_gain_eur"] == pytest.approx(100.0)
    assert after["total_return_pct"] == pytest.approx(10.0)
    only_inc = compute_performance(
        db, lambda c: 1.0, lambda c, d: 1.0, portfolio_ids={s["inc"]}
    )
    assert after["money_weighted_irr_pct"] == only_inc["money_weighted_irr_pct"]
    assert after["money_weighted_irr_pct"] != before["money_weighted_irr_pct"]


def test_excluded_part_has_its_own_result(env):
    client, db = env
    s = _build(db)
    _backfill(db)
    db.update_portfolio(s["exc"], exclude_from_performance=True)
    summary = _perf(client)["excluded_summary"]
    assert summary["portfolios"] == [{"id": s["exc"], "name": "Example Employer"}]
    assert summary["current_value_eur"] == pytest.approx(500.0)
    assert summary["total_gain_eur"] == pytest.approx(-500.0)
    assert summary["inception_date"] == s["start"].isoformat()
    # −50 % in 40 days annualises below −99 %: the IRR solver says why.
    irr = summary["money_weighted_irr_pct"]
    assert (irr is None and summary["money_weighted_irr_reason"]) or irr < 0
    assert summary["history_missing_days"] == 0


def test_flows_and_realised_gains_in_the_excluded_portfolio_do_not_leak(env):
    client, db = env
    s = _build(db, excluded_flows=True)
    _backfill(db)
    from portf_manager.services.risk_metrics import daily_realised_gains

    realised = daily_realised_gains(db.get_all_transactions(), lambda c, d: 1.0)
    # The excluded sell books a real gain, so a leak would move the figure.
    assert sum(realised.values()) > 50

    db.update_portfolio(s["exc"], exclude_from_performance=True)
    after = _perf(client)
    assert after["twr_since_inception_pct"] == pytest.approx(10.0, abs=0.01)
    scope = performance_series(db, lambda c, d: 1.0)
    assert sum(scope["realised"].values()) == pytest.approx(0.0, abs=1e-9)


def test_a_shared_asset_keeps_the_included_return_exact(env):
    """Average cost pools per asset in the aggregate but per portfolio in the
    parts: the flow (buys − proceeds) is the same either way."""
    client, db = env
    n = 40
    start = date.today() - timedelta(days=n)
    inc = db.create_portfolio("Example Broker", base_currency="EUR")
    exc = db.create_portfolio("Example Employer", base_currency="EUR")
    z = db.create_asset("EXSHR", "Example Shared Corp", "stock", currency="EUR")
    pz = _linear(10.0, 12.0, n)
    for i in range(n + 1):
        db.create_price(z, pz(i), _day(start, i))
    db.create_transaction(
        z, "buy", 100, 10, 1000, _day(start, 0), portfolio_id=inc, currency="EUR"
    )
    db.create_transaction(
        z, "buy", 100, 10, 1000, _day(start, 0), portfolio_id=exc, currency="EUR"
    )
    db.create_transaction(
        z,
        "buy",
        100,
        pz(10),
        100 * pz(10),
        _day(start, 10),
        portfolio_id=exc,
        currency="EUR",
    )
    db.create_transaction(
        z,
        "sell",
        150,
        pz(25),
        150 * pz(25),
        _day(start, 25),
        portfolio_id=exc,
        currency="EUR",
    )
    _backfill(db)
    db.update_portfolio(exc, exclude_from_performance=True)
    assert _perf(client)["twr_since_inception_pct"] == pytest.approx(20.0, abs=0.01)


def test_flag_takes_effect_without_a_rebuild_and_turns_off_again(env):
    client, db = env
    s = _build(db)
    _backfill(db)
    stored = db.get_snapshots(limit=100_000)
    db.update_portfolio(s["exc"], exclude_from_performance=True)
    assert _perf(client)["twr_since_inception_pct"] == pytest.approx(10.0, abs=0.01)
    db.update_portfolio(s["exc"], exclude_from_performance=False)
    assert _perf(client)["twr_since_inception_pct"] == pytest.approx(-20.0, abs=0.05)
    # Nothing was rewritten.
    assert db.get_snapshots(limit=100_000) == stored


def test_missing_parts_are_left_out_then_filled_without_touching_totals(env):
    client, db = env
    s = _build(db)
    _backfill(db)
    cutoff = _day(s["start"], 15)
    with db.get_connection() as conn:
        conn.execute(
            "DELETE FROM portfolio_snapshot_parts WHERE snapshot_date < ?", (cutoff,)
        )
        conn.execute("DELETE FROM app_settings WHERE key = 'snapshot_parts_ready'")
        conn.commit()
    # Pretend the cron wrote the totals: a fill must not rewrite them.
    with db.get_connection() as conn:
        conn.execute(
            "UPDATE portfolio_snapshots SET total_value_eur = total_value_eur + 0.5"
            " WHERE snapshot_date = ?",
            (_day(s["start"], 3),),
        )
        conn.commit()
    stored = db.get_snapshots(limit=100_000)
    db.update_portfolio(s["exc"], exclude_from_performance=True)

    partial = _perf(client)
    assert partial["excluded_summary"]["history_missing_days"] == 15
    # The series no longer reaches inception: no lifetime figure, not a wrong one.
    assert partial["twr_since_inception_pct"] is None

    _backfill(db, force=False)
    assert db.get_snapshots(limit=100_000) == stored
    assert db.get_setting("snapshot_parts_ready")
    full = _perf(client)
    assert full["excluded_summary"]["history_missing_days"] == 0
    assert full["twr_since_inception_pct"] is not None


def test_heal_fills_parts_until_they_are_ready(env, monkeypatch):
    from portf_server.routers import analytics

    _client, db = env
    started: list = []
    monkeypatch.setenv("PORTF_HISTORY_AUTOREPAIR", "1")
    monkeypatch.setattr(
        analytics,
        "_start_backfill",
        lambda _db, force=False: started.append(force) or True,
    )
    assert analytics._heal_history(db) == "parts"
    assert started == [False]
    db.set_setting("snapshot_parts_ready", "2026-01-01")
    assert analytics._heal_history(db) is None
    assert started == [False]


def test_live_snapshot_writes_parts_that_add_up(env):
    client, db = env
    s = _build(db)
    r = client.post("/api/v1/analytics/snapshot", headers=HEADERS)
    assert r.status_code == 200
    today = date.today().isoformat()
    parts = {p["portfolio_id"]: p for p in db.get_snapshot_parts()}
    assert set(parts) == {s["inc"], s["exc"]}
    total = next(x for x in db.get_snapshots() if x["snapshot_date"] == today)
    assert parts[s["inc"]]["value_eur"] + parts[s["exc"]]["value_eur"] == (
        pytest.approx(total["total_value_eur"], abs=0.02)
    )
    assert parts[s["inc"]]["value_eur"] == pytest.approx(1100.0)


# ── Risk tile = Performance 1-year row ───────────────────────────────────────


def test_risk_one_year_equals_performance_one_year_with_the_flag(env):
    client, db = env
    n = 420
    start = date.today() - timedelta(days=n)
    inc = db.create_portfolio("Example Broker", base_currency="EUR")
    exc = db.create_portfolio("Example Employer", base_currency="EUR")
    x = db.create_asset("EXINC", "Example Corp", "stock", currency="EUR")
    y = db.create_asset("EXEMP", "Example Employer Shares", "stock", currency="EUR")
    for i in range(n + 1):
        wiggle = 1 + (0.01 if i % 3 == 0 else -0.004)
        db.create_price(x, 10 * (1.0006**i) * wiggle, _day(start, i))
        db.create_price(y, 10 * (0.999**i), _day(start, i))
    db.create_transaction(
        x, "buy", 100, 10, 1000, _day(start, 0), portfolio_id=inc, currency="EUR"
    )
    db.create_transaction(
        y, "buy", 300, 10, 3000, _day(start, 0), portfolio_id=exc, currency="EUR"
    )
    _backfill(db)
    risk_before = client.get("/api/v1/analytics/risk?window=1y", headers=HEADERS).json()
    db.update_portfolio(exc, exclude_from_performance=True)
    risk = client.get("/api/v1/analytics/risk?window=1y", headers=HEADERS).json()
    perf = _perf(client, "1y")
    row = next(w for w in perf["standard_windows"] if w["key"] == "1y")
    assert row["start"] == risk["start_date"]
    assert row["twr_pct"] == pytest.approx(risk["period_return_pct"], abs=0.01)
    assert row["benchmark_return_pct"] == risk["benchmark_return_pct"]
    assert risk["excluded_portfolios"] == [{"id": exc, "name": "Example Employer"}]
    assert risk["period_return_pct"] != risk_before["period_return_pct"]
    assert risk["volatility_pct"] != risk_before["volatility_pct"]


# ── What does not change ─────────────────────────────────────────────────────


def test_tax_report_net_worth_and_holdings_ignore_the_flag(env):
    client, db = env
    s = _build(db, excluded_flows=True)
    _backfill(db)
    year = date.fromisoformat(_day(s["start"], 25)).year
    urls = [
        f"/api/v1/analytics/tax-report?year={year}",
        "/api/v1/networth/",
        "/api/v1/networth/balance-sheet",
        "/api/v1/portfolios/holdings",
        "/api/v1/portfolios/values",
    ]

    def grab():
        out = {}
        for u in urls:
            r = client.get(u, headers=HEADERS)
            assert r.status_code == 200, (u, r.text)
            out[u] = r.json()
        return out

    before = grab()
    db.update_portfolio(s["exc"], exclude_from_performance=True)
    after = grab()
    for u in urls:
        assert after[u] == before[u], u
    # The excluded portfolio's sell is in the tax report.
    assert "EXEMP" in str(before[urls[0]])


def test_attribution_leaves_the_portfolio_out_unless_asked(env):
    client, db = env
    s = _build(db)
    db.update_portfolio(s["exc"], exclude_from_performance=True)
    d = client.get("/api/v1/analytics/attribution?period=all", headers=HEADERS).json()
    assert {p["portfolio"] for p in d["by_portfolio"]} == {"Example Broker"}
    assert d["excluded_portfolios"] == [{"id": s["exc"], "name": "Example Employer"}]
    d = client.get(
        "/api/v1/analytics/attribution?period=all&include_excluded=true",
        headers=HEADERS,
    ).json()
    assert {p["portfolio"] for p in d["by_portfolio"]} == {
        "Example Broker",
        "Example Employer",
    }
    assert d["excluded_portfolios"] == []


# ── Portfolio API ────────────────────────────────────────────────────────────


def test_portfolio_api_reads_and_writes_the_flag(env):
    client, db = env
    r = client.post(
        "/api/v1/portfolios/",
        json={"name": "Example Plain"},
        headers=HEADERS,
    )
    plain = r.json()["id"]
    assert r.json()["exclude_from_performance"] is False
    r = client.post(
        "/api/v1/portfolios/",
        json={"name": "Example Employer", "exclude_from_performance": True},
        headers=HEADERS,
    )
    emp = r.json()["id"]
    listed = {
        p["id"]: p for p in client.get("/api/v1/portfolios/", headers=HEADERS).json()
    }
    assert listed[plain]["exclude_from_performance"] is False
    assert listed[emp]["exclude_from_performance"] is True
    r = client.put(
        f"/api/v1/portfolios/{emp}",
        json={"exclude_from_performance": False},
        headers=HEADERS,
    )
    assert r.status_code == 200
    assert db.get_portfolio(emp)["exclude_from_performance"] == 0
    r = client.put(
        f"/api/v1/portfolios/{plain}",
        json={"exclude_from_performance": True},
        headers=HEADERS,
    )
    assert db.get_performance_excluded_portfolios() == [
        {"id": plain, "name": "Example Plain"}
    ]
