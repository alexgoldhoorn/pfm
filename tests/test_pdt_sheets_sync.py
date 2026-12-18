"""Unit tests for PDT Google Sheets sync (pdt_sheets_sync.py)."""

from datetime import date, datetime, time
from unittest.mock import MagicMock

import pytest

from portf_manager.parsers.pdt_sheets_sync import (
    PDTSheetsSync,
    _fmt,
    _iter_data_rows,
    _pad_row,
    _row_to_sheets,
    _serial_to_date,
    _sheets_val,
)

# ---------------------------------------------------------------------------
# Helper: mock PDTSheetsSync._svc so no real Google API is called
# ---------------------------------------------------------------------------


def _make_sync(spreadsheet_id="FAKE_ID"):
    sync = PDTSheetsSync(spreadsheet_id, service_account_file="fake.json")
    sync._service = MagicMock()
    return sync


# ---------------------------------------------------------------------------
# _serial_to_date
# ---------------------------------------------------------------------------


class TestSerialToDate:
    def test_serial_number(self):
        # 45171 = 2023-09-02  (days since 1899-12-30)
        result = _serial_to_date(45171)
        assert result == date(2023, 9, 2)

    def test_iso_string(self):
        assert _serial_to_date("2025-09-02") == date(2025, 9, 2)

    def test_iso_datetime_string(self):
        assert _serial_to_date("2025-09-02T00:00:00") == date(2025, 9, 2)

    def test_datetime_object(self):
        assert _serial_to_date(datetime(2025, 6, 17)) == date(2025, 6, 17)

    def test_date_object(self):
        assert _serial_to_date(date(2025, 6, 17)) == date(2025, 6, 17)

    def test_none(self):
        assert _serial_to_date(None) is None

    def test_empty_string(self):
        assert _serial_to_date("") is None

    def test_zero_serial(self):
        assert _serial_to_date(0) is None


# ---------------------------------------------------------------------------
# _sheets_val / _pad_row / _iter_data_rows
# ---------------------------------------------------------------------------


class TestHelpers:
    def test_sheets_val_empty_to_none(self):
        assert _sheets_val("") is None
        assert _sheets_val(None) is None

    def test_sheets_val_keeps_zero(self):
        assert _sheets_val(0) == 0

    def test_sheets_val_keeps_string(self):
        assert _sheets_val("hello") == "hello"

    def test_pad_row_extends(self):
        assert _pad_row([1, 2], 5) == [1, 2, None, None, None]

    def test_pad_row_no_op_when_long_enough(self):
        assert _pad_row([1, 2, 3], 3) == [1, 2, 3]

    def test_iter_data_rows_skips_headers(self):
        rows = [["h1"], ["h2"], ["h3"], ["data_row"]]
        result = list(_iter_data_rows(rows))
        assert len(result) == 1
        assert result[0] == (4, ["data_row"])

    def test_iter_data_rows_skips_empty_rows(self):
        rows = [["h"], ["h"], ["h"], [""], [None, None], ["real"]]
        result = list(_iter_data_rows(rows))
        assert len(result) == 1
        assert result[0][1] == ["real"]


# ---------------------------------------------------------------------------
# _fmt / _row_to_sheets
# ---------------------------------------------------------------------------


class TestFmt:
    def test_none_to_empty_string(self):
        assert _fmt(None) == ""

    def test_date_to_iso(self):
        assert _fmt(date(2025, 9, 2)) == "2025-09-02"

    def test_datetime_to_iso_date(self):
        assert _fmt(datetime(2025, 9, 2, 10, 30)) == "2025-09-02"

    def test_time_to_string(self):
        assert _fmt(time(9, 0)) == "09:00:00"

    def test_number_passthrough(self):
        assert _fmt(3.14) == pytest.approx(3.14)

    def test_string_passthrough(self):
        assert _fmt("EUR") == "EUR"

    def test_row_to_sheets_converts_all(self):
        row = [date(2025, 1, 1), None, 42.0, "Buy"]
        result = _row_to_sheets(row)
        assert result == ["2025-01-01", "", 42.0, "Buy"]


# ---------------------------------------------------------------------------
# Pull: parse Transactions sheet
# ---------------------------------------------------------------------------


