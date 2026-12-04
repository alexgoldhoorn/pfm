"""Assets held abroad (Modelo 720 / 721). Invented brokers, assets and amounts."""

from datetime import date

import pytest

from portf_manager.database import Database
from portf_manager.services.foreign_assets import (
    NOTE,
    check_foreign_assets,
    compute_foreign_assets,
)

TODAY = date(2026, 12, 4)


def _fx(currency, _day):
    return {"USD": 0.5}.get(currency, 1.0)


@pytest.fixture
def db(tmp_path):
    return Database(str(tmp_path / "fa.db"))


def run(db, year=2025, today=TODAY):
    return compute_foreign_assets(db, year, today=today, fx_on=_fx)


def block(data, key):
    return next(b for b in data["blocks"] if b["key"] == key)


def hold(
    db,
    pid,
    qty,
    symbol="US0000000001",
    asset_type="stock",
    price=600.0,
    on="2025-12-30",
    fund=True,
):
    """Buy *qty* on 2025-03-01 (USD) and store one price; returns the asset id.

    The buy is paid from a deposit of the same amount unless ``fund`` is off.
    """
    if fund:
        db.create_booking("2025-03-01", "Deposit", qty * 10.0, "USD", portfolio_id=pid)
    asset = db.get_asset_by_symbol(symbol)
    aid = (
        asset["id"]
        if asset
        else db.create_asset(symbol, "Example Corp", asset_type, currency="USD")
    )
    if price is not None and not asset:
        db.create_price(aid, price, on)
    db.create_transaction(
        aid,
        "buy",
        qty,
        10.0,
        qty * 10.0,
        "2025-03-01",
        portfolio_id=pid,
        currency="USD",
    )
    return aid


def broker(db, name="Example Broker DE", country="DE"):
    return db.create_portfolio(name, "EUR", custody_country=country)


def bank(db, name="Example Bank NL", country="NL"):
    return db.create_portfolio(
        name, "EUR", account_type="bank", custody_country=country
    )


def balance(db, pid, day, amount):
    db.create_spending_transaction(pid, day, "Example row", 1.0, balance=amount)


def test_securities_under_the_threshold_need_no_filing(db):
    hold(db, broker(db), 100)
    b = block(run(db), "securities")
    assert b["value_eur"] == 30000.0
    assert b["verdict"] == "no_need"
    assert b["form"] == "720"
    assert b["threshold_eur"] == 50000.0
    row = b["rows"][0]
    assert row["custodian"] == "Example Broker DE"
    assert row["country"] == "DE"
    assert row["kind"] == "position"
    assert row["isin"] == "US0000000001"
    assert row["quantity"] == 100
    assert row["value_eur"] == 30000.0
    assert row["stale_price"] is False


def test_securities_over_the_threshold_must_be_filed(db):
    hold(db, broker(db), 200)
    b = block(run(db), "securities")
    assert b["value_eur"] == 60000.0
    assert b["verdict"] == "file"


def test_a_spanish_account_contributes_nothing(db):
    hold(db, broker(db, "Example Banco", "ES"), 200)
    data = run(db)
    assert block(data, "securities")["rows"] == []
    assert block(data, "securities")["value_eur"] == 0.0
    assert data["unclassified"] == []


def test_the_threshold_sums_every_foreign_custodian(db):
    hold(db, broker(db), 100)
    hold(db, broker(db, "Example Broker IE", "IE"), 100)
    b = block(run(db), "securities")
    assert b["value_eur"] == 60000.0
    assert b["verdict"] == "file"
    assert len(b["rows"]) == 2


def test_crypto_goes_to_its_own_block_and_form(db):
    hold(db, broker(db, "Example Exchange", "IE"), 200, "EXC-COIN", "crypto")
    data = run(db)
    b = block(data, "crypto")
    assert b["form"] == "721"
    assert b["value_eur"] == 60000.0
    assert b["verdict"] == "file"
    assert b["rows"][0]["isin"] is None
    assert block(data, "securities")["rows"] == []


