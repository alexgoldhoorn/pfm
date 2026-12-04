"""Assets held abroad: does Modelo 720 or 721 have to be filed, and with what.

One implementation behind ``GET /analytics/foreign-assets``, the MCP
``foreign_assets_check`` tool and the Action Item ``check_foreign_assets``.

A Spanish resident files an informative return between 1 January and 31 March
when a block of assets held abroad passes 50,000 EUR: accounts and
securities/funds on Modelo 720, crypto on Modelo 721. Once a block was
declared it is filed again only when it has grown by more than 20,000 EUR.
"Abroad" is the custody country the user set on the portfolio; it is never
inferred from an ISIN. Informational only, not tax advice.
"""

import logging
import re
from datetime import date, timedelta
from typing import Any, Callable, Optional

from portf_manager.positions import _split_currency, compute_positions
from portf_manager.services.cash_ledger import cash_events

logger = logging.getLogger(__name__)

# A block must be declared above this value (per block, every custodian summed).
THRESHOLD_EUR = 50000.0
# A declared block is filed again once it has grown by more than this.
REFILE_INCREASE_EUR = 20000.0
# A price older than this many days before the valuation day is flagged.
STALE_PRICE_DAYS = 10
# A price or bank balance older than this is too old to rule out a filing:
# the block is then "incomplete" instead of "no need".
STALE_GAP_DAYS = 45
# Filing window of the Action Item, in the year after the one declared.
WINDOW_FROM = (1, 1)
WINDOW_TO = (3, 31)
NOTE = (
    "Informational only, not tax advice. Check the current AEAT rules before " "filing."
)

BLOCKS = (
    ("accounts", "720", "Accounts"),
    ("securities", "720", "Securities and funds"),
    ("crypto", "721", "Crypto"),
)
# Manual net-worth lines that could be held abroad but carry no country.
NOT_COVERED_CATEGORIES = (
    "cash",
    "current_account",
    "savings_account",
    "investment_external",
    "pension",
)
_ISIN = re.compile(r"[A-Z]{2}[A-Z0-9]{9}[0-9]")
FxOn = Callable[[str, Any], float]


def _block_of(asset_type: Optional[str]) -> str:
    """The block a held asset belongs to."""
    kind = (asset_type or "").lower()
    if kind == "crypto":
        return "crypto"
    if kind == "cash":
        return "accounts"
    return "securities"


def _q4_days(year: int, day: date) -> list[date]:
    """Calendar days from 1 October of *year* to the valuation day."""
    start = date(year, 10, 1)
    return [start + timedelta(days=i) for i in range((day - start).days + 1)]


def _position_rows(
    db: Any,
    portfolio: dict,
    positions: dict,
    day: date,
    fx_on: FxOn,
    warnings: list,
    gaps: list,
) -> list[tuple[str, dict]]:
    """One ``(block, row)`` per asset the portfolio holds on *day*.

    ``gaps`` collects ``(block, reason)`` for figures too weak to rule out a
    filing (here: a price older than ``STALE_GAP_DAYS``).
    """
    rows = []
    for (pid, asset_id), pos in positions.items():
        quantity = float(pos.get("quantity") or 0)
        if pid != portfolio["id"] or quantity <= 1e-9:
            continue
        asset = db.get_asset(asset_id) or {}
        symbol = asset.get("symbol") or ""
        name = asset.get("name") or symbol
        prices = db.get_price_history(asset_id, end_date=day.isoformat())
        value = None
        price_date = None
        stale = False
        if prices:
            currency, factor = _split_currency(asset.get("currency"))
            price_date = str(prices[0]["price_date"])[:10]
            value = round(
                quantity
                * float(prices[0]["price"])
                * factor
                * fx_on(currency or "EUR", day),
                2,
            )
            stale = (day - date.fromisoformat(price_date)).days > STALE_PRICE_DAYS
            if stale:
                warnings.append(
                    f"{name} at {portfolio['name']} is valued at its price of "
                    f"{price_date}, the last one stored."
                )
        block = _block_of(asset.get("asset_type"))
        if price_date and (day - date.fromisoformat(price_date)).days > STALE_GAP_DAYS:
            gaps.append(
                (block, f"{name} has no price since {price_date}; update its price.")
            )
        if block == "accounts" and value is not None:
            warnings.append(f"Q4 average of {name} uses its year-end value.")
        rows.append(
            (
                block,
                {
                    "portfolio_id": portfolio["id"],
                    "custodian": portfolio["name"],
                    "country": portfolio["country"],
                    "kind": "position",
                    "name": name,
                    "symbol": symbol,
                    "isin": symbol if _ISIN.fullmatch(symbol) else None,
                    "quantity": quantity,
                    "value_eur": value,
                    "q4_average_eur": value if block == "accounts" else None,
                    "price_date": price_date,
                    "stale_price": stale,
                },
            )
        )
    return rows


