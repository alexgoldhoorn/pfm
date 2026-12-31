"""Months, change breakdown and bank matching of utility bills. Invented data."""

from datetime import date

import pytest

from portf_manager.database import Database
from portf_manager.services import utilities as u


def _bill(**over) -> dict:
    """An invented bill: 200 kWh, base 50, tax 20%."""
    bill = {
        "id": 1,
        "kind": "electricity",
        "supplier": "Example Power",
        "period_start": "2030-01-01",
        "period_end": "2030-01-31",
        "due_on": "2030-02-10",
        "issued_on": None,
        "usage": 200.0,
        "usage_lines": [
            {"band": "peak", "usage": 100.0, "unit_price": 0.25},
            {"band": "off-peak", "usage": 100.0, "unit_price": 0.10},
        ],
        "variable_eur": 40.0,
        "fixed_eur": 10.0,
        "tax_eur": 10.0,
        "other_eur": 2.0,
        "total_eur": 62.0,
        "spending_id": None,
        "link_source": None,
        "status": "waiting",
    }
    bill.update(over)
    return bill


def _causes(before: dict, after: dict) -> dict:
    out = u.explain_change(u.bill_figures(before), u.bill_figures(after))
    if out["causes"]:
        assert round(sum(out["causes"].values()), 2) == out["delta_eur"]
    return out


class TestExplainChange:
    def test_only_more_usage_is_all_usage(self):
        after = _bill(
            usage=400.0,
            usage_lines=[
                {"band": "peak", "usage": 200.0, "unit_price": 0.25},
                {"band": "off-peak", "usage": 200.0, "unit_price": 0.10},
            ],
            variable_eur=80.0,
            tax_eur=18.0,
            total_eur=110.0,
        )
        out = _causes(_bill(), after)
        assert out["causes"] == {
            "usage": 48.0,
            "price": 0.0,
            "fixed": 0.0,
            "tax": 0.0,
            "other": 0.0,
        }

    def test_only_a_higher_tariff_is_all_price(self):
        after = _bill(
            usage_lines=[
                {"band": "peak", "usage": 100.0, "unit_price": 0.35},
                {"band": "off-peak", "usage": 100.0, "unit_price": 0.10},
            ],
            variable_eur=50.0,
            tax_eur=12.0,
            total_eur=74.0,
        )
        causes = _causes(_bill(), after)["causes"]
        assert causes["price"] == 12.0
        assert causes["usage"] == causes["tax"] == causes["fixed"] == 0.0

    def test_only_a_tax_cut_is_all_tax(self):
        causes = _causes(_bill(), _bill(tax_eur=5.0, total_eur=57.0))["causes"]
        assert causes["tax"] == -5.0
        assert causes["usage"] == causes["price"] == causes["fixed"] == 0.0

    def test_usage_moved_to_a_cheaper_band_is_not_a_price_change(self):
        after = _bill(
            usage_lines=[
                {"band": "peak", "usage": 50.0, "unit_price": 0.25},
                {"band": "off-peak", "usage": 150.0, "unit_price": 0.10},
            ],
            variable_eur=32.5,
            tax_eur=8.5,
            total_eur=53.0,
        )
        causes = _causes(_bill(), after)["causes"]
        assert causes["price"] == 0.0
        assert causes["usage"] == -9.0

    def test_everything_changing_still_adds_up(self):
        after = _bill(
            usage=231.7,
            usage_lines=[
                {"band": "peak", "usage": 131.7, "unit_price": 0.311},
                {"band": "off-peak", "usage": 100.0, "unit_price": 0.093},
            ],
            variable_eur=54.33,
            fixed_eur=9.41,
            tax_eur=6.67,
            other_eur=2.32,
            total_eur=72.74,
        )
        out = _causes(_bill(), after)
        assert out["delta_eur"] == 10.74

    def test_a_bill_without_bands_is_compared_on_total_usage(self):
        after = _bill(
            usage=100.0,
            usage_lines=None,
            variable_eur=20.0,
            tax_eur=6.0,
            total_eur=38.0,
        )
        causes = _causes(_bill(), after)["causes"]
        assert causes["usage"] == -24.0
        assert causes["price"] == 0.0

    def test_a_band_not_used_on_one_side_counts_as_usage(self):
        before = _bill(
            usage=100.0,
            usage_lines=[
                {"band": "peak", "usage": 0.0, "unit_price": 0.25},
                {"band": "off-peak", "usage": 100.0, "unit_price": 0.10},
            ],
            variable_eur=10.0,
            tax_eur=4.0,
            total_eur=26.0,
        )
        after = _bill(variable_eur=35.0, tax_eur=9.0, total_eur=56.0)
        causes = _causes(before, after)["causes"]
        assert causes["usage"] == 30.0
        assert causes["price"] == 0.0

    @pytest.mark.parametrize(
        "over, reason",
        [
            (
                dict(variable_eur=None, fixed_eur=None, tax_eur=None, other_eur=None),
                "no cost parts",
            ),
            (dict(variable_eur=0.0, fixed_eur=0.0, tax_eur=0.0), "before tax"),
            (dict(usage=0.0, usage_lines=None), "no usage"),
        ],
    )
    def test_no_split_is_guessed(self, over, reason):
        out = _causes(_bill(), _bill(**over))
        assert out["causes"] is None
        assert reason in out["reason"]

    def test_the_sentence_names_the_biggest_cause_first(self):
        change = {
            "delta_eur": 5.0,
            "causes": {
                "usage": -2.0,
                "price": 7.0,
                "fixed": 0.0,
                "tax": 0.0,
                "other": 0.0,
            },
            "reason": None,
        }
        assert u.change_sentence(change, "the bill before") == (
            "5.00 EUR more than the bill before: price +7.00 EUR, usage -2.00 EUR."
        )