def test_a_bank_account_files_on_its_q4_average(db):
    pid = bank(db)
    balance(db, pid, "2025-09-30", 40000.0)
    balance(db, pid, "2025-11-16", 70000.0)
    balance(db, pid, "2025-12-20", 45000.0)
    b = block(run(db), "accounts")
    assert b["value_eur"] == 45000.0
    assert b["q4_average_eur"] == round((46 * 40000 + 34 * 70000 + 12 * 45000) / 92, 2)
    assert b["verdict"] == "file"
    assert "average" in b["reason"]
    assert b["rows"][0]["kind"] == "bank_account"


def test_an_overdrawn_foreign_account_nets_against_the_others(db):
    balance(db, bank(db), "2025-12-01", 55000.0)
    balance(db, bank(db, "Example Bank BE", "BE"), "2025-12-01", -10000.0)
    b = block(run(db), "accounts")
    assert b["value_eur"] == 45000.0
    assert b["q4_average_eur"] == 45000.0
    assert b["verdict"] == "no_need"


def test_broker_cash_is_an_account_row(db):
    pid = broker(db)
    db.create_booking("2025-02-01", "Deposit", 1000.0, "EUR", portfolio_id=pid)
    b = block(run(db), "accounts")
    assert [(r["kind"], r["value_eur"], r["q4_average_eur"]) for r in b["rows"]] == [
        ("broker_cash", 1000.0, 1000.0)
    ]


def test_within_20000_of_the_last_declaration_needs_no_refiling(db):
    # 250 units at 600 USD x 0.5 = 75,000
    hold(db, broker(db), 250)
    db.upsert_foreign_declaration(2024, "securities", 60000.0)
    b = block(run(db), "securities")
    assert b["value_eur"] == 75000.0
    assert b["last_declared"] == {"year": 2024, "value_eur": 60000.0}
    assert b["verdict"] == "no_need"


def test_growth_above_20000_over_the_last_declaration_refiles(db):
    hold(db, broker(db), 250)
    db.upsert_foreign_declaration(2024, "securities", 54999.99)
    b = block(run(db), "securities")
    assert b["verdict"] == "refile"


def test_a_declaration_of_the_same_or_a_later_year_is_not_the_last_one(db):
    hold(db, broker(db), 200)
    db.upsert_foreign_declaration(2025, "securities", 60000.0)
    b = block(run(db), "securities")
    assert b["last_declared"] is None
    assert b["verdict"] == "file"


def test_an_unclassified_broker_makes_small_blocks_incomplete(db):
    pid = db.create_portfolio("Degiro", "EUR")
    hold(db, pid, 10)
    data = run(db)
    assert data["unclassified"] == [
        {
            "portfolio_id": pid,
            "name": "Degiro",
            "account_type": "brokerage",
            "suggested_country": "NL",
        }
    ]
    assert [b["verdict"] for b in data["blocks"]] == ["incomplete"] * 3


def test_an_unclassified_bank_only_touches_the_accounts_block(db):
    pid = db.create_portfolio("Example Bank", "EUR", account_type="bank")
    balance(db, pid, "2025-09-30", 10.0)
    data = run(db)
    assert block(data, "accounts")["verdict"] == "incomplete"
    assert block(data, "securities")["verdict"] == "no_need"
    assert block(data, "crypto")["verdict"] == "no_need"


def test_an_empty_unclassified_portfolio_is_ignored(db):
    db.create_portfolio("Example Empty", "EUR")
    data = run(db)
    assert data["unclassified"] == []
    assert block(data, "securities")["verdict"] == "no_need"


def test_a_block_already_over_the_threshold_stays_file(db):
    hold(db, broker(db), 200)
    hold(db, db.create_portfolio("Example Unset", "EUR"), 10)
    assert block(run(db), "securities")["verdict"] == "file"


def test_a_missing_price_makes_the_block_incomplete(db):
    hold(db, broker(db), 100, price=None)
    b = block(run(db), "securities")
    assert b["rows"][0]["value_eur"] is None
    assert b["verdict"] == "incomplete"
    assert b["value_eur"] == 0.0


