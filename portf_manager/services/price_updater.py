"""On-demand price update service — shared by CLI and API trigger endpoint."""

import logging
from datetime import date, datetime
from typing import Any, Optional

from portf_manager.services import price_guard

logger = logging.getLogger(__name__)


# Coins whose Yahoo symbol is not the plain "{SYMBOL}-EUR" pair, usually
# because the bare ticker collides with an equity. Each entry is
# (yahoo symbol, quote currency); the quote is converted to EUR on ingest.
_CRYPTO_YF_OVERRIDES: dict[str, tuple[str, str]] = {
    "UNI": ("UNI7083-USD", "USD"),
    "SUI": ("SUI20947-USD", "USD"),
    "INV": ("INV-USD", "USD"),
}


def yahoo_symbol_for(asset: Optional[dict], symbol: str) -> str:
    """The Yahoo ticker to query for *symbol*, as the price updater resolves it.

    An asset's ``symbol`` can be an ISIN, with the Yahoo symbol in ``ticker``.
    For crypto the bare symbol is a different security on Yahoo (``SUI`` is Sun
    Communities), so the pair comes from the override map, which also wins over
    a stored ``ticker``. The pair is built from the asset's own symbol, never
    the caller's string, which may already be a pair such as ``BTC-EUR``.

    Args:
        asset: The stored asset row, or None when the symbol is not held.
        symbol: The symbol as the caller gave it.

    Returns:
        The ticker to pass to yfinance.
    """
    if asset and asset.get("asset_type") == "crypto":
        base = (asset.get("symbol") or symbol).upper()
        return _CRYPTO_YF_OVERRIDES.get(base, (f"{base}-EUR", "EUR"))[0]
    if asset:
        return (asset.get("ticker") or "").strip() or symbol
    return symbol


# Asset types quoted on an exchange or a data feed Yahoo carries. Bonds and cash
# (P2P loans, deposits, savings) are not: a bond's symbol or ISIN can match an
# unrelated Yahoo ticker, which once injected a fake one-day +23.6 % gain into a
# history rebuild. Those are priced from stored prices only, unless the asset
# carries an explicit Yahoo ``ticker``.
YAHOO_PRICED_TYPES = frozenset(
    {"stock", "etf", "index", "crypto", "commodity", "mutual_fund"}
)


def yahoo_priceable(asset: Optional[dict]) -> bool:
    """True when Yahoo should be asked for this asset's price.

    The asset must be auto-priced (``auto_price`` not 0) and either of a
    market-traded type (:data:`YAHOO_PRICED_TYPES`) or carry an explicit
    ``ticker``. Manual-price, bond and cash assets use stored prices only.

    Args:
        asset: The stored asset row, or None.

    Returns:
        Whether a Yahoo lookup is meaningful for the asset.
    """
    if not asset:
        return False
    auto = asset.get("auto_price", 1)
    if auto is not None and not int(auto):
        return False
    if (asset.get("ticker") or "").strip():
        return True
    return (asset.get("asset_type") or "").lower() in YAHOO_PRICED_TYPES


def _today() -> date:
    """Today's date; a seam so tests can move the clock."""
    return date.today()


def _quote_day(day: Any, today: date) -> Optional[str]:
    """The day a fetched price belongs to, when the source gave a usable one.

    Args:
        day: ``YYYY-MM-DD`` as the price source reported it, or anything else.
        today: The run's date.

    Returns:
        The ISO day, or None when it is missing, unreadable or in the future
        (the price is then stored under today, as before).
    """
    try:
        parsed = date.fromisoformat(str(day)[:10])
    except (TypeError, ValueError):
        return None
    return parsed.isoformat() if parsed <= today else None


def _refresh_valuations(db) -> tuple[int, list[str]]:
    """Refresh provider-reported account values; never raises.

    Returns:
        ``(refreshed_count, error_messages)``.
    """
    try:
        # Imported lazily to avoid an import cycle with the server package.
        from portf_manager.services.indexa import refresh_account_valuations
        from portf_server.settings import get_settings

        results = refresh_account_valuations(db, get_settings().indexa_token)
    except Exception as e:
        logger.warning("Account valuation refresh failed: %s", e)
        return 0, [str(e)]
    refreshed = sum(1 for r in results if r["ok"])
    errors = [r["error"] for r in results if not r["ok"]]
    errors += [f"fees: {r['fee_error']}" for r in results if r.get("fee_error")]
    return refreshed, errors


