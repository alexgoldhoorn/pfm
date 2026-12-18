"""
PDT Google Sheets Sync Router.

Endpoints:
  GET  /api/v1/sync/pdt-config   – return configured spreadsheet ID / service account status
  PUT  /api/v1/sync/pdt-config   – persist spreadsheet ID to DB (app_settings)
  POST /api/v1/sync/pdt-pull     – read from Google Sheet → save to DB
  POST /api/v1/sync/pdt-push     – write DB data → Google Sheet
  POST /api/v1/sync/pdt-api-preview – compare with PDT over its API (reads only)
  POST /api/v1/sync/pdt-api-push    – create the missing rows in PDT over its API
"""

import json
import logging
import os
import threading
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel

from ..auth_middleware import APIKeyManager, require_api_key
from ..dependencies import get_api_key_manager, get_database
from portf_manager.import_dedup import TransactionDeduplicator
from portf_manager.services.transfer_linking import settle_after_bookings
from portf_manager.parsers.pdt_brokers import (
    SETTING_KEY as BROKER_MAP_KEY,
    load_broker_map,
    parse_broker_map,
)
from portf_manager.parsers.pdt_xlsx_parser import (
    _detect_asset_type,
    _pdt_action_to_tx_type,
)
from portf_manager.currency_utils import normalize_gbx_amounts
from portf_manager.database import Database
from portf_manager.services import pdt_api

router = APIRouter()
logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _google_service_account_file() -> str:
    return os.getenv("GOOGLE_SERVICE_ACCOUNT_FILE", "service-account.json")


def _default_spreadsheet_id() -> Optional[str]:
    return os.getenv("GOOGLE_SPREADSHEET_ID") or None


async def _auth(
    request: Request, api_key_manager: APIKeyManager = Depends(get_api_key_manager)
) -> dict:
    return await require_api_key(api_key_manager)(request)


def _google_error_detail(e: Exception) -> str:
    """Extract a human-readable string from a googleapiclient HttpError.

    HttpError.__str__ wraps the message in angle brackets which become invisible
    when rendered as innerHTML.  This pulls the plain message out of the JSON body.
    """
    try:
        from googleapiclient.errors import HttpError as _HttpError
        import json as _json

        if isinstance(e, _HttpError):
            content = _json.loads(e.content or b"{}").get("error", {})
            msg = content.get("message") or f"HTTP {e.status_code}"
            return f"Google API {e.status_code}: {msg}"
    except Exception:
        pass
    return str(e) or repr(e)


def _get_sync(spreadsheet_id: str):
    """Return a PDTSheetsSync instance; raises 503 if Google libs missing."""
    try:
        from portf_manager.parsers.pdt_sheets_sync import PDTSheetsSync
    except ImportError as e:
        raise HTTPException(
            status_code=503,
            detail=f"Google API libraries not installed: {e}",
        )
    return PDTSheetsSync(spreadsheet_id, _google_service_account_file())


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------


class SyncConfigResponse(BaseModel):
    service_account_configured: bool
    service_account_email: Optional[str] = None
    default_spreadsheet_id: Optional[str] = None
    # pfm portfolio name -> PDT broker name (setting ``pdt_broker_map``)
    broker_map: dict[str, str] = {}
    # Whether PDT_API_TOKEN is set (the direct API push)
    api_token_configured: bool = False


class SyncConfigUpdate(BaseModel):
    # Omitted fields are left unchanged
    spreadsheet_id: Optional[str] = None
    # Replaces the whole map; {} clears it
    broker_map: Optional[dict[str, str]] = None


class PullResponse(BaseModel):
    spreadsheet_id: str
    imported_transactions: int
    imported_dividends: int
    imported_bookings: int
    skipped: int
    # Rows already in the DB (a re-run of the same pull adds nothing).
    duplicates_skipped: int = 0
    errors: list[str] = []


