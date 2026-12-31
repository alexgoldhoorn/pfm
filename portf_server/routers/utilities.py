"""Utility bills: usage, unit cost and why a bill changed.

A bill explains a bank charge; it never creates or changes a spending row.
Nothing personal on a bill (name, tax id, address, supply point, meter, bank
details) is stored, logged or returned.
"""

from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from pydantic import BaseModel, Field

from portf_manager.database import Database, DatabaseError
from portf_manager.parsers import utility_bills
from portf_manager.services import utilities

from ..auth_middleware import APIKeyManager, require_api_key
from ..dependencies import get_api_key_manager, get_database, reuses_connection
from ..schemas.bounds import DayString, Finite, NonNegative

router = APIRouter()

Kind = Literal["electricity", "gas", "water"]

# Longest period one bill may cover; more is a typing mistake.
MAX_PERIOD_DAYS = 400


async def _auth(
    request: Request, api_key_manager: APIKeyManager = Depends(get_api_key_manager)
) -> dict:
    return await require_api_key(api_key_manager)(request)


class UsageLine(BaseModel):
    """Usage at one price in one time band."""

    from_: DayString = Field(alias="from")
    to: DayString
    band: str = Field(min_length=1, max_length=30)
    usage: NonNegative
    unit_price: NonNegative

    model_config = {"populate_by_name": True}


class BillBody(BaseModel):
    """A bill as saved from the preview or the form."""

    kind: Kind
    supplier: str = Field(min_length=1, max_length=80)
    invoice_ref: Optional[str] = Field(default=None, max_length=60)
    issued_on: Optional[DayString] = None
    due_on: Optional[DayString] = None
    period_start: DayString
    period_end: DayString
    usage: NonNegative
    usage_lines: Optional[List[UsageLine]] = Field(default=None, max_length=60)
    variable_eur: Optional[Finite] = None
    fixed_eur: Optional[Finite] = None
    tax_eur: Optional[Finite] = None
    other_eur: Optional[Finite] = None
    total_eur: Finite
    source: Literal["pdf", "manual"] = "manual"
    notes: Optional[str] = Field(default=None, max_length=500)


class LinkBody(BaseModel):
    """The bank row of a bill; null removes the link."""

    spending_id: Optional[int]


def _bill_fields(body: BillBody) -> dict:
    """Validated columns of a bill.

    Raises:
        HTTPException: 400 naming what does not fit together.
    """
    fields = body.model_dump(by_alias=True)
    fields["supplier"] = body.supplier.strip()
    fields["invoice_ref"] = (body.invoice_ref or "").strip() or None
    fields["notes"] = (body.notes or "").strip() or None
    fields["unit"] = utilities.UNITS[body.kind]

    def refuse(message: str) -> None:
        raise HTTPException(status_code=400, detail=message)

    if not fields["supplier"]:
        refuse("Supplier is required.")
    if body.period_end < body.period_start:
        refuse("The period ends before it starts.")
    if utilities.bill_days(fields) > MAX_PERIOD_DAYS:
        refuse(f"A bill cannot cover more than {MAX_PERIOD_DAYS} days.")
    parts = [fields[name] for name in utilities.PARTS]
    if any(p is not None for p in parts):
        if any(p is None for p in parts):
            refuse("Fill in all four cost parts, or none of them.")
        gap = abs(sum(parts) - body.total_eur)
        if gap > utility_bills.SUM_TOLERANCE_EUR + 1e-9:
            refuse(
                f"The cost parts add up to {sum(parts):.2f}, "
                f"but the total is {body.total_eur:.2f}."
            )
    lines = fields["usage_lines"]
    if lines:
        used = sum(line["usage"] for line in lines)
        if abs(used - body.usage) > utility_bills.READING_TOLERANCE:
            refuse(
                f"The usage lines add up to {used:.1f}, "
                f"but the usage is {body.usage:.1f}."
            )
    return fields


def _refuse_duplicate(db: Database, fields: dict, bill_id: Optional[int]) -> None:
    existing = db.find_duplicate_utility_bill(
        fields["kind"],
        fields["supplier"],
        fields["invoice_ref"],
        fields["period_start"],
        fields["period_end"],
        exclude_id=bill_id,
    )
    if existing:
        raise HTTPException(
            status_code=409,
            detail={"message": "This bill is already saved.", "id": existing},
        )


def _overlap_warnings(
    db: Database, kind: str, start: str, end: str, bill_id: Optional[int] = None
) -> List[str]:
    found = utilities.overlapping_bills(
        db.list_utility_bills(kind), kind, start, end, exclude_id=bill_id
    )
    return [
        f"The period overlaps a saved bill ({b['period_start']} to {b['period_end']})."
        for b in found
    ]


def _bill_out(db: Database, bill_id: int) -> dict:
    """A stored bill with its status; 404 when it does not exist."""
    for bill in utilities.annotated_bills(db):
        if bill["id"] == bill_id:
            return bill
    raise HTTPException(status_code=404, detail="Bill not found")


def _is_unique_error(error: Exception) -> bool:
    return "UNIQUE constraint failed" in str(error)


