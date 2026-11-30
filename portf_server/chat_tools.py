"""
Portfolio tool catalog for AI chat tool-calling.

Each tool function takes a Database instance plus keyword arguments and
returns a compact JSON string. execute_tool() is the single dispatcher
used by EnhancedChatEngine.
"""

import json
import logging
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from portf_manager.database import Database
from portf_manager.services.performance import DEFAULT_BENCHMARK
from portf_manager.llm_client import ToolDefinition

logger = logging.getLogger(__name__)

# ── helpers ────────────────────────────────────────────────────────────────


def _j(obj) -> str:
    return json.dumps(obj, default=str)


def _fx(currency: str) -> float:
    """EUR rate for *currency*.

    ``market.get_fx_eur`` already falls back to the last cached or a static
    rate, so an exception here is a real fault: let it reach ``execute_tool``
    (which reports "Error: ...") rather than count USD as EUR at 1.0.
    """
    from portf_server.routers.portfolios import _get_fx_rate

    return _get_fx_rate(currency)


# ── tool registry ──────────────────────────────────────────────────────────

_REGISTRY: dict[str, callable] = {}


def _tool(name: str):
    def decorator(fn):
        _REGISTRY[name] = fn
        return fn

    return decorator


def execute_tool(name: str, args: dict, db: Database) -> str:
    """Dispatch a tool call and return a compact JSON result string.

    Always returns a string — never raises. Exceptions become "Error: …".
    """
    handler = _REGISTRY.get(name)
    if handler is None:
        return f"Error: unknown tool '{name}'"
    try:
        return handler(db, **{k: v for k, v in args.items() if v is not None})
    except Exception as e:
        logger.warning("Tool %s failed: %s", name, e)
        return f"Error: {e}"


# ── tool implementations ───────────────────────────────────────────────────


@_tool("get_holdings")
def _get_holdings(
    db: Database,
    portfolio_id: Optional[str] = None,
    symbol: Optional[str] = None,
    asset_type: Optional[str] = None,
) -> str:
    from portf_manager.positions import native_positions

    txns = db.get_all_transactions(
        portfolio_id=int(portfolio_id) if portfolio_id else None
    )
    pos_map, _ = native_positions(db, txns)
    results = []
    for aid, p in pos_map.items():
        if p["quantity"] <= 0:
            continue
        asset = db.get_asset(aid)
        if not asset:
            continue
        if symbol and asset["symbol"].upper() != symbol.upper():
            continue
        if asset_type and asset.get("asset_type", "") != asset_type:
            continue
        cur = asset.get("currency", "EUR")
        pd_ = db.get_latest_price(aid)
        price = float(pd_["price"]) if pd_ else 0.0
        fx = _fx(cur)
        value_eur = p["quantity"] * price * fx
        cost_eur = p["cost"] * fx
        gain_eur = value_eur - cost_eur
        gain_pct = (gain_eur / cost_eur * 100) if cost_eur else 0.0
        results.append(
            {
                "symbol": asset["symbol"],
                "name": asset.get("name"),
                "asset_type": asset.get("asset_type"),
                "quantity": round(p["quantity"], 6),
                "avg_cost": round(p["cost"] / p["quantity"], 4) if p["quantity"] else 0,
                "current_price": round(price, 4),
                "currency": cur,
                "value_eur": round(value_eur, 2),
                "cost_eur": round(cost_eur, 2),
                "gain_eur": round(gain_eur, 2),
                "gain_pct": round(gain_pct, 2),
            }
        )
    results.sort(key=lambda x: x["value_eur"], reverse=True)
    return _j({"holdings": results, "count": len(results)})


@_tool("get_kpis")
def _get_kpis(db: Database, portfolio_id: Optional[str] = None) -> str:
    from portf_manager.positions import compute_positions, native_positions

    txns = db.get_all_transactions(
        portfolio_id=int(portfolio_id) if portfolio_id else None
    )
    # Cost in each asset's currency; realised stays in the trades' own amounts.
    pos_map, _ = native_positions(db, txns)
    _, realised = compute_positions(txns)
    total_value = total_cost = 0.0
    for aid, p in pos_map.items():
        if p["quantity"] <= 0:
            continue
        asset = db.get_asset(aid)
        if not asset:
            continue
        cur = asset.get("currency", "EUR")
        pd_ = db.get_latest_price(aid)
        price = float(pd_["price"]) if pd_ else 0.0
        fx = _fx(cur)
        total_value += p["quantity"] * price * fx
        total_cost += p["cost"] * fx

    net_deposits = 0.0
    for b in db.get_all_bookings(
        portfolio_id=int(portfolio_id) if portfolio_id else None
    ):
        amt = float(b.get("amount") or 0) * _fx(b.get("currency", "EUR"))
        net_deposits += amt if b.get("action") == "Deposit" else -amt

    unrealised = total_value - total_cost
    return _j(
        {
            "total_value_eur": round(total_value, 2),
            "invested_eur": round(total_cost, 2),
            "unrealised_gain_eur": round(unrealised, 2),
            "unrealised_gain_pct": (
                round(unrealised / total_cost * 100, 2) if total_cost else 0
            ),
            "realised_gain_eur": round(realised, 2),
            "net_deposits_eur": round(net_deposits, 2),
        }
    )


