"""
Transactions Router for Portfolio Management API

Handles transaction recording and retrieval.
"""

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from typing import List, Optional
from pydantic import BaseModel, ValidationInfo, field_validator
from pydantic_core import PydanticCustomError

from ..dependencies import get_database
from ..auth_middleware import APIKeyManager, require_api_key
from ..dependencies import get_api_key_manager
from portf_manager.database import Database
from portf_manager.services import statement_reconcile
from .imports import _IMPORT_LOCK
from ..schemas.bounds import (
    DateString,
    Finite,
    NonNegative,
    body_error,
    check_tx_price,
    check_tx_quantity,
    check_tx_type,
)

router = APIRouter()


class TransactionResponse(BaseModel):
    id: int
    asset_id: int
    portfolio_id: Optional[int] = None
    portfolio_name: Optional[str] = None
    transaction_type: str
    quantity: float
    price: float
    total_amount: float
    fees: float = 0.0
    tax: float = 0.0
    # str, not `date`: LLM imports keep the statement's time-of-day
    # ('...T18:14:15'), which Pydantic rejects for `date` fields (500).
    transaction_date: str
    description: Optional[str] = None
    symbol: Optional[str] = None
    name: Optional[str] = None
    currency: Optional[str] = None


# API Key authentication dependency
async def get_api_key_auth_for_transactions(
    request: Request, api_key_manager: APIKeyManager = Depends(get_api_key_manager)
) -> dict:
    """Helper function for API key authentication in transaction endpoints."""
    return await require_api_key(api_key_manager)(request)


@router.get("/", response_model=List[TransactionResponse])
async def list_transactions(
    limit: Optional[int] = Query(
        default=100, description="Number of transactions to return"
    ),
    symbol: Optional[str] = Query(default=None, description="Filter by asset symbol"),
    portfolio_id: Optional[int] = Query(
        default=None, description="Filter by portfolio"
    ),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(get_api_key_auth_for_transactions),
):
    """Get all transactions."""
    try:
        if symbol:
            asset_data = db.get_asset_by_symbol(symbol.upper())
            if not asset_data:
                raise HTTPException(
                    status_code=404,
                    detail=f"Asset with symbol '{symbol.upper()}' not found",
                )
            transactions = db.get_transactions_by_asset(asset_data["id"])
        else:
            transactions = db.get_all_transactions(
                limit=limit, portfolio_id=portfolio_id
            )

        return [TransactionResponse(**tx) for tx in transactions]
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=500, detail=f"Error retrieving transactions: {str(e)}"
        )


class TransactionCreateRequest(BaseModel):
    """Schema for creating a new transaction.

    Bounds (422 with a plain ``msg``, ``loc`` ``["body", <field>]``): quantity
    > 0 (>= 0 for dividend/interest), price >= 0 (any sign for
    dividend/interest: imports store reversals as a negative price), fees and
    tax >= 0, every number finite and at most 1e12, the date within
    1970-01-01 .. today + 1 year. ``transaction_type`` is declared before
    quantity and price so their validators can read it.
    """

    asset_id: int
    transaction_type: str
    quantity: float
    price: float
    total_amount: Finite
    transaction_date: DateString
    portfolio_id: Optional[int] = None
    fees: NonNegative = 0.0
    tax: NonNegative = 0.0
    currency: Optional[str] = None
    description: Optional[str] = None
    user_id: Optional[int] = None

    @field_validator("transaction_type")
    @classmethod
    def _type(cls, value: str) -> str:
        return check_tx_type(value)

    @field_validator("quantity")
    @classmethod
    def _quantity(cls, value: float, info: ValidationInfo) -> float:
        return check_tx_quantity(value, info.data.get("transaction_type"))

    @field_validator("price")
    @classmethod
    def _price(cls, value: float, info: ValidationInfo) -> float:
        return check_tx_price(value, info.data.get("transaction_type"))


