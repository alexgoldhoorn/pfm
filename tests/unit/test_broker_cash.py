"""Broker cash check: the broker's own cash figure vs the implied cash.

Invented data only ("Example Broker", "Example Corp", USD at 0.5 EUR).
"""

from __future__ import annotations

from datetime import date, timedelta

import pytest
from httpx import AsyncClient

from portf_manager.services import broker_cash
from portf_manager.services.action_item_acks import set_ack


def ONE(cur, d):
    return 1.0


def _row(implied=2000.0, invested=8000.0, pid=7):
    return {
        "portfolio_id": pid,
        "portfolio_name": "Example Broker",
        "implied_cash": implied,
        "invested_value": invested,
    }


def _actual(amount_eur, as_of="2025-06-30", source="manual"):
    return {
        "amount": amount_eur,
        "currency": "EUR",
        "amount_eur": amount_eur,
        "as_of": as_of,
        "source": source,
    }


class TestCheckPortfolio:
    def test_without_a_figure_every_field_is_empty(self):
        out = broker_cash.check_portfolio(_row(), None, "2025-06-01")
        assert out["actual_cash"] is None
        assert out["cash_gap"] is None
        assert out["cash_gap_over"] is False
        assert out["cash_finding"] is None
        assert out["cash_gap_threshold"] == 80.0

    def test_threshold_is_at_least_fifty_euros(self):
        assert broker_cash.gap_threshold(1000.0) == 50.0
        assert broker_cash.gap_threshold(20000.0) == 200.0

    def test_small_gap_is_not_a_finding(self):
        out = broker_cash.check_portfolio(_row(), _actual(1950.0), "2025-06-01")
        assert out["cash_gap"] == 50.0
        assert out["cash_gap_over"] is False
        assert out["cash_finding"] is None

    def test_large_gap_is_a_warning(self):
        out = broker_cash.check_portfolio(_row(), _actual(1500.0), "2025-06-01")
        f = out["cash_finding"]
        assert out["cash_gap"] == 500.0
        assert out["cash_figure_stale"] is False
        assert f["severity"] == "warning"
        assert f["key"] == "cash:7:500"
        assert "€500.00 more cash than the broker reports" in f["description"]

    def test_figure_older_than_latest_trade_is_info_and_says_so(self):
        out = broker_cash.check_portfolio(_row(), _actual(1500.0), "2025-07-02")
        f = out["cash_finding"]
        assert out["cash_figure_stale"] is True
        assert f["severity"] == "info"
        assert "Cash figure dated 2025-06-30, trades since then" in f["description"]

    def test_key_changes_only_when_the_gap_moves_a_step(self):
        assert broker_cash.finding_key(3, 510.0) == "cash:3:500"
        assert broker_cash.finding_key(3, 520.0) == "cash:3:500"
        assert broker_cash.finding_key(3, 590.0) == "cash:3:600"
        assert broker_cash.finding_key(3, -510.0) == "cash:3:-500"


class TestActualCash:
    def test_manual_figure_converts_at_its_own_date(self, test_database):
        db = test_database
        pid = db.get_or_create_portfolio("Example Broker", base_currency="EUR")
        broker_cash.set_manual(db, pid, 300.0, "usd", "2025-06-30")
        seen = []

        def fx(cur, d):
            seen.append((cur, d))
            return 0.5

        got = broker_cash.actual_cash(db, fx)[pid]
        assert got == {
            "amount": 300.0,
            "currency": "USD",
            "as_of": "2025-06-30",
            "source": "manual",
            "amount_eur": 150.0,
        }
        assert seen == [("USD", "2025-06-30")]

    def test_newest_source_wins_and_never_fetched_is_ignored(self, test_database):
        db = test_database
        a = db.get_or_create_portfolio("Example Robo", base_currency="EUR")
        b = db.get_or_create_portfolio("Example Robo Two", base_currency="EUR")
        db.upsert_account_valuation(
            a, "indexa", "X1", 1000.0, 40.0, "EUR", "2025-07-01", "2025-07-01"
        )
        broker_cash.set_manual(db, a, 55.0, "EUR", "2025-06-01")
        db.upsert_account_valuation(
            b, "indexa", "X2", 0.0, 0.0, "EUR", "1970-01-01", "2025-07-01"
        )
        got = broker_cash.actual_cash(db, ONE)
        assert got[a]["source"] == "account_valuation"
        assert got[a]["amount_eur"] == 40.0
        assert b not in got
        broker_cash.set_manual(db, a, 55.0, "EUR", "2025-07-01")
        assert broker_cash.actual_cash(db, ONE)[a]["source"] == "manual"

    def test_set_manual_rejects_bad_and_future_dates(self, test_database):
        with pytest.raises(ValueError):
            broker_cash.set_manual(test_database, 1, 1.0, "EUR", "30/06/2025")
        future = (date.today() + timedelta(days=2)).isoformat()
        with pytest.raises(ValueError):
            broker_cash.set_manual(test_database, 1, 1.0, "EUR", future)


