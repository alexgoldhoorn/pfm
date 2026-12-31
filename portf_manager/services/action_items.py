"""Action Items — cross-cutting maintenance checklist aggregator.

Pulls together checks that don't already have a single-call equivalent:
stale broker imports, a data-quality summary, price-update failures, stale
research on held positions, off-track goals, and watchlist/research price
alerts. Each check is independent; get_action_items() (added in a later
task) wraps each in a try/except so one failing check can't take down the
rest.

Net Worth setup gaps are deliberately NOT computed here — that checklist
logic lives client-side only (computeNetWorthChecklist() in
pfm_analytics.js, already unit-tested) and the frontend merges it into the
same displayed list. See docs/superpowers/specs/2026-07-16-action-items-design.md.
"""

from typing import Any
import logging
import re
from datetime import date, datetime, timedelta

from portf_manager.services import action_item_groups
from portf_manager.services import budget as budget_service
from portf_manager.services.caps import check_position_caps
from portf_manager.services.month_close import check_month_close_ready
from portf_manager.services.year_end_tax import check_year_end_tax
from portf_manager.services.foreign_assets import check_foreign_assets
from portf_manager.services.pdt_reconcile import check_pdt_reconcile
from portf_manager.services.utilities import check_utility_bills

STALE_IMPORT_DAYS = 60


def _name_code(name: str | None, symbol: str) -> str:
    """Format an asset for display as "Name (SYMBOL)", falling back to the

    bare symbol when no name is known — users generally don't recognise
    ISINs or less common tickers by code alone.
    """
    return f"{name} ({symbol})" if name else symbol


def _parse_date(value) -> date | None:
    if not value:
        return None
    try:
        return datetime.strptime(str(value)[:10], "%Y-%m-%d").date()
    except ValueError:
        return None


def check_stale_imports(db: Any, today: date | None = None) -> list[dict]:
    """Portfolios/bank accounts with a transaction history but no activity in
    60+ days. Covers brokerage transactions/bookings and bank-account
    spending imports equally, since a bank portfolio never populates the
    former."""
    today = today or date.today()
    ranges = db.get_portfolio_date_ranges()
    items = []
    for p in db.get_all_portfolios():
        pid = p["id"]
        r = ranges.get(pid)
        if not r:
            # never funded — nothing to import yet
            continue
        dates = [
            d
            for d in (
                _parse_date(r.get("last_transaction_date")),
                _parse_date(r.get("last_booking_date")),
                _parse_date(r.get("last_spending_date")),
            )
            if d is not None
        ]
        if not dates:
            continue
        most_recent = max(dates)
        days = (today - most_recent).days
        if days < STALE_IMPORT_DAYS:
            continue
        since_date = most_recent + timedelta(days=1)
        items.append(
            {
                "id": f"import:portfolio:{pid}",
                "category": "import",
                "severity": "medium",
                "title": f"No new activity in {p['name']} for {days} days",
                "detail": (
                    f"Last imported {most_recent.isoformat()}. Upload "
                    f"transactions for {p['name']} from "
                    f"{since_date.isoformat()} onward to bring it up to date."
                ),
                "link_page": "importexport",
                "context": {
                    "portfolio_id": pid,
                    "portfolio_name": p["name"],
                    "account_type": p.get("account_type") or "brokerage",
                    "since_date": since_date.isoformat(),
                },
            }
        )
    return items


def check_data_quality(db: Any, today: date | None = None) -> list[dict]:
    """Summarize the Data Quality findings nobody has checked yet.

    A duplicate pair or suspicious row marked checked/snoozed on the
    Diagnostics page (ack id ``dq:{finding_key}``) no longer counts, so the
    item disappears once every finding has been looked at, and its detail
    says how many were already checked. Broker cash gaps (``dq:cash``, from
    ``services/broker_cash.py``) follow the same rule.
    """
    from portf_server.routers.analytics import (
        dq_duplicates,
        dq_reconciliation,
        dq_suspicious,
    )
    from portf_manager.services import broker_cash
    from portf_manager.services.action_item_acks import ack_is_active, list_acks

    acks = list_acks(db)

    def _open(findings: list[dict]) -> tuple[list[dict], int]:
        kept = [
            f for f in findings if not ack_is_active(acks.get(f"dq:{f['key']}"), today)
        ]
        return kept, len(findings) - len(kept)

    def _checked_note(n: int) -> str:
        return f" {n} already checked." if n else ""

    items = []

    dups, dups_checked = _open(dq_duplicates(db=db, api_key_info={})["duplicates"])
    if dups:
        likely = sum(1 for d in dups if d["label"] == "likely")
        items.append(
            {
                "id": "dq:duplicates",
                "category": "data_quality",
                "severity": "high" if likely else "medium",
                "title": f"{len(dups)} possible duplicate transaction(s) to review",
                "detail": (
                    f"{likely} likely, {len(dups) - likely} possible — review "
                    "before they distort cost basis." + _checked_note(dups_checked)
                ),
                "link_page": "diagnostics",
                "context": {
                    "count": len(dups),
                    "checked": dups_checked,
                    "tab": "dq",
                    "finding_ids": [f"dq:{d['key']}" for d in dups],
                },
            }
        )

    issues, issues_checked = _open(dq_suspicious(db=db, api_key_info={})["issues"])
    if issues:
        warnings = sum(1 for i in issues if i["severity"] == "warning")
        items.append(
            {
                "id": "dq:suspicious",
                "category": "data_quality",
                "severity": "high" if warnings else "medium",
                "title": f"{len(issues)} suspicious transaction pattern(s) to review",
                "detail": (
                    f"{warnings} warning(s) — zero prices, negative positions, "
                    "or price outliers." + _checked_note(issues_checked)
                ),
                "link_page": "diagnostics",
                "context": {
                    "count": len(issues),
                    "checked": issues_checked,
                    "tab": "dq",
                    "finding_ids": [f"dq:{i['key']}" for i in issues],
                },
            }
        )

    # The reconciliation prices every position: skip it without a figure.
    recon = (
        dq_reconciliation(db=db, api_key_info={})
        if broker_cash.has_any_figure(db)
        else {}
    )
    gaps, gaps_checked = _open(recon.get("cash_findings") or [])
    if gaps:
        fresh = [g for g in gaps if not g["stale"]]
        names = ", ".join(sorted({g["portfolio_name"] or "?" for g in gaps}))
        stale_note = (
            f" {len(gaps) - len(fresh)} broker figure(s) predate later trades."
            if len(fresh) < len(gaps)
            else ""
        )
        items.append(
            {
                "id": "dq:cash",
                "category": "data_quality",
                # A broker figure older than the latest trade never raises it.
                "severity": "high" if fresh else "medium",
                "title": (f"{len(gaps)} broker cash balance(s) differ from the ledger"),
                "detail": (
                    f"{names}: the implied cash is off from the broker's own "
                    "figure by more than max(€50, 1% of invested)."
                    + stale_note
                    + _checked_note(gaps_checked)
                ),
                "link_page": "diagnostics",
                "context": {
                    "count": len(gaps),
                    "checked": gaps_checked,
                    "tab": "dq",
                    "finding_ids": [f"dq:{g['key']}" for g in gaps],
                },
            }
        )

    return items


