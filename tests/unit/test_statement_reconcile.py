"""Statement reconciliation and cross-path duplicate matching.

A reconciliation run must add only what no import path has stored yet, be
idempotent, and keep genuine repeats. All data here is invented.
"""

import pytest
from fastapi import status
from httpx import AsyncClient

from portf_manager import currency_utils
from portf_manager.database import Database
from portf_manager.import_dedup import TransactionDeduplicator, transaction_source
from portf_manager.services.statement_reconcile import reconcile_transactions


@pytest.fixture(autouse=True)
def no_gbx_lookup(monkeypatch):
    """Stub the live Yahoo GBX lookup; no test symbol is GBX."""
    monkeypatch.setattr(currency_utils, "is_gbx", lambda s: False)


@pytest.fixture
def db(tmp_path):
    return Database(str(tmp_path / "test.db"))


@pytest.fixture
def ids(db):
    """A broker, a cash asset and a stock."""
    pid = db.create_portfolio("Example Broker")
    cash = db.create_asset("EXAMPLE-CASH", "Example Cash", "cash", currency="EUR")
    stock = db.create_asset("ES0000000001", "Example Corp", "stock", currency="EUR")
    return {"pid": pid, "cash": cash, "stock": stock}


def _count(db, asset_id):
    return len(db.get_transactions_by_asset(asset_id))


def _interest(ids, amount=3.21, date="2026-03-02", **extra):
    return {
        "asset_id": ids["cash"],
        "portfolio_id": ids["pid"],
        "transaction_type": "interest",
        "quantity": 1.0,
        "price": amount,
        "transaction_date": date,
        "currency": "EUR",
        **extra,
    }


def _reversal(ids, **extra):
    return {
        "asset_id": ids["stock"],
        "portfolio_id": ids["pid"],
        "transaction_type": "dividend",
        "quantity": 4.0,
        "price": -0.5,
        "transaction_date": "2026-03-05",
        "currency": "EUR",
        **extra,
    }


class TestReconcile:
    def test_row_from_statement_import_is_not_added_again(self, db, ids):
        # The bank-statement import stored the interest with its raw line
        db.create_transaction(
            ids["cash"],
            "interest",
            1.0,
            3.21,
            3.21,
            "2026-03-02",
            portfolio_id=ids["pid"],
            currency="EUR",
            description="02/03/2026;02/03/2026;Example interest;3,21",
        )
        out = reconcile_transactions(
            db,
            [
                _interest(ids, description="Example statement reconciliation"),
                _reversal(ids, description="Example statement reconciliation"),
            ],
        )
        assert [a["transaction_type"] for a in out["added"]] == ["dividend"]
        assert out["matched"][0]["index"] == 0
        assert _count(db, ids["cash"]) == 1
        assert _count(db, ids["stock"]) == 1

    def test_running_twice_adds_nothing_the_second_time(self, db, ids):
        rows = [_interest(ids), _reversal(ids)]
        first = reconcile_transactions(db, rows)
        second = reconcile_transactions(db, rows)
        assert len(first["added"]) == 2
        assert second["added"] == []
        assert len(second["matched"]) == 2
        assert _count(db, ids["stock"]) == 1

    def test_same_source_line_fed_twice_adds_one_row(self, db, ids):
        # Two overlapping statement files carry the same line
        line = "05/03/2026;05/03/2026;ANUL. EXAMPLE CORP @ 4;-2,00"
        out = reconcile_transactions(
            db, [_reversal(ids, source_ref=line), _reversal(ids, source_ref=line)]
        )
        assert len(out["added"]) == 1
        assert out["repeated_source"] == [1]
        assert _count(db, ids["stock"]) == 1

    def test_two_identical_statement_rows_count_against_one_stored(self, db, ids):
        # The statement truly has two equal interest rows; one is stored
        db.create_transaction(
            ids["cash"],
            "interest",
            1.0,
            3.21,
            3.21,
            "2026-03-02",
            portfolio_id=ids["pid"],
            currency="EUR",
        )
        rows = [_interest(ids, source_ref="a"), _interest(ids, source_ref="b")]
        out = reconcile_transactions(db, rows)
        assert len(out["added"]) == 1
        assert _count(db, ids["cash"]) == 2
        # and it stays at two
        assert reconcile_transactions(db, rows)["added"] == []
        assert _count(db, ids["cash"]) == 2

    def test_dry_run_writes_nothing(self, db, ids):
        out = reconcile_transactions(db, [_interest(ids)], dry_run=True)
        assert len(out["added"]) == 1
        assert "id" not in out["added"][0]
        assert out["undo"] is None
        assert _count(db, ids["cash"]) == 0

    def test_amount_off_by_a_cent_matches(self, db, ids):
        db.create_transaction(
            ids["cash"],
            "interest",
            1.0,
            3.21,
            3.21,
            "2026-03-02",
            portfolio_id=ids["pid"],
            currency="EUR",
        )
        out = reconcile_transactions(db, [_interest(ids, amount=3.22)])
        assert out["added"] == []

    def test_missing_field_is_an_error(self, db, ids):
        row = _interest(ids)
        del row["portfolio_id"]
        with pytest.raises(ValueError, match="portfolio_id"):
            reconcile_transactions(db, [row])

    def test_added_rows_are_undoable(self, db, ids):
        out = reconcile_transactions(db, [_interest(ids)])
        assert out["undo"] is not None


