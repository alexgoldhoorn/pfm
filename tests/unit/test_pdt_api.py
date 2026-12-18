"""Direct PDT API push: what is recognised in PDT, what is created, what is left."""

import json

import pytest
from fastapi import status
from httpx import AsyncClient

from portf_manager.database import Database
from portf_manager.services import pdt_api
from portf_manager.services.pdt_api import PDTApiClient, PDTApiError

ISIN = "US0000000001"
BROKER_ID = 7
QUOTE_ID = 501


class FakePDT:
    """An in-memory PDT account with the calls the push uses."""

    def __init__(self):
        self.brokers = [{"id": BROKER_ID, "name": "Example Broker"}]
        self.holdings = []
        self.symbols = {ISIN: [{"id": 90, "name": "Example Corp", "isin": ISIN}]}
        self.symbol_names = {90: "Example Corp"}
        self.quotes = [
            {
                "id": QUOTE_ID,
                "code": "EXC",
                "symbolId": 90,
                "exchangeName": "NASDAQ",
                "currencyCode": "USD",
                "isPrimary": True,
                "firstPriceDate": "2010-01-04",
            }
        ]
        self.records = {"/transactions": [], "/dividends": [], "/bookings": []}
        self.posts = []
        self.fail_post = None
        self._next_id = 1000

    def get(self, path, **params):
        if path == "/portfolio/holdings":
            return {"data": self.holdings}
        if path == "/portfolio/holdings/closed":
            return {"data": []}
        if path == "/symbols/search":
            return {"data": self.symbols.get(params.get("isin"), [])}
        if path.startswith("/symbols/"):
            sid = int(path.rsplit("/", 1)[1])
            return {"data": {"id": sid, "name": self.symbol_names.get(sid, "")}}
        if path.startswith("/symbol-quotes/"):
            qid = int(path.rsplit("/", 1)[1])
            return {"data": next(q for q in self.quotes if q["id"] == qid)}
        raise AssertionError(f"unexpected GET {path}")

    def list_all(self, path, **params):
        if path == "/brokers":
            return self.brokers
        if path == "/symbol-quotes":
            if "symbolId" in params:
                return [q for q in self.quotes if q["symbolId"] == params["symbolId"]]
            # PDT's ticker filter is a substring match
            return [q for q in self.quotes if params["ticker"] in q["code"]]
        return list(self.records[path])

    def post(self, path, body):
        self.posts.append((path, body))
        if self.fail_post:
            raise self.fail_post
        base = path[: -len("/batch")]
        out = []
        for item in body["items"]:
            self._next_id += 1
            rec = {"id": self._next_id, "externalId": item["externalId"]}
            out.append(rec)
            self.records[base].append(_as_record(base, item, self._next_id))
        return {"data": out}


def _money(text):
    currency, value = text.split(" ")
    return {"value": value, "currency": currency}


def _as_record(base, item, rec_id):
    """Store a create item the way PDT returns it on a list call."""
    rec = {
        "id": rec_id,
        "brokerId": str(item["brokerId"]),
        "date": item["date"],
        "externalId": item.get("externalId"),
    }
    if base == "/bookings":
        rec["amount"] = _money(item["amount"])
        return rec
    rec["symbolQuoteId"] = str(item["symbolQuoteId"])
    if base == "/dividends":
        rec["amount"] = _money(item["amount"])
        return rec
    rec.update(
        action=item["action"],
        amount=str(item["amount"]),
        price=_money(item["price"]),
    )
    return rec


@pytest.fixture
def db(tmp_path):
    return Database(str(tmp_path / "test.db"))


