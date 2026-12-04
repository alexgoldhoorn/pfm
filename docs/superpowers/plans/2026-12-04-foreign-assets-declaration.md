# Foreign-Assets Declaration Check Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tell the user, per year and per block (accounts, securities, crypto), whether Modelo 720 / 721 must be filed, with the rows to file.

**Architecture:** A nullable `portfolios.custody_country` says where an account is held; one service (`services/foreign_assets.py`) replays positions, cash and bank balances to the valuation day and applies the thresholds; an analytics endpoint, a Tax-tab card, an MCP tool and an Action Item read that one service.

**Tech Stack:** Python 3.13, FastAPI, SQLite, vanilla JS, pytest.

**Spec:** `docs/superpowers/specs/2026-12-04-foreign-assets-declaration-design.md`

## Global Constraints

- Work only in the worktree `~/repos/pfm-foreign-assets`; tooling via `UV_PROJECT_ENVIRONMENT=~/.cache/pfm-venv uv run …`.
- Threshold `50000.0` EUR per block; re-file increase `20000.0` EUR; filing window 1 January to 31 March of `year + 1`.
- "Abroad" = `custody_country` set and not `ES`. Never infer from an ISIN.
- No verdict `no_need` while a contributing portfolio is unclassified or a held asset has no price: `incomplete`.
- Schema version 49; table in BOTH `_create_all_tables` and `_migrate_to_v49`.
- Blocking endpoints are plain `def`; single-segment routes before `/{id}` routes.
- Tests: no network (inject `fx_on`), invented names, ISINs from the `US0000000001` family, files under `tmp_path`.
- Comments on the line before the code; type hints; Google docstrings; black 88; flake8 clean.
- Every response carries `note`: "Informational only, not tax advice. Check the current AEAT rules before filing."

## Review Focus

1. Year before 1 October of the current year: no Q4 yet. Expect `q4_average_eur: null`, `provisional: true`, no crash (Task 2 test).
2. A foreign portfolio holding an asset with no stored price on or before the day: verdict `incomplete`, never `no_need` (Task 2 test).
3. Lower-case or padded country input (`" de "`): stored as `DE`; a non two-letter value is a 422 (Task 1 and Task 3 tests).
4. A year with no data at all (before the first transaction): zero-valued blocks, verdict `no_need`, empty rows (Task 2 test).
5. A foreign bank account overdrawn (negative balance) nets against other foreign accounts (Task 2 test).

---

### Task 1: Schema v49, database methods, portfolio API field

**Files:**
- Modify: `portf_manager/database.py` (version, `_create_all_tables` portfolios column + new table, `_migrate_to_v49`, `create_portfolio`, `update_portfolio`, three new methods)
- Modify: `portf_server/routers/portfolios.py` (`KNOWN_BROKERS` gets `country`; create/update schemas; list response)
- Modify: `tests/test_database.py` (every `== 48` → `== 49`), `tests/unit/test_schema_v48.py` (the `== 48` pin becomes `>= 48`-safe: assert `version == DATABASE_VERSION`), `tests/unit/test_schema_fresh.py` if it lists tables
- Test: `tests/unit/test_schema_v49.py`, `tests/unit/test_portfolio_custody_country.py`

**Interfaces — produces:**
- `Database.create_portfolio(..., custody_country: Optional[str] = None)`
- `Database.update_portfolio(pid, custody_country=<str|None>)` — `None` writes NULL
- `Database.upsert_foreign_declaration(year: int, block: str, value_eur: float, filed_on: Optional[str] = None, note: Optional[str] = None) -> None`
- `Database.list_foreign_declarations() -> List[Dict]` (keys `year, block, value_eur, filed_on, note`; ordered by year, block)
- `Database.delete_foreign_declaration(year: int, block: str) -> bool`
- `portf_server.routers.portfolios.suggested_country(name: str) -> Optional[str]`
- `GET /portfolios/` rows carry `custody_country` (str|null) and `custody_country_suggested` (str|null)

