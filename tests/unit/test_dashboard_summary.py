"""GET /api/v1/dashboard/summary: the Dashboard's first screen in one call.

Invented data only ("Example Corp" and friends).
"""

import pytest
from fastapi import status
from httpx import AsyncClient

from portf_server.routers import dashboard

URL = "/api/v1/dashboard/summary"
PARTS = {
    "holdings",
    "portfolio_values",
    "networth",
    "cashflow",
    "price_targets",
    "freshness",
    "next_euro",
    "action_items",
}


@pytest.fixture(autouse=True)
def _no_live_fundamentals(monkeypatch):
    """The next-euro proposal reads fundamentals of held stocks: no network."""
    monkeypatch.setattr(
        "portf_manager.services.research._fetch_fundamentals_live",
        lambda symbol: {"symbol": symbol},
    )


def _ok(data):
    return {"ok": True, "error": None, "data": data}


def _failed(reason="the server hit an internal error (RuntimeError)"):
    return {"ok": False, "error": reason, "data": None}


def _seed(db) -> None:
    """Two invented positions in one broker: a stock and an ETF."""
    pid = db.get_or_create_portfolio("Example Broker", base_currency="EUR")
    stock = db.create_asset("EXST", "Example Corp", "stock", currency="EUR")
    etf = db.create_asset("EXETF", "Example World ETF", "etf", currency="EUR")
    db.create_transaction(
        stock, "buy", 10, 10.0, 100.0, "2025-01-02", portfolio_id=pid, currency="EUR"
    )
    db.create_transaction(
        etf, "buy", 4, 50.0, 200.0, "2025-01-02", portfolio_id=pid, currency="EUR"
    )
    db.create_price(stock, 12.0, "2025-02-01")
    db.create_price(etf, 45.0, "2025-02-01")


@pytest.mark.asyncio
async def test_summary_requires_auth(async_test_client: AsyncClient):
    resp = await async_test_client.get(URL)
    assert resp.status_code == status.HTTP_401_UNAUTHORIZED


@pytest.mark.asyncio
async def test_summary_on_an_empty_database(
    async_test_client: AsyncClient, auth_headers
):
    resp = await async_test_client.get(URL, headers=auth_headers)
    assert resp.status_code == status.HTTP_200_OK
    body = resp.json()
    assert set(body["parts"]) == PARTS
    assert all(p["ok"] and p["error"] is None for p in body["parts"].values())
    kpis = body["kpis"]
    assert kpis["total_value"] == {"value": 0.0, "complete": True, "missing": []}
    assert kpis["open_positions"] == 0
    assert kpis["by_type"] == {}
    assert body["bridge"]["net_worth_eur"] is not None


@pytest.mark.asyncio
async def test_summary_kpis_match_the_holdings_endpoint(
    async_test_client: AsyncClient, auth_headers, test_database
):
    _seed(test_database)
    resp = await async_test_client.get(URL, headers=auth_headers)
    assert resp.status_code == status.HTTP_200_OK
    kpis = resp.json()["kpis"]
    holdings = (
        await async_test_client.get("/api/v1/portfolios/holdings", headers=auth_headers)
    ).json()["summary"]
    # 10 x 12 + 4 x 45 = 300 now, against 100 + 200 = 300 paid
    assert kpis["positions_value"] == holdings["total_value"] == 300.0
    assert kpis["invested"] == {"value": 300.0, "complete": True, "missing": []}
    assert kpis["pnl_eur"] == holdings["total_pnl"] == 0.0
    assert kpis["open_positions"] == 2
    assert kpis["by_type"] == {"etf": 1, "stock": 1}
    assert kpis["invested_brokers"] == 1
    # Total value = positions + brokerage cash + bank balances
    total = kpis["total_value"]
    assert total["complete"] is True
    assert total["value"] == round(
        300.0 + kpis["brokerage_cash_eur"] + kpis["bank_cash_eur"], 2
    )


@pytest.mark.asyncio
async def test_a_failed_part_is_reported_and_never_a_zero(
    async_test_client: AsyncClient, auth_headers, test_database, monkeypatch
):
    _seed(test_database)

    def boom(*args, **kwargs):
        raise RuntimeError("Example failure")

    monkeypatch.setattr(dashboard.portfolios_router, "get_holdings", boom)
    resp = await async_test_client.get(URL, headers=auth_headers)
    assert resp.status_code == status.HTTP_200_OK
    body = resp.json()
    part = body["parts"]["holdings"]
    assert part == _failed()
    # The figures built from holdings are incomplete, not smaller.
    assert body["kpis"]["total_value"] == {
        "value": None,
        "complete": False,
        "missing": ["holdings"],
    }
    assert body["kpis"]["invested"]["value"] is None
    assert body["kpis"]["positions_value"] is None
    assert body["kpis"]["open_positions"] is None
    # Cash does not need holdings and still adds up.
    assert body["kpis"]["cash"]["complete"] is True
    assert all(body["parts"][k]["ok"] for k in PARTS - {"holdings"})


def test_compose_kpis_names_every_missing_part():
    kpis = dashboard.compose_kpis(_failed(), _failed(), _failed())
    assert kpis["total_value"] == {
        "value": None,
        "complete": False,
        "missing": ["holdings", "brokerage cash", "bank balances"],
    }
    assert kpis["cash"]["missing"] == ["brokerage cash", "bank balances"]
    assert kpis["cash_accounts"] is None


def test_compose_kpis_adds_up_cash_and_counts_accounts():
    holdings = _ok(
        {
            "total_value": 1000.0,
            "total_cost": 800.0,
            "total_pnl": 200.0,
            "total_pnl_pct": 25.0,
            "open_positions": 3,
            "by_type": {"stock": 3},
        }
    )
    values = _ok({"total_cash_eur": 50.5, "invested_brokers": 2, "cash_brokers": 1})
    networth = _ok(
        {
            "bank_accounts_eur": 120.25,
            "bank_accounts": [
                {"name": "Example Bank", "balance": 120.25},
                {"name": "Example Old Bank", "balance": None},
            ],
        }
    )
    kpis = dashboard.compose_kpis(holdings, values, networth)
    assert kpis["total_value"]["value"] == 1170.75
    assert kpis["cash"]["value"] == 170.75
    assert kpis["invested"]["value"] == 800.0
    assert kpis["cash_accounts"] == 2
    assert kpis["pnl_pct"] == 25.0


def test_bridge_parts_need_net_worth():
    assert dashboard.bridge_parts(_failed()) is None
    parts = dashboard.bridge_parts(
        _ok({"net_worth_eur": 10.0, "loans_eur": 2.0, "items": [{"x": 1}]})
    )
    assert parts["net_worth_eur"] == 10.0 and parts["loans_eur"] == 2.0
    assert "items" not in parts


def test_run_part_turns_an_http_error_into_its_detail():
    from fastapi import HTTPException

    def nope():
        raise HTTPException(status_code=404, detail="Example not found")

    assert dashboard.run_part("x", nope) == _failed("Example not found")


@pytest.mark.asyncio
async def test_summary_carries_the_fx_keys(
    async_test_client: AsyncClient, auth_headers
):
    """FX-scoped like /networth: one rate per currency, staleness reported."""
    resp = await async_test_client.get(URL, headers=auth_headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["fx_stale"] is False
    assert "fx_rates" in body