def _tx_rows():
    """Minimal 3-header + 1 data row for Transactions sheet."""
    return [
        # row 0: machine keys
        [
            "broker",
            "name",
            "type",
            "search",
            "exchange",
            "date",
            "time",
            "transaction-action",
            "transaction-amount",
            "transaction-price",
            "transaction-price-currency",
        ],
        # row 1: group labels
        [None, "Effect", None, None, None, "Transaction"],
        # row 2: display labels
        [
            "Broker",
            "Name",
            "Type",
            "Search",
            "Exchange",
            "Date",
            "Time",
            "Action",
            "Amount",
            "Value",
            "Currency",
        ],
        # row 3: data (date as serial)
        [
            "MyInvestor",
            "Example Corp",
            "Stock market",
            "US0000000001",
            "Nasdaq",
            45532,
            0.0,  # 45532 = 2024-08-27
            "Buy",
            3.0,
            175.0,
            "USD",
        ],
    ]


def _div_rows():
    return [
        [
            "broker",
            "name",
            "type",
            "search",
            "exchange",
            "date",
            "time",
            "dividend-action",
            "dividend-amount",
            "dividend-amount-currency",
        ],
        [None, "Effect", None, None, None, "Dividend"],
        [
            "Broker",
            "Name",
            "Type",
            "Search",
            "Exchange",
            "Date",
            "Time",
            "Action",
            "Amount",
            "Currency",
        ],
        [
            "MyInvestor",
            "EXPHARMA",
            "Stock market",
            "ES0000000001",
            "Bolsa de Madrid",
            45779,
            0.0,
            "Cash",
            5.0,
            "EUR",
        ],
    ]


def _book_rows():
    return [
        [
            "broker",
            "date",
            "time",
            "booking-action",
            "booking-amount",
            "booking-amount-currency",
        ],
        [None, "Booking", None, None, "Booking amount"],
        [" ", "Date", "Time", "Action", "Value", "Currency"],
        ["MyInvestor", 45824, 0.375, "Deposit", 250.0, "EUR"],
    ]


class TestPullTransactions:
    def _sync_with_data(self):
        sync = _make_sync()
        sync._read_sheet = MagicMock(
            side_effect=lambda name: {
                "Transactions": _tx_rows(),
                "Dividends": [],
                "Bookings": [],
            }[name]
        )
        return sync

    def test_parses_one_transaction(self):
        result = self._sync_with_data().pull()
        assert len(result.transactions) == 1
        tx = result.transactions[0]
        assert tx.broker == "MyInvestor"
        assert tx.search == "US0000000001"
        assert tx.action == "Buy"
        assert tx.amount == pytest.approx(3.0)
        assert tx.price == pytest.approx(175.0)
        assert tx.price_currency == "USD"

    def test_date_from_serial(self):
        result = self._sync_with_data().pull()
        tx = result.transactions[0]
        assert tx.date == _serial_to_date(45532)

    def test_skips_missing_required_fields(self):
        sync = _make_sync()
        rows = _tx_rows()
        rows.append(
            [
                "MyInvestor",
                "BadRow",
                "Stock market",
                "XX999",
                "NYSE",
                45532,
                0.0,
                "Buy",
                3.0,
                None,
                "EUR",
            ]  # price is None
        )
        sync._read_sheet = MagicMock(
            side_effect=lambda name: {
                "Transactions": rows,
                "Dividends": [],
                "Bookings": [],
            }[name]
        )
        result = sync.pull()
        assert len(result.transactions) == 1  # only first row valid
        assert any("Transactions" in s for s, _ in result.skipped)


class TestPullZeroPrice:
    def test_zero_price_sell_is_kept(self):
        """A dust sale at price 0 is a real row, not a missing price."""
        rows = _tx_rows()
        rows[3][7] = "Sell"
        rows[3][8] = 0.000001
        rows[3][9] = 0
        sync = _make_sync()
        sync._read_sheet = MagicMock(
            side_effect=lambda name: {
                "Transactions": rows,
                "Dividends": [],
                "Bookings": [],
            }[name]
        )
        result = sync.pull()
        assert result.skipped == []
        assert len(result.transactions) == 1
        assert result.transactions[0].price == 0

    def test_missing_price_is_still_skipped(self):
        rows = _tx_rows()
        rows[3][9] = None
        sync = _make_sync()
        sync._read_sheet = MagicMock(
            side_effect=lambda name: {
                "Transactions": rows,
                "Dividends": [],
                "Bookings": [],
            }[name]
        )
        result = sync.pull()
        assert result.transactions == []
        assert len(result.skipped) == 1