def check_price_update_failures(db: Any) -> list[dict]:
    """Flag the most recent price-update run if it had errors."""
    runs = db.get_price_update_runs(limit=1)
    if not runs:
        return []
    run = runs[0]
    if not run.get("error_count"):
        return []
    symbols = run.get("error_symbols") or []
    labels = []
    for sym in symbols:
        asset = db.get_asset_by_symbol(sym)
        labels.append(_name_code(asset.get("name") if asset else None, sym))
    return [
        {
            "id": f"errors:price-update:{run['id']}",
            "category": "errors",
            "severity": "high",
            "title": f"{run['error_count']} asset(s) failed to update prices",
            "detail": (
                f"Last run ({str(run.get('finished_at', ''))[:16]}): "
                + (", ".join(labels) if labels else "see Diagnostics for details")
            ),
            "link_page": "diagnostics",
            "context": {"run_id": run["id"], "symbols": symbols, "tab": "price"},
        }
    ]


def check_held_prices(db: Any) -> list[dict]:
    """One item per price the spike guard is holding back (price_guard.py)."""
    from portf_manager.services import price_guard

    items = []
    for held in price_guard.list_held_prices(db):
        asset = db.get_asset(held["asset_id"])
        if not asset:
            continue
        label = _name_code(asset.get("name"), asset["symbol"])
        prev_date = _parse_date(held.get("prev_date"))
        held_date = _parse_date(held.get("date"))
        days = max(1, (held_date - prev_date).days) if prev_date and held_date else 1
        ratio = held.get("ratio") or 0
        pct = (ratio - 1) * 100
        items.append(
            {
                "id": f"errors:price-held:{held['asset_id']}:{held.get('date')}",
                "category": "errors",
                "severity": "medium",
                "title": f"Price for {asset['name'] or asset['symbol']} held: "
                f"{pct:+.0f} % in {days} day(s)",
                "detail": (
                    f"{label}: fetched {held.get('price')} against the stored "
                    f"{held.get('prev_price')}. Not stored; it is confirmed by "
                    "tomorrow's fetch if it repeats, or store a manual price."
                ),
                "link_page": "diagnostics",
                "context": {
                    "asset_id": held["asset_id"],
                    "symbol": asset["symbol"],
                    "price": held.get("price"),
                    "prev_price": held.get("prev_price"),
                    "tab": "price",
                },
            }
        )
    return items


STALE_RESEARCH_DAYS = 90


def check_stale_research(db: Any, today: date | None = None) -> list[dict]:
    """Held assets with no research note in the last 90 days."""
    from portf_manager.positions import compute_positions

    from portf_manager.positions import self_managed_held_asset_ids
    from portf_server.routers.research import managed_portfolio_ids

    today = today or date.today()
    transactions = db.get_all_transactions()
    positions, _ = compute_positions(transactions)
    held_asset_ids = {aid for aid, pos in positions.items() if pos["quantity"] > 0}
    # research on a robo-advisor's picks is not the owner's job to refresh
    managed = managed_portfolio_ids(db)
    if managed:
        held_asset_ids &= self_managed_held_asset_ids(transactions, managed)
    if not held_asset_ids:
        return []

    latest_by_asset = {}
    for note in db.get_latest_research_notes():
        if note.get("asset_id") in held_asset_ids:
            latest_by_asset[note["asset_id"]] = note

    stale_labels = []
    stale_symbols = []
    for aid in held_asset_ids:
        note = latest_by_asset.get(aid)
        if note is None:
            asset = db.get_asset(aid) or {}
            symbol = asset.get("symbol", f"#{aid}")
            stale_labels.append(_name_code(asset.get("name"), symbol))
            stale_symbols.append(symbol)
            continue
        created = _parse_date(note.get("created_at"))
        if created is None or (today - created).days >= STALE_RESEARCH_DAYS:
            asset = db.get_asset(aid) or {}
            symbol = note.get("symbol", f"#{aid}")
            stale_labels.append(_name_code(asset.get("name"), symbol))
            stale_symbols.append(symbol)

    if not stale_symbols:
        return []
    order = sorted(range(len(stale_symbols)), key=lambda i: stale_symbols[i])
    return [
        {
            "id": "errors:stale-research",
            "category": "errors",
            "severity": "low",
            "title": (
                f"{len(stale_symbols)} "
                f"{'holding' if len(stale_symbols) == 1 else 'holdings'} "
                "without a research review "
                f"in {STALE_RESEARCH_DAYS}+ days"
            ),
            "detail": ", ".join(stale_labels[i] for i in order),
            "link_page": "research",
            "context": {"symbols": sorted(stale_symbols)},
        }
    ]