def _possible_duplicate(
    db: Database,
    asset_id: int,
    transaction_type: str,
    quantity: float,
    price: float,
    transaction_date: str,
    portfolio_id: Optional[int],
) -> Optional[dict]:
    """Return the stored transaction a new one would duplicate, or None.

    Same rules as every import (``Database.find_duplicate_transaction``): the
    cash amount within a cent for dividends and interest, quantity and price
    (or a price within 0.1% at the same cash amount) for trades, same asset,
    type, portfolio and date, whichever path wrote the stored row.

    Returns:
        ``{id, date, transaction_type, quantity, price, portfolio_id}`` of the
        match, or None.
    """
    match = db.find_duplicate_transaction(
        asset_id=asset_id,
        transaction_type=transaction_type.lower(),
        quantity=quantity,
        price=price,
        transaction_date=transaction_date,
        portfolio_id=portfolio_id,
    )
    if not match:
        return None
    return {
        "id": match["id"],
        "date": match["transaction_date"],
        "transaction_type": match["transaction_type"],
        "quantity": match["quantity"],
        "price": match["price"],
        "portfolio_id": match["portfolio_id"],
    }


@router.post("/", response_model=dict)
async def create_transaction(
    request: TransactionCreateRequest,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(get_api_key_auth_for_transactions),
) -> dict:
    """Create a new transaction.

    Hand entry accepts anything, duplicates included (a second identical trade
    can be real). When a matching transaction is already stored, the response
    names it in ``possible_duplicate`` (None otherwise); the row is saved
    either way. The web form asks ``GET /duplicate-check`` before saving.
    """
    try:
        # Validate that the asset exists
        asset = db.get_asset(request.asset_id)
        if not asset:
            raise HTTPException(
                status_code=404, detail=f"Asset with ID {request.asset_id} not found"
            )

        # Validate portfolio if provided
        if request.portfolio_id:
            portfolio = db.get_portfolio(request.portfolio_id)
            if not portfolio:
                raise HTTPException(
                    status_code=404,
                    detail=f"Portfolio with ID {request.portfolio_id} not found",
                )

        # Checked before the insert, or the new row would match itself.
        possible_duplicate = _possible_duplicate(
            db,
            request.asset_id,
            request.transaction_type,
            request.quantity,
            request.price,
            request.transaction_date,
            request.portfolio_id,
        )

        # Create the transaction
        transaction_id = db.create_transaction(
            asset_id=request.asset_id,
            transaction_type=request.transaction_type.lower(),
            quantity=request.quantity,
            price=request.price,
            total_amount=request.total_amount,
            transaction_date=request.transaction_date,
            portfolio_id=request.portfolio_id,
            fees=request.fees,
            tax=request.tax,
            currency=request.currency,
            description=request.description,
            user_id=request.user_id,
        )

        return {
            "message": "Transaction created successfully",
            "id": transaction_id,
            "asset_id": request.asset_id,
            "transaction_type": request.transaction_type,
            "quantity": request.quantity,
            "price": request.price,
            "transaction_date": request.transaction_date,
            "possible_duplicate": possible_duplicate,
        }

    except (HTTPException, RequestValidationError):
        raise
    except Exception as e:
        raise HTTPException(
            status_code=500, detail=f"Failed to create transaction: {str(e)}"
        )


class ReconcileRow(TransactionCreateRequest):
    """One statement row to reconcile; a broker account is required."""

    portfolio_id: int
    # The raw statement line or another id of the source row. The same
    # source_ref twice in one request is one row fed twice.
    source_ref: Optional[str] = None


class ReconcileRequest(BaseModel):
    """Statement rows to reconcile against the stored transactions."""

    rows: List[ReconcileRow]
    # Preview by default: the caller sees what would be added first.
    dry_run: bool = True


