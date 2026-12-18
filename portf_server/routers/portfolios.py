"""
Portfolios Router for Portfolio Management API

Handles portfolio management and analysis.
"""

import re
import time
from datetime import date, timedelta
from typing import Literal, Optional
from fastapi import APIRouter, HTTPException, status, Depends, Request, Query
from pydantic import BaseModel, Field, field_validator
import logging

from portf_manager import market
from portf_manager.services import fx_convert
from portf_manager.database import Database
from portf_manager.positions import gain_split as split_gain
from portf_manager.positions import (
    compute_positions,
    eur_cost_positions,
    native_positions,
)
from portf_manager.services.cash_ledger import cash_by_portfolio
from portf_manager.services.movers import compute_movers
from ..dependencies import get_database, reuses_connection
from ..fx_context import current_scope, fx_scoped
from ..auth_middleware import APIKeyManager, require_api_key
from ..dependencies import get_api_key_manager

logger = logging.getLogger(__name__)

router = APIRouter()

# Per-worker L1 FX cache: currency → (expires_at epoch, info dict from
# market.get_fx_eur_info). Never pre-seed it with hard-coded rates: they would
# be served as fresh after every worker start. A cold start reads the shared
# kv_cache (the last good live rate) or fetches live.
_FX_L1: dict[str, tuple[float, dict]] = {}
# 30 minutes
_FX_TTL = 1800
# A stale answer (Yahoo down) is kept briefly, so an outage costs one bounded
# fetch per currency every 5 minutes rather than one per position.
_FX_STALE_TTL = 300

# Shared DB handle for the cross-worker (kv_cache) FX layer, set by the app
# lifespan at startup. Without it, _get_fx_rate falls back to the per-worker
# in-process cache only (still correct, just not shared between workers).
_SHARED_DB = None


def set_shared_db(db: Database) -> None:
    """Register the process-wide Database handle for the shared FX cache."""
    global _SHARED_DB
    _SHARED_DB = db


def _get_fx_info(currency: str) -> dict:
    """Today's EUR rate for *currency* with its freshness (see market.py).

    L1 is a per-worker in-process dict (fast, for the per-holding loops).
    L2 + live fetching + the plausibility guard live in
    ``portf_manager.market.get_fx_eur_info``, shared by every consumer.
    Inside an FX scope (``portf_server.fx_context``) the first answer for a
    currency is pinned for the rest of the request and recorded for the
    response's ``fx_*`` keys.
    """
    cur = (currency or "EUR").strip().upper()
    scope = current_scope()
    if scope is not None and cur in scope.rates:
        return scope.rates[cur]
    if cur == "EUR":
        info = market.get_fx_eur_info(None, "EUR")
    else:
        now = time.time()
        hit = _FX_L1.get(cur)
        if hit and now < hit[0]:
            info = hit[1]
        else:
            info = market.get_fx_eur_info(_SHARED_DB, cur, max_age=_FX_TTL)
            ttl = _FX_STALE_TTL if info["stale"] else _FX_TTL
            _FX_L1[cur] = (now + ttl, info)
    if scope is not None:
        scope.rates[cur] = info
    return info


def _get_fx_rate(currency: str) -> float:
    """Today's EUR rate for *currency*; see :func:`_get_fx_info`."""
    return float(_get_fx_info(currency)["rate"])


# Historical rates are memoised per worker in services.fx_convert (shared with
# the analytics router); this alias keeps the name tests inspect.
_FX_HIST_MEMO = fx_convert.FX_HIST_MEMO


def _get_fx_rate_on(database: Database, currency: str, on_date) -> float:
    """EUR rate at *on_date* (transaction-date FX); current rate as fallback.

    Delegates to ``fx_convert.fx_on`` with this request's pinned current rate.
    Accepts a date, a 'YYYY-MM-DD...' string, or None.

    Note: this is the *daily close* rate, not the broker's intraday
    execution-time rate — expect cash_eur/cost_eur to sit within ~1-2% of a
    real broker statement for a multi-currency portfolio with many
    foreign-currency trades, not exactly on it (see CLAUDE.md, "Expect a
    small residual gap"). That drift is inherent to reconstructing historical
    FX after the fact; don't chase it as a bug.
    """
    return fx_convert.fx_on(database, currency, on_date, current_rate=_get_fx_rate)


