# Price updates and market data

> Moved out of `CLAUDE.md` on 2026-09-25 so it isn't loaded into every session. CLAUDE.md keeps the must-know gotchas and links here; this file is the full reference. "See the X section" means the matching file in `docs/features/`, or CLAUDE.md.

### Price Updates
Daily cron at **20:00 UTC** via `~/scripts/portf-update-prices.sh`. Manual CLI: `docker exec -e PORTF_API_KEY=... portf_backend_dev python3 -m portf_manager.cli update-prices`

On-demand via API (powers the dashboard "Refresh prices" button):
- `POST /api/v1/analytics/trigger-price-update` — starts a background thread; returns `{"status":"started","started_at":…}` or 409 if already running. Query params `symbols` (repeatable; default every auto-priced asset) and `source` (`api` default, `cron`, `manual`; the label on the run record).
- **The CLI in server mode delegates to that endpoint** (`PortfolioManagerCLI._run_price_update_on_server`): it triggers the run, polls `price-update-status` every 2 s (30 min cap), then reads the newest `update-runs` record stamped at or after the trigger's `started_at` and prints the usual summary from it; exit 1 on a 409, a timeout, a run with errors, or no run record (the server thread died). `run_price_update(db)` needs the real `Database` — the price guard reads and writes `app_settings` and `app_logs` — and `PortfolioHTTPClient` is not one: from 2026-10-18 (the guard's commit) to 2026-10-21 the cron ran the updater against the HTTP client and every one of the 62 assets failed with `'PortfolioHTTPClient' object has no attribute 'get_setting'`, while the wrapper script's exit code was the snapshot curl's, so cronwrap reported ✅ each night. Local mode still runs the updater in-process.
- `GET /api/v1/analytics/price-update-status` — returns `{"running": bool, "started_at": "..."}`
- Core logic in `portf_manager/services/price_updater.py::run_price_update(db, symbols=None, source="api")` — shared by CLI and API. Records each run in `price_update_runs`. CLI passes `source="manual"` (specific symbols) or `source="cron"` (all assets). After the prices, the same run calls `_refresh_valuations` (`services/indexa.refresh_account_valuations`, never raises) and reports `valuations_refreshed`/`valuation_errors` in the result dict. **`_CRYPTO_YF_OVERRIDES` lives here** (single source of truth); analytics.py imports it from here — do not define a local copy.

- **A price is stored under its own day, not the fetch day (2026-12-19).** `APIClient.fetch_latest_prices` keeps the day of each symbol's latest close in `last_price_dates` (reset on every call; a price from the `fast_info` retry has none), and `run_price_update` stores the row under that day (`_quote_day`: missing, unreadable or future → today, as before). Yahoo publishes a mutual fund's value about two trading days late; stored under the fetch day, the six funds' history ran two to three days behind PDT and Yahoo's own series, the total value lagged, and the pfm-against-PDT comparison showed a value difference instead of an older price. A run that finds no newer value now replaces the same row instead of adding weekend copies. `compute_data_freshness` gives a `mutual_fund` `FUND_NAV_LAG_DAYS` (3) extra days before its price counts as stale. History written before the fix is repaired once with `scripts/redate_fund_prices.py --db portfolio.db [--apply]` (`services/price_redate.py`): for each auto-priced mutual fund it removes the daily-update rows (source `yfinance`) that are not Yahoo's close for that day and stores Yahoo's dated closes instead, from the first daily row to Yahoo's newest close; manual and `yfinance-backfill` rows are kept, and the snapshot history is marked for recomputing. Preview without `--apply`; back the database up first.
- **GBX**: yfinance returns UK stocks in GBX (pence). `fetch_latest_prices` auto-converts when `fast_info.currency == "GBp"` (÷100). Never store raw yfinance prices for UK ISINs without this check.
- **Crypto**: `{SYM}-EUR` format. Some tokens need `_CRYPTO_YF_OVERRIDES` (e.g. `SUI → ("SUI20947-USD", "USD")`); USD results converted to EUR before storing.
- Holdings EUR conversion via `XYZEUR=X` FX tickers.
- **Currency self-healing**: for every non-crypto asset priced this run, `run_price_update` also calls `APIClient.get_quote_currency(ticker)` (normalizes GBX `"GBp"` → `"GBP"` the same way `fetch_latest_prices` does) and compares it to the asset's stored `currency`. A mismatch — e.g. an asset auto-created as `EUR` by a heuristic import that's actually priced in USD or GBP by yfinance — self-corrects `assets.currency` via `db.update_asset()` and logs a warning (`Currency corrected for {symbol}: {old} -> {new}`); it does not touch already-stored `prices` rows or existing `transactions.currency` (a one-off historical mismatch there needs a manual fix, same as the IJPA.L/XDWS.L/CTEC.AS/MXFP.L MyInvestor holdings corrected 2026-08-18). A transaction whose currency differs from its asset's is still handled correctly by the cost math: `positions.native_positions` converts it at trade-date FX (see `docs/claude-reference/core-patterns-and-gotchas.md`, "Trade currency vs asset currency"). The cleaner fix for such an asset is a same-currency listing ticker (e.g. the Xetra `.DE` listing for EUR trades) plus re-fetching its stored prices. Crypto is excluded — its `_CRYPTO_YF_OVERRIDES` currency is intentionally the post-conversion EUR label, not yfinance's raw quote currency, so the check would misfire there.

