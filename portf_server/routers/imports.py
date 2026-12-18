"""
File Import Router for Portfolio Management API

Accepts broker statement files (CSV/XLSX) and returns a parsed preview.
Provides a separate save endpoint to commit the confirmed transactions.

Supported brokers:
  - indexacapital  — semicolon CSV (IndexaCapital exports)
  - coinbase        — comma CSV (Coinbase Advanced Trade exports)
  - pdt             — XLSX (Portfolio Dividend Tracker template; web Import
                      page only, not ``/import-file``)
"""

import csv
import logging
import re
import tempfile
import threading
import os
from io import StringIO
from typing import Any, Dict, List, Literal, Optional

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Request,
    UploadFile,
    status,
)
from pydantic import BaseModel, PrivateAttr

from portf_manager.import_dedup import TransactionDeduplicator
from portf_manager.currency_utils import normalize_gbx_amounts
from portf_manager.services import import_undo
from portf_manager.services.import_undo import ImportBatch
from portf_manager.models import AssetType
from portf_manager.parsers.indexacapital_csv_parser import parse_indexacapital_csv
from portf_manager.services.indexa import is_fee_operation
from portf_manager.parsers.coinbase_csv_parser import parse_coinbase_csv
from portf_manager.parsers.bookings_csv_parser import parse_bookings_csv
from portf_manager.parsers.deposits_csv_parser import parse_deposits_csv
from portf_manager.parsers.generic_csv_parser import (
    _detect_delimiter,
    _resolve_header,
    parse_generic_csv,
)
from portf_manager.parsers.myinvestor_csv_parser import parse_myinvestor_csv
from portf_manager.parsers.myinvestor_paste_parser import parse_myinvestor_paste
from portf_manager.parsers.mintos_csv_parser import (
    parse_mintos_csv,
    MINTOS_SYMBOL,
    MINTOS_NAME,
)
from portf_manager.parsers.pdt_brokers import from_pdt, load_broker_map
from portf_manager.parsers.pdt_xlsx_parser import (
    PDTXLSXParser,
    _detect_asset_type,
    _pdt_action_to_tx_type,
)
from portf_manager.services.transfer_linking import settle_after_bookings

from ..dependencies import get_database
from ..auth_middleware import APIKeyManager, require_api_key
from ..dependencies import get_api_key_manager
from portf_manager.database import Database

router = APIRouter()
logger = logging.getLogger(__name__)

SUPPORTED_BROKERS = [
    "indexacapital",
    "coinbase",
    "pdt",
    "bookings",
    "deposits",
    "generic",
    "myinvestor",
    "myinvestor_paste",
    "mintos",
]

_VALID_ASSET_TYPES = {t.value for t in AssetType}


# Text of the error ``_save_import`` records when a strict save kept its rows but
# could not match own-account transfers afterwards.
_SETTLE_FAILED = "TRANSFERS NOT SETTLED:"


class _ImportAborted(Exception):
    """A strict save failed; nothing from the call is left stored."""


class _ImportJournal:
    """What one all-or-nothing save has written, so a failure can undo it."""

    def __init__(self) -> None:
        self.transactions: List[int] = []
        self.bookings: List[int] = []
        self.new_assets: List[int] = []
        # (asset id, the asset_type it had before the import changed it)
        self.type_changes: List[tuple] = []

    def rollback(self, db, reason: str) -> None:
        """Remove everything recorded, newest first, then raise.

        Args:
            db: Database.
            reason: The failure that triggered the rollback.

        Raises:
            _ImportAborted: always, naming the failed row and anything that
                could not be removed again.
        """
        stuck: List[str] = []
        for bid in reversed(self.bookings):
            try:
                db.delete_booking(bid)
            except Exception as e:
                logger.error(f"Could not roll back booking {bid}: {e}")
                stuck.append(f"booking {bid}")
        for tid in reversed(self.transactions):
            try:
                db.delete_transaction(tid)
            except Exception as e:
                logger.error(f"Could not roll back transaction {tid}: {e}")
                stuck.append(f"transaction {tid}")
        for aid, old_type in reversed(self.type_changes):
            try:
                db.update_asset(aid, asset_type=old_type)
            except Exception as e:
                logger.error(f"Could not restore the type of asset {aid}: {e}")
                stuck.append(f"asset type {aid}")
        for aid in reversed(self.new_assets):
            try:
                # delete_asset only deactivates; an asset this import created
                # must leave no trace
                with db.get_connection() as conn:
                    conn.execute("DELETE FROM assets WHERE id = ?", (aid,))
                    conn.commit()
            except Exception as e:
                logger.error(f"Could not roll back asset {aid}: {e}")
                stuck.append(f"asset {aid}")
        message = f"Import aborted, nothing was stored. Failed row {reason}"
        if stuck:
            message = (
                f"Import aborted but {', '.join(stuck)} could not be removed "
                f"again. Failed row {reason}"
            )
        raise _ImportAborted(message)


# ---------------------------------------------------------------------------
# Shared schemas
# ---------------------------------------------------------------------------


class PreviewTransaction(BaseModel):
    symbol: str
    name: str
    asset_type: str
    tx_type: str
    date: str
    quantity: float
    price: float
    currency: str
    fees: float = 0.0
    tax: float = 0.0
    exchange: Optional[str] = None
    notes: str = ""
    broker: Optional[str] = None
    # Set by the preview endpoint when a matching transaction already exists.
    is_duplicate: bool = False
    # The stored transaction the preview paired this row with. A save sends
    # the ids of rows it leaves out in ``claimed_transaction_ids``.
    duplicate_of: Optional[int] = None
    # Unchecked by default in the preview (e.g. buy/sell from brokers without ISIN detail).
    skip: bool = False


class PreviewBooking(BaseModel):
    broker: Optional[str] = None
    date: str
    # "Deposit" or "Withdrawal"
    action: str
    amount: float
    currency: str
    is_duplicate: bool = False
    # Why it was flagged, e.g. "same amount on 2024-03-04 (#101)".
    duplicate_reason: Optional[str] = None
    # The stored booking the preview paired this row with.
    duplicate_of: Optional[int] = None
    # Save even if it matches a stored booking. The request-wide
    # duplicate_action does not apply to bookings: "Import anyway" chosen for
    # a transaction must not copy every duplicate cash movement too.
    force: bool = False
    # Set by ``_flag_duplicates``: the match was only a near one (same amount a
    # few days apart), not the same date. Not part of any response.
    _near_match: bool = PrivateAttr(default=False)


class PreviewDeposit(BaseModel):
    name: str
    principal: float
    currency: str = "EUR"
    interest_rate: float
    start_date: str
    maturity_date: str
    broker: Optional[str] = None
    notes: Optional[str] = None
    is_duplicate: bool = False


