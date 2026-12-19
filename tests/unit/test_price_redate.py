"""Re-dating fund prices to the days they belong to. Invented data only."""

from datetime import date, datetime, timedelta

from portf_manager.services import price_redate
from portf_manager.services.price_redate import apply_redate, plan_redate

ASSET = {"id": 7, "symbol": "LU0000000001"}


def _row(day, price, source="yfinance"):
    return {"price_date": day, "price": price, "source": source}


def test_rows_two_days_late_move_to_their_own_day():
    # Stored under the fetch day: each value is the close of two days before.
    stored = [
        _row("2026-03-04", 100.0),
        _row("2026-03-05", 101.0),
        _row("2026-03-06", 102.0),
        # weekend copies of the last value
        _row("2026-03-07", 102.0),
        _row("2026-03-08", 102.0),
    ]
    closes = {
        "2026-03-02": 100.0,
        "2026-03-03": 101.0,
        "2026-03-04": 102.0,
        "2026-03-05": 103.0,
        "2026-03-06": 104.0,
    }
    plan = plan_redate(ASSET, stored, closes)
    assert plan.remove == [
        "2026-03-04",
        "2026-03-05",
        "2026-03-06",
        "2026-03-07",
        "2026-03-08",
    ]
    # From the first stored daily row on, never earlier, never past Yahoo's last.
    assert plan.add == [
        ("2026-03-04", 102.0),
        ("2026-03-05", 103.0),
        ("2026-03-06", 104.0),
    ]
    assert plan.unchanged == 0 and plan.changes


def test_rows_already_right_are_left():
    stored = [_row("2026-03-04", 102.0), _row("2026-03-05", 103.0)]
    plan = plan_redate(ASSET, stored, {"2026-03-04": 102.0, "2026-03-05": 103.0})
    assert not plan.changes and plan.unchanged == 2


def test_manual_and_backfilled_days_are_never_replaced():
    stored = [
        _row("2026-03-04", 100.0),
        _row("2026-03-05", 555.0, source="manual"),
        _row("2026-03-06", 104.0, source="yfinance-backfill"),
    ]
    closes = {"2026-03-04": 102.0, "2026-03-05": 103.0, "2026-03-06": 104.0}
    plan = plan_redate(ASSET, stored, closes)
    assert plan.remove == ["2026-03-04"]
    assert plan.add == [("2026-03-04", 102.0)]


def test_no_history_from_the_source_changes_nothing():
    plan = plan_redate(ASSET, [_row("2026-03-04", 100.0)], {})
    assert not plan.changes and "no dated history" in plan.skipped
    assert "left alone" in plan.line()


def test_bad_closes_are_ignored():
    stored = [_row("2026-03-04", 100.0)]
    plan = plan_redate(ASSET, stored, {"2026-03-04": float("nan"), "2026-03-03": 0})
    assert not plan.changes and plan.skipped


def test_asset_without_daily_rows_is_skipped():
    plan = plan_redate(ASSET, [_row("2026-03-04", 1.0, "manual")], {"2026-03-04": 2.0})
    assert not plan.changes and "no daily-update" in plan.skipped


def test_apply_rewrites_only_the_daily_rows(test_database):
    db = test_database
    aid = db.create_asset("LU0000000001", "Example Fund", "mutual_fund", "EUR")
    stamp = datetime(2026, 3, 9, 19, 0)
    for day, price in [("2026-03-04", 100.0), ("2026-03-05", 101.0)]:
        db.insert_price_record("LU0000000001", price, stamp, price_date=day)
    db.insert_price_record(
        "LU0000000001", 555.0, stamp, source="manual", price_date="2026-03-06"
    )
    closes = {
        "2026-03-02": 100.0,
        "2026-03-03": 101.0,
        "2026-03-04": 102.0,
        "2026-03-05": 103.0,
        "2026-03-06": 104.0,
    }
    asset = db.get_asset(aid)
    plan = plan_redate(asset, db.get_price_history(aid), closes)
    assert apply_redate(db, plan) == (2, 2)

    after = {
        str(r["price_date"])[:10]: (r["price"], r["source"])
        for r in db.get_price_history(aid)
    }
    assert after == {
        "2026-03-04": (102.0, "yfinance"),
        "2026-03-05": (103.0, "yfinance"),
        "2026-03-06": (555.0, "manual"),
    }
    # Stored snapshots from the first changed day on are recomputed.
    assert db.get_history_dirty()["from"] == "2026-03-04"
    # A second pass finds nothing left to do.
    again = plan_redate(asset, db.get_price_history(aid), closes)
    assert not again.changes and apply_redate(db, again) == (0, 0)


def test_fund_gets_extra_days_before_its_price_counts_as_stale(test_database):
    from portf_server.routers.analytics import (
        FUND_NAV_LAG_DAYS,
        compute_data_freshness,
    )

    db = test_database
    today = date.today()
    stamp = datetime.now()

    def held(symbol, kind, age_days):
        aid = db.create_asset(symbol, f"Example {symbol}", kind, currency="EUR")
        db.create_transaction(aid, "buy", 1, 10, 10, "2025-03-01", currency="EUR")
        day = (today - timedelta(days=age_days)).isoformat()
        db.insert_price_record(symbol, 10.0, stamp, price_date=day)

    held("EXST", "stock", 6)
    held("LU0000000001", "mutual_fund", 6)
    held("LU0000000002", "mutual_fund", 4 + FUND_NAV_LAG_DAYS + 1)

    stale = {s["symbol"] for s in compute_data_freshness(db)["stale"]}
    assert stale == {"EXST", "LU0000000002"}
    assert price_redate.FUND_TYPE == "mutual_fund"