class TestMonths:
    def test_a_bill_is_spread_by_day_across_the_year_end(self):
        months = u.monthly(
            [
                _bill(
                    period_start="2029-12-22",
                    period_end="2030-01-10",
                    total_eur=40.0,
                    usage=100.0,
                )
            ]
        )
        assert list(months) == ["2029-12", "2030-01"]
        assert months["2029-12"]["total_eur"] == 20.0
        assert months["2030-01"]["usage"] == 50.0
        assert not months["2029-12"]["complete"]

    def test_a_month_covered_by_two_bills_is_complete(self):
        months = u.monthly(
            [
                _bill(period_start="2030-01-01", period_end="2030-01-15"),
                _bill(period_start="2030-01-16", period_end="2030-02-10"),
            ]
        )
        assert months["2030-01"]["complete"] is True
        assert months["2030-02"]["complete"] is False

    def test_a_hole_makes_the_month_incomplete_and_is_listed(self):
        bills = [
            _bill(period_start="2030-01-01", period_end="2030-01-15"),
            _bill(period_start="2030-01-20", period_end="2030-01-31"),
        ]
        assert u.monthly(bills)["2030-01"]["complete"] is False
        assert u.period_gaps(bills) == [{"from": "2030-01-16", "to": "2030-01-19"}]

    def test_an_overlap_is_not_a_gap(self):
        bills = [
            _bill(period_start="2030-01-01", period_end="2030-03-31"),
            _bill(period_start="2030-02-01", period_end="2030-02-28"),
            _bill(period_start="2030-04-01", period_end="2030-04-30"),
        ]
        assert u.period_gaps(bills) == []

    def test_a_two_month_bill_is_marked_estimated(self):
        months = u.monthly([_bill(period_start="2030-01-01", period_end="2030-02-28")])
        assert months["2030-01"]["estimated"] is True

    def test_a_month_between_bills_is_listed_empty(self):
        months = u.monthly(
            [
                _bill(period_start="2030-01-01", period_end="2030-01-31"),
                _bill(period_start="2030-03-01", period_end="2030-03-31"),
            ]
        )
        assert months["2030-02"]["total_eur"] == 0
        assert months["2030-02"]["complete"] is False
        assert months["2030-02"]["unit_cost"] is None