def check_goals_off_track(db: Any) -> list[dict]:
    """Savings goals whose projected value falls short of their target.

    An unmet goal whose target date has passed is reported as overdue (there
    is no monthly amount that still reaches it), the rest with the monthly
    contribution now required.
    """
    from portf_manager.services.goals import STATUS_OVERDUE, list_goals_with_progress

    items = []
    for g in list_goals_with_progress(db):
        # retirement goals are judged by the readiness verdict, not progress
        if g.get("on_track") or re.search(r"retire", g.get("name") or "", re.I):
            continue
        if g.get("status") == STATUS_OVERDUE:
            title = f"Goal \"{g['name']}\" is overdue"
            detail = (
                f"Target date {str(g['target_date'])[:10]} has passed with "
                f"{g['current_networth_eur']:,.0f} EUR of the "
                f"{g['target_amount_eur']:,.0f} EUR target reached. "
                f"Move the date, lower the target or mark it done by deleting it."
            )
        else:
            title = f"Goal \"{g['name']}\" is off track"
            detail = (
                f"Projected {g['projected_value_eur']:,.0f} EUR vs target "
                f"{g['target_amount_eur']:,.0f} EUR by {str(g['target_date'])[:10]}. "
                f"Required monthly contribution: "
                f"{g.get('required_monthly_eur') or 0:,.0f} EUR "
                f"(planned {g.get('monthly_contribution_eur') or 0:,.0f} EUR)."
            )
        items.append(
            {
                "id": f"goals:{g['id']}",
                "category": "goals",
                "severity": "medium",
                "title": title,
                "detail": detail,
                "link_page": "goals",
                "context": {"goal_id": g["id"]},
            }
        )
    return items


_BALANCE_SHEET_DUPLICATE_NOTE = (
    "a portfolio with this name exists; is this line still needed?"
)


def check_wealth_scenario(db: Any, today: date | None = None) -> list[dict]:
    """The primary wealth scenario when the real net worth has fallen behind it.

    Only the primary scenario is a plan to keep; the other saved scenarios
    are what-ifs and raise nothing.
    """
    from portf_manager.services import wealth_scenarios as ws

    rows = [r for r in db.get_wealth_scenarios() if r.get("is_primary")]
    if not rows:
        return []
    view = ws.scenario_view(rows[0], ws.current_net_worth(db), today)
    tr = view["tracking"]
    if tr["status"] != "behind":
        return []
    return [
        {
            "id": f"wealth_scenario:behind:{view['id']}",
            "category": "forecast",
            "severity": "medium",
            "title": f"Wealth plan \"{view['name']}\" is behind its likely range",
            "detail": (
                f"Net worth changed {tr['actual_change_eur']:+,.0f} EUR since "
                f"{tr['baseline_date']}; the plan expected "
                f"{tr['expected_change_eur']:+,.0f} EUR "
                f"(likely range {tr['expected_low_change_eur']:+,.0f} to "
                f"{tr['expected_high_change_eur']:+,.0f}). Check the assumptions "
                f"or re-baseline the scenario on the Wealth Simulator page."
            ),
            "link_page": "forecast",
            "context": {"scenario_id": view["id"]},
        }
    ]


def _stale_line_detail(line: dict) -> str:
    """Plain-language reason and next step for a stale balance-sheet line.

    The line's own ``note`` is a short label on the Net Worth page; an Action
    Item needs a sentence a reader can act on, without internal source names.

    Args:
        line: One line from ``build_balance_sheet``.

    Returns:
        The detail text.
    """
    source = line.get("source")
    note = line.get("note") or ""
    as_of = line.get("as_of")
    max_age = line.get("max_age_days")
    since = f"from {as_of}" if as_of else "undated"
    if source == "cash_ledger":
        if (line.get("amount_eur") or 0) < 0:
            return (
                "The cash worked out from this account's transactions is below "
                "zero, which a broker account cannot hold: a deposit is probably "
                "missing. Import the missing deposits; until then this cash is "
                "left out of net worth."
            )
        return (
            "This cash is worked out from the account's transactions, and the "
            f"newest one is {since} (checked after {max_age} days). Import the "
            "latest statement if anything happened since; if nothing did, "
            "mark this item done."
        )
    if source == "bank_statement":
        if line.get("amount_eur") is None:
            return (
                "None of this account's imported statements has a balance, so it "
                "is left out of net worth. Import a statement that includes the "
                "balance column."
            )
        return (
            f"The newest balance is {since} (checked after {max_age} days). "
            "Import a recent statement."
        )
    if source == "positions":
        text = (
            f"The oldest price for these holdings is {since}; prices refresh "
            "with the daily price update."
        )
        if not note:
            return text
        note = note.replace(" unpriced", " without a price")
        return f"{text} {note[0].upper()}{note[1:]}."
    if source == "account_valuation":
        if "never fetched" in note and not as_of:
            return (
                "This account's value has never been fetched from the "
                "provider. Check the account's provider settings."
            )
        text = f"The value fetched from the provider is {since}."
        return f"{text} {note[0].upper()}{note[1:]}." if note else text
    if source == "manual":
        when = f"on {as_of}" if as_of else "without a date"
        text = (
            f"You last updated this value {when} (checked after {max_age} "
            "days). Update it on the Net Worth page."
        )
        return f"{text} Note: {note}" if note else text
    return note or f"Last updated {since}."


def check_balance_sheet_freshness(db: Any, today: date | None = None) -> list[dict]:
    """Balance-sheet lines whose data is too old, and manual duplicates."""
    from portf_manager.services import balance_sheet

    items = []
    for group in balance_sheet.build_balance_sheet(db, today)["groups"]:
        for line in group["lines"]:
            note = line.get("note") or ""
            if line["stale"]:
                age = line.get("age_days")
                if line["source"] == "bank_statement" and line["amount_eur"] is None:
                    title = f"{line['label']} has no balance"
                elif isinstance(age, (int, float)):
                    title = f"{line['label']} is {int(age)} days old"
                else:
                    title = f"{line['label']} has no usable date"
                items.append(
                    {
                        "id": f"balance_sheet_stale:{line['id']}",
                        "category": "networth",
                        "severity": "low" if line["source"] == "manual" else "medium",
                        "title": title,
                        "detail": _stale_line_detail(line),
                        "link_page": "networth",
                        "context": {"line_id": line["id"]},
                    }
                )
            if line["source"] == "manual" and _BALANCE_SHEET_DUPLICATE_NOTE in note:
                items.append(
                    {
                        "id": f"balance_sheet_duplicate:{line['id']}",
                        "category": "networth",
                        "severity": "low",
                        "title": f"{line['label']} may duplicate a portfolio",
                        "detail": _BALANCE_SHEET_DUPLICATE_NOTE,
                        "link_page": "networth",
                        "context": {"line_id": line["id"]},
                    }
                )
    return items


