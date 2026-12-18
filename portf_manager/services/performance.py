"""Lifetime performance figures and the EUR conversions they rest on.

Currency rule: what was **paid** is converted at the rate on the day it was
paid (each transaction at its own date's FX), and what a holding is **worth** is
converted at the rate on the valuation day. The gap between the two is the
currency gain or loss, which for a euro investor is part of the return. Converting
cost at today's rate instead (the old behaviour) cancelled most of that gain out.

Return measures (CFA Institute, GIPS 2020 — Global Investment Performance
Standards):

* **Money-weighted return (IRR)** — the annual rate that discounts every
  contribution, withdrawal and the current value to zero. It reflects *your*
  timing: the return you actually earned on the money you put in.
* **Time-weighted return (TWR)** — chains daily returns with deposits and
  withdrawals taken out, so it measures the investments, not your timing. Use it
  to compare with a benchmark.
* **Total return** — total gain (unrealised + realised + dividends + interest)
  as a share of all the money spent on purchases. Simple, not annualised.
"""

from __future__ import annotations

import logging
import math
from datetime import date, datetime, timedelta
from typing import Any, Callable, Iterable, Optional

from portf_manager.positions import compute_positions, positions_by_day

logger = logging.getLogger(__name__)

FxOn = Callable[[str, Any], float]

# Benchmarks offered in the UI. ``total_return`` is True when dividends are
# reinvested in the price (an accumulating ETF, or a performance index such as
# the DAX). A price index leaves out dividends, about 1.5-2%/yr for equities,
# so comparing a portfolio's total return against one flatters the portfolio.
PERFORMANCE_BENCHMARKS: dict[str, dict[str, Any]] = {
    "VWCE.DE": {
        "label": "FTSE All-World (EUR, dividends reinvested)",
        "currency": "EUR",
        "total_return": True,
    },
    "IWDA.AS": {
        "label": "MSCI World (EUR, dividends reinvested)",
        "currency": "EUR",
        "total_return": True,
    },
    "^GSPC": {
        "label": "S&P 500 (price only)",
        "currency": "USD",
        "total_return": False,
    },
    "^IXIC": {"label": "NASDAQ (price only)", "currency": "USD", "total_return": False},
    "URTH": {"label": "MSCI World (USD ETF)", "currency": "USD", "total_return": False},
    "^STOXX50E": {
        "label": "Euro Stoxx 50 (price only)",
        "currency": "EUR",
        "total_return": False,
    },
    "^AEX": {"label": "AEX (price only)", "currency": "EUR", "total_return": False},
    "^IBEX": {
        "label": "IBEX 35 (price only)",
        "currency": "EUR",
        "total_return": False,
    },
    "^FCHI": {"label": "CAC 40 (price only)", "currency": "EUR", "total_return": False},
    "^FTSE": {
        "label": "FTSE 100 (price only)",
        "currency": "GBP",
        "total_return": False,
    },
    "^GDAXI": {
        "label": "DAX (dividends reinvested)",
        "currency": "EUR",
        "total_return": True,
    },
}
DEFAULT_BENCHMARK = "VWCE.DE"

# A benchmark made of several tickers, for a portfolio that is not all shares.
# It is asked for under this key; its parts and weights are the app setting
# ``benchmark_blend`` ("TICKER:weight,TICKER:weight", weights in percent).
BLEND_BENCHMARK = "BLEND"
BLEND_SETTING_KEY = "benchmark_blend"
DEFAULT_BLEND = "VWCE.DE:89,SYBA.DE:11"
# Tickers a blend can use besides the list above, with a readable name.
BLEND_PART_LABELS: dict[str, str] = {
    "SYBA.DE": "Euro aggregate bonds",
    "VWCE.DE": "FTSE All-World",
    "IWDA.AS": "MSCI World",
}


def parse_blend(text: Optional[str]) -> list[tuple[str, float]]:
    """Parse a blend definition into ``(ticker, weight)`` pairs summing to 1.

    Args:
        text: "TICKER:weight,TICKER:weight" with weights in percent; empty or
            None gives the default blend.

    Raises:
        ValueError: a part is malformed, a weight is not positive, a ticker is
            repeated, or the weights do not add up to 100.
    """
    parts: list[tuple[str, float]] = []
    for chunk in (text or DEFAULT_BLEND).split(","):
        ticker, sep, weight = chunk.strip().partition(":")
        ticker = ticker.strip().upper()
        try:
            pct = float(weight)
        except ValueError:
            pct = 0.0
        if not sep or not ticker or pct <= 0:
            raise ValueError(f"Bad blend part '{chunk.strip()}': use TICKER:weight")
        if ticker == BLEND_BENCHMARK or any(t == ticker for t, _ in parts):
            raise ValueError(f"Blend names '{ticker}' twice or names itself")
        parts.append((ticker, pct))
    total = sum(w for _, w in parts)
    if abs(total - 100.0) > 0.01:
        raise ValueError(f"Blend weights add up to {total:g}, not 100")
    return [(t, w / 100.0) for t, w in parts]


