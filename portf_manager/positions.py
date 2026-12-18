"""
Shared position math — the single source of truth for turning a transaction
list into open positions (quantity + cost basis) and realised P&L.

Processes transactions in **chronological** order and supports stock splits:
a ``split`` transaction stores the split ratio in its ``quantity`` field
(2-for-1 → 2.0; 1-for-10 reverse split → 0.1) and multiplies the quantity held
at that date, leaving total cost unchanged (so average cost per share scales).
``dividend`` and unknown types don't affect positions.

Trade currency vs asset currency: ``compute_positions`` adds ``total_amount``
as stored, so a cost basis is only meaningful in one currency. A buy or sell
recorded in a currency other than the asset's own (e.g. EUR trades on a
London listing priced in USD or GBP) must first go through
:func:`to_asset_currency` / :func:`native_transactions`, which convert it at
the trade-date FX cross. Use :func:`native_positions` wherever the cost is
read as "in the asset's currency" (holdings, avg cost, unrealised P/L).
EUR cost paths convert each row from its own currency instead
(``services.performance.to_eur_transactions``) and need neither.
"""

from typing import (
    Any,
    Callable,
    Dict,
    Hashable,
    Iterable,
    Iterator,
    List,
    Optional,
    Tuple,
)

# ``(currency, "YYYY-MM-DD")`` → ``(EUR per unit of currency, stale)``; stale
# means the rate is not the trade-date rate (e.g. a current-rate fallback).
FxOnStale = Callable[[str, str], Tuple[float, bool]]

# Pence codes: amounts in these are 1/100 of a pound.
_PENCE_CODES = {"GBX"}


def _sort_key(tx: dict):
    # Chronological; ties broken by id so same-day order is stable/insertion-like.
    return (str(tx.get("transaction_date", "")), tx.get("id", 0) or 0)


def compute_positions(
    transactions: List[dict],
    key: Callable[[dict], Hashable] = lambda tx: tx["asset_id"],
    on_sell: Optional[Callable[[dict, float], None]] = None,
) -> Tuple[Dict[Hashable, dict], float]:
    """Return ``(positions, realised)``.

    ``positions`` maps ``key(tx)`` → ``{"quantity": float, "cost": float,
    "cost_approximate": bool}`` for every key seen (including fully-closed
    ones, which end at quantity 0). ``cost_approximate`` is True when a trade
    still in the open position was converted with a non-trade-date FX rate
    (see :func:`to_asset_currency`).
    ``realised`` is total realised P&L from sells (proceeds − average cost),
    in the transactions' own amounts (caller applies any FX).

    Args:
        transactions: rows with transaction_type, quantity, total_amount, date.
        key: how to group (default per asset; pass a (portfolio_id, asset_id)
             lambda for per-broker positions).
        on_sell: optional callback, called with each sell and the realised
            gain it booked (in the transaction's own currency).
    """
    positions: Dict[Hashable, dict] = {}
    realised = 0.0
    for tx in sorted(transactions, key=_sort_key):
        realised += _apply_tx(positions, tx, key, on_sell)
    return positions, realised


def _apply_tx(
    positions: Dict[Hashable, dict],
    tx: dict,
    key: Callable[[dict], Hashable],
    on_sell: Optional[Callable[[dict, float], None]] = None,
) -> float:
    """Apply one transaction to *positions* in place; return the realised gain."""
    k = key(tx)
    t = (tx.get("transaction_type") or "").lower()
    qty = float(tx.get("quantity") or 0)
    total = float(tx.get("total_amount") or 0)
    pos = positions.setdefault(
        k, {"quantity": 0.0, "cost": 0.0, "cost_approximate": False}
    )
    gain = 0.0
    if t in ("buy", "sell") and tx.get("fx_approximate"):
        pos["cost_approximate"] = True
    if t == "buy":
        pos["quantity"] += qty
        pos["cost"] += total
    elif t == "sell":
        if pos["quantity"] > 0:
            avg = pos["cost"] / pos["quantity"]
            gain = total - avg * qty
            if on_sell is not None:
                on_sell(tx, gain)
            pos["cost"] *= max(pos["quantity"] - qty, 0.0) / pos["quantity"]
        pos["quantity"] -= qty
        # A fully closed position carries no cost, approximate or not.
        if pos["quantity"] <= 1e-12:
            pos["cost_approximate"] = False
    elif t == "split" and qty > 0:
        # Quantity scales by the ratio; cost basis is unchanged.
        pos["quantity"] *= qty
    return gain


