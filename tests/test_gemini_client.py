"""
Tests for the Gemini client and LLM integration.
"""

import pytest
import os
from unittest.mock import patch, MagicMock
import json

from portf_manager.gemini_client import (
    GeminiClient,
    _normalize_booking_date,
    ambiguous_date_reading,
)
from portf_manager.llm_client import LLMError, LLMResponseError, reset_llm_client
from portf_manager.llm_types import LLMTransaction


class TestGeminiClient:
    """Test suite for GeminiClient class."""

    def setup_method(self):
        """Setup test environment before each test."""
        # Reset singleton so each test gets a fresh LLM client
        reset_llm_client()
        # Mock the API key
        self.api_key = "test_api_key_123"

    def test_client_initialization_with_api_key(self):
        """Test client initialization with API key."""
        client = GeminiClient(api_key=self.api_key)
        assert client.api_key == self.api_key

    @patch.dict(
        os.environ, {"GEMINI_API_KEY": "env_api_key", "PORTF_LLM_PROVIDER": "gemini"}
    )
    def test_client_initialization_from_env(self):
        """Test client initialization from environment variable."""
        client = GeminiClient()
        assert client.api_key == "env_api_key"

    @patch("portf_manager.llm_client.OllamaLLMClient.is_available", return_value=False)
    def test_client_initialization_no_api_key(self, mock_ollama):
        """Test client initialization without any LLM provider raises error."""
        with patch.dict(os.environ, {}, clear=True):
            with pytest.raises((ValueError, RuntimeError)) as exc_info:
                GeminiClient()
            error_msg = str(exc_info.value)
            # Should mention how to set up a provider
            assert "GEMINI_API_KEY" in error_msg or "No LLM provider" in error_msg

    def test_build_extraction_prompt(self):
        """Test building extraction prompt."""
        client = GeminiClient(api_key=self.api_key)
        text = "Test transaction text"

        prompt = client._build_extraction_prompt(text)

        assert "financial transaction parser" in prompt.lower()
        assert "json array" in prompt.lower()
        assert text in prompt
        assert "Spanish" in prompt  # Should support Spanish
        assert "ISIN" in prompt  # Should support ISIN codes

    def test_parse_response_valid_json(self):
        """Test parsing valid JSON response."""
        client = GeminiClient(api_key=self.api_key)

        # Test with array response
        response_text = json.dumps(
            [
                {
                    "tx_type": "buy",
                    "symbol": "AAPL",
                    "asset_name": "Apple Inc.",
                    "quantity": 100.0,
                    "price": 150.0,
                    "date": "2024-01-15",
                    "currency": "USD",
                    "raw_text": "Test transaction",
                }
            ]
        )

        transactions = client._parse_response(response_text, "original text")

        assert len(transactions) == 1
        assert transactions[0].symbol == "AAPL"
        assert transactions[0].quantity == 100.0
        assert transactions[0].price == 150.0

    def test_parse_response_single_object(self):
        """Test parsing single object response."""
        client = GeminiClient(api_key=self.api_key)

        # Test with single object response
        response_text = json.dumps(
            {
                "tx_type": "sell",
                "symbol": "GOOGL",
                "asset_name": "Google",
                "quantity": 50.0,
                "price": 2000.0,
                "date": "2024-01-16",
                "currency": "USD",
                "raw_text": "Test sell transaction",
            }
        )

        transactions = client._parse_response(response_text, "original text")

        assert len(transactions) == 1
        assert transactions[0].symbol == "GOOGL"
        assert transactions[0].tx_type == "sell"

    def test_parse_response_markdown_formatted(self):
        """Test parsing markdown formatted response."""
        client = GeminiClient(api_key=self.api_key)

        # Test with markdown formatting
        response_text = """```json
[{
    "tx_type": "buy",
    "symbol": "AAPL",
    "asset_name": "Apple Inc.",
    "quantity": 100.0,
    "price": 150.0,
    "date": "2024-01-15",
    "currency": "USD",
    "raw_text": "Test transaction"
}]
```"""

        transactions = client._parse_response(response_text, "original text")

        assert len(transactions) == 1
        assert transactions[0].symbol == "AAPL"

    def test_parse_response_invalid_json(self):
        """A non-JSON reply is an error, not "no transactions"."""
        client = GeminiClient(api_key=self.api_key)

        with pytest.raises(LLMResponseError, match="wasn't valid JSON"):
            client._parse_response("invalid json response", "original text")

    def test_parse_response_json_that_is_not_a_list(self):
        client = GeminiClient(api_key=self.api_key)

        with pytest.raises(LLMResponseError, match="not a list"):
            client._parse_response('"just a string"', "original text")

    def test_parse_response_empty_array(self):
        """Test parsing empty array response."""
        client = GeminiClient(api_key=self.api_key)

        # Test with empty array
        response_text = "[]"

        transactions = client._parse_response(response_text, "original text")

        assert len(transactions) == 0

    def test_parse_response_invalid_transaction(self):
        """Test parsing response with invalid transaction data."""
        client = GeminiClient(api_key=self.api_key)

        # Test with invalid transaction (missing required fields)
        response_text = json.dumps(
            [
                {
                    "tx_type": "buy",
                    "symbol": "AAPL",
                    # Missing required fields
                }
            ]
        )

        transactions = client._parse_response(response_text, "original text")

        # Should skip invalid transactions
        assert len(transactions) == 0

    def test_parse_response_mixed_valid_invalid(self):
        """Test parsing response with mix of valid and invalid transactions."""
        client = GeminiClient(api_key=self.api_key)

        # Test with mix of valid and invalid
        response_text = json.dumps(
            [
                {
                    "tx_type": "buy",
                    "symbol": "AAPL",
                    "asset_name": "Apple Inc.",
                    "quantity": 100.0,
                    "price": 150.0,
                    "date": "2024-01-15",
                    "currency": "USD",
                    "raw_text": "Valid transaction",
                },
                {
                    "tx_type": "buy",
                    "symbol": "INVALID",
                    # Missing required fields
                },
            ]
        )

        transactions = client._parse_response(response_text, "original text")

        # Should only include valid transactions
        assert len(transactions) == 1
        assert transactions[0].symbol == "AAPL"

    @patch("google.genai.Client")
    def test_extract_transactions_success(self, mock_client_class):
        """Test successful transaction extraction."""
        mock_response = MagicMock()
        mock_response.text = json.dumps(
            [
                {
                    "tx_type": "buy",
                    "symbol": "AAPL",
                    "asset_name": "Apple Inc.",
                    "quantity": 100.0,
                    "price": 150.0,
                    "date": "2024-01-15",
                    "currency": "USD",
                    "raw_text": "Test transaction",
                }
            ]
        )
        mock_client_class.return_value.models.generate_content.return_value = (
            mock_response
        )

        client = GeminiClient(api_key=self.api_key)

        # Extract transactions
        transactions = client.extract_transactions("Test transaction text")

        assert len(transactions) == 1
        assert transactions[0].symbol == "AAPL"
        assert transactions[0].quantity == 100.0

        # Verify the client was called with correct prompt
        mock_client_class.return_value.models.generate_content.assert_called_once()
        call_kwargs = (
            mock_client_class.return_value.models.generate_content.call_args.kwargs
        )
        assert "Test transaction text" in call_kwargs["contents"]

    @patch("google.genai.Client")
    def test_extract_transactions_api_error(self, mock_client_class):
        """A provider failure surfaces as LLMError, not an empty result."""
        mock_client_class.return_value.models.generate_content.side_effect = Exception(
            "API Error"
        )

        client = GeminiClient(api_key=self.api_key)

        with pytest.raises(LLMError, match="API Error"):
            client.extract_transactions("Test transaction text")

    @patch("google.genai.Client")
    def test_extract_transactions_spanish_text(self, mock_client_class):
        """Test extraction with Spanish text."""
        mock_response = MagicMock()
        mock_response.text = json.dumps(
            [
                {
                    "tx_type": "buy",
                    "symbol": "US0378331005",
                    "asset_name": "Apple Inc.",
                    "quantity": 14.0,
                    "price": 9.90,
                    "date": "2024-02-05",
                    "currency": "EUR",
                    "raw_text": "Compra de acciones US0378331005",
                }
            ]
        )
        mock_client_class.return_value.models.generate_content.return_value = (
            mock_response
        )

        client = GeminiClient(api_key=self.api_key)

        # Spanish transaction text
        spanish_text = """
        Compra de acciones
        US0378331005
        05/02/2024, 10:00:00
        138,60 €
        14 títulos
        Apple Inc.
        Precio límite: 9,90 €
        """

        transactions = client.extract_transactions(spanish_text)

        assert len(transactions) == 1
        assert transactions[0].symbol == "US0378331005"
        assert transactions[0].currency == "EUR"
        assert transactions[0].quantity == 14.0
        assert transactions[0].price == 9.90

    def test_prompt_contains_spanish_examples(self):
        """Test that prompt contains Spanish examples and mappings."""
        client = GeminiClient(api_key=self.api_key)
        prompt = client._build_extraction_prompt("test text")

        # Check for Spanish language support
        assert "Spanish" in prompt
        assert "Compra" in prompt
        assert "títulos" in prompt
        assert "€" in prompt
        assert "EUR" in prompt
        assert "DD/MM/YYYY" in prompt
        assert "9,90" in prompt

        # Check for ISIN support
        assert "ISIN" in prompt
        assert "US0378331005" in prompt

    def test_prompt_contains_language_mappings(self):
        """Test that prompt contains language mappings."""
        client = GeminiClient(api_key=self.api_key)
        prompt = client._build_extraction_prompt("test text")

        # Check for language mappings
        assert "Compra de acciones" in prompt
        assert "Venta de acciones" in prompt
        assert "Precio límite" in prompt

        # Check for format conversions
        assert "DD/MM/YYYY" in prompt
        assert "YYYY-MM-DD" in prompt
        assert "9,90" in prompt
        assert "9.90" in prompt

    @patch("google.genai.Client")
    def test_extract_bookings_success(self, mock_client_class):
        """Test successful booking extraction with an explicit date."""
        mock_response = MagicMock()
        mock_response.text = json.dumps(
            [
                {
                    "date": "2026-01-10",
                    "action": "Deposit",
                    "amount": 2000.0,
                    "currency": "EUR",
                    "broker": "Degiro",
                }
            ]
        )
        mock_client_class.return_value.models.generate_content.return_value = (
            mock_response
        )

        client = GeminiClient(api_key=self.api_key)
        bookings = client.extract_bookings(
            "10/01/2026 Ingreso por transferencia 2.000,00 € Degiro"
        )

        assert len(bookings) == 1
        assert bookings[0] == {
            "broker": "Degiro",
            "date": "2026-01-10",
            "action": "Deposit",
            "amount": 2000.0,
            "currency": "EUR",
        }

    @patch("google.genai.Client")
    def test_extract_bookings_keeps_movement_with_no_date(self, mock_client_class):
        """A real cash movement described with no date anywhere in the text
        (e.g. a broker notification email whose only date is in its
        metadata) must still be returned, with an empty date for the caller
        to prompt the user to fill in — not silently dropped."""
        mock_response = MagicMock()
        mock_response.text = json.dumps(
            [
                {
                    "date": None,
                    "action": "Deposit",
                    "amount": 800.0,
                    "currency": "EUR",
                    "broker": "Indexa",
                }
            ]
        )
        mock_client_class.return_value.models.generate_content.return_value = (
            mock_response
        )

        client = GeminiClient(api_key=self.api_key)
        bookings = client.extract_bookings(
            "Nos ha llegado una nueva aportación a tu cuenta de fondos:\n"
            "Nueva aportación: 800,00 €"
        )

        assert len(bookings) == 1
        assert bookings[0]["date"] == ""
        assert bookings[0]["action"] == "Deposit"
        assert bookings[0]["amount"] == 800.0

    @patch("google.genai.Client")
    def test_extract_bookings_prompt_covers_missing_date(self, mock_client_class):
        """The prompt must explicitly tell the LLM not to drop a cash
        movement just because the text has no date, and must map
        'Nueva aportación' (not just the bare 'Aportación') to a Deposit."""
        mock_response = MagicMock()
        mock_response.text = "[]"
        mock_client_class.return_value.models.generate_content.return_value = (
            mock_response
        )

        client = GeminiClient(api_key=self.api_key)
        client.extract_bookings("dummy")

        call_kwargs = (
            mock_client_class.return_value.models.generate_content.call_args.kwargs
        )
        prompt = call_kwargs["contents"]
        assert "Nueva aportación" in prompt
        assert 'date": null' in prompt

    @patch("google.genai.Client")
    def test_extract_bookings_normalizes_non_iso_date(self, mock_client_class):
        """The LLM often echoes the source date format (DD/MM/YYYY). A
        non-ISO date renders blank in the preview's <input type="date">,
        looking like the date was never extracted — normalize it here."""
        mock_response = MagicMock()
        mock_response.text = json.dumps(
            [
                {
                    "date": "28/08/2026",
                    "action": "Deposit",
                    "amount": 3000.0,
                    "currency": "EUR",
                    "broker": None,
                }
            ]
        )
        mock_client_class.return_value.models.generate_content.return_value = (
            mock_response
        )

        client = GeminiClient(api_key=self.api_key)
        bookings = client.extract_bookings("TRANSFERENCIA SEPA ... 28/08/2026")

        assert len(bookings) == 1
        assert bookings[0]["date"] == "2026-08-28"

    @patch("google.genai.Client")
    def test_extract_bookings_prompt_covers_sepa_and_date_labels(
        self, mock_client_class
    ):
        """The prompt must teach the model to (a) treat a standalone SEPA
        transfer receipt as a real cash movement and infer direction from
        the Ordenante/purpose, and (b) recognize 'Fecha Operación' as the
        date label — both missing before, causing dropped rows / blank
        dates on real Caixa d'Enginyers transfer receipts."""
        mock_response = MagicMock()
        mock_response.text = "[]"
        mock_client_class.return_value.models.generate_content.return_value = (
            mock_response
        )

        client = GeminiClient(api_key=self.api_key)
        client.extract_bookings("dummy")

        call_kwargs = (
            mock_client_class.return_value.models.generate_content.call_args.kwargs
        )
        prompt = call_kwargs["contents"]
        assert "Fecha Operación" in prompt
        assert "Ordenante" in prompt
        assert "Observaciones" in prompt
        assert "standalone bank transfer receipt IS a real cash movement" in prompt

    @patch("google.genai.Client")
    def test_extract_bookings_ignores_zero_amount(self, mock_client_class):
        """Zero/invalid amounts are dropped regardless of the date fix."""
        mock_response = MagicMock()
        mock_response.text = json.dumps(
            [{"date": None, "action": "Deposit", "amount": 0.0, "currency": "EUR"}]
        )
        mock_client_class.return_value.models.generate_content.return_value = (
            mock_response
        )

        client = GeminiClient(api_key=self.api_key)
        bookings = client.extract_bookings("dummy")

        assert bookings == []