def blend_label(parts: list[tuple[str, float]]) -> str:
    """Readable name of a blend, largest part first."""
    ordered = sorted(parts, key=lambda p: -p[1])
    return " + ".join(f"{w * 100:g}% {BLEND_PART_LABELS.get(t, t)}" for t, w in ordered)


def blend_closes(
    series: list[list[tuple[str, float]]], weights: list[float]
) -> list[tuple[str, float]]:
    """One index from several close series, rebalanced to the weights daily.

    Only days on which every part has a close are used, so a holiday on one
    exchange drops that day instead of mixing a fresh close with a stale one.
    The index starts at 100 on the first common day.

    Args:
        series: per part, ``(date, close)`` pairs in ascending date order.
        weights: weight of each part, summing to 1.
    """
    if not series or any(not s for s in series):
        return []
    maps = [dict(s) for s in series]
    days = sorted(set(maps[0]).intersection(*maps[1:]))
    out: list[tuple[str, float]] = []
    level = 100.0
    for i, day in enumerate(days):
        if i:
            prev = days[i - 1]
            level *= 1 + sum(
                w * (m[day] / m[prev] - 1) for m, w in zip(maps, weights) if m[prev]
            )
        out.append((day, level))
    return out


# "Since funded" TWR: it starts on the first day the portfolio's value reached
# this fraction of its current value, so a tiny early base (a first small
# position that moved a lot) doesn't dominate the time-weighted figure.
FUNDED_THRESHOLD = 0.10
# The UI shows the since-funded line only when it starts this many days or more
# after inception; closer than that it says the same as since-inception.
FUNDED_MIN_GAP_DAYS = 60


def benchmark_info(ticker: str, currency: Optional[str] = None) -> dict[str, Any]:
    """Label, currency and total-return flag for a benchmark ticker.

    Args:
        ticker: Yahoo ticker.
        currency: quote currency for a ticker not in the list, if known.
    """
    known = PERFORMANCE_BENCHMARKS.get(ticker)
    if known:
        return {"ticker": ticker, **known}
    return {
        "ticker": ticker,
        "label": ticker,
        "currency": (currency or "EUR").upper(),
        "total_return": None,
    }


def _d10(value: Any) -> str:
    return str(value or "")[:10]


def to_eur_transactions(transactions: list[dict], fx_on: FxOn) -> list[dict]:
    """Copies of *transactions* with ``total_amount`` in EUR at each one's date.

    Running :func:`compute_positions` over the copies gives a cost basis and
    realised gains in the euros actually paid and received.

    Args:
        transactions: rows with ``total_amount``, ``currency``, ``transaction_date``.
        fx_on: ``(currency, date)`` → EUR rate on that date.
    """
    return [
        {
            **tx,
            "total_amount": float(tx.get("total_amount") or 0)
            * fx_on(tx.get("currency") or "EUR", _d10(tx.get("transaction_date"))),
            "currency": "EUR",
        }
        for tx in transactions
    ]


def portfolio_totals(
    transactions: list[dict],
    eur_transactions: list[dict],
    price_of: Callable[[int], Optional[float]],
    currency_of: Callable[[int], str],
    fx_value: Callable[[str], float],
) -> tuple[float, float]:
    """``(value_eur, cost_eur)`` of the open positions.

    Value is quantity × price × the valuation-day rate; cost is the EUR cost
    basis at transaction-date rates. A position with no price is valued at its
    cost (neutral) rather than at zero.

    Args:
        transactions: the transactions in their own currencies (for quantities).
        eur_transactions: the same rows from :func:`to_eur_transactions`.
        price_of: asset id → price in the asset's currency, or None.
        currency_of: asset id → the asset's (price) currency.
        fx_value: currency → EUR rate on the valuation day.
    """
    positions, _ = compute_positions(transactions)
    eur_positions, _ = compute_positions(eur_transactions)
    value = cost = 0.0
    for aid, pos in positions.items():
        if pos["quantity"] <= 0:
            continue
        cost_eur = eur_positions.get(aid, {}).get("cost", 0.0)
        price = price_of(aid)
        if price is None:
            value += cost_eur
        else:
            value += pos["quantity"] * price * fx_value(currency_of(aid))
        cost += cost_eur
    return value, cost


