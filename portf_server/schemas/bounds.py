"""Shared bounds for user-entered numbers and dates in request bodies.

Every check raises :class:`pydantic_core.PydanticCustomError`, so FastAPI
answers 422 with a plain-sentence ``msg`` (no "Value error, " prefix) and a
``loc`` that ends with the field name, e.g. ``["body", "price"]``. The web
client maps those onto inline field errors.

Use the ``Annotated`` aliases on a schema field (``price: NonNegative``,
``amount: Optional[Finite] = None``); the label in the message comes from the
field name (see :data:`LABELS`). The transaction rules that depend on the
transaction type are plain functions (:func:`check_tx_quantity`,
:func:`check_tx_price`) so a router can also apply them to stored values.
"""

from __future__ import annotations

import math
import re
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Optional, Union

from fastapi.exceptions import RequestValidationError
from pydantic import AfterValidator, ValidationInfo
from pydantic_core import PydanticCustomError

# Earliest date a user may enter.
MIN_DATE = date(1970, 1, 1)
# Latest date for forward-looking plans (goal targets, loan schedules,
# deposit maturities), which may lie decades ahead.
MAX_PLAN_DATE = date(2199, 12, 31)
# Largest absolute amount, price, fee or quantity accepted.
MAX_MAGNITUDE = 1e12

# Transaction types whose quantity may be 0 and whose price may be negative:
# imports store a dividend reversal or an unpaired interest withholding as a
# negative price, and some dividend rows carry quantity 0.
INCOME_TX_TYPES = frozenset({"dividend", "interest"})
TX_TYPES = (
    "buy",
    "sell",
    "dividend",
    "interest",
    "split",
    "transfer_in",
    "transfer_out",
)

# Field name → label used in messages, where the default reads badly.
LABELS: dict[str, str] = {
    "transaction_date": "Date",
    "transaction_type": "Type",
    "date": "Date",
    "as_of": "Date",
    "price_date": "Date",
    "annual_rate_pct": "Interest rate",
    "interest_rate": "Interest rate",
    "expected_return_pct": "Expected return",
    "buy_below": "Buy-below price",
    "price_at_decision": "Price",
    "balance_as_of": "Balance",
    "monthly_eur": "Monthly amount",
}

_DATE_STRING_RE = re.compile(
    r"^\d{4}-\d{2}-\d{2}"
    r"(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$"
)

Number = Union[float, int, Decimal]


def label_for(field_name: Optional[str]) -> str:
    """Human label for *field_name*: ``target_amount_eur`` → ``Target amount``.

    Args:
        field_name: The schema field name (None gives "Value").

    Returns:
        The label, first letter upper-case.
    """
    if not field_name:
        return "Value"
    if field_name in LABELS:
        return LABELS[field_name]
    name = re.sub(r"_(eur|pct)$", "", field_name).replace("_", " ").strip()
    return name[:1].upper() + name[1:]


def _fail(kind: str, message: str) -> PydanticCustomError:
    # Messages here never contain braces, so the template is the message.
    return PydanticCustomError(kind, message)


def max_date(today: Optional[date] = None) -> date:
    """Latest date a user may enter for a past event: one year after today.

    Args:
        today: Reference day (defaults to today).

    Returns:
        ``today`` plus one calendar year (29 Feb → 28 Feb).
    """
    today = today or date.today()
    try:
        return today.replace(year=today.year + 1)
    except ValueError:
        return today.replace(year=today.year + 1, day=28)


def check_finite(value: Number, label: str) -> Number:
    """Reject NaN, infinity and anything beyond :data:`MAX_MAGNITUDE`.

    Args:
        value: The number.
        label: Field label for the message.

    Returns:
        *value*, unchanged.

    Raises:
        PydanticCustomError: ``not_finite`` or ``too_large``.
    """
    number = float(value)
    if not math.isfinite(number):
        raise _fail("not_finite", f"{label} must be a finite number.")
    if abs(number) > MAX_MAGNITUDE:
        raise _fail("too_large", f"{label} is too large.")
    return value


def check_non_negative(value: Number, label: str) -> Number:
    """Finite, within bounds and ``>= 0``.

    Raises:
        PydanticCustomError: ``not_finite``, ``too_large`` or ``negative``.
    """
    check_finite(value, label)
    if float(value) < 0:
        raise _fail("negative", f"{label} must be 0 or more.")
    return value


