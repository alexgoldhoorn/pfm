# Web client

> Moved out of `CLAUDE.md` on 2026-09-25 so it isn't loaded into every session. CLAUDE.md keeps the must-know gotchas and links here; this file is the full reference. "See the X section" means the matching file in `docs/features/`, or CLAUDE.md.

> **Visual system:** colour tokens, typography, components, states, accessibility and the bans are in [`DESIGN.md`](../../DESIGN.md) (repo root); this file covers wiring and behaviour.

## Web Client (`web_client/`)
Single `index.html` + classic JS files (no build step), **must load in order**: `help_text.js` → `pfm_core.js` → `pfm_pages.js` → `pfm_analytics.js` → `pfm_features.js` → `pfm_nav.js` → `pfm_chat.js` → `pfm_portfolios.js` → `pfm_invest.js` → `pfm_init.js` → `pfm_spending.js` → `pfm_budget.js` → `pfm_utilities.js` → `pfm_dashboard.js` → `pfm_palette.js`. They share one global scope. A function declaration is hoisted within its own file only, so code that runs while a file loads can't use anything declared in a later one (`js/tests/helpers.mjs` loads file by file, so it catches this on the paths its stub DOM reaches; the Playwright smoke test covers the rest of what its pages exercise. Its `FEATURE_FILES` list and `index.html` must match).

- `pfm_core.js`: prefs, `Fmt`, `esc`, `AssetSearch`, API + modal managers (`createAPIClient`, `createModalManager`), shared chart helpers, `notify`/`confirmDialog`, `openChatWithContext()`, Diagnostics page (`loadDiagnosticsPage`)
- `pfm_pages.js`: page manager (`createPageManager`: dashboard, transactions, assets — positions + catalogue merged, see below), help/resources
- `pfm_analytics.js`: net-worth/dividend/analytics/diversification charts, Net Worth page
- `pfm_features.js`: watchlist, goals, Decisions page, action items
- `pfm_nav.js`: history and deep links, tab strips, `createNavigationManager` (the page switch), share target, `createAuthManager`
- `pfm_chat.js`: chat, Reports page
- `pfm_portfolios.js`: transaction edit/delete, portfolios, import/export, Google Sheets sync
- `pfm_invest.js`: forecast / Wealth Simulator, rebalancing, next euro, research scorecard, position caps, trade plan
- `pfm_init.js`: add transaction/cash forms, portfolio health, Research page, settings, `DOMContentLoaded` bootstrap, startup with a stored key
- `pfm_spending.js`: Spending page
- `pfm_budget.js`: Budget page, cost control (comparison, forecast tab, planned items)
- `pfm_utilities.js`: Utilities page (bills, monthly chart, why a bill changed)
- `pfm_dashboard.js`: net-worth history, month close, Dashboard layout and cards
- `pfm_palette.js`: command palette and keyboard shortcuts

When rendering errors with `innerHTML`, always escape dynamic text first
(`esc(err.message)` / `esc(e.message)`). Imported data and backend error details
are untrusted input; interpolating them raw into HTML is an XSS sink.

`web_client/nginx.conf` sets a CSP and basic browser hardening headers. Current
CSP allows local assets plus jsDelivr (`cdn.jsdelivr.net`) for external
Bootstrap/Chart.js/Marked dependencies and permits inline scripts/styles used by
the current static app shell.

`openChatWithContext(threadName, openingMessage)` — sets `window._chatPendingContext`, navigates to chat; used by Research ("Chat about this"), Portfolio Health ("Discuss with AI"), the Action Items page and dashboard group ("Ask AI"), and Diagnostics ("Discuss with AI" in the header, a robot button per Data Quality finding and per stale holding) and the Wealth Simulator ("Ask AI", `scenarioChatMessage`).

