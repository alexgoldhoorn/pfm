"""
Analytics Router — dividends, performance, net-worth history, tax estimate.
"""

import logging
import math
import os
import statistics
import threading
from collections import defaultdict
from contextlib import nullcontext
from datetime import date, datetime, timedelta
from typing import Literal, Optional

import pandas as pd
import yfinance as yf
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field

from portf_manager.services.analytics_service import (
    compute_beta_alpha,
    current_year_savings_components,
    dividend_income,
    dividend_ttm_enrichment,
    irpf_savings_tax,
    period_return,
    period_start_date,
    weekly_from_closes,
    weekly_from_daily,
)
from portf_manager.services.performance import (
    BLEND_BENCHMARK,
    BLEND_SETTING_KEY,
    DEFAULT_BENCHMARK,
    PERFORMANCE_BENCHMARKS,
    blend_closes,
    blend_label,
    parse_blend,
    benchmark_info,
    benchmark_return_from,
    compute_performance,
    early_period,
    funded_since,
    lifetime_twr,
    portfolio_totals,
    portfolio_totals_by_portfolio,
    snapshot_history_check,
    standard_windows,
    to_eur_closes,
    to_eur_transactions,
    twr_from,
)
from portf_manager.services import inflation
from portf_manager.services.attribution import compute_attribution
from portf_manager.services.perf_scope import performance_series
from portf_manager.services.progress import (
    calendar_returns,
    contributions_vs_growth,
    is_fund_like,
    latent_tax,
    savings_and_buffer,
    window_return,
)
from portf_manager.services.risk_metrics import compute_portfolio_risk
from portf_manager.tax_calculator import TaxCalculator
from portf_manager.positions import compute_positions, native_positions
from portf_manager.import_dedup import transaction_source
from portf_manager.cache import cached
from portf_manager.services.price_updater import (
    _CRYPTO_YF_OVERRIDES,
    yahoo_priceable,
)

# Tests patch market.get_fx_eur_on through this module.
from portf_manager import market  # noqa: F401
from portf_manager.services import broker_cash, fx_convert
from portf_manager.services.fx_convert import amount_eur

from ..auth_middleware import APIKeyManager, require_api_key
from ..dependencies import get_api_key_manager, get_database, reuses_connection

# Reuse the portfolios router's resilient FX helper: a per-worker L1 over the
# shared kv_cache, a bounded live fetch, the last good rate on failure (kept
# briefly in L1, so a yfinance outage can't make us re-hit the network per
# position — the cause of the tax-estimate 504 gateway timeouts), and one
# pinned rate per currency inside an FX scope (portf_server/fx_context.py).
from .portfolios import _get_fx_rate as _fx
from ..fx_context import fx_scoped
from portf_manager.database import Database

_KNOWN_BENCHMARKS = set(PERFORMANCE_BENCHMARKS)


def _d10(value) -> str:
    return str(value or "")[:10]


# Historical rates are memoised per worker in services.fx_convert; this alias
# keeps the name tests clear between cases.
_FX_HIST_MEMO = fx_convert.FX_HIST_MEMO


def _fx_on(db, currency: str, on_date) -> float:
    """EUR rate at *on_date* (transaction-date FX); current rate as fallback.

    Accepts a date, a 'YYYY-MM-DD...' string, or None. Delegates to
    ``fx_convert.fx_on`` with this request's pinned current rate (``_fx``).
    """
    return fx_convert.fx_on(db, currency, on_date, current_rate=_fx)


def _savings_income_eur(db, transactions: list, yr: int) -> tuple[float, float]:
    """Dividend and interest income for *yr* in EUR at transaction-date FX.

    Returns:
        (dividends_eur, interest_eur) — the two savings-base income legs.
    """
    dividends = 0.0
    interest = 0.0
    fx_on = _fx_on_db(db)
    for tx in transactions:
        tx_type = (tx.get("transaction_type") or "").lower()
        if tx_type not in ("dividend", "interest"):
            continue
        d = str(tx.get("transaction_date", ""))[:10]
        if d[:4] != str(yr):
            continue
        amt = amount_eur(tx, fx_on)
        if tx_type == "dividend":
            dividends += amt
        else:
            interest += amt
    return dividends, interest


def _year_withholding_eur(
    db, transactions: list, start, end
) -> tuple[float, float, float]:
    """Gross dividends + withholding at source for the period, in EUR.

    Withholding (the per-transaction ``tax`` field) is counted on both
    dividend and interest rows — P2P/savings interest (e.g. Mintos) is
    withheld at source too and is equally creditable under IRPF.

    Returns:
        (dividends_gross_eur, dividend_withholding_eur, interest_withholding_eur)
    """
    dividends_gross = 0.0
    dividend_wh = 0.0
    interest_wh = 0.0
    fx_on = _fx_on_db(db)
    for tx in transactions:
        tx_type = (tx.get("transaction_type") or "").lower()
        if tx_type not in ("dividend", "interest"):
            continue
        try:
            dd = datetime.strptime(
                str(tx.get("transaction_date", ""))[:10], "%Y-%m-%d"
            ).date()
        except ValueError:
            continue
        if not (start <= dd <= end):
            continue
        withheld = amount_eur(tx, fx_on, "tax")
        if tx_type == "dividend":
            dividends_gross += amount_eur(tx, fx_on)
            dividend_wh += withheld
        else:
            interest_wh += withheld
    return dividends_gross, dividend_wh, interest_wh


def _lot_eur_amounts(db, currency: str, t, fx_on=None) -> tuple[float, float]:
    """(proceeds_eur, cost_basis_eur) for one TaxTransaction lot.

    ``fx_on(currency, date)`` overrides the transaction-date rate lookup.

    IRPF rule: proceeds convert at sell-date FX, cost basis at purchase-date
    FX — the FX gain/loss is itself part of the taxable result.
    """
    proceeds = float(getattr(t, "sell_amount", 0) or 0)
    cost = float(getattr(t, "purchase_amount", 0) or 0)
    rate = fx_on or (lambda cur, d: _fx_on(db, cur, d))
    fx_sell = rate(currency, getattr(t, "sell_date", None))
    fx_buy = rate(currency, getattr(t, "purchase_date", None))
    return proceeds * fx_sell, cost * fx_buy


_STRESS_SCENARIOS: dict[str, dict] = {
    "2008": {
        "label": "2008 Financial Crisis",
        "from_date": "2007-10-01",
        "to_date": "2009-03-09",
    },
    "2020": {
        "label": "2020 COVID Crash",
        "from_date": "2020-02-19",
        "to_date": "2020-03-23",
    },
    "2022": {
        "label": "2022 Rate Hike Selloff",
        "from_date": "2021-12-31",
        "to_date": "2022-10-12",
    },
    "dotcom": {
        "label": "Dot-com Bust",
        "from_date": "2000-03-24",
        "to_date": "2002-10-09",
    },
}

_STRESS_FALLBACKS: dict[str, dict[str, float]] = {
    "2008": {
        "stock": -50.0,
        "etf": -50.0,
        "index": -50.0,
        "mutual_fund": -40.0,
        "bond": -5.0,
        "crypto": 0.0,
        "commodity": -30.0,
        "cash": 0.0,
    },
    "2020": {
        "stock": -32.0,
        "etf": -32.0,
        "index": -32.0,
        "mutual_fund": -25.0,
        "bond": 5.0,
        "crypto": -50.0,
        "commodity": -20.0,
        "cash": 0.0,
    },
    "2022": {
        "stock": -22.0,
        "etf": -22.0,
        "index": -22.0,
        "mutual_fund": -18.0,
        "bond": -15.0,
        "crypto": -65.0,
        "commodity": 20.0,
        "cash": 0.0,
    },
    "dotcom": {
        "stock": -60.0,
        "etf": -60.0,
        "index": -60.0,
        "mutual_fund": -45.0,
        "bond": 5.0,
        "crypto": 0.0,
        "commodity": -15.0,
        "cash": 0.0,
    },
}


def _get_ticker_return(sym: str, from_date: str, to_date: str) -> float | None:
    """Return total return % for sym between from_date and to_date via yfinance.

    Returns None when data is unavailable (asset too new, bad ticker, network error).
    Extends the end date by 5 days so the last trading day before to_date is included.
    """
    try:
        end = (datetime.strptime(to_date, "%Y-%m-%d") + timedelta(days=5)).strftime(
            "%Y-%m-%d"
        )
        hist = yf.Ticker(sym).history(start=from_date, end=end, auto_adjust=True)
        if hist.empty:
            return None
        closes = hist["Close"].dropna()
        closes = closes[closes.index.date <= pd.Timestamp(to_date).date()]
        if len(closes) < 2:
            return None
        price_from = float(closes.iloc[0])
        price_to = float(closes.iloc[-1])
        if price_from == 0:
            return None
        return round((price_to - price_from) / price_from * 100, 2)
    except Exception:
        return None


router = APIRouter()
logger = logging.getLogger(__name__)


async def _auth(
    request: Request, api_key_manager: APIKeyManager = Depends(get_api_key_manager)
) -> dict:
    return await require_api_key(api_key_manager)(request)


def _compute_positions(db):
    """Return {asset_id: {quantity, cost}} for open positions, plus realised P&L.

    Delegates to the shared chronological helper (handles buy/sell/splits).
    ``cost`` is in the asset's currency: trades in another currency are
    converted at their trade-date FX first (``native_positions``).
    """
    return native_positions(db, db.get_all_transactions())


# ── Dividends ────────────────────────────────────────────────────────────────


@router.get("/dividends")
async def get_dividends(
    db: Database = Depends(get_database), api_key_info: dict = Depends(_auth)
) -> dict:
    """Dividend income by year, month, symbol + projected forward annual income.

    Every amount is in EUR, each payment converted at its own date's rate, and
    yield-on-cost divides by the EUR cost basis at purchase-date rates — so a
    USD dividend and a EUR one add up, and neither ratio moves with today's FX.
    """
    fx_on = _fx_on_db(db)
    txns = to_eur_transactions(db.get_all_transactions(), fx_on)
    income = dividend_income(txns, fx_on)

    # Build cost_by_symbol from current open positions (for yield-on-cost)
    positions, _ = compute_positions(txns)
    cost_by_symbol: dict = {}
    for aid, pos in positions.items():
        if pos["quantity"] <= 0:
            continue
        asset = db.get_asset(aid)
        if asset:
            sym = asset["symbol"]
            cost_by_symbol[sym] = cost_by_symbol.get(sym, 0) + pos["cost"]

    ttm_data = dividend_ttm_enrichment(txns, cost_by_symbol, fx_on)

    names = {
        a["symbol"]: a.get("name", a["symbol"])
        for a in db.get_all_assets(active_only=False)
    }

    return {
        **income,
        **ttm_data,
        "currency": "EUR",
        "names": names,
    }


# ── Performance ───────────────────────────────────────────────────────────────


def _fx_on_db(db):
    """``(currency, date)`` → EUR rate on that date, bound to *db*."""
    return lambda cur, d: _fx_on(db, cur, d)


def _benchmark_currency(ticker: str) -> Optional[str]:
    """Quote currency of a ticker outside the known benchmark list."""
    try:
        return str(yf.Ticker(ticker).fast_info["currency"] or "").upper() or None
    except Exception as e:  # noqa: BLE001
        logger.warning(f"Benchmark currency lookup failed for {ticker}: {e}")
        return None


# Closes are fetched from this many days before a window's start, so the
# benchmark's value ON the start day (the last close on or before it) is in
# the series even when the window starts on a weekend or holiday.
_BENCH_LOOKBACK_DAYS = 7