### Market Data API (`portf_server/routers/market.py` + `portf_manager/market.py`)
Single market-data source for web, MCP, cron:
- `GET /api/v1/market/quotes?symbols=A,B,C&max_age=` (batch, ≤50 — `_MAX_BATCH`, 400 above it), `/market/quote/{symbol}`, `/market/fx?currencies=`, `/market/fundamentals/{symbol}`. The router floors `max_age` at `_MIN_MAX_AGE` (60 s).
- kv_cache keys: `mkt:quote:*`, `mkt:fx:*`, `mkt:fund:*`, `mkt:fundcomp:*` (`get_fund_composition`, used by `services/fund_profiles.py`). Stale-on-failure: last value with `stale: true`.
- `get_market_profile(db, symbol, max_age=21600)` (`mkt:profile:*`): the full Yahoo `info` picture grouped as `profile`, `price`, `valuation`, `financials`, `dividends`, `analysts`, `fund` (field map in `_PROFILE_GROUPS`; only fields Yahoo has are present). GBp listings are converted to GBP for the keys in `_PROFILE_PENCE_KEYS`; totals such as market cap are left alone, and so are `dividend_rate` and EPS, which Yahoo already reports in pounds. A failed fetch serves the cached value flagged `stale`, or `{error, source: "error"}`, never an empty profile. Used by the chat tool `get_market_data`, which adds `composition` (ETFs and funds) and `news`. Test seam: `market._fetch_info_live`.
- **Read `previous_close` via subscript, never `fast_info.get()` with snake_case — it silently returns None.**
- `portf_manager.market.get_fx_eur_on(db, currency, on_date)` — historical FX at a date (nearest prior trading day), one yfinance call per currency-year, kv_cache key `mkt:fxhist:{CUR}:{year}`. Returns `(rate, stale)`; stale=True means current-rate fallback.
- All routers delegate to `portf_manager.market`; external scripts call the HTTP API.

### Current FX: staleness, last good rate, plausibility guard (2026-11-29)

**Incident (2026-11-29 10:09 CET).** Right after a forced history rebuild,
`/analytics/performance?period=all` showed a lower current value, IRR and total
return; minutes later and since then it was normal. Cause: the rebuild was
preceded by a code change in the live checkout, so `uvicorn --reload` started a
new worker 61 s before the request. `portfolios._FX_CACHE` was **pre-seeded with
hard-coded rates stamped "fresh"** (USD 0.858, from the initial release) and served
them, without any fetch, for the first 30 minutes of every worker. The kv_cache
held the real rate (~6 % higher for USD), so the USD part of the portfolio was
valued ~6 % low until the seed expired. yfinance did not fail; no stored price changed.

How "today's EUR rate" now works:
- `market.get_fx_eur_info(db, cur, max_age)` → `{currency, rate, stale, as_of, source, reason}`.
  Order: kv_cache `mkt:fx:{CUR}` no older than `max_age` (`source: cache`) → live
  yfinance (`live`, stored with a 400-day TTL, `_FX_STORE_TTL`) → **last good rate**
  (the cached live rate of any age, else the newest stored daily close from
  `mkt:fxhist:{CUR}:{year}`; `last_good`, `stale: true`) → the static `_FX_FALLBACK`
  table only when nothing at all is stored (`default`, `stale: true`, `as_of: null`).
  `get_fx_eur` is a thin `(rate, stale)` wrapper. Test seam: `market._fetch_fx_live(cur)`.