class UploadPreviewResponse(BaseModel):
    broker: str
    transactions: List[PreviewTransaction]
    bookings: List[PreviewBooking] = []
    deposits: List[PreviewDeposit] = []
    skipped_count: int
    skipped: List[dict]
    duplicate_count: int = 0


# What to do when an imported row matches an existing one.
DuplicateAction = Literal["skip", "add", "overwrite"]


class SaveRequest(BaseModel):
    transactions: List[PreviewTransaction]
    bookings: List[PreviewBooking] = []
    deposits: List[PreviewDeposit] = []
    portfolio_id: Optional[int] = None
    # skip = ignore duplicates (default), add = import anyway, overwrite = update
    # the existing row. `force` is kept for backwards compatibility (== "add").
    duplicate_action: DuplicateAction = "skip"
    force: bool = False
    # Stored rows the preview paired with rows the user left out of this save
    # (their ``duplicate_of``). They match none of the rows sent, so two
    # identical file lines against one stored row add exactly one: the
    # unticked line keeps the stored row, the ticked one is new.
    claimed_transaction_ids: List[int] = []
    claimed_booking_ids: List[int] = []


class SaveResponse(BaseModel):
    saved: int
    saved_bookings: int = 0
    saved_deposits: int = 0
    duplicates_skipped: int = 0
    overwritten: int = 0
    errors: List[str]
    # Detail for the "Import complete" summary. All optional/additive, so
    # older clients that only read the counts above are unaffected.
    by_type: Dict[str, int] = {}
    date_from: Optional[str] = None
    date_to: Optional[str] = None
    new_assets: List[str] = []
    asset_types_corrected: List[str] = []
    portfolios: List[str] = []
    booking_totals: Dict[str, Dict[str, float]] = {}
    # The batch "Undo import" removes (import_undo.summary): None when the
    # save wrote nothing.
    undo: Optional[Dict[str, Any]] = None


# ---------------------------------------------------------------------------
# Auth helper
# ---------------------------------------------------------------------------


async def _auth(
    request: Request, api_key_manager: APIKeyManager = Depends(get_api_key_manager)
) -> dict:
    return await require_api_key(api_key_manager)(request)


# ---------------------------------------------------------------------------
# Parsing helpers
# ---------------------------------------------------------------------------


def _eur_amount(raw: str) -> float:
    """Parse a Spanish-formatted EUR amount like '-1.500,20 €' → -1500.20."""
    s = re.sub(r"[^0-9,.\-]", "", (raw or "").strip())
    if "," in s and "." in s:
        s = s.replace(".", "").replace(",", ".")
    elif "," in s:
        s = s.replace(",", ".")
    return float(s) if s not in ("", "-") else 0.0


def _parse_indexacapital_movimientos(
    content: str,
) -> tuple[List[PreviewBooking], List[dict]]:
    """IndexaCapital 'Movimientos' cash statement (Fecha;Movimiento;Importe;Saldo):
    SEPA transfers → deposit/withdrawal bookings. Fee charges (management,
    custody) and rounding differences → withdrawal/deposit bookings too, the
    same rows the API fee sync books (``indexa.fee_bookings``), so cash
    reconciles. Fund subscriptions carry no unit/fund detail (the funds export
    has that), so they're skipped."""
    bookings: List[PreviewBooking] = []
    skipped: List[dict] = []
    reader = csv.reader(StringIO(content.strip()), delimiter=";")
    rows = list(reader)
    # skip header
    for i, row in enumerate(rows[1:], start=2):
        if len(row) < 3:
            continue
        date, movimiento, importe_raw = row[0].strip(), row[1].strip(), row[2]
        if (
            "SEPA" in movimiento.upper()
            or "TRANSFEREN" in movimiento.upper()
            or is_fee_operation(movimiento)
        ):
            amt = _eur_amount(importe_raw)
            if not amt:
                continue
            bookings.append(
                PreviewBooking(
                    broker="Indexa Capital",
                    date=date[:10],
                    action="Deposit" if amt >= 0 else "Withdrawal",
                    amount=abs(amt),
                    currency="EUR",
                )
            )
        else:
            skipped.append(
                {"type": f"Row {i}", "reason": f"not a cash transfer: {movimiento}"}
            )
    return bookings, skipped


def _parse_indexacapital(
    content: str,
) -> tuple[List[PreviewTransaction], List[PreviewBooking], List[dict]]:
    # Auto-detect the cash "Movimientos" export vs the ISIN trades export.
    first = content.splitlines()[0] if content.strip() else ""
    if "Movimiento" in first and "Saldo" in first:
        bookings, skipped = _parse_indexacapital_movimientos(content)
        return [], bookings, skipped

    result = parse_indexacapital_csv(content)
    previews = [
        PreviewTransaction(
            symbol=tx.symbol,
            name=tx.asset_name,
            # Indexa holds index mutual funds (Vanguard/iShares/Amundi
            # institutional classes), never ETFs. The type matters: fund
            # overlaps are only "transferable" (tax-free traspaso) between
            # mutual funds, and this value overwrites the stored type on
            # every re-import.
            asset_type="mutual_fund",
            tx_type=tx.tx_type,
            date=tx.date,
            quantity=tx.quantity,
            price=tx.price,
            currency=tx.currency or "EUR",
            fees=tx.fees,
            notes=tx.raw_text or "",
            # Tag with the broker so (1) the save step resolves the "Indexa
            # Capital" portfolio when the user hasn't explicitly picked one,
            # and (2) the upload-preview duplicate check (_flag_duplicates)
            # can resolve the right portfolio_id — without this, existing
            # rows (which always have a real portfolio_id) never match and
            # every re-import looks entirely new. Same fix as Coinbase.
            broker="Indexa Capital",
        )
        for tx in result.importable
    ]
    skipped = [{"type": t, "reason": r} for t, r in result.skipped]
    return previews, [], skipped


def _parse_coinbase(
    content: str,
) -> tuple[List[PreviewTransaction], List[PreviewBooking], List[dict]]:
    result = parse_coinbase_csv(content)
    previews = [
        PreviewTransaction(
            symbol=tx.symbol,
            name=tx.asset_name,
            asset_type="crypto",
            tx_type=tx.tx_type,
            date=tx.date,
            quantity=tx.quantity,
            price=tx.price,
            currency=tx.currency or "USD",
            fees=tx.fees,
            notes=tx.raw_text or "",
            # Tag with the broker so the save step resolves the Coinbase
            # portfolio (get_or_create_portfolio). Without this the rows save
            # with portfolio_id=NULL and vanish under the broker filter — the
            # other parsers all set this; Coinbase was the omission.
            broker="Coinbase",
        )
        for tx in result.importable
    ]
    bookings = [PreviewBooking(broker="Coinbase", **bk) for bk in result.bookings]
    skipped = [{"type": t, "reason": r} for t, r in result.skipped]
    return previews, bookings, skipped


