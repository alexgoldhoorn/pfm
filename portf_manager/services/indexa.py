"""Indexa Capital account valuations and cash fees.

Positions computed from transactions can lag the broker; for Indexa accounts the
API's own total is the better figure, so it is stored (with its date) in
``account_valuations`` and the balance sheet prefers it while it is fresh.

Indexa also charges its management and custody fees straight from the account's
cash. No trade or transfer import carries them, so the same refresh books them
as Withdrawal bookings (the MyInvestor platform-fee convention); without them
the implied cash in Diagnostics drifts above the cash Indexa reports.
"""

import json
import logging
from datetime import date, datetime
from typing import Any, Optional
from urllib.request import Request, urlopen

logger = logging.getLogger(__name__)

BASE_URL = "https://api.indexacapital.com"
TIMEOUT_SECONDS = 15


def _get(path: str, token: str) -> dict:
    """GET *path* from the Indexa API and decode the JSON body.

    The only network call in this module; tests replace it.

    Args:
        path: Path starting with ``/``.
        token: Indexa API token.

    Returns:
        The decoded JSON response.
    """
    request = Request(BASE_URL + path, headers={"X-AUTH-TOKEN": token})
    with urlopen(request, timeout=TIMEOUT_SECONDS) as response:
        return json.loads(response.read().decode("utf-8"))


def fetch_portfolio(account_ref: str, token: str) -> dict:
    """Fetch an account's current value, cash and the date they refer to.

    Args:
        account_ref: Indexa account number.
        token: Indexa API token.

    Returns:
        ``{"value": float, "cash": float, "as_of": "YYYY-MM-DD"}``.

    Raises:
        KeyError: If the response has no ``portfolio.total_amount``.
    """
    data = _get(f"/accounts/{account_ref}/portfolio", token)
    portfolio = data["portfolio"]
    stamp = data.get("date") or portfolio.get("date")
    return {
        "value": float(portfolio["total_amount"]),
        "cash": float(portfolio.get("cash_amount") or 0.0),
        "as_of": str(stamp)[:10] if stamp else date.today().isoformat(),
    }


# Cash movements that are charges or small corrections, not trades or
# transfers. Matched as substrings of the upper-cased ``operation_type``
# (e.g. a management-fee charge, a custody charge, a fund rounding difference).
FEE_OPERATION_MARKERS = ("COMISION", "COMISIÓN", "CUSTODIA", "GASTO", "REDONDEO")


def is_fee_operation(operation_type: str) -> bool:
    """Whether an Indexa cash movement label is a fee or rounding correction.

    Args:
        operation_type: Indexa's ``operation_type`` (API) or ``Movimiento``
            (CSV) label.

    Returns:
        True for management/custody fee charges and rounding differences.
    """
    label = (operation_type or "").upper()
    return any(marker in label for marker in FEE_OPERATION_MARKERS)


def fetch_cash_transactions(account_ref: str, token: str) -> list[dict]:
    """Fetch every cash movement of an account.

    Args:
        account_ref: Indexa account number.
        token: Indexa API token.

    Returns:
        The API's list of cash movements.

    Raises:
        ValueError: If the response is not a list.
    """
    data = _get(f"/accounts/{account_ref}/cash-transactions", token)
    if not isinstance(data, list):
        raise ValueError("cash-transactions response is not a list")
    return data


