"""Pytest configuration and shared fixtures.

Every test gets its own empty HOME, so nothing touches the developer's real
files (the CLI keeps its login session in ``~/.portf_session``).

Every test runs behind a network guard: a real outbound HTTP call (requests,
httpx, or yfinance's curl_cffi) fails the test, even when the code under test
swallows the error. Tests that genuinely need the network carry
``@pytest.mark.network`` and are opted in with ``PFM_LIVE_NETWORK_TESTS=1``.
"""

import logging
import os
import sys
from pathlib import Path

import pytest

# Observability is configured in the developer's .env.local, which pydantic
# reads from the working directory. Environment variables win over .env files,
# so blank them here — before anything imports the app — or every test run
# would report its deliberate errors to the real Bugsink/Phoenix. Spawned
# integration servers inherit this. test_observability passes its own settings.
for _var in ("PORTF_SENTRY_DSN", "PORTF_OTEL_ENDPOINT"):
    os.environ[_var] = ""
os.environ["PORTF_METRICS_ENABLED"] = "false"

# Make the project root importable when pytest is run from elsewhere
sys.path.insert(0, str(Path(__file__).parent.parent))

from tests.fixtures.test_fixtures import *  # noqa: E402,F401,F403

logging.getLogger("urllib3").setLevel(logging.WARNING)
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("asyncio").setLevel(logging.WARNING)


def pytest_configure(config):
    """Keep ``tmp_path`` on a RAM disk (``/dev/shm``) when there is one.

    Tests write many small SQLite commits and each one syncs to disk; on tmpfs
    a sync is free (~3x faster on DB-heavy files). An explicit ``--basetemp``
    still wins. The directory is per-process and removed in
    ``pytest_unconfigure``, so nothing piles up in RAM.
    """
    shm = Path("/dev/shm")
    if config.option.basetemp or not (shm.is_dir() and os.access(shm, os.W_OK)):
        return
    base = shm / f"pfm-pytest-{os.getuid()}-{os.getpid()}"
    config.option.basetemp = str(base)
    config._pfm_shm_basetemp = base


def pytest_unconfigure(config):
    """Remove the RAM-disk basetemp made by ``pytest_configure``."""
    import shutil

    base = getattr(config, "_pfm_shm_basetemp", None)
    if base is not None:
        shutil.rmtree(base, ignore_errors=True)


def pytest_collection_modifyitems(config, items):
    """Mark tests unit/integration/e2e by directory."""
    for item in items:
        path = Path(str(item.fspath)).parts
        for kind in ("unit", "integration", "e2e"):
            if kind in path:
                item.add_marker(getattr(pytest.mark, kind))


@pytest.fixture(autouse=True)
def _isolated_home(tmp_path_factory, monkeypatch):
    """Point HOME at an empty temp dir for the duration of the test."""
    home = tmp_path_factory.mktemp("home")
    monkeypatch.setenv("HOME", str(home))
    return home


@pytest.fixture(scope="session", autouse=True)
def _template_database(tmp_path_factory):
    """Give every fresh SQLite ``Database`` a copy of one pre-built schema.

    Building the schema runs ~70 DDL statements, each its own commit and disk
    sync (~0.35 s); about half the suite does that once per test. Here it runs
    once per session and each new DB file starts as a copy of the result
    (~8 ms). The copy is the output of ``_create_all_tables`` at
    ``DATABASE_VERSION``, so a fresh DB looks exactly as it would otherwise.
    Paths that already exist (migration tests seed an old schema first) and
    ``:memory:`` take the normal path.
    """
    import shutil

    from portf_manager.database import Database

    template = tmp_path_factory.mktemp("db_template") / "template.db"
    Database(str(template))
    original_init = Database._initialize_database

    def _initialize_from_template(self):
        path = self.db_path
        if str(path) != ":memory:" and not path.exists():
            shutil.copyfile(template, path)
        original_init(self)

    patcher = pytest.MonkeyPatch()
    patcher.setattr(Database, "_initialize_database", _initialize_from_template)
    yield template
    patcher.undo()


class _FastPbkdf2:
    """``hashlib`` stand-in whose PBKDF2 uses 1 iteration instead of 100k."""

    def __getattr__(self, name):
        import hashlib

        return getattr(hashlib, name)

    @staticmethod
    def pbkdf2_hmac(hash_name, password, salt, iterations, dklen=None):
        import hashlib

        return hashlib.pbkdf2_hmac(hash_name, password, salt, 1, dklen)


@pytest.fixture(scope="session", autouse=True)
def _fast_password_hash():
    """Password hashing in tests uses 1 PBKDF2 round (register + login cost
    two 100k-round hashes, ~0.1 s, in every authenticated test). Hash and
    verify both go through the patched call, so they still agree."""
    patcher = pytest.MonkeyPatch()
    patcher.setattr("portf_manager.auth.hashlib", _FastPbkdf2())
    yield
    patcher.undo()


@pytest.fixture(autouse=True)
def _no_history_autorepair(monkeypatch):
    """The daily snapshot would start a background history repair after a
    past-dated transaction; that thread would outlive the test (and try
    Yahoo). Tests of the repair call it directly."""
    monkeypatch.setenv("PORTF_HISTORY_AUTOREPAIR", "0")