def _parse_myinvestor(
    content: str,
) -> tuple[List[PreviewTransaction], List[PreviewBooking], List[dict]]:
    """MyInvestor 'Movimientos' → trades + dividends + deposit bookings.

    Buy/sell rows are approximate (no ISIN, EUR amount only, no fee detail), so
    they're surfaced for the user to review rather than trusted blindly.
    """
    result = parse_myinvestor_csv(content)
    previews = [
        PreviewTransaction(
            symbol=tx.symbol,
            name=tx.asset_name,
            # A parser-supplied asset_type (e.g. "cash" for the synthetic
            # MYINVESTOR-CASH interest asset) takes precedence over the
            # name-based heuristic, which would otherwise default to "stock".
            asset_type=tx.asset_type or _detect_asset_type(tx.asset_name, ""),
            tx_type=tx.tx_type,
            date=tx.date,
            quantity=tx.quantity,
            price=tx.price,
            currency=tx.currency or "EUR",
            fees=tx.fees,
            tax=tx.tax,
            broker="MyInvestor",
            skip=tx.tx_type in ("buy", "sell"),
            notes=(tx.raw_text or "")
            + (
                " · no ISIN/fees — use LLM import for full detail"
                if tx.tx_type in ("buy", "sell")
                else ""
            ),
        )
        for tx in result.transactions
    ]
    bookings = [PreviewBooking(**bk) for bk in result.bookings]
    skipped = [{"type": t, "reason": r} for t, r in result.skipped]
    return previews, bookings, skipped


def _parse_myinvestor_paste(
    content: str,
) -> tuple[List[PreviewTransaction], List[PreviewBooking], List[dict]]:
    """MyInvestor copy/paste statement → trades + dividends + deposit bookings."""
    result = parse_myinvestor_paste(content)
    previews = [
        PreviewTransaction(
            symbol=tx.symbol,
            name=tx.asset_name,
            asset_type=_detect_asset_type(tx.asset_name, ""),
            tx_type=tx.tx_type,
            date=tx.date,
            quantity=tx.quantity,
            price=tx.price,
            currency=tx.currency or "EUR",
            fees=tx.fees,
            broker="MyInvestor",
            skip=tx.tx_type in ("buy", "sell"),
            notes=(tx.raw_text or "")
            + (
                " · no ISIN/fees — use LLM import for full detail"
                if tx.tx_type in ("buy", "sell")
                else ""
            ),
        )
        for tx in result.transactions
    ]
    bookings = [PreviewBooking(**bk) for bk in result.bookings]
    skipped = [{"type": t, "reason": r} for t, r in result.skipped]
    return previews, bookings, skipped


def _parse_mintos(
    content: str,
) -> tuple[List[PreviewTransaction], List[PreviewBooking], List[dict]]:
    """Mintos statement → monthly aggregated P2P interest + principal, plus
    the Bonds sleeve (ETF sleeve funding has no per-ISIN detail in this
    export — see mintos_csv_parser.py's module docstring).

    The P2P position (MINTOS) is priced at a fixed 1.0 — 1 unit = €1 of
    principal outstanding, since loans have no market price and Mintos
    itself values them at par.
    """
    result = parse_mintos_csv(content)
    previews = [
        PreviewTransaction(
            symbol=MINTOS_SYMBOL,
            name=MINTOS_NAME,
            asset_type="bond",
            tx_type="interest",
            date=e["date"],
            quantity=1.0,
            price=e["amount"],
            tax=e["tax"],
            currency=e.get("currency", "EUR"),
            broker="Mintos",
            notes=f"Mintos P2P interest for {e['date'][:7]} (aggregated from {e['count']} rows)",
        )
        for e in result.interest
    ]
    for p in result.principal:
        month = p["date"][:7]
        if p["buy_amount"] > 0:
            previews.append(
                PreviewTransaction(
                    symbol=MINTOS_SYMBOL,
                    name=MINTOS_NAME,
                    asset_type="bond",
                    tx_type="buy",
                    date=p["date"],
                    quantity=p["buy_amount"],
                    price=1.0,
                    currency=p.get("currency", "EUR"),
                    broker="Mintos",
                    notes=f"Mintos P2P principal invested in {month} (new loans + secondary-market purchases)",
                )
            )
        if p["sell_amount"] > 0:
            previews.append(
                PreviewTransaction(
                    symbol=MINTOS_SYMBOL,
                    name=MINTOS_NAME,
                    asset_type="bond",
                    tx_type="sell",
                    date=p["date"],
                    quantity=p["sell_amount"],
                    price=1.0,
                    currency=p.get("currency", "EUR"),
                    broker="Mintos",
                    notes=f"Mintos P2P principal returned in {month} (repayments + buybacks + secondary-market sales)",
                )
            )
    for b in result.bond_buys:
        previews.append(
            PreviewTransaction(
                symbol=b["isin"],
                name=f"Mintos Bond {b['isin']}",
                asset_type="bond",
                tx_type="buy",
                date=b["date"],
                quantity=b["amount"],
                price=1.0,
                currency=b.get("currency", "EUR"),
                broker="Mintos",
                notes="Mintos Bonds sleeve — funded (priced at par, no market data available)",
            )
        )
    for b in result.bond_income:
        previews.append(
            PreviewTransaction(
                symbol=b["isin"],
                name=f"Mintos Bond {b['isin']}",
                asset_type="bond",
                tx_type="interest",
                date=b["date"],
                quantity=1.0,
                price=b["amount"],
                currency=b.get("currency", "EUR"),
                broker="Mintos",
                notes="Mintos Bonds sleeve — coupon/interest received",
            )
        )
    # Surface the ignored internal activity as informational "skipped" rows.
    skipped = [
        {
            "type": ptype,
            "reason": f"internal P2P activity ({n} rows, {eur:.2f} EUR) — not imported",
        }
        for ptype, (n, eur) in sorted(
            result.ignored_summary.items(), key=lambda x: -x[1][0]
        )
    ]
    bookings = [PreviewBooking(broker="Mintos", **bk) for bk in result.bookings]
    return previews, bookings, skipped