def fee_bookings(cash_transactions: list[dict]) -> list[dict]:
    """Turn the fee rows of Indexa cash movements into booking rows.

    A charge (negative amount) becomes a Withdrawal, a credit (e.g. a rounding
    difference paid back) a Deposit. Transfers and fund subscriptions are left
    out: transfers are bookings and subscriptions are trades already. Rows not
    yet settled (``status`` other than ``closed``) are left out too.

    Args:
        cash_transactions: Rows from :func:`fetch_cash_transactions`.

    Returns:
        ``{"date", "action", "amount", "currency"}`` dicts, ``amount`` > 0.
    """
    rows = []
    for tx in cash_transactions:
        if not is_fee_operation(str(tx.get("operation_type") or "")):
            continue
        if (tx.get("status") or "closed") != "closed":
            continue
        amount = float(tx.get("amount") or 0.0)
        if not amount or not tx.get("date"):
            continue
        rows.append(
            {
                "date": str(tx["date"])[:10],
                "action": "Withdrawal" if amount < 0 else "Deposit",
                "amount": round(abs(amount), 2),
                "currency": tx.get("currency") or "EUR",
            }
        )
    return rows


def sync_cash_fees(db: Any, portfolio_id: int, account_ref: str, token: str) -> int:
    """Book the account's fee charges that are not stored yet.

    Idempotent: a fee matches a stored booking with the same date, action,
    amount, currency and portfolio (exact date only, ``window_days=0``), so a
    second run, or a fee already booked by the "Movimientos" CSV import, adds
    nothing.

    Args:
        db: Database instance.
        portfolio_id: The Indexa portfolio.
        account_ref: Indexa account number.
        token: Indexa API token.

    Returns:
        How many bookings were added.
    """
    rows = [
        {**row, "portfolio_id": portfolio_id}
        for row in fee_bookings(fetch_cash_transactions(account_ref, token))
    ]
    matches = db.match_existing_bookings(rows, window_days=0)
    added = 0
    for row, match in zip(rows, matches):
        if match is not None:
            continue
        db.create_booking(
            row["date"],
            row["action"],
            row["amount"],
            row["currency"],
            portfolio_id=portfolio_id,
        )
        added += 1
    if added:
        logger.info(
            "Indexa: booked %d fee row(s) for portfolio %s", added, portfolio_id
        )
    return added


def refresh_account_valuations(
    db: Any,
    token: Optional[str],
    today: Optional[date] = None,
    only_portfolio: Optional[int] = None,
) -> list[dict]:
    """Refresh every Indexa valuation row and book new cash fees.

    A valuation failure keeps the old value. The fee sync runs separately, so
    one failing does not stop the other.

    Args:
        db: Database instance.
        token: Indexa API token; None or empty does nothing.
        today: Unused clock seam kept for callers that pin the date.
        only_portfolio: Refresh just this portfolio's row.

    Returns:
        One ``{"portfolio_id", "ok", "error", "fees_added", "fee_error"}``
        dict per Indexa row.
    """
    if not token:
        return []
    results = []
    for row in db.get_account_valuations():
        if row["provider"] != "indexa":
            continue
        if only_portfolio is not None and row["portfolio_id"] != only_portfolio:
            continue
        pid = row["portfolio_id"]
        fetched_at = datetime.now().isoformat(timespec="seconds")
        try:
            got = fetch_portfolio(row["account_ref"], token)
            db.upsert_account_valuation(
                pid,
                row["provider"],
                row["account_ref"],
                got["value"],
                got["cash"],
                row["currency"],
                got["as_of"],
                fetched_at,
                last_error=None,
            )
            result = {"portfolio_id": pid, "ok": True, "error": None}
        except Exception as e:
            logger.warning("Indexa refresh failed for portfolio %s: %s", pid, e)
            db.upsert_account_valuation(
                pid,
                row["provider"],
                row["account_ref"],
                row["value"],
                row["cash"],
                row["currency"],
                row["as_of"],
                fetched_at,
                last_error=str(e),
            )
            result = {"portfolio_id": pid, "ok": False, "error": str(e)}
        try:
            result["fees_added"] = sync_cash_fees(db, pid, row["account_ref"], token)
            result["fee_error"] = None
        except Exception as e:
            logger.warning("Indexa fee sync failed for portfolio %s: %s", pid, e)
            result["fees_added"] = 0
            result["fee_error"] = str(e)
        results.append(result)
    return results