@_tool("get_performance")
def _get_performance(
    db: Database,
    portfolio_id: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> str:
    from portf_manager.services.performance import compute_performance
    from portf_server.routers.portfolios import _get_fx_rate_on

    # Over all portfolios, the ones marked "leave out of performance" are
    # left out, as on the Performance card; asking for one by id keeps it.
    excluded = [] if portfolio_id else db.get_performance_excluded_portfolios()
    perf = compute_performance(
        db,
        _fx,
        lambda cur, d: _get_fx_rate_on(db, cur, d),
        portfolio_id=int(portfolio_id) if portfolio_id else None,
        exclude_portfolio_ids={p["id"] for p in excluded} or None,
    )
    return _j(
        {
            "excluded_portfolios": [p["name"] for p in excluded],
            "total_value_eur": perf["current_value_eur"],
            "invested_eur": perf["invested_eur"],
            "total_gain_eur": perf["total_gain_eur"],
            "total_return_pct": perf["total_return_pct"],
            "money_weighted_irr_pct": perf["money_weighted_irr_pct"],
            "money_weighted_irr_reason": perf["money_weighted_irr_reason"],
            "realised_gain_eur": perf["realised_pnl_eur"],
            "income_eur": perf["income_eur"],
            "inception_date": perf["inception_date"],
        }
    )


@_tool("get_risk")
def _get_risk(db: Database, portfolio_id: Optional[str] = None) -> str:
    from portf_server.routers.analytics import get_risk as _risk_fn

    try:
        # Called directly, so every Query-defaulted parameter must be passed.
        result = {
            w: _risk_fn(benchmark=DEFAULT_BENCHMARK, window=w, db=db, api_key_info={})
            for w in ("1y", "all")
        }
        return _j(result)
    except Exception as e:
        return _j({"error": str(e)})


@_tool("get_diversification")
def _get_diversification(db: Database, portfolio_id: Optional[str] = None) -> str:
    from portf_server.routers.analytics import get_diversification as _div_fn

    try:
        result = _div_fn(db=db, api_key_info={})
        return _j(result)
    except Exception as e:
        return _j({"error": str(e)})


@_tool("get_health")
def _get_health(db: Database, portfolio_id: Optional[str] = None) -> str:
    cache_key = f"portf:advisor:{portfolio_id}" if portfolio_id else "portf:advisor:all"
    cached = db.cache_get(cache_key)
    if cached:
        return _j(cached)
    return _j(
        {
            "error": "No health analysis cached yet. Run from Portfolio Health page first."
        }
    )


@_tool("get_brokers")
def _get_brokers(db: Database) -> str:
    portfolios = db.get_all_portfolios()
    brokers = []
    for p in portfolios:
        brokers.append(
            {
                "id": str(p["id"]),
                "name": p.get("name"),
                "website": p.get("website"),
                "description": p.get("description"),
                "first_transaction_date": str(
                    p.get("first_transaction_date", "") or ""
                )[:10],
                "last_transaction_date": str(p.get("last_transaction_date", "") or "")[
                    :10
                ],
            }
        )
    return _j({"brokers": brokers, "count": len(brokers)})


@_tool("get_quote")
def _get_quote(db: Database, symbol: str) -> str:
    from portf_manager.market import get_quote as _mkt_quote

    try:
        q = _mkt_quote(db, symbol)
        return _j(q)
    except Exception as e:
        return _j({"symbol": symbol, "error": str(e)})


@_tool("get_market_data")
def _get_market_data(db: Database, symbol: str, include_news: bool = True) -> str:
    """The Yahoo Finance picture of one instrument, from the cached service."""
    from portf_manager.market import get_fund_composition, get_market_profile
    from portf_manager.services.price_updater import yahoo_symbol_for
    from portf_manager.services.research import fetch_recent_news

    asked = (symbol or "").strip()
    if not asked:
        return "Error: symbol is required"
    # A held asset may be stored under its ISIN, and a held coin's bare symbol
    # is another security on Yahoo: resolve it the way the price updater does.
    asset = db.get_asset_by_symbol(asked)
    yahoo_symbol = yahoo_symbol_for(asset, asked).strip().upper()
    result = get_market_profile(db, yahoo_symbol)
    result["requested_symbol"] = asked
    # The cache stores an epoch; the model gets a readable time and an age.
    fetched = result.get("fetched_at")
    if isinstance(fetched, (int, float)):
        when = datetime.fromtimestamp(fetched, tz=timezone.utc)
        result["fetched_at"] = when.strftime("%Y-%m-%d %H:%M UTC")
        age = (datetime.now(timezone.utc) - when).total_seconds()
        result["age_hours"] = round(max(age, 0) / 3600, 1)
    if asset:
        result["held_asset"] = {
            "symbol": asset.get("symbol"),
            "name": asset.get("name"),
            "asset_type": asset.get("asset_type"),
        }
    if result.get("error"):
        return _j(result)
    if result.get("quote_type") in ("ETF", "MUTUALFUND"):
        comp = get_fund_composition(db, yahoo_symbol)
        if comp.get("sectors") or comp.get("asset_class"):
            result["composition"] = {
                "sectors": comp.get("sectors", {}),
                "asset_class": comp.get("asset_class", {}),
            }
    if include_news:
        result["news"] = fetch_recent_news(yahoo_symbol, db=db)
        if not result["news"]:
            # The news fetcher logs a failure and returns []; say so here.
            result["news_note"] = (
                "Yahoo returned no headlines (none, or the feed failed)."
            )
    return _j(result)


@_tool("get_price")
def _get_price(
    db: Database,
    symbol: str,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> str:
    asset = db.get_asset_by_symbol(symbol)
    if not asset:
        return f"Error: symbol '{symbol}' not found in database"
    history = db.get_price_history(
        asset["id"],
        start_date=start_date,
        end_date=end_date,
    )
    prices = [
        {"date": str(p.get("price_date", ""))[:10], "price": float(p.get("price", 0))}
        for p in (history or [])
    ]
    return _j({"symbol": symbol, "prices": prices, "count": len(prices)})


@_tool("get_research")
def _get_research(db: Database, symbol: str) -> str:
    notes = db.get_research_notes(symbol)
    if not notes:
        return _j(
            {"symbol": symbol, "note": None, "message": "No research notes saved."}
        )
    latest = notes[0]
    return _j(
        {
            "symbol": symbol,
            "rating": latest.get("recommendation"),
            "fair_value": latest.get("fair_value"),
            "confidence": latest.get("confidence"),
            "summary": latest.get("analysis_summary"),
            "created_at": str(latest.get("created_at", ""))[:10],
        }
    )


@_tool("get_transactions")
def _get_transactions(
    db: Database,
    portfolio_id: Optional[str] = None,
    symbol: Optional[str] = None,
    tx_type: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    limit: Optional[int] = 20,
) -> str:
    txns = db.get_all_transactions(
        portfolio_id=int(portfolio_id) if portfolio_id else None,
        limit=int(limit) if limit else 20,
    )
    results = []
    for t in txns:
        tx_date = str(t.get("transaction_date", ""))[:10]
        if start_date and tx_date < start_date:
            continue
        if end_date and tx_date > end_date:
            continue
        if symbol and (t.get("symbol") or "").upper() != symbol.upper():
            continue
        if tx_type and (t.get("transaction_type") or "").lower() != tx_type.lower():
            continue
        results.append(
            {
                "date": tx_date,
                "type": t.get("transaction_type"),
                "symbol": t.get("symbol"),
                "quantity": t.get("quantity"),
                "price": t.get("price"),
                "currency": t.get("currency"),
                "portfolio": t.get("portfolio_name"),
            }
        )
    return _j({"transactions": results, "count": len(results)})


@_tool("get_allocation_targets")
def _get_allocation_targets(db: Database) -> str:
    # Same numbers as the Rebalance page: targets, current shares, buy/sell gaps.
    from portf_server.routers.rebalance import get_rebalance_analysis

    return _j(
        {
            "targets": db.get_allocation_targets(),
            "analysis": get_rebalance_analysis(db=db, api_key_info={}),
        }
    )


@_tool("get_deployable_cash")
def _get_deployable_cash(db: Database) -> str:
    from portf_manager.services import deployable as dep

    return _j(dep.deployable(db))


@_tool("get_next_euro")
def _get_next_euro(db: Database, amount: Optional[float] = None) -> str:
    from portf_manager.services import allocator

    return _j(
        allocator.next_euro(
            db, amount_eur=float(amount) if amount is not None else None
        )
    )


@_tool("get_goals")
def _get_goals(db: Database) -> str:
    # Same rows as the Goals page: projection, status and pace since set.
    from portf_manager.services.goals import goals_summary, list_goals_with_progress

    goals = list_goals_with_progress(db)
    fields = (
        "id",
        "name",
        "notes",
        "target_amount_eur",
        "target_date",
        "monthly_contribution_eur",
        "expected_return_pct",
        "current_networth_eur",
        "progress_pct",
        "months_left",
        "projected_value_eur",
        "shortfall_eur",
        "required_monthly_eur",
        "status",
        "start_date",
        "start_networth_eur",
        "months_elapsed",
        "gained_since_start_eur",
        "gap_closed_pct",
        "actual_monthly_eur",
        "pace",
    )
    return _j(
        {
            "summary": goals_summary(goals),
            "goals": [{k: g.get(k) for k in fields} for g in goals],
            "notes": (
                "status: achieved | on_track | off_track | overdue. "
                "projected_value_eur assumes the planned monthly contribution "
                "and expected return from today's net worth. "
                "actual_monthly_eur is the net-worth change per month since the "
                "goal was set (null when no baseline or under a month old); "
                "pace compares it with required_monthly_eur."
            ),
        }
    )


@_tool("get_household_finances")
def _get_household_finances(db: Database) -> str:
    # The monthly money picture a goal has to fit into: entered cash flow,
    # measured income and spending from bank statements, this month's budget,
    # loans and the planned goal contributions. Each block degrades on its own.
    from datetime import date

    from portf_manager.services import loans as loan_service
    from portf_manager.services.goals import goals_summary, list_goals_with_progress
    from portf_manager.services.progress import savings_and_buffer

    today = date.today()
    out: dict = {"as_of": today.isoformat()}

    try:
        from portf_server.routers.networth import get_cashflow

        cf = get_cashflow(db=db, api_key_info={})
        out["entered_monthly_cashflow"] = {
            "income_eur": cf["income_eur"],
            "expenses_eur": cf["expenses_eur"],
            "net_monthly_eur": cf["net_monthly_eur"],
            "by_category_eur": cf["by_category"],
            "entries": len(cf["items"]),
        }
    except Exception as e:
        out["entered_monthly_cashflow"] = {"error": str(e)}

    try:
        from portf_server.routers.analytics import _cash_eur

        start = date(today.year - 1, today.month, 1).isoformat()
        rows = [
            {
                "date": r["date"],
                "amount_eur": float(r["amount"]) * _fx(r.get("currency") or "EUR"),
                "category": r.get("category"),
            }
            for r in db.list_spending_transactions(start_date=start, is_transfer=False)
        ]
        saved = savings_and_buffer(rows, _cash_eur(db), today)
        n = len(saved["months_used"])
        saved["avg_monthly_income_eur"] = (
            round(saved["income_eur"] / n, 2) if n else None
        )
        saved["avg_monthly_net_eur"] = (
            round((saved["income_eur"] - saved["spent_eur"]) / n, 2) if n else None
        )
        out["measured_from_bank_statements"] = saved
    except Exception as e:
        out["measured_from_bank_statements"] = {"error": str(e)}

    try:
        from portf_server.routers.budgets import get_budget_summary

        budget = get_budget_summary(db=db, api_key_info={})
        if budget is None:
            out["budget_this_month"] = None
        else:
            b = budget.model_dump() if hasattr(budget, "model_dump") else dict(budget)
            out["budget_this_month"] = _budget_digest(b)
    except Exception as e:
        out["budget_this_month"] = {"error": str(e)}

    try:
        loans = []
        for loan in db.get_loans():
            loans.append(
                {
                    "name": loan.get("name"),
                    "balance_eur": round(loan_service.balance_on(loan, today), 2),
                    "monthly_payment_eur": loan_service.payment_of(loan),
                    "annual_rate_pct": loan.get("annual_rate_pct"),
                    "ends": loan_service.end_date(loan).isoformat(),
                }
            )
        out["loans"] = loans
        out["loan_payments_monthly_eur"] = round(
            sum(ln["monthly_payment_eur"] for ln in loans), 2
        )
    except Exception as e:
        out["loans"] = {"error": str(e)}

    try:
        summary = goals_summary(list_goals_with_progress(db, today))
        out["goals_planned_monthly_eur"] = summary["planned_monthly_eur"]
        out["open_goals"] = summary["total"] - summary["achieved"]
    except Exception as e:
        out["goals_planned_monthly_eur"] = {"error": str(e)}

    out["notes"] = (
        "entered_monthly_cashflow is what the user typed on the Net Worth page "
        "(rough, may be stale); measured_from_bank_statements is what the "
        "imported statements show over complete months (transfers excluded, "
        "loan payments and investments count as spending there). A goal is "
        "realistic when its contribution fits the measured net after the loan "
        "payments and the other goals; get_deployable_cash gives the cash "
        "available today."
    )
    return _j(out)


def _budget_digest(b: dict) -> dict:
    """The budget variance trimmed for chat.

    ``planned_total`` is the plan for the window; ``available_total`` is what
    the section could spend (the plan plus anything carried in), which is what
    ``variance_eur`` is measured against. On a yearly line ``planned_total`` is
    only the set-aside, so the yearly fund and the pace come alongside.
    """
    sections = []
    funds = []
    at_risk = []
    for sec in b.get("sections") or []:
        pace = sec.get("pace")
        sections.append(
            {
                **{
                    k: sec.get(k)
                    for k in (
                        "key",
                        "label",
                        "planned_total",
                        "available_total",
                        "actual_total",
                        "variance_eur",
                    )
                },
                "pace": pace,
            }
        )
        for ln in sec.get("lines") or []:
            if ln.get("fund"):
                funds.append(
                    {
                        "label": ln.get("label"),
                        "yearly_amount_eur": ln["fund"].get("yearly_amount_eur"),
                        "set_aside_per_month_eur": ln.get("set_aside_eur"),
                        "fund": ln["fund"],
                        "available_total": ln.get("available_total"),
                        "actual_total": ln.get("actual_total"),
                    }
                )
            lp = ln.get("pace")
            if lp and lp.get("status") in ("at_risk", "over"):
                at_risk.append(
                    {
                        "label": ln.get("label"),
                        "status": lp["status"],
                        "limit_eur": lp.get("limit_eur"),
                        "actual_to_date_eur": lp.get("actual_to_date_eur"),
                        "projected_month_end_eur": lp.get("projected_month_end_eur"),
                    }
                )
    return {
        "budget_name": b.get("budget_name"),
        "months": b.get("months"),
        "as_of": b.get("as_of"),
        "data_through": b.get("data_through"),
        "sections": sections,
        "yearly_funds": funds,
        "lines_at_risk_or_over": at_risk,
        "net": b.get("net"),
        "warnings": b.get("warnings"),
        "notes": (
            "Variance is against available_total (plan plus anything carried "
            "in from earlier months), not planned_total. A yearly line sets "
            "aside a twelfth a month: its planned_total is only that "
            "set-aside; the limit is a rolling 12 months and the fund shows "
            "what was spent in the last 12 months and what is left of the "
            "yearly amount. pace is a projection of the month in progress up "
            "to data_through (the date the least up-to-date account reaches), "
            "an estimate; it is absent for a month with nothing imported, and "
            "status too_early (projected_month_end_eur null) means there is "
            "no baseline yet and little of the month has passed: do not "
            "invent a projection for it."
        ),
    }


@_tool("get_spending_summary")
def _get_spending_summary(db: Database, days: int = 30) -> str:
    # Same figures as the Spending page cards: EUR, transfers apart.
    from portf_server.routers.spending import get_spending_summary

    days = max(1, min(int(days), 730))
    res = get_spending_summary(days=days, db=db, api_key_info={})
    out = res.model_dump()
    out["days"] = days
    # Largest categories first so a truncated read still has the useful part.
    out["by_category_eur"] = dict(
        sorted(out["by_category_eur"].items(), key=lambda kv: -kv[1])
    )
    return _j(out)


@_tool("get_spending_trend")
def _get_spending_trend(db: Database, months: int = 12) -> str:
    from portf_server.routers.spending import get_spending_trend

    months = max(1, min(int(months), 36))
    rows = get_spending_trend(months=months, db=db, api_key_info={})
    return _j({"months": [r.model_dump() for r in rows]})


@_tool("get_spending_breakdown")
def _get_spending_breakdown(db: Database, parent: str = "Spend", days: int = 30) -> str:
    from fastapi import HTTPException

    from portf_server.routers.spending import get_spending_category_breakdown

    days = max(1, min(int(days), 730))
    try:
        res = get_spending_category_breakdown(
            parent=parent, days=days, db=db, api_key_info={}
        )
    except HTTPException as e:
        return f"Error: {e.detail}"
    out = res.model_dump()
    out["days"] = days
    return _j(out)


@_tool("get_recurring_spending")
def _get_recurring_spending(db: Database, include_ended: bool = False) -> str:
    from portf_server.routers.spending import list_recurring

    res = list_recurring(
        portfolio_id=None,
        include_ended=include_ended is True or str(include_ended).lower() == "true",
        db=db,
        api_key_info={},
    )
    out = res.model_dump()
    # Cap the list: a long tail of tiny charges adds tokens, not insight.
    out["items"] = sorted(out["items"], key=lambda i: -i["annual_amount_eur"])[:40]
    # Totals: annual_total_eur counts active, missed and paid-elsewhere series;
    # cancelled_annual_eur is what the cancellations save.
    return _j(out)


@_tool("search_spending_transactions")
def _search_spending_transactions(
    db: Database,
    query: Optional[str] = None,
    category: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    amount_sign: Optional[str] = None,
    min_abs_amount: Optional[float] = None,
    limit: int = 25,
) -> str:
    # Raw bank rows hold sensitive text (tax ids, names): cap the count and
    # return only the fields needed to answer a merchant-level question.
    limit = max(1, min(int(limit), 50))
    if amount_sign not in (None, "negative", "positive"):
        return "Error: amount_sign must be 'negative' or 'positive'"
    rows = db.list_spending_transactions(
        category=category,
        start_date=start_date,
        end_date=end_date,
        is_transfer=False,
        amount_sign=amount_sign,
        min_abs_amount=(float(min_abs_amount) if min_abs_amount is not None else None),
        q=query,
        limit=limit,
    )
    # Totals over every matching row, so a sum is exact beyond the listed rows.
    every = db.list_spending_transactions(
        category=category,
        start_date=start_date,
        end_date=end_date,
        is_transfer=False,
        amount_sign=amount_sign,
        min_abs_amount=(float(min_abs_amount) if min_abs_amount is not None else None),
        q=query,
    )
    total = sum(float(r["amount"]) * _fx(r.get("currency") or "EUR") for r in every)
    return _j(
        {
            "count": len(rows),
            "limit": limit,
            "total_matching": len(every),
            "total_matching_amount_eur": round(total, 2),
            "transactions": [
                {
                    "date": r["date"],
                    "description": (r.get("description") or "")[:80],
                    "merchant": r.get("merchant"),
                    "category": r.get("category"),
                    "amount_eur": round(
                        float(r["amount"]) * _fx(r.get("currency") or "EUR"), 2
                    ),
                }
                for r in rows
            ],
        }
    )


@_tool("get_tax_estimate")
def _get_tax_estimate(db: Database, year: Optional[int] = None) -> str:
    from portf_manager.tax_calculator import TaxCalculator
    from portf_manager.services.analytics_service import dividend_income
    from portf_manager.services.fx_convert import amount_eur, fx_on_for

    yr = int(year) if year else date.today().year
    start = date(yr, 1, 1)
    end = date(yr, 12, 31)

    calc = TaxCalculator(db)
    realised_gain = 0.0
    try:
        report = calc.calculate_tax_report(user_id=1, start_date=start, end_date=end)
        for txns in report.values():
            realised_gain += sum(float(getattr(t, "gain_loss", 0) or 0) for t in txns)
    except Exception:
        pass

    all_txns = db.get_all_transactions()
    fx_on = fx_on_for(db, _fx)
    div = dividend_income(all_txns, fx_on)
    div_this_year = div["by_year"].get(str(yr), 0.0)

    interest_this_year = 0.0
    for tx in all_txns:
        if (tx.get("transaction_type") or "").lower() != "interest":
            continue
        tx_date = str(tx.get("transaction_date", ""))[:4]
        if tx_date != str(yr):
            continue
        interest_this_year += amount_eur(tx, fx_on)

    return _j(
        {
            "year": yr,
            "realised_gain_eur": round(realised_gain, 2),
            "dividend_income_eur": round(div_this_year, 2),
            "interest_income_eur": round(interest_this_year, 2),
            "total_savings_base_eur": round(
                realised_gain + div_this_year + interest_this_year, 2
            ),
        }
    )


@_tool("get_wealth_scenarios")
def _get_wealth_scenarios(db: Database) -> str:
    # The saved Wealth Simulator scenarios: inputs, expected net worth at the
    # milestones and whether the real net worth tracks the plan since the
    # day it was saved. Same service the page and the dashboard use.
    from portf_manager.services import wealth_scenarios as ws

    views = ws.list_views(db)
    return _j(
        {
            "count": len(views),
            "notes": [
                "Returns are the user's assumed long-run REAL returns (after inflation).",
                "net worth in a scenario = cash + stocks + bonds - mortgage; "
                "tracking compares the CHANGE since baseline_date in the "
                "balance-sheet net worth with the change the scenario expected, "
                "so a status of on_track means the change lies inside the "
                "scenario's confidence band.",
                "The primary scenario is the one shown on the dashboard and the "
                "one the Action Items watch.",
            ],
            "scenarios": [
                {
                    "id": v["id"],
                    "name": v["name"],
                    "description": v["description"],
                    "is_primary": v["is_primary"],
                    "params": v["params"],
                    "baseline_date": v["baseline_date"],
                    "summary": v["summary"],
                    "tracking": v["tracking"],
                }
                for v in views
            ],
        }
    )


@_tool("asset_details")
def _asset_details(db: Database, symbol: str) -> str:
    asset = db.get_asset_by_symbol(symbol)
    if not asset:
        return f"Error: symbol '{symbol}' not found"
    return _j(
        {
            "symbol": asset["symbol"],
            "name": asset.get("name"),
            "asset_type": asset.get("asset_type"),
            "isin": asset.get("isin"),
            "ticker": asset.get("ticker"),
            "currency": asset.get("currency"),
            "exchange": asset.get("exchange"),
            "auto_price": asset.get("auto_price"),
        }
    )


@_tool("asset_news")
def _asset_news(db: Database, symbol: str) -> str:
    import yfinance as yf

    ticker_sym = symbol
    asset = db.get_asset_by_symbol(symbol)
    if asset and asset.get("ticker"):
        ticker_sym = asset["ticker"]

    try:
        ticker = yf.Ticker(ticker_sym)
        news = ticker.news or []
        items = [
            {
                "title": n.get("title"),
                "publisher": n.get("publisher"),
                "published": n.get("providerPublishTime"),
                "url": n.get("link"),
            }
            for n in news[:10]
        ]
        return _j({"symbol": symbol, "news": items, "count": len(items)})
    except Exception as e:
        return _j({"symbol": symbol, "error": str(e), "news": []})


@_tool("financial_news")
def _financial_news(db: Database, query: str) -> str:
    import yfinance as yf

    try:
        results = yf.Search(query, news_count=10).news or []
        items = [
            {
                "title": n.get("title"),
                "publisher": n.get("publisher"),
                "published": n.get("providerPublishTime"),
                "url": n.get("link"),
            }
            for n in results[:10]
        ]
        return _j({"query": query, "news": items, "count": len(items)})
    except Exception as e:
        return _j({"query": query, "error": str(e), "news": []})


def _action_item_row(i: dict) -> dict:
    """One action item (or a group's child) as the assistant sees it."""
    return {
        "id": i["id"],
        "severity": i["severity"],
        "category": i["category"],
        "status": i["status"],
        "title": i["title"],
        "detail": i.get("detail"),
        "page": i.get("link_page"),
        "note": (i.get("ack") or {}).get("note"),
        "snoozed_until": (i.get("ack") or {}).get("until"),
    }


@_tool("get_action_items")
def _get_action_items(
    db: Database,
    include_resolved: bool = False,
    family: Optional[str] = None,
) -> str:
    """Open action items, families of 3+ folded into one group each."""
    from portf_manager.services import action_item_groups
    from portf_manager.services.action_items import action_items_report

    report = action_items_report(
        db, status="all" if include_resolved else "open", grouped=True
    )
    if family:
        group = next((i for i in report["items"] if i["id"] == f"group:{family}"), None)
        if group is not None:
            children = group["children"]
        else:
            # A family below the grouping size is listed as single items.
            children = [
                i
                for i in report["items"]
                if i.get("kind") != "group"
                and action_item_groups.family_of(i) == family
            ]
        if not children:
            return _j({"family": family, "count": 0, "items": []})
        return _j(
            {
                "family": family,
                "count": len(children),
                "items": [_action_item_row(c) for c in children],
            }
        )
    items = []
    for i in report["items"]:
        if i.get("kind") == "group":
            items.append(
                {
                    "id": i["id"],
                    "kind": "group",
                    "family": i["family"],
                    "count": i["count"],
                    "severity": i["severity"],
                    "category": i["category"],
                    "title": i["title"],
                    "summary": i.get("detail"),
                    "page": i.get("link_page"),
                }
            )
        else:
            items.append(_action_item_row(i))
    return _j(
        {
            "items": items,
            "count": len(items),
            "summary": report["summary"],
            "how_to_follow_up": (
                "A group stands for several similar items; call get_action_items "
                "with its family to list them. set_action_item_status marks a "
                "single item checked or snoozed once the user has looked at "
                "it; ids are stable per finding."
            ),
        }
    )


@_tool("get_networth_history")
def _get_networth_history(
    db: Database,
    period: str = "3m",
    start: Optional[str] = None,
    end: Optional[str] = None,
) -> str:
    """Stored net-worth snapshots plus the what-changed split."""
    import re
    from datetime import date, timedelta

    from portf_manager.services import networth_history

    def _day(value: Optional[str]) -> Optional[date]:
        return date.fromisoformat(value) if value else None

    try:
        start_d, end_d = _day(start), _day(end)
    except ValueError:
        return "Error: start and end must be YYYY-MM-DD"
    if start_d and end_d and start_d >= end_d:
        return "Error: start must be before end"
    today = date.today()
    months = 240
    if not (start_d or end_d):
        p = (period or "3m").strip().lower()
        if p == "all":
            start_d = None
        else:
            m = re.fullmatch(r"(\d{1,3})([my])", p)
            if not m:
                return "Error: period must be like 1m, 3m, 12m, 1y or all"
            months = int(m.group(1)) * (12 if m.group(2) == "y" else 1)
            start_d = today - timedelta(days=round(months * 30.44))
    history = networth_history.get_history(db, min(max(months, 1), 240), today)
    snaps = history["snapshots"]
    if (
        start_d
        and not end_d
        and snaps
        and snaps[0]["snapshot_date"] > start_d.isoformat()
    ):
        # Asking for more than the history holds: compare from its first day.
        start_d = None
    change = networth_history.compute_change(db, start_d, end_d)
    return _j(
        {
            "first_snapshot": history["first_date"],
            "last_snapshot": history["last_date"],
            "snapshots_in_window": history["count"],
            "latest": snaps[-1] if snaps else None,
            "change": change,
            "note": (
                "History starts on the first snapshot date; it is not "
                "backfilled. All figures are estimates. A part that is null is "
                "not available (see warnings)."
            ),
            "warnings": list(
                dict.fromkeys(history["warnings"] + change.get("warnings", []))
            ),
        }
    )


@_tool("get_month_close")
def _get_month_close(db: Database, month: Optional[str] = None) -> str:
    """The close state of a month: checklist, figures, closed mark."""
    import re
    from datetime import date

    from portf_manager.services import month_close

    if month and not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month):
        return "Error: month must be YYYY-MM"
    try:
        res = month_close.build_month_close(db, _fx, date.today(), month)
    except month_close.MonthCloseError as e:
        return f"Error: {e.message}"
    return _j(res)


@_tool("set_action_item_status")
def _set_action_item_status(
    db: Database,
    id: str,
    status: str,
    note: Optional[str] = None,
    days: Optional[int] = None,
) -> str:
    """Mark an action item or Data Quality finding checked/snoozed, or reopen it."""
    from portf_manager.services.action_item_acks import set_ack

    try:
        ack = set_ack(db, id, status, note=note, days=days)
    except ValueError as e:
        return _j({"id": id, "error": str(e)})
    return _j({"id": id, "status": status, "ack": ack})


@_tool("get_return_attribution")
def _get_return_attribution(
    db: Database,
    period: str = "ytd",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    portfolio_id: Optional[str] = None,
) -> str:
    """What drove the return: flow-adjusted gain per asset, type and broker."""
    from portf_manager.services.analytics_service import period_start_date
    from portf_manager.services.attribution import compute_attribution
    from portf_server.routers.portfolios import _get_fx_rate_on

    end = date.fromisoformat(end_date) if end_date else date.today()
    if start_date:
        start = date.fromisoformat(start_date)
    elif (period or "").lower() == "all":
        txns = db.get_all_transactions(
            portfolio_id=int(portfolio_id) if portfolio_id else None
        )
        first = min((str(t["transaction_date"])[:10] for t in txns), default=None)
        if first is None:
            return _j({"error": "no transactions yet"})
        start = date.fromisoformat(first) - timedelta(days=1)
    else:
        start = period_start_date(period, end)
        if start is None:
            return _j({"error": f"unknown period {period!r}; use 1m, ytd, 1y or all"})
    out = compute_attribution(
        db,
        start,
        end,
        _fx,
        lambda cur, d: _get_fx_rate_on(db, cur, d),
        portfolio_id=int(portfolio_id) if portfolio_id else None,
    )
    slim = lambda rows: [  # noqa: E731
        {
            k: r.get(k)
            for k in (
                "symbol",
                "name",
                "asset_type",
                "portfolio",
                "gain_eur",
                "contribution_pct",
                "weight_start_pct",
                "income_eur",
                "priced",
            )
            if k in r
        }
        for r in rows
    ]
    return _j(
        {
            "period": out["period"],
            "totals": out["totals"],
            "top_contributors": slim(out["top_contributors"]),
            "top_detractors": slim(out["top_detractors"]),
            "by_type": slim(out["by_type"]),
            "by_portfolio": slim(out["by_portfolio"]),
            "unpriced": out["unpriced"],
            "method": (
                "gain = end value - start value - buys + sells + income, in EUR; "
                "return_pct is a simple Dietz over the start value plus half "
                "the net money invested"
            ),
        }
    )


@_tool("get_research_scorecard")
def _get_research_scorecard(db: Database, symbol: Optional[str] = None) -> str:
    """How good past research targets were: hit rates and errors per report."""
    from portf_manager.services.research_scorecard import compute_scorecard

    out = compute_scorecard(db, symbol=symbol.upper() if symbol else None)
    keep = (
        "symbol",
        "date",
        "source",
        "recommendation",
        "confidence",
        "fair_value",
        "price_at_report",
        "implied_return_pct",
        "at_horizon",
        "at_next",
        "now",
    )
    return _j(
        {
            "as_of": out["as_of"],
            "totals": out["totals"],
            "by_recommendation": out["by_recommendation"],
            "by_confidence": out["by_confidence"],
            "by_source": out["by_source"],
            "best": [{k: e.get(k) for k in keep} for e in out["best"]],
            "worst": [{k: e.get(k) for k in keep} for e in out["worst"]],
            "recent": [{k: e.get(k) for k in keep} for e in out["entries"][:10]],
            "total": out["total"],
            "pending": out["pending"],
            "method": out["method"],
        }
    )


@_tool("get_decisions")
def _get_decisions(
    db: Database, status: str = "open", symbol: Optional[str] = None
) -> str:
    """Journal of past decisions with the price move since each one."""
    from portf_server.routers.decisions import list_decisions_enriched

    if status not in ("open", "reviewed", "all"):
        return _j({"error": "status must be open, reviewed or all"})
    rows = list_decisions_enriched(db, status=status, symbol=symbol)
    return _j(
        {
            "decisions": [
                {
                    k: r.get(k)
                    for k in (
                        "id",
                        "decided_on",
                        "symbol",
                        "action",
                        "title",
                        "rationale",
                        "expectation",
                        "review_on",
                        "status",
                        "price_at_decision",
                        "price_now",
                        "price_change_pct",
                        "outcome",
                        "outcome_rating",
                    )
                }
                for r in rows
            ],
            "count": len(rows),
            "how_to_record": (
                "record_decision writes a new entry once the user has actually "
                "decided; never record a decision the user has not confirmed."
            ),
        }
    )


@_tool("record_decision")
def _record_decision(
    db: Database,
    title: str,
    action: str,
    symbol: Optional[str] = None,
    rationale: Optional[str] = None,
    expectation: Optional[str] = None,
    review_on: Optional[str] = None,
) -> str:
    """Write a decision the user confirmed into the journal (stores today's price)."""
    from portf_server.routers.decisions import DecisionCreate, create_decision_entry

    try:
        data = DecisionCreate(
            title=title,
            action=action,
            symbol=symbol,
            rationale=rationale,
            expectation=expectation,
            review_on=date.fromisoformat(review_on) if review_on else None,
            source="chat",
        )
        row = create_decision_entry(db, data)
    except (ValueError, TypeError) as e:
        return _j({"error": str(e)})
    return _j(
        {
            "recorded": True,
            "id": row["id"],
            "title": row["title"],
            "symbol": row.get("symbol"),
            "price_at_decision": row.get("price_at_decision"),
            "review_on": row.get("review_on"),
        }
    )


@_tool("get_year_end_tax")
def _get_year_end_tax(db: Database, year: Optional[int] = None) -> str:
    """Year-end tax planner: realised result, harvestable losses, carry-forward."""
    from portf_manager.services.year_end_tax import compute_year_end_tax

    out = compute_year_end_tax(db, int(year) if year else None)
    out["candidates"] = out["candidates"][:10]
    return _j(out)


@_tool("get_diagnostics")
def _get_diagnostics(db: Database) -> str:
    """Price-data health, last update runs, open data-quality counts, recent errors."""
    from portf_server.routers.analytics import (
        compute_data_freshness,
        dq_duplicates,
        dq_suspicious,
    )
    from portf_manager.services.action_item_acks import ack_is_active, list_acks

    out: dict = {}
    try:
        fresh = compute_data_freshness(db)
        out["price_data"] = {
            "last_refresh": fresh.get("last_refresh"),
            "refresh_age_hours": fresh.get("refresh_age_hours"),
            "prices_as_of": fresh.get("prices_as_of"),
            "priced_holdings": fresh.get("checked"),
            "stale_count": fresh.get("stale_count"),
            "stale": fresh.get("stale", [])[:15],
        }
        # Daily value history: days written before a later import/edit.
        out["snapshot_history"] = fresh.get("history")
    except Exception as e:
        out["price_data"] = {"error": str(e)}

    try:
        runs = db.get_price_update_runs(limit=5)
        out["price_update_runs"] = [
            {
                "finished_at": r.get("finished_at"),
                "source": r.get("source"),
                "duration_seconds": r.get("duration_seconds"),
                "updated": r.get("updated_count"),
                "skipped": r.get("skipped_count"),
                "errors": r.get("error_count"),
                "error_symbols": r.get("error_symbols") or [],
                "api_errors": (r.get("api_errors") or [])[:5],
            }
            for r in runs
        ]
    except Exception as e:
        out["price_update_runs"] = {"error": str(e)}

    try:
        acks = list_acks(db)
        dups = dq_duplicates(db=db, api_key_info={})["duplicates"]
        issues = dq_suspicious(db=db, api_key_info={})["issues"]
        open_dups = [d for d in dups if not ack_is_active(acks.get(f"dq:{d['key']}"))]
        open_issues = [
            i for i in issues if not ack_is_active(acks.get(f"dq:{i['key']}"))
        ]
        out["data_quality"] = {
            "duplicates_open": len(open_dups),
            "duplicates_checked": len(dups) - len(open_dups),
            "suspicious_open": len(open_issues),
            "suspicious_checked": len(issues) - len(open_issues),
            "open_duplicates": [
                {
                    "finding_id": f"dq:{d['key']}",
                    "label": d["label"],
                    "asset": d["tx_a"].get("asset"),
                    "portfolio": d["tx_a"].get("portfolio"),
                    "tx_a": {
                        k: d["tx_a"].get(k)
                        for k in ("id", "date", "type", "quantity", "price")
                    },
                    "tx_b": {
                        k: d["tx_b"].get(k)
                        for k in ("id", "date", "type", "quantity", "price")
                    },
                }
                for d in open_dups[:10]
            ],
            "open_suspicious": [
                {
                    "finding_id": f"dq:{i['key']}",
                    "severity": i.get("severity"),
                    "asset": i.get("asset"),
                    "date": i.get("date"),
                    "type": i.get("type"),
                    "description": i.get("description"),
                    "transaction_id": i.get("transaction_id"),
                }
                for i in open_issues[:10]
            ],
        }
    except Exception as e:
        out["data_quality"] = {"error": str(e)}

    try:
        if hasattr(db, "list_logs"):
            problems = db.list_logs(limit=200, min_level="WARNING")
            cutoff = (datetime.now(timezone.utc) - timedelta(hours=24)).isoformat()
            recent = [p for p in problems if str(p.get("created_at") or "") >= cutoff]
            out["log_problems"] = {
                "last_24h": len(recent),
                "latest": [
                    {
                        "at": p.get("created_at"),
                        "level": p.get("level"),
                        "source": p.get("source"),
                        "message": p.get("message"),
                    }
                    for p in problems[:5]
                ],
            }
    except Exception as e:
        out["log_problems"] = {"error": str(e)}

    return _j(out)


@_tool("get_app_help")
def _get_app_help(
    db: Database, query: Optional[str] = None, page: Optional[str] = None
) -> str:
    """The app's own guide, glossary and metric explanations (app_help.json)."""
    from portf_server.app_help import search_app_help

    return _j(search_app_help(query=query, page=page))


# ── public catalog ─────────────────────────────────────────────────────────

TOOLS: list[ToolDefinition] = [
    ToolDefinition(
        name="get_holdings",
        description="Return current open positions with quantity, value, cost basis, and unrealised gain.",
        parameters=[
            {
                "name": "portfolio_id",
                "type": "string",
                "description": "Filter to a specific broker/portfolio by its numeric ID.",
                "required": False,
            },
            {
                "name": "symbol",
                "type": "string",
                "description": "Filter to a single asset by ticker symbol (e.g. AAPL, BTC-EUR).",
                "required": False,
            },
            {
                "name": "asset_type",
                "type": "string",
                "description": "Filter by type: stock, etf, fund, crypto, commodity, bond, index.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_kpis",
        description="Return portfolio key performance indicators: total value, invested, unrealised/realised gain, net deposits.",
        parameters=[
            {
                "name": "portfolio_id",
                "type": "string",
                "description": "Filter to a specific broker/portfolio.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_performance",
        description="Return portfolio performance metrics: IRR, total return percentage, inception date.",
        parameters=[
            {
                "name": "portfolio_id",
                "type": "string",
                "description": "Filter to a specific broker/portfolio.",
                "required": False,
            },
            {
                "name": "start_date",
                "type": "string",
                "description": "Period start date (YYYY-MM-DD).",
                "required": False,
            },
            {
                "name": "end_date",
                "type": "string",
                "description": "Period end date (YYYY-MM-DD).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_risk",
        description="Return portfolio risk metrics: volatility, Sharpe ratio, Sortino ratio, max drawdown, beta.",
        parameters=[
            {
                "name": "portfolio_id",
                "type": "string",
                "description": "Filter to a specific broker/portfolio.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_diversification",
        description="Return portfolio diversification breakdown by asset type, sector, country, and currency, with Herfindahl concentration index.",
        parameters=[
            {
                "name": "portfolio_id",
                "type": "string",
                "description": "Filter to a specific broker/portfolio.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_health",
        description="Return the cached AI portfolio health analysis: scores and recommendations for diversification, risk, income, fees, and tax efficiency.",
        parameters=[
            {
                "name": "portfolio_id",
                "type": "string",
                "description": "Filter to a specific broker/portfolio.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_brokers",
        description="List all portfolios/brokers with their name, website, and activity dates.",
        parameters=[],
    ),
    ToolDefinition(
        name="get_quote",
        description="Get a live market quote for an asset: current price, previous close, and day change percentage.",
        parameters=[
            {
                "name": "symbol",
                "type": "string",
                "description": "Ticker symbol (e.g. AAPL, BTC-EUR, ^GSPC).",
                "required": True,
            },
        ],
    ),
    ToolDefinition(
        name="get_market_data",
        description=(
            "Everything Yahoo Finance shows for one instrument, held or not: "
            "company or fund profile, price and 52-week range, moving averages, "
            "valuation ratios, revenue, margins and debt, dividends, analyst "
            "rating and price targets, fund facts (assets, costs, returns, sector "
            "and asset-class split) and recent news headlines with links. Cached "
            "for 6 hours (news 30 minutes); check 'stale' and 'age_hours'. Use it "
            "for questions about a company, ETF or fund itself; use get_quote for "
            "just the price."
        ),
        parameters=[
            {
                "name": "symbol",
                "type": "string",
                "description": "Yahoo ticker (e.g. AAPL, VWCE.DE, BTC-EUR) or the symbol/ISIN of a held asset.",
                "required": True,
            },
            {
                "name": "include_news",
                "type": "boolean",
                "description": "Include recent news headlines (default true).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_price",
        description="Return historical stored prices for an asset from the database.",
        parameters=[
            {
                "name": "symbol",
                "type": "string",
                "description": "Ticker symbol.",
                "required": True,
            },
            {
                "name": "start_date",
                "type": "string",
                "description": "Start date (YYYY-MM-DD).",
                "required": False,
            },
            {
                "name": "end_date",
                "type": "string",
                "description": "End date (YYYY-MM-DD).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_research",
        description="Return the latest saved research note for an asset: rating (BUY/HOLD/SELL), fair value, confidence, and summary.",
        parameters=[
            {
                "name": "symbol",
                "type": "string",
                "description": "Ticker symbol.",
                "required": True,
            },
        ],
    ),
    ToolDefinition(
        name="get_transactions",
        description="Return a filtered list of transactions.",
        parameters=[
            {
                "name": "portfolio_id",
                "type": "string",
                "description": "Filter by broker/portfolio ID.",
                "required": False,
            },
            {
                "name": "symbol",
                "type": "string",
                "description": "Filter by asset ticker.",
                "required": False,
            },
            {
                "name": "tx_type",
                "type": "string",
                "description": "Filter by type: buy, sell, dividend, interest.",
                "required": False,
            },
            {
                "name": "start_date",
                "type": "string",
                "description": "Earliest date (YYYY-MM-DD).",
                "required": False,
            },
            {
                "name": "end_date",
                "type": "string",
                "description": "Latest date (YYYY-MM-DD).",
                "required": False,
            },
            {
                "name": "limit",
                "type": "integer",
                "description": "Maximum results (default 20).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_allocation_targets",
        description="Return the user's target allocation per asset type, the current allocation, and the buy/sell amounts in EUR needed to reach the targets (the Rebalance page).",
        parameters=[],
    ),
    ToolDefinition(
        name="get_deployable_cash",
        description="Return the cash that can be invested now: bank cash minus the tax reserve (IVA/IRPF) and the living-expenses buffer, with the breakdown.",
        parameters=[],
    ),
    ToolDefinition(
        name="get_next_euro",
        description="Return where the next euros should be invested (allocator: target gaps, caps, candidates, with reasons). Defaults to the deployable cash.",
        parameters=[
            {
                "name": "amount",
                "type": "number",
                "description": "Amount in EUR to allocate (default: the deployable cash).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_goals",
        description="Return the user's savings goals (the Goals page): target, date, planned monthly contribution, progress, projected value, status (achieved/on_track/off_track/overdue), the monthly amount still required, and the actual saving pace since each goal was set.",
        parameters=[],
    ),
    ToolDefinition(
        name="get_household_finances",
        description="Return the monthly money picture: the entered monthly cash flow (income, mortgage, other expenses), the income/spending/savings rate measured from imported bank statements over the last complete months with the emergency-fund cover, this month's budget vs actual (against what each section could spend, with the pace to month end and any yearly fund), the loans (balance, monthly payment, rate, end date) and the monthly contributions the open goals assume. Use it to judge whether a goal, a contribution or a purchase is realistic.",
        parameters=[],
    ),
    ToolDefinition(
        name="get_spending_summary",
        description="Spending, income and transfers from the imported bank statements over the last N days (EUR, transfers excluded from both), with spending by top-level category, largest first. Use it for 'what did I spend on X lately', category shares and income vs spending.",
        parameters=[
            {
                "name": "days",
                "type": "integer",
                "description": "Look-back window in days (default 30, max 730).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_spending_trend",
        description="Monthly spent / income / net from the bank statements for the last N calendar months, oldest first, zero-filled (EUR, transfers excluded). Use it to compare months, spot trends and as the data for a trend chart.",
        parameters=[
            {
                "name": "months",
                "type": "integer",
                "description": "Number of calendar months (default 12, max 36).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_spending_breakdown",
        description="Drill into the spending category tree: the immediate children of one category with each subtree's total for the last N days (EUR) and whether it has children to drill into. Start from parent 'Spend' and go deeper for the biggest category.",
        parameters=[
            {
                "name": "parent",
                "type": "string",
                "description": "Category to expand (default 'Spend', the root).",
                "required": False,
            },
            {
                "name": "days",
                "type": "integer",
                "description": "Look-back window in days (default 30, max 730).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_recurring_spending",
        description="Recurring charges (subscriptions, bills) detected from bank outflows, biggest annual cost first. Each series has a status: active, missed, ended, cancelled or paid_elsewhere (the user marked it; resolution holds the note and date, resolution_stale true means a charge came back after it). Totals in EUR (estimates): monthly_total_eur and annual_total_eur count active, missed and paid-elsewhere series; cancelled_annual_eur is what the cancellations save a year and paid_elsewhere_annual_eur the share of the total paid another way. Use it to find subscriptions to cancel or fixed costs.",
        parameters=[
            {
                "name": "include_ended",
                "type": "boolean",
                "description": "True to also list series that have stopped.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="search_spending_transactions",
        description="Search individual bank transactions (transfers excluded), newest first, max 50 rows listed; total_matching and total_matching_amount_eur cover every matching row. Use it for merchant-level questions ('how much at Mercadona in October', 'the biggest purchases this year'). Rows are raw bank text: quote only what the user asked for and never repeat account numbers or tax ids.",
        parameters=[
            {
                "name": "query",
                "type": "string",
                "description": "Case-insensitive text matched against description, merchant or category.",
                "required": False,
            },
            {
                "name": "category",
                "type": "string",
                "description": "Exact category name.",
                "required": False,
            },
            {
                "name": "start_date",
                "type": "string",
                "description": "YYYY-MM-DD, inclusive.",
                "required": False,
            },
            {
                "name": "end_date",
                "type": "string",
                "description": "YYYY-MM-DD, inclusive.",
                "required": False,
            },
            {
                "name": "amount_sign",
                "type": "string",
                "description": "'negative' for spending only, 'positive' for income only.",
                "required": False,
            },
            {
                "name": "min_abs_amount",
                "type": "number",
                "description": "Only rows with at least this absolute amount (original currency).",
                "required": False,
            },
            {
                "name": "limit",
                "type": "integer",
                "description": "Rows to return (default 25, max 50).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_tax_estimate",
        description="Return a Spanish IRPF tax estimate for a given year: realised gains, dividend income, and interest income.",
        parameters=[
            {
                "name": "year",
                "type": "integer",
                "description": "Tax year (default current year).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_wealth_scenarios",
        description="Return the user's saved Wealth Simulator scenarios: the inputs (amounts, assumed real returns, volatility, monthly contribution, mortgage, horizon), the expected net worth at 5/10 years and at the horizon with its confidence range, the mortgage payoff year, and the tracking since the scenario was saved (expected vs actual change in net worth, status on_track/ahead/behind/too_early). Use it for questions about wealth plans, projections, 'am I on track' or 'what if' assumptions.",
        parameters=[],
    ),
    ToolDefinition(
        name="asset_details",
        description="Return stored metadata for an asset: name, type, ISIN, ticker, currency, exchange.",
        parameters=[
            {
                "name": "symbol",
                "type": "string",
                "description": "Ticker symbol.",
                "required": True,
            },
        ],
    ),
    ToolDefinition(
        name="asset_news",
        description="Return recent news articles for a specific asset via yfinance.",
        parameters=[
            {
                "name": "symbol",
                "type": "string",
                "description": "Ticker symbol.",
                "required": True,
            },
        ],
    ),
    ToolDefinition(
        name="financial_news",
        description="Search for recent financial or market news articles matching a query.",
        parameters=[
            {
                "name": "query",
                "type": "string",
                "description": "Search query, e.g. 'US Federal Reserve interest rates' or 'NVIDIA earnings'.",
                "required": True,
            },
        ],
    ),
    ToolDefinition(
        name="get_action_items",
        description=(
            "Return what needs the user's attention: the Action Items checklist "
            "(stale broker imports, data-quality findings, price-update failures, "
            "held prices, off-track goals, price alerts, budget overruns, fund "
            "look-through gaps, balance-sheet staleness, retirement readiness). "
            "Each item has a stable id, severity, status (open/checked/snoozed) "
            "and the page it lives on. Three or more similar items come folded "
            "into one group (id group:<family>, with a count and a summary); "
            "pass its family to list the items inside. Call this for 'what "
            "needs my attention', 'anything wrong', 'what should I check'."
        ),
        parameters=[
            {
                "name": "include_resolved",
                "type": "boolean",
                "description": "Also return items already checked or snoozed (default false).",
                "required": False,
            },
            {
                "name": "family",
                "type": "string",
                "description": "A group's family (the part after 'group:' in its id): returns the items inside that group.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_networth_history",
        description=(
            "Net worth over time from the stored snapshots (first and last "
            "date, how many, the latest five components) and what changed in "
            "a period, split into saved, market, debt paid, property and "
            "other. History starts on the first snapshot date and is not "
            "backfilled; every figure is an estimate; a part that is null is "
            "not available (say so, with the warning). Use for 'how has my "
            "net worth moved', 'did I save or did the market do it'."
        ),
        parameters=[
            {
                "name": "period",
                "type": "string",
                "description": "1m, 3m, 12m, 1y or all (default 3m). Ignored when start or end is given.",
                "required": False,
            },
            {
                "name": "start",
                "type": "string",
                "description": "YYYY-MM-DD; the nearest stored snapshot is used.",
                "required": False,
            },
            {
                "name": "end",
                "type": "string",
                "description": "YYYY-MM-DD; the nearest stored snapshot is used.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_month_close",
        description=(
            "The month-end close of one month: a checklist (imports, "
            "uncategorized rows, transfers, anomalies, recurring, one-offs) "
            "with a status per step, the month's figures (income, spending, "
            "savings, net, budget result, top categories; estimates, null "
            "when nothing is imported), and whether the month was closed and "
            "whether it changed since (stale). Closing is a mark, not a lock. "
            "Defaults to the last complete month."
        ),
        parameters=[
            {
                "name": "month",
                "type": "string",
                "description": "YYYY-MM (default: the last complete month).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="set_action_item_status",
        description=(
            "Record the follow-up on an action item or Data Quality finding once "
            "the user has decided: status 'checked' (looked at, fine, optionally "
            "with a note), 'snoozed' (hide for N days) or 'open' (reopen). Use the "
            "id from get_action_items or the finding_id from get_diagnostics. Only "
            "call it when the user asks to mark, dismiss, snooze or reopen something."
        ),
        parameters=[
            {
                "name": "id",
                "type": "string",
                "description": "Action item id or finding id (e.g. dq:dup:12:15).",
                "required": True,
            },
            {
                "name": "status",
                "type": "string",
                "description": "checked, snoozed or open.",
                "required": True,
            },
            {
                "name": "note",
                "type": "string",
                "description": "Why it is fine / what was decided (shown on the item).",
                "required": False,
            },
            {
                "name": "days",
                "type": "integer",
                "description": "For snoozed: hide for this many days from today.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_diagnostics",
        description=(
            "Return the Diagnostics page's data: price-data freshness and stale or "
            "unpriced holdings, the last price-update runs with failed symbols and "
            "API errors, open vs checked Data Quality findings (possible duplicate "
            "transactions, suspicious patterns) with their finding ids, and recent "
            "warnings/errors from the application log. Use it to explain why a "
            "value looks off or whether the nightly price update worked."
        ),
        parameters=[],
    ),
    ToolDefinition(
        name="get_return_attribution",
        description=(
            "What drove the portfolio's return over a period: flow-adjusted gain "
            "in EUR per holding (top contributors and detractors), per asset type "
            "and per broker. Use for 'what made/lost money this year/month'."
        ),
        parameters=[
            {
                "name": "period",
                "type": "string",
                "description": "1m, ytd (default), 1y or all. Ignored when start_date is given.",
                "required": False,
            },
            {
                "name": "start_date",
                "type": "string",
                "description": "YYYY-MM-DD; positions are valued at this day's close.",
                "required": False,
            },
            {
                "name": "end_date",
                "type": "string",
                "description": "YYYY-MM-DD, default today.",
                "required": False,
            },
            {
                "name": "portfolio_id",
                "type": "string",
                "description": "Limit to one broker/portfolio by numeric ID.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_research_scorecard",
        description=(
            "Track record of the stored research reports (LLM and the user's "
            "manual notes): direction hit rate, target error and return at each "
            "report's horizon and at the next report. Use for 'how reliable are "
            "the fair values / BUY calls'."
        ),
        parameters=[
            {
                "name": "symbol",
                "type": "string",
                "description": "Limit to one symbol.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_decisions",
        description=(
            "The user's decision journal: past buy/sell/hold/DCA decisions with "
            "rationale, expectation, review date and the price move since. Check "
            "it before advising on a holding the user already decided about."
        ),
        parameters=[
            {
                "name": "status",
                "type": "string",
                "description": "open (default), reviewed or all.",
                "required": False,
            },
            {
                "name": "symbol",
                "type": "string",
                "description": "Only decisions about this symbol.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="record_decision",
        description=(
            "Record a decision the user has explicitly made in this conversation "
            "(not a suggestion): title, action, symbol, why, what is expected and "
            "when to review. Stores today's price so the review is honest."
        ),
        parameters=[
            {
                "name": "title",
                "type": "string",
                "description": "One line, e.g. 'Hold AMD below the sell gate'.",
                "required": True,
            },
            {
                "name": "action",
                "type": "string",
                "description": "buy, sell, hold, dca, rebalance, traspaso or other.",
                "required": True,
            },
            {
                "name": "symbol",
                "type": "string",
                "description": "Ticker as stored in pfm, when the decision is about one asset.",
                "required": False,
            },
            {
                "name": "rationale",
                "type": "string",
                "description": "Why, in the user's words.",
                "required": False,
            },
            {
                "name": "expectation",
                "type": "string",
                "description": "What should be true if the decision was right.",
                "required": False,
            },
            {
                "name": "review_on",
                "type": "string",
                "description": "YYYY-MM-DD when to look back at it.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_stress_test",
        description=(
            "What a market shock would cost the held portfolio, funds looked "
            "through: loss in EUR and %, by asset type and broker, the five "
            "biggest losers, net worth before/after and the retirement verdict "
            "recomputed. Scenarios: equity_bear, semis_crash, usd_down, "
            "rates_up, crypto_winter, stagflation. Use for 'what if stocks "
            "drop 30%' or 'how exposed am I to the dollar'."
        ),
        parameters=[
            {
                "name": "scenario",
                "type": "string",
                "description": "Preset name (equity_bear, ai_bubble, semis_crash, usd_down, rates_up, crypto_winter, stagflation); default equity_bear.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_year_end_tax",
        description=(
            "Year-end tax planner (Spanish IRPF savings base): realised gains and "
            "income so far, losses still harvestable per position with the tax "
            "each would save, losses carried forward from the last four years, "
            "the 31 December deadline and positions a recent buy would block. "
            "Use for 'what can I do about taxes before year end'."
        ),
        parameters=[
            {
                "name": "year",
                "type": "integer",
                "description": "Tax year, default the current one.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_position_caps",
        description=(
            "The user's concentration limits (per symbol, sector or asset type) "
            "with current weight, headroom in points and EUR, and whether each is "
            "ok, near or breached. Held stocks without their own cap show the "
            "default single-stock limit. Check before proposing a purchase."
        ),
        parameters=[],
    ),
    ToolDefinition(
        name="run_job_loss_scenario",
        description=(
            "What if the user loses their job (or other income stops): months "
            "the money lasts at three spending levels (as today, without "
            "optional spending, lean), on cash alone and with investments sold "
            "after tax, the money left month by month, and which categories to "
            "cut first with the euros each saves. Uses real bank statements, "
            "balances and the portfolio."
        ),
        parameters=[
            {
                "name": "income_lost_monthly_eur",
                "type": "number",
                "description": "Monthly income that stops; default all income from work.",
                "required": False,
            },
            {
                "name": "benefit_monthly_eur",
                "type": "number",
                "description": "Unemployment benefit per month while it lasts (default 0).",
                "required": False,
            },
            {
                "name": "benefit_months",
                "type": "integer",
                "description": "Months the benefit is paid (default 0).",
                "required": False,
            },
            {
                "name": "severance_eur",
                "type": "number",
                "description": "One-off severance payment (default 0).",
                "required": False,
            },
            {
                "name": "flexible_cut_pct",
                "type": "number",
                "description": "How far flexible spending is trimmed in the lean level (default 20).",
                "required": False,
            },
            {
                "name": "market_drop_pct",
                "type": "number",
                "description": "Portfolio fall at the same time, e.g. 30 for a recession (default 0).",
                "required": False,
            },
            {
                "name": "exclude_categories",
                "type": "string",
                "description": "Comma-separated spending categories to leave out (sub-categories included), e.g. a one-off renovation or a cost that would stop too. Say which you left out.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="run_income_change_scenario",
        description=(
            "What if income changes (pay cut, part-time, one earner stops, a "
            "raise): the monthly net and savings rate before and after, whether "
            "the goals' contributions still fit, the effect on the primary "
            "wealth plan, and the cuts that would close a gap. Give exactly one "
            "of change_pct or new_income_monthly_eur."
        ),
        parameters=[
            {
                "name": "change_pct",
                "type": "number",
                "description": "Change in total household income in percent, e.g. -30.",
                "required": False,
            },
            {
                "name": "new_income_monthly_eur",
                "type": "number",
                "description": "The new total monthly income in EUR.",
                "required": False,
            },
            {
                "name": "flexible_cut_pct",
                "type": "number",
                "description": "How far flexible spending could be trimmed (default 20).",
                "required": False,
            },
            {
                "name": "exclude_categories",
                "type": "string",
                "description": "Comma-separated spending categories to leave out (sub-categories included), e.g. a one-off renovation or a cost that would stop too. Say which you left out.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="run_house_purchase_scenario",
        description=(
            "What if the user buys a home: cash needed (down payment plus "
            "costs), how much comes from cash and how much from selling "
            "investments (with the tax), the mortgage payment and total "
            "interest, the month before and after, loan payments as a share of "
            "income against the 35% lenders use, the highest price that limit "
            "allows, and what is left afterwards. The price is required; ask "
            "for it if the user gave none."
        ),
        parameters=[
            {
                "name": "price_eur",
                "type": "number",
                "description": "Purchase price in EUR.",
                "required": True,
            },
            {
                "name": "down_payment_pct",
                "type": "number",
                "description": "Down payment as % of the price (default 20).",
                "required": False,
            },
            {
                "name": "rate_pct",
                "type": "number",
                "description": "Mortgage rate, % a year (default 3; say it is an assumption).",
                "required": False,
            },
            {
                "name": "term_years",
                "type": "integer",
                "description": "Mortgage term in years (default 30).",
                "required": False,
            },
            {
                "name": "purchase_costs_pct",
                "type": "number",
                "description": "Taxes, notary and registry as % of the price (default 12, an assumption).",
                "required": False,
            },
            {
                "name": "monthly_running_eur",
                "type": "number",
                "description": "New monthly costs: property tax, community fees, insurance (default 0).",
                "required": False,
            },
            {
                "name": "sale_proceeds_eur",
                "type": "number",
                "description": "Cash left from selling the current home after repaying its mortgage (default 0).",
                "required": False,
            },
            {
                "name": "existing_loans_repaid",
                "type": "boolean",
                "description": "True when today's loans are repaid from the sale, so their payments stop.",
                "required": False,
            },
            {
                "name": "rent_saved_monthly_eur",
                "type": "number",
                "description": "Rent that stops (default 0).",
                "required": False,
            },
            {
                "name": "buffer_months",
                "type": "integer",
                "description": "Months of spending kept in cash, not used for the purchase (default 6).",
                "required": False,
            },
            {
                "name": "exclude_categories",
                "type": "string",
                "description": "Comma-separated spending categories to leave out (sub-categories included), e.g. a one-off renovation or a cost that would stop too. Say which you left out.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="run_market_crash_scenario",
        description=(
            "What if markets crash: the loss on the held portfolio (funds "
            "looked through), net worth after, the gain needed to recover, and "
            "how many months until the portfolio shows today's value again at "
            "low/expected/high returns, with and without monthly contributions, "
            "plus how long past crashes took. Give drop_pct (all equities) or "
            "a preset scenario; with neither it runs the ai_bubble preset."
        ),
        parameters=[
            {
                "name": "drop_pct",
                "type": "number",
                "description": "Fall in all equities as a positive number, e.g. 40.",
                "required": False,
            },
            {
                "name": "scenario",
                "type": "string",
                "description": "Preset: ai_bubble, equity_bear, semis_crash, usd_down, rates_up, crypto_winter or stagflation.",
                "required": False,
            },
            {
                "name": "expected_return_pct",
                "type": "number",
                "description": "Annual return assumed during the recovery (default 6).",
                "required": False,
            },
            {
                "name": "monthly_contribution_eur",
                "type": "number",
                "description": "New money invested per month; default from the wealth plan or the bank statements.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="compare_spending",
        description=(
            "One month's spending against its normal (average of up to N "
            "complete earlier months, one-offs left out) and against the same "
            "month a year before, by category or by merchant, biggest move "
            "first, with the fixed/flexible/optional tier per category. Use "
            "for 'how did last month compare', 'what changed', 'why was "
            "March expensive'. Baselines are estimates; deltas exist only for "
            "a complete month. Say the data_through date."
        ),
        parameters=[
            {
                "name": "month",
                "type": "string",
                "description": "YYYY-MM (default: the last complete month).",
                "required": False,
            },
            {
                "name": "group_by",
                "type": "string",
                "description": "'category' (default) or 'merchant'.",
                "required": False,
            },
            {
                "name": "baseline_months",
                "type": "integer",
                "description": "Complete months to average (default 6, max 24).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_spending_anomalies",
        description=(
            "Unusual charges in the last N days: a charge far above the "
            "merchant's usual, a large first charge from a new merchant, a "
            "category far above its normal month, a possible double charge. "
            "Deterministic flags, not verdicts. Use for 'anything odd', "
            "'unusual charges', 'did I get charged twice'."
        ),
        parameters=[
            {
                "name": "days",
                "type": "integer",
                "description": "Look-back window in days (default 60, max 365).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_spending_tiers",
        description=(
            "Monthly spending split into fixed, flexible, optional and "
            "unclassified (from the category marks), with the top categories "
            "per tier and the money moved to Invest / House purchase kept "
            "apart. Use for 'how much of my spending is fixed', 'what is "
            "optional'. The last month is in progress."
        ),
        parameters=[
            {
                "name": "months",
                "type": "integer",
                "description": "Calendar months back including the current one (default 6, max 24).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_loans",
        description=(
            "Every loan (mortgage, personal loan): balance today, rate, monthly "
            "payment, end date, interest paid this year and still to pay, "
            "principal and interest paid to date (only when the rate history "
            "makes it complete), the rate periods, equity and loan-to-value "
            "when a property asset exists, and whether the bank charged the "
            "scheduled payment in the latest complete month. Use for 'how "
            "much mortgage is left', 'what do I pay in interest', 'am I "
            "being charged the right amount'. Read-only."
        ),
        parameters=[],
    ),
    ToolDefinition(
        name="loan_what_if",
        description=(
            "What a lump-sum repayment, extra monthly payments, or a rate "
            "change would do to one loan: baseline against scenario (end "
            "date, monthly payment, interest still to pay), interest saved "
            "(negative when it costs more) and, for a rate change, the new "
            "payment and the monthly and total interest difference. A rate "
            "change (new_rate_pct or rate_change_pts) cannot be combined "
            "with a lump sum, extra payments or an investment comparison. "
            "Never changes data; state the assumptions (the rate, the date)."
        ),
        parameters=[
            {
                "name": "loan",
                "type": "string",
                "description": "Loan id or name; optional when there is one loan.",
                "required": False,
            },
            {
                "name": "lump_sum",
                "type": "number",
                "description": "One-off extra repayment in euros.",
                "required": False,
            },
            {
                "name": "lump_date",
                "type": "string",
                "description": "YYYY-MM-DD of the lump sum (default today).",
                "required": False,
            },
            {
                "name": "extra_monthly",
                "type": "number",
                "description": "Extra euros on every later payment (mode term).",
                "required": False,
            },
            {
                "name": "mode",
                "type": "string",
                "description": "term (finish sooner, default) or payment (lower it).",
                "required": False,
            },
            {
                "name": "invest_return_pct",
                "type": "number",
                "description": "Yearly return to compare investing the same money.",
                "required": False,
            },
            {
                "name": "new_rate_pct",
                "type": "number",
                "description": "New annual rate in percent from rate_from.",
                "required": False,
            },
            {
                "name": "rate_change_pts",
                "type": "number",
                "description": "Rate change in percentage points instead of a rate.",
                "required": False,
            },
            {
                "name": "rate_from",
                "type": "string",
                "description": "YYYY-MM-DD the new rate starts (default today).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_cashflow_forecast",
        description=(
            "Where this month ends and the next N months: income, recurring "
            "bills on their due dates, everyday spending, net and the projected "
            "bank balance, the known upcoming bills, a low/high range and the "
            "first month the balance goes below zero. It also places the "
            "user's planned one-off items and the estimated quarterly tax "
            "payments (planned_items, tax_payments), and with extra_amount "
            "plus extra_date it tests one unsaved expense (what_if: lowest "
            "balance with and without it). Every figure is an "
            "estimate built from past months; state the data_through date and "
            "the warnings. Use for 'will I run short', 'what bills are "
            "coming', 'where will I end the month', 'can I afford X in "
            "March'."
        ),
        parameters=[
            {
                "name": "months",
                "type": "integer",
                "description": "Months after the current one (default 6, max 24).",
                "required": False,
            },
            {
                "name": "extra_amount",
                "type": "number",
                "description": "What-if: a positive amount to test (not saved).",
                "required": False,
            },
            {
                "name": "extra_date",
                "type": "string",
                "description": "What-if date, YYYY-MM (the 15th) or YYYY-MM-DD.",
                "required": False,
            },
            {
                "name": "extra_kind",
                "type": "string",
                "description": "What-if kind: spending (default), savings or income.",
                "required": False,
            },
            {
                "name": "include_tax",
                "type": "boolean",
                "description": "Add the estimated quarterly tax (default true).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_planned_items",
        description=(
            "The user's planned future one-off expenses, savings and income "
            "(entered by hand, for example a holiday or a car repair), by "
            "date, with their effect on the forecast. Read-only; the user "
            "adds or edits them in the web client. Use for 'what have I "
            "planned', 'what big expenses are coming'."
        ),
        parameters=[
            {
                "name": "include_done",
                "type": "boolean",
                "description": "Also list items already marked done (default false).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_spending_year",
        description=(
            "One year of income, spending and savings against the year "
            "before, like for like (a year in progress is compared through "
            "its last complete month): totals, the month grid, categories, "
            "biggest movers, merchants and one-off rows. Months without "
            "imports are unknown, never zero. Use for 'how is this year "
            "going', 'this year against last year'."
        ),
        parameters=[
            {
                "name": "year",
                "type": "integer",
                "description": "Calendar year (default the current one).",
                "required": False,
            },
            {
                "name": "depth",
                "type": "integer",
                "description": "1 = top-level categories, 2 = with children.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_uncategorized_queue",
        description=(
            "Bank rows still marked uncategorized, grouped by merchant and "
            "ordered by money, each group with a proposed rule pattern, plus "
            "the share of spending they hide. Read-only: the user classifies "
            "them in the web client. Use for 'what is uncategorised', 'what "
            "should I categorise first'."
        ),
        parameters=[
            {
                "name": "limit",
                "type": "integer",
                "description": "Groups to return (default 20, max 50).",
                "required": False,
            },
            {
                "name": "months",
                "type": "integer",
                "description": "Look-back in calendar months (default 12).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_spending_review",
        description=(
            "The monthly spending review in one call: totals against normal "
            "and last year, biggest movers, unusual charges, the "
            "fixed/flexible/optional split, new/ended/missed/price-changed "
            "recurring charges, the active budget's result, next month's "
            "forecast with the upcoming bills, and data freshness per "
            "account. Use for 'review last month' or 'how did I do'. Parts "
            "that could not be built are null with a warning."
        ),
        parameters=[
            {
                "name": "month",
                "type": "string",
                "description": "YYYY-MM (default: the last complete month).",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_spending_cut_candidates",
        description=(
            "Where the user could save: average monthly spending split into "
            "fixed, flexible, optional and unclassified, every category with "
            "its tier, and the order to cut in (optional first, then a trim of "
            "flexible) with the euros each step saves. Use for 'what can I cut', "
            "'where can I save', 'how much of my spending is fixed'."
        ),
        parameters=[
            {
                "name": "months",
                "type": "integer",
                "description": "Complete months to average over (default 12, max 36).",
                "required": False,
            },
            {
                "name": "flexible_cut_pct",
                "type": "number",
                "description": "Trim applied to flexible categories (default 20).",
                "required": False,
            },
            {
                "name": "exclude_categories",
                "type": "string",
                "description": "Comma-separated spending categories to leave out (sub-categories included), e.g. a one-off renovation or a cost that would stop too. Say which you left out.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_spending_matrix",
        description=(
            "Exact spending per calendar month by category or by merchant "
            "(transfers excluded), largest first, with monthly and overall "
            "totals. Use for a detailed breakdown, month-to-month comparisons, "
            "'what changed', or the merchants inside one category (pass "
            "category; its sub-categories are included). The current month is "
            "still in progress."
        ),
        parameters=[
            {
                "name": "months",
                "type": "integer",
                "description": "Calendar months back including the current one (default 6, max 24).",
                "required": False,
            },
            {
                "name": "group_by",
                "type": "string",
                "description": "'category' (default) or 'merchant'.",
                "required": False,
            },
            {
                "name": "category",
                "type": "string",
                "description": "Only this category and its sub-categories.",
                "required": False,
            },
            {
                "name": "top",
                "type": "integer",
                "description": "Rows to list (default 25, max 40); the rest is summed.",
                "required": False,
            },
        ],
    ),
    ToolDefinition(
        name="get_app_help",
        description=(
            "Search this app's own Help: the per-page guides (what a page or "
            "button does, how to import, how a figure is computed), the "
            "glossary of financial terms (capex, FCF, EBITDA, P/E, TER, "
            "traspaso, antiaplicación, Euribor…) and the metric tooltips. Use "
            "it for 'how do I…', 'where is…', 'what does X mean' and before "
            "explaining how the app calculates something. Without arguments "
            "it lists the pages and glossary terms."
        ),
        parameters=[
            {
                "name": "query",
                "type": "string",
                "description": "Words to look for, e.g. 'capex' or 'import coinbase'.",
                "required": False,
            },
            {
                "name": "page",
                "type": "string",
                "description": "A page key from the list (e.g. 'budget') to get its full guide.",
                "required": False,
            },
        ],
    ),
]


@_tool("get_stress_test")
def _get_stress_test(db: Database, scenario: str = "equity_bear") -> str:
    """Loss from a preset shock scenario applied to the held portfolio."""
    from portf_manager.services.stress import SCENARIOS, run_stress

    preset = SCENARIOS.get(scenario or "equity_bear")
    if preset is None:
        return _j(
            {"error": f"unknown scenario {scenario!r}", "scenarios": list(SCENARIOS)}
        )
    result = run_stress(db, preset["shocks"], fx=_fx)
    return _j({"scenario": scenario, "label": preset["label"], **result})


@_tool("get_position_caps")
def _get_position_caps(db: Database) -> str:
    """Every concentration cap with its headroom and status."""
    from portf_manager.services.caps import cap_status

    return _j(cap_status(db, fx=_fx))


def _scenario(fn, db: Database, **kwargs) -> str:
    """Run a life scenario; a bad input comes back as a readable error."""
    try:
        return _j(fn(db, fx=_fx, **kwargs))
    except (ValueError, TypeError) as e:
        return f"Error: {e}"


def _num(value, cast=float):
    return None if value is None else cast(value)


def _names(value) -> Optional[list]:
    """Category names from a comma-separated string or a list."""
    if value is None:
        return None
    parts = value if isinstance(value, (list, tuple)) else str(value).split(",")
    names = [str(p).strip() for p in parts if str(p).strip()]
    return names or None


@_tool("run_job_loss_scenario")
def _run_job_loss_scenario(
    db: Database,
    income_lost_monthly_eur: Optional[float] = None,
    benefit_monthly_eur: float = 0.0,
    benefit_months: int = 0,
    severance_eur: float = 0.0,
    flexible_cut_pct: float = 20.0,
    market_drop_pct: float = 0.0,
    exclude_categories: Optional[str] = None,
) -> str:
    """Runway after losing income, at three spending levels."""
    from portf_manager.services.life_scenarios import run_job_loss

    return _scenario(
        run_job_loss,
        db,
        income_lost_monthly_eur=_num(income_lost_monthly_eur),
        benefit_monthly_eur=float(benefit_monthly_eur or 0),
        benefit_months=int(benefit_months or 0),
        severance_eur=float(severance_eur or 0),
        flexible_cut_pct=float(flexible_cut_pct),
        market_drop_pct=float(market_drop_pct or 0),
        exclude_categories=_names(exclude_categories),
    )


@_tool("run_income_change_scenario")
def _run_income_change_scenario(
    db: Database,
    change_pct: Optional[float] = None,
    new_income_monthly_eur: Optional[float] = None,
    flexible_cut_pct: float = 20.0,
    exclude_categories: Optional[str] = None,
) -> str:
    """The monthly picture after income changes."""
    from portf_manager.services.life_scenarios import run_income_change

    return _scenario(
        run_income_change,
        db,
        change_pct=_num(change_pct),
        new_income_monthly_eur=_num(new_income_monthly_eur),
        flexible_cut_pct=float(flexible_cut_pct),
        exclude_categories=_names(exclude_categories),
    )


@_tool("run_house_purchase_scenario")
def _run_house_purchase_scenario(
    db: Database,
    price_eur: float,
    down_payment_pct: float = 20.0,
    rate_pct: float = 3.0,
    term_years: int = 30,
    purchase_costs_pct: float = 12.0,
    monthly_running_eur: float = 0.0,
    sale_proceeds_eur: float = 0.0,
    existing_loans_repaid: bool = False,
    rent_saved_monthly_eur: float = 0.0,
    buffer_months: int = 6,
    exclude_categories: Optional[str] = None,
) -> str:
    """Cash needed, funding, mortgage and the new month for a home purchase."""
    from portf_manager.services.life_scenarios import run_house_purchase

    return _scenario(
        run_house_purchase,
        db,
        price_eur=float(price_eur),
        down_payment_pct=float(down_payment_pct),
        rate_pct=float(rate_pct),
        term_years=int(term_years),
        purchase_costs_pct=float(purchase_costs_pct),
        monthly_running_eur=float(monthly_running_eur or 0),
        sale_proceeds_eur=float(sale_proceeds_eur or 0),
        existing_loans_repaid=existing_loans_repaid is True
        or str(existing_loans_repaid).lower() == "true",
        rent_saved_monthly_eur=float(rent_saved_monthly_eur or 0),
        buffer_months=int(buffer_months),
        exclude_categories=_names(exclude_categories),
    )


@_tool("run_market_crash_scenario")
def _run_market_crash_scenario(
    db: Database,
    drop_pct: Optional[float] = None,
    scenario: Optional[str] = None,
    expected_return_pct: float = 6.0,
    monthly_contribution_eur: Optional[float] = None,
) -> str:
    """A crash on the held portfolio and the time to get back."""
    from portf_manager.services.life_scenarios import run_market_crash

    if drop_pct is None and not scenario:
        scenario = "ai_bubble"
    return _scenario(
        run_market_crash,
        db,
        drop_pct=_num(drop_pct),
        scenario=scenario or None,
        expected_return_pct=float(expected_return_pct),
        monthly_contribution_eur=_num(monthly_contribution_eur),
    )


# ── cost control: comparison, anomalies, tiers, forecast, review ──────────


def _insight_rows(db: Database, start: str):
    from portf_manager.services import spending_insights

    rows = spending_insights.load_rows(db, _fx, start_date=start)
    tree = {r["name"]: r for r in db.list_spending_categories_tree()}
    return rows, tree


@_tool("compare_spending")
def _compare_spending(
    db: Database,
    month: Optional[str] = None,
    group_by: str = "category",
    baseline_months: int = 6,
) -> str:
    from portf_manager.services import spending_insights

    today = date.today()
    month = month or spending_insights.previous_month(today)
    baseline_months = max(1, min(int(baseline_months), 24))
    start = f"{spending_insights.shift_month(month, -max(12, baseline_months))}-01"
    rows, tree = _insight_rows(db, start)
    res = spending_insights.compare_month(
        rows, tree, month, today, baseline_months, group_by
    )
    shown = res["items"][:25]
    res["items_omitted"] = len(res["items"]) - len(shown)
    res["items"] = shown
    res["notes"] = (
        "baseline_eur is an average of complete earlier months (rows marked "
        "one-off left out; they still count in actual_eur), so it is an "
        "estimate of 'normal'. Deltas are null unless the month is complete. "
        "data_through is the date of the latest imported row."
    )
    return _j(res)


@_tool("get_spending_anomalies")
def _get_spending_anomalies(db: Database, days: int = 60) -> str:
    from portf_manager.services import spending_insights

    days = max(1, min(int(days), 365))
    res = spending_insights.load_anomalies(db, _fx, date.today(), days)
    res["items"] = res["items"][:25]
    res["notes"] = (
        "Deterministic flags (large_charge, new_merchant, category_spike, "
        "possible_duplicate), not verdicts: a flagged charge may be fine. Rows "
        "marked one-off are never flagged. Only data up to data_through is seen."
    )
    return _j(res)


@_tool("get_spending_tiers")
def _get_spending_tiers(db: Database, months: int = 6) -> str:
    from portf_manager.services import spending_insights

    months = max(1, min(int(months), 24))
    today = date.today()
    first = spending_insights.shift_month(today.strftime("%Y-%m"), -(months - 1))
    rows, tree = _insight_rows(db, f"{first}-01")
    return _j(
        {
            "months": spending_insights.tier_breakdown(rows, tree, today, months),
            "data_through": spending_insights.data_through(rows),
            "notes": (
                "Spending per month split fixed / flexible / optional / "
                "unclassified from the category marks (inherited from the "
                "parent); unclassified has no mark and is never guessed. "
                "savings_eur is money moved to Invest / House purchase, not "
                "spending. The last month is in progress."
            ),
        }
    )


@_tool("get_loans")
def _get_loans(db: Database) -> str:
    from portf_manager.services import mortgage

    today = date.today()
    out = []
    for loan in db.get_loans():
        try:
            out.append(mortgage.digest(db, loan, _fx, today))
        except Exception as e:
            out.append(
                {"id": loan.get("id"), "name": loan.get("name"), "error": str(e)}
            )
    return _j(
        {
            "as_of": today.isoformat(),
            "loans": out,
            "notes": (
                "Figures follow the schedule from the recorded balance and rate "
                "date. paid_to_date is null when what was paid before that date "
                "is unknown. Equity is only as good as the property value on Net "
                "Worth. A null means missing, never zero."
            ),
        }
    )


@_tool("loan_what_if")
def _loan_what_if(
    db: Database,
    loan: Optional[str] = None,
    lump_sum: float = 0.0,
    lump_date: Optional[str] = None,
    extra_monthly: float = 0.0,
    mode: str = "term",
    invest_return_pct: Optional[float] = None,
    new_rate_pct: Optional[float] = None,
    rate_change_pts: Optional[float] = None,
    rate_from: Optional[str] = None,
) -> str:
    from portf_manager.services import loans as loan_service

    loans = db.get_loans()
    if loan not in (None, ""):
        wanted = str(loan).strip().casefold()
        loans = [
            ln
            for ln in loans
            if str(ln["id"]) == wanted or str(ln["name"]).casefold() == wanted
        ]
    if not loans:
        raise ValueError("No such loan")
    if len(loans) > 1:
        names = ", ".join(f"{ln['id']}: {ln['name']}" for ln in loans)
        raise ValueError(f"Several loans exist; name one of: {names}")
    res = loan_service.what_if(
        loans[0],
        lump_sum=float(lump_sum or 0),
        lump_date=lump_date,
        extra_monthly=float(extra_monthly or 0),
        mode=str(mode or "term"),
        invest_return_pct=(
            None if invest_return_pct is None else float(invest_return_pct)
        ),
        new_rate_pct=None if new_rate_pct is None else float(new_rate_pct),
        rate_change_pts=None if rate_change_pts is None else float(rate_change_pts),
        rate_from=rate_from,
    )
    res["loan"] = {"id": loans[0]["id"], "name": loans[0]["name"]}
    return _j(res)


@_tool("get_cashflow_forecast")
def _get_cashflow_forecast(
    db: Database,
    months: int = 6,
    extra_amount: Optional[float] = None,
    extra_date: Optional[str] = None,
    extra_kind: str = "spending",
    include_tax: bool = True,
) -> str:
    from portf_manager.services import cashflow_forecast, planned_items

    months = max(1, min(int(months), 24))
    what_if = None
    if extra_amount not in (None, "") or extra_date not in (None, ""):
        if extra_amount in (None, "") or not extra_date:
            raise ValueError("extra_amount and extra_date must be given together")
        amount = float(extra_amount)
        if amount <= 0:
            raise ValueError("extra_amount is a positive magnitude")
        if extra_kind not in planned_items.KINDS:
            raise ValueError(f"extra_kind must be one of {list(planned_items.KINDS)}")
        day = extra_date if len(extra_date) != 7 else f"{extra_date}-15"
        try:
            date.fromisoformat(day)
        except ValueError:
            raise ValueError("extra_date must be YYYY-MM or YYYY-MM-DD")
        what_if = {"amount": amount, "date": day, "kind": extra_kind}
    res = cashflow_forecast.load_forecast(
        db,
        _fx,
        date.today(),
        months,
        include_tax=bool(include_tax),
        what_if=what_if,
    )
    res["next_months"] = [
        {
            k: m.get(k)
            for k in (
                "month",
                "income_eur",
                "recurring_eur",
                "variable_eur",
                "planned_spending_eur",
                "planned_savings_eur",
                "planned_income_eur",
                "tax_eur",
                "savings_eur",
                "net_eur",
                "projected_balance_eur",
                "balance_below_zero",
            )
        }
        for m in res["next_months"]
    ]
    res["known_bills"] = res["known_bills"][:25]
    res["notes"] = (
        "Every figure is an estimate: the average of complete past months "
        "plus the recurring charges placed on their due dates. planned_items "
        "are entered by hand and placed once on their dates (overdue ones are "
        "not projected); tax_payments are an estimate from the allocator "
        "settings (basis accrued or average), absent when no work-income "
        "merchants are ticked. what_if is an unsaved test, not a plan. The "
        "balance is bank accounts only (moves to a broker are not projected). "
        "The rest of this month is measured from data_through, not from "
        "today. A null means the source was missing; say so, never read it "
        "as zero."
    )
    return _j(res)


@_tool("get_planned_items")
def _get_planned_items(db: Database, include_done: bool = False) -> str:
    from portf_manager.services import cashflow_forecast

    items = [
        {**i, "done": bool(i["done"])}
        for i in db.list_planned_items(include_done=bool(include_done))
    ]
    forecast = cashflow_forecast.load_forecast(db, _fx, date.today(), 12)
    return _j(
        {
            "items": items,
            "forecast_status": forecast.get("planned_items"),
            "data_through": forecast.get("data_through"),
            "warnings": forecast.get("warnings"),
            "notes": (
                "amount is signed (negative out, positive in) in the item's "
                "currency. forecast_status gives each open item's status in "
                "the forecast (projected, overdue, beyond_horizon) with its "
                "EUR amount. Planned items are never part of an average. "
                "They are written in the web client, not here."
            ),
        }
    )


@_tool("get_spending_year")
def _get_spending_year(db: Database, year: Optional[int] = None, depth: int = 1) -> str:
    from portf_manager.services import spending_year

    today = date.today()
    target = int(year) if year not in (None, "") else today.year
    depth = 2 if int(depth or 1) >= 2 else 1
    rows, tree = _insight_rows(db, f"{target - 1}-01-01")
    try:
        res = spending_year.build_year(
            rows, tree, today, year=int(year) if year else None, depth=depth
        )
    except ValueError as e:
        raise ValueError(str(e))
    res["notes"] = (
        "Like for like: only months that are complete and have imports in "
        "both years are summed. totals.previous_full is the whole previous "
        "year. A month without imports is unknown, never zero. One-off rows "
        "count in the totals and are listed in one_offs. Deltas are null "
        "when nothing can be compared. Say data_through and the warnings."
    )
    return _j(res)


@_tool("get_uncategorized_queue")
def _get_uncategorized_queue(db: Database, limit: int = 20, months: int = 12) -> str:
    from portf_manager.services import spending_insights, spending_uncategorized

    limit = max(1, min(int(limit), 50))
    months = max(1, min(int(months), 60))
    today = date.today()
    first = spending_insights.shift_month(today.strftime("%Y-%m"), -max(months, 13))
    rows, tree = _insight_rows(db, f"{first}-01")
    res = spending_uncategorized.build_queue(
        rows, tree, today, limit=limit, months=months
    )
    res["notes"] = (
        "Groups are ordered by total money. proposed_pattern is a suggested "
        "rule, or null. share_of_spending_pct and last_complete_month count "
        "outflows only. The user classifies a group in the web client; "
        "nothing is changed here."
    )
    return _j(res)


@_tool("get_spending_review")
def _get_spending_review(db: Database, month: Optional[str] = None) -> str:
    from portf_manager.services import spending_review

    res = spending_review.build_review(db, _fx, date.today(), month)
    res["notes"] = (
        "One bundle for the month: totals against the baseline (an estimate "
        "of normal) and last year, biggest movers, the month's unusual "
        "charges, the tier split, recurring changes, the budget result, next "
        "month's forecast (an estimate) and data freshness. A null part could "
        "not be built (see warnings). A month in progress or with no imports "
        "has no deltas. data_through is the date of the latest imported row."
    )
    return _j(res)


@_tool("get_spending_cut_candidates")
def _get_spending_cut_candidates(
    db: Database,
    months: int = 12,
    flexible_cut_pct: float = 20.0,
    exclude_categories: Optional[str] = None,
) -> str:
    """Average monthly spending by tier and the order to cut it in."""
    from portf_manager.services.life_scenarios import cut_plan, household_baseline

    months = max(1, min(int(months), 36))
    pct = max(0.0, min(float(flexible_cut_pct), 100.0))
    base = household_baseline(
        db, fx=_fx, months=months, exclude_categories=_names(exclude_categories)
    )
    profile = base["spending"]
    cuts = cut_plan(profile, pct)
    return _j(
        {
            "months_used": profile["months_used"],
            "income_monthly_eur": profile["income_monthly_eur"],
            "spend_monthly_eur": profile["spend_monthly_eur"],
            "spend_by_tier_monthly_eur": profile["by_tier_monthly_eur"],
            "categories": profile["categories"][:60],
            "excluded_categories": profile["excluded_categories"],
            "excluded_monthly_eur": profile["excluded_monthly_eur"],
            "cut_first": cuts,
            "total_saves_monthly_eur": round(
                sum(c["saves_monthly_eur"] for c in cuts), 2
            ),
            "warnings": base["warnings"],
            "notes": (
                "Monthly averages over complete imported months, transfers and "
                "money moved into investments excluded. tier comes from the "
                "category's fixed/flexible/optional mark (inherited from its "
                "parent); 'unclassified' categories have no mark yet and are "
                "not in cut_first. For the single charges behind a category "
                "use get_recurring_spending or search_spending_transactions."
            ),
        }
    )


@_tool("get_spending_matrix")
def _get_spending_matrix(
    db: Database,
    months: int = 6,
    group_by: str = "category",
    category: Optional[str] = None,
    top: int = 25,
) -> str:
    """Spending per month by category or merchant, exact to the cent."""
    from datetime import date

    from portf_manager.services.retirement import expand_categories

    if group_by not in ("category", "merchant"):
        return "Error: group_by must be 'category' or 'merchant'"
    months = max(1, min(int(months), 24))
    top = max(1, min(int(top), 40))
    today = date.today()
    index = today.year * 12 + today.month - months
    start = date(index // 12, index % 12 + 1, 1).isoformat()
    names = None
    if category:
        names = expand_categories(db.list_spending_categories_tree(), [category])
    cells: dict[str, dict[str, float]] = {}
    month_keys: set[str] = set()
    for r in db.list_spending_transactions(
        start_date=start, is_transfer=False, amount_sign="negative"
    ):
        if names is not None and r.get("category") not in names:
            continue
        key = (
            (r.get("category") or "uncategorized")
            if group_by == "category"
            else (r.get("merchant") or (r.get("description") or "")[:40] or "unknown")
        )
        month = str(r["date"])[:7]
        month_keys.add(month)
        row = cells.setdefault(key, {})
        row[month] = row.get(month, 0.0) - float(r["amount"]) * _fx(
            r.get("currency") or "EUR"
        )
    ordered = sorted(month_keys)
    rows = sorted(
        (
            {
                group_by: key,
                "by_month_eur": {m: round(v.get(m, 0.0), 2) for m in ordered},
                "total_eur": round(sum(v.values()), 2),
            }
            for key, v in cells.items()
        ),
        key=lambda r: -r["total_eur"],
    )
    listed = rows[:top]
    return _j(
        {
            "months": ordered,
            "current_month_in_progress": today.strftime("%Y-%m"),
            "group_by": group_by,
            "category_filter": category,
            "rows": listed,
            "rows_not_listed": len(rows) - len(listed),
            "not_listed_total_eur": round(sum(r["total_eur"] for r in rows[top:]), 2),
            "total_by_month_eur": {
                m: round(sum(v.get(m, 0.0) for v in cells.values()), 2) for m in ordered
            },
            "total_eur": round(sum(r["total_eur"] for r in rows), 2),
        }
    )
