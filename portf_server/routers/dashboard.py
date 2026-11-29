"""Dashboard Router: everything the Dashboard's first screen needs in one call.

GET /api/v1/dashboard/summary returns the KPI figures, the parts of the
Total value to net worth bridge, the attention strip's groups (price
targets, action items, next euro, price freshness) and the cash-flow
entries the strip's Net Worth checklist reads. Each part is computed by the
same function its own endpoint uses and carries ``ok``/``error``: one part
failing never blanks the others and never turns into a zero (CLAUDE.md, "LLM
failures are errors, never an empty result" applies to every figure here).
The other Dashboard blocks keep their own endpoints. See
docs/features/networth-portfolios.md, "Dashboard summary".
"""

import contextvars
import logging
from contextlib import nullcontext
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any, Callable, Optional

from fastapi import APIRouter, Depends, HTTPException, Request

from portf_manager.database import Database
from portf_manager.services import allocator
from portf_manager.services.action_items import action_items_report

from ..auth_middleware import APIKeyManager, require_api_key
from ..dependencies import get_api_key_manager, get_database, reuses_connection
from ..fx_context import fx_scoped
from . import networth as networth_router
from . import portfolios as portfolios_router
from .analytics import compute_data_freshness
from .research import compute_price_target_alerts

logger = logging.getLogger(__name__)

router = APIRouter()

# The names a failed part has in the client's "incomplete" chip.
PART_LABELS = {
    "holdings": "holdings",
    "portfolio_values": "brokerage cash",
    "networth": "bank balances",
}


async def _auth(
    request: Request, api_key_manager: APIKeyManager = Depends(get_api_key_manager)
) -> dict:
    return await require_api_key(api_key_manager)(request)


def _error_text(exc: Exception) -> str:
    """A plain reason for a failed part (no stack, no JSON).

    Args:
        exc: what the part raised.

    Returns:
        The HTTPException detail when there is one, else a generic sentence
        naming the exception type (the full trace goes to the log).
    """
    if isinstance(exc, HTTPException):
        return str(exc.detail)
    return f"the server hit an internal error ({type(exc).__name__})"


def run_part(name: str, fn: Callable[[], Any]) -> dict:
    """Run one part of the summary and wrap its outcome.

    Args:
        name: the part's key, for the log.
        fn: computes the part's data.

    Returns:
        ``{"ok": True, "error": None, "data": ...}`` or, when ``fn`` raised,
        ``{"ok": False, "error": "<plain reason>", "data": None}``.
    """
    try:
        return {"ok": True, "error": None, "data": fn()}
    except Exception as exc:  # noqa: BLE001 - every failure is reported per part
        logger.exception("Dashboard summary part %s failed", name)
        return {"ok": False, "error": _error_text(exc), "data": None}


def holdings_part(db: Database) -> dict:
    """Positions value, cost, unrealised P&L and open positions by type.

    Args:
        db: the database.

    Returns:
        The ``summary`` of GET /portfolios/holdings plus ``open_positions``
        and ``by_type`` (asset type to number of open positions).
    """
    data = portfolios_router.get_holdings(portfolio_id=None, database=db)
    by_type: dict[str, int] = {}
    for h in data["holdings"]:
        if float(h.get("quantity") or 0) > 0:
            t = h.get("asset_type") or "other"
            by_type[t] = by_type.get(t, 0) + 1
    return {
        **data["summary"],
        "open_positions": sum(by_type.values()),
        "by_type": dict(sorted(by_type.items(), key=lambda kv: (-kv[1], kv[0]))),
    }


def portfolio_values_part(db: Database) -> dict:
    """Brokerage cash and how many brokers hold cost or cash.

    Args:
        db: the database.

    Returns:
        ``total_cash_eur`` of GET /portfolios/values, ``invested_brokers``
        (brokers with a cost basis) and ``cash_brokers`` (brokers with cash).
    """
    data = portfolios_router.get_portfolio_values(database=db)
    rows = data.get("portfolios") or []
    return {
        "total_cash_eur": data["total_cash_eur"],
        "invested_brokers": sum(
            1 for p in rows if abs(float(p.get("cost_eur") or 0)) > 0.005
        ),
        "cash_brokers": sum(
            1 for p in rows if abs(float(p.get("cash_eur") or 0)) > 0.005
        ),
    }


def _figure(parts: list[tuple[str, dict, Optional[float]]]) -> dict:
    """A figure added up from several parts; incomplete when one failed.

    Args:
        parts: ``(part key, wrapped part, value)`` per term.

    Returns:
        ``{"value", "complete", "missing"}``: the rounded sum when every part
        loaded, else ``value`` None and the failed parts' labels in
        ``missing`` (never the smaller sum).
    """
    missing = [PART_LABELS.get(k, k) for k, p, _ in parts if not p["ok"]]
    if missing:
        return {"value": None, "complete": False, "missing": missing}
    total = sum(float(v or 0) for _, _, v in parts)
    return {"value": round(total, 2), "complete": True, "missing": []}