def test_an_old_price_is_used_but_flagged(db):
    hold(db, broker(db), 100, on="2025-12-01")
    data = run(db)
    row = block(data, "securities")["rows"][0]
    assert row["value_eur"] == 30000.0
    assert row["stale_price"] is True
    assert row["price_date"] == "2025-12-01"
    assert any("Example Corp" in w for w in data["warnings"])


def test_a_price_after_the_valuation_day_is_not_used(db):
    hold(db, broker(db), 100, on="2026-01-02")
    assert block(run(db), "securities")["rows"][0]["value_eur"] is None


def test_a_position_sold_before_year_end_is_not_listed(db):
    pid = broker(db)
    aid = hold(db, pid, 100)
    db.create_transaction(
        aid, "sell", 100, 10.0, 1000.0, "2025-06-01", portfolio_id=pid, currency="USD"
    )
    assert block(run(db), "securities")["rows"] == []


def test_a_buy_after_the_valuation_day_is_not_counted(db):
    pid = broker(db)
    aid = hold(db, pid, 100)
    db.create_transaction(
        aid, "buy", 100, 10.0, 1000.0, "2026-02-01", portfolio_id=pid, currency="USD"
    )
    assert block(run(db), "securities")["rows"][0]["quantity"] == 100


def test_the_current_year_before_october_is_provisional_without_a_q4(db):
    pid = bank(db)
    balance(db, pid, "2025-03-01", 60000.0)
    data = run(db, 2025, today=date(2025, 6, 1))
    assert data["provisional"] is True
    assert data["as_of"] == "2025-06-01"
    b = block(data, "accounts")
    assert b["q4_average_eur"] is None
    assert b["value_eur"] == 60000.0
    assert b["verdict"] == "file"


def test_a_closed_year_is_not_provisional(db):
    data = run(db)
    assert data["provisional"] is False
    assert data["as_of"] == "2025-12-31"
    assert data["deadline"] == {
        "from": "2026-01-01",
        "to": "2026-03-31",
        "days_left": 0,
    }
    assert data["note"] == NOTE


def test_days_left_counts_down_inside_the_window(db):
    data = run(db, 2025, today=date(2026, 3, 21))
    assert data["deadline"]["days_left"] == 10


def test_a_year_before_any_data_is_three_empty_blocks(db):
    hold(db, broker(db), 200)
    data = run(db, 2019)
    assert [b["key"] for b in data["blocks"]] == ["accounts", "securities", "crypto"]
    assert [b["value_eur"] for b in data["blocks"]] == [0.0, 0.0, 0.0]
    assert [b["verdict"] for b in data["blocks"]] == ["no_need"] * 3
    assert [b["rows"] for b in data["blocks"]] == [[], [], []]


def test_a_future_year_is_refused(db):
    with pytest.raises(ValueError, match="future"):
        compute_foreign_assets(db, 2031, today=TODAY, fx_on=_fx)


def test_manual_lines_are_listed_as_not_covered(db):
    db.create_manual_asset("Example Savings", "savings_account", 1200.0)
    db.create_manual_asset("Example Flat", "property", 200000.0)
    db.create_manual_asset("Example Loan", "other", 5.0, is_liability=True)
    assert run(db)["not_covered"] == [
        {"name": "Example Savings", "category": "savings_account", "amount_eur": 1200.0}
    ]


def test_the_action_item_shows_in_the_filing_window(db):
    hold(db, broker(db), 200)
    items = check_foreign_assets(db, today=date(2026, 2, 1), fx_on=_fx)
    assert len(items) == 1
    item = items[0]
    assert item["id"] == "tax:foreign-assets:2025"
    assert item["category"] == "tax"
    assert item["severity"] == "high"
    assert item["link_page"] == "analytics"
    assert "Modelo 720" in item["title"]


def test_the_action_item_is_medium_when_only_incomplete(db):
    hold(db, db.create_portfolio("Example Unset", "EUR"), 10)
    items = check_foreign_assets(db, today=date(2026, 2, 1), fx_on=_fx)
    assert [i["severity"] for i in items] == ["medium"]