def portfolio_totals_by_portfolio(
    transactions: list[dict],
    eur_transactions: list[dict],
    price_of: Callable[[int], Optional[float]],
    currency_of: Callable[[int], str],
    fx_value: Callable[[str], float],
) -> dict[int, tuple[float, float]]:
    """``{portfolio_id: (value_eur, cost_eur)}``, the per-portfolio split.

    The same rules as :func:`portfolio_totals`, with positions kept per
    (portfolio, asset): each portfolio's average cost and realised gains are
    its own. Every portfolio with a transaction gets an entry, zero when it
    holds nothing; rows without a ``portfolio_id`` are left out.

    Args:
        transactions: the transactions in their own currencies.
        eur_transactions: the same rows from :func:`to_eur_transactions`.
        price_of: asset id → price in the asset's currency, or None.
        currency_of: asset id → the asset's (price) currency.
        fx_value: currency → EUR rate on the valuation day.
    """

    def key(tx: dict) -> tuple:
        return (tx.get("portfolio_id"), tx["asset_id"])

    positions, _ = compute_positions(transactions, key=key)
    eur_positions, _ = compute_positions(eur_transactions, key=key)
    out: dict[int, tuple[float, float]] = {
        pid: (0.0, 0.0)
        for pid in {tx.get("portfolio_id") for tx in transactions}
        if pid is not None
    }
    for (pid, aid), pos in positions.items():
        if pid is None or pos["quantity"] <= 0:
            continue
        cost_eur = eur_positions.get((pid, aid), {}).get("cost", 0.0)
        price = price_of(aid)
        if price is None:
            value_add = cost_eur
        else:
            value_add = pos["quantity"] * price * fx_value(currency_of(aid))
        value, cost = out[pid]
        out[pid] = (value + value_add, cost + cost_eur)
    return out


# A stored snapshot whose cost differs from the cost recomputed from today's
# transactions by more than this share was written before a later import or
# edit (see ``Database.mark_history_dirty``).
STALE_COST_TOLERANCE = 0.01


def snapshot_history_check(
    snapshots: list[dict],
    transactions: list[dict],
    eur_transactions: list[dict],
    tolerance: float = STALE_COST_TOLERANCE,
) -> dict[str, Any]:
    """Read-only consistency check of the stored daily snapshots.

    Recomputes each day's EUR cost basis from the current transactions (cost
    needs no prices) and counts the days whose stored cost differs by more
    than *tolerance*, plus calendar days missing between the first and last
    snapshot.

    Args:
        snapshots: stored ``{snapshot_date, total_cost_eur, ...}`` rows.
        transactions: dated transactions in their own currencies.
        eur_transactions: the same rows from :func:`to_eur_transactions`.
        tolerance: relative cost difference that counts as stale.

    Returns:
        ``checked_days``, ``stale_days``, ``first_stale_date``,
        ``missing_days`` and ``tolerance_pct``.
    """
    ordered = sorted(snapshots, key=lambda s: _d10(s["snapshot_date"]))
    # Cost only changes on a trade date: one chronological pass gives the
    # open positions after each trade date (the EUR copies carry the same
    # quantities as the originals), instead of replaying every transaction
    # up to each date (quadratic: about 3 s on a real DB). *transactions*
    # stays in the signature for callers; the EUR copies are enough.
    cost_on: dict[str, float] = {}
    for day, positions in positions_by_day(
        eur_transactions, lambda tx: _d10(tx.get("transaction_date"))
    ):
        cost_on[day] = sum(
            pos["cost"] for pos in positions.values() if pos["quantity"] > 0
        )
    tx_dates = sorted(cost_on)

    stale = 0
    first_stale: Optional[str] = None
    idx = -1
    for snap in ordered:
        day = _d10(snap["snapshot_date"])
        while idx + 1 < len(tx_dates) and tx_dates[idx + 1] <= day:
            idx += 1
        expected = cost_on[tx_dates[idx]] if idx >= 0 else 0.0
        stored = float(snap.get("total_cost_eur") or 0)
        base = max(abs(expected), abs(stored))
        if base > 0 and abs(stored - expected) / base > tolerance:
            stale += 1
            first_stale = first_stale or day

    missing = 0
    if len(ordered) >= 2:
        span = (
            date.fromisoformat(_d10(ordered[-1]["snapshot_date"]))
            - date.fromisoformat(_d10(ordered[0]["snapshot_date"]))
        ).days + 1
        missing = max(0, span - len({_d10(s["snapshot_date"]) for s in ordered}))
    return {
        "checked_days": len(ordered),
        "stale_days": stale,
        "first_stale_date": first_stale,
        "missing_days": missing,
        "tolerance_pct": round(tolerance * 100, 2),
    }