def compose_kpis(holdings: dict, values: dict, networth: dict) -> dict:
    """The KPI row's figures from the three wrapped parts. Pure.

    Total value = positions value + brokerage cash + bank balances; Cash =
    brokerage cash + bank balances; Invested = the positions' cost basis.

    Args:
        holdings: the wrapped holdings part.
        values: the wrapped portfolio-values part.
        networth: the wrapped GET /networth part.

    Returns:
        ``total_value``, ``cash`` and ``invested`` figures (see ``_figure``),
        plus the single-source figures (None when their part failed):
        ``positions_value``, ``brokerage_cash_eur``, ``bank_cash_eur``,
        ``pnl_eur``, ``pnl_pct``, ``open_positions``, ``by_type``,
        ``invested_brokers`` and ``cash_accounts``.
    """
    h = holdings["data"] if holdings["ok"] else {}
    v = values["data"] if values["ok"] else {}
    n = networth["data"] if networth["ok"] else {}
    pos = h.get("total_value")
    broker_cash = v.get("total_cash_eur")
    bank_cash = n.get("bank_accounts_eur")
    bank_count = sum(
        1 for a in (n.get("bank_accounts") or []) if a.get("balance") is not None
    )
    cash_accounts = None
    if values["ok"] and networth["ok"]:
        cash_accounts = v.get("cash_brokers", 0) + bank_count
    return {
        "total_value": _figure(
            [
                ("holdings", holdings, pos),
                ("portfolio_values", values, broker_cash),
                ("networth", networth, bank_cash),
            ]
        ),
        "cash": _figure(
            [
                ("portfolio_values", values, broker_cash),
                ("networth", networth, bank_cash),
            ]
        ),
        "invested": _figure([("holdings", holdings, h.get("total_cost"))]),
        "positions_value": pos,
        "brokerage_cash_eur": broker_cash,
        "bank_cash_eur": bank_cash,
        "pnl_eur": h.get("total_pnl"),
        "pnl_pct": h.get("total_pnl_pct"),
        "open_positions": h.get("open_positions"),
        "by_type": h.get("by_type"),
        "invested_brokers": v.get("invested_brokers"),
        "cash_accounts": cash_accounts,
    }


def bridge_parts(networth: dict) -> Optional[dict]:
    """The balance-sheet terms of the Total value to net worth bridge. Pure.

    The client adds them to the KPI row's positions and cash
    (``dashNetWorthBridge``), so the line always adds up.

    Args:
        networth: the wrapped GET /networth part.

    Returns:
        The terms, or None when net worth did not load.
    """
    if not networth["ok"]:
        return None
    n = networth["data"]
    keys = (
        "net_worth_eur",
        "deposits_eur",
        "manual_assets_eur",
        "loans_eur",
        "manual_liabilities_eur",
        "bank_accounts_eur",
        "broker_cash_eur",
    )
    return {k: n.get(k) for k in keys}


def _shared_connection(db: Database) -> Any:
    """``db.reuse_connection()``, or a no-op for an adapter without it."""
    reuse = getattr(db, "reuse_connection", None)
    return reuse() if callable(reuse) else nullcontext()


def _in_own_connection(db: Database, name: str, fn: Callable[[], Any]) -> dict:
    """``run_part`` in a worker thread with its own shared connection."""
    with _shared_connection(db):
        return run_part(name, fn)


def build_summary(db: Database) -> dict:
    """Every part of the Dashboard summary, each failing on its own.

    The action-items checks take most of the time, so they run in a second
    thread (with their own connection) while the rest runs here.

    Args:
        db: the database.

    Returns:
        ``generated_at``, ``kpis`` (``compose_kpis``), ``bridge``
        (``bridge_parts``) and ``parts``: ``holdings``, ``portfolio_values``,
        ``networth`` (GET /networth), ``cashflow`` (GET /networth/cashflow),
        ``price_targets`` (GET /research/alerts/check without its push),
        ``freshness`` (GET /analytics/data-freshness), ``next_euro`` (GET
        /allocate/next-euro) and ``action_items`` (GET /action-items/
        ?grouped=true), each ``{"ok", "error", "data"}``.
    """
    with ThreadPoolExecutor(max_workers=1) as pool:
        # The worker thread runs in a copy of this context, so it sees the
        # request's FX scope (one rate per currency for the whole response).
        ai_future = pool.submit(
            contextvars.copy_context().run,
            _in_own_connection,
            db,
            "action_items",
            lambda: action_items_report(db, status="open", grouped=True),
        )
        with _shared_connection(db):
            parts = {
                "holdings": run_part("holdings", lambda: holdings_part(db)),
                "portfolio_values": run_part(
                    "portfolio_values", lambda: portfolio_values_part(db)
                ),
                "networth": run_part(
                    "networth",
                    lambda: networth_router.get_networth(db=db, api_key_info={}),
                ),
                "cashflow": run_part(
                    "cashflow",
                    lambda: networth_router.get_cashflow(db=db, api_key_info={}),
                ),
                "price_targets": run_part("price_targets", lambda: _price_targets(db)),
                "freshness": run_part(
                    "freshness", lambda: compute_data_freshness(db, 4)
                ),
                "next_euro": run_part(
                    "next_euro", lambda: allocator.next_euro(db, amount_eur=None)
                ),
            }
        parts["action_items"] = ai_future.result()
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "kpis": compose_kpis(
            parts["holdings"], parts["portfolio_values"], parts["networth"]
        ),
        "bridge": bridge_parts(parts["networth"]),
        "parts": parts,
    }


def _price_targets(db: Database) -> dict:
    """Price targets crossed, as GET /research/alerts/check returns them.

    Read-only: no push notification (the price-alert cron sends those).
    """
    alerts = compute_price_target_alerts(db, record=False)
    return {"alerts": alerts, "total": len(alerts)}


@router.get("/summary")
@fx_scoped
@reuses_connection
def get_dashboard_summary(
    db: Database = Depends(get_database), api_key_info: dict = Depends(_auth)
) -> dict:
    """The Dashboard's first screen in one response (see ``build_summary``).

    Plain ``def``: the parts read prices and FX rates that may block.
    """
    return build_summary(db)