def _parse_pdt(
    file_bytes: bytes,
) -> tuple[List[PreviewTransaction], List[PreviewBooking], List[dict]]:
    previews: List[PreviewTransaction] = []
    bookings: List[PreviewBooking] = []
    with tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False) as tmp:
        tmp.write(file_bytes)
        tmp_path = tmp.name

    try:
        result = PDTXLSXParser().parse(tmp_path)
    finally:
        os.unlink(tmp_path)

    for tx in result.transactions:
        tx_type = _pdt_action_to_tx_type(tx.action)
        if tx_type is None:
            continue
        symbol = tx.search if tx.search else tx.name[:20]
        previews.append(
            PreviewTransaction(
                symbol=symbol.upper(),
                name=tx.name,
                asset_type=_detect_asset_type(tx.name, tx.pdt_type),
                tx_type=tx_type,
                date=tx.date.isoformat(),
                quantity=tx.amount,
                price=tx.price,
                currency=tx.price_currency or "EUR",
                fees=tx.costs or 0.0,
                tax=tx.tax or 0.0,
                exchange=tx.exchange or None,
                notes="Imported from PDT XLSX",
                broker=tx.broker or None,
            )
        )

    for div in result.dividends:
        symbol = div.search if div.search else div.name[:20]
        previews.append(
            PreviewTransaction(
                symbol=symbol.upper(),
                name=div.name,
                asset_type=_detect_asset_type(div.name, div.pdt_type),
                tx_type="dividend",
                date=div.date.isoformat(),
                quantity=1.0,
                price=div.amount,
                currency=div.amount_currency or "EUR",
                fees=div.costs or 0.0,
                tax=div.tax or 0.0,
                exchange=div.exchange or None,
                notes="Dividend imported from PDT XLSX",
                broker=div.broker or None,
            )
        )

    for bk in result.bookings:
        bookings.append(
            PreviewBooking(
                broker=bk.broker or None,
                date=bk.date.isoformat(),
                action=bk.action,
                amount=bk.amount,
                currency=bk.currency,
            )
        )

    skipped = [{"sheet": s, "reason": r} for s, r in result.skipped]
    return previews, bookings, skipped


def _parse_generic(
    content: str,
) -> tuple[List[PreviewTransaction], List[PreviewBooking], List[dict]]:
    result = parse_generic_csv(content)
    previews = [
        PreviewTransaction(
            symbol=tx.symbol,
            name=tx.asset_name,
            asset_type=tx.asset_type or "stock",
            tx_type=tx.tx_type,
            date=tx.date,
            quantity=tx.quantity,
            price=tx.price,
            currency=tx.currency or "EUR",
            fees=tx.fees,
            notes=tx.raw_text or "",
        )
        for tx in result.importable
    ]
    skipped = [{"row": row, "reason": reason} for row, reason in result.skipped]
    return previews, [], skipped


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------


def _booking_row(bk: PreviewBooking, portfolio_id: Optional[int]) -> Dict:
    """The fields ``Database.match_existing_bookings`` compares."""
    return {
        "date": bk.date,
        "action": bk.action,
        "amount": bk.amount,
        "currency": bk.currency,
        "portfolio_id": portfolio_id,
    }


def _booking_dup_reason(match: Optional[Dict]) -> Optional[str]:
    """Human-readable reason a booking was flagged, or None."""
    if not match:
        return None
    if match["match"] == "exact":
        return f"already stored (#{match['id']})"
    return f"same amount on {str(match['date'])[:10]} (#{match['id']})"


def _flag_duplicates(
    db,
    previews: List[PreviewTransaction],
    bookings: List[PreviewBooking],
    portfolio_id: Optional[int] = None,
    deposits: Optional[List[PreviewDeposit]] = None,
) -> int:
    """Mark preview rows that already exist in the DB (best-effort). Returns count.

    Count-aware, like the save: each stored row is paired with at most one
    preview row (``duplicate_of``), so of two identical lines against one
    stored row only the first is flagged.
    """
    n = 0
    tx_dedup = TransactionDeduplicator(db)
    for tx in previews:
        try:
            symbol = tx.symbol.upper()
            asset = db.get_asset_by_symbol(symbol) or (
                db.get_asset_by_name(tx.name) if tx.name else None
            )
            if not asset:
                # new asset → can't be a duplicate yet
                continue
            price, _t, _fees, _cur = normalize_gbx_amounts(
                symbol, tx.price, None, tx.fees, tx.currency
            )
            pid = portfolio_id
            if tx.broker:
                existing_pf = db.get_portfolio_by_name(tx.broker)
                pid = existing_pf["id"] if existing_pf else None
            match = tx_dedup.find(
                asset_id=asset["id"],
                transaction_type=tx.tx_type,
                quantity=tx.quantity,
                price=price,
                transaction_date=tx.date,
                portfolio_id=pid,
            )
            if match:
                tx.is_duplicate = True
                tx.duplicate_of = match["id"]
                n += 1
        except Exception:
            continue
    try:
        rows = []
        for bk in bookings:
            pid = portfolio_id
            if bk.broker:
                existing_pf = db.get_portfolio_by_name(bk.broker)
                pid = existing_pf["id"] if existing_pf else None
            rows.append(_booking_row(bk, pid))
        for bk, match in zip(bookings, db.match_existing_bookings(rows)):
            bk.is_duplicate = match is not None
            bk.duplicate_of = match["id"] if match else None
            bk.duplicate_reason = _booking_dup_reason(match)
            bk._near_match = bool(match and match["match"] != "exact")
            if match:
                n += 1
    except Exception:
        logger.exception("Booking duplicate check failed")
    if deposits:
        existing_deps = db.get_fixed_deposits()
        for dep in deposits:
            try:
                if any(
                    e["name"] == dep.name and e["maturity_date"] == dep.maturity_date
                    for e in existing_deps
                ):
                    dep.is_duplicate = True
                    n += 1
            except Exception:
                continue
    return n


