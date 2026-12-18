"""Push pfm data straight to Portfolio Dividend Tracker through its REST API.

The Google Sheets route writes a sheet that PDT then imports, so a bad row
only shows in PDT's import review. This module talks to PDT directly: it
compares what pfm holds with what PDT holds and creates only what is missing.

How a pfm row is recognised in PDT, in this order:

1. a stored link (``pdt_api_links`` setting: pfm id -> PDT id);
2. the ``externalId`` the row was created with (``pfm-<kind>-<id>``);
3. the same content (broker, security, date, amounts). This is how rows that
   reached PDT through the sheet import are taken over, once.

Nothing in PDT is ever updated or deleted here. A row that changed in pfm
after it was pushed, and a PDT row pfm does not know, are only reported.
"""

import json
import logging
import os
import time
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

from portf_manager.parsers.pdt_brokers import load_broker_map, to_pdt
from portf_manager.parsers.pdt_xlsx_parser import (
    PDT_SETTLEMENT_CURRENCY,
    PDTRateBook,
    _pdt_bond_quantity_price,
    _pdt_exchange,
    _pdt_exports_asset,
)

logger = logging.getLogger(__name__)

API_BASE = "https://api.portfoliodividendtracker.com/v1"
TOKEN_ENV = "PDT_API_TOKEN"

# app_settings keys
SYMBOL_MAP_KEY = "pdt_symbol_quotes"
LINKS_KEY = "pdt_api_links"

KINDS = ("transaction", "dividend", "booking")
_PATHS = {
    "transaction": "/transactions",
    "dividend": "/dividends",
    "booking": "/bookings",
}
# PDT's batch endpoints take at most 500 items and are all-or-nothing
_BATCH_SIZE = 500
# The Sheets push writes these times; kept so both routes store the same rows
_TIMES = {"transaction": "00:00:00", "dividend": "10:00:00", "booking": "09:00:00"}
# pfm stores pounds, PDT quotes London listings in pence
_SUB_UNITS = {"GBX": ("GBP", Decimal(100)), "GBp": ("GBP", Decimal(100))}