def _apply_price_guard(db, asset: dict, new_price: float, source: str) -> tuple:
    """Run the spike guard for one fetched price.

    Returns ``(store, message)``: whether the price may be stored, and an
    ``api_errors`` line when it was held. Held, confirmed and cleared outcomes
    are also written to app_logs.
    """
    today = _today()
    sym = asset["symbol"]
    prev = db.get_latest_price(asset["id"])
    prev_price = float(prev["price"]) if prev and prev.get("price") else None
    prev_date = None
    if prev and prev.get("price_date"):
        prev_date = date.fromisoformat(str(prev["price_date"])[:10])
    held = price_guard.get_held(db, asset["id"])
    decision = price_guard.evaluate(prev_price, prev_date, new_price, today, held)

    details = {
        "symbol": sym,
        "new_price": new_price,
        "prev_price": prev_price,
        "ratio": decision.ratio,
    }
    if decision.outcome == price_guard.HOLD:
        pct = (decision.ratio - 1) * 100
        # A repeat out-of-band print on a later day that does not match the held
        # one replaces it; the same day's repeat keeps the first sighting.
        same_day = bool(held) and str(held.get("date"))[:10] == today.isoformat()
        if not same_day:
            price_guard.set_held(
                db,
                asset["id"],
                {
                    "price": new_price,
                    "date": today.isoformat(),
                    "prev_price": prev_price,
                    "prev_date": prev_date.isoformat() if prev_date else None,
                    "ratio": decision.ratio,
                    "source": source,
                },
            )
            db.log_event(
                "WARNING",
                __name__,
                f"Price held for {sym}: {new_price} vs {prev_price}",
                event="price.guard.held",
                details=details,
            )
        message = (
            f"Price held for {sym}: {new_price} vs {prev_price} "
            f"({pct:+.0f} % in {decision.days} d), awaiting confirmation"
        )
        return False, message
    if decision.outcome in (price_guard.CONFIRM, price_guard.CLEAR):
        price_guard.clear_held(db, asset["id"])
        name = "confirmed" if decision.outcome == price_guard.CONFIRM else "cleared"
        db.log_event(
            "INFO",
            __name__,
            f"Held price for {sym} {name}",
            event=f"price.guard.{name}",
            details=details,
        )
    return True, None