@router.post("/reconcile", response_model=dict)
def reconcile_transactions(
    request: ReconcileRequest,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(get_api_key_auth_for_transactions),
) -> dict:
    """Add the statement rows that are not stored yet (idempotent).

    Every row is matched against all stored rows of its portfolio, asset, type
    and date, whichever import path wrote them; see
    ``portf_manager.services.statement_reconcile``. Use this, not one
    ``POST /transactions`` per row, to back-fill rows after a reconciliation.
    """
    for i, row in enumerate(request.rows):
        if not db.get_asset(row.asset_id):
            raise HTTPException(
                status_code=404, detail=f"row {i}: asset {row.asset_id} not found"
            )
        if not db.get_portfolio(row.portfolio_id):
            raise HTTPException(
                status_code=404,
                detail=f"row {i}: portfolio {row.portfolio_id} not found",
            )
    rows = [r.model_dump(exclude={"user_id"}) for r in request.rows]
    if request.dry_run:
        result = statement_reconcile.reconcile_transactions(db, rows, dry_run=True)
    else:
        # An apply writes rows and replaces the broker "Undo import" batch, so
        # it never interleaves with a broker import or an undo (plain def: the
        # wait for the lock runs in the threadpool, not the event loop).
        with _IMPORT_LOCK:
            result = statement_reconcile.reconcile_transactions(db, rows, dry_run=False)
    result["dry_run"] = request.dry_run
    return result


# Single-segment GET: registered before "/{transaction_id}".
@router.get("/duplicate-check", response_model=dict)
def duplicate_check(
    asset_id: int = Query(...),
    transaction_type: str = Query(...),
    quantity: float = Query(...),
    price: float = Query(...),
    transaction_date: DateString = Query(...),
    portfolio_id: Optional[int] = Query(None),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(get_api_key_auth_for_transactions),
) -> dict:
    """Say whether a transaction about to be entered by hand is already stored.

    Writes nothing. The web "Add transaction" form calls it before saving and
    asks "Save anyway?" when it finds one; saving is never blocked.

    Returns:
        ``{"possible_duplicate": {id, date, transaction_type, quantity, price,
        portfolio_id} | None}``.
    """
    try:
        kind = check_tx_type(transaction_type)
    except PydanticCustomError as e:
        raise HTTPException(status_code=422, detail=e.message())
    if not db.get_asset(asset_id):
        raise HTTPException(status_code=404, detail=f"Asset {asset_id} not found")
    return {
        "possible_duplicate": _possible_duplicate(
            db,
            asset_id,
            kind,
            quantity,
            price,
            transaction_date,
            portfolio_id,
        )
    }


@router.get("/{transaction_id}")
async def get_transaction(
    transaction_id: int,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(get_api_key_auth_for_transactions),
):
    """Get a specific transaction by ID."""
    try:
        transaction = db.get_transaction(transaction_id)
        if not transaction:
            raise HTTPException(status_code=404, detail="Transaction not found")

        return TransactionResponse(**transaction)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=500, detail=f"Error retrieving transaction: {str(e)}"
        )


class TransactionUpdateRequest(BaseModel):
    """Schema for updating a transaction.

    The create bounds apply to the fields sent. Without a type in the body,
    quantity and price only get the loose (dividend/interest) rule here; the
    endpoint re-checks them against the stored type.
    """

    transaction_type: Optional[str] = None
    quantity: Optional[float] = None
    price: Optional[float] = None
    fees: Optional[NonNegative] = None
    tax: Optional[NonNegative] = None
    currency: Optional[str] = None
    transaction_date: Optional[DateString] = None
    portfolio_id: Optional[int] = None
    description: Optional[str] = None

    @field_validator("transaction_type")
    @classmethod
    def _type(cls, value: Optional[str]) -> Optional[str]:
        return None if value is None else check_tx_type(value)

    @field_validator("quantity")
    @classmethod
    def _quantity(cls, value: Optional[float], info: ValidationInfo):
        if value is None:
            return None
        return check_tx_quantity(value, info.data.get("transaction_type"))

    @field_validator("price")
    @classmethod
    def _price(cls, value: Optional[float], info: ValidationInfo):
        if value is None:
            return None
        return check_tx_price(value, info.data.get("transaction_type"))