class TestLLMTransaction:
    """Test suite for LLMTransaction class."""

    def test_valid_transaction_creation(self):
        """Test creating a valid transaction."""
        transaction = LLMTransaction(
            tx_type="buy",
            symbol="AAPL",
            asset_name="Apple Inc.",
            quantity=100.0,
            price=150.0,
            date="2024-01-15",
            currency="USD",
            raw_text="Test transaction",
        )

        assert transaction.tx_type == "buy"
        assert transaction.symbol == "AAPL"
        assert transaction.asset_name == "Apple Inc."
        assert transaction.quantity == 100.0
        assert transaction.price == 150.0
        assert transaction.date == "2024-01-15"
        assert transaction.currency == "USD"
        assert transaction.raw_text == "Test transaction"

    def test_transaction_validation_success(self):
        """Test successful transaction validation."""
        transaction = LLMTransaction(
            tx_type="buy",
            symbol="AAPL",
            asset_name="Apple Inc.",
            quantity=100.0,
            price=150.0,
            date="2024-01-15",
            currency="USD",
            raw_text="Test transaction",
        )

        # Should return None for valid transaction
        assert transaction.validate() is None

    def test_transaction_validation_missing_fields(self):
        """Test transaction validation with missing fields."""
        transaction = LLMTransaction(
            tx_type="",  # Empty type
            symbol="AAPL",
            asset_name="Apple Inc.",
            quantity=100.0,
            price=150.0,
            date="2024-01-15",
            currency="USD",
            raw_text="Test transaction",
        )

        validation_error = transaction.validate()
        assert validation_error is not None
        assert "Transaction type is required" in validation_error

    def test_transaction_validation_invalid_type(self):
        """Test transaction validation with invalid type."""
        transaction = LLMTransaction(
            tx_type="invalid_type",
            symbol="AAPL",
            asset_name="Apple Inc.",
            quantity=100.0,
            price=150.0,
            date="2024-01-15",
            currency="USD",
            raw_text="Test transaction",
        )

        validation_error = transaction.validate()
        assert validation_error is not None
        assert (
            "Transaction type must be 'buy', 'sell', 'dividend' or 'interest'"
            in validation_error
        )

    def test_transaction_validation_zero_quantity(self):
        """Test transaction validation with zero quantity."""
        transaction = LLMTransaction(
            tx_type="buy",
            symbol="AAPL",
            asset_name="Apple Inc.",
            quantity=0.0,  # Zero quantity
            price=150.0,
            date="2024-01-15",
            currency="USD",
            raw_text="Test transaction",
        )

        validation_error = transaction.validate()
        assert validation_error is not None
        assert "Quantity must be positive" in validation_error

    def test_transaction_validation_negative_price(self):
        """Test transaction validation with negative price."""
        transaction = LLMTransaction(
            tx_type="buy",
            symbol="AAPL",
            asset_name="Apple Inc.",
            quantity=100.0,
            price=-150.0,  # Negative price
            date="2024-01-15",
            currency="USD",
            raw_text="Test transaction",
        )

        validation_error = transaction.validate()
        assert validation_error is not None
        assert "Price must be positive" in validation_error

    def test_transaction_validation_invalid_date(self):
        """Test transaction validation with invalid date."""
        transaction = LLMTransaction(
            tx_type="buy",
            symbol="AAPL",
            asset_name="Apple Inc.",
            quantity=100.0,
            price=150.0,
            date="invalid-date",  # Invalid date
            currency="USD",
            raw_text="Test transaction",
        )

        validation_error = transaction.validate()
        assert validation_error is not None
        assert "Date must be in ISO-8601 format" in validation_error

    def test_transaction_string_representation(self):
        """Test transaction string representation."""
        transaction = LLMTransaction(
            tx_type="buy",
            symbol="AAPL",
            asset_name="Apple Inc.",
            quantity=100.0,
            price=150.0,
            date="2024-01-15",
            currency="USD",
            raw_text="Test transaction",
        )

        str_repr = str(transaction)
        assert "AAPL" in str_repr
        assert "buy" in str_repr
        assert "100.0" in str_repr
        assert "150.0" in str_repr


