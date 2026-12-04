"""
Unit Tests for FastAPI Routers

This module contains comprehensive unit tests for all FastAPI router modules
including assets, transactions, portfolios, sectors, auth and llm.
"""

import json
from datetime import date
from decimal import Decimal
from unittest.mock import patch

import pytest
from httpx import AsyncClient
from fastapi import status

from portf_server.dependencies import get_current_user_id


class TestAssetRouter:
    """Test cases for assets router."""

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_create_asset(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        """Test creating a new asset."""
        response = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        assert response.status_code == status.HTTP_201_CREATED
        data = response.json()
        assert data["symbol"] == sample_asset_data["symbol"]
        assert data["name"] == sample_asset_data["name"]

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_get_asset_by_id(self, async_test_client: AsyncClient, auth_headers):
        """Test retrieving asset by ID."""
        # Create asset first
        asset_data = {
            "symbol": "MSFT",
            "name": "Microsoft Corporation",
            "asset_type": "stock",
            "currency": "USD",
        }
        create_response = await async_test_client.post(
            "/api/v1/assets", json=asset_data, headers=auth_headers
        )
        assert create_response.status_code == status.HTTP_201_CREATED
        asset_id = create_response.json()["id"]

        # Retrieve asset
        response = await async_test_client.get(
            f"/api/v1/assets/{asset_id}", headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert data["id"] == asset_id
        assert data["symbol"] == "MSFT"

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_update_asset(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        """Test updating an existing asset."""
        # Create asset first
        create_response = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        asset_id = create_response.json()["id"]

        # Update asset
        update_data = {"description": "Updated description"}
        response = await async_test_client.put(
            f"/api/v1/assets/{asset_id}", json=update_data, headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert data["description"] == "Updated description"

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_update_asset_toggles_auto_price(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        """auto_price can be turned off and back on via the update endpoint.

        Adding a manual price auto-disables auto_price with no supported way
        back on before this field existed.
        """
        create_response = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        asset_id = create_response.json()["id"]

        off = await async_test_client.put(
            f"/api/v1/assets/{asset_id}",
            json={"auto_price": False},
            headers=auth_headers,
        )
        assert off.status_code == status.HTTP_200_OK
        assert off.json()["auto_price"] is False

        on = await async_test_client.put(
            f"/api/v1/assets/{asset_id}",
            json={"auto_price": True, "ticker": "PRAB.DE"},
            headers=auth_headers,
        )
        assert on.status_code == status.HTTP_200_OK
        assert on.json()["auto_price"] is True
        assert on.json()["ticker"] == "PRAB.DE"

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_delete_asset(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        """Test deleting an asset."""
        # Create asset first
        create_response = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        asset_id = create_response.json()["id"]

        # Delete asset
        response = await async_test_client.delete(
            f"/api/v1/assets/{asset_id}", headers=auth_headers
        )
        assert response.status_code == status.HTTP_204_NO_CONTENT

        # Soft delete: still readable by id, but inactive and out of the listing
        get_response = await async_test_client.get(
            f"/api/v1/assets/{asset_id}", headers=auth_headers
        )
        assert get_response.status_code == status.HTTP_200_OK
        assert get_response.json()["is_active"] is False
        listing = await async_test_client.get("/api/v1/assets", headers=auth_headers)
        assert asset_id not in {a["id"] for a in listing.json()}

        # Deleting a missing asset is a 404, not a silent success
        missing = await async_test_client.delete(
            "/api/v1/assets/999999", headers=auth_headers
        )
        assert missing.status_code == status.HTTP_404_NOT_FOUND


class TestTransactionRouter:
    """Test cases for transactions router."""

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_create_transaction(
        self,
        async_test_client: AsyncClient,
        auth_headers,
        sample_transaction_data,
        sample_asset_data,
    ):
        """Test creating a new transaction."""
        # Create asset first
        asset_response = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        asset_id = asset_response.json()["id"]

        # Add asset_id to transaction data
        transaction_data = {**sample_transaction_data, "asset_id": asset_id}

        response = await async_test_client.post(
            "/api/v1/transactions", json=transaction_data, headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert data["asset_id"] == asset_id
        assert data["quantity"] == sample_transaction_data["quantity"]

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_get_transactions(self, async_test_client: AsyncClient, auth_headers):
        """Test retrieving transactions."""
        response = await async_test_client.get(
            "/api/v1/transactions", headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert isinstance(data, list)

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_get_transaction_by_id(
        self,
        async_test_client: AsyncClient,
        auth_headers,
        sample_transaction_data,
        sample_asset_data,
    ):
        """Test retrieving transaction by ID."""
        # Create asset and transaction first
        asset_response = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        asset_id = asset_response.json()["id"]

        transaction_data = {**sample_transaction_data, "asset_id": asset_id}
        create_response = await async_test_client.post(
            "/api/v1/transactions", json=transaction_data, headers=auth_headers
        )
        transaction_id = create_response.json()["id"]

        response = await async_test_client.get(
            f"/api/v1/transactions/{transaction_id}", headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert data["id"] == transaction_id
        assert data["asset_id"] == asset_id

        missing = await async_test_client.get(
            "/api/v1/transactions/999999", headers=auth_headers
        )
        assert missing.status_code == status.HTTP_404_NOT_FOUND


class TestPortfolioRouter:
    """Test cases for portfolios router."""

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_create_portfolio(
        self, async_test_client: AsyncClient, auth_headers, sample_portfolio_data
    ):
        """Test creating a new portfolio."""
        response = await async_test_client.post(
            "/api/v1/portfolios", json=sample_portfolio_data, headers=auth_headers
        )
        assert response.status_code == status.HTTP_201_CREATED
        data = response.json()
        assert data["name"] == sample_portfolio_data["name"]
        assert data["base_currency"] == sample_portfolio_data["base_currency"]

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_create_bank_account_portfolio(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """Test creating a bank-type portfolio via account_type."""
        response = await async_test_client.post(
            "/api/v1/portfolios",
            json={"name": "Example Bank Checking", "account_type": "bank"},
            headers=auth_headers,
        )
        assert response.status_code == status.HTTP_201_CREATED
        data = response.json()
        assert data["account_type"] == "bank"

        listed = await async_test_client.get("/api/v1/portfolios", headers=auth_headers)
        created = next(p for p in listed.json() if p["name"] == "Example Bank Checking")
        assert created["account_type"] == "bank"

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_create_portfolio_defaults_to_brokerage(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """Test that account_type defaults to 'brokerage' when omitted."""
        response = await async_test_client.post(
            "/api/v1/portfolios",
            json={"name": "Example Broker"},
            headers=auth_headers,
        )
        assert response.status_code == status.HTTP_201_CREATED
        assert response.json()["account_type"] == "brokerage"

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_get_portfolios(self, async_test_client: AsyncClient, auth_headers):
        """Test retrieving portfolios."""
        response = await async_test_client.get(
            "/api/v1/portfolios", headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert isinstance(data, list)


class TestSectorRouter:
    """Test cases for sectors router."""

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_get_sectors(self, async_test_client: AsyncClient, auth_headers):
        """Test retrieving available sectors."""
        response = await async_test_client.get("/api/v1/sectors", headers=auth_headers)
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        # The sectors endpoint returns a list directly
        assert isinstance(data, list)
        assert len(data) > 0

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_get_sector_allocation(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """Test retrieving sector allocation for portfolio."""
        # Use a test symbol since the endpoint requires a symbol parameter
        response = await async_test_client.get(
            "/api/v1/sectors/ALLOCATION", headers=auth_headers
        )
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert "sector" in data or "symbol" in data


class TestAuthRouter:
    """Test cases for authentication router."""

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_register_user(self, async_test_client: AsyncClient, test_user_data):
        """Test user registration."""
        response = await async_test_client.post(
            "/api/v1/auth/register", json=test_user_data
        )
        assert response.status_code == status.HTTP_201_CREATED
        data = response.json()
        assert data["username"] == test_user_data["username"]
        assert data["email"] == test_user_data["email"]
        assert "id" in data

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_login_user(
        self, async_test_client: AsyncClient, test_user, test_user_data
    ):
        """Test user login."""
        login_data = {
            "username": test_user_data["username"],
            "password": test_user_data["password"],
        }
        response = await async_test_client.post("/api/v1/auth/login", json=login_data)
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert "access_token" in data
        assert data["token_type"] == "bearer"

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_login_invalid_credentials(self, async_test_client: AsyncClient):
        """Test login with invalid credentials."""
        login_data = {"username": "nonexistent", "password": "wrongpassword"}
        response = await async_test_client.post("/api/v1/auth/login", json=login_data)
        assert response.status_code == status.HTTP_401_UNAUTHORIZED


class _FakeLLM:
    """Stands in for a provider: returns a canned reply, records the prompt."""

    def __init__(self, reply: str):
        self.reply = reply
        self.prompts: list[str] = []

    def generate(self, prompt: str) -> str:
        self.prompts.append(prompt)
        return self.reply


class _FailingLLM:
    """A provider that is down: every call raises LLMError after 3 attempts."""

    model_name = "test-model"

    def generate(self, prompt: str) -> str:
        from portf_manager.llm_client import LLMError

        raise LLMError("Test", self.model_name, "generate", 3, RuntimeError("503"))


class TestLLMRouter:
    """LLM endpoints, with the provider replaced by a fake (no API calls)."""

    @pytest.mark.asyncio
    async def test_extract_transactions_drops_invalid_rows(
        self, async_test_client: AsyncClient, auth_headers, monkeypatch
    ):
        text = "Bought 10 shares of AAPL at $150.00 on 2024-01-15"
        valid = {
            "tx_type": "buy",
            "symbol": "AAPL",
            "asset_name": "Apple Inc.",
            "quantity": 10,
            "price": 150.0,
            "date": "2024-01-15",
            "currency": "USD",
            "raw_text": text,
        }
        invalid = {**valid, "tx_type": "transfer"}
        fake = _FakeLLM(json.dumps([valid, invalid]))
        monkeypatch.setattr(
            "portf_server.routers.llm.get_llm_client", lambda **_kw: fake
        )

        response = await async_test_client.post(
            "/api/v1/llm/extract-transactions",
            json={"text": text},
            headers=auth_headers,
        )

        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert data["count"] == 1
        (tx,) = data["transactions"]
        assert (tx["symbol"], tx["quantity"], tx["price"]) == ("AAPL", 10, 150.0)
        assert text in fake.prompts[0]

    @pytest.mark.asyncio
    async def test_extract_transactions_unparseable_reply_is_502(
        self, async_test_client: AsyncClient, auth_headers, monkeypatch
    ):
        fake = _FakeLLM("sorry, I can't help with that")
        monkeypatch.setattr(
            "portf_server.routers.llm.get_llm_client", lambda **_kw: fake
        )

        response = await async_test_client.post(
            "/api/v1/llm/extract-transactions",
            json={"text": "nothing here"},
            headers=auth_headers,
        )

        assert response.status_code == status.HTTP_502_BAD_GATEWAY
        assert "wasn't valid JSON" in response.json()["detail"]

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "path,label",
        [
            ("/api/v1/llm/extract-transactions", "Transaction extraction"),
            ("/api/v1/llm/extract-bookings", "Cash movement extraction"),
            ("/api/v1/llm/extract-deposits", "Deposit extraction"),
        ],
    )
    async def test_provider_failure_is_502_with_the_reason(
        self, async_test_client: AsyncClient, auth_headers, monkeypatch, path, label
    ):
        monkeypatch.setattr(
            "portf_server.routers.llm.get_llm_client", lambda **_kw: _FailingLLM()
        )

        response = await async_test_client.post(
            path, json={"text": "statement"}, headers=auth_headers
        )

        assert response.status_code == status.HTTP_502_BAD_GATEWAY
        detail = response.json()["detail"]
        assert detail.startswith(f"{label} failed:")
        assert "after 3 attempts" in detail and "503" in detail

    def test_async_extraction_job_reports_the_failure(self, monkeypatch):
        from portf_server.routers import llm as llm_router

        monkeypatch.setattr(llm_router, "get_llm_client", lambda **_kw: _FailingLLM())
        llm_router._EXTRACT_JOBS["job1"] = {"status": "pending"}
        try:
            llm_router._run_extraction_job("job1", "statement")
            job = llm_router._EXTRACT_JOBS["job1"]
            assert job["status"] == "error"
            assert "Extraction failed" in job["error"] and "503" in job["error"]
        finally:
            llm_router._EXTRACT_JOBS.pop("job1", None)

    def test_async_job_keeps_trades_when_cash_pass_fails(self, monkeypatch):
        from portf_server.routers import llm as llm_router

        trade = (
            '[{"tx_type": "buy", "symbol": "LU0000000001", "asset_name": '
            '"Example Fund", "quantity": 2, "price": 10, "date": "2026-11-28", '
            '"currency": "EUR", "raw_text": "SUSCRIPCION"}]'
        )
        replies = iter([trade, "No cash movement here, sorry."])

        class _Seq:
            model_name = "fake"

            def generate(self, prompt: str) -> str:
                return next(replies)

        monkeypatch.setattr(llm_router, "get_llm_client", lambda **_kw: _Seq())
        llm_router._EXTRACT_JOBS["job2"] = {"status": "pending"}
        try:
            llm_router._run_extraction_job("job2", "statement")
            job = llm_router._EXTRACT_JOBS["job2"]
            assert job["status"] == "done"
            assert [t["symbol"] for t in job["transactions"]] == ["LU0000000001"]
            assert job["bookings"] == []
            (warning,) = job["warnings"]
            assert warning.startswith("Cash movements could not be read (")
            assert warning.endswith(
                "Trades are shown; add any deposit or withdrawal by hand."
            )
        finally:
            llm_router._EXTRACT_JOBS.pop("job2", None)

    @pytest.mark.asyncio
    async def test_chat_llm_failure_is_502_and_leaves_history_clean(
        self, async_test_client: AsyncClient, auth_headers, monkeypatch
    ):
        monkeypatch.setattr(
            "portf_server.routers.llm.get_llm_client", lambda **_kw: _FailingLLM()
        )
        monkeypatch.setattr("portf_server.routers.llm._enhanced_chat_engine", None)
        created = await async_test_client.post(
            "/api/v1/llm/chat/sessions", json={"name": "t"}, headers=auth_headers
        )
        session_id = created.json()["id"]

        response = await async_test_client.post(
            "/api/v1/llm/chat",
            json={"message": "hello there", "session_id": session_id},
            headers=auth_headers,
        )

        assert response.status_code == status.HTTP_502_BAD_GATEWAY
        assert "failed after 3 attempts" in response.json()["detail"]
        history = await async_test_client.get(
            f"/api/v1/llm/chat/sessions/{session_id}/messages", headers=auth_headers
        )
        # No canned apology stored as if the assistant had said it
        assert history.json() == {"messages": []}

    def test_symbol_extraction_skips_pronouns_and_acronyms(self, monkeypatch):
        from portf_server.routers.llm import EnhancedChatEngine

        monkeypatch.setattr(
            "portf_server.routers.llm.get_llm_client", lambda **_kw: _FakeLLM("x")
        )
        engine = EnhancedChatEngine()
        message = (
            "What do I own? A question: is my ETF in EUR better than AAPL or MSFT?"
        )
        assert engine._extract_symbols(message) == ["AAPL", "MSFT"]

    @pytest.mark.asyncio
    async def test_chat_answer_is_returned_and_saved(
        self, async_test_client: AsyncClient, auth_headers, monkeypatch
    ):
        fake = _FakeLLM("You hold nothing yet.")
        monkeypatch.setattr(
            "portf_server.routers.llm.get_llm_client", lambda **_kw: fake
        )
        monkeypatch.setattr("portf_server.routers.llm._enhanced_chat_engine", None)

        response = await async_test_client.post(
            "/api/v1/llm/chat", json={"message": "what do I own?"}, headers=auth_headers
        )

        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert data["answer"] == "You hold nothing yet."
        history = await async_test_client.get(
            f"/api/v1/llm/chat/sessions/{data['session_id']}/messages",
            headers=auth_headers,
        )
        assert [(m["role"], m["content"]) for m in history.json()["messages"]] == [
            ("user", "what do I own?"),
            ("assistant", "You hold nothing yet."),
        ]

    @pytest.mark.asyncio
    async def test_chat_tool_follow_up_failure_is_502_not_a_data_dump(
        self, async_test_client: AsyncClient, auth_headers, monkeypatch
    ):
        from portf_manager.llm_client import (
            LLMError,
            ToolCallRequest,
            ToolResponse,
        )

        class ToolLLM(_FakeLLM):
            def generate_with_tools(self, messages, tools):
                return ToolResponse(tool_call=ToolCallRequest("get_brokers", {}, "c1"))

            def complete_with_tool_result(self, messages, call, result, tools=None):
                raise LLMError("Test", "m", "complete_with_tool_result", 3, "503")

        monkeypatch.setattr(
            "portf_server.routers.llm.get_llm_client", lambda **_kw: ToolLLM("unused")
        )
        monkeypatch.setattr("portf_server.routers.llm._enhanced_chat_engine", None)

        response = await async_test_client.post(
            "/api/v1/llm/chat", json={"message": "brokers?"}, headers=auth_headers
        )

        assert response.status_code == status.HTTP_502_BAD_GATEWAY
        assert (
            "complete_with_tool_result failed after 3 attempts"
            in response.json()["detail"]
        )

    @pytest.mark.asyncio
    async def test_chat_without_provider_is_503(
        self, async_test_client: AsyncClient, auth_headers, monkeypatch
    ):
        def no_provider(**_kw):
            raise RuntimeError("No LLM provider available")

        monkeypatch.setattr("portf_server.routers.llm.get_llm_client", no_provider)
        monkeypatch.setattr("portf_server.routers.llm._enhanced_chat_engine", None)

        response = await async_test_client.post(
            "/api/v1/llm/chat", json={"message": "hi"}, headers=auth_headers
        )

        assert response.status_code == status.HTTP_503_SERVICE_UNAVAILABLE


class TestAnalyticsRouter:
    """Test cases for analytics router."""

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_tax_report_shape_with_realised_gain(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """Tax-report realised_lots are non-zero after a buy then sell."""
        portfolio_resp = await async_test_client.post(
            "/api/v1/portfolios",
            json={"name": "Tax Test Broker", "base_currency": "EUR"},
            headers=auth_headers,
        )
        assert portfolio_resp.status_code == 201
        portfolio_id = portfolio_resp.json()["id"]

        asset_resp = await async_test_client.post(
            "/api/v1/assets",
            json={
                "symbol": "TAXTEST",
                "name": "Tax Test Corp",
                "asset_type": "stock",
                "currency": "EUR",
            },
            headers=auth_headers,
        )
        assert asset_resp.status_code == 201
        asset_id = asset_resp.json()["id"]

        # tax_report filters by user_id=1; test DB is fresh so the first user is id=1
        user_id = 1

        # Buy 10 shares @ 100 EUR on 2024-01-10
        buy_resp = await async_test_client.post(
            "/api/v1/transactions",
            json={
                "asset_id": asset_id,
                "transaction_type": "buy",
                "quantity": 10,
                "price": 100.0,
                "total_amount": 1000.0,
                "transaction_date": "2024-01-10",
                "portfolio_id": portfolio_id,
                "currency": "EUR",
                "user_id": user_id,
            },
            headers=auth_headers,
        )
        assert buy_resp.status_code == 200

        # Sell 5 shares @ 150 EUR on 2024-06-01 → FIFO gain = 5 * (150-100) = 250
        sell_resp = await async_test_client.post(
            "/api/v1/transactions",
            json={
                "asset_id": asset_id,
                "transaction_type": "sell",
                "quantity": 5,
                "price": 150.0,
                "total_amount": 750.0,
                "transaction_date": "2024-06-01",
                "portfolio_id": portfolio_id,
                "currency": "EUR",
                "user_id": user_id,
            },
            headers=auth_headers,
        )
        assert sell_resp.status_code == 200

        response = await async_test_client.get(
            "/api/v1/analytics/tax-report?year=2024", headers=auth_headers
        )
        assert response.status_code == 200
        data = response.json()

        assert "realised_lots" in data
        assert "realised_gain_total" in data
        assert data["lot_count"] >= 1

        lot = next(
            (lo for lo in data["realised_lots"] if lo["symbol"] == "TAXTEST"), None
        )
        assert lot is not None, "TAXTEST lot missing from realised_lots"
        # EUR asset → fx=1.0 so proceeds/cost/gain equal their _eur counterparts
        assert lot["quantity"] == pytest.approx(5.0)
        assert lot["proceeds_eur"] == pytest.approx(750.0, rel=0.01)
        assert lot["cost_basis_eur"] == pytest.approx(500.0, rel=0.01)
        assert lot["gain_loss_eur"] == pytest.approx(250.0, rel=0.01)

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_tax_report_uses_transaction_date_fx(
        self, async_test_client: AsyncClient, auth_headers, monkeypatch
    ):
        """USD lot: proceeds at sell-date FX, cost basis at purchase-date FX."""
        from portf_server.routers import analytics as analytics_router

        rates = {"2024-01-10": 0.90, "2024-06-01": 0.80}

        def fake_fx_on(db, cur, on_date):
            if cur.upper() == "EUR":
                return 1.0
            return rates.get(str(on_date)[:10], 1.0)

        monkeypatch.setattr(analytics_router, "_fx_on", fake_fx_on)

        p = await async_test_client.post(
            "/api/v1/portfolios",
            json={"name": "FX Lot Broker", "base_currency": "EUR"},
            headers=auth_headers,
        )
        portfolio_id = p.json()["id"]
        a = await async_test_client.post(
            "/api/v1/assets",
            json={
                "symbol": "FXLOT",
                "name": "Example FX Corp",
                "asset_type": "stock",
                "currency": "USD",
            },
            headers=auth_headers,
        )
        asset_id = a.json()["id"]
        # Buy 10 @ $100 on 2024-01-10, sell 5 @ $150 on 2024-06-01.
        for tx in [
            {
                "transaction_type": "buy",
                "quantity": 10,
                "price": 100.0,
                "total_amount": 1000.0,
                "transaction_date": "2024-01-10",
            },
            {
                "transaction_type": "sell",
                "quantity": 5,
                "price": 150.0,
                "total_amount": 750.0,
                "transaction_date": "2024-06-01",
            },
        ]:
            r = await async_test_client.post(
                "/api/v1/transactions",
                json={
                    **tx,
                    "asset_id": asset_id,
                    "portfolio_id": portfolio_id,
                    "currency": "USD",
                    "user_id": 1,
                },
                headers=auth_headers,
            )
            assert r.status_code == 200

        resp = await async_test_client.get(
            "/api/v1/analytics/tax-report?year=2024", headers=auth_headers
        )
        assert resp.status_code == 200
        lot = next(lo for lo in resp.json()["realised_lots"] if lo["symbol"] == "FXLOT")
        # $750 proceeds at sell-date 0.80 → €600.
        assert lot["proceeds_eur"] == pytest.approx(600.0, rel=0.01)
        # $500 cost at purchase-date 0.90 → €450.
        assert lot["cost_basis_eur"] == pytest.approx(450.0, rel=0.01)
        # Gain includes the FX loss: 600 - 450 = €150 (NOT $250 × one rate).
        assert lot["gain_loss_eur"] == pytest.approx(150.0, rel=0.01)
        assert lot["purchase_date"] == "2024-01-10"


# Performance and error handling tests
class TestErrorHandling:
    """Test cases for API error handling."""

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_unauthorized_access(self, async_test_client: AsyncClient):
        """Protected data endpoints reject requests with no API key."""
        response = await async_test_client.get("/api/v1/assets")
        assert response.status_code == status.HTTP_401_UNAUTHORIZED

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_invalid_api_key(self, async_test_client: AsyncClient):
        """Protected data endpoints reject requests with an invalid API key."""
        headers = {"X-API-Key": "invalid-key"}
        response = await async_test_client.get("/api/v1/assets", headers=headers)
        assert response.status_code == status.HTTP_401_UNAUTHORIZED

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_not_found_endpoint(self, async_test_client: AsyncClient):
        """Test access to non-existent endpoint."""
        response = await async_test_client.get("/api/v1/nonexistent")
        assert response.status_code == status.HTTP_404_NOT_FOUND

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_invalid_json_payload(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """Test endpoints with invalid JSON payload."""
        response = await async_test_client.post(
            "/api/v1/assets", data="invalid json", headers=auth_headers
        )
        assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_validation_errors(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """Test validation errors for invalid data."""
        invalid_asset_data = {
            "symbol": "",  # Empty symbol should fail validation
            "name": "Test Asset",
            "asset_type": "invalid_type",  # Invalid asset type
        }
        response = await async_test_client.post(
            "/api/v1/assets", json=invalid_asset_data, headers=auth_headers
        )
        assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY


class TestPerformance:
    """Test cases for API performance."""

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_bulk_asset_creation(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """Test creating multiple assets for performance."""
        assets_data = [
            {
                "symbol": f"TEST{i:03d}",
                "name": f"Test Company {i}",
                "asset_type": "stock",
                "currency": "USD",
            }
            for i in range(10)  # Create 10 assets
        ]

        responses = []
        for asset_data in assets_data:
            response = await async_test_client.post(
                "/api/v1/assets", json=asset_data, headers=auth_headers
            )
            responses.append(response)

        # All should succeed
        for response in responses:
            assert response.status_code == status.HTTP_201_CREATED

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_concurrent_requests(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """Test concurrent API requests."""
        import asyncio

        async def make_request():
            return await async_test_client.get("/api/v1/assets", headers=auth_headers)

        # Make 5 concurrent requests
        tasks = [make_request() for _ in range(5)]
        responses = await asyncio.gather(*tasks)

        # All should succeed
        for response in responses:
            assert response.status_code == status.HTTP_200_OK


class TestPortfolioTransactionsClear:
    """Tests for DELETE /api/v1/portfolios/{id}/transactions."""

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_clear_transactions_returns_deleted_count(
        self, async_test_client: AsyncClient, auth_headers
    ):
        port_resp = await async_test_client.post(
            "/api/v1/portfolios",
            json={"name": "ClearTest", "base_currency": "EUR"},
            headers=auth_headers,
        )
        assert port_resp.status_code == 201
        port_id = port_resp.json()["id"]

        asset_resp = await async_test_client.post(
            "/api/v1/assets",
            json={
                "symbol": "CLRT",
                "name": "ClearTest Asset",
                "asset_type": "stock",
                "currency": "EUR",
            },
            headers=auth_headers,
        )
        assert asset_resp.status_code == 201
        asset_id = asset_resp.json()["id"]

        tx_resp = await async_test_client.post(
            "/api/v1/transactions",
            json={
                "asset_id": asset_id,
                "portfolio_id": port_id,
                "transaction_type": "buy",
                "quantity": 1.0,
                "price": 10.0,
                "total_amount": 10.0,
                "transaction_date": "2024-01-01",
                "currency": "EUR",
            },
            headers=auth_headers,
        )
        assert tx_resp.status_code == 200

        resp = await async_test_client.delete(
            f"/api/v1/portfolios/{port_id}/transactions",
            headers=auth_headers,
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["deleted"] == 1

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_clear_transactions_returns_zero_when_empty(
        self, async_test_client: AsyncClient, auth_headers
    ):
        port_resp = await async_test_client.post(
            "/api/v1/portfolios",
            json={"name": "EmptyClear", "base_currency": "EUR"},
            headers=auth_headers,
        )
        assert port_resp.status_code == 201
        port_id = port_resp.json()["id"]

        resp = await async_test_client.delete(
            f"/api/v1/portfolios/{port_id}/transactions",
            headers=auth_headers,
        )
        assert resp.status_code == 200
        assert resp.json()["deleted"] == 0

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_clear_transactions_404_for_unknown_portfolio(
        self, async_test_client: AsyncClient, auth_headers
    ):
        resp = await async_test_client.delete(
            "/api/v1/portfolios/999999/transactions",
            headers=auth_headers,
        )
        assert resp.status_code == 404


class TestSystemRestore:
    """Tests for POST /api/v1/system/restore."""

    def _make_valid_db(self, version: int | None = None) -> bytes:
        """Return bytes of a minimal SQLite DB with the given user_version."""
        import os
        import sqlite3
        import tempfile
        from portf_manager.database import DATABASE_VERSION

        if version is None:
            version = DATABASE_VERSION
        fd, path = tempfile.mkstemp(suffix=".db")
        os.close(fd)
        try:
            conn = sqlite3.connect(path)
            conn.execute(f"PRAGMA user_version = {version}")
            conn.close()
            with open(path, "rb") as f:
                return f.read()
        finally:
            os.unlink(path)

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_restore_valid_db(self, async_test_client: AsyncClient, auth_headers):
        db_bytes = self._make_valid_db()
        resp = await async_test_client.post(
            "/api/v1/system/restore",
            headers=auth_headers,
            files={"file": ("backup.db", db_bytes, "application/octet-stream")},
        )
        assert resp.status_code == 200
        assert resp.json()["restored"] is True

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_restore_version_mismatch(
        self, async_test_client: AsyncClient, auth_headers
    ):
        db_bytes = self._make_valid_db(version=5)
        resp = await async_test_client.post(
            "/api/v1/system/restore",
            headers=auth_headers,
            files={"file": ("old.db", db_bytes, "application/octet-stream")},
        )
        assert resp.status_code == 422
        assert "version" in resp.json()["detail"].lower()

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_restore_invalid_file(
        self, async_test_client: AsyncClient, auth_headers
    ):
        resp = await async_test_client.post(
            "/api/v1/system/restore",
            headers=auth_headers,
            files={
                "file": ("bad.db", b"not a sqlite file", "application/octet-stream")
            },
        )
        assert resp.status_code == 422
        assert "valid sqlite" in resp.json()["detail"].lower()

    @pytest.mark.unit
    @pytest.mark.api
    @pytest.mark.asyncio
    async def test_restore_gzip_db(self, async_test_client: AsyncClient, auth_headers):
        import gzip

        db_bytes = self._make_valid_db()
        gz_bytes = gzip.compress(db_bytes)
        resp = await async_test_client.post(
            "/api/v1/system/restore",
            headers=auth_headers,
            files={"file": ("backup.db.gz", gz_bytes, "application/gzip")},
        )
        assert resp.status_code == 200
        assert resp.json()["restored"] is True


# ---------------------------------------------------------------------------
# Transactions — symbol filter  (lines 59-75)
# ---------------------------------------------------------------------------


class TestTransactionSymbolFilter:
    @pytest.mark.asyncio
    async def test_filter_by_known_symbol(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        """GET /transactions/?symbol=AAPL returns only AAPL transactions."""
        # Create asset + transaction via real API so they exist in test DB.
        asset_resp = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        assert asset_resp.status_code == status.HTTP_201_CREATED
        asset_id = asset_resp.json()["id"]

        tx_resp = await async_test_client.post(
            "/api/v1/transactions",
            json={
                "asset_id": asset_id,
                "transaction_type": "buy",
                "quantity": 5.0,
                "price": 150.0,
                "total_amount": 750.0,
                "transaction_date": "2024-03-01",
            },
            headers=auth_headers,
        )
        assert tx_resp.status_code == status.HTTP_200_OK

        resp = await async_test_client.get(
            "/api/v1/transactions/",
            params={"symbol": sample_asset_data["symbol"]},
            headers=auth_headers,
        )
        assert resp.status_code == status.HTTP_200_OK
        rows = resp.json()
        assert len(rows) >= 1
        assert all(r["symbol"] == sample_asset_data["symbol"] for r in rows)

    @pytest.mark.asyncio
    async def test_list_survives_datetime_transaction_date(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        """LLM imports keep statement times — listing must not 500 on them.

        Regression: a `transaction_date` of '...T18:14:15' broke the list
        endpoint (Pydantic rejects non-midnight datetimes for `date` fields),
        which also broke the web login's key-validation probe.
        """
        asset_resp = await async_test_client.post(
            "/api/v1/assets",
            json={**sample_asset_data, "symbol": "TIMEDTX"},
            headers=auth_headers,
        )
        assert asset_resp.status_code == status.HTTP_201_CREATED
        asset_id = asset_resp.json()["id"]

        tx_resp = await async_test_client.post(
            "/api/v1/transactions",
            json={
                "asset_id": asset_id,
                "transaction_type": "buy",
                "quantity": 1.0,
                "price": 10.0,
                "total_amount": 10.0,
                "transaction_date": "2026-06-12T18:14:15",
            },
            headers=auth_headers,
        )
        assert tx_resp.status_code == status.HTTP_200_OK

        resp = await async_test_client.get(
            "/api/v1/transactions/", params={"limit": 5}, headers=auth_headers
        )
        assert resp.status_code == status.HTTP_200_OK
        dates = [r["transaction_date"] for r in resp.json()]
        assert "2026-06-12T18:14:15" in dates

    @pytest.mark.asyncio
    async def test_filter_by_unknown_symbol_returns_404(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """GET /transactions/?symbol=UNKNOWN returns 404 when symbol doesn't exist."""
        resp = await async_test_client.get(
            "/api/v1/transactions/",
            params={"symbol": "ZZZUNKNOWN"},
            headers=auth_headers,
        )
        assert resp.status_code == status.HTTP_404_NOT_FOUND
        assert "not found" in resp.json()["detail"].lower()


# ---------------------------------------------------------------------------
# Transactions — update  (lines 196-268)
# ---------------------------------------------------------------------------


class TestTransactionUpdate:
    @pytest.mark.asyncio
    async def test_update_existing_transaction(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        """PUT /transactions/{id} updates quantity/price and recalculates total."""
        asset_resp = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        asset_id = asset_resp.json()["id"]

        tx_resp = await async_test_client.post(
            "/api/v1/transactions",
            json={
                "asset_id": asset_id,
                "transaction_type": "buy",
                "quantity": 10.0,
                "price": 100.0,
                "total_amount": 1000.0,
                "transaction_date": "2024-04-01",
            },
            headers=auth_headers,
        )
        tx_id = tx_resp.json()["id"]

        update_resp = await async_test_client.put(
            f"/api/v1/transactions/{tx_id}",
            json={"quantity": 20.0, "price": 110.0},
            headers=auth_headers,
        )
        assert update_resp.status_code == status.HTTP_200_OK
        data = update_resp.json()
        assert data["id"] == tx_id
        assert "quantity" in data["updated_fields"]
        assert "price" in data["updated_fields"]
        assert "total_amount" in data["updated_fields"]

    @pytest.mark.asyncio
    async def test_update_nonexistent_transaction_returns_404(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """PUT /transactions/{id} returns 404 when transaction doesn't exist."""
        resp = await async_test_client.put(
            "/api/v1/transactions/999999",
            json={"quantity": 5.0},
            headers=auth_headers,
        )
        assert resp.status_code == status.HTTP_404_NOT_FOUND

    @pytest.mark.asyncio
    async def test_update_with_no_fields_returns_400(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        """PUT /transactions/{id} with empty body returns 400."""
        asset_resp = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        asset_id = asset_resp.json()["id"]

        tx_resp = await async_test_client.post(
            "/api/v1/transactions",
            json={
                "asset_id": asset_id,
                "transaction_type": "buy",
                "quantity": 1.0,
                "price": 50.0,
                "total_amount": 50.0,
                "transaction_date": "2024-04-02",
            },
            headers=auth_headers,
        )
        tx_id = tx_resp.json()["id"]

        resp = await async_test_client.put(
            f"/api/v1/transactions/{tx_id}",
            json={},
            headers=auth_headers,
        )
        assert resp.status_code == status.HTTP_400_BAD_REQUEST


# ---------------------------------------------------------------------------
# Transactions — delete  (lines 271-301)
# ---------------------------------------------------------------------------


class TestTransactionDelete:
    @pytest.mark.asyncio
    async def test_delete_existing_transaction(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        """DELETE /transactions/{id} removes the transaction."""
        asset_resp = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        asset_id = asset_resp.json()["id"]

        tx_resp = await async_test_client.post(
            "/api/v1/transactions",
            json={
                "asset_id": asset_id,
                "transaction_type": "buy",
                "quantity": 3.0,
                "price": 200.0,
                "total_amount": 600.0,
                "transaction_date": "2024-05-01",
            },
            headers=auth_headers,
        )
        tx_id = tx_resp.json()["id"]

        del_resp = await async_test_client.delete(
            f"/api/v1/transactions/{tx_id}", headers=auth_headers
        )
        assert del_resp.status_code == status.HTTP_200_OK
        data = del_resp.json()
        assert data["id"] == tx_id
        assert "deleted" in data["message"].lower()

        # Confirm it's gone.
        get_resp = await async_test_client.get(
            f"/api/v1/transactions/{tx_id}", headers=auth_headers
        )
        assert get_resp.status_code == status.HTTP_404_NOT_FOUND

    @pytest.mark.asyncio
    async def test_delete_nonexistent_transaction_returns_404(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """DELETE /transactions/{id} returns 404 when transaction doesn't exist."""
        resp = await async_test_client.delete(
            "/api/v1/transactions/999999", headers=auth_headers
        )
        assert resp.status_code == status.HTTP_404_NOT_FOUND


# ---------------------------------------------------------------------------
# Portfolios — holdings  (lines 80-187)
# ---------------------------------------------------------------------------


class TestPortfolioHoldings:
    @pytest.mark.asyncio
    async def test_holdings_empty_when_no_transactions(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """GET /portfolios/holdings returns holdings + summary keys when empty."""
        resp = await async_test_client.get(
            "/api/v1/portfolios/holdings", headers=auth_headers
        )
        assert resp.status_code == status.HTTP_200_OK
        data = resp.json()
        assert "holdings" in data
        assert "summary" in data
        summary = data["summary"]
        assert "total_value" in summary
        assert "total_cost" in summary
        assert "total_pnl" in summary
        assert "total_pnl_pct" in summary

    @pytest.mark.asyncio
    async def test_holdings_with_buy_transaction(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        """Holdings endpoint reflects a buy transaction with a known price."""
        # Create asset
        asset_resp = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        asset_id = asset_resp.json()["id"]

        # Record a buy
        await async_test_client.post(
            "/api/v1/transactions",
            json={
                "asset_id": asset_id,
                "transaction_type": "buy",
                "quantity": 5.0,
                "price": 150.0,
                "total_amount": 750.0,
                "transaction_date": "2024-06-01",
            },
            headers=auth_headers,
        )

        # Add a price so holdings can compute market value
        await async_test_client.post(
            f"/api/v1/assets/{asset_id}/prices",
            json={"price": "155.00", "price_date": "2024-06-02"},
            headers=auth_headers,
        )

        resp = await async_test_client.get(
            "/api/v1/portfolios/holdings", headers=auth_headers
        )
        assert resp.status_code == status.HTTP_200_OK
        data = resp.json()
        symbols_in_holdings = [h["symbol"] for h in data["holdings"]]
        assert sample_asset_data["symbol"] in symbols_in_holdings

    @pytest.mark.asyncio
    async def test_holdings_filtered_by_portfolio_id(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        """holdings?portfolio_id= returns only that broker's positions."""
        # Two brokers.
        pa = await async_test_client.post(
            "/api/v1/portfolios",
            json={"name": "BrokerA", "base_currency": "EUR"},
            headers=auth_headers,
        )
        pb = await async_test_client.post(
            "/api/v1/portfolios",
            json={"name": "BrokerB", "base_currency": "EUR"},
            headers=auth_headers,
        )
        pa_id, pb_id = pa.json()["id"], pb.json()["id"]

        # One asset, bought in BOTH brokers.
        asset = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        asset_id = asset.json()["id"]
        for pid, qty in ((pa_id, 5.0), (pb_id, 3.0)):
            await async_test_client.post(
                "/api/v1/transactions",
                json={
                    "asset_id": asset_id,
                    "portfolio_id": pid,
                    "transaction_type": "buy",
                    "quantity": qty,
                    "price": 100.0,
                    "total_amount": qty * 100.0,
                    "transaction_date": "2024-06-01",
                },
                headers=auth_headers,
            )

        # Aggregated (no filter) = 5 + 3 = 8 units.
        all_resp = await async_test_client.get(
            "/api/v1/portfolios/holdings", headers=auth_headers
        )
        all_qty = next(
            h["quantity"]
            for h in all_resp.json()["holdings"]
            if h["asset_id"] == asset_id
        )
        assert all_qty == 8.0

        # Filtered to BrokerA = only 5 units.
        a_resp = await async_test_client.get(
            f"/api/v1/portfolios/holdings?portfolio_id={pa_id}",
            headers=auth_headers,
        )
        a_qty = next(
            h["quantity"]
            for h in a_resp.json()["holdings"]
            if h["asset_id"] == asset_id
        )
        assert a_qty == 5.0


# ---------------------------------------------------------------------------
# Portfolios — update / delete  (lines 217-246)
# ---------------------------------------------------------------------------


class TestPortfolioUpdateDelete:
    @pytest.mark.asyncio
    async def test_update_portfolio(
        self, async_test_client: AsyncClient, auth_headers, sample_portfolio_data
    ):
        """PUT /portfolios/{id} updates the portfolio name."""
        create_resp = await async_test_client.post(
            "/api/v1/portfolios", json=sample_portfolio_data, headers=auth_headers
        )
        port_id = create_resp.json()["id"]

        update_resp = await async_test_client.put(
            f"/api/v1/portfolios/{port_id}",
            json={"name": "Renamed Portfolio"},
            headers=auth_headers,
        )
        assert update_resp.status_code == status.HTTP_200_OK
        assert update_resp.json()["name"] == "Renamed Portfolio"

    @pytest.mark.asyncio
    async def test_update_portfolio_no_fields_returns_400(
        self, async_test_client: AsyncClient, auth_headers, sample_portfolio_data
    ):
        """PUT /portfolios/{id} with no fields returns 400."""
        create_resp = await async_test_client.post(
            "/api/v1/portfolios", json=sample_portfolio_data, headers=auth_headers
        )
        port_id = create_resp.json()["id"]

        resp = await async_test_client.put(
            f"/api/v1/portfolios/{port_id}",
            json={},
            headers=auth_headers,
        )
        assert resp.status_code == status.HTTP_400_BAD_REQUEST

    @pytest.mark.asyncio
    async def test_update_nonexistent_portfolio_returns_404(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """PUT /portfolios/999999 returns 404."""
        resp = await async_test_client.put(
            "/api/v1/portfolios/999999",
            json={"name": "Ghost"},
            headers=auth_headers,
        )
        assert resp.status_code == status.HTTP_404_NOT_FOUND

    @pytest.mark.asyncio
    async def test_delete_portfolio(
        self, async_test_client: AsyncClient, auth_headers, sample_portfolio_data
    ):
        """DELETE /portfolios/{id} removes the portfolio."""
        create_resp = await async_test_client.post(
            "/api/v1/portfolios", json=sample_portfolio_data, headers=auth_headers
        )
        port_id = create_resp.json()["id"]

        del_resp = await async_test_client.delete(
            f"/api/v1/portfolios/{port_id}", headers=auth_headers
        )
        assert del_resp.status_code == status.HTTP_204_NO_CONTENT

    @pytest.mark.asyncio
    async def test_delete_nonexistent_portfolio_returns_404(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """DELETE /portfolios/999999 returns 404."""
        resp = await async_test_client.delete(
            "/api/v1/portfolios/999999", headers=auth_headers
        )
        assert resp.status_code == status.HTTP_404_NOT_FOUND


# ---------------------------------------------------------------------------
# Tax — report endpoint  (lines 77-349)
# ---------------------------------------------------------------------------


class TestTaxReport:
    """
    The /tax/report endpoint uses get_current_user_id (JWT bearer).
    We override that dependency to return a fixed user id, and mock the
    TaxCalculator so we don't need real sell transactions in the DB.
    """

    @pytest.fixture(autouse=True)
    def _override_user_id(self, test_app):
        """Inject a dummy user id so JWT dependency doesn't fire."""
        test_app.dependency_overrides[get_current_user_id] = lambda: 1
        yield
        # Remove override after each test in this class.
        test_app.dependency_overrides.pop(get_current_user_id, None)

    @pytest.mark.asyncio
    async def test_tax_report_invalid_date_range_returns_400(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """start_date > end_date → 400."""
        resp = await async_test_client.get(
            "/api/v1/tax/report",
            params={"start_date": "2025-12-31", "end_date": "2025-01-01"},
            headers=auth_headers,
        )
        assert resp.status_code == status.HTTP_400_BAD_REQUEST
        assert "start date" in resp.json()["detail"].lower()

    @pytest.mark.asyncio
    async def test_tax_report_invalid_format_returns_400(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """format=xml → 400."""
        resp = await async_test_client.get(
            "/api/v1/tax/report",
            params={
                "start_date": "2025-01-01",
                "end_date": "2025-12-31",
                "format": "xml",
            },
            headers=auth_headers,
        )
        assert resp.status_code == status.HTTP_400_BAD_REQUEST
        assert "format" in resp.json()["detail"].lower()

    @pytest.mark.asyncio
    async def test_tax_report_no_transactions_returns_404(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """When calculator returns empty dict → 404."""
        with patch("portf_server.routers.tax.TaxCalculator") as MockCalc:
            MockCalc.return_value.calculate_tax_report.return_value = {}
            resp = await async_test_client.get(
                "/api/v1/tax/report",
                params={"start_date": "2025-01-01", "end_date": "2025-12-31"},
                headers=auth_headers,
            )
        assert resp.status_code == status.HTTP_404_NOT_FOUND

    @pytest.mark.asyncio
    async def test_tax_report_csv_success(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """Valid request with mocked data returns CSV file."""
        from portf_manager.tax_calculator import TaxTransaction

        fake_tx = TaxTransaction(
            symbol="AAPL",
            asset_name="Apple Inc.",
            sell_date=date(2025, 6, 1),
            sell_quantity=Decimal("5"),
            sell_price=Decimal("180"),
            sell_amount=Decimal("900"),
            purchase_date=date(2024, 1, 1),
            purchase_price=Decimal("150"),
            purchase_amount=Decimal("750"),
            gain_loss=Decimal("150"),
            holding_period_days=517,
            is_long_term=True,
            sell_transaction_id=2,
            buy_transaction_id=1,
            portfolio_name="Test",
        )

        fake_report = {"AAPL": [fake_tx]}
        fake_summary = {
            "total_gain_loss": Decimal("150"),
            "total_long_term_gain_loss": Decimal("150"),
            "total_short_term_gain_loss": Decimal("0"),
        }

        with patch("portf_server.routers.tax.TaxCalculator") as MockCalc:
            mock_inst = MockCalc.return_value
            mock_inst.calculate_tax_report.return_value = fake_report
            mock_inst.generate_tax_summary.return_value = fake_summary

            resp = await async_test_client.get(
                "/api/v1/tax/report",
                params={
                    "start_date": "2025-01-01",
                    "end_date": "2025-12-31",
                    "format": "csv",
                },
                headers=auth_headers,
            )

        assert resp.status_code == status.HTTP_200_OK
        assert "text/csv" in resp.headers["content-type"]
        assert "attachment" in resp.headers["content-disposition"]
        assert len(resp.content) > 0

    @pytest.mark.asyncio
    async def test_tax_report_with_symbol_filter(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """symbols query param is parsed and forwarded to the calculator."""
        from portf_manager.tax_calculator import TaxTransaction

        fake_tx = TaxTransaction(
            symbol="MSFT",
            asset_name="Microsoft",
            sell_date=date(2025, 3, 1),
            sell_quantity=Decimal("2"),
            sell_price=Decimal("300"),
            sell_amount=Decimal("600"),
            purchase_date=date(2024, 1, 1),
            purchase_price=Decimal("250"),
            purchase_amount=Decimal("500"),
            gain_loss=Decimal("100"),
            holding_period_days=425,
            is_long_term=True,
            sell_transaction_id=4,
            buy_transaction_id=3,
            portfolio_name="Test",
        )

        fake_report = {"MSFT": [fake_tx]}
        fake_summary = {
            "total_gain_loss": Decimal("100"),
            "total_long_term_gain_loss": Decimal("100"),
            "total_short_term_gain_loss": Decimal("0"),
        }

        with patch("portf_server.routers.tax.TaxCalculator") as MockCalc:
            mock_inst = MockCalc.return_value
            mock_inst.calculate_tax_report.return_value = fake_report
            mock_inst.generate_tax_summary.return_value = fake_summary

            resp = await async_test_client.get(
                "/api/v1/tax/report",
                params={
                    "start_date": "2025-01-01",
                    "end_date": "2025-12-31",
                    "symbols": "MSFT",
                    "format": "csv",
                },
                headers=auth_headers,
            )

        assert resp.status_code == status.HTTP_200_OK
        # Verify calculator was called with the parsed symbol list.
        call_kwargs = mock_inst.calculate_tax_report.call_args
        assert call_kwargs.kwargs.get("symbols") == ["MSFT"]

    @pytest.mark.asyncio
    async def test_tax_info_endpoint(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """GET /api/v1/tax/ returns info dict."""
        resp = await async_test_client.get("/api/v1/tax/", headers=auth_headers)
        assert resp.status_code == status.HTTP_200_OK
        data = resp.json()
        assert "methodology" in data
        assert data["methodology"] == "FIFO (First In First Out)"


# ---------------------------------------------------------------------------
# Assets — price add endpoint  (lines 325-388)
# ---------------------------------------------------------------------------


class TestAssetPriceAdd:
    @pytest.mark.asyncio
    async def test_add_price_to_existing_asset(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        """POST /assets/{id}/prices creates a price record."""
        asset_resp = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        asset_id = asset_resp.json()["id"]

        price_resp = await async_test_client.post(
            f"/api/v1/assets/{asset_id}/prices",
            json={"price": "175.50", "price_date": "2024-07-01"},
            headers=auth_headers,
        )
        assert price_resp.status_code == status.HTTP_201_CREATED
        data = price_resp.json()
        assert data["asset_id"] == asset_id
        assert float(data["price"]) == pytest.approx(175.50)
        assert data["price_date"] == "2024-07-01"
        assert data["price_type"] == "close"

    @pytest.mark.asyncio
    async def test_add_price_to_nonexistent_asset_returns_404(
        self, async_test_client: AsyncClient, auth_headers
    ):
        """POST /assets/999999/prices returns 404 when asset doesn't exist."""
        resp = await async_test_client.post(
            "/api/v1/assets/999999/prices",
            json={"price": "100.00", "price_date": "2024-07-01"},
            headers=auth_headers,
        )
        assert resp.status_code == status.HTTP_404_NOT_FOUND

    @pytest.mark.asyncio
    async def test_add_price_with_volume_and_source(
        self, async_test_client: AsyncClient, auth_headers, sample_asset_data
    ):
        """POST /assets/{id}/prices stores optional volume and source fields."""
        asset_resp = await async_test_client.post(
            "/api/v1/assets", json=sample_asset_data, headers=auth_headers
        )
        asset_id = asset_resp.json()["id"]

        price_resp = await async_test_client.post(
            f"/api/v1/assets/{asset_id}/prices",
            json={
                "price": "200.00",
                "price_date": "2024-08-01",
                "price_type": "close",
                "volume": 50000,
                "source": "yfinance",
            },
            headers=auth_headers,
        )
        assert price_resp.status_code == status.HTTP_201_CREATED
        data = price_resp.json()
        assert data["volume"] == 50000
        assert data["source"] == "yfinance"
