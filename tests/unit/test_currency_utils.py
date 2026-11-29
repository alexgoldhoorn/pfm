"""Tests for GBX (pence) currency normalization on import."""

from unittest.mock import MagicMock, patch

from portf_manager import currency_utils
from portf_manager.currency_utils import normalize_gbx_amounts, is_gbx


def _mock_ticker(currency):
    t = MagicMock()
    t.fast_info.currency = currency
    return t


def test_gbx_symbol_normalized():
    currency_utils._GBX_CACHE.clear()
    with patch("yfinance.Ticker", return_value=_mock_ticker("GBp")):
        assert is_gbx("GB0000000001") is True
        price, total, fees, cur = normalize_gbx_amounts(
            "GB0000000001", 9759.0, 78072.0, 5.0, "GBP"
        )
        assert price == 97.59
        assert total == 780.72
        assert fees == 0.05
        assert cur == "GBP"


def test_non_gbx_symbol_unchanged():
    currency_utils._GBX_CACHE.clear()
    with patch("yfinance.Ticker", return_value=_mock_ticker("USD")):
        assert is_gbx("AAPL") is False
        price, total, fees, cur = normalize_gbx_amounts(
            "AAPL", 150.0, 1500.0, 1.0, "USD"
        )
        assert (price, total, fees, cur) == (150.0, 1500.0, 1.0, "USD")


def test_lookup_failure_is_safe():
    currency_utils._GBX_CACHE.clear()
    with patch("yfinance.Ticker", side_effect=Exception("network")):
        assert is_gbx("X") is False
        # unchanged on failure
        assert normalize_gbx_amounts("X", 10.0, None, None, "EUR") == (
            10.0,
            None,
            None,
            "EUR",
        )


def test_lookup_failure_is_not_cached():
    """A transient failure must not pin a GBX symbol as non-GBX for good."""
    currency_utils._GBX_CACHE.clear()
    with patch("yfinance.Ticker", side_effect=Exception("network")):
        assert is_gbx("GB0000000002") is False
    with patch("yfinance.Ticker", return_value=_mock_ticker("GBp")):
        assert is_gbx("GB0000000002") is True


def test_success_is_cached_case_insensitively():
    currency_utils._GBX_CACHE.clear()
    with patch("yfinance.Ticker", return_value=_mock_ticker("GBp")) as ticker:
        assert is_gbx("gb0000000003") is True
        assert is_gbx("GB0000000003") is True
    assert ticker.call_count == 1


def test_blank_symbol_skips_lookup():
    with patch("yfinance.Ticker") as ticker:
        assert is_gbx("") is False
    ticker.assert_not_called()


def test_optional_amounts_stay_none_for_gbx():
    currency_utils._GBX_CACHE.clear()
    with patch("yfinance.Ticker", return_value=_mock_ticker("GBp")):
        assert normalize_gbx_amounts("GB0000000004", 250.0) == (
            2.5,
            None,
            None,
            "GBP",
        )


def test_slow_lookup_times_out_and_backs_off(monkeypatch):
    """A Yahoo that does not answer holds an import preview up once, briefly."""
    import threading

    currency_utils._GBX_CACHE.clear()
    monkeypatch.setattr(currency_utils, "_gbx_backoff_until", 0.0)
    monkeypatch.setattr(currency_utils, "GBX_LOOKUP_TIMEOUT_S", 0.05)
    release = threading.Event()
    calls = []

    def _slow(key):
        calls.append(key)
        release.wait(2)
        return "GBp"

    monkeypatch.setattr(currency_utils, "_yahoo_currency", _slow)
    try:
        assert is_gbx("GB0000000003") is False
        # within the back-off nothing is sent at all
        assert is_gbx("GB0000000004") is False
        assert calls == ["GB0000000003"]
        # a timeout is not cached
        assert "GB0000000003" not in currency_utils._GBX_CACHE
    finally:
        release.set()


def test_lookup_sends_only_the_symbol():
    currency_utils._GBX_CACHE.clear()
    currency_utils._gbx_backoff_until = 0.0
    with patch("yfinance.Ticker", return_value=_mock_ticker("USD")) as ticker:
        assert is_gbx("exco") is False
    ticker.assert_called_once_with("EXCO")
