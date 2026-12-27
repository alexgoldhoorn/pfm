# Net worth, brokers/portfolios, goals, watchlist and sync

> Moved out of `CLAUDE.md` on 2026-09-25 so it isn't loaded into every session. CLAUDE.md keeps the must-know gotchas and links here; this file is the full reference. "See the X section" means the matching file in `docs/features/`, or CLAUDE.md.

### Net Worth API (`portf_server/routers/networth.py`)
- `GET /api/v1/networth/` — brokerage (live positions) + bank accounts (derived balances, see below) + manual assets/liabilities + **active** fixed deposits (principal only) → `net_worth_eur`. `net_worth_eur(db)` is the shared total-only helper — since schema v35 it is `build_balance_sheet(db)["totals"]["net_worth_eur"]` (see Balance sheet below), and Goals imports it so the two pages can't drift apart.
- **Bank-account balances (db v26):** `net_worth_eur(db)`/`GET /api/v1/networth/` sum bank-type portfolios' balances, each derived via `Database.get_latest_bank_balance(portfolio_id)` (most recent `spending_transactions` row with a non-null `balance`, ties broken by highest id) — mirrors how brokerage value is derived from transactions rather than manually re-entered. An account with no balance-bearing import yet is excluded from the total (not zero) and reported as `bank_accounts: [{portfolio_id, name, balance: null, currency: null, balance_eur: null, as_of: null}, ...]`; `bank_accounts_eur` is the rounded EUR sum. The Net Worth page's setup checklist flags such accounts and separately warns if both a manual cash-category asset and a balance-bearing bank account exist (possible double-counting) — no automatic matching or deletion, prompt only. New "Bank Accounts" card on the Net Worth page (`_renderBankAccounts`) shows each account's balance and as-of date.
- Manual assets: `GET|POST /api/v1/networth/` (item), `PUT|DELETE /api/v1/networth/{id}` — categories include `savings_account`/`current_account`/`cash` (bank balances), `property`/`vehicle`/`pension`/`investment_external`, liabilities `mortgage`/`personal_loan`/`car_loan`/`credit_card`/`other_debt`. Flat user-entered amount, no transaction ledger — home/property value only counts toward net worth if entered here (use a current market estimate, not purchase price). Web UI: click the € amount in the items table to edit in place (`window.editManualAssetAmount`, `apiClient.updateManualAsset` → `PUT`) — meant for balances that change often, e.g. a bank account; `updated_at` (bumped by both create and this edit path) is surfaced under bank/cash-category rows as "Updated N days ago", amber past `NW_STALE_DAYS` (30) via `_updatedLine()`/`_daysSince()`.
- Fixed deposits (`portf_server/routers/deposits.py`, `fixed_deposits` table v19): `status` is `active`/`matured`/`closed`. Only `active` deposits count toward net worth. `POST /{id}/mature` posts an interest transaction to a synthetic `DEPOSITS` asset and flips status — nothing does this automatically; the Setup checklist (below) flags deposits past maturity still `active` with a one-click link to the existing "Mark Deposit as Matured" modal.
- Monthly cash flow (`monthly_cashflow` table v20): `GET|POST /api/v1/networth/cashflow`, `DELETE /cashflow/{id}` — categories `salary`/`other_income`/`mortgage`/`loan`/`rest`. Its `net_monthly_eur` and `by_category.mortgage` are read client-side to *suggest* values (new-goal "Monthly €" autofill; Wealth Simulator's monthly-contribution/mortgage-payment prefill via "Load from Net Worth") — the underlying Goals/Forecast projection math still uses each goal's/simulator's own stored fields, not a live read of cashflow.
- **Setup checklist + wizard** (`web_client/js/pfm_analytics.js`): `computeNetWorthChecklist(items, cashflowItems, deposits, bankAccounts)` — pure function, no new backend surface — flags missing home value (only if a mortgage exists), bank/cash accounts, monthly income, plus **mortgage payment** (only if a mortgage exists), **loan payment** (only if a non-mortgage liability exists) and **other recurring expenses** (always) as three separate cashflow-category checks — replaced a single coarse "monthly expenses" item that was satisfied by any one expense row. Also a separate `attention` list for active-but-overdue deposits, and (db v26) `missingBalanceAccounts` (bank accounts with no imported balance yet) plus a `duplicateWarning` string when both a manual cash-category asset and a balance-bearing bank account exist. Rendered as a card above the manual-assets form; "Run setup wizard" opens a modal (`NW_WIZARD_STEP_DEFS`, one entry per checklist key) that calls the same `createManualAsset`/`createCashflowEntry` endpoints as the inline forms, skipping steps already satisfied. Unit-tested in `web_client/js/tests/`.

### Portfolios = Brokers (`portf_server/routers/portfolios.py`)
A portfolio doubles as a broker/account. `GET /api/v1/portfolios/` returns `website`, `description` (from `KNOWN_BROKERS` if not stored), `first/last_transaction_date`, `first/last_booking_date`, `first/last_spending_date`, and `account_type` (`'brokerage'`/`'bank'`, default `'brokerage'`). Portfolio queries alias `e.website AS entity_website` to avoid colliding with `p.website`. `DELETE /api/v1/portfolios/{id}/transactions?include_bookings=true`.

**Leave out of performance (schema v48, 2026-11-30).** `exclude_from_performance` (bool, default false) is returned by `GET /api/v1/portfolios/` and writable on `POST` and `PUT /api/v1/portfolios/{id}`; the broker form has the checkbox "Leave out of performance returns" (hidden for bank accounts) and the list tags the row "Not in returns". It only changes the return figures (see `analytics.md`, "Leave a portfolio out of performance"): net worth, the balance sheet, holdings, values, tax, dividends, Data Quality and allocation keep the portfolio.

**Custody country (schema v49, 2026-12-04).** `custody_country` (ISO 3166-1 alpha-2, nullable) says where the account is held. `GET /api/v1/portfolios/` returns it with `custody_country_suggested` (from `KNOWN_BROKERS`, a hint only, never stored); `POST` and `PUT` accept it, normalised to upper case (`" de "` becomes `DE`; anything but two letters is a 422; an empty string or an explicit `null` on `PUT` clears it, the one field where `null` is not "leave as is"). It only feeds the assets-abroad check (see `analytics.md`, "Assets abroad"); the migration sets no portfolio.

`POST /api/v1/portfolios/` accepts `account_type: Literal["brokerage", "bank"] = "brokerage"` — pass `"bank"` to create a Spending-tracking account (see Spending Tracking section). `account_type` is **create-only, immutable after creation** — verified across three independent layers: `PortfolioUpdate` (the PUT schema) omits the field entirely, `database.py`'s `update_portfolio()` whitelist excludes it, and the frontend's portfolio-edit form (`pfm_portfolios.js`) only includes `account_type` in the request payload when `!id` (creating), never on an edit submit.

**Brokers page bank balances**: bank-type rows never have investment values (`GET /api/v1/portfolios/values` sources only `transactions`, which bank accounts never populate), so `loadPortfoliosPage()` (`pfm_pages.js`) fetches `GET /api/v1/networth/` alongside the values call and merges its `bank_accounts` list (keyed by `portfolio_id`) into the same "Value (EUR)" column instead — same derived-balance source as the Net Worth page's "Bank Accounts" card, not a separate computation. Shows the balance + "As of {date}" when a balance-bearing import exists, else "No balance imported" (muted). P&L stays "—" for bank rows (no P&L concept). Both fetches are best-effort (wrapped in try/catch) so a slow/failing values or net-worth call doesn't block the broker list from rendering. The Activity column also branches on `account_type`: bank rows show `first/last_spending_date` (imported bank-statement rows) instead of `first/last_transaction_date`/`first/last_booking_date`, since a bank account never populates those two tables — before this it silently showed "—" for every bank account regardless of import history, identical to a never-imported one.

**`cash_eur`/`cost_eur` use transaction-date FX, not today's rate.** `GET /api/v1/portfolios/values` computes `cash_eur` (deposits/withdrawals/buys/sells/dividends/interest, all FX-converted) and `cost_eur` (chronological buy/sell/split cost basis, via `compute_positions`) per portfolio. Both now convert each row at **its own transaction/booking date's FX rate** via `_get_fx_rate_on(database, currency, on_date)`, which (like analytics `_fx_on`) delegates to `services/fx_convert.fx_on` with this module's pinned current rate; non-stale historical rates are memoised per `(currency, date)` for the worker's lifetime in one memo shared by both routers. Previously both used the live current rate (`_get_fx_rate`) for every historical row regardless of date — cash_eur/cost_eur would silently re-price a year+ of foreign-currency trades at whatever the live rate happened to be on each request, drifting between page loads as the live rate ticked and diverging from what the broker's own EUR-denominated statement shows. `value_eur` (current holdings value) intentionally still uses the live rate — that's a genuine "what's it worth right now" figure, not a cost-basis one. `cost_eur` is computed by re-running `compute_positions` on a second, EUR-pre-converted copy of the transaction list (same chronological buy/sell/split math, just fed already-converted amounts) rather than multiplying the native-currency aggregate cost by a single rate at the end — the latter can't reflect that different lots of the same asset were bought at different historical FX rates. `cash_eur`'s buy/sell/dividend bucket now also includes `interest`-type transactions (previously omitted, so any `interest` transaction — e.g. from a matured fixed deposit — silently didn't move the displayed cash balance).

**Expect a small residual gap vs. the broker's own EUR figure — don't chase it to zero.** Reconciling a real MyInvestor portfolio's `cash_eur` against its full CSV statement (2026-08-18) closed most of a multi-thousand-euro gap through real fixes (see git history around that date: currency mislabeling, sign-flipped bookings, a missing deposit-maturity link, missing transactions, a duplicate-detection bug), but the last ~1–2% of a multi-currency portfolio's cash/cost figures will not match the broker exactly, for reasons that are inherent, not bugs:
- `_get_fx_rate_on` reconstructs historical FX from **daily closes** (`get_fx_eur_on`, one yfinance history call per currency-year); the broker converted each trade at its own **intraday execution-time** rate. Spot-checks on real USD trades showed ~1% per-trade drift from this alone — small individually, but it compounds across dozens of foreign-currency (USD/GBP/SEK/DKK/...) trades in a year+ of history.
- Brokers occasionally export the same line twice (see `myinvestor_csv_parser.py`'s handling of MyInvestor's own duplicate `Liq. intereses` lines) or report a correction/reversal (`ANUL. ...`) that no parser recognizes as a paired event — a rounding-scale, not gap-scale, effect.
If a reconciliation like this comes up again: match every statement line to a transaction/booking by date+amount with a tolerance that scales with trade size (a flat cent-level tolerance will flood you with FX-noise false positives), and budget the remainder as expected error rather than treating 100%-match as the bar.

### Watchlist / Goals / Sync APIs
- Watchlist: `GET|POST /api/v1/watchlist/`, `DELETE /api/v1/watchlist/{symbol}`, `GET /api/v1/watchlist/alerts/check`
- Goals: `GET|POST /api/v1/goals/`, `GET /api/v1/goals/summary`, `PUT|DELETE /api/v1/goals/{id}`. All figures come from `portf_manager/services/goals.py` (`goal_progress`, `list_goals_with_progress`, `goals_summary`), shared with the `get_goals` chat tool and `check_goals_off_track`, so every surface agrees. Per goal: `progress_pct`, `months_left`, `projected_value_eur` (today's net worth plus the planned monthly contribution at the assumed return), `on_track`, `shortfall_eur`, `required_monthly_eur` (from now; `0` when the current amount alone grows past the target, `null` when no months are left), `status` (`achieved` when net worth ≥ target, else `overdue` when the date has passed, else `on_track`/`off_track` from the projection), and the follow-up block since schema v36: `start_date` (the `created_at` date), `start_networth_eur` (baseline; `POST` stores today's net worth unless the body sets one), `months_elapsed`, `gained_since_start_eur`, `gap_closed_pct` (clamped 0–100), `actual_monthly_eur` (gain per month, `null` under one month) and `pace` (`ahead`/`behind` against `required_monthly_eur`). All pace fields are `null` for a goal without a baseline (created before v36) — nothing is guessed. `notes` is free text. `PUT` takes the same body; a missing/`null` `start_networth_eur` or `notes` leaves the stored value alone (so the original five-field client can't wipe them), `""` clears the notes, a number resets the baseline. `/summary` returns `{summary: {total, achieved, on_track, off_track, overdue, planned_monthly_eur (open goals only), next_target_date}, goals: [...]}` — one call for the page strip and the dashboard card. Current net worth basis = `networth.net_worth_eur(db)` (same total as the Net Worth page). No backend "monthly_contribution defaults from cashflow" logic — that autofill and the per-goal net-worth breakdown panel are client-side only (`pfm_features.js`, reusing `GET /api/v1/networth/cashflow` and `GET /api/v1/networth/`).
- Goals UI (`pfm_features.js`, Goals section): a summary strip (`goalsSummaryChips`: counts per status, the planned contributions of open goals — amber when above the net monthly cash flow, since several goals can't each assume all of it — and the next due date), then one card per goal with a status badge (`goalStatusMeta`), the notes, the progress bar, "Time left" as years and months (`formatMonthsLeft`), a "Since set / Pace" block (`goalPaceModel`: gain since the baseline, share of the gap closed, actual vs planned vs needed €/month, the planned amount also as a share of the net monthly cash flow via `goalPlannedShareText`; a goal without a baseline gets a hint to set one in Edit), and a status note (off track: needed €/month and shortfall; overdue: date passed; achieved). The robot button opens AI Chat with a thread named after the goal and an opening message built by `goalChatMessage` (the goal's numbers plus a prompt to judge whether it is realistic against income, monthly costs and mortgage, telling the model to call `get_household_finances` and `get_goals` first) through the shared `openChatWithContext`. The Add form has a notes field and suggests a monthly amount from `goalSuggestedMonthly` (the wealth prefill's measured savings, the Wealth Simulator's source; else the cash flow's net); the header counts the verdicts the cards show (`goalsVerdictSummary`); the Edit modal adds "Net worth when set" (empty = keep) and notes. Dashboard: `loadDashboardGoals` renders `#dashGoalsCard` (one line per goal: status, thin bar, current/target, time left, needed vs planned vs actual €/month; "needs €X/mo" only when off track; retirement goals included, round 10) from `GET /goals/summary`, hidden when there are no goals. Pure helpers are tested in `web_client/js/tests/goals.test.mjs`. Design: net worth includes market moves, so the pace is "how my net worth moved", not "what I deposited" — the help text says so; a bad month is not a missed contribution.
- Sync: `GET|PUT /api/v1/sync/pdt-config`, `POST pdt-pull`, `POST pdt-push`, `POST pdt-api-preview` / `pdt-api-push` (direct PDT API, see `imports-exports.md`), `POST pdt-backup`, `GET pdt-download?fmt=xlsx|ods|pdf` (Drive export of the sheet). Resolution order for `spreadsheet_id`: query param → DB `app_settings` → `GOOGLE_SPREADSHEET_ID` env var.

### Balance sheet (`portf_manager/services/balance_sheet.py`, schema v35)
`GET /api/v1/networth/balance-sheet` returns every asset and liability as a sourced, dated line: `{as_of, totals, groups}`. `build_balance_sheet(db, today=None, fx=None, fx_on=None)` is the one builder behind `net_worth_eur(db)`, the emergency-fund metric, Action Items and the retirement projection, so they cannot disagree.

- **Groups**, in order: `cash`, `deposits`, `investments`, `property`, `other_assets`, `liabilities`, each `{key, label, total_eur, lines}`. Manual categories `cash`/`current_account`/`savings_account` go to `cash`, `property` to `property`, `pension`/`investment_external` to `investments`, anything else to `other_assets`; every `is_liability` line goes to `liabilities` whatever its category.
- **Totals:** `assets_eur`, `liabilities_eur`, `net_worth_eur`, `financial_assets_eur` (cash + deposits + investments, the pot the retirement projection draws on; property and other assets are never in it), `liquid_eur` (cash plus deposits maturing within 365 days, used by the emergency-fund metric) and `stale_lines`.
- **Line:** `id`, `label`, `group`, `amount_eur`, `amount`, `currency`, `source`, `as_of`, `age_days`, `max_age_days`, `stale`, `note`, `edit` (`{kind, id}` for the UI's edit control) and `in_total`. A line with `in_total: false` is shown but adds nothing to a group total, the totals or the pot.

| Line (id) | Source | `as_of` | Max age (days) | Notes |
|---|---|---|---|---|
| Brokerage positions (`positions:{portfolio_id}`) | `positions`: `compute_positions` × latest stored price × live FX | oldest `price_date` among held auto-priced assets | 4 (`MAX_AGE_POSITIONS`) | An unpriced or undated asset makes the line stale; note "N assets unpriced". Manually priced assets are not aged; a portfolio with only those never goes stale. |
| Broker cash (`cash:{portfolio_id}`) | `cash_ledger` (`services/cash_ledger.py`, the `cash_eur` rule of `GET /portfolios/values` at transaction-date FX) | newest booking or transaction | 60 (`MAX_AGE_BROKER_CASH`) | Shown only when non-zero. **Excludes buys/sells of `asset_type='cash'` assets**, which are already a position; their interest and dividends still count (MyInvestor's `MYINVESTOR-CASH` interest). Dividends and interest count net of `tax` (withholding). Each amount converts from the **transaction's** currency (`t.currency`, falling back to the asset's): UCITS ETFs with a USD/GBP base are bought in EUR, and converting those as dollars put MyInvestor's cash too high. `/portfolios/values` `cost_eur` follows the same rule. A negative ledger is shown but not counted (`in_total: false`), stale, note "ledger cash is negative: deposits missing?". |
| Account valuation (`valuation:{portfolio_id}`) | `account_valuation` (see below) | row `as_of` | 7 (`MAX_AGE_VALUATION`) | While fresh (≤ 7 days) it **replaces** that portfolio's positions and cash lines. A non-empty `last_error` is shown in the note. |
| Bank account (`bank:{portfolio_id}`) | `bank_statement`: latest `spending_transactions.balance` | that row's date | 45 (`MAX_AGE_BANK`) | An account with no balance row has `amount_eur: null`, `in_total: false`, stale, note "no statement with a balance". |
| Fixed deposit (`deposit:{id}`) | `fixed_deposit`: active deposit principal | `start_date` | never stale | Past `maturity_date` and still active: note "past maturity, mark matured". |
| Loan (`loan:{id}`) | `loan_schedule` | today | never stale | Note: monthly payment and end date; "rate last confirmed <date>" when `rate_as_of` is over 400 days old (`LOAN_RATE_STALE_DAYS`). A loan with no balance left is omitted. |
| Manual line (`manual:{id}`) | `manual` | `manual_assets.as_of`, else `updated_at` | `property` 365, `cash`/`savings_account`/`current_account` 90, anything else 180 | Existing rows got `as_of = updated_at` on migration. A line whose name matches a portfolio name (case-insensitive) gets note "a portfolio with this name exists; is this line still needed?" (flagged, never fixed). |

Manual `POST|PUT /api/v1/networth/` accept an optional `as_of` date. With no valuation, a portfolio whose account valuation is stale or never fetched keeps its positions line and the note says "valued at fund NAVs, account valuation N days old" or "never fetched".

**`GET /api/v1/networth/`** keeps its response shape for the existing page and the MCP `networth` tool, and its component fields add up to `net_worth_eur` to the cent: `brokerage_eur + bank_accounts_eur + broker_cash_eur + manual_assets_eur + deposits_eur − manual_liabilities_eur − loans_eur` (`broker_cash_eur` is the counted ledger-cash lines, `loans_eur` the loan balances). A stale or never-fetched account valuation on a portfolio with no positions stays on the sheet as a stale line (never-fetched with value 0 is shown but not counted).

### Net-worth history (`portf_manager/services/networth_history.py`, table `networth_snapshots`, schema v47)

One stored balance-sheet snapshot a day, so "are we getting richer, and why" has an answer. History starts the day the first snapshot is stored; nothing is backfilled (a reconstructed past would be a guess). Not to be confused with the investment-portfolio value history (`portfolio_snapshots`, backing TWR and the Portfolio Value chart), which *is* reconstructed and repairs itself after imports or edits of past trades: see analytics.md, "Snapshot history: self-healing".

- **When:** at the end of every price-update run whose fetch did not fail (`run_price_update`; a snapshot failure is logged and never fails the run; a run with no assets to price takes none) and `POST /networth/history/snapshot`. A second write the same day replaces the row.
- **Mapping (one function, `components_from_sheet`):** `cash` + `deposits` groups -> `cash_eur`; `investments` -> `investments_eur` (positions and account valuations); `property`; `other_assets`; `liabilities` (loans and manual debts, positive). An unknown group goes to `other_assets_eur`. The five sum to `totals.net_worth_eur` to the cent (lines the balance sheet leaves out of its total, such as a negative broker cash line, stay out here too). `detail` keeps the group totals, `warnings` one line per stale balance-sheet line.
- **Routes** (all before `/{asset_id}`): `POST /history/snapshot`, `GET /history?months=24`, `GET /history/change?start=&end=`. Change returns `parts` `saved_eur`, `market_eur`, `debt_paid_eur`, `property_change_eur`, `other_change_eur`, which sum to `net_worth_change_eur`. Start/end snap to the nearest stored snapshot (a warning names the day used); the defaults are the latest snapshot and the one nearest 30 days before it.
- **Maths:** `net_invested` = buys minus sells of every asset, `cash`-type ones included (the balance sheet counts their positions under investments, so moving bank money into one is neither saved nor market), strictly after the start day, up to and including the end day, each row at its own currency and transaction-date FX (the `attribution` convention). `saved = change in cash + net_invested`, `market = change in investments - net_invested`, `debt_paid = - change in liabilities`. Dividends, interest and fees are not in `net_invested`: they move cash, so they land in `saved` through the cash change. The `other` part is the change in other assets plus any rounding remainder. Fewer than two snapshots: 200 with `null` parts and "history starts <date>". Unreadable flows: `saved` and `market` are `null` with a warning, the other parts still show (then `other` is the plain change in other assets and the parts do not sum).

### Loans (`portf_manager/services/loans.py`, table `loans`)
Endpoints under `/api/v1/networth/loans`: `GET` (each row also carries today's `balance_eur`, `monthly_payment_eur` and `end_date`), `POST`, `PUT /{id}`, `DELETE /{id}`, `GET /{id}/schedule` (one row per calendar year: `year`, `balance_end_eur`, `interest_paid_eur`, `payments_eur`).

A standard annuity (French amortisation), simulated month by month with every figure rounded to cents; the final payment clears any residual. `extra_payment_eur` is a fixed monthly overpayment that shortens the term. Functions: `balance_on(loan, day)` (the principal before the start date, 0 after the last payment), `payment_of(loan)` (regular payment plus the extra), `end_date(loan)`, `schedule(loan)`.

**Rate changes:** edit `annual_rate_pct` and set both `rate_as_of` and `balance_as_of` (the balance the lender reports on that date). The schedule then restarts from that anchor: the recorded balance, the new rate and the months left in the original term. Without both fields it runs from `principal` and `start_date`. Clearing a nullable field with an explicit `null` writes NULL (`update_loan`).

### Account valuations (Indexa) (`portf_manager/services/indexa.py`, table `account_valuations`)
One row per brokerage portfolio, shaped for more than one provider (`provider` is `indexa` today). `value` **includes** `cash`; the investments are `value − cash`, and the retirement projection uses that split.

- Setting `PORTF_INDEXA_TOKEN` (`.env.local`, never the database; settings key `indexa_token`) enables the client. `refresh_account_valuations(db, token, today=None, only_portfolio=None)` calls `GET /accounts/{account_ref}/portfolio` on `https://api.indexacapital.com` with an `X-AUTH-TOKEN` header; without a token it does nothing. The portfolio's `total_amount`, `cash_amount` and date become `value`, `cash` and `as_of` (today when the API gives no date). A failure writes `last_error` and **keeps the old value and `as_of`**, so the line simply goes stale after 7 days.
- **Cash fees (2026-11-30).** The same refresh, per linked Indexa row, calls `GET /accounts/{account_ref}/cash-transactions` (`sync_cash_fees`) and books every settled fee movement as a booking: a charge (`CARGO COMISION GESTION` management fee, `CUSTODIA …` custody fee) is a **Withdrawal**, a credit (`DIF.REDONDEO FONDOS` fund rounding difference) a **Deposit**. Which labels count is `is_fee_operation` (substring markers `COMISION`/`COMISIÓN`/`CUSTODIA`/`GASTO`/`REDONDEO`); transfers and fund subscriptions are not touched (they are bookings and trades already). This is the MyInvestor platform-fee convention (no new transaction type), so `/analytics/dq/reconciliation` subtracts them through `net_bookings`. Without it the implied cash sat above Indexa's cash by exactly the fees. Dedup is `match_existing_bookings(rows, window_days=0)`: same date, action, amount, currency and portfolio; bookings have no provider-reference column, so the movement's `reference` is not stored. The fee sync has its own `try`: a failure leaves the valuation refreshed and shows up as `fee_error` in the result row and as `fees: …` in the price run's `valuation_errors`. `POST /valuations` returns `fees_added` too, so linking the account books its whole fee history once.
- `price_updater.run_price_update` runs it after the price pass; the run result carries `valuations_refreshed` and `valuation_errors`.
- Endpoints (`/api/v1/networth/`): `GET /valuations`; `POST /valuations {portfolio_id, provider, account_ref}` links a brokerage portfolio (422 for a bank portfolio, 404 for an unknown one), keeps an existing row's good value, and refreshes once when the token is set and the provider is `indexa` (the response carries `refreshed`); `POST /valuations/refresh` refreshes all by hand; `DELETE /valuations/{portfolio_id}` unlinks. A new link starts with `value 0` and `as_of 1970-01-01`, which the sheet treats as "never fetched".
- The MyInvestor and Coinbase portfolios keep their positions-based lines.

### Retirement readiness (`portf_manager/services/retirement.py`, `portf_server/routers/retirement.py`)
Answers one question: if the household keeps living at today's financial level, does the money last from the day work stops until `horizon_age`? Everything is in **today's euros** and **before tax**. The router is mounted at `/api/v1/retirement`.

**Endpoints:** `GET|PUT /plan` (partial update; unknown keys are ignored, `null` clears only the two dates, ages must satisfy `0 < retirement_age ≤ statutory_age < horizon_age ≤ 120`, `withdrawal_tax_pct` in `[0, 100)`), `GET|POST /incomes`, `PUT|DELETE /incomes/{id}`, `GET /readiness`. Incomes: `name`, `owner` (`self` or `partner`), `monthly_eur` (gross, today's euros), `from_age`, optional `to_age` (greater than `from_age`; none = for life), `indexed`, `source`, `as_of`, `notes`.

**Plan** (one JSON `app_settings` key, `retirement_plan`), with defaults: `retirement_age 65`, `statutory_age 67`, `horizon_age 95`, `real_return_pct 3.0`, `pessimistic_real_return_pct 1.0`, `cash_real_return_pct -2.0`, `withdrawal_tax_pct 0.0`, `spending_months 12`, `spending_includes_loan_payments true`, `excluded_categories ["Income Tax", "Social Security", "Invest", "House purchase"]`, `birth_date null`, `partner_birth_date null`. Ages are **calendar ages** (year minus birth year), so retirement, a pension start and the end of saving land in the calendar year of the birthday. The household is projected as one unit with constant spending to `horizon_age`.

**Inputs**
- *Pot:* the balance sheet's `financial_assets_eur`, split into investments (positions, and valuations minus their cash), cash (the cash group plus valuation cash) and deposits, which earn their own rate minus `ASSUMED_INFLATION_PCT` (2) until the maturity year and then become cash. Lines with `in_total: false` are left out. The loan balance never reduces the pot: the loan is paid out of spending.
- *Spending target:* the average monthly outflow over the last `spending_months` complete months that have bank imports (the window rule of `savings_and_buffer`; the month in progress and months with nothing imported never count), non-transfer rows only, **minus** `excluded_categories` expanded to their descendants in the category tree (`expand_categories`). The response carries `spending_breakdown` (category to monthly euros) and `spending_excluded`.
- *Savings now:* income minus spending, not counting `SAVINGS_EXCLUDED` (`Invest`, `House purchase` and, since 2026-11-29 by owner decision, `Building`: house works are an outlay into an asset kept, not living costs; their subcategories too) as spending (taxes are real outflows today), over the same months, as a yearly figure floored at zero and continued until retirement. The response names the list in `inputs.savings_excluded`, and the card says it (`retirementSavingsLineHtml`: "Savings until retirement: €X/month … Invest, House purchase, Building are not counted as spending"). The Wealth Simulator prefill (`wealth_scenarios.gather_prefill`) uses the same exclusion for its monthly contribution, so both models start from one savings figure.
- *Loans:* each loan's `schedule()`. With `spending_includes_loan_payments` (default, because the mortgage debit is a spending row) the scheduled payments are subtracted from the need in the years after a loan has ended; with `false` they are added while it runs.
- *Pensions:* `retirement_incomes`; a partner income needs `partner_birth_date` or it is ignored with a warning. An income applies from `from_age` (inclusive) to `to_age` (exclusive); `indexed = false` loses `ASSUMED_INFLATION_PCT` a year in real terms.

**Projection** (`project`), year by year from the current calendar year to `horizon_age`, for each retirement age (`retirement_age`, `statutory_age`) and each return case (base, pessimistic). The first year is pro-rated by the months left. Deposits mature into cash at the start of their maturity year; investments grow at the case's real return and cash at `cash_real_return_pct`. Before retirement the yearly savings go into investments. From retirement the need is `target × 12 − pensions` (adjusted for loans as above, floored at zero), grossed up by `1 / (1 − withdrawal_tax_pct/100)`, and drawn from cash down to `CASH_RESERVE_MONTHS` (6) of spending first, then investments, then the rest of the cash, then deposits. When the pot cannot cover a withdrawal it is emptied and the age is recorded as the depletion age.

**Verdict** (base case): `on_track` when the pot is not depleted before `horizon_age`; `short` when it is depleted strictly after `retirement_age + 10`; `at_risk` otherwise. `sustainable_monthly` and `extra_saving_needed_monthly` are found by bisection (tolerance 1 euro, 60 iterations) on the same simulation, each with its own scenario's return case. `extra_saving_needed_monthly` is 0 when already on track, and **None when no saving year is left or when even the cap (100,000 a month) does not make the pot last**.

**`GET /readiness` response:** `status` (`ok`, `needs_setup` when there is no birth date, `insufficient_data` when fewer than 6 complete imported months exist; both carry a `reason`), `as_of`, `plan`, `scenarios` (four: each `retirement_age` × `base`/`pessimistic`, with `verdict`, `lasts_until_age`, `pot_at_retirement_eur`, `pot_at_horizon_eur`, `sustainable_monthly_eur`, `gap_monthly_eur` (target minus sustainable; negative is a surplus), `extra_saving_needed_monthly_eur` and `path`, one row per year with `age`, `year`, `investments_eur`, `cash_eur`, `loans_eur`, `pensions_eur`, `withdrawal_eur`), `inputs` (`age`, `financial_assets_eur`, `investments_eur`, `cash_eur`, `spending_target_monthly_eur`, `spending_breakdown`, `spending_excluded`, `spending_months_used`, `spending_includes_loan_payments`, `savings_now_yearly_eur`, `savings_excluded`, `income_monthly_eur`, `loans`, `incomes`, `stale_lines`) and `warnings` (no pension entered, stale lines counted at their stale value, partner income ignored, the loan-payment assumption, and "before tax" while the withdrawal tax is 0). The MCP tool `retirement_readiness` (read-only) prints the verdicts, lasts-until ages, gap and warnings for both ages.

**UI wiring** (`web_client/js/pfm_analytics.js`): `loadNetworthPage` renders the balance sheet (`renderBalanceSheetRows`, `renderBalanceSheetTotals`), the retirement card (`loadRetirementCard` → `retirementVerdictHtml`, chart series from `retirementChartSeries`, verdict and chart on the Overview; the plan form, incomes list with quick-add suggestions and income form on the Manage tab's `#nwRetirementEdit` card, reached from the Overview's Edit button), and the manage section (manual lines with an "as of" date, loans, valuations). Goals: every goal, retirement goals included, shows its own projection verdict, progress bar and pace; a goal whose name contains "retire" adds `goalRetirementContextHtml`, one labelled line "Retirement plan (Net Worth page, its own model …): Readiness: …" (`pfm_features.js`). Until round 10 the readiness verdict replaced the badge on every "retire…" goal, so two goals projecting above target both read "At risk" and the header counted them at risk. Spending changes after retirement: the plan key `spending_adjustments` (list of `{label, monthly_eur}`, minus = spent less then; validated in `save_plan`, max 80-char label, |amount| ≤ 100,000) is added to the measured spending by `adjusted_target`; readiness returns `spending_target_monthly_eur` (adjusted), `spending_measured_monthly_eur` and `spending_adjustments`. They change the retirement need only, never the savings measured today. Edited on the plan form (`rtAdjustmentsHtml`, `rtReadAdjustments`), shown on the card (`retirementAdjustmentsLineHtml`) and the Dashboard note. The emergency buffer (`services/deployable.py`) measures today's spending without `NOT_LIVING_COSTS` (Income Tax, Invest, House purchase, Building) and no longer reuses the plan's `excluded_categories`, so leaving School or Work costs out of the retirement target does not shrink the buffer. Dashboard: the *Retirement* block (`#dashRetirement`, `loadDashboardRetirement` → `retirementTilesHtml` and `retirementTilesNoteHtml`) shows one tile per base-case retirement age (money lasts to / past the horizon, verdict, gap or surplus via `Fmt.money` for the privacy blur, pessimistic age) and the spending target and pensions; set-up and too-little-data states give the reason in the note instead of tiles; *details* calls `openNetWorthRetirement`. Help entries: `nw_*` and `rt_*` in `help_text.js`. Action Items: see that doc. The Wealth Simulator's "Load from Net Worth" takes the mortgage balance, rate and payment from the first loan when one exists (`forecastPrefillFromLoan`).

**After deployment, the owner does by hand** (none of it is in the repository): add the mortgage as a loan and delete the typed liability line; set `PORTF_INDEXA_TOKEN` (read at startup, so restart the backend afterwards) and link the Indexa portfolio to its account reference; decide per brokerage portfolio whether to keep ledger cash or a synthetic cash asset (never both); enter the birth date, the expected state pension and, if wanted, the partner's details in the plan; give the home line an "as of" date; and remove typed manual lines that now duplicate a portfolio.

**Known limits**
- A stale valuation on a portfolio with no positions is shown at its stored value (stale, counted); if that portfolio also has non-zero ledger cash, the cash is counted twice, because the valuation value already includes it.
- `GET /networth/` components sum to `net_worth_eur` through `broker_cash_eur` and `loans_eur` (see above).
- A loan that starts mid-year subtracts the pre-start months of its first payment year from the need.
- The retirement chart does not redraw on window resize.
- Returns are deterministic real rates, not a Monte Carlo; a bad sequence of early returns is not modelled.

**Managed portfolios (`portfolios.is_managed`, schema v38, 2026-11-01).** A portfolio where someone else makes the trades (Indexa) is flagged managed in the Portfolios form ("Managed by the broker"), on create or update (`PortfolioCreate`/`PortfolioUpdate.is_managed`; list rows carry `is_managed`). Its holdings still count in net worth, exposure and attribution, but raise no price-target alerts and no stale-research nags (`research-rebalance.md`). The MCP `list_portfolios` prints `[managed: no price signals]` on such rows. The rebalance planner never trades them (`research-rebalance.md`, Rebalance API).


## Which net-worth figure is which (2026-11-29)

Two totals exist: the **live** balance sheet (`GET /networth/balance-sheet`,
worked out now from today's prices and balances) and the **stored daily
snapshot** (`networth_snapshots`, written after each price run). They differ by
whatever moved since the last snapshot. Every total names its basis with
`nwBasisLabel(basis, date)` ("Live, <date>" / "Stored snapshot of <date>"):
the Net Worth balance sheet header shows "Live, <as_of>"; the Dashboard Net
worth card's headline is the same live total (`dashNwHeadline(sheet,
latestSnapshot)`, falling back to the latest snapshot with its label when the
balance sheet fails), while its "what changed" block and chart stay on the
snapshots and say so ("Last month, to the snapshot of <date>"). Chosen over
showing the snapshot on the Dashboard because the headline then matches the
Net Worth page, and the snapshot is only needed for the change, which can only
be computed between stored snapshots.

## Dashboard bridge and buffer naming (UX round 7, 2026-11-29)

- Under the Dashboard KPI row, `dashNetWorthBridge` writes "Positions + cash =
  total value; + property and other assets − loans = net worth" from
  `GET /networth` (`deposits_eur + manual_assets_eur`,
  `loans_eur + manual_liabilities_eur`, `net_worth_eur`) and the KPI figures.
  The Dashboard's cash is `portfolio values.total_cash_eur` + bank balances;
  the balance sheet counts only ledger cash lines with `in_total` (a negative
  ledger is shown but not counted), so the two can differ by a few euros or
  more. That difference is a named term, so the line always adds up; it is
  hidden when any source failed.
- Emergency fund (Progress, `progress.savings_and_buffer`) is liquid cash ÷
  average monthly spending. The Next euro buffer (`deployable.buffer`) is
  (liquid cash − tax reserve) ÷ the retirement plan's spending target with
  Social Security, so it reads fewer months. The strip says "buffer after tax
  reserve", the tile "before the tax reserve", and both help texts name the
  other.
- The Brokers footer's last row is "Total value" (holdings + cash, the
  Dashboard's figure), not "Net worth". Broker values and bank balances fail
  on their own there: the rows show a dash and the footer the card error,
  never "No balance imported".

## Net Worth page tabs (2026-11-28)

The page has two tabs. **Overview**: balance sheet, history and what changed,
the retirement read-out (verdict and chart). **Manage**: setup checklist, add
asset/liability, the items table, loans, account valuations, bank accounts,
fixed deposits, monthly cash flow, and (since 2026-11-29) the *Retirement plan
and incomes* card (`#nwRetirementEdit`: plan form, incomes table, income form).
The Retirement card's Edit button and its needs-setup button call
`nwShowRetirementEdit(focusId?)`, which switches to Manage and scrolls there.
The open checklist count shows on the Manage tab (`#nwManageBadge`, set in
`_renderChecklist`). The balance sheet's pencil calls `nwShowManage()` before
scrolling to the editor; do the same for any new Overview → Manage jump. The
"since the first snapshot" window label states its length in days.

## Manage tab: lists first, forms on demand (UX round 5, 2026-11-29)

The Manage tab used to open seven filled primary buttons and eight forms at
once. Now, under the setup checklist, every card shows its list first and keeps
its form behind a small outline toggle in the card header (a Bootstrap
`.collapse`; every form, input and handler id is unchanged):

| Card | Toggle | Collapse |
|---|---|---|
| Assets & liabilities (now full width; the form used to sit on the left) | `#nwAddToggle` "Add asset or liability" | `#nwAddWrap` |
| Loans | `#nwLoanToggle` "Add loan" | `#nwLoanFormWrap` |
| Account valuations | `#nwValToggle` "Add account" | `#nwValFormWrap` |
| Fixed deposits (form and the AI paste panel) | `#depToggle` "Add deposit" | `#depFormWrap` |
| Monthly cash flow | `#cfToggle` "Add income or expense" | `#cfFormWrap` |
| Retirement plan | `#nwPlanToggle` "Edit plan" (a one-line summary, `rtPlanSummary`, stays visible in `#nwPlanSummary`) | `#nwPlanWrap` |
| Retirement incomes | `#nwIncToggle` "Add income" | `#nwIncomeWrap` |

Opening a form from code goes through `nwOpenDisclosure(collapseId, then)`
(`pfm_analytics.js`), which shows the collapse and runs `then` once it is
visible: `editLoan` (fills the form, opens it, scrolls, focuses the name),
`_fillIncomeForm` (row edit and the quick-add suggestions) and
`nwShowRetirementEdit` (opens the plan form before focusing a field) use it.
The click-to-edit amount in the items table (`editManualAssetAmount`, also
reached from the balance-sheet pencil) is inline and needs no form; its
trigger is now a real button. The setup wizard is its own modal and is
unchanged. One filled primary is visible per open form.

Colours follow Red Is For Problems: debts in the items table and expenses in
the cash-flow table are body colour with a minus, incomes have a plus; the
cash-flow tiles (income, mortgage, loan, other expenses and the "Actual" row)
are neutral, only Net / month carries a tone. Category tags are neutral; the
`rest` category reads "Other expenses" (was "Rest"). The plan's "spending
categories left out of the target" is a fieldset of checkboxes
(`rtExcludedCategoriesHtml`, two columns from 576px, capped height) instead of
a raw multi-select; `_collectPlanChanges` reads the checked boxes.

Every Manage table is a `.pfm-cardtable` below 576px: name and descriptors
left, the headline figure right (`pfm-m-r1`), row actions in their own column
(`pfm-m-c3 pfm-m-span2`), other figures with a `data-m-label`. The row
renderers `nwItemRowHtml` and `cfItemRowHtml` are pure and tested
(`ux5_manage.test.mjs`).

**What changed** on the Overview shows a tile only for windows the history
covers; the others are named in one muted line (`nwChangeLaterNote`, e.g.
"Last month and last 3 months appear once the history covers them.") instead
of empty "History is shorter than this" panels.

## Loans & Mortgage page (2026-11-15)

A read-only page per loan (overview, equity, payments vs bank, what-if) now sits on top of the loans described above, and `PUT /networth/loans/{id}` takes a partial body. Reference: `mortgage.md`.

## Balance sheet on phones (2026-11-29)

Below 576px the Overview's balance sheet (`#nwBalanceSheetTable`) is a
`.pfm-cardtable`: each line is a card with its name, then "source · as of" in
muted text, the EUR figure on the right and the edit button after it. Group
headers and the totals footer are `pfm-m-sum` rows (name left, figure right,
tinted edge to edge); a stale line keeps its amber tint across the whole card.
The source column, shown from 768px, is a neutral tag. From 576px the table
looks as before. The renderers stay pure (`renderBalanceSheetRows`,
`renderBalanceSheetTotals`, tested in `balance_sheet.test.mjs` and
`ux4_phone.test.mjs`); see `web-client.md`, UX round 4.

## Overview hierarchy (UX round 6, 2026-11-29)

- **KPI row first.** `#nwKpis` above the balance sheet holds four `.kpi-card`
  tiles from `nwKpiRowHtml(totals, asOf)` (pfm_analytics.js, pure, tested):
  **Net worth** (the one `.kpi-card-lead`, sub-line `nwBasisLabel('live',
  as_of)`), **Assets**, **Liabilities** (shown with a minus) and **Financial
  assets**. Every value is a balance-sheet total the page already loads
  (`totals.net_worth_eur`, `assets_eur`, `liabilities_eur`,
  `financial_assets_eur`); nothing is computed in the client. Each label is a
  focusable tooltip saying exactly which groups it sums (`NW_KPI_HELP`;
  Financial assets reuses `METRIC_HELP.nw_financial_assets`).
- **Stale lines are not tinted.** `renderBalanceSheetRows` no longer adds
  `table-warning`; a stale line keeps its warning icon and "as of" date and
  gets the class `nw-stale-line`. One muted line under the KPI row
  (`#nwStaleNote`, `nwStaleNoteHtml(totals.stale_lines)`) says "3 lines are
  older than their freshness limit", with the `nw_stale` help (the per-source
  limits from `balance_sheet.py` `MAX_AGE_*`: positions 4 days, account API 7,
  bank statement 45, broker cash 60, cash typed by hand 90, property 365,
  other manual 180) and a "Show them" link that scrolls to and focuses the
  first stale row. The stale count left the totals footer.
- **Manage badge** has `title` and `aria-label` "N setup items to look at"
  (`nwManageBadgeLabel(n)`).
- **Checklist fix.** "Bank / cash accounts" was only done by a manual
  savings/current/cash item, so it read as missing while the page listed
  imported bank accounts. `computeNetWorthChecklist` now also counts a bank
  account with an imported balance (`bank_accounts[].balance` not null); the
  setup wizard passes `d.bank_accounts` too. An imported account without a
  balance still does not count (it is listed as missing its balance).
- Card headers are sentence case: "Bank accounts", "Fixed deposits",
  "Monthly cash flow".

## Sign of liabilities and Manage on wide screens (UX round 7, 2026-11-29)

- The balance sheet shows what is owed as negative everywhere: the
  Liabilities group total and its lines (`renderBalanceSheetRows` negates
  `key === 'liabilities'`), "Total liabilities" and the KPI tile. The API
  still sends liability amounts positive.
- Manage's monthly cash flow figures are compact KPI tiles
  (`.kpi-card.pfm-kpi-compact`, `.pfm-kpi-row`).
- From 1800px every Manage card (and the setup checklist) is as wide as its
  table, so the header's "Add …" toggle sits at the table's right edge.
- Goals: the add form is behind "Add goal" in the page header
  (`#goalAddWrap`), opened by `loadGoals` when there is no goal yet.

## Dashboard summary (UX round 8, 2026-11-29)

`GET /api/v1/dashboard/summary` (`portf_server/routers/dashboard.py`, plain
`def`, `@reuses_connection`) is the Dashboard's first screen in one call. Every
part is computed by the function its own endpoint uses and is wrapped as
`{"ok", "error", "data"}` (`run_part`): one failing part is logged with its
trace and answers `ok: false` with a plain reason (an `HTTPException` detail,
else "the server hit an internal error (<Type>)"); the others still answer.

| Part | Source (same as) |
|---|---|
| `holdings` | `GET /portfolios/holdings` summary + `open_positions` + `by_type` (counts per asset type) |
| `portfolio_values` | `GET /portfolios/values`: `total_cash_eur`, `invested_brokers`, `cash_brokers` |
| `networth` | `GET /networth/` (whole answer) |
| `cashflow` | `GET /networth/cashflow` (the strip's Net Worth checklist reads it) |
| `price_targets` | `compute_price_target_alerts(record=False)`, as `GET /research/alerts/check` but **without the web push** (the price-alert cron sends those) |
| `freshness` | `compute_data_freshness(db, 4)` (`GET /analytics/data-freshness`) |
| `next_euro` | `allocator.next_euro` (`GET /allocate/next-euro`) |
| `action_items` | `action_items_report(status="open", grouped=True)` (`GET /action-items/?grouped=true`), run in a second thread with its own connection: it is most of the time |

`kpis` (`compose_kpis`, pure): `total_value` = positions value + brokerage cash
+ bank balances, `cash` = brokerage cash + bank balances, `invested` = cost
basis, each `{value, complete, missing}`; a figure with a failed part is
`value: null, complete: false` with the failed parts' labels in `missing`
("holdings", "brokerage cash", "bank balances"), never the smaller sum. The
single-source figures (`positions_value`, `brokerage_cash_eur`,
`bank_cash_eur`, `pnl_eur`, `pnl_pct`, `open_positions`, `by_type`,
`invested_brokers`, `cash_accounts`) are null when their part failed.
`bridge` (`bridge_parts`): the balance-sheet terms of the Total value to net
worth line (`net_worth_eur`, `deposits_eur`, `manual_assets_eur`, `loans_eur`,
`manual_liabilities_eur`, `bank_accounts_eur`, `broker_cash_eur`), null when
net worth failed; the client's `dashNetWorthBridge` adds them up.

Timing on a copy of the real DB: about 1.15 s (action items about 0.8 s of it;
the other seven parts about 0.35 s). The web client sends it first and starts
the other blocks once it is in (see web-client.md, "Dashboard: five answers").
Not exposed over MCP (the existing tools already cover each part). Tests:
`tests/unit/test_dashboard_summary.py`.

The stored Dashboard layout (`GET/PUT /api/v1/system/dashboard-layout`) also
takes `lead`: `total_value` (default, left out of the answer), `net_worth` or
`positions_value`, the figure on the lead KPI tile.

### Gain split: price, exchange rate, costs (2026-12-18)

`GET /portfolios/holdings?gain_split=true` adds, per holding and as summary totals, the gain in euros against the euros actually paid and its three parts. Nothing that was there changed meaning (`cost_basis`, `pnl_amount`, `pnl_pct` stay in the asset's currency; `summary.total_cost` stays the native cost at today's rate).

- `cost_basis_eur_paid`: the open units' cost in EUR at each trade's own date (`positions.eur_cost_positions`: average cost like `compute_positions`, every trade converted at its trade-date rate, pence as a hundredth of a pound).
- `pnl_eur` = value in EUR today − `cost_basis_eur_paid`, and (`positions.gain_split`):
  - `pnl_price_eur`: (value − cost, both in the asset's currency) at today's rate, with the buying fees taken back out;
  - `pnl_fx_eur`: the cost in the asset's currency at today's rate, less the euros paid. Zero for a position priced and bought in EUR;
  - `pnl_costs_eur`: the buying fees still in the position, negative. A sale takes its share of them out with the cost; selling fees are not in an open position.
  The three add up to `pnl_eur`.
- A USD listing bought in EUR has an exchange part too: its cost in USD is fixed at the trade-date rate, and that USD cost is worth more or fewer euros today.
- **Opt-in.** The plain call never looks up a trade-date rate (same-currency trades need none, and a test guards it); the split needs one per foreign trade (kv-cached per currency and year), so it is behind the flag. Callers that take a holdings dict directly (`get_movers`) pass no flag.
- Open positions only. Realised gains are not split.
- MCP `portfolio_holdings` prints the split under each holding with an exchange part, and as an "AGAINST EUR PAID" line. No web page yet.

## Must-know gotchas before editing

- **Web:** Analytics → Gain/loss shows the summary split (`gainSplitHtml`: total, from prices, from exchange rates, buying costs) from a second, non-fatal call with `gain_split=true`; the tables below it still use the plain call.
- **Two costs, on purpose.** `cost_basis` (asset currency) with `summary.total_cost` (that cost at today's rate) answer "what did the price do"; `cost_basis_eur_paid` answers "what did I pay". Do not replace one with the other: `pnl_pct` and the MCP and chat tools read the first. `gain_split` is the bridge between them.

_Area: Net worth, balance sheet, loans, retirement, brokers/portfolios, goals, sync. Kept here from the CLAUDE.md feature table._

Goal figures (status, projection, pace) come only from `services/goals.py` — the router, the `get_goals` chat tool and the Action Items check share it; `PUT /goals/{id}` treats a missing `start_networth_eur`/`notes` as "leave unchanged". `net_worth_eur(db)` is the one total (Goals uses it) and is `build_balance_sheet(db)["totals"]["net_worth_eur"]`. A fresh account valuation (≤ 7 days) replaces the portfolio's positions and cash lines. Ledger cash excludes buys/sells of `asset_type='cash'` assets (their interest/dividends count, net of `tax`); a negative ledger line is shown but not counted. Bank balances come from the latest `spending_transactions.balance`; an account with none is excluded, not zero. `account_type` is create-only. `cash_eur`/`cost_eur` use transaction-date FX from the row's own `t.currency` (not the asset's — EUR buys of USD-based ETFs), `value_eur` the live rate; a ~1–2% gap vs the broker's own EUR figure is expected FX noise. Net-worth history is not backfilled (it starts at the first snapshot); the five stored components must sum to the balance-sheet total to the cent, and the snapshot hook after a price run must never fail the run. Balance-sheet rows carry the `pfm-m-*` cell classes the phone card layout needs: a new column needs a `pfm-m-*` class (or `pfm-m-hide`), and a new header/total row the `pfm-m-sum` class, or the 390px card breaks. The same holds for the Manage tables (`nwItemRowHtml`, `cfItemRowHtml`, loans, valuations, bank accounts, deposits, incomes). Manage forms sit in collapsed `.collapse` wrappers: code that fills or focuses a form must open it with `nwOpenDisclosure()` first, or the focus goes nowhere. Cash is `--viz-neutral` in the retirement chart (`vizTypeColor('cash')`) and in the history Components view (Other assets is `--viz-other`); change the legend swatch in `index.html` with the series.
- `exclude_from_performance` must never filter net worth, the balance sheet, holdings, `/portfolios/values`, the tax report, dividends, Data Quality or allocation: only the return figures read it (`services/perf_scope.py`). `tests/unit/test_perf_exclude.py` pins that those responses are identical with the flag on.
- The balance-sheet "Broker cash" lines are the ledger, not the broker's own balance: the Data quality broker cash check (analytics.md) compares the implied cash with a figure typed on Diagnostics or with `account_valuations.cash`, never with these lines.
- Indexa fees are **Withdrawal bookings**, not transactions: they lower net contributions and implied cash, not returns. Their dedup is exact date + amount, so a fee row deleted by hand comes back on the next refresh, and a hand-entered fee on a different date is booked twice. A new Indexa charge label not matched by `indexa.FEE_OPERATION_MARKERS` is silently ignored and shows up as an implied-cash gap again.
- Liability amounts from `/networth/balance-sheet` are positive (owed); the client negates them for display. Do not change the API sign: the totals, the chat tools and the MCP read it.
- `GET /dashboard/summary` reuses each part's own function: change a part's
  shape there and the summary (and `renderDashKpis`, the strip loaders) change
  with it. A new part needs `run_part` so it fails on its own. It never sends
  web push; `/research/alerts/check` still does.

- `/networth/`, `/networth/balance-sheet`, `/portfolios/holdings` and `/portfolios/values` are `@fx_scoped` (2026-11-29): one pinned FX rate per currency per request, plus additive `fx_stale`/`fx_as_of`/`fx_stale_currencies`/`fx_note`/`fx_rates`. The Net Worth page adds `fxStaleNoteHtml(sheet)` to the `#nwStaleNote` line. The Dashboard does not show it yet (owned by the dashboard work this round): its net-worth card reads the balance sheet, so it can add `fxStaleNoteHtml(sheet)` the same way, and a new `/dashboard/summary` should wrap its endpoint in `@fx_scoped` so its figures share one rate set.
