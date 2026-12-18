"""Fund constituents: stored lists, issuer weights, the looked-through limit.

Invented funds and companies only.
"""

from datetime import date

import pytest

from portf_manager.database import DATABASE_VERSION, Database
from portf_manager.services import caps, fund_constituents as fc
from portf_manager.services.allocator import rank_stock_candidates

TODAY = date(2026, 6, 15)
STOCK = "US0000000001"
OTHER = "US0000000002"
FUND = "IE0000000001"
FUND_2 = "LU0000000001"


def _fx(_currency: str) -> float:
    return 1.0


@pytest.fixture(autouse=True)
def sector_lookup(monkeypatch):
    """Sector of a direct holding without touching yfinance."""
    monkeypatch.setattr(
        "portf_manager.services.exposure._resolve_sector_country",
        lambda db, asset, *a: ("Unknown", "Unknown"),
    )


@pytest.fixture
def db(tmp_path) -> Database:
    return Database(str(tmp_path / "fc.db"))


def _hold(db, symbol, name, asset_type, units, price) -> int:
    pid = db.get_or_create_portfolio("Example Broker", base_currency="EUR")
    aid = db.create_asset(symbol, name, asset_type, currency="EUR")
    db.create_transaction(
        aid,
        "buy",
        units,
        price,
        units * price,
        "2026-01-05",
        currency="EUR",
        portfolio_id=pid,
    )
    db.create_price(aid, price, "2026-06-14", source="yfinance")
    return aid


def _rows(n=25, top=None):
    """A fund list of *n* shares: the named ones first, small fillers after."""
    rows = [
        {"isin": isin, "name": name, "kind": fc.STOCK_KIND, "weight_pct": w}
        for isin, name, w in (top or [])
    ]
    for i in range(n - len(rows)):
        rows.append(
            {
                "isin": f"XX{i:010d}",
                "name": f"Filler {i}",
                "kind": fc.STOCK_KIND,
                "weight_pct": 0.5,
            }
        )
    return rows


@pytest.fixture
def portfolio(db):
    """EUR 10,000: 400 in a stock, 6,000 and 3,600 in two funds."""
    stock = _hold(db, STOCK, "Example Corp", "stock", 4, 100.0)
    fund = _hold(db, FUND, "World Fund", "etf", 60, 100.0)
    fund_2 = _hold(db, FUND_2, "Tech Fund", "mutual_fund", 36, 100.0)
    return {"stock": stock, "fund": fund, "fund_2": fund_2}


class TestSchema:
    def test_fresh_database_has_the_table(self, db):
        assert DATABASE_VERSION == 50
        assert db.list_fund_constituents() == []

    def test_migration_from_v49_adds_it(self, tmp_path):
        path = str(tmp_path / "old.db")
        old = Database(path)
        with old.get_connection() as conn:
            conn.execute("DROP TABLE fund_constituents")
            conn.execute("DELETE FROM database_version")
            conn.execute("INSERT INTO database_version (version) VALUES (49)")
            conn.commit()

        db = Database(path)

        assert db.list_fund_constituents() == []
        with db.get_connection() as conn:
            version = conn.execute(
                "SELECT MAX(version) FROM database_version"
            ).fetchone()[0]
        assert version == 50

    def test_replace_swaps_one_funds_list(self, db, portfolio):
        db.replace_fund_constituents(portfolio["fund"], _rows(3), "2026-06-01")
        db.replace_fund_constituents(portfolio["fund_2"], _rows(2), "2026-06-01")

        stored = db.replace_fund_constituents(
            portfolio["fund"],
            [
                {"isin": STOCK, "name": "Example Corp", "weight_pct": 5.0},
                {"name": "", "weight_pct": 1.0},
                {"name": "No Weight", "weight_pct": 0},
            ],
            "2026-06-15",
        )

        assert stored == 1
        mine = db.list_fund_constituents(portfolio["fund"])
        assert [(r["isin"], r["weight_pct"], r["as_of"]) for r in mine] == [
            (STOCK, 5.0, "2026-06-15")
        ]
        assert len(db.list_fund_constituents(portfolio["fund_2"])) == 2


