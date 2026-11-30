"""Broker cash check: the broker's real cash balance vs the implied cash.

The implied cash of a portfolio (``GET /analytics/dq/reconciliation``:
bookings − buys + sells + dividends + interest, in EUR) is only as good as
the ledger behind it. This module compares it with what the broker itself
says it holds, so a missing row or a currency mistake shows up as a gap.

Where the real figure comes from (newest ``as_of`` wins, a tie goes to the
hand-entered one):

- **Hand-entered** (``source: "manual"``): app setting
  ``broker_cash:{portfolio_id}`` = ``{"amount", "currency", "as_of"}``, set on
  Diagnostics › Data quality (``PUT /analytics/dq/broker-cash/{id}``).
- **Provider-reported** (``source: "account_valuation"``): the ``cash`` of an
  ``account_valuations`` row (Indexa API). A never-fetched row (``as_of`` in
  1970) is ignored. This module only reads that table.

The balance-sheet "Broker cash" lines (``cash:{portfolio_id}``) are the cash
ledger, i.e. computed from the same rows as the implied cash: comparing with
them would be circular, so they are never a source here.
"""

from __future__ import annotations

import json
from datetime import date
from typing import Any, Callable, Optional

SETTING_PREFIX = "broker_cash:"
# A gap is flagged when it exceeds max(GAP_FLOOR_EUR, GAP_SHARE × invested).
GAP_FLOOR_EUR = 50.0
GAP_SHARE = 0.01
# The finding key carries the gap rounded to this many euros, so a checked
# finding re-opens once the gap moves to another step (see finding_key).
GAP_STEP_EUR = 50

FxOn = Callable[[str, Any], float]


def _to_date(value: Any) -> Optional[date]:
    try:
        return date.fromisoformat(str(value or "")[:10])
    except ValueError:
        return None


def get_manual(db: Any, portfolio_id: int) -> Optional[dict]:
    """The hand-entered figure of one portfolio, or None."""
    getter = getattr(db, "get_setting", None)
    raw = getter(f"{SETTING_PREFIX}{portfolio_id}") if getter else None
    if not raw:
        return None
    try:
        row = json.loads(raw)
    except (TypeError, ValueError):
        return None
    if not isinstance(row, dict) or _to_date(row.get("as_of")) is None:
        return None
    try:
        amount = float(row.get("amount"))
    except (TypeError, ValueError):
        return None
    return {
        "amount": amount,
        "currency": (row.get("currency") or "EUR").strip().upper(),
        "as_of": str(row["as_of"])[:10],
    }


def set_manual(
    db: Any, portfolio_id: int, amount: float, currency: str, as_of: str
) -> dict:
    """Store the broker's cash balance as the user read it.

    Raises:
        ValueError: a date that is not YYYY-MM-DD or lies in the future.
    """
    day = _to_date(as_of)
    if day is None or len(str(as_of).strip()) != 10:
        raise ValueError("as_of must be a date (YYYY-MM-DD)")
    if day > date.today():
        raise ValueError("as_of must not be in the future")
    row = {
        "amount": float(amount),
        "currency": (currency or "EUR").strip().upper() or "EUR",
        "as_of": day.isoformat(),
    }
    db.set_setting(f"{SETTING_PREFIX}{portfolio_id}", json.dumps(row))
    return row


def delete_manual(db: Any, portfolio_id: int) -> None:
    """Forget the hand-entered figure of one portfolio."""
    db.delete_setting(f"{SETTING_PREFIX}{portfolio_id}")


def has_any_figure(db: Any) -> bool:
    """Whether any portfolio has a broker cash figure (cheap, no FX)."""
    return bool(actual_cash(db, lambda cur, d: 1.0))


def actual_cash(db: Any, fx_on: FxOn) -> dict[int, dict]:
    """The broker-stated cash per portfolio id, newest source first.

    Args:
        db: Database.
        fx_on: ``(currency, date) -> EUR rate``; the figure converts at its
            own ``as_of`` date.

    Returns:
        ``{portfolio_id: {amount, currency, amount_eur, as_of, source}}`` for
        every portfolio that has a figure.
    """
    found: dict[int, dict] = {}
    lister = getattr(db, "get_account_valuations", None)
    for v in (lister() if lister else []) or []:
        day = _to_date(v.get("as_of"))
        if day is None or day.year <= 1970:
            continue
        found[v["portfolio_id"]] = {
            "amount": float(v.get("cash") or 0),
            "currency": (v.get("currency") or "EUR").upper(),
            "as_of": day.isoformat(),
            "source": "account_valuation",
        }
    settings = getattr(db, "list_settings", None)
    for key in (settings(SETTING_PREFIX) if settings else {}).keys():
        try:
            pid = int(key[len(SETTING_PREFIX) :])
        except ValueError:
            continue
        row = get_manual(db, pid)
        if row is None:
            continue
        other = found.get(pid)
        if other is None or row["as_of"] >= other["as_of"]:
            found[pid] = {**row, "source": "manual"}
    for row in found.values():
        rate = 1.0 if row["currency"] == "EUR" else fx_on(row["currency"], row["as_of"])
        row["amount_eur"] = round(row["amount"] * rate, 2)
    return found