- The live fetch runs in a small thread pool with a wall-clock timeout
  (`_FX_LIVE_TIMEOUT`, 6 s): yfinance has none of its own. A failure, timeout, or a
  None/0/negative/NaN value counts as failed and is logged with the reason.
- **Plausibility guard** (`fx_move_plausible`): a live rate more than 10 % from the
  last good rate (majors: USD GBP CHF JPY SEK DKK NOK CAD AUD; 25 % for others) is
  rejected, logged (`FX USD->EUR: live rate … rejected: …`), not stored, and the
  last good rate is served stale. A last good rate older than 7 days
  (`_FX_GUARD_MAX_AGE`) no longer vetoes, so a genuine large move is accepted then.
- Router layer (`portfolios._get_fx_info` / `_get_fx_rate`, used by every
  "value now" caller): per-worker L1 `_FX_L1` (30 min for fresh answers, 5 min for
  stale ones, so an outage costs one bounded fetch per currency per 5 min). **No
  seeded rates**; tests seed L1 in `tests/conftest.py` (`TEST_FX_RATES`).
- **One rate per currency per request** (`portf_server/fx_context.py`): inside an
  FX scope the first answer for a currency is pinned for the rest of the request,
  and `_get_fx_rate_on` / analytics `_fx_on` for today or later return that same
  pinned rate (they used to call `get_fx_eur_on`, a second lookup with its own
  `max_age`, and memoised today's rate for the worker's lifetime).
- `@fx_scoped` endpoints add, additively: `fx_stale`, `fx_as_of` (oldest rate
  used), `fx_stale_currencies`, `fx_note` (one sentence, only when stale) and
  `fx_rates` (`{CUR: {rate, as_of, stale, source}}`). Wrapped: `/analytics/performance`,
  `/analytics/progress`, `/analytics/portfolio-comparison` (list response: rates
  pinned, no keys), `/portfolios/holdings`, `/portfolios/values`, `/networth/`,
  `/networth/balance-sheet`. `/market/fx` rows gained `as_of` and `source`.
- Different currencies can still have different `as_of`s in one response (USD
  stale, GBP live): that is reported per currency, never hidden.
- `GET /api/v1/sectors/` lists the known sector names; `GET /api/v1/sectors/{symbol}` returns the sector and country for one symbol (`portf_server/routers/sectors.py`).

