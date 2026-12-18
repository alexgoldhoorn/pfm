"""Compare pfm's open positions with Portfolio Dividend Tracker's.

PDT holds a second copy of the same ledger, priced from its own sources, so a
difference means one of the two is wrong: a trade entered twice, a missing
row, a quote that stopped updating. This module only reads, on both sides.

What it reports per security:

* **units**: any difference. Units come from the ledgers alone, so a
  difference is an error in one of them, never noise.
* **value**: a EUR difference of :data:`VALUE_EUR` or more, or of
  :data:`VALUE_PCT` percent (and at least :data:`VALUE_FLOOR_EUR`). Funds are
  priced days apart by the two systems, so this is a hint, not an alarm.
* **stale price**: a price older than :data:`STALE_DAYS` on either side.

PDT's cash balances are listed too; a negative one means trades were booked
without an exchange rate (see ``pdt_xlsx_parser._pdt_exchange_rate``).
"""

import json
import logging
from datetime import date, datetime
from typing import Any, Dict, List, Optional

from portf_manager.parsers.pdt_xlsx_parser import _pdt_exports_asset
from portf_manager.positions import compute_positions
from portf_manager.services.exposure import _default_fx
from portf_manager.services.pdt_api import SYMBOL_MAP_KEY

logger = logging.getLogger(__name__)

# A value difference is listed from this many EUR ...
VALUE_EUR = 50.0
# ... or from this share of the larger value, when it is at least the floor.
VALUE_PCT = 2.0
VALUE_FLOOR_EUR = 5.0
# A price older than this many days is called stale.
STALE_DAYS = 7
# Units are equal within this relative difference (export rounding).
UNITS_TOLERANCE = 1e-6

# app_settings key of the last result's summary (read by Action Items)
LAST_KEY = "pdt_reconcile_last"

_CASH_TYPE = "pdt-cash"
_BOND_TYPE = "pdt-bond"


def _num(value: Any) -> float:
    """A PDT number or ``{"value": ...}`` money object as float (0.0 if absent)."""
    if isinstance(value, dict):
        value = value.get("value")
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def _days_old(day: Any, today: date) -> Optional[int]:
    """Age in days of a ``YYYY-MM-DD`` date, or None when there is none."""
    try:
        return (today - datetime.strptime(str(day)[:10], "%Y-%m-%d").date()).days
    except (TypeError, ValueError):
        return None


def _pdt_units(holding: dict) -> float:
    """Open units of a PDT holding, in pfm's convention.

    PDT counts a bond in lots of 100 nominal at a percent-of-par price; pfm
    stores the nominal itself (``_pdt_bond_quantity_price``).
    """
    units = _num(holding.get("unrealisedBoughtShares"))
    return units * 100 if holding.get("symbolType") == _BOND_TYPE else units


def compare(
    pfm_rows: List[dict],
    pdt_holdings: List[dict],
    quote_map: Dict[str, Any],
    today: date,
) -> dict:
    """Match the two position lists and flag what differs.

    Args:
        pfm_rows: Open pfm positions: ``asset_id``, ``symbol``, ``name``,
            ``quantity``, ``value_eur``, ``price_date``.
        pdt_holdings: ``GET /portfolio/holdings`` rows.
        quote_map: The ``pdt_symbol_quotes`` setting, pfm asset id to PDT
            symbol quote id. Tried first; the ISIN is the fallback.
        today: Reference date for price ages.

    Returns:
        ``as_of``, ``rows`` (flagged ones first), ``only_in_pfm``,
        ``only_in_pdt``, ``cash``, ``totals`` and ``summary``.
    """
    by_quote: Dict[str, dict] = {}
    by_isin: Dict[str, dict] = {}
    cash: List[dict] = []
    for h in pdt_holdings:
        if h.get("symbolType") == _CASH_TYPE:
            price = h.get("currentPrice") or {}
            cash.append(
                {
                    "currency": price.get("currency") or "?",
                    "balance": round(_num(h.get("currentWorth")), 2),
                    "value_eur": round(_num(h.get("currentWorthLocal")), 2),
                }
            )
            continue
        if h.get("symbolQuoteId") is not None:
            by_quote[str(h["symbolQuoteId"])] = h
        if h.get("isin"):
            by_isin[str(h["isin"]).upper()] = h

    rows: List[dict] = []
    only_in_pfm: List[dict] = []
    claimed: set = set()
    for p in pfm_rows:
        h = by_quote.get(str(quote_map.get(str(p["asset_id"]))))
        if h is None or id(h) in claimed:
            h = by_isin.get(str(p["symbol"]).upper())
        if h is None or id(h) in claimed:
            only_in_pfm.append(
                {
                    "symbol": p["symbol"],
                    "name": p["name"],
                    "units": p["quantity"],
                    "value_eur": round(p["value_eur"], 2),
                }
            )
            continue
        claimed.add(id(h))
        pdt_units = _pdt_units(h)
        pdt_value = _num(h.get("currentWorthLocal"))
        diff = pdt_value - p["value_eur"]
        larger = max(abs(pdt_value), abs(p["value_eur"]))
        diff_pct = diff / larger * 100 if larger else 0.0
        flags: List[str] = []
        if abs(pdt_units - p["quantity"]) > UNITS_TOLERANCE * max(
            1.0, abs(p["quantity"])
        ):
            flags.append("units")
        if abs(diff) >= VALUE_EUR or (
            abs(diff_pct) >= VALUE_PCT and abs(diff) >= VALUE_FLOOR_EUR
        ):
            flags.append("value")
        pdt_age = _days_old(h.get("currentPriceDate"), today)
        pfm_age = _days_old(p.get("price_date"), today)
        if pdt_age is not None and pdt_age > STALE_DAYS:
            flags.append("pdt_stale")
        if pfm_age is None or pfm_age > STALE_DAYS:
            flags.append("pfm_stale")
        rows.append(
            {
                "symbol": p["symbol"],
                "name": p["name"],
                "pfm_units": p["quantity"],
                "pdt_units": pdt_units,
                "pfm_value_eur": round(p["value_eur"], 2),
                "pdt_value_eur": round(pdt_value, 2),
                "diff_eur": round(diff, 2),
                "diff_pct": round(diff_pct, 2),
                "pfm_price_date": str(p.get("price_date") or "")[:10] or None,
                "pdt_price_date": str(h.get("currentPriceDate") or "")[:10] or None,
                "flags": flags,
            }
        )

    only_in_pdt = [
        {
            "name": h.get("symbolName"),
            "isin": h.get("isin"),
            "units": _pdt_units(h),
            "value_eur": round(_num(h.get("currentWorthLocal")), 2),
        }
        for h in pdt_holdings
        if h.get("symbolType") != _CASH_TYPE and id(h) not in claimed
    ]
    rows.sort(key=lambda r: (not r["flags"], -abs(r["diff_eur"])))
    matched_pfm = sum(r["pfm_value_eur"] for r in rows)
    matched_pdt = sum(r["pdt_value_eur"] for r in rows)
    return {
        "as_of": today.isoformat(),
        "rows": rows,
        "only_in_pfm": only_in_pfm,
        "only_in_pdt": only_in_pdt,
        "cash": sorted(cash, key=lambda c: c["value_eur"]),
        "totals": {
            "matched": len(rows),
            "pfm_value_eur": round(matched_pfm, 2),
            "pdt_value_eur": round(matched_pdt, 2),
            "diff_eur": round(matched_pdt - matched_pfm, 2),
        },
        "summary": {
            "unit_mismatches": [r["symbol"] for r in rows if "units" in r["flags"]],
            "value_differences": sum(1 for r in rows if "value" in r["flags"]),
            "stale_pdt_prices": sum(1 for r in rows if "pdt_stale" in r["flags"]),
            "stale_pfm_prices": sum(1 for r in rows if "pfm_stale" in r["flags"]),
            "only_in_pfm": len(only_in_pfm),
            "only_in_pdt": len(only_in_pdt),
            "negative_cash": [c["currency"] for c in cash if c["balance"] < -0.005],
        },
    }