Table: `foreign_declarations(year INTEGER NOT NULL, block TEXT NOT NULL CHECK (block IN ('accounts','securities','crypto')), value_eur REAL NOT NULL, filed_on TEXT, note TEXT, PRIMARY KEY (year, block))`.
`KNOWN_BROKERS` countries: myinvestor ES, indexa capital ES, degiro NL, trade republic DE, coinbase IE, binance (none), mintos LV, bondora EE, interactive brokers IE, ibkr IE, etoro CY, revolut LT, xtb PL. These are suggestions only.
Validation (Pydantic, shared validator): strip, upper, must match `^[A-Z]{2}$`; empty string means null.

- [ ] Step 1: write `test_schema_v49.py` modelled on `test_schema_v48.py`: a v48 DB (drop column and table, stamp 48) migrates to `DATABASE_VERSION == 49` with `custody_country IS NULL` and `list_foreign_declarations() == []`; rerunning `_migrate_to_v49` is harmless; upsert twice on `(2026, 'accounts')` keeps one row with the second value; `block='property'` raises `sqlite3.IntegrityError`; delete returns True then False.
- [ ] Step 2: write `test_portfolio_custody_country.py` (API, existing client fixture pattern from `tests/unit/test_perf_exclude.py`): POST with `" de "` → GET shows `"DE"`; PUT `custody_country: null` clears it; PUT `"Germany"` → 422; a portfolio named "Degiro" with none stored returns `custody_country: null`, `custody_country_suggested: "NL"`.
- [ ] Step 3: run both, expect failures.
- [ ] Step 4: implement; bump every `== 48`.
- [ ] Step 5: `uv run pytest tests/unit/test_schema_v49.py tests/unit/test_portfolio_custody_country.py tests/unit/test_schema_v48.py tests/unit/test_schema_fresh.py tests/test_database.py -q` → all pass.
- [ ] Step 6: commit `feat(db): schema v49, custody country and foreign declarations`.

### Task 2: The service

**Files:**
- Create: `portf_manager/services/foreign_assets.py`
- Modify: `portf_manager/services/cash_ledger.py` (extract `cash_events`)
- Test: `tests/unit/test_foreign_assets.py`, existing cash-ledger tests stay green

**Interfaces:**
- Consumes: Task 1 methods; `attribution._price_on(db, asset_id, on, cache)`; `positions.positions_by_day`; `fx_convert.fx_on_for(db)`.
- Produces:
  - `cash_ledger.cash_events(db, fx_on, transactions=None) -> list[tuple[int, str, float]]` — `(portfolio_id, 'YYYY-MM-DD', signed_eur)`; `cash_by_portfolio` is rebuilt on it with unchanged output.
  - `foreign_assets.compute_foreign_assets(db, year: Optional[int] = None, today: Optional[date] = None, fx_on: Optional[Callable[[str, Any], float]] = None) -> dict`
  - `foreign_assets.check_foreign_assets(db, today: Optional[date] = None) -> list[dict]`
  - Constants `THRESHOLD_EUR = 50000.0`, `REFILE_INCREASE_EUR = 20000.0`, `STALE_PRICE_DAYS = 10`, `NOTE`.

Result shape:
```
{year, as_of, provisional, deadline: {from, to, days_left},
 blocks: [{key, form, label, value_eur, q4_average_eur, threshold_eur,
           refile_increase_eur, last_declared: {year, value_eur}|None,
           verdict, reason, rows: [...]}],          # accounts, securities, crypto
 unclassified: [{portfolio_id, name, account_type, suggested_country}],
 not_covered: [{name, category, amount_eur}],
 warnings: [str], note}
row = {portfolio_id, custodian, country, kind, name, symbol, isin, quantity,
       value_eur, q4_average_eur, price_date, stale_price}
```
`kind` is `position` | `bank_account` | `broker_cash`. `form` is `"720"` for accounts and securities, `"721"` for crypto. `year` defaults to the current year in January–March minus one? No: default is `today.year`; the Action Item passes `today.year - 1`.

