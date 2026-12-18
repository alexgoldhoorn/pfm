"""Output test for the pdt_reconcile tool."""

import urllib.error
from unittest.mock import patch

from helpers import reply, requested_url
from pfm_mcp.tools import analytics

PAYLOAD = {
    "as_of": "2026-06-15",
    "rows": [
        {
            "symbol": "US0000000001",
            "name": "Example Corp",
            "pfm_units": 59.0,
            "pdt_units": 62.0,
            "pfm_value_eur": 1000.0,
            "pdt_value_eur": 1051.0,
            "diff_eur": 51.0,
            "diff_pct": 4.85,
            "pfm_price_date": "2026-06-14",
            "pdt_price_date": "2025-12-03",
            "flags": ["units", "value", "pdt_stale"],
        },
        {
            "symbol": "US0000000002",
            "name": "Quiet Corp",
            "pfm_units": 1.0,
            "pdt_units": 1.0,
            "pfm_value_eur": 10.0,
            "pdt_value_eur": 10.0,
            "diff_eur": 0.0,
            "diff_pct": 0.0,
            "pfm_price_date": "2026-06-14",
            "pdt_price_date": "2026-06-14",
            "flags": [],
        },
    ],
    "only_in_pfm": [],
    "only_in_pdt": [
        {"name": "Stray Fund", "isin": "LU0000000001", "units": 2.0, "value_eur": 200.0}
    ],
    "cash": [
        {"currency": "USD", "balance": -250.0, "value_eur": -200.0},
        {"currency": "EUR", "balance": 900.0, "value_eur": 900.0},
    ],
    "totals": {
        "matched": 2,
        "pfm_value_eur": 1010.0,
        "pdt_value_eur": 1061.0,
        "diff_eur": 51.0,
    },
    "summary": {
        "unit_mismatches": ["US0000000001"],
        "value_differences": 1,
        "stale_pdt_prices": 1,
        "stale_pfm_prices": 0,
        "only_in_pfm": 0,
        "only_in_pdt": 1,
        "negative_cash": ["USD"],
    },
}


def test_pdt_reconcile_lists_flagged_rows_strays_and_negative_cash():
    with patch("pfm_mcp.client._get", return_value=reply(PAYLOAD)) as get:
        result = analytics.pdt_reconcile()

    assert requested_url(get) == "/api/v1/analytics/dq/pdt-reconcile"
    assert "2 positions matched, pfm 1,010 EUR vs PDT 1,061 EUR (+51)" in result
    assert "Units differ: 1; value differs: 1; old prices: PDT 1, pfm 0" in result
    assert (
        "Example Corp (US0000000001): units pfm 59 / PDT 62; value pfm 1,000 / "
        "PDT 1,051 EUR (+51); prices pfm 2026-06-14 / PDT 2025-12-03 "
        "[UNITS DIFFER, value differs, PDT price old]" in result
    )
    assert "Quiet Corp" not in result
    assert "Only in PDT: Stray Fund (LU0000000001), 2 units, 200 EUR" in result
    assert "PDT cash below zero: USD -250.00 (-200 EUR)" in result
    assert "EUR 900" not in result


def test_pdt_reconcile_says_when_everything_agrees():
    payload = {**PAYLOAD, "rows": PAYLOAD["rows"][1:], "only_in_pdt": [], "cash": []}
    with patch("pfm_mcp.client._get", return_value=reply(payload)):
        assert "Every matched position agrees." in analytics.pdt_reconcile()


def test_pdt_reconcile_reports_errors():
    with patch("pfm_mcp.client._get", side_effect=urllib.error.URLError("down")):
        assert analytics.pdt_reconcile().startswith(
            "Error fetching the PDT reconciliation"
        )
