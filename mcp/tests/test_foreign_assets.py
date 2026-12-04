"""Output tests for foreign_assets_check. Invented data only."""

from unittest.mock import patch

from pfm_mcp.tools import analytics, portfolio

DATA = {
    "year": 2025,
    "as_of": "2025-12-31",
    "provisional": False,
    "deadline": {"from": "2026-01-01", "to": "2026-03-31", "days_left": 40},
    "blocks": [
        {
            "key": "accounts",
            "form": "720",
            "label": "Accounts",
            "value_eur": 45000.0,
            "q4_average_eur": 52000.0,
            "verdict": "file",
            "reason": "The Q4 average of €52,000.00 is above the €50,000 threshold.",
            "declared": None,
            "last_declared": None,
            "rows": [
                {
                    "custodian": "Example Bank NL",
                    "country": "NL",
                    "kind": "bank_account",
                    "name": "Example Bank NL",
                    "value_eur": 45000.0,
                }
            ],
        },
        {
            "key": "securities",
            "form": "720",
            "label": "Securities and funds",
            "value_eur": 61000.0,
            "q4_average_eur": None,
            "verdict": "no_need",
            "reason": "Within €20,000 of the €60,000.00 declared for 2024.",
            "declared": None,
            "last_declared": {"year": 2024, "value_eur": 60000.0},
            "rows": [
                {
                    "custodian": "Example Broker DE",
                    "country": "DE",
                    "kind": "position",
                    "name": "Example Corp",
                    "value_eur": None,
                }
            ],
        },
        {
            "key": "crypto",
            "form": "721",
            "label": "Crypto",
            "value_eur": 0.0,
            "q4_average_eur": None,
            "verdict": "incomplete",
            "reason": "Set where these accounts are held first: Example Unset.",
            "declared": None,
            "last_declared": None,
            "rows": [],
        },
    ],
    "unclassified": [
        {"portfolio_id": 9, "name": "Example Unset", "suggested_country": "IE"}
    ],
    "not_covered": [{"name": "Example Savings", "category": "savings_account"}],
    "warnings": ["Example warning."],
    "note": "Informational only, not tax advice.",
}


def test_output_and_url():
    with patch("pfm_mcp.client._get", return_value=DATA) as get:
        out = analytics.foreign_assets_check(2025)
    get.assert_called_once_with("/api/v1/analytics/foreign-assets", {"year": 2025})
    assert out.startswith("ASSETS ABROAD 2025 (as of 2025-12-31")
    assert "file by 2026-03-31, 40 days left" in out
    assert "Accounts (Modelo 720): FILE" in out
    assert "Q4 average" in out
    assert "Securities and funds (Modelo 720): NO NEED" in out
    assert "last declared" in out and "2024" in out
    assert "Crypto (Modelo 721): INCOMPLETE" in out
    assert "Example Bank NL [NL]" in out
    assert "Example Corp" in out and "no value" in out
    assert "Country not set: Example Unset (probably IE)" in out
    assert "Not covered: Example Savings" in out
    assert "Example warning." in out
    assert out.rstrip().endswith("Informational only, not tax advice.")


def test_default_year_sends_no_param():
    with patch("pfm_mcp.client._get", return_value=DATA) as get:
        analytics.foreign_assets_check()
    get.assert_called_once_with("/api/v1/analytics/foreign-assets", None)


def test_a_provisional_year_says_so():
    with patch("pfm_mcp.client._get", return_value={**DATA, "provisional": True}):
        assert "position so far" in analytics.foreign_assets_check(2025)


def test_a_filed_block_reads_filed():
    blocks = [{**DATA["blocks"][0], "declared": {"value_eur": 52000.0}}]
    with patch("pfm_mcp.client._get", return_value={**DATA, "blocks": blocks}):
        assert "Accounts (Modelo 720): FILED" in analytics.foreign_assets_check(2025)


def test_error():
    with patch("pfm_mcp.client._get", side_effect=RuntimeError("down")):
        assert analytics.foreign_assets_check().startswith(
            "Error fetching assets abroad"
        )


def test_list_portfolios_shows_the_custody_country():
    rows = [
        {"id": 1, "name": "Example Broker DE", "custody_country": "DE"},
        {"id": 2, "name": "Example Banco", "custody_country": "ES"},
        {"id": 3, "name": "Example Unset", "custody_country": None},
    ]
    with patch("pfm_mcp.client._get", return_value=rows):
        out = portfolio.list_portfolios()
    lines = out.splitlines()
    assert "[held in DE]" in lines[1]
    assert "[held in ES]" in lines[2]
    assert "[custody country not set]" in lines[3]