def check_mortgage_payment(db: Any, today: date | None = None) -> list[dict]:
    """One item per loan whose latest complete month's debit differs.

    Compares the schedule with the bank debits in the loan's category; a
    changed payment usually means the rate was revised, so the loan's rate and
    balance need updating.
    """
    from portf_manager.services import mortgage

    today = today or date.today()
    items = []
    for loan in db.get_loans():
        try:
            recon = mortgage.reconciliation(db, loan, today)
            row = mortgage.latest_complete_row(recon)
        except Exception:
            logging.getLogger(__name__).exception(
                "Mortgage reconciliation failed for loan %s", loan.get("id")
            )
            continue
        if not row or row["status"] != "differs":
            continue
        items.append(
            {
                "id": f"mortgage:payment-differs:{loan['id']}",
                "category": "networth",
                "severity": "medium",
                "title": (
                    "Mortgage payment differs from the schedule: update the rate "
                    "and balance"
                ),
                "detail": (
                    f"{loan['name']}: {row['month']} the bank shows "
                    f"{row['actual_eur']:.2f} against {row['scheduled_eur']:.2f} "
                    "scheduled." + (f" {recon['hint']}." if recon.get("hint") else "")
                ),
                "link_page": "loans",
                "context": {
                    "loan_id": loan["id"],
                    "month": row["month"],
                    "difference_eur": row["difference_eur"],
                },
            }
        )
    return items


def check_retirement_readiness(db: Any) -> list[dict]:
    """The base-case retirement verdict, when it is not on track."""
    from portf_manager.services import retirement

    result = retirement.readiness(db)
    if result["status"] == "needs_setup":
        return [
            {
                "id": "retirement_readiness",
                "category": "retirement",
                "severity": "low",
                "title": "Retirement plan needs setup",
                "detail": (
                    "Enter your birth date on the Net Worth page to get a "
                    "readiness verdict"
                ),
                "link_page": "networth",
                "context": {},
            }
        ]
    if result["status"] != "ok":
        return []
    base = result["scenarios"][0]
    labels = {"short": ("Short", "medium"), "at_risk": ("At risk", "high")}
    if base["verdict"] not in labels:
        return []
    label, severity = labels[base["verdict"]]
    return [
        {
            "id": "retirement_readiness",
            "category": "retirement",
            "severity": severity,
            "title": f"Retirement at {base['retirement_age']}: {label}",
            "detail": (
                f"Money lasts until age {base['lasts_until_age']} on the base case"
            ),
            "link_page": "networth",
            "context": {"verdict": base["verdict"]},
        }
    ]


def check_allocation(db: Any, today=None) -> list[dict]:
    """Idle cash, a low cash buffer, or allocation targets that cannot be used."""
    from portf_manager.services import allocator, rebalance_planner
    from portf_manager.services import deployable as deployable_mod

    items: list[dict] = []
    # targets first and always: they do not depend on the deployable status
    targets = rebalance_planner.merge_targets(db, None)
    detail = None
    # no targets at all means the feature is not set up: nothing to complete
    reasons = allocator.check_targets(targets, {"allocations": []}) if targets else []
    if targets and not reasons:
        try:
            before = rebalance_planner.compute_before_state(db, None, None)[0]
            reasons = allocator.check_targets(targets, before)
        except Exception as exc:
            detail = f"could not read current holdings: {exc}"
    if reasons:
        detail = "; ".join(reasons)
    if detail:
        items.append(
            {
                "id": "allocate:targets_incomplete",
                "category": "allocate",
                "severity": "low",
                "title": "Allocation targets are incomplete",
                "detail": detail,
                "link_page": "assets",
                "context": {},
            }
        )
    result = deployable_mod.deployable_cached(db, today=today)
    if result.get("status") in ("insufficient_data", "unknown"):
        return items
    buf = result.get("buffer") or {}
    status = buf.get("status")
    if status == "idle":
        excess = buf["months"] - buf["max_months"]
        items.append(
            {
                "id": "allocate:idle_cash",
                "category": "allocate",
                "severity": "low",
                "title": (
                    f"Idle cash: {excess:.1f} months of spending above the "
                    "buffer ceiling"
                ),
                "detail": f"About {buf['idle_eur']:,.0f} EUR could be invested",
                "link_page": "assets",
                "context": {"idle_eur": buf["idle_eur"]},
            }
        )
    elif status == "rebuild":
        items.append(
            {
                "id": "allocate:buffer_low",
                "category": "allocate",
                "severity": "medium",
                "title": f"Cash buffer below {buf['min_months']:g} months",
                "detail": (
                    f"{buf['months']:.1f} months of household spending in cash "
                    "after the tax reserve; nothing is deployable until it is "
                    f"back at {buf['target_months']:g}"
                ),
                "link_page": "assets",
                "context": {"months": buf["months"]},
            }
        )
    return items


def check_decision_reviews(db: Any, today: date | None = None) -> list[dict]:
    """Open journal decisions whose review date has passed."""
    today = today or date.today()
    items = []
    for d in db.get_decisions(status="open"):
        due = _parse_date(d.get("review_on"))
        if due is None or due > today:
            continue
        where = f" on {d['symbol']}" if d.get("symbol") else ""
        detail = f"Decided {d['decided_on']}{where}: review what happened"
        if d.get("price_at_decision") and d.get("asset_id"):
            latest = db.get_latest_price(d["asset_id"])
            if latest and float(d["price_at_decision"]):
                move = (
                    (float(latest["price"]) - float(d["price_at_decision"]))
                    / float(d["price_at_decision"])
                    * 100
                )
                detail += f"; price {move:+.1f}% since then"
        items.append(
            {
                "id": f"decision:review:{d['id']}",
                "category": "decisions",
                "severity": "medium",
                "title": f"Review your decision: {d['title']}",
                "detail": detail + ".",
                "link_page": "decisions",
                "context": {"decision_id": d["id"], "symbol": d.get("symbol")},
            }
        )
    return items