@router.post("/parse", response_model=dict)
def parse_bill(
    file: UploadFile = File(..., description="PDF bill"),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Read one PDF bill; writes nothing.

    Figures that disagree with each other come back empty, with the reason in
    ``problems``.

    Returns:
        ``{bill, problems, warnings, duplicate_id}``.
    """
    content = file.file.read(utility_bills.MAX_PDF_BYTES + 1)
    try:
        parsed = utility_bills.parse_pdf(content)
    except utility_bills.BillReadError as e:
        raise HTTPException(status_code=422, detail=str(e))
    problems = utility_bills.check_bill(parsed)
    bill = parsed.as_fields()
    for problem in problems:
        for name in problem["fields"]:
            bill[name] = None
    warnings: List[str] = []
    duplicate_id = None
    if bill["period_start"] and bill["period_end"]:
        duplicate_id = db.find_duplicate_utility_bill(
            bill["kind"],
            bill["supplier"],
            bill["invoice_ref"],
            bill["period_start"],
            bill["period_end"],
        )
        if not duplicate_id:
            warnings = _overlap_warnings(
                db, bill["kind"], bill["period_start"], bill["period_end"]
            )
    return {
        "bill": {**bill, "source": "pdf"},
        "problems": [p["message"] for p in problems],
        "warnings": warnings,
        "duplicate_id": duplicate_id,
    }


@router.get("/summary", response_model=dict)
@reuses_connection
def get_summary(
    months: int = Query(default=24, ge=1, le=120),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Per utility: months, the last 12, years, what changed, and gaps."""
    return utilities.summarize(db, months)


@router.get("/bills", response_model=List[dict])
@reuses_connection
def list_bills(
    kind: Optional[Kind] = None,
    year: Optional[int] = Query(default=None, ge=1970, le=2199),
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Bills newest first, with the status of their bank charge.

    ``year`` keeps the bills whose period touches that year.
    """
    bills = [
        b
        for b in utilities.annotated_bills(db)
        if (kind is None or b["kind"] == kind)
        and (
            year is None
            or int(b["period_start"][:4]) <= year <= int(b["period_end"][:4])
        )
    ]
    return sorted(bills, key=lambda b: (b["period_end"], b["id"]), reverse=True)


@router.post("/bills", response_model=dict, status_code=201)
def create_bill(
    body: BillBody,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Save a bill and look for its bank charge; 409 when it is stored already."""
    fields = _bill_fields(body)
    _refuse_duplicate(db, fields, None)
    warnings = _overlap_warnings(
        db, fields["kind"], fields["period_start"], fields["period_end"]
    )
    try:
        bill_id = db.create_utility_bill(**fields)
    except DatabaseError as e:
        if _is_unique_error(e):
            _refuse_duplicate(db, fields, None)
        raise
    utilities.link_bills_quietly(db)
    return {**_bill_out(db, bill_id), "warnings": warnings}


@router.put("/bills/{bill_id}", response_model=dict)
def update_bill(
    bill_id: int,
    body: BillBody,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Replace a bill's figures.

    A link whose amount no longer matches is dropped, and the charge is looked
    for again.
    """
    existing = db.get_utility_bill(bill_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Bill not found")
    fields = _bill_fields(body)
    _refuse_duplicate(db, fields, bill_id)
    db.update_utility_bill(bill_id, **fields)
    if existing["spending_id"] and abs(existing["total_eur"] - body.total_eur) >= 0.005:
        db.set_utility_bill_link(bill_id, None, None)
    utilities.link_bills_quietly(db)
    warnings = _overlap_warnings(
        db, fields["kind"], fields["period_start"], fields["period_end"], bill_id
    )
    return {**_bill_out(db, bill_id), "warnings": warnings}


@router.delete("/bills/{bill_id}", response_model=dict)
def delete_bill(
    bill_id: int,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Delete a bill; its bank row stays."""
    if not db.delete_utility_bill(bill_id):
        raise HTTPException(status_code=404, detail="Bill not found")
    return {"deleted": True, "id": bill_id}


@router.get("/bills/{bill_id}/candidates", response_model=List[dict])
def list_candidates(
    bill_id: int,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Bank rows that could be this bill's charge, the supplier's own first."""
    bill = db.get_utility_bill(bill_id)
    if not bill:
        raise HTTPException(status_code=404, detail="Bill not found")
    return [
        {
            "id": row["id"],
            "date": str(row["date"])[:10],
            "merchant": row.get("merchant") or row.get("description"),
            "account": row.get("portfolio_name"),
            "amount": row["amount"],
            "names_supplier": row["names_supplier"],
        }
        for row in utilities.find_candidates(db, bill)
    ]


@router.put("/bills/{bill_id}/link", response_model=dict)
def set_link(
    bill_id: int,
    body: LinkBody,
    db: Database = Depends(get_database),
    api_key_info: dict = Depends(_auth),
):
    """Link a bill to its bank row, or remove the link for good (null)."""
    bill = db.get_utility_bill(bill_id)
    if not bill:
        raise HTTPException(status_code=404, detail="Bill not found")
    if body.spending_id is None:
        db.set_utility_bill_link(bill_id, None, "rejected")
        return _bill_out(db, bill_id)
    row = db.get_spending_transaction(body.spending_id)
    if not row:
        raise HTTPException(status_code=404, detail="Bank row not found")
    if row.get("is_transfer"):
        raise HTTPException(status_code=400, detail="That bank row is a transfer.")
    if abs(float(row["amount"]) + float(bill["total_eur"])) >= 0.005:
        raise HTTPException(
            status_code=400, detail="The amounts of the bill and the bank row differ."
        )
    try:
        db.set_utility_bill_link(bill_id, body.spending_id, "manual")
    except DatabaseError as e:
        if _is_unique_error(e):
            raise HTTPException(
                status_code=409, detail="That bank row belongs to another bill."
            )
        raise
    # The bank's name for this supplier is known now: try its other bills.
    utilities.link_bills_quietly(db)
    return _bill_out(db, bill_id)