def _benchmark_closes_eur(db, ticker: str, start: date) -> tuple[list, dict]:
    """Daily benchmark closes from a week before *start*, in EUR, plus info.

    Raw closes are cached 12h (history is immutable except for the latest
    day); the EUR conversion uses each day's rate. Measure a window with
    ``performance.benchmark_return_from``, never ``closes[0]``: the first
    close predates *start*.
    """
    if ticker == BLEND_BENCHMARK:
        return _blend_closes_eur(db, start)
    start = start - timedelta(days=_BENCH_LOOKBACK_DAYS)
    info = benchmark_info(ticker)
    if ticker not in _KNOWN_BENCHMARKS:
        cur = cached(
            db,
            f"yf:bench-cur:{ticker}",
            30 * 86400,
            lambda: _benchmark_currency(ticker),
        )
        info = benchmark_info(ticker, cur)

    def _fetch():
        hist = yf.download(
            ticker, start=start.isoformat(), progress=False, auto_adjust=True
        )
        if hist.empty:
            return []
        closes = hist["Close"]
        # yfinance may return multi-index columns -> take the first column
        if hasattr(closes, "columns"):
            closes = closes.iloc[:, 0]
        closes = closes.dropna()
        return [
            (str(dt.date()), float(p)) for dt, p in zip(closes.index, closes.tolist())
        ]

    raw = cached(
        db,
        f"yf:bench-daily:{ticker}:{start.isoformat()}:{date.today().isoformat()}",
        12 * 3600,
        _fetch,
    )
    return to_eur_closes(raw or [], info["currency"], _fx_on_db(db)), info


def _blend_closes_eur(db, start: date) -> tuple[list, dict]:
    """The blended benchmark as one EUR index from *start*, plus its info.

    The parts come from the ``benchmark_blend`` setting (default 89% world
    shares, 11% euro bonds). A setting that cannot be read is an error, never
    a silent fall back to the default.
    """
    try:
        parts = parse_blend(db.get_setting(BLEND_SETTING_KEY))
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    series, total_return = [], True
    for ticker, _ in parts:
        closes, info = _benchmark_closes_eur(db, ticker, start)
        series.append(closes)
        # A part outside the known list is an ETF adjusted for payouts.
        total_return = total_return and info["total_return"] is not False
    return blend_closes(series, [w for _, w in parts]), {
        "ticker": BLEND_BENCHMARK,
        "label": f"Blend: {blend_label(parts)}",
        "currency": "EUR",
        "total_return": total_return,
        "parts": [{"ticker": t, "weight_pct": round(w * 100, 2)} for t, w in parts],
    }


class BlendBody(BaseModel):
    """The blended benchmark's parts: "TICKER:weight,TICKER:weight"."""

    blend: str


def _blend_payload(db) -> dict:
    parts = parse_blend(db.get_setting(BLEND_SETTING_KEY))
    return {
        "key": BLEND_BENCHMARK,
        "label": f"Blend: {blend_label(parts)}",
        "parts": [{"ticker": t, "weight_pct": round(w * 100, 2)} for t, w in parts],
        "is_default": not db.get_setting(BLEND_SETTING_KEY),
    }


@router.get("/benchmark-blend")
def get_benchmark_blend(
    db: Database = Depends(get_database), api_key_info: dict = Depends(_auth)
) -> dict:
    """The parts and weights of the blended benchmark (key ``BLEND``)."""
    try:
        return _blend_payload(db)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))