def _clean_country(value: Optional[str]) -> Optional[str]:
    """Normalise a custody country to ISO 3166-1 alpha-2; empty means not set."""
    if value is None:
        return None
    code = value.strip().upper()
    if not code:
        return None
    if not re.fullmatch(r"[A-Z]{2}", code):
        raise ValueError("custody_country must be a two-letter country code")
    return code


_CUSTODY_DESCRIPTION = (
    "Where the account is held, ISO 3166-1 alpha-2 (e.g. ES, DE). Drives the "
    "assets-abroad check (Modelo 720 / 721); null means not set"
)


class PortfolioCreate(BaseModel):
    """Schema for creating a portfolio."""

    name: str = Field(..., description="Portfolio name")
    base_currency: str = Field("EUR", description="Base currency")
    entity_id: Optional[int] = Field(None, description="Linked entity/broker ID")
    description: Optional[str] = Field(None, description="Portfolio description")
    website: Optional[str] = Field(None, description="Broker website URL")
    account_type: Literal["brokerage", "bank"] = Field(
        "brokerage",
        description="'brokerage' for investment accounts, 'bank' for checking/savings accounts",
    )
    is_managed: bool = Field(
        False,
        description=(
            "Someone else makes the trades (robo-advisor): holdings are tracked "
            "but never raise price signals or research nags"
        ),
    )
    exclude_from_performance: bool = Field(
        False,
        description=(
            "Leave out of the return figures (TWR, IRR, risk, attribution), "
            "e.g. employer shares; stays in net worth, holdings and tax"
        ),
    )
    custody_country: Optional[str] = Field(None, description=_CUSTODY_DESCRIPTION)

    _country = field_validator("custody_country")(_clean_country)


class PortfolioUpdate(BaseModel):
    """Schema for updating a portfolio."""

    name: Optional[str] = None
    base_currency: Optional[str] = None
    description: Optional[str] = None
    website: Optional[str] = None
    is_managed: Optional[bool] = None
    exclude_from_performance: Optional[bool] = None
    custody_country: Optional[str] = Field(None, description=_CUSTODY_DESCRIPTION)

    _country = field_validator("custody_country")(_clean_country)


async def _get_api_key_auth(
    request: Request, api_key_manager: APIKeyManager = Depends(get_api_key_manager)
) -> dict:
    """API key authentication dependency."""
    return await require_api_key(api_key_manager)(request)


# Built-in defaults for well-known brokers — used to pre-fill website/description
# when a portfolio has none and its name matches (case-insensitive). The user's
# own stored value always takes precedence. No live scraping (slow/brittle/ToS).
KNOWN_BROKERS: dict[str, dict[str, str]] = {
    "myinvestor": {
        "website": "https://myinvestor.es",
        "country": "ES",
        "description": "Spanish online bank and low-cost broker.",
    },
    "indexa capital": {
        "website": "https://indexacapital.com",
        "country": "ES",
        "description": "Spanish automated index-fund manager (robo-advisor).",
    },
    "degiro": {
        "website": "https://www.degiro.com",
        "country": "NL",
        "description": "European low-cost online broker.",
    },
    "trade republic": {
        "website": "https://traderepublic.com",
        "country": "DE",
        "description": "European mobile-first broker and savings app.",
    },
    "coinbase": {
        "website": "https://www.coinbase.com",
        "country": "IE",
        "description": "Cryptocurrency exchange and brokerage.",
    },
    "binance": {
        "website": "https://www.binance.com",
        "description": "Cryptocurrency exchange.",
    },
    "mintos": {
        "website": "https://www.mintos.com",
        "country": "LV",
        "description": "Peer-to-peer lending marketplace (tracked as a generic holding).",
    },
    "bondora": {
        "website": "https://www.bondora.com",
        "country": "EE",
        "description": "Peer-to-peer lending platform (tracked as a generic holding).",
    },
    "interactive brokers": {
        "website": "https://www.interactivebrokers.com",
        "country": "IE",
        "description": "Global online broker with broad market access.",
    },
    "ibkr": {
        "website": "https://www.interactivebrokers.com",
        "country": "IE",
        "description": "Global online broker with broad market access.",
    },
    "etoro": {
        "website": "https://www.etoro.com",
        "country": "CY",
        "description": "Multi-asset social-investing broker.",
    },
    "revolut": {
        "website": "https://www.revolut.com",
        "country": "LT",
        "description": "Fintech app with investing and trading features.",
    },
    "xtb": {
        "website": "https://www.xtb.com",
        "country": "PL",
        "description": "European online broker (stocks, ETFs, CFDs).",
    },
}


