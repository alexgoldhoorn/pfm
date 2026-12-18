"""Output tests for issuer_exposure and the looked-through line of position_caps."""

import urllib.error
from unittest.mock import patch

from helpers import reply, requested_url
from pfm_mcp.tools import portfolio

PAYLOAD = {
    "as_of": "2026-06-15",
    "total_value_eur": 10000.0,
    "covered_pct": 14.2,
    "issuers": [
        {
            "isin": "US0000000001",
            "name": "Example Corp",
            "direct_eur": 400.0,
            "via_funds_eur": 660.0,
            "total_eur": 1060.0,
            "direct_pct": 4.0,
            "total_pct": 10.6,
            "sources": [
                {"symbol": "LU0000000001", "name": "Tech Fund", "value_eur": 360.0},
                {"symbol": "IE0000000001", "name": "World Fund", "value_eur": 300.0},
            ],
        },
        {
            "isin": "US0000000002",
            "name": "Solo Corp",
            "direct_eur": 300.0,
            "via_funds_eur": 0.0,
            "total_eur": 300.0,
            "direct_pct": 3.0,
            "total_pct": 3.0,
            "sources": [],
        },
    ],
    "funds": [
        {
            "symbol": "IE0000000001",
            "name": "World Fund",
            "as_of": "2026-06-10",
            "stale": False,
        },
        {
            "symbol": "LU0000000001",
            "name": "Tech Fund",
            "as_of": "2026-03-01",
            "stale": True,
        },
    ],
    "funds_without": [
        {
            "symbol": "IE0000000002",
            "name": "Short Fund",
            "value_eur": 500.0,
            "reason": "only 10 holdings known, scaled to 100%",
        }
    ],
}


def test_issuer_exposure_lists_direct_and_fund_parts():
    with patch("pfm_mcp.client._get", return_value=reply(PAYLOAD)) as get:
        result = portfolio.issuer_exposure(min_pct=1.0)

    assert requested_url(get) == "/api/v1/analytics/issuer-exposure?min_pct=1.0"
    assert "14% attributed to a named company; fund lists of 2026-03-01" in result
    assert (
        "Example Corp: 10.60% (direct 4.00%, funds 6.60%) via Tech Fund, World Fund"
        in result
    )
    assert "Solo Corp: 3.00% (direct 3.00%, funds 0.00%)" in result
    assert "Old fund lists: Tech Fund" in result
    assert (
        "Not looked through: Short Fund (500 EUR): only 10 holdings known, "
        "scaled to 100%" in result
    )


def test_issuer_exposure_without_lists_says_so():
    payload = {**PAYLOAD, "funds": []}
    with patch("pfm_mcp.client._get", return_value=reply(payload)):
        assert "No fund holdings stored yet" in portfolio.issuer_exposure()


def test_issuer_exposure_reports_errors():
    with patch("pfm_mcp.client._get", side_effect=urllib.error.URLError("down")):
        assert portfolio.issuer_exposure().startswith("Error fetching issuer exposure")


def test_position_caps_shows_the_looked_through_line():
    payload = {
        "total_value_eur": 1000.0,
        "breached": 0,
        "near": 1,
        "lookthrough_max_pct": 7.0,
        "caps": [
            {
                "scope": "symbol",
                "key": "EXA",
                "max_pct": 5.0,
                "current_pct": 4.9,
                "headroom_pct": 0.1,
                "headroom_eur": 1.0,
                "status": "near",
                "implicit": True,
                "lookthrough_pct": 7.2,
                "via_funds_pct": 2.3,
                "buy_blocked": True,
            },
            {
                "scope": "symbol",
                "key": "EXB",
                "max_pct": 5.0,
                "current_pct": 2.0,
                "headroom_pct": 3.0,
                "headroom_eur": 30.0,
                "status": "ok",
                "implicit": True,
                "lookthrough_pct": 2.4,
                "via_funds_pct": 0.4,
                "buy_blocked": False,
            },
        ],
    }
    with patch("pfm_mcp.client._get", return_value=reply(payload)):
        result = portfolio.position_caps()

    assert (
        "counting funds: 7.2% (2.3 pts through funds): at or over the 7% line, "
        "no new buys" in result
    )
    assert "counting funds: 2.4% (0.4 pts through funds)\n" in result + "\n"