class TestPullDividends:
    def _sync_with_data(self):
        sync = _make_sync()
        sync._read_sheet = MagicMock(
            side_effect=lambda name: {
                "Transactions": [],
                "Dividends": _div_rows(),
                "Bookings": [],
            }[name]
        )
        return sync

    def test_parses_one_dividend(self):
        result = self._sync_with_data().pull()
        assert len(result.dividends) == 1
        div = result.dividends[0]
        assert div.action == "Cash"
        assert div.amount == pytest.approx(5.0)
        assert div.amount_currency == "EUR"
        assert div.search == "ES0000000001"


class TestPullBookings:
    def _sync_with_data(self):
        sync = _make_sync()
        sync._read_sheet = MagicMock(
            side_effect=lambda name: {
                "Transactions": [],
                "Dividends": [],
                "Bookings": _book_rows(),
            }[name]
        )
        return sync

    def test_parses_one_booking(self):
        result = self._sync_with_data().pull()
        assert len(result.bookings) == 1
        bk = result.bookings[0]
        assert bk.broker == "MyInvestor"
        assert bk.action == "Deposit"
        assert bk.amount == pytest.approx(250.0)
        assert bk.currency == "EUR"

    def test_date_from_serial(self):
        result = self._sync_with_data().pull()
        assert result.bookings[0].date == _serial_to_date(45824)


class TestPullSheetError:
    def test_sheet_read_error_is_recorded_as_skipped(self):
        sync = _make_sync()
        sync._read_sheet = MagicMock(side_effect=Exception("API error"))
        result = sync.pull()
        assert result.transactions == []
        assert any("Sheet read error" in r for _, r in result.skipped)


# ---------------------------------------------------------------------------
# Push: build rows and write to sheets
# ---------------------------------------------------------------------------


def _make_db_adapter(transactions=(), assets=(), portfolios=(), bookings=()):
    adapter = MagicMock()
    asset_map = {a["id"]: a for a in assets}
    portfolio_map = {p["id"]: p for p in portfolios}
    adapter.get_all_transactions.return_value = list(transactions)
    adapter.get_transactions_by_portfolio.side_effect = lambda pid: [
        t for t in transactions if t.get("portfolio_id") == pid
    ]
    adapter.get_asset.side_effect = lambda aid: asset_map.get(aid)
    adapter.get_portfolio.side_effect = lambda pid: portfolio_map.get(pid)
    adapter.get_all_bookings.side_effect = lambda portfolio_id=None: [
        b
        for b in bookings
        if portfolio_id is None or b.get("portfolio_id") == portfolio_id
    ]
    return adapter