def _broker_defaults(name: str) -> dict:
    return KNOWN_BROKERS.get((name or "").strip().lower(), {})


def suggested_country(name: str) -> Optional[str]:
    """Where a well-known broker holds its accounts; a suggestion, never stored."""
    return _broker_defaults(name).get("country")


@router.get("/")
async def list_portfolios(
    database: Database = Depends(get_database),
):
    """Get all portfolios (a portfolio doubles as a broker/account).

    Includes the broker website/description (stored value, else a built-in
    default for known brokers) and the first/last transaction, booking, and
    spending dates so you can see what each broker already covers. Bank-type
    portfolios never populate transactions/bookings, so their activity shows
    via first/last_spending_date instead.
    """
    portfolios = database.get_all_portfolios()
    ranges = database.get_portfolio_date_ranges()
    out = []
    for p in portfolios:
        defaults = _broker_defaults(p["name"])
        r = ranges.get(p["id"], {})
        out.append(
            {
                "id": p["id"],
                "name": p["name"],
                "base_currency": p.get("base_currency", "EUR"),
                "entity_id": p.get("entity_id"),
                "entity_name": p.get("entity_name"),
                "description": p.get("description") or defaults.get("description"),
                "website": p.get("website") or defaults.get("website"),
                "website_is_default": not p.get("website")
                and bool(defaults.get("website")),
                "is_active": p.get("is_active", True),
                "account_type": p.get("account_type", "brokerage"),
                "is_managed": bool(p.get("is_managed")),
                "exclude_from_performance": bool(p.get("exclude_from_performance")),
                "custody_country": p.get("custody_country"),
                "custody_country_suggested": defaults.get("country"),
                "first_transaction_date": r.get("first_transaction_date"),
                "last_transaction_date": r.get("last_transaction_date"),
                "first_booking_date": r.get("first_booking_date"),
                "last_booking_date": r.get("last_booking_date"),
                "first_spending_date": r.get("first_spending_date"),
                "last_spending_date": r.get("last_spending_date"),
            }
        )
    return out