def _parse_broker_file(broker: str, file_bytes: bytes):
    """Parse a broker file with the parser named ``broker``.

    The one parse path of ``/upload`` and ``/import-file``.

    Args:
        broker: One of ``SUPPORTED_BROKERS``.
        file_bytes: The raw file.

    Returns:
        ``(transactions, bookings, deposits, skipped)``.

    Raises:
        Exception: whatever the parser raises on a malformed file; callers pick
            the status code.
    """
    previews: List[PreviewTransaction] = []
    bookings: List[PreviewBooking] = []
    deposits: List[PreviewDeposit] = []
    skipped: List[dict] = []

    if broker == "indexacapital":
        content = file_bytes.decode("utf-8-sig")
        previews, bookings, skipped = _parse_indexacapital(content)
    elif broker == "coinbase":
        content = file_bytes.decode("utf-8-sig")
        previews, bookings, skipped = _parse_coinbase(content)
    elif broker == "myinvestor":
        content = file_bytes.decode("utf-8-sig")
        previews, bookings, skipped = _parse_myinvestor(content)
    elif broker == "myinvestor_paste":
        content = file_bytes.decode("utf-8")
        previews, bookings, skipped = _parse_myinvestor_paste(content)
    elif broker == "mintos":
        content = file_bytes.decode("utf-8-sig")
        previews, bookings, skipped = _parse_mintos(content)
    elif broker == "pdt":
        previews, bookings, skipped = _parse_pdt(file_bytes)
    elif broker == "generic":
        content = file_bytes.decode("utf-8-sig")
        previews, bookings, skipped = _parse_generic(content)
    elif broker == "bookings":
        content = file_bytes.decode("utf-8-sig")
        previews = []
        result = parse_bookings_csv(content)
        bookings = [PreviewBooking(**bk) for bk in result.bookings]
        skipped = [{"row": r, "reason": reason} for r, reason in result.skipped]
    elif broker == "deposits":
        content = file_bytes.decode("utf-8-sig")
        previews = []
        result = parse_deposits_csv(content)
        deposits = [PreviewDeposit(**d) for d in result.deposits]
        skipped = [{"row": r, "reason": reason} for r, reason in result.skipped]
    else:
        raise HTTPException(status_code=500, detail="Unreachable broker branch")
    return previews, bookings, deposits, skipped


@router.post("/upload", response_model=UploadPreviewResponse)
async def upload_broker_file(
    broker: str = Form(..., description=f"Broker type: {', '.join(SUPPORTED_BROKERS)}"),
    file: UploadFile = File(..., description="Broker statement file (CSV or XLSX)"),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """
    Parse a broker statement file and return a preview of extracted transactions.
    Rows that already exist in the DB are flagged (``is_duplicate``).
    No data is saved — call POST /save to commit.
    """
    broker = broker.lower().strip()
    if broker not in SUPPORTED_BROKERS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported broker '{broker}'. Supported: {', '.join(SUPPORTED_BROKERS)}",
        )

    file_bytes = await file.read()
    try:
        previews, bookings, deposits, skipped = _parse_broker_file(broker, file_bytes)
    except HTTPException:
        raise
    except Exception as e:
        logger.exception(f"Error parsing {broker} file")
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Failed to parse file: {str(e)}",
        )

    if broker == "pdt":
        # A PDT broker that stands in for a pfm portfolio maps back to it
        broker_map = load_broker_map(db)
        for row in (*previews, *bookings):
            row.broker = from_pdt(row.broker, broker_map)

    dup_count = _flag_duplicates(db, previews, bookings, deposits=deposits)

    return UploadPreviewResponse(
        broker=broker,
        transactions=previews,
        bookings=bookings,
        deposits=deposits,
        skipped_count=len(skipped),
        skipped=skipped,
        duplicate_count=dup_count,
    )


