"""Utility bills: usage and unit cost by month, why a bill changed, bank links.

A bill explains a payment, it is not one: the bank row stays the only source for
spending, budget and forecast. Nothing here writes a spending row.
"""

import logging
import unicodedata
from datetime import date, timedelta
from typing import Any, Dict, Iterable, List, Optional, Tuple

from portf_manager.services.spending_insights import (
    effective_data_through,
    shift_month,
)

logger = logging.getLogger(__name__)

KINDS = ("electricity", "gas", "water")
UNITS = {"electricity": "kWh", "gas": "kWh", "water": "m3"}
CAUSES = ("usage", "price", "fixed", "tax", "other")
CAUSE_LABELS = {
    "usage": "usage",
    "price": "price",
    "fixed": "fixed costs",
    "tax": "tax",
    "other": "other",
}
PARTS = ("variable_eur", "fixed_eur", "tax_eur", "other_eur")

# The charge is looked for this many days around the due date.
DUE_BEFORE_DAYS = 5
DUE_AFTER_DAYS = 15
# Without a due date: this many days after the issue date or the period's end.
NO_DUE_AFTER_DAYS = 45
# An account counts as in use when it has a row this close before the window.
ACCOUNT_ACTIVE_DAYS = 60
# A bill longer than this is spread evenly over months it really varied in.
ESTIMATED_AFTER_DAYS = 45
# A bill is flagged once the bank data has been past its window this long ...
NOT_FOUND_GRACE_DAYS = 7
# ... and only while it is recent, so loading old bills raises no flood.
NOT_FOUND_RECENT_DAYS = 90
# Share of days two periods must share to be "the same period last year".
SAME_PERIOD_SHARE = 0.8

# Pseudo band for usage cost outside the priced bands (grid adjustments).
_REST = "\0rest"


def _day(text: str) -> date:
    return date.fromisoformat(str(text)[:10])


def bill_days(bill: dict) -> int:
    """Days a bill covers, both ends included."""
    return (_day(bill["period_end"]) - _day(bill["period_start"])).days + 1


def has_parts(bill: dict) -> bool:
    """Whether the bill's cost parts were filled in."""
    return all(bill.get(p) is not None for p in PARTS)


# ── Why it changed ─────────────────────────────────────────────────────────


def bill_figures(bill: dict) -> dict:
    """A bill as the figures ``explain_change`` compares.

    Returns:
        ``{total, usage, days, variable, fixed, tax, other, bands}``. ``bands``
        is ``{band: (usage, cost)}`` including the usage cost outside the
        bands, or None when the bill has no lines. ``other`` takes the rounding
        between the parts and the total, so the figures always add up.
    """
    figures: Dict[str, Any] = {
        "total": float(bill["total_eur"]),
        "usage": float(bill["usage"]),
        "days": bill_days(bill),
        "variable": None,
        "fixed": None,
        "tax": None,
        "other": None,
        "bands": None,
    }
    if not has_parts(bill):
        return figures
    variable, fixed, tax = (float(bill[p]) for p in PARTS[:3])
    figures.update(
        variable=variable,
        fixed=fixed,
        tax=tax,
        other=figures["total"] - variable - fixed - tax,
    )
    bands: Dict[str, Tuple[float, float]] = {}
    for line in bill.get("usage_lines") or []:
        used, cost = bands.get(line["band"], (0.0, 0.0))
        bands[line["band"]] = (
            used + line["usage"],
            cost + line["usage"] * line["unit_price"],
        )
    if bands:
        rest = variable - sum(cost for _used, cost in bands.values())
        bands[_REST] = (sum(used for used, _cost in bands.values()), rest)
        figures["bands"] = bands
    return figures


def _no_split(delta: float, reason: str) -> dict:
    return {"delta_eur": round(delta, 2), "causes": None, "reason": reason}