def _seed(db):
    """Deposit 10 000, buy 8 000 of Example Corp (EUR): implied cash 2 000."""
    pid = db.get_or_create_portfolio("Example Broker", base_currency="EUR")
    aid = db.create_asset("EXMP", "Example Corp", "stock", currency="EUR")
    db.create_booking("2025-01-01", "Deposit", 10000.0, "EUR", portfolio_id=pid)
    db.create_transaction(
        asset_id=aid,
        transaction_type="buy",
        quantity=100.0,
        price=80.0,
        total_amount=8000.0,
        transaction_date="2025-01-05",
        portfolio_id=pid,
        currency="EUR",
    )
    return pid


class TestApi:
    URL = "/api/v1/analytics/dq"

    @pytest.mark.asyncio
    async def test_put_shows_in_reconciliation_and_delete_clears(
        self, async_test_client: AsyncClient, auth_headers, test_database
    ):
        pid = _seed(test_database)
        r = await async_test_client.put(
            f"{self.URL}/broker-cash/{pid}",
            json={"amount": 1500, "currency": "EUR", "as_of": "2025-02-01"},
            headers=auth_headers,
        )
        assert r.status_code == 200
        assert r.json()["source"] == "manual"

        data = (
            await async_test_client.get(
                f"{self.URL}/reconciliation", headers=auth_headers
            )
        ).json()
        p = next(x for x in data["portfolios"] if x["portfolio_id"] == pid)
        assert p["actual_cash"] == 1500.0
        assert p["actual_cash_as_of"] == "2025-02-01"
        assert p["cash_gap"] == 500.0
        assert p["cash_gap_threshold"] == 80.0
        assert p["cash_gap_over"] is True
        assert p["latest_activity_date"] == "2025-01-05"
        assert [f["key"] for f in data["cash_findings"]] == [f"cash:{pid}:500"]

        r = await async_test_client.delete(
            f"{self.URL}/broker-cash/{pid}", headers=auth_headers
        )
        assert r.status_code == 200
        data = (
            await async_test_client.get(
                f"{self.URL}/reconciliation", headers=auth_headers
            )
        ).json()
        p = next(x for x in data["portfolios"] if x["portfolio_id"] == pid)
        assert p["actual_cash"] is None
        assert data["cash_findings"] == []

    @pytest.mark.asyncio
    async def test_put_validates(
        self, async_test_client: AsyncClient, auth_headers, test_database
    ):
        pid = _seed(test_database)
        r = await async_test_client.put(
            f"{self.URL}/broker-cash/99999",
            json={"amount": 1, "as_of": "2025-02-01"},
            headers=auth_headers,
        )
        assert r.status_code == 404
        r = await async_test_client.put(
            f"{self.URL}/broker-cash/{pid}",
            json={"amount": 1, "as_of": "2025-13-40"},
            headers=auth_headers,
        )
        assert r.status_code == 422
        r = await async_test_client.put(
            f"{self.URL}/broker-cash/{pid}",
            json={"amount": 1, "currency": "EURO", "as_of": "2025-02-01"},
            headers=auth_headers,
        )
        assert r.status_code == 422


class TestActionItem:
    def test_gap_raises_a_high_item_until_checked(self, test_database):
        from portf_manager.services.action_items import check_data_quality

        db = test_database
        pid = _seed(db)
        assert [i["id"] for i in check_data_quality(db)] == []

        broker_cash.set_manual(db, pid, 1500.0, "EUR", "2025-02-01")
        items = {i["id"]: i for i in check_data_quality(db)}
        item = items["dq:cash"]
        assert item["severity"] == "high"
        assert item["category"] == "data_quality"
        assert item["context"]["finding_ids"] == [f"dq:cash:{pid}:500"]

        set_ack(db, f"dq:cash:{pid}:500", "checked", note="known fee rows")
        assert "dq:cash" not in {i["id"] for i in check_data_quality(db)}

        # The gap moves by a step: a new finding, open again.
        broker_cash.set_manual(db, pid, 1400.0, "EUR", "2025-02-01")
        items = {i["id"]: i for i in check_data_quality(db)}
        assert items["dq:cash"]["context"]["finding_ids"] == [f"dq:cash:{pid}:600"]

    def test_stale_figure_does_not_raise_severity(self, test_database):
        from portf_manager.services.action_items import check_data_quality

        db = test_database
        pid = _seed(db)
        broker_cash.set_manual(db, pid, 1500.0, "EUR", "2025-01-02")
        item = {i["id"]: i for i in check_data_quality(db)}["dq:cash"]
        assert item["severity"] == "medium"
        assert "predate later trades" in item["detail"]
