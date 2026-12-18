"""
Unit tests for the import and export routers, and OpenRouterLLMClient.
"""

import os
from unittest.mock import MagicMock, patch

import pytest
from fastapi import status
from httpx import AsyncClient

from portf_manager import currency_utils
from portf_manager.llm_client import (
    OpenRouterLLMClient,
    get_llm_client,
    reset_llm_client,
)
from portf_manager.llm_types import LLMTransaction
from portf_manager.parsers.indexacapital_csv_parser import parse_indexacapital_csv


@pytest.fixture(autouse=True)
def gbx_symbols(monkeypatch):
    """Stub the live Yahoo GBX lookup; add a symbol to the set to make it GBX."""
    symbols: set[str] = set()
    monkeypatch.setattr(
        currency_utils, "is_gbx", lambda s: bool(s) and s.upper() in symbols
    )
    return symbols


# ---------------------------------------------------------------------------
# OpenRouterLLMClient
# ---------------------------------------------------------------------------

MINIMAL_CSV = (
    "2024-01-15;2024-01-17;Apple Inc.;US0378331005;"
    "SUSCRIPCIÓN;14,0;138,21 €;0,00 €;EUR\n"
)

COINBASE_CSV = """\
You can use this transaction report to inform your likely tax obligations. \
For US customers, Sells, Converts, and certain other transactions are taxable events that may need to be reported.

Timestamp,Transaction Type,Asset,Quantity Transacted,Spot Price Currency,Spot Price at Transaction,Subtotal,Total (inclusive of fees and/or spread),Fees and/or Spread,Notes
2024-01-10T12:00:00Z,Buy,BTC,0.01,USD,42000,420.00,424.99,4.99,Bought Bitcoin
"""


class TestOpenRouterLLMClient:
    def setup_method(self):
        reset_llm_client()

    def test_raises_without_api_key(self):
        with patch.dict(os.environ, {}, clear=True):
            with pytest.raises(ValueError, match="OpenRouter API key required"):
                OpenRouterLLMClient()

    def test_initializes_with_explicit_key(self):
        client = OpenRouterLLMClient(api_key="sk-or-test")
        assert client.api_key == "sk-or-test"

    @patch.dict(os.environ, {"OPENROUTER_API_KEY": "sk-or-env"})
    def test_initializes_from_env(self):
        client = OpenRouterLLMClient()
        assert client.api_key == "sk-or-env"

    @patch.dict(os.environ, {"PORTF_LLM_MODEL": "google/gemma-3-27b"})
    def test_model_override_from_env(self):
        client = OpenRouterLLMClient(api_key="sk-or-x")
        assert client.model_name == "google/gemma-3-27b"

    def test_generate_returns_text(self):
        client = OpenRouterLLMClient(api_key="sk-or-x")
        mock_resp = MagicMock()
        mock_resp.json.return_value = {
            "choices": [{"message": {"content": "Hello from OpenRouter"}}]
        }
        mock_resp.raise_for_status = MagicMock()
        with patch("requests.post", return_value=mock_resp):
            result = client.generate("Say hello")
        assert result == "Hello from OpenRouter"

    def test_generate_raises_on_empty_content(self):
        client = OpenRouterLLMClient(api_key="sk-or-x")
        mock_resp = MagicMock()
        mock_resp.json.return_value = {"choices": [{"message": {"content": ""}}]}
        mock_resp.raise_for_status = MagicMock()
        with patch("requests.post", return_value=mock_resp):
            with pytest.raises(RuntimeError, match="Empty response"):
                client.generate("prompt")

    @patch("portf_manager.llm_client.OllamaLLMClient.is_available", return_value=False)
    @patch.dict(os.environ, {"OPENROUTER_API_KEY": "sk-or-auto"}, clear=True)
    def test_auto_detect_falls_back_to_openrouter(self, _mock_ollama):
        reset_llm_client()
        client = get_llm_client(force_new=True)
        assert isinstance(client, OpenRouterLLMClient)

    @patch.dict(os.environ, {"OPENROUTER_API_KEY": "sk-or-x"})
    def test_factory_explicit_openrouter(self):
        reset_llm_client()
        client = get_llm_client(provider="openrouter", force_new=True)
        assert isinstance(client, OpenRouterLLMClient)

    def test_factory_unknown_provider_raises(self):
        reset_llm_client()
        with pytest.raises(ValueError, match="Unknown LLM provider"):
            get_llm_client(provider="badprovider", force_new=True)


# ---------------------------------------------------------------------------
# IndexaCapital CSV parser
# ---------------------------------------------------------------------------