def check_price_alerts(db: Any) -> list[dict]:
    """Watchlist buy-zone hits and price-target crossings."""
    from portf_server.routers.research import compute_price_target_alerts
    from portf_server.routers.watchlist import check_watchlist_alerts

    items = []
    watch_items: dict[str, dict] = {}
    for a in check_watchlist_alerts(db=db, api_key_info={})["alerts"]:
        item = {
            "id": f"watchlist:{a['symbol']}",
            "category": "watchlist",
            "severity": "medium",
            "title": f"{_name_code(a.get('name'), a['symbol'])} dropped into its buy zone",
            "detail": (f"Price {a['price']} at or below buy-below {a['buy_below']}."),
            "link_page": "watchlist",
            "context": {"symbol": a["symbol"], "triggers": ["BUY"]},
        }
        items.append(item)
        watch_items[a["symbol"].upper()] = item

    for a in compute_price_target_alerts(db):
        triggers = ", ".join(t["type"] for t in a["triggers"])
        # one row per symbol: a watchlist hit that also crossed its research
        # target is the same signal twice, so fold the target into that row
        twin = watch_items.get(a["symbol"].upper())
        if twin is not None:
            twin["detail"] += f" Also crossed its research target ({triggers})."
            continue
        since = min(t["first_seen"] for t in a["triggers"])
        since_tag = f" Since {since}." if since < date.today().isoformat() else ""
        items.append(
            {
                "id": f"research:{a['symbol']}",
                "category": "watchlist",
                "severity": "medium",
                "title": (
                    f"{_name_code(a.get('name'), a['symbol'])} crossed a "
                    f"price target ({triggers})"
                ),
                "detail": (
                    f"Currently held: {a['quantity']} units, unrealised P&L "
                    f"{a['unrealized_pnl']} ({a['unrealized_pnl_pct']}%)."
                    f"{since_tag}"
                ),
                "link_page": "research",
                "context": {
                    "symbol": a["symbol"],
                    "triggers": [t["type"] for t in a["triggers"]],
                    "since": since,
                },
            }
        )
    return items


# A budget line has to miss plan by BOTH of these before it's worth a nudge --
# a percentage alone spams on small lines, an absolute alone spams on large
# ones. "Miss" means over plan on a cost, short of plan on a contribution.
BUDGET_OVERRUN_PCT = budget_service.OVERRUN_PCT
BUDGET_OVERRUN_EUR = budget_service.OVERRUN_EUR

# Share of a month's spending that can sit outside the budget before the budget
# stops describing reality.
BUDGET_UNBUDGETED_SHARE = 0.15


def _budget_pace_items(summary: dict, overrun_ids: set) -> list[dict]:
    """Cost lines heading past their limit before the month is out.

    One item per line and month (``budget:pace:<line>:<YYYY-MM>``), low
    severity, using the overrun check's thresholds on the *projected* overage.
    A line the overrun check already flags for this month gets no pace item:
    one nudge per line, and the overrun is the stronger one. No pace exists for
    a month with nothing imported, so there is nothing to flag then.
    """
    items = []
    for section in summary["sections"]:
        if not section["favourable_when_under"]:
            continue
        for line in section["lines"]:
            pace = line.get("pace")
            if not pace or not pace.get("meaningful_overshoot"):
                continue
            if f"budget:line:{line['line_id']}" in overrun_ids:
                continue
            projected = pace["projected_month_end_eur"]
            limit = pace["limit_eur"]
            items.append(
                {
                    "id": f"budget:pace:{line['line_id']}:{pace['month']}",
                    "category": "budget",
                    "severity": "low",
                    "title": f"On pace to exceed {line['label']}",
                    "detail": (
                        f"{pace['actual_to_date_eur']:,.0f} EUR spent so far "
                        f"(data through {pace['data_through']}); the month is "
                        f"heading for {projected:,.0f} EUR against "
                        f"{limit:,.0f} EUR available "
                        f"({pace['projected_over_eur']:,.0f} EUR over) in "
                        f"budget \"{summary['budget_name']}\"."
                    ),
                    "link_page": "budget",
                    "context": {
                        "budget_id": summary["budget_id"],
                        "line_id": line["line_id"],
                        "ref_key": line["ref_key"],
                        "month": pace["month"],
                        "label": line["label"],
                        "projected_over_eur": pace["projected_over_eur"],
                    },
                }
            )
    return items


def check_budget_overruns(db: Any) -> list[dict]:
    """Lines over plan, and spending the active budget doesn't cover.

    Silent when there is no active budget — an unused feature shouldn't nag.
    """
    from portf_server.routers.budgets import get_budget_summary

    from portf_manager.services.budget import months_without_activity

    summary = get_budget_summary(db=db, api_key_info={})
    if not summary:
        return []
    # Nothing imported for this month yet, so every line reads as zero actual:
    # costs look heroically under plan and contributions look behind. That is
    # a missing statement, not a budgeting problem, and flagging it every
    # month-start would train the user to ignore this whole category.
    if months_without_activity(summary):
        return []

    items = []
    for section in summary["sections"]:
        # Costs are worth flagging when they run over; contributions when they
        # fall short. Income is neither — a light month there is a goals
        # question, already covered by check_goals_off_track.
        if section["key"] == "income":
            continue
        for line in section["lines"]:
            # variance_eur is signed so negative is always the bad direction,
            # whichever way round the section reads.
            missed = -line["variance_eur"]
            pct = line.get("variance_pct")
            if missed < BUDGET_OVERRUN_EUR or pct is None or -pct < BUDGET_OVERRUN_PCT:
                continue
            if section["favourable_when_under"]:
                title = f"Over budget on {line['label']}"
                detail = (
                    f"{line['actual_total']:,.0f} EUR spent this month vs "
                    f"{line.get('available_total', line['planned_total']):,.0f} "
                    f"EUR available "
                    f"({missed:,.0f} EUR over)"
                )
            else:
                title = f"Behind plan on {line['label']}"
                detail = (
                    f"{line['actual_total']:,.0f} EUR contributed this month vs "
                    f"{line['planned_total']:,.0f} EUR planned "
                    f"({missed:,.0f} EUR short)"
                )
            items.append(
                {
                    "id": f"budget:line:{line['line_id']}",
                    "category": "budget",
                    "severity": "medium",
                    "title": title,
                    "detail": f"{detail} in budget \"{summary['budget_name']}\".",
                    "link_page": "budget",
                    "context": {
                        "budget_id": summary["budget_id"],
                        "line_id": line["line_id"],
                        "ref_key": line["ref_key"],
                    },
                }
            )

    items.extend(_budget_pace_items(summary, {i["id"] for i in items}))

    spending = next(s for s in summary["sections"] if s["key"] == "spending")
    unbudgeted_total = sum(u["actual_total"] for u in spending["unbudgeted"])
    if (
        spending["actual_total"] > 0
        and unbudgeted_total / spending["actual_total"] > BUDGET_UNBUDGETED_SHARE
    ):
        top = ", ".join(u["label"] for u in spending["unbudgeted"][:3])
        items.append(
            {
                "id": "budget:unbudgeted",
                "category": "budget",
                "severity": "low",
                "title": f"{unbudgeted_total:,.0f} EUR of spending isn't budgeted",
                "detail": (
                    f"{unbudgeted_total / spending['actual_total'] * 100:.0f}% of "
                    f"this month's spending falls outside budget "
                    f"\"{summary['budget_name']}\". Largest: {top}."
                ),
                "link_page": "budget",
                "context": {"budget_id": summary["budget_id"]},
            }
        )

    return items


