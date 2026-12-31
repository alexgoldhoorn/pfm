"""Read a utility bill (electricity, gas, water) from a PDF.

A bill is untrusted input: it is read in memory, capped in size and pages, and
its text is never stored or logged (it holds a name, tax id and address).

``parse_pdf`` extracts the text and hands it to the first supplier parser that
recognises it. A supplier module has ``matches(text)`` and ``parse(text)`` and
works on text only, so it is tested without a PDF. ``parse`` returns what it
read; ``check_bill`` says whether the figures agree with each other. A bill that
fails a check is never presented as if it were fine.
"""

from dataclasses import asdict, dataclass, field
from datetime import date, timedelta
from io import BytesIO
from typing import List, Optional

MAX_PDF_BYTES = 5 * 1024 * 1024
MAX_PDF_PAGES = 10
# Cents the parts of a bill may be off the total by.
SUM_TOLERANCE_EUR = 0.02
# Units a band's usage may be off the meter readings by: older bills print
# rounded readings.
READING_TOLERANCE = 1.0


class BillReadError(ValueError):
    """The file cannot be read as a bill; the message is safe to show."""


@dataclass
class ParsedBill:
    """What a supplier parser read. Money in EUR, dates as ISO text."""

    kind: str
    supplier: str
    unit: str
    invoice_ref: Optional[str] = None
    issued_on: Optional[str] = None
    due_on: Optional[str] = None
    period_start: Optional[str] = None
    period_end: Optional[str] = None
    usage: Optional[float] = None
    # [{from, to, band, usage, unit_price}]
    usage_lines: List[dict] = field(default_factory=list)
    variable_eur: Optional[float] = None
    fixed_eur: Optional[float] = None
    tax_eur: Optional[float] = None
    other_eur: Optional[float] = None
    total_eur: Optional[float] = None
    # Meter usage per band as printed, only to check the lines against.
    readings: dict = field(default_factory=dict)
    # Lines of the cost summary the parser does not know.
    unknown_lines: List[str] = field(default_factory=list)

    def as_fields(self) -> dict:
        """The bill's stored fields (no readings, no unknown lines)."""
        out = asdict(self)
        out.pop("readings")
        out.pop("unknown_lines")
        out["usage_lines"] = out["usage_lines"] or None
        return out


def extract_text(content: bytes) -> str:
    """The text of a PDF bill.

    Raises:
        BillReadError: not a PDF, too large, protected, or without text.
    """
    if len(content) > MAX_PDF_BYTES:
        raise BillReadError("The file is larger than 5 MB.")
    if not content.lstrip()[:5] == b"%PDF-":
        raise BillReadError("The file is not a PDF.")
    try:
        # Imported here so the app still starts where the package is missing.
        from pypdf import PdfReader
    except ImportError as e:
        raise BillReadError("PDF reading is not installed on the server.") from e
    try:
        reader = PdfReader(BytesIO(content))
        if reader.is_encrypted:
            raise BillReadError("The PDF is protected with a password.")
        if len(reader.pages) > MAX_PDF_PAGES:
            raise BillReadError(f"The PDF has more than {MAX_PDF_PAGES} pages.")
        text = "\n".join(page.extract_text() or "" for page in reader.pages)
    except BillReadError:
        raise
    except Exception as e:
        raise BillReadError("The PDF could not be read; it may be damaged.") from e
    if not text.strip():
        raise BillReadError("The PDF has no text (a scan?). Type the bill instead.")
    return text


def parse_text(text: str) -> ParsedBill:
    """Parse a bill's text with the supplier parser that recognises it.

    Raises:
        BillReadError: no parser knows this supplier's layout.
    """
    from portf_manager.parsers.utility_bills import som_energia

    for parser in (som_energia,):
        if parser.matches(text):
            return parser.parse(text)
    raise BillReadError("This supplier's bill is not known yet. Type the bill instead.")


def parse_pdf(content: bytes) -> ParsedBill:
    """Extract and parse a PDF bill (see ``extract_text`` / ``parse_text``)."""
    return parse_text(extract_text(content))


def _lines_cover_period(bill: ParsedBill) -> bool:
    """Whether each band's lines cover every day of the period exactly once."""
    try:
        start = date.fromisoformat(bill.period_start or "")
        end = date.fromisoformat(bill.period_end or "")
        for band in {line["band"] for line in bill.usage_lines}:
            expected = start
            spans = sorted(
                (date.fromisoformat(x["from"]), date.fromisoformat(x["to"]))
                for x in bill.usage_lines
                if x["band"] == band
            )
            for first, last in spans:
                if first != expected or last < first:
                    return False
                expected = last + timedelta(days=1)
            if expected != end + timedelta(days=1):
                return False
    except ValueError:
        return False
    return True


def check_bill(bill: ParsedBill) -> List[dict]:
    """Problems that make parts of a parsed bill unusable.

    Each is ``{fields, message}``: ``fields`` names the figures that disagree,
    which the caller must not present as read.
    """
    problems: List[dict] = []
    parts_fields = ["variable_eur", "fixed_eur", "tax_eur", "other_eur"]
    parts = [getattr(bill, name) for name in parts_fields]
    if bill.unknown_lines:
        problems.append(
            {
                "fields": parts_fields,
                "message": "The cost summary has lines pfm does not know: "
                + ", ".join(bill.unknown_lines),
            }
        )
    if bill.total_eur is None:
        problems.append({"fields": ["total_eur"], "message": "No total was found."})
    elif any(p is None for p in parts):
        problems.append(
            {"fields": parts_fields, "message": "Not every cost part was found."}
        )
    elif abs(sum(parts) - bill.total_eur) > SUM_TOLERANCE_EUR:
        problems.append(
            {
                "fields": parts_fields,
                "message": f"The parts add up to {sum(parts):.2f}, "
                f"the total says {bill.total_eur:.2f}.",
            }
        )
    if not bill.period_start or not bill.period_end:
        problems.append(
            {
                "fields": ["period_start", "period_end"],
                "message": "No billing period was found.",
            }
        )
    if not bill.usage_lines:
        problems.append({"fields": ["usage"], "message": "No usage was found."})
        return problems
    for band, reading in bill.readings.items():
        used = sum(x["usage"] for x in bill.usage_lines if x["band"] == band)
        if abs(used - reading) > READING_TOLERANCE:
            problems.append(
                {
                    "fields": ["usage", "usage_lines"],
                    "message": f"The {band} usage adds up to {used:.1f}, "
                    f"the meter says {reading:.1f}.",
                }
            )
    if bill.period_start and bill.period_end and not _lines_cover_period(bill):
        problems.append(
            {
                "fields": ["usage_lines"],
                "message": "The usage lines do not cover the whole period.",
            }
        )
    return problems