# Short plain sentences explaining why the money-weighted IRR is missing.
IRR_NO_FLOWS = "there are no transactions yet"
IRR_DATE_OUT_OF_RANGE = "a transaction date is out of range"
IRR_BAD_AMOUNT = "an amount is not a valid number"
IRR_NO_SOLUTION = "the cash flows have no single solution"
IRR_OVERFLOW = "the calculation overflowed"
# Flows dated outside this window make (1 + r)^t over- or underflow.
_IRR_MIN_DATE = date(1900, 1, 1)
_IRR_MAX_DAYS_AHEAD = 366


def money_weighted_irr_with_reason(
    cash_flows: list[tuple[date, float]],
    final_value: float,
    today: Optional[date] = None,
) -> tuple[Optional[float], Optional[str]]:
    """Annualised money-weighted return (IRR) in %, or None and why.

    Solves ``Σ CFᵢ / (1 + r)^tᵢ + V / (1 + r)^T = 0`` by bisection, with t in
    years (actual days / 365.25). Never raises: a date far outside the usual
    range, a non-finite amount or a float overflow gives ``(None, reason)``.

    Args:
        cash_flows: ``(date, amount)``; money put in is NEGATIVE, money taken
            out (sale proceeds, dividends, interest) POSITIVE.
        final_value: current value, treated as a final inflow today.
        today: valuation date (defaults to today).

    Returns:
        ``(irr_pct, None)`` when solved, else ``(None, reason)`` with one of
        the ``IRR_*`` sentences.
    """
    if not cash_flows:
        return None, IRR_NO_FLOWS
    valuation_day = today or date.today()
    latest = valuation_day + timedelta(days=_IRR_MAX_DAYS_AHEAD)
    if any(not _IRR_MIN_DATE <= d <= latest for d, _ in cash_flows):
        return None, IRR_DATE_OUT_OF_RANGE
    amounts = [amt for _, amt in cash_flows] + [final_value]
    if any(not math.isfinite(float(a)) for a in amounts):
        return None, IRR_BAD_AMOUNT
    flows = sorted(cash_flows, key=lambda x: x[0])
    t0 = flows[0][0]
    series = flows + [(valuation_day, final_value)]

    def npv(rate: float) -> float:
        return sum(amt / ((1 + rate) ** ((d - t0).days / 365.25)) for d, amt in series)

    try:
        lo, hi = -0.99, 10.0
        f_lo, f_hi = npv(lo), npv(hi)
        if not (math.isfinite(f_lo) and math.isfinite(f_hi)):
            return None, IRR_OVERFLOW
        if f_lo * f_hi > 0:
            return None, IRR_NO_SOLUTION
        for _ in range(100):
            mid = (lo + hi) / 2
            f_mid = npv(mid)
            if not math.isfinite(f_mid):
                return None, IRR_OVERFLOW
            if abs(f_mid) < 1e-6:
                return round(mid * 100, 2), None
            if f_lo * f_mid < 0:
                hi = mid
            else:
                lo, f_lo = mid, f_mid
    except (ZeroDivisionError, OverflowError):
        return None, IRR_OVERFLOW
    return round((lo + hi) / 2 * 100, 2), None


def money_weighted_irr(
    cash_flows: list[tuple[date, float]],
    final_value: float,
    today: Optional[date] = None,
) -> Optional[float]:
    """Annualised money-weighted return (IRR), in %; None when it can't be solved.

    See :func:`money_weighted_irr_with_reason` (this drops the reason).

    Args:
        cash_flows: ``(date, amount)``; money put in is NEGATIVE, money taken
            out (sale proceeds, dividends, interest) POSITIVE.
        final_value: current value, treated as a final inflow today.
        today: valuation date (defaults to today).
    """
    return money_weighted_irr_with_reason(cash_flows, final_value, today)[0]


def lifetime_twr(
    snapshots: list[dict],
    realised: dict[str, float],
    inception: Optional[date],
    today: Optional[date] = None,
) -> tuple[Optional[float], Optional[float]]:
    """Time-weighted return since inception, in %: ``(total, annualised)``.

    Both are None when the snapshot history starts more than 10 days after the
    first trade, so it can't stand for the whole life of the portfolio (rebuild
    the history to fill it). Annualised only with ~a year or more of history:
    annualising a few months turns noise into a headline.

    Args:
        snapshots: daily ``{snapshot_date, total_value_eur, total_cost_eur}``.
        realised: realised EUR gain per day.
        inception: date of the first transaction.
        today: reference date (defaults to today).
    """
    if inception is None or len(snapshots) < 2:
        return None, None
    ordered = sorted(snapshots, key=lambda s: _d10(s["snapshot_date"]))
    first = date.fromisoformat(_d10(ordered[0]["snapshot_date"]))
    if (first - inception).days > 10:
        return None, None
    return _chained_twr(ordered, realised)