def check_fund_exposure(db: Any) -> list[dict]:
    """Funds that cannot be seen through, and funds holding the same thing."""
    from portf_manager.services import exposure as exposure_service

    result = exposure_service.compute_exposure(db)
    coverage = result.get("coverage", {})
    items: list[dict] = []

    for fund in coverage.get("unprofiled", []):
        items.append(
            {
                "id": f"exposure:profile:{fund['asset_id']}",
                "category": "exposure",
                "severity": "medium",
                "title": (
                    f"{_name_code(fund.get('name'), fund['symbol'])} has no "
                    f"look-through profile"
                ),
                "detail": (
                    f"{fund['value_eur']:,.0f} EUR is unclassified, so sector, "
                    f"region and currency exposure all understate it. Set its "
                    f"benchmark on the Analytics page."
                ),
                "link_page": "analytics",
                "context": {"asset_id": fund["asset_id"], "symbol": fund["symbol"]},
            }
        )

    for fund in coverage.get("stale_profiles", []):
        items.append(
            {
                "id": f"exposure:stale:{fund['asset_id']}",
                "category": "exposure",
                "severity": "low",
                "title": (
                    f"{_name_code(fund.get('name'), fund['symbol'])} profile is "
                    f"over a year old"
                ),
                "detail": (
                    f"Its index weights are as of {fund.get('as_of')}. Index "
                    f"weights drift a few points a year — refresh when convenient."
                ),
                "link_page": "analytics",
                "context": {"asset_id": fund["asset_id"], "symbol": fund["symbol"]},
            }
        )

    groups = exposure_service.find_fund_overlaps(
        result.get("funds", []), result.get("total_value_eur", 0.0)
    )
    for group in groups:
        # Nesting is a legitimate tilt, so only same-exposure groups are nudges.
        if group["kind"] != "consolidation_candidate":
            continue
        ids = ",".join(str(m["asset_id"]) for m in group["members"])
        names = " + ".join(m["name"] for m in group["members"])
        transfer = (
            " They are both funds, so a traspaso can merge them without "
            "realising a gain."
            if group["transferable"]
            else ""
        )
        items.append(
            {
                "id": f"exposure:overlap:{ids}",
                "category": "exposure",
                "severity": "low",
                "title": f"{names} hold the same exposure",
                "detail": (
                    f"{group['reason']} Combined "
                    f"{group['combined_value_eur']:,.0f} EUR "
                    f"({group['combined_pct']}% of the portfolio).{transfer}"
                ),
                "link_page": "analytics",
                "context": {"asset_ids": [m["asset_id"] for m in group["members"]]},
            }
        )

    return items


RECURRING_PRICE_RISE_PCT = 10.0
RECURRING_PRICE_RECENT_DAYS = 45
TRANSFER_REVIEW_DAYS = 90
TRANSFER_SETTLE_DAYS = 3
BOOKING_BANK_LEG_MIN = 100


def check_recurring_charges(db: Any, today: date | None = None) -> list[dict]:
    """Recurring charges that didn't arrive, and recent price rises.

    "Missed" only fires once a statement covering the due date is imported
    (see services.recurring), so a late import never looks like a cancelled
    subscription. Price drops aren't worth a nag.
    """
    from portf_manager.services.recurring import load_recurring

    today = today or date.today()
    items = []
    for s in load_recurring(db):
        key = f"{s.portfolio_id}:{s.merchant}"
        context = {"portfolio_id": s.portfolio_id, "merchant": s.merchant}
        if s.resolution_stale:
            items.append(
                {
                    "id": f"recurring:returned:{key}:{s.last_date}",
                    "category": "spending",
                    "severity": "low",
                    "title": (
                        f"Charge from {s.merchant} arrived although it was "
                        f"marked {s.resolution['status'].replace('_', ' ')}"
                    ),
                    "detail": (
                        f"{s.last_amount:,.2f} {s.currency} on {s.last_date}; "
                        f"it was marked {s.resolution['status'].replace('_', ' ')} "
                        f"after the charge of {s.resolution['since']}. Clear the "
                        f"mark if the subscription is back."
                    ),
                    "link_page": "spending",
                    "context": context,
                }
            )
        if s.status == "missed":
            items.append(
                {
                    "id": f"recurring:missed:{key}:{s.next_expected}",
                    "category": "spending",
                    "severity": "medium",
                    "title": f"Expected charge from {s.merchant} didn't arrive",
                    "detail": (
                        f"Usually {s.typical_amount:,.2f} {s.currency} every "
                        f"{s.cadence.removesuffix('ly')}, due around "
                        f"{s.next_expected}. Cancelled, or paid another way?"
                    ),
                    "link_page": "spending",
                    "context": context,
                }
            )
            continue
        recent = (
            today - date.fromisoformat(s.last_date)
        ).days <= RECURRING_PRICE_RECENT_DAYS
        if (
            s.status == "active"
            and recent
            and s.price_change_pct is not None
            and s.price_change_pct >= RECURRING_PRICE_RISE_PCT
        ):
            items.append(
                {
                    "id": f"recurring:price:{key}:{s.last_date}",
                    "category": "spending",
                    "severity": "low",
                    "title": f"{s.merchant} went up {s.price_change_pct:.0f}%",
                    "detail": (
                        f"Last charge {s.last_amount:,.2f} {s.currency} on "
                        f"{s.last_date}, up from the usual "
                        f"{s.typical_amount:,.2f}."
                    ),
                    "link_page": "spending",
                    "context": context,
                }
            )
    return items