def _month_bills(first: date, count: int, total: float = 62.0) -> list:
    from calendar import monthrange

    out = []
    year, month = first.year, first.month
    for i in range(count):
        last = monthrange(year, month)[1]
        out.append(
            _bill(
                id=i + 1,
                period_start=f"{year}-{month:02d}-01",
                period_end=f"{year}-{month:02d}-{last}",
                total_eur=total,
            )
        )
        year, month = (year + 1, 1) if month == 12 else (year, month + 1)
    return out


class TestSummary:
    def test_twelve_months_against_the_twelve_before(self):
        out = u.summarize_kind("electricity", _month_bills(date(2030, 1, 1), 24))
        assert (out["last_12"]["from"], out["last_12"]["to"]) == ("2031-01", "2031-12")
        assert out["last_12"]["total_eur"] == 744.0
        assert out["last_12"]["unit_cost"] == 0.31
        assert out["previous_12"]["to"] == "2030-12"
        assert out["changes"]["last_year"]["against_id"] == 12
        assert out["changes"]["previous"]["against_id"] == 23

    def test_under_a_year_there_is_no_twelve_month_total(self):
        out = u.summarize_kind("electricity", _month_bills(date(2030, 1, 1), 5))
        assert out["last_12"] is None
        assert out["complete_months"] == 5
        assert out["changes"]["last_year"] is None

    def test_a_single_bill_has_nothing_to_compare(self):
        out = u.summarize_kind("electricity", [_bill()])
        assert out["changes"] == {"previous": None, "last_year": None}

    def test_a_different_length_is_said(self):
        bills = [
            _bill(id=1),
            _bill(id=2, period_start="2030-02-01", period_end="2030-02-28"),
        ]
        change = u.summarize_kind("electricity", bills)["changes"]["previous"]
        assert change["sentence"].endswith("It covers 28 days, the other one 31.")

    def test_years_follow_the_charge_date(self):
        bills = [
            _bill(id=1, due_on="2030-01-05"),
            _bill(id=2, due_on="2029-12-30", spending_id=9, linked_date="2030-01-02"),
        ]
        (year,) = u.summarize_kind("electricity", bills)["years"]
        assert year == {
            "year": 2030,
            "bills": 2,
            "billed_eur": 124.0,
            "linked_eur": 62.0,
            "not_linked_eur": 62.0,
        }


@pytest.fixture
def db(tmp_path):
    return Database(str(tmp_path / "utilities.db"))


@pytest.fixture
def bank(db):
    return db.get_or_create_portfolio("Example Bank", "EUR", account_type="bank")


def _store(db, **over) -> int:
    fields = {k: v for k, v in _bill(**over).items() if k != "id"}
    fields["unit"] = "kWh"
    fields["usage_lines"] = None
    return db.create_utility_bill(**fields)


def _pay(db, bank, day, amount=-62.0, text="EXAMPLE POWER SL", **over) -> int:
    return db.create_spending_transaction(
        portfolio_id=bank, date=day, description=text, amount=amount, **over
    )


def _status(db, bill_id) -> str:
    return next(b["status"] for b in u.annotated_bills(db) if b["id"] == bill_id)