@pytest.fixture
def seeded(db):
    """One buy with a fee, one dividend, a deposit and a withdrawal."""
    pid = db.get_or_create_portfolio("Example Broker", base_currency="EUR")
    aid = db.create_asset(
        symbol=ISIN, name="Example Corp", asset_type="stock", currency="USD"
    )
    buy = db.create_transaction(
        asset_id=aid,
        transaction_type="buy",
        quantity=10,
        price=12.5,
        total_amount=126.0,
        fees=1.0,
        currency="USD",
        transaction_date="2026-01-05",
        portfolio_id=pid,
    )
    div = db.create_transaction(
        asset_id=aid,
        transaction_type="dividend",
        quantity=1,
        price=3.2,
        total_amount=3.2,
        currency="USD",
        transaction_date="2026-02-10",
        portfolio_id=pid,
    )
    dep = db.create_booking("2026-01-02", "Deposit", 500.0, "EUR", portfolio_id=pid)
    wd = db.create_booking("2026-03-01", "Withdrawal", 40.0, "EUR", portfolio_id=pid)
    return {"pid": pid, "aid": aid, "buy": buy, "div": div, "dep": dep, "wd": wd}


class TestPlan:
    def test_everything_is_created_when_pdt_is_empty(self, db, seeded):
        plan = pdt_api.build_plan(db, FakePDT())

        assert plan.counts() == {"transaction": 1, "dividend": 1, "booking": 2}
        assert plan.problems == []
        _row, tx = plan.create["transaction"][0]
        assert tx == {
            "brokerId": BROKER_ID,
            "symbolQuoteId": QUOTE_ID,
            "date": "2026-01-05T00:00:00",
            "externalId": f"pfm-transaction-{seeded['buy']}",
            "action": "buy",
            "amount": 10.0,
            "price": "USD 12.50",
            "costs": "USD 1.00",
        }
        _row, div = plan.create["dividend"][0]
        assert div["amount"] == "USD 3.20"
        assert div["tax"] == "USD 0.00"
        assert div["date"] == "2026-02-10T10:00:00"
        amounts = [item["amount"] for _r, item in plan.create["booking"]]
        assert amounts == ["EUR 500.00", "EUR -40.00"]

    def test_sheet_imported_rows_are_recognised_by_content(self, db, seeded):
        pdt = FakePDT()
        pdt.records["/transactions"].append(
            {
                "id": 1,
                "brokerId": str(BROKER_ID),
                "symbolQuoteId": str(QUOTE_ID),
                "date": "2026-01-05T00:00:00",
                "action": "buy",
                "amount": "10.000000000000",
                "price": {"value": "12.500000000000", "currency": "USD"},
                "externalId": None,
            }
        )
        pdt.records["/bookings"].append(
            {
                "id": 2,
                "brokerId": str(BROKER_ID),
                "date": "2026-03-01T09:00:00",
                "amount": {"value": "-40.00", "currency": "EUR"},
                "externalId": None,
            }
        )

        plan = pdt_api.build_plan(db, pdt)

        assert plan.counts() == {"transaction": 0, "dividend": 1, "booking": 1}
        assert plan.matched == {"transaction": 1, "dividend": 0, "booking": 1}
        assert plan.links["transaction"] == {str(seeded["buy"]): 1}
        assert plan.only_in_pdt == {"transaction": 0, "dividend": 0, "booking": 0}

    def test_one_pdt_row_covers_only_one_of_two_identical_pfm_rows(self, db, seeded):
        db.create_booking("2026-01-02", "Deposit", 500.0, "EUR", seeded["pid"])
        pdt = FakePDT()
        pdt.records["/bookings"].append(
            {
                "id": 2,
                "brokerId": str(BROKER_ID),
                "date": "2026-01-02T09:00:00",
                "amount": {"value": "500.00", "currency": "EUR"},
                "externalId": None,
            }
        )

        plan = pdt_api.build_plan(db, pdt)

        # Two equal deposits in pfm, one in PDT: one is matched, one created
        assert plan.matched["booking"] == 1
        assert plan.counts()["booking"] == 2

    def test_pence_quote_matches_a_price_stored_in_pounds(self, db):
        pid = db.get_or_create_portfolio("Example Broker", base_currency="EUR")
        aid = db.create_asset(
            symbol="GB0000000001",
            name="Example PLC",
            asset_type="stock",
            currency="GBP",
        )
        db.create_transaction(
            asset_id=aid,
            transaction_type="buy",
            quantity=4,
            price=2.5,
            total_amount=10.0,
            currency="GBP",
            transaction_date="2026-01-05",
            portfolio_id=pid,
        )
        pdt = FakePDT()
        pdt.holdings = [{"isin": "GB0000000001", "symbolQuoteId": "77"}]
        pdt.records["/transactions"].append(
            {
                "id": 5,
                "brokerId": str(BROKER_ID),
                "symbolQuoteId": "77",
                "date": "2026-01-05T00:00:00",
                "action": "buy",
                "amount": "4",
                "price": {"value": "250.00", "currency": "GBX"},
                "externalId": None,
            }
        )

        plan = pdt_api.build_plan(db, pdt)

        assert plan.counts()["transaction"] == 0
        assert plan.in_sync["transaction"] == 1

    def test_unknown_broker_and_unknown_security_are_problems_not_rows(
        self, db, seeded
    ):
        pdt = FakePDT()
        pdt.brokers = [{"id": BROKER_ID, "name": "Another Broker"}]

        plan = pdt_api.build_plan(db, pdt)

        assert plan.counts() == {"transaction": 0, "dividend": 0, "booking": 0}
        assert plan.skipped == 4
        assert plan.problems == [
            "Broker 'Example Broker' is not in PDT's broker list (4 rows not "
            "pushed). Map the portfolio in the pdt_broker_map setting."
        ]

        pdt = FakePDT()
        pdt.symbols = {}
        plan = pdt_api.build_plan(db, pdt)
        assert plan.counts() == {"transaction": 0, "dividend": 0, "booking": 2}
        assert plan.problems == [
            f"Example Corp: PDT does not know ISIN {ISIN}. (2 rows not pushed)"
        ]

    def test_broker_map_renames_the_portfolio(self, db, seeded):
        pdt = FakePDT()
        pdt.brokers = [{"id": 9, "name": "Listed Broker"}]
        db.set_setting(
            "pdt_broker_map", json.dumps({"Example Broker": "Listed Broker"})
        )

        plan = pdt_api.build_plan(db, pdt)

        assert plan.problems == []
        assert {item["brokerId"] for _r, item in plan.create["booking"]} == {9}

    def test_synthetic_and_interest_rows_stay_out(self, db, seeded):
        mintos = db.create_asset(
            symbol="MINTOS", name="Mintos P2P", asset_type="bond", currency="EUR"
        )
        for tx_type, aid in (("buy", mintos), ("interest", seeded["aid"])):
            db.create_transaction(
                asset_id=aid,
                transaction_type=tx_type,
                quantity=1,
                price=1.0,
                total_amount=1.0,
                currency="EUR",
                transaction_date="2026-01-07",
                portfolio_id=seeded["pid"],
            )

        plan = pdt_api.build_plan(db, FakePDT())

        assert plan.counts() == {"transaction": 1, "dividend": 1, "booking": 2}

    def test_bond_is_sent_in_percent_of_par(self, db):
        pid = db.get_or_create_portfolio("Example Broker", base_currency="EUR")
        aid = db.create_asset(
            symbol="LU0000000001",
            name="Example Bond",
            asset_type="bond",
            currency="EUR",
        )
        db.create_transaction(
            asset_id=aid,
            transaction_type="buy",
            quantity=1000,
            price=1.0,
            total_amount=1000.0,
            currency="EUR",
            transaction_date="2026-01-05",
            portfolio_id=pid,
        )
        pdt = FakePDT()
        pdt.holdings = [{"isin": "LU0000000001", "symbolQuoteId": "88"}]

        plan = pdt_api.build_plan(db, pdt)

        _row, item = plan.create["transaction"][0]
        assert item["amount"] == 10.0
        assert item["price"] == "EUR 100.00"


