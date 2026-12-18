"""The snapshot backfill keeps the Yahoo closes it downloads in ``prices``.

Invented assets and amounts only.
"""

from datetime import date, timedelta

import pandas as pd
import pytest

from portf_manager.database import BACKFILL_PRICE_SOURCE, Database
from portf_manager.services.attribution import compute_attribution


@pytest.fixture
def db(tmp_path) -> Database:
    return Database(str(tmp_path / "backfill.db"))


def _days_ago(n: int) -> str:
    return (date.today() - timedelta(days=n)).isoformat()


class _RisingYahoo:
    """Stands in for ``yf.Ticker``: the close rises by 1.0 a day from 100.0,
    with one missing (NaN) close on the second day."""

    def __init__(self, symbol: str):
        self.fast_info = type("FI", (), {"currency": "EUR"})()

    def history(self, start, end):
        days = pd.date_range(start, end - timedelta(days=1), freq="D")
        closes = [100.0 + i for i in range(len(days))]
        if len(closes) > 1:
            closes[1] = float("nan")
        return pd.DataFrame({"Close": closes}, index=days)


@pytest.fixture
def yahoo(monkeypatch):
    from portf_server.routers import analytics

    monkeypatch.setattr(analytics.yf, "Ticker", _RisingYahoo)
    monkeypatch.setattr(analytics, "_fx_on", lambda _db, c, d: 1.0)
    return _RisingYahoo


def _stock_bought(db: Database, days_ago: int) -> int:
    aid = db.create_asset("EXST", "Example Corp", "stock", currency="EUR")
    pid = db.get_or_create_portfolio("Example Broker", base_currency="EUR")
    db.create_transaction(
        aid,
        "buy",
        1,
        50,
        50,
        _days_ago(days_ago),
        currency="EUR",
        portfolio_id=pid,
    )
    return aid


class TestAddMissingPrices:
    def test_adds_new_days_and_keeps_stored_ones(self, db):
        aid = db.create_asset("EXST", "Example Corp", "stock", currency="EUR")
        db.create_price(aid, 77.0, "2025-01-02", source="yfinance")

        added = db.add_missing_prices(
            aid, [("2025-01-01", 10.0), ("2025-01-02", 11.0), ("2025-01-03", 12.0)]
        )

        assert added == 2
        rows = {r["price_date"]: r for r in db.get_price_history(aid)}
        assert rows["2025-01-02"]["price"] == 77.0
        assert rows["2025-01-02"]["source"] == "yfinance"
        assert rows["2025-01-01"]["price"] == 10.0
        assert rows["2025-01-01"]["source"] == BACKFILL_PRICE_SOURCE

    def test_a_second_run_adds_nothing(self, db):
        aid = db.create_asset("EXST", "Example Corp", "stock", currency="EUR")
        rows = [("2025-01-01", 10.0)]
        assert db.add_missing_prices(aid, rows) == 1
        assert db.add_missing_prices(aid, rows) == 0

    def test_skips_prices_that_are_not_positive_numbers(self, db):
        aid = db.create_asset("EXST", "Example Corp", "stock", currency="EUR")
        added = db.add_missing_prices(
            aid,
            [("2025-01-01", float("nan")), ("2025-01-02", 0.0), ("2025-01-03", -1.0)],
        )
        assert added == 0
        assert db.get_price_history(aid) == []


class TestBackfillKeepsPrices:
    def test_yahoo_closes_before_today_are_stored(self, db, yahoo):
        from portf_server.routers import analytics

        aid = _stock_bought(db, 4)
        analytics._run_backfill(db, force=True)

        rows = {r["price_date"]: r for r in db.get_price_history(aid)}
        assert rows[_days_ago(4)]["price"] == 100.0
        assert rows[_days_ago(2)]["price"] == 102.0
        assert rows[_days_ago(1)]["source"] == BACKFILL_PRICE_SOURCE
        # The NaN close is no price.
        assert _days_ago(3) not in rows
        # Today's row belongs to the price update, never to the backfill.
        assert date.today().isoformat() not in rows

    def test_a_stored_price_is_not_replaced(self, db, yahoo):
        from portf_server.routers import analytics

        aid = _stock_bought(db, 4)
        db.create_price(aid, 55.0, _days_ago(2), source="manual")
        analytics._run_backfill(db, force=True)

        rows = {r["price_date"]: r for r in db.get_price_history(aid)}
        assert rows[_days_ago(2)]["price"] == 55.0
        assert rows[_days_ago(2)]["source"] == "manual"

    def test_a_bond_gets_no_rows(self, db, yahoo):
        from portf_server.routers import analytics

        bond = db.create_asset("EXBOND1", "Example Bond", "bond", currency="EUR")
        db.create_transaction(bond, "buy", 10, 10, 100, _days_ago(3), currency="EUR")
        analytics._run_backfill(db, force=True)

        assert db.get_price_history(bond) == []

    def test_attribution_is_priced_at_an_early_boundary(self, db, yahoo):
        """The case that failed: only today's price stored, a period that
        starts earlier, so the start was valued at cost."""
        from portf_server.routers import analytics

        aid = _stock_bought(db, 4)
        db.create_price(aid, 104.0, date.today().isoformat(), source="yfinance")

        def run() -> dict:
            return compute_attribution(
                db,
                date.today() - timedelta(days=2),
                date.today(),
                lambda c: 1.0,
                lambda c, d: 1.0,
            )

        before = run()
        assert before["unpriced"] == ["EXST"]
        # At cost: the whole gain since the buy lands in the period.
        assert before["totals"]["gain_eur"] == 54.0

        analytics._run_backfill(db, force=True)

        after = run()
        assert after["unpriced"] == []
        # 104 today minus the stored close of 102 two days ago.
        assert after["totals"]["gain_eur"] == 2.0

    def test_history_starts_a_month_before_the_first_trade(self, db, yahoo):
        """A second asset bought later gets no closes from long before it."""
        from portf_server.routers import analytics

        _stock_bought(db, 60)
        late = db.create_asset("EXLATE", "Example Late Corp", "stock", currency="EUR")
        db.create_transaction(late, "buy", 1, 50, 50, _days_ago(5), currency="EUR")
        analytics._run_backfill(db, force=True)

        days = sorted(r["price_date"] for r in db.get_price_history(late))
        lead = analytics.PRICE_HISTORY_LEAD_DAYS
        assert days[0] == _days_ago(5 + lead)
        assert days[-1] == _days_ago(1)
