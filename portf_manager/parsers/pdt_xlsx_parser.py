"""
Portfolio Dividend Tracker (PDT) XLSX import/export.

Handles the Google Sheets template format from app.portfoliodividendtracker.com.
The spreadsheet has three data sheets:
  - Transactions: buy/sell orders with costs and taxes
  - Dividends:    dividend payments
  - Bookings:     deposits and withdrawals

Each sheet uses a 3-row header block (machine keys, group labels, display labels)
followed by data rows starting at row 4.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field
from datetime import date, datetime, time
from typing import Any, Iterator, List, Optional, Tuple

from .pdt_brokers import load_broker_map, to_pdt
from .mintos_csv_parser import MINTOS_SYMBOL

logger = logging.getLogger(__name__)

try:
    import openpyxl
    from openpyxl import Workbook
    from openpyxl.worksheet.worksheet import Worksheet
except ImportError:  # pragma: no cover
    raise ImportError(
        "openpyxl is required for PDT XLSX support. "
        "Install it with: pip install openpyxl"
    )


# ---------------------------------------------------------------------------
# Data containers
# ---------------------------------------------------------------------------


@dataclass
class PDTTransaction:
    """A single buy/sell row from the PDT Transactions sheet."""

    broker: str
    name: str
    # 'Stock market', 'Crypto', 'Commodity'
    pdt_type: str
    # ISIN or ticker
    search: str
    exchange: str
    date: date
    # 'Buy' or 'Sell'
    action: str
    # quantity
    amount: float
    price: float
    price_currency: str
    price_exchange_rate: Optional[float] = None
    price_exchange_rate_currency: Optional[str] = None
    costs: Optional[float] = None
    costs_currency: Optional[str] = None
    costs_exchange_rate: Optional[float] = None
    costs_exchange_rate_currency: Optional[str] = None
    tax: Optional[float] = None
    tax_currency: Optional[str] = None
    tax_exchange_rate: Optional[float] = None
    tax_exchange_rate_currency: Optional[str] = None


@dataclass
class PDTDividend:
    """A single row from the PDT Dividends sheet."""

    broker: str
    name: str
    pdt_type: str
    search: str
    exchange: str
    date: date
    # 'Cash', 'Stock', 'Staking'
    action: str
    amount: float
    amount_currency: str
    amount_exchange_rate: Optional[float] = None
    amount_exchange_rate_currency: Optional[str] = None
    tax: Optional[float] = None
    tax_currency: Optional[str] = None
    tax_exchange_rate: Optional[float] = None
    tax_exchange_rate_currency: Optional[str] = None
    costs: Optional[float] = None
    costs_currency: Optional[str] = None
    costs_exchange_rate: Optional[float] = None
    costs_exchange_rate_currency: Optional[str] = None


@dataclass
class PDTBooking:
    """A single row from the PDT Bookings sheet."""

    broker: str
    date: date
    # 'Deposit', 'Withdrawal'
    action: str
    amount: float
    currency: str


@dataclass
class PDTParseResult:
    """Aggregated result of parsing a PDT XLSX file."""

    transactions: List[PDTTransaction] = field(default_factory=list)
    dividends: List[PDTDividend] = field(default_factory=list)
    bookings: List[PDTBooking] = field(default_factory=list)
    # (sheet, reason)
    skipped: List[Tuple[str, str]] = field(default_factory=list)


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------

_ETF_KEYWORDS = re.compile(
    r"\bETF\b|UCITS|INDEX\s+FUND|FUND\b|TRUST\b|\bISHARES\b", re.IGNORECASE
)


def _detect_asset_type(name: str, pdt_type: str) -> str:
    """Map a PDT effect type + name to our internal asset_type string."""
    pt = pdt_type.lower()
    if pt == "crypto":
        return "crypto"
    if pt == "commodity":
        return "commodity"
    # 'Stock market' — heuristic on name
    if _ETF_KEYWORDS.search(name):
        return "etf"
    return "stock"


def _pdt_action_to_tx_type(action: str) -> Optional[str]:
    """Convert a PDT transaction-action to our transaction_type."""
    mapping = {"buy": "buy", "sell": "sell"}
    return mapping.get(action.lower())


def _tx_type_to_pdt_action(tx_type: str) -> Optional[str]:
    """Convert our transaction_type to a PDT transaction-action."""
    mapping = {"buy": "Buy", "sell": "Sell"}
    return mapping.get(tx_type.lower())


def _asset_type_to_pdt_type(asset_type: str) -> str:
    """Convert our asset_type to a PDT effect type string."""
    mapping = {
        "stock": "Stock market",
        "etf": "Stock market",
        "index": "Stock market",
        "mutual_fund": "Stock market",
        "bond": "Stock market",
        "crypto": "Crypto",
        "commodity": "Commodity",
        "cash": "Stock market",
    }
    return mapping.get(asset_type.lower(), "Stock market")


def _to_date(value: Any) -> Optional[date]:
    """Coerce a cell value to a date object."""
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        for fmt in ("%Y-%m-%d", "%d/%m/%Y", "%m/%d/%Y"):
            try:
                return datetime.strptime(value.strip(), fmt).date()
            except ValueError:
                pass
    return None


def _float_or_none(value: Any) -> Optional[float]:
    if value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _str_or_none(value: Any) -> Optional[str]:
    if value is None:
        return None
    s = str(value).strip()
    return s if s else None


def _iter_data_rows(
    ws: Worksheet, n_header_rows: int = 3
) -> Iterator[Tuple[int, tuple]]:
    """Yield (row_number, values_tuple) for data rows, skipping header rows."""
    for row_idx, row in enumerate(ws.iter_rows(values_only=True), start=1):
        if row_idx <= n_header_rows:
            continue
        # Skip completely empty rows
        if all(v is None for v in row):
            continue
        yield row_idx, row


# ---------------------------------------------------------------------------
# Parser
# ---------------------------------------------------------------------------


class PDTXLSXParser:
    """Parses a Portfolio Dividend Tracker v2 XLSX file into structured data."""

    def parse(self, file_path: str) -> PDTParseResult:
        """
        Parse all relevant sheets from a PDT XLSX file.

        Args:
            file_path: Path to the .xlsx file.

        Returns:
            PDTParseResult containing all parsed rows and any skipped entries.
        """
        wb = openpyxl.load_workbook(file_path, data_only=True)
        result = PDTParseResult()

        # Prefer the canonical sheet names; fall back to first match by prefix
        tx_sheet = self._get_sheet(wb, "Transactions")
        div_sheet = self._get_sheet(wb, "Dividends")
        book_sheet = self._get_sheet(wb, "Bookings")

        if tx_sheet:
            self._parse_transactions(tx_sheet, result)
        if div_sheet:
            self._parse_dividends(div_sheet, result)
        if book_sheet:
            self._parse_bookings(book_sheet, result)

        return result

    def _get_sheet(self, wb: Workbook, name: str) -> Optional[Worksheet]:
        if name in wb.sheetnames:
            return wb[name]
        return None

    def _parse_transactions(self, ws: Worksheet, result: PDTParseResult) -> None:
        for row_idx, row in _iter_data_rows(ws):
            # Column order (0-indexed):
            # 0:broker 1:name 2:type 3:search 4:exchange 5:date 6:time
            # 7:action 8:amount 9:price 10:price-cur 11:price-xr 12:price-xr-cur
            # 13:costs 14:costs-cur 15:costs-xr 16:costs-xr-cur
            # 17:tax 18:tax-cur 19:tax-xr 20:tax-xr-cur
            try:
                broker = _str_or_none(row[0])
                name = _str_or_none(row[1])
                pdt_type = _str_or_none(row[2]) or "Stock market"
                search = _str_or_none(row[3]) or ""
                exchange = _str_or_none(row[4]) or ""
                tx_date = _to_date(row[5])
                action = _str_or_none(row[7])
                amount = _float_or_none(row[8])
                price = _float_or_none(row[9])
                price_currency = _str_or_none(row[10])

                if (
                    not all([broker, name, tx_date, action, price_currency])
                    or amount is None
                    or price is None
                ):
                    result.skipped.append(
                        ("Transactions", f"Row {row_idx}: missing required fields")
                    )
                    continue

                result.transactions.append(
                    PDTTransaction(
                        broker=broker,
                        name=name,
                        pdt_type=pdt_type,
                        search=search,
                        exchange=exchange,
                        date=tx_date,
                        action=action,
                        amount=amount,
                        price=price,
                        price_currency=price_currency,
                        price_exchange_rate=(
                            _float_or_none(row[11]) if len(row) > 11 else None
                        ),
                        price_exchange_rate_currency=(
                            _str_or_none(row[12]) if len(row) > 12 else None
                        ),
                        costs=_float_or_none(row[13]) if len(row) > 13 else None,
                        costs_currency=_str_or_none(row[14]) if len(row) > 14 else None,
                        costs_exchange_rate=(
                            _float_or_none(row[15]) if len(row) > 15 else None
                        ),
                        costs_exchange_rate_currency=(
                            _str_or_none(row[16]) if len(row) > 16 else None
                        ),
                        tax=_float_or_none(row[17]) if len(row) > 17 else None,
                        tax_currency=_str_or_none(row[18]) if len(row) > 18 else None,
                        tax_exchange_rate=(
                            _float_or_none(row[19]) if len(row) > 19 else None
                        ),
                        tax_exchange_rate_currency=(
                            _str_or_none(row[20]) if len(row) > 20 else None
                        ),
                    )
                )
            except Exception as e:
                result.skipped.append(("Transactions", f"Row {row_idx}: {e}"))

    def _parse_dividends(self, ws: Worksheet, result: PDTParseResult) -> None:
        for row_idx, row in _iter_data_rows(ws):
            # 0:broker 1:name 2:type 3:search 4:exchange 5:date 6:time
            # 7:action 8:amount 9:amount-cur 10:amount-xr 11:amount-xr-cur
            # 12:tax 13:tax-cur 14:tax-xr 15:tax-xr-cur
            # 16:costs 17:costs-cur 18:costs-xr 19:costs-xr-cur
            try:
                broker = _str_or_none(row[0])
                name = _str_or_none(row[1])
                pdt_type = _str_or_none(row[2]) or "Stock market"
                search = _str_or_none(row[3]) or ""
                exchange = _str_or_none(row[4]) or ""
                tx_date = _to_date(row[5])
                action = _str_or_none(row[7])
                amount = _float_or_none(row[8])
                amount_currency = _str_or_none(row[9])

                if (
                    not all([broker, name, tx_date, action, amount_currency])
                    or amount is None
                ):
                    result.skipped.append(
                        ("Dividends", f"Row {row_idx}: missing required fields")
                    )
                    continue

                result.dividends.append(
                    PDTDividend(
                        broker=broker,
                        name=name,
                        pdt_type=pdt_type,
                        search=search,
                        exchange=exchange,
                        date=tx_date,
                        action=action,
                        amount=amount,
                        amount_currency=amount_currency,
                        amount_exchange_rate=(
                            _float_or_none(row[10]) if len(row) > 10 else None
                        ),
                        amount_exchange_rate_currency=(
                            _str_or_none(row[11]) if len(row) > 11 else None
                        ),
                        tax=_float_or_none(row[12]) if len(row) > 12 else None,
                        tax_currency=_str_or_none(row[13]) if len(row) > 13 else None,
                        tax_exchange_rate=(
                            _float_or_none(row[14]) if len(row) > 14 else None
                        ),
                        tax_exchange_rate_currency=(
                            _str_or_none(row[15]) if len(row) > 15 else None
                        ),
                        costs=_float_or_none(row[16]) if len(row) > 16 else None,
                        costs_currency=_str_or_none(row[17]) if len(row) > 17 else None,
                        costs_exchange_rate=(
                            _float_or_none(row[18]) if len(row) > 18 else None
                        ),
                        costs_exchange_rate_currency=(
                            _str_or_none(row[19]) if len(row) > 19 else None
                        ),
                    )
                )
            except Exception as e:
                result.skipped.append(("Dividends", f"Row {row_idx}: {e}"))

    def _parse_bookings(self, ws: Worksheet, result: PDTParseResult) -> None:
        for row_idx, row in _iter_data_rows(ws):
            # 0:broker 1:date 2:time 3:action 4:amount 5:currency
            try:
                broker = _str_or_none(row[0])
                tx_date = _to_date(row[1])
                action = _str_or_none(row[3])
                amount = _float_or_none(row[4])
                currency = _str_or_none(row[5])

                if not all([broker, tx_date, action, amount, currency]):
                    result.skipped.append(
                        ("Bookings", f"Row {row_idx}: missing required fields")
                    )
                    continue

                result.bookings.append(
                    PDTBooking(
                        broker=broker,
                        date=tx_date,
                        action=action,
                        amount=amount,
                        currency=currency,
                    )
                )
            except Exception as e:
                result.skipped.append(("Bookings", f"Row {row_idx}: {e}"))


# ---------------------------------------------------------------------------
# Exporter
# ---------------------------------------------------------------------------

# 3-row header block for the Transactions sheet
_TX_HEADER_ROW1 = [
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
    "transaction-price-exchange-rate",
    "transaction-price-exchange-rate-currency",
    "transaction-costs",
    "transaction-costs-currency",
    "transaction-costs-exchange-rate",
    "transaction-costs-exchange-rate-currency",
    "transaction-tax",
    "transaction-tax-currency",
    "transaction-tax-exchange-rate",
    "transaction-tax-exchange-rate-currency",
]
_TX_HEADER_ROW2 = [
    None,
    "Effect",
    None,
    None,
    None,
    "Transaction",
    None,
    None,
    None,
    "Transaction price",
    None,
    None,
    None,
    "Transaction cost",
    None,
    None,
    None,
    "Transaction tax",
    None,
    None,
    None,
]
_TX_HEADER_ROW3 = [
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
    "Currency from",
    "Exchange rate",
    "Currency to",
    "Value",
    "Currency from",
    "Exchange rate",
    "Currency to",
    "Value",
    "Currency from",
    "Exchange rate",
    "Currency to",
]

# 3-row header block for the Dividends sheet
_DIV_HEADER_ROW1 = [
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
    "dividend-amount-exchange-rate",
    "dividend-amount-exchange-rate-currency",
    "dividend-tax",
    "dividend-tax-currency",
    "dividend-tax-exchange-rate",
    "dividend-tax-exchange-rate-currency",
    "dividend-costs",
    "dividend-costs-currency",
    "dividend-costs-exchange-rate",
    "dividend-costs-exchange-rate-currency",
]
_DIV_HEADER_ROW2 = [
    None,
    "Effect",
    None,
    None,
    None,
    "Dividend",
    None,
    None,
    "Dividend amount",
    None,
    None,
    None,
    "Dividend tax",
    None,
    None,
    None,
    "Dividend cost",
    None,
    None,
    None,
]
_DIV_HEADER_ROW3 = [
    "Broker",
    "Name",
    "Type",
    "Search",
    "Exchange",
    "Date",
    "Time",
    "Action",
    "Amount",
    "Currency from",
    "Exchange rate",
    "Currency to",
    "Value",
    "Currency from",
    "Exchange rate",
    "Currency to",
    "Value",
    "Currency from",
    "Exchange rate",
    "Currency to",
]

# 3-row header block for the Bookings sheet
_BOOK_HEADER_ROW1 = [
    "broker",
    "date",
    "time",
    "booking-action",
    "booking-amount",
    "booking-amount-currency",
]
_BOOK_HEADER_ROW2 = [None, "Booking", None, None, "Booking amount", None]
# PDT template uses a single space for the broker display label in Bookings
_BOOK_HEADER_ROW3 = [" ", "Date", "Time", "Action", "Value", "Currency"]

# 3-row header block for the Expenses sheet
_EXP_HEADER_ROW1 = [
    "broker",
    "date",
    "time",
    "description",
    "expense-amount",
    "expense-amount-currency",
    "expense-amount-exchange-rate",
    "expense-amount-exchange-rate-currency",
]
_EXP_HEADER_ROW2 = [None, "Expense", None, None, "Expense amount", None, None, None]
_EXP_HEADER_ROW3 = [
    "Broker",
    "Date",
    "Time",
    "Description",
    "Value",
    "Currency from",
    "Exchange rate",
    "Currency to",
]

# PDT Settings sheet — version and API base URL
_PDT_SETTINGS_VERSION = 2.0
_PDT_SETTINGS_URL = "https://beta.portfoliodividendtracker.com/api/import/data"


_ISIN_EXCHANGE_FALLBACK: dict = {
    "US": "Nasdaq",
    "DE": "XETRA Exchange",
    "GB": "London Stock Exchange",
    "FR": "Euronext Paris",
    "NL": "Euronext Amsterdam",
    "BE": "Euronext Brussels",
}

# Exchange names pfm stores that PDT's import rejects ("Geselecteerde Exchange
# is ongeldig"), mapped to the name in PDT's Exchanges tab. Keys are lower case.
_PDT_EXCHANGE_ALIASES: dict = {
    "milan": "Borsa Italiana",
    "mil": "Borsa Italiana",
    "borsa italiana milan": "Borsa Italiana",
    "xetra": "XETRA Exchange",
    "xetr": "XETRA Exchange",
    "ger": "XETRA Exchange",
    "frankfurt": "Frankfurt Exchange",
    "fra": "Frankfurt Exchange",
    "amsterdam": "Euronext Amsterdam",
    "ams": "Euronext Amsterdam",
    "paris": "Euronext Paris",
    "epa": "Euronext Paris",
    "brussels": "Euronext Brussels",
    "lisbon": "Euronext Lisbon",
    "dublin": "Euronext Dublin",
    "london": "London Stock Exchange",
    "lse": "London Stock Exchange",
    "madrid": "Bolsa de Madrid",
    "bme": "Bolsa de Madrid",
    "nyse": "New York Stock Exchange",
    "nasdaq": "Nasdaq",
    "nms": "Nasdaq",
    "copenhagen": "Copenhagen Exchange",
    "stockholm": "Stockholm Exchange",
    "swiss": "SIX Swiss Exchange",
    "six": "SIX Swiss Exchange",
}


def _pdt_exchange(
    exchange: Optional[str],
    asset_type: str,
    symbol: Optional[str] = None,
) -> str:
    """Return the PDT-canonical exchange value for a given asset type.

    Crypto assets get the literal exchange "Crypto"; commodity assets an empty
    one. Bonds get the literal "Bonds" the same way. Mutual funds must have the literal exchange value "Funds" — PDT's Google
    Sheets import docs (help.portfoliodividendtracker.com/article/126) say
    "wanneer de transactie gaat om een fund type, selecteer dan de beurs
    'Funds'" (for a fund-type transaction, select the exchange "Funds").
    Without it, PDT can't tell it should search its fund catalog for the
    ISIN and the row lands in the import review as an unresolved suggestion
    even though the ISIN itself is valid. When exchange is None for a
    stock/ETF/index with an ISIN symbol, infer a reasonable default from the
    ISIN country prefix to avoid PDT validation errors.
    """
    # Coins go on PDT's "Crypto" exchange (in its Exchanges tab). Exported
    # empty, every coin except BTC (exported as a stock on "Crypto") landed in
    # the import review as an unmatched suggestion (2026-12-04).
    if asset_type.lower() == "crypto":
        return "Crypto"
    if asset_type.lower() == "commodity":
        return ""
    if asset_type.lower() == "mutual_fund":
        return "Funds"
    # Bonds likewise go on PDT's "Bonds" exchange (in its Exchanges tab);
    # left empty, PDT's import asks to pick an exchange for every bond
    if asset_type.lower() == "bond":
        return "Bonds"
    if exchange:
        return _PDT_EXCHANGE_ALIASES.get(exchange.strip().lower(), exchange)
    # Try to infer from ISIN country prefix (first 2 chars)
    if symbol and len(symbol) == 12 and symbol[:2].isalpha():
        prefix = symbol[:2].upper()
        inferred = _ISIN_EXCHANGE_FALLBACK.get(prefix)
        if inferred:
            return inferred
    return ""


# pfm-only assets that stand for no real security: PDT can't look them up,
# and every row would stop its import as "Onbekend effect"
_PDT_SKIP_SYMBOLS = frozenset({MINTOS_SYMBOL})


def _pdt_exports_asset(asset: dict) -> bool:
    """Return whether an asset's rows belong in a PDT export.

    Args:
        asset: The asset record.

    Returns:
        False for a synthetic pfm asset (the Mintos P2P pool), else True.
    """
    return str(asset.get("symbol") or "").upper() not in _PDT_SKIP_SYMBOLS


# The currency every pfm broker account settles in. A trade in another
# currency is exported with a rate into this one.
PDT_SETTLEMENT_CURRENCY = "EUR"


def _historic_fx(db: Any, currency: str, on: date) -> Tuple[float, bool]:
    """EUR per unit of *currency* on a day, and whether it is only today's rate.

    The one network-backed call of the PDT exporters; tests replace it.
    """
    from portf_manager import market

    return market.get_fx_eur_on(db, currency, on)


def _pdt_exchange_rate(
    db: Any, currency: Optional[str], day: Any
) -> Tuple[Optional[float], bool]:
    """The rate PDT needs to settle a foreign-currency amount in EUR.

    PDT keeps one cash balance per currency. A buy in USD without a rate is
    paid from USD cash, which the brokers pfm tracks never hold: every trade
    there is settled in EUR. Exported without a rate, each foreign trade left
    PDT with a negative USD, GBP or SEK balance and an exchange loss on it.

    PDT's convention is units of the amount's currency per 1 EUR, so the
    converted amount is ``amount / rate``.

    Args:
        db: Database handle (historical FX cache).
        currency: The amount's currency.
        day: The trade date (date, datetime or ``YYYY-MM-DD`` text).

    Returns:
        ``(rate, approximate)``. ``(None, False)`` for EUR or no currency: no
        rate is needed. ``(None, True)`` when no rate could be found.
        ``approximate`` with a rate means it is not the trade date's rate.
    """
    raw = (currency or "").strip()
    if not raw or raw.upper() == PDT_SETTLEMENT_CURRENCY:
        return None, False
    # pence: 100 to the pound
    pence = raw == "GBp" or raw.upper() == "GBX"
    code = "GBP" if pence else raw.upper()
    try:
        if isinstance(day, datetime):
            on = day.date()
        elif isinstance(day, date):
            on = day
        else:
            on = date.fromisoformat(str(day)[:10])
        eur_per_unit, stale = _historic_fx(db, code, on)
    except Exception as e:  # noqa: BLE001
        logger.warning("No exchange rate for %s on %s: %s", code, day, e)
        return None, True
    if not eur_per_unit or eur_per_unit <= 0:
        return None, True
    rate = (100.0 if pence else 1.0) / float(eur_per_unit)
    return round(rate, 8), bool(stale)


class PDTRateBook:
    """Looks up export rates and counts the ones that are absent or rough."""

    def __init__(self, db: Any) -> None:
        self._db = db
        self._memo: dict = {}
        self.missing = 0
        self.approximate = 0

    def rate(self, currency: Optional[str], day: Any) -> Optional[float]:
        """Rate for one exported row, counted once per row."""
        key = ((currency or "").strip(), str(day)[:10])
        if key not in self._memo:
            self._memo[key] = _pdt_exchange_rate(self._db, currency, day)
        rate, rough = self._memo[key]
        if rate is None and rough:
            self.missing += 1
        elif rough:
            self.approximate += 1
        return rate

    def warnings(self) -> List[str]:
        """Sentences for the export result."""
        return pdt_rate_warnings(self.missing, self.approximate)


def _rate_cells(rate: Optional[float], present: Any = True) -> Tuple[Any, Any]:
    """The (rate, rate currency) cells of one leg; empty without a rate or leg."""
    if rate is None or not present:
        return None, None
    return rate, PDT_SETTLEMENT_CURRENCY


def pdt_rate_warnings(missing: int, approximate: int) -> List[str]:
    """Sentences for the export result about rates that are absent or rough."""
    out = []
    if missing:
        out.append(
            f"{missing} foreign-currency row(s) went out without an exchange "
            "rate (none could be found): PDT will book them against a cash "
            "balance in that currency."
        )
    if approximate:
        out.append(
            f"{approximate} foreign-currency row(s) carry today's exchange "
            "rate, not the trade date's (no history for that day)."
        )
    return out


def _pdt_bond_quantity_price(
    asset_type: str,
    quantity: Optional[float],
    price: Optional[float],
) -> Tuple[Optional[float], Optional[float]]:
    """Rescale a bond transaction's quantity/price to PDT's percent-of-par convention.

    pfm stores bond positions par-priced — 1 unit = 1 currency unit of
    principal, price pinned at 1.0 (see the Mintos parser notes in
    CLAUDE.md). PDT prices a real market-traded bond it recognizes in its
    own catalog as percent-of-par against a 100-nominal lot (quantity =
    nominal / 100, price = percent of par) — feeding it our raw
    par-convention numbers unscaled makes PDT compute quantity * price
    directly against its live market price and wildly overstate the
    position (confirmed against a real Mintos Bonds-sleeve holding: PDT
    valued [redacted] nominal at a its live price as [redacted] —
    100x the correct [redacted]). Total invested (quantity * price) is
    unchanged by the rescale, so cost basis still imports correctly either
    way; only PDT's live-priced valuation was wrong before this.
    """
    if asset_type.lower() != "bond" or quantity is None or price is None:
        return quantity, price
    return quantity / 100, price * 100


class PDTXLSXExporter:
    """Exports portfolio data to the PDT v2 XLSX format."""

    _broker_map: dict = {}
    _rates: Any = None

    def export(
        self,
        db_adapter: Any,
        output_path: str,
        portfolio_id: Optional[int] = None,
    ) -> None:
        """
        Export all transactions and dividends to a PDT-compatible XLSX file.

        Args:
            db_adapter: DatabaseAdapter providing access to transactions and assets.
            output_path: Destination .xlsx file path.
            portfolio_id: If given, export only transactions from this portfolio.
        """
        # Portfolio names PDT doesn't list are written as their mapped broker
        self._broker_map = load_broker_map(db_adapter)
        self._rates = PDTRateBook(db_adapter)
        wb = Workbook()
        # remove default blank sheet
        wb.remove(wb.active)

        self._write_transactions_sheet(wb, db_adapter, portfolio_id)
        self._write_dividends_sheet(wb, db_adapter, portfolio_id)
        self._write_bookings_sheet(wb, db_adapter, portfolio_id)
        self._write_expenses_sheet(wb)
        self._write_settings_sheet(wb)

        wb.save(output_path)

    def _get_transactions(self, db_adapter: Any, portfolio_id: Optional[int]) -> list:
        if portfolio_id is not None:
            return db_adapter.get_transactions_by_portfolio(portfolio_id)
        return db_adapter.get_all_transactions()

    def _write_transactions_sheet(
        self, wb: Workbook, db_adapter: Any, portfolio_id: Optional[int]
    ) -> None:
        ws = wb.create_sheet("Transactions")
        ws.append(_TX_HEADER_ROW1)
        ws.append(_TX_HEADER_ROW2)
        ws.append(_TX_HEADER_ROW3)

        all_tx = self._get_transactions(db_adapter, portfolio_id)
        for tx in all_tx:
            tx_type = tx.get("transaction_type", "")
            pdt_action = _tx_type_to_pdt_action(tx_type)
            if pdt_action is None:
                # skip dividend / split / transfer rows
                continue

            asset = db_adapter.get_asset(tx["asset_id"])
            if not asset or not _pdt_exports_asset(asset):
                continue

            broker = self._resolve_broker(db_adapter, tx)
            asset_type = asset.get("asset_type", "stock")
            pdt_type = _asset_type_to_pdt_type(asset_type)
            tx_date = tx.get("transaction_date")
            if isinstance(tx_date, str):
                try:
                    tx_date = datetime.strptime(tx_date, "%Y-%m-%d").date()
                except ValueError:
                    pass

            fees = tx.get("fees") or 0
            tax = tx.get("tax") or 0
            # tx["currency"] is COALESCE(t.currency, a.currency) — correct per transaction
            currency = tx.get("currency") or asset.get("currency", "EUR")
            rate = self._rates.rate(currency, tx.get("transaction_date"))
            exchange = _pdt_exchange(
                asset.get("exchange"), asset_type, asset.get("symbol")
            )
            quantity, price = _pdt_bond_quantity_price(
                asset_type, tx.get("quantity"), tx.get("price")
            )

            ws.append(
                [
                    broker,
                    asset.get("name", ""),
                    pdt_type,
                    asset.get("symbol", ""),
                    exchange,
                    tx_date,
                    time(0, 0),
                    pdt_action,
                    quantity,
                    price,
                    currency,
                    *_rate_cells(rate),
                    fees if fees else None,
                    currency if fees else None,
                    *_rate_cells(rate, fees),
                    tax if tax else None,
                    currency if tax else None,
                    *_rate_cells(rate, tax),
                ]
            )

    def _write_dividends_sheet(
        self, wb: Workbook, db_adapter: Any, portfolio_id: Optional[int]
    ) -> None:
        ws = wb.create_sheet("Dividends")
        ws.append(_DIV_HEADER_ROW1)
        ws.append(_DIV_HEADER_ROW2)
        ws.append(_DIV_HEADER_ROW3)

        all_tx = self._get_transactions(db_adapter, portfolio_id)
        for tx in all_tx:
            if tx.get("transaction_type") != "dividend":
                continue

            asset = db_adapter.get_asset(tx["asset_id"])
            if not asset or not _pdt_exports_asset(asset):
                continue

            broker = self._resolve_broker(db_adapter, tx)
            asset_type = asset.get("asset_type", "stock")
            pdt_type = _asset_type_to_pdt_type(asset_type)
            tx_date = tx.get("transaction_date")
            if isinstance(tx_date, str):
                try:
                    tx_date = datetime.strptime(tx_date, "%Y-%m-%d").date()
                except ValueError:
                    pass

            # tx["currency"] is COALESCE(t.currency, a.currency) — correct per transaction
            currency = tx.get("currency") or asset.get("currency", "EUR")
            rate = self._rates.rate(currency, tx.get("transaction_date"))
            # total_amount is the dividend received; price*quantity may also work
            dividend_amount = tx.get("total_amount") or (
                (tx.get("price") or 0) * (tx.get("quantity") or 1)
            )
            tax = tx.get("tax") or 0
            exchange = _pdt_exchange(
                asset.get("exchange"), asset_type, asset.get("symbol")
            )

            ws.append(
                [
                    broker,
                    asset.get("name", ""),
                    pdt_type,
                    asset.get("symbol", ""),
                    exchange,
                    tx_date,
                    time(10, 0),
                    "Cash",
                    dividend_amount,
                    currency,
                    *_rate_cells(rate),
                    tax if tax else None,
                    currency if tax else None,
                    *_rate_cells(rate, tax),
                    None,
                    None,
                    None,
                    None,
                ]
            )

    def _write_bookings_sheet(
        self, wb: Workbook, db_adapter: Any, portfolio_id: Optional[int]
    ) -> None:
        ws = wb.create_sheet("Bookings")
        ws.append(_BOOK_HEADER_ROW1)
        ws.append(_BOOK_HEADER_ROW2)
        ws.append(_BOOK_HEADER_ROW3)

        try:
            bookings = db_adapter.get_all_bookings(portfolio_id)
        except Exception:
            bookings = []

        for bk in bookings:
            broker = ""
            pid = bk.get("portfolio_id")
            if pid:
                portfolio = db_adapter.get_portfolio(pid)
                if portfolio:
                    broker = to_pdt(portfolio.get("name", ""), self._broker_map)

            bk_date = bk.get("date")
            if isinstance(bk_date, str):
                try:
                    bk_date = datetime.strptime(bk_date, "%Y-%m-%d").date()
                except ValueError:
                    pass

            ws.append(
                [
                    broker,
                    bk_date,
                    time(9, 0),
                    bk.get("action", "Deposit"),
                    bk.get("amount"),
                    bk.get("currency", "EUR"),
                ]
            )

    def _write_expenses_sheet(self, wb: Workbook) -> None:
        ws = wb.create_sheet("Expenses")
        ws.append(_EXP_HEADER_ROW1)
        ws.append(_EXP_HEADER_ROW2)
        ws.append(_EXP_HEADER_ROW3)

    def _write_settings_sheet(self, wb: Workbook) -> None:
        ws = wb.create_sheet("Settings")
        ws.append(["Version", "URL"])
        ws.append([_PDT_SETTINGS_VERSION, _PDT_SETTINGS_URL])

    def _resolve_broker(self, db_adapter: Any, tx: dict) -> str:
        """Return portfolio name as broker, or empty string if none."""
        portfolio_id = tx.get("portfolio_id")
        if portfolio_id:
            data = db_adapter.get_portfolio(portfolio_id)
            if data:
                return to_pdt(data.get("name", ""), self._broker_map)
        return ""


# ---------------------------------------------------------------------------
# Convenience functions
# ---------------------------------------------------------------------------


def parse_pdt_xlsx(file_path: str) -> PDTParseResult:
    """Parse a PDT XLSX file and return structured data."""
    return PDTXLSXParser().parse(file_path)


def export_pdt_xlsx(
    db_adapter: Any,
    output_path: str,
    portfolio_id: Optional[int] = None,
) -> None:
    """Export portfolio data to a PDT-compatible XLSX file."""
    PDTXLSXExporter().export(db_adapter, output_path, portfolio_id)
