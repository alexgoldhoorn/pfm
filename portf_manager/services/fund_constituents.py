"""What the funds hold: per-issuer weights across direct holdings and funds.

A fund profile (``fund_profiles``) says how a fund splits by region and
sector. It cannot say that a world fund is 3% one company, so a stock held
directly and again inside three funds looks smaller than it is. This module
stores each fund's largest holdings (``fund_constituents``, schema v50) and
adds them to the direct positions.

The constituents come from Portfolio Dividend Tracker's X-Ray, which already
resolves the funds of this portfolio: one request per fund returns its
holdings with their weight **in the fund**, largest first. pfm keeps the top
:data:`TOP_N` and multiplies by its own value of the fund, so PDT's prices and
cash never enter the result. What lies below the top N is reported as the
uncovered part of each fund, never spread over the issuers that are known.
So an issuer's looked-through weight is a floor: at least this much.
"""

import json
import logging
from datetime import date, datetime
from typing import Any, Callable, Dict, List, Optional

from portf_manager.positions import compute_positions
from portf_manager.services.exposure import _default_fx
from portf_manager.services.fund_profiles import FUND_ASSET_TYPES
from portf_manager.services.pdt_api import SYMBOL_MAP_KEY

logger = logging.getLogger(__name__)

# Holdings kept per fund (PDT returns at most this many per request).
TOP_N = 100
# A stored list older than this many days is reported as stale.
STALE_DAYS = 45
SOURCE = "pdt-xray"
# Only a fund's shares count towards an issuer. PDT's lists of bond funds
# hold single bonds (and some nonsense rows); those say nothing about how
# much of one company is held.
STOCK_KIND = "PdtCommonStock"
# A list shorter than this is PDT's top few holdings scaled up to 100% (one
# fund came as 10 rows with 42% in one company). Such a list is not used.
MIN_ROWS = 20

_X_RAY = "/x-ray"


def _age_days(day: Any, today: date) -> Optional[int]:
    try:
        return (today - datetime.strptime(str(day)[:10], "%Y-%m-%d").date()).days
    except (TypeError, ValueError):
        return None


def _held_assets(db: Any) -> Dict[int, dict]:
    """Assets with an open position, by id, each with its ``quantity``."""
    positions, _ = compute_positions(db.get_all_transactions())
    out: Dict[int, dict] = {}
    for asset_id, pos in positions.items():
        if pos["quantity"] <= 1e-9:
            continue
        asset = db.get_asset(asset_id)
        if asset:
            out[asset_id] = {**asset, "quantity": pos["quantity"]}
    return out