**AI Chat page (`setupChatPage`, 2026-10-23).** One `.chat-panel` (header, `#chatMessages.chat-thread`, `.chat-composer`), sized to the viewport (`max(420px, 100vh − 120px)`; `100dvh − 160px` under 992px, where the mobile top bar shows; full height under 576px, see Chat on phones). Each turn is a `.chat-row` with an avatar, a bubble (`chat-bubble-user` / `chat-bubble-assistant` / `chat-bubble-error` — errors never enter the export) and a `.chat-meta` line (time, model with the tier in its title, copy button) plus the `chatToolsHtml(tools_used)` chip ("Used N tools: …", a `<details>` listing each call's arguments and ms). While waiting, `showTyping()` adds a three-dot bubble that `hideTyping()` removes before the answer renders. **Keys:** `chatIsSendKey(e)` — Shift+Enter or Ctrl/Cmd+Enter sends, Enter is a newline; the textarea auto-grows to 12rem. **Model picker** `#chatModelSelect`: filled from `GET /llm/chat/models` (`tier · model` per option; hidden when the server has no provider or no such endpoint), the choice saved in `localStorage.pfmChatTier` and sent as `tier` on every `sendChat(text, sessionId, tier)`. **Auto-title:** `applySessionName(data.session_name)` renames the thread in the sidebar and header after a turn. **Export** dropdown (`#chatExportMenu`, enabled once the thread has a turn): Markdown (`chatSessionToMarkdown`), a self-contained web page (`chatSessionToHtml`, rendered with `marked` when loaded) or print/PDF (the same HTML in a new window + `window.print()`), named by `chatExportFilename(name, ext)`; the source is `currentMessages`, which mirrors what is on screen (reloaded threads included, with their stored `model`/`tools_used`). The empty state's `.chat-suggestion` chips send their text as a question. All four helpers are `window.`-exported and tested in `js/tests/chat.test.mjs`. `sendMessage(text)` is the one turn routine, shared by the composer and the pending-context openers.

**Wealth Simulator** (`pfm_invest.js`, `setupForecastPage`): the projection runs client-side (the saved scenarios, their tracking and the Dashboard's primary-scenario card are in `wealth-simulator.md`) — `projectAccount(startAmount, annualRatePct, volatility, years, sigma, monthlyContribution)` models each asset class as GBM plus an optional ordinary-annuity monthly contribution (stocks bucket only, via `fcStocksContribution`); `runProjection(...)` adds deterministic mortgage amortization; `renderChart(projResult, totalStarting, years, goals)` draws the SVG. `computeGoalOverlays(goals, naturalMin, naturalMax, years)` (pure, unit-tested) decides per selected goal whether its target renders as an in-chart dashed line/marker or — when far outside the projection's natural range — an off-chart chip in `#fcGoalChips`, so a large goal (e.g. €1M) can't flatten a much smaller projection. `projectAccount`/`runProjection` are module-scope (hoisted out of `setupForecastPage`, same treatment as `computeGoalOverlays`) so the Dashboard's Wealth Simulator preview card can reuse the same math without duplicating it. Every input except the stocks amount (always live from holdings) persists to `localStorage['pfmForecastConfig']` on each "Run Forecast" click and prefills on the Forecast page's next load; the Dashboard preview reads the same key (falling back to the page's hardcoded defaults if nothing is saved yet) to render a compact SVG chart (`renderDashboardForecastChart`) in `#dashForecastArea` — no goal overlays or mortgage-payoff annotations there, those stay exclusive to the full page. `renderDashboardForecastChart` has dashed y-axis (4 compact-€ gridlines) and x-axis (4 "+Ny" year gridlines) — gridlines/labels use `stroke="currentColor"`/`fill="currentColor"` at reduced opacity so they pick up the page's ambient light/dark text color automatically, no separate dark-mode CSS rule needed. `_fmtEurCompact` (module-scope in `pfm_analytics.js`, shared with the Portfolio Value History sparkline below) formats axis labels as `€180k`/`€1.2M`.

**Net Worth page** (`index.html` `#nwBalanceSheet` / `#nwRetirement` / the manage cards, `loadNetworthPage` in `pfm_analytics.js`; schema v35) has three parts, top to bottom, and no new sidebar entry. (1) **Balance sheet**: `GET /api/v1/networth/balance-sheet` rendered by `renderBalanceSheetRows` / `renderBalanceSheetTotals` as a table grouped like the API (group subtotals, a totals row with assets, liabilities, net worth and "financial assets (excluding property)"); each row has a source badge, an "as of" date and an amber stale marker with its note, and an edit control chosen by the line's `edit.kind` (manual line form, loan form, valuation refresh, or a link to the import page for a bank account). The old summary cards are gone, their numbers are all in the sheet. (2) **Retirement card**: `loadRetirementCard` fetches `GET /api/v1/retirement/readiness`; `retirementVerdictHtml` shows the verdict for the retirement and statutory ages side by side (pessimistic case in small text), the spending target and its source, the pensions assumed, how long the money lasts and the surplus or the shortfall with the extra monthly saving needed. An SVG chart of the base path (`retirementChartSeries`: investments and cash stacked, loan balance dashed, a marker at each retirement age) does not redraw on resize. The gear icon opens the plan form (`PUT /retirement/plan`); a second section lists the retirement incomes with add, edit, delete and quick-add suggestions. `needs_setup` and `insufficient_data` show the form and the reason instead of a verdict. (3) **Manage**: the manual assets and liabilities (with an "as of" date defaulting to today), deposits, cash flow, **Loans** and **Account valuations** editors. Help text: `nw_*` and `rt_*` keys in `METRIC_HELP`. Pure helpers (`renderBalanceSheetRows`, `renderBalanceSheetTotals`, `retirementVerdictHtml`, `retirementChartSeries`, `retirementGoalLineHtml`) are `window.`-exported and tested in `web_client/js/tests/balance_sheet.test.mjs` and `retirement.test.mjs`.

**Goals page and dashboard card (2026-10-24).** See `networth-portfolios.md` → Goals UI: summary strip, status badges, the "Since set / Pace" block, notes, the per-goal **Ask AI** button (`goalChatMessage` → `openChatWithContext`, the same route the Research workbench and Portfolio Health use) and `#dashGoalsCard` (`loadDashboardGoals`, placed above the Budget card, hidden without goals). The chat empty state has an "Am I on track for my goals?" chip; the chat answers it with the `get_goals` tool. Pure helpers `goalStatusMeta`, `formatMonthsLeft`, `goalPaceModel`, `goalsSummaryChips`, `goalChatMessage` are `window.`-exported and tested in `goals.test.mjs`.

**Decisions page and attribution card (2026-11-01).** Sidebar → Insights → Decisions (`#decisionsPage`, `loadDecisionsPage` in `pfm_pages.js`, which calls `loadDecisions` in `pfm_features.js`): add form, Open/Due/Reviewed/All filter, Review modal, Reopen, Delete; pure helpers `decisionStatusMeta`/`decisionActionMeta`/`decisionPriceMoveHtml` tested in `js/tests/decisions.test.mjs` (`decisions.md`). Analytics → Performance gets the "What drove the return" card (`loadAttributionCard` in `pfm_analytics.js`, period remembered in `localStorage` `pfm.attributionPeriod`, `attributionRowsHtml` tested in `js/tests/attribution.test.mjs`; `analytics.md`). The Portfolios modal has a "Managed by the broker" checkbox and the table a `managed` badge (`networth-portfolios.md`).

**Goals page readiness line**: for a goal whose name contains "retire" (case-insensitive) the Goals page fetches the readiness once per load and shows `retirementGoalLineHtml` ("Readiness: <verdict>, money lasts until <age>", linking to Net Worth) in place of the progress bar, since net worth over a placeholder target is not progress. If the readiness call fails the ordinary progress bar stays.

**Wealth Simulator "Fill from my data"** (`#fcLoadNetworth`) calls `GET /api/v1/wealth-scenarios/prefill` and applies it with `forecastFromPrefill` (field map `FORECAST_PREFILL_FIELDS`); a null value leaves its field alone, and each filled value is listed with its source under the button. See `wealth-simulator.md`.

**Dashboard KPI row** (`index.html`, `.row-cols-2.row-cols-md-3.row-cols-xl-5`) is 5 cards: **Total value** (positions from `GET /api/v1/portfolios/holdings`'s `summary.total_value` plus the combined Cash figure below; the headline falls back to positions only if both cash sources fail, and its subtitle `dashValueSub` then says so), Total Invested (subtitle: the positions' current value, then the broker count), **Cash** (all idle cash combined — uninvested brokerage cash from `GET /api/v1/portfolios/values`'s `total_cash_eur`, the same call the Brokers page already uses, **plus** bank account balances from `GET /api/v1/networth/`'s `bank_accounts_eur` — both fetched in parallel with the rest of the dashboard's data and best-effort, degrading to "—" only if *both* fail), Return (period selector), and Open Positions. Cash is included in the Total value headline; the positions-only value is shown under Invested, the cost it compares with. The Bank Accounts card below still shows the per-account breakdown that this combined figure rolls up — deriving both from the same `bank_accounts_eur` concept, not a separate computation. The allocation donut (`loadDashboardPage`'s `grouped` map, keyed by `asset_type`) also gets a `cash` slice with this same combined total when it's `> 0`, so a cash-heavy portfolio isn't shown as 100% invested. Total Invested and Cash each get a one-line subtitle (`dashInvestedBrokers`/`dashCashAccounts`) — "Now €X · N brokers" (portfolios from `portfolioValues.portfolios` with nonzero `cost_eur`) and "N accounts" (portfolios with nonzero `cash_eur` plus bank accounts with an imported balance) — sourced from data already fetched for the KPI values, no extra calls.

**Dashboard layout & shared chart helpers (v2.5.70).** Order: KPI tiles → slim `#dashAttention` strip → Risk row → Investments (history + allocation donut, top positions + wealth projection) → Cash & spending (bank donut + spending donut) → Budget → Recent activity. Shared helpers live in `pfm_core.js` so every page can use them: `renderDonut(container, items, opts)` (donut + value/% legend, hover highlights slice and row, 2px gaps; items `{key,label,value,color,detail}`), `donutSlices(entries, max)` (sort + fold the tail into `__other__`, splits out non-positive values that can't be arcs — e.g. an overdrawn account), `attachLineHover(svg, {W, top, bottom, left, right, xs, series, html})` (crosshair + dots + the shared floating `chartTip`), `chartTipHtml(title, rows)`, `fmtEurWhole`/`fmtEurCents`, `vizColor(i)`/`vizTypeColor(type)`/`vizTypeLabel(type)`. Colours are CSS tokens `--viz-1..8`, `--viz-neutral`, `--viz-other`, `--viz-cost` in `styles.css`, with separate light/dark steps validated for CVD separation — SVG presentation attributes can't read `var()`, so set them via `style="fill:var(--viz-1)"`. **Asset types map to a fixed colour** (ETF always slot 1, cash neutral grey) — never colour by rank. `applyChartJsDefaults()` (called at bootstrap) sets Chart.js to index-mode tooltips (pies keep per-slice). `niceTicks(min,max,n)` and `filterSnapshotsByRange(snaps, range, today)` are in `pfm_analytics.js`. The attention strip: `dashAttentionSet(slotId, {summaryHtml, detailHtml, onDismiss} | null)` — `loadDashboardAlerts` (slot `dashAlerts`) and `loadDashboardActionItems` (slot `dashActionItems`) each fill one group; dismiss keys `pfmAlertsDismissed`/`pfmDashActionItemsDismissed` unchanged. History range persists in `localStorage['pfmDashHistoryRange']`. Don't put `text-success`/`text-danger` spans inside the coloured KPI tiles (green-on-green made CAGR invisible).

**Notifications, not `alert()` (v2.5.71).** Use `notify(msg, level?)` (`pfm_core.js`) for every user message — stacked Bootstrap toasts, `level` one of `success|info|warning|danger`, inferred by `notifyLevel(msg)` when omitted. Never add a native `alert()`; the only one left is the database-restore message, kept blocking on purpose because `location.reload()` follows it. `showToast(msg, type)` is an alias. **Dialogs, not `confirm()` (v2.5.72).** Ask with `await confirmDialog({title, message, confirmLabel, cancelLabel, danger})` (resolves true/false; closing = false) and report outcomes with `showResultDialog(model)` — never native `confirm()`. Say what the action changes, not just "Are you sure?". Imports go through `showImportResult(result, {kind: 'spending'?, afterModal, actions})`, built on the pure, unit-tested `importResultModel`/`spendingImportResultModel` (`importResultText` for chat); pass `afterModal` when the import modal is closing so the result opens after it has hidden (two modals animating at once leave a stray backdrop). `/import/save` and `/spending/save` responses carry the summary fields (`by_type`, `date_from`/`date_to`, `new_assets`, `asset_types_corrected`, `portfolios`, `booking_totals`; spending: `account_name`, `money_in`/`money_out`, `uncategorized`, `latest_balance*`) — additive, so keep them optional. **Money: `Fmt.money(v, currency, decimals=2)` is the only formatter** (v2.5.73) — locale-aware symbol/placement, `—` for null, escaped `"12.00 XYZ"` fallback for codes Intl rejects (GBX, crypto tickers). Don't build `'€' + Fmt.num(…)` or `` `${Fmt.num(x)} ${cur}` `` strings; compact axis ticks (`_fmtEurCompact`, `fmtEurTick`) are the one exception. **Server-written sentences** (Action Item title/detail incl. the Dashboard "This week" card, month-close checklist, Unusual charges `detail`) carry amounts as Python's `{:,.2f} EUR` / `{:+,.0f} EUR`, kept that way for chat and MCP; the page renders them with `serverTextHtml(text)` (`pfm_core.js`, v2.5.107), which escapes the text and turns each such amount into `Fmt.amt(Fmt.money(...))`, so it follows the number locale and the privacy blur. Since v2.5.109 it also renders ISO dates through `Fmt.date` (the date-format setting) and `YYYY-MM` months spelled out ("October 2026"; `monthKeyLabel`'s "Oct 26" reads as a day in a sentence). Never `esc()` such text straight into the page. Chart.js EUR series use `tooltip: { callbacks: chartEurTooltip }` and `monthKeyLabel()` for `YYYY-MM` axes. **Projection charts** cap the y-axis with `projectionAxisMax(data, 2.5)` and clip the band (a 95% band is ~6× the mean at 30y); the Dashboard preview is fixed at the 50% band (`sigma = 0.674`). **Keyboard**: `attachLineHover` makes the SVG focusable (←/→/Home/End/Esc) and removes its previous listeners when a chart re-renders into the same `<svg>` (`svg._pfmKbCleanup`); `renderDonut` legend rows are `tabindex=0`. **Mobile**: page headers (`.page-content > .d-flex.justify-content-between:first-child`) wrap via CSS — check new pages at 390px for horizontal overflow. A wide table of inputs becomes cards on a phone the way the budget suggestions do (`.bg-seed-table`: `data-label` on each cell, CSS grid under 576px); a list table hides secondary columns with `d-none d-sm-table-cell` and repeats them in a `d-sm-none` line under the first cell (Spending › Recurring). Unbreakable bank text in a cell needs `text-break`, or it sets the table's width. **Chart tooltips on HTML-string charts**: put `data-chart-tip="${esc(chartTipHtml(title, rows))}"` on the mark; one delegated listener shows the shared tooltip. SVG axis colours: `SVG_GRID`/`SVG_AXIS`/`SVG_LABEL` constants (`currentColor` at reduced opacity) and `fmtEurTick(v, step)` + `niceTicks` in `pfm_analytics.js` — never hard-code `#e2e8f0`/`#64748b`, they glare on the dark theme. `applyChartJsDefaults()` also runs from `applyTheme()` so Chart.js grid/label colours follow the theme.

⚠️ **Formatters that return `Fmt.amt(...)` (e.g. `anFmtEur2`, `_bgEur`, local `eur`) emit a `<span class="pfm-amt">` — never interpolate them into an attribute** (`title=`, `data-*`); the span's quotes close the attribute and the rest of the markup renders as text (this broke the Dividends tab). Use `esc(fmtEurCents(v))` / `esc(fmtEurWhole(v))` there. ⚠️ **An element with a Bootstrap `d-flex`/`d-block` class can't be hidden with `el.style.display = 'none'`** — those utilities are `!important`. Swap classes (`classList.replace('d-flex', 'd-none')`) instead; this kept the Wealth Simulator placeholder on screen above every rendered chart.

**Dashboard risk row** (`#dashRisk` in `index.html`, `loadDashboardRisk` in `pfm_analytics.js`, one `GET /api/v1/analytics/risk?window=1y` call): four `metricTile`s over the trailing year — return vs the chosen benchmark in EUR (pts, default FTSE All-World), distance below the 12-month high (with the worst drop as subtitle), volatility (neutral), Sharpe (Sortino as subtitle). Hidden while there's too little history; on an error it shows the error instead of disappearing. "details" jumps to Analytics → Risk (`openAnalyticsRisk`), whose card has a Last 12 months / All history selector (`#anRiskWindow`) and all nine tiles. Bands and wording come from `rateMetric` (see `analytics.md` → Risk metrics); the tiles live outside the coloured KPI cards, so the rating colours stay readable.

**Dashboard progress row** (`#dashProgress`, `loadDashboardProgress` in `pfm_analytics.js`, one `GET /api/v1/analytics/progress` call), above the risk row: market growth on top of the money put in, real return (IRR after Spanish inflation), emergency-fund months and savings rate, built by the pure `progressTiles()` (unit-tested). Tile text carries **no euro amounts** — `metricTile` escapes text, so an amount there would skip the privacy blur; amounts live on Analytics → Progress (`loadAnalyticsProgress`: tiles, money-in-vs-value Chart.js line, year-by-year table vs benchmark/inflation/real, month grid via `monthlyGridRows()`, sell-everything tax, savings & safety net). "details" uses `openAnalyticsTab('progress')`. `cssVar()` (`pfm_core.js`) resolves `--viz-*` tokens for Chart.js, which can't read `var()`.

**Dashboard Portfolio Value History** (`dashNetworthArea` in `index.html`, `loadDashboardNetworthHistory`/`renderDashboardNetworthSparkline` in `pfm_analytics.js`) is a line chart of actual daily snapshots (value solid + cost basis dashed, 3M/6M/YTD/1Y/All range, crosshair tooltip) — the same `GET /api/v1/analytics/networth-history` data the Analytics page's full "Portfolio value over time" chart (renamed from "Net Worth Over Time" in UX round 6: it never included cash or manual assets) uses (positions value/cost only; cash isn't tracked historically, hence "Portfolio Value" not "Net Worth" in the card title, matching the positions value under the Invested card). Complements the Wealth projection card's *projected future* with the *actual past* — sits beside the allocation donut. Unlike the Analytics chart (which force-includes a zero baseline for its labelled y-axis), the chart scales tightly to the data's own min/max, rounded outwards to `niceTicks` gridlines; the line is always `--viz-1` (the change figure above it carries the up/down colour). Shows "Not enough history yet" below 2 snapshots, same message as the Analytics page.

**Dashboard Action Items summary** (`dashActionItems` in `index.html`, `loadDashboardActionItems` in `pfm_features.js`) is one group ("N to-dos" + severity badges) in the slim `#dashAttention` strip below the KPI tiles, next to the price-signals group, surfacing the same items the Action Items page lists in full: stale imports, data-quality issues, price-update errors, stale research, off-track goals, and the Net Worth setup checklist (via `getActionItems()` + `getNetworth()` + `getCashflow()` → `computeNetWorthChecklist()` → `mergeActionItems()`, the exact same pipeline `loadActionItemsPage()` uses, filtered by the same `pfmDismissedActionItems` localStorage list). The `watchlist` category (price-target/watchlist-alert items) is deliberately excluded here — it reuses the exact same `check_watchlist_alerts`/`compute_price_target_alerts` sources the Alerts banner above it already shows in full, so including it would duplicate those triggers. Hidden entirely when there are no (non-watchlist) items; otherwise shows severity-count badges; expanding it lists the first 6 item titles and a link to the Action Items page. Independently dismissible via a `pfmDashActionItemsDismissed` localStorage signature hash of the current item-id set (same "reappears only if the set changed" pattern as the Alerts banner's own dismiss) — separate from `pfmDismissedActionItems`, which permanently dismisses an item everywhere including the full Action Items page.

**Follow-up state and the Diagnostics overview (2026-10-24).** Checked / snoozed findings are server-side (`GET /api/v1/action-items/?status=all`, `GET …/acks`, `POST …/ack`; `apiClient.getActionItems(status)`, `getActionItemAcks()`, `setActionItemStatus({id, status, note, days})`). The pure rule `ackIsActive(ack, today)` (`pfm_core.js`) mirrors the server's; `annotateActionItems`/`filterActionItems` drive the Action Items page (`_aiState`: severity filter `[data-ai-sev]`, `#aiShowResolved`, `#aiSummary`, per-item `data-ai-ack`/`data-ai-chat` delegation on `#actionItemsList`, `window.setActionItemStatus(id, status, opts)`). `noteDialog(opts)` is `confirmDialog` with a textarea (`#pfmDialogNote`), resolving to the text or `null`. Diagnostics (`loadDiagnosticsPage`) now fetches freshness, runs, acks, duplicates, suspicious rows and the WARNING+ log in one `Promise.all` into `_diagState`; `diagOverviewModel(state, now)` turns that into the `#diagOverview` chips (click → `showDiagTab`) and the `#diagTab*Badge` counts, `renderDiagOverview()` redraws both after every ack; the update-history table lists failed symbols with their API errors in a `<details>`; the Data Quality cards read `_diagState.dups/susp` (Re-run refetches) and render `_dqActionButtons` (Checked → `noteDialog`, Snooze 7/30 d, Ask AI, Reopen). `migrateLocalDismissals()` runs once per load (dashboard, Action Items, Diagnostics) to move the old `localStorage` dismissals to the server. "Go to page" on a Diagnostics item carries `data-diag-tab`, which `setupNavigation` stores in `localStorage.pfmDiagTab` before switching. Tests: `web_client/js/tests/action_items_followup.test.mjs`.

**Dashboard** (`pfm_pages.js`, `loadDashboardPage`) also renders three independent, non-blocking cards alongside the KPI/positions/donut/simulator content: **Bank Accounts** (`renderDashboardBankAccounts` in `pfm_analytics.js` → `#dashBankArea` donut, same `getNetworth().bank_accounts` source as the Net Worth page's card; negative/unimported accounts listed under the legend) and **Spending** (`loadDashboardSpending` in `pfm_spending.js` — a Spent/Income/Transferred stat row via `renderDashboardSpendingStats` (plus Net) plus a category donut via `renderDashboardTopCategories` (shared `renderDonut`, top 6 + Other), both from one `getSpendingSummary(days)` call). The third is **Budget** (`loadDashboardBudget` in `pfm_budget.js`, one `GET /api/v1/budgets/summary` call) — current-month planned-vs-actual progress bars per section plus a net line, hidden entirely when there's no active budget with lines. All three cards degrade independently of each other and of the simulator preview. The Spending card's time frame (7/30/90/365 days) is shared with the Spending page's own period selector via `localStorage['pfmSpendingSummaryDays']` (read/written through `getSpendingPeriodDays()`/`setSpendingPeriodDays()`) — picking a period on either page is reflected on the other the next time it loads. The Net Worth page's own "Actual (last 30 days)" comparison widget is separate and stays fixed at 30 days.

**Analytics in-card figures and holding cells (2026-11-29).** `anKpiTile({label, value, tone, help, sub})` (`pfm_analytics.js`) is the neutral tile for figures inside a card (`kpi-card pfm-kpi-compact`; `value` is pre-formatted HTML, the rest is escaped); `anSignTone(v)` gives `pos`/`neg`/`''` (zero stays neutral); `anHoldingHtml(name, symbol, block)` renders a holding name first with the symbol (often an ISIN) muted; `.pfm-trunc` truncates a name inside a table cell (cells ignore `max-width`). Used by the Tax, Risk and Stress tabs; the correlation heatmap is described in `analytics.md`.

**Analytics page — Diversification (fund look-through)** (`pfm_analytics.js`, `loadAnalyticsDiversification`): the existing By Asset Class/Sector/Currency/Type/Country bar blocks gained a By Region (equity) block (`d.by_region_equity`, region-coded labels via `regionLabel()`) and a By Currency Exposure block (`d.by_currency_exposure`, look-through — see the "Fund look-through" section of `analytics.md` for how it differs from the existing quote-currency By Currency block). Above them, `renderCoverageBanner(coverage)` states the fund-classified share up front. **The calm/warning split is gated on `coverage.unprofiled`/`coverage.stale_profiles` being empty, never on `classified_pct` hitting a percentage threshold** — `classified_pct` legitimately never reaches 100% (see below), so an earlier `pct >= 99.9` gate rendered the warning branch on a portfolio with nothing left to fix: an amber box naming no fund and asking for no action. The calm branch now reads "All held funds have a look-through profile. N% of value classified by region, M% by sector — the remainder is holdings with no region in our data, such as direct bonds."; the warning branch (unchanged) names every `coverage.unprofiled`/`stale_profiles` fund as a clickable link (`.fp-open`) whenever either list is non-empty. Below the bar grid, `renderOverlapCard(groups)` (fetched via a second, independently-failing `getFundOverlap()` call so a fund-overlap outage doesn't blank the whole section) partitions groups by `kind !== 'informational'` (`consolidation_candidate` **and** `similar`, shown up front) vs `=== 'informational'` (nested, collapsed behind a "Show N nested holdings" toggle) — each group showing its combined %, its members (also `.fp-open` links), and — when `transferable` — a note that a `traspaso` can merge them tax-free. Clicking any `.fp-open` link calls `window.openFundProfileModal(assetId, symbol, name)`, opening **`#fpModal`** (`index.html`): editable region and asset-class weight sliders (`FP_REGION_KEYS`/`FP_CLASS_KEYS`, normalized on save via `normalizeWeights`), a read-only sector display (`_fpRenderSectors` — sectors come from yfinance and hand-entering a split would be busywork), and buttons to refresh from a benchmark or request an LLM `suggest`ed profile, then `PUT` the reviewed result. `fundProfileValidate(profile)` (module-scope, unit-tested) mirrors the server's own profile validation client-side before save.

**Why `classified_pct` doesn't reach 100% even with an empty `unprofiled` list**: `by_region_equity`/`classified_pct` only cover assets that have a *region* concept at all — a fund's look-through weights, or a directly-held equity's own country. A handful of direct, non-fund holdings have no country in pfm's data by design: the synthetic Mintos P2P line (`MINTOS`, priced at par — see the Mintos parser note in `imports-exports.md`, it represents pooled loan principal, not a single country) and individual bond ISINs (a bond's issuer country isn't tracked the way an equity's is). These land in region `"unknown"`, which is not a fund-coverage gap — every fund-like asset in `FUND_ASSET_TYPES` can and does have a profile — and is exactly why the coverage banner's calm state (above) is keyed on the actionable lists, not on `classified_pct` itself.

`window.METRIC_HELP` / `window.PAGE_HELP` in `help_text.js` — tooltip definitions and per-page help modal content. Add entries when adding new pages or non-obvious cards. `METRIC_HELP` is a flat `key: "plain string"` map used directly as a `title=` attribute — there's no shared helper function; the convention is inline `data-bs-toggle="tooltip" title="${METRIC_HELP.xxx}"` (optionally on a `<i class="bi bi-info-circle">` icon next to a label). Bootstrap tooltips need explicit init after dynamic rendering — call `initTooltips()` (defined in `pfm_analytics.js`, exposed as `window.initTooltips`) once after any table/card is (re)rendered with new tooltip-bearing elements; static tooltips already in `index.html` are covered by the `initTooltips()` call in `loadDashboardPage()`. **Keyboard (UX round 6):** `initTooltips()` runs `prepareTooltipTrigger(el)` on every trigger before Bootstrap takes the title, so no call site needs `tabindex`: it adds `tabindex="0"` (not on native controls), `data-bs-trigger="hover focus"` (an existing trigger without `focus` gains it; `click`/`manual` are left alone) and, for an icon with no text, `aria-label` = the definition plus `role="img"` (marked `data-pfm-tip-label`, refreshed on the next run; `ccApplyHelpTitle` keeps it in step). It skips `aria-hidden="true"` triggers, triggers inside a button, link, summary, tab or `[role=button]`, triggers nested in another trigger, a trigger repeating the definition of one just before it in the same parent, and empty titles. The decision is the pure `tooltipFocusPlan(info)`. Hit area: icons get an invisible 24px `::after`, `.pfm-metric-label[tabindex]` 3px padding cancelled by a negative margin, `.kpi-label[tabindex]` its 24px line. Dashboard: 18 visible definition triggers, 0 → 18 focusable; Tab stops before "Show more sections" 57 → 75.

**Help page glossary and the AI Chat (2026-11-28).** `window.HELP_GLOSSARY` (also in `help_text.js`) is a list of `{cat, term, def}`: company fundamentals (CapEx, FCF, EBITDA, P/E, PEG, ROE, debt/equity…), returns and risk, funds and ETFs, Spanish tax, personal finance and loans. `helpGlossaryHtml` renders it grouped on the Help page's Investment Theory tab; each entry is in the Help search. The Help page no longer has its own chat: the "Ask the AI Chat" box calls `openChatWithContext('Help: …', helpChatMessage(q))`, a new thread in the main chat, which answers from the `get_app_help` tool. **After editing `help_text.js` run `node scripts/export_app_help.mjs`**: it writes `portf_server/data/app_help.json` (plain text, what the tool reads), and `js/tests/app_help.test.mjs` fails while that file is stale.

`openResearchModal(symbol, name)` — the modal title renders as `"Name (SYMBOL)"` when a name is passed, else falls back to the bare symbol; callers should pass the asset name when they have it (e.g. the Assets page row).

`makeSortableTable(config)` / `applyTableState(rows, columns, state)` in `pfm_core.js` — shared sortable/filterable tables; per-table state persists in `PREFS.tableState[<page>]`.

**Assets page** (`loadAssetsPage`/`_loadHoldingsAndRender`/`_renderFilteredAssets` in `pfm_pages.js`): merges the old separate Holdings and Assets pages. Defaults to owned positions for the selected portfolio (`GET /api/v1/portfolios/holdings`, unchanged); the "Show assets with no holding" checkbox appends `GET /api/v1/assets/` catalogue entries whose symbol has zero quantity in *any* portfolio — computed via one unfiltered `getHoldings()` call, cached in `this._heldSymbolsGlobal`, independent of the portfolio filter. An asset held in a different, non-selected portfolio is excluded from both halves (not a position for the selected portfolio, not "held nowhere" either) — same as the old Holdings portfolio-filter behavior, nothing new to reconcile. `PREFS.tableState.holdings` is the sort/filter-state key (kept from the old Holdings page, not renamed).

`window.PREFS` → `localStorage['pfmPrefs']`. Format numbers via `Fmt.num()`, dates via `Fmt.date()`. Theme = `data-bs-theme` on `<html>` (Bootstrap 5.3).

**Next euro** (`pfm_invest.js`, `_ne*` helpers; help keys `ne_*`): a collapsed card `#nextEuroCard` on the Assets page (deployable breakdown and buffer gauge, amount input, bucket table, lines with reasons, traspasos, blocked, needs-research, "Copy for chat", settings form with the work-merchant checkboxes) and a `#dashNextEuro` entry in the Dashboard attention strip (hidden when `insufficient_data`). Data from `/api/v1/allocate/*`; see `allocator.md`.

**Deploy after editing web files** (`portf_web` bakes files at build time — NOT live-mounted):
```bash
docker compose build web && docker stop portf_web && WEB_PORT=8080 docker compose up -d web
```

`saveImportedTransactions(transactions, bookings = [], portfolioId = null, duplicateAction = 'skip', deposits = [])` (`pfm_core.js`, API client) — always pass bookings array (even if empty) so PDT bookings are saved alongside transactions; `deposits` carries `PreviewDeposit` rows from the `deposits` CSV.

**Research scorecard and managed line (2026-11-04).** The Research page has a third tab, Scorecard (`#researchScorecard`, `loadResearchScorecard` in `pfm_invest.js`, queried lazily on the first click per page visit; the symbol filter `#scorecardSymbol` re-queries with `?symbol=`). It shows two tiles (at horizon, at next report), breakdowns by recommendation and confidence, best/worst five and a table of all entries with a pending count; the help text is `METRIC_HELP.researchScorecard`. Pure helpers `scorecardPointText`/`scorecardHitBadge`/`scorecardRowHtml` are tested in `js/tests/scorecard.test.mjs` (`research-rebalance.md`). The Rebalancing card shows a muted line (`#rebalanceManaged`, `rebalanceManagedLineHtml`) with the value and share held in robo-advisor portfolios when the analysis `managed` block is above zero, and the plan header lists `inputs.managed_symbols` as "Kept at weight".

### Caps, stress test, year-end tax and calibration (2026-11-04)

The Rebalance page has a **Caps** card (`#rebalanceCaps`, `loadCapsCard`): one table from `GET /caps/status` (implicit "default stock cap" rows muted, no buttons), an inline add form that doubles as the edit form (the pencil fills it, `PUT` sends key, max % and note only) and a `confirmDialog` before delete. The Research workbench shows a muted `#rvCapLine` ("Cap 5%: headroom €X") from the same status call, and `#rvCalibration` from the `calibration` block of `/research/{symbol}/lookup`; the Scorecard tab prepends `calibrationTableHtml`. Analytics → Risk has a **Stress test** card (`#anShockSelect`/`#anShockBody`; the `anStress*` ids belong to the older historical-crash tab) that remembers the preset in `localStorage` `pfm.stressScenario`. The tax-optimizer card adds `taxDeadlineHtml` (days to 31 Dec, carry-forward, base) and a per-candidate tax-saved column; a symbol in `wash_blocked` gets the "blocked by the 2-month rule until …" badge. Pure helpers are tested in `caps`, `stress`, `yearend` and `calibration` `.test.mjs`.

## Charts in chat

The AI chat draws a chart when an assistant answer contains a fenced code block
with language `chart` holding JSON:

    {"type":"bar","title":"Spending by category","labels":["Food","Rent"],
     "series":[{"name":"Oct","data":[300,900]}],"currency":"EUR"}

- `type`: `bar`, `hbar` (horizontal), `line`, `area` (filled line), `pie`
  (donut, first series only), `combo` or `waterfall`.
- `labels`: 1-60 strings. `series`: 1-6 objects `{name, data}`; `data` has one
  finite number per label. Optional: `title`, `currency` (3 letters, default
  `EUR`, money via `Fmt.money`), `stacked` (bar, hbar, area), `unit` (a string
  such as `%` or `months`: values are then plain numbers with that unit, not
  money), `x_title`, `y_title` (they title the horizontal and vertical axis as
  drawn, so on an `hbar` `x_title` names the value axis).
- `combo`: each series may carry `kind` (`bar` default, or `line`) and `axis`
  (`left` default, or `right`). A right axis exists only when a series uses it;
  it is a plain number axis with the optional `right_unit` appended. An unknown
  `kind` or `axis` falls back to the default rather than invalidating the chart.
- `waterfall`: first series only; `data` are signed deltas. `totals` lists label
  indexes drawn as running totals from zero (the data value is replaced by the
  running sum; at index 0 it seeds the starting amount). Invalid indexes are
  dropped. Colours: `--viz-good` up, `--viz-bad` down, `--viz-neutral` totals.
- `chatChartSpec` validates (pure, `window.`-exported, tested in
  `js/tests/chat_charts.test.mjs`); an invalid or unparseable block stays an
  ordinary code block. `chatPrepareCharts` swaps valid fences for a placeholder
  before `marked`, and `chatHydrateCharts` draws them with Chart.js after the
  message is in the DOM. Colours are the `--viz-1..8` tokens.
- Each chart has a toolbar: download PNG (on a white background) and expand (a
  Bootstrap modal, `#pfmChartModal`). Clicking a bar, slice or point sends
  `chatChartDrillPrompt(spec, labelIndex, seriesIndex)`, i.e. `Break down "<label>"
  from the chart "<title>" in more detail.` (`from the chart above` when there is
  no title; with several series a `Focus on the series "<name>".` sentence is
  added). On the Reports page charts are not clickable.
- Exports: the Markdown export keeps the block as is. The HTML export and print
  embed each chart as a PNG `<img>` read from the live canvases
  (`chatCollectChartImages`, one entry per chart in document order, `''` when a
  chart is not on screen, which falls back to a `<pre>` of the JSON).
  `chatSessionToHtml(name, messages, chartImages)` stays pure: the third argument
  is that array (or, for `chatMarkdownToExportHtml`, an object keyed by the
  chart's JSON).

## Tables in chat

`chatEnhanceTables(root)` gives every Markdown table in an answer or report a CSV
button (`tableToCsv`, UTF-8 BOM so Excel reads the euro sign) and click-to-sort
headers (keyboard accessible, `aria-sort`). `chatSortCompare` sorts numbers
numerically, best effort on "1,200 EUR", "(250)" and "-12%"
(`chatParseNumber`; one separator followed by exactly three digits is thousands,
as in the import parsers), otherwise text in natural order, empty cells last.
Tables sit in a horizontally scrolling wrapper, so they do not widen the page at
390px. Inside a table the bubble's `overflow-wrap: anywhere` is switched off:
headers and numeric cells (`td.chat-num`, tagged by `chatEnhanceTables` with
`chatParseNumber`) never wrap, text cells wrap at word boundaries, and a table
that still does not fit scrolls sideways instead of breaking figures across
lines.

## Chat on phones

Under 576px the chat fills everything below the sticky top bar: `#chatPage` has
a negative margin equal to the `.app-content` padding (change both together), the
page title row is hidden, and the panel is `100dvh − 57px` high (57px is the top
bar; `100vh` fallback), so the composer stays above the mobile browser's toolbar.
That CSS height is only the starting value: `fitChatPanel()` (`pfm_chat.js`)
then sets the panel's height inline from what it measures, `window.innerHeight`
minus the panel's top minus the page's bottom padding (`chatPanelHeight`, pure,
tested in `js/tests/chat.test.mjs`), at every width. It runs when the page opens
(`fitChatPanelSoon`, again after the 0.3 s fade-in, which shifts the panel) and on
`resize`, `orientationchange` and `visualViewport` resize. Added 2026-12-04 after
the panel stopped short of the bottom on a phone: the viewport units and the
57px constant do not hold in every mobile browser. Don't size the panel from a
new CSS constant; change the measurement.
The header is one row (web search and Extract show their icon only, the model
picker is capped at 6.5rem) and the composer is one row (textarea beside the
buttons), which leaves the thread about 690px of an 844px screen, up from 490px.
Avatars are hidden and an answer bubble takes the full width: about 350px of
text on a 390px screen, where the desktop layout left 267px. The table scroller
extends to the bubble edges. Under 768px the thread list
(`#chatThreadsPanel`, Bootstrap `offcanvas-md`) is a drawer opened from the list
button in the chat header; `hideThreadsPanel()` closes it after a thread is
picked or a new one is started.

## Follow-ups, sources and web search

- `followups` (max 4) of the latest assistant answer render as chips (class
  `chat-suggestion`, so a click sends them). Any new message removes the older
  chips.
- `sources` render as a "Sources" list under the answer (`chatSourcesHtml`): only
  `http`/`https` links, titles escaped, `target="_blank" rel="noopener
  noreferrer"`. Both exports include them.
- The Web search switch in the chat header shows only when
  `GET /llm/chat/models` says `web_search_available: true`; the choice is kept in
  `localStorage` (`pfmChatWebSearch`) and sent as `web_search` on each turn. Its
  tooltip says searches leave this machine and personal figures are not sent.
- The empty chat offers starter questions in three groups (Portfolio, Spending,
  What if), `CHAT_STARTERS`; `index.html` carries the same markup until a thread
  is activated.

## Reports

Saved reports use `/api/v1/saved-reports` (`/api/v1/reports/portfolio` is the PDF
portfolio report and is unrelated).

- The bookmark button under an answer asks for a title (`noteDialog`, default from
  `chatReportDefaultTitle`) and posts the answer's Markdown with the thread as
  `source_session_id`. Export, "Write report from this thread" calls
  `POST /llm/chat/sessions/{id}/report` (30-60 s, busy state on the Export
  button) and opens the result on the Reports page via `window._reportsOpenId`.
- The Reports page (Insights, after Decisions) lists reports newest first and
  renders the selected one with the chat pipeline (`chatRenderMarkdown`,
  `chatHydrateCharts`, `chatEnhanceTables`). Actions: rename, delete
  (`confirmDialog`), download `.md`, download `.html` (charts embedded as PNG),
  print. When the endpoint is missing or fails, the empty state shows (the e2e
  smoke test relies on this); a non-404 failure adds its message.

## Spending categories: essentiality

Categories under the `Spend` root get a selector (-, Fixed, Flexible, Optional) in
the Categories tab (`PUT /spending/categories/{name}/essentiality`). "Suggest with
AI" (`POST .../suggest-essentiality`) opens a panel where each suggestion can be
ticked and its level changed before anything is saved; `spendingEssentialitySuggestions`
drops unknown names, invalid levels and categories outside Spend. The levels drive
the chat's "what to cut first" answers (explained in the Spending help).

## Shared login (OpenID Connect)

Off unless `PORTF_OIDC_ISSUER`, `PORTF_OIDC_CLIENT_ID`,
`PORTF_OIDC_CLIENT_SECRET` and `PORTF_PUBLIC_URL` (all https) are set; a half
configuration makes the routes fail, never open. `GET /api/v1/auth/sso` tells
the web client to show "Sign in with passkey" in the login modal (`#ssoBlock`,
`showSharedLoginButton`). `/auth/sso/login` goes to the login server;
`/auth/sso/callback` (register `<PORTF_PUBLIC_URL>/api/v1/auth/sso/callback`)
checks the answer, sets a one-time HttpOnly ticket (60 s) and returns to
`/?sso=done`; `finishSharedLogin` swaps the ticket for the shared API key with
`POST /auth/sso/key`, so the key is never in an address. Whoever the login
server lets in gets full access, like a valid password: restrict it there.
Username and password, and the API key, work as before.

## Untrusted Markdown

Model-written Markdown (chat answers, reports, the dashboard chat bubble) goes
through `safeMarkdownHtml(html, fallbackText)` in `pfm_core.js` before it
reaches `innerHTML`: DOMPurify removes scripts, handlers, forms, frames and
`style`; a hook drops every image that is not an inline PNG/JPEG data URI (a
remote image URL could carry private figures out of the browser, which matters
once web search can bring outside text into an answer) and gives http(s) links
`target="_blank" rel="noopener noreferrer"`, removing any other `href`. Without
DOMPurify (CDN blocked) the text is shown escaped. Chart placeholders survive
because `class` and `data-*` attributes are allowed.

## Cost control (2026-11-15)

Web side of `feat/cost-control` (backend: `spending_insights.py`,
`cashflow_forecast.py`, budget pace/fund/rollover). Pure helpers sit in a
"Cost control" block of `pfm_budget.js` (before the Dashboard budget card
code), are `window.`-exported and tested in `js/tests/cost_control.test.mjs`.
API calls: `getSpendingCompare/Anomalies/Tiers`, `getCashflowForecast`,
`setSpendingOneOff` in `pfm_core.js`.

- **Rule for every figure:** a `null` from the backend is shown as "not
  available" (`ccMoney`/`ccSignedMoney`), never `0`, and a delta that is `null`
  is a dash in a neutral colour, never green. `compareRowsModel` keeps the
  backend's `warnings` as the visible reason when the month is `in_progress`,
  `partial` or `no_imports`.
- **Spending › Transactions:** a flag button per row (`.sp-oneoff-btn`) toggles
  `one_off` through `PUT /spending/{id}`, a "one-off" badge in the description,
  the `#spOneOffFilter` select (`one_off=true|false`) and the bulk buttons
  `#spBulkMarkOneOffBtn` / `#spBulkUnmarkOneOffBtn`.
- **Spending › Analytics** (`loadSpCostControl`, run when the tab is shown):
  `#spCmpCard` month vs normal (month picker, 3/6/12 month normal, category /
  merchant toggle; savings are reported apart), `#spAnomCard` unusual charges
  (`loadSpAnomalies`), `#spTierCard` stacked fixed / flexible / optional /
  unclassified bars (`loadSpTiers`). Tier colours are fixed per tier
  (`CC_TIER_COLOR`: `--viz-1`, `--viz-3`, `--viz-4`, `--viz-neutral`); a month
  with no imports is a gap, not a zero bar.
- **Anomalies:** an anomaly's `id` is also its Action Item id
  (`check_spending_anomalies`), so *Dismiss* uses the existing server-side
  follow-up state (`setFindingStatus(id, 'checked')`, hidden by
  `anomalyVisibleItems` with `ackIsActive`), not `localStorage`. *Mark
  one-off* (`anomalyCanMarkOneOff`) sends `one_off: true` for the item's
  `transaction_ids` and reloads the comparison, anomalies and tiers; a
  `category_spike` has no rows and a `possible_duplicate` is a possible double
  charge (calling it one-off would hide it instead of settling it), so those
  only offer Dismiss.
- **Budget › Overview:** a Pace column (badge plus projected month end, also
  a line under the label on phones; `too_early` shows a grey "Too early" badge
  and a dash, never a figure), a section banner for the spending pace,
  tier badges on lines, a tier totals strip under the spending section, the
  yearly fund line ("Last 12 months: spent X of Y, Z left", `fundText`) and "available" under
  Planned for any line whose plan differs from `planned_total`. The progress
  bar and the KPI tile use `available_total` when present (that is what the
  variance is measured against). `variance.warnings` and `data_through` are
  printed above the sections. The existing no-activity alert is unchanged.
- **Budget › Edit:** the Add form has a period select and a carry-over
  checkbox (`#bgNewLineFundRow`, hidden for income and investment: the server
  returns 400 there); the amount label becomes "€ / year" for a yearly line.
  Each spending/debt row has a period select and, for monthly lines, a
  carry-over checkbox (`.bg-line-period`, `.bg-line-rollover`). A yearly line's
  stored amount is the YEARLY figure; the override grid and the Scenarios
  totals use a twelfth (`budgetMonthlyShare`, `expandBudgetLineMonths`).
- **Budget › Forecast** (`#bgPaneForecast`, `loadCashflowForecast`): data
  freshness per account (stale badge), warnings and a below-zero banner, the
  this-month projection (with the `no_imports` / `no_baseline` banners and the
  spending range), a projected-balance line chart (null balances are gaps), the
  month-by-month table, the known-bills list (15, then "Show all") and the
  assumptions. The Overview and Edit tabs are hidden while no budget exists
  (`_bgShowBudgetTabs`); the tab bar stays so the Forecast works without one.
- **Dashboard budget card:** one pace line for the spending section, only when
  the backend sent a `pace` and the no-activity rule is not active.
- **Help:** `METRIC_HELP` keys `costCompare`, `costAnomalies`, `costTiers`,
  `oneOff`, `budgetPace`, `budgetYearly`, `budgetRollover`, `cashflowForecast`,
  `cashflowRange`; `PAGE_HELP` budget and spending gained list items.
- **Tests:** `make test-js` (the Makefile runs every `*.test.mjs`);
  `tests/e2e/test_web_client_e2e.py::test_cost_control_views_render_against_real_data`
  seeds invented rows, a monthly and a yearly line, and loads the Forecast,
  comparison, anomalies and tiers. The e2e harness stubs Bootstrap's CSS, so
  layout (390px overflow) cannot be checked there.


## Cost control 2 (2026-11-17)

Web side of `feat/cost-control-2`. Pure helpers sit in the "Cost control 2"
block of `pfm_budget.js` (after `forecastBelowZeroText`), are `window.`-exported
and tested in `js/tests/cost_control2.test.mjs`. API calls (`pfm_core.js`):
`getCashflowForecast(months, extra, includeTax)`, `getPlannedItems`,
`create/update/deletePlannedItem`, `getUncategorizedQueue`,
`classifyUncategorizedGroup`, `getSpendingYear`.

- **Budget › Forecast:** a *Planned* card (`#bgFcPlannedCard`: add/edit form,
  list with a status badge — projected, overdue, beyond horizon, done —, mark
  done, delete; the status comes from the forecast's `planned_items` matched by
  id), an *Include estimated tax* switch (`include_tax`), a *What if I spend…*
  row (`#bgWhatIfForm`: amount, month, kind; one result line from `what_if`,
  nothing saved, Clear drops it; a failed forecast also drops it), a stacked
  bar chart of planned spending, planned savings and estimated tax by month
  (`#bgFcExtrasCard`, `--viz-3/2/4`), the estimated quarterly tax table
  (`#bgFcTaxBody`, labelled as an estimate, basis in words) and Planned / Tax
  columns in the month table (Planned is the signed net of the month's planned
  income, spending and savings).
- **Budget seed dialog:** per spending proposal the reason, a "Suggested:
  yearly/monthly (+ carry-over)" badge with its amount, a Period select (switching
  moves the amount between the monthly average and the yearly figure), a Carry
  over box (monthly only) and, for a category that already has a line, a
  *Convert to yearly* / *Add carry-over* button that uses the existing line PUT.
  Apply sends `period`/`rollover` through the bulk endpoint, only for spending
  and debt lines (`seedLinePayload`).
- **Spending › Transactions (top):** the *To classify* card (`#spQueueCard`,
  loaded at the end of `_refreshSpendingData`, so a classification refreshes
  table, rules and queue): groups by merchant with samples and date range, a
  category input on the shared `#spCategoryList`, "Also add a rule" with the
  proposed pattern editable, one request per group; five groups shown, the rest
  behind a toggle; empty state when nothing is uncategorised. Placed at the top
  of Transactions because that is the tab opened first.
- **Spending › Analytics (top):** the *Year* card (`#spYearCard`, loaded with
  `loadSpCostControl`): year picker, like-for-like totals with the "compared
  through" note and the full previous year, a 12-month bar chart of both years
  (a month without imports is a gap), category table with deltas, movers, top
  merchants and one-off rows.
- Every null figure prints "not available" or a dash, never 0.

## Cost control 3 (2026-11-18)

Web side of `feat/cost-control-3`. Pure helpers sit in the "Cost control 3"
block of `pfm_dashboard.js` (and, in `pfm_features.js`, `actionItemRank`, `isActionGroup`,
`flattenActionGroups`, `thisWeekModel` next to `mergeActionItems`), are
`window.`-exported and tested in `js/tests/cost_control3.test.mjs`. API calls
(`pfm_core.js`): `getActionItems(status, {grouped})`, `getNetworthSnapshots`,
`getNetworthSnapshotChange`, `takeNetworthSnapshot`, `getSpendingRecurring({includeEnded, sort})`,
`set/clearRecurringResolution`, `getMonthClose`, `closeMonth`, `reopenMonth`.
(`getNetworthHistory` is the older portfolio-value history behind Analytics and
the Net Worth chart; the snapshot calls have their own names on purpose.)

- **Action Items page:** reads `grouped=true&status=all`. A group (`kind: "group"`,
  id `group:<family>`) is one card with a count badge and a Show/Hide button
  that expands its children (`_aiState.expanded`); a child keeps its own
  Checked/Snooze. Checked/Snooze on the group row posts the group id (the server
  applies it to every open child and stores nothing under the group id), then the
  page reloads. Acting on a child also reloads, because the folded list does not
  hold it. `mergeActionItems` still merges the Net Worth checklist and the
  `dq:`/ack handling is unchanged; items are sorted by the server's `priority`,
  and an item without one (checklist items, an older server) ranks at its
  severity base. A group's "Go to page" is hidden when its children link to
  different pages. The chat hand-offs use `flattenActionGroups`.
- **Dashboard:** the needs-attention strip also reads `grouped=true` (a folded
  family is one line). The *This week* card (`#dashThisWeek`, `renderDashThisWeek`)
  lists the report's `top` (title, severity, count for a group, link) and hides
  when nothing is open or the call fails. It sits near the bottom, just above
  *Recent activity*: the first screen is the KPI tiles and the strip.
- **Dashboard layout (Customize):** everything below the KPI tiles is a
  `.dash-block[data-block]` directly inside `#dashBlocks` (attention, progress,
  risk, retirement, networth, investments, movers, cashflow, upcoming, cash, subscriptions,
  loans, goals, budget, monthclose, thisweek, activity). *Customize* (`#dashCustomizeBtn`, `setDashEditing`) collapses every
  block to a bar (grip, up/down arrows, eye); dragging uses SortableJS from the
  CDN and the arrows work without it. The layout `{order, hidden}` is stored on
  the server (`GET/PUT /api/v1/system/dashboard-layout`, `app_settings`
  `dashboard_layout`) and saved on every change; `localStorage` `pfmDashLayout`
  is only a copy applied before the server answers. `dashLayoutResolve` ignores
  unknown ids and places a block the saved layout does not mention after its
  nearest default predecessor, so **a new block needs only the wrapper with a
  new `data-block` id and `data-block-title`** in its default place. A block's
  own show/hide logic stays on its inner element; the layout only toggles
  `dash-block-off` on the wrapper. Edit-mode visibility uses rules in
  `styles.css`, not Bootstrap utilities (the e2e test stubs the CDN CSS).
- **Dashboard › Net worth** (`#dashNwArea`, `loadDashboardNetWorth`): the latest
  stored snapshot, "what changed" for the last month (since the first snapshot
  while the history is shorter, `dashNwWindow`) and a line chart; reuses
  `nwHistoryModel`/`nwChangeModel`.
- **Dashboard › Cash-flow outlook** (`#dashCfArea`, `loadDashboardCashflow`,
  `dashCashflowModel`): from `GET /spending/forecast?months=3`: balance at the
  data-through date, projected month end, the lowest projected month-end
  balance ahead and the next five known bills dated on or after data-through.
  A figure the forecast returns as null prints "not available".
- **Dashboard › Upcoming** (`#dashUpcomingArea`, `loadDashboardUpcoming`,
  `dashUpcomingModel`): one dated list for the next 30 days from the same
  forecast call as the outlook (`_dashForecast`: known bills from the
  data-through date, open planned items, tax payments) plus open journal
  decisions with a `review_on` in range. Either source failing leaves the other
  listed with a warning line.
- **Dashboard › Month close** (`#dashMcArea`, `dashMonthCloseModel`): the default
  month of `GET /spending/month-close`: state badge, the checks not `ok`, four figures.
- **Dashboard › Loans** (`#dashLoansCard`, `dashLoansModel`): per loan balance,
  share repaid (EUR loans with a principal), payment and end date from
  `GET /networth/loans`; hidden without a loan.
- **Dashboard › Subscriptions** (`#dashSubsArea`, `dashSubsModel`):
  `GET /spending/recurring?sort=yearly_cost`: totals, the five dearest live
  series, missed and returned charges.
- **Dashboard › Latest movers** (`#dashMoversArea`, `dashMoversModel`):
  `GET /portfolios/movers` (`services/movers.py`): positions ranked by the EUR
  effect of the change between their last two stored prices; cash, single-price
  and stale-price (over 7 days) positions are left out and counted in `skipped`.
- **Net Worth › History** (`#nwHistory`, `loadNetworthHistory`): a line chart of
  stored snapshots with a toggle to stacked components (investments, cash,
  property, other assets; liabilities drawn below zero; `--viz-*` colours), a
  *Snapshot now* button, and *What changed* tiles for the last month, 3 months and
  since the first snapshot (`nwChangeWindows`: a window longer than the history is
  not requested and says so). A null part reads "not available" and the server's
  warnings are printed under the tile. With one snapshot the card says "History
  starts <date>" and has no chart.
- **Spending › Recurring:** status/yearly-cost sort buttons (`sort`), a totals
  line (`recurringTotalsModel`: monthly and yearly, of which paid another way,
  and what cancellations save), badges for Cancelled, Paid another way and Came
  back (`resolution_stale`), the resolution note under the merchant, and a per-row
  `...` menu (Cancelled / Paid another way / Clear) that asks for an optional
  note. The menu is a Bootstrap dropdown with `strategy: fixed` so the
  responsive table does not clip it.
- **Budget pace:** `paceMeta` knows `irregular`: badge "Irregular" and
  "irregular: spent in N of M months" (`months_with_activity` of `baseline_months`)
  in the table cell, the mobile line and the title.
- **Budget › Month close** (`#bgPaneClose`, `loadMonthClose`): month picker (last
  12 complete months, the server picks the first one), checklist with status
  icons and a link to the relevant page, the figures (null = "not available"),
  a notes box, *Close month* / *Close again*, *Close anyway* (shown only when the
  month is not ready; behind `confirmDialog`), *Reopen* (behind `confirmDialog`),
  a banner when `closed.stale`, and a link that opens the saved report on the
  Reports page.
- Every failing call shows "not available" in its own card; nothing was added that
  uses a native dialog, and money goes through `Fmt.money`.

## Installed app: shortcuts and share target (2026-11-18)

The web client is an installable PWA (`manifest.json`, `sw.js`). Two launch
paths besides the plain start URL, both read once in `authManager.showDashboard`
through `parseLaunchParams(location.search)` (`pfm_core.js`, pure). Since
2026-11-29 the address is then rewritten with `history.replaceState` to the
page shown (`?page=<name>`, see "History and deep links"), so `?shared=` is
dropped (a reload does not import again) and `?page=` stays:

- **Shortcuts** (`manifest.json` `shortcuts`): `/?page=<name>` opens that page
  instead of the landing page. The name must be lower-case letters and have a
  `#<name>Page` element; anything else falls back to the landing page. A new
  shortcut is only a manifest entry (`pwa_share.test.mjs` checks the page
  exists).
- **Share target** (`manifest.json` `share_target`): Android offers PFM in the
  share sheet for CSV and text files (`.csv`, `.txt`, `.q43`, `.n43`). The
  share is a multipart `POST /share-target` that never reaches the backend:
  the service worker (`receiveShare` in `sw.js`) puts the first file in the
  Cache API (`pfm-share` / `/_shared-file`, name and file count in
  `X-Share-*` headers) and redirects to `/?shared=file` (`none` when the share
  held no file, `error` when it could not be read). `handleSharedLaunch`
  (`pfm_nav.js`) takes the file out of the cache (deleted at once, so it
  is imported at most once), asks for the account in a `confirmDialog` with a
  select of every bank account and broker, and calls
  `apiClient.importStatementFile(account, file)`: `/spending/import-file` for a
  bank account, `/import/import-file` for a broker. The answer is shown with
  `shareImportResultModel` (built on `spendingImportResultModel` /
  `importResultModel`, plus a Warnings list) in the normal result dialog, and
  the current page is reloaded. A failed import (wrong account, unknown format)
  shows the server's reason and asks again with the same file; Cancel drops it.
  The account is preselected by `guessShareAccount(fileName, portfolios)` only
  when the file name contains exactly one account's name, or one word (4+
  letters) of exactly one; otherwise the user must choose.

The share goes through the one-call endpoints on purpose (no preview): they
skip stored rows, are all or nothing and leave near-duplicate broker bookings
out, which suits a phone. A file that needs the preview (an LLM import, a PDT
export, rows to untick) is imported on the Import / Export page as before.

`SHARE_CACHE`/`SHARE_KEY` are defined in both `sw.js` and `pfm_nav.js`
(the worker cannot share the page's scripts); a test fails when they differ.
The service worker calls `skipWaiting()` and `clients.claim()`: it caches
nothing, so a new version can take over at once, and the first share after an
update does not hit an old worker. When no worker is active the POST reaches
nginx, whose `location = /share-target` redirects to `/?shared=error`.

An installed app re-reads the manifest only when Chrome checks it (about once
a day while the app is used); remove and reinstall the app to get new
shortcuts or the share target at once. The share target exists only for the
installed app, not for a browser tab, and Android only.

## Loans & Mortgage page (2026-11-15)

Sidebar page `loans` (`#loansPage`, `loadLoansPage` in `pfm_analytics.js`): summary cards, two hand-drawn SVG charts (balance line, stacked principal/interest bars, `data-chart-tip` hover), a collapsible yearly table, the payments-vs-bank table and a debounced what-if panel. The budget editor's link picker (`budgetLinkOptions`, `parseBudgetLink` in `pfm_budget.js`) offers manual liabilities and loans. Details: `mortgage.md`.

## Calm shell, accessibility and phone layouts (2026-11-28)

From an Impeccable design critique (score 25/40). What changed and the
conventions it set:

- **KPI tiles are neutral** (`.card.kpi-card`): body background, secondary
  label text. Colour is only on the signed figure: JS sets
  `card.dataset.tone = 'pos' | 'neg'` (`--pfm-pos` / `--pfm-neg`, themed), never
  a background. The first Dashboard tile is `.kpi-card-lead` (larger value).
  Rated metric tiles (`.pfm-metric-*`) and stat chips (`.pfm-stat-*`) have no
  coloured side border; the rating word carries the verdict.
- **Sidebar** is a neutral surface in both themes; the current page is a tinted
  pill (`--bs-primary-bg-subtle`). Desktop sidebar and mobile offcanvas share the
  `.sidebar-nav-link` rules. Log out is not red.
- **Keyboard and screen readers:** one `:focus-visible` ring, a skip link
  (`.pfm-skip-link` → `#mainContent`), `showPage` writes the page name to
  `#pfmLiveRegion` and `document.title`. `labelIconControls()` (pfm_core.js,
  MutationObserver) copies `title` to `aria-label` on buttons/links with no text,
  so new icon buttons only need a `title`. Decorative transitions stop under
  `prefers-reduced-motion`.
- **Phone tables** (`.pfm-cardtable` + `--pfm-m-cols` on the table): below 576px
  each row is a grid card. Cells place themselves with `pfm-m-c1/c2/c3` or
  `pfm-m-hide`; `grid-auto-flow: dense` packs each column top-down. Used by
  Assets (2 columns), Spending transactions (3), the Net Worth balance sheet
  (3) and the Budget line tables (2); see UX round 4 for `pfm-m-sum` rows.
- **Tap targets** are at least 24px (WCAG 2.5.8); small buttons are 32px on
  `pointer: coarse`.
- **Dashboard fold:** `_dashApplyFold()` hides visible blocks past the first
  `DASH_FOLD_KEEP` (6; 10 on the wide grid) behind "Show N more sections" (`#dashFold`, not a
  `.dash-block`), remembered in `localStorage.pfmDashShowAll`. Edit mode shows
  every block. `dashFoldedIds(layout, keep)` is the pure part.
- **Net Worth** has Overview / Manage tabs (`#nwPaneOverview`,
  `#nwPaneManage`); the setup-checklist count shows on the Manage tab
  (`#nwManageBadge`). Code that jumps to a Manage form from the Overview calls
  `nwShowManage()` first.
- **Action Items** with "All" render one `<details>` per severity
  (`groupActionItemsBySeverity`), only High open (`_aiState.openSev`). Section
  headers, the page header and the Dashboard chip all count items
  (`actionItemCount`: a group counts as its items); see `action-items.md`.
- **Assets table:** name first, then symbol/ISIN; type is the chart swatch +
  `vizTypeLabel` (no uppercase enum badges); every amount via `Fmt.money` in the
  asset's currency. Budget labels drop the `Spend > ` / `Income > ` root
  (`_bgLabel`).
- Dark mode tints Bootstrap's contextual table rows (`.table-warning` etc.),
  which otherwise keep their light fills.

## Large screens, contrast and targets (2026-11-29)

The wide view (1920 and 2560 px) shows more instead of stretching. Below
1800px nothing changed in layout.

- **Dashboard grid:** from 1800px `#dashBlocks` (not in edit mode) is a
  two-column CSS grid. `DASH_WIDE_BLOCKS` (`attention`, `investments`, `cash`,
  the ones that already hold two columns) take the whole row; every other
  block, including a future one, takes half. `dashGridFullIds(entries)` (pure,
  tested) also widens a half block left alone on its row (its neighbour is
  wide, hidden, empty or missing), so the grid has no holes and the user's
  saved order is never reflowed (no `grid-auto-flow: dense`). `_dashApplyGrid()`
  sets `.dash-span-full` / `.dash-block-empty` from `_dashApplyFold()` and from a
  MutationObserver on inline `style` changes inside `#dashBlocks` (loaders show
  and hide their cards after the layout is applied). A block is empty when all
  its top-level elements are `display: none` inline; a loader that hides its
  card with a class instead leaves an empty half cell. Edit mode stays the
  single-column bar list. On the grid the fold keeps `DASH_FOLD_KEEP_WIDE` (10)
  blocks above "Show N more sections" instead of 6.
- **Charts keep their shape.** Chart.js charts sit in a `.pfm-chart` wrapper
  (`aspect-ratio: var(--pfm-chart-ar, 3)`, `min-height: var(--pfm-chart-min)`,
  `max-height: var(--pfm-chart-max, 420px)`) with `maintainAspectRatio: false`;
  set `--pfm-chart-min` to the old fixed height so phones are unchanged. Never
  a fixed `height:` on a chart wrapper. Hand-drawn SVG charts take their height
  from `chartHeightFor(width, {min, max, ratio})` (pfm_core, tested) and draw
  at the measured width (Loans no longer scales a 900-unit viewBox up, which
  made its labels 2.5x).
- **Chart.js animation is off** (`Chart.defaults.animation = false` in
  `applyChartJsDefaults`). A resize during the entrance animation (the
  scrollbar appearing as the page fills in) left the points at their pre-resize
  positions: the Dashboard net-worth line was drawn in the left part of its
  chart while the axes spanned the full width.
- **KPI values** use `clamp()`: `.kpi-value` 1.3rem to 2.1rem, lead tile 1.55rem
  to 2.6rem (phone sizes unchanged).
- **Reading measure:** `p`, `div.small.text-muted` and `.form-text` inside a
  `.page-content` stop at 80ch; `.text-end` / `.text-center` ones keep their side
  with auto margins.
- **List-page tables** (Action Items, Net Worth, Budget, Spending, Analytics,
  Loans, Assets) are `width: auto` with `min-width: min(100%, 64rem)` from 1800px,
  so a figure stays next to its label instead of 1000px away.
- **Side by side from 1800px:** Action Items cards two a row (`.ai-list`; an
  opened group takes the row), Analytics "What drove the return" four lists a
  row (`.pfm-wide-quarter`), Loans balance and paid charts (`.pfm-wide-half`),
  Net Worth overview balance sheet and history (retirement below, full row).
- **Contrast (both themes at least 4.5:1 for text):** light mode links and
  `.btn-outline-primary` text are `#0b5ed7`, `.btn-outline-secondary` text
  `#5c636a` (Bootstrap's were 4.3-4.4:1 on the `#f8f9fa` shell and card headers);
  `.badge.bg-info` has black text. Dark mode uses Bootstrap's text-emphasis
  tints for text: `.text-primary`/links/outline-primary `#6ea8fe`,
  `.text-success`/outline-success `#75b798`, `.text-danger`/outline-danger
  `#ea868f`, `.text-secondary`/outline-secondary `#adb5bd`, muted text
  (`--bs-secondary-color`) alpha .9 instead of .75. Light gain/loss text uses
  `--pfm-pos` / `--pfm-neg`. Control borders keep
  the brand colour (3:1 is enough for an outline). A new coloured text class in
  dark mode needs the same treatment.
- **Targets:** `assetLinks()` anchors carry `.pfm-icon-link` and borderless
  `.btn-link.p-0` buttons in tables are at least 24x24; a row checkbox sits in a
  `<label class="pfm-check-hit">` (24px hit area, box unchanged). The Dashboard
  Return-period select, range buttons, attention toggles and Loans summaries are
  24px tall; the select has a visible focus ring.

## UX leftovers (2026-11-29)

- **Chat keys:** Enter sends, Shift+Enter adds a line, Ctrl/Cmd+Enter also
  sends. `chatIsSendKey(e, coarse)` (pfm_chat.js, tested) never sends while
  an IME is composing (`isComposing` / `keyCode 229`). On `pointer: coarse`
  (phones, tablets) Enter stays a newline, the send button sends, and the
  `.chat-hint` text is hidden.
- **Chat tier words:** the picker and each answer say *Quick* / *Standard* /
  *Thorough* (`chatTierLabel(tier, model)`, fast/main/heavy; guessed from the
  model slug for messages stored without a tier); the exact model is only in
  the option's and the meta's `title`. Exports (Markdown, HTML) keep the model.
- **Net Worth retirement:** the Overview keeps the verdict and the chart;
  the plan form, incomes table and income form are the *Retirement plan and
  incomes* card on Manage (`#nwRetirementEdit`). The Overview's Edit button and
  the needs-setup "Enter your birth date" button call
  `nwShowRetirementEdit(focusId?)`: Manage tab, then (on `shown.bs.tab`) focus
  and scroll. Focus with `preventScroll` *before* `scrollIntoView`: a focus during
  the smooth scroll stops it short.
- **Loans yearly table** opens on this year and two years each side
  (`loanScheduleVisible`, kept five rows at either end; the first five when this
  year is outside the schedule); `#lmScheduleAll` toggles the rest
  (`tr[data-lm-extra]` with `hidden`). This year's row is bold.
- **Legend swatches:** always a `.pfm-swatch` span (`background:` the colour,
  `aria-hidden`), never a `&#9632;` glyph. The swatch has an inset 1px edge
  (`rgba(0,0,0,.4)` light, `rgba(255,255,255,.4)` dark), a darker/lighter shade
  of its own hue that is at least 4.5:1 on every card/shell background for every
  `--viz-*` colour (WCAG 1.4.11 needs 3:1; several fills alone are 2-3:1). Line
  swatches (2-3px tall) carry `.pfm-swatch-line` and no edge.
- **Budget from 1800px:** `_renderBgVariance` writes `.bg-split` with
  `.bg-split-main` (income, spending; `budgetSectionGroups`) and
  `.bg-split-side` (debt, investment), then moves `#bgTrendCard` (the monthly
  chart) into the side column; it is moved back to `#bgTrendHome` before each
  re-render so the canvas survives. Below 1800px the order is unchanged.
- **Spending from 1800px:** `#spPaneTransactions` is `.sp-tx-split`: the
  transactions card on the left, `.sp-tx-side` (To classify, and *Where it went*,
  the Dashboard's category donut via `renderDashboardTopCategories(by_cat,
  'spWhereArea')`) on the right. *Where it went* is `.pfm-wide-only` (hidden below
  1800px); below that the side column stacks above the table as before.

## Command palette and shortcuts (2026-11-29)

Global keyboard access, all in the "Command palette and keyboard shortcuts"
`pfm_palette.js` (CSS: the commented block at the end
of `styles.css`).

- **Palette:** Ctrl+K / Cmd+K, `/`, the sidebar **Search** button
  (`#pfmCmdkBtn`) or the phone topbar magnifier (`#pfmCmdkBtnMobile`); any
  element with `data-cmdk-open` opens it, `data-cmdk-hint` shows "Ctrl K" or
  "⌘K". It is a plain fixed overlay (`#pfmCmdk`, `role="dialog"
  aria-modal="true"`), not a Bootstrap modal: it opens instantly and works with
  Bootstrap stubbed in the e2e test. The search field is a combobox
  (`aria-controls` the listbox, `aria-activedescendant` the active option), a
  polite status announces the result count, Tab stays in the field, Esc or a
  click outside closes and focus returns to the opener (to `#mainContent` after
  navigating). Items: every page (sidebar group as secondary text, `g` keys
  shown), the actions in `PFM_ACTIONS` (refresh page, refresh prices, new
  transaction, add asset, settings, privacy blur, dark mode, shortcuts list),
  assets from `GET /assets/` (fetched once, 5 s after the app shows or on first
  open; choosing one opens it in the Research workbench, same sequence as an
  Action Item's `data-symbol` link) and, from three typed letters, "Ask AI"
  (opens a chat thread with the text as the question, one LLM call). An empty
  query lists the last 8 used items first (`localStorage.pfmPaletteRecent`,
  try/catch); assets only show on an empty query when recently used.
- **Matching** (`pfmMatchScore`, `pfmItemScore`, `pfmPaletteRank`): whole-title
  prefix > word prefix > initials (`nw` → Net Worth) > substring > letters in
  order (three letters or more). Each query word must match the title or the
  item's group/symbol/keywords (worth 0.7). Ties go to recent items.
- **Shortcuts** (`pfmShortcutMap`, `pfmShortcutStep`): `g` then a letter (1.5 s)
  goes to a page: d Dashboard, a Action Items, s Spending, t Transactions,
  i Assets, k Brokers, y Analytics, r Research, j Decisions, e Reports,
  v Watchlist, b Budget, o Goals, w Wealth Simulator, n Net Worth, l Loans,
  c AI Chat, m Import / Export, x Diagnostics, h Help. Resources, What's New
  and About are palette only. Single keys: `?` shortcut list (`#pfmKeysHelp`),
  `r` refresh (clicks the page's own refresh button from
  `PFM_REFRESH_BUTTONS`, otherwise re-runs `showPage`), `.` privacy blur
  (saved in `PREFS.privacy`), `/` palette. Single keys never fire with
  Ctrl/Alt/Meta held, while typing (`pfmIsTypingTarget`: text inputs, textarea,
  select, contenteditable) or while a Bootstrap modal/offcanvas or our overlay
  is open. Ctrl/Cmd+K is the only combination taken over.
- **Help:** `PAGE_HELP.shortcuts` in `help_text.js` lists the same map; a JS
  test (`command_palette.test.mjs`) fails when a `g` key is missing there, when
  a sidebar page is missing from `PFM_PAGES`, or when two pages share a letter.

## Design-system consolidation (2026-11-29)

Cleanup of the inconsistencies `DESIGN.md` listed; the visible result is the
same apart from the fixes below.

- **One semantic set:** `--pfm-pos` / `--pfm-neg` / `--pfm-warn` (styles.css,
  "Semantic colour") are the only good / bad / caution colours for text and
  marks. `--viz-good` / `--viz-bad` / `--viz-ok` are aliases (chart code keeps
  its names); `.pfm-metric-*` rating words and `.pfm-stat-*` values use the
  set directly. Tinted chips keep Bootstrap's subtle triplets. The legacy
  `--primary-color`, `--success-color`, `--info-color`, `--warning-color`,
  `--danger-color` are gone.
- **One focus ring:** `--pfm-focus` (the theme's link blue), 2px, 2px offset,
  for links, buttons, tabs, `.btn-close`, form controls, `[tabindex]` (legend
  rows, chart SVGs) and dropdown items. Form controls drop Bootstrap's glow
  (under 3:1) and keep a focus-coloured border on any focus.
- **Two blues:** the primary family is for action and selection, `--viz-1`
  for data (DESIGN.md, The Two Blues Rule). The Analytics and Wealth Simulator
  header legends use `--viz-*` with the same dash pattern as the series they
  label (`--viz-1` value, `--viz-cost` invested, `--viz-8` mortgage, a
  `--viz-1` band).
- **Loaded scenario** (`.fc-scn-active`): primary subtle tint, a "Loaded" tag
  and `aria-current`, no left stripe.
- **Toasts:** `notify()` emits `pfm-toast-<level>`; success, warning and danger
  headers take that level's subtle triplet (Bootstrap `--bs-toast-header-*`
  variables), the icon follows the header text.
- **Reduced motion** also stops the page fade-in, the chat typing bounce, the
  outline-button hover rise and the chat thread's smooth scroll. Script scrolls
  pass `behavior: pfmScrollBehavior()` (pfm_core.js), never a literal
  `'smooth'`.
- **Status tags** are sentence case ("Yearly", "Carry over", "Not budgeted",
  "One-off", "Money in"). Status and meaning tags are chips (see the rule in
  Rules summary): Action Items severity (`ACTIONITEMS_SEVERITY_BADGE`,
  `actionItemSeverityLabel`), research verdicts (`researchVerdictChip`,
  `researchVerdictLabel`), `GOAL_STATUS`, `WEALTH_TRACKING_STATUS`, the
  watchlist type (swatch + `vizTypeLabel`) and "Buy zone". The rest followed
  in UX round 4 (below); what is left is listed in DESIGN.md, Chips and tags.
- **Theme colour:** `meta theme-color` is the neutral top bar (`#ffffff` /
  `#16191d`, one tag per `prefers-color-scheme`), and `applyTheme()` rewrites
  both to the app's chosen theme; `manifest.json` `theme_color` is `#212529`.
  `sw.js` caches nothing, so there is no cache version to bump.
- **Removed as unused** (grep of `index.html` and every JS file): the
  `.badge-*` asset/transaction badges, `.currency`, `.donut-total`,
  `.navbar*`, `.card.bg-* .card-title`, `.loading`, the `#dashReturnPeriod
  option` rule, the Segoe UI body font, the dark `--light-color`, the overridden
  KPI font sizes and `_dashTypeBadge` (pfm_pages.js).
- **Fixed:** the `@media (min-width: 1800px)` block before the command palette
  CSS was never closed, so the palette, `.pfm-kbd` and the sidebar Search
  trigger were only styled from 1800px.

## Truth and navigation (2026-11-29, UX round 4)

- **Portfolio value history header** (Dashboard): the green "+X% (+€Y)" value
  growth (deposits included) is gone. `historyValueSplit(v0, v1, netAdded)` /
  `historyValueSplitHtml(split, state)` (pfm_analytics.js, pure, tested) write
  "Value +€A: you added €B, the market +€C" for the selected range, where A is
  the last minus the first snapshot value in the window, B is purchases minus
  sale proceeds from `GET /analytics/attribution?start=&end=` (the window's
  first and last snapshot dates; `apiClient.getAttributionRange`), and C = A −
  B. Money taken out reads "you took out". Only the market figure is coloured
  (`.pfm-tone[data-tone]`); the sign and words carry the meaning. While B is
  loading, or when the call fails, only "Value ±€A" shows with a sentence;
  the market part is never guessed. B is cached per window
  (`_dashHistoryAdded`), and a late answer for an older range is dropped.
- **History and deep links:** every page has an address, `?page=<name>`, plus
  `&tab=<pane id>` for a Bootstrap tab (`?page=analytics&tab=anPaneRisk`).
  `showPage(name, {history, tab})` records it through `pfmRecordPage`:
  `pageHistoryMode(addressPage, page, requested)` (pfm_core.js, pure) pushes a
  new entry, skips a push to the page already in the address (refresh, theme
  switch) and honours `'replace'` (the first page after sign-in) and `'none'`
  (Back / Forward). A `popstate` listener shows the entry's page with
  `history: 'none'` and re-shows its tab (`pfmShowTab`). A `shown.bs.tab`
  inside the current page *replaces* the entry's address (Back goes to the
  previous page, not the previous tab). `pageUrl(page, tab, path)` builds the
  address; `parseLaunchParams` returns `tab` (pane ids: letter first, then
  letters, digits, `-`, `_`). Only Bootstrap tabs (`data-bs-toggle="tab"`)
  are tracked; Research's own `data-rtab` tabs are not.
- **Headings:** each page title is a real `<h1 class="h4 mb-0">` (same size as
  the old `h4`); headings inside a page's content are `h2` styled `.h5`/`.h6`,
  and the help texts' sub-headings `h3.h6` (under the Help page's `h2`
  accordion headers). Card headers are not headings. The Tax tab, the Risk &
  Diversification pane and the Wealth Simulator's method notes followed in
  UX round 5 (see below); only modal headings stay `h5`/`h6`.
- **Command palette, no match:** `pfmPaletteResults(ranked, query)` (pure)
  adds "Ask AI" last from three letters, and when nothing else matches leaves
  no option active (`active` -1, no `aria-activedescendant`) under a "No page,
  action or asset matches" line: Enter does nothing, so a typo never starts an
  LLM call. ↓ (`pfmPaletteStep`) or a click picks Ask AI.
- **Fixes:** chart SVGs show the shared keyboard ring again
  (`svg[tabindex]:focus:not(:focus-visible)` instead of a bare `:focus` rule
  that out-specified `:focus-visible`); light-mode `.text-warning` uses
  `--pfm-warn` (was Bootstrap's #ffc107, 1.6:1 on white); the Dashboard Return
  tile gets `data-tone` only once its value exists (it was set from the
  unrealised P&L, so the loading "…" or a "—" showed green).

## Phone tables, asset identity and chips (UX round 4, 2026-11-29)

CSS is the "UX round 4" block at the end of `styles.css`.

- **Card-table additions** (`.pfm-cardtable`, below 576px): rows paint their
  own fill (`--bs-table-bg`, so `table-warning` / `table-light` tints cover the
  whole card) and cells go transparent. New classes: `pfm-m-sum` on a group
  header or total row (one full-width line, `pfm-m-c1` name left, `pfm-m-c2`
  figure right, `pfm-m-full` spans both); `pfm-m-center` on the table centres
  each row's cells vertically; `pfm-m-c2-end` right-aligns column 2;
  `pfm-m-span3` lets a cell span three grid rows; `pfm-m-only` shows only in
  a card row; `data-m-label="Plan"` prints a muted label before a cell's
  figure. `tfoot` rows are cards too.
- **Net Worth balance sheet** (`#nwBalanceSheetTable`, `renderBalanceSheetRows`
  / `renderBalanceSheetTotals`): phone cards with the line name and "source ·
  as of" left, EUR right, the edit button after it; group headers and totals
  are `pfm-m-sum` rows. From 576px the table is unchanged.
- **Budget overview line tables** (`.bg-line-table`, `_renderBgVariance`):
  phone cards, the line cell left (spanning three rows), "Plan", "Actual" and
  the variance stacked right; the % column folds into the variance cell
  (`pfm-m-only`).
- **Spending filters**: the eight controls sit in `#spFilters`, a Bootstrap
  `collapse d-md-block`. Below 768px a `#spFiltersToggle` button reads
  "Filters" or "Filters (n active)" (`spendingActiveFilterCount`,
  `spendingFilterToggleLabel`, refreshed by `_updateSpFilterToggle()` at the
  start of every `_fetchAndRenderSpendingTable()`); from 768px the filters are
  always open. Every filter id and handler is unchanged.
- **Name before identifier:** `assetIdentityHtml(name, symbol, {stack, trunc})`
  (pfm_core.js) renders the name in weight 600 and the ticker or ISIN muted
  after it (`stack`: on its own line; `trunc`: one line, the identifier gives
  way before the name). Used by the Dashboard price signals, latest movers,
  recent transactions and next-euro list, the Transactions page, Analytics
  "What drove the return" (position rows), Research suggestions, compare table,
  scorecard and workbench header. The command palette's asset rows keep the
  name as the title and show the type through `vizTypeLabel` (unknown types
  in sentence case).
- **Tags:** `pfmTag(text, tone, extraAttrs, icon)` and `pfmTagClass(tone)`
  (tone `good`/`bad`/`warn` or Bootstrap's `success`/`danger`/`warning`;
  anything else is neutral), `sentenceCase()`, `txTypeLabel()` /
  `txTypeTag()` (transaction types as neutral sentence-case tags). Converted:
  Dashboard price signals and the "Prices …" freshness pill, import "Duplicate"
  and booking-action tags, transaction types everywhere outside the Tax tab,
  decision action/status/outcome, caps, scorecard hit/miss/target, Google
  Sheets "Configured", month-close states, rebalance type codes (now swatch +
  label), What's New categories, Research held/watch/currency/source, balance
  sheet sources, cash-flow categories, loan "History"/"Next"/"OK",
  "Overdue", retirement verdicts, next-euro buffer status, Diagnostics
  statuses, budget types and suggestions, planned-item statuses.
- **Loaders:** one style, a `spinner-border-sm` (`aria-hidden`) before
  "Loading <thing>…" in muted text; plain lines use `.pfm-loading`. The
  Dashboard Progress and Risk rows start as four skeleton metric tiles
  (`.pfm-metric-skel`, `.pfm-skel`, `aria-busy` until the data arrives) so they
  do not push the page down; they are still hidden when there is nothing to
  show.

## Tiles, Assets table and colour rules (UX round 5, 2026-11-29)

CSS is the "UX round 5, tiles + Assets + colour rules" block at the end of
`styles.css`; tests in `js/tests/ux5_tiles.test.mjs`.

- **Assets table** (`#assetsTable`, `_renderFilteredAssets` in pfm_pages.js):
  nine columns: Asset (`assetIdentityHtml(name, symbol, {stack: true})`),
  Type, Quantity, Avg price, Price (Manual tag, figure and the edit-price
  pencil on one line), Value, P/L, P/L %, and a row menu. Exchange, Currency
  and Links are gone as columns: `assetListingText(exchange, currency)`
  ("Nasdaq · USD", N/A dropped) is the title of the Asset and Type cells, and
  `assetRowMenuHtml(symbol, name)` (pfm_core.js, pure) is one "⋯" button whose
  dropdown holds Research and valuation, Yahoo Finance and the Simply Wall St
  search. The dropdown uses `data-bs-popper-config='{"strategy":"fixed"}'` so
  `.table-responsive` does not clip it. The `makeSortableTable` columns array
  follows the thead (a saved sort on a removed key, e.g. `exchange`, is simply
  ignored). At 1440px the table is 1172px in a 1172px scroller (was 1495px);
  the Asset column is 12–22rem and wraps the name. Phone cards are unchanged
  (`pfm-m-c1` asset + type, `pfm-m-c2` value + P/L).
- **Assets filter bar:** "Refresh" and "Find tickers" (was an icon-only
  outline-info wand) carry their words; `_resolveTickersClick` restores the
  same label.
- **Summary tiles:** Assets, Budget, Loans and Spending now use the kpi-card
  anatomy (`.kpi-label`, `.kpi-value`, `.kpi-sub`), like the Dashboard.
  Assets tiles are "Positions value" (held positions at today's prices, no
  cash), "Invested" (cost basis, same as the Dashboard) and "Unrealised P/L"
  (the % moved to the subline, "of invested"); each label has a tooltip that
  says what is included. The Dashboard's Invested subline reads "Worth €X
  now" and its Total value tooltip names Positions value plus Cash. Budget:
  `budgetVarianceTile(varianceEur, kind)` (pure: value, words, tone) and
  `budgetNetTileHtml(net)` (pure: the actual net cash flow as the value,
  "Plan ±€A · €B better/worse than plan" below). Only the variance tile takes
  `data-tone`; Net cash flow stays neutral. The period moved from the labels
  to the sublines ("6 months", "last 30 days"). Loans:
  `loanKpiTileHtml(card)` (pfm_analytics.js, pure) renders each `loanCards()`
  entry; the help text is the label's tooltip and ISO dates in sublines do not
  break; the row is `row-cols-2 row-cols-md-3 row-cols-xl-4`.
- **Colour rules:** loan principal / interest use `--viz-principal`
  (= `--viz-1`) and `--viz-interest` (= `--viz-neutral`) instead of the ETF
  and Stock slots; the retirement chart's cash band is `vizTypeColor('cash')`;
  the Net Worth history components draw Cash in `--viz-neutral` and Other
  assets in `--viz-other`; the budget forecast chart's `--viz-bad` fallback is
  the token's light value (`#b02a37`), not `#dc2626`. The Loans anchor note is
  plain muted text, not a cyan alert.
- **Buttons:** every filled `btn-success` (import saves, Save research, Save
  targets, Confirm maturity, Sheets pull confirm, Create account, the chat
  "Import selected") is `btn-primary`; `btn-outline-info` (Suggest categories,
  Suggest with AI, import type filters) and the coloured import type filters
  are `btn-outline-secondary`; "Mark checked" (Action Items and Diagnostics)
  is outline-secondary. The chat import card has a neutral header with a
  "N found" good chip.
- **Chat:** the open thread is `.pfm-row-selected` (`chatThreadRowClass`,
  `aria-current="true"`; name 600, date `.pfm-thread-date` muted, 5.8:1 light
  and 7:1 dark on the tint). The web-search switch shows "On" / "Off"
  (`webSearchStateLabel`, `#chatWebSearchState`). Chat text stays at the body
  size (1rem): DESIGN.md's body is Bootstrap's default, the same as tables.

## Phone tables, Net Worth Manage and tab strips (UX round 5, 2026-11-29)

CSS is the "UX round 5: phone tables, Net Worth Manage, tab strips" block at
the end of `styles.css`.

- **Card-table additions** (`.pfm-cardtable`, below 576px): `pfm-m-r1` pins a
  cell to the card's first line (the headline figure of its column),
  `pfm-m-span2` lets the action column span two lines, `pfm-m-full` spans the
  whole card (hidden when empty, e.g. no last error). A `pfm-m-c1` cell is
  left-aligned even when the desktop cell is `.text-end`.
- **Converted tables:** every Loans & Mortgage table (yearly, monthly, rate
  history, payments vs bank, before the recorded balance; see `mortgage.md`),
  the Analytics Tax detailed per-lot report (`analytics.md`) and every Net
  Worth › Manage table (`networth-portfolios.md`). Measured at 390px: none
  of them is wider than its container.
- **Net Worth › Manage:** lists first, each add form behind an outline toggle
  (`nwOpenDisclosure`), checkboxes instead of the multi-select, neutral
  money colours; see `networth-portfolios.md`. "What changed" shows only
  the windows the history covers (`nwChangeLaterNote`).
- **Scrolling tab strips** (`pfm_nav.js`): `pfmSyncTabStrip(strip,
  smooth)` scrolls the strip so the active tab sits fully inside it, clear of
  the fade (`tabStripScrollTarget`, pure), and sets `data-fade` to
  `start`/`end`/`both` (`tabStripFade`, pure) for the CSS edge mask; it also
  creates the Bootstrap Tab instances so the strip gets `tablist` / `tab` /
  `tabpanel` roles and arrow keys before the first click. It runs on every
  `shown.bs.tab` (clicks, deep links, Back / Forward through `pfmShowTab`), on
  `showPage` for the page's strips (`pfmSyncTabStrips`) and whenever a strip
  changes size (a `ResizeObserver` on every `.nav-tabs`: window resizes, and a
  strip that was hidden when its tab was shown, such as Budget's before the
  budget loads). Applies to every `.nav-tabs` (Analytics, Spending, Budget,
  Net Worth, …).
- Tests: `js/tests/ux5_manage.test.mjs`; `loans_page.test.mjs` updated for
  the new cell classes.

## Wide screens and accessibility (UX round 5, 2026-11-29)

CSS is the "UX round 5, wide screens and accessibility" block at the end of
`styles.css`; tests in `js/tests/ux5_wide.test.mjs`. Below 1800px the layout is
unchanged apart from the hit areas.

- **Dashboard grid plan:** `dashGridPlan(entries)` (pure, tested) takes the
  shown blocks with their natural heights (`[{id, wide, h}]`) and returns
  `{full, tall}`. `full` is what `dashGridFullIds` gives; a block in `tall`
  gets `.dash-span-tall` (`grid-row: span 2`) when the two halves of a row
  differ by at least half the height of the next half block, which CSS
  auto-placement then puts under the shorter one (no reordering, no
  `grid-auto-flow: dense`, saved order untouched). The grid rows stretch:
  the two halves' cards fill the row to the same height. `_dashApplyGrid()`
  reads natural heights by adding `.dash-measure` (stretch off) for one
  synchronous layout; it re-runs from the existing MutationObserver and from
  a ResizeObserver on the cards' content (loaders change heights after the
  plan). Edit mode, hide, fold and Customize are unaffected (all rules sit
  under `:not(.dash-editing)` and skip hidden blocks).
- **Dashboard pieces from 1800px:** the KPI row (`.dash-kpis`) packs left,
  tiles at most 21rem, the lead tile 28rem and grows 1.4x; donut legends stop
  at 28rem (label and value stay close, the donut and legend centre in the
  card); the Upcoming table flows its rows into columns (`columns: 3 24rem`,
  each row date / item / amount).
- **Input widths** (from 1800px): `.pfm-w-amount` 13rem, `.pfm-w-date` 11rem,
  `.pfm-w-pct` 10rem, `.pfm-w-select` 16rem, `.pfm-w-search` 24rem (also free
  text and long-label fields). On a `.row` column the class sets the
  column's width (the row packs left); on an input or input group it caps
  it. Used on the Spending filters, the Loans rate-history and what-if forms
  and the Wealth Simulator, whose inputs column is a 30rem panel there.
- **Wide cards:** Analytics Performance puts "Your money" and "against the
  market" side by side (`.perf-split`, the `hr.perf-split-rule` hides, a
  hairline between); the Spending transactions card is as wide as its table
  (`.sp-tx-split` first column `max-content`); Budget's income and spending
  tables fill their card.
- **Heatmap contrast:** dark-mode correlation cells use
  `--bs-emphasis-color` (white): every step is at least 6:1 in both themes
  (light keeps the body colour). The legend has no text, so it is unchanged.
- **Headings:** the Risk pane ("Move most together", "Move least together",
  ongoing charges, overlap, diversification blocks, stress "By asset type" /
  "Top losers"), the Tax tab ("Realised gains / losses", "Tax-loss
  harvesting") and the Wealth Simulator method notes are `h2` with the old
  look as a class (`h2.h6`, Bootstrap styles `h6` and `.h6` the same).
- **SVG labels:** `svgLabelPlace(x, text, right, {gap, fontSize})` (pfm_core,
  pure) returns `{x, anchor}`: right of a marker, or flipped to end left of
  it when the estimated width would pass the plot edge. The Wealth Simulator
  "Paid off Yr N" label uses it (it ran 9px past the right edge at 390px).
- **Hit areas:** `.pfm-check-line` is one label around `.pfm-check-hit` (24px
  box, the checkbox unchanged) and the text, so the whole line toggles it;
  with `.form-switch` it keeps the switch look. Used for Action Items "Show
  checked & snoozed", Assets "Show assets with no holding", the Wealth
  Simulator goal checkboxes and Spending "Also add a rule". `.pfm-hit` makes
  an icon-only link button 24px square (Wealth Simulator refresh);
  `summary` in page content is at least 24px tall.
- **Focus return:** `pfmFocusReturnTarget(prev, byId, fallback, visible)`
  (pure) picks where focus goes when the palette or the shortcut list closes
  without navigating: the element focused before it opened, a re-rendered
  element with the same id, else `#mainContent`, never `<body>` (Esc with
  nothing focused used to leave focus on BODY). After navigating the palette
  still focuses `#mainContent`.
- **Palette footer:** `pfmPaletteEnterHint(active, n)` (pure): "Enter open"
  while an option is active, "↓ then Enter ask AI" in the no-match state with
  Ask AI available, hidden with no option at all (`#pfmCmdkEnterHint`,
  refreshed in `_cmdkPaintActive`).
- **Accessible names:** the attention strip's toggle and dismiss per group
  come from `dashAttnLabels(slotId, open)` ("Show price signal details",
  "Dismiss action items until something changes"; the dismiss tooltip says
  the group comes back by itself when there is something new); the toggle's
  title follows the open state. The Dashboard section links are "Progress
  details" / "Risk details" (`aria-label`, the visible word kept).
  `assetLinks(symbol, name)` names the asset in both links ("View <name> on
  Yahoo Finance", "Search for <name> on Simply Wall St"); callers pass the
  name.

## Hierarchy and copy (UX round 6, 2026-11-29)

- **Net Worth Overview** opens with a KPI row (`nwKpiRowHtml`) and one stale
  note (`nwStaleNoteHtml`); stale balance-sheet rows are no longer tinted.
  **Analytics Tax** has one KPI row for the year (`taxYearKpiTiles`) above
  the cards. Details: `networth-portfolios.md`, `analytics.md`.
- **Plurals:** `pluralize(n, one, many?)` → "3 rows" and `pluralWord(n, one,
  many?)` → "rows" (pfm_core.js, window-exported, tested). Only exactly 1 is
  singular. Every "row(s)", "transaction(s)", "booking(s)", "deposit(s)"…
  in the client now uses them (verb agreement too: "1 row already exists").
  `ux6_hier.test.mjs` fails on a new "(s)" plural. Server sentences fixed the
  same way: planned items (forecast), managed holdings skipped (year-end tax),
  stale research holdings (Action Items), stale lines (retirement).
- **Sentence case** for card headers, section headings, modal titles and
  button labels that were Title Case ("Bank accounts", "Fixed deposits",
  "Monthly cash flow", "Data quality" / "Price health" tabs, "Possible
  duplicate transactions", "Add new asset", "Mark deposit as matured", "Save
  selected", "Parse file"…). Page and nav names stay ("Net Worth", "Action
  Items", "Portfolio Health"), as do product names (Google Sheets, PDT).
- **One spelling:** "Rescan transfers" / "Rescan categories" (was "Re-scan").
- **Analytics chart rename:** "Portfolio value over time" (it never plotted
  net worth).
- **Price signals** (Dashboard attention strip): the Buy and Sell chips and
  tags are neutral `pfm-chip`; only "stale prices" is a caution.
- **Budget** "This month" says "heading for €x"; variance % hidden under a
  €10 plan and capped at ±999% (`budgetVariancePctText`). **Loans** "Time
  left" tile (`loanTimeLeftText`) replaces the date headline.

## Undo for deletes and a robust startup (UX round 6, 2026-11-29)

- **Single-row deletes have Undo instead of a confirmation.** The row goes at
  once and an action toast says "Deleted <thing>" with an Undo button for
  8 seconds (`DEFERRED_DELETE_MS`). The DELETE is sent only when the toast
  runs out, when the user dismisses it (×), moves to another page
  (`showPage` calls `pfmDeletes.flush()` first, because the next page loads
  from the server and would show the row again), or hides/closes the tab
  (`pagehide` and `visibilitychange` → hidden flush with `keepalive`). Undo
  shows the row again and sends nothing. A DELETE that fails shows the row
  again and a danger toast "Could not delete <thing>: <reason>. It is back
  in the list."
- **API** (pfm_core.js, after `noteDialog`): `deferredDelete({label,
  removeUi, restoreUi(reason), commit, onCommitted})`; the common form
  `deferredDeleteRow(button, {label, commit, onCommitted})` hides the row
  around the button (`[data-pfm-row]`, `tr`, `li` or `.list-group-item`, via
  the `hidden` attribute) and on Undo gives the button its focus back
  (`pfmRowUi`). `commit` is the existing `apiClient.delete…` call; no API
  changed. `onCommitted` (the list reload) waits until nothing else is
  pending or in flight, since reloading a list while another of its rows
  waits for Undo would bring that row back. The queue is
  `createDeferredDeleteQueue(env)` with its timers, clock, toast and
  keepalive passed in (tested with a fake clock in
  `tests/ux6_robust.test.mjs`). `pfmWithKeepalive(fn)` swaps `window.fetch`
  for one that adds `keepalive: true` while `fn` runs synchronously; the API
  client's delete methods call `fetch` before their first `await`, which is
  what it relies on.
- **Action toast** (`actionToast({message, actionLabel, actionAriaLabel,
  onAction, onDismiss, onPause, onResume})`): in the same top-right stack as
  `notify()`, `role="status"`, opaque body, no header, an outline-primary
  Undo button whose accessible name names the thing ("Undo: put back goal
  …") and a × that deletes now. Hover or a user's Tab into it pauses the
  countdown (resumed with at least 2 s left). When the deleted row held the
  focus, focus moves to Undo (that move does not pause the countdown).
  `notify()` never pushes an Undo toast out of the four-toast limit.
- **Converted:** transaction and cash booking (Transactions), bank
  transaction (Spending, when one row is selected), spending rule, net worth
  item, loan, account valuation, fixed deposit, cash-flow entry, watchlist
  item, loan rate period (Loans), retirement income, goal, decision, position
  cap, budget line, planned item (cash-flow forecast). **Kept on
  confirmDialog:** deleting several spending rows, a portfolio, a budget with
  all its lines, a chat thread with its messages, a saved report, a Wealth
  Simulator scenario (its tracking history), the two transaction deletes in
  Diagnostics' duplicate review (they also record an audit note), category
  merges, history rebuilds, DB restore and every non-delete confirmation.
- **Startup with a stored key** (`pfmStartWithKey`, end of pfm_init.js):
  the shell shows at once with a quiet "Connecting to the server…" line (the
  pages are hidden and the sidebar and phone top bar are `inert` while
  `#appShell.pfm-booting`). `apiClient.checkApiKey(key)` never throws: it
  resolves `{status}` or `{error: 'network'|'timeout', message}` (10 s
  timeout via AbortController). `startupAuthAction(result)` (pure, tested):
  200 → enter; **only 401/403 → forget the key and show the login**;
  anything else (no connection, timeout, 5xx, 404) → keep the key and show
  the full "Can't reach the server" state with the last error
  (`startupErrorText`), a countdown, a "Retry now" button and automatic
  retries after `startupRetryDelay(n)`: 2 s, 5 s, 10 s, 20 s, then every
  30 s. The browser's `online` event retries at once. The heading takes focus
  once so a screen reader announces the state; the countdown is not live.
  The API-key login form uses the same check, so a server error there says
  "Can't reach the server" rather than "Invalid API key". `validateApiKey`
  is gone.
- **Global sign-out** (the fetch wrapper in the bootstrap): a 401 or 403 from
  any `/api/` call (except `/auth/`) clears the key and shows the login; it
  stays out of the way while the startup check runs (`window.__pfmBooting`).
  Network errors and 5xx never sign out. `showLoginModal` uses
  `getOrCreateInstance`, so two callers cannot stack two modals.

## Wide screens, defects and copy (UX round 7, 2026-11-29)

CSS is the "UX round 7, wide + defects + copy" block at the end of
`styles.css`; tests in `js/tests/ux7_wide.test.mjs`. Below 1800px the layout
is unchanged apart from the phone Time left tile, the date cells and the
moved/collapsed forms listed here.

- **One KPI row rule.** Every row of `.kpi-card` tiles carries `.pfm-kpi-row`
  (Dashboard, Assets, Net Worth, Loans, Budget, Spending, Tax, Tax report,
  Tax optimizer, Historical replay, Wealth Simulator results, Net Worth ›
  Manage cash flow). From 1800px a `row-cols-*` row is capped at
  `--pfm-kpi-n` tiles of 21rem plus gutters (n from its largest row-cols
  class), so it wraps as before with 21rem tiles; a one-line row (explicit
  `col-*`, or one with a `.kpi-card-lead`) is a flex line, tiles at most
  21rem, the lead 1.4x and at most 28rem. The Dashboard-only
  `.dash-kpis > .col` rules are gone. Measured tile widths at 2560 (before → after): Dashboard 432/320
  (unchanged), Assets 753 → 336, Net Worth 561 → 432/320, Loans and Budget
  561 → 336 (Loans still 4 + 3), Tax 369 → 336, Spending 561/561/1138 → 320
  each, Historical replay 553 → 259 (inside its table-wide card). 1440 and
  390 unchanged.
- **Cards as wide as their table** from 1800px (`.pfm-fit-card`, and every
  card in `.nw-manage` and `#nwChecklistWrap`): `width: fit-content;
  max-width: 100%; min-width: min(100%, 40rem)`. Used by Net Worth ›
  Manage, Assets (whose filter row also packs left: `.pfm-assets-filters`,
  `.pfm-w-select` / `.pfm-w-search` on its columns), Loans rate history and
  payments vs bank, and Historical replay. Header "Add …" toggles sat
  1060-1160px right of their table at 2560; now at its right edge.
- **Historical replay** (Stress Test tab): `stressResultsHtml` wraps the
  holdings table and `stressByTypePanelHtml(assets)` (pure, from
  `stressByTypeRows`: holdings summed per asset type, largest loss first) in
  `.pfm-stress-split`. From 1800px they sit side by side and the panel is
  sticky; below that the panel is hidden.
- **Two stress tests, named for their question:** the Risk card is "Instant
  shock" (preset drop by asset type, retirement verdict after it) and the
  Stress Test tab's card is "Historical replay" (past crash per holding).
  Each starts with a line linking to the other (`pfmShowTab`).
- **Risk tiles:** nine rated tiles in rows of three from md
  (`riskTileColClass(i, n)`: on a phone the first tile takes the row when
  the count is odd, so no row has a hole); from 1800px the row is capped at
  three 21rem tiles (`.pfm-metric-row`). Was 5 + 4. "Volatility (ann.)" is "Volatility" with "Annualised"
  as its sub-line.
- **Wealth Simulator** from 1800px: the five input cards run in two columns
  (`#fcInputsCol`, 46rem, `columns: 2`), so the inputs end near the sticky
  chart and results (at 1920 inputs ended at 1711px against the results'
  814px; now 1050px against 793px). Labels: "Net worth" / "Liquid assets" with "mean" in
  the sub-line.
- **Dates never wrap:** every table cell that holds only `Fmt.date(…)`
  carries `pfm-date` (`td.pfm-date { white-space: nowrap }`). Spending had
  50 of 50 date cells on two lines at 1920, the Tax report 16 of 38.
- **Time left on a phone:** `loanTimeLeftText(m, {compact: true})` → "27 y
  9 mo"; `loanCards()` passes it as `valueShort` and `loanKpiTileHtml`
  shows it below 576px (`d-sm-none`), the long form above. The long value was
  clipped by 51px in a 137px tile at 390.
- **Chart text at least 11px:** every SVG `font-size` of 9 or 10 is 11,
  `svgLabelPlace` estimates at 11, `Chart.defaults.font.size = 12`. The
  Net Worth retirement chart sets its SVG `height` to the height it draws
  (`chartHeightFor`); the fixed `height="260"` squashed a 1620x400 drawing
  at 1920, so its labels showed at 7.2px.
- **One minus:** `Fmt.money` returns the true minus before the currency
  (`pfmTrueMinus`, pure: also turns nl-NL's "€ -5" into "−€ 5");
  `fmtEurShortSigned(v, {m, k, kFrom})` (pure) is the compact form behind
  `_fmtEurShort`, `_fmtEurCompact`, `fmtEurTick` and the Wealth Simulator's
  label formatter ("−€1.0M", was "€-1.0M"). Budget's capped variance is
  "> 999%" / "< −999%" (no-break space after the comparison).
- **Balance sheet sign:** `renderBalanceSheetRows` shows the Liabilities
  group and its lines negative, like "Total liabilities" and the KPI tile.
- **Net Worth › Manage cash flow:** the seven figures are
  `.kpi-card.pfm-kpi-compact` tiles (were shadowed plain cards).
- **List First:** Goals' add form is behind an "Add goal" outline toggle in
  the page header (`#goalAddWrap`; opened when there is no goal); Loans'
  rate-history form is behind "Add period" in its card header
  (`#lmPeriodWrap`; Edit opens it with `nwOpenDisclosure`).
- **Budget "Active"** is a chip (`#bgActiveChip`); "Make active" shows only
  for a budget that is not active.
- **Assets Value column** shows the EUR value it sorts by
  (`assetValueCellHtml(row)`, pure), the own-currency value muted under it.
- **Copy:** Tax KPI labels lose their year and "(EUR)" (the year is the
  sub-line); "Payments vs bank · last 12 months".
- **CSS fix:** two section headers at the end of `styles.css` had lost their
  `/*` opener, so the text joined the next selector and the browser dropped
  `#nwBalanceSheetBody tr.nw-stale-line:focus` and `.pfm-toast-action`. A
  test now fails on header text outside a comment.

## Speed, palette tabs and the Undo toast (UX round 7, 2026-11-29)

- **Shared GET requests** (`createGetShare`, `getShareKey`, pfm_core.js before
  the API client): `window.fetch` is wrapped once so that identical `/api/`
  GETs (same URL and `X-API-Key`) share one request while it is in flight and
  for 5 s after a good answer (`GET_SHARE_TTL_MS`); each caller gets
  `response.clone()`. Not shared: any non-GET (it also clears the share: the
  data changed), a request with a body, an `AbortSignal`, `keepalive` or
  `cache: 'no-store'`, and status polls (a path ending in `status` or
  `status/…`: price update, extraction, bulk refresh, backfill). An error
  answer or a failed request is dropped at once. `apiClient.clearGetCache()`
  drops the answered entries (requests still in flight stay shared); it runs
  at the start of every page load (`loadPageData`) and of
  `loadDashboardPage` (its Refresh), and `clearApiKey` drops everything. The
  Dashboard went from 47 requests to 28 on a cold load (`/portfolios/` was
  fetched 8 times, `/networth/` 3, `/analytics/data-freshness` 2).
- **Dashboard blocks load when shown** (`pfmLoadWhenShown`,
  `dashLoadWhenShown(blockId, ...loaders)`, `dashCancelDeferred`, after
  `initDashLayout`): every block loader except the strip (alerts, Action
  Items, next euro, This week) and the Return tile starts at the top of
  `loadDashboardPage`, before the holdings are awaited (they used to wait for
  the holdings and then for the top positions: a 6 s and a 10 s waterfall).
  A block that is folded (`dash-block-folded`) or off (`dash-block-off`)
  waits for its class to change (MutationObserver); a shown block loads when
  it comes within 400px of the viewport (IntersectionObserver); a block whose
  cards are all hidden (its loader decides whether it shows, e.g. Budget,
  Goals, Loans) loads at once. A new load cancels the waiting ones. The
  Forecast preview, donut, top positions and Recent activity still use the
  holdings.
- **Budget**: the four Overview tiles start as skeleton bars (`.pfm-skel`,
  `_bgKpiSkeleton`, also on a budget switch) instead of "—"; one named line
  "Loading the budget…" (`#bgStatus`) replaces the two bare "Loading…". The
  Overview renders as soon as the variance arrives; the Edit tab's lists
  (lines, categories, brokers, liabilities, loans) follow. A failed variance
  puts "—" in the tiles and the error in the variance area.
- **Palette tabs** (`pfmTabItems`, `_cmdkTabs`): each page's `.nav-tabs`
  buttons with a `data-bs-target` become items titled "Page › Tab"
  ("Analytics › Stress Test", "Net Worth › Manage", "Budget › Forecast"),
  read from the DOM each time the palette opens; a strip marked
  `data-cmdk-skip` (the rebalance plan's result tabs) and a tab hidden with
  `d-none`/`hidden` are left out. Choosing one runs `showPage(page, {tab})`
  then `pfmShowTab` (the same as a `?page=&tab=` link). Tabs, like assets,
  only show on an empty query when recently used.
- **Typo tolerance** (`pfmTypoDistance`, in `pfmMatchScore`): from four
  letters, a query that matches nothing else may be one edit away (two from
  seven letters) from a word of the title or from the start of one; a swap of
  two neighbouring letters counts as one edit ("strss", "mangae", "budgte").
  It scores 30 (one edit) or 20 (two), below every prefix, word, initials and
  substring match. Queries with spaces are matched per word as before.
- **Undo toast placement and countdown**: action toasts have their own stack
  `#pfmActionToastStack` (`.pfm-action-toasts`), bottom right, bottom centre
  and full width (max 400px) under 576px, lifted by `--pfm-toast-lift` above
  a bar stuck to the bottom of the screen (`.fc-sticky-sum`, or anything
  with `data-pfm-sticky-bottom`; `pfmStickyBottomLift`). The queue tells the
  toast the time left (`toast.countdown({remaining, total, paused})` on
  start, pause and resume); the toast shows a 3px bar that empties
  (`transform: scaleX`, linear) and stops while hovered or focused. Under
  `prefers-reduced-motion` the bar is hidden and the seconds show as text
  (`pfmCountdownLabel`, "6 s", `aria-hidden`: not read out each second).
  `notify()` toasts stay top right.
- **Row-named buttons**: icon buttons on a row carry the row in their
  accessible name: watchlist "Remove <asset> from watchlist", Net Worth items
  ("Delete <item>", "Update balance of <item>"), loans, account valuations,
  fixed deposits, cash-flow entries, retirement incomes, loan rate periods
  ("Edit rate from <date>"), caps ("Edit cap on <key>"), spending rules and
  categories, budget lines and budgets, planned items, transactions ("Delete
  buy Example Corp of <date>"), balance-sheet edit buttons, Diagnostics
  findings and Action Items' Reopen / Snooze / Ask AI.
- **Startup retries keep focus**: `_pfmBootShowUnreachable` builds the "Can't
  reach the server" state and focuses its heading once; a later failure
  (automatic or "Retry now") only updates the error text and a polite
  `#pfmStartupLive` status ("Tried again (2 times): still no answer. Next try
  in 10 s.", `startupRetryAnnouncement`), so focus stays on the heading or the
  Retry button.
- **Server side** (live once merged): read-heavy endpoints run in one shared
  SQLite connection (`@reuses_connection` in `portf_server/dependencies.py`
  on `/portfolios/values`, `/holdings`, `/movers`, `/analytics/progress`,
  `/allocate/next-euro`, `/action-items/`; `build_balance_sheet` and
  `compute_data_freshness` wrap themselves), and the snapshot history check
  replays the transactions in one pass (`positions_by_day`). See
  `docs/claude-reference/database-and-migrations.md`, "Connections".

## Errors, incomplete figures and naming (UX round 7, 2026-11-29)

- **One card error** (`cardErrorHtml(thing, err, retry, opts)`, pfm_core.js
  after `errorDetailFromBody`): "Couldn't load <thing>: <reason>." plus a
  "Try again" link button (`.pfm-retry`, 24px, accessible name "Try again:
  load <thing>"). `retry` is a window function name (`'loadDashboardGoals'`),
  an id from `pfmRegisterRetry(id, fn)`, or a function (registered under its
  thing and source text, so a re-render overwrites it). One delegated click
  listener runs it; the button turns into "Trying again…". No `role="alert"`
  on a first load (a page with five failing cards would shout); the card
  re-rendered by a Try again click within 15 s gets `role="alert"`, and
  `opts.alert` forces it. `opts.tag: 'span'` for an inline spot (a KPI tile
  sub line), `opts.verb` for another verb ("Couldn't run the stress test").
  Tables use `cardErrorRowHtml(thing, err, retry, colspan)`.
- **`errText(err)`** turns anything a fetch throws into a plain reason with no
  JSON: FastAPI `{"detail": ...}` (also when an API method threw the raw body
  as its message), "no connection to the server" (`Failed to fetch`,
  `NetworkError`, `Load failed`), "the server took too long to answer"
  (AbortError, timeouts), "the server is not answering right now" (502/503/504
  or an HTML proxy page), "the server hit an internal error" (500), and for
  the API client's own "Failed to load X" fallback "the server returned an
  error" (with the status when the error carries one). The failed-delete toast
  uses it too.
- **Converted** (every load failure that used to show raw JSON, red text with
  no reason, "…not available: …", or nothing): Dashboard KPI tiles, Return
  tile, attention strip (price signals, action items, next euro), Progress
  and Risk rows, net worth card and its "what changed", portfolio value
  history, allocation, top positions, recent transactions, bank accounts,
  spending, budget, goals, loans (the last three used to hide themselves),
  cash-flow outlook, upcoming, month close, subscriptions, movers, wealth
  projection; Analytics: performance, attribution, portfolio value over time,
  dividends, gain/loss, tax estimate and year KPIs, tax report, tax
  optimizer, stress scenarios and shock, historical stress test,
  diversification, progress, risk, correlations, fees, portfolio comparison;
  Net Worth: items, balance sheet, loans, valuations, cash flow, history;
  Spending: transactions, category modal, bank transactions table, trend,
  breakdown, recurring, compare, unusual charges, tiers, uncategorised queue,
  year view; Budget: budgets list (`_bgStatusError`), figures, suggestions,
  the per-budget totals on the scenarios table, cash-flow forecast, month
  close; Loans page; Action Items page; Goals, Decisions, Brokers (values and
  bank balances fail on their own), Assets, Holdings, Transactions; Research
  scorecard and caps; Wealth Simulator goals, scenarios and holdings value;
  Diagnostics freshness, log, reconciliation, duplicates, suspicious
  patterns; chat threads and thread messages. Form save errors (a status line
  after the user pressed Save) are unchanged.
- **Incomplete figures** (`composeFigure(parts)` → `{value, complete,
  missing[]}`, `incompleteChipHtml(missing, what)`): a figure built from
  several sources is shown only when every part loaded. The Dashboard fetches
  holdings, recent transactions, portfolio values and net worth with
  per-source results (`settle`); Total value = holdings + brokerage cash +
  bank balances, Cash = brokerage cash + bank balances, Invested = holdings.
  A tile with a missing part shows a dash, a muted value colour
  (`.pfm-kpi-incomplete`, never a tone) and an amber "incomplete" chip whose
  tooltip names what did not load. The allocation donut leaves partial cash
  out and says so; the Wealth projection preview shows the card error instead
  of a chart from zero stocks. A strip group whose data failed stays in the
  strip with a "didn't load" chip (`dashAttnFailedPart`), since a vanished
  group reads as "nothing needs attention"; a price-signal group with one
  source missing gets an "incomplete" chip. The Upcoming card never says
  "Nothing dated" while one of its sources failed.
- **Total value to net worth bridge** (`#dashBridge` under the KPI row,
  `dashNetWorthBridge` + `dashNetWorthBridgeText`, pfm_pages.js): "Positions
  €A + cash €B = total value €C; + property and other assets €D − loans €E =
  net worth €F", from the figures already loaded (`GET /networth` components
  add up to its `net_worth_eur`). Deposits are named when there are any. The
  dashboard's cash (portfolio values) and the balance sheet's counted ledger
  cash can differ; the difference is its own term ("+ cash counted only in
  net worth" / "− cash net worth leaves out"), so the line always adds up.
  Hidden while any part is incomplete.
- **Naming**: "Invested" is cost only. The history card's figure is
  "Positions value on <date>" (it is the snapshot market value); Diagnostics'
  reconciliation column is "Positions value"; the Brokers footer's last row
  is "Total value" (it is holdings + cash, not net worth). The Analytics
  performance card says "positions value now" with its own help
  (`METRIC_HELP.positionsValue`), and `METRIC_HELP.netWorth` now defines net
  worth. The first Analytics tab is "Performance" and the page description
  says "portfolio value over time". The Next euro strip says "buffer after tax
  reserve N months" and the Emergency fund tile "of average spending, before
  the tax reserve": the buffer subtracts the tax reserve and uses the
  retirement plan's spending incl. Social Security, so it reads fewer months;
  both help texts say so.
- **Startup**: setups that call the API at once (`setupChatPage`,
  `setupImportExportPage`, `setupWatchlistPage`, `setupResearchPage` with
  Portfolio Health) run through `pfmWhenReady(fn)`; `pfmMarkReady()` runs the
  queue at the top of `authManager.showDashboard()`. While the server is down
  only the key check (and its retries) is sent. The chat no longer creates a
  thread when listing threads failed: the panel shows the card error with Try
  again (`initChat`), and a thread whose messages fail says so.
- **Wealth Simulator inputs**: `FORECAST_INPUT_RULES` (the number fields'
  min/max: cash return 0–15, stocks −5–40, volatility 0–100, bonds −2–15,
  mortgage rate 0–10; amounts ≥ 0 and ≤ €1,000,000,000) and
  `forecastInputIssues(values, {required})` (pure, tested).
  `validateForecastInputs()` runs first in `runForecast`: each bad input gets
  `is-invalid`, `aria-invalid` and a message (`#<id>Error`,
  `.fc-input-error`) linked by `aria-describedby`; nothing is computed or
  saved and `#fcInvalidNote` says the chart shows the last valid inputs. When
  the holdings value did not load, the stocks amount stays empty (never 0)
  and is required. `#fcLiveAnnounce` (polite, atomic) reads the headline
  after each recompute (`forecastAnnounceText`; not on the automatic first
  draw) or why nothing was recomputed.

## Polish: signs, dates, errors and failure states (UX round 8, 2026-11-29)

- **Signed numbers** (pfm_core.js, on `Fmt`): `Fmt.signed(v, digits, {plus,
  suffix, min})` and `Fmt.pct(v, digits = 1, opts)` write the true minus
  "−", "+" only with `plus`, no sign on a value that rounds to zero, "—" for
  null. `fmtSignedPct`, `anFmtPct`, `_perfPct`, the benchmark "pts" lines,
  the Risk tiles (drawdowns, Sharpe/Sortino/Calmar/beta, alpha), attribution
  shares, stress test drop and loss %, decision price moves, rebalance drift,
  calibration "pp", fundamentals ratios, portfolio comparison and the budget
  variance % all go through it. Left for the Dashboard round:
  `loadDashboardReturn` (pfm_analytics.js), the local `fmtPct` in the
  Dashboard KPI loader (pfm_pages.js), `loadDashboardAlerts`' P&L % and
  `loadDashboardMovers` (pfm_core.js / pfm_dashboard.js).
- **Months and dates**: `Fmt.month(v, {short, long})` → "Oct 2026", "Oct ’26",
  "October 2026"; `monthKeyLabel(key, short)` wraps it (prose, selects, chart
  labels; it used to give "Oct 26"). `serverTextHtml` months, Month close
  options and toasts, budget override labels, loan payment months and the
  SVG chart axes use it; the charts' long tooltip dates are `Fmt.date`, the
  log timestamps too. No `toLocaleDateString` is left outside `Fmt.month`.
- **Cents**: whole euros for tiles and summaries ("What drove the return"
  header and rows, dividend and fee tiles, a goal's monthly need); cents in
  transaction, Spending and Tax rows (DESIGN.md, The Cents Rule).
- **Errors**: `pfmHttpError(response, message)` keeps the HTTP status on the
  API client's errors (every `if (!response.ok) throw …`), and
  `pfmStatusReason(status)` words it once: 500 "the server hit an internal
  error", 502/503/504 "the server is not answering right now", 404 "… (not
  found)". `errText` and `startupErrorText` use it, so the bank-accounts card
  and the others say the same thing, and the startup screen says "No
  connection to the server." without "(Failed to fetch)".
- **Focus after Try again**: the delegated click handler remembers the card
  (`pfmRetryScope`: `.card`, `.pfm-kpi-row`, `.dash-block`, a modal, or
  `[data-pfm-retry-scope]`) and, once the button is gone and focus fell to
  `<body>`, focuses `pfmRetryFocusTarget(scope)`: the card's new Try again,
  else its heading (`tabindex="-1"`), else its first control
  (`pfmRefocusAfterRetry`, polls for 15 s because not every loader returns
  its render promise).
- **Net Worth**: a failed balance sheet keeps the four KPI tiles with dashes
  plus one card error (`nwKpiErrorHtml`), clears the footer, as-of and stale
  note; `_loadBalanceSheet` returns true/false and records `_nwSheet`.
  `loadRetirementCard({sheet})` waits for that load and shows the card error
  ("It starts from the balance sheet, which did not load.") instead of a
  verdict; a failed readiness call is a card error too. A failed history
  puts a card error under "What changed"; a failed change window is a card
  error in its tile.
- **Spending**: a failed summary load puts dashes in the three tiles (no
  tone; the Income tile has no static `data-tone` any more, `spIncomeTone`
  sets it), the reason under Spent, a card error in "Where it went", still
  loads To classify (its own call and error), and disables Previous / Next /
  Select all uncategorized (`_spDisableTableActions`); a failed table load
  does the same. The table starts with "Loading transactions…", not the
  empty state.
- **Budget**: see budgeting.md, "Failure states and tags (UX round 8)".
- **Goals**: the header chips count the verdict each card shows
  (`goalsVerdictSummary(summary, goals, verdictOf)`; a retirement goal counts
  its readiness verdict from `retirementGoalVerdict`, "short" amber, "at
  risk" red, and a retirement card with no verdict yet is not counted).
- **Loans**: deleting a loan asks first (`confirmDeleteLoan`,
  `loanDeleteMessage(loan, periods)` names the rate periods, schedule and
  bank comparison; the count comes from the loan overview, best effort). Its
  rate periods and other single rows keep the 8 s Undo.
- **Chat**: `chatDisplayText` strips the Help page note from the user's
  bubble and the exports (see llm.md).
- **Correlation heatmap** names keep their stored case (`corrShortName` no
  longer title-cases "ASML" into "Asml").
- **Incomplete chip** tooltip: "… Use Refresh at the top of the page to load
  it again." (`incompleteChipHtml(missing, what, {hint})`).
- Busy buttons and placeholders use "…" ("Saving…", "Select broker…").
- Tests: `web_client/js/tests/ux8_polish.test.mjs`.

## Dashboard: five answers, one call, nothing jumps (UX round 8, 2026-11-29)

- **Five answers.** The default first screen answers: how much do I have
  (the KPI row and the bridge, above the blocks), what needs me (`attention`
  strip, then `thisweek` directly under it), what changed (`networth`), what
  is coming (`cashflow`, titled "Coming up") and how am I tracking
  (`progress`). Default order: attention, thisweek, networth, cashflow,
  progress, risk, goals, investments, movers, cash, budget, loans,
  subscriptions, activity, monthclose: the page ends on Month close, not on
  the transactions table. Fold (`dashFoldKeep`): 6 visible blocks on desktop
  (Risk included, UX round 10), 4 on phones (`DASH_PHONE_QUERY`, max-width 575.98px), 8 on the wide grid;
  a saved order and hidden list are kept as they are.
- **Coming up** merges the Cash-flow outlook and Upcoming, which listed the
  same bills: the outlook's three figures (`loadDashboardCashflow`, no bills
  column any more), then "Dated, next 30 days" (`loadDashboardUpcoming`,
  `#dashUpcomingArea`). One forecast call feeds both (`_dashForecast`; a
  failed one is asked again, not reused). Its Try again is
  `loadDashboardComingUp`. The block keeps the id `cashflow`; `upcoming` is
  retired: `DASH_RETIRED_BLOCKS = {upcoming: 'cashflow'}` and
  `dashLayoutResolve(defaults, saved, retired)` read a retired id as its
  successor (the merged block takes the earlier of the two places and is
  hidden only when every one of its ids the saved layout knows was hidden).
  Never rename a block id; retire it this way.
- **One call for the first screen** (`apiClient.getDashboardSummary()`,
  `GET /api/v1/dashboard/summary`, see networth-portfolios.md "Dashboard
  summary"): `renderDashKpis(s)` fills the tiles from `kpis` (figures as
  `{value, complete, missing}`; an incomplete one shows the dash and the
  "incomplete" chip), the bridge from `bridge`, and the strip loaders and the
  freshness chip take their part (`loadDashboardAlerts({price_targets})`,
  `loadDashboardActionItems({action_items, networth, cashflow})`,
  `loadDashboardNextEuro(part)`, `loadDataFreshness(part)`;
  `dashSummaryPart`, `dashPartData`, `dashPartPromise`: a failed part throws
  its reason, so the loader shows its usual "didn't load"). Called without
  an argument (Try again) each loader fetches its own endpoints. When the
  whole call fails the first tile shows the card error (`pfmReloadDashboard`)
  and every strip group "didn't load". The other blocks start **after** the
  summary (`whenShown` calls follow `await summaryP`): run alongside it they
  slowed it from about 1.2 s to 4 s. Investments (`loadDashboardInvestments`:
  holdings for top positions, donut, wealth preview; cash from the summary)
  and Recent activity (`loadDashboardRecentActivity`) are now block loaders
  that load when shown; `getHoldings(id, {strict: true})` and
  `getTransactions(n, id, {strict: true})` throw instead of answering an
  empty list.
- **Lead figure** (owner decision): Customize has "Lead figure" (`#dashLeadSelect`:
  Total value, the default; Net worth; Positions value), saved with the
  layout as `lead` (`dashLayoutPayload` leaves out the default; the server
  validates it). `dashLeadResolve`, `dashLeadFigure(lead, summary)` (pure),
  `DASH_LEADS` (label and definition). Another lead keeps "Total value €X"
  as the tile's sub line.
- **The attention rule** (owner decision): a group is in the strip only when
  it needs an action soon, with money, a deadline or a risk. Price signals:
  targets crossed and watchlist buy zones (stale prices left the strip: the
  header chip says how old prices are). Action items: high entries listed,
  medium as a count chip ("39 medium"), low not in the strip
  (`dashAttnActionModel`); only low ones means no group. Next euro: only with
  money to place, a buffer to rebuild or idle cash (`dashNextEuroNeedsAction`).
  Routine housekeeping is on Action Items and This week.
- **UX round 10 (board): strip, This week, fold.**
  - Price signals are one neutral count chip ("12 price signals",
    `dashPriceSignalsText`); the detail keeps the Buy / Sell / Watch lists.
    The data has no crossing date, so a "crossed recently" window could not
    be told apart from "crossed months ago": one count, not a list.
  - Action items (`dashAttnActionModel`): high entries listed except the
    housekeeping categories `DASH_ATTN_HOUSEKEEPING` (`data_quality`,
    `import`, `errors`, `exposure`), which stay on Action Items even when
    high; medium a count; the `watchlist` category (price targets) is left
    out because the price chip counts it. The detail names the low,
    housekeeping and price-target counts.
  - This week (`thisWeekModel(entries, {excludeIds, stripCount, today})`,
    `actionItemDueDays`, `dueDaysText`, `DASH_WEEK_DAYS` = 7): only open
    entries dated within 7 days (`context.days_left`, `due`/`due_date`, a
    decision review counts as today; a group takes its soonest child),
    soonest first, never an id the strip lists. "N more open items" =
    open items (merged list, a group counting its items) minus the strip's
    high count minus the rows, so the three add up to the Action Items open
    count. Nothing dated: "Nothing due this week. N more open items …"; the
    card hides only when nothing is open.
  - Fold: `DASH_FOLD_KEEP` 6 on desktop so Risk is above the fold; phones
    keep 4 sections under the tiles (Risk's four tiles would push Coming up
    and Progress off the first screens). On a phone, outside Customize and
    while `attention` is the first visible block (`dashStripInKpis`), the
    strip moves into the KPI row under the lead tile (`_dashPlaceStrip`,
    `#dashAttnPhoneSlot`, the lead tile full width); its empty block is
    neither counted nor folded (`dashFoldedIds(layout, keep, skip)`). A saved
    layout keeps its order; the default order (HTML) is unchanged.
  - Tests: `web_client/js/tests/r10_board.test.mjs`.
- **Nothing jumps.** The KPI sub lines reserve one line each (two on
  phones); the bridge and the strip start as a one-line skeleton
  (`#dashAttnState`, `dashAttnState`: loading, groups, "Nothing needs your
  attention." or "Nothing new since you dismissed it."; the strip no longer
  hides itself). The KPI row, bridge, strip and This week also reserve the
  height they settled at last time, per viewer and width band
  (`dashReserveStart` / `dashReserveEnd`, `dashReserveKey`, localStorage:
  a convenience only). This week is shown while loading.
- **Failures.** This week shows the card error instead of hiding. Every
  block shows a card error. Two or more failed sections show
  `#dashFailLine` above the blocks: "N sections didn't load · Retry all"
  (`dashWatchFailures`, `dashFailurePlan`: one retry per failed section, the
  KPI row's page reload alone; `pfmRunRetry(id)`). A strip group that did not
  load carries `data-dash-failed` with its retry.
- **Smaller.** Bank accounts: up to three are rows (`dashBankRowsHtml`), more
  a donut. Recent transactions are `.pfm-cardtable` rows on a phone. Header
  links, "details", "Open" and the strip's dismiss are at least 24px. The
  command palette's asset prefetch waits for startup
  (`cmdkPrefetchWhenReady`, `pfmWhenReady`) and then 5 s.
- **Measured** (Playwright, cold, worktree backend on a DB copy): see the
  commit message for before/after time to first figure, settled time and
  layout shift.

## Forms: number fields, validation and saves (round 9, 2026-11-29)

- **Number fields are text.** Every money, quantity, price and percent field
  (index.html and rendered rows: import previews, chat transaction cards,
  budget overrides, deposits, Net Worth amounts, fund weights, rebalance
  targets) is `<input type="text" inputmode="decimal" autocomplete="off"
  data-pfm-num="money|qty|price|pct|num">`. `type="number"` dropped the comma
  in an English browser: "12,50" was stored as 1250. Only whole-number counts
  keep `type="number"` (months, ages, decimals, rows per page, max trades,
  max lines, rule priority); a JS test lists them. Bounds sit in
  `data-min`, `data-gt` (more than), `data-max` (default `PFM_MAX_MAGNITUDE`,
  1e12), `data-integer="1"`; `step`/`min`/`max` are gone.
- **One parser**, `pfmParseNumber(text, opts)` (pfm_core.js, pure) →
  `{value, error}` with error `''`, `'empty'`, `'invalid'` or `'ambiguous'`.
  It reads "1,5", "12,50", "1.234,56", "1,234.56", "12.5", "-3", "−3",
  spaces, "€", "EUR", a trailing "%". Both marks: the later one is the
  decimal and the other must group by three. One mark repeated: thousands.
  One mark once: a decimal, except exactly three digits after it with 1 to 3
  non-zero digits in front ("1.234", "1,234"): those follow the number-format
  setting (`PREFS.numberLocale`, else the browser's), its decimal mark as a
  decimal and its group mark as thousands; a mark the setting does not use
  (a "." in fr-FR) is `'ambiguous'` and the field says so instead of guessing.
  `parseEuroAmount` (Wealth Simulator balances) is the same parser with
  `threeDigits: 'group'` (always thousands). Unreadable text is never a number.
- **Reading a field:** `pfmUpgradeNumInput(el)` (on DOMContentLoaded, on
  `show.bs.modal` and on the first `focusin`, so rendered rows are covered)
  gives the input an own `value` accessor: reading returns the canonical
  "1234.5" ('' when empty, 'NaN' when unreadable), so existing
  `parseFloat(el.value)` call sites stay right; setting it from code shows the
  number in the setting's format. `pfmNumText(el)` is the text as shown. On
  blur the field is checked (`pfmNumberIssue(raw, rules)`) and, when fine,
  reformatted (`pfmFormatNumberText`: grouping, money with two decimals).
- **Inline errors:** `pfmSetFieldError(el, msg)` puts the message under the
  field (`.pfm-field-error`, `.is-invalid`, `aria-invalid`, linked with
  `aria-describedby`); typing in the field clears it. A capture-phase `submit`
  listener runs `pfmCheckFields(form)` before any form's own handler: a bad
  number or date (`data-pfm-date`, 1970-01-01 to today + 1 year,
  `pfmDateIssue`) stops the save and focuses the field. Fields with
  `data-pfm-own-errors="1"` (the Wealth Simulator rates) keep their own
  messages. A failed save goes through `pfmShowSaveError(form, err, map,
  what)`: the server's 422 messages land under their fields
  (`pfmHttpError` keeps a 422 detail list as `err.fields`, from
  `pfmFieldErrorsFromDetail`), the rest in the form's `.pfm-form-error` line
  ("Couldn't save the transaction: <reason>.") or a toast, never raw JSON.
- **Add transaction / Add cash movement / Add booking:** the asset and broker
  lists are filled on every open (an asset added since shows), the date
  defaults to today's local date (`pfmLocalDate`, never `toISOString`), the
  asset's currency is sent with the trade (and shown next to the price), and
  a broker is required (`create_transaction` needs `portfolio_id`; there is no
  "None" any more). Pure rules: `transactionFormIssues(values, {edit})` and
  `manualTransactionTotal(type, qty, price, fees)`. Quantity must be more than
  0, price, fees and tax 0 or more; a split asks for its ratio. Dividend and
  interest rows may have quantity 0 and a negative price (imports store a
  reversal or a withholding that way), the same as the server. Edit
  transaction uses the same rules. The server checks the same bounds
  (`portf_server/schemas/bounds.py`).
- **After a save:** one success toast ("Added buy of EXMPL.", "Saved the
  transaction.", "Added deposit of €50.") and `pfmSaved(message, row)`
  tints the new or edited row for 2.4 s (`.pfm-row-saved`; transaction rows
  carry `data-tx-id`, cash rows `data-booking-id`, asset rows `data-asset-id`)
  and focuses its first action. A new asset that the Assets filter hides is
  announced as "It appears on Assets once it has a transaction."
- **Focus never drops to `<body>`:** modals focus their first visible field
  on `shown.bs.modal` (a dialog that focused something itself keeps it) and
  return focus to their opener, or the main content, on `hidden.bs.modal`. A
  `MutationObserver` safety net moves focus back when a save re-renders or
  hides the focused element: to the same id, else the closest part of the page
  still there; a save button disabled while it works gets the focus back
  when it is enabled. Customize › Done focuses Customize.
- **Unsaved changes:** a form with `data-pfm-guard` is dirty after typing
  until it is sent or reset (`pfmMarkClean`). Closing the tab asks
  (`beforeunload`), changing page asks (`pfmConfirmLeave`, a danger
  `confirmDialog`, from `showPage`), and dismissing a modal (×, Cancel,
  Escape, a click outside) shows a "Discard what you typed?" bar above the
  footer instead of a second dialog. A modal form with `data-pfm-reset` starts
  empty the next time after a dismissal.
- **Enter submits:** Budget "Add a budget line" and "Create a budget" are real
  `<form>`s with submit buttons.
- **Labels** are sentence case ("Transaction type", "Price per unit", "Add
  transaction", "Add cash movement", "Asset type", "Save changes", "Stock
  split").
- **Performance card:** when the server cannot solve the money-weighted IRR
  (`money_weighted_irr_reason`), "More ways to measure this" shows "Money-
  weighted (IRR): — . Not available: <reason>."

## Write flows: delete race, Undo import, error words (round 9, 2026-11-29)

- **Rows pending deletion stay out of every re-render.** Each
  `deferredDeleteRow` caller passes `kind` and `key` (the row id; the
  watchlist uses the symbol, valuations the portfolio id). The queue
  (`createDeferredDeleteQueue`) holds `kind:key` while the row waits for
  Undo, while its DELETE is in flight and until the reload after it ran
  (`isPending`). `isPendingDelete(kind, id)` / `withoutPendingDeletes(kind,
  rows, idOf)` (pfm_core.js) are what the renderers of all 16 kinds use:
  `transaction`, `booking` (`_renderFilteredTx`), `goal`, `decision`, `cap`,
  `spending`, `spending-rule`, `budget-line`, `planned-item`,
  `retirement-income`, `valuation`, `networth-item`, `cashflow`, `deposit`,
  `watchlist`, `rate-period`. Before, changing the type filter within 8 s
  brought a deleted transaction back, and deleting it again sent a second
  DELETE whose 404 showed "Could not delete … It is back in the list".
  **A 404 on the DELETE now counts as deleted.** When the list was
  re-rendered meanwhile (the hidden row is gone from the page), Undo or a
  failed DELETE re-renders it with `opts.rerender` (default `onCommitted`).
- **Undo labels name the row**: `undoLabel(thing, details)` →
  `buy EXCO (05/01/2026, €1,000)`, so two pending deletes never read the
  same ("Deleted net worth item" and "Deleted EXCO transaction" are gone).
- **Inline edits saved on blur** (Spending category cell, budget line amount)
  show an Undo toast (`pfmUndoChangeToast({message, what, restore, after})`,
  pencil icon, same 8 s countdown and pause as the delete toast); Undo writes
  the previous value back.
- **Undo import**: the import result dialog's "Undo import" button (see
  imports-exports.md). `showResultDialog` actions accept `danger` (outline
  danger, left) and `afterHidden` (run once the dialog has closed, needed
  when the action opens `confirmDialog`, which reuses the same element).
- **Import preview on a phone**: the broker preview table is a
  `.pfm-cardtable.pfm-import-preview` (tick box left, asset/date/type middle,
  quantity/price/fees right); dates are `.pfm-date`. "N cash bookings
  included" replaces "auto-saved" (nothing is saved before Save). Saving with
  nothing ticked says `importNothingSelectedText`: "Nothing new to import:
  all N rows are already in pfm." when every row was a duplicate.
- **Error words outside forms**: every `notify(… + err.message)` outside an
  add/edit form save handler goes through `errText(err)` (or
  `errSentence(err)` for a toast or chat bubble of its own). `errText` maps a
  server-side connection failure (`HTTPConnectionPool … Max retries
  exceeded … [Errno 111]`, `Cannot connect to Ollama …`, `Connection
  error.`) on an AI call, and any AI 502, to "the AI service isn't reachable
  right now. Nothing was changed" / "the AI service could not answer right
  now. Nothing was changed". It stays an error toast or red status line,
  never an empty result. Chat send, text extraction and both "Suggest
  categories (AI)" buttons use it.

## Type scale, dark surfaces, grouped tabs and wide pages (UX round 9, 2026-11-29)

- **Type scale.** Seven roles as custom properties at the end of
  `styles.css`: `--pfm-fs-display` (lead figure), `--pfm-fs-figure` (KPI
  values, `.fs-3`/`.fs-4`), `--pfm-fs-title` (1.25rem: page titles `h1.h4`,
  modal titles, metric and stat values), `--pfm-fs-body` (1rem),
  `--pfm-fs-small` (0.875rem, `.small` made absolute: inside small text it
  inherits instead of compounding), `--pfm-fs-caption` (0.75rem) and
  `--pfm-fs-micro` (0.6875rem = 11px, axes and keys, the floor). Every font
  size in `styles.css` and in the shell's inline styles uses one; Bootstrap's
  `.display-6`, `.fs-3`, `.fs-4`, `.h4` are mapped onto them (`.h5`/`.fs-5`
  and `.h6`/`.fs-6` already equal title and body and are not restated, so a
  component class on the same element, such as `.dash-section-label`, still
  wins). Classes `.pfm-fs-caption` / `.pfm-fs-small` / `.pfm-fs-micro` exist
  for markup. Distinct computed sizes (live data, 1440 / 390): Dashboard 15 /
  10 → 7 / 6, Analytics 11 / 8 → 7 / 7, Net Worth 12 / 9 → 7 / 7; nothing
  under 11px. `ux9_ui.test.mjs` fails on a new literal size in `styles.css`.
  Table in DESIGN.md, Typography.
- **Dark page surface.** `--pfm-page-bg: #1a1d20` under `[data-bs-theme=dark]`
  for `body` only; cards, tables, inputs and every `--bs-body-bg` surface keep
  `#212529`, so card edges show against the page as in light mode. A
  rendered-text contrast audit (every visible text node, effective
  background with alpha blended) found no pair under 4.5:1 (3:1 for large)
  on Dashboard, Net Worth, Goals, Action Items and Analytics › Risk in dark,
  and Analytics / Action Items in light.
- **Analytics tabs in groups.** Group row + pills; every pane id and
  `&tab=` link unchanged. See analytics.md, "Tabs in groups". The two stress
  tests share Analytics › Risk › Stress tests.
- **Action Items bulk follow-up.** Selection, sticky toolbar, one bulk call
  and one Undo. See action-items.md, "Bulk follow-up".
- **Wide pages (≥1800px; 1440 and phones unchanged).** Net Worth › Manage
  flows its cards into 40rem CSS columns (two at 1920, three at 2560, a card
  never split; its tables' right-aligned figures do not wrap); Goals is a
  grid of columns at least 28rem; Action Items a grid of columns at least
  40rem. Measured at 2560: Goals cards ~1140px → ~560px wide, Action Items
  ~1130px → ~750px, Net Worth › Manage one 640px stack → three columns.

## Rules summary (from CLAUDE.md)

Vanilla JS + Bootstrap 5.3, no build step. `index.html` loads these files **in this
order**, sharing one global scope: `help_text.js` → `pfm_core.js` (prefs, `Fmt`,
`esc`, API/modal managers, shared chart helpers, `notify`/`confirmDialog`) →
`pfm_pages.js` (page manager: dashboard, transactions, assets, help) →
`pfm_analytics.js` (charts, net worth) → the files split from the former single
`pfm_features.js`: `pfm_features.js` → `pfm_nav.js` → `pfm_chat.js` → `pfm_portfolios.js` → `pfm_invest.js` → `pfm_init.js` → `pfm_spending.js` → `pfm_budget.js` → `pfm_utilities.js` → `pfm_dashboard.js` → `pfm_palette.js`
(what each holds: the top of this page).
Full reference (dashboard layout, chart helpers, page-by-page wiring):
`docs/features/web-client.md`.

- Escape dynamic text before `innerHTML` (`esc(err.message)`) — imported data and
  backend errors are untrusted.
- A card that fails to load shows `cardErrorHtml(thing, err, retry)`
  ("Couldn't load <thing>: <reason>." + Try again; `errText(err)` for the
  reason, never raw JSON); it never hides itself or shows an empty state. A
  figure built from several sources goes through `composeFigure`: any missing
  part → a dash and the amber "incomplete" chip, never a smaller number.
  "Invested" means cost only. Code that calls the API at startup goes through
  `pfmWhenReady`.
- Messages via `notify(msg, level?)`; questions via
  `await confirmDialog({title, message, confirmLabel, danger})`. No native
  `alert()`/`confirm()` (the one `alert()` left, before the DB-restore reload, is
  deliberate).
- Deleting one row: `deferredDeleteRow(button, {label, kind, key, commit,
  onCommitted})` (row hidden at once, Undo toast, DELETE after 8 s, page
  change or tab close), never a confirmation. The label names the row
  (`undoLabel`); the list's renderer leaves out rows where
  `isPendingDelete(kind, id)`. Error text from a caught error goes through
  `errText(err)`, never `err.message`. `confirmDialog` stays for bulk and
  destructive-at-scale actions. Startup: only a 401/403 forgets the stored
  key; anything else keeps it and retries.
- Money, quantity, price and percent inputs are `type="text"
  inputmode="decimal" data-pfm-num="…"`, never `type="number"`, and are read
  through the one parser (`pfmParseNumber`; the upgraded `.value` is
  canonical). Field problems show inline (`pfmSetFieldError`), dates in forms
  carry `data-pfm-date`, add/edit forms carry `data-pfm-guard`, and a save
  ends with one toast plus `pfmSaved(message, row)`. See "Forms: number
  fields, validation and saves".
- Money via `Fmt.money(v, currency)` only — no `'€' + Fmt.num(…)` strings. Numbers
  `Fmt.num()`, dates `Fmt.date()`. A sentence the server wrote (Action Item
  title/detail, anomaly `detail`) goes through `serverTextHtml(text)`, never
  bare `esc()`: it escapes and reformats/blurs each "1,234.56 EUR" and formats ISO dates/months.
- ⚠️ Formatters built on `Fmt.amt(...)` emit a `<span>` — never interpolate them
  into an attribute; use `esc(fmtEurCents(v))` there.
- ⚠️ An element with Bootstrap `d-flex`/`d-block` can't be hidden with
  `style.display = 'none'` (`!important`) — swap classes instead.
- Colours: `--viz-*` CSS tokens; asset types map to a fixed colour, never by rank.
  SVG axes use `SVG_GRID`/`SVG_AXIS`/`SVG_LABEL`, never hard-coded hex.
- New pages or non-obvious cards get entries in `METRIC_HELP`/`PAGE_HELP`
  (`help_text.js`); call `initTooltips()` after rendering tooltip-bearing markup.
- After any edit to `help_text.js` (page help, metric help, `HELP_GLOSSARY`) run
  `node scripts/export_app_help.mjs`: the chat's `get_app_help` reads the
  generated `portf_server/data/app_help.json`, and a JS test fails while it is stale.
- Pure helpers are `window.`-exported so the DOM-free JS tests
  (`web_client/js/tests/`) can import them.
- A new Dashboard block is a `.dash-block` wrapper with its own `data-block` id
  directly inside `#dashBlocks`; never rename an existing id (saved layouts
  reference it).
- Check new pages at 390px width for horizontal overflow. Wide tables get
  `.pfm-cardtable` with `pfm-m-*` cell classes rather than sideways scrolling.
- Legend swatches are `.pfm-swatch` spans (edge for 3:1 contrast), never a
  `&#9632;` glyph; a line swatch adds `.pfm-swatch-line`.
- Charts: a Chart.js canvas goes in a `.pfm-chart` wrapper (`--pfm-chart-min`
  for the phone height), an SVG chart takes its height from `chartHeightFor()`;
  never a fixed pixel height. Chart.js animation stays off.
- Dark mode: coloured text uses the text-emphasis tints (see "Large screens,
  contrast and targets"), never the brand colour on the dark surface.
- KPI tiles: `.kpi-card` plus `dataset.tone`; never a coloured card background.
  No coloured `border-left` accents on cards or list rows; a selected row is
  the primary subtle tint plus a word.
- Good / bad / caution: `--pfm-pos` / `--pfm-neg` / `--pfm-warn` (or their
  `--viz-good/-bad/-ok` aliases in chart code); never a raw hex or Bootstrap's
  saturated success/danger for text or marks.
- Blues: the primary family (`--bs-primary`, link colour, `--pfm-focus`) for
  action, focus and selection; `--viz-1` for data. Not the other way round.
- Chips vs badges: a status or meaning tag is `badge pfm-chip pfm-tag`
  (+ `pfm-chip-good` / `-bad` / `-warn` when the word is one), sentence case;
  build it with `pfmTag()` / `pfmTagClass()`. A count may be
  `badge rounded-pill pfm-chip`. No saturated `bg-*` / `text-bg-*` badge for
  a status; transaction types are `txTypeTag()`.
- An asset in a list or table shows its name first and the ticker or ISIN
  muted: `assetIdentityHtml(name, symbol, opts)`.
- Loading: a `spinner-border-sm` plus "Loading <thing>…" in muted text inside
  the waiting card (`.pfm-loading` for a plain line); a row that arrives late
  above other content reserves its height with skeleton tiles.
- Focus: the shared `:focus-visible` ring (`--pfm-focus`, 2px, 2px offset);
  don't add a per-component ring colour or a glow.
- Motion: anything that moves stops under `prefers-reduced-motion`; script
  scrolls use `pfmScrollBehavior()`.
- Icon-only buttons need a `title` (it becomes the `aria-label`); tap targets
  at least 24px (a checkbox or switch with its text: `label.pfm-check-line`
  around `.pfm-check-hit`). Repeated controls (one per row or group) carry
  the row's name in their accessible name.
- Wide screens (from 1800px): inputs take a width by content
  (`.pfm-w-amount`/`-date`/`-pct`/`-select`/`-search`), cards and tables size
  to their content (`.pfm-fit-card`) or sit side by side; nothing just
  stretches. A row of KPI tiles carries `.pfm-kpi-row`.
- Money signs: a negative amount is "−€…" (true minus, before the
  currency) — `Fmt.money` does it; compact figures use `fmtEurShortSigned`.
  Never write a hyphen as a sign. Percentages, points and ratios:
  `Fmt.pct()` / `Fmt.signed()`. Months: `Fmt.month()` ("Oct 2026", "Oct ’26"
  on an axis), never "Oct 26". Whole euros in tiles and summaries, cents
  only in transaction, Spending and Tax rows.
- A table cell holding only a date gets `class="pfm-date"` (no wrap).
- Every page has an address (`?page=<name>[&tab=<pane id>]`): navigate with
  `navigationManager.showPage(name)` so history and Back work; never strip
  `?page=` from the address. Page titles are the page's one `h1`; headings in
  page content start at `h2` (styled with `.h5` / `.h6`).
- Installed app (PWA): `manifest.json` shortcuts open `/?page=<name>`; a shared
  statement is a `POST /share-target` answered by `sw.js`, never the backend, and
  imported through the `import-file` endpoints (never a second import path).
  `SHARE_CACHE`/`SHARE_KEY` must be identical in `sw.js` and `pfm_nav.js`.
- A new sidebar page gets a row in `PFM_PAGES` (pfm_palette.js, command
  palette and `g` shortcuts; letters unique) and, if it has a `g` letter, a
  line in `PAGE_HELP.shortcuts`. New single-key shortcuts must not fire while
  typing or with a dialog open, and never take a browser/OS combination.
- Web files are baked into the image, not live-mounted — redeploy after every
  edit (see the restart table).