class TestSymbolResolver:
    def _coin(self, db, symbol="EXC", name="EXC (Crypto)", asset_type="crypto"):
        aid = db.create_asset(
            symbol=symbol,
            name=name,
            asset_type=asset_type,
            exchange="Crypto",
            currency="EUR",
        )
        return db.get_asset(aid)

    def _quote(self, qid, code, sid, first, currency="EUR"):
        return {
            "id": qid,
            "code": code,
            "symbolId": sid,
            "exchangeName": "Crypto",
            "currencyCode": currency,
            "isPrimary": True,
            "firstPriceDate": first,
        }

    def test_coin_takes_the_exact_code_with_the_longest_price_history(self, db):
        pdt = FakePDT()
        pdt.quotes = [
            self._quote(1, "WEXC", 10, "2015-01-01"),
            self._quote(2, "EXC", 11, "2024-06-01"),
            self._quote(3, "EXC", 12, "2014-09-17"),
            self._quote(4, "EXC", 12, "2014-09-17", currency="USD"),
            self._quote(5, "EXC", 13, None),
        ]
        resolver = pdt_api.SymbolResolver(pdt, db, [])

        assert resolver.resolve(self._coin(db)) == (3, "")

    def test_a_coin_typed_stock_on_the_crypto_exchange_still_goes_by_code(self, db):
        pdt = FakePDT()
        pdt.quotes = [self._quote(3, "EXC", 12, "2014-09-17")]
        asset = self._coin(db, asset_type="stock")
        asset["ticker"] = "EXC-EUR"

        assert pdt_api.SymbolResolver(pdt, db, []).resolve(asset) == (3, "")

    def test_equal_candidates_are_left_to_the_user(self, db):
        pdt = FakePDT()
        pdt.quotes = [
            self._quote(2, "EXC", 11, "2020-01-01"),
            self._quote(3, "EXC", 12, "2020-01-01"),
        ]
        asset = self._coin(db)

        quote, reason = pdt_api.SymbolResolver(pdt, db, []).resolve(asset)

        assert quote is None
        assert reason == (
            "EXC (Crypto): several PDT listings fit (EXC on Crypto in EUR (id 2), "
            "EXC on Crypto in EUR (id 3)). Put the right id in the "
            f"pdt_symbol_quotes setting under asset {asset['id']}."
        )

    def test_found_quote_is_stored_and_the_setting_wins_next_time(self, db, seeded):
        pdt = FakePDT()
        pdt_api.build_plan(db, pdt)
        assert json.loads(db.get_setting("pdt_symbol_quotes")) == {
            str(seeded["aid"]): QUOTE_ID
        }

        db.set_setting("pdt_symbol_quotes", json.dumps({str(seeded["aid"]): 999}))
        pdt.symbols = {}
        plan = pdt_api.build_plan(db, pdt)

        assert plan.create["transaction"][0][1]["symbolQuoteId"] == 999
        assert plan.notes == []

    def test_new_security_is_named_in_the_notes(self, db, seeded):
        plan = pdt_api.build_plan(db, FakePDT())

        assert plan.notes == [
            "Example Corp is 'Example Corp' in PDT (EXC, NASDAQ, USD)."
        ]