class PDTApiError(Exception):
    """A PDT API call failed.

    Attributes:
        status: HTTP status, 0 when no response arrived.
        code: PDT's stable ``error.code``, or a local one.
        details: PDT's ``error.details`` object.
    """

    def __init__(
        self,
        message: str,
        status: int = 0,
        code: str = "",
        details: Optional[dict] = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.details = details or {}

    @property
    def force_available(self) -> bool:
        """Whether PDT says the same request passes with ``force``."""
        return bool(self.details.get("forceAvailable"))

    def lines(self) -> List[str]:
        """Return PDT's field errors and warnings as plain sentences."""
        out: List[str] = []
        errors = self.details.get("errors")
        if isinstance(errors, dict):
            for key, msgs in errors.items():
                text = "; ".join(msgs) if isinstance(msgs, list) else str(msgs)
                out.append(f"{key}: {text}")
        warnings = self.details.get("warnings")
        if isinstance(warnings, list):
            out.extend(str(w) for w in warnings)
        elif isinstance(warnings, dict):
            out.extend(f"{k}: {v}" for k, v in warnings.items())
        return out


class PDTApiClient:
    """Minimal PDT REST client: bearer token, JSON, pagination, one 429 retry."""

    def __init__(
        self,
        token: str,
        base_url: str = API_BASE,
        session: Any = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        if session is None:
            import requests

            session = requests.Session()
        self._token = token
        self._base = base_url.rstrip("/")
        self._session = session
        self._sleep = sleep

    def request(
        self,
        method: str,
        path: str,
        params: Optional[dict] = None,
        body: Optional[dict] = None,
    ) -> dict:
        """Send one request and return the decoded JSON body.

        Raises:
            PDTApiError: On a transport failure or any non-2xx answer.
        """
        headers = {
            "Authorization": f"Bearer {self._token}",
            "Accept": "application/json",
            "User-Agent": "pfm-pdt-sync",
        }
        for attempt in (1, 2):
            try:
                resp = self._session.request(
                    method,
                    self._base + path,
                    params=params,
                    json=body,
                    headers=headers,
                    timeout=60,
                )
            except Exception as e:
                raise PDTApiError(f"PDT API not reachable: {e}", code="NETWORK") from e
            if resp.status_code == 429 and attempt == 1:
                try:
                    wait = float(resp.headers.get("Retry-After", "5"))
                except ValueError:
                    wait = 5.0
                self._sleep(min(max(wait, 1.0), 60.0))
                continue
            break
        if 200 <= resp.status_code < 300:
            if resp.status_code == 204 or not resp.content:
                return {}
            try:
                return resp.json()
            except ValueError as e:
                raise PDTApiError(
                    "PDT API sent a reply that is not JSON",
                    status=resp.status_code,
                    code="BAD_REPLY",
                ) from e
        try:
            err = (resp.json() or {}).get("error") or {}
        except ValueError:
            err = {}
        raise PDTApiError(
            err.get("message") or f"PDT API answered HTTP {resp.status_code}",
            status=resp.status_code,
            code=err.get("code") or "",
            details=err.get("details") if isinstance(err.get("details"), dict) else {},
        )

    def get(self, path: str, **params: Any) -> dict:
        """GET one resource."""
        return self.request("GET", path, params=params or None)

    def list_all(self, path: str, **params: Any) -> List[dict]:
        """GET every page of a paginated list."""
        rows: List[dict] = []
        page = 1
        while True:
            data = self.request(
                "GET", path, params={**params, "page": page, "perPage": 100}
            )
            rows.extend(data.get("data") or [])
            last = (data.get("meta") or {}).get("lastPage") or 1
            if page >= last:
                return rows
            page += 1

    def post(self, path: str, body: dict) -> dict:
        """POST a JSON body."""
        return self.request("POST", path, body=body)

    def put(self, path: str, body: dict) -> dict:
        """PUT a JSON body (used only by the exchange-rate repair)."""
        return self.request("PUT", path, body=body)


def client_from_env() -> Optional[PDTApiClient]:
    """Return a client for the configured token, or None when there is none."""
    token = (os.getenv(TOKEN_ENV) or "").strip()
    return PDTApiClient(token) if token else None


# ---------------------------------------------------------------------------
# What pfm wants PDT to hold
# ---------------------------------------------------------------------------


@dataclass
class DesiredRow:
    """One pfm record in the shape PDT stores it."""

    kind: str
    pfm_id: int
    # PDT broker name (the portfolio name after ``pdt_broker_map``)
    broker: str
    day: str
    # transaction: buy/sell; booking: deposit/withdrawal; dividend: ""
    action: str
    # transaction: units; dividend: gross amount; booking: signed amount
    amount: Decimal
    currency: str
    price: Optional[Decimal] = None
    costs: Decimal = Decimal(0)
    tax: Decimal = Decimal(0)
    asset: Optional[dict] = None
    # Units of ``currency`` per 1 EUR on the day; None for a EUR row. With it
    # PDT settles the row in EUR, as the broker did.
    rate: Optional[Decimal] = None

    @property
    def external_id(self) -> str:
        """The id this row carries in PDT when pfm created it."""
        return f"pfm-{self.kind}-{self.pfm_id}"

    def label(self) -> str:
        """A short human description for messages."""
        if self.kind == "booking":
            return (
                f"{self.action} {self.currency} {_fmt_number(abs(self.amount))} "
                f"on {self.day} ({self.broker})"
            )
        name = (self.asset or {}).get("name") or (self.asset or {}).get("symbol") or "?"
        what = self.action or "dividend"
        return f"{what} {name} on {self.day} ({self.broker})"


def _dec(value: Any) -> Decimal:
    """Convert a stored number to Decimal without float noise."""
    if value is None or value == "":
        return Decimal(0)
    try:
        return Decimal(str(value))
    except (InvalidOperation, ValueError):
        return Decimal(0)


def _day(value: Any) -> Optional[str]:
    """Return the ``YYYY-MM-DD`` part of a stored date."""
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    text = str(value or "").strip()[:10]
    try:
        return date.fromisoformat(text).isoformat()
    except ValueError:
        return None


def build_desired(
    db: Any, rates: Optional[PDTRateBook] = None
) -> Tuple[List[DesiredRow], List[str]]:
    """Build every row pfm exports to PDT, by the Sheets push's rules.

    Buys and sells become transactions, dividends become dividends, bookings
    become bookings. Interest rows and synthetic assets (the Mintos pool) are
    left out, bonds are rescaled to percent of par.

    Args:
        db: The database adapter.
        rates: Exchange-rate lookup; pass one to read its warnings afterwards.

    Returns:
        The rows, and a problem line for each record that cannot be exported.
    """
    rates = rates or PDTRateBook(db)
    broker_map = load_broker_map(db)
    rows: List[DesiredRow] = []
    problems: List[str] = []
    assets: Dict[int, Optional[dict]] = {}

    for tx in db.get_all_transactions():
        tx_type = str(tx.get("transaction_type") or "").lower()
        if tx_type not in ("buy", "sell", "dividend"):
            continue
        aid = tx["asset_id"]
        if aid not in assets:
            assets[aid] = db.get_asset(aid)
        asset = assets[aid]
        if not asset or not _pdt_exports_asset(asset):
            continue
        day = _day(tx.get("transaction_date"))
        broker = to_pdt(tx.get("portfolio_name"), broker_map)
        if not day or not broker:
            problems.append(
                f"Transaction {tx.get('id')} ({asset.get('name')}) has no "
                f"{'date' if not day else 'portfolio'}; not pushed."
            )
            continue
        currency = tx.get("currency") or asset.get("currency") or "EUR"
        asset_type = asset.get("asset_type") or "stock"
        fx = rates.rate(currency, day)
        rate = _dec(fx) if fx is not None else None
        if tx_type == "dividend":
            gross = tx.get("total_amount") or (
                (tx.get("price") or 0) * (tx.get("quantity") or 1)
            )
            rows.append(
                DesiredRow(
                    kind="dividend",
                    pfm_id=tx["id"],
                    broker=broker,
                    day=day,
                    action="",
                    amount=_dec(gross),
                    currency=currency,
                    tax=_dec(tx.get("tax")),
                    asset=asset,
                    rate=rate,
                )
            )
            continue
        quantity, price = _pdt_bond_quantity_price(
            asset_type, tx.get("quantity"), tx.get("price")
        )
        rows.append(
            DesiredRow(
                kind="transaction",
                pfm_id=tx["id"],
                broker=broker,
                day=day,
                action=tx_type,
                amount=_dec(quantity),
                currency=currency,
                price=_dec(price),
                costs=_dec(tx.get("fees")),
                tax=_dec(tx.get("tax")),
                asset=asset,
                rate=rate,
            )
        )

    for bk in db.get_all_bookings():
        day = _day(bk.get("date"))
        broker = to_pdt(bk.get("portfolio_name"), broker_map)
        if not day or not broker:
            problems.append(
                f"Booking {bk.get('id')} has no "
                f"{'date' if not day else 'portfolio'}; not pushed."
            )
            continue
        action = str(bk.get("action") or "Deposit").lower()
        amount = abs(_dec(bk.get("amount")))
        rows.append(
            DesiredRow(
                kind="booking",
                pfm_id=bk["id"],
                broker=broker,
                day=day,
                action=action,
                amount=-amount if action.startswith("withdraw") else amount,
                currency=bk.get("currency") or "EUR",
            )
        )
    return rows, problems


# ---------------------------------------------------------------------------
# Brokers and securities
# ---------------------------------------------------------------------------


def _load_json_setting(db: Any, key: str) -> dict:
    try:
        data = json.loads(db.get_setting(key) or "{}")
    except (TypeError, ValueError):
        logger.warning("Ignoring malformed %s setting", key)
        return {}
    return data if isinstance(data, dict) else {}


def _is_isin(symbol: str) -> bool:
    return len(symbol) == 12 and symbol[:2].isalpha() and symbol.isalnum()


class SymbolResolver:
    """Find the PDT symbol quote (security on an exchange in a currency).

    A found quote is remembered in the ``pdt_symbol_quotes`` setting
    (``{"<asset id>": <quote id>}``); edit that setting to override a choice.
    """

    def __init__(self, client: Any, db: Any, holdings: Iterable[dict]) -> None:
        self._client = client
        self._db = db
        self._cache: Dict[str, int] = {
            str(k): int(v)
            for k, v in _load_json_setting(db, SYMBOL_MAP_KEY).items()
            if str(v).isdigit()
        }
        self._dirty = False
        # Quotes already in the PDT portfolio: the first choice for an ISIN
        self._held_by_isin: Dict[str, List[int]] = {}
        self._held: set = set()
        for h in holdings:
            try:
                qid = int(h.get("symbolQuoteId"))
            except (TypeError, ValueError):
                continue
            self._held.add(qid)
            isin = str(h.get("isin") or "").upper()
            if isin:
                self._held_by_isin.setdefault(isin, []).append(qid)
        self._failed: Dict[int, str] = {}
        # (asset, quote id) found this run, for the caller to show
        self.new: List[Tuple[dict, int]] = []

    def describe_new(self) -> List[str]:
        """Say which PDT security each asset new to PDT was tied to."""
        notes = []
        for asset, quote_id in self.new:
            # A security PDT already holds needs no introduction
            if quote_id in self._held:
                continue
            name = asset.get("name") or asset.get("symbol")
            try:
                q = self._client.get(f"/symbol-quotes/{quote_id}").get("data") or {}
                sym = (
                    self._client.get(f"/symbols/{q.get('symbolId')}").get("data") or {}
                )
                notes.append(
                    f"{name} is '{sym.get('name')}' in PDT ({q.get('code')}, "
                    f"{q.get('exchangeName')}, {q.get('currencyCode')})."
                )
            except PDTApiError:
                notes.append(f"{name} is PDT listing {quote_id}.")
        return notes

    def save(self) -> None:
        """Persist newly found quotes."""
        if self._dirty:
            self._db.set_setting(SYMBOL_MAP_KEY, json.dumps(self._cache))
            self._dirty = False

    def resolve(self, asset: dict) -> Tuple[Optional[int], str]:
        """Return ``(quote id, "")`` or ``(None, reason)`` for an asset."""
        aid = asset.get("id")
        key = str(aid)
        if key in self._cache:
            return self._cache[key], ""
        if aid in self._failed:
            return None, self._failed[aid]
        try:
            quote, reason = self._lookup(asset)
        except PDTApiError as e:
            if e.code in ("NETWORK", "RATE_LIMITED") or e.status in (401, 403):
                raise
            quote, reason = None, f"PDT lookup failed ({e})"
        if quote is None:
            self._failed[aid] = reason
            return None, reason
        self._cache[key] = quote
        self._dirty = True
        self.new.append((asset, quote))
        return quote, ""

    def _lookup(self, asset: dict) -> Tuple[Optional[int], str]:
        symbol = str(asset.get("symbol") or "").upper()
        name = asset.get("name") or symbol
        if _is_isin(symbol):
            held = self._held_by_isin.get(symbol) or []
            if len(held) == 1:
                return held[0], ""
            found = self._client.get("/symbols/search", isin=symbol).get("data") or []
            if not found:
                return None, f"{name}: PDT does not know ISIN {symbol}."
            quotes: List[dict] = []
            for sym in found:
                quotes.extend(
                    self._client.list_all("/symbol-quotes", symbolId=sym["id"])
                )
        else:
            # Crypto goes by its coin code; the ticker field holds Yahoo's
            # spelling (ETH-EUR), which PDT does not know
            is_coin = (asset.get("asset_type") or "") == "crypto" or (
                str(asset.get("exchange") or "").casefold() == "crypto"
            )
            if is_coin:
                ticker = symbol.split("-")[0]
            else:
                ticker = str(asset.get("ticker") or symbol).upper().split(".")[0]
            # PDT's ticker filter matches substrings (BTC also finds WBTC)
            quotes = [
                q
                for q in self._client.list_all("/symbol-quotes", ticker=ticker)
                if str(q.get("code") or "").upper() == ticker
            ]
            if not quotes:
                return None, f"{name}: PDT has no security with ticker {ticker}."
        return self._choose(asset, quotes)

    @staticmethod
    def _narrow(
        pool: List[dict], steps: Iterable[Callable[[dict], bool]]
    ) -> List[dict]:
        """Apply each filter that leaves at least one quote."""
        for step in steps:
            hit = [q for q in pool if step(q)]
            if hit:
                pool = hit
            if len(pool) == 1:
                break
        return pool

    def _same_name(self, asset: dict, pool: List[dict]) -> List[dict]:
        """Keep the quotes whose security is named like the asset, if any."""
        want = str(asset.get("name") or "").strip().casefold()
        ids = sorted({q.get("symbolId") for q in pool if q.get("symbolId")})
        if not want or len(ids) > 15:
            return pool
        named = set()
        for sid in ids:
            data = self._client.get(f"/symbols/{sid}").get("data") or {}
            if str(data.get("name") or "").strip().casefold() == want:
                named.add(sid)
        return [q for q in pool if q.get("symbolId") in named] or pool

    @staticmethod
    def _longest_history(pool: List[dict]) -> List[dict]:
        """Keep the one quote with the earliest first price, if there is one.

        Many coins reuse a well-known code (several "BTC"); the original is
        the one PDT has priced for longest.
        """
        dated = [q for q in pool if q.get("firstPriceDate")]
        if not dated:
            return pool
        first = min(str(q["firstPriceDate"]) for q in dated)
        oldest = [q for q in dated if str(q["firstPriceDate"]) == first]
        return oldest if len(oldest) == 1 else pool

    def _choose(self, asset: dict, quotes: List[dict]) -> Tuple[Optional[int], str]:
        """Pick one quote: held first, then exchange and currency, then primary."""
        name = asset.get("name") or asset.get("symbol")
        if not quotes:
            return None, f"{name}: PDT lists no exchange for it."
        currency = str(asset.get("currency") or "").upper()
        exchange = _pdt_exchange(
            asset.get("exchange"),
            asset.get("asset_type") or "stock",
            asset.get("symbol"),
        )

        def ccy_ok(q: dict) -> bool:
            code = str(q.get("currencyCode") or "")
            return (
                code.upper() == currency or _SUB_UNITS.get(code, ("",))[0] == currency
            )

        steps = (
            lambda q: int(q["id"]) in self._held,
            lambda q: bool(exchange)
            and q.get("exchangeName") == exchange
            and ccy_ok(q),
            lambda q: bool(exchange) and q.get("exchangeName") == exchange,
            lambda q: ccy_ok(q) and bool(q.get("isPrimary")),
            ccy_ok,
        )
        pool = self._narrow(quotes, steps)
        if len(pool) > 1 and len({q.get("symbolId") for q in pool}) > 1:
            # Several securities share the code: go by name, then narrow again
            pool = self._narrow(self._same_name(asset, pool), steps)
        if len(pool) > 1:
            pool = self._longest_history(pool)
        if len(pool) == 1:
            return int(pool[0]["id"]), ""
        options = ", ".join(
            f"{q.get('code')} on {q.get('exchangeName')} in {q.get('currencyCode')} "
            f"(id {q.get('id')})"
            for q in pool[:6]
        )
        return None, (
            f"{name}: several PDT listings fit ({options}). Put the right id in "
            f"the {SYMBOL_MAP_KEY} setting under asset {asset.get('id')}."
        )


# ---------------------------------------------------------------------------
# Comparing with PDT
# ---------------------------------------------------------------------------


def _money(value: Any) -> Tuple[Decimal, str]:
    """Read PDT's ``{"value", "currency"}`` money object."""
    if not isinstance(value, dict):
        return Decimal(0), ""
    return _dec(value.get("value")), str(value.get("currency") or "")


def _close(a: Decimal, b: Decimal, rel: str, floor: str) -> bool:
    """Whether two amounts are the same up to export rounding."""
    return abs(a - b) <= max(Decimal(floor), abs(b) * Decimal(rel))


def _same_price(row: DesiredRow, pdt_price: Decimal, pdt_ccy: str) -> bool:
    price = row.price or Decimal(0)
    if pdt_ccy != row.currency:
        unit = _SUB_UNITS.get(pdt_ccy)
        if not unit or unit[0] != row.currency:
            return False
        price = price * unit[1]
    return _close(price, pdt_price, "0.0001", "0.0001")


def _matches(row: DesiredRow, rec: dict) -> bool:
    """Whether a PDT record holds the same content as a pfm row."""
    if str(rec.get("date") or "")[:10] != row.day:
        return False
    if row.kind == "transaction":
        if str(rec.get("action") or "").lower() != row.action:
            return False
        if not _close(_dec(rec.get("amount")), row.amount, "0.000001", "0.00000001"):
            return False
        return _same_price(row, *_money(rec.get("price")))
    amount, ccy = _money(rec.get("amount"))
    return ccy == row.currency and _close(amount, row.amount, "0", "0.005")


def _lacks_rate(row: DesiredRow, rec: dict) -> bool:
    """Whether PDT holds a foreign-currency row without the rate pfm would send."""
    if row.rate is None or row.kind == "booking":
        return False
    leg = "price" if row.kind == "transaction" else "amount"
    return not rec.get(f"{leg}ExchangeRate")


def _bucket(kind: str, broker_id: Any, quote_id: Any, day: str) -> tuple:
    if kind == "booking":
        return (str(broker_id), day)
    return (str(broker_id), str(quote_id), day)


@dataclass
class Plan:
    """The outcome of comparing pfm with PDT."""

    # kind -> [(row, request item)]
    create: Dict[str, List[Tuple[DesiredRow, dict]]] = field(
        default_factory=lambda: {k: [] for k in KINDS}
    )
    in_sync: Dict[str, int] = field(default_factory=lambda: {k: 0 for k in KINDS})
    # Rows found in PDT by content this run (taken over from the sheet import)
    matched: Dict[str, int] = field(default_factory=lambda: {k: 0 for k in KINDS})
    only_in_pdt: Dict[str, int] = field(default_factory=lambda: {k: 0 for k in KINDS})
    changed: List[str] = field(default_factory=list)
    problems: List[str] = field(default_factory=list)
    skipped: int = 0
    # Which PDT security each newly found asset was tied to
    notes: List[str] = field(default_factory=list)
    links: Dict[str, Dict[str, int]] = field(
        default_factory=lambda: {k: {} for k in KINDS}
    )
    # Foreign-currency rows PDT already holds without an exchange rate:
    # (pfm row, PDT record). Listed for ``rate_repairs``; never changed here.
    no_rate: List[Tuple[DesiredRow, dict]] = field(default_factory=list)

    def counts(self) -> Dict[str, int]:
        """Rows to create, per kind."""
        return {k: len(v) for k, v in self.create.items()}


def _fmt_number(value: Decimal, min_places: int = 2) -> str:
    """Format a decimal as PDT wants it: plain digits, at most 12 decimals."""
    q = value.quantize(Decimal("0.000000000001")).normalize()
    text = format(q, "f")
    whole, _, frac = text.partition(".")
    frac = frac.ljust(min_places, "0")
    return f"{whole}.{frac}" if frac else whole


def _fmt_money(value: Decimal, currency: str) -> str:
    return f"{currency} {_fmt_number(value)}"


def _rate_fields(row: DesiredRow, leg: str) -> Dict[str, str]:
    """The exchange-rate pair of one leg (price, costs, tax, amount)."""
    if row.rate is None:
        return {}
    return {
        f"{leg}ExchangeRate": _fmt_number(row.rate, 0),
        f"{leg}ExchangeRateCurrency": PDT_SETTLEMENT_CURRENCY,
    }


def _payload(row: DesiredRow, broker_id: int, quote_id: Optional[int]) -> dict:
    """Build the create-request item for one row."""
    item: Dict[str, Any] = {
        "brokerId": broker_id,
        "date": f"{row.day}T{_TIMES[row.kind]}",
        "externalId": row.external_id,
    }
    if row.kind == "booking":
        item["amount"] = _fmt_money(row.amount, row.currency)
        return item
    item["symbolQuoteId"] = quote_id
    if row.kind == "dividend":
        item["amount"] = _fmt_money(row.amount, row.currency)
        item.update(_rate_fields(row, "amount"))
        item["tax"] = _fmt_money(abs(row.tax), row.currency)
        if row.tax:
            item.update(_rate_fields(row, "tax"))
        return item
    item["action"] = row.action
    # A JSON number; float() of the formatted decimal keeps it exponent-free
    item["amount"] = float(_fmt_number(row.amount, 0))
    item["price"] = _fmt_money(row.price or Decimal(0), row.currency)
    item.update(_rate_fields(row, "price"))
    if row.costs:
        item["costs"] = _fmt_money(abs(row.costs), row.currency)
        item.update(_rate_fields(row, "costs"))
    if row.tax:
        item["tax"] = _fmt_money(abs(row.tax), row.currency)
        item.update(_rate_fields(row, "tax"))
    return item


def build_plan(db: Any, client: Any) -> Plan:
    """Compare pfm with PDT and decide what to create. Reads PDT only.

    Args:
        db: The database adapter.
        client: A ``PDTApiClient`` (or a stand-in with ``get``/``list_all``).

    Returns:
        The plan. Newly found securities are saved to the symbol map; links
        are saved by ``apply_plan`` only.

    Raises:
        PDTApiError: When PDT cannot be read.
    """
    plan = Plan()
    rates = PDTRateBook(db)
    desired, plan.problems = build_desired(db, rates)
    plan.skipped = len(plan.problems)

    brokers = {
        str(b.get("name") or "").strip().casefold(): int(b["id"])
        for b in client.list_all("/brokers")
    }
    holdings = (client.get("/portfolio/holdings").get("data") or []) + (
        client.get("/portfolio/holdings/closed").get("data") or []
    )
    resolver = SymbolResolver(client, db, holdings)
    existing = {kind: client.list_all(_PATHS[kind]) for kind in KINDS}

    by_id = {k: {int(r["id"]): r for r in v} for k, v in existing.items()}
    by_ext: Dict[str, Dict[str, dict]] = {k: {} for k in KINDS}
    buckets: Dict[str, Dict[tuple, List[dict]]] = {k: {} for k in KINDS}
    for kind, recs in existing.items():
        for rec in recs:
            if rec.get("externalId"):
                by_ext[kind][str(rec["externalId"])] = rec
            key = _bucket(
                kind,
                rec.get("brokerId"),
                rec.get("symbolQuoteId"),
                str(rec.get("date") or "")[:10],
            )
            buckets[kind].setdefault(key, []).append(rec)

    stored = _load_json_setting(db, LINKS_KEY)
    claimed: Dict[str, set] = {k: set() for k in KINDS}
    pending: List[Tuple[DesiredRow, int, Optional[int]]] = []
    bad_brokers: Dict[str, int] = {}
    bad_assets: Dict[str, int] = {}

    # Pass 1: rows PDT already holds under a link or an externalId
    for row in desired:
        broker_id = brokers.get(row.broker.strip().casefold())
        if broker_id is None:
            bad_brokers[row.broker] = bad_brokers.get(row.broker, 0) + 1
            continue
        quote_id: Optional[int] = None
        if row.asset is not None:
            quote_id, reason = resolver.resolve(row.asset)
            if quote_id is None:
                bad_assets[reason] = bad_assets.get(reason, 0) + 1
                continue
        rec = None
        linked = (stored.get(row.kind) or {}).get(str(row.pfm_id))
        if linked is not None:
            rec = by_id[row.kind].get(int(linked))
        if rec is None:
            rec = by_ext[row.kind].get(row.external_id)
        if rec is None or int(rec["id"]) in claimed[row.kind]:
            pending.append((row, broker_id, quote_id))
            continue
        claimed[row.kind].add(int(rec["id"]))
        plan.links[row.kind][str(row.pfm_id)] = int(rec["id"])
        if _matches(row, rec):
            plan.in_sync[row.kind] += 1
            if _lacks_rate(row, rec):
                plan.no_rate.append((row, rec))
        else:
            plan.changed.append(
                f"{row.label()} differs from the copy in PDT; fix it there by hand."
            )

    # Pass 2: the rest by content, one PDT record per pfm row
    for row, broker_id, quote_id in pending:
        key = _bucket(row.kind, broker_id, quote_id, row.day)
        rec = next(
            (
                r
                for r in buckets[row.kind].get(key, [])
                if int(r["id"]) not in claimed[row.kind] and _matches(row, r)
            ),
            None,
        )
        if rec is not None:
            claimed[row.kind].add(int(rec["id"]))
            plan.links[row.kind][str(row.pfm_id)] = int(rec["id"])
            plan.matched[row.kind] += 1
            plan.in_sync[row.kind] += 1
            if _lacks_rate(row, rec):
                plan.no_rate.append((row, rec))
        else:
            plan.create[row.kind].append((row, _payload(row, broker_id, quote_id)))

    resolver.save()
    plan.notes = resolver.describe_new() + rates.warnings()
    if plan.no_rate:
        plan.notes.append(
            f"{len(plan.no_rate)} foreign-currency row(s) already in PDT carry "
            "no exchange rate, so PDT books them against a cash balance in "
            "that currency. This push does not change them; see "
            "scripts/pdt_repair_rates.py."
        )
    for kind in KINDS:
        plan.only_in_pdt[kind] = len(by_id[kind]) - len(claimed[kind])
        plan.create[kind].sort(key=lambda pair: (pair[0].day, pair[0].pfm_id))
    for name, n in sorted(bad_brokers.items()):
        plan.problems.append(
            f"Broker '{name}' is not in PDT's broker list ({n} rows not pushed). "
            f"Map the portfolio in the pdt_broker_map setting."
        )
        plan.skipped += n
    for reason, n in sorted(bad_assets.items()):
        plan.problems.append(f"{reason} ({n} rows not pushed)")
        plan.skipped += n
    return plan


def apply_plan(db: Any, client: Any, plan: Plan, force: bool = False) -> Dict[str, int]:
    """Create the plan's rows in PDT and store the links.

    Bookings go first, then transactions, then dividends, each oldest first.
    Every batch is all-or-nothing on PDT's side; the links of what already
    succeeded are saved even when a later batch fails, and a re-run continues.

    Args:
        db: The database adapter.
        client: A ``PDTApiClient``.
        plan: From ``build_plan``.
        force: Pass PDT's ``force`` flag on transactions (exchange/broker
            mismatch warnings).

    Returns:
        Rows created, per kind.

    Raises:
        PDTApiError: When a batch is refused; earlier batches stay created.
    """
    created = {k: 0 for k in KINDS}
    try:
        for kind in ("booking", "transaction", "dividend"):
            todo = plan.create[kind]
            for start in range(0, len(todo), _BATCH_SIZE):
                chunk = todo[start : start + _BATCH_SIZE]
                items = [dict(item) for _row, item in chunk]
                if force and kind == "transaction":
                    for item in items:
                        item["force"] = True
                try:
                    reply = client.post(_PATHS[kind] + "/batch", {"items": items})
                except PDTApiError as e:
                    _name_batch_rows(e, chunk)
                    raise
                ids = {
                    str(r.get("externalId")): int(r["id"])
                    for r in (reply.get("data") or [])
                    if isinstance(r, dict) and r.get("externalId") and r.get("id")
                }
                if kind == "transaction" and _fees_stored_as_income(reply):
                    plan.notes.append(
                        "PDT stored the fees of the new transactions with the "
                        "opposite sign of the ones it already had. Check one "
                        "of them in PDT before pushing more."
                    )
                for row, _item in chunk:
                    if row.external_id in ids:
                        plan.links[kind][str(row.pfm_id)] = ids[row.external_id]
                created[kind] += len(chunk)
    finally:
        db.set_setting(LINKS_KEY, json.dumps(plan.links))
    return created


def _fees_stored_as_income(reply: dict) -> bool:
    """Whether PDT returned a created transaction with positive costs.

    PDT lists costs as a negative cash value. The create call documents a
    positive "EUR 5.00"; should PDT ever keep that sign, fees would count as
    income, and this is the only place it would show.
    """
    for rec in reply.get("data") or []:
        costs = rec.get("costs") if isinstance(rec, dict) else None
        if isinstance(costs, dict) and _dec(costs.get("value")) > 0:
            return True
    return False


def _name_batch_rows(error: PDTApiError, chunk: List[Tuple[DesiredRow, dict]]) -> None:
    """Rewrite ``items.<n>.<field>`` error keys to name the pfm row."""
    errors = error.details.get("errors")
    if not isinstance(errors, dict):
        return
    named = {}
    for key, msgs in errors.items():
        parts = str(key).split(".")
        if len(parts) >= 2 and parts[0] == "items" and parts[1].isdigit():
            idx = int(parts[1])
            if idx < len(chunk):
                fieldname = ".".join(parts[2:]) or "row"
                key = f"{chunk[idx][0].label()} [{fieldname}]"
        named[key] = msgs
    error.details["errors"] = named


# ---------------------------------------------------------------------------
# One-time repair: exchange rates on rows PDT already holds
# ---------------------------------------------------------------------------


@dataclass
class RateRepair:
    """One PDT transaction that gets its exchange rate, and nothing else."""

    pdt_id: int
    label: str
    rate: str
    body: dict

    def line(self) -> str:
        """The preview line for this row."""
        return (
            f"PDT #{self.pdt_id}: {self.label}: {self.body['amount']:g} x "
            f"{self.body['price']} at {self.rate} per {PDT_SETTLEMENT_CURRENCY}"
        )


def _leg(rec: dict, name: str, currency: str, rate: str) -> Dict[str, str]:
    """One optional money leg of an update body, as PDT already stores it.

    The amount goes back unchanged (PDT lists costs and tax as negative and
    takes them as positive). The rate is added only when the leg is in the
    row's own currency: a fee PDT holds in EUR needs none.
    """
    amount, ccy = _money(rec.get(name))
    if not amount or not ccy:
        return {}
    out = {name: _fmt_money(abs(amount), ccy)}
    if ccy == currency:
        out[f"{name}ExchangeRate"] = rate
        out[f"{name}ExchangeRateCurrency"] = PDT_SETTLEMENT_CURRENCY
    elif rec.get(f"{name}ExchangeRate"):
        out[f"{name}ExchangeRate"] = str(rec[f"{name}ExchangeRate"])
        out[f"{name}ExchangeRateCurrency"] = str(
            rec.get(f"{name}ExchangeRateCurrency") or PDT_SETTLEMENT_CURRENCY
        )
    return out


def rate_repairs(plan: Plan) -> Tuple[List[RateRepair], List[str]]:
    """Turn ``plan.no_rate`` into update requests that only add the rate.

    Every other field is sent back exactly as PDT holds it, so date, units,
    price, costs and tax stay what they are. Only transactions are handled.

    Args:
        plan: From ``build_plan``.

    Returns:
        The repairs, oldest first, and a line for each row left alone.
    """
    repairs: List[RateRepair] = []
    left: List[str] = []
    for row, rec in plan.no_rate:
        if row.kind != "transaction" or row.rate is None:
            left.append(f"{row.label()}: not a transaction, left alone.")
            continue
        price, ccy = _money(rec.get("price"))
        fx = row.rate
        if ccy != row.currency:
            # PDT quotes London listings in pence: 100 times as many per EUR.
            unit = _SUB_UNITS.get(ccy)
            if not unit or unit[0] != row.currency:
                left.append(
                    f"{row.label()}: PDT holds it in {ccy}, pfm in "
                    f"{row.currency}; left alone."
                )
                continue
            fx = row.rate * unit[1]
        rate = _fmt_number(fx, 0)
        body: Dict[str, Any] = {
            "brokerId": int(rec["brokerId"]),
            "symbolQuoteId": int(rec["symbolQuoteId"]),
            "date": rec["date"],
            "action": rec["action"],
            "amount": float(_fmt_number(_dec(rec.get("amount")), 0)),
            "price": _fmt_money(price, ccy),
            "priceExchangeRate": rate,
            "priceExchangeRateCurrency": PDT_SETTLEMENT_CURRENCY,
        }
        body.update(_leg(rec, "costs", ccy, rate))
        body.update(_leg(rec, "tax", ccy, rate))
        repairs.append(
            RateRepair(pdt_id=int(rec["id"]), label=row.label(), rate=rate, body=body)
        )
    repairs.sort(key=lambda r: (str(r.body["date"]), r.pdt_id))
    return repairs, left


# What an update must leave as it was.
_KEPT_FIELDS = ("date", "action", "amount", "price", "costs", "tax")


def _kept(rec: dict) -> tuple:
    """The fields of a PDT transaction the repair must not change."""
    out: List[Any] = [str(rec.get("date") or "")[:19], rec.get("action")]
    out.append(_dec(rec.get("amount")))
    for name in ("price", "costs", "tax"):
        out.append(_money(rec.get(name)))
    return tuple(out)


def apply_rate_repairs(client: Any, repairs: List[RateRepair]) -> List[str]:
    """Send the repairs one at a time and check each one after it.

    After every update the row is read back. If anything but the rate changed
    (PDT flipped a sign, moved the date), the run stops there, so at most one
    row needs a look.

    Args:
        client: A ``PDTApiClient``.
        repairs: From ``rate_repairs``.

    Returns:
        One line per row done.

    Raises:
        PDTApiError: When PDT refuses an update, or a row came back different.
    """
    done: List[str] = []
    for repair in repairs:
        path = f"{_PATHS['transaction']}/{repair.pdt_id}"
        before = client.get(path).get("data") or {}
        client.put(path, repair.body)
        after = client.get(path).get("data") or {}
        if _kept(before) != _kept(after):
            raise PDTApiError(
                f"PDT #{repair.pdt_id} ({repair.label}) changed in more than "
                f"its rate: {_kept(before)} became {_kept(after)}. Stopped; "
                f"{len(done)} row(s) were done before it.",
                code="REPAIR_CHANGED_ROW",
            )
        if not after.get("priceExchangeRate"):
            raise PDTApiError(
                f"PDT #{repair.pdt_id} ({repair.label}) still has no rate "
                f"after the update. Stopped; {len(done)} row(s) were done.",
                code="REPAIR_NO_EFFECT",
            )
        done.append(repair.line())
    return done