Rules the tests do not fully determine:
- Valuation day = `min(date(year, 12, 31), today)`; `provisional = valuation day < 31 Dec`. A future year → HTTP 422 at the router; the service raises `ValueError`.
- Q4 window = 1 October to the valuation day; empty window → `q4_average_eur None`. Average = mean of the end-of-day balance over every calendar day in the window. Bank: the balance of the last balance-bearing row on or before the day, converted at that day's FX; days before the first known balance are left out of the mean. Broker cash: running sum of `cash_events` up to the day. Cash-type asset positions use their valuation-day value as their Q4 average and add the warning "Q4 average of <name> uses its year-end value".
- Block of a position: `asset_type == 'crypto'` → crypto; `'cash'` → accounts; else securities. Positions with quantity <= 0 are dropped. A broker-cash row is emitted only when non-zero.
- Block test value: accounts `max(value, q4_average or value)`; others `value`.
- Verdict order: (1) last declaration exists (latest `year' < year` for the block): `refile` when test value > last + 20000, else `no_need`; (2) test value > 50000 → `file`; (3) `incomplete` when a row of the block has `value_eur None`, or an unclassified portfolio could feed the block (bank → accounts; brokerage → all three); (4) `no_need`. Step 3 also overrides a step-1 `no_need`.
- `not_covered`: manual assets (not liabilities) with category `cash`, `current_account`, `savings_account`, `investment_external`, `pension`.
- `check_foreign_assets`: only when `(1, 1) <= (today.month, today.day) <= (3, 31)`; computes `today.year - 1`; one item when any block verdict is `file`, `refile` or `incomplete`: `id "tax:foreign-assets:<year>"`, `category "tax"`, `severity "high"` for file/refile else `"medium"`, `link_page "analytics"`, title names the forms due ("Modelo 720 due by 31 March: securities €X abroad").

- [ ] Step 1: tests in `test_foreign_assets.py` with a `tmp_path` DB, `fx_on=lambda c, d: {"USD": 0.5}.get(c, 1.0)`, prices written with the DB's price writer, portfolios "Example Broker DE" (DE), "Example Banco" (ES), "Example Exchange" (IE), bank "Example Bank NL" (NL):
  - securities: 100 units bought 2025-03-01, price 600 USD on 2025-12-30 → `value_eur == 30000.0`, verdict `no_need`; 200 units → `60000.0`, `file`.
  - the Spanish portfolio with the same holding contributes no row.
  - crypto asset in the IE portfolio lands in block `crypto`, `form == "721"`.
  - accounts: bank balance 40000 on 2025-09-30, 70000 from 2025-11-16 (row), 45000 on 2025-12-20 → `value_eur == 45000.0`, `q4_average_eur == round((46*40000 + 34*70000 + 12*45000)/92, 2)`, verdict `file` (average above the threshold).
  - overdrawn second foreign account −10000 nets: block value is the sum.
  - broker cash: deposit 1000 EUR booking into the DE portfolio, no buys → one `broker_cash` row of 1000.0 in accounts.
  - re-file: declaration `(2024, 'securities', 60000)`; value 75000 → `no_need`; value 80000.01 → `refile`.
  - unclassified brokerage portfolio with holdings → listed in `unclassified`, all three verdicts `incomplete` when under the threshold; a block already over the threshold stays `file`.
  - missing price → row `value_eur None`, block `incomplete`.
  - price dated 2025-12-01 for a 2025 valuation → `stale_price True`, still valued.
  - `year=2025, today=date(2025, 6, 1)` → `provisional True`, accounts `q4_average_eur is None`.
  - `year=2019` (before any data) → three blocks, values `0.0`, `no_need`, `rows == []`.
  - `compute_foreign_assets(db, 2031, today=date(2026, 12, 4))` raises `ValueError`.
  - `check_foreign_assets`: `today=date(2026, 2, 1)` with 2025 over the threshold → one item, id `tax:foreign-assets:2025`, severity `high`; `today=date(2026, 4, 1)` → `[]`.
- [ ] Step 2: run, expect failures.
- [ ] Step 3: implement (`cash_events` first, run the existing cash-ledger and balance-sheet tests).
- [ ] Step 4: `uv run pytest tests/unit/test_foreign_assets.py tests/unit -q -k "foreign or cash or balance_sheet"` → pass.
- [ ] Step 5: commit `feat(tax): foreign-assets declaration service (Modelo 720/721)`.

### Task 3: API and Action Item

**Files:**
- Modify: `portf_server/routers/analytics.py` (three routes next to `/tax-optimizer`), `portf_manager/services/action_items.py` (register `check_foreign_assets` next to `check_year_end_tax`)
- Test: `tests/unit/test_foreign_assets_api.py`

