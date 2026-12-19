"""Put a fund's stored daily prices back on the days they belong to.

Until 2026-12-19 the daily price update stored every price under the day it
was fetched. Yahoo publishes a mutual fund's value about two trading days
late, so a fund's history ran that far behind, with Friday's value repeated
on Saturday and Sunday. This rebuilds those rows from Yahoo's own dated
history. Only rows the daily update wrote (source ``yfinance``) are replaced;
manual prices and backfilled closes are kept.
"""

import math
from dataclasses import dataclass, field
from typing import Any, Iterable, Mapping

DAILY_SOURCE = "yfinance"
FUND_TYPE = "mutual_fund"


@dataclass
class RedatePlan:
    """What re-dating one asset's prices would change."""

    asset_id: int
    symbol: str
    # Days whose daily-update row is removed.
    remove: list[str] = field(default_factory=list)
    # ``(day, price)`` rows stored instead, each on the day Yahoo gives it.
    add: list[tuple[str, float]] = field(default_factory=list)
    # Stored rows that already sit on the right day with the right price.
    unchanged: int = 0
    # Why nothing is planned, when that is the case.
    skipped: str = ""

    @property
    def changes(self) -> bool:
        """Whether applying the plan would alter any row."""
        return bool(self.remove or self.add)

    def line(self) -> str:
        """One line for the preview."""
        if self.skipped:
            return f"{self.symbol}: left alone ({self.skipped})"
        return (
            f"{self.symbol}: {len(self.remove)} row(s) removed, "
            f"{len(self.add)} stored on their own day, {self.unchanged} already right"
        )


def _same(a: float, b: float) -> bool:
    return math.isclose(a, b, rel_tol=1e-6, abs_tol=1e-6)


def plan_redate(
    asset: Mapping[str, Any],
    stored: Iterable[Mapping[str, Any]],
    true_closes: Mapping[str, float],
) -> RedatePlan:
    """Compare an asset's stored prices with the source's dated closes.

    Args:
        asset: The asset row (``id``, ``symbol``).
        stored: Its stored price rows (``price_date``, ``price``, ``source``).
        true_closes: ``{YYYY-MM-DD: close}`` from the price source, in the
            asset's currency.

    Returns:
        The plan. Days before the first daily-update row and after the last
        dated close are left as they are.
    """
    plan = RedatePlan(asset_id=int(asset["id"]), symbol=str(asset.get("symbol", "")))
    closes = {
        str(day)[:10]: float(price)
        for day, price in true_closes.items()
        if isinstance(price, (int, float)) and math.isfinite(price) and price > 0
    }
    if not closes:
        plan.skipped = "the price source has no dated history for it"
        return plan

    daily: dict[str, float] = {}
    other_days: set[str] = set()
    for row in stored:
        day = str(row.get("price_date"))[:10]
        if row.get("source") == DAILY_SOURCE:
            daily[day] = float(row["price"])
        else:
            other_days.add(day)
    if not daily:
        plan.skipped = "no daily-update prices stored"
        return plan

    first, last_true = min(daily), max(closes)
    for day, price in sorted(daily.items()):
        if day in closes and _same(closes[day], price):
            plan.unchanged += 1
        else:
            # Wrong day, a weekend copy, or a day after the newest real close.
            plan.remove.append(day)
    kept = {d for d in daily if d not in plan.remove}
    for day, price in sorted(closes.items()):
        if first <= day <= last_true and day not in kept and day not in other_days:
            plan.add.append((day, price))
    return plan


def apply_redate(db: Any, plan: RedatePlan) -> tuple[int, int]:
    """Apply one plan in a single transaction.

    Args:
        db: The ``Database``.
        plan: From :func:`plan_redate`.

    Returns:
        ``(rows removed, rows added)``.
    """
    if not plan.changes:
        return 0, 0
    with db.get_connection() as conn:
        removed = 0
        for day in plan.remove:
            removed += conn.execute(
                "DELETE FROM prices WHERE asset_id = ? AND price_date = ? "
                "AND price_type = 'close' AND source = ?",
                (plan.asset_id, day, DAILY_SOURCE),
            ).rowcount
        before = conn.total_changes
        conn.executemany(
            "INSERT OR IGNORE INTO prices "
            "(asset_id, price, price_date, price_type, source) "
            "VALUES (?, ?, ?, 'close', ?)",
            [(plan.asset_id, price, day, DAILY_SOURCE) for day, price in plan.add],
        )
        added = conn.total_changes - before
        conn.commit()
    # Stored daily snapshots were valued with the misdated prices: have them
    # recomputed from the first changed day (the next daily snapshot does it).
    db.mark_history_dirty(min(plan.remove + [day for day, _ in plan.add]))
    return removed, added