def _split_currency(code: Any) -> Tuple[str, float]:
    """``(ISO currency, factor)``: pence codes become ``("GBP", 0.01)``."""
    if not isinstance(code, str) or not code.strip():
        return "", 1.0
    raw = code.strip()
    # Yahoo's "GBp" (pence) differs from "GBP" only by case.
    if raw == "GBp" or raw.upper() in _PENCE_CODES:
        return "GBP", 0.01
    return raw.upper(), 1.0


def to_asset_currency(
    transactions: List[dict],
    asset_currency_of: Callable[[dict], Optional[str]],
    fx_on: FxOnStale,
) -> List[dict]:
    """Copies of *transactions* with buys/sells in their asset's currency.

    A buy or sell whose own ``currency`` differs from the asset's currency is
    converted at the trade-date cross via EUR: ``amount × fx(tx_cur) /
    fx(asset_cur)``. ``total_amount``, ``price`` and ``fees`` are converted;
    the copy's ``currency`` becomes the asset currency, ``original_currency``
    keeps the stored one and ``fx_converted`` is True. When either rate is
    stale (not the trade-date rate) the copy carries ``fx_approximate=True``,
    which :func:`compute_positions` surfaces as ``cost_approximate`` — a cost
    built on a fallback rate is never passed off as exact. Pence codes (GBX)
    convert to pounds by the fixed ÷100 without any FX. Rows that already
    match, rows without a currency, and non-trade rows are returned as is.

    Args:
        transactions: rows with transaction_type, total_amount, currency,
            transaction_date, asset_id.
        asset_currency_of: row → the asset's (price) currency, or None.
        fx_on: ``(currency, "YYYY-MM-DD")`` → ``(EUR rate, stale)``.
    """
    out: List[dict] = []
    for tx in transactions:
        t = (tx.get("transaction_type") or "").lower()
        if t not in ("buy", "sell"):
            out.append(tx)
            continue
        tx_cur, tx_mult = _split_currency(tx.get("currency"))
        asset_cur_raw = asset_currency_of(tx)
        asset_cur, asset_mult = _split_currency(asset_cur_raw)
        if not tx_cur or not asset_cur or (tx_cur, tx_mult) == (asset_cur, asset_mult):
            out.append(tx)
            continue
        stale = False
        if tx_cur == asset_cur:
            factor = tx_mult / asset_mult
        else:
            day = str(tx.get("transaction_date") or "")[:10]
            r_tx, stale_tx = fx_on(tx_cur, day)
            r_asset, stale_asset = fx_on(asset_cur, day)
            stale = bool(stale_tx or stale_asset)
            if not r_asset or not r_tx:
                # No usable rate at all: keep the stored amount and say so.
                factor, stale = 1.0, True
            else:
                factor = (float(r_tx) * tx_mult) / (float(r_asset) * asset_mult)
        row = {
            **tx,
            "total_amount": float(tx.get("total_amount") or 0) * factor,
            "currency": asset_cur_raw,
            "original_currency": tx.get("currency"),
            "fx_converted": True,
            "fx_approximate": stale,
        }
        for field in ("price", "fees"):
            if tx.get(field) is not None:
                row[field] = float(tx[field]) * factor
        out.append(row)
    return out