@router.get("/values")
@reuses_connection
@fx_scoped
def get_portfolio_values(
    database: Database = Depends(get_database),
) -> dict:
    """Current EUR value, cost, and P&L per portfolio, plus a grand total.

    Powers the value column + totals footer on the Portfolios page. Detailed
    positions remain on the Holdings page.

    Sync (plain ``def``) so the blocking FX lookups in ``_get_fx_rate`` run in
    the threadpool rather than stalling the event loop on a cache miss.
    """
    transactions = database.get_all_transactions()

    # Cost basis + quantity per (portfolio_id, asset_id) — shared chronological
    # helper (handles buy/sell/splits).
    positions, _ = compute_positions(
        transactions, key=lambda tx: (tx.get("portfolio_id"), tx["asset_id"])
    )

    all_portfolios = database.get_all_portfolios()
    names = {p["id"]: p["name"] for p in all_portfolios}

    # Cache asset currency to avoid repeated lookups.
    _asset_cur: dict = {}

    def asset_currency(aid: int) -> str:
        if aid not in _asset_cur:
            a = database.get_asset(aid)
            _asset_cur[aid] = (a.get("currency", "EUR") if a else "EUR") or "EUR"
        return _asset_cur[aid]

    # Cash balance per portfolio (EUR): deposits - withdrawals from bookings,
    # plus sells + dividends + interest, minus buys — each converted at ITS
    # OWN transaction-date FX (not today's rate), so cash_eur matches what the
    # broker's own EUR-denominated statement shows and doesn't drift between
    # requests as the live rate ticks. A first-class cash position so the page
    # reconciles against the broker and shows idle cash.
    cash_by_pid = {
        pid: v["cash_eur"]
        for pid, v in cash_by_portfolio(
            database,
            lambda c, d: _get_fx_rate_on(database, c, d),
            transactions,
        ).items()
    }

    # Cost basis (EUR): re-run the same chronological buy/sell/split math on a
    # copy of the transactions pre-converted to EUR at each one's own date, so
    # cost_eur reflects what was actually paid in EUR rather than today's
    # currency swings. value_eur below intentionally stays on the live rate —
    # that's a genuine "what's it worth right now" figure.
    eur_transactions = [
        {
            **tx,
            "total_amount": float(tx.get("total_amount") or 0)
            * _get_fx_rate_on(
                database,
                tx.get("currency") or asset_currency(tx["asset_id"]),
                tx.get("transaction_date"),
            ),
        }
        for tx in transactions
    ]
    eur_positions, _ = compute_positions(
        eur_transactions, key=lambda tx: (tx.get("portfolio_id"), tx["asset_id"])
    )

    by_portfolio: dict = {}
    for (pid, aid), pos in positions.items():
        if pos["quantity"] <= 0:
            continue
        cur = asset_currency(aid)
        price_data = database.get_latest_price(aid)
        price = float(price_data["price"]) if price_data else 0.0
        value_eur = pos["quantity"] * price * _get_fx_rate(cur)
        cost_eur = eur_positions.get((pid, aid), {}).get("cost", 0.0)
        label = names.get(pid, "Unassigned")
        slot = by_portfolio.setdefault(
            label, {"portfolio_id": pid, "value_eur": 0.0, "cost_eur": 0.0}
        )
        slot["value_eur"] += value_eur
        slot["cost_eur"] += cost_eur

    # Make sure portfolios that hold only cash (no open positions) still appear.
    for pid, name in names.items():
        if name not in by_portfolio and abs(cash_by_pid.get(pid, 0.0)) > 0.005:
            by_portfolio[name] = {
                "portfolio_id": pid,
                "value_eur": 0.0,
                "cost_eur": 0.0,
            }

    result = []
    total_value = total_cost = total_cash = 0.0
    for name, d in by_portfolio.items():
        cash = cash_by_pid.get(d["portfolio_id"], 0.0)
        total_value += d["value_eur"]
        total_cost += d["cost_eur"]
        total_cash += cash
        pnl = d["value_eur"] - d["cost_eur"]
        result.append(
            {
                "name": name,
                "portfolio_id": d["portfolio_id"],
                "value_eur": round(d["value_eur"], 2),
                "cost_eur": round(d["cost_eur"], 2),
                "cash_eur": round(cash, 2),
                "pnl_eur": round(pnl, 2),
                "pnl_pct": (
                    round(pnl / d["cost_eur"] * 100, 1) if d["cost_eur"] else 0.0
                ),
            }
        )
    result.sort(key=lambda x: -(x["value_eur"] + x["cash_eur"]))

    return {
        "portfolios": result,
        "total_value_eur": round(total_value, 2),
        "total_cost_eur": round(total_cost, 2),
        "total_pnl_eur": round(total_value - total_cost, 2),
        "total_cash_eur": round(total_cash, 2),
        "total_networth_eur": round(total_value + total_cash, 2),
    }