class TestBankCharge:
    def test_the_only_charge_that_names_the_supplier_is_linked(self, db, bank):
        bill, row = _store(db), _pay(db, bank, "2030-02-11")
        assert u.link_bills(db) == 1
        stored = db.get_utility_bill(bill)
        assert (stored["spending_id"], stored["link_source"]) == (row, "auto")
        assert _status(db, bill) == "linked"

    def test_two_charges_are_a_question_not_a_link(self, db, bank):
        bill = _store(db)
        _pay(db, bank, "2030-02-11")
        _pay(db, bank, "2030-02-12")
        assert u.link_bills(db) == 0
        assert len(u.find_candidates(db, db.get_utility_bill(bill))) == 2

    def test_the_same_amount_from_someone_else_is_only_suggested(self, db, bank):
        bill = _store(db)
        _pay(db, bank, "2030-02-11", text="SOME SHOP")
        assert u.link_bills(db) == 0
        (row,) = u.find_candidates(db, db.get_utility_bill(bill))
        assert row["names_supplier"] is False

    @pytest.mark.parametrize("day", ["2030-02-04", "2030-02-26"])
    def test_a_charge_outside_the_window_is_not_offered(self, db, bank, day):
        bill = _store(db)
        _pay(db, bank, day)
        assert u.find_candidates(db, db.get_utility_bill(bill)) == []

    def test_transfers_other_currencies_and_other_amounts_are_not_offered(
        self, db, bank
    ):
        bill = _store(db)
        row = _pay(db, bank, "2030-02-11")
        db.update_spending_transaction(row, is_transfer=True)
        _pay(db, bank, "2030-02-11", currency="USD")
        _pay(db, bank, "2030-02-11", amount=-62.01)
        _pay(db, bank, "2030-02-11", amount=62.0)
        assert u.find_candidates(db, db.get_utility_bill(bill)) == []

    def test_a_name_linked_by_hand_is_known_from_then_on(self, db, bank):
        first = _store(db, supplier="Example Water")
        second = _store(
            db,
            supplier="Example Water",
            period_start="2030-02-01",
            period_end="2030-02-28",
            due_on="2030-03-10",
        )
        row = _pay(db, bank, "2030-02-11", text="LEGAL NAME OF THE WORKS SA")
        _pay(db, bank, "2030-03-11", text="LEGAL NAME OF THE WORKS SA")
        assert u.link_bills(db) == 0
        db.set_utility_bill_link(first, row, "manual")
        assert u.link_bills(db) == 1
        assert _status(db, second) == "linked"

    def test_a_removed_link_is_not_made_again(self, db, bank):
        bill = _store(db)
        _pay(db, bank, "2030-02-11")
        db.set_utility_bill_link(bill, None, "rejected")
        assert u.link_bills(db) == 0

    def test_deleting_the_bank_row_frees_the_bill(self, db, bank):
        bill, row = _store(db), _pay(db, bank, "2030-02-11")
        u.link_bills(db)
        db.delete_spending_transaction(row)
        assert db.get_utility_bill(bill)["spending_id"] is None
        _pay(db, bank, "2030-02-11")
        assert u.link_bills(db) == 1

    def test_a_missing_statement_is_not_a_missing_payment(self, db, bank):
        bill = _store(db)
        assert _status(db, bill) == "waiting"
        _pay(db, bank, "2030-02-20", amount=-5.0, text="SHOP")
        assert _status(db, bill) == "waiting"
        _pay(db, bank, "2030-02-26", amount=-5.0, text="SHOP")
        assert _status(db, bill) == "not_found"

    def test_the_slowest_account_decides_until_the_payer_is_known(self, db, bank):
        other = db.get_or_create_portfolio("Second Bank", "EUR", account_type="bank")
        bill = _store(db)
        _pay(db, bank, "2030-03-20", amount=-5.0, text="SHOP")
        _pay(db, other, "2030-02-01", amount=-5.0, text="SHOP")
        assert _status(db, bill) == "waiting"
        _store(
            db,
            period_start="2029-12-01",
            period_end="2029-12-31",
            due_on="2030-01-10",
        )
        _pay(db, bank, "2030-01-11")
        u.link_bills(db)
        assert _status(db, bill) == "not_found"


class TestActionItem:
    def _late_bill(self, db, bank, through="2030-03-10"):
        bill = _store(db)
        _pay(db, bank, through, amount=-5.0, text="SHOP")
        return bill

    def test_a_bill_never_charged_is_raised(self, db, bank):
        bill = self._late_bill(db, bank)
        (item,) = u.check_utility_bills(db, date(2030, 3, 12))
        assert item["id"] == f"utility:not-charged:{bill}"
        assert (item["severity"], item["link_page"]) == ("medium", "utilities")
        assert "62.00 EUR" in item["detail"]

    def test_the_first_days_after_the_window_stay_quiet(self, db, bank):
        self._late_bill(db, bank, through="2030-02-27")
        assert u.check_utility_bills(db, date(2030, 2, 28)) == []

    def test_old_bills_raise_no_flood(self, db, bank):
        self._late_bill(db, bank)
        assert u.check_utility_bills(db, date(2030, 9, 1)) == []

    def test_it_is_registered(self):
        from portf_manager.services.action_items import checks_for_tests

        assert u.check_utility_bills in checks_for_tests()