class TestGeminiIntegration:
    """Integration tests for Gemini client with real-world scenarios."""

    def setup_method(self):
        """Setup test environment before each test."""
        self.api_key = "test_api_key_123"

    @patch("google.genai.Client")
    def test_extract_multiple_transactions(self, mock_client_class):
        """Test extracting multiple transactions from text."""
        mock_response = MagicMock()
        mock_response.text = json.dumps(
            [
                {
                    "tx_type": "buy",
                    "symbol": "AAPL",
                    "asset_name": "Apple Inc.",
                    "quantity": 100.0,
                    "price": 150.0,
                    "date": "2024-01-15",
                    "currency": "USD",
                    "raw_text": "Buy AAPL transaction",
                },
                {
                    "tx_type": "sell",
                    "symbol": "GOOGL",
                    "asset_name": "Google",
                    "quantity": 50.0,
                    "price": 2000.0,
                    "date": "2024-01-16",
                    "currency": "USD",
                    "raw_text": "Sell GOOGL transaction",
                },
            ]
        )
        mock_client_class.return_value.models.generate_content.return_value = (
            mock_response
        )

        client = GeminiClient(api_key=self.api_key)
        transactions = client.extract_transactions("Multiple transactions text")

        assert len(transactions) == 2
        assert transactions[0].symbol == "AAPL"
        assert transactions[0].tx_type == "buy"
        assert transactions[1].symbol == "GOOGL"
        assert transactions[1].tx_type == "sell"

    @patch("google.genai.Client")
    def test_extract_no_transactions(self, mock_client_class):
        """Test extracting from text with no transactions."""
        mock_response = MagicMock()
        mock_response.text = "[]"
        mock_client_class.return_value.models.generate_content.return_value = (
            mock_response
        )

        client = GeminiClient(api_key=self.api_key)
        transactions = client.extract_transactions("No transaction text")

        assert len(transactions) == 0

    @patch("google.genai.Client")
    def test_extract_isin_transactions(self, mock_client_class):
        """Test extracting transactions with ISIN codes."""
        mock_response = MagicMock()
        mock_response.text = json.dumps(
            [
                {
                    "tx_type": "buy",
                    "symbol": "US0378331005",
                    "asset_name": "Apple Inc.",
                    "quantity": 14.0,
                    "price": 9.90,
                    "date": "2024-02-05",
                    "currency": "EUR",
                    "raw_text": "ISIN transaction",
                }
            ]
        )
        mock_client_class.return_value.models.generate_content.return_value = (
            mock_response
        )

        client = GeminiClient(api_key=self.api_key)
        transactions = client.extract_transactions("ISIN transaction text")

        assert len(transactions) == 1
        assert transactions[0].symbol == "US0378331005"
        assert transactions[0].currency == "EUR"
        assert transactions[0].quantity == 14.0


