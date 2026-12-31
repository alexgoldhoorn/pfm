"""Utility-bill parsing. Every bill here is invented; never use a real one."""

from io import BytesIO

import pytest

from portf_manager.parsers import utility_bills
from portf_manager.parsers.utility_bills import (
    BillReadError,
    check_bill,
    extract_text,
    parse_pdf,
    parse_text,
)

# One tariff: 100 + 50 + 50 kWh; 20 + 10 + 5 = 35 energy, 10 power, 1 + 1 fixed.
ONE_TARIFF = """Som Energia, SCCL
RESUM DE LA FACTURA
Potència contractada 10,00 €
Electricitat utilitzada 35,00 €
Bo social 1,00 €
Impost d'electricitat 2,00 €
Lloguer del comptador 1,00 €
IVA 21% 10,00 €
Donatiu voluntari (0,01 €/kWh) (exempt d'IVA) 2,00 €
TOTAL IMPORT FACTURA 61,00 €
DADES DE LA TITULARITAT
Nom del / de la titular del contracte: Example, Person
Lectura inicial (31/01/2030) (real) 1.000 2.000 3.000
Lectura final (02/03/2030) (real) 1.100 2.050 3.050
Total període (1) 100 50 50
Núm. de factura: FE0000000001
Data de la factura: 05/03/2030
Període facturat: del 01/02/2030 al 02/03/2030
Data venciment de la factura: 12/03/2030
DETALL DE LA FACTURA
Electricitat utilitzada [kWh] (real) 100 50,000 50
Preu energia [€/kWh] 0,20 0,2 0,1
kWh x €/kWh (del 01/02/2030 al 02/03/2030) 20,00 € 10,00 € 5,00 € 35,00 € 21%
TOTAL FACTURA 61,00 €
"""

TWO_TARIFFS = ONE_TARIFF.replace(
    """Electricitat utilitzada [kWh] (real) 100 50,000 50
Preu energia [€/kWh] 0,20 0,2 0,1
kWh x €/kWh (del 01/02/2030 al 02/03/2030) 20,00 € 10,00 € 5,00 € 35,00 € 21%
""",
    """Electricitat utilitzada [kWh] (real) 60 30 30
Preu energia [€/kWh] 0,20 0,2 0,1
kWh x €/kWh (del 01/02/2030 al 20/02/2030) 12,00 € 6,00 € 3,00 € 21,00 € 21%
Electricitat utilitzada [kWh] 40,4 20 20
Preu energia [€/kWh] 0,25 0,2 0,1
kWh x €/kWh (del 21/02/2030 al 02/03/2030) 10,10 € 4,00 € 2,00 € 16,10 € 21%
""",
)


def _pdf(text: str, pages: int = 1, password: str | None = None) -> bytes:
    from reportlab.lib.pdfencrypt import StandardEncryption
    from reportlab.pdfgen.canvas import Canvas

    out = BytesIO()
    lock = StandardEncryption(password) if password else None
    canvas = Canvas(out, encrypt=lock)
    for _ in range(pages):
        for i, line in enumerate(text.splitlines()):
            canvas.drawString(30, 800 - 14 * i, line)
        canvas.showPage()
    canvas.save()
    return out.getvalue()


def test_a_bill_with_one_tariff_is_read_in_full():
    bill = parse_text(ONE_TARIFF)
    assert (bill.kind, bill.supplier, bill.unit) == (
        "electricity",
        "Som Energia",
        "kWh",
    )
    assert bill.invoice_ref == "FE0000000001"
    assert (bill.issued_on, bill.due_on) == ("2030-03-05", "2030-03-12")
    assert (bill.period_start, bill.period_end) == ("2030-02-01", "2030-03-02")
    assert bill.usage == 200.0
    assert bill.variable_eur == 35.0
    # power + social bonus + meter rental
    assert bill.fixed_eur == 12.0
    # electricity tax + VAT
    assert bill.tax_eur == 12.0
    assert bill.other_eur == 2.0
    assert bill.total_eur == 61.0
    assert bill.usage_lines[0] == {
        "from": "2030-02-01",
        "to": "2030-03-02",
        "band": "peak",
        "usage": 100.0,
        "unit_price": 0.2,
    }
    assert check_bill(bill) == []