class TestCrossPathBuy:
    def test_api_buy_and_csv_buy_are_one_row(self, db, ids):
        # The API path stored a price rounded to 3 decimals; the CSV gives
        # total / quantity, which differs in the 6th digit.
        db.create_transaction(
            ids["stock"],
            "buy",
            12.3,
            8.764,
            107.80,
            "2026-04-01",
            portfolio_id=ids["pid"],
            currency="EUR",
            description="Example buy added from Indexa API",
        )
        dedup = TransactionDeduplicator(db)
        csv_price = 107.80 / 12.3
        assert abs(csv_price - 8.764) / 8.764 > 0.00001
        match = dedup.find(
            asset_id=ids["stock"],
            transaction_type="buy",
            quantity=12.3,
            price=csv_price,
            transaction_date="2026-04-01",
            portfolio_id=ids["pid"],
        )
        assert match is not None

    def test_different_price_same_quantity_is_not_a_duplicate(self, db, ids):
        db.create_transaction(
            ids["stock"],
            "buy",
            12.3,
            8.765,
            107.81,
            "2026-04-01",
            portfolio_id=ids["pid"],
            currency="EUR",
        )
        dup = db.find_duplicate_transaction(
            asset_id=ids["stock"],
            transaction_type="buy",
            quantity=12.3,
            price=8.80,
            transaction_date="2026-04-01",
            portfolio_id=ids["pid"],
        )
        assert dup is None

    def test_two_identical_trades_in_one_source_both_kept(self, db, ids):
        trade = {
            "asset_id": ids["stock"],
            "portfolio_id": ids["pid"],
            "transaction_type": "buy",
            "quantity": 5.0,
            "price": 10.0,
            "transaction_date": "2026-04-02",
            "currency": "EUR",
        }
        out = reconcile_transactions(db, [dict(trade), dict(trade)])
        assert len(out["added"]) == 2
        assert _count(db, ids["stock"]) == 2
        assert reconcile_transactions(db, [dict(trade), dict(trade)])["added"] == []


class TestSourceLabel:
    @pytest.mark.parametrize(
        "description,label",
        [
            ("02/03/2026;02/03/2026;Example interest;3,21", "bank statement import"),
            (
                "Example statement reconciliation 2026-03-10: x",
                "statement reconciliation",
            ),
            ("Example buy added from Indexa API", "Indexa API"),
            ("Imported from PDT Sheets sync", "PDT Sheets sync"),
            (None, "manual / other"),
        ],
    )
    def test_labels(self, description, label):
        assert transaction_source(description) == label


@pytest.mark.asyncio
class TestReconcileEndpoint:
    async def test_preview_then_apply_then_idempotent(
        self, async_test_client: AsyncClient, auth_headers, test_database
    ):
        pid = test_database.create_portfolio("Example Broker")
        aid = test_database.create_asset("ES0000000001", "Example Corp", "stock")
        row = {
            "asset_id": aid,
            "portfolio_id": pid,
            "transaction_type": "dividend",
            "quantity": 4.0,
            "price": 0.5,
            "total_amount": 2.0,
            "transaction_date": "2026-03-05",
            "currency": "EUR",
        }
        url = "/api/v1/transactions/reconcile"
        r = await async_test_client.post(
            url, json={"rows": [row]}, headers=auth_headers
        )
        assert r.status_code == status.HTTP_200_OK
        assert r.json()["dry_run"] is True
        assert len(r.json()["added"]) == 1
        assert test_database.get_transactions_by_asset(aid) == []

        body = {"rows": [row], "dry_run": False}
        r = await async_test_client.post(url, json=body, headers=auth_headers)
        assert len(r.json()["added"]) == 1
        r = await async_test_client.post(url, json=body, headers=auth_headers)
        assert r.json()["added"] == []
        assert len(test_database.get_transactions_by_asset(aid)) == 1

    async def test_apply_takes_the_broker_import_lock(
        self, async_test_client: AsyncClient, auth_headers, test_database, monkeypatch
    ):
        # An applied reconcile writes rows and replaces the broker undo batch:
        # it must not interleave with a broker import or an "Undo import".
        from portf_server.routers import imports
        from portf_manager.services import statement_reconcile

        pid = test_database.create_portfolio("Example Broker")
        aid = test_database.create_asset("ES0000000001", "Example Corp", "stock")
        row = {
            "asset_id": aid,
            "portfolio_id": pid,
            "transaction_type": "dividend",
            "quantity": 4.0,
            "price": 0.5,
            "total_amount": 2.0,
            "transaction_date": "2026-03-05",
            "currency": "EUR",
        }
        seen = []
        real = statement_reconcile.reconcile_transactions

        def spy(db, rows, dry_run=True):
            seen.append((dry_run, imports._IMPORT_LOCK.locked()))
            return real(db, rows, dry_run=dry_run)

        monkeypatch.setattr(statement_reconcile, "reconcile_transactions", spy)
        url = "/api/v1/transactions/reconcile"
        for dry_run in (True, False):
            r = await async_test_client.post(
                url, json={"rows": [row], "dry_run": dry_run}, headers=auth_headers
            )
            assert r.status_code == status.HTTP_200_OK, r.text
        # A preview only reads; an apply runs under the lock.
        assert seen == [(True, False), (False, True)]
        assert not imports._IMPORT_LOCK.locked()