**Interfaces — produces:**
- `GET /api/v1/analytics/foreign-assets?year=` → the service dict; future year → 422.
- `PUT /api/v1/analytics/foreign-assets/declarations/{year}/{block}` body `{value_eur: float >= 0, filed_on: Optional[date], note: Optional[str] (max 500)}` → `{year, block, value_eur, filed_on, note}`; unknown block → 422.
- `DELETE` same path → 204, or 404 when absent.

- [ ] Step 1: tests: GET on an empty DB returns 200 with three blocks and the `note`; `year=2999` → 422; PUT then GET shows `last_declared` on the next year; PUT block `property` → 422; DELETE → 204 then 404; no API key → 401/403 as the neighbouring analytics tests assert (copy their exact expectation).
- [ ] Step 2: run, fail. Step 3: implement. Step 4: run plus `tests/unit -k action_items` → pass.
- [ ] Step 5: commit `feat(api): foreign-assets endpoint, declarations and action item`.

### Task 4: Web client

**Files:**
- Modify: `web_client/index.html` (broker form field `#portfolioCustodyCountry`; Tax-tab card `#anForeignAssets`), `web_client/js/pfm_core.js` (`getForeignAssets(year)`, `saveForeignDeclaration(year, block, body)`, `deleteForeignDeclaration(year, block)`), `web_client/js/pfm_features.js` (form load/save, suggestion as placeholder), `web_client/js/pfm_pages.js` (country tag in the broker list), `web_client/js/pfm_analytics.js` (`foreignAssetsModel(d)` pure + `loadForeignAssets()`, added to the `anTabTax` loader and the year-change handler), `web_client/js/help_text.js`
- Test: the JS test file that covers `taxYearKpiTiles` gets `foreignAssetsModel` cases

**Interfaces — produces:** `foreignAssetsModel(d) -> {blocks: [{key, title, verdictLabel, verdictTone, valueEur, q4Eur, reason, rows}], unclassified, notCovered, provisional}`; tones: file/refile `danger`, incomplete `warning`, no_need `muted`.

Read `DESIGN.md` and `docs/features/web-client.md` "Rules summary" first. Card: one line per block (form, value via `Fmt.money`, verdict tag, reason), an expandable rows table, an "I filed this" control per block (value prefilled with the block value, `confirmDialog`), the unclassified list linking to the Brokers page, the note. All dynamic text through `esc()`; server sentences through `serverTextHtml`.

- [ ] Step 1: JS tests for `foreignAssetsModel` (three verdict tones, provisional flag, empty rows). Step 2: fail. Step 3: implement. Step 4: `make test-js` → pass. Step 5: commit `feat(web): assets-abroad card and custody country field`.

### Task 5: MCP tool

**Files:** `mcp/pfm_mcp/tools/analytics.py` (`foreign_assets_check(year: Optional[int] = None) -> str`), `mcp/README.md` tool table, `mcp/tests/test_package.py` count, `mcp/tests/test_foreign_assets.py`; `mcp/pfm_mcp/tools/portfolio.py` `list_portfolios` shows `[held in DE]` / `[custody country not set]`.

Read `docs/claude-reference/mcp-server.md` first. Output: header with year, as-of, provisional; one line per block (form, value, Q4 average, verdict, reason); unclassified names; the note. No per-holding rows beyond name and value.

- [ ] Step 1: tests patching `pfm_mcp.client._get` (file verdict shown; error path returns "Error fetching…"). Step 2: fail. Step 3: implement. Step 4: `cd mcp && python3 -m pytest -q` → pass. Step 5: commit `feat(mcp): foreign_assets_check tool`.

### Task 6: Docs and full verification

**Files:** `docs/features/analytics.md` (endpoints, rules, gotchas), `docs/features/networth-portfolios.md` (custody country), `docs/features/action-items.md`, `docs/claude-reference/database-and-migrations.md` (v49, "Current schema version: 49"), `docs/claude-reference/mcp-server.md`, `CLAUDE.md` (schema version 49, `== 49`), `PROJECT_STATUS.md`.

- [ ] Step 1: write docs. Step 2: `uv run black --check`, flake8 (0 warnings), full unit suite `-n auto`, `make test-js`, `cd mcp && python3 -m pytest -q`, integration + e2e. Step 3: commit `docs: foreign-assets declaration check`.