def explain_change(before: dict, after: dict) -> dict:
    """Split the change between two bills into causes that add up exactly.

    With base ``B = variable + fixed``, tax rate ``t = tax / B`` and
    ``k = 1 + average(t)``: usage is ``k * sum(change in usage * average
    price)`` and price ``k * sum(change in price * average usage)``, both per
    band; fixed is ``k * change in fixed``; tax is ``change in t *
    average(B)``; other is the change in untaxed extras. Usage moved to a
    cheaper band is therefore a usage effect, and price means the tariff.

    Args:
        before: ``bill_figures`` of the earlier bill.
        after: ``bill_figures`` of the later one.

    Returns:
        ``{delta_eur, causes, reason}``; ``causes`` is ``{usage, price, fixed,
        tax, other}`` in EUR, or None with a reason when a side lacks its parts.
    """
    delta = after["total"] - before["total"]
    if before["variable"] is None or after["variable"] is None:
        return _no_split(delta, "One of the bills has no cost parts.")
    base_0 = before["variable"] + before["fixed"]
    base_1 = after["variable"] + after["fixed"]
    if base_0 <= 0 or base_1 <= 0:
        return _no_split(delta, "One of the bills has no cost before tax.")

    bands_0, bands_1 = before["bands"], after["bands"]
    if not bands_0 or not bands_1 or set(bands_0) != set(bands_1):
        # Different or missing bands: compare on the total usage instead.
        bands_0 = {"all": (before["usage"], before["variable"])}
        bands_1 = {"all": (after["usage"], after["variable"])}

    usage_effect = price_effect = 0.0
    for band, (used_0, cost_0) in bands_0.items():
        used_1, cost_1 = bands_1[band]
        if (not used_0 and abs(cost_0) > 0.005) or (not used_1 and abs(cost_1) > 0.005):
            return _no_split(delta, "One of the bills has a usage cost but no usage.")
        if not used_0 and not used_1:
            continue
        # A band not used on one side has no price there: only usage changed.
        price_0 = cost_0 / used_0 if used_0 else cost_1 / used_1
        price_1 = cost_1 / used_1 if used_1 else price_0
        usage_effect += (used_1 - used_0) * (price_0 + price_1) / 2
        price_effect += (price_1 - price_0) * (used_0 + used_1) / 2

    rate_0, rate_1 = before["tax"] / base_0, after["tax"] / base_1
    k = 1 + (rate_0 + rate_1) / 2
    causes = {
        "usage": k * usage_effect,
        "price": k * price_effect,
        "fixed": k * (after["fixed"] - before["fixed"]),
        "tax": (rate_1 - rate_0) * (base_0 + base_1) / 2,
        "other": after["other"] - before["other"],
    }
    rounded = {name: round(value, 2) for name, value in causes.items()}
    # Cents lost in rounding go to the largest cause, so the parts still add up.
    largest = max(causes, key=lambda name: abs(causes[name]))
    rounded[largest] = round(
        rounded[largest] + round(delta, 2) - sum(rounded.values()), 2
    )
    # no "-0.0"
    rounded = {name: value + 0.0 for name, value in rounded.items()}
    return {"delta_eur": round(delta, 2) + 0.0, "causes": rounded, "reason": None}


def _signed(value: float) -> str:
    return f"{'+' if value >= 0 else '-'}{abs(value):,.2f} EUR"


def change_sentence(change: dict, against: str) -> str:
    """One plain sentence for a change, biggest causes first."""
    delta = change["delta_eur"]
    if abs(delta) < 0.005:
        head = f"The same amount as {against}"
    else:
        word = "more" if delta > 0 else "less"
        head = f"{abs(delta):,.2f} EUR {word} than {against}"
    if not change["causes"]:
        return f"{head}. {change['reason']}"
    ranked = sorted(change["causes"].items(), key=lambda c: -abs(c[1]))
    told = [f"{CAUSE_LABELS[n]} {_signed(v)}" for n, v in ranked if abs(v) >= 0.01]
    return f"{head}: {', '.join(told)}." if told else f"{head}."


def _compare(before: dict, after: dict, against: str) -> dict:
    change = explain_change(bill_figures(before), bill_figures(after))
    days_0, days_1 = bill_days(before), bill_days(after)
    sentence = change_sentence(change, against)
    if days_0 != days_1:
        sentence += f" It covers {days_1} days, the other one {days_0}."
    return {
        **change,
        "sentence": sentence,
        "bill_id": after["id"],
        "against_id": before["id"],
        "days": days_1,
        "against_days": days_0,
        "usage_change": round(float(after["usage"]) - float(before["usage"]), 3),
    }


def _a_year_earlier(day: date) -> date:
    try:
        return day.replace(year=day.year - 1)
    except ValueError:
        # 29 February
        return day.replace(year=day.year - 1, day=28)


def _same_period_last_year(bill: dict, bills: Iterable[dict]) -> Optional[dict]:
    """The bill that covers most of the same days one year earlier."""
    start = _a_year_earlier(_day(bill["period_start"]))
    end = _a_year_earlier(_day(bill["period_end"]))
    best, best_days = None, 0
    for other in bills:
        first = max(start, _day(other["period_start"]))
        last = min(end, _day(other["period_end"]))
        shared = (last - first).days + 1
        if shared > best_days:
            best, best_days = other, shared
    if best is None:
        return None
    longest = max((end - start).days + 1, bill_days(best))
    return best if best_days >= SAME_PERIOD_SHARE * longest else None