# Only charges this recent raise an item; older ones stay on the Spending page.
ANOMALY_ITEM_DAYS = 14
ANOMALY_ITEM_MAX = 8


def check_spending_anomalies(db: Any, today: date | None = None) -> list[dict]:
    """Unusual recent charges (low severity, newest first, capped).

    The ids come from ``spending_insights.find_anomalies`` and are stable, so
    the stored check/snooze state applies. Rows the user marked one-off are
    never flagged, which is how an item is made to go away for good.
    """
    from portf_manager.services import exposure, spending_insights

    from portf_manager.services.action_item_acks import ack_is_active, list_acks

    today = today or date.today()
    found = spending_insights.load_anomalies(
        db, exposure._default_fx, today, ANOMALY_ITEM_DAYS
    )
    # The cap counts only items nobody has checked or snoozed: with the filter
    # after it, eight acknowledged items would hide every newer one. Checked
    # and snoozed items are still returned (after the open ones, outside the
    # cap) so the "all" view can show them.
    acks = list_acks(db)
    open_items, acked_items = [], []
    for a in found["items"]:
        (acked_items if ack_is_active(acks.get(a["id"]), today) else open_items).append(
            a
        )
    items = []
    for a in open_items[:ANOMALY_ITEM_MAX] + acked_items:
        title = {
            "large_charge": f"Unusually large charge at {a['merchant']}",
            "new_merchant": f"Large charge from a new merchant: {a['merchant']}",
            "category_spike": f"{a['category']} spending well above normal",
            "possible_duplicate": f"Possible double charge at {a['merchant']}",
        }[a["kind"]]
        items.append(
            {
                "id": a["id"],
                "category": "spending",
                "severity": "low",
                "title": title,
                "detail": a["detail"],
                "link_page": "spending",
                "context": {
                    "kind": a["kind"],
                    "date": a["date"],
                    "transaction_ids": a["transaction_ids"],
                },
            }
        )
    return items


def check_uncategorized_spending(db: Any, today: date | None = None) -> list[dict]:
    """The last complete month has too much spending without a category.

    Raised when uncategorised outflows are above 5% of that month's spending or
    above 500 EUR. A month with no imports, or one the data stops short of, is
    never judged. The id carries the month (``spending:uncategorized:<YYYY-MM>``)
    so checking one month does not hide a later one; the detail names the
    biggest groups.
    """
    from portf_manager.services import (
        exposure,
        spending_insights,
        spending_uncategorized,
    )

    today = today or date.today()
    first = spending_insights.shift_month(today.strftime("%Y-%m"), -13)
    rows = spending_insights.load_rows(
        db, exposure._default_fx, start_date=f"{first}-01"
    )
    month = spending_uncategorized.last_complete_month(rows, today)
    if month is None:
        return []
    tree = {r["name"]: r for r in db.list_spending_categories_tree()}
    figures = spending_uncategorized.month_figures(rows, tree, month)
    share = figures["share_pct"] or 0.0
    if not (
        share > spending_uncategorized.SHARE_ALERT_PCT
        or figures["total_eur"] > spending_uncategorized.TOTAL_ALERT_EUR
    ):
        return []
    queue = spending_uncategorized.build_queue(rows, tree, today, limit=3, months=3)
    top = ", ".join(
        f"{g['merchant']} ({g['total_eur']:,.0f} EUR)"
        for g in queue["groups"]
        if g["direction"] == "out"
    )
    return [
        {
            "id": f"spending:uncategorized:{month}",
            "category": "spending",
            "severity": "low",
            "title": (
                f"{figures['total_eur']:,.0f} EUR of {month} spending has no category"
            ),
            "detail": (
                f"{figures['count']} outflow(s), {share:.0f}% of the month's "
                "spending, are uncategorised: the comparisons are less reliable."
                + (f" Biggest: {top}." if top else "")
            ),
            "link_page": "spending",
            "context": {
                "month": month,
                "count": figures["count"],
                "total_eur": figures["total_eur"],
                "share_pct": figures["share_pct"],
            },
        }
    ]


def check_unmatched_pattern_transfers(db: Any, today: date | None = None) -> list[dict]:
    """Rows flagged as transfers by a pattern whose other leg never showed up.

    Rows newer than ``TRANSFER_SETTLE_DAYS`` are skipped (the other side may
    simply not be imported yet); rows older than ``TRANSFER_REVIEW_DAYS`` are
    not worth a nag any more.
    """
    today = today or date.today()
    rows = db.list_spending_transactions(
        is_transfer=True,
        transfer_linked=False,
        start_date=(today - timedelta(days=TRANSFER_REVIEW_DAYS)).isoformat(),
        end_date=(today - timedelta(days=TRANSFER_SETTLE_DAYS)).isoformat(),
    )
    items = []
    for row in rows:
        if row.get("transfer_source") != "pattern":
            continue
        items.append(
            {
                "id": f"transfer:unmatched:{row['id']}",
                "category": "spending",
                "severity": "low",
                "title": f"Transfer without a matching leg: {row['description']}",
                "detail": (
                    f"{row['amount']:,.2f} {row['currency']} on {row['date']} "
                    "looks like a transfer, but no matching deposit or "
                    "withdrawal was found. Import the other account, or mark "
                    "it as a normal payment."
                ),
                "link_page": "spending",
                "context": {"spending_id": row["id"]},
            }
        )
    return items