def _chained_twr(
    ordered: list[dict], realised: dict[str, float]
) -> tuple[Optional[float], Optional[float]]:
    """``(total %, annualised %)`` of chained flow-adjusted daily returns.

    Args:
        ordered: snapshots sorted by date, at least two.
        realised: realised EUR gain per day.
    """
    from portf_manager.services.risk_metrics import (
        MIN_ANNUALISE_DAYS,
        flow_adjusted_returns,
    )

    if len(ordered) < 2:
        return None, None
    growth = math.prod(1 + r for _, r in flow_adjusted_returns(ordered, realised))
    total = round((growth - 1) * 100, 2)
    first = date.fromisoformat(_d10(ordered[0]["snapshot_date"]))
    last = date.fromisoformat(_d10(ordered[-1]["snapshot_date"]))
    span = (last - first).days
    if span < MIN_ANNUALISE_DAYS or growth <= 0:
        return total, None
    return total, round((growth ** (365.25 / span) - 1) * 100, 2)


def funded_since(
    snapshots: list[dict],
    current_value: float,
    threshold: float = FUNDED_THRESHOLD,
) -> Optional[str]:
    """First day the portfolio's value reached *threshold* × its current value.

    Before that day the portfolio was a small fraction of what it is now, yet
    a since-inception TWR weights those months as fully as the later ones.
    Starting the TWR here answers "how have my investments done since most of
    the money arrived".

    Args:
        snapshots: daily ``{snapshot_date, total_value_eur, ...}``.
        current_value: today's portfolio value in EUR.
        threshold: fraction of today's value that counts as "funded".

    Returns:
        ``YYYY-MM-DD``, or None when there is no history or no positive value.
    """
    if not snapshots or current_value is None or current_value <= 0:
        return None
    level = current_value * threshold
    for snap in sorted(snapshots, key=lambda s: _d10(s["snapshot_date"])):
        if float(snap.get("total_value_eur") or 0) >= level:
            return _d10(snap["snapshot_date"])
    return None


def twr_from(
    snapshots: list[dict], realised: dict[str, float], start: str
) -> tuple[Optional[float], Optional[float]]:
    """Time-weighted return from *start* to the last snapshot: ``(total, annualised)``.

    Uses the same chained flow-adjusted daily returns as :func:`lifetime_twr`,
    annualised only with ≥ ``MIN_ANNUALISE_DAYS`` of history.

    Args:
        snapshots: daily snapshots.
        realised: realised EUR gain per day.
        start: first day (``YYYY-MM-DD``) of the window.
    """
    ordered = sorted(
        (s for s in snapshots if _d10(s["snapshot_date"]) >= start),
        key=lambda s: _d10(s["snapshot_date"]),
    )
    return _chained_twr(ordered, realised)


def early_period(
    snapshots: list[dict],
    realised: dict[str, float],
    transactions: list[dict],
    inception: Optional[str],
    funded: Optional[str],
    fx_on: Optional[Any] = None,
    asset_names: Optional[dict] = None,
) -> Optional[dict[str, Any]]:
    """The small early stretch from *inception* to *funded*, explained.

    A since-inception TWR weights the first months as fully as the rest even
    when little money was in. When that stretch is long (more than
    :data:`FUNDED_MIN_GAP_DAYS`), this returns its own time-weighted return
    and the largest holding bought in it (share of the money invested then),
    so the UI can say which period and which holding drive the headline.

    Args:
        snapshots: daily snapshots.
        realised: realised EUR gain per day.
        transactions: all transactions (``asset_id``, ``transaction_type``,
            ``transaction_date``, ``total_amount``, ``currency``).
        inception: first trade day ``YYYY-MM-DD``.
        funded: first day the value reached the funded threshold.
        fx_on: ``fx_on(currency, day) -> rate`` to EUR; None treats amounts as EUR.
        asset_names: ``{asset_id: name}`` for the largest holding.

    Returns:
        ``{start, end, twr_pct, top_holding, top_share_pct}`` or None.
    """
    if not inception or not funded:
        return None
    gap = (date.fromisoformat(funded) - date.fromisoformat(inception)).days
    if gap <= FUNDED_MIN_GAP_DAYS:
        return None
    ordered = sorted(
        (s for s in snapshots if inception <= _d10(s["snapshot_date"]) <= funded),
        key=lambda s: _d10(s["snapshot_date"]),
    )
    total, _annual = _chained_twr(ordered, realised)
    if total is None:
        return None
    bought: dict[Any, float] = {}
    for tx in transactions:
        day = _d10(tx.get("transaction_date") or "")
        if (tx.get("transaction_type") or "").lower() != "buy" or day >= funded:
            continue
        amount = float(tx.get("total_amount") or 0)
        cur = (tx.get("currency") or "EUR").upper()
        rate = fx_on(cur, day) if fx_on and cur != "EUR" else 1.0
        bought[tx.get("asset_id")] = bought.get(tx.get("asset_id"), 0.0) + amount * rate
    invested = sum(v for v in bought.values() if v > 0)
    top_id = max(bought, key=bought.get) if bought else None
    top_share = (
        round(bought[top_id] / invested * 100, 1)
        if top_id is not None and invested
        else None
    )
    return {
        "start": inception,
        "end": funded,
        "twr_pct": total,
        "top_holding": (asset_names or {}).get(top_id) if top_id is not None else None,
        "top_share_pct": top_share,
    }