class TestApply:
    def test_push_creates_then_a_second_run_creates_nothing(self, db, seeded):
        pdt = FakePDT()
        plan = pdt_api.build_plan(db, pdt)

        created = pdt_api.apply_plan(db, pdt, plan)

        assert created == {"transaction": 1, "dividend": 1, "booking": 2}
        assert [path for path, _b in pdt.posts] == [
            "/bookings/batch",
            "/transactions/batch",
            "/dividends/batch",
        ]
        again = pdt_api.build_plan(db, pdt)
        assert again.counts() == {"transaction": 0, "dividend": 0, "booking": 0}
        assert again.in_sync == {"transaction": 1, "dividend": 1, "booking": 2}
        assert again.matched == {"transaction": 0, "dividend": 0, "booking": 0}

    def test_lost_links_fall_back_to_the_external_id(self, db, seeded):
        pdt = FakePDT()
        pdt_api.apply_plan(db, pdt, pdt_api.build_plan(db, pdt))
        db.set_setting("pdt_api_links", "{}")
        # A changed amount no longer matches by content, only by externalId
        pdt.records["/bookings"][0]["amount"]["value"] = "501.00"

        plan = pdt_api.build_plan(db, pdt)

        assert plan.counts() == {"transaction": 0, "dividend": 0, "booking": 0}
        assert plan.changed == [
            "deposit EUR 500.00 on 2026-01-02 (Example Broker) differs from the "
            "copy in PDT; fix it there by hand."
        ]

    def test_force_is_sent_on_transactions_only(self, db, seeded):
        pdt = FakePDT()
        pdt_api.apply_plan(db, pdt, pdt_api.build_plan(db, pdt), force=True)

        by_path = dict(pdt.posts)
        assert by_path["/transactions/batch"]["items"][0]["force"] is True
        assert "force" not in by_path["/bookings/batch"]["items"][0]
        assert "force" not in by_path["/dividends/batch"]["items"][0]

    def test_fees_returned_as_income_are_flagged(self, db, seeded):
        class PositiveCosts(FakePDT):
            def post(self, path, body):
                reply = super().post(path, body)
                if path == "/transactions/batch":
                    reply["data"][0]["costs"] = {"value": "1.00", "currency": "USD"}
                return reply

        pdt = PositiveCosts()
        plan = pdt_api.build_plan(db, pdt)
        plan.notes = []

        pdt_api.apply_plan(db, pdt, plan)

        assert plan.notes == [
            "PDT stored the fees of the new transactions with the opposite sign "
            "of the ones it already had. Check one of them in PDT before "
            "pushing more."
        ]

    def test_refused_batch_names_the_pfm_row(self, db, seeded):
        pdt = FakePDT()
        pdt.fail_post = PDTApiError(
            "Validation failed",
            status=422,
            code="VALIDATION_FAILED",
            details={"errors": {"items.1.amount": ["The amount is invalid."]}},
        )
        plan = pdt_api.build_plan(db, pdt)

        with pytest.raises(PDTApiError) as exc:
            pdt_api.apply_plan(db, pdt, plan)

        assert exc.value.lines() == [
            "withdrawal EUR 40.00 on 2026-03-01 (Example Broker) [amount]: "
            "The amount is invalid."
        ]