class TestIssuerExposure:
    def test_direct_and_fund_holdings_of_one_company_add_up(self, db, portfolio):
        db.replace_fund_constituents(
            portfolio["fund"],
            _rows(top=[(STOCK, "Example Corp Inc", 5.0), (OTHER, "Other Corp", 2.0)]),
            "2026-06-10",
        )
        db.replace_fund_constituents(
            portfolio["fund_2"],
            _rows(top=[(STOCK, "Example Corp Inc", 10.0)]),
            "2026-06-10",
        )

        out = fc.issuer_exposure(db, fx=_fx, today=TODAY, min_pct=1.0)

        assert out["total_value_eur"] == 10000.0
        top = out["issuers"][0]
        # 400 direct, 5% of 6,000 and 10% of 3,600 through the funds
        assert top["isin"] == STOCK
        assert top["name"] == "Example Corp"
        assert (top["direct_eur"], top["via_funds_eur"]) == (400.0, 660.0)
        assert (top["direct_pct"], top["total_pct"]) == (4.0, 10.6)
        assert [(s["symbol"], s["value_eur"]) for s in top["sources"]] == [
            (FUND_2, 360.0),
            (FUND, 300.0),
        ]
        other = next(i for i in out["issuers"] if i["isin"] == OTHER)
        assert (other["direct_eur"], other["total_pct"]) == (0.0, 1.2)
        # the fillers are under min_pct
        assert all(i["total_pct"] >= 1.0 for i in out["issuers"])
        assert out["funds_without"] == []
        world = next(f for f in out["funds"] if f["symbol"] == FUND)
        assert world["covered_pct"] == 18.5
        assert world["stale"] is False

    def test_the_uncovered_part_of_a_fund_is_not_spread(self, db, portfolio):
        db.replace_fund_constituents(
            portfolio["fund"], _rows(top=[(STOCK, "Example Corp", 5.0)]), "2026-06-10"
        )

        out = fc.issuer_exposure(db, fx=_fx, today=TODAY)

        named = sum(i["total_eur"] for i in out["issuers"])
        # 400 direct + 17% of 6,000; the other fund has no list
        assert named == pytest.approx(400.0 + 0.17 * 6000)
        assert out["covered_pct"] == 14.2
        assert [f["symbol"] for f in out["funds_without"]] == [FUND_2]
        assert out["funds_without"][0]["reason"] == "no holdings stored"

    def test_a_short_scaled_list_is_not_used(self, db, portfolio):
        db.replace_fund_constituents(
            portfolio["fund"],
            _rows(n=10, top=[(STOCK, "Example Corp", 42.0)]),
            "2026-06-10",
        )

        out = fc.issuer_exposure(db, fx=_fx, today=TODAY)

        stock = next(i for i in out["issuers"] if i["isin"] == STOCK)
        assert stock["via_funds_eur"] == 0.0
        short = next(f for f in out["funds_without"] if f["symbol"] == FUND)
        assert short["reason"] == "only 10 holdings known, scaled to 100%"

    def test_only_shares_count(self, db, portfolio):
        rows = _rows(top=[(STOCK, "Example Corp", 5.0)])
        rows.append(
            {"isin": None, "name": "Some Bond", "kind": "PdtBond", "weight_pct": 30.0}
        )
        rows.append(
            {"isin": None, "name": "Cash", "kind": "PdtCash", "weight_pct": 2.0}
        )
        db.replace_fund_constituents(portfolio["fund"], rows, "2026-06-10")

        out = fc.issuer_exposure(db, fx=_fx, today=TODAY)

        assert not any(i["name"] in ("Some Bond", "Cash") for i in out["issuers"])
        world = next(f for f in out["funds"] if f["symbol"] == FUND)
        assert world["covered_pct"] == 17.0

    def test_an_old_list_is_marked_stale(self, db, portfolio):
        db.replace_fund_constituents(portfolio["fund"], _rows(), "2026-03-01")

        out = fc.issuer_exposure(db, fx=_fx, today=TODAY)

        assert out["funds"][0]["stale"] is True

    def test_nothing_stored_means_no_lookthrough(self, db, portfolio):
        assert fc.lookthrough_by_symbol(db) == {
            "total_value_eur": 0.0,
            "via_funds_eur": {},
        }