def check_positive(value: Number, label: str) -> Number:
    """Finite, within bounds and ``> 0``.

    Raises:
        PydanticCustomError: ``not_finite``, ``too_large`` or ``not_positive``.
    """
    check_finite(value, label)
    if float(value) <= 0:
        raise _fail("not_positive", f"{label} must be more than 0.")
    return value


def check_percent(value: Number, label: str) -> Number:
    """A percentage between 0 and 100.

    Raises:
        PydanticCustomError: ``not_finite`` or ``out_of_range``.
    """
    check_finite(value, label)
    if not 0 <= float(value) <= 100:
        raise _fail("out_of_range", f"{label} must be between 0 and 100.")
    return value


def check_signed_percent(value: Number, label: str) -> Number:
    """A percentage between -100 and 100 (a return can be negative).

    Raises:
        PydanticCustomError: ``not_finite`` or ``out_of_range``.
    """
    check_finite(value, label)
    if not -100 <= float(value) <= 100:
        raise _fail("out_of_range", f"{label} must be between -100 and 100.")
    return value


def check_date(value: date, label: str, latest: Optional[date] = None) -> date:
    """A date between :data:`MIN_DATE` and *latest* (default :func:`max_date`).

    Args:
        value: The date.
        label: Field label for the message.
        latest: Upper bound; None = one year after today.

    Returns:
        *value*, unchanged.

    Raises:
        PydanticCustomError: ``date_out_of_range``.
    """
    latest = latest or max_date()
    day = value.date() if isinstance(value, datetime) else value
    if not MIN_DATE <= day <= latest:
        raise _fail(
            "date_out_of_range",
            f"{label} must be between {MIN_DATE.isoformat()} "
            f"and {latest.isoformat()}.",
        )
    return value


def check_date_string(
    value: str,
    label: str,
    latest: Optional[date] = None,
    allow_time: bool = True,
) -> str:
    """A ``YYYY-MM-DD`` string (optionally with a time part) in range.

    Imports keep the statement's time of day (``2026-01-31T18:14:15``), so a
    time part is accepted unless *allow_time* is False.

    Args:
        value: The string as sent.
        label: Field label for the message.
        latest: Upper bound; None = one year after today.
        allow_time: Accept ``YYYY-MM-DDTHH:MM[:SS]``.

    Returns:
        The string with surrounding whitespace removed.

    Raises:
        PydanticCustomError: ``date_format`` or ``date_out_of_range``.
    """
    text = (value or "").strip()
    bad_format = _fail("date_format", f"{label} must be a date like 2026-01-31.")
    if not _DATE_STRING_RE.match(text) or (not allow_time and len(text) > 10):
        raise bad_format
    try:
        day = date.fromisoformat(text[:10])
        if len(text) > 10:
            datetime.fromisoformat(text)
    except ValueError:
        raise bad_format
    check_date(day, label, latest)
    return text


def check_currency(value: str, label: str = "Currency") -> str:
    """A 3-letter currency code, upper-cased.

    Raises:
        PydanticCustomError: ``currency_format``.
    """
    code = (value or "").strip().upper()
    if not re.fullmatch(r"[A-Z]{3}", code):
        raise _fail("currency_format", f"{label} must be a 3-letter code like EUR.")
    return code


def check_tx_type(value: str) -> str:
    """A known transaction type, lower-cased.

    Raises:
        PydanticCustomError: ``tx_type``.
    """
    kind = (value or "").strip().lower()
    if kind not in TX_TYPES:
        raise _fail("tx_type", f"Type must be one of: {', '.join(TX_TYPES)}.")
    return kind


def check_tx_quantity(value: Number, tx_type: Optional[str]) -> Number:
    """Quantity rule: > 0, except >= 0 for dividend/interest (or unknown type).

    Args:
        value: The quantity (split: the ratio).
        tx_type: Transaction type; None = not known yet, so only >= 0.

    Raises:
        PydanticCustomError: on a breach.
    """
    if tx_type is None or tx_type.lower() in INCOME_TX_TYPES:
        return check_non_negative(value, "Quantity")
    return check_positive(value, "Quantity")


def check_tx_price(value: Number, tx_type: Optional[str]) -> Number:
    """Price rule: >= 0, except any sign for dividend/interest (or unknown type).

    Args:
        value: The price.
        tx_type: Transaction type; None = not known yet, so only finite.

    Raises:
        PydanticCustomError: on a breach.
    """
    if tx_type is None or tx_type.lower() in INCOME_TX_TYPES:
        return check_finite(value, "Price")
    return check_non_negative(value, "Price")