class _Resp:
    def __init__(self, status_code, body=None, headers=None):
        self.status_code = status_code
        self._body = body
        self.headers = headers or {}
        self.content = b"x" if body is not None else b""

    def json(self):
        if self._body is None:
            raise ValueError("no json")
        return self._body


class _Session:
    def __init__(self, replies):
        self.replies = list(replies)
        self.calls = []

    def request(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs))
        return self.replies.pop(0)


class TestClient:
    def test_list_all_follows_pages_with_the_bearer_token(self):
        session = _Session(
            [
                _Resp(200, {"data": [{"id": 1}], "meta": {"lastPage": 2}}),
                _Resp(200, {"data": [{"id": 2}], "meta": {"lastPage": 2}}),
            ]
        )
        client = PDTApiClient("pdt_test", session=session)

        assert client.list_all("/brokers") == [{"id": 1}, {"id": 2}]
        method, url, kwargs = session.calls[1]
        assert (method, url) == ("GET", pdt_api.API_BASE + "/brokers")
        assert kwargs["params"] == {"page": 2, "perPage": 100}
        assert kwargs["headers"]["Authorization"] == "Bearer pdt_test"

    def test_error_envelope_becomes_an_exception(self):
        body = {
            "error": {
                "code": "BUSINESS_RULE_VIOLATION",
                "message": "A business rule was violated.",
                "details": {"warnings": ["Unusual exchange"], "forceAvailable": True},
            }
        }
        client = PDTApiClient("t", session=_Session([_Resp(422, body)]))

        with pytest.raises(PDTApiError) as exc:
            client.post("/transactions/batch", {"items": []})

        assert str(exc.value) == "A business rule was violated."
        assert exc.value.code == "BUSINESS_RULE_VIOLATION"
        assert exc.value.force_available is True
        assert exc.value.lines() == ["Unusual exchange"]

    def test_rate_limit_is_retried_once_after_the_stated_wait(self):
        waits = []
        session = _Session(
            [_Resp(429, {}, {"Retry-After": "3"}), _Resp(200, {"data": []})]
        )
        client = PDTApiClient("t", session=session, sleep=waits.append)

        assert client.get("/me") == {"data": []}
        assert waits == [3.0]

    def test_no_token_means_no_client(self, monkeypatch):
        monkeypatch.delenv("PDT_API_TOKEN", raising=False)
        assert pdt_api.client_from_env() is None


