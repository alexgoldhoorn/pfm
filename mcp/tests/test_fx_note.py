"""Stale-FX note: valuation tools repeat the server's fx_note when fx_stale."""

from unittest.mock import patch

from helpers import reply
from pfm_mcp.client import _fx_note_line
from pfm_mcp.tools import analytics, portfolio

NOTE = (
    "Exchange rates could not be refreshed: USD uses the last good rate from "
    "2026-11-28 20:00 UTC. EUR values of those holdings may be slightly off."
)


def test_note_line_only_when_stale():
    assert _fx_note_line({"fx_stale": False, "fx_note": None}) is None
    assert _fx_note_line({}) is None
    assert _fx_note_line([]) is None
    assert _fx_note_line({"fx_stale": True, "fx_note": NOTE}) == f"  Note: {NOTE}"
    assert "could not be refreshed" in _fx_note_line({"fx_stale": True})


def test_performance_prints_the_note():
    payload = {
        "invested_eur": 800.0,
        "current_value_eur": 900.0,
        "total_return_pct": 12.0,
        "fx_stale": True,
        "fx_note": NOTE,
    }
    with patch("pfm_mcp.client._get", return_value=reply(payload)):
        out = analytics.performance(period="ytd")
    assert "USD uses the last good rate" in out


def test_holdings_prints_the_note_only_when_stale():
    holding = {
        "symbol": "US0000000001",
        "name": "Example Corp",
        "asset_type": "stock",
        "currency": "USD",
        "quantity": 10.0,
        "avg_price": 100.0,
        "current_price": 110.0,
        "total_value": 1100.0,
        "total_value_eur": 990.0,
        "cost_basis": 1000.0,
        "pnl_amount": 100.0,
        "pnl_pct": 10.0,
    }
    payload = {"holdings": [holding], "summary": {"total_value": 990.0}}
    with patch("pfm_mcp.client._get", return_value=reply(payload)):
        assert "Note:" not in portfolio.portfolio_holdings()
    payload = {**payload, "fx_stale": True, "fx_note": NOTE}
    with patch("pfm_mcp.client._get", return_value=reply(payload)):
        assert "USD uses the last good rate" in portfolio.portfolio_holdings()