def native_transactions(db: Any, transactions: List[dict]) -> List[dict]:
    """:func:`to_asset_currency` bound to *db*: asset currencies + historical FX.

    Asset currencies come from ``db.get_asset`` (once per asset, and only for
    assets that have a trade with a stored currency); rates from
    ``market.get_fx_eur_on`` (kv_cache, one yfinance call per currency-year on
    a miss), memoised for this call. A rate that is a current-rate fallback is
    reported stale, so the cost it builds is flagged approximate.

    Args:
        db: Database handle.
        transactions: transaction rows as returned by the database
            (``currency`` is ``COALESCE(t.currency, a.currency)``).
    """
    from datetime import date as _date

    asset_cur: Dict[Any, Optional[str]] = {}

    def asset_currency_of(tx: dict) -> Optional[str]:
        aid = tx.get("asset_id")
        if aid not in asset_cur:
            try:
                asset = db.get_asset(aid)
            except Exception:
                asset = None
            cur = asset.get("currency") if isinstance(asset, dict) else None
            asset_cur[aid] = cur if isinstance(cur, str) else None
        return asset_cur[aid]

    memo: Dict[Tuple[str, str], Tuple[float, bool]] = {}

    def fx_on(currency: str, day: str) -> Tuple[float, bool]:
        if currency == "EUR":
            return 1.0, False
        if (currency, day) not in memo:
            from portf_manager import market

            try:
                on = _date.fromisoformat(day)
            except ValueError:
                # No usable trade date: today's rate, flagged as not exact.
                rate, _stale = market.get_fx_eur(db, currency)
                memo[(currency, day)] = (rate, True)
            else:
                memo[(currency, day)] = market.get_fx_eur_on(db, currency, on)
        return memo[(currency, day)]

    return to_asset_currency(transactions, asset_currency_of, fx_on)


def eur_cost_positions(
    db: Any,
    transactions: List[dict],
    key: Callable[[dict], Hashable] = lambda tx: tx["asset_id"],
) -> Dict[Hashable, dict]:
    """Open positions with their cost in the euros actually paid.

    Every trade is converted at its own date's rate, so ``cost_eur`` is what
    the open units cost in EUR when they were bought (average cost, as
    :func:`compute_positions`). ``fees_eur`` is the part of that cost that
    was buying fees. Together with :func:`native_positions` this splits an
    unrealised gain into price, exchange rate and costs (:func:`gain_split`).

    Args:
        db: Database handle (historical FX).
        transactions: transaction rows.
        key: grouping, as in :func:`compute_positions`.

    Returns:
        ``key -> {"quantity", "cost_eur", "fees_eur", "approximate"}``;
        ``approximate`` when a trade still in the position used a rate that
        is not its trade date's.
    """
    from datetime import date as _date

    from portf_manager import market

    memo: Dict[Tuple[str, str], Tuple[float, bool]] = {}

    def fx_on(currency: str, day: str) -> Tuple[float, bool]:
        if currency == "EUR":
            return 1.0, False
        if (currency, day) not in memo:
            try:
                on = _date.fromisoformat(day)
            except ValueError:
                rate, _stale = market.get_fx_eur(db, currency)
                memo[(currency, day)] = (rate, True)
            else:
                memo[(currency, day)] = market.get_fx_eur_on(db, currency, on)
        return memo[(currency, day)]

    paid: List[dict] = []
    fees: List[dict] = []
    for tx in transactions:
        code, factor = _split_currency(tx.get("currency") or "EUR")
        rate, stale = fx_on(code, str(tx.get("transaction_date") or "")[:10])
        to_eur = factor * rate
        is_buy = (tx.get("transaction_type") or "").lower() == "buy"
        paid.append(
            {
                **tx,
                "total_amount": float(tx.get("total_amount") or 0) * to_eur,
                "fx_approximate": bool(stale) or bool(tx.get("fx_approximate")),
            }
        )
        # Only buying fees sit in the cost of the open units; a sale takes
        # its share of them out, exactly as it does of the cost.
        fees.append(
            {
                **tx,
                "total_amount": (
                    abs(float(tx.get("fees") or 0)) * to_eur if is_buy else 0.0
                ),
            }
        )
    cost_pos, _ = compute_positions(paid, key)
    fee_pos, _ = compute_positions(fees, key)
    return {
        k: {
            "quantity": pos["quantity"],
            "cost_eur": pos["cost"],
            "fees_eur": fee_pos.get(k, {}).get("cost", 0.0),
            "approximate": bool(pos.get("cost_approximate")),
        }
        for k, pos in cost_pos.items()
    }


