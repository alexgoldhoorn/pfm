"""The utilities tool; the API is patched at pfm_mcp.client._get."""

from unittest.mock import patch

from helpers import reply, requested_url
from pfm_mcp.tools import spending

KIND = {
    "kind": "electricity",
    "unit": "kWh",
    "bills": 14,
    "months": [
        {
            "month": "2030-01",
            "total_eur": 60.0,
            "usage": 240.0,
            "unit_cost": 0.25,
            "complete": True,
            "estimated": False,
        },
        {
            "month": "2030-02",
            "total_eur": 0,
            "usage": 0,
            "unit_cost": None,
            "complete": False,
            "estimated": True,
        },
    ],
    "last_12": {
        "from": "2029-02",
        "to": "2030-01",
        "total_eur": 700.0,
        "usage": 2800.0,
        "unit_cost": 0.25,
    },
    "previous_12": None,
    "changes": {
        "previous": {"sentence": "5.00 EUR more than the bill before."},
        "last_year": None,
    },
    "gaps": [{"from": "2030-02-03", "to": "2030-02-09"}],
    "not_found": 1,
}


def test_utilities_lists_totals_changes_months_and_gaps():
    with patch("pfm_mcp.client._get", return_value=reply({"utilities": [KIND]})) as g:
        out = spending.utilities(months=500)
    assert requested_url(g) == "/api/v1/utilities/summary?months=120"
    assert "ELECTRICITY (14 bills):" in out
    assert "Last 12 months (2029-02 to 2030-01): 700.00 EUR, 2,800 kWh" in out
    # a missing comparison is n/a, never 0
    assert "12 before: n/a (needs 12 complete months)" in out
    assert "Latest bill: 5.00 EUR more than the bill before." in out
    assert "2030-02: 0.00 EUR, 0 kWh, n/a per kWh (not fully covered by bills, " in out
    assert "No bill covers 2030-02-03 to 2030-02-09." in out
    assert "Bills without a bank charge: 1" in out


def test_utilities_empty_and_error():
    with patch("pfm_mcp.client._get", return_value=reply({"utilities": []})):
        assert spending.utilities() == "No utility bills saved."
    with patch("pfm_mcp.client._get", side_effect=RuntimeError("down")):
        assert "Error fetching utilities: down" in spending.utilities()