def refresh_from_pdt(
    db: Any,
    client: Any,
    today: Optional[date] = None,
    max_age_days: Optional[int] = None,
) -> dict:
    """Read each held fund's holdings from PDT's X-Ray and store them.

    A fund is whatever PDT's X-Ray lists as a source; it is matched to the
    pfm asset through PDT's holdings (stored quote id first, ISIN second).
    A fund whose request fails keeps the list it had.

    Args:
        db: Database.
        client: A ``PDTApiClient`` (only ``get`` is used).
        today: Stored as the lists' date (tests).
        max_age_days: When set and every stored list is younger, do nothing.

    Returns:
        ``{"as_of", "refreshed": [...], "unmatched": [...], "skipped"}``;
        ``skipped`` is True when the stored lists were fresh enough.

    Raises:
        PDTApiError: When PDT's holdings or the fund list cannot be read.
    """
    today = today or date.today()
    if max_age_days is not None:
        ages = [_age_days(r["as_of"], today) for r in db.list_fund_constituents()]
        if ages and all(a is not None and a <= max_age_days for a in ages):
            return {
                "as_of": today.isoformat(),
                "refreshed": [],
                "unmatched": [],
                "skipped": True,
            }

    holdings = client.get("/portfolio/holdings").get("data") or []
    overview = client.get(_X_RAY, limit=1).get("data") or {}
    sources = overview.get("sourceSymbols") or []
    try:
        quote_map = json.loads(db.get_setting(SYMBOL_MAP_KEY) or "{}")
    except ValueError:
        quote_map = {}
    asset_by_quote = {str(v): int(k) for k, v in quote_map.items()}
    held = _held_assets(db)
    asset_by_isin = {str(a["symbol"]).upper(): aid for aid, a in held.items()}
    holding_by_symbol = {str(h.get("symbolId")): h for h in holdings}

    refreshed: List[dict] = []
    unmatched: List[str] = []
    for src in sources:
        sid = str(src.get("id"))
        holding = holding_by_symbol.get(sid) or {}
        asset_id = asset_by_quote.get(str(holding.get("symbolQuoteId")))
        if asset_id not in held:
            asset_id = asset_by_isin.get(str(holding.get("isin") or "").upper())
        if asset_id is None:
            unmatched.append(str(src.get("name") or sid))
            continue
        try:
            data = (
                client.get(
                    _X_RAY,
                    **{
                        "filterBySourceSymbolIds[]": sid,
                        "useSourceWeights": 1,
                        "limit": TOP_N,
                    },
                ).get("data")
                or {}
            )
        except Exception as e:  # noqa: BLE001
            logger.warning("Fund constituents: %s not refreshed: %s", sid, e)
            unmatched.append(f"{src.get('name') or sid} (request failed)")
            continue
        rows = [
            {
                "isin": item.get("isin"),
                "name": item.get("name"),
                "kind": item.get("type"),
                "weight_pct": item.get("weight"),
            }
            for item in data.get("items") or []
        ]
        stored = db.replace_fund_constituents(
            asset_id, rows, today.isoformat(), source=SOURCE
        )
        refreshed.append(
            {
                "asset_id": asset_id,
                "symbol": held[asset_id]["symbol"],
                "name": held[asset_id].get("name"),
                "rows": stored,
                "holdings_in_fund": data.get("totalCount"),
            }
        )
    return {
        "as_of": today.isoformat(),
        "refreshed": refreshed,
        "unmatched": unmatched,
        "skipped": False,
    }


def _issuer_key(isin: Optional[str], name: str) -> str:
    return str(isin).upper() if isin else "name:" + " ".join(name.lower().split())