def gain_split(
    value_native: float,
    cost_native: float,
    cost_eur: float,
    fees_eur: float,
    fx_now: float,
) -> Dict[str, float]:
    """Split an open position's EUR gain into price, exchange rate and costs.

    * ``price_eur``: what the price did, in the asset's currency, at today's
      rate, before buying fees.
    * ``fx_eur``: what the exchange rate did to the money put in: the cost in
      the asset's currency at today's rate, less the euros paid.
    * ``costs_eur``: the buying fees still in the position (negative).

    The three add up to ``total_eur`` = value in EUR less the euros paid.

    Args:
        value_native: Value today in the asset's currency.
        cost_native: Cost of the open units in the asset's currency.
        cost_eur: The same cost in the euros paid (trade-date rates).
        fees_eur: Buying fees inside ``cost_eur``.
        fx_now: Today's EUR rate of the asset's currency.
    """
    total = value_native * fx_now - cost_eur
    fx_part = cost_native * fx_now - cost_eur
    price_part = (value_native - cost_native) * fx_now + fees_eur
    return {
        "total_eur": total,
        "price_eur": price_part,
        "fx_eur": fx_part,
        "costs_eur": -fees_eur,
    }


def native_positions(
    db: Any,
    transactions: List[dict],
    key: Callable[[dict], Hashable] = lambda tx: tx["asset_id"],
    on_sell: Optional[Callable[[dict, float], None]] = None,
) -> Tuple[Dict[Hashable, dict], float]:
    """:func:`compute_positions` with every trade in its asset's currency.

    Use this wherever ``cost`` is read as being in the asset's currency
    (average cost, unrealised P/L against the asset-currency price). The
    realised total is then in asset currencies too.

    Args:
        db: Database handle (asset currencies + historical FX).
        transactions: transaction rows.
        key: grouping, as in :func:`compute_positions`.
        on_sell: as in :func:`compute_positions`.
    """
    return compute_positions(native_transactions(db, transactions), key, on_sell)


def positions_by_day(
    transactions: List[dict],
    day_of: Callable[[dict], str],
    key: Callable[[dict], Hashable] = lambda tx: tx["asset_id"],
) -> Iterator[Tuple[str, Dict[Hashable, dict]]]:
    """Yield ``(day, positions)`` after the last transaction of each day.

    One chronological pass, the same steps as :func:`compute_positions`: the
    positions after *day* equal ``compute_positions`` over every transaction
    whose ``day_of(tx) <= day``. Days come in ascending order. The yielded
    dict is updated in place by the next step, so read it before advancing.

    Args:
        transactions: rows with transaction_type, quantity, total_amount, date.
        day_of: the day a transaction counts on (e.g. its date's first 10
            characters); must sort the same way as the transaction date.
        key: how to group, as in :func:`compute_positions`.
    """
    positions: Dict[Hashable, dict] = {}
    current: Optional[str] = None
    for tx in sorted(transactions, key=_sort_key):
        day = day_of(tx)
        if current is not None and day != current:
            yield current, positions
        current = day
        _apply_tx(positions, tx, key)
    if current is not None:
        yield current, positions


def self_managed_held_asset_ids(
    transactions: List[dict], managed_portfolio_ids: Iterable[int]
) -> set:
    """Asset ids held (quantity > 0) in at least one *non*-managed portfolio.

    A managed portfolio (robo-advisor) is one where someone else makes the
    trades, so its holdings are tracked for net worth and exposure but should
    never raise a buy/sell signal. An asset held both there and in a
    self-managed account is still actionable and is returned.

    Args:
        transactions: rows with portfolio_id, asset_id, transaction_type,
            quantity, total_amount, date.
        managed_portfolio_ids: ids of the portfolios flagged ``is_managed``.
    """
    managed = set(managed_portfolio_ids)
    by_portfolio, _ = compute_positions(
        transactions, key=lambda tx: (tx.get("portfolio_id"), tx["asset_id"])
    )
    return {
        aid
        for (pid, aid), pos in by_portfolio.items()
        if pos["quantity"] > 0 and pid not in managed
    }


def managed_portfolio_ids(db: Any) -> set:
    """Ids of the portfolios flagged ``is_managed`` (active or not)."""
    return {
        p["id"] for p in db.get_all_portfolios(active_only=False) if p.get("is_managed")
    }