class TestPushTransactions:
    def test_writes_three_sheets(self):
        sync = _make_sync()
        written = {}
        sync._write_sheet = lambda name, rows: written.update({name: rows})

        adapter = _make_db_adapter(
            transactions=[
                {
                    "id": 1,
                    "asset_id": 10,
                    "portfolio_id": 1,
                    "transaction_type": "buy",
                    "quantity": 3.0,
                    "price": 175.0,
                    "total_amount": 525.0,
                    "fees": 0,
                    "tax": 0,
                    "currency": "USD",
                    "transaction_date": "2024-08-27",
                }
            ],
            assets=[
                {
                    "id": 10,
                    "symbol": "US0000000001",
                    "name": "Example Corp",
                    "asset_type": "stock",
                    "exchange": "Nasdaq",
                    "currency": "USD",
                }
            ],
            portfolios=[{"id": 1, "name": "MyInvestor"}],
        )

        counts = sync.push(adapter)
        assert "Transactions" in written
        assert "Dividends" in written
        assert "Bookings" in written
        assert "Expenses" in written
        assert "Settings" in written
        assert counts["transactions"] == 1
        assert counts["dividends"] == 0
        assert counts["bookings"] == 0

    def test_crypto_exchange_is_crypto_in_push(self):
        """Crypto assets export on PDT's "Crypto" exchange."""
        sync = _make_sync()
        written = {}
        sync._write_sheet = lambda name, rows: written.update({name: rows})
        adapter = _make_db_adapter(
            transactions=[
                {
                    "id": 1,
                    "asset_id": 10,
                    "portfolio_id": 1,
                    "transaction_type": "buy",
                    "quantity": 0.01,
                    "price": 42000.0,
                    "total_amount": 420.0,
                    "fees": 0,
                    "tax": 0,
                    "currency": "USD",
                    "transaction_date": "2024-01-10",
                }
            ],
            assets=[
                {
                    "id": 10,
                    "symbol": "BTC",
                    "name": "Bitcoin",
                    "asset_type": "crypto",
                    "exchange": "Crypto",
                    "currency": "USD",
                }
            ],
            portfolios=[{"id": 1, "name": "Coinbase"}],
        )
        sync.push(adapter)
        data_row = written["Transactions"][3]
        assert _fmt(data_row[4]) == "Crypto"

    def test_transaction_row_values(self):
        sync = _make_sync()
        written = {}
        sync._write_sheet = lambda name, rows: written.update({name: rows})

        adapter = _make_db_adapter(
            transactions=[
                {
                    "id": 1,
                    "asset_id": 10,
                    "portfolio_id": 1,
                    "transaction_type": "buy",
                    "quantity": 5.0,
                    "price": 50.0,
                    "total_amount": 252.0,
                    "fees": 2.0,
                    "tax": 0,
                    "currency": "EUR",
                    "transaction_date": "2025-06-15",
                }
            ],
            assets=[
                {
                    "id": 10,
                    "symbol": "ISIN0001",
                    "name": "Test ETF",
                    "asset_type": "etf",
                    "exchange": "XETRA Exchange",
                    "currency": "EUR",
                }
            ],
            portfolios=[{"id": 1, "name": "TestBroker"}],
        )
        sync.push(adapter)
        tx_rows = written["Transactions"]
        data_row = tx_rows[3]  # row index 3 = first data row (after 3 headers)
        # [broker, name, type, search, exchange, date, time, action, qty, price, cur, ...]
        assert _fmt(data_row[0]) == "TestBroker"
        assert _fmt(data_row[3]) == "ISIN0001"
        assert _fmt(data_row[7]) == "Buy"
        assert data_row[8] == pytest.approx(5.0)
        assert data_row[9] == pytest.approx(50.0)
        assert _fmt(data_row[10]) == "EUR"
        assert data_row[13] == pytest.approx(2.0)  # fees

    def test_dividend_uses_transaction_currency_not_asset(self):
        """Dividend paid in EUR for a USD stock uses EUR."""
        sync = _make_sync()
        written = {}
        sync._write_sheet = lambda name, rows: written.update({name: rows})

        adapter = _make_db_adapter(
            transactions=[
                {
                    "id": 1,
                    "asset_id": 10,
                    "portfolio_id": 1,
                    "transaction_type": "dividend",
                    "quantity": 1.0,
                    "price": 0.09,
                    "total_amount": 0.09,
                    "fees": 0,
                    "tax": 0,
                    "currency": "EUR",  # EUR, not USD
                    "transaction_date": "2026-04-01",
                }
            ],
            assets=[
                {
                    "id": 10,
                    "symbol": "US0000000001",
                    "name": "Example Corp",
                    "asset_type": "stock",
                    "exchange": "Nasdaq",
                    "currency": "USD",
                }
            ],
            portfolios=[{"id": 1, "name": "MyInvestor"}],
        )
        sync.push(adapter)
        div_rows = written["Dividends"]
        data_row = div_rows[3]
        # [broker, name, type, search, exchange, date, time, action, amount, currency, ...]
        assert _fmt(data_row[9]) == "EUR"  # amount currency

    def test_bookings_pushed(self):
        sync = _make_sync()
        written = {}
        sync._write_sheet = lambda name, rows: written.update({name: rows})

        adapter = _make_db_adapter(
            portfolios=[{"id": 1, "name": "MyInvestor"}],
            bookings=[
                {
                    "id": 1,
                    "portfolio_id": 1,
                    "date": "2024-02-05",
                    "action": "Deposit",
                    "amount": 250.0,
                    "currency": "EUR",
                }
            ],
        )
        counts = sync.push(adapter)
        assert counts["bookings"] == 1
        bk_rows = written["Bookings"]
        data_row = bk_rows[3]
        assert _fmt(data_row[3]) == "Deposit"
        assert data_row[4] == pytest.approx(250.0)
        assert _fmt(data_row[5]) == "EUR"