def benchmark_return_from(
    closes: list[tuple[str, float]], start: str, end: Optional[str] = None
) -> Optional[float]:
    """Benchmark return in % from *start* to *end* (default: the last close).

    The base is the benchmark's value on *start*: the last close on or before
    it (a weekend or holiday start uses the Friday close, so the first
    trading day's move is counted, as the portfolio's is). Only when the
    series begins after *start* does the first close stand in. The end is the
    last close on or before *end*. Every benchmark figure (Performance card,
    standard windows, Risk) goes through here, so the same window gives the
    same benchmark return everywhere.

    Args:
        closes: ``(date, close)`` pairs in ascending date order.
        start: ``YYYY-MM-DD``, first day of the window.
        end: ``YYYY-MM-DD``, last day of the window (None: the last close).
    """
    if not closes:
        return None
    base = None
    for d, p in closes:
        if d <= start:
            base = (d, p)
        else:
            break
    if base is None:
        base = closes[0]
    last = None
    for d, p in closes:
        if end is None or d <= end:
            last = (d, p)
        else:
            break
    if last is None or last[0] <= base[0] or base[1] <= 0:
        return None
    return round((last[1] / base[1] - 1) * 100, 2)


# The standard comparison windows, in display order. "inception" is the GIPS
# since-inception figure; the rest are the usual factsheet windows. Only
# windows longer than a year are annualised (GIPS: never annualise less).
STANDARD_WINDOWS = ("inception", "ytd", "1y", "3y")
_ANNUALISED_WINDOWS = ("inception", "3y")
# A window's history must start within this many days of its first day, or
# the figure would describe a shorter period than its label (same guard as
# ``analytics_service.period_return``).
_WINDOW_COVERAGE_DAYS = 10


def _window_start(key: str, inception: Optional[date], today: date) -> Optional[date]:
    """First day of a standard window, or None when it cannot be placed.

    Args:
        key: one of :data:`STANDARD_WINDOWS`.
        inception: date of the first transaction.
        today: reference date.
    """
    if key == "inception":
        return inception
    if key == "ytd":
        return date(today.year, 1, 1)
    from portf_manager.services.risk_metrics import trailing_start

    return trailing_start({"1y": 1, "3y": 3}[key], today)


def _annualise(total_pct: Optional[float], days: int) -> Optional[float]:
    """Annualise a cumulative % over *days*; None under ~a year or a wipe-out.

    Args:
        total_pct: cumulative return in %.
        days: length of the window in days.
    """
    from portf_manager.services.risk_metrics import MIN_ANNUALISE_DAYS

    if total_pct is None or days < MIN_ANNUALISE_DAYS:
        return None
    growth = 1 + total_pct / 100
    if growth <= 0:
        return None
    return round((growth ** (365.25 / days) - 1) * 100, 2)


def window_money_weighted(
    window: list[dict], realised: dict[str, float]
) -> tuple[Optional[float], Optional[float]]:
    """Money-weighted return over a run of daily snapshots.

    The value on the first day is the opening stake, each day's net flow
    (``ΔCost − realised gain``, as in the time-weighted chain) goes in or
    out on its day, and the last value closes it. Unlike the time-weighted
    figure it is moved by when money was added: it is the return on the
    euros that were actually in.

    Args:
        window: snapshots in date order, the first one being the start.
        realised: realised EUR gain per day.

    Returns:
        ``(period_pct, annualised_pct)``, or ``(None, None)`` when it cannot
        be solved (under two snapshots, nothing invested).
    """
    if len(window) < 2:
        return None, None
    first = date.fromisoformat(_d10(window[0]["snapshot_date"]))
    last = date.fromisoformat(_d10(window[-1]["snapshot_date"]))
    flows: list[tuple[date, float]] = []
    opening = float(window[0].get("total_value_eur") or 0)
    if opening > 0:
        flows.append((first, -opening))
    for prev, cur in zip(window, window[1:]):
        d0, d1 = _d10(prev["snapshot_date"]), _d10(cur["snapshot_date"])
        gain = sum(g for d, g in realised.items() if d0 < d <= d1)
        flow = (
            float(cur.get("total_cost_eur") or 0)
            - float(prev.get("total_cost_eur") or 0)
            - gain
        )
        if abs(flow) > 0.005:
            flows.append((date.fromisoformat(d1), -flow))
    if not flows:
        return None, None
    annual, _reason = money_weighted_irr_with_reason(
        flows, float(window[-1].get("total_value_eur") or 0), today=last
    )
    days = (last - flows[0][0]).days
    if annual is None or days <= 0:
        return None, None
    period = ((1 + annual / 100) ** (days / 365.25) - 1) * 100
    return round(period, 2), annual