def pfm_positions(db: Any) -> List[dict]:
    """pfm's open positions that also go to PDT, with EUR value and price date.

    Synthetic assets (the Mintos pool) are left out: PDT never gets them.
    """
    positions, _ = compute_positions(db.get_all_transactions())
    out: List[dict] = []
    for asset_id, pos in positions.items():
        if pos["quantity"] <= 1e-9:
            continue
        asset = db.get_asset(asset_id)
        if not asset or not _pdt_exports_asset(asset):
            continue
        latest = db.get_latest_price(asset_id) or {}
        # Valued as the exposure report does: latest stored price, live FX.
        price = float(latest.get("price") or 0.0)
        value = pos["quantity"] * price * _default_fx(asset.get("currency") or "EUR")
        out.append(
            {
                "asset_id": asset_id,
                "symbol": asset["symbol"],
                "name": asset.get("name") or asset["symbol"],
                "quantity": pos["quantity"],
                "value_eur": value,
                "price_date": latest.get("price_date"),
            }
        )
    return out


def reconcile(db: Any, client: Any, today: Optional[date] = None) -> dict:
    """Read PDT's holdings, compare them with pfm and remember the summary.

    Args:
        db: Database.
        client: A ``PDTApiClient`` (only ``get`` is used).
        today: Reference date (tests).

    Returns:
        The :func:`compare` result.

    Raises:
        PDTApiError: When PDT cannot be read. Never an empty comparison.
    """
    today = today or date.today()
    holdings = client.get("/portfolio/holdings").get("data") or []
    try:
        quote_map = json.loads(db.get_setting(SYMBOL_MAP_KEY) or "{}")
    except ValueError:
        quote_map = {}
    result = compare(pfm_positions(db), holdings, quote_map, today)
    db.set_setting(
        LAST_KEY, json.dumps({"as_of": result["as_of"], **result["summary"]})
    )
    return result


def check_pdt_reconcile(db: Any, today: Optional[date] = None) -> List[dict]:
    """Action Items from the last stored comparison: one per unit mismatch.

    Reads the stored summary only (no PDT call). A summary older than
    :data:`STALE_DAYS` raises nothing: the mismatch may be long fixed.
    """
    today = today or date.today()
    try:
        last = json.loads(db.get_setting(LAST_KEY) or "{}")
    except ValueError:
        return []
    age = _days_old(last.get("as_of"), today)
    if age is None or age > STALE_DAYS:
        return []
    return [
        {
            "id": f"pdt_reconcile:units:{symbol}",
            "category": "data_quality",
            "severity": "medium",
            "title": f"{symbol}: pfm and PDT hold a different number of units",
            "detail": (
                "The two ledgers disagree on this position, so a trade is "
                "missing or entered twice in one of them. Compare the "
                f"transactions in both (checked {last.get('as_of')})."
            ),
            "link_page": "diagnostics",
            "context": {"symbol": symbol},
        }
        for symbol in last.get("unit_mismatches") or []
    ]