class _FakePDT:
    """PDT with one fund the portfolio holds and one it does not know."""

    def __init__(self, fail=None):
        self.calls = []
        self.fail = fail

    def get(self, path, **params):
        self.calls.append((path, params))
        if path == "/portfolio/holdings":
            return {
                "data": [
                    {"symbolId": 7, "symbolQuoteId": 70, "isin": FUND},
                    {"symbolId": 8, "symbolQuoteId": 80, "isin": "IE0000000009"},
                ]
            }
        sid = params.get("filterBySourceSymbolIds[]")
        if sid is None:
            return {
                "data": {
                    "items": [],
                    "sourceSymbols": [
                        {"id": "7", "name": "World Fund"},
                        {"id": "8", "name": "Stranger Fund"},
                    ],
                }
            }
        if self.fail:
            raise self.fail
        return {
            "data": {
                "totalCount": 1500,
                "items": [
                    {
                        "isin": STOCK,
                        "name": "Example Corp",
                        "type": "PdtCommonStock",
                        "weight": 5.5,
                    },
                    {"isin": None, "name": "Cash", "type": "PdtCash", "weight": 1.0},
                ],
            }
        }


class TestRefresh:
    def test_stores_each_held_funds_list(self, db, portfolio):
        pdt = _FakePDT()

        out = fc.refresh_from_pdt(db, pdt, today=TODAY)

        assert out["skipped"] is False
        assert [
            (r["symbol"], r["rows"], r["holdings_in_fund"]) for r in out["refreshed"]
        ] == [(FUND, 2, 1500)]
        assert out["unmatched"] == ["Stranger Fund"]
        stored = db.list_fund_constituents(portfolio["fund"])
        assert [
            (r["isin"], r["kind"], r["weight_pct"], r["as_of"]) for r in stored
        ] == [
            (STOCK, "PdtCommonStock", 5.5, "2026-06-15"),
            (None, "PdtCash", 1.0, "2026-06-15"),
        ]
        assert pdt.calls[-1] == (
            "/x-ray",
            {"filterBySourceSymbolIds[]": "7", "useSourceWeights": 1, "limit": 100},
        )

    def test_fresh_lists_are_left_alone(self, db, portfolio):
        db.replace_fund_constituents(portfolio["fund"], _rows(), "2026-06-12")
        pdt = _FakePDT()

        out = fc.refresh_from_pdt(db, pdt, today=TODAY, max_age_days=7)

        assert out["skipped"] is True
        assert pdt.calls == []

    def test_old_lists_are_refreshed(self, db, portfolio):
        db.replace_fund_constituents(portfolio["fund"], _rows(), "2026-06-01")

        out = fc.refresh_from_pdt(db, _FakePDT(), today=TODAY, max_age_days=7)

        assert out["skipped"] is False
        assert len(db.list_fund_constituents(portfolio["fund"])) == 2

    def test_a_failed_fund_keeps_its_list(self, db, portfolio):
        db.replace_fund_constituents(portfolio["fund"], _rows(), "2026-06-01")

        out = fc.refresh_from_pdt(db, _FakePDT(fail=RuntimeError("boom")), today=TODAY)

        assert out["refreshed"] == []
        assert "World Fund (request failed)" in out["unmatched"]
        assert len(db.list_fund_constituents(portfolio["fund"])) == 25