def _account_row(portfolio: dict, kind: str, value: Any, q4: Any) -> dict:
    return {
        "portfolio_id": portfolio["id"],
        "custodian": portfolio["name"],
        "country": portfolio["country"],
        "kind": kind,
        "name": portfolio["name"] if kind == "bank_account" else "Cash",
        "symbol": None,
        "isin": None,
        "quantity": None,
        "value_eur": value,
        "q4_average_eur": q4,
        "price_date": None,
        "stale_price": False,
    }


def _broker_cash_row(
    portfolio: dict,
    events: list,
    day: date,
    q4: list[date],
    warnings: list,
    gaps: list,
) -> Optional[dict]:
    """The broker's cash on *day* and its Q4 average; None when it never had any."""
    mine = sorted(
        (d, amount) for pid, d, amount in events if pid == portfolio["id"] and d
    )
    if not mine:
        return None

    def balance_on(on: date) -> float:
        iso = on.isoformat()
        return sum(amount for d, amount in mine if d <= iso)

    value = round(balance_on(day), 2)
    # A negative ledger is a missing deposit, not a debt: never net it.
    if value < 0:
        warnings.append(
            f"Cash at {portfolio['name']} adds up to a negative amount (a "
            "deposit is probably missing); counted as 0."
        )
        # The real cash is unknown, so it cannot rule out a filing.
        gaps.append(
            (
                "accounts",
                f"Cash at {portfolio['name']} is unknown: a deposit is probably "
                "missing from its imports.",
            )
        )
        value = 0.0
    average = None
    if q4:
        average = round(sum(max(balance_on(d), 0.0) for d in q4) / len(q4), 2)
    if not value and not average:
        return None
    return _account_row(portfolio, "broker_cash", value, average)


def _bank_row(
    db: Any, portfolio: dict, day: date, q4: list[date], fx_on: FxOn, gaps: list
) -> Optional[dict]:
    """A bank account's balance on *day* and its Q4 average.

    None when the account has no statement row yet on *day*. An account with
    rows but no balance among them gets a row without a value.
    """
    series = db.get_bank_balance_series(portfolio["id"], day.isoformat())
    if not series:
        return None
    known = [r for r in series if r.get("balance") is not None]

    def balance_on(on: date) -> Optional[float]:
        iso = on.isoformat()
        last = None
        for row in known:
            if str(row["date"])[:10] > iso:
                break
            last = row
        if last is None:
            return None
        return float(last["balance"]) * fx_on(last.get("currency") or "EUR", on)

    value = balance_on(day)
    if value is None:
        return _account_row(portfolio, "bank_account", None, None)
    # Days before the first known balance are left out of the mean.
    daily = [b for b in (balance_on(d) for d in q4) if b is not None]
    average = round(sum(daily) / len(daily), 2) if daily else None
    row = _account_row(portfolio, "bank_account", round(value, 2), average)
    # The balance carried to the valuation day, and how old it is.
    iso = day.isoformat()
    last_date = max(str(r["date"])[:10] for r in known if str(r["date"])[:10] <= iso)
    row["price_date"] = last_date
    if (day - date.fromisoformat(last_date)).days > STALE_GAP_DAYS:
        row["stale_price"] = True
        gaps.append(
            (
                "accounts",
                f"The last balance of {portfolio['name']} is from {last_date}; "
                "import a later statement.",
            )
        )
    return row


def _last_declared(declarations: list[dict], block: str, year: int) -> Optional[dict]:
    """The most recent declaration of *block* from a year before *year*."""
    earlier = [d for d in declarations if d["block"] == block and d["year"] < year]
    if not earlier:
        return None
    last = max(earlier, key=lambda d: d["year"])
    return {"year": last["year"], "value_eur": float(last["value_eur"])}