def test_a_price_change_inside_the_period_gives_a_line_per_price():
    bill = parse_text(TWO_TARIFFS)
    assert [x["unit_price"] for x in bill.usage_lines if x["band"] == "peak"] == [
        0.2,
        0.25,
    ]
    assert bill.usage == 200.4
    # 0.4 off the rounded meter reading is fine
    assert check_bill(bill) == []


def test_a_reduced_tax_rate_and_no_donation_are_read():
    text = (
        ONE_TARIFF.replace("IVA 21% 10,00", "IVA 10% 5,00")
        .replace("Donatiu voluntari (0,01 €/kWh) (exempt d'IVA) 2,00 €\n", "")
        .replace("TOTAL IMPORT FACTURA 61,00", "TOTAL IMPORT FACTURA 54,00")
    )
    bill = parse_text(text)
    assert (bill.tax_eur, bill.other_eur, bill.total_eur) == (7.0, 0.0, 54.0)
    assert check_bill(bill) == []


def test_parts_that_do_not_add_up_are_reported():
    bill = parse_text(ONE_TARIFF.replace("Bo social 1,00", "Bo social 4,00"))
    (problem,) = check_bill(bill)
    assert "variable_eur" in problem["fields"]
    assert problem["message"] == "The parts add up to 64.00, the total says 61.00."


def test_a_cost_line_pfm_does_not_know_is_named_not_guessed():
    text = ONE_TARIFF.replace(
        "Bo social 1,00 €", "Bo social 1,00 €\nExcés de potència 3,00 €"
    ).replace("FACTURA 61,00", "FACTURA 64,00")
    messages = [p["message"] for p in check_bill(parse_text(text))]
    assert any("Excés de potència" in m for m in messages)


def test_usage_far_from_the_meter_reading_is_reported():
    bill = parse_text(ONE_TARIFF.replace("(1) 100 50 50", "(1) 140 50 50"))
    (problem,) = check_bill(bill)
    assert problem["fields"] == ["usage", "usage_lines"]


def test_usage_lines_with_a_hole_are_reported():
    bill = parse_text(
        TWO_TARIFFS.replace("(del 21/02/2030 al 02", "(del 23/02/2030 al 02")
    )
    (problem,) = check_bill(bill)
    assert problem["message"] == "The usage lines do not cover the whole period."


def test_a_bill_without_a_detail_page_reports_the_missing_usage():
    bill = parse_text(ONE_TARIFF.split("DETALL DE LA FACTURA")[0])
    assert bill.usage is None
    assert ["usage"] in [p["fields"] for p in check_bill(bill)]


def test_another_supplier_is_refused():
    with pytest.raises(BillReadError, match="not known yet"):
        parse_text("Example Gas\nTotal 10,00 €")


def test_a_real_pdf_goes_all_the_way():
    bill = parse_pdf(_pdf(ONE_TARIFF.replace("€", "EUR")))
    # the standard PDF fonts have no euro sign, so amounts are not read here
    assert bill.invoice_ref == "FE0000000001"
    assert bill.period_start == "2030-02-01"


def test_extraction_refuses_what_is_not_a_readable_bill():
    with pytest.raises(BillReadError, match="not a PDF"):
        extract_text(b"hello")
    with pytest.raises(BillReadError, match="damaged"):
        extract_text(b"%PDF-1.4 nothing here")
    with pytest.raises(BillReadError, match="no text"):
        extract_text(_pdf(""))
    with pytest.raises(BillReadError, match="password"):
        extract_text(_pdf("x", password="secret"))
    with pytest.raises(BillReadError, match="more than 10 pages"):
        extract_text(_pdf("x", pages=11))


def test_a_file_over_the_limit_is_refused(monkeypatch):
    monkeypatch.setattr(utility_bills, "MAX_PDF_BYTES", 10)
    with pytest.raises(BillReadError, match="larger than 5 MB"):
        extract_text(b"%PDF-" + b"0" * 20)