# ---------------------------------------------------------------------------
# Sheet read range and broker mapping
# ---------------------------------------------------------------------------


class TestReadSheetRange:
    def test_range_is_a_valid_a1_range(self):
        """The range once ended in chr(ord('A') + 30) == '_', which Google rejects."""
        sync = _make_sync()
        values = sync._service.spreadsheets.return_value.values.return_value
        values.get.return_value.execute.return_value = {"values": [["x"]]}

        assert sync._read_sheet("Transactions") == [["x"]]
        rng = values.get.call_args.kwargs["range"]
        assert rng == "'Transactions'!A:AE"


def _push_adapter(broker_map_json):
    adapter = _make_db_adapter(
        transactions=[
            {
                "id": 1,
                "asset_id": 10,
                "portfolio_id": 2,
                "transaction_type": "buy",
                "quantity": 3.0,
                "price": 10.0,
                "total_amount": 30.0,
                "fees": 0,
                "tax": 0,
                "currency": "EUR",
                "transaction_date": "2024-08-27",
            },
            {
                "id": 2,
                "asset_id": 10,
                "portfolio_id": 2,
                "transaction_type": "dividend",
                "quantity": 1.0,
                "price": 2.0,
                "total_amount": 2.0,
                "fees": 0,
                "tax": 0,
                "currency": "EUR",
                "transaction_date": "2024-09-27",
            },
        ],
        assets=[
            {
                "id": 10,
                "symbol": "DE0000000001",
                "name": "Example Corp",
                "asset_type": "stock",
                "exchange": "XETRA Exchange",
                "currency": "EUR",
            }
        ],
        portfolios=[{"id": 2, "name": "Example Plan Bank"}],
        bookings=[
            {
                "id": 1,
                "portfolio_id": 2,
                "date": "2024-02-05",
                "action": "Deposit",
                "amount": 250.0,
                "currency": "EUR",
            }
        ],
    )
    adapter.get_setting.side_effect = lambda key: (
        broker_map_json if key == "pdt_broker_map" else None
    )
    return adapter