def standard_windows(
    snapshots: list[dict],
    realised: dict[str, float],
    inception: Optional[date],
    closes: list[tuple[str, float]],
    today: Optional[date] = None,
) -> list[dict[str, Any]]:
    """Time-weighted return vs the benchmark over the standard windows.

    Since inception (GIPS), calendar year to date, trailing 1 year and
    trailing 3 years, all from the same chained flow-adjusted daily returns
    as :func:`lifetime_twr`, the benchmark (EUR closes) over the same days.
    A window the daily history does not cover, or one that starts before the
    first trade, has ``twr_pct`` None and a ``reason``; it is never shown as
    a shorter period's figure.

    Args:
        snapshots: daily ``{snapshot_date, total_value_eur, total_cost_eur}``.
        realised: realised EUR gain per day.
        inception: date of the first transaction (None: nothing invested).
        closes: benchmark ``(date, close)`` in EUR, ascending, from inception.
        today: reference date (defaults to today).

    Returns:
        One dict per window in :data:`STANDARD_WINDOWS` order: ``key``,
        ``start``, ``twr_pct``, ``twr_annualised_pct``,
        ``benchmark_return_pct``, ``benchmark_annualised_pct``,
        ``difference_pts`` (annualised when both sides are, else cumulative),
        ``difference_basis`` (``annualised`` | ``cumulative`` | None) and
        ``reason`` (``no_history`` | ``younger`` | None). Also
        ``mwr_pct`` and, for the annualised windows, ``mwr_annualised_pct``:
        the money-weighted return over the same days
        (:func:`window_money_weighted`), None when it cannot be solved.
    """
    today = today or date.today()
    ordered = sorted(snapshots, key=lambda s: _d10(s["snapshot_date"]))
    rows: list[dict[str, Any]] = []
    for key in STANDARD_WINDOWS:
        start = _window_start(key, inception, today)
        row: dict[str, Any] = {
            "key": key,
            "start": start.isoformat() if start else None,
            "twr_pct": None,
            "twr_annualised_pct": None,
            "benchmark_return_pct": None,
            "benchmark_annualised_pct": None,
            "difference_pts": None,
            "difference_basis": None,
            "reason": None,
            "mwr_pct": None,
            "mwr_annualised_pct": None,
        }
        rows.append(row)
        if start is None or inception is None:
            row["reason"] = "no_history"
            continue
        if key != "inception" and start < inception:
            # The portfolio is younger than the window: no figure, by design.
            row["reason"] = "younger"
            continue
        window = [s for s in ordered if _d10(s["snapshot_date"]) >= start.isoformat()]
        first = date.fromisoformat(_d10(window[0]["snapshot_date"])) if window else None
        if first is None or (first - start).days > _WINDOW_COVERAGE_DAYS:
            row["reason"] = "no_history"
            continue
        total, _ = _chained_twr(window, realised)
        if total is None:
            row["reason"] = "no_history"
            continue
        days = (today - start).days
        row["twr_pct"] = total
        mwr, mwr_annual = window_money_weighted(window, realised)
        row["mwr_pct"] = mwr
        if key in _ANNUALISED_WINDOWS:
            row["mwr_annualised_pct"] = mwr_annual
        # The benchmark over exactly the portfolio's days: from the window's
        # start to its last snapshot.
        end = _d10(window[-1]["snapshot_date"])
        bench = (
            benchmark_return_from(closes, start.isoformat(), end) if closes else None
        )
        row["benchmark_return_pct"] = bench
        if key in _ANNUALISED_WINDOWS:
            row["twr_annualised_pct"] = _annualise(total, days)
            row["benchmark_annualised_pct"] = _annualise(bench, days)
        if bench is None:
            continue
        if (
            row["twr_annualised_pct"] is not None
            and row["benchmark_annualised_pct"] is not None
        ):
            row["difference_pts"] = round(
                row["twr_annualised_pct"] - row["benchmark_annualised_pct"], 2
            )
            row["difference_basis"] = "annualised"
        else:
            row["difference_pts"] = round(total - bench, 2)
            row["difference_basis"] = "cumulative"
    return rows