def issuer_exposure(
    db: Any,
    fx: Optional[Callable[[str], float]] = None,
    today: Optional[date] = None,
    min_pct: float = 0.0,
) -> dict:
    """Weight per issuer: held directly plus through the funds' top holdings.

    Values are quantity x latest stored price x FX, as the exposure report.
    Only the shares in a fund's list count (``STOCK_KIND``). A fund without
    a usable list (none stored, or fewer than ``MIN_ROWS`` rows) adds nothing
    to any issuer and is named in ``funds_without``: unknown, not zero.

    Args:
        db: Database.
        fx: Optional ``fx(currency) -> rate to EUR`` (tests).
        today: Reference date for the lists' age.
        min_pct: Leave out issuers below this share of the total.

    Returns:
        ``total_value_eur``, ``issuers`` (largest first: ``isin``, ``name``,
        ``direct_eur``, ``via_funds_eur``, ``total_eur``, ``direct_pct``,
        ``total_pct``, ``sources``), ``funds`` (value, ``covered_pct``,
        ``as_of``, ``stale``), ``funds_without`` and ``covered_pct`` (share
        of the portfolio attributed to a named issuer).
    """
    fx = fx or _default_fx
    today = today or date.today()
    by_fund: Dict[int, List[dict]] = {}
    for row in db.list_fund_constituents():
        by_fund.setdefault(row["asset_id"], []).append(row)

    issuers: Dict[str, dict] = {}

    def add(key: str, isin: Optional[str], name: str) -> dict:
        return issuers.setdefault(
            key,
            {
                "isin": isin,
                "name": name,
                "direct_eur": 0.0,
                "via_funds_eur": 0.0,
                "sources": [],
            },
        )

    total = 0.0
    funds: List[dict] = []
    funds_without: List[dict] = []
    for asset_id, asset in _held_assets(db).items():
        latest = db.get_latest_price(asset_id) or {}
        price = float(latest.get("price") or 0.0)
        value = asset["quantity"] * price * fx(asset.get("currency") or "EUR")
        if value <= 0:
            continue
        total += value
        symbol = asset["symbol"]
        name = asset.get("name") or symbol
        rows = by_fund.get(asset_id)
        if rows and len(rows) < MIN_ROWS:
            funds_without.append(
                {
                    "symbol": symbol,
                    "name": name,
                    "value_eur": round(value, 2),
                    "reason": f"only {len(rows)} holdings known, scaled to 100%",
                }
            )
            continue
        if not rows:
            if asset.get("asset_type") in FUND_ASSET_TYPES:
                funds_without.append(
                    {
                        "symbol": symbol,
                        "name": name,
                        "value_eur": round(value, 2),
                        "reason": "no holdings stored",
                    }
                )
                continue
            entry = add(_issuer_key(symbol, name), symbol, name)
            entry["name"] = name
            entry["direct_eur"] += value
            continue
        covered = 0.0
        for row in rows:
            if row.get("kind") != STOCK_KIND:
                continue
            part = value * row["weight_pct"] / 100
            covered += row["weight_pct"]
            entry = add(
                _issuer_key(row.get("isin"), row["name"]), row.get("isin"), row["name"]
            )
            entry["via_funds_eur"] += part
            entry["sources"].append(
                {"symbol": symbol, "name": name, "value_eur": round(part, 2)}
            )
        as_of = rows[0]["as_of"]
        age = _age_days(as_of, today)
        funds.append(
            {
                "symbol": symbol,
                "name": name,
                "value_eur": round(value, 2),
                "covered_pct": round(min(covered, 100.0), 1),
                "holdings": len(rows),
                "as_of": as_of,
                "stale": age is None or age > STALE_DAYS,
            }
        )

    out: List[dict] = []
    named = 0.0
    for entry in issuers.values():
        whole = entry["direct_eur"] + entry["via_funds_eur"]
        named += whole
        pct = whole / total * 100 if total else 0.0
        if pct < min_pct:
            continue
        entry["sources"].sort(key=lambda s: -s["value_eur"])
        out.append(
            {
                "isin": entry["isin"],
                "name": entry["name"],
                "direct_eur": round(entry["direct_eur"], 2),
                "via_funds_eur": round(entry["via_funds_eur"], 2),
                "total_eur": round(whole, 2),
                "direct_pct": (
                    round(entry["direct_eur"] / total * 100, 2) if total else 0.0
                ),
                "total_pct": round(pct, 2),
                "sources": entry["sources"],
            }
        )
    out.sort(key=lambda r: -r["total_eur"])
    funds.sort(key=lambda f: -f["value_eur"])
    return {
        "as_of": today.isoformat(),
        "total_value_eur": round(total, 2),
        "covered_pct": round(named / total * 100, 1) if total else 0.0,
        "issuers": out,
        "funds": funds,
        "funds_without": funds_without,
    }


def lookthrough_by_symbol(db: Any, fx: Optional[Callable[[str], float]] = None) -> dict:
    """EUR held through funds per directly holdable ISIN, and the total.

    Returns:
        ``{"total_value_eur", "via_funds_eur": {ISIN: eur}}``.
    """
    if not db.list_fund_constituents():
        # nothing stored: no valuation (and no FX lookup) for an empty answer
        return {"total_value_eur": 0.0, "via_funds_eur": {}}
    data = issuer_exposure(db, fx=fx)
    return {
        "total_value_eur": data["total_value_eur"],
        "via_funds_eur": {
            r["isin"].upper(): r["via_funds_eur"]
            for r in data["issuers"]
            if r["isin"] and r["via_funds_eur"] > 0
        },
    }