class TestIndexaCapitalCSVParser:
    HEADER = (
        '"Fecha valor";"Fecha operación";Inversión;"Código ISIN";Tipo;'
        'Participaciones;Importe;Retenciones;"Resultado fiscal"\n'
    )

    def test_header_row_not_counted_as_skipped(self):
        result = parse_indexacapital_csv(self.HEADER + MINIMAL_CSV)
        assert len(result.importable) == 1
        assert result.skipped == []

    def test_parses_suscripcion_por_traspaso_as_buy(self):
        csv_content = self.HEADER + (
            '15/07/2026;2026-07-15;"Vanguard Dev World";IE0000000016;'
            '"SUSCRIPCIÓN POR TRASPASO";0,790000;"280,50 €";"0,00 €";"0,00 €"\n'
        )
        result = parse_indexacapital_csv(csv_content)
        assert result.skipped == []
        assert len(result.importable) == 1
        tx = result.importable[0]
        assert tx.tx_type == "buy"
        assert tx.symbol == "IE0000000016"
        assert tx.quantity == 0.79

    def test_parses_reembolso_por_traspaso_as_sell(self):
        csv_content = self.HEADER + (
            '12/09/2025;2025-09-15;"iShares Bond";IE0000000015;'
            '"REEMBOLSO POR TRASPASO";28,870000;"280,50 €";"0,00 €";"0,00 €"\n'
        )
        result = parse_indexacapital_csv(csv_content)
        assert result.skipped == []
        assert len(result.importable) == 1
        tx = result.importable[0]
        assert tx.tx_type == "sell"
        assert tx.symbol == "IE0000000015"
        assert tx.quantity == 28.87


# ---------------------------------------------------------------------------
# Import router — /api/v1/import/upload
# ---------------------------------------------------------------------------