class PushResponse(BaseModel):
    spreadsheet_id: str
    transactions_written: int
    dividends_written: int
    bookings_written: int
    spreadsheet_url: str
    # Broker names PDT's import will reject, and other non-fatal problems
    warnings: list[str] = []


class PdtApiCounts(BaseModel):
    transactions: int = 0
    dividends: int = 0
    bookings: int = 0


class PdtApiResponse(BaseModel):
    """Result of the PDT API preview or push."""

    # False for the preview, True once rows were sent
    pushed: bool = False
    # Rows pfm holds that PDT lacks (preview), or that were created (push)
    to_create: PdtApiCounts = PdtApiCounts()
    created: PdtApiCounts = PdtApiCounts()
    # Rows PDT already holds
    in_sync: PdtApiCounts = PdtApiCounts()
    # PDT rows that match nothing in pfm; never touched
    only_in_pdt: PdtApiCounts = PdtApiCounts()
    # Rows left out because of a problem below
    skipped: int = 0
    problems: list[str] = []
    # Rows that changed in pfm after they reached PDT; never touched
    changed: list[str] = []
    # Which PDT security a newly matched asset was tied to
    notes: list[str] = []


class BackupResponse(BaseModel):
    backup_url: str
    title: str


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------


def _sync_config(db: Database) -> SyncConfigResponse:
    """Current sync configuration; the DB-stored sheet ID beats the env var."""
    sa_file = _google_service_account_file()
    email = None
    configured = os.path.exists(sa_file)
    if configured:
        try:
            import json

            with open(sa_file) as f:
                email = json.load(f).get("client_email")
        except Exception:
            pass
    return SyncConfigResponse(
        service_account_configured=configured,
        service_account_email=email,
        default_spreadsheet_id=(
            db.get_setting("google_spreadsheet_id") or _default_spreadsheet_id()
        ),
        broker_map=load_broker_map(db),
        api_token_configured=bool((os.getenv(pdt_api.TOKEN_ENV) or "").strip()),
    )


@router.get("/pdt-config", response_model=SyncConfigResponse)
def get_sync_config(
    db: Database = Depends(get_database), api_key_info: dict = Depends(_auth)
):
    """Return current Google Sheets sync configuration."""
    return _sync_config(db)