class TestCaps:
    def _lists(self, db, portfolio, weight):
        db.replace_fund_constituents(
            portfolio["fund"],
            _rows(top=[(STOCK, "Example Corp", weight)]),
            "2026-06-10",
        )

    def test_status_shows_the_looked_through_weight(self, db, portfolio):
        self._lists(db, portfolio, 5.0)

        out = caps.cap_status(db, fx=_fx, today=TODAY)

        row = next(r for r in out["caps"] if r["key"] == STOCK)
        # 4% direct, 3 points through the fund: on the 7% line
        assert (row["current_pct"], row["via_funds_pct"]) == (4.0, 3.0)
        assert row["lookthrough_pct"] == 7.0
        assert row["buy_blocked"] is True
        # the status itself stays on the direct weight
        assert row["status"] == "near"
        assert out["lookthrough_max_pct"] == 7.0
        assert out["buy_blocked"] == 1

    def test_under_the_line_is_not_blocked(self, db, portfolio):
        self._lists(db, portfolio, 2.0)

        row = next(
            r
            for r in caps.cap_status(db, fx=_fx, today=TODAY)["caps"]
            if r["key"] == STOCK
        )

        assert row["lookthrough_pct"] == 5.2
        assert row["buy_blocked"] is False

    def test_an_own_higher_cap_wins(self, db, portfolio):
        self._lists(db, portfolio, 5.0)
        db.create_position_cap("symbol", STOCK, 10.0)

        row = next(
            r
            for r in caps.cap_status(db, fx=_fx, today=TODAY)["caps"]
            if r["key"] == STOCK
        )

        assert row["lookthrough_pct"] == 7.0
        assert row["buy_blocked"] is False

    def test_without_lists_rows_are_unchanged(self, db, portfolio):
        out = caps.cap_status(db, fx=_fx, today=TODAY)

        row = next(r for r in out["caps"] if r["key"] == STOCK)
        assert "lookthrough_pct" not in row
        assert out["buy_blocked"] == 0


class TestAllocator:
    def _cand(self, **over):
        cand = {
            "symbol": STOCK,
            "asset_id": 1,
            "value_eur": 400.0,
            "weight_pct": 4.0,
            "recommendation": "BUY",
            "conviction": 4,
        }
        cand.update(over)
        return cand

    def test_a_stock_over_the_line_through_funds_is_excluded(self):
        cand = self._cand(via_funds_eur=320.0)

        ranked, _needs, excluded = rank_stock_candidates(
            [cand], 10000.0, 5.0, max_lookthrough_pct=7.0
        )

        assert ranked == []
        assert excluded == [
            (cand, "would exceed the 7 % limit counting what your funds hold of it")
        ]

    def test_under_the_line_it_is_ranked(self):
        cand = self._cand(via_funds_eur=200.0)

        ranked, _needs, excluded = rank_stock_candidates(
            [cand], 10000.0, 5.0, max_lookthrough_pct=7.0
        )

        assert [c["symbol"] for c, _ in ranked] == [STOCK]
        assert excluded == []

    def test_an_own_higher_cap_wins(self):
        cand = self._cand(via_funds_eur=320.0, symbol_cap_pct=10.0)

        ranked, _needs, excluded = rank_stock_candidates(
            [cand], 10000.0, 5.0, max_lookthrough_pct=7.0
        )

        assert len(ranked) == 1 and excluded == []

    def test_without_fund_holdings_the_line_never_applies(self):
        ranked, _needs, excluded = rank_stock_candidates(
            [self._cand()], 10000.0, 5.0, max_lookthrough_pct=3.0
        )

        assert len(ranked) == 1 and excluded == []


class TestEndpoints:
    @pytest.mark.asyncio
    async def test_refresh_needs_the_token(
        self, async_test_client, auth_headers, monkeypatch
    ):
        monkeypatch.delenv("PDT_API_TOKEN", raising=False)

        resp = await async_test_client.post(
            "/api/v1/analytics/fund-constituents/refresh", headers=auth_headers
        )

        assert resp.status_code == 400

    @pytest.mark.asyncio
    async def test_refresh_then_exposure(
        self, async_test_client, auth_headers, monkeypatch
    ):
        from portf_manager.services import pdt_api

        monkeypatch.setattr(pdt_api, "client_from_env", lambda: _FakePDT())

        resp = await async_test_client.post(
            "/api/v1/analytics/fund-constituents/refresh", headers=auth_headers
        )
        assert resp.status_code == 200
        # the test database holds none of PDT's funds
        assert resp.json()["refreshed"] == []
        assert resp.json()["unmatched"] == ["World Fund", "Stranger Fund"]

        resp = await async_test_client.get(
            "/api/v1/analytics/issuer-exposure?min_pct=1", headers=auth_headers
        )
        assert resp.status_code == 200
        assert set(resp.json()) == {
            "as_of",
            "total_value_eur",
            "covered_pct",
            "issuers",
            "funds",
            "funds_without",
        }