@router.get("/holdings")
@reuses_connection
@fx_scoped
def get_holdings(
    portfolio_id: Optional[int] = Query(
        None, description="Filter positions to a single broker/portfolio"
    ),
    gain_split: bool = Query(
        False,
        description="Add the EUR gain against the euros paid, split into "
        "price, exchange rate and costs (looks up trade-date FX)",
    ),
    database: Database = Depends(get_database),
) -> dict:
    """Get current holdings (positions with total value) computed from transactions.

    Sync (plain ``def``) so the blocking FX lookups in ``_get_fx_rate`` run in
    the threadpool rather than stalling the event loop on a cache miss.

    When ``portfolio_id`` is given, positions are computed from only that
    broker's transactions (a multi-broker asset shows just that broker's slice).

    ``avg_price``, ``cost_basis`` and ``pnl_*`` are in the asset's currency: a
    trade recorded in another currency (EUR buys of a USD listing) is converted
    at its trade-date FX first. ``cost_approximate`` is True when such a
    conversion had to use a fallback rate instead of the trade-date one.
    ``summary.total_cost`` is each native cost at today's rate (unchanged), so
    EUR and native P/L percentages agree; the trade-date EUR cost lives in
    ``/portfolios/values``.

    With ``gain_split=true`` (off by default: it needs a trade-date rate for
    every foreign trade, which the plain call never looks up), each holding
    and the summary also carry the split.
    ``pnl_eur`` is the gain in euros against the euros actually paid
    (``cost_basis_eur_paid``, trade-date rates), split into ``pnl_price_eur``
    (the price, before buying fees), ``pnl_fx_eur`` (the exchange rate) and
    ``pnl_costs_eur`` (buying fees, negative); the three add up to it. The
    summary carries the same four as totals. See ``positions.gain_split``.
    """
    # Other routers call this function directly without the argument; its
    # default is then FastAPI's Query object, which must not read as "on".
    gain_split = gain_split is True
    transactions = database.get_all_transactions(portfolio_id=portfolio_id)

    # Shared chronological position helper (handles buy/sell/splits), with
    # every trade first converted to its asset's currency.
    positions, _ = native_positions(database, transactions)
    # The same positions in the euros actually paid, for the gain split.
    paid = eur_cost_positions(database, transactions) if gain_split else {}

    def to_eur(amount: float, currency: str) -> float:
        if amount == 0.0:
            return 0.0
        return amount * _get_fx_rate(currency)

    result = []
    grand_total_value_eur = 0.0
    grand_total_cost_eur = 0.0
    split_totals = {"total_eur": 0.0, "price_eur": 0.0, "fx_eur": 0.0, "costs_eur": 0.0}

    for asset_id, data in positions.items():
        qty = data["quantity"]
        if qty <= 0:
            continue

        asset = database.get_asset(asset_id)
        if not asset:
            continue

        currency = asset.get("currency", "EUR")
        price_data = database.get_latest_price(asset_id)
        current_price = float(price_data["price"]) if price_data else 0.0
        cost_basis = data["cost"]
        total_value = qty * current_price
        avg_price = cost_basis / qty if qty > 0 else 0.0
        pnl_amount = total_value - cost_basis
        pnl_pct = (pnl_amount / cost_basis * 100) if cost_basis > 0 else 0.0

        total_value_eur = to_eur(total_value, currency)
        cost_basis_eur = to_eur(cost_basis, currency)

        grand_total_value_eur += total_value_eur
        grand_total_cost_eur += cost_basis_eur

        row_split = {}
        if gain_split:
            eur = paid.get(asset_id) or {}
            parts = split_gain(
                total_value,
                cost_basis,
                float(eur.get("cost_eur", cost_basis_eur)),
                float(eur.get("fees_eur", 0.0)),
                _get_fx_rate(currency),
            )
            for part, amount in parts.items():
                split_totals[part] += amount
            row_split = {
                "cost_basis_eur_paid": round(
                    float(eur.get("cost_eur", cost_basis_eur)), 2
                ),
                "pnl_eur": round(parts["total_eur"], 2),
                "pnl_price_eur": round(parts["price_eur"], 2),
                "pnl_fx_eur": round(parts["fx_eur"], 2),
                "pnl_costs_eur": round(parts["costs_eur"], 2),
            }
        result.append(
            {
                "asset_id": asset_id,
                "symbol": asset.get("symbol", ""),
                "ticker": asset.get("ticker") or "",
                "name": asset.get("name", ""),
                "asset_type": asset.get("asset_type", ""),
                "currency": currency,
                "quantity": qty,
                "avg_price": round(avg_price, 4),
                "cost_basis": round(cost_basis, 2),
                "current_price": current_price,
                "total_value": round(total_value, 2),
                "total_value_eur": round(total_value_eur, 2),
                "pnl_amount": round(pnl_amount, 2),
                "pnl_pct": round(pnl_pct, 2),
                "cost_approximate": bool(data.get("cost_approximate")),
                **row_split,
            }
        )

    result.sort(key=lambda x: x["total_value_eur"], reverse=True)

    return {
        "holdings": result,
        "summary": {
            "total_value": round(grand_total_value_eur, 2),
            "total_cost": round(grand_total_cost_eur, 2),
            "total_pnl": round(grand_total_value_eur - grand_total_cost_eur, 2),
            "cost_approximate_count": sum(1 for h in result if h["cost_approximate"]),
            **(
                {
                    "pnl_eur": round(split_totals["total_eur"], 2),
                    "pnl_price_eur": round(split_totals["price_eur"], 2),
                    "pnl_fx_eur": round(split_totals["fx_eur"], 2),
                    "pnl_costs_eur": round(split_totals["costs_eur"], 2),
                }
                if gain_split
                else {}
            ),
            "total_pnl_pct": round(
                (
                    (grand_total_value_eur - grand_total_cost_eur)
                    / grand_total_cost_eur
                    * 100
                    if grand_total_cost_eur > 0
                    else 0.0
                ),
                2,
            ),
        },
    }