def compute_performance(
    db: Any,
    fx_now: Callable[[str], float],
    fx_on: FxOn,
    portfolio_id: Optional[int] = None,
    portfolio_ids: Optional[Iterable[int]] = None,
    exclude_portfolio_ids: Optional[Iterable[int]] = None,
) -> dict[str, Any]:
    """Lifetime performance in EUR: value, cost, gains, total return and IRR.

    A held position with no stored price is valued at its cost basis (gain 0),
    the same rule as the snapshot history.

    Args:
        db: Database handle.
        fx_now: currency → today's EUR rate (for current value).
        fx_on: ``(currency, date)`` → EUR rate on that date (for flows/cost).
        portfolio_id: limit to one portfolio (None = all).
        portfolio_ids: limit to these portfolios (None = no limit).
        exclude_portfolio_ids: leave these portfolios out (the ones marked
            "leave out of performance", see ``perf_scope``).

    Returns:
        ``invested_eur`` (cost of open positions), ``capital_invested_eur``
        (all purchases), ``current_value_eur``, ``realised_pnl_eur``,
        ``income_eur`` (dividends + interest), ``total_gain_eur``,
        ``total_return_pct``, ``money_weighted_irr_pct``,
        ``money_weighted_irr_reason`` (why the IRR is None, else None),
        ``inception_date``,
        plus ``cash_flows`` (for callers that need them; not JSON-ready).
    """
    txns = db.get_all_transactions(portfolio_id=portfolio_id)
    if portfolio_ids is not None:
        keep = {int(i) for i in portfolio_ids}
        txns = [t for t in txns if t.get("portfolio_id") in keep]
    if exclude_portfolio_ids:
        drop = {int(i) for i in exclude_portfolio_ids}
        txns = [t for t in txns if t.get("portfolio_id") not in drop]
    dated = [t for t in txns if _d10(t.get("transaction_date"))]
    assets = {a["id"]: a for a in db.get_all_assets(active_only=False)}
    eur_txns = to_eur_transactions(dated, fx_on)

    # No stored price → None, so portfolio_totals values the position at cost
    # (as the snapshot history does), never at zero.
    def price_of(aid: int) -> Optional[float]:
        row = db.get_latest_price(aid)
        return float(row["price"]) if row else None

    def currency_of(aid: int) -> str:
        return (assets.get(aid) or {}).get("currency") or "EUR"

    value, cost = portfolio_totals(dated, eur_txns, price_of, currency_of, fx_now)
    _, realised = compute_positions(eur_txns)

    cash_flows: list[tuple[date, float]] = []
    income = bought = 0.0
    for tx in eur_txns:
        try:
            d = datetime.strptime(_d10(tx["transaction_date"]), "%Y-%m-%d").date()
        except ValueError:
            continue
        amount = float(tx["total_amount"] or 0)
        t = (tx.get("transaction_type") or "").lower()
        if t == "buy":
            cash_flows.append((d, -amount))
            bought += amount
        elif t == "sell":
            cash_flows.append((d, amount))
        elif t in ("dividend", "interest"):
            cash_flows.append((d, amount))
            income += amount

    gain = value - cost + realised + income
    inception = min((d for d, _ in cash_flows), default=None)
    irr, irr_reason = money_weighted_irr_with_reason(cash_flows, value)
    return {
        "invested_eur": round(cost, 2),
        "capital_invested_eur": round(bought, 2),
        "current_value_eur": round(value, 2),
        "realised_pnl_eur": round(realised, 2),
        "unrealised_pnl_eur": round(value - cost, 2),
        "income_eur": round(income, 2),
        "total_gain_eur": round(gain, 2),
        "total_return_pct": round(gain / bought * 100, 2) if bought > 0 else None,
        "money_weighted_irr_pct": irr,
        "money_weighted_irr_reason": irr_reason,
        "inception_date": inception.isoformat() if inception else None,
        "cash_flows": cash_flows,
    }


def to_eur_closes(
    closes: list[tuple[str, float]], currency: str, fx_on: FxOn
) -> list[tuple[str, float]]:
    """Convert ``(date, close)`` pairs to EUR at each day's rate.

    A USD index measured in USD leaves out the currency move a euro investor
    actually lives through, so every benchmark is compared in EUR.
    """
    cur = (currency or "EUR").upper()
    if cur == "EUR":
        return list(closes)
    return [(d, p * fx_on(cur, d)) for d, p in closes]