class TestNormalizeBookingDate:
    """Unit tests for _normalize_booking_date."""

    def test_iso_passthrough(self):
        assert _normalize_booking_date("2026-08-28") == "2026-08-28"

    def test_european_slash(self):
        assert _normalize_booking_date("28/08/2026") == "2026-08-28"

    def test_european_dash_and_dot(self):
        assert _normalize_booking_date("28-08-2026") == "2026-08-28"
        assert _normalize_booking_date("28.08.2026") == "2026-08-28"

    def test_strips_time_component(self):
        assert _normalize_booking_date("2026-08-28T00:00:00") == "2026-08-28"

    def test_none_and_null_and_blank(self):
        assert _normalize_booking_date(None) == ""
        assert _normalize_booking_date("null") == ""
        assert _normalize_booking_date("") == ""

    def test_unparseable_returns_empty(self):
        assert _normalize_booking_date("last tuesday") == ""

    def test_ambiguous_date_is_day_first(self):
        # 05/08/2026 -> 5 August, not 8 May (European default)
        assert _normalize_booking_date("05/08/2026") == "2026-08-05"


class _Reply:
    """A minimal LLM client returning a fixed reply."""

    model_name = "fake"

    def __init__(self, text: str):
        self.text = text

    def generate(self, prompt: str) -> str:
        return self.text