def run_price_update(
    db: Any,
    symbols: Optional[list[str]] = None,
    source: str = "api",
) -> dict:
    """Fetch and store the latest prices for all (or specified) active assets.

    Args:
        db: PortfolioDatabase instance.
        symbols: If given, only update these symbols.  None → all active assets
            with auto_price enabled.
        source: Label stored in price_update_runs (e.g. 'api', 'cron', 'manual').

    Returns:
        Dict with keys: updated_count, skipped_count, error_count,
        skipped_symbols, held_symbols (prices the spike guard is holding back,
        also counted in skipped_symbols), error_symbols, api_errors,
        duration_seconds.
    """
    from portf_manager.api_client import (
        APIError,
        DataNotFoundError,
        get_client,
    )

    api_client = get_client()
    run_started = datetime.now()

    if symbols:
        assets_to_update = [
            a for s in symbols if (a := db.get_asset_by_symbol(s.upper()))
        ]
    else:
        # Same rule as the history rebuild: a bond or cash asset without an
        # explicit ticker is never sent to Yahoo, even when auto-priced.
        assets_to_update = [
            a for a in db.get_all_assets(active_only=True) if yahoo_priceable(a)
        ]

    updated_count = 0
    skipped_symbols: list[str] = []
    held_symbols: list[str] = []
    error_symbols: list[str] = []
    api_errors: list[str] = []

    if not assets_to_update:
        duration = (datetime.now() - run_started).total_seconds()
        db.record_price_update_run(
            started_at=run_started.isoformat(),
            duration_seconds=duration,
            updated_count=0,
            skipped_count=0,
            error_count=0,
            skipped_symbols=[],
            error_symbols=[],
            api_errors=[],
            source=source,
        )
        return {
            "updated_count": 0,
            "skipped_count": 0,
            "error_count": 0,
            "skipped_symbols": [],
            "held_symbols": [],
            "error_symbols": [],
            "api_errors": [],
            "duration_seconds": duration,
            "valuations_refreshed": 0,
            "valuation_errors": [],
        }

    yf_to_db: dict[str, str] = {}
    yf_quote_ccy: dict[str, Optional[str]] = {}
    for asset in assets_to_update:
        sym = asset["symbol"]
        if asset.get("asset_type") == "crypto":
            yf_ticker, quote_ccy = _CRYPTO_YF_OVERRIDES.get(sym, (f"{sym}-EUR", "EUR"))
            yf_to_db[yf_ticker] = sym
            yf_quote_ccy[yf_ticker] = quote_ccy
        else:
            yf_ticker = asset.get("ticker") or sym
            yf_to_db[yf_ticker] = sym
            yf_quote_ccy[yf_ticker] = None

    fetch_failed = False
    try:
        prices_raw = api_client.fetch_latest_prices(list(yf_to_db.keys()))

        _fx_cache: dict[str, float] = {}

        def _to_eur(price: float, quote_ccy: Optional[str]) -> Optional[float]:
            if not quote_ccy or quote_ccy == "EUR":
                return price
            if quote_ccy not in _fx_cache:
                rate = api_client.get_fx_rate(quote_ccy, "EUR")
                if rate:
                    _fx_cache[quote_ccy] = float(rate)
                else:
                    # FX unavailable — caller skips the asset
                    return None
            rate = _fx_cache.get(quote_ccy)
            return price * rate if rate else None

        # Yahoo's own day for each price. A fund's value arrives about two
        # trading days late; stored under the fetch day it made the history
        # run that much behind every other source.
        quote_days = getattr(api_client, "last_price_dates", None)
        if not isinstance(quote_days, dict):
            quote_days = {}
        today = _today()
        price_days: dict[str, Optional[str]] = {}

        prices_data: dict[str, float] = {}
        for yf_sym, price in prices_raw.items():
            if yf_sym not in yf_to_db:
                continue
            db_sym = yf_to_db[yf_sym]
            price_days[db_sym] = _quote_day(quote_days.get(yf_sym), today)
            converted = _to_eur(price, yf_quote_ccy.get(yf_sym))
            if converted is None:
                # Left out of prices_data, so the loop below counts it as skipped
                ccy = yf_quote_ccy.get(yf_sym, "?")
                api_errors.append(f"FX rate unavailable for {ccy}; skipped {db_sym}")
            else:
                prices_data[db_sym] = converted

        for asset in assets_to_update:
            sym = asset["symbol"]
            try:
                if sym in prices_data:
                    # Catches an asset whose stored `currency` doesn't match what
                    # yfinance actually quotes it in (e.g. a EUR-labeled asset that
                    # really trades in USD or GBX pence) — previously only GBX
                    # pence was special-cased (in fetch_latest_prices), and only
                    # for the price itself, so a plain currency mislabel would
                    # silently make every downstream EUR conversion wrong.
                    if asset.get("asset_type") != "crypto":
                        yf_ticker = asset.get("ticker") or sym
                        detected_ccy = api_client.get_quote_currency(yf_ticker)
                        stored_ccy = (asset.get("currency") or "EUR").upper()
                        if (
                            isinstance(detected_ccy, str)
                            and detected_ccy.upper() != stored_ccy
                        ):
                            db.update_asset(asset["id"], currency=detected_ccy.upper())
                            logger.warning(
                                "Currency corrected for %s: %s -> %s",
                                sym,
                                stored_ccy,
                                detected_ccy.upper(),
                            )
                    store, held_msg = _apply_price_guard(
                        db, asset, prices_data[sym], source
                    )
                    if not store:
                        skipped_symbols.append(sym)
                        held_symbols.append(sym)
                        api_errors.append(held_msg)
                        continue
                    # Without a day from the source the row goes under today.
                    dated = (
                        {"price_date": price_days[sym]} if price_days.get(sym) else {}
                    )
                    db.insert_price_record(
                        symbol=sym,
                        price=prices_data[sym],
                        fetched_ts=datetime.now(),
                        source="yfinance",
                        **dated,
                    )
                    updated_count += 1
                else:
                    skipped_symbols.append(sym)
            except Exception as e:
                error_symbols.append(sym)
                api_errors.append(f"DB error for {sym}: {e}")

    except DataNotFoundError as e:
        fetch_failed = True
        api_errors.append(f"Data not found: {e}")
    except APIError as e:
        fetch_failed = True
        api_errors.append(f"API error: {e}")
    except Exception as e:
        fetch_failed = True
        api_errors.append(f"Unexpected error: {e}")

    valuations_refreshed, valuation_errors = _refresh_valuations(db)

    # the day's balance-sheet snapshot; a failure is logged, never a failed run
    if not fetch_failed:
        from portf_manager.services.networth_history import (
            snapshot_after_price_update,
        )

        snapshot_after_price_update(db)

    duration = (datetime.now() - run_started).total_seconds()
    db.record_price_update_run(
        started_at=run_started.isoformat(),
        duration_seconds=duration,
        updated_count=updated_count,
        skipped_count=len(skipped_symbols),
        error_count=len(error_symbols),
        skipped_symbols=skipped_symbols,
        error_symbols=error_symbols,
        api_errors=api_errors,
        source=source,
    )
    return {
        "updated_count": updated_count,
        "skipped_count": len(skipped_symbols),
        "error_count": len(error_symbols),
        "skipped_symbols": skipped_symbols,
        "held_symbols": held_symbols,
        "error_symbols": error_symbols,
        "api_errors": api_errors,
        "duration_seconds": duration,
        "valuations_refreshed": valuations_refreshed,
        "valuation_errors": valuation_errors,
    }