def _check_against_type(request: TransactionUpdateRequest, existing: dict) -> None:
    """Apply the type-dependent quantity/price rules with the stored type.

    Only when the body names no type (the schema already checked otherwise).
    Raises a 422 shaped like a schema error.
    """
    if request.transaction_type is not None:
        return
    tx_type = (existing.get("transaction_type") or "").lower() or None
    checks = (
        ("quantity", request.quantity, check_tx_quantity),
        ("price", request.price, check_tx_price),
    )
    for field, value, check in checks:
        if value is None:
            continue
        try:
            check(value, tx_type)
        except PydanticCustomError as exc:
            raise body_error(field, exc, value)


@router.put("/{transaction_id}", response_model=dict)
async def update_transaction(
    transaction_id: int,
    request: TransactionUpdateRequest,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(get_api_key_auth_for_transactions),
) -> dict:
    """Update a transaction."""
    try:
        # Check if transaction exists
        existing_transaction = db.get_transaction(transaction_id)
        if not existing_transaction:
            raise HTTPException(status_code=404, detail="Transaction not found")
        _check_against_type(request, existing_transaction)

        # Prepare update fields
        update_fields = {}
        if request.quantity is not None:
            update_fields["quantity"] = request.quantity
        if request.price is not None:
            update_fields["price"] = request.price
        if request.transaction_date is not None:
            update_fields["transaction_date"] = request.transaction_date
        if request.transaction_type is not None:
            update_fields["transaction_type"] = request.transaction_type.lower()
        if request.fees is not None:
            update_fields["fees"] = request.fees
        if request.tax is not None:
            update_fields["tax"] = request.tax
        if request.currency is not None:
            update_fields["currency"] = request.currency
        if request.portfolio_id is not None:
            update_fields["portfolio_id"] = request.portfolio_id
        if request.description is not None:
            update_fields["description"] = request.description

        # Recalculate total_amount when quantity, price, or fees change
        if (
            request.quantity is not None
            or request.price is not None
            or request.fees is not None
        ):
            new_quantity = (
                request.quantity
                if request.quantity is not None
                else existing_transaction["quantity"]
            )
            new_price = (
                request.price
                if request.price is not None
                else existing_transaction["price"]
            )
            new_fees = (
                request.fees
                if request.fees is not None
                else existing_transaction.get("fees", 0) or 0
            )
            tx_type = (
                request.transaction_type or existing_transaction["transaction_type"]
            ).lower()
            base = new_quantity * new_price
            update_fields["total_amount"] = (
                base - new_fees if tx_type == "sell" else base + new_fees
            )

        if not update_fields:
            raise HTTPException(status_code=400, detail="No fields provided for update")

        # Update the transaction
        success = db.update_transaction(transaction_id, **update_fields)

        if not success:
            raise HTTPException(status_code=500, detail="Failed to update transaction")

        return {
            "message": "Transaction updated successfully",
            "id": transaction_id,
            "updated_fields": list(update_fields.keys()),
        }

    except (HTTPException, RequestValidationError):
        raise
    except Exception as e:
        raise HTTPException(
            status_code=500, detail=f"Error updating transaction: {str(e)}"
        )


@router.delete("/{transaction_id}", response_model=dict)
async def delete_transaction(
    transaction_id: int,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(get_api_key_auth_for_transactions),
) -> dict:
    """Delete a transaction."""
    try:
        # Check if transaction exists
        existing_transaction = db.get_transaction(transaction_id)
        if not existing_transaction:
            raise HTTPException(status_code=404, detail="Transaction not found")

        # Delete the transaction
        success = db.delete_transaction(transaction_id)

        if not success:
            raise HTTPException(status_code=500, detail="Failed to delete transaction")

        return {
            "message": "Transaction deleted successfully",
            "id": transaction_id,
            "deleted_transaction": existing_transaction,
        }

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=500, detail=f"Error deleting transaction: {str(e)}"
        )