@pytest.fixture(autouse=True)
def _no_llm_retry_sleep(monkeypatch):
    """LLM retries keep their attempts but don't wait between them."""
    monkeypatch.setenv("PORTF_LLM_RETRY_DELAY", "0")


@pytest.fixture(autouse=True)
def _no_estr_fetch(monkeypatch):
    """Risk metrics ask the ECB for €STR; unit tests use the fallback rate."""
    monkeypatch.setattr(
        "portf_manager.services.risk_free._fetch_estr", lambda start, end: None
    )
    # Real returns ask the ECB for Spanish HICP; unit tests see "unavailable".
    monkeypatch.setattr(
        "portf_manager.services.inflation._fetch_hicp", lambda start_month: None
    )


class RealNetworkCall(ConnectionError):
    """Raised in place of a real outbound HTTP request during tests."""


def _is_loopback(url: str) -> bool:
    host = str(url).split("://", 1)[-1].split("/", 1)[0].rsplit(":", 1)[0]
    return host in {"127.0.0.1", "localhost", "[::1]"}


# Deterministic "today" FX for every test. Production no longer pre-seeds the
# per-worker FX cache (stale hard-coded rates were served as fresh after each
# reload), so tests seed it here instead of reaching Yahoo. Tests of the FX
# path itself clear ``portfolios._FX_L1`` and mock at the market seam.
TEST_FX_RATES = {
    "USD": 0.858,
    "GBP": 1.153,
    "SEK": 0.092,
    "DKK": 0.134,
    "CHF": 1.062,
    "NOK": 0.086,
    "JPY": 0.0059,
}


@pytest.fixture(autouse=True)
def _seeded_fx_cache():
    """Seed the router's L1 FX cache with fresh, non-stale test rates."""
    import time

    from portf_server.routers import portfolios

    portfolios._FX_L1.clear()
    expires = time.time() + 86400
    for cur, rate in TEST_FX_RATES.items():
        portfolios._FX_L1[cur] = (
            expires,
            {
                "currency": cur,
                "rate": rate,
                "stale": False,
                "as_of": "2026-01-02T12:00:00+00:00",
                "source": "cache",
                "reason": None,
            },
        )
    yield
    portfolios._FX_L1.clear()


@pytest.fixture(autouse=True)
def _no_real_network(request, monkeypatch):
    """Fail the test if it makes a real outbound HTTP call.

    Patched at the HTTP-library level, so in-process ASGI clients still work.
    Loopback is allowed only for tests that start their own server
    (integration/e2e); in unit tests a localhost call means an unmocked
    service probe, e.g. LLM auto-detection pinging Ollama.
    """
    if request.node.get_closest_marker("network"):
        yield
        return

    allow_loopback = bool(
        request.node.get_closest_marker("integration")
        or request.node.get_closest_marker("e2e")
    )
    calls: list[str] = []

    def guard(url: str, original, *args, **kwargs):
        if allow_loopback and _is_loopback(url):
            return original(*args, **kwargs)
        calls.append(str(url))
        raise RealNetworkCall(f"real network call blocked in tests: {url}")

    import requests.adapters

    orig_send = requests.adapters.HTTPAdapter.send
    monkeypatch.setattr(
        requests.adapters.HTTPAdapter,
        "send",
        lambda self, req, *a, **k: guard(req.url, orig_send, self, req, *a, **k),
    )

    import httpx

    orig_hx = httpx.HTTPTransport.handle_request
    monkeypatch.setattr(
        httpx.HTTPTransport,
        "handle_request",
        lambda self, req: guard(req.url, orig_hx, self, req),
    )
    orig_ahx = httpx.AsyncHTTPTransport.handle_async_request

    async def async_guard(self, req):
        return await guard(req.url, orig_ahx, self, req)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", async_guard)

    try:
        from curl_cffi import requests as curl_requests
    except ImportError:
        curl_requests = None
    if curl_requests is not None:
        orig_curl = curl_requests.Session.request
        monkeypatch.setattr(
            curl_requests.Session,
            "request",
            lambda self, method, url, *a, **k: guard(
                url, orig_curl, self, method, url, *a, **k
            ),
        )

    yield
    if calls:
        pytest.fail(
            "Test made real network call(s); mock them or mark the test "
            f"@pytest.mark.network: {sorted(set(calls))}",
            pytrace=False,
        )


# EUR per unit, for every PDT export in the suite (see ``_pdt_fixed_fx``).
PDT_TEST_FX = {"USD": 0.8, "GBP": 1.25, "SEK": 0.1, "DKK": 0.125}


@pytest.fixture(autouse=True)
def _pdt_fixed_fx(monkeypatch):
    """PDT exports add a trade-date exchange rate to foreign-currency rows.
    Give them a fixed table instead of Yahoo's history, so every export test
    is offline and exact. A currency outside the table has no rate."""

    def fixed(_db, currency, _on):
        if currency not in PDT_TEST_FX:
            raise LookupError(f"no test rate for {currency}")
        return PDT_TEST_FX[currency], False

    monkeypatch.setattr("portf_manager.parsers.pdt_xlsx_parser._historic_fx", fixed)
