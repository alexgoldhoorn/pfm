"""Som Energia electricity bills (2.0TD, three time bands, Catalan layout).

The cost summary on the first page gives the parts; the detail gives usage and
price per band. A price change inside the period prints one usage block per
price, so a bill has one or more blocks.
"""

import re
from datetime import datetime
from typing import Optional

from portf_manager.parsers.utility_bills import ParsedBill

SUPPLIER = "Som Energia"
BANDS = ("peak", "mid", "off-peak")

_NUM = r"-?[\d.]*\d(?:,\d+)?"
_DATE = r"\d{2}/\d{2}/\d{4}"
_THREE = rf"({_NUM}) ({_NUM}) ({_NUM})"

# Label at the start of a summary line -> cost part.
_SUMMARY = (
    ("Potència contractada", "fixed_eur"),
    ("Electricitat utilitzada", "variable_eur"),
    ("Bo social", "fixed_eur"),
    ("Impost d'electricitat", "tax_eur"),
    ("Lloguer del comptador", "fixed_eur"),
    ("IVA", "tax_eur"),
    ("Donatiu voluntari", "other_eur"),
    ("TOTAL IMPORT FACTURA", "total_eur"),
)
_SUMMARY_LINE = re.compile(rf"^(?P<label>\S.*?)\s+(?P<amount>{_NUM}) €$")
_USAGE = re.compile(rf"Electricitat utilitzada \[kWh\](?: \(\w+\))? {_THREE}\s*$", re.M)
_PRICE = re.compile(rf"Preu energia \[€/kWh\] {_THREE}\s*$", re.M)
_SPAN = re.compile(rf"kWh x €/kWh \(del ({_DATE}) al ({_DATE})\)")
_READING = re.compile(rf"Total per[ií]ode \(1\) {_THREE}")


def _number(text: str) -> float:
    """A Spanish-format number (``1.234,56``) as a float."""
    return float(text.replace(".", "").replace(",", "."))


def _iso(text: str) -> str:
    return datetime.strptime(text, "%d/%m/%Y").date().isoformat()


def _find_date(label: str, text: str) -> Optional[str]:
    match = re.search(rf"{label}:?\s*({_DATE})", text)
    return _iso(match.group(1)) if match else None


def matches(text: str) -> bool:
    """Whether the text is a Som Energia bill in the known layout."""
    return "Som Energia" in text and "RESUM DE LA FACTURA" in text


def _read_summary(text: str, bill: ParsedBill) -> None:
    """Fill the cost parts and the total from the first-page summary."""
    start = text.find("RESUM DE LA FACTURA")
    parts = {}
    for raw in text[start:].splitlines()[1:]:
        match = _SUMMARY_LINE.match(raw.strip())
        if not match:
            continue
        label, amount = match.group("label"), _number(match.group("amount"))
        part = next((p for name, p in _SUMMARY if label.startswith(name)), None)
        if part is None:
            bill.unknown_lines.append(label[:60])
            continue
        parts[part] = round(parts.get(part, 0.0) + amount, 2)
        if part == "total_eur":
            break
    # A bill without a donation simply has no such line.
    parts.setdefault("other_eur", 0.0)
    for name, value in parts.items():
        setattr(bill, name, value)


def _read_usage(text: str, bill: ParsedBill) -> None:
    """Fill usage per band and price from the detail."""
    detail = text[text.find("DETALL DE LA FACTURA") :]
    usage, prices, spans = (
        _USAGE.findall(detail),
        _PRICE.findall(detail),
        _SPAN.findall(detail),
    )
    if not usage or not len(usage) == len(prices) == len(spans):
        return
    for used, price, (first, last) in zip(usage, prices, spans):
        for band, amount, unit_price in zip(BANDS, used, price):
            bill.usage_lines.append(
                {
                    "from": _iso(first),
                    "to": _iso(last),
                    "band": band,
                    "usage": _number(amount),
                    "unit_price": _number(unit_price),
                }
            )
    bill.usage = round(sum(x["usage"] for x in bill.usage_lines), 3)
    reading = _READING.search(text)
    if reading:
        bill.readings = dict(zip(BANDS, map(_number, reading.groups())))


def parse(text: str) -> ParsedBill:
    """Read a bill's text; missing figures stay None (see ``check_bill``)."""
    bill = ParsedBill(kind="electricity", supplier=SUPPLIER, unit="kWh")
    ref = re.search(r"Núm\. de factura:\s*(\S+)", text)
    bill.invoice_ref = ref.group(1) if ref else None
    bill.issued_on = _find_date("Data de la factura", text)
    bill.due_on = _find_date("Data venciment de la factura", text)
    period = re.search(rf"Període facturat: del ({_DATE}) al ({_DATE})", text)
    if period:
        bill.period_start, bill.period_end = map(_iso, period.groups())
    _read_summary(text, bill)
    _read_usage(text, bill)
    return bill