# ── Months ─────────────────────────────────────────────────────────────────


def _months_of(start: date, end: date) -> Iterable[Tuple[str, date, date]]:
    """``(month, first day, last day)`` for each month a period touches."""
    first = start
    while first <= end:
        month = first.strftime("%Y-%m")
        next_first = _day(f"{shift_month(month, 1)}-01")
        last = min(end, next_first - timedelta(days=1))
        yield month, first, last
        first = next_first


def monthly(bills: List[dict]) -> Dict[str, dict]:
    """Cost and usage per calendar month, each bill spread evenly by day.

    Returns:
        ``{month: {month, total_eur, usage, unit_cost, complete, estimated}}``
        for every month from the first bill to the last, months without a bill
        included. ``complete`` means bills cover every day of it; ``estimated``
        that a bill of more than ``ESTIMATED_AFTER_DAYS`` days is spread over it.
    """
    out: Dict[str, dict] = {}
    covered: Dict[str, set] = {}
    for bill in bills:
        start, end = _day(bill["period_start"]), _day(bill["period_end"])
        days = bill_days(bill)
        for month, first, last in _months_of(start, end):
            entry = out.setdefault(
                month, {"month": month, "total": 0.0, "usage": 0.0, "estimated": False}
            )
            share = ((last - first).days + 1) / days
            entry["total"] += float(bill["total_eur"]) * share
            entry["usage"] += float(bill["usage"]) * share
            entry["estimated"] |= days > ESTIMATED_AFTER_DAYS
            covered.setdefault(month, set()).update(range(first.day, last.day + 1))
    if not out:
        return {}
    month, final = min(out), max(out)
    result = {}
    while month <= final:
        entry = out.get(
            month, {"month": month, "total": 0.0, "usage": 0.0, "estimated": False}
        )
        month_days = (_day(f"{shift_month(month, 1)}-01") - _day(f"{month}-01")).days
        result[month] = {
            "month": month,
            "total_eur": round(entry["total"], 2),
            "usage": round(entry["usage"], 3),
            "unit_cost": _unit_cost(entry["total"], entry["usage"]),
            "complete": len(covered.get(month, ())) == month_days,
            "estimated": entry["estimated"],
        }
        month = shift_month(month, 1)
    return result


def _unit_cost(total: float, usage: float) -> Optional[float]:
    return round(total / usage, 4) if usage > 0 else None


def _window(months: Dict[str, dict], end_month: str) -> Optional[dict]:
    """Totals of the 12 months up to ``end_month``; None unless all complete."""
    names = [shift_month(end_month, -i) for i in range(11, -1, -1)]
    rows = [months.get(m) for m in names]
    if any(r is None or not r["complete"] for r in rows):
        return None
    total = sum(r["total_eur"] for r in rows)
    usage = sum(r["usage"] for r in rows)
    return {
        "from": names[0],
        "to": names[-1],
        "total_eur": round(total, 2),
        "usage": round(usage, 3),
        "unit_cost": _unit_cost(total, usage),
    }


def period_gaps(bills: List[dict]) -> List[dict]:
    """Days between the first and the last bill that no bill covers."""
    gaps = []
    covered_to: Optional[date] = None
    for bill in sorted(bills, key=lambda b: b["period_start"]):
        start, end = _day(bill["period_start"]), _day(bill["period_end"])
        if covered_to and start > covered_to + timedelta(days=1):
            gaps.append(
                {
                    "from": (covered_to + timedelta(days=1)).isoformat(),
                    "to": (start - timedelta(days=1)).isoformat(),
                }
            )
        covered_to = max(covered_to, end) if covered_to else end
    return gaps


# ── Bank charge ────────────────────────────────────────────────────────────


def charge_window(bill: dict) -> Tuple[date, date]:
    """First and last day the bank charge of a bill is looked for."""
    if bill.get("due_on"):
        due = _day(bill["due_on"])
        return (
            due - timedelta(days=DUE_BEFORE_DAYS),
            due + timedelta(days=DUE_AFTER_DAYS),
        )
    start = _day(bill.get("issued_on") or bill["period_end"])
    return start, start + timedelta(days=NO_DUE_AFTER_DAYS)


def _fold(text: Optional[str]) -> str:
    """Lower-case letters and digits only, without accents."""
    plain = unicodedata.normalize("NFKD", text or "")
    return "".join(c for c in plain.lower() if c.isalnum() and c.isascii())


