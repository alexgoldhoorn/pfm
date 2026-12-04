import json
import re
from datetime import date, datetime
from typing import List, Optional
import logging

from .llm_client import LLMClient, LLMError, LLMResponseError, get_llm_client
from .llm_types import LLMTransaction

logger = logging.getLogger(__name__)


def _trailing_json(text: str) -> tuple[bool, object]:
    """Find a JSON value that ends the text, after leading prose.

    The model sometimes explains itself first ("This is a fund purchase,
    not a cash movement ... []"). The answer is the JSON value that runs to
    the end of the reply; the earliest such start wins, so the outermost
    value is returned, not an inner element.

    Returns:
        ``(True, value)`` when found, else ``(False, None)``.
    """
    decoder = json.JSONDecoder()
    for i, ch in enumerate(text):
        if ch not in "[{":
            continue
        try:
            value, end = decoder.raw_decode(text, i)
        except json.JSONDecodeError:
            continue
        if not text[end:].strip():
            return True, value
    return False, None


def _json_from_reply(reply: str, what: str):
    """Parse an LLM reply as JSON, tolerating a markdown fence or a prose lead-in.

    A reply that is prose followed by a JSON value counts as that value; a
    reply with no JSON value at its end is still an error.

    Raises:
        LLMResponseError: The reply isn't JSON. The message quotes only the
            start of the reply, since it can echo the user's statement.
    """
    text = (reply or "").strip()
    if text.startswith("```"):
        text = "\n".join(
            ln for ln in text.split("\n") if not ln.strip().startswith("```")
        )
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        found, value = _trailing_json(text)
        if found:
            logger.warning("Dropped prose before the JSON in the %s reply", what)
            return value
        snippet = text[:120] + ("…" if len(text) > 120 else "")
        raise LLMResponseError(
            f"The model's reply to the {what} request wasn't valid JSON "
            f"(starts: {snippet!r}). Try again, or a different model."
        ) from None


def _as_list(data: object, what: str) -> list[dict]:
    """Coerce a parsed extraction reply into a list of dict items.

    Accepts a list, a wrapper object holding exactly one list (e.g.
    ``{"bookings": [...]}``) or a single item object. Non-dict list elements
    are dropped.

    Raises:
        LLMResponseError: The reply has some other shape, which would
            otherwise read as "nothing found".
    """
    if isinstance(data, dict):
        lists = [v for v in data.values() if isinstance(v, list)]
        data = lists[0] if len(lists) == 1 else [data]
    if not isinstance(data, list):
        raise LLMResponseError(
            f"The model's reply to the {what} request was JSON but not a list "
            f"({type(data).__name__})."
        )
    return [item for item in data if isinstance(item, dict)]


def _normalize_booking_date(raw: object) -> str:
    """Coerce an LLM-returned date into an ISO ``YYYY-MM-DD`` string.

    The LLM is asked for ISO dates, but real statements label the date in
    many ways ("Fecha Operación 28/08/2026") and the model frequently
    echoes the source format (``DD/MM/YYYY``, ``DD-MM-YYYY``, ...). A
    non-ISO value silently renders blank in the preview's ``<input
    type="date">``, so it looks like the date was never extracted. Parse
    the common formats here; return ``""`` when nothing matches so the
    caller still prompts the user rather than saving garbage.

    Args:
        raw: The ``date`` value from the parsed LLM JSON (str, None, ...).

    Returns:
        An ISO ``YYYY-MM-DD`` string, or ``""`` if unparseable/absent.
    """
    if not raw:
        return ""
    s = str(raw).strip()
    if not s or s.lower() in ("null", "none"):
        return ""
    # Drop any time component ("2026-08-28T00:00:00" -> "2026-08-28").
    s = s.split("T")[0].split(" ")[0]
    for fmt in (
        "%Y-%m-%d",
        "%d/%m/%Y",
        "%d-%m-%Y",
        "%d.%m.%Y",
        "%Y/%m/%d",
        "%m/%d/%Y",
    ):
        try:
            return datetime.strptime(s, fmt).date().isoformat()
        except ValueError:
            continue
    return ""


_NUMERIC_DATE = re.compile(r"\b(\d{1,2})([/.-])(\d{1,2})\2(\d{4})\b")