@router.post("/save", response_model=SaveResponse)
def save_imported_transactions(
    body: SaveRequest,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """
    Save a list of preview transactions (and optional bookings) to the database.
    Assets are created automatically if they don't exist yet. Serialised with
    ``/import-file`` by the import lock (a plain ``def`` endpoint, so waiting
    for the lock never blocks the event loop).
    """
    with _IMPORT_LOCK:
        batch = ImportBatch("broker")
        resp = _save_import(db, body, batch=batch)
        resp.undo = batch.save(db)
        return resp


def _save_import(
    db,
    body: SaveRequest,
    journal: Optional[_ImportJournal] = None,
    batch: Optional[ImportBatch] = None,
) -> SaveResponse:
    """Save the rows of ``body``: the one save path of ``/save`` and ``/import-file``.

    Args:
        db: Database.
        body: The rows and the duplicate handling.
        journal: When given the save is all or nothing: it records everything
            it writes, and the first row that fails (anything but a skipped
            duplicate) rolls that back and raises ``_ImportAborted``. When
            None a failing row is reported in ``errors`` and the rest is
            saved, as ``/save`` has always done.
        batch: When given, records every row the save creates and the
            previous values of every row it changes, for "Undo import".

    Returns:
        The counts and the per-row errors.

    Raises:
        _ImportAborted: ``journal`` was given and a row failed.
    """

    def _fail(message: str) -> None:
        errors.append(message)
        if journal is not None:
            journal.rollback(db, message)

    if journal is not None and body.deposits:
        raise ValueError("A strict save does not handle fixed deposits")
    saved = 0
    saved_bookings = 0
    duplicates_skipped = 0
    overwritten = 0
    errors: List[str] = []
    by_type: Dict[str, int] = {}
    saved_dates: List[str] = []
    new_assets: List[str] = []
    asset_types_corrected: List[str] = []
    portfolio_ids: set = set()
    booking_totals: Dict[str, Dict[str, float]] = {}

    def _label(name: Optional[str], sym: str) -> str:
        return f"{name} ({sym})" if name and name != sym else sym

    # force=True is the legacy way to say "import duplicates anyway".
    action = "add" if body.force else body.duplicate_action
    # Compares each row only with transactions stored before this save.
    tx_dedup = TransactionDeduplicator(db, body.claimed_transaction_ids)

    for tx in body.transactions:
        try:
            if not tx.date or not tx.date.strip():
                raise ValueError("date is required")
            symbol = tx.symbol.upper()

            # Normalize GBX (pence) → GBP for UK-listed symbols so cost basis
            # isn't stored 100× too high for GBX-quoted UK stocks.
            price, _t, fees, currency = normalize_gbx_amounts(
                symbol, tx.price, None, tx.fees, tx.currency
            )

            # Find or create asset.  Try symbol first; fall back to name so that a
            # CSV import (name-as-symbol) and an LLM import (ISIN-as-symbol) both
            # resolve to the same existing record instead of creating a duplicate.
            asset = db.get_asset_by_symbol(symbol) or (
                db.get_asset_by_name(tx.name) if tx.name else None
            )
            if asset:
                asset_id = asset["id"]
                # A broker parser can carry a more accurate asset_type than the
                # one the asset was first created with (e.g. an ISHARES fund
                # misclassified as "stock" by an earlier heuristic-based import,
                # later re-imported from IndexaCapital which tags it
                # "mutual_fund").
                # Correct it so filtering by type stays accurate.
                # "stock" is also what a parser or the LLM says when it does
                # not know, so it never replaces a more specific stored type
                # (a pasted exchange order once turned a coin into a stock).
                if (
                    tx.asset_type
                    and tx.asset_type != asset.get("asset_type")
                    and tx.asset_type in _VALID_ASSET_TYPES
                    and not (
                        tx.asset_type == "stock"
                        and asset.get("asset_type") not in (None, "", "stock")
                    )
                ):
                    db.update_asset(asset_id, asset_type=tx.asset_type)
                    if journal is not None:
                        journal.type_changes.append((asset_id, asset.get("asset_type")))
                    if batch is not None:
                        batch.type_changes.append(
                            {
                                "id": asset_id,
                                "old": asset.get("asset_type"),
                                "new": tx.asset_type,
                            }
                        )
                    asset_types_corrected.append(
                        f"{_label(tx.name, symbol)}: "
                        f"{asset.get('asset_type')} → {tx.asset_type}"
                    )
            else:
                asset_id = db.create_asset(
                    symbol=symbol,
                    name=tx.name,
                    asset_type=tx.asset_type,
                    exchange=tx.exchange,
                    currency=currency,
                    description="Auto-created from broker file import",
                )
                if journal is not None:
                    journal.new_assets.append(asset_id)
                if batch is not None:
                    batch.new_assets.append(asset_id)
                new_assets.append(_label(tx.name, symbol))

            # Resolve portfolio: per-transaction broker is only a fallback when the
            # user has not explicitly selected a portfolio from the UI. If portfolio_id
            # is set, always honour it — LLM-extracted broker names are often slightly
            # different from the stored portfolio name and would create duplicates.
            tx_portfolio_id = body.portfolio_id
            if tx.broker and not body.portfolio_id:
                tx_portfolio_id = db.get_or_create_portfolio(
                    tx.broker, base_currency=currency or "EUR"
                )

            total_amount = tx.quantity * price
            if tx.tx_type == "sell":
                total_amount -= fees
            else:
                total_amount += fees

            # Duplicate handling: skip (default) / add anyway / overwrite.
            existing = tx_dedup.find(
                asset_id=asset_id,
                transaction_type=tx.tx_type,
                quantity=tx.quantity,
                price=price,
                transaction_date=tx.date,
                portfolio_id=tx_portfolio_id,
            )
            if existing:
                if action == "skip":
                    duplicates_skipped += 1
                    errors.append(
                        f"DUPLICATE: {symbol} {tx.tx_type} {tx.quantity}@{price} "
                        f"on {tx.date} (existing id={existing['id']})"
                    )
                    continue
                if action == "overwrite":
                    before = db.get_transaction(existing["id"]) if batch else None
                    db.update_transaction(
                        existing["id"],
                        total_amount=total_amount,
                        fees=fees,
                        tax=tx.tax,
                        currency=currency,
                        description=tx.notes or None,
                    )
                    if batch is not None:
                        batch.overwrote_transaction(existing["id"], before, db)
                    overwritten += 1
                    if tx_portfolio_id:
                        portfolio_ids.add(tx_portfolio_id)
                    continue
                # action == "add": fall through and insert a second copy

            new_id = db.create_transaction(
                asset_id=asset_id,
                transaction_type=tx.tx_type,
                quantity=tx.quantity,
                price=price,
                total_amount=total_amount,
                fees=fees,
                tax=tx.tax,
                currency=currency,
                transaction_date=tx.date,
                portfolio_id=tx_portfolio_id,
                description=tx.notes or None,
            )
            if journal is not None:
                journal.transactions.append(new_id)
            if batch is not None:
                batch.created_transaction(db, new_id)
            tx_dedup.inserted(new_id)
            saved += 1
            by_type[tx.tx_type] = by_type.get(tx.tx_type, 0) + 1
            saved_dates.append(tx.date[:10])
            if tx_portfolio_id:
                portfolio_ids.add(tx_portfolio_id)

        except Exception as e:
            _fail(f"{tx.symbol} ({tx.date}): {str(e)}")
            logger.warning(f"Failed to save transaction {tx.symbol}: {e}")

    # Resolve portfolios and match every booking against what is stored
    # BEFORE inserting any, so rows of this import are never compared with
    # each other (two regular deposits a day apart are both kept).
    bk_portfolio_ids: List[Optional[int]] = []
    for bk in body.bookings:
        bk_portfolio_id = body.portfolio_id
        if bk.broker and not body.portfolio_id:
            try:
                bk_portfolio_id = db.get_or_create_portfolio(
                    bk.broker, base_currency=bk.currency or "EUR"
                )
            except Exception as e:
                _fail(f"Booking {bk.action} {bk.date}: {str(e)}")
                bk_portfolio_id = None
        bk_portfolio_ids.append(bk_portfolio_id)
    try:
        bk_matches = db.match_existing_bookings(
            [_booking_row(bk, pid) for bk, pid in zip(body.bookings, bk_portfolio_ids)],
            exclude_ids=set(body.claimed_booking_ids),
        )
    except Exception as e:
        # without a journal the failure stays a 500, as it always was
        if journal is None:
            raise
        _fail(f"Booking duplicate check: {str(e)}")
        raise

    for bk, bk_portfolio_id, match in zip(body.bookings, bk_portfolio_ids, bk_matches):
        try:
            # Duplicates are skipped unless this row is forced (or the legacy
            # request-wide `force`). Overwrite has nothing to update on a
            # booking, so it skips too.
            if match and not (bk.force or body.force):
                duplicates_skipped += 1
                errors.append(
                    f"DUPLICATE: {bk.action} {bk.amount} {bk.currency} on "
                    f"{bk.date} ({_booking_dup_reason(match)})"
                )
                continue

            new_booking_id = db.create_booking(
                date=bk.date,
                action=bk.action,
                amount=bk.amount,
                currency=bk.currency,
                portfolio_id=bk_portfolio_id,
            )
            if journal is not None:
                journal.bookings.append(new_booking_id)
            if batch is not None:
                batch.created_booking(db, new_booking_id)
            saved_bookings += 1
            ccy = (bk.currency or "EUR").upper()
            per_ccy = booking_totals.setdefault(bk.action, {})
            per_ccy[ccy] = round(per_ccy.get(ccy, 0.0) + float(bk.amount), 2)
            if bk.date:
                saved_dates.append(bk.date[:10])
            if bk_portfolio_id:
                portfolio_ids.add(bk_portfolio_id)

        except Exception as e:
            _fail(f"Booking {bk.action} {bk.date}: {str(e)}")
            logger.warning(f"Failed to save booking {bk.date}: {e}")

    # Once, after the loop, so every new booking is a candidate.
    if saved_bookings:
        # Bank rows settling may link to the new bookings: remember their
        # state so "Undo import" can put it back.
        unlinked_before = (
            import_undo.unlinked_spending_states(db) if batch is not None else {}
        )
        if journal is None:
            settle_after_bookings(db)
        else:
            try:
                settle_after_bookings(db)
            except Exception as e:
                # the rows are saved and valid: keep them and say so
                errors.append(f"{_SETTLE_FAILED} {e}")
                logger.warning(f"Transfer settling failed after import: {e}")
        if batch is not None:
            import_undo.record_linked_rows(
                db, batch, "booking", [b["id"] for b in batch.bookings], unlinked_before
            )

    saved_deposits = 0
    existing_deps = db.get_fixed_deposits() if body.deposits else []
    for dep in body.deposits:
        try:
            dep_portfolio_id = body.portfolio_id
            if dep.broker and not body.portfolio_id:
                dep_portfolio_id = db.get_or_create_portfolio(
                    dep.broker, base_currency=dep.currency or "EUR"
                )
            is_dup = any(
                e["name"] == dep.name and e["maturity_date"] == dep.maturity_date
                for e in existing_deps
            )
            if is_dup and action != "add":
                duplicates_skipped += 1
                errors.append(
                    f"DUPLICATE: deposit '{dep.name}' (maturity {dep.maturity_date})"
                )
                continue
            new_dep_id = db.create_fixed_deposit(
                name=dep.name,
                principal=dep.principal,
                currency=dep.currency,
                interest_rate=dep.interest_rate,
                start_date=dep.start_date,
                maturity_date=dep.maturity_date,
                portfolio_id=dep_portfolio_id,
                notes=dep.notes,
            )
            if batch is not None:
                batch.created_deposit(db, new_dep_id)
            saved_deposits += 1
        except Exception as e:
            errors.append(f"Deposit '{dep.name}': {str(e)}")
            logger.warning(f"Failed to save deposit {dep.name!r}: {e}")

    portfolios: List[str] = []
    for pid in sorted(portfolio_ids):
        try:
            p = db.get_portfolio(pid)
            if p and p.get("name"):
                portfolios.append(p["name"])
        except Exception:
            # A name is only for the summary; never fail a save over it.
            pass

    return SaveResponse(
        saved=saved,
        saved_bookings=saved_bookings,
        saved_deposits=saved_deposits,
        duplicates_skipped=duplicates_skipped,
        overwritten=overwritten,
        errors=errors,
        by_type=by_type,
        date_from=min(saved_dates) if saved_dates else None,
        date_to=max(saved_dates) if saved_dates else None,
        new_assets=new_assets,
        asset_types_corrected=asset_types_corrected,
        portfolios=portfolios,
        booking_totals=booking_totals,
    )


@router.get("/undo", response_model=dict)
def list_undoable_imports(
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """The imports that can still be undone: the last broker and the last
    bank import, each for ``import_undo.UNDO_WINDOW_S`` seconds.

    Returns:
        ``{batches: [{batch_id, kind, expires_at, counts}], window_s}``.
    """
    return {
        "batches": import_undo.latest_batches(db),
        "window_s": import_undo.UNDO_WINDOW_S,
    }


@router.post("/undo/{batch_id}", response_model=dict)
def undo_import(
    batch_id: str,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Undo one import: delete exactly the rows it created and put back the
    previous values of the rows it changed (overwritten duplicates, corrected
    asset types, transfer links settling made to its rows). Rows that existed
    before the import are never deleted; a row edited after the import is
    kept and named in ``problems``.

    Raises:
        HTTPException: 404 when the batch is unknown or its undo window has
            passed; 500 when part of it could not be undone (the detail says
            what; the batch stays, so the undo can be tried again).

    Returns:
        ``{batch_id, kind, removed: {transactions, bookings, deposits,
        bank_rows, assets}, restored, kept, problems, done}``.
    """
    from portf_server.routers import spending as spending_router

    # Never while an import of either kind is writing.
    with _IMPORT_LOCK, spending_router._IMPORT_LOCK:
        data = import_undo.find_batch(db, batch_id)
        if not data:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="This import can no longer be undone (a later import "
                "replaced it, or its undo time ran out)",
            )
        result = import_undo.undo_batch(db, data)
    if not result["done"]:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Undo incomplete, try again: " + "; ".join(result["problems"]),
        )
    return result


@router.post("/check-duplicates")
async def check_duplicates(
    body: SaveRequest,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
) -> dict:
    """Flag which of the supplied transactions/bookings already exist (no write).

    Lets the text/LLM import preview show duplicates before saving, the same way
    the file-upload preview does.
    """
    n = _flag_duplicates(
        db, body.transactions, body.bookings, body.portfolio_id, deposits=body.deposits
    )
    return {
        "transactions": body.transactions,
        "bookings": body.bookings,
        "deposits": body.deposits,
        "duplicate_count": n,
    }


# ---------------------------------------------------------------------------
# One-call file import
# ---------------------------------------------------------------------------

# The deterministic file parsers /import-file can pick, in detection order.
FILE_IMPORT_FORMATS = (
    "indexacapital",
    "myinvestor",
    "coinbase",
    "mintos",
    "generic",
)

# Words in the portfolio's name or entity that point at a format, used only
# when the file's own header settles nothing.
_BROKER_NAME_HINTS = {
    "indexa": "indexacapital",
    "myinvestor": "myinvestor",
    "my investor": "myinvestor",
    "coinbase": "coinbase",
    "mintos": "mintos",
}

# One broker file import at a time: a person and an unattended job may post
# together, and two interleaved imports would both pass the duplicate check.
_IMPORT_LOCK = threading.Lock()


def _detect_file_format(portfolio: Dict, file_bytes: bytes) -> Optional[str]:
    """Pick the deterministic parser for a file, or None.

    The file's header decides; the portfolio's broker name is only the
    fallback for a header that matches nothing.

    Args:
        portfolio: The target portfolio row.
        file_bytes: The raw file.

    Returns:
        One of ``FILE_IMPORT_FORMATS``, or None when nothing matches.

    Raises:
        HTTPException: 400 for an .xlsx (a PDT export, not importable here).
    """
    # An .xlsx is a zip: the PDT template, which spans several brokers and so
    # cannot be saved into one portfolio
    if file_bytes[:4] == b"PK\x03\x04":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "PDT files span several brokers: import them from the web "
                "Import page or the PDT sync, not this endpoint"
            ),
        )
    try:
        text = file_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        return None
    lines = [ln for ln in text.splitlines()[:6]]
    first = lines[0] if lines else ""
    head = "\n".join(lines)
    if "Transaction Type" in head and "Timestamp" in head:
        return "coinbase"
    if "Tipo de pago" in first and "Volumen de negocios" in first:
        return "mintos"
    if ";" in first:
        low = first.lower()
        if "fecha de operación" in low and "concepto" in low and "importe" in low:
            return "myinvestor"
        if ("código isin" in low and "participaciones" in low) or (
            "movimiento" in low and "saldo" in low
        ):
            return "indexacapital"
    if first:
        delimiter = _detect_delimiter(text)
        resolved = {_resolve_header(h) for h in first.split(delimiter)}
        if {"date", "symbol", "type", "quantity", "price", "currency"} <= resolved:
            return "generic"
    names = f"{portfolio.get('name') or ''} {portfolio.get('entity_name') or ''}"
    for hint, fmt in _BROKER_NAME_HINTS.items():
        if hint in names.lower():
            return fmt
    return None


def _import_broker_file(
    db, portfolio: Dict, content: bytes, fmt: Optional[str]
) -> dict:
    """The body of ``/import-file``, run under the import lock."""
    if fmt is None:
        fmt = _detect_file_format(portfolio, content)
        if fmt is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    "Could not tell the file format from the portfolio's broker "
                    "name or the file's header. Looked for: "
                    + ", ".join(FILE_IMPORT_FORMATS)
                    + ". Pass 'format' to choose one."
                ),
            )
    portfolio_id = portfolio["id"]
    try:
        previews, bookings, _deps, skipped = _parse_broker_file(fmt, content)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Failed to parse the file as {fmt}: {e}",
        )
    if not previews and not bookings:
        reasons = sorted({str(sk.get("reason")) for sk in skipped if sk.get("reason")})
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"No rows found in the file (format {fmt})"
            + (": " + "; ".join(reasons[:3]) if reasons else ""),
        )

    # Every row goes to the chosen portfolio, so check duplicates against it
    # and not against the broker name a parser tagged the row with.
    for row in [*previews, *bookings]:
        row.broker = None
    _flag_duplicates(db, previews, bookings, portfolio_id)

    # The web default: the rows its preview leaves ticked. A duplicate and a
    # row the parser marked "skip" stay out, and so does a booking matched only by
    # a near date (it may be the same transfer under another date).
    tx_dups = [t for t in previews if t.is_duplicate]
    parser_skipped = [t for t in previews if t.skip and not t.is_duplicate]
    selected_tx = [t for t in previews if not t.is_duplicate and not t.skip]
    exact_dups = [b for b in bookings if b.is_duplicate and not b._near_match]
    near = [b for b in bookings if b.is_duplicate and b._near_match]
    selected_bk = [b for b in bookings if not b.is_duplicate]

    # The stored rows the left-out duplicates were paired with can't match a
    # selected row: two identical lines against one stored row add one.
    body = SaveRequest(
        transactions=selected_tx,
        bookings=selected_bk,
        portfolio_id=portfolio_id,
        duplicate_action="skip",
        claimed_transaction_ids=[t.duplicate_of for t in tx_dups if t.duplicate_of],
        claimed_booking_ids=[
            b.duplicate_of for b in bookings if b.is_duplicate and b.duplicate_of
        ],
    )
    journal = _ImportJournal()
    batch = ImportBatch("broker")
    try:
        saved = _save_import(db, body, journal, batch=batch)
    except _ImportAborted as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(e)
        )

    warnings: List[str] = []
    if skipped:
        warnings.append(f"{len(skipped)} line(s) in the file were skipped")
    if parser_skipped:
        warnings.append(
            f"{len(parser_skipped)} row(s) were left out because this format "
            "is only approximate for them"
        )
    if near:
        warnings.append(
            f"{len(near)} booking(s) look like stored ones a few days apart and "
            "were left out: import them from the web Import page if they are real"
        )
    settle = [e for e in saved.errors if e.startswith(_SETTLE_FAILED)]
    if settle:
        warnings.append(
            "Rows were saved but own-account transfers were not matched "
            f"({settle[0][len(_SETTLE_FAILED):].strip()}): run the transfer rescan."
        )
    late_dups = len([e for e in saved.errors if e.startswith("DUPLICATE:")])
    return {
        "portfolio_id": portfolio_id,
        "portfolio_name": portfolio.get("name"),
        "format": fmt,
        "parsed": len(previews) + len(bookings),
        "imported": saved.saved,
        "duplicates_skipped": len(tx_dups) + len(exact_dups) + late_dups,
        "bookings_to_review": len(near),
        "bookings_imported": saved.saved_bookings,
        "new_assets": len(saved.new_assets),
        "first_date": saved.date_from,
        "last_date": saved.date_to,
        "warnings": warnings,
        # "Undo import" (import_undo.summary), None when nothing was written
        "undo": batch.save(db),
    }


@router.post("/import-file", response_model=dict)
def import_broker_file(
    file: UploadFile = File(..., description="Broker statement file (CSV or XLSX)"),
    portfolio_id: int = Form(...),
    format_: Optional[str] = Form(None, alias="format"),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Parse, de-duplicate and save a broker file into a portfolio in one call.

    The same parse and duplicate flagging as ``/upload`` and the same save as
    ``/save``, with the web client's default: rows already stored (and rows a
    parser marks as only approximate) are left out, new assets are created, and
    bookings are settled. Deterministic parsers only; the LLM is never used.
    All or nothing: bad input is a 400 and a row that fails to save is a 500;
    in both cases nothing from the call stays stored. Calls are serialised.

    A booking that matches a stored one only by amount a few days apart may be
    the same transfer under another date: it is not saved and is counted in
    ``bookings_to_review``, to import from the web Import page if it is real.

    Args:
        file: The statement.
        portfolio_id: A ``brokerage`` portfolio.
        format_: One of ``FILE_IMPORT_FORMATS``; auto-detected when omitted.

    Returns:
        ``{portfolio_id, portfolio_name, format, parsed, imported,
        duplicates_skipped, bookings_to_review, bookings_imported,
        new_assets, first_date, last_date, warnings, undo}``: counts and
        dates only; ``undo`` is the batch ``POST /import/undo/{batch_id}``
        removes again (None when nothing was written).
    """
    portfolio = db.get_portfolio(portfolio_id)
    if not portfolio or portfolio.get("account_type") != "brokerage":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Portfolio {portfolio_id} is not a brokerage account",
        )
    fmt = (format_ or "").lower().strip() or None
    if fmt == "pdt":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "PDT files span several brokers: import them from the web "
                "Import page or the PDT sync, not this endpoint"
            ),
        )
    if fmt is not None and fmt not in FILE_IMPORT_FORMATS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported format '{fmt}'. Supported: "
            + ", ".join(FILE_IMPORT_FORMATS),
        )
    content = file.file.read()
    with _IMPORT_LOCK:
        return _import_broker_file(db, portfolio, content, fmt)