class TestExtractionReplies:
    """Bookings and deposits extraction against canned model replies."""

    def test_deposits_are_parsed_and_bad_rows_skipped(self):
        reply = json.dumps(
            [
                {
                    "name": "Deposit 12m",
                    "principal": 10000,
                    "currency": "eur",
                    "interest_rate": 2.5,
                    "start_date": "2025-01-01",
                    "maturity_date": "2026-01-01",
                },
                {"name": "Broken", "principal": "lots"},
            ]
        )
        deposits = GeminiClient(llm=_Reply(reply)).extract_deposits("text")
        assert deposits == [
            {
                "name": "Deposit 12m",
                "principal": 10000.0,
                "currency": "EUR",
                "interest_rate": 2.5,
                "start_date": "2025-01-01",
                "maturity_date": "2026-01-01",
            }
        ]

    def test_fenced_json_is_accepted(self):
        reply = (
            '```json\n[{"action": "deposit", "amount": 50, "date": "01/02/2025"}]\n```'
        )
        (booking,) = GeminiClient(llm=_Reply(reply)).extract_bookings("text")
        assert (booking["action"], booking["amount"], booking["date"]) == (
            "Deposit",
            50.0,
            "2025-02-01",
        )

    def test_prose_before_the_json_is_dropped(self):
        # Seen live: the model explains a fund purchase, then answers [].
        reply = (
            "This is a fund subscription (SUSCRIPCION), a securities trade, "
            "not a cash movement (see note (1)).\n\n[]"
        )
        assert GeminiClient(llm=_Reply(reply)).extract_bookings("text") == []

    def test_prose_before_a_json_list_keeps_the_whole_list(self):
        reply = 'Found one:\n[{"action": "deposit", "amount": 5, "date": "2026-11-28"}]'
        (booking,) = GeminiClient(llm=_Reply(reply)).extract_bookings("text")
        assert (booking["action"], booking["amount"]) == ("Deposit", 5.0)

    def test_json_followed_by_prose_is_still_an_error(self):
        with pytest.raises(LLMResponseError):
            GeminiClient(llm=_Reply("[] (nothing found)")).extract_bookings("text")

    def test_bookings_prompt_says_trade_confirmations_are_not_cash(self):
        seen = []

        class _Spy(_Reply):
            def generate(self, prompt):
                seen.append(prompt)
                return "[]"

        GeminiClient(llm=_Spy("")).extract_bookings("text")
        assert "suscripción" in seen[0] and 'start your reply with "["' in seen[0]

    @pytest.mark.parametrize("method", ["extract_bookings", "extract_deposits"])
    def test_unreadable_reply_raises_instead_of_empty(self, method):
        client = GeminiClient(llm=_Reply("Sorry, I cannot do that."))
        with pytest.raises(LLMResponseError) as info:
            getattr(client, method)("text")
        # Only the start of the reply is quoted: it can echo the statement
        assert len(str(info.value)) < 300

    def test_empty_list_is_a_valid_answer(self):
        assert GeminiClient(llm=_Reply("[]")).extract_bookings("text") == []