def ambiguous_date_reading(chosen: str, source_text: str) -> Optional[dict]:
    """Detect a model date whose source may have the day and month swapped.

    "03/12/2026" (or "03-12-2026", "03.12.2026") is 3 December day-first
    (local, Spain) but 12 March month-first (Coinbase and other US-style
    emails), and the model silently picks one. Any numeric date in the
    source that reads validly both ways and matches the model's date flags
    the row. Only a warning: the preview marks the date for checking.

    Args:
        chosen: The model's ISO date, optionally with a time part.
        source_text: The text the transactions were extracted from.

    Returns:
        ``{"source", "read_as", "alternative"}``: the date as written, the
        reading used ("day/month" or "month/day") and the other reading as
        ISO; ``None`` when nothing is ambiguous.
    """
    try:
        picked = date.fromisoformat(str(chosen or "").split("T")[0].strip())
    except ValueError:
        return None
    for m in _NUMERIC_DATE.finditer(source_text or ""):
        a, b, year = int(m.group(1)), int(m.group(3)), int(m.group(4))
        if a == b or not (1 <= a <= 12 and 1 <= b <= 12):
            continue
        day_first = date(year, b, a)
        month_first = date(year, a, b)
        if picked == day_first:
            read_as, other = "day/month", month_first
        elif picked == month_first:
            read_as, other = "month/day", day_first
        else:
            continue
        return {
            "source": m.group(0),
            "read_as": read_as,
            "alternative": other.isoformat(),
        }
    return None