def _verdict(
    value: float, average: Optional[float], last: Optional[dict], gap: Optional[str]
) -> tuple[str, str]:
    """``(verdict, reason)`` of one block.

    Args:
        value: The block's value on the valuation day.
        average: Its Q4 average (accounts only), None when there is none.
        last: The last earlier declaration, ``{year, value_eur}``.
        gap: Why the figure may be too low (an unclassified account, a
            missing price); a "no need" then becomes "incomplete".
    """
    tested = value if average is None else max(value, average)
    by_average = average is not None and average > value
    what = "Q4 average" if by_average else "value"
    if last is not None:
        limit = last["value_eur"] + REFILE_INCREASE_EUR
        if tested > limit:
            return (
                "refile",
                f"The {what} of €{tested:,.2f} is more than €20,000 above the "
                f"€{last['value_eur']:,.2f} declared for {last['year']}.",
            )
        verdict, reason = (
            "no_need",
            f"Within €20,000 of the €{last['value_eur']:,.2f} declared for "
            f"{last['year']}. If you sold or closed something you declared, "
            "that still has to be reported.",
        )
    elif tested > THRESHOLD_EUR:
        return (
            "file",
            f"The {what} of €{tested:,.2f} is above the €50,000 threshold.",
        )
    else:
        verdict, reason = (
            "no_need",
            f"The {what} of €{tested:,.2f} is not above the €50,000 threshold.",
        )
    if gap:
        return "incomplete", gap
    return verdict, reason


def compute_foreign_assets(
    db: Any,
    year: Optional[int] = None,
    today: Optional[date] = None,
    fx_on: Optional[FxOn] = None,
) -> dict[str, Any]:
    """Value what is held abroad in *year* and say which forms are due.

    Args:
        db: Database handle.
        year: The year declared, default the current one. For the current
            year the figures are the position to date (``provisional``).
        today: Today, for tests.
        fx_on: ``(currency, date) -> EUR rate``; default the stored
            historical rates.

    Returns:
        ``{year, as_of, provisional, deadline, blocks, unclassified,
        not_covered, warnings, note}``; see ``docs/features/analytics.md``.

    Raises:
        ValueError: *year* is in the future.
    """
    today = today or date.today()
    year = year or today.year
    if year > today.year:
        raise ValueError(f"{year} is in the future")
    day = min(date(year, 12, 31), today)
    q4 = _q4_days(year, day)
    if fx_on is None:
        from portf_manager.services.fx_convert import fx_on_for

        fx_on = fx_on_for(db)
    # Imported here: the router module imports this service.
    from portf_server.routers.portfolios import suggested_country

    warnings: list[str] = []
    gaps: list[tuple[str, str]] = []
    rows: dict[str, list[dict]] = {key: [] for key, _form, _label in BLOCKS}
    unclassified: list[dict] = []
    # Blocks an unclassified account could add to.
    open_blocks: set[str] = set()

    with db.reuse_connection():
        iso = day.isoformat()
        transactions = [
            tx
            for tx in db.get_all_transactions()
            if str(tx.get("transaction_date") or "")[:10] <= iso
        ]
        positions, _realised = compute_positions(
            transactions, key=lambda tx: (tx.get("portfolio_id"), tx["asset_id"])
        )
        events = cash_events(db, fx_on, transactions)
        for p in db.get_all_portfolios():
            country = (p.get("custody_country") or "").strip().upper()
            if country == "ES":
                continue
            portfolio = {"id": p["id"], "name": p["name"], "country": country or None}
            is_bank = p.get("account_type") == "bank"
            found: list[tuple[str, dict]] = []
            # An unclassified account must not add its warnings to the report.
            sink = warnings if country else []
            gap_sink = gaps if country else []
            if is_bank:
                row = _bank_row(db, portfolio, day, q4, fx_on, gap_sink)
                if row:
                    found.append(("accounts", row))
            else:
                found.extend(
                    _position_rows(db, portfolio, positions, day, fx_on, sink, gap_sink)
                )
                row = _broker_cash_row(portfolio, events, day, q4, sink, gap_sink)
                if row:
                    found.append(("accounts", row))
            if not found:
                continue
            if country:
                for block, row in found:
                    rows[block].append(row)
                continue
            unclassified.append(
                {
                    "portfolio_id": p["id"],
                    "name": p["name"],
                    "account_type": "bank" if is_bank else "brokerage",
                    "suggested_country": suggested_country(p["name"]),
                }
            )
            open_blocks.update(["accounts"] if is_bank else rows.keys())
        declarations = db.list_foreign_declarations()
        not_covered = [
            {
                "name": m["name"],
                "category": m["category"],
                "amount_eur": round(
                    float(m.get("amount") or 0)
                    * fx_on(m.get("currency") or "EUR", day),
                    2,
                ),
            }
            for m in db.get_manual_assets()
            if not m.get("is_liability") and m.get("category") in NOT_COVERED_CATEGORIES
        ]

    blocks = []
    for key, form, label in BLOCKS:
        block_rows = sorted(
            rows[key], key=lambda r: (r["custodian"], r["kind"], r["name"])
        )
        value = round(sum(r["value_eur"] or 0.0 for r in block_rows), 2)
        average = None
        if key == "accounts" and q4:
            average = round(
                sum(
                    (
                        r["q4_average_eur"]
                        if r["q4_average_eur"] is not None
                        else (r["value_eur"] or 0.0)
                    )
                    for r in block_rows
                ),
                2,
            )
        gap = None
        unvalued = [r for r in block_rows if r["value_eur"] is None]
        if unvalued:
            names = ", ".join(sorted({r["name"] for r in unvalued}))
            gap = f"No value on {day.isoformat()} for: {names}."
        elif any(block == key for block, _text in gaps):
            gap = " ".join(text for block, text in gaps if block == key)
        elif key in open_blocks:
            gap = (
                "Set where these accounts are held first: "
                + ", ".join(u["name"] for u in unclassified)
                + "."
            )
        last = _last_declared(declarations, key, year)
        filed = next(
            (d for d in declarations if d["block"] == key and d["year"] == year),
            None,
        )
        verdict, reason = _verdict(value, average, last, gap)
        blocks.append(
            {
                "key": key,
                "form": form,
                "label": label,
                "value_eur": value,
                "q4_average_eur": average,
                "threshold_eur": THRESHOLD_EUR,
                "refile_increase_eur": REFILE_INCREASE_EUR,
                "last_declared": last,
                "declared": (
                    {
                        "value_eur": float(filed["value_eur"]),
                        "filed_on": filed.get("filed_on"),
                    }
                    if filed
                    else None
                ),
                "verdict": verdict,
                "reason": reason,
                "rows": block_rows,
            }
        )

    window_to = date(year + 1, *WINDOW_TO)
    in_window = WINDOW_FROM <= (today.month, today.day) <= WINDOW_TO
    return {
        "year": year,
        # The year whose return can be filed today, whatever year is shown.
        "due_now_year": today.year - 1 if in_window else None,
        "as_of": day.isoformat(),
        "provisional": day < date(year, 12, 31),
        "deadline": {
            "from": date(year + 1, *WINDOW_FROM).isoformat(),
            "to": window_to.isoformat(),
            "days_left": max((window_to - today).days, 0),
        },
        "blocks": blocks,
        "unclassified": unclassified,
        "not_covered": not_covered,
        "warnings": warnings,
        "note": NOTE,
    }