class TestEndpoints:
    @pytest.mark.asyncio
    async def test_without_a_token_both_calls_are_400(
        self, async_test_client: AsyncClient, auth_headers, monkeypatch
    ):
        monkeypatch.delenv("PDT_API_TOKEN", raising=False)
        for path in ("pdt-api-preview", "pdt-api-push"):
            resp = await async_test_client.post(
                f"/api/v1/sync/{path}", headers=auth_headers
            )
            assert resp.status_code == status.HTTP_400_BAD_REQUEST
            assert "PDT_API_TOKEN is not set" in resp.json()["detail"]

    @pytest.mark.asyncio
    async def test_preview_reads_and_push_reports_what_it_created(
        self, async_test_client: AsyncClient, auth_headers, monkeypatch
    ):
        pdt = FakePDT()
        monkeypatch.setattr(pdt_api, "client_from_env", lambda: pdt)

        resp = await async_test_client.post(
            "/api/v1/sync/pdt-api-preview", headers=auth_headers
        )
        assert resp.status_code == status.HTTP_200_OK
        assert resp.json()["pushed"] is False
        assert pdt.posts == []

        resp = await async_test_client.post(
            "/api/v1/sync/pdt-api-push", headers=auth_headers
        )
        assert resp.status_code == status.HTTP_200_OK
        body = resp.json()
        assert body["pushed"] is True
        assert body["created"] == body["to_create"]

    @pytest.mark.asyncio
    async def test_pdt_failure_is_a_502_with_its_lines(
        self, async_test_client: AsyncClient, auth_headers, monkeypatch
    ):
        class Down(FakePDT):
            def list_all(self, path, **params):
                raise PDTApiError(
                    "API access paused", status=403, code="API_ACCESS_PAUSED"
                )

        monkeypatch.setattr(pdt_api, "client_from_env", lambda: Down())

        resp = await async_test_client.post(
            "/api/v1/sync/pdt-api-preview", headers=auth_headers
        )

        assert resp.status_code == status.HTTP_502_BAD_GATEWAY
        assert resp.json()["detail"] == {
            "message": "PDT API: API access paused",
            "code": "API_ACCESS_PAUSED",
            "errors": [],
            "force_available": False,
        }

    @pytest.mark.asyncio
    async def test_config_says_whether_the_token_is_set(
        self, async_test_client: AsyncClient, auth_headers, monkeypatch
    ):
        monkeypatch.setenv("PDT_API_TOKEN", "pdt_test")
        resp = await async_test_client.get(
            "/api/v1/sync/pdt-config", headers=auth_headers
        )
        assert resp.json()["api_token_configured"] is True