class GeminiClient:
    """
    LLM-powered client for extracting transaction data from broker statements
    and general chat. Uses the provider-agnostic LLMClient abstraction.

    Name kept as GeminiClient for backward compatibility, but it works
    with any configured LLM provider (Gemini, Ollama, etc.).
    """

    def __init__(
        self,
        llm: Optional[LLMClient] = None,
        api_key: Optional[str] = None,
    ):
        """
        Initialize the client.

        Args:
            llm: Optional LLMClient instance. If not provided, uses get_llm_client() factory.
            api_key: Optional API key (backward compat). If given, forces Gemini provider.
        """
        if api_key:
            # Backward compatibility: explicit api_key forces Gemini
            from .llm_client import GeminiLLMClient

            self.llm = GeminiLLMClient(api_key=api_key)
            self.api_key = api_key
        else:
            self.llm = llm or get_llm_client(tier="fast")
            self.api_key = getattr(self.llm, "api_key", None)

    def extract_transactions(self, text: str) -> List[LLMTransaction]:
        """
        Extract transaction data from broker statement text using Gemini API.

        Args:
            text: Raw broker statement text

        Returns:
            List of LLMTransaction objects extracted from the text. Rows that
            fail validation are skipped.

        Raises:
            LLMError: The LLM call failed (after retries).
            LLMResponseError: The reply wasn't JSON.
        """
        prompt = self._build_extraction_prompt(text)
        response_text = self.llm.generate(prompt)
        return self._parse_response(response_text, text)

    def _build_extraction_prompt(self, text: str) -> str:
        """
        Build the prompt for transaction extraction with in-context examples.

        Args:
            text: Raw broker statement text

        Returns:
            Formatted prompt string
        """
        return f"""
You are a financial transaction parser. Extract all buy, sell AND dividend transactions from the following broker statement text and return them as a JSON array. (Do NOT include cash transfers/deposits/withdrawals or plain cash-interest lines here — only securities trades and dividends.)

The text can be in any language (English, Spanish, etc.) and may be unstructured or formatted as complex broker statements. Look for key transaction information scattered throughout the text.

Each transaction should be formatted as a JSON object with these exact fields:
- tx_type: "buy", "sell", or "dividend"
  (for a dividend: set quantity = 1 and price = the cash dividend amount received)
- symbol: Stock symbol/ticker (e.g., "AAPL", "GOOGL") or ISIN code
- asset_name: Full company or fund name (e.g., "Apple Inc.", "Apple Inc.")
- quantity: Number of shares/units as a float
- price: Price per share/unit as a float (use "Precio" / "Precio límite" for Spanish, or the gross price per share)
- date: ISO-8601. Use date+time "YYYY-MM-DDTHH:MM:SS" when the statement shows a time of day; otherwise just "YYYY-MM-DD"
- currency: Currency code (e.g., "USD", "EUR")
- fees: Total transaction costs as a float — sum ALL fee/commission/expense fields (e.g., "Comisiones" + "Gastos", or "Commission" + "Fees"). Default 0.0 if none.
- raw_text: A relevant excerpt from the original text containing this transaction

EXAMPLES:

Input: "2024-01-15 BUY 100 AAPL Apple Inc. @ $150.25 USD, Commission $3.50"
Output: {{
  "tx_type": "buy",
  "symbol": "AAPL",
  "asset_name": "Apple Inc.",
  "quantity": 100.0,
  "price": 150.25,
  "date": "2024-01-15",
  "currency": "USD",
  "fees": 3.50,
  "raw_text": "2024-01-15 BUY 100 AAPL Apple Inc. @ $150.25 USD, Commission $3.50"
}}

Input: "01/20/2024 SELL 50 GOOGL Alphabet Inc. $2,750.00 USD"
Output: {{
  "tx_type": "sell",
  "symbol": "GOOGL",
  "asset_name": "Alphabet Inc.",
  "quantity": 50.0,
  "price": 2750.00,
  "date": "2024-01-20",
  "currency": "USD",
  "raw_text": "01/20/2024 SELL 50 GOOGL Alphabet Inc. $2,750.00 USD"
}}

Input: Spanish broker statement with scattered information:
"Compra de acciones
US0378331005
05/02/2024, 10:00:00
138,60 €
14 títulos
Apple Inc.
Precio límite: 9,90 €
Títulos: 14
Importe bruto en divisa: 138,21 €"
Output: {{
  "tx_type": "buy",
  "symbol": "US0378331005",
  "asset_name": "Apple Inc.",
  "quantity": 14.0,
  "price": 9.90,
  "date": "2024-02-05T10:00:00",
  "currency": "EUR",
  "raw_text": "Compra de acciones US0378331005 05/02/2024, 10:00:00 138,60 € 14 títulos Apple Inc. Precio límite: 9,90 €"
}}

Input (MyInvestor-style):
"28/05/2026 VD Venta De Valores 2.051,14 € INTEL CORP @ 20"
Output: {{
  "tx_type": "sell",
  "symbol": "INTEL CORP",
  "asset_name": "INTEL CORP",
  "quantity": 20.0,
  "price": 102.557,
  "date": "2026-05-28",
  "currency": "EUR",
  "raw_text": "28/05/2026 VD Venta De Valores 2.051,14 € INTEL CORP @ 20"
}}
(For a sale the total is 2.051,14 €; per-share price = 2051.14 / 20.)

Input (dividend):
"AD Abono De Dividendo 12,50 € THALES SA @ 10"
Output: {{
  "tx_type": "dividend",
  "symbol": "THALES SA",
  "asset_name": "THALES SA",
  "quantity": 1.0,
  "price": 12.5,
  "date": "2024-05-20",
  "currency": "EUR",
  "raw_text": "AD Abono De Dividendo 12,50 € THALES SA @ 10"
}}

LANGUAGE MAPPING (Spanish to English):
- "Compra" / "Compra de acciones" → "buy"
- "Venta" / "Venta de acciones" / "Venta De Valores" / "VD" → "sell"
- "Suscripción" / "SUSCRIPCION I.I.C." (fund subscription) → "buy"; "Reembolso" (fund redemption) → "sell"
- "Abono De Dividendo" / "Dividendo" / "AD" → "dividend" (quantity 1, price = the € amount)
- "Transferencia Sepa" / "TS" → a CASH TRANSFER, NOT a trade → SKIP it here
- "Liquidac. Intereses" / "LI" (cash interest, no security) → SKIP it here
- A line like "INTEL CORP @ 20" means the security INTEL CORP and 20 shares; "@ N" is the share count
- "títulos" / "acciones" → shares/units
- "€" → "EUR"
- "$" → "USD"
- Date formats: "DD/MM/YYYY" → "YYYY-MM-DD" for Spanish/European statements (day first)
- US-style sources write dates MONTH FIRST: Coinbase emails ("Date of last fill 12/03/2026"
  = 3 December 2026), Robinhood, and other US-English confirmations use "MM/DD/YYYY".
  Read their slashed dates month first.
- Decimal separator: "9,90" → 9.90
- "Precio límite" / "Precio Bruto" / "Precio" → price per share (gross unit price)
- "Comisiones" + "Gastos" → fees (add them together)
- "Tasas e Impuestos" → include in fees if non-zero
- "Número de títulos/Participaciones" → quantity

COMMON FIELDS TO LOOK FOR:
- Transaction type: "Compra", "Venta", "Buy", "Sell", "Purchase", "Sale", "COMPRA", "VENTA"
- Asset identifier: ISIN codes (e.g., "US0378331005"), ticker symbols (e.g., "AAPL")
- Asset name: Full company/fund name anywhere in the text
- Quantity: Look for "títulos", "Número de títulos", "shares", "units"
- Price: "Precio límite", "Precio Bruto", "Precio", "Price", "@" — use the per-share price, not the total
- Fees: "Comisiones", "Gastos", "Commission", "Fees", "Brokerage" — SUM all fee fields
- Date: Various formats like "DD/MM/YYYY", "YYYY-MM-DD", "MM/DD/YYYY", "Fecha Operación"
- Currency: "EUR", "USD", "€", "$", "Divisa"

IMPORTANT:
- Return ONLY a valid JSON array of transaction objects
- Do not include any other text or explanations
- If no transactions are found, return an empty array: []
- Ensure all numeric values are proper numbers (not strings)
- Convert dates to ISO-8601 (YYYY-MM-DD), keeping the time as "...THH:MM:SS" when the statement shows one
- Convert decimal commas to dots (e.g., "9,90" → 9.90)
- Map transaction types to "buy" or "sell" regardless of language
- Use ISIN codes as symbols when stock tickers are not available
- Extract meaningful excerpts for raw_text, not the entire input

Now extract transactions from this broker statement:

{text}
"""

    def _parse_response(
        self, response_text: str, original_text: str
    ) -> List[LLMTransaction]:
        """
        Parse the JSON response from Gemini and convert to LLMTransaction objects.

        Args:
            response_text: Raw response text from Gemini
            original_text: Original input text for error context

        Returns:
            List of LLMTransaction objects
        """
        transactions = []
        transaction_data = _json_from_reply(response_text, "transaction extraction")

        # Handle both single object and array responses
        if isinstance(transaction_data, dict):
            transaction_data = [transaction_data]
        if not isinstance(transaction_data, list):
            raise LLMResponseError(
                "The model's reply to the transaction extraction request was "
                f"JSON but not a list ({type(transaction_data).__name__})."
            )

        for tx_dict in transaction_data:
            try:
                transaction = LLMTransaction(
                    tx_type=tx_dict.get("tx_type", "").lower(),
                    symbol=tx_dict.get("symbol", ""),
                    asset_name=tx_dict.get("asset_name", ""),
                    quantity=float(tx_dict.get("quantity", 0)),
                    price=float(tx_dict.get("price", 0)),
                    date=tx_dict.get("date", ""),
                    currency=tx_dict.get("currency", ""),
                    fees=float(tx_dict.get("fees", 0)),
                    raw_text=tx_dict.get("raw_text", ""),
                )
            except (AttributeError, ValueError, TypeError) as e:
                logger.warning(f"Skipping unreadable extracted transaction: {e}")
                continue

            validation_error = transaction.validate()
            if validation_error:
                logger.warning(f"Transaction validation failed: {validation_error}")
                continue
            transaction.date_ambiguity = ambiguous_date_reading(
                transaction.date, original_text
            )
            transactions.append(transaction)

        return transactions

    def extract_bookings(self, text: str) -> List[dict]:
        """Extract cash deposits / withdrawals (bookings) from statement text.

        Bookings are cash transfers into or out of a broker account — distinct
        from buy/sell trades. Returns a list of dicts with keys: ``date``,
        ``action`` ("Deposit" | "Withdrawal"), ``amount`` (float), ``currency``,
        and optional ``broker``. Returns [] on any failure.
        """
        prompt = f"""
You extract CASH MOVEMENTS (deposits and withdrawals) from a broker or bank
statement. These are transfers of money INTO or OUT OF a brokerage/cash
account — NOT purchases or sales of shares/ETFs/crypto. Ignore any buy/sell
trades, dividends, and fees.

Return ONLY a JSON array. Each object has these exact fields:
- date: ISO-8601 date (YYYY-MM-DD), or null if the text does not state one
- action: "Deposit" (money in) or "Withdrawal" (money out)
- amount: positive number (float), the cash amount
- currency: currency code (e.g. "EUR", "USD"); default "EUR"
- broker: account/broker name if stated, else null

LANGUAGE MAPPING:
- "Ingreso" / "Transferencia recibida" / "Aportación" / "Nueva aportación" / "Deposit" / "Storting" -> "Deposit"
- "Retirada" / "Reintegro" / "Transferencia enviada" / "Withdrawal" / "Opname" -> "Withdrawal"
- "Transferencia SEPA" / "Transferencia" / "TS" / "SEPA transfer" -> a cash transfer. A
  standalone bank transfer receipt IS a real cash movement even when it only shows an
  amount, a date and the parties — do NOT skip it as a "mere confirmation".
  Infer the direction:
  * If the account holder ("Titular") is the ORDENANTE / payer / sender, money is LEAVING
    that bank account. When the purpose ("Observaciones", "Concepto", "Concepto de la
    transferencia", "Detalle") or the beneficiary names an investing/brokerage account —
    e.g. "Invest", "Inversión", "Aportación", "Broker", or a known broker/robo name
    (MyInvestor, Indexa, Degiro, Trade Republic, ...) — record it as a "Deposit" (it funds
    the brokerage).
  * If the account holder is the BENEFICIARIO / payee and the money comes FROM a brokerage,
    record a "Withdrawal".
  * Otherwise infer from wording ("recibida"/"received" -> Deposit, "enviada"/"emitida"/
    "sent" -> Withdrawal).
- Include cash interest payouts ("Liquidac. Intereses" / "LI") as a "Deposit".
- Ignore securities trades and dividends here (those are handled separately).
- "€"->"EUR", "$"->"USD"; decimal comma "1.234,56" -> 1234.56

DATE — look hard for it, it is almost always present:
- Date labels: "Fecha", "Fecha Operación", "Fecha valor", "Fecha Valor", "Fecha contable",
  "Valuta", "Datum", "Date". The date may sit on a SEPARATE line from its label or from the
  amount — associate them. Prefer "Fecha Operación" over "Fecha valor" when both appear.
- Date formats: "DD/MM/YYYY" -> "YYYY-MM-DD"; "DD-MM-YYYY" -> "YYYY-MM-DD";
  "DD.MM.YYYY" -> "YYYY-MM-DD". Spanish/European day-first order.
- Only use "date": null when there is genuinely NO date anywhere in the text.

IMPORTANT — missing date: many broker notification emails (e.g. a fund
platform's "you received a new contribution" alert) state the cash movement
and its amount but never write a date anywhere in the body text — the date
only exists in the email's own metadata, which you do not have. Never treat
a missing date as a reason to skip a real cash movement: if you can clearly
identify an amount and a direction (deposit/withdrawal) from the text, output
it with "date": null rather than omitting it.

EXAMPLE 1
Input: "10/01/2026 Ingreso por transferencia 2.000,00 € Degiro"
Output: [{{"date": "2026-01-10", "action": "Deposit", "amount": 2000.0, "currency": "EUR", "broker": "Degiro"}}]

EXAMPLE 2 (no date anywhere in the text)
Input: "Nos ha llegado una nueva aportación a tu cuenta de fondos: Nueva aportación: 800,00 €"
Output: [{{"date": null, "action": "Deposit", "amount": 800.0, "currency": "EUR", "broker": null}}]

EXAMPLE 3 (standalone SEPA transfer receipt — date and amount on separate lines from
their labels, purpose in "Observaciones")
Input: "TRANSFERENCIA SEPA
Fecha Operación         Fecha Valor
28/08/2026         28/08/2026
Importe Bruto
3.000,00 EUR
Ordenante         JANE DOE
Observaciones         Invest
Importe Neto (1)
3.000,00 EUR"
Output: [{{"date": "2026-08-28", "action": "Deposit", "amount": 3000.0, "currency": "EUR", "broker": null}}]
(The account holder is the Ordenante -> money leaves the bank account; "Observaciones: Invest"
marks it as funding the brokerage -> "Deposit". "Fecha Operación" is the date.)

Rules:
- Return ONLY the JSON array, no prose: start your reply with "[".
- If there are no cash movements, return [].
- A securities trade confirmation (compra, venta, suscripción, reembolso of
  shares, funds or ETFs) is NOT a cash movement, even when it says the amount
  was charged to or credited on the cash account: return [] for it.
- amount is always positive; the direction is in "action".
- Never drop a real cash movement just because no date is written — use null instead.

Now extract cash movements from this text:

{text}
"""
        data = _json_from_reply(self.llm.generate(prompt), "cash movement")
        bookings = []
        for item in _as_list(data, "cash movement"):
            action = str(item.get("action", "")).strip().capitalize()
            if action not in ("Deposit", "Withdrawal"):
                continue
            try:
                amount = abs(float(item.get("amount")))
            except (TypeError, ValueError):
                continue
            if amount <= 0:
                continue
            # A real cash movement with no date in the source text (e.g. a
            # notification email with no body date) still gets returned,
            # with an empty date the caller can prompt the user to fill in
            # — mirrors how extracted transactions handle a blank date.
            date_str = _normalize_booking_date(item.get("date"))
            bookings.append(
                {
                    "broker": item.get("broker") or None,
                    "date": date_str,
                    "action": action,
                    "amount": amount,
                    "currency": (item.get("currency") or "EUR").upper()[:3],
                }
            )
        return bookings

    def extract_deposits(self, text: str) -> list:
        """Extract fixed-deposit records from a bank statement or overview text.

        Returns a list of dicts with keys: name, principal, currency,
        interest_rate (annual %), start_date, maturity_date.
        Raises LLMError when the call fails and LLMResponseError when the
        reply isn't JSON; malformed individual rows are skipped.
        """
        prompt = f"""
You extract FIXED-TERM DEPOSITS (depósitos a plazo fijo) from a bank statement
or product overview. Each deposit is a fixed-term savings product with a
principal amount, an annual interest rate (TAE/APR), a start date and a
maturity date.

Return ONLY a JSON array. Each object has these exact fields:
- name: product name as a string (e.g. "Superdepósito PREMIUM 1 mes")
- principal: deposit amount as a positive float
- currency: ISO currency code (default "EUR")
- interest_rate: annual rate as a percentage float (e.g. 4.0 for 4%)
- start_date: ISO date YYYY-MM-DD (if not stated, use today)
- maturity_date: ISO date YYYY-MM-DD

RULES:
- Return ONLY the JSON array, no prose.
- If no fixed deposits are described, return [].
- "TAE" / "TIN" / "APR" / "rendimiento anual" → interest_rate
- "vence" / "fecha vencimiento" / "maturity" / "plazo" → maturity_date
- European number format: "5.000,00" → 5000.0
- "€" → "EUR", "$" → "USD"

EXAMPLE
Input: "Superdepósito 3 meses 10.000€ TAE 3,5% apertura 01/01/2026 vence 01/04/2026"
Output: [{{"name": "Superdepósito 3 meses", "principal": 10000.0, "currency": "EUR",
           "interest_rate": 3.5, "start_date": "2026-01-01", "maturity_date": "2026-04-01"}}]

Now extract deposits from this text:

{text}
"""
        data = _json_from_reply(self.llm.generate(prompt), "deposit")
        deposits = []
        for item in _as_list(data, "deposit"):
            try:
                deposits.append(
                    {
                        "name": str(item.get("name", "")).strip(),
                        "principal": float(item.get("principal", 0)),
                        "currency": str(item.get("currency", "EUR")).upper(),
                        "interest_rate": float(item.get("interest_rate", 0)),
                        "start_date": str(item.get("start_date", "")),
                        "maturity_date": str(item.get("maturity_date", "")),
                    }
                )
            except (TypeError, ValueError):
                continue
        return deposits

    def chat(self, prompt: str) -> str:
        """
        Generate a chat response using the configured LLM.

        Args:
            prompt: The input prompt/question

        Returns:
            str: Generated response

        Raises:
            RuntimeError: If generation fails
        """
        try:
            return self.llm.generate(prompt)
        except LLMError:
            raise
        except Exception as e:
            raise RuntimeError(f"Chat generation failed: {str(e)}")
