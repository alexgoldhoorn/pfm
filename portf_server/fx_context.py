"""Request-scoped FX: one rate per currency per response, and its freshness.

Every "value now in EUR" lookup goes through
``portf_server.routers.portfolios._get_fx_rate``. Inside an :func:`fx_scope`
(or an endpoint wrapped with :func:`fx_scoped`) the first lookup of a currency
pins its rate for the rest of the request, so two figures in one response can
never use two different USD rates, and the scope remembers each rate's
``as_of``/``stale`` so the response can say when FX could not be refreshed.

``fx_scoped`` adds these keys to a dict response (additive):

- ``fx_stale`` (bool): some rate used is not a fresh live/cached rate.
- ``fx_as_of`` (str | None): ISO UTC time of the oldest rate used.
- ``fx_stale_currencies`` (list[str]): the currencies served stale.
- ``fx_note`` (str | None): one sentence for the UI, set only when stale.
- ``fx_rates`` (dict): per currency ``{rate, as_of, stale, source}``.
"""

import functools
import inspect
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime
from typing import Any, Callable, Iterator, Optional


class FxScope:
    """The FX rates one request has used, keyed by currency."""

    def __init__(self) -> None:
        self.rates: dict[str, dict] = {}

    def meta(self) -> dict:
        """Freshness summary of the rates used, for the response.

        Returns:
            The ``fx_*`` keys described in the module docstring.
        """
        foreign = {c: i for c, i in self.rates.items() if c != "EUR"}
        stale = sorted(c for c, i in foreign.items() if i.get("stale"))
        as_ofs = [i["as_of"] for i in foreign.values() if i.get("as_of")]
        return {
            "fx_stale": bool(stale),
            "fx_as_of": min(as_ofs) if as_ofs else None,
            "fx_stale_currencies": stale,
            "fx_note": fx_note(foreign, stale),
            "fx_rates": {
                c: {
                    "rate": round(float(i["rate"]), 6),
                    "as_of": i.get("as_of"),
                    "stale": bool(i.get("stale")),
                    "source": i.get("source"),
                }
                for c, i in sorted(foreign.items())
            },
        }


def _short_time(iso: str) -> str:
    """'2026-11-29T09:37:41+00:00' → '2026-11-29 09:37 UTC'."""
    try:
        return datetime.fromisoformat(iso).strftime("%Y-%m-%d %H:%M UTC")
    except ValueError:
        return iso


def fx_note(rates: dict[str, dict], stale: list[str]) -> Optional[str]:
    """One sentence on the stale rates, or None when every rate is fresh.

    Args:
        rates: Per currency info dicts (``rate``, ``as_of``, ``source``).
        stale: The currencies served stale.

    Returns:
        A plain-text sentence for the UI and the MCP tools.
    """
    if not stale:
        return None
    parts = []
    for cur in stale:
        info = rates[cur]
        if info.get("source") == "default" or not info.get("as_of"):
            parts.append(f"{cur} uses a built-in approximate rate")
        else:
            parts.append(
                f"{cur} uses the last good rate from {_short_time(info['as_of'])}"
            )
    return (
        "Exchange rates could not be refreshed: "
        + "; ".join(parts)
        + ". EUR values of those holdings may be slightly off."
    )


_SCOPE: ContextVar[Optional[FxScope]] = ContextVar("pfm_fx_scope", default=None)


def current_scope() -> Optional[FxScope]:
    """The active request's FX scope, or None outside one."""
    return _SCOPE.get()


@contextmanager
def fx_scope() -> Iterator[FxScope]:
    """Open an FX scope, or join the one already active (nested calls).

    Yields:
        The active :class:`FxScope`.
    """
    existing = _SCOPE.get()
    if existing is not None:
        yield existing
        return
    scope = FxScope()
    token = _SCOPE.set(scope)
    try:
        yield scope
    finally:
        _SCOPE.reset(token)


def fx_scoped(endpoint: Callable[..., Any]) -> Callable[..., Any]:
    """Run a plain-``def`` endpoint in an FX scope and add the ``fx_*`` keys.

    The keys are added only to a dict response and never overwrite a key the
    endpoint set. The signature is kept (``functools.wraps``) so FastAPI
    resolves the same dependencies.

    Args:
        endpoint: The route function.

    Returns:
        The wrapped function.
    """
    if inspect.iscoroutinefunction(endpoint):
        raise TypeError("fx_scoped wraps plain def endpoints only")

    @functools.wraps(endpoint)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        with fx_scope() as scope:
            result = endpoint(*args, **kwargs)
            if isinstance(result, dict):
                for k, v in scope.meta().items():
                    result.setdefault(k, v)
            return result

    return wrapper