def _known_names(supplier: str, bills: List[dict]) -> List[str]:
    """How the bank names a supplier: its name, and what was linked by hand.

    A bank often shows a legal name. Once the user links one bill of a supplier,
    that merchant is recognised for its next bills.
    """
    names = {_fold(supplier)}
    for bill in bills:
        if bill.get("link_source") == "manual" and bill.get("linked_merchant"):
            if _fold(bill["supplier"]) == _fold(supplier):
                names.add(_fold(bill["linked_merchant"]))
    return [n for n in names if n]


def _names_supplier(row: dict, names: List[str]) -> bool:
    text = _fold(f"{row.get('merchant') or ''} {row.get('description') or ''}")
    return any(name in text for name in names)


def find_candidates(db: Any, bill: dict, bills: Optional[List[dict]] = None) -> list:
    """Bank rows that could be a bill's charge, the supplier's own first.

    Same amount to the cent, in EUR, inside the charge window, not a transfer
    and not linked to another bill. Each row carries ``names_supplier``.
    """
    bills = bills if bills is not None else db.list_utility_bills()
    taken = {b["spending_id"] for b in bills if b["spending_id"]}
    names = _known_names(bill["supplier"], bills)
    first, last = charge_window(bill)
    rows = db.list_spending_transactions(
        start_date=first.isoformat(), end_date=last.isoformat(), is_transfer=False
    )
    found = [
        {**row, "names_supplier": _names_supplier(row, names)}
        for row in rows
        if row["id"] not in taken
        and (row.get("currency") or "EUR").upper() == "EUR"
        and abs(float(row["amount"]) + float(bill["total_eur"])) < 0.005
    ]
    return sorted(found, key=lambda r: (not r["names_supplier"], r["date"], r["id"]))


def link_bills(db: Any) -> int:
    """Link every open bill that has exactly one certain charge.

    Certain: the only row with the amount in the window, and it names the
    supplier. Anything less is left as a suggestion. A link the user removed is
    not made again.

    Returns:
        How many bills were linked.
    """
    linked = 0
    bills = db.list_utility_bills()
    for bill in bills:
        if bill["spending_id"] or bill["link_source"] == "rejected":
            continue
        found = find_candidates(db, bill, bills)
        if len(found) == 1 and found[0]["names_supplier"]:
            db.set_utility_bill_link(bill["id"], found[0]["id"], "auto")
            bill["spending_id"] = found[0]["id"]
            linked += 1
    return linked


def link_bills_quietly(db: Any) -> int:
    """``link_bills`` for callers whose own work must not fail on it."""
    try:
        return link_bills(db)
    except Exception:
        logger.exception("Linking utility bills to bank rows failed")
        return 0


def _last_rows(db: Any) -> Dict[int, str]:
    """Date of the newest bank row per account."""
    ranges = db.get_portfolio_date_ranges()
    return {
        pid: str(r["last_spending_date"])[:10]
        for pid, r in ranges.items()
        if r.get("last_spending_date")
    }


def link_status(bill: dict, bills: List[dict], last_rows: Dict[int, str]) -> dict:
    """``{status, data_through}`` of a bill's bank charge.

    ``linked``; ``waiting`` while the bank data does not reach the end of the
    window (a missing statement is never read as a missing payment);
    ``not_found`` once it does. The account that paid this supplier before
    decides, else every account in use around the window.
    """
    if bill["spending_id"]:
        return {"status": "linked", "data_through": None}
    first, last = charge_window(bill)
    payers = [
        b
        for b in bills
        if b.get("linked_portfolio_id")
        and _fold(b["supplier"]) == _fold(bill["supplier"])
    ]
    if payers:
        payer = max(payers, key=lambda b: b["linked_date"])["linked_portfolio_id"]
        through = last_rows.get(payer)
    else:
        active_from = (first - timedelta(days=ACCOUNT_ACTIVE_DAYS)).isoformat()
        through = effective_data_through(last_rows, active_from)["effective"]
    reached = through is not None and through > last.isoformat()
    return {"status": "not_found" if reached else "waiting", "data_through": through}


def annotated_bills(db: Any) -> List[dict]:
    """Every bill with ``days``, ``unit_cost``, ``status`` and ``data_through``."""
    bills = db.list_utility_bills()
    last_rows = _last_rows(db) if bills else {}
    return [
        {
            **bill,
            "days": bill_days(bill),
            "unit_cost": _unit_cost(float(bill["total_eur"]), float(bill["usage"])),
            **link_status(bill, bills, last_rows),
        }
        for bill in bills
    ]


# ── Summary ────────────────────────────────────────────────────────────────


def _charged_year(bill: dict) -> int:
    """The year a bill's money belongs to: its charge, else when it was due."""
    when = (
        bill.get("linked_date")
        or bill.get("due_on")
        or bill.get("issued_on")
        or bill["period_end"]
    )
    return _day(when).year