def body_error(field: str, exc: PydanticCustomError, value: Any) -> Exception:
    """A 422 with the same shape as a schema error, for checks in a router.

    Args:
        field: Body field name, the last element of ``loc``.
        exc: The error raised by one of the checks here.
        value: The offending input.

    Returns:
        A :class:`RequestValidationError` to raise.
    """
    return RequestValidationError(
        [
            {
                "type": exc.type,
                "loc": ("body", field),
                "msg": exc.message(),
                "input": value,
            }
        ]
    )


def json_safe(value: Any) -> Any:
    """Copy of *value* with NaN/infinity floats replaced by their string form.

    A 422 echoes the offending ``input``; a NaN there cannot be written as
    JSON and would turn the 422 into a 500.

    Args:
        value: Validation errors (lists, dicts, tuples, scalars).

    Returns:
        The same structure, JSON-encodable.
    """
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    if isinstance(value, dict):
        return {k: json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return type(value)(json_safe(v) for v in value)
    return value


def labelled(check: Any) -> AfterValidator:
    """Wrap ``check(value, label)`` as a validator that labels by field name.

    Args:
        check: One of the ``check_*`` functions taking ``(value, label)``.

    Returns:
        An ``AfterValidator`` for ``Annotated[...]``.
    """

    def validator(value: Any, info: ValidationInfo) -> Any:
        return check(value, label_for(info.field_name))

    return AfterValidator(validator)


def _date_in_range(value: date, info: ValidationInfo) -> date:
    return check_date(value, label_for(info.field_name))


def _plan_date_in_range(value: date, info: ValidationInfo) -> date:
    return check_date(value, label_for(info.field_name), MAX_PLAN_DATE)


def _date_string(value: str, info: ValidationInfo) -> str:
    return check_date_string(value, label_for(info.field_name))


def _day_string(value: str, info: ValidationInfo) -> str:
    return check_date_string(value, label_for(info.field_name), allow_time=False)


def _plan_day_string(value: str, info: ValidationInfo) -> str:
    return check_date_string(
        value, label_for(info.field_name), MAX_PLAN_DATE, allow_time=False
    )


# Any sign, finite, |x| <= MAX_MAGNITUDE.
Finite = Annotated[float, labelled(check_finite)]
# Finite and >= 0.
NonNegative = Annotated[float, labelled(check_non_negative)]
# Finite and > 0.
Positive = Annotated[float, labelled(check_positive)]
# 0..100.
Percent = Annotated[float, labelled(check_percent)]
# -100..100.
SignedPercent = Annotated[float, labelled(check_signed_percent)]
# A past event: 1970-01-01 .. today + 1 year.
CalendarDate = Annotated[date, AfterValidator(_date_in_range)]
# A plan: 1970-01-01 .. 2199-12-31.
PlanDate = Annotated[date, AfterValidator(_plan_date_in_range)]
# 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM:SS', 1970-01-01 .. today + 1 year.
DateString = Annotated[str, AfterValidator(_date_string)]
# 'YYYY-MM-DD' only, 1970-01-01 .. today + 1 year.
DayString = Annotated[str, AfterValidator(_day_string)]
# 'YYYY-MM-DD' only, 1970-01-01 .. 2199-12-31.
PlanDayString = Annotated[str, AfterValidator(_plan_day_string)]
# 3 letters, upper-cased.
Currency = Annotated[str, labelled(check_currency)]

__all__ = [
    "MIN_DATE",
    "MAX_PLAN_DATE",
    "MAX_MAGNITUDE",
    "INCOME_TX_TYPES",
    "TX_TYPES",
    "label_for",
    "max_date",
    "check_finite",
    "check_non_negative",
    "check_positive",
    "check_percent",
    "check_signed_percent",
    "check_date",
    "check_date_string",
    "check_currency",
    "check_tx_type",
    "check_tx_quantity",
    "check_tx_price",
    "body_error",
    "labelled",
    "json_safe",
    "Finite",
    "NonNegative",
    "Positive",
    "Percent",
    "SignedPercent",
    "CalendarDate",
    "PlanDate",
    "DateString",
    "DayString",
    "PlanDayString",
    "Currency",
]
