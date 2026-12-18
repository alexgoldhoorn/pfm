"""Drawdown series and money-weighted returns over a window. Invented numbers."""

from datetime import date, timedelta

import pytest

from portf_manager.services.performance import (
    standard_windows,
    window_money_weighted,
)
from portf_manager.services.risk_metrics import compute_risk_metrics, drawdown_series


def _snaps(start: date, values, costs=None):
    """One snapshot a day from *start*; cost flat unless given."""
    costs = costs or [values[0]] * len(values)
    return [
        {
            "snapshot_date": (start + timedelta(days=i)).isoformat(),
            "total_value_eur": v,
            "total_cost_eur": c,
        }
        for i, (v, c) in enumerate(zip(values, costs))
    ]


START = date(2026, 1, 1)


class TestDrawdownSeries:
    def test_fall_and_recovery(self):
        snaps = _snaps(START, [100, 110, 99, 104.5, 110, 121])

        out = drawdown_series(snaps, {})

        assert [p["drawdown_pct"] for p in out["points"]] == [
            0.0,
            -10.0,
            -5.0,
            0.0,
            0.0,
        ]
        assert out["max_drawdown_pct"] == -10.0
        assert out["peak_date"] == "2026-01-02"
        assert out["trough_date"] == "2026-01-03"
        assert out["recovered_date"] == "2026-01-05"
        assert out["current_drawdown_pct"] == 0.0
        assert (out["start_date"], out["end_date"]) == ("2026-01-02", "2026-01-06")

    def test_still_below_the_high_has_no_recovery_date(self):
        out = drawdown_series(_snaps(START, [100, 120, 90, 96]), {})

        assert out["max_drawdown_pct"] == -25.0
        assert out["recovered_date"] is None
        assert out["current_drawdown_pct"] == -20.0

    def test_a_deposit_is_not_a_recovery(self):
        # falls 20%, then 500 is added: the value is above the old high but
        # the drawdown is unchanged
        snaps = _snaps(START, [100, 100, 80, 580], costs=[100, 100, 100, 600])

        out = drawdown_series(snaps, {})

        assert [p["drawdown_pct"] for p in out["points"]] == [0.0, -20.0, -20.0]
        assert out["recovered_date"] is None

    def test_it_agrees_with_the_risk_metrics(self):
        snaps = _snaps(START, [100, 104, 97, 101, 93, 99, 108, 102])

        series = drawdown_series(snaps, {})
        metrics = compute_risk_metrics(snaps, {})

        assert series["max_drawdown_pct"] == pytest.approx(
            metrics["max_drawdown_pct"], abs=0.01
        )
        assert series["current_drawdown_pct"] == pytest.approx(
            metrics["current_drawdown_pct"], abs=0.01
        )

    def test_too_little_history_is_empty_not_zero(self):
        out = drawdown_series(_snaps(START, [100, 101]), {})

        assert out["points"] == []
        assert out["max_drawdown_pct"] is None

    def test_the_trailing_year_starts_inside_the_window(self):
        today = date(2027, 6, 1)
        snaps = _snaps(date(2026, 1, 1), [100, 50] + [50] * 600)

        out = drawdown_series(snaps, {}, window="1y", today=today)

        # the halving of January 2026 is before the window
        assert out["max_drawdown_pct"] == 0.0
        assert out["start_date"] > "2026-06-01"


class TestWindowMoneyWeighted:
    def test_without_flows_it_is_the_plain_return(self):
        # 100 becomes 110 over a year
        snaps = [
            {
                "snapshot_date": "2026-01-01",
                "total_value_eur": 100,
                "total_cost_eur": 100,
            },
            {
                "snapshot_date": "2027-01-01",
                "total_value_eur": 110,
                "total_cost_eur": 100,
            },
        ]

        period, annual = window_money_weighted(snaps, {})

        assert period == pytest.approx(10.0, abs=0.02)
        assert annual == pytest.approx(10.0, abs=0.02)

    def test_money_added_late_weighs_less(self):
        # 100 for the whole year, 1,000 more for the last day only; ends at
        # 1,110. Time-weighted the year made 10%; on the euros that were in
        # it is 10 on about 103.
        snaps = [
            {
                "snapshot_date": "2026-01-01",
                "total_value_eur": 100,
                "total_cost_eur": 100,
            },
            {
                "snapshot_date": "2026-12-31",
                "total_value_eur": 1110,
                "total_cost_eur": 1100,
            },
            {
                "snapshot_date": "2027-01-01",
                "total_value_eur": 1110,
                "total_cost_eur": 1100,
            },
        ]

        period, _annual = window_money_weighted(snaps, {})

        assert 9.0 < period < 10.0

    def test_a_sale_is_money_taken_out(self):
        # 200 in; half sold at a gain of 10 (proceeds 110) on day 2; the rest
        # ends worth 110.
        snaps = [
            {
                "snapshot_date": "2026-01-01",
                "total_value_eur": 200,
                "total_cost_eur": 200,
            },
            {
                "snapshot_date": "2026-07-02",
                "total_value_eur": 110,
                "total_cost_eur": 100,
            },
            {
                "snapshot_date": "2027-01-01",
                "total_value_eur": 110,
                "total_cost_eur": 100,
            },
        ]

        period, _annual = window_money_weighted(snaps, {"2026-07-02": 10.0})

        # 20 gained on 200, half of it out after six months
        assert 10.0 < period < 14.0

    def test_nothing_to_measure(self):
        one = [
            {
                "snapshot_date": "2026-01-01",
                "total_value_eur": 100,
                "total_cost_eur": 100,
            }
        ]
        assert window_money_weighted(one, {}) == (None, None)
        empty = _snaps(START, [0, 0, 0], costs=[0, 0, 0])
        assert window_money_weighted(empty, {}) == (None, None)


class TestStandardWindows:
    def test_rows_carry_the_money_weighted_return(self):
        today = date(2026, 12, 31)
        inception = date(2024, 1, 1)
        days = (today - inception).days + 1
        # grows evenly from 100 to 130, no flows
        values = [100 + 30 * i / (days - 1) for i in range(days)]
        snaps = _snaps(inception, values)

        rows = {
            r["key"]: r for r in standard_windows(snaps, {}, inception, [], today=today)
        }

        # no flows: money-weighted equals time-weighted
        for key in ("inception", "ytd", "1y"):
            assert rows[key]["mwr_pct"] == pytest.approx(rows[key]["twr_pct"], abs=0.1)
        assert rows["inception"]["mwr_annualised_pct"] == pytest.approx(
            rows["inception"]["twr_annualised_pct"], abs=0.1
        )
        # not an annualised window
        assert rows["ytd"]["mwr_annualised_pct"] is None
        # younger than three years: no figure of any kind
        assert rows["3y"]["reason"] == "younger"
        assert rows["3y"]["mwr_pct"] is None


class TestEndpoint:
    @pytest.mark.asyncio
    async def test_drawdown_on_an_empty_history(self, async_test_client, auth_headers):
        resp = await async_test_client.get(
            "/api/v1/analytics/drawdown?window=1y", headers=auth_headers
        )

        assert resp.status_code == 200
        body = resp.json()
        assert body["points"] == [] and body["max_drawdown_pct"] is None
        assert body["window"] == "1y"
        assert body["excluded_portfolios"] == []