class TestImportUpload:
    @pytest.mark.asyncio
    async def test_pdt_upload_maps_broker_back_to_portfolio(
        self, async_test_client: AsyncClient, auth_headers
    ):
        from datetime import date as _date

        from portf_manager.parsers.pdt_xlsx_parser import (
            PDTBooking,
            PDTParseResult,
            PDTTransaction,
        )

        await async_test_client.put(
            "/api/v1/sync/pdt-config",
            headers=auth_headers,
            json={"broker_map": {"Example Plan Bank": "Example Broker"}},
        )
        parsed = PDTParseResult()
        parsed.transactions.append(
            PDTTransaction(
                broker="Example Broker",
                name="Example Corp",
                pdt_type="Stock market",
                search="DE0000000001",
                exchange="XETRA Exchange",
                date=_date(2024, 8, 27),
                action="Buy",
                amount=3.0,
                price=10.0,
                price_currency="EUR",
            )
        )
        parsed.bookings.append(
            PDTBooking(
                broker="Example Broker",
                date=_date(2024, 2, 5),
                action="Deposit",
                amount=250.0,
                currency="EUR",
            )
        )
        with patch(
            "portf_server.routers.imports.PDTXLSXParser.parse", return_value=parsed
        ):
            response = await async_test_client.post(
                "/api/v1/import/upload",
                headers=auth_headers,
                data={"broker": "pdt"},
                files={"file": ("pdt.xlsx", b"xlsx", "application/octet-stream")},
            )
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert data["transactions"][0]["broker"] == "Example Plan Bank"
        assert data["bookings"][0]["broker"] == "Example Plan Bank"

    @pytest.mark.asyncio
    async def test_upload_unsupported_broker(
        self, async_test_client: AsyncClient, auth_headers
    ):
        response = await async_test_client.post(
            "/api/v1/import/upload",
            headers=auth_headers,
            data={"broker": "unknown_broker"},
            files={"file": ("data.csv", b"col1,col2\nval1,val2", "text/csv")},
        )
        assert response.status_code == status.HTTP_400_BAD_REQUEST
        assert "Unsupported broker" in response.json()["detail"]

    @pytest.mark.asyncio
    async def test_upload_indexacapital(
        self, async_test_client: AsyncClient, auth_headers
    ):
        fake_tx = LLMTransaction(
            tx_type="buy",
            symbol="US0378331005",
            asset_name="Apple Inc.",
            quantity=14.0,
            price=9.90,
            date="2024-01-17",
            currency="EUR",
            raw_text="row",
        )
        mock_result = MagicMock()
        mock_result.importable = [fake_tx]
        mock_result.skipped = []

        with patch(
            "portf_server.routers.imports.parse_indexacapital_csv",
            return_value=mock_result,
        ):
            response = await async_test_client.post(
                "/api/v1/import/upload",
                headers=auth_headers,
                data={"broker": "indexacapital"},
                files={"file": ("ic.csv", MINIMAL_CSV.encode(), "text/csv")},
            )

        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert data["broker"] == "indexacapital"
        assert len(data["transactions"]) == 1
        assert data["transactions"][0]["symbol"] == "US0378331005"
        # Indexa only holds index mutual funds, never ETFs.
        assert data["transactions"][0]["asset_type"] == "mutual_fund"
        assert data["skipped_count"] == 0

    @pytest.mark.asyncio
    async def test_upload_indexacapital_tags_broker(
        self, async_test_client: AsyncClient, auth_headers
    ):
        fake_tx = LLMTransaction(
            tx_type="buy",
            symbol="US0378331005",
            asset_name="Apple Inc.",
            quantity=14.0,
            price=9.90,
            date="2024-01-17",
            currency="EUR",
            raw_text="row",
        )
        mock_result = MagicMock()
        mock_result.importable = [fake_tx]
        mock_result.skipped = []

        with patch(
            "portf_server.routers.imports.parse_indexacapital_csv",
            return_value=mock_result,
        ):
            response = await async_test_client.post(
                "/api/v1/import/upload",
                headers=auth_headers,
                data={"broker": "indexacapital"},
                files={"file": ("ic.csv", MINIMAL_CSV.encode(), "text/csv")},
            )

        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        # IndexaCapital previews must carry the broker so (1) the save step
        # tags them to the "Indexa Capital" portfolio when the user hasn't
        # explicitly picked one, and (2) the upload-preview duplicate check
        # can resolve the right portfolio_id — without this, existing rows
        # (which always have a real portfolio_id) never match and every
        # re-import looks "new". Regression guard for that bug.
        assert data["transactions"][0]["broker"] == "Indexa Capital"

    @pytest.mark.asyncio
    async def test_upload_indexacapital_flags_existing_duplicate(
        self, async_test_client: AsyncClient, auth_headers, test_database
    ):
        # Seed a transaction identical to the one the CSV below will parse,
        # under the real "Indexa Capital" portfolio (as a prior import would
        # have created it).
        portfolio_id = test_database.get_or_create_portfolio("Indexa Capital")
        asset_id = test_database.create_asset(
            symbol="LU0000000001",
            name="Test Fund",
            asset_type="etf",
            currency="EUR",
        )
        test_database.create_transaction(
            asset_id=asset_id,
            transaction_type="buy",
            quantity=10.0,
            price=100.0,
            total_amount=1000.0,
            transaction_date="2026-07-15",
            portfolio_id=portfolio_id,
            currency="EUR",
        )

        csv_content = TestIndexaCapitalCSVParser.HEADER + (
            '"15/07/2026";"2026-07-15";"Test Fund";LU0000000001;SUSCRIPCIÓN;'
            '10,000000;"1.000,00 €";"0,00 €";"0,00 €"\n'
        )
        response = await async_test_client.post(
            "/api/v1/import/upload",
            headers=auth_headers,
            data={"broker": "indexacapital"},
            files={"file": ("ic.csv", csv_content.encode("utf-8-sig"), "text/csv")},
        )

        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert len(data["transactions"]) == 1
        assert data["transactions"][0]["is_duplicate"] is True
        assert data["duplicate_count"] == 1

    @pytest.mark.asyncio
    async def test_upload_coinbase(self, async_test_client: AsyncClient, auth_headers):
        fake_tx = LLMTransaction(
            tx_type="buy",
            symbol="BTC",
            asset_name="Bitcoin",
            quantity=0.01,
            price=42000.0,
            date="2024-01-10",
            currency="USD",
            raw_text="row",
        )
        mock_result = MagicMock()
        mock_result.importable = [fake_tx]
        mock_result.skipped = [("Send", "non-trade")]
        mock_result.bookings = []

        with patch(
            "portf_server.routers.imports.parse_coinbase_csv",
            return_value=mock_result,
        ):
            response = await async_test_client.post(
                "/api/v1/import/upload",
                headers=auth_headers,
                data={"broker": "coinbase"},
                files={"file": ("cb.csv", COINBASE_CSV.encode(), "text/csv")},
            )

        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert data["transactions"][0]["asset_type"] == "crypto"
        # Coinbase previews must carry the broker so the save step tags them to
        # the Coinbase portfolio (else they land with portfolio_id=NULL and are
        # invisible under the broker filter). Regression guard for that bug.
        assert data["transactions"][0]["broker"] == "Coinbase"
        assert data["skipped_count"] == 1

    @pytest.mark.asyncio
    async def test_upload_coinbase_deposit_booking(
        self, async_test_client: AsyncClient, auth_headers
    ):
        csv = (
            "Transactions\nuser@example.com\n"
            "Timestamp,Transaction Type,Asset,Quantity Transacted,"
            "Price Currency,Price at Transaction,"
            "Total (inclusive of fees and/or spread),Notes\n"
            "2025-08-20 10:00:00 UTC,Deposit,EUR,500,EUR,,500,sepa in\n"
        )
        response = await async_test_client.post(
            "/api/v1/import/upload",
            headers=auth_headers,
            data={"broker": "coinbase"},
            files={"file": ("cb.csv", csv.encode(), "text/csv")},
        )
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert len(data["bookings"]) == 1
        bk = data["bookings"][0]
        assert bk["action"] == "Deposit"
        assert bk["amount"] == 500.0
        assert bk["currency"] == "EUR"
        assert bk["broker"] == "Coinbase"

    @pytest.mark.asyncio
    async def test_upload_pdt(self, async_test_client: AsyncClient, auth_headers):
        from datetime import date

        from portf_manager.parsers.pdt_xlsx_parser import PDTTransaction

        fake_tx = PDTTransaction(
            broker="TestBroker",
            name="Apple Inc.",
            pdt_type="Stock market",
            search="AAPL",
            exchange="NASDAQ",
            date=date(2024, 3, 1),
            action="Buy",
            amount=10.0,
            price=170.0,
            price_currency="USD",
        )
        mock_result = MagicMock()
        mock_result.transactions = [fake_tx]
        mock_result.dividends = []
        mock_result.bookings = []
        mock_result.skipped = []

        with patch("portf_server.routers.imports.PDTXLSXParser") as mock_parser_cls:
            mock_parser_cls.return_value.parse.return_value = mock_result
            response = await async_test_client.post(
                "/api/v1/import/upload",
                headers=auth_headers,
                data={"broker": "pdt"},
                files={
                    "file": (
                        "portfolio.xlsx",
                        b"fakexlsx",
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    )
                },
            )

        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert data["transactions"][0]["symbol"] == "AAPL"
        assert data["transactions"][0]["tx_type"] == "buy"

    @pytest.mark.asyncio
    async def test_upload_mintos_deposit_booking(
        self, async_test_client: AsyncClient, auth_headers
    ):
        csv = (
            "Fecha,Identificación de la operación:,Detalles,"
            "Volumen de negocios,Saldo,Divisa,Tipo de pago\n"
            '"2025-11-02 09:00:00",d1,"Ingreso de fondos",100.00,100.00,EUR,"Depósito"\n'
        )
        response = await async_test_client.post(
            "/api/v1/import/upload",
            headers=auth_headers,
            data={"broker": "mintos"},
            files={"file": ("mintos.csv", csv.encode(), "text/csv")},
        )
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert len(data["bookings"]) == 1
        bk = data["bookings"][0]
        assert bk["action"] == "Deposit"
        assert bk["amount"] == 100.0
        assert bk["broker"] == "Mintos"