### GBX and ISIN→ticker resolution (full notes)
- **GBX normalization**: `portf_manager/currency_utils.normalize_gbx_amounts()` ÷100 on import (`imports.py` save + `sync.py` pull). Live price fetch normalizes separately in `api_client.py`, gated on `fast_info.currency == "GBp"` — a live yfinance call, so a single price-update run can (rarely) get an unexpected/missing `currency` value from Yahoo and silently skip the ÷100, storing every held GBP asset ~100x too high for just that one run (confirmed real incident: 2026-08-12, self-corrected the next run, isolated — see PROJECT_STATUS v2.5.50). Since v2.5.80 a **price-spike guard** (`portf_manager/services/price_guard.py`, called from `run_price_update` after the currency self-healing) holds such a price instead of storing it: a fetched price outside `|ln(new/prev)| > ln(1.5)·√days` (days since the last stored price, minimum 1; symmetric, so ×100 and ÷100 are both caught) is **held**, not stored. A later fetch on another day within 5 % of the held price **confirms** it (stored, hold dropped); one back inside the band **clears** it (the glitch is gone, hold dropped); a repeat the same day stays held. The held observation lives in `app_settings` key `price_guard:{asset_id}` (JSON `price/date/prev_price/prev_date/ratio/source`; no migration). A held symbol is in `skipped_symbols` and the new `held_symbols` of the run result, gets an `api_errors` line, an `app_logs` event (`price.guard.held` / `.confirmed` / `.cleared`) and an Action Item (`check_held_prices`). Manual prices (`POST /assets/{id}/prices`) never pass through the guard, so storing one is the way to resolve a real repricing at once. `MAX_DAILY_MOVE = 0.5` is chosen (wider than any exchange daily limit, far inside a ×100 error). An asset with no stored price is never held. A genuine move beyond the band (e.g. a crypto crash) is held for one day until the next fetch confirms it. Missing the ÷100 entirely (e.g. on import) → cost basis 100× too high. `currency_utils.is_gbx` caches successful lookups only — a failed Yahoo lookup returns False but isn't cached, so one outage can't pin a UK symbol as non-GBX for the life of the process.
- **ISIN→ticker resolution currency guard** (`portf_manager/ticker_resolver.py`): OpenFIGI's mapping response has **no currency field**, so `_pick_best_ticker` infers a venue's currency from its exchange code (`_CURRENCY_BY_EXCHANGE`) and discards any candidate on a wrong-currency venue — a EUR ETF and an unrelated US stock routinely share a bare ticker string ("PRAB"), and a suffix-less Yahoo symbol resolves to the US one. `_verify_yf(sym, expected_currency)` is the second half: the quote's own `fast_info.currency` must match (GBX≈GBP; a missing currency field is *not* rejected). Net effect: the resolver returns **`None` rather than a wrong-currency ticker** when it can't find a verifiable same-currency listing — those assets need a manual `ticker` (via `PUT /api/v1/assets/{id}`). `_yf_ticker_for_exchange`'s `_SUFFIX` map now carries the real OpenFIGI Bloomberg codes (`GR`→`.DE`, `FP`→`.PA`, `NA`→`.AS`, …), not just the pretty aliases. Known gap: `_pick_best_ticker` returns a bare ticker string and the caller re-derives the exchange by first-match, so when the same ISIN lists on several right-currency venues the *first* one wins even if another has the better Yahoo listing.

## Latest movers

`GET /api/v1/portfolios/movers?limit=3` returns `{up, down, as_of, counted,
skipped}`: held positions ranked by the EUR effect of the change between their
last two stored prices (`portf_manager/services/movers.py`, pure). Nothing is
fetched. A move is "since the previous stored price", not strictly one day.
Cash, positions with a single price and positions whose newest price is older
than 7 days are skipped. Feeds the Dashboard's *Latest movers* card.

## Must-know gotchas before editing

_Area: Price updates, market data. Kept here from the CLAUDE.md feature table._

A stored price's `price_date` is the day the source says the price is for, which for a mutual fund is two or more days before the fetch: never assume the newest row is dated today, and pass `price_date` when storing a price whose day you know. The chat's `get_market_data` reads `market.get_market_profile` (`mkt:profile:{SYM}`, 6 h): a new Yahoo per-share price field must also go in `_PROFILE_PENCE_KEYS` or UK listings show it 100× too high. `run_price_update(db)` takes the real `Database`, never `PortfolioHTTPClient`: in server mode the CLI delegates to `POST /analytics/trigger-price-update` (`symbols`, `source`) and reports the run record (adding a DB method to the updater broke every cron run for four nights in 2026-10). A fetched price far outside the band around the last stored one is held, not stored (`services/price_guard.py`; held state is `app_settings` `price_guard:{asset_id}`) and shown as an Action Item until a later fetch confirms it; manual prices skip the guard. yfinance returns UK prices in GBX — ÷100 when `fast_info.currency == "GBp"`. `_CRYPTO_YF_OVERRIDES` lives only in `price_updater.py`. Read `previous_close` by subscript, never `fast_info.get()` (silently None). Never pre-seed an FX cache with hard-coded rates: a "fresh" seed is served after every worker start (the 2026-11-29 performance glitch). Current FX goes through `portfolios._get_fx_rate` (or `market.get_fx_eur_info`); a new endpoint that values in EUR gets `@fx_scoped` so it reports `fx_stale`/`fx_note`. A live FX rate >10 % (majors) from the last good one is rejected, not stored. Currency self-healing skips crypto. Which assets reach Yahoo is one rule, `price_updater.yahoo_priceable(asset)`: auto-priced and of a market type (`YAHOO_PRICED_TYPES`) or with an explicit `ticker`; the daily run (all-assets path) and the history backfill both use it, so an auto-priced bond or cash asset without a ticker is no longer sent to Yahoo (a bond symbol can match an unrelated ticker). An explicit `symbols=` run is unchanged.