def gap_threshold(invested_value_eur: float) -> float:
    """The gap that counts: max(€50, 1% of the invested value)."""
    return round(max(GAP_FLOOR_EUR, GAP_SHARE * abs(invested_value_eur or 0)), 2)


def finding_key(portfolio_id: int, gap_eur: float) -> str:
    """``cash:<portfolio_id>:<gap rounded to €50>``.

    A checked finding stays hidden until its id changes (``action_item_acks``),
    so the rounded gap in the key is what re-opens it: the same gap keeps the
    same key whatever prices do, a gap that moves to another €50 step is a new
    finding. Both figures behind the gap are fixed between data edits
    (trade-date FX for the ledger, as-of-date FX for the broker figure).
    """
    step = int(round(gap_eur / GAP_STEP_EUR)) * GAP_STEP_EUR
    return f"cash:{portfolio_id}:{step}"


def check_portfolio(
    row: dict, actual: Optional[dict], latest_activity: Optional[str]
) -> dict:
    """The additive cash-check fields of one reconciliation row.

    Args:
        row: A reconciliation row (``portfolio_id``, ``implied_cash``,
            ``invested_value``).
        actual: Its :func:`actual_cash` entry, or None.
        latest_activity: Newest transaction or booking date (YYYY-MM-DD).

    Returns:
        ``actual_cash`` and friends (all None without a figure), ``cash_gap``
        (implied − actual, EUR), ``cash_gap_threshold``, ``cash_gap_over``,
        ``cash_figure_stale`` and ``cash_finding`` (a finding dict or None).
    """
    out: dict[str, Any] = {
        "actual_cash": None,
        "actual_cash_amount": None,
        "actual_cash_currency": None,
        "actual_cash_as_of": None,
        "actual_cash_source": None,
        "cash_gap": None,
        "cash_gap_threshold": gap_threshold(row.get("invested_value") or 0),
        "cash_gap_over": False,
        "cash_figure_stale": False,
        "latest_activity_date": latest_activity,
        "cash_finding": None,
    }
    if actual is None:
        return out
    gap = round(float(row["implied_cash"]) - actual["amount_eur"], 2)
    stale = bool(latest_activity and latest_activity > actual["as_of"])
    over = abs(gap) > out["cash_gap_threshold"]
    out.update(
        {
            "actual_cash": actual["amount_eur"],
            "actual_cash_amount": actual["amount"],
            "actual_cash_currency": actual["currency"],
            "actual_cash_as_of": actual["as_of"],
            "actual_cash_source": actual["source"],
            "cash_gap": gap,
            "cash_gap_over": over,
            "cash_figure_stale": stale,
        }
    )
    if over:
        side = "more" if gap > 0 else "less"
        description = (
            f"The ledger implies €{abs(gap):,.2f} {side} cash than the broker "
            f"reports (€{actual['amount_eur']:,.2f} on {actual['as_of']}); "
            f"the threshold is €{out['cash_gap_threshold']:,.2f}."
        )
        if stale:
            description += (
                f" Cash figure dated {actual['as_of']}, trades since then: "
                "update it before reading much into the gap."
            )
        out["cash_finding"] = {
            "key": finding_key(row["portfolio_id"], gap),
            "check": "cash_gap",
            "portfolio_id": row["portfolio_id"],
            "portfolio_name": row.get("portfolio_name"),
            # A figure older than the latest trade never raises severity.
            "severity": "info" if stale else "warning",
            "stale": stale,
            "gap": gap,
            "threshold": out["cash_gap_threshold"],
            "implied_cash": row["implied_cash"],
            "actual_cash": actual["amount_eur"],
            "actual_as_of": actual["as_of"],
            "source": actual["source"],
            "description": description,
        }
    return out
