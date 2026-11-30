"""Which portfolios the return figures cover ("leave out of performance").

A portfolio can be marked ``exclude_from_performance`` (schema v48): employer
shares or other holdings the owner didn't choose as investments. It stays in
net worth, holdings, tax, dividends and data quality, but the time-weighted
return, the money-weighted IRR, total return, the risk metrics and return
attribution leave it out.

The daily ``portfolio_snapshots`` row holds only the aggregate value and cost.
``portfolio_snapshot_parts`` holds each portfolio's share of the same day,
written by the same builder (live ``POST /snapshot`` and the backfill). The
series used here is ``aggregate − Σ excluded parts`` for value and cost, and
the realised gains booked by the excluded portfolios' sells are taken out of
the realised-gain series. That keeps the flow adjustment exact: a day's flow
``ΔCost − realised`` equals purchases minus sale proceeds whatever the cost
method, so ``flow(aggregate) − flow(excluded)`` is the included part's flow.
With nothing excluded the stored aggregate is used unchanged, to the cent.

Changing the flag needs no rebuild: the parts are stored for every
portfolio. A day without parts for an excluded portfolio that already held
something then (history written before v48, until the backfill fills it) is
left out of the series rather than guessed; ``missing_days`` counts them.
"""

from __future__ import annotations

from typing import Any, Callable, Optional

from portf_manager.services.risk_metrics import (
    daily_realised_gains,
    daily_realised_gains_by_portfolio,
)

# After subtracting, a value or cost this small (EUR) is rounding residue
# (aggregate and parts are each rounded to the cent): it is set to zero, or a
# day with nothing held would read as a ±100 % move on a cent.
_RESIDUE_EUR = 1.0


def _d10(value: Any) -> str:
    return str(value or "")[:10]


def excluded_portfolios(db: Any) -> list[dict]:
    """Portfolios left out of the return figures: ``[{id, name}]``."""
    getter = getattr(db, "get_performance_excluded_portfolios", None)
    return list(getter()) if getter else []


def performance_series(
    db: Any,
    fx_on: Callable[[str, str], float],
    transactions: Optional[list[dict]] = None,
) -> dict[str, Any]:
    """Daily snapshots and realised gains for the included portfolios.

    Args:
        db: Database handle.
        fx_on: ``(currency, date)`` → EUR rate on that date.
        transactions: all transactions (read from *db* when None).

    Returns:
        ``snapshots`` (``{snapshot_date, total_value_eur, total_cost_eur}``,
        oldest first), ``realised`` (``{day: EUR gain}``), ``transactions``
        (the included, dated ones), ``excluded`` (``[{id, name}]``),
        ``excluded_ids`` (set) and ``missing_days`` (days dropped because an
        excluded portfolio's part was not stored for them).
    """
    snapshots = db.get_snapshots(limit=100_000)
    txs = [
        t
        for t in (
            transactions if transactions is not None else db.get_all_transactions()
        )
        if t.get("transaction_date")
    ]
    excluded = excluded_portfolios(db)
    ids = {int(p["id"]) for p in excluded}
    if not ids:
        return {
            "snapshots": snapshots,
            "realised": daily_realised_gains(txs, fx_on),
            "transactions": txs,
            "excluded": [],
            "excluded_ids": set(),
            "missing_days": 0,
        }

    included_txs = [t for t in txs if t.get("portfolio_id") not in ids]
    realised = daily_realised_gains(txs, fx_on)
    by_portfolio = daily_realised_gains_by_portfolio(
        [t for t in txs if t.get("portfolio_id") in ids], fx_on
    )
    for pid in ids:
        for day, gain in by_portfolio.get(pid, {}).items():
            realised[day] = realised.get(day, 0.0) - gain

    # Each excluded portfolio's first trade: before it, its part is zero
    # whether or not a row was stored.
    first_day: dict[int, str] = {}
    for t in txs:
        pid = t.get("portfolio_id")
        if pid in ids:
            day = _d10(t["transaction_date"])
            if pid not in first_day or day < first_day[pid]:
                first_day[pid] = day
    included_first = min(
        (_d10(t["transaction_date"]) for t in included_txs), default=None
    )

    parts: dict[str, dict[int, tuple[float, float]]] = {}
    for row in db.get_snapshot_parts(ids):
        parts.setdefault(_d10(row["snapshot_date"]), {})[int(row["portfolio_id"])] = (
            float(row["value_eur"] or 0),
            float(row["cost_eur"] or 0),
        )

    out: list[dict] = []
    missing = 0
    for snap in snapshots:
        day = _d10(snap["snapshot_date"])
        # Before the first included trade there is nothing to measure.
        if included_first is None or day < included_first:
            continue
        day_parts = parts.get(day, {})
        needed = [pid for pid, first in first_day.items() if first <= day]
        if any(pid not in day_parts for pid in needed):
            missing += 1
            continue
        value = float(snap["total_value_eur"] or 0)
        cost = float(snap["total_cost_eur"] or 0)
        for pid in needed:
            value -= day_parts[pid][0]
            cost -= day_parts[pid][1]
        out.append(
            {
                "snapshot_date": snap["snapshot_date"],
                "total_value_eur": 0.0 if abs(value) < _RESIDUE_EUR else value,
                "total_cost_eur": 0.0 if abs(cost) < _RESIDUE_EUR else cost,
            }
        )
    return {
        "snapshots": out,
        "realised": realised,
        "transactions": included_txs,
        "excluded": excluded,
        "excluded_ids": ids,
        "missing_days": missing,
    }
