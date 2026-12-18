"""Blended benchmark: several tickers as one index, rebalanced daily."""

from datetime import date

import pytest

from portf_manager.services.performance import (
    benchmark_return_from,
    blend_closes,
    blend_label,
    parse_blend,
)
from portf_server.routers import analytics


class TestParseBlend:
    def test_default_is_89_shares_11_bonds(self):
        assert parse_blend(None) == [("VWCE.DE", 0.89), ("SYBA.DE", 0.11)]

    def test_weights_are_percent_and_tickers_upper_case(self):
        assert parse_blend(" aaa:60 , bbb:40 ") == [("AAA", 0.6), ("BBB", 0.4)]

    @pytest.mark.parametrize(
        "text, message",
        [
            ("AAA:60,BBB:30", "add up to 90, not 100"),
            ("AAA:100,BBB", "Bad blend part 'BBB'"),
            ("AAA:-5,BBB:105", "Bad blend part 'AAA:-5'"),
            ("AAA:50,AAA:50", "names 'AAA' twice"),
            ("BLEND:100", "names itself"),
        ],
    )
    def test_bad_definitions_are_refused(self, text, message):
        with pytest.raises(ValueError, match=message):
            parse_blend(text)

    def test_label_names_the_largest_part_first(self):
        label = blend_label([("SYBA.DE", 0.11), ("VWCE.DE", 0.89)])

        assert label == "89% FTSE All-World + 11% Euro aggregate bonds"


class TestBlendCloses:
    def test_daily_rebalanced_return(self):
        shares = [("2024-01-01", 100.0), ("2024-01-02", 110.0), ("2024-01-03", 121.0)]
        bonds = [("2024-01-01", 50.0), ("2024-01-02", 50.0), ("2024-01-03", 49.0)]

        out = blend_closes([shares, bonds], [0.5, 0.5])

        # Day 2: half of +10%. Day 3: half of +10% and half of -2%.
        assert out[0] == ("2024-01-01", 100.0)
        assert out[1][1] == pytest.approx(105.0)
        assert out[2][1] == pytest.approx(105.0 * 1.04)

    def test_a_day_one_part_did_not_trade_is_left_out(self):
        shares = [("2024-01-01", 100.0), ("2024-01-02", 105.0), ("2024-01-03", 110.0)]
        bonds = [("2024-01-01", 50.0), ("2024-01-03", 50.0)]

        out = blend_closes([shares, bonds], [0.5, 0.5])

        assert [d for d, _ in out] == ["2024-01-01", "2024-01-03"]
        assert out[1][1] == pytest.approx(105.0)

    def test_a_part_without_closes_gives_no_index(self):
        assert blend_closes([[("2024-01-01", 1.0)], []], [0.5, 0.5]) == []

    def test_one_part_at_full_weight_is_that_part(self):
        shares = [("2024-01-01", 80.0), ("2024-01-02", 100.0)]

        out = blend_closes([shares], [1.0])

        assert benchmark_return_from(out, "2024-01-01") == pytest.approx(25.0)


class TestBlendEndpoints:
    @pytest.mark.asyncio
    async def test_default_blend_then_a_stored_one(
        self, async_test_client, auth_headers
    ):
        first = await async_test_client.get(
            "/api/v1/analytics/benchmark-blend", headers=auth_headers
        )
        assert first.status_code == 200
        assert first.json()["is_default"] is True
        assert first.json()["parts"] == [
            {"ticker": "VWCE.DE", "weight_pct": 89.0},
            {"ticker": "SYBA.DE", "weight_pct": 11.0},
        ]

        saved = await async_test_client.put(
            "/api/v1/analytics/benchmark-blend",
            headers=auth_headers,
            json={"blend": "IWDA.AS:70,SYBA.DE:30"},
        )
        assert saved.status_code == 200
        assert saved.json()["is_default"] is False
        assert saved.json()["label"] == (
            "Blend: 70% MSCI World + 30% Euro aggregate bonds"
        )

    @pytest.mark.asyncio
    async def test_weights_that_do_not_add_up_are_refused(
        self, async_test_client, auth_headers
    ):
        resp = await async_test_client.put(
            "/api/v1/analytics/benchmark-blend",
            headers=auth_headers,
            json={"blend": "IWDA.AS:70,SYBA.DE:20"},
        )

        assert resp.status_code == 422
        assert "add up to 90, not 100" in resp.json()["detail"]


class TestBlendSeries:
    def test_blend_is_built_from_each_parts_eur_closes(
        self, test_database, monkeypatch
    ):
        series = {
            "VWCE.DE": [("2024-01-01", 100.0), ("2024-01-02", 110.0)],
            "SYBA.DE": [("2024-01-01", 50.0), ("2024-01-02", 50.0)],
        }
        real = analytics._benchmark_closes_eur

        def fake(db, ticker, start):
            if ticker in series:
                info = {"label": ticker, "currency": "EUR", "total_return": True}
                return series[ticker], info
            return real(db, ticker, start)

        monkeypatch.setattr(analytics, "_benchmark_closes_eur", fake)

        closes, info = analytics._benchmark_closes_eur(
            test_database, "BLEND", date(2024, 1, 1)
        )

        # 89% of +10% and 11% of 0%.
        assert closes[-1][1] == pytest.approx(108.9)
        assert info["label"] == "Blend: 89% FTSE All-World + 11% Euro aggregate bonds"
        assert info["total_return"] is True
        assert info["parts"][1] == {"ticker": "SYBA.DE", "weight_pct": 11.0}

    def test_a_bad_stored_blend_is_an_error_not_the_default(self, test_database):
        from fastapi import HTTPException

        test_database.set_setting("benchmark_blend", "VWCE.DE:50")

        with pytest.raises(HTTPException) as err:
            analytics._benchmark_closes_eur(test_database, "BLEND", date(2024, 1, 1))

        assert err.value.status_code == 422