def _years(bills: List[dict]) -> List[dict]:
    """Per year charged: billed amount, and how much has a bank row."""
    out: Dict[int, dict] = {}
    for bill in bills:
        row = out.setdefault(
            _charged_year(bill),
            {"bills": 0, "billed_eur": 0.0, "linked_eur": 0.0, "not_linked_eur": 0.0},
        )
        total = float(bill["total_eur"])
        row["bills"] += 1
        row["billed_eur"] += total
        row["linked_eur" if bill["spending_id"] else "not_linked_eur"] += total
    return [
        {
            "year": year,
            "bills": row["bills"],
            **{
                k: round(row[k], 2)
                for k in ("billed_eur", "linked_eur", "not_linked_eur")
            },
        }
        for year, row in sorted(out.items(), reverse=True)
    ]


def summarize_kind(kind: str, bills: List[dict], months: int = 24) -> dict:
    """One utility: months, last 12 against the 12 before, and the last change.

    Args:
        kind: ``electricity``, ``gas`` or ``water``.
        bills: ``annotated_bills`` output of that kind.
        months: how many of the latest months to return.
    """
    ordered = sorted(bills, key=lambda b: (b["period_end"], b["period_start"]))
    by_month = monthly(ordered)
    complete = [m for m, row in by_month.items() if row["complete"]]
    last_complete = max(complete, default=None)
    last_12 = _window(by_month, last_complete) if last_complete else None
    previous_12 = (
        _window(by_month, shift_month(last_complete, -12)) if last_12 else None
    )
    changes = {"previous": None, "last_year": None}
    if ordered:
        latest, earlier = ordered[-1], ordered[:-1]
        if earlier:
            changes["previous"] = _compare(earlier[-1], latest, "the bill before")
        same = _same_period_last_year(latest, earlier)
        if same:
            changes["last_year"] = _compare(
                same, latest, "the same period a year earlier"
            )
    return {
        "kind": kind,
        "unit": UNITS[kind],
        "bills": len(ordered),
        "months": list(by_month.values())[-months:],
        "complete_months": len(complete),
        "last_12": last_12,
        "previous_12": previous_12,
        "years": _years(ordered),
        "changes": changes,
        "gaps": period_gaps(ordered),
        "not_found": sum(1 for b in ordered if b["status"] == "not_found"),
    }


def summarize(db: Any, months: int = 24) -> dict:
    """The Utilities page: one ``summarize_kind`` per utility with bills."""
    bills = annotated_bills(db)
    return {
        "utilities": [
            summarize_kind(kind, [b for b in bills if b["kind"] == kind], months)
            for kind in KINDS
            if any(b["kind"] == kind for b in bills)
        ]
    }


# ── Action Item ────────────────────────────────────────────────────────────


def check_utility_bills(db: Any, today: Optional[date] = None) -> List[dict]:
    """Recent bills whose bank charge never showed up.

    Raised once the bank data has been past the bill's window for
    ``NOT_FOUND_GRACE_DAYS``, for bills whose window closed in the last
    ``NOT_FOUND_RECENT_DAYS``.
    """
    today = today or date.today()
    items = []
    for bill in annotated_bills(db):
        if bill["status"] != "not_found":
            continue
        last = charge_window(bill)[1]
        age = (today - last).days
        settled = _day(bill["data_through"]) - last
        if settled.days < NOT_FOUND_GRACE_DAYS or age > NOT_FOUND_RECENT_DAYS:
            continue
        due = f", due {bill['due_on']}" if bill.get("due_on") else ""
        items.append(
            {
                "id": f"utility:not-charged:{bill['id']}",
                "category": "spending",
                "severity": "medium",
                "title": f"No bank charge found for a {bill['supplier']} bill",
                "detail": (
                    f"{float(bill['total_eur']):,.2f} EUR for {bill['kind']} from "
                    f"{bill['period_start']} to {bill['period_end']}{due}. Your bank "
                    f"rows run to {bill['data_through']}. Link the charge by hand, "
                    "or check with the bank whether it was paid."
                ),
                "link_page": "utilities",
                "context": {"bill_id": bill["id"], "kind": bill["kind"]},
            }
        )
    return items


def overlapping_bills(
    bills: List[dict],
    kind: str,
    period_start: str,
    period_end: str,
    exclude_id: Optional[int] = None,
) -> List[dict]:
    """Stored bills of the same utility that share a day with a period."""
    return [
        b
        for b in bills
        if b["kind"] == kind
        and b["id"] != exclude_id
        and b["period_start"] <= period_end
        and b["period_end"] >= period_start
    ]