class TestAmbiguousDateReading:
    """Numeric dates that read both day-first and month-first get flagged."""

    def test_day_first_pick_names_the_month_first_reading(self):
        # Coinbase "12/03/2026" read as 12 March; month-first it is 3 December.
        assert ambiguous_date_reading(
            "2026-03-12T13:53:00", "Date of last fill    12/03/2026"
        ) == {
            "source": "12/03/2026",
            "read_as": "day/month",
            "alternative": "2026-12-03",
        }

    def test_month_first_pick_names_the_day_first_reading(self):
        assert ambiguous_date_reading("2026-03-12", "Fecha 03-12-2026") == {
            "source": "03-12-2026",
            "read_as": "month/day",
            "alternative": "2026-12-03",
        }

    def test_dotted_dates_are_checked(self):
        assert ambiguous_date_reading("2026-12-03", "Datum 03.12.2026") == {
            "source": "03.12.2026",
            "read_as": "day/month",
            "alternative": "2026-03-12",
        }

    def test_date_with_day_above_twelve_is_not_flagged(self):
        assert ambiguous_date_reading("2026-11-28", "28/11/2026") is None

    def test_same_day_and_month_is_not_flagged(self):
        assert ambiguous_date_reading("2026-05-05", "05/05/2026") is None

    def test_other_ambiguous_date_in_text_is_ignored(self):
        # The flagged date must be the one the model used.
        assert ambiguous_date_reading("2026-11-28", "28/11/2026 ref 01/02/2026") is None

    def test_date_not_in_text_is_not_flagged(self):
        assert ambiguous_date_reading("2026-03-12", "Filled today") is None

    def test_extract_transactions_sets_the_ambiguity(self):
        reply = json.dumps(
            [
                {
                    "tx_type": "buy",
                    "symbol": "BTC",
                    "asset_name": "Bitcoin",
                    "quantity": 0.001,
                    "price": 48000,
                    "date": "2026-03-12T13:53:00",
                    "currency": "EUR",
                    "raw_text": "Limit buy 0.001 BTC",
                }
            ]
        )
        (tx,) = GeminiClient(llm=_Reply(reply)).extract_transactions(
            "Date of last fill 12/03/2026\nAmount 0.001 BTC"
        )
        assert tx.date_ambiguity["alternative"] == "2026-12-03"

    def test_prompt_reads_coinbase_dates_month_first(self):
        prompt = GeminiClient(llm=_Reply("[]"))._build_extraction_prompt("x")
        assert "Coinbase" in prompt and "MM/DD/YYYY" in prompt
