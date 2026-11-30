"""Duplicate warning on hand-entered transactions.

``POST /transactions`` still saves a duplicate (two identical trades can be
real) but names the stored match in ``possible_duplicate``;
``GET /transactions/duplicate-check`` asks the same question without writing.
All data is invented.
"""

import pytest
from fastapi import status
from httpx import AsyncClient

URL = "/api/v1/transactions/"
CHECK = "/api/v1/transactions/duplicate-check"


def _row(pid, aid, **extra):
    row = {
        "asset_id": aid,
        "portfolio_id": pid,
        "transaction_type": "buy",
        "quantity": 10.0,
        "price": 25.5,
        "total_amount": 255.0,
        "transaction_date": "2026-03-05",
        "currency": "EUR",
    }
    row.update(extra)
    return row


def _params(row):
    keys = (
        "asset_id",
        "portfolio_id",
        "transaction_type",
        "quantity",
        "price",
        "transaction_date",
    )
    return {k: row[k] for k in keys}


@pytest.fixture
def ids(test_database):
    pid = test_database.create_portfolio("Example Broker")
    aid = test_database.create_asset("ES0000000001", "Example Corp", "stock")
    return pid, aid


@pytest.mark.asyncio
class TestManualDuplicateWarning:
    async def test_first_entry_has_no_duplicate(
        self, async_test_client: AsyncClient, auth_headers, ids
    ):
        r = await async_test_client.post(URL, json=_row(*ids), headers=auth_headers)
        assert r.status_code == status.HTTP_200_OK
        assert r.json()["possible_duplicate"] is None

    async def test_second_entry_is_saved_and_names_the_first(
        self, async_test_client: AsyncClient, auth_headers, ids, test_database
    ):
        pid, aid = ids
        first = await async_test_client.post(
            URL, json=_row(pid, aid), headers=auth_headers
        )
        r = await async_test_client.post(URL, json=_row(pid, aid), headers=auth_headers)
        assert r.status_code == status.HTTP_200_OK
        assert r.json()["possible_duplicate"] == {
            "id": first.json()["id"],
            "date": "2026-03-05",
            "transaction_type": "buy",
            "quantity": 10.0,
            "price": 25.5,
            "portfolio_id": pid,
        }
        # saved anyway
        assert len(test_database.get_transactions_by_asset(aid)) == 2

    async def test_check_writes_nothing_and_finds_the_stored_row(
        self, async_test_client: AsyncClient, auth_headers, ids, test_database
    ):
        pid, aid = ids
        row = _row(pid, aid)
        r = await async_test_client.get(
            CHECK, params=_params(row), headers=auth_headers
        )
        assert r.status_code == status.HTTP_200_OK
        assert r.json() == {"possible_duplicate": None}

        created = await async_test_client.post(URL, json=row, headers=auth_headers)
        r = await async_test_client.get(
            CHECK, params=_params(row), headers=auth_headers
        )
        dup = r.json()["possible_duplicate"]
        assert dup["id"] == created.json()["id"]
        assert len(test_database.get_transactions_by_asset(aid)) == 1

    async def test_check_uses_the_import_rules(
        self, async_test_client: AsyncClient, auth_headers, ids, test_database
    ):
        pid, aid = ids
        # A statement import stored the dividend as 1 x amount; typed by hand
        # as shares x per-share amount it is the same cash, so a match.
        test_database.create_transaction(
            aid, "dividend", 1.0, 4.0, 4.0, "2026-03-05", portfolio_id=pid
        )
        row = _row(pid, aid, transaction_type="dividend", quantity=8.0, price=0.5)
        r = await async_test_client.get(
            CHECK, params=_params(row), headers=auth_headers
        )
        assert r.json()["possible_duplicate"]["quantity"] == 1.0

        # another date, another portfolio or another price is no match
        for change in (
            {"transaction_date": "2026-03-06"},
            {"price": 0.6},
        ):
            r = await async_test_client.get(
                CHECK, params=_params({**row, **change}), headers=auth_headers
            )
            assert r.json()["possible_duplicate"] is None, change
        other = test_database.create_portfolio("Other Example Broker")
        r = await async_test_client.get(
            CHECK, params=_params({**row, "portfolio_id": other}), headers=auth_headers
        )
        assert r.json()["possible_duplicate"] is None

    async def test_check_route_is_not_taken_by_the_id_route(
        self, async_test_client: AsyncClient, auth_headers, ids
    ):
        r = await async_test_client.get(
            CHECK, params=_params(_row(*ids)), headers=auth_headers
        )
        # "/{transaction_id}" would answer 422 for a non-integer id
        assert r.status_code == status.HTTP_200_OK

    async def test_check_rejects_a_bad_type_and_an_unknown_asset(
        self, async_test_client: AsyncClient, auth_headers, ids
    ):
        pid, aid = ids
        bad = _params(_row(pid, aid, transaction_type="gift"))
        r = await async_test_client.get(CHECK, params=bad, headers=auth_headers)
        assert r.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
        missing = _params(_row(pid, aid + 999))
        r = await async_test_client.get(CHECK, params=missing, headers=auth_headers)
        assert r.status_code == status.HTTP_404_NOT_FOUND

    async def test_check_needs_the_api_key(self, async_test_client: AsyncClient, ids):
        r = await async_test_client.get(CHECK, params=_params(_row(*ids)))
        assert r.status_code == status.HTTP_401_UNAUTHORIZED
