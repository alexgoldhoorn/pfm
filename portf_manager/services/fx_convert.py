"""Transaction amounts in EUR: the one place a sum across assets converts.

Every transaction's ``total_amount`` is in that transaction's own currency
(``t.currency``, falling back to the asset's). Adding two rows of different
currencies without converting them gives a number in no currency at all; the
implied-cash reconciliation did that for months. Any sum of ``total_amount``
across assets goes through :func:`amount_eur` (the guard test
``tests/unit/test_fx_sum_guard.py`` enforces it).

Rates are transaction-date FX (:func:`fx_on`): historical closes from
``market.get_fx_eur_on``, memoised per worker, with the current rate as the
fallback for today or an unparseable date.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any, Callable, Optional

from portf_manager import market

# ``(currency, date)`` -> EUR rate on that date. Same shape as
# ``services.performance.FxOn``.
FxOn = Callable[[str, Any], float]

# Historical rates are immutable: memoise per (currency, date) for the
# lifetime of the worker so per-row loops don't re-hit the kv_cache. The
# analytics and portfolios routers alias this dict.
FX_HIST_MEMO: dict[tuple[str, str], float] = {}


def _to_date(on_date: Any) -> Optional[date]:
    """A date from a date, datetime, 'YYYY-MM-DD...' string or None."""
    if isinstance(on_date, datetime):
        return on_date.date()
    if isinstance(on_date, date):
        return on_date
    if isinstance(on_date, str):
        try:
            return datetime.strptime(on_date[:10], "%Y-%m-%d").date()
        except ValueError:
            return None
    return None


def fx_on(
    db: Any,
    currency: Optional[str],
    on_date: Any,
    current_rate: Optional[Callable[[str], float]] = None,
) -> float:
    """EUR rate for *currency* at *on_date*; the current rate as fallback.

    Args:
        db: Database handle for the FX cache (may be None).
        currency: ISO code; empty means EUR.
        on_date: A date, a 'YYYY-MM-DD...' string, or None (= now).
        current_rate: Today's rate per currency. The routers pass their
            request-pinned rate; the default is ``market.get_fx_eur``.

    Returns:
        The rate. Only genuinely historical (non-stale) rates are memoised.
    """
    cur = (currency or "EUR").strip().upper()
    if cur == "EUR":
        return 1.0
    day = _to_date(on_date)
    # Today (or later) is "now": the caller's current rate, never a second
    # lookup that could disagree with it or be memoised for good.
    if day is None or day >= date.today():
        if current_rate is not None:
            return float(current_rate(cur))
        return float(market.get_fx_eur(db, cur)[0])
    memo_key = (cur, day.isoformat())
    if memo_key in FX_HIST_MEMO:
        return FX_HIST_MEMO[memo_key]
    rate, stale = market.get_fx_eur_on(db, cur, day)
    if not stale:
        FX_HIST_MEMO[memo_key] = rate
    return rate


def fx_on_for(db: Any, current_rate: Optional[Callable[[str], float]] = None) -> FxOn:
    """A ``(currency, date) -> rate`` converter bound to *db*, built once."""
    return lambda cur, d: fx_on(db, cur, d, current_rate)


def _field(tx: Any, name: str) -> Any:
    if isinstance(tx, dict):
        return tx.get(name)
    return getattr(tx, name, None)


def amount_eur(tx: Any, fx: FxOn, field: str = "total_amount") -> float:
    """``tx[field]`` in EUR at the transaction's date.

    Args:
        tx: A transaction dict (``currency``, ``transaction_date``) or an
            object with those attributes. A missing currency means EUR.
        fx: ``(currency, date) -> rate``, e.g. :func:`fx_on_for` or a
            router's ``_fx_on_db(db)``.
        field: The amount to convert (``total_amount``, ``tax``, ``fees``).

    Returns:
        The EUR amount. EUR rows are returned as they are, without a lookup.
    """
    amount = float(_field(tx, field) or 0)
    cur = (_field(tx, "currency") or "EUR").strip().upper()
    if cur == "EUR" or amount == 0:
        return amount
    return amount * fx(cur, _field(tx, "transaction_date"))