def check_foreign_assets(
    db: Any, today: Optional[date] = None, fx_on: Optional[FxOn] = None
) -> list[dict]:
    """Action Item from 1 January to 31 March: last year's forms that are due."""
    today = today or date.today()
    if not WINDOW_FROM <= (today.month, today.day) <= WINDOW_TO:
        return []
    year = today.year - 1
    data = compute_foreign_assets(db, year, today, fx_on)
    # A block already recorded as filed for the year is done.
    due = [
        b
        for b in data["blocks"]
        if b["verdict"] in ("file", "refile") and not b["declared"]
    ]
    incomplete = [b for b in data["blocks"] if b["verdict"] == "incomplete"]
    if not due and not incomplete:
        return []
    if due:
        forms = " and ".join(f"Modelo {f}" for f in sorted({b["form"] for b in due}))
        parts = ", ".join(
            f"{b['label'].lower()} €{max(b['value_eur'], b['q4_average_eur'] or 0):,.0f}"
            for b in due
        )
        title = f"{forms} due by 31 March: {parts} held abroad"
    else:
        title = f"Assets abroad {year}: the Modelo 720 / 721 check is incomplete"
    detail = " ".join(b["reason"] for b in due + incomplete)
    return [
        {
            "id": f"tax:foreign-assets:{year}",
            "category": "tax",
            "severity": "high" if due else "medium",
            "title": title,
            "detail": f"{data['deadline']['days_left']} days left. {detail} {NOTE}",
            "link_page": "analytics",
            "context": {
                "year": year,
                "days_left": data["deadline"]["days_left"],
                "verdicts": {b["key"]: b["verdict"] for b in data["blocks"]},
            },
        }
    ]