def check_bookings_without_bank_leg(db: Any, today: date | None = None) -> list[dict]:
    """Recent deposits/withdrawals with no bank-side row, despite fresh imports.

    Fires only when every bank account that was active in the review window
    has been imported past the booking date plus the settle days, so a bank
    statement that simply has not been loaded yet stays quiet.
    """
    today = today or date.today()
    window_start = (today - timedelta(days=TRANSFER_REVIEW_DAYS)).isoformat()
    # Latest imported row per bank account that has any row in the window.
    latest = {}
    for p in db.get_all_portfolios():
        if p.get("account_type") != "bank":
            continue
        rows = db.list_spending_transactions(
            portfolio_id=p["id"], start_date=window_start
        )
        if rows:
            latest[p["id"]] = max(r["date"] for r in rows)
    if not latest:
        return []
    linked = db.list_claimed_booking_ids()
    items = []
    for b in db.get_all_bookings():
        if b["amount"] < BOOKING_BANK_LEG_MIN or b["date"] < window_start:
            continue
        if b["id"] in linked:
            continue
        cutoff = (
            date.fromisoformat(b["date"]) + timedelta(days=TRANSFER_SETTLE_DAYS)
        ).isoformat()
        if not all(last > cutoff for last in latest.values()):
            continue
        items.append(
            {
                "id": f"transfer:no-bank-leg:{b['id']}",
                "category": "spending",
                "severity": "medium",
                "title": (
                    f"{b['action']} of {b['amount']:,.2f} {b['currency']} has "
                    "no bank-side transaction"
                ),
                "detail": (
                    f"Booked on {b['date']}, but none of your bank accounts "
                    "shows a matching transfer even though they are imported "
                    "past that date. Link it by hand, or the money may have "
                    "come from an account that is not tracked."
                ),
                "link_page": "spending",
                "context": {"booking_id": b["id"]},
            }
        )
    return items


_SEVERITY_ORDER = {"high": 0, "medium": 1, "low": 2}

# Every registered check, run independently by get_action_items(). A
# module-level tuple so checks_for_tests() and the aggregator read one
# definition instead of two copies drifting apart.
_CHECKS = (
    check_stale_imports,
    check_data_quality,
    check_price_update_failures,
    check_held_prices,
    check_stale_research,
    check_goals_off_track,
    check_balance_sheet_freshness,
    check_retirement_readiness,
    check_mortgage_payment,
    check_wealth_scenario,
    check_allocation,
    check_price_alerts,
    check_budget_overruns,
    check_fund_exposure,
    check_recurring_charges,
    check_spending_anomalies,
    check_uncategorized_spending,
    check_unmatched_pattern_transfers,
    check_bookings_without_bank_leg,
    check_decision_reviews,
    check_year_end_tax,
    check_foreign_assets,
    check_position_caps,
    check_month_close_ready,
    check_pdt_reconcile,
    check_utility_bills,
)


def checks_for_tests() -> list:
    """The registered checks, exposed so a test can assert one is wired in."""
    return list(_CHECKS)


def get_action_items(db: Any) -> list[dict]:
    """Run every check independently; one failure doesn't take down the rest."""
    import logging

    from contextlib import nullcontext

    logger = logging.getLogger(__name__)
    items = []
    # The checks are thousands of small reads; one shared connection saves
    # re-reading the schema on each (about 7 s down to under 2 s on a real DB).
    reuse = getattr(db, "reuse_connection", None)
    with reuse() if callable(reuse) else nullcontext():
        for check in _CHECKS:
            try:
                items.extend(check(db))
            except Exception:
                logger.exception(f"Action-items check {check.__name__} failed")
    items.sort(key=lambda i: _SEVERITY_ORDER.get(i["severity"], 99))
    return items


def action_items_report(
    db: Any,
    status: str = "open",
    today: date | None = None,
    grouped: bool = False,
) -> dict:
    """The items with their follow-up state, plus the counts and stored acks.

    Args:
        db: Database.
        status: ``open`` keeps only items nobody has checked or snoozed;
            ``all`` returns every item annotated with its ``status``/``ack``.
        today: Injectable clock, decides whether a snooze has expired and
            feeds the priority's urgency.
        grouped: Fold families of 3+ open items into ``group:<family>``
            entries and sort by ``priority``; adds ``top`` (the first 5 open
            entries) and ``summary.open_entries``. Without it the list keeps
            its check order and only gains ``priority`` on each item.

    Returns:
        ``{"items", "summary", "acks"}`` (plus ``top`` when grouped); every
        item carries ``family`` (None in no family) —
        ``summary`` counts every single item (not just the returned ones and
        never a group), ``acks`` is the whole stored map so a client can also
        apply it to findings it computes itself.
    """
    from portf_manager.services.action_item_acks import (
        annotate_items,
        list_acks,
        summarize_items,
    )

    if status not in ("open", "all"):
        raise ValueError("status must be 'open' or 'all'")
    day = today or date.today()
    acks = list_acks(db)
    items = annotate_items(get_action_items(db), acks, today)
    for item in items:
        item["priority"] = action_item_groups.priority(item, day)
        # every item names its family (None when in none), so a client can
        # filter singles the same way it filters a group's children
        item["family"] = action_item_groups.family_of(item)
    summary = summarize_items(items)
    if status == "open":
        items = [i for i in items if i["status"] == "open"]
    report = {"items": items, "summary": summary, "acks": acks}
    if grouped:
        entries = action_item_groups.sort_by_priority(
            action_item_groups.fold(items, day)
        )
        report["items"] = entries
        open_entries = [e for e in entries if e["status"] == "open"]
        report["top"] = open_entries[: action_item_groups.TOP_N]
        summary["open_entries"] = len(open_entries)
    return report


def open_family_item_ids(db: Any, family: str, today: date | None = None) -> list[str]:
    """Ids of the currently open items of one family (what a group ack hits).

    Args:
        db: Database.
        family: A family name from ``action_item_groups.FAMILY_TITLES``.
        today: Injectable clock for snooze expiry.

    Raises:
        ValueError: ``family`` is not a known family.
    """
    if family not in action_item_groups.FAMILY_TITLES:
        raise ValueError(f"unknown action-item family: {family}")
    report = action_items_report(db, status="open", today=today)
    return [
        i["id"] for i in report["items"] if action_item_groups.family_of(i) == family
    ]