def test_no_action_item_outside_the_window_or_with_nothing_due(db):
    hold(db, broker(db), 200)
    assert check_foreign_assets(db, today=date(2026, 4, 1), fx_on=_fx) == []
    assert check_foreign_assets(db, today=date(2025, 12, 31), fx_on=_fx) == []


def test_no_action_item_when_nothing_is_abroad(db):
    hold(db, broker(db, "Example Banco", "ES"), 200)
    assert check_foreign_assets(db, today=date(2026, 2, 1), fx_on=_fx) == []


def test_a_negative_broker_cash_ledger_counts_as_zero_with_a_warning(db):
    # A buy with no deposit behind it: the ledger says -500, which is a gap.
    pid = broker(db)
    hold(db, pid, 100, fund=False)
    balance(db, bank(db), "2025-12-15", 49900.0)
    data = run(db)
    b = block(data, "accounts")
    assert b["value_eur"] == 49900.0
    assert all(r["kind"] != "broker_cash" for r in b["rows"])
    assert any("negative" in w for w in data["warnings"])


def test_a_block_filed_for_the_year_carries_its_declaration(db):
    hold(db, broker(db), 200)
    assert block(run(db), "securities")["declared"] is None
    db.upsert_foreign_declaration(2025, "securities", 60000.0, filed_on="2026-02-01")
    b = block(run(db), "securities")
    assert b["declared"] == {"value_eur": 60000.0, "filed_on": "2026-02-01"}
    assert b["verdict"] == "file"


def test_no_action_item_once_every_due_block_is_filed(db):
    hold(db, broker(db), 200)
    db.upsert_foreign_declaration(2025, "securities", 60000.0)
    assert check_foreign_assets(db, today=date(2026, 2, 1), fx_on=_fx) == []


def test_a_negative_broker_cash_ledger_makes_the_accounts_block_incomplete(db):
    hold(db, broker(db), 100, fund=False)
    data = run(db)
    assert block(data, "accounts")["verdict"] == "incomplete"
    assert "deposit" in block(data, "accounts")["reason"]
    assert block(data, "securities")["verdict"] == "no_need"


def test_an_old_bank_balance_makes_the_accounts_block_incomplete(db):
    balance(db, bank(db), "2025-02-01", 10000.0)
    data = run(db)
    b = block(data, "accounts")
    assert b["value_eur"] == 10000.0
    assert b["verdict"] == "incomplete"
    assert "2025-02-01" in b["reason"]
    row = b["rows"][0]
    assert row["price_date"] == "2025-02-01"
    assert row["stale_price"] is True


def test_a_bank_balance_within_45_days_is_current(db):
    balance(db, bank(db), "2025-11-16", 10000.0)
    b = block(run(db), "accounts")
    assert b["verdict"] == "no_need"
    assert b["rows"][0]["stale_price"] is False


def test_an_old_bank_balance_over_the_threshold_still_files(db):
    balance(db, bank(db), "2025-02-01", 60000.0)
    assert block(run(db), "accounts")["verdict"] == "file"


def test_a_price_older_than_45_days_makes_the_block_incomplete(db):
    hold(db, broker(db), 100, on="2025-11-01")
    b = block(run(db), "securities")
    assert b["value_eur"] == 30000.0
    assert b["verdict"] == "incomplete"
    assert "2025-11-01" in b["reason"]


def test_within_the_last_declaration_reminds_about_sold_or_closed_holdings(db):
    hold(db, broker(db), 100)
    db.upsert_foreign_declaration(2024, "securities", 60000.0)
    b = block(run(db), "securities")
    assert b["verdict"] == "no_need"
    assert "sold or closed" in b["reason"]


def test_the_year_due_now_is_last_year_inside_the_window_only(db):
    assert run(db, 2026, today=date(2026, 2, 1))["due_now_year"] == 2025
    assert run(db, 2025, today=date(2026, 3, 31))["due_now_year"] == 2025
    assert run(db, 2026, today=date(2026, 4, 1))["due_now_year"] is None
    assert run(db)["due_now_year"] is None
