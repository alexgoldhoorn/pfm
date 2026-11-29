"""
Currency normalization helpers.

Yahoo Finance quotes some UK-listed securities in GBX (pence), not GBP. Prices
and any monetary amounts imported in pence must be divided by 100 to become GBP,
otherwise cost basis is inflated 100×. This module detects GBX symbols (cached)
and normalizes imported transaction values.
"""

from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from typing import Optional

logger = logging.getLogger(__name__)

# symbol -> is-quoted-in-GBX (cached for the process lifetime)
_GBX_CACHE: dict[str, bool] = {}

# One Yahoo lookup may take this long; the import preview and save wait for
# it, so a slow or unreachable Yahoo must not hold them up.
GBX_LOOKUP_TIMEOUT_S = 4.0
# After a lookup timed out, further lookups are skipped (answered "not GBX")
# for this long, so a file with many symbols waits for one timeout at most.
GBX_BACKOFF_S = 60.0
_gbx_backoff_until = 0.0
_gbx_lock = threading.Lock()
# Lookups run here so the caller can stop waiting; a lookup that outlives its
# timeout finishes in the background and is discarded.
_GBX_POOL = ThreadPoolExecutor(max_workers=2, thread_name_prefix="gbx-lookup")


def _yahoo_currency(key: str) -> Optional[str]:
    """The quote currency Yahoo reports for *key*. Sends only the symbol."""
    import yfinance as yf

    return yf.Ticker(key).fast_info.currency


def is_gbx(symbol: str) -> bool:
    """Return True if *symbol* is quoted in GBX (pence) on Yahoo Finance.

    Cached per symbol. A lookup failure returns False (no change) but is not
    cached, so a transient Yahoo outage can't pin a GBX symbol as non-GBX for
    the rest of the process. A lookup is given ``GBX_LOOKUP_TIMEOUT_S``; after
    a timeout the next ``GBX_BACKOFF_S`` seconds skip Yahoo (logged), so the
    import preview never waits on it for long. Only the symbol is sent.
    """
    global _gbx_backoff_until
    if not symbol:
        return False
    key = symbol.upper()
    if key in _GBX_CACHE:
        return _GBX_CACHE[key]
    with _gbx_lock:
        backing_off = time.monotonic() < _gbx_backoff_until
    if backing_off:
        logger.warning("GBX check for %s skipped: Yahoo timed out recently", key)
        return False
    try:
        currency = _GBX_POOL.submit(_yahoo_currency, key).result(
            timeout=GBX_LOOKUP_TIMEOUT_S
        )
    except FutureTimeout:
        with _gbx_lock:
            _gbx_backoff_until = time.monotonic() + GBX_BACKOFF_S
        logger.warning(
            "GBX check for %s timed out after %.0f s; treated as not GBX",
            key,
            GBX_LOOKUP_TIMEOUT_S,
        )
        return False
    except Exception:
        return False
    result = currency == "GBp"
    _GBX_CACHE[key] = result
    return result


def normalize_gbx_amounts(
    symbol: str,
    price: float,
    total_amount: Optional[float] = None,
    fees: Optional[float] = None,
    currency: Optional[str] = None,
):
    """Normalize pence→pounds for GBX-quoted symbols.

    If *symbol* is GBX-quoted, divides price/total_amount/fees by 100 and sets
    the currency to ``"GBP"``. Otherwise returns the inputs unchanged.

    Returns:
        Tuple of (price, total_amount, fees, currency) with the same Nones
        preserved for omitted optional args.
    """
    if not is_gbx(symbol):
        return price, total_amount, fees, currency
    logger.info("%s is GBX-quoted — normalizing imported amounts ÷100", symbol)
    new_price = price / 100.0 if price is not None else price
    new_total = total_amount / 100.0 if total_amount is not None else total_amount
    new_fees = fees / 100.0 if fees is not None else fees
    return new_price, new_total, new_fees, "GBP"