@router.post("/", status_code=status.HTTP_201_CREATED)
async def create_portfolio(
    portfolio: PortfolioCreate,
    database: Database = Depends(get_database),
) -> dict:
    """Create a new portfolio."""
    try:
        portfolio_id = database.create_portfolio(
            name=portfolio.name,
            base_currency=portfolio.base_currency,
            entity_id=portfolio.entity_id,
            description=portfolio.description,
            account_type=portfolio.account_type,
            is_managed=portfolio.is_managed,
            exclude_from_performance=portfolio.exclude_from_performance,
            custody_country=portfolio.custody_country,
        )
        return {
            "id": portfolio_id,
            "name": portfolio.name,
            "base_currency": portfolio.base_currency,
            "entity_id": portfolio.entity_id,
            "description": portfolio.description,
            "account_type": portfolio.account_type,
            "is_managed": portfolio.is_managed,
            "exclude_from_performance": portfolio.exclude_from_performance,
            "custody_country": portfolio.custody_country,
        }
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to create portfolio: {str(e)}",
        )


@router.put("/{portfolio_id}")
async def update_portfolio(
    portfolio_id: int,
    update: PortfolioUpdate,
    request: Request,
    database: Database = Depends(get_database),
    api_key_info: dict = Depends(_get_api_key_auth),
) -> dict:
    """Update a portfolio."""
    fields = {k: v for k, v in update.model_dump().items() if v is not None}
    # An explicit null clears the country; every other field ignores null.
    if "custody_country" in update.model_fields_set:
        fields["custody_country"] = update.custody_country
    if not fields:
        raise HTTPException(status_code=400, detail="No fields to update")
    ok = database.update_portfolio(portfolio_id, **fields)
    if not ok:
        raise HTTPException(status_code=404, detail="Portfolio not found")
    return {"id": portfolio_id, **fields}


@router.delete("/{portfolio_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_portfolio(
    portfolio_id: int,
    request: Request,
    database: Database = Depends(get_database),
    api_key_info: dict = Depends(_get_api_key_auth),
) -> None:
    """Delete a portfolio (soft-delete; its transactions keep their data)."""
    ok = database.delete_portfolio(portfolio_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Portfolio not found")


@router.delete("/{portfolio_id}/transactions")
async def clear_portfolio_transactions(
    portfolio_id: int,
    include_bookings: bool = Query(False),
    database: Database = Depends(get_database),
    api_key_info: dict = Depends(_get_api_key_auth),
) -> dict:
    """Delete all transactions (and optionally bookings) for a portfolio."""
    portfolio = database.get_portfolio(portfolio_id)
    if not portfolio:
        raise HTTPException(status_code=404, detail="Portfolio not found")
    deleted = database.delete_transactions_by_portfolio(portfolio_id)
    deleted_bookings = 0
    if include_bookings:
        deleted_bookings = database.delete_bookings_by_portfolio(portfolio_id)
    return {"deleted": deleted, "deleted_bookings": deleted_bookings}


@router.get("/movers")
@reuses_connection
def get_movers(
    limit: int = Query(3, ge=1, le=10, description="Gainers and losers to return"),
    database: Database = Depends(get_database),
) -> dict:
    """Held positions with the biggest latest price move, by EUR effect.

    A move is the change between an asset's last two stored prices, so it reads
    "since the previous price". Stored prices only: nothing is fetched.
    """
    holdings = get_holdings(portfolio_id=None, database=database)["holdings"]
    today = date.today()
    # Three weeks back is enough to find the previous price of a weekly-priced asset
    since = (today - timedelta(days=21)).isoformat()
    prices = {
        h["asset_id"]: database.get_price_history(h["asset_id"], start_date=since)
        for h in holdings
    }
    return compute_movers(holdings, prices, today, limit=limit)