class TestBrokerMapping:
    def _sync(
        self,
        brokers=("Example Broker", "MyInvestor", *(f"Broker {i}" for i in range(30))),
    ):
        sync = _make_sync()
        written = {}
        sync._write_sheet = lambda name, rows: written.update({name: rows})
        sync._read_sheet = MagicMock(
            side_effect=lambda name: (
                [[b] for b in brokers] if name == "Brokers" else []
            )
        )
        return sync, written

    def test_push_writes_mapped_broker_everywhere(self):
        sync, written = self._sync()
        counts = sync.push(_push_adapter('{"Example Plan Bank": "Example Broker"}'))
        assert written["Transactions"][3][0] == "Example Broker"
        assert written["Dividends"][3][0] == "Example Broker"
        assert written["Bookings"][3][0] == "Example Broker"
        assert counts["warnings"] == []

    def test_push_warns_about_broker_pdt_does_not_list(self):
        sync, written = self._sync()
        counts = sync.push(_push_adapter(None))
        assert written["Transactions"][3][0] == "Example Plan Bank"
        assert len(counts["warnings"]) == 1
        assert "'Example Plan Bank'" in counts["warnings"][0]

    def test_push_skips_check_while_brokers_tab_loads(self):
        sync, _ = self._sync(brokers=("Bezig met laden... (Loading data…)",))
        counts = sync.push(_push_adapter(None))
        assert len(counts["warnings"]) == 1
        assert "hasn't loaded yet" in counts["warnings"][0]

    def test_push_warns_about_exchange_pdt_does_not_list(self):
        sync, _ = self._sync()
        exchanges = [[f"Exchange {i}"] for i in range(30)]
        brokers = [["Example Broker"], *([f"Broker {i}"] for i in range(30))]
        sync._read_sheet = MagicMock(
            side_effect=lambda name: (brokers if name == "Brokers" else exchanges)
        )
        counts = sync.push(_push_adapter('{"Example Plan Bank": "Example Broker"}'))
        assert len(counts["warnings"]) == 1
        assert "is not in PDT's exchange list" in counts["warnings"][0]

    def test_push_warns_when_brokers_tab_unreadable(self):
        sync, _ = self._sync()
        sync._read_sheet = MagicMock(side_effect=Exception("no such tab"))
        counts = sync.push(_push_adapter(None))
        assert counts["warnings"] == [
            "Could not read the Brokers tab to check broker names: no such tab"
        ]

    def test_pull_maps_pdt_broker_back_to_portfolio(self):
        sync = _make_sync()
        tx = _tx_rows()
        tx[3][0] = "example broker"
        book = _book_rows()
        book[3][0] = "Example Broker"
        sync._read_sheet = MagicMock(
            side_effect=lambda name: {
                "Transactions": tx,
                "Dividends": _div_rows(),
                "Bookings": book,
            }[name]
        )
        result = sync.pull(broker_map={"Example Plan Bank": "Example Broker"})
        assert result.transactions[0].broker == "Example Plan Bank"
        assert result.bookings[0].broker == "Example Plan Bank"
        # Unmapped brokers are left alone
        assert result.dividends[0].broker == "MyInvestor"


class TestPushExchangeRates:
    """Foreign-currency rows carry the rate that settles them in EUR."""

    _ASSET = {
        "id": 10,
        "symbol": "US0000000001",
        "name": "Example Corp",
        "asset_type": "stock",
        "exchange": "Nasdaq",
        "currency": "USD",
    }

    def _push(self, transactions, assets=None):
        sync = _make_sync()
        written = {}
        sync._write_sheet = lambda name, rows: written.update({name: rows})
        adapter = _make_db_adapter(
            transactions=transactions,
            assets=assets or [self._ASSET],
            portfolios=[{"id": 1, "name": "MyInvestor"}],
        )
        return sync.push(adapter), written

    def _tx(self, **over):
        row = {
            "id": 1,
            "asset_id": 10,
            "portfolio_id": 1,
            "transaction_type": "buy",
            "quantity": 2,
            "price": 50.0,
            "total_amount": 101.0,
            "fees": 1.0,
            "tax": 0,
            "currency": "USD",
            "transaction_date": "2026-01-05",
        }
        row.update(over)
        return row

    def test_usd_buy_gets_price_and_costs_rate(self):
        result, written = self._push([self._tx()])

        row = written["Transactions"][3]
        # 0.8 EUR per USD in the test table: 1.25 USD per EUR.
        assert row[10:13] == ["USD", 1.25, "EUR"]
        assert row[13:17] == [1.0, "USD", 1.25, "EUR"]
        # No tax leg, so no rate for it.
        assert row[17:21] == [None, None, None, None]
        assert not any("exchange rate" in w for w in result["warnings"])

    def test_eur_buy_gets_no_rate(self):
        _result, written = self._push([self._tx(currency="EUR")])

        row = written["Transactions"][3]
        assert row[10:13] == ["EUR", None, None]
        assert row[15:17] == [None, None]

    def test_usd_dividend_gets_amount_and_tax_rate(self):
        _result, written = self._push(
            [
                self._tx(
                    transaction_type="dividend",
                    quantity=1,
                    price=4.0,
                    total_amount=4.0,
                    tax=0.6,
                    fees=0,
                )
            ]
        )

        row = written["Dividends"][3]
        assert row[8:12] == [4.0, "USD", 1.25, "EUR"]
        assert row[12:16] == [0.6, "USD", 1.25, "EUR"]

    def test_missing_rate_is_a_warning(self):
        result, written = self._push([self._tx(currency="XXX")])

        assert written["Transactions"][3][11:13] == [None, None]
        assert any("without an exchange rate" in w for w in result["warnings"])