# ---------------------------------------------------------------------------
# Import router — /api/v1/import/save
# ---------------------------------------------------------------------------


class TestImportSave:
    @pytest.mark.asyncio
    async def test_save_creates_asset_and_transaction(
        self, async_test_client: AsyncClient, auth_headers
    ):
        payload = {
            "transactions": [
                {
                    "symbol": "NEWTICKER",
                    "name": "New Corp",
                    "asset_type": "stock",
                    "tx_type": "buy",
                    "date": "2024-06-01",
                    "quantity": 5.0,
                    "price": 100.0,
                    "currency": "USD",
                    "fees": 1.0,
                    "notes": "test",
                }
            ]
        }
        response = await async_test_client.post(
            "/api/v1/import/save", json=payload, headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert data["saved"] == 1
        assert data["errors"] == []

    @pytest.mark.asyncio
    async def test_save_converts_gbx_pence_to_gbp(
        self, async_test_client: AsyncClient, auth_headers, test_database, gbx_symbols
    ):
        """A GBX-quoted symbol is stored in pounds, not pence (cost basis ÷100)."""
        gbx_symbols.add("GB0000000001")
        payload = {
            "transactions": [
                {
                    "symbol": "GB0000000001",
                    "name": "Example UK Plc",
                    "asset_type": "stock",
                    "tx_type": "buy",
                    "date": "2024-06-01",
                    "quantity": 10.0,
                    "price": 9759.0,
                    "currency": "GBX",
                    "fees": 500.0,
                }
            ]
        }
        response = await async_test_client.post(
            "/api/v1/import/save", json=payload, headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        assert response.json()["saved"] == 1
        (tx,) = test_database.get_all_transactions()
        assert tx["price"] == pytest.approx(97.59)
        assert tx["fees"] == pytest.approx(5.0)
        assert tx["currency"] == "GBP"

    @pytest.mark.asyncio
    async def test_save_reuses_existing_asset(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        # Create asset first
        await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )

        payload = {
            "transactions": [
                {
                    "symbol": sample_asset_data["symbol"],
                    "name": sample_asset_data["name"],
                    "asset_type": "stock",
                    "tx_type": "buy",
                    "date": "2024-06-15",
                    "quantity": 2.0,
                    "price": 155.0,
                    "currency": "USD",
                    "fees": 0.0,
                    "notes": "",
                }
            ]
        }
        response = await async_test_client.post(
            "/api/v1/import/save", json=payload, headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        assert response.json()["saved"] == 1

    @pytest.mark.asyncio
    async def test_save_corrects_asset_type_of_existing_asset(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        """A parser can carry a more accurate asset_type than the one the

        asset was first created with (e.g. misclassified "stock" later
        re-imported from a broker parser that correctly tags it "etf") — the
        existing asset's type should be corrected, not silently ignored.
        """
        await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )

        payload = {
            "transactions": [
                {
                    "symbol": sample_asset_data["symbol"],
                    "name": sample_asset_data["name"],
                    "asset_type": "etf",
                    "tx_type": "buy",
                    "date": "2024-06-15",
                    "quantity": 2.0,
                    "price": 155.0,
                    "currency": "USD",
                    "fees": 0.0,
                    "notes": "",
                }
            ]
        }
        response = await async_test_client.post(
            "/api/v1/import/save", json=payload, headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        assert response.json()["saved"] == 1

        assets_resp = await async_test_client.get(
            "/api/v1/assets", headers=auth_headers
        )
        matching = [
            a for a in assets_resp.json() if a["symbol"] == sample_asset_data["symbol"]
        ]
        assert len(matching) == 1
        assert matching[0]["asset_type"] == "etf"

    @pytest.mark.asyncio
    async def test_save_keeps_a_specific_type_when_the_import_says_stock(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """ "stock" is the default guess; it must not undo "crypto"."""
        await async_test_client.post(
            "/api/v1/assets",
            json={
                "symbol": "EXC",
                "name": "Example Coin",
                "asset_type": "crypto",
                "currency": "EUR",
            },
            headers=auth_headers,
        )
        payload = {
            "transactions": [
                {
                    "symbol": "EXC",
                    "name": "Example Coin",
                    "asset_type": "stock",
                    "tx_type": "buy",
                    "date": "2024-06-15",
                    "quantity": 2.0,
                    "price": 100.0,
                    "currency": "EUR",
                    "fees": 0.0,
                    "notes": "",
                }
            ]
        }
        response = await async_test_client.post(
            "/api/v1/import/save", json=payload, headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        assert response.json()["saved"] == 1

        assets_resp = await async_test_client.get(
            "/api/v1/assets", headers=auth_headers
        )
        matching = [a for a in assets_resp.json() if a["symbol"] == "EXC"]
        assert len(matching) == 1
        assert matching[0]["asset_type"] == "crypto"

    @pytest.mark.asyncio
    async def test_save_requires_date(
        self, async_test_client: AsyncClient, auth_headers
    ):
        payload = {
            "transactions": [
                {
                    "symbol": "NODATE",
                    "name": "No Date Corp",
                    "asset_type": "stock",
                    "tx_type": "buy",
                    "date": "",
                    "quantity": 1.0,
                    "price": 10.0,
                    "currency": "USD",
                    "fees": 0.0,
                    "notes": "",
                }
            ]
        }
        response = await async_test_client.post(
            "/api/v1/import/save", json=payload, headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert data["saved"] == 0
        assert any("date is required" in e for e in data["errors"])

    @pytest.mark.asyncio
    async def test_save_empty_list(self, async_test_client: AsyncClient, auth_headers):
        response = await async_test_client.post(
            "/api/v1/import/save", json={"transactions": []}, headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        assert response.json()["saved"] == 0

    @pytest.mark.asyncio
    async def test_save_bookings(self, async_test_client: AsyncClient, auth_headers):
        payload = {
            "transactions": [],
            "bookings": [
                {
                    "broker": "MyInvestor",
                    "date": "2024-02-05",
                    "action": "Deposit",
                    "amount": 250.0,
                    "currency": "EUR",
                }
            ],
        }
        response = await async_test_client.post(
            "/api/v1/import/save", json=payload, headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert data["saved"] == 0
        assert data["saved_bookings"] == 1
        assert data["errors"] == []

    @pytest.mark.asyncio
    async def test_save_returns_import_summary(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """The response carries enough detail for a real "Import complete"
        summary: types, date span, new assets, accounts and cash totals."""
        payload = {
            "transactions": [
                {
                    "symbol": "SUMMARYA",
                    "name": "Example Corp",
                    "asset_type": "stock",
                    "tx_type": "buy",
                    "date": "2024-03-01",
                    "quantity": 2.0,
                    "price": 50.0,
                    "currency": "EUR",
                    "broker": "Example Broker",
                },
                {
                    "symbol": "SUMMARYA",
                    "name": "Example Corp",
                    "asset_type": "stock",
                    "tx_type": "dividend",
                    "date": "2024-05-10T09:30:00",
                    "quantity": 1.0,
                    "price": 3.0,
                    "currency": "EUR",
                    "broker": "Example Broker",
                },
            ],
            "bookings": [
                {
                    "broker": "Example Broker",
                    "date": "2024-02-15",
                    "action": "Deposit",
                    "amount": 500.0,
                    "currency": "EUR",
                },
                {
                    "broker": "Example Broker",
                    "date": "2024-02-20",
                    "action": "Deposit",
                    "amount": 250.0,
                    "currency": "EUR",
                },
            ],
        }
        response = await async_test_client.post(
            "/api/v1/import/save", json=payload, headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert data["by_type"] == {"buy": 1, "dividend": 1}
        assert data["date_from"] == "2024-02-15"
        assert data["date_to"] == "2024-05-10"
        assert data["new_assets"] == ["Example Corp (SUMMARYA)"]
        assert data["portfolios"] == ["Example Broker"]
        assert data["booking_totals"] == {"Deposit": {"EUR": 750.0}}

    @pytest.mark.asyncio
    async def test_explicit_portfolio_id_not_overridden_by_llm_broker_name(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """Regression: when portfolio_id is supplied, LLM-extracted broker names on
        bookings/transactions must NOT call get_or_create_portfolio and create a
        duplicate portfolio with a slightly different name (e.g. "MY INVESTOR" vs
        "MyInvestor")."""
        # Create a portfolio with the canonical name.
        pf_resp = await async_test_client.post(
            "/api/v1/portfolios",
            json={"name": "MyInvestorReg", "base_currency": "EUR"},
            headers=auth_headers,
        )
        assert pf_resp.status_code == 201
        portfolio_id = pf_resp.json()["id"]

        # Count portfolios before the import.
        before = await async_test_client.get(
            "/api/v1/portfolios/", headers=auth_headers
        )
        count_before = len(before.json())

        # Save a booking whose broker field has a different casing/spacing than
        # the existing portfolio, but portfolio_id is explicitly set.
        payload = {
            "portfolio_id": portfolio_id,
            "transactions": [],
            "bookings": [
                {
                    "broker": "MY INVESTOR REG",  # LLM-extracted, different from stored name
                    "date": "2025-06-22",
                    "action": "Deposit",
                    "amount": 200.0,
                    "currency": "EUR",
                }
            ],
        }
        resp = await async_test_client.post(
            "/api/v1/import/save", json=payload, headers=auth_headers
        )
        assert resp.status_code == 200
        assert resp.json()["saved_bookings"] == 1

        # No new portfolio should have been created.
        after = await async_test_client.get("/api/v1/portfolios/", headers=auth_headers)
        assert (
            len(after.json()) == count_before
        ), "A new portfolio was created despite portfolio_id being explicitly set"

        # The booking must be linked to the correct portfolio.
        bookings = await async_test_client.get(
            "/api/v1/bookings/", headers=auth_headers
        )
        saved = [b for b in bookings.json() if b["portfolio_id"] == portfolio_id]
        assert len(saved) == 1

    @pytest.mark.asyncio
    async def test_save_bookings_roundtrip_via_api(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """Bookings saved via import/save are retrievable via /api/v1/bookings/."""
        payload = {
            "transactions": [],
            "bookings": [
                {
                    "date": "2025-07-01",
                    "action": "Deposit",
                    "amount": 500.0,
                    "currency": "EUR",
                },
                {
                    "date": "2025-07-10",
                    "action": "Withdrawal",
                    "amount": 100.0,
                    "currency": "EUR",
                },
            ],
        }
        save_resp = await async_test_client.post(
            "/api/v1/import/save", json=payload, headers=auth_headers
        )
        assert save_resp.status_code == status.HTTP_200_OK
        assert save_resp.json()["saved_bookings"] == 2

        list_resp = await async_test_client.get(
            "/api/v1/bookings/", headers=auth_headers
        )
        assert list_resp.status_code == status.HTTP_200_OK
        bookings = list_resp.json()
        assert len(bookings) >= 2
        actions = [b["action"] for b in bookings]
        assert "Deposit" in actions
        assert "Withdrawal" in actions


# ---------------------------------------------------------------------------
# Export router
# ---------------------------------------------------------------------------


class TestExportCSV:
    @pytest.mark.asyncio
    async def test_export_csv_empty(self, async_test_client: AsyncClient, auth_headers):
        response = await async_test_client.get(
            "/api/v1/export/csv", headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        assert "text/csv" in response.headers["content-type"]
        assert "attachment" in response.headers["content-disposition"]
        # BOM + header row at minimum
        text = response.content.decode("utf-8-sig")
        assert "symbol" in text.lower() or "date" in text.lower()

    @pytest.mark.asyncio
    async def test_export_csv_with_data(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        # Create an asset and a transaction
        asset_resp = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        asset_id = asset_resp.json()["id"]
        await async_test_client.post(
            "/api/v1/transactions",
            json={
                "asset_id": asset_id,
                "transaction_type": "buy",
                "quantity": 3.0,
                "price": 150.0,
                "total_amount": 450.0,
                "transaction_date": "2024-01-20",
            },
            headers=auth_headers,
        )

        response = await async_test_client.get(
            "/api/v1/export/csv", headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        text = response.content.decode("utf-8-sig")
        assert sample_asset_data["symbol"] in text

    @pytest.mark.asyncio
    async def test_export_csv_multiple_portfolio_ids(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        """Repeated ?portfolio_id= params should union transactions from each."""
        pf_a = await async_test_client.post(
            "/api/v1/portfolios",
            json={"name": "Broker A", "base_currency": "EUR"},
            headers=auth_headers,
        )
        pf_b = await async_test_client.post(
            "/api/v1/portfolios",
            json={"name": "Broker B", "base_currency": "EUR"},
            headers=auth_headers,
        )
        assert pf_a.status_code == 201 and pf_b.status_code == 201
        portfolio_id_a = pf_a.json()["id"]
        portfolio_id_b = pf_b.json()["id"]

        asset_resp = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        asset_id = asset_resp.json()["id"]

        await async_test_client.post(
            "/api/v1/transactions",
            json={
                "asset_id": asset_id,
                "portfolio_id": portfolio_id_a,
                "transaction_type": "buy",
                "quantity": 1.0,
                "price": 10.0,
                "total_amount": 10.0,
                "transaction_date": "2024-01-05",
            },
            headers=auth_headers,
        )
        await async_test_client.post(
            "/api/v1/transactions",
            json={
                "asset_id": asset_id,
                "portfolio_id": portfolio_id_b,
                "transaction_type": "buy",
                "quantity": 2.0,
                "price": 20.0,
                "total_amount": 40.0,
                "transaction_date": "2024-01-06",
            },
            headers=auth_headers,
        )

        response = await async_test_client.get(
            "/api/v1/export/csv",
            params=[("portfolio_id", portfolio_id_a), ("portfolio_id", portfolio_id_b)],
            headers=auth_headers,
        )
        assert response.status_code == status.HTTP_200_OK
        text = response.content.decode("utf-8-sig")
        assert text.count(sample_asset_data["symbol"]) == 2

    @pytest.mark.asyncio
    async def test_export_csv_single_portfolio_id_still_works(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        """A single ?portfolio_id= keeps filtering to just that portfolio."""
        pf_a = await async_test_client.post(
            "/api/v1/portfolios",
            json={"name": "Broker C", "base_currency": "EUR"},
            headers=auth_headers,
        )
        pf_b = await async_test_client.post(
            "/api/v1/portfolios",
            json={"name": "Broker D", "base_currency": "EUR"},
            headers=auth_headers,
        )
        assert pf_a.status_code == 201 and pf_b.status_code == 201
        portfolio_id_a = pf_a.json()["id"]
        portfolio_id_b = pf_b.json()["id"]

        asset_resp = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        asset_id = asset_resp.json()["id"]

        await async_test_client.post(
            "/api/v1/transactions",
            json={
                "asset_id": asset_id,
                "portfolio_id": portfolio_id_a,
                "transaction_type": "buy",
                "quantity": 1.0,
                "price": 10.0,
                "total_amount": 10.0,
                "transaction_date": "2024-01-05",
            },
            headers=auth_headers,
        )
        await async_test_client.post(
            "/api/v1/transactions",
            json={
                "asset_id": asset_id,
                "portfolio_id": portfolio_id_b,
                "transaction_type": "buy",
                "quantity": 2.0,
                "price": 20.0,
                "total_amount": 40.0,
                "transaction_date": "2024-01-06",
            },
            headers=auth_headers,
        )

        response = await async_test_client.get(
            "/api/v1/export/csv",
            params={"portfolio_id": portfolio_id_a},
            headers=auth_headers,
        )
        assert response.status_code == status.HTTP_200_OK
        text = response.content.decode("utf-8-sig")
        assert text.count(sample_asset_data["symbol"]) == 1


class TestExportPDT:
    @pytest.mark.asyncio
    async def test_export_pdt_returns_xlsx(
        self, async_test_client: AsyncClient, auth_headers
    ):
        with patch("portf_server.routers.exports.PDTXLSXExporter") as mock_exporter_cls:
            # Write a minimal valid xlsx to the temp file
            def fake_export(db, path, portfolio_id=None):
                import openpyxl

                wb = openpyxl.Workbook()
                wb.save(path)

            mock_exporter_cls.return_value.export.side_effect = fake_export

            response = await async_test_client.get(
                "/api/v1/export/pdt", headers=auth_headers
            )

        assert response.status_code == status.HTTP_200_OK
        assert (
            "spreadsheetml" in response.headers["content-type"]
            or "octet-stream" in response.headers["content-type"]
        )
        assert "attachment" in response.headers["content-disposition"]
        assert len(response.content) > 0


# ---------------------------------------------------------------------------
# Sync router
# ---------------------------------------------------------------------------


class TestSyncConfig:
    @pytest.mark.asyncio
    async def test_pdt_config_returns_status(
        self, async_test_client: AsyncClient, auth_headers
    ):
        response = await async_test_client.get(
            "/api/v1/sync/pdt-config", headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert "service_account_configured" in data
        assert "default_spreadsheet_id" in data
        assert data["broker_map"] == {}

    @pytest.mark.asyncio
    async def test_broker_map_round_trip(
        self, async_test_client: AsyncClient, auth_headers
    ):
        resp = await async_test_client.put(
            "/api/v1/sync/pdt-config",
            headers=auth_headers,
            json={"broker_map": {" Example Plan Bank ": "Example Broker", "X": ""}},
        )
        assert resp.status_code == status.HTTP_200_OK
        assert resp.json()["broker_map"] == {"Example Plan Bank": "Example Broker"}

        resp = await async_test_client.get(
            "/api/v1/sync/pdt-config", headers=auth_headers
        )
        assert resp.json()["broker_map"] == {"Example Plan Bank": "Example Broker"}

        # Setting only the sheet ID leaves the map alone
        resp = await async_test_client.put(
            "/api/v1/sync/pdt-config",
            headers=auth_headers,
            json={"spreadsheet_id": "FAKE123"},
        )
        data = resp.json()
        assert data["default_spreadsheet_id"] == "FAKE123"
        assert data["broker_map"] == {"Example Plan Bank": "Example Broker"}


class TestSyncPullEndpoint:
    @pytest.mark.asyncio
    async def test_pull_requires_spreadsheet_id(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """Without sheet ID or env var, returns 400."""
        with patch.dict("os.environ", {}, clear=False):
            import os

            saved = os.environ.pop("GOOGLE_SPREADSHEET_ID", None)
            try:
                resp = await async_test_client.post(
                    "/api/v1/sync/pdt-pull", headers=auth_headers
                )
                assert resp.status_code == status.HTTP_400_BAD_REQUEST
            finally:
                if saved is not None:
                    os.environ["GOOGLE_SPREADSHEET_ID"] = saved

    @pytest.mark.asyncio
    async def test_pull_with_mocked_sync(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """Pull endpoint saves data when sync returns results."""
        from portf_manager.parsers.pdt_xlsx_parser import PDTTransaction
        from datetime import date as _date

        fake_tx = PDTTransaction(
            broker="MyInvestor",
            name="Example Corp",
            pdt_type="Stock market",
            search="US0000000001",
            exchange="Nasdaq",
            date=_date(2025, 8, 28),
            action="Buy",
            amount=3.0,
            price=175.0,
            price_currency="USD",
        )
        mock_result = MagicMock()
        mock_result.transactions = [fake_tx]
        mock_result.dividends = []
        mock_result.bookings = []
        mock_result.skipped = []

        with patch("portf_manager.parsers.pdt_sheets_sync.PDTSheetsSync") as MockCls:
            MockCls.return_value.pull.return_value = mock_result
            resp = await async_test_client.post(
                "/api/v1/sync/pdt-pull?spreadsheet_id=FAKE123", headers=auth_headers
            )

        assert resp.status_code == status.HTTP_200_OK
        data = resp.json()
        assert data["imported_transactions"] == 1
        assert data["spreadsheet_id"] == "FAKE123"


class TestSyncPushEndpoint:
    @pytest.mark.asyncio
    async def test_push_requires_spreadsheet_id(
        self, async_test_client: AsyncClient, auth_headers
    ):
        import os

        saved = os.environ.pop("GOOGLE_SPREADSHEET_ID", None)
        try:
            resp = await async_test_client.post(
                "/api/v1/sync/pdt-push", headers=auth_headers
            )
            assert resp.status_code == status.HTTP_400_BAD_REQUEST
        finally:
            if saved is not None:
                os.environ["GOOGLE_SPREADSHEET_ID"] = saved

    @pytest.mark.asyncio
    async def test_push_with_mocked_sync(
        self, async_test_client: AsyncClient, auth_headers
    ):
        with patch("portf_manager.parsers.pdt_sheets_sync.PDTSheetsSync") as MockCls:
            MockCls.return_value.push.return_value = {
                "transactions": 10,
                "dividends": 3,
                "bookings": 5,
            }
            resp = await async_test_client.post(
                "/api/v1/sync/pdt-push?spreadsheet_id=FAKE123", headers=auth_headers
            )

        assert resp.status_code == status.HTTP_200_OK
        data = resp.json()
        assert data["transactions_written"] == 10
        assert data["dividends_written"] == 3
        assert data["bookings_written"] == 5
        assert "spreadsheet_url" in data
        assert data["warnings"] == []

    @pytest.mark.asyncio
    async def test_push_passes_warnings_through(
        self, async_test_client: AsyncClient, auth_headers
    ):
        with patch("portf_manager.parsers.pdt_sheets_sync.PDTSheetsSync") as MockCls:
            MockCls.return_value.push.return_value = {
                "transactions": 1,
                "dividends": 0,
                "bookings": 0,
                "warnings": ["Broker 'X' is not in PDT's broker list"],
            }
            resp = await async_test_client.post(
                "/api/v1/sync/pdt-push?spreadsheet_id=FAKE123", headers=auth_headers
            )
        assert resp.json()["warnings"] == ["Broker 'X' is not in PDT's broker list"]