@router.put("/pdt-config", response_model=SyncConfigResponse)
def update_sync_config(
    body: SyncConfigUpdate,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Persist the Google Spreadsheet ID and/or the PDT broker map."""
    if body.spreadsheet_id is not None:
        db.set_setting("google_spreadsheet_id", body.spreadsheet_id.strip())
    if body.broker_map is not None:
        cleaned = parse_broker_map(json.dumps(body.broker_map))
        db.set_setting(BROKER_MAP_KEY, json.dumps(cleaned))
    return _sync_config(db)


@router.post("/pdt-pull", response_model=PullResponse)
def pull_from_sheets(
    spreadsheet_id: Optional[str] = Query(
        default=None,
        description="Google Spreadsheet ID (falls back to GOOGLE_SPREADSHEET_ID env var)",
    ),
    portfolio_id: Optional[int] = Query(
        default=None, description="Assign all imported records to this portfolio"
    ),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """
    Pull all data from a PDT-format Google Spreadsheet and save it to the DB.
    Transactions, dividends, and bookings are imported; assets and portfolios
    are auto-created where needed.
    """
    sheet_id = (
        spreadsheet_id
        or db.get_setting("google_spreadsheet_id")
        or _default_spreadsheet_id()
    )
    if not sheet_id:
        raise HTTPException(
            status_code=400,
            detail=(
                "No spreadsheet_id provided and GOOGLE_SPREADSHEET_ID is not set. "
                "Pass ?spreadsheet_id=<ID> or set the env var."
            ),
        )

    sync = _get_sync(sheet_id)

    try:
        result = sync.pull(broker_map=load_broker_map(db))
    except Exception as e:
        logger.exception("Google Sheets pull failed")
        raise HTTPException(
            status_code=502, detail=f"Sheets pull failed: {_google_error_detail(e)}"
        )

    saved_tx = saved_div = saved_bk = 0
    errors: list[str] = []
    dedup = TransactionDeduplicator(db)
    bookings_skipped = 0

    asset_cache: dict = {}

    def get_or_create_asset(
        symbol: str, name: str, asset_type: str, exchange: str, currency: str
    ) -> int:
        sym = symbol.upper()
        if sym not in asset_cache:
            a = db.get_asset_by_symbol(sym)
            asset_cache[sym] = (
                a["id"]
                if a
                else db.create_asset(
                    symbol=sym,
                    name=name,
                    asset_type=asset_type,
                    exchange=exchange,
                    currency=currency,
                    description="Auto-created from PDT Sheets sync",
                )
            )
        return asset_cache[sym]

    for tx in result.transactions:
        try:
            tx_type = _pdt_action_to_tx_type(tx.action)
            if not tx_type:
                continue
            symbol = tx.search if tx.search else tx.name[:20]
            asset_id = get_or_create_asset(
                symbol,
                tx.name,
                _detect_asset_type(tx.name, tx.pdt_type),
                tx.exchange,
                tx.price_currency or "EUR",
            )
            pid = (
                db.get_or_create_portfolio(tx.broker, tx.price_currency or "EUR")
                if tx.broker
                else portfolio_id
            )
            # Normalize GBX (pence) → GBP for UK-listed symbols
            price, _t, fees, currency = normalize_gbx_amounts(
                symbol, tx.price, None, tx.costs or 0.0, tx.price_currency
            )
            base_amount = tx.amount * price
            total_amount = (
                base_amount - fees if tx_type == "sell" else base_amount + fees
            )
            if dedup.find(
                asset_id=asset_id,
                transaction_type=tx_type,
                quantity=tx.amount,
                price=price,
                transaction_date=tx.date.isoformat(),
                portfolio_id=pid,
            ):
                continue
            new_id = db.create_transaction(
                asset_id=asset_id,
                transaction_type=tx_type,
                quantity=tx.amount,
                price=price,
                total_amount=total_amount,
                fees=fees,
                tax=tx.tax or 0.0,
                currency=currency,
                transaction_date=tx.date.isoformat(),
                portfolio_id=pid,
                description="Imported from PDT Sheets sync",
            )
            dedup.inserted(new_id)
            saved_tx += 1
        except Exception as e:
            errors.append(f"TX {tx.search} {tx.date}: {e}")

    for div in result.dividends:
        try:
            symbol = div.search if div.search else div.name[:20]
            asset_id = get_or_create_asset(
                symbol,
                div.name,
                _detect_asset_type(div.name, div.pdt_type),
                div.exchange,
                div.amount_currency or "EUR",
            )
            pid = (
                db.get_or_create_portfolio(div.broker, div.amount_currency or "EUR")
                if div.broker
                else portfolio_id
            )
            if dedup.find(
                asset_id=asset_id,
                transaction_type="dividend",
                quantity=1.0,
                price=div.amount,
                transaction_date=div.date.isoformat(),
                portfolio_id=pid,
            ):
                continue
            new_id = db.create_transaction(
                asset_id=asset_id,
                transaction_type="dividend",
                quantity=1.0,
                price=div.amount,
                total_amount=div.amount,
                fees=div.costs or 0.0,
                tax=div.tax or 0.0,
                currency=div.amount_currency,
                transaction_date=div.date.isoformat(),
                portfolio_id=pid,
                description="Dividend from PDT Sheets sync",
            )
            dedup.inserted(new_id)
            saved_div += 1
        except Exception as e:
            errors.append(f"DIV {div.search} {div.date}: {e}")

    # Match all bookings against what was stored before this pull, then insert
    # the new ones, so rows of this pull are never compared with each other.
    bk_rows = []
    for bk in result.bookings:
        try:
            pid = (
                db.get_or_create_portfolio(bk.broker, bk.currency)
                if bk.broker
                else portfolio_id
            )
        except Exception as e:
            errors.append(f"Booking {bk.date}: {e}")
            continue
        bk_rows.append(
            {
                "date": bk.date.isoformat(),
                "action": bk.action,
                "amount": bk.amount,
                "currency": bk.currency,
                "portfolio_id": pid,
            }
        )
    for row, match in zip(bk_rows, db.match_existing_bookings(bk_rows)):
        if match:
            bookings_skipped += 1
            continue
        try:
            db.create_booking(**row)
            saved_bk += 1
        except Exception as e:
            errors.append(f"Booking {row['date']}: {e}")

    # Once, after the loop, so every new booking is a candidate.
    if saved_bk:
        settle_after_bookings(db)

    return PullResponse(
        spreadsheet_id=sheet_id,
        imported_transactions=saved_tx,
        imported_dividends=saved_div,
        imported_bookings=saved_bk,
        skipped=len(result.skipped),
        duplicates_skipped=dedup.skipped + bookings_skipped,
        errors=errors,
    )


@router.post("/pdt-push", response_model=PushResponse)
def push_to_sheets(
    spreadsheet_id: Optional[str] = Query(
        default=None,
        description="Google Spreadsheet ID (falls back to GOOGLE_SPREADSHEET_ID env var)",
    ),
    portfolio_id: Optional[int] = Query(
        default=None, description="Export only this portfolio (default: all)"
    ),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """
    Push all portfolio data to a PDT-format Google Spreadsheet.
    Overwrites the Transactions, Dividends, and Bookings sheets.
    """
    sheet_id = (
        spreadsheet_id
        or db.get_setting("google_spreadsheet_id")
        or _default_spreadsheet_id()
    )
    if not sheet_id:
        raise HTTPException(
            status_code=400,
            detail=(
                "No spreadsheet_id provided and GOOGLE_SPREADSHEET_ID is not set. "
                "Pass ?spreadsheet_id=<ID> or set the env var."
            ),
        )

    sync = _get_sync(sheet_id)

    try:
        counts = sync.push(db, portfolio_id)
    except Exception as e:
        logger.exception("Google Sheets push failed")
        raise HTTPException(
            status_code=502, detail=f"Sheets push failed: {_google_error_detail(e)}"
        )

    return PushResponse(
        spreadsheet_id=sheet_id,
        transactions_written=counts["transactions"],
        dividends_written=counts["dividends"],
        bookings_written=counts["bookings"],
        spreadsheet_url=f"https://docs.google.com/spreadsheets/d/{sheet_id}/",
        warnings=counts.get("warnings", []),
    )


@router.post("/pdt-backup", response_model=BackupResponse)
def backup_sheet(
    spreadsheet_id: Optional[str] = Query(default=None),
    title: Optional[str] = Query(default=None),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """
    Overwrite the fixed 'Backup — Transactions/Dividends/Bookings' tabs in the
    same spreadsheet with a snapshot of the current data tabs.
    """
    sheet_id = (
        spreadsheet_id
        or db.get_setting("google_spreadsheet_id")
        or _default_spreadsheet_id()
    )
    if not sheet_id:
        raise HTTPException(status_code=400, detail="No spreadsheet_id configured.")

    sync = _get_sync(sheet_id)
    try:
        backup_url = sync.backup_in_place(title)
    except Exception as e:
        logger.exception("Google Sheets backup failed")
        raise HTTPException(
            status_code=502, detail=f"Sheets backup failed: {_google_error_detail(e)}"
        )

    from datetime import date

    backup_title = title or f"PFM Backup {date.today().isoformat()}"
    return BackupResponse(backup_url=backup_url, title=backup_title)


@router.get("/pdt-download")
def download_sheet(
    spreadsheet_id: Optional[str] = Query(default=None),
    fmt: str = Query(default="xlsx"),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """
    Download the Google Spreadsheet via Drive API export (read-only, no quota consumed).
    fmt: xlsx (default) | ods | pdf
    """
    from fastapi.responses import Response

    MIME_TYPES = {
        "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ods": "application/vnd.oasis.opendocument.spreadsheet",
        "pdf": "application/pdf",
    }
    if fmt not in MIME_TYPES:
        fmt = "xlsx"
    mime = MIME_TYPES[fmt]

    sheet_id = (
        spreadsheet_id
        or db.get_setting("google_spreadsheet_id")
        or _default_spreadsheet_id()
    )
    if not sheet_id:
        raise HTTPException(status_code=400, detail="No spreadsheet_id configured.")

    sync = _get_sync(sheet_id)
    try:
        content = sync.export_bytes(mime)
    except Exception as e:
        logger.exception("Google Sheets download failed")
        raise HTTPException(
            status_code=502, detail=f"Sheets download failed: {_google_error_detail(e)}"
        )

    from datetime import date

    filename = f"pdt-backup-{date.today().isoformat()}.{fmt}"
    return Response(
        content=content,
        media_type=mime,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


# ---------------------------------------------------------------------------
# Direct PDT API push
# ---------------------------------------------------------------------------

# One comparison or push at a time: two overlapping pushes would both see the
# same rows as missing (PDT does not guard overlapping creates either)
_pdt_api_lock = threading.Lock()


def _counts(by_kind: dict) -> PdtApiCounts:
    return PdtApiCounts(
        transactions=by_kind.get("transaction", 0),
        dividends=by_kind.get("dividend", 0),
        bookings=by_kind.get("booking", 0),
    )


def _pdt_api_client() -> "pdt_api.PDTApiClient":
    client = pdt_api.client_from_env()
    if client is None:
        raise HTTPException(
            status_code=400,
            detail=(
                f"{pdt_api.TOKEN_ENV} is not set. Create a token in PDT under "
                "Integrations > API and add it to the server's environment."
            ),
        )
    return client


def _pdt_api_http_error(e: "pdt_api.PDTApiError") -> HTTPException:
    """Turn a PDT failure into a 502 that names the rows PDT refused."""
    detail: dict = {
        "message": f"PDT API: {e}",
        "code": e.code,
        "errors": e.lines(),
        "force_available": e.force_available,
    }
    return HTTPException(status_code=502, detail=detail)


def _plan_response(plan: "pdt_api.Plan") -> PdtApiResponse:
    return PdtApiResponse(
        to_create=_counts(plan.counts()),
        in_sync=_counts(plan.in_sync),
        only_in_pdt=_counts(plan.only_in_pdt),
        skipped=plan.skipped,
        problems=plan.problems,
        changed=plan.changed,
        notes=plan.notes,
    )


@router.post("/pdt-api-preview", response_model=PdtApiResponse)
def preview_pdt_api(
    db: Database = Depends(get_database), api_key_info: dict = Depends(_auth)
):
    """Compare pfm with PDT over PDT's API. Reads PDT, changes nothing there."""
    client = _pdt_api_client()
    with _pdt_api_lock:
        try:
            plan = pdt_api.build_plan(db, client)
        except pdt_api.PDTApiError as e:
            logger.warning("PDT API preview failed: %s", e)
            raise _pdt_api_http_error(e)
    return _plan_response(plan)


@router.post("/pdt-api-push", response_model=PdtApiResponse)
def push_pdt_api(
    force: bool = Query(
        default=False,
        description="Pass PDT's force flag on transactions (broker/exchange warnings)",
    ),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Create in PDT every row pfm holds that PDT lacks. Never updates or deletes."""
    client = _pdt_api_client()
    with _pdt_api_lock:
        try:
            plan = pdt_api.build_plan(db, client)
            created = pdt_api.apply_plan(db, client, plan, force=force)
        except pdt_api.PDTApiError as e:
            logger.warning("PDT API push failed: %s", e)
            raise _pdt_api_http_error(e)
    resp = _plan_response(plan)
    resp.pushed = True
    resp.created = _counts(created)
    return resp