@router.put("/benchmark-blend")
def set_benchmark_blend(
    body: BlendBody,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """Store the blended benchmark's parts; weights must add up to 100."""
    try:
        parts = parse_blend(body.blend)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    db.set_setting(BLEND_SETTING_KEY, ",".join(f"{t}:{w * 100:g}" for t, w in parts))
    return _blend_payload(db)


@router.get("/performance")
@fx_scoped
def get_performance(
    benchmark: str = Query(
        DEFAULT_BENCHMARK, description="Benchmark ticker for comparison"
    ),
    period: str = Query("all", description="Return window: ytd | 1m | 1y | all"),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """Total return, money-weighted IRR, and time-weighted return vs a benchmark.

    ``total_return_pct`` / ``money_weighted_irr_pct`` are lifetime figures.
    ``period_return_pct`` is the time-weighted return over the window, from
    daily snapshots — for ``all`` it runs from the first trade, and is null
    when the snapshot history doesn't reach back that far. The benchmark is
    measured in EUR over the same days. ``standard_windows`` holds the
    standard set whatever ``period`` is: since inception (GIPS), YTD, trailing
    1 and 3 years (annualised when longer than a year). See
    ``portf_manager/services/performance.py``.
    """
    fx_on = _fx_on_db(db)
    # Portfolios marked "leave out of performance" are subtracted from the
    # daily series and left out of the IRR (services/perf_scope.py).
    scope = performance_series(db, fx_on)
    excluded_ids = scope["excluded_ids"]
    perf = compute_performance(
        db, _fx, fx_on, exclude_portfolio_ids=excluded_ids or None
    )
    cash_flows = perf.pop("cash_flows")
    inception = date.fromisoformat(perf["inception_date"]) if cash_flows else None

    snapshots = scope["snapshots"]
    realised_by_day = scope["realised"]
    twr_total, twr_annual = lifetime_twr(snapshots, realised_by_day, inception)
    if (period or "all").lower() == "all":
        period_ret = twr_total
        start = inception
    else:
        period_ret = period_return(
            snapshots, perf["current_value_eur"], period, realised=realised_by_day
        )
        start = period_start_date(period)

    benchmark_ret = None
    info = benchmark_info(benchmark)
    closes: list = []
    # The benchmark runs over the portfolio's days: to the last snapshot.
    last_snap = (
        max(str(s["snapshot_date"])[:10] for s in snapshots) if snapshots else None
    )
    if start is not None:
        try:
            closes, info = _benchmark_closes_eur(db, benchmark, start)
            benchmark_ret = benchmark_return_from(closes, start.isoformat(), last_snap)
        except HTTPException:
            raise
        except Exception as e:
            logger.warning(f"Benchmark fetch failed: {e}")

    # "Since funded": from the first day the value reached FUNDED_THRESHOLD of
    # today's. Only when the history reaches back to inception (twr_total set),
    # or the first day found could be later than the real one.
    funded = (
        funded_since(snapshots, perf["current_value_eur"])
        if twr_total is not None
        else None
    )
    # Benchmark closes from inception: the same cached series the "all" period
    # uses. The since-funded line and the standard windows slice it.
    inception_closes: list = closes if (period or "all").lower() == "all" else []
    if inception is not None and not inception_closes:
        try:
            inception_closes, _ = _benchmark_closes_eur(db, benchmark, inception)
        except HTTPException:
            raise
        except Exception as e:
            logger.warning(f"Benchmark fetch (since inception) failed: {e}")

    funded_twr = funded_annual = funded_bench = None
    if funded:
        funded_twr, funded_annual = twr_from(snapshots, realised_by_day, funded)
        funded_bench = benchmark_return_from(inception_closes, funded, last_snap)

    windows = standard_windows(snapshots, realised_by_day, inception, inception_closes)

    # Which small early stretch drives the since-inception figure, and its
    # largest holding, so the card can name it instead of a generic note.
    early = None
    if funded and inception is not None:
        names = {
            a["id"]: a.get("name") or a.get("symbol")
            for a in db.get_all_assets(active_only=False)
        }
        early = early_period(
            snapshots,
            realised_by_day,
            scope["transactions"],
            inception.isoformat(),
            funded,
            fx_on=lambda cur, day: _fx_on(db, cur, day),
            asset_names=names,
        )

    return {
        **perf,
        "period": period,
        "period_return_pct": period_ret,
        "twr_since_inception_pct": twr_total,
        "annualised_twr_pct": twr_annual,
        "benchmark": benchmark,
        "benchmark_label": info["label"],
        "benchmark_total_return": info["total_return"],
        "benchmark_return_pct": benchmark_ret,
        "funded_since": funded,
        "funded_twr_pct": funded_twr,
        "funded_twr_annualised_pct": funded_annual,
        "funded_benchmark_return_pct": funded_bench,
        "standard_windows": windows,
        "early_period": early,
        "excluded_portfolios": scope["excluded"],
        "excluded_summary": _excluded_summary(db, scope, fx_on),
    }


def _excluded_summary(db: Database, scope: dict, fx_on) -> Optional[dict]:
    """The left-out portfolios' own lifetime result, or None when none is.

    Money-weighted (IRR) and the gain since their first holding, from the
    same ``compute_performance`` as the headline, limited to those
    portfolios. ``history_missing_days`` counts days left out of the
    headline series because their per-portfolio history is not stored yet
    (the next backfill fills it).
    """
    if not scope["excluded_ids"]:
        return None
    part = compute_performance(db, _fx, fx_on, portfolio_ids=scope["excluded_ids"])
    part.pop("cash_flows", None)
    return {
        "portfolios": scope["excluded"],
        "current_value_eur": part["current_value_eur"],
        "invested_eur": part["invested_eur"],
        "capital_invested_eur": part["capital_invested_eur"],
        "total_gain_eur": part["total_gain_eur"],
        "total_return_pct": part["total_return_pct"],
        "money_weighted_irr_pct": part["money_weighted_irr_pct"],
        "money_weighted_irr_reason": part["money_weighted_irr_reason"],
        "inception_date": part["inception_date"],
        "history_missing_days": scope["missing_days"],
    }


# ── Progress ─────────────────────────────────────────────────────────────────


def _cash_eur(db) -> Optional[float]:
    """Liquid money (EUR) from the balance sheet; None if no cash is known.

    None when no bank balance or manual cash line gives a figure (broker ledger
    cash alone does not count: it is negative until deposits are imported), so
    the emergency-fund metric reads "unknown" rather than zero.
    """
    from portf_manager.services.balance_sheet import build_balance_sheet

    sheet = build_balance_sheet(db)
    cash = next(g for g in sheet["groups"] if g["key"] == "cash")
    if not any(
        ln["amount_eur"] is not None and ln["source"] != "cash_ledger"
        for ln in cash["lines"]
    ):
        return None
    return sheet["totals"]["liquid_eur"]


@router.get("/attribution")
def get_attribution(
    period: str = Query("ytd", description="Window: 1m | 3m | ytd | 1y | all"),
    start: Optional[date] = Query(None, description="Overrides period"),
    end: Optional[date] = Query(None, description="Defaults to today"),
    portfolio_id: Optional[int] = Query(None),
    include_excluded: bool = Query(
        False,
        description=(
            "Keep the portfolios marked 'leave out of performance' (the "
            "Dashboard's value split needs every portfolio)"
        ),
    ),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """What drove the return: flow-adjusted gain per asset, type and broker.

    Without ``portfolio_id`` the portfolios marked "leave out of
    performance" are left out unless ``include_excluded``; they are listed in
    ``excluded_portfolios``.

    Positions are valued at the close of ``start`` and ``end`` from stored
    prices; buys, sells, dividends and interest inside the window convert at
    transaction-date FX. ``all`` starts the day before the first transaction.
    Sync (plain ``def``): the FX lookups block.
    """
    end = end or date.today()
    if start is None:
        p = (period or "ytd").lower()
        if p == "all":
            first = min(
                (
                    _d10(t.get("transaction_date"))
                    for t in db.get_all_transactions(portfolio_id=portfolio_id)
                    if _d10(t.get("transaction_date"))
                ),
                default=None,
            )
            if first is None:
                raise HTTPException(status_code=404, detail="No transactions yet")
            start = date.fromisoformat(first) - timedelta(days=1)
        elif p == "3m":
            start = period_start_date("1m", end)
            start = date(
                start.year if start.month > 2 else start.year - 1,
                (start.month - 3) % 12 + 1,
                start.day,
            )
        else:
            start = period_start_date(p, end)
            if start is None:
                raise HTTPException(
                    status_code=400, detail=f"Unknown period {period!r}"
                )
    if end < start:
        raise HTTPException(status_code=400, detail="end is before start")
    excluded = (
        db.get_performance_excluded_portfolios()
        if portfolio_id is None and not include_excluded
        else []
    )
    out = compute_attribution(
        db,
        start,
        end,
        _fx,
        _fx_on_db(db),
        portfolio_id=portfolio_id,
        exclude_portfolio_ids={p["id"] for p in excluded} or None,
    )
    out["excluded_portfolios"] = excluded
    return out


@router.get("/progress")
@reuses_connection
@fx_scoped
def get_progress(
    benchmark: str = Query(
        DEFAULT_BENCHMARK, description="Benchmark ticker for the yearly comparison"
    ),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Contributions vs growth, yearly/monthly returns (nominal and real),
    latent tax, savings rate and emergency-fund cover.

    See ``portf_manager/services/progress.py``. Each block degrades on its
    own: missing inflation data leaves the real figures null with a note,
    missing bank statements leave the savings block null.
    """
    fx_on = _fx_on_db(db)
    today = date.today()
    perf = compute_performance(db, _fx, fx_on)
    perf.pop("cash_flows")
    txs = [t for t in db.get_all_transactions() if t.get("transaction_date")]
    eur_txs = to_eur_transactions(txs, fx_on)
    snapshots = db.get_snapshots(limit=100_000)
    # Returns (calendar years, months, the real IRR) leave out the portfolios
    # marked "leave out of performance"; contributions and latent tax don't.
    scope = performance_series(db, fx_on, transactions=txs)
    returns_perf = perf
    if scope["excluded_ids"]:
        returns_perf = compute_performance(
            db, _fx, fx_on, exclude_portfolio_ids=scope["excluded_ids"]
        )
        returns_perf.pop("cash_flows")

    out: dict = {
        "contributions": contributions_vs_growth(
            eur_txs, snapshots, perf["current_value_eur"], today
        ),
        "income_eur": perf["income_eur"],
        "notes": [],
        "excluded_portfolios": scope["excluded"],
    }

    # Calendar years, with the benchmark and inflation over the same windows.
    cal = calendar_returns(scope["snapshots"], scope["realised"], today)
    info = benchmark_info(benchmark)
    closes: list = []
    if cal["years"]:
        try:
            closes, info = _benchmark_closes_eur(
                db, benchmark, date.fromisoformat(cal["years"][0]["start"])
            )
        except HTTPException:
            raise
        except Exception as e:
            logger.warning(f"Benchmark fetch failed: {e}")
            out["notes"].append("Benchmark prices unavailable.")
    first_month = perf["inception_date"] or (
        cal["years"][0]["start"] if cal["years"] else None
    )
    index = (
        inflation.hicp_index(db, date.fromisoformat(first_month[:10]))
        if first_month
        else None
    )
    if first_month and not index:
        out["notes"].append(
            "Inflation data (ECB) unavailable, so real returns are not shown."
        )
    this_month = today.strftime("%Y-%m")
    for row in cal["years"]:
        row["benchmark_return_pct"] = window_return(closes, row["start"], row["end"])
        row["inflation_pct"] = row["real_return_pct"] = None
        if index:
            # Match the return's window by month: from the month before it
            # starts (Dec of the prior year for a full year) to its end.
            sy, sm = int(row["start"][:4]), int(row["start"][5:7])
            if sy < row["year"]:
                base = f"{row['year'] - 1}-12"
            else:
                base = f"{sy - 1}-12" if sm == 1 else f"{sy}-{sm - 1:02d}"
            pi = inflation.inflation_between(
                index, base, min(f"{row['year']}-12", this_month)
            )
            if pi is not None:
                row["inflation_pct"] = round(pi * 100, 2)
                row["real_return_pct"] = round(
                    inflation.real_return(row["return_pct"] / 100, pi) * 100, 2
                )
                row["inflation_to"] = inflation.latest_month(index, f"{row['year']}-12")
    out["calendar_years"] = cal["years"]
    out["monthly_returns"] = cal["months"]
    out["benchmark"] = benchmark
    out["benchmark_label"] = info["label"]

    # Real money-weighted return: IRR deflated by annualised inflation since
    # the month before the first trade.
    real = {
        "irr_pct": returns_perf["money_weighted_irr_pct"],
        "inflation_annual_pct": None,
        "real_irr_pct": None,
        "inflation_to": None,
        "source": inflation.SOURCE_LABEL,
    }
    if (
        index
        and returns_perf["inception_date"]
        and returns_perf["money_weighted_irr_pct"] is not None
    ):
        inc = date.fromisoformat(returns_perf["inception_date"])
        base = date(inc.year, inc.month, 1)
        base_month = (
            f"{base.year - 1}-12"
            if base.month == 1
            else f"{base.year}-{base.month - 1:02d}"
        )
        last = inflation.latest_month(index, this_month)
        pi = inflation.inflation_between(index, base_month, this_month)
        if pi is not None and last:
            n = (
                (int(last[:4]) - int(base_month[:4])) * 12
                + int(last[5:])
                - int(base_month[5:])
            )
            annual = (1 + pi) ** (12 / n) - 1
            real.update(
                inflation_annual_pct=round(annual * 100, 2),
                real_irr_pct=round(
                    inflation.real_return(
                        returns_perf["money_weighted_irr_pct"] / 100, annual
                    )
                    * 100,
                    2,
                ),
                inflation_to=last,
            )
    out["real"] = real

    # Latent tax: sell everything today on top of this year's savings base.
    assets = {a["id"]: a for a in db.get_all_assets(active_only=False)}
    positions, _ = compute_positions(txs)
    eur_positions, _ = compute_positions(eur_txs)
    open_positions = []
    for aid, pos in positions.items():
        if pos["quantity"] <= 0:
            continue
        asset = assets.get(aid) or {}
        row = db.get_latest_price(aid)
        price = float(row["price"]) if row else 0.0
        open_positions.append(
            {
                "value_eur": pos["quantity"]
                * price
                * _fx(asset.get("currency") or "EUR"),
                "cost_eur": eur_positions.get(aid, {}).get("cost", 0.0),
                "fund": is_fund_like(asset),
            }
        )
    ytd = current_year_savings_components(db)
    out["latent_tax"] = latent_tax(
        open_positions,
        ytd["realised_gain_eur"],
        ytd["dividend_income_eur"] + ytd["interest_income_eur"],
    )

    # Savings rate and emergency fund, from bank statements (EUR at today's
    # rate, the /spending/trend convention).
    start = date(today.year - 1, today.month, 1).isoformat()
    rows = [
        {
            "date": r["date"],
            "amount_eur": float(r["amount"]) * _fx(r.get("currency") or "EUR"),
            "category": r.get("category"),
        }
        for r in db.list_spending_transactions(start_date=start, is_transfer=False)
    ]
    out["savings"] = savings_and_buffer(rows, _cash_eur(db), today)
    return out


# ── Net-worth history ─────────────────────────────────────────────────────────


@router.get("/networth-history")
async def get_networth_history(
    db: Database = Depends(get_database), api_key_info: dict = Depends(_auth)
) -> dict:
    """Daily portfolio value vs invested-cost snapshots."""
    return {"snapshots": db.get_snapshots()}


@router.post("/snapshot")
def take_snapshot(
    db: Database = Depends(get_database), api_key_info: dict = Depends(_auth)
) -> dict:
    """Record today's portfolio value/cost snapshot (called by the price cron).

    Cost is the EUR cost basis at transaction-date rates, so it only changes
    when a trade lands — a currency move shows up as a change in value (a
    gain or loss), never as money moving in or out.
    """
    txs = [t for t in db.get_all_transactions() if t.get("transaction_date")]
    assets = {a["id"]: a for a in db.get_all_assets(active_only=False)}

    # No stored price → None: the position counts at cost, as in the backfill.
    def price_of(aid):
        row = db.get_latest_price(aid)
        return float(row["price"]) if row else None

    eur_txs = to_eur_transactions(txs, _fx_on_db(db))

    def currency_of(aid):
        return (assets.get(aid) or {}).get("currency") or "EUR"

    value, cost = portfolio_totals(txs, eur_txs, price_of, currency_of, _fx)
    today = date.today().isoformat()
    db.record_snapshot(today, round(value, 2), round(cost, 2))
    # Each portfolio's share of the day, from the same prices: performance
    # subtracts the ones marked "leave out of performance".
    db.record_snapshot_parts(
        today,
        _rounded_parts(
            portfolio_totals_by_portfolio(txs, eur_txs, price_of, currency_of, _fx)
        ),
    )
    return {
        "date": date.today().isoformat(),
        "total_value_eur": round(value, 2),
        "total_cost_eur": round(cost, 2),
        "history_repair": _heal_history(db),
    }


def _rounded_parts(parts: dict) -> dict:
    """``{portfolio_id: (value, cost)}`` rounded to the cent, as stored."""
    return {pid: (round(v, 2), round(c, 2)) for pid, (v, c) in parts.items()}


# app_settings key set once a backfill has written the per-portfolio parts
# for every stored day (schema v48). Until then the daily heal starts one.
SNAPSHOT_PARTS_READY_KEY = "snapshot_parts_ready"


def _heal_history(db) -> Optional[str]:
    """Start a history repair when past transactions changed since the last one.

    Called after the daily snapshot (the price cron). Returns the date the
    repair recomputes from, or None when there was nothing to do. Never
    raises: the snapshot itself was already recorded. ``PORTF_HISTORY_AUTOREPAIR=0``
    turns it off (the unit tests do, so no background thread outlives a test).

    Also starts a fill-only run (returns ``"parts"``) while the per-portfolio
    parts of older days have never been written (``snapshot_parts_ready``
    unset): it adds them next to the existing aggregate rows without
    rewriting those.
    """
    if os.getenv("PORTF_HISTORY_AUTOREPAIR", "1") == "0":
        return None
    try:
        dirty = db.get_history_dirty()
        if not dirty:
            if db.get_setting(SNAPSHOT_PARTS_READY_KEY):
                return None
            return "parts" if _start_backfill(db, force=False) else None
        if _start_backfill(db, force=False):
            return dirty["from"]
        return None
    except Exception as e:  # noqa: BLE001
        logger.warning(f"History repair not started: {e}")
        return None


# ── Historical net-worth backfill ──────────────────────────────────────────────
# Reconstructs daily snapshots from transactions + historical prices so the
# net-worth chart, period returns and risk metrics work from inception (not just
# from when the daily cron started). Runs in a background thread (it fetches
# per-asset price history) and only fills dates that don't already have a
# snapshot, so it never overwrites the accurate forward cron snapshots.
_BACKFILL: dict = {
    "running": False,
    "done": 0,
    "total": 0,
    "added": 0,
    "message": "",
    "error": None,
}


def _yf_symbol(asset: dict) -> str:
    """Yahoo ticker for *asset*, or "" when Yahoo must not be asked.

    Bond, cash and manual-price assets without an explicit ``ticker`` return
    "" (see ``price_updater.yahoo_priceable``): their symbols can match an
    unrelated Yahoo ticker.
    """
    if not yahoo_priceable(asset):
        return ""
    sym = asset.get("symbol", "")
    if asset.get("asset_type") == "crypto":
        yf_ticker, _ = _CRYPTO_YF_OVERRIDES.get(sym, (f"{sym}-EUR", "EUR"))
        return yf_ticker
    # Assets stored under an ISIN carry their Yahoo ticker separately.
    return asset.get("ticker") or sym


_BACKFILL_LOCK = threading.Lock()

# The backfill stores an asset's Yahoo closes from this many days before its
# first trade, so a period that starts just before a purchase is still priced.
PRICE_HISTORY_LEAD_DAYS = 31


def _start_backfill(db, force: bool = False) -> bool:
    """Start ``_run_backfill`` in a background thread unless one is running.

    Returns:
        True when a new run was started.
    """
    with _BACKFILL_LOCK:
        if _BACKFILL["running"]:
            return False
        _BACKFILL.update(running=True, error=None, done=0, added=0)
    threading.Thread(target=_run_backfill, args=(db, force), daemon=True).start()
    return True


def _run_backfill(db, force: bool = False) -> None:
    """Rebuild daily snapshots from transactions, stored and Yahoo prices.

    Prices: the app's own stored price for the day wins (it is what the daily
    cron recorded), then the Yahoo close, then the last earlier price of
    either kind; with none at all the position is valued at cost. Yahoo is
    asked only for market-traded, auto-priced assets (``yahoo_priceable``).
    Value uses the day's FX rate; cost uses each trade's own date (see
    ``performance.portfolio_totals``), the same as the live snapshot.

    Without *force* it fills missing days, and recomputes every day from the
    pending repair mark (``Database.mark_history_dirty``) on. The mark is
    cleared only after a successful run, and only if no newer mark arrived.
    """
    try:
        _BACKFILL.update(running=True, error=None, done=0, added=0)
        dirty = db.get_history_dirty()
        txs = [t for t in db.get_all_transactions() if t.get("transaction_date")]
        if not txs:
            db.set_setting(SNAPSHOT_PARTS_READY_KEY, date.today().isoformat())
            if dirty:
                db.clear_history_dirty(dirty["raw"])
            _BACKFILL.update(running=False, message="No transactions to backfill.")
            return

        def d10(s):
            return str(s)[:10]

        start_d = datetime.strptime(
            min(d10(t["transaction_date"]) for t in txs), "%Y-%m-%d"
        ).date()
        today = date.today()
        today_s = today.isoformat()
        aids = {t["asset_id"] for t in txs}
        first_trade: dict = {}
        for t in txs:
            day = d10(t["transaction_date"])
            if day < first_trade.get(t["asset_id"], "9999"):
                first_trade[t["asset_id"]] = day
        assets = {aid: db.get_asset(aid) for aid in aids}
        fx_on = _fx_on_db(db)
        eur_txs = to_eur_transactions(txs, fx_on)

        _BACKFILL.update(message="Fetching historical prices…", total=len(aids))
        hist: dict = {}
        for i, aid in enumerate(aids):
            a = assets[aid] or {}
            merged: dict[str, float] = {}
            try:
                yfsym = _yf_symbol(a)
                if not yfsym:
                    # Bond, cash or manual-price asset: stored prices only.
                    raise LookupError("not priced from Yahoo")
                ticker = yf.Ticker(yfsym)
                h = ticker.history(start=start_d, end=today + timedelta(days=1))
                # A failed currency lookup raises here, so the Yahoo history is
                # skipped and only stored prices are used: a pence series taken
                # as GBP would be 100x too high.
                gbx = ticker.fast_info.currency == "GBp"
                for idx, row in h.iterrows():
                    close = float(row["Close"])
                    # Yahoo leaves a day without a quote as NaN; taken as a
                    # price it would turn that day's whole snapshot into NaN.
                    if not math.isfinite(close) or close <= 0:
                        continue
                    merged[idx.date().isoformat()] = close / (100.0 if gbx else 1.0)
            except LookupError:
                merged = {}
            except Exception as e:
                merged = {}
                logger.warning(
                    "Snapshot backfill: Yahoo history skipped for asset %s: %s",
                    aid,
                    e,
                )
            # Keep the closes: attribution and any as-of view read ``prices``,
            # and without them a boundary before the first daily update is
            # valued at cost. Today is left to the price update.
            if merged:
                # From a month before the asset's first trade: earlier closes
                # value nothing and would only grow the table.
                keep_from = (
                    datetime.strptime(first_trade[aid], "%Y-%m-%d").date()
                    - timedelta(days=PRICE_HISTORY_LEAD_DAYS)
                ).isoformat()
                try:
                    db.add_missing_prices(
                        aid,
                        [
                            (ds, c)
                            for ds, c in merged.items()
                            if keep_from <= ds < today_s
                        ],
                    )
                except Exception as e:  # noqa: BLE001
                    logger.warning(
                        "Snapshot backfill: closes not stored for asset %s: %s",
                        aid,
                        e,
                    )
            for row in db.get_price_history(aid, start_date=start_d.isoformat()):
                if row.get("price") is not None:
                    merged[d10(row["price_date"])] = float(row["price"])
            hist[aid] = sorted(merged.items())
            _BACKFILL.update(done=i + 1)

        def price_asof(aid, dstr):
            # Return the last close on/before the date, or None if we have no
            # real price there (caller values the position at cost instead).
            price = None
            for ds, close in hist.get(aid, []):
                if ds <= dstr:
                    price = close
                else:
                    break
            return price

        existing = (
            set()
            if force
            else {d10(s["snapshot_date"]) for s in db.get_snapshots(limit=100_000)}
        )
        # Days that already have their per-portfolio parts (schema v48).
        parts_done = set() if force else db.get_snapshot_part_dates()
        if dirty:
            # Days from the repair mark on were written with an older trade set.
            existing = {ds for ds in existing if ds < dirty["from"]}
            parts_done = {ds for ds in parts_done if ds < dirty["from"]}
        _BACKFILL.update(message="Computing daily snapshots…")
        added = 0
        d = start_d
        while d <= today:
            dstr = d.isoformat()
            need_total = dstr not in existing
            need_parts = dstr not in parts_done
            if need_total or need_parts:
                day_txs = [t for t in txs if d10(t["transaction_date"]) <= dstr]
                day_eur = [t for t in eur_txs if d10(t["transaction_date"]) <= dstr]
                args = (
                    day_txs,
                    day_eur,
                    lambda aid: price_asof(aid, dstr),
                    lambda aid: (assets.get(aid) or {}).get("currency") or "EUR",
                    lambda cur: fx_on(cur, dstr),
                )
                if need_total:
                    value, cost = portfolio_totals(*args)
                    db.record_snapshot(dstr, round(value, 2), round(cost, 2))
                    added += 1
                    _BACKFILL.update(added=added)
                # A day whose aggregate row is kept (the cron's own) still
                # gets its parts, from the backfill's prices for that day.
                db.record_snapshot_parts(
                    dstr, _rounded_parts(portfolio_totals_by_portfolio(*args))
                )
            d += timedelta(days=1)
        db.set_setting(SNAPSHOT_PARTS_READY_KEY, date.today().isoformat())
        if dirty:
            db.clear_history_dirty(dirty["raw"])
        _BACKFILL.update(
            running=False, message=f"Backfilled {added} day(s) of history."
        )
    except Exception as e:  # noqa: BLE001
        logger.exception("Snapshot backfill failed")
        _BACKFILL.update(running=False, error=str(e))


@router.post("/backfill-snapshots")
async def backfill_snapshots(
    force: bool = Query(False, description="Recompute/overwrite existing snapshots"),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """Start a background reconstruction of historical net-worth snapshots."""
    if not _start_backfill(db, force):
        return {"status": "running", **_BACKFILL}
    return {"status": "started"}


@router.get("/backfill-status")
async def backfill_status(api_key_info: dict = Depends(_auth)):
    """Progress of the historical backfill (poll while running)."""
    return _BACKFILL


# ── Tax estimate ──────────────────────────────────────────────────────────────


@router.get("/tax-estimate")
def get_tax_estimate(
    year: Optional[int] = Query(None, description="Tax year (default current)"),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """Spanish IRPF savings-base estimate: realised gains + dividends YTD, unrealised, harvest candidates."""
    yr = year or date.today().year

    # Realised capital gains (FIFO, all portfolios, broken down per symbol) +
    # dividend/interest income at transaction-date FX. ONE pass: the legs and
    # the savings base they sum to come from the same computation, so they
    # can't drift apart. See services/analytics_service.py.
    components = current_year_savings_components(db, year=yr)
    realised_gain = components["realised_gain_eur"]
    realised_by_symbol = components["realised_by_symbol"]
    div_this_year = components["dividend_income_eur"]
    interest_this_year = components["interest_income_eur"]
    savings_base = components["savings_base_eur"]
    estimated_tax = irpf_savings_tax(savings_base)

    # Unrealised gains + tax-loss harvesting candidates
    positions, _ = _compute_positions(db)
    unrealised = 0.0
    harvest_candidates = []
    for aid, pos in positions.items():
        if pos["quantity"] <= 0:
            continue
        asset = db.get_asset(aid)
        if not asset:
            continue
        cur = asset.get("currency", "EUR")
        price_data = db.get_latest_price(aid)
        price = float(price_data["price"]) if price_data else 0.0
        value = pos["quantity"] * price
        gain = (value - pos["cost"]) * _fx(cur)
        unrealised += gain
        # currently at a loss → harvest candidate
        if gain < -1:
            harvest_candidates.append(
                {
                    "symbol": asset["symbol"],
                    "name": asset.get("name", asset["symbol"]),
                    "quantity": round(pos["quantity"], 4),
                    "unrealised_loss_eur": round(gain, 2),
                }
            )

    harvest_candidates.sort(key=lambda x: x["unrealised_loss_eur"])

    return {
        "year": yr,
        "realised_gain_eur": round(realised_gain, 2),
        "realised_by_symbol": realised_by_symbol,
        "dividend_income_eur": round(div_this_year, 2),
        "interest_income_eur": round(interest_this_year, 2),
        "savings_base_eur": round(savings_base, 2),
        "estimated_tax_eur": estimated_tax,
        "unrealised_gain_eur": round(unrealised, 2),
        "harvest_candidates": harvest_candidates,
        "note": "Spanish IRPF base del ahorro estimate. Realised gains use FIFO. Not tax advice.",
    }


@router.get("/tax-optimizer")
def get_tax_optimizer(
    year: Optional[int] = Query(None),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Year-end tax optimisation: realised gains + income this year, the losses
    you could still harvest (flagging recent buys that trip Spain's 2-month
    rule), and the estimated tax saved by harvesting them. Informational only."""
    from portf_manager.services.year_end_tax import compute_year_end_tax

    return compute_year_end_tax(db, year)


class ForeignDeclarationBody(BaseModel):
    """What was declared for one block of assets abroad."""

    value_eur: float = Field(..., ge=0, description="Value declared, in EUR")
    filed_on: Optional[date] = Field(None, description="Day the form was filed")
    note: Optional[str] = Field(None, max_length=500)


ForeignBlock = Literal["accounts", "securities", "crypto"]


@router.get("/foreign-assets")
@reuses_connection
def get_foreign_assets(
    year: Optional[int] = Query(None, ge=1990),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Assets held outside Spain per block (accounts, securities, crypto), with
    the 31 December value, the Q4 average of accounts and whether Modelo 720 or
    721 is due. The current year is the position to date. Informational only."""
    from portf_manager.services.foreign_assets import compute_foreign_assets

    try:
        return compute_foreign_assets(
            db, year, fx_on=lambda cur, day: _fx_on(db, cur, day)
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@router.put("/foreign-assets/declarations/{year}/{block}")
def put_foreign_declaration(
    year: int,
    block: ForeignBlock,
    body: ForeignDeclarationBody,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Record what was declared for a year and block: the baseline of the
    20,000 EUR re-filing rule in later years. Replaces an earlier record."""
    filed_on = body.filed_on.isoformat() if body.filed_on else None
    db.upsert_foreign_declaration(year, block, body.value_eur, filed_on, body.note)
    return {
        "year": year,
        "block": block,
        "value_eur": body.value_eur,
        "filed_on": filed_on,
        "note": body.note,
    }


@router.delete("/foreign-assets/declarations/{year}/{block}", status_code=204)
def delete_foreign_declaration(
    year: int,
    block: ForeignBlock,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Remove a recorded declaration."""
    if not db.delete_foreign_declaration(year, block):
        raise HTTPException(status_code=404, detail="No declaration recorded")
    return Response(status_code=204)


# ── Diversification & Risk ─────────────────────────────────────────────────────


@router.get("/diversification")
def get_diversification(
    db: Database = Depends(get_database), api_key_info: dict = Depends(_auth)
):
    """Exposure breakdown with funds looked through, plus concentration.

    Defined as a sync handler (not async) so FastAPI runs it in a threadpool:
    the per-holding yfinance lookups for direct holdings are blocking and would
    freeze the event loop if awaited inline.

    The computation lives in ``portf_manager.services.exposure`` so this and
    Portfolio Health cannot drift apart.
    """
    from portf_manager.services.exposure import compute_exposure

    result = compute_exposure(db, fx=_fx)
    # The per-fund list is an input to fund-overlap, not part of this view.
    result.pop("funds", None)
    return result


@router.get("/fund-overlap")
def get_fund_overlap(
    db: Database = Depends(get_database), api_key_info: dict = Depends(_auth)
) -> dict:
    """Held funds that hold the same thing — same index family, or nested."""
    from portf_manager.services.exposure import compute_exposure, find_fund_overlaps

    result = compute_exposure(db, fx=_fx)
    total = result["total_value_eur"]
    return {
        "groups": find_fund_overlaps(result["funds"], total),
        "total_value_eur": total,
    }


@router.get("/drawdown")
def get_drawdown(
    window: str = Query(
        "all", pattern="^(all|1y)$", description="all history, or trailing 1y"
    ),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """How far below its earlier high the portfolio was on each day.

    The daily series behind ``max_drawdown_pct`` of ``/analytics/risk``: same
    snapshots, same flow adjustment, same portfolios left out. Also the peak
    the worst fall started from, its low, and the day it was made good.
    """
    from portf_manager.services.perf_scope import performance_series
    from portf_manager.services.risk_metrics import drawdown_series

    scope = performance_series(db, _fx_on_db(db))
    out = drawdown_series(scope["snapshots"], scope["realised"], window=window)
    out["excluded_portfolios"] = scope["excluded"]
    return out


@router.get("/risk")
def get_risk(
    benchmark: str = Query(
        DEFAULT_BENCHMARK, description="Benchmark ticker for beta/alpha"
    ),
    window: str = Query(
        "all", pattern="^(all|1y)$", description="all history, or trailing 1y"
    ),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Drawdowns, volatility, Sharpe, Sortino, Calmar, Beta, Alpha from snapshots.

    Computed from flow-adjusted (time-weighted) daily returns, so buys, sells and
    late imports don't count as gains or losses. Sharpe, Sortino and alpha are
    in excess of the average €STR over the window. The benchmark is converted
    to EUR, and beta/alpha come from **weekly** returns: daily returns of a
    calendar-daily portfolio and a trading-day index that closes hours later
    don't line up, which biases a daily beta towards zero. See
    ``portf_manager/services/risk_metrics.py``.
    """
    metrics = compute_portfolio_risk(db, _fx_on_db(db), window=window)
    returns = metrics.pop("returns")
    info = benchmark_info(benchmark)
    metrics.update(
        beta=None,
        alpha_pct=None,
        benchmark=benchmark,
        benchmark_label=info["label"],
        benchmark_total_return=info["total_return"],
        beta_observations=0,
    )
    metrics["benchmark_return_pct"] = None
    metrics["benchmark_annualised_return_pct"] = None
    metrics["snapshots_used"] = len(returns) + 1 if returns else 0
    if not returns:
        return metrics

    try:
        start_d = date.fromisoformat(metrics["start_date"])
        bench_data, info = _benchmark_closes_eur(db, benchmark, start_d)
        metrics.update(
            benchmark_label=info["label"], benchmark_total_return=info["total_return"]
        )
        # The same measure as the Performance card's windows: the value on
        # the start day to the last close on or before the end day.
        bench_ret = benchmark_return_from(
            bench_data, metrics["start_date"], metrics["end_date"]
        )
        bench_data = [
            (d, p)
            for d, p in bench_data
            if metrics["start_date"] <= d <= metrics["end_date"]
        ]

        if bench_ret is not None and len(bench_data) >= 2:
            growth = 1 + bench_ret / 100
            metrics["benchmark_return_pct"] = bench_ret
            bench_annual = None
            if metrics["annualised_return_pct"] is not None:
                bench_annual = growth ** (365.25 / metrics["history_days"]) - 1
                metrics["benchmark_annualised_return_pct"] = round(
                    bench_annual * 100, 2
                )

            port_w = weekly_from_daily(returns)
            bench_w = weekly_from_closes(bench_data)
            weeks = sorted(set(port_w) & set(bench_w))
            metrics["beta_observations"] = len(weeks)
            ann = metrics["annualised_return_pct"]
            metrics["beta"], metrics["alpha_pct"] = compute_beta_alpha(
                [port_w[w] for w in weeks],
                [bench_w[w] for w in weeks],
                ann / 100 if ann is not None else None,
                bench_annual,
                risk_free=(metrics.get("risk_free_rate_pct") or 0.0) / 100,
            )
    except HTTPException:
        raise
    except Exception as e:
        logger.warning(f"Beta/alpha computation failed: {e}")

    return metrics


# ── Fees & Costs ───────────────────────────────────────────────────────────────


@router.get("/fees")
def get_fees(
    db: Database = Depends(get_database), api_key_info: dict = Depends(_auth)
) -> dict:
    """Total fees + tax by broker/portfolio, fee drag as % of invested."""
    by_portfolio: dict[str, dict] = {}
    total_fees = total_tax = total_invested = 0.0

    portfolios = {p["id"]: p["name"] for p in db.get_all_portfolios()}

    for tx in db.get_all_transactions():
        asset = db.get_asset(tx["asset_id"])
        cur = asset.get("currency", "EUR") if asset else "EUR"
        fx = _fx(cur)
        fees = float(tx.get("fees") or 0) * fx
        tax = float(tx.get("tax") or 0) * fx
        pid = tx.get("portfolio_id")
        pname = portfolios.get(pid, "Unassigned")
        if pname not in by_portfolio:
            by_portfolio[pname] = {
                "fees_eur": 0.0,
                "tax_eur": 0.0,
                "invested_eur": 0.0,
                "tx_count": 0,
            }
        by_portfolio[pname]["fees_eur"] += fees
        by_portfolio[pname]["tax_eur"] += tax
        by_portfolio[pname]["tx_count"] += 1
        total_fees += fees
        total_tax += tax
        if tx["transaction_type"].lower() == "buy":
            invested = float(tx["total_amount"] or 0) * fx
            by_portfolio[pname]["invested_eur"] += invested
            total_invested += invested

    for p in by_portfolio.values():
        p["fees_eur"] = round(p["fees_eur"], 2)
        p["tax_eur"] = round(p["tax_eur"], 2)
        p["invested_eur"] = round(p["invested_eur"], 2)
        p["fee_drag_pct"] = (
            round(p["fees_eur"] / p["invested_eur"] * 100, 3)
            if p["invested_eur"] > 0
            else 0
        )

    from portf_manager.services.ongoing_charges import compute_ongoing_charges

    return {
        "total_fees_eur": round(total_fees, 2),
        "total_tax_eur": round(total_tax, 2),
        "total_invested_eur": round(total_invested, 2),
        "ongoing_charges": compute_ongoing_charges(db, fx=_fx),
        "fee_drag_pct": (
            round(total_fees / total_invested * 100, 3) if total_invested > 0 else 0
        ),
        "by_broker": dict(
            sorted(by_portfolio.items(), key=lambda x: -x[1]["fees_eur"])
        ),
    }


# ── Tax report: per-lot realised gains + withholding ──────────────────────────


def _build_tax_report_data(db, yr: int, fx_on=None, strict: bool = False) -> dict:
    """Per-lot realised gains (FIFO) + dividend withholding summary for a year.

    Pure data builder shared by the JSON endpoint and the PDF export below —
    see the "One implementation backs both" convention used elsewhere in this
    module (e.g. ``compute_exposure``) so the two representations can't drift.
    Reuses the FIFO engine in TaxCalculator. Amounts are in each transaction's
    own currency as stored; withholding sums the per-transaction ``tax`` field.
    ``fx_on`` overrides the transaction-date FX lookup; ``strict`` re-raises a
    failed FIFO calculation instead of returning no lots.
    """
    start = date(yr, 1, 1)
    end = date(yr, 12, 31)

    calc = TaxCalculator(db)
    lots = []
    total_gain_eur = 0.0
    # Build symbol → name and currency lookups once.
    all_assets = db.get_all_assets()
    asset_names: dict[str, str] = {
        a["symbol"]: a.get("name", "") or "" for a in all_assets if a.get("symbol")
    }
    asset_currencies: dict[str, str] = {
        a["symbol"]: (a.get("currency") or "EUR").upper()
        for a in all_assets
        if a.get("symbol")
    }
    try:
        report = calc.calculate_tax_report(user_id=1, start_date=start, end_date=end)
        for symbol, txns in report.items():
            currency = asset_currencies.get(symbol, "EUR")
            for t in txns:
                # TaxTransaction uses sell_quantity / sell_amount / purchase_amount
                qty = float(getattr(t, "sell_quantity", 0) or 0)
                proceeds = float(getattr(t, "sell_amount", 0) or 0)
                cost_basis = float(getattr(t, "purchase_amount", 0) or 0)
                gain = float(getattr(t, "gain_loss", 0) or 0)
                # IRPF: proceeds at sell-date FX, cost at purchase-date FX; the
                # FX gain/loss is part of the taxable result.
                proceeds_eur, cost_basis_eur = _lot_eur_amounts(db, currency, t, fx_on)
                gain_eur = proceeds_eur - cost_basis_eur
                total_gain_eur += gain_eur
                lots.append(
                    {
                        "symbol": symbol,
                        "name": asset_names.get(symbol, ""),
                        "sell_date": str(getattr(t, "sell_date", "")),
                        "purchase_date": str(getattr(t, "purchase_date", "")),
                        "quantity": qty,
                        "currency": currency,
                        "proceeds": round(proceeds, 2),
                        "cost_basis": round(cost_basis, 2),
                        "gain_loss": round(gain, 2),
                        "proceeds_eur": round(proceeds_eur, 2),
                        "cost_basis_eur": round(cost_basis_eur, 2),
                        "gain_loss_eur": round(gain_eur, 2),
                        "holding_days": getattr(t, "holding_period_days", None),
                    }
                )
    except Exception as e:
        if strict:
            raise
        logger.warning(f"Tax report failed: {e}")

    lots.sort(key=lambda x: x["sell_date"])

    # Dividend/interest withholding converted to EUR via per-transaction currency.
    dividends_gross_eur, dividend_wh_eur, interest_wh_eur = _year_withholding_eur(
        db, db.get_all_transactions(), start, end
    )

    return {
        "year": yr,
        "realised_lots": lots,
        "realised_gain_total": round(total_gain_eur, 2),
        "lot_count": len(lots),
        "dividends_gross_eur": round(dividends_gross_eur, 2),
        "dividend_withholding_eur": round(dividend_wh_eur, 2),
        "interest_withholding_eur": round(interest_wh_eur, 2),
        "note": (
            "FIFO realised gains converted to EUR at transaction-date FX "
            "(proceeds at sell-date, cost at purchase-date). Withholding is "
            "the tax already paid at source on dividends and interest."
        ),
    }


@router.get("/tax-report")
def get_tax_report(
    year: Optional[int] = Query(None, description="Tax year (default current)"),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Per-lot realised gains (FIFO) + dividend withholding summary for a year."""
    yr = year or date.today().year
    return _build_tax_report_data(db, yr)


def _today() -> date:
    """Today's date; a seam so tests can pin the antiaplicación reference day."""
    return date.today()


@router.get("/wash-sale")
def get_wash_sale(
    symbol: Optional[str] = Query(None, description="Check a single ticker/ISIN"),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Spanish antiaplicación check (art. 33.5 LIRPF) as of today.

    Runs the tax-report FIFO for last year and this year (strict: a failed
    calculation is a 503, never "nothing blocked") and classifies the realised
    loss lots, the repurchases and the current holdings with
    ``wash_sale.analyse``. Returns ``blocked``, ``no_rebuy`` and ``recent_buys``
    with ISO date strings.
    """
    from portf_manager.services.wash_sale import analyse
    from .portfolios import get_holdings

    today = _today()
    lots: list = []
    for yr in (today.year - 1, today.year):
        try:
            lots.extend(_build_tax_report_data(db, yr, strict=True)["realised_lots"])
        except Exception as e:
            raise HTTPException(
                status_code=503, detail=f"tax report {yr} failed: {e}"
            ) from e
    try:
        assets = {a["symbol"]: a for a in db.get_all_assets() if a.get("symbol")}
        holdings = get_holdings(portfolio_id=None, database=db)["holdings"]
        return analyse(lots, db.get_all_transactions(), assets, today, symbol, holdings)
    except Exception as e:
        raise HTTPException(
            status_code=503, detail=f"wash-sale analysis failed: {e}"
        ) from e


@router.get("/tax-report/pdf")
def get_tax_report_pdf(
    year: Optional[int] = Query(None, description="Tax year (default current)"),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Filing-ready Spanish IRPF tax report as a PDF.

    Same data as ``GET /tax-report`` (so the two can't disagree), plus the
    savings-base estimated tax from ``current_year_savings_components`` /
    ``irpf_savings_tax`` — the same numbers the Tax Estimate tab shows.
    """
    from portf_manager.services.pdf_reports import build_tax_report_pdf

    yr = year or date.today().year
    data = _build_tax_report_data(db, yr)

    try:
        components = current_year_savings_components(db, year=yr)
        estimated_tax = {
            "savings_base_eur": round(components["savings_base_eur"], 2),
            "estimated_tax_eur": irpf_savings_tax(components["savings_base_eur"]),
        }
    except Exception as e:
        logger.warning(f"Tax report PDF: savings-base estimate failed: {e}")
        estimated_tax = None

    pdf_bytes = build_tax_report_pdf(data, estimated_tax)
    filename = f"irpf_tax_report_{yr}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )


# Extra days a mutual fund's latest price may be old before it counts as stale.
FUND_NAV_LAG_DAYS = 3


def compute_data_freshness(db: Database, stale_days: int = 4) -> dict:
    """Freshness of the stored prices behind every value / gain figure.

    Shared by ``GET /analytics/data-freshness`` and the chat's
    ``get_diagnostics`` tool. Reports the last fetch time, the market date
    prices are "as of", and the held auto-priced assets whose price is older
    than ``stale_days`` or missing altogether. Manual-price assets
    (``auto_price=0``) are excluded from the stale check.
    """
    # An asset and a price read per held asset, plus the history check: one
    # shared connection instead of one per read.
    reuse = getattr(db, "reuse_connection", None)
    with reuse() if callable(reuse) else nullcontext():
        return _compute_data_freshness(db, stale_days)


def _compute_data_freshness(db: Database, stale_days: int) -> dict:
    """The body of :func:`compute_data_freshness`."""
    positions, _ = _compute_positions(db)
    held_ids = [aid for aid, d in positions.items() if d["quantity"] > 0]

    today = date.today()
    # Most recent fetch time (prices.created_at) and market date (price_date).
    last_refresh = None
    prices_as_of = None
    stale = []
    checked = 0

    for aid in held_ids:
        asset = db.get_asset(aid)
        if not asset:
            continue
        auto = bool(asset.get("auto_price", 1))
        price_data = db.get_latest_price(aid)

        if not price_data:
            # Held but never priced (e.g. an ISIN/P2P asset with no Yahoo data).
            if auto:
                stale.append(
                    {
                        "symbol": asset.get("symbol", ""),
                        "name": asset.get("name", ""),
                        "price_date": None,
                        "age_days": None,
                        "reason": "no price data",
                    }
                )
            continue

        checked += 1
        created = price_data.get("created_at")
        if created and (last_refresh is None or str(created) > str(last_refresh)):
            last_refresh = created
        pdate = price_data.get("price_date")
        if pdate and (prices_as_of is None or str(pdate) > str(prices_as_of)):
            prices_as_of = pdate

        if not auto:
            continue
        try:
            d = datetime.strptime(str(pdate)[:10], "%Y-%m-%d").date()
        except (ValueError, TypeError):
            continue
        age = (today - d).days
        # A fund's value is published about two trading days late and is
        # stored under its own day, so a fund gets that much more time.
        allowed = stale_days + (
            FUND_NAV_LAG_DAYS if asset.get("asset_type") == "mutual_fund" else 0
        )
        if age > allowed:
            stale.append(
                {
                    "symbol": asset.get("symbol", ""),
                    "name": asset.get("name", ""),
                    "price_date": str(pdate)[:10],
                    "age_days": age,
                    "reason": "stale price",
                }
            )

    # SQLite CURRENT_TIMESTAMP is UTC "YYYY-MM-DD HH:MM:SS".
    refresh_age_hours = None
    if last_refresh:
        try:
            dt = datetime.strptime(str(last_refresh)[:19], "%Y-%m-%d %H:%M:%S")
            refresh_age_hours = round(
                (datetime.utcnow() - dt).total_seconds() / 3600.0, 1
            )
        except ValueError:
            pass

    # Worst offenders first; "no price" rows (age_days None) sort to the end.
    stale.sort(key=lambda x: (x["age_days"] is None, -(x["age_days"] or 0)))

    return {
        "last_refresh": str(last_refresh) if last_refresh else None,
        "refresh_age_hours": refresh_age_hours,
        "prices_as_of": str(prices_as_of)[:10] if prices_as_of else None,
        "stale_days_threshold": stale_days,
        "checked": checked,
        "stale_count": len(stale),
        "stale": stale,
        "history": history_consistency(db),
    }


def history_consistency(db: Database) -> Optional[dict]:
    """Read-only check of the stored daily snapshot history.

    Counts days whose stored cost differs from the cost recomputed from the
    current transactions by more than 1 % (written before a later import or
    edit), days missing in the series, and the pending repair mark. None when
    the check itself fails (it must never break the freshness report).
    """
    try:
        txs = [t for t in db.get_all_transactions() if t.get("transaction_date")]
        out = snapshot_history_check(
            db.get_snapshots(limit=100_000),
            txs,
            to_eur_transactions(txs, _fx_on_db(db)),
        )
        dirty = db.get_history_dirty()
        out["repair_pending_from"] = dirty["from"] if dirty else None
        return out
    except Exception as e:  # noqa: BLE001
        logger.warning(f"Snapshot history check failed: {e}")
        return None


@router.get("/data-freshness")
def get_data_freshness(
    stale_days: int = Query(
        4,
        description=(
            "Flag held auto-priced assets whose latest price is older than this "
            "many calendar days (4 covers a normal weekend)."
        ),
    ),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Freshness of the external price data behind value / gain-loss figures.

    Reports when prices were last fetched, the market date they are 'as of',
    and any currently-held auto-priced assets whose price has gone stale (or was
    never available). Manual-price assets (auto_price=0) are excluded from the
    stale check since their prices are intentionally hand-maintained.
    ``history`` adds a read-only consistency check of the daily snapshots.
    Plain ``def``: the check may look up historical FX rates.
    """
    return compute_data_freshness(db, stale_days)


@router.get("/update-runs")
async def get_update_runs(
    limit: int = Query(20, ge=1, le=100, description="Max runs to return."),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """Recent price-update runs (timings, success/skip/error counts, symbols).

    Powers the Diagnostics page's update-history table so the daily cron's
    outcome — which assets were skipped and why prices may be stale — is
    visible in the app instead of being lost to the cron's stdout.
    """
    return {"runs": db.get_price_update_runs(limit=limit)}


class UpdateRunIn(BaseModel):
    """Outcome of one price-update run, posted by the CLI in server mode."""

    started_at: str
    duration_seconds: float = 0.0
    updated_count: int = 0
    skipped_count: int = 0
    error_count: int = 0
    skipped_symbols: list[str] = []
    error_symbols: list[str] = []
    api_errors: list[str] = []
    source: str = "cron"


@router.post("/update-runs")
async def record_update_run(
    run: UpdateRunIn,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """Persist a price-update run (server-mode path for the CLI cron)."""
    run_id = db.record_price_update_run(
        started_at=run.started_at,
        duration_seconds=run.duration_seconds,
        updated_count=run.updated_count,
        skipped_count=run.skipped_count,
        error_count=run.error_count,
        skipped_symbols=run.skipped_symbols,
        error_symbols=run.error_symbols,
        api_errors=run.api_errors,
        source=run.source,
    )
    return {"id": run_id}


# ── On-demand Price Update ───────────────────────────────────────────────────

_price_update_lock = threading.Lock()
_price_update_state: dict = {"running": False, "started_at": None}


@router.post("/trigger-price-update")
def trigger_price_update(
    symbols: Optional[list[str]] = Query(
        None, description="Only these symbols; default every auto-priced asset."
    ),
    source: Literal["api", "cron", "manual"] = Query(
        "api", description="Label stored on the run record."
    ),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """Start a background price update for all (or the given) auto-priced assets.

    The CLI in server mode delegates its whole run here: the updater needs the
    real Database (the price guard reads and writes app_settings and app_logs),
    which the CLI's HTTP client is not.

    Returns 409 if an update is already in progress.
    """
    from portf_manager.services.price_updater import run_price_update

    with _price_update_lock:
        if _price_update_state["running"]:
            raise HTTPException(
                status_code=409, detail="Price update already in progress"
            )
        _price_update_state["running"] = True
        started_at = datetime.now().isoformat()
        _price_update_state["started_at"] = started_at

    def _run() -> None:
        try:
            run_price_update(db, symbols=symbols, source=source)
        finally:
            with _price_update_lock:
                _price_update_state["running"] = False

    t = threading.Thread(target=_run, daemon=True)
    t.start()
    return {"status": "started", "started_at": started_at}


@router.get("/price-update-status")
def price_update_status(
    api_key_info: dict = Depends(_auth),
) -> dict:
    """Check whether a background price update is currently running."""
    with _price_update_lock:
        return {
            "running": _price_update_state["running"],
            "started_at": _price_update_state["started_at"],
        }


# ── Stress Testing ───────────────────────────────────────────────────────────


@router.get("/stress-test")
def stress_test(
    scenario: Optional[str] = Query(None),
    from_date: Optional[str] = Query(None, alias="from"),
    to_date: Optional[str] = Query(None, alias="to"),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Stress test portfolio against a historical crash scenario or custom date range.

    Pass ``scenario`` (one of: 2008, 2020, 2022, dotcom) OR both ``from`` and
    ``to`` (YYYY-MM-DD) for a custom period. Results for preset scenarios are
    cached 7 days; custom queries run live.
    """
    if scenario is not None and scenario not in _STRESS_SCENARIOS:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown scenario '{scenario}'. Valid: {list(_STRESS_SCENARIOS)}",
        )

    if scenario and scenario in _STRESS_SCENARIOS:
        meta = _STRESS_SCENARIOS[scenario]
        from_str = meta["from_date"]
        to_str = meta["to_date"]
        label = meta["label"]
        scenario_key = scenario
    elif from_date and to_date:
        try:
            fd = datetime.strptime(from_date, "%Y-%m-%d").date()
            td = datetime.strptime(to_date, "%Y-%m-%d").date()
        except ValueError:
            raise HTTPException(status_code=400, detail="Dates must be YYYY-MM-DD.")
        if td <= fd:
            raise HTTPException(
                status_code=400, detail="End date must be after start date."
            )
        from_str = from_date
        to_str = to_date
        label = f"{from_date} to {to_date}"
        scenario_key = "custom"
    else:
        raise HTTPException(
            status_code=400,
            detail="Provide 'scenario' or both 'from' and 'to' query parameters.",
        )

    preset_fallbacks = _STRESS_FALLBACKS.get(scenario_key, _STRESS_FALLBACKS["2008"])

    def _compute() -> dict:
        positions, _ = _compute_positions(db)
        assets_by_id = {a["id"]: a for a in db.get_all_assets(active_only=False)}

        if scenario_key == "custom":
            sp500_ret = _get_ticker_return("^GSPC", from_str, to_str)
            equity_fb = sp500_ret if sp500_ret is not None else -30.0
            active_fallbacks: dict[str, float] = {
                "stock": equity_fb,
                "etf": equity_fb,
                "index": equity_fb,
                "mutual_fund": round(equity_fb * 0.8, 2),
                "bond": 0.0,
                "crypto": round(equity_fb * 1.5, 2),
                "commodity": 0.0,
                "cash": 0.0,
            }
        else:
            active_fallbacks = preset_fallbacks

        assets_out = []
        total_current = 0.0
        total_stressed = 0.0

        for aid, pos in positions.items():
            if pos["quantity"] <= 0:
                continue
            asset = assets_by_id.get(aid)
            if not asset:
                continue
            cur = asset.get("currency", "EUR")
            price_data = db.get_latest_price(aid)
            price = float(price_data["price"]) if price_data else 0.0
            current_value_eur = pos["quantity"] * price * _fx(cur)
            if current_value_eur <= 0:
                continue

            sym = _yf_symbol(asset)
            hist_ret: float | None = None
            data_source = "fallback"
            if sym:
                hist_ret = _get_ticker_return(sym, from_str, to_str)
                if hist_ret is not None:
                    data_source = "yfinance"

            if hist_ret is None:
                asset_type = asset.get("asset_type", "stock")
                hist_ret = active_fallbacks.get(
                    asset_type, active_fallbacks.get("stock", -30.0)
                )

            stressed_value_eur = current_value_eur * (1 + hist_ret / 100)
            loss_eur = stressed_value_eur - current_value_eur
            total_current += current_value_eur
            total_stressed += stressed_value_eur

            assets_out.append(
                {
                    "symbol": asset.get("symbol", ""),
                    "name": asset.get("name", ""),
                    "asset_type": asset.get("asset_type", ""),
                    "current_value_eur": round(current_value_eur, 2),
                    "historical_return_pct": round(hist_ret, 2),
                    "stressed_value_eur": round(stressed_value_eur, 2),
                    "loss_eur": round(loss_eur, 2),
                    "data_source": data_source,
                }
            )

        assets_out.sort(key=lambda a: a["loss_eur"])
        total_loss = total_stressed - total_current
        total_loss_pct = (
            (total_loss / total_current * 100) if total_current > 0 else 0.0
        )

        return {
            "scenario": scenario_key,
            "label": label,
            "from_date": from_str,
            "to_date": to_str,
            "portfolio_current_value_eur": round(total_current, 2),
            "portfolio_stressed_value_eur": round(total_stressed, 2),
            "total_loss_eur": round(total_loss, 2),
            "total_loss_pct": round(total_loss_pct, 2),
            "assets": assets_out,
        }

    if scenario_key != "custom":
        return cached(db, f"stress:{scenario_key}", 7 * 24 * 3600, _compute)
    return _compute()


# ── Data Quality ──────────────────────────────────────────────────────────────


@router.get("/dq/reconciliation")
def dq_reconciliation(
    db: Database = Depends(get_database), api_key_info: dict = Depends(_auth)
) -> dict:
    """Per-portfolio cash reconciliation.

    Computes the 'implied cash' each portfolio should hold at the broker
    (deposits − withdrawals − buy costs + sell proceeds + dividends + interest)
    and the current invested value from stored prices. Both figures are EUR.
    The caller compares implied_cash against the broker's cash balance.

    Plain ``def`` because _fx() may make a blocking yfinance call for
    non-EUR assets.
    """
    portfolios = db.get_all_portfolios()
    result = []
    cash_findings = []
    fx_on = _fx_on_db(db)
    actual_by_pid = broker_cash.actual_cash(db, fx_on)

    for p in portfolios:
        pid = p["id"]
        txns = db.get_all_transactions(portfolio_id=pid)
        bookings = db.get_all_bookings(portfolio_id=pid)

        deposits = sum(
            float(b["amount"] or 0) * fx_on(b.get("currency") or "EUR", b["date"])
            for b in bookings
            if b["action"] == "Deposit"
        )
        withdrawals = sum(
            float(b["amount"] or 0) * fx_on(b.get("currency") or "EUR", b["date"])
            for b in bookings
            if b["action"] == "Withdrawal"
        )
        net_bookings = deposits - withdrawals

        buy_costs = 0.0
        sell_proceeds = 0.0
        dividend_income_total = 0.0
        interest_income_total = 0.0
        for tx in txns:
            # total_amount is in the trade's own currency; a USD or SEK trade
            # added as euros made a broker's implied cash thousands off.
            amt = amount_eur(tx, fx_on)
            tx_type = tx["transaction_type"]
            if tx_type == "buy":
                buy_costs += amt
            elif tx_type == "sell":
                sell_proceeds += amt
            elif tx_type == "dividend":
                dividend_income_total += amt
            elif tx_type == "interest":
                interest_income_total += amt

        implied_cash = (
            net_bookings
            - buy_costs
            + sell_proceeds
            + dividend_income_total
            + interest_income_total
        )

        # Invested value: held quantity × latest stored price (EUR-converted).
        # Falls back to cost basis when no price is stored.
        positions, _ = native_positions(db, txns)
        invested_value = 0.0
        for asset_id_key, pos in positions.items():
            if pos["quantity"] <= 0:
                continue
            price_data = db.get_latest_price(asset_id_key)
            asset = db.get_asset(asset_id_key)
            currency = (asset.get("currency") or "EUR") if asset else "EUR"
            if price_data and price_data.get("price"):
                price = float(price_data["price"])
                invested_value += pos["quantity"] * price * _fx(currency)
            else:
                invested_value += pos["cost"] * _fx(currency)

        row = {
            "portfolio_id": pid,
            "portfolio_name": p["name"],
            "account_type": p.get("account_type") or "brokerage",
            "net_bookings": round(net_bookings, 2),
            "buy_costs": round(buy_costs, 2),
            "sell_proceeds": round(sell_proceeds, 2),
            "dividend_income": round(dividend_income_total, 2),
            "interest_income": round(interest_income_total, 2),
            "implied_cash": round(implied_cash, 2),
            "invested_value": round(invested_value, 2),
            "total_accounted": round(implied_cash + invested_value, 2),
        }
        dates = [_d10(t.get("transaction_date")) for t in txns]
        dates += [_d10(b.get("date")) for b in bookings]
        latest = max((d for d in dates if d), default=None)
        row.update(broker_cash.check_portfolio(row, actual_by_pid.get(pid), latest))
        if row["cash_finding"]:
            cash_findings.append(row["cash_finding"])
        result.append(row)

    return {"portfolios": result, "cash_findings": cash_findings}


class BrokerCashIn(BaseModel):
    """The broker's own cash balance for one portfolio, as read off its app."""

    amount: float = Field(..., ge=-1e12, le=1e12)
    currency: str = Field("EUR", pattern=r"^[A-Za-z]{3}$")
    as_of: str = Field(..., description="YYYY-MM-DD the broker showed it")


@router.put("/dq/broker-cash/{portfolio_id}")
def put_broker_cash(
    portfolio_id: int,
    body: BrokerCashIn,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """Store the broker's real cash balance used by the cash check."""
    if not db.get_portfolio(portfolio_id):
        raise HTTPException(status_code=404, detail="Portfolio not found")
    try:
        row = broker_cash.set_manual(
            db, portfolio_id, body.amount, body.currency, body.as_of
        )
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    return {"portfolio_id": portfolio_id, **row, "source": "manual"}


@router.delete("/dq/broker-cash/{portfolio_id}")
def delete_broker_cash(
    portfolio_id: int,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """Forget the hand-entered broker cash of one portfolio."""
    broker_cash.delete_manual(db, portfolio_id)
    return {"portfolio_id": portfolio_id, "deleted": True}


def _within_pct(a: float, b: float, pct: float) -> bool:
    """Return True when a and b are within pct (0–1) of each other."""
    if a == 0 and b == 0:
        return True
    if a == 0 or b == 0:
        return False
    return abs(a - b) / max(abs(a), abs(b)) <= pct


@router.post("/fund-constituents/refresh")
def refresh_fund_constituents(
    max_age_days: Optional[int] = Query(
        default=None,
        ge=0,
        description="Do nothing when every stored list is at most this old",
    ),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """Read each held fund's largest holdings from PDT's X-Ray and store them.

    One PDT request per fund, read-only there. 400 without ``PDT_API_TOKEN``,
    502 when PDT cannot be read. Sync (plain ``def``): the PDT calls block.
    """
    from portf_manager.services import fund_constituents, pdt_api

    client = pdt_api.client_from_env()
    if client is None:
        raise HTTPException(
            status_code=400,
            detail=f"{pdt_api.TOKEN_ENV} is not set on the server.",
        )
    try:
        return fund_constituents.refresh_from_pdt(db, client, max_age_days=max_age_days)
    except pdt_api.PDTApiError as e:
        logger.warning("Fund constituents refresh failed: %s", e)
        raise HTTPException(
            status_code=502,
            detail={"message": f"PDT API: {e}", "code": e.code},
        )


@router.get("/issuer-exposure")
def get_issuer_exposure(
    min_pct: float = Query(
        default=0.5, ge=0, le=100, description="Leave out issuers below this weight"
    ),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """Weight per company: held directly plus through the funds' top holdings.

    From the stored ``fund_constituents`` (no outside call). The fund part is
    a floor: only each fund's largest holdings are known. See
    ``services/fund_constituents.py``.
    """
    from portf_manager.services import fund_constituents

    return fund_constituents.issuer_exposure(db, min_pct=min_pct)


@router.get("/dq/pdt-reconcile")
def get_pdt_reconcile(
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """pfm's open positions against Portfolio Dividend Tracker's, read-only.

    Per security: units and EUR value on both sides, the price dates, and
    flags (``units``, ``value``, ``pdt_stale``, ``pfm_stale``); plus what only
    one side holds and PDT's cash per currency. See
    ``services/pdt_reconcile.py`` for the thresholds. The summary is kept for
    Action Items. 400 without ``PDT_API_TOKEN``; a PDT failure is a 502, never
    an empty comparison. Sync (plain ``def``): the PDT call blocks.
    """
    from portf_manager.services import pdt_api, pdt_reconcile

    client = pdt_api.client_from_env()
    if client is None:
        raise HTTPException(
            status_code=400,
            detail=f"{pdt_api.TOKEN_ENV} is not set on the server.",
        )
    try:
        return pdt_reconcile.reconcile(db, client)
    except pdt_api.PDTApiError as e:
        logger.warning("PDT reconciliation failed: %s", e)
        raise HTTPException(
            status_code=502,
            detail={"message": f"PDT API: {e}", "code": e.code},
        )


@router.get("/dq/duplicates")
def dq_duplicates(
    db: Database = Depends(get_database), api_key_info: dict = Depends(_auth)
) -> dict:
    """Scan all transactions for fuzzy near-duplicates.

    Groups by (portfolio_id, asset_id, transaction_type). Within each group,
    flags pairs where date is within ±3 days AND quantity within ±5% AND
    price within ±5%. Labels 'likely' when same day + qty/price within ±1%.
    """
    txns = db.get_all_transactions()
    groups: dict = defaultdict(list)
    for tx in txns:
        key = (
            tx.get("portfolio_id"),
            tx.get("asset_id"),
            tx.get("transaction_type"),
        )
        groups[key].append(tx)

    def _summary(tx: dict) -> dict:
        return {
            "id": tx["id"],
            "date": str(tx.get("transaction_date") or "")[:10],
            "asset": tx.get("symbol") or "",
            "asset_name": tx.get("name") or "",
            "type": tx.get("transaction_type") or "",
            "quantity": float(tx.get("quantity") or 0),
            "price": float(tx.get("price") or 0),
            "portfolio": tx.get("portfolio_name") or "",
            # Which import path wrote the row, so a pair from two paths reads
            # as "bank statement import" vs "statement reconciliation".
            "source": transaction_source(tx.get("description")),
        }

    duplicates = []
    seen_pairs: set = set()

    for group_txns in groups.values():
        group_txns.sort(key=lambda t: str(t.get("transaction_date") or ""))
        n = len(group_txns)
        for i in range(n):
            tx_a = group_txns[i]
            date_a_str = str(tx_a.get("transaction_date") or "")[:10]
            try:
                d_a = datetime.strptime(date_a_str, "%Y-%m-%d").date()
            except (ValueError, TypeError):
                continue

            for j in range(i + 1, n):
                tx_b = group_txns[j]
                date_b_str = str(tx_b.get("transaction_date") or "")[:10]
                try:
                    d_b = datetime.strptime(date_b_str, "%Y-%m-%d").date()
                except (ValueError, TypeError):
                    continue

                day_diff = abs((d_b - d_a).days)
                if day_diff > 3:
                    # list is sorted by date; no closer matches ahead
                    break

                qty_a = float(tx_a.get("quantity") or 0)
                qty_b = float(tx_b.get("quantity") or 0)
                price_a = float(tx_a.get("price") or 0)
                price_b = float(tx_b.get("price") or 0)

                if not (
                    _within_pct(qty_a, qty_b, 0.05)
                    and _within_pct(price_a, price_b, 0.05)
                ):
                    continue

                id_a, id_b = tx_a["id"], tx_b["id"]
                pair_key = f"dup:{min(id_a, id_b)}:{max(id_a, id_b)}"
                if pair_key in seen_pairs:
                    continue
                seen_pairs.add(pair_key)

                label = (
                    "likely"
                    if day_diff == 0
                    and _within_pct(qty_a, qty_b, 0.01)
                    and _within_pct(price_a, price_b, 0.01)
                    else "possible"
                )

                duplicates.append(
                    {
                        "label": label,
                        "key": pair_key,
                        "tx_a": _summary(tx_a),
                        "tx_b": _summary(tx_b),
                    }
                )

    return {"duplicates": duplicates}


@router.get("/dq/suspicious")
def dq_suspicious(
    db: Database = Depends(get_database), api_key_info: dict = Depends(_auth)
) -> dict:
    """Scan transactions for data anomalies.

    Checks (per transaction, chronologically):
    - zero_price: buy or sell with price = 0 (splits and dividends excluded)
    - zero_qty: non-split, non-dividend transaction with quantity = 0
    - negative_position: sell that pushes the running quantity below zero
    - dividend_before_buy: dividend recorded before the first buy for that asset
    - price_outlier: price > 5× or < 0.2× the median for that asset
      (requires ≥3 price data points to compute median)
    """
    txns = db.get_all_transactions()
    txns_sorted = sorted(
        txns,
        key=lambda t: (str(t.get("transaction_date") or ""), t.get("id", 0) or 0),
    )

    # Pre-compute per-asset price median (buy/sell only, price > 0)
    asset_prices: dict = {}
    for tx in txns_sorted:
        if tx.get("transaction_type") in ("buy", "sell"):
            p = float(tx.get("price") or 0)
            if p > 0:
                asset_prices.setdefault(tx.get("asset_id"), []).append(p)

    asset_median: dict = {}
    for aid, prices in asset_prices.items():
        if len(prices) >= 3:
            asset_median[aid] = statistics.median(prices)

    running_qty: dict = {}
    first_buy: dict = {}
    issues = []

    for tx in txns_sorted:
        aid = tx.get("asset_id")
        tx_type = tx.get("transaction_type") or ""
        qty = float(tx.get("quantity") or 0)
        price = float(tx.get("price") or 0)
        tx_id = tx["id"]
        tx_date = str(tx.get("transaction_date") or "")[:10]
        asset_sym = tx.get("symbol") or ""
        asset_nm = tx.get("name") or ""

        def _flag(severity: str, check: str, description: str) -> None:
            issues.append(
                {
                    "severity": severity,
                    "key": f"susp:{tx_id}:{check}",
                    "check": check,
                    "transaction_id": tx_id,
                    "asset": asset_sym,
                    "asset_name": asset_nm,
                    "date": tx_date,
                    "type": tx_type,
                    "description": description,
                }
            )

        # zero_price: buy/sell only (splits and dividends legitimately have price 0)
        if tx_type in ("buy", "sell") and price == 0:
            _flag(
                "warning",
                "zero_price",
                f"{tx_type.capitalize()} transaction has price = 0",
            )

        # zero_qty: buy/sell only (interest, transfer_in/out etc. legitimately omit qty)
        if tx_type in ("buy", "sell") and qty == 0:
            _flag("warning", "zero_qty", "Transaction has quantity = 0")

        # dividend_before_buy
        if tx_type == "dividend" and aid not in first_buy:
            _flag(
                "info",
                "dividend_before_buy",
                "Dividend recorded before any buy for this asset",
            )

        # price_outlier (buy/sell, price > 0, median established)
        if tx_type in ("buy", "sell") and price > 0 and aid in asset_median:
            med = asset_median[aid]
            if med > 0 and (price > 5.0 * med or price < 0.2 * med):
                _flag(
                    "warning",
                    "price_outlier",
                    f"Price {price:.4f} is far from median {med:.4f} (possible unit error)",
                )

        # Update running state
        if tx_type == "buy":
            running_qty[aid] = running_qty.get(aid, 0.0) + qty
            first_buy.setdefault(aid, tx_date)
        elif tx_type == "sell":
            prev = running_qty.get(aid, 0.0)
            new_qty = prev - qty
            if new_qty < -0.001:
                _flag(
                    "warning",
                    "negative_position",
                    f"Sell results in negative quantity ({new_qty:.4f}); missing buy transaction?",
                )
            running_qty[aid] = new_qty
        elif tx_type == "transfer_in":
            running_qty[aid] = running_qty.get(aid, 0.0) + qty
        elif tx_type == "transfer_out":
            running_qty[aid] = running_qty.get(aid, 0.0) - qty
        elif tx_type == "split":
            running_qty[aid] = running_qty.get(aid, 0.0) * qty

    return {"issues": issues}


# ── Asset Correlation Matrix ──────────────────────────────────────────────────


@router.get("/correlation")
def get_correlation(
    portfolio_id: Optional[int] = Query(None),
    days: int = Query(90, ge=30, le=365),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """Pearson correlation matrix of daily log-returns for held assets.

    Only assets with at least 10 price points in the requested window are
    included. The matrix is computed over the intersection of dates where
    every included asset has a recorded price.
    """
    txs = db.get_all_transactions(portfolio_id=portfolio_id)
    positions, _ = compute_positions(txs)

    # Only assets with a meaningful open position.
    held_ids = [aid for aid, pos in positions.items() if pos["quantity"] > 0.01]

    start_date = date.today() - timedelta(days=days)
    start_date_str = start_date.isoformat()

    assets_by_id = {a["id"]: a for a in db.get_all_assets(active_only=False)}

    # price_series maps asset_id → {date_str: price}
    price_series: dict[int, dict[str, float]] = {}
    assets_skipped: list[str] = []

    for aid in held_ids:
        history = db.get_price_history(aid, start_date=start_date_str)
        if not history or len(history) < 10:
            asset = assets_by_id.get(aid)
            symbol = asset.get("symbol", str(aid)) if asset else str(aid)
            assets_skipped.append(symbol)
            continue
        price_series[aid] = {
            str(row["price_date"])[:10]: float(row["price"]) for row in history
        }

    if len(price_series) < 2:
        return {
            "symbols": [],
            "names": [],
            "weights": [],
            "matrix": [],
            "days_used": 0,
            "assets_skipped": assets_skipped,
            "note": "Not enough overlapping price history.",
        }

    # Intersect dates across all included assets.
    date_sets = [set(dates.keys()) for dates in price_series.values()]
    common_dates = sorted(date_sets[0].intersection(*date_sets[1:]))

    if len(common_dates) < 5:
        return {
            "symbols": [],
            "names": [],
            "weights": [],
            "matrix": [],
            "days_used": 0,
            "assets_skipped": assets_skipped,
            "note": "Not enough overlapping price history.",
        }

    # Build ordered list of asset ids that passed the filters.
    included_ids = list(price_series.keys())

    def _log_returns(aid: int) -> list[float]:
        """Compute daily log-returns from the common-date price series."""
        prices = [price_series[aid][d] for d in common_dates]
        return [
            math.log(prices[i] / prices[i - 1])
            for i in range(1, len(prices))
            if prices[i - 1] > 0 and prices[i] > 0
        ]

    returns_map: dict[int, list[float]] = {
        aid: _log_returns(aid) for aid in included_ids
    }

    n = len(included_ids)

    def _pearson(a: list[float], b: list[float]) -> float:
        """Compute Pearson correlation between two equal-length return series."""
        if len(a) < 2 or len(a) != len(b):
            return 0.0
        mean_a = statistics.mean(a)
        mean_b = statistics.mean(b)
        cov = sum((x - mean_a) * (y - mean_b) for x, y in zip(a, b)) / len(a)
        std_a = math.sqrt(sum((x - mean_a) ** 2 for x in a) / len(a))
        std_b = math.sqrt(sum((y - mean_b) ** 2 for y in b) / len(b))
        if std_a == 0 or std_b == 0:
            return 0.0
        return round(cov / (std_a * std_b), 3)

    # Build NxN symmetric matrix; diagonal is always 1.0.
    matrix: list[list[float]] = [[0.0] * n for _ in range(n)]
    for i in range(n):
        matrix[i][i] = 1.0
        for j in range(i + 1, n):
            r = _pearson(returns_map[included_ids[i]], returns_map[included_ids[j]])
            matrix[i][j] = r
            matrix[j][i] = r

    symbols = []
    names = []
    values_eur = []
    for aid in included_ids:
        asset = assets_by_id.get(aid)
        symbols.append(asset.get("symbol", str(aid)) if asset else str(aid))
        names.append(asset.get("name", "") if asset else "")
        # Market value in EUR, so the client can keep the largest holdings.
        latest = db.get_latest_price(aid)
        price = float(latest["price"]) if latest else 0.0
        currency = (asset.get("currency") if asset else None) or "EUR"
        values_eur.append(positions[aid]["quantity"] * price * _fx(currency))
    total_eur = sum(values_eur)
    # Share of the included holdings' value, in percent (aligned with symbols).
    weights = [
        round(v / total_eur * 100, 2) if total_eur > 0 else 0.0 for v in values_eur
    ]

    return {
        "symbols": symbols,
        "names": names,
        "weights": weights,
        "matrix": matrix,
        "days_used": len(common_dates) - 1,
        "assets_skipped": assets_skipped,
        "date_range": {
            "from": common_dates[0],
            "to": common_dates[-1],
        },
    }


# ── Portfolio Comparison ──────────────────────────────────────────────────────


@router.get("/portfolio-comparison")
@fx_scoped
def get_portfolio_comparison(
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Performance comparison across all portfolios.

    Returns invested, current value, total gain and return (incl. dividends
    and interest), IRR, and asset count per portfolio, sorted by current
    value descending. Same definitions as ``/performance``.
    """
    fx_on = _fx_on_db(db)
    results = []
    for portfolio in db.get_all_portfolios():
        pid = portfolio["id"]
        txs = db.get_all_transactions(portfolio_id=pid)
        if not txs:
            continue
        perf = compute_performance(db, _fx, fx_on, portfolio_id=pid)
        positions, _ = compute_positions(txs)
        asset_count = sum(1 for pos in positions.values() if pos["quantity"] > 0.001)
        results.append(
            {
                "portfolio_id": pid,
                "name": portfolio["name"],
                "invested_eur": perf["invested_eur"],
                "current_value_eur": perf["current_value_eur"],
                "gain_loss_eur": perf["total_gain_eur"],
                "total_return_pct": perf["total_return_pct"],
                "irr_pct": perf["money_weighted_irr_pct"],
                "asset_count": asset_count,
                "transaction_count": len(txs),
            }
        )

    results.sort(key=lambda x: -x["current_value_eur"])
    return results


# ── Shock stress test ─────────────────────────────────────────────────────────


class StressRequest(BaseModel):
    """Custom stress shocks: ``{dimension: {key: percent}}``."""

    shocks: dict


@router.get("/stress/scenarios")
def get_stress_scenarios(api_key_info: dict = Depends(_auth)) -> dict:
    """The preset shock scenarios and their shocks."""
    from portf_manager.services.stress import list_scenarios

    return {"scenarios": list_scenarios()}


@router.get("/stress")
def get_stress(
    scenario: str = Query("equity_bear"),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """Loss from a preset shock, with the retirement verdict recomputed."""
    from portf_manager.services.stress import SCENARIOS, run_stress

    preset = SCENARIOS.get(scenario)
    if preset is None:
        raise HTTPException(
            status_code=404,
            detail=f"Unknown scenario {scenario!r}; use one of {list(SCENARIOS)}",
        )
    result = run_stress(db, preset["shocks"], fx=_fx)
    return {"scenario": scenario, "label": preset["label"], **result}


@router.post("/stress")
def post_stress(
    body: StressRequest,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """Loss from a custom shock body."""
    from portf_manager.services.stress import run_stress

    try:
        result = run_stress(db, body.shocks, fx=_fx)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    return {"scenario": "custom", "label": "Custom", **result}
