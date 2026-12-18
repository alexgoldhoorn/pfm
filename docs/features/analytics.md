# Analytics, fund look-through and PDF reports

> Moved out of `CLAUDE.md` on 2026-09-25 so it isn't loaded into every session. CLAUDE.md keeps the must-know gotchas and links here; this file is the full reference. "See the X section" means the matching file in `docs/features/`, or CLAUDE.md.

### Analytics API (`portf_server/routers/analytics.py` + `services/analytics_service.py`)
- `GET /api/v1/analytics/performance?benchmark=VWCE.DE&period=all|ytd|1m|1y|3y|5y` — lifetime `invested_eur` (cost of open positions), `capital_invested_eur` (all purchases), `current_value_eur`, `realised_pnl_eur`, `unrealised_pnl_eur`, `income_eur` (dividends + interest), `total_gain_eur`, `total_return_pct`, `money_weighted_irr_pct`, `inception_date`; time-weighted `period_return_pct` (for `all`: since the first trade, = `twr_since_inception_pct`), `annualised_twr_pct`; `benchmark`, `benchmark_label`, `benchmark_total_return`, `benchmark_return_pct` (in EUR over the same window); since funded (2026-11-29, additive): `funded_since`, `funded_twr_pct`, `funded_twr_annualised_pct`, `funded_benchmark_return_pct` (null when the history doesn't reach inception); early period (2026-11-30, additive): `early_period` = `{start, end, twr_pct, top_holding, top_share_pct}` for the stretch from inception to `funded_since` when it is longer than `FUNDED_MIN_GAP_DAYS` (else null); `top_share_pct` is the holding's share of the buys before `end`, in EUR at trade-date FX. The Performance card's timing note names that stretch, its return and its largest holding instead of the generic "small early base" sentence; FX freshness (2026-11-29, additive): `fx_stale`, `fx_as_of`, `fx_stale_currencies`, `fx_note`, `fx_rates` (see prices-market.md, "Current FX"). `current_value_eur` uses one pinned rate per currency for the whole request. See "Performance metrics" below.
- `GET /api/v1/analytics/networth-history` | `POST /api/v1/analytics/snapshot` (adds `history_repair`: the date a self-healing repair started from, `"parts"` for a run that only fills the per-portfolio parts, or null) | `POST /api/v1/analytics/backfill-snapshots[?force=]` (background thread; `GET /api/v1/analytics/backfill-status` polls its progress). See "Snapshot history: self-healing" below.
- `period_return` is a **time-weighted return** (chains daily returns, removes contributions via cost-basis delta)
- `GET /api/v1/analytics/portfolio-comparison` — per-portfolio figures from the same `compute_performance` (it used to multiply an already-percent IRR by 100).
- `GET /api/v1/analytics/progress?benchmark=VWCE.DE` — `contributions` (`net_contributions_eur`, `growth_eur`, monthly `months`), `income_eur`, `calendar_years` (`year`, `return_pct`, `benchmark_return_pct`, `inflation_pct`, `real_return_pct`, `start`/`end`, `partial`), `monthly_returns` (`{YYYY: {MM: pct}}`), `real` (`irr_pct`, `inflation_annual_pct`, `real_irr_pct`, `inflation_to`, `source`), `latent_tax`, `savings`, `notes`. Plain `def`. See "Progress metrics" below.
- `GET /api/v1/analytics/dividends` — every amount in EUR at the payment date's rate; yield-on-cost over the EUR cost basis.
- `GET /api/v1/analytics/tax-estimate?year=` — IRPF savings base (realised gains + dividends + interest); `irpf_savings_tax()` progressive brackets (19/21/23/27/28%)
- `GET /api/v1/analytics/foreign-assets?year=` — assets held outside Spain per block and whether Modelo 720 / 721 is due; see "Assets abroad" below.
- `GET /api/v1/analytics/tax-optimizer?year=` — year-end view: realised gains + income so far, losses still harvestable (flagging recent buys that trip the 2-month rule) and the estimated tax saved. Informational only.
  Logic lives in `services/year_end_tax.py::compute_year_end_tax` (endpoint, chat `get_year_end_tax(year)`, MCP `year_end_tax(year)` and the Action Item all call it). Added keys, existing ones unchanged: per candidate `tax_saved_eur` (marginal saving of harvesting that position alone, `progress.savings_tax` with and without its loss, so the 25%-of-income rule for a net loss applies) and `can_harvest_until` (31 Dec); `carry_forward` `{total_eur, by_year}` (net result of each of the four previous tax years via `TaxCalculator`; walked oldest first, a gain consumes the oldest valid loss, a loss expires after four years); `base_after_carry_forward_eur` (carried losses offset a positive capital result first, against income only what is left of the 25% allowance); `deadline` `{date, days_left}`; `wash_blocked` (candidates in `wash_sale.analyse`'s `recent_buys` that are at a loss, with `last_buy`/`until`; empty with a note when the wash-sale analysis fails); `notes` ("carry-forward assumes the losses were declared"; income offsets used in earlier years and losses older than the window are not modelled). Action Item `tax:year-end:{year}` (`check_year_end_tax`, category `tax`, medium, `link_page: analytics`) from 1 Nov to 31 Dec when harvestable loss > €100, or realised gains > 0 with carried losses available; silent otherwise.
- `GET /api/v1/analytics/diversification` — sector/country/currency/type + Herfindahl HHI (slow, fetches yfinance), plus fund look-through: `by_region_equity`, `by_currency_exposure`, and a `coverage` block (`classified_pct`, `sector_classified_pct`, `unprofiled`, `stale_profiles`). See "Fund look-through" section below.
- `GET /api/v1/analytics/fund-overlap` — held funds grouped by one of three `kind`s (`portf_manager/services/exposure.py::find_fund_overlaps`, evaluated in this order; the response is sorted `consolidation_candidate`, then `similar`, then `informational`, each by combined value): shared index family (`"consolidation_candidate"` — two-plus held funds on the same `benchmark_key` family, worth merging), nesting (`"informational"` — a narrower fund's index sits inside a broader held fund's, e.g. a China Tech fund inside a World fund; a deliberate tilt, not a problem), and, only for the subset of held funds with **no** `benchmark_key` on either side, cosine similarity of their region+sector weight maps above `SIMILARITY_THRESHOLD` (`"similar"`) — the fallback for funds a benchmark can't identify. Each group carries `members`, `combined_pct`/`combined_value_eur`, `reason`, and `transferable` (both funds, so a Spanish `traspaso` avoids realising a gain). Plain `def`, same `compute_exposure()` call as `/diversification`.
- `GET /api/v1/analytics/risk?benchmark=VWCE.DE&window=all|1y` — `max_drawdown_pct`, `current_drawdown_pct`, `volatility_pct`, `sharpe_ratio`, `sortino_ratio`, `calmar_ratio`, `risk_free_rate_pct`/`risk_free_source`, `annualised_return_pct`, `period_return_pct`, `benchmark_return_pct`/`benchmark_annualised_return_pct` (same days, EUR), `benchmark_label`, `benchmark_total_return`, `beta`, `alpha_pct`, `beta_observations` (weeks), `start_date`/`end_date`, `history_days`, `periods_per_year`, `low_confidence`, `snapshots_used`. Plain `def` (threadpool). See "Risk metrics" below.
- `GET /api/v1/analytics/fees` — plain `def` (blocking `_fx()` calls); amounts converted to EUR at **current** FX via `_fx()`. Since v34 it also returns an `ongoing_charges` block from `services/ongoing_charges.py::compute_ongoing_charges(db, fx)`: the held funds (from `compute_exposure`'s `funds` + `coverage.unprofiled`) weighted by EUR value on `fund_profiles.ongoing_charges_pct` (the fund's TER, % of NAV a year, UCITS KIID). Keys: `weighted_avg_pct` (null when no fund has a TER), `annual_cost_eur`, `covered_value_eur`, `fund_value_eur`, `uncovered` (`[{asset_id, symbol, name, value_eur}]`: funds with no profile or no TER, never counted as free), `assumed_gross_return_pct` and `projection` for 10/20/30 years. Projection: `cost_eur = Σ v_i((1+r)^H − (1+r−t_i)^H)` and `riy_pct` = the reduction in yield, PRIIPs style, `r − ((Σ v_i(1+r−t_i)^H / Σ v_i)^(1/H) − 1)`, on covered funds only, with `r = ASSUMED_GROSS_RETURN_PCT = 5.0` (chosen, an assumption for comparison, not a forecast) and no new money. The Fees tab shows it as an "Ongoing charges" card; the TER is set in the fund profile editor (`#fpTer`) and `validate_profile` rejects values outside 0–10. A benchmark refresh keeps the TER.
- `GET /api/v1/analytics/tax-report?year=` — plain `def`; per-lot FIFO (full-history: prior-year sells consume lots, fees in amounts — see Spanish tax gotcha) + withholding; all amounts converted to EUR at **transaction-date FX** via `_fx_on()` (proceeds at sell-date, cost basis at purchase-date; dividends/withholding at dividend date); withholding counts the `tax` field on **both dividend and interest** rows (`dividend_withholding_eur` + `interest_withholding_eur`); response lot keys: `symbol`, `quantity`, `proceeds`, `cost_basis`, `gain_loss`, `proceeds_eur`, `cost_basis_eur`, `gain_loss_eur`, `purchase_date`; **`TaxTransaction` internal fields use `sell_quantity`/`sell_amount`/`purchase_amount` — different from response keys**. Its body is `_build_tax_report_data(db, yr)`, a plain function shared with the PDF export below so the two can't disagree.
- `GET /api/v1/analytics/wash-sale?symbol=` — plain `def`; Spanish antiaplicación check (art. 33.5 LIRPF) as of today, computed in-process by `services/wash_sale.analyse` from the strict tax-report FIFO lots of last year and this year, **all** transactions, the assets and the current holdings. Optional `symbol` (ticker/ISIN) narrows it. Returns `blocked` (loss sales blocked by a repurchase, with the `blocking` buys), `no_rebuy` (losses still inside the window, with `until`) and `recent_buys` (held positions bought recently, with `last_buy`, `until`, `at_loss`); dates are ISO strings. A failed tax report is a **503** (`tax report <year> failed: …`), never an empty answer; any later failure in the analysis is a 503 too. Backs the MCP `wash_sale_check`.
- `GET /api/v1/analytics/tax-report/pdf?year=` — filing-ready Spanish IRPF PDF built with reportlab (`portf_manager/services/pdf_reports.py::build_tax_report_pdf`): the same per-lot FIFO table as `/tax-report` (no long/short-term split — Spain taxes all capital gains together in the base del ahorro, unlike the US) plus dividend/interest withholding and, when `current_year_savings_components`/`irpf_savings_tax` succeed, an estimated-tax line. Not tax advice. Web: "Download PDF" button next to the existing CSV download on the Analytics page's Tax tab.
- `GET /api/v1/analytics/data-freshness?stale_days=4` — price freshness + stale asset list; powers dashboard chip + alerts banner. Plain `def` since 2026-11-29. Adds `history` (read-only snapshot check, `history_consistency`): `checked_days`, `stale_days` (stored cost differs from the cost recomputed from today's transactions by > `tolerance_pct` = 1 %), `first_stale_date`, `missing_days`, `repair_pending_from`; null if the check fails. The chat's `get_diagnostics` and the MCP `data_freshness` tool get it too.
- `GET /api/v1/analytics/stress-test?scenario=2008|2020|2022|dotcom` or `?from=&to=` — portfolio against a historical crash window (presets cached 7 days, custom ranges live).
- `GET /api/v1/analytics/correlation?portfolio_id=&days=90` (30–365) — Pearson correlation matrix of daily log-returns for held assets with ≥ 10 stored prices in the window; the Analytics page's correlation heatmap. Also returns `weights` (2026-11-29, additive): each included holding's share of their combined EUR market value in percent (quantity × latest price × current FX), aligned with `symbols`, so the client can keep the largest.
- **Data Quality**: `GET /api/v1/analytics/dq/reconciliation|duplicates|suspicious` — pure DB checks (plain `def`). Reconciliation converts each trade's `total_amount` (stored in the trade's own currency) to EUR at its trade-date rate (`_fx_on`) before summing; adding USD/SEK amounts as euros once put a broker's implied cash thousands of euros off. Bookings convert at their booking-date rate too. Powers the Diagnostics page's Data Quality tab and the chat's `get_diagnostics` tool. **Broker cash check** (`services/broker_cash.py`): each reconciliation row also carries additive fields `account_type`, `actual_cash` (EUR, at the figure's own date), `actual_cash_amount`, `actual_cash_currency`, `actual_cash_as_of`, `actual_cash_source` (`manual` | `account_valuation`), `cash_gap` (implied − actual, EUR), `cash_gap_threshold` (max(€50, 1% of `invested_value`)), `cash_gap_over`, `cash_figure_stale` (the figure is older than `latest_activity_date`, the newest trade or booking), `latest_activity_date` and `cash_finding`; the response adds `cash_findings` (every row over the threshold). All are `null`/`false` without a figure. The real figure is the newest of a hand-entered one (`PUT|DELETE /api/v1/analytics/dq/broker-cash/{portfolio_id}`, body `{amount, currency, as_of}`, stored in `app_settings` `broker_cash:{id}`; 404 unknown portfolio, 422 bad or future date) and the `cash` of a fetched `account_valuations` row (read only; a never-fetched 1970 row is ignored). A finding is `warning`, or `info` when the figure predates later trades (its text says "Cash figure dated X, trades since then"). Its key is `cash:<portfolio_id>:<gap rounded to €50>` (ack id `dq:cash:…`): a checked gap stays checked while the gap stays on the same €50 step and re-opens when it moves to another one. Both figures are fixed between data edits (trade-date FX for the ledger, as-of-date FX for the broker figure), so prices and today's FX never re-open it. The Data quality table shows "Broker says" (amount, date, source; Edit, and Clear for a typed figure) and "Gap" (red with "over €X" in words when open and fresh, amber with the date note when stale, neutral once checked) plus the usual Mark checked / Snooze / Ask AI buttons; the overview chip counts open cash findings with the others. A finding is marked checked/snoozed server-side under ack id `dq:{key}` (see `action-items.md` → Follow-up state); the old `localStorage["pfmDismissedIssues"]` list is migrated once and removed. `compute_data_freshness(db, stale_days)` is the sync body of `GET /analytics/data-freshness`, shared with that chat tool.
- `services/tax_rates.py` — IRPF brackets; `GET /api/v1/public/summary` off unless `PORTF_PUBLIC_VIEW=true`
- Auth: `POST /api/v1/auth/login-key`
- Cron: `portf-price-alerts.sh` (20:05), `portf-monthly-report.sh` (1st of month 09:00)

### Risk metrics (`portf_manager/services/risk_metrics.py`)

One implementation, used by `/analytics/risk`, the Portfolio Health advisor
(`gather_risk`), the chat `get_risk` tool, the PDF report and the MCP `risk` tool.

- **Flow-adjusted daily returns.** Snapshots hold the value and cost of open
  positions only, so a raw day-over-day change counts every buy as a gain and
  every sell as a loss. Each day's return is
  `(V_t − V_{t−1} − F) / (V_{t−1} + max(F, 0))`, with `F = ΔCost − realised gain`
  booked by sells since the previous snapshot. Realised gain comes from
  `compute_positions(..., on_sell=...)`, so position math stays in one place.
- **Why cost basis and not transaction dates:** trades imported after a snapshot
  was recorded, with earlier dates, are missing from that snapshot. The first
  snapshot that includes them jumps in value *and* cost together. A transaction-
  dated flow sits on the wrong day and turns the import into a spike (this is
  what made the old figures read vol 47%, Sharpe 2.5, alpha +368%). Known limit:
  the *unrealised* gain late-imported lots built up before the import still lands
  on the import day. Re-running the backfill with `force=true` rebuilds history
  from current transactions, but also overwrites the cron's own snapshots.
- **Annualisation uses observed frequency.** Snapshots are calendar-daily
  (weekends included), so `periods_per_year = returns / years spanned` (~365),
  not 252.
- **Windows:** `all` (every snapshot) or `1y` (returns dated after today − 365).
  Drawdowns are measured within the window, so `current_drawdown_pct` is the
  distance below the window's high. `annualised_return_pct` and Calmar need
  ≥ 350 days; `low_confidence` is true below that.
- **Risk-free rate = average €STR over the window** (`services/risk_free.py`,
  ECB Data Portal series `EST.B.EU000A2X2A25.WT`, cached 24h). Sharpe = <!-- allow-financial: ECB €STR series key, not a holding -->
  `(mean × periods/yr − rf) / volatility` (Sharpe 1994). If the ECB is
  unreachable the rate comes from the `risk_free_rate_pct` app setting, else
  2%, and `risk_free_source` says so (`ecb_estr` | `setting` | `default`).
  Unit tests stub `_fetch_estr` autouse in `tests/conftest.py`.
- **Sortino uses the downside deviation** (Sortino & Price 1994): root mean
  square of shortfalls below the risk-free rate over **all** periods. The old
  code took the standard deviation of the negative days only, around their own
  mean, which overstated the ratio.
- **Beta/alpha on weekly EUR returns.** The benchmark's closes are converted to
  EUR at each day's rate. Daily returns don't line up: the portfolio is
  calendar-daily (crypto moves on weekends) while the index trades 5 days a
  week and US indices close hours after European funds, which biases a daily
  beta towards zero (live: 0.40–0.67 against the S&P 500). Both series are
  compounded into ISO weeks (`weekly_from_daily`/`weekly_from_closes`; partial
  weeks dropped) and beta is computed on the weeks they share. Alpha is
  Jensen's: `(Rp − rf) − β (Rb − rf)` on annualised returns.
- Calmar uses the selected window, not the 36 months of Young (1991); the help
  text says so.

**Ratings (web).** `METRIC_RATINGS` + `rateMetric(key, value, {lowConfidence})`
in `pfm_core.js` hold the only good/OK/bad bands (Sharpe, Sortino, Calmar, current
drawdown, return vs benchmark, alpha) — rules of thumb, and the help text says
so. Volatility, beta and max drawdown are `neutral`: descriptive words, no
red/green, because they depend on risk appetite. Volatility is labelled with the
EU PRIIPs SRI market-risk class (Delegated Regulation (EU) 2017/653, Annex II:
< 0.5 / 5 / 12 / 20 / 30 / 80%), the 1–7 scale on every fund KID; the official
class uses 5 years of returns, so ours is an indication.

### Performance metrics (`portf_manager/services/performance.py`)

One implementation (`compute_performance`) behind `/analytics/performance`,
`/analytics/portfolio-comparison`, the Portfolio Health advisor, the chat
`get_performance` tool and the PDF report. Definitions follow CFA Institute
GIPS 2020.

- **Currency rule.** What was *paid* converts at the rate on the day it was paid
  (`to_eur_transactions` → `compute_positions` gives the EUR cost basis and
  realised gains); what is *held* converts at the valuation day's rate. The gap
  is the currency gain/loss, which is real return for a euro investor. Before
  2026-10 cost used today's rate, which (a) hid most of the FX effect in total
  return, and (b) made every snapshot's cost move with FX, which the
  flow-adjusted returns then treated as money in/out — stripping currency moves
  out of TWR, volatility and drawdowns too.
- **Total return** = `(unrealised + realised + dividends + interest) ÷
  capital_invested_eur` (all purchases). Not annualised. Trade fees are inside
  the buy/sell amounts; ongoing fund costs are inside fund prices; platform
  fees charged in cash (Indexa management/custody, MyInvestor premium) are
  Withdrawal bookings, so they lower implied cash but not total return.
- **IRR** (money-weighted): buys negative, sells/dividends/interest positive,
  current value as the final inflow; bisection.
- **TWR since inception** (`lifetime_twr`): chained flow-adjusted daily returns,
  `None` when the snapshot history starts >10 days after the first trade
  (rebuild history), annualised only with ≥ 350 days.
- **TWR since funded** (2026-11-29, `funded_since` + `twr_from`): the same
  chain started on the first day the stored value reached
  `FUNDED_THRESHOLD` (10 %) of today's `current_value_eur`, with the benchmark
  (`benchmark_return_from`, sliced from the cached since-inception closes) over
  the same days. Computed only when `lifetime_twr` is (history reaches
  inception). Why: a portfolio that started as one small position can show a
  negative since-inception TWR while every euro that mattered earned well,
  because TWR weights the tiny early months as fully as the rest. The GIPS
  since-inception figure stays the headline; this is an extra line in
  "More ways to measure this", labelled "Extra view, not a standard window".
- **Standard windows** (2026-11-29, UX round 9, `standard_windows()` in
  `performance.py`, response field `standard_windows`, additive): the
  time-weighted return against the same benchmark over the standard set,
  whatever `period` is asked: since inception (GIPS, the headline), calendar
  year to date, trailing 1 year and trailing 3 years. Each row is `{key,
  start, twr_pct, twr_annualised_pct, benchmark_return_pct,
  benchmark_annualised_pct, difference_pts, difference_basis, reason}`. Only
  `inception` (with ≥ `MIN_ANNUALISE_DAYS` of history) and `3y` are
  annualised (GIPS: never annualise under a year); `difference_pts` is per
  year when both sides are annualised (`difference_basis: "annualised"`),
  else cumulative. A window that starts before the first trade has
  `reason: "younger"`; one the daily history does not reach within 10 days of
  its start has `reason: "no_history"`; both leave every figure null, never a
  shorter window's figure. The benchmark is sliced from the since-inception
  EUR closes (one cached fetch, also used by the since-funded line), so
  `period=ytd` now also fetches the since-inception series.
- **Unpriced positions are valued at cost** everywhere (`portfolio_totals`
  with `price_of` → None): `compute_performance`, the live `POST /snapshot`
  and the backfill. Until 2026-11-29 the first two used 0, so a new position
  without a price read as a 100 % loss in the value and a fake outflow in TWR.
- **CAGR and `annualized_gain_eur` were removed.** `(value + realised) / cost`
  over the years since the first trade is not a growth rate for a portfolio
  that keeps receiving money (most of it was invested for far less time).
- **Benchmarks** (`PERFORMANCE_BENCHMARKS`): default `VWCE.DE` (FTSE All-World,
  EUR, accumulating — dividends reinvested). Every benchmark is converted to EUR
  at each day's rate (`to_eur_closes`); a ticker outside the list has its
  currency looked up once (`fast_info`, cached 30 days). Price indices are
  labelled "price only" — they leave out ~1.5–2%/yr of dividends. The web
  `PREFS.benchmark` default moved from `^GSPC` to `VWCE.DE`, with a one-time
  migration of a stored `^GSPC` (`benchmarkV2`).
- **The backfill keeps the closes it downloads** (2026-12-18). Every Yahoo
  close before today, from `PRICE_HISTORY_LEAD_DAYS` (31) before the asset's
  first trade, goes into `prices` with `source='yfinance-backfill'`
  (`Database.add_missing_prices`, `INSERT OR IGNORE`: a day that already has a
  price keeps it, and the daily update's `INSERT OR REPLACE` still overwrites a
  backfilled day). This happens on every run, also without `force`, and changes
  no snapshot: a stored price already won over the Yahoo close. Attribution,
  the Modelo 720 year-end value and the research scorecard read `prices`, so
  they gain the history. A NaN or non-positive close is no price (it used to
  turn the day's snapshot into NaN and stop the run).
- **Snapshots** (`POST /snapshot`, `_run_backfill`) share `portfolio_totals`:
  cost at transaction-date FX, value at the day's FX. The backfill prefers the
  app's own stored price for a day (what the cron recorded), then the Yahoo
  close via the asset's `ticker` (ISIN-keyed assets used to get nothing), then
  the last earlier price; with none, the position is valued at cost. Yahoo is
  asked only when `price_updater.yahoo_priceable(asset)`: auto-priced and of a
  market type (`YAHOO_PRICED_TYPES`: stock, etf, index, crypto, commodity,
  mutual_fund) or with an explicit `ticker`. Bonds, cash (P2P, deposits) and
  manual-price assets use stored prices / cost only: two bond symbols matched
  unrelated Yahoo tickers and put a fake +23.6 % day into a rebuild.
  `_yf_symbol` returns "" for them, so the historical stress test uses the
  asset-type fallback for them too. The
  web "Rebuild history" button now runs `force=true`: snapshots recorded before
  the currency fix carry today's-FX cost, and mixing them with new ones would
  read the switch as a flow.
- **Wealth Simulator "Use my history"** subtracts 2% assumed inflation
  (`ASSUMED_INFLATION_PCT`, ECB target) from the nominal IRR, because the
  simulator's inputs are real returns.
`metricTile({...})` renders one tile with the word beside the colour and the
bands in the tooltip. Low-confidence history greys rated tiles out.

#### What drove the return: labels (2026-11-29)

"By asset type" rows show `vizTypeLabel` ("Mutual fund", not `mutual_fund`).
Positions valued at cost at a boundary keep their per-row asterisk; the card's
footnote is one line, "✱ N positions valued at cost (no stored price at the
start or end of this period)", with the identifiers behind a `<details>`
(`attributionUnpricedHtml`).

**Cost-valued markers follow the smaller set (UX round 6).**
`attributionMarkMode(by_asset)` decides once per card: `none` (every position
priced), `cost` (cost-valued positions are at most half: those rows keep the
amber asterisk, now with `aria-label="Valued at cost"`) or `priced` (most are
cost-valued). In `priced` mode no row carries an asterisk;
`attributionCostBannerHtml` puts one line above the lists ("Most positions
have no stored price at the start or end of this window, so their
contribution is measured from cost. Rows marked “priced” use market prices at
both ends.", or "No position has…" when all are) and only priced rows get a
muted "priced" marker (`.pfm-attr-priced`). Group rows (asset type, broker)
follow the same mode with their own `priced` flag. The footnote `<details>`
stays, without the asterisk icon in `priced` mode.

#### Tab name and errors (UX round 7, 2026-11-29)

The first tab is "Performance" (it was "Performance & Net Worth", but it holds
the performance card, attribution and the positions-only "Portfolio value
over time" chart, no net worth); the page description says "portfolio value
over time". The performance card's "value now" is "positions value now" with
`METRIC_HELP.positionsValue`. Every tab's load failure is
`cardErrorHtml(thing, err, retry)` with Try again (see web-client.md,
"Errors, incomplete figures and naming").

#### Performance card: two questions, each with its method (2026-11-28)

`performanceCardHtml(d, period, benchmark)` (pfm_analytics.js) renders
"Your money, since <inception>" (total return as the lead figure, gain and
income, money-weighted IRR per year, invested, value now: lifetime, ignores the
period buttons) and "Your investments against the market, <period>,
time-weighted" (period TWR, annualised TWR under it for All, the benchmark in
EUR, the difference in points). A `<details>` "Why these numbers can disagree"
explains the two methods; `performanceTimingNote(d)` adds one sentence from
this portfolio's IRR minus annualised TWR (higher: more money was in during
the up periods; lower: money arrived before the down periods; within 0.5 pt:
little difference; opposite signs called out). Over 5 points it names the
usual cause first, a small early base (the first months, with little money
in, moved very differently and the since-inception TWR weights them as fully
as the later, larger money), then a missing deposit or transfer in the daily
history, so the note never asserts timing alone. Under the market row,
`performanceFundedLine(d, period)` adds "Since <date> (when most of the money
arrived): you X (Y a year), benchmark Z" from the `funded_*` fields, only for
the All period and when `funded_since` is more than
`PERF_FUNDED_MIN_GAP_DAYS` (60, mirrors `FUNDED_MIN_GAP_DAYS`) after inception.
`performanceNeedsExplaining(d)` flags IRR and annualised TWR with opposite
signs or more than 5 points apart (2026-11-29; it used to open the `<details>`,
which UX round 6 removed). Section headings inside the card are `h2` styled `.h6` (the page
title is the page's `h1`; card headers are not headings); the attribution
card's sub-headings are `h2` too. From 1800px the two sections sit side by
side (`.perf-split` wrapper, `hr.perf-split-rule` hidden; UX round 5). The
Risk pane and Tax tab headings are `h2` styled `.h6` as well (UX round 5;
they were `h6`), and dark-mode correlation cells use the emphasis colour.

**Distilled card (UX round 6).** `performanceCardHtml(d, period, benchmark,
today?)` now shows one lead figure, one comparison and one closed disclosure:

- "Your money, since <inception>" leads with **one** figure, chosen by
  `performanceLead(d, today)`: the money-weighted IRR per year ("Per year,
  money-weighted (IRR)") when the history is at least
  `PERF_IRR_LEAD_MIN_DAYS` (365) long, else the total return. Why IRR: it is
  the honest answer to "how did my money do" (timing counted) and in the same
  per-year unit as the market comparison; total return divides the gain by
  every purchase (recycled money counts twice) and is not annualised. A young
  history leads with total return because annualising a few months turns
  noise into a headline (the backend's rule for the time-weighted figure).
  Under the lead: one line with total return, gain and income (or gain and
  income when total return leads), one line "Invested · value now".
- "Your investments against the market, <window>, time-weighted" leads with
  the difference in points ("ahead of / behind the benchmark"), then one line
  "You X (Y a year, All only) · <benchmark> Z, in EUR". The window is the
  since-funded one when `performanceLeadsWithFunded`, else the period buttons'.
  With no history for the window only the reason is shown.
- `<details>` "More ways to measure this", **always closed** (the old
  auto-open is gone; `performanceNeedsExplaining` now only drives
  `performanceLeadsWithFunded`): the IRR when it does not lead
  (`perfIrrLine`), `performanceAllTimeLine` under a since-funded lead or
  `performanceFundedLine` otherwise, the method explainer, the since-funded
  start sentence and `performanceTimingNote`.

No API field or calculation changed. Tests: `js/tests/ux6_perf.test.mjs`.

**Since-funded lead (2026-11-29, UX round 4).** When
`performanceLeadsWithFunded(d, period)` is true (All period,
`performanceNeedsExplaining(d)`, `funded_since` more than
`PERF_FUNDED_MIN_GAP_DAYS` after inception, a `funded_twr_pct` to show), the
market row leads with the funded window: heading "Your investments against
the market, since <funded_since> (when most of the money arrived),
time-weighted", You = `funded_twr_pct` (annualised under it), the benchmark =
`funded_benchmark_return_pct`, Difference = their gap. The all-time figures
move to `performanceAllTimeLine(d)`: "All-time (incl. the small early months):
you X (Y a year), benchmark Z, N pts ahead of / behind it". Both stay visible
and labelled; the "Why" section adds one sentence on where the comparison
starts. Otherwise the card is unchanged (all-time lead, plus
`performanceFundedLine` when funded well after inception). The Dashboard Return tile's subline names its method the same way
("IRR … a year" for All, "Time-weighted, YTD" for a window).

#### Returns reconciled: one headline, one window, one benchmark measure (round 10, 2026-11-29)

Supersedes the "Your money" lead above. Standards first (PRODUCT.md):

- **Headline = time-weighted vs the benchmark.** `returnHeadline(d, period)`
  (pfm_analytics.js) picks the `standard_windows` row for the selected period
  (`inception` for All; YTD / 1 year from their rows; a non-standard period
  falls back to the period fields via `performanceWindows`) and returns the
  TWR (per year when the window is over a year and both sides are
  annualised), the benchmark and the difference. The Performance card leads
  with it ("Time-weighted return, <window>, against the market": the TWR as
  the one `display-6` figure, then the gap in pts, then You · benchmark), the
  other standard windows in the table (the headline row left out). The
  Dashboard Return tile shows the same thing through `dashReturnView(d,
  period)`: TWR, "−x pts (a year) vs benchmark", "Money-weighted +y% a year",
  then the unrealised gain/loss line. It now asks with `PREFS.benchmark`, like
  the Risk tile.
- **IRR is secondary**, in "Your money, since <inception>: money-weighted,
  counts when you added money" (`perfIrr`; total return for a history under a
  year, `performanceLead`).
- **Divergence sentence in the open.** `performanceTimingShown(d)` is true
  when |IRR − annualised TWR| ≥ `PERF_TIMING_SHOW_PTS` (2): the
  `performanceTimingNote` sentence then sits in the money block
  (`perfTimingNote`); otherwise it stays in "More ways to measure this".
- **One benchmark measure.** `performance.benchmark_return_from(closes,
  start, end=None)` values the benchmark on the window's first day as the
  last close on or before it (a weekend start counts the Friday close, so the
  first trading day's move is in, as the portfolio's is) and ends at the last
  close on or before the window's last snapshot. Performance (period and
  windows), the since-funded line and `/analytics/risk` all use it;
  `_benchmark_closes_eur` fetches from 7 days before the start
  (`_BENCH_LOOKBACK_DAYS`) so that close exists. Never use `closes[0]`.
- **One trailing window.** `risk_metrics.trailing_start(years, today)` (same
  calendar day, 29 Feb → 28 Feb) starts the Risk `1y` window and the
  standard `1y`/`3y` windows, so the Dashboard Risk tile's 12-month gap and
  Performance's 1-year row are the same days and the same figure
  (`test_one_year_gap_matches_the_performance_1y_row`). Before, 1 year began
  on day `min(day, 28)` a year back and the benchmark started at the first
  close on or after the start and ran past the last snapshot, so the two
  gaps differed by about half a point.
- **"What drove the return" is not a YTD return.** Its header % is a simple
  Dietz on cost-valued positions, labelled "gain on start value" with a
  tooltip (`ATTR_RETURN_HELP`), so it no longer reads as a second YTD figure.

API changes: none in shape; the benchmark figures move slightly (base close
and end cap). Tests: `ux6_perf.test.mjs`, `r10_numbers.test.mjs`,
`tests/unit/test_twr_history.py`, `tests/unit/test_risk_api.py`.

#### Leave a portfolio out of performance (schema v48, 2026-11-30)

A portfolio marked `exclude_from_performance` (broker form: "Leave out of
performance returns"; for employer shares or other holdings the owner didn't
choose) is left out of the **return** figures and kept everywhere else.

- **Respects the flag:** `/analytics/performance` (lifetime TWR,
  `standard_windows`, `period_return_pct`, `funded_since`/`early_period`,
  IRR, total return and the lifetime value/gain fields), `/analytics/risk`
  (and so the Dashboard Risk tile, Portfolio Health's `gather_risk`, chat
  `get_risk`), `/analytics/progress` calendar-year and monthly returns and its
  real IRR, `/analytics/attribution` without `portfolio_id` (unless
  `include_excluded=true`, which the Dashboard's value split
  `getAttributionRange` passes: it explains the all-portfolio value chart),
  and chat `get_performance` and Portfolio Health's `gather_performance`
  without `portfolio_id` (both add the left-out names).
- **Does not:** net worth, balance sheet, holdings/positions,
  `/portfolios/values`, the tax report (FIFO), dividends and income, Data
  Quality, allocation and rebalancing, the Net Worth / value-history charts,
  `/progress` contributions vs growth and latent tax, and
  `/portfolio-comparison` (one row per portfolio).
- **Design: per-portfolio snapshot parts, subtracted.** `portfolio_snapshots`
  keeps the aggregate; `portfolio_snapshot_parts` holds each portfolio's
  `(value_eur, cost_eur)` for the same day, written by the same builder
  (`POST /snapshot` from the same prices; the backfill through
  `performance.portfolio_totals_by_portfolio`, positions keyed by
  (portfolio, asset)). `services/perf_scope.performance_series(db, fx_on)` is
  the one entry point: with nothing excluded it returns the stored aggregate
  and `daily_realised_gains` unchanged (figures identical to the cent);
  otherwise value and cost are `aggregate − Σ excluded parts` and the
  excluded portfolios' realised gains (`daily_realised_gains_by_portfolio`)
  come off the realised series. Why this is exact: the flow
  `ΔCost − realised` equals purchases − sale proceeds under any cost method,
  so the aggregate's pooled average cost and the parts' per-portfolio cost
  each give the right flow, and their difference is the included part's
  flow (`test_a_shared_asset_keeps_the_included_return_exact`). Rejected:
  extra columns (fixed to one set of excluded portfolios, so a toggle would
  need a rebuild) and on-the-fly valuation (stored prices only reach back to
  when the cron started; the backfill's Yahoo history would be missing).
- **No rebuild on toggle.** Parts exist for every portfolio, so changing the
  flag changes the next response. Days before the included portfolios'
  first trade are dropped; a value or cost under €1 after subtracting is
  rounding residue and set to 0. A day with an aggregate row but no part
  for an excluded portfolio that already held something (history written
  before v48) is left out, never guessed; `excluded_summary.history_missing_days`
  counts them, and a since-inception figure the series no longer reaches is
  null with the usual reason.
- **Filling the parts.** The backfill writes parts for every day that lacks
  them without rewriting an existing aggregate row (a cron day keeps its
  total and gets parts from the backfill's prices for that day), recomputes
  both from a dirty mark on, and sets `app_settings.snapshot_parts_ready`.
  While that key is unset, `_heal_history` (after the daily `POST /snapshot`)
  starts a fill-only run and returns `"parts"`. Extra cost: about 10 % more
  CPU in the day loop (around a second for four years of history); the
  Yahoo fetch dominates as before.
- **API (additive).** `/performance`: `excluded_portfolios: [{id, name}]`
  and `excluded_summary` (null when none: `portfolios`,
  `current_value_eur`, `invested_eur`, `capital_invested_eur`,
  `total_gain_eur`, `total_return_pct`, `money_weighted_irr_pct`,
  `money_weighted_irr_reason`, `inception_date`, `history_missing_days`), from
  `compute_performance(..., portfolio_ids=…)`. `/risk`, `/progress` and
  `/attribution` add `excluded_portfolios`. `compute_performance` and
  `compute_attribution` take `exclude_portfolio_ids`; `compute_performance`
  also `portfolio_ids`.
- **Web.** `perfExcludedLineHtml(d, {withLink})` (pfm_analytics.js, pure):
  "Excludes <names> (left out of returns)", under the Performance card's
  headline, in the Dashboard Return tile (`#dashReturnExcluded`, with a link
  "its own result" to Analytics → Performance) and in the Risk tile note.
  `perfExcludedResultHtml(d)` adds one line in "Your money": "<names> (left
  out): ±€X since <date>, money-weighted Y% a year", plus a sentence while
  `history_missing_days` > 0. Tests: `js/tests/perf_exclude.test.mjs`,
  `tests/unit/test_perf_exclude.py`, `tests/unit/test_schema_v48.py`.

### Return attribution (`portf_manager/services/attribution.py`, 2026-11-01)

`GET /analytics/attribution?period=1m|3m|ytd|1y|all&start=&end=&portfolio_id=`
answers "what drove the return": a flow-adjusted gain in EUR per
(portfolio, asset) line, aggregated to `by_asset` (one line per symbol even
when it sits in several brokers, best first, with `top_contributors` and
`top_detractors` of five), `by_type` and `by_portfolio`.

- Each line is valued at the close of `start` and of `end`: held quantity
  from the transactions up to and including that day × the last stored price
  on or before it (`get_price_history(end_date=…)`) × that day's FX (today's
  rate when the boundary is today or later). Flows inside `(start, end]` —
  buys, sells, dividends and interest net of `tax` — convert at
  transaction-date FX from the row's own `currency`.
- `gain = end − start − bought + sold + income`. Money added is not a gain; a
  position sold inside the window keeps its profit although it no longer
  appears in holdings.
- A line with no stored price on or before a boundary is valued at its EUR
  cost there and flagged `priced: false`; the symbol is listed in `unpriced`.
  The Mintos and bond lines pinned at par therefore show only their interest.
  Before 2026-12-18 this hit every period that started before the first daily
  price update (2026-05-30): `prices` held nothing older, so a position held at
  the start was valued at cost and its whole gain since purchase counted as
  the period's gain. The backfill now stores the Yahoo closes it downloads
  (see "Snapshots" above), so after one backfill run only assets Yahoo cannot
  price stay `unpriced`.
- `totals.return_pct` is a **simple Dietz**: gain over the start value plus
  half the net money invested during the window (`None` when that is ≤ 0).
  `weight_start_pct` and `contribution_pct` are shares of the total start
  value. No benchmark-relative (Brinson) split and no intraperiod time
  weighting; the portfolio-level TWR lives in `/performance`.
- `period=all` opens the window the day before the first transaction, so
  everything is a flow and the start value is 0 (404 with no transactions).
  An unknown period or `end < start` is a 400.
- Surfaces: the "What drove the return" card on Analytics → Performance
  (period buttons, `loadAttributionCard` in `pfm_analytics.js`), chat tool
  `get_return_attribution`, MCP tool `return_attribution`. Tests:
  `tests/unit/test_attribution.py`.

### Progress metrics (`portf_manager/services/progress.py`, `services/inflation.py`)

Numbers a long-term, learning investor needs beyond return and risk.

- **Contributions vs growth.** Net contributions = purchases − sale proceeds,
  each at its own date's FX; growth = value − net contributions (= realised +
  unrealised gains). Dividends/interest are reported apart (`income_eur`),
  since they leave the positions as cash. Monthly series from the first trade;
  a month's value is its last snapshot, the current month shows today's value.
- **Calendar-year and monthly TWR** chain the same flow-adjusted daily returns
  as the risk metrics. A year runs from the previous year's last snapshot;
  `partial` marks a late start or the running year. The benchmark comes from
  `_benchmark_closes_eur` (EUR) over the same window (`window_return`).
- **Real returns** use the Fisher relation `(1 + r)/(1 + π) − 1` with Spanish
  HICP (ECB Data Portal series `ICP.M.ES.N.000000.4.INX`, cached 24h).
  Calendar year: December-to-December, or to the latest published month for
  the running year. Real IRR: inflation annualised from the month before the
  first trade. **No fallback**: without HICP the real fields are null and
  `notes` says so; unit tests stub `_fetch_hicp` autouse.
- **Latent tax** = `savings_tax(realised_ytd + unrealised, income_ytd) −
  savings_tax(realised_ytd, income_ytd)` — the IRPF savings base on top of what
  this year already owes. `savings_tax` (moved here from the tax optimizer,
  which now imports it) nets gains and losses and lets a net loss offset 25%
  of dividend/interest income (art. 49 LIRPF). Unrealised is on average cost at
  transaction-date FX. `fund_unrealised_gain_eur` uses `is_fund_like` (type
  `mutual_fund`/`index`, exchange `"Funds"`, or a fund-like name; never ETFs)
  for gains a traspaso can move tax-free.
- **Savings rate and emergency fund** from non-transfer bank rows (EUR at
  today's rate, the `/spending/trend` convention) over the last 12 **complete
  months that have imports** — the running month and empty months would read
  as "spent nothing". Cash = bank balances + `cash`-category manual assets;
  `None` when neither exists, never 0.
- Bands (`METRIC_RATINGS`: `emergencyMonths` 3/6, `savingsRate` 10/20 —
  the 50/30/20 rule —, `realReturn` 0/3) are rules of thumb, said in the help.
- The MCP `performance` tool appends a PROGRESS block for `period="all"`.

### Fund look-through (`portf_manager/services/exposure.py` + `services/fund_profiles.py` + `services/benchmarks.py`, db v30)

A fund or ETF used to count as one opaque line in every exposure breakdown —
a global-equity fund and a US-only fund looked identical, and two funds
tracking the same index couldn't be spotted as duplicates. `fund_profiles`
(one row per `etf`/`mutual_fund`/`index` asset, see the v30 migration note
above) stores a weight map that splits that fund's value across asset class,
region and sector, so its underlying holdings — not just its own ticker —
count toward the totals.

- **Region weights come from `benchmarks.json` (`portf_manager/data/`), never
  from yfinance.** yfinance has no geography for a fund — `fast_info`/
  `get_info()` return a sector breakdown for a fund's *own* holdings at best,
  and nothing at all for a UCITS share class. Region weights are instead
  looked up by matching a fund to the closest tracked index (`benchmark_key`,
  e.g. `msci_world`, `msci_em`, `sp500`) and copying that index's published
  regional split. `benchmarks.json` is **hand-maintained**, each entry
  carrying its own `as_of` date — index weights drift a few points a year, so
  `fund_profiles.as_of` (copied from the benchmark at refresh time, or set by
  hand on a manual/LLM profile) is what `is_stale()` checks against
  `STALE_AFTER_DAYS` (365) to flag a profile worth refreshing.
- Sectors, where available, **do** come from yfinance (a live ticker lookup
  against the fund's own `ticker`), which is why a fund with no resolvable
  ticker — for example, a UCITS share class Yahoo has no listing for — gets
  full region/asset-class coverage from its benchmark but empty `sectors`.
  That's expected, not a bug: don't chase empty sectors on such a fund by
  inventing a ticker.
- Router `/api/v1/fund-profiles` (`portf_server/routers/fund_profiles.py`): `GET /benchmarks` (the index table as dropdown options), `GET /` (every fund-like asset, with whether it has a profile and if it is stale), `GET|PUT /{asset_id}`. `POST /{asset_id}/refresh {"benchmark_key": "..."}` copies a benchmark's
  `asset_class`/`regions` weights onto the fund's profile (plus a live sector
  fetch if it has a ticker). `POST /{asset_id}/suggest` is the fallback for an
  index not in `benchmarks.json`: an LLM drafts a weight map from the fund's
  name/description for **manual review before saving** via `PUT` — never
  auto-applied. A currency-hedged share class (e.g. "... Eur Hdg") needs a
  manual `PUT` follow-up setting `currency_hedged: true` and
  `hedge_currency`, since the benchmark table has no notion of a particular
  share class being hedged — without it, a EUR-hedged global bond fund
  reports as USD/JPY currency exposure.
- **A fund with no profile is named, not folded into "Unknown".**
  `coverage.unprofiled` lists each one (`asset_id`, `symbol`, `name`,
  `value_eur`) so a gap in coverage is visible and actionable rather than
  silently understating every breakdown; `classified_pct`/
  `sector_classified_pct` are the EUR-weighted share of the portfolio that
  *does* have a profile.
- **`by_currency` (quote currency) and `by_currency_exposure` (look-through)
  answer different questions and are not interchangeable.** `by_currency`
  groups holdings by the currency their price is quoted in — a EUR-domiciled
  UCITS ETF tracking the S&P 500 shows as EUR even though its underlying
  companies earn and trade in USD. `by_currency_exposure` instead derives
  currency from each fund's *region* weights (region → currency, e.g. North
  America → USD, Japan → JPY; emerging markets have no single currency and
  render as an `"EM basket"` bucket) unless the profile is marked
  `currency_hedged`, in which case that fund's exposure is attributed to
  `hedge_currency` instead. This is why `by_currency_exposure` is
  **approximate** (region-to-currency is a coarse proxy, and per-fund FX
  hedging beyond the explicit `currency_hedged` flag isn't modelled) and
  usually shows far more USD than the quote-currency view for a portfolio
  built from EUR-domiciled global-equity funds.
- **One implementation backs both the endpoint and Portfolio Health.**
  `exposure.compute_exposure(db, fx=...)` is called by both
  `GET /api/v1/analytics/diversification` and
  `portfolio_advisor.gather_diversification()` (which feeds the LLM-scored
  Portfolio Health report), so the two can't disagree about a fund's
  look-through breakdown — a repeat of the `dq_reconciliation`-vs-`/dq/*`
  drift this pattern is meant to avoid elsewhere in the codebase.
  `find_fund_overlaps()` (same module) groups the per-fund list from
  `compute_exposure()` by shared `benchmark_key`/index family for
  `/analytics/fund-overlap` and the `check_fund_exposure` Action Items check.

### Assets abroad: Modelo 720 / 721 (`portf_manager/services/foreign_assets.py`, schema v49, 2026-12-04)

Answers, per year: which informative return on assets held outside Spain is due, and with which rows. One implementation behind the endpoint, the Tax-tab card, the MCP `foreign_assets_check` tool and the Action Item `check_foreign_assets`. Informational only; every response carries `note`.

- **Rules.** Three blocks: `accounts` and `securities` (Modelo 720), `crypto` (Modelo 721). A block is due above 50,000 EUR (`THRESHOLD_EUR`), summed over every foreign custodian; accounts are tested on the larger of the 31 December balance and the Q4 average balance. A block that was declared before is due again only when it is more than 20,000 EUR (`REFILE_INCREASE_EUR`) above the last declared value. The window is 1 January to 31 March of the next year.
- **What is "abroad".** Only `portfolios.custody_country` (ISO alpha-2, set by the user on the broker form): set and not `ES`. It is never inferred from an ISIN or a broker name; `KNOWN_BROKERS[...]["country"]` is only the suggestion shown next to an unset account (`custody_country_suggested`).
- **Endpoints** (plain `def`): `GET /api/v1/analytics/foreign-assets?year=` (default the current year; a future year is a 422); `PUT /api/v1/analytics/foreign-assets/declarations/{year}/{block}` with `{value_eur, filed_on?, note?}` records what was filed (table `foreign_declarations`, one row per year and block, replaced on a second PUT); `DELETE` of the same path (204, or 404).
- **Response:** `{year, due_now_year, as_of, provisional, deadline: {from, to, days_left}, blocks, unclassified, not_covered, warnings, note}`. A block: `key`, `form`, `label`, `value_eur`, `q4_average_eur` (accounts only; null before 1 October), `threshold_eur`, `refile_increase_eur`, `last_declared` (`{year, value_eur}` of the latest earlier year), `declared` (`{value_eur, filed_on}` recorded for this year, else null), `verdict`, `reason`, `rows`. A row: `portfolio_id`, `custodian`, `country`, `kind` (`position` | `bank_account` | `broker_cash`), `name`, `symbol`, `isin` (the symbol when it is an ISIN), `quantity`, `value_eur`, `q4_average_eur`, `price_date`, `stale_price`.
- **Valuation day:** 31 December of the year, or today for the current year (`provisional: true`, "position so far").
- **Positions:** `compute_positions` over the transactions up to the day, per (portfolio, asset), times the last stored price on or before the day, times that day's FX (`_split_currency` handles pence). `asset_type` `crypto` goes to `crypto`, `cash` to `accounts`, everything else to `securities`. No price on or before the day: the row has `value_eur: null`. A price more than 10 days old (`STALE_PRICE_DAYS`) is used and flagged; one more than 45 days old (`STALE_GAP_DAYS`) also makes the block `incomplete`.
- **Accounts:** a bank-type portfolio's balance is its last statement balance on or before the day (`Database.get_bank_balance_series`); the Q4 average is the mean of the end-of-day balance over every calendar day from 1 October, days before the first known balance left out (this can only overstate the average). The row's `price_date` is the date of the balance used; when that is more than 45 days before the valuation day the row is `stale_price` and the block `incomplete`. A brokerage portfolio's cash is the running sum of `cash_ledger.cash_events` (the same rule as `cash_by_portfolio`, which is now built on it).
- **Verdicts:** `file`, `refile`, `no_need`, `incomplete`. `incomplete` replaces a `no_need` when a row of the block has no value, a price or bank balance is more than 45 days old, a broker's cash ledger is negative, or an account with something in it has no country (`unclassified`; a bank account can only open the accounts block, a brokerage account all three). A block already over the threshold stays `file`. A `no_need` that rests on an earlier declaration ends with a reminder that a sold or closed declared holding still has to be reported. `due_now_year` is last year from 1 January to 31 March (else null); the card links to it when the selector shows another year.
- **Action Item** `tax:foreign-assets:<year>` (category `tax`, 1 January to 31 March, about last year): `high` when a block is `file` or `refile` and not yet recorded as filed, `medium` when the check is only incomplete, nothing otherwise.
- **Web:** card `#anForeignAssetsCard` on the Analytics Tax tab (`foreignAssetsModel`, `foreignAssetsCardHtml`, `loadForeignAssets` in `pfm_analytics.js`; follows the "Tax year" selector). "I filed this" records the larger of the value and the Q4 average, with today's date; "Not filed after all" removes the record. The broker form has "Held in (country code)" (`#portfolioCustodyCountry`); the Brokers list tags accounts held outside Spain.
- **Not covered:** property, manual net-worth lines (listed in `not_covered`), fixed deposits, the AEAT submission file, and the duty to report a previously declared holding that was sold or closed.

### Stress test (`portf_manager/services/stress.py`, 2026-11-04)

What a shock costs the held portfolio, funds looked through. Not the historical
replay in `GET /analytics/stress-test` (2008, 2020, ...): this one applies
hypothetical moves.

- Shocks are percent moves by dimension: `{"asset_class": {"equity": -30},
  "sector": {"Technology": -50}, "currency": {"USD": -10},
  "asset_type": {"crypto": -60}}` (each -100..200). Presets in `SCENARIOS`:
  `equity_bear`, `semis_crash`, `usd_down`, `rates_up`, `crypto_winter`,
  `stagflation`.
- Each position is split into (asset class, sector, currency) slices the way
  `compute_exposure` looks a fund through: class weights, sector weights for the
  equity part, currency from region weights (`_CURRENCY_BY_REGION`) or the hedge
  currency of a hedged fund. A slice moves by the most specific market shock
  (sector, else asset class, else asset type); a currency shock then compounds
  multiplicatively. A stock uses `assets.sector` via `_resolve_sector_country`
  and its trading currency. Crypto has no currency slice. A fund without a
  profile is assumed all equity and listed in `assumed_equity`.
- Only held positions move: cash, deposits, property and loans do not, so net
  worth after = balance-sheet net worth minus the loss.
- `GET /analytics/stress/scenarios`; `GET /analytics/stress?scenario=` (default
  `equity_bear`, 404 on an unknown name); `POST /analytics/stress` with
  `{"shocks": {...}}` (422 on bad shocks). Response: `scenario`, `label`,
  `shocks`, `portfolio_value_eur`, `loss_eur` (positive = money lost),
  `loss_pct_of_portfolio`, `by_asset_type` and `by_portfolio` (`value_eur`,
  `loss_eur`, `loss_pct`), `top_losers` (5, loss > 0), `net_worth_before_eur`,
  `net_worth_after_eur`, `retirement_after`, `assumed_equity`.
- `retirement_after` is `null` unless the plan is `ok`; otherwise
  `investments_before_eur`/`investments_after_eur` and per-scenario brief
  (`verdict`, `lasts_until_age`, `pot_at_retirement_eur`, sustainable spend,
  gap) before and after. It comes from `retirement.readiness(...,
  investable_override_eur=)`, which replaces only the investments part of the pot.
- Chat tool `get_stress_test(scenario)`, MCP tool `stress_test(scenario)`.

### Blended benchmark (2026-12-18)

- **Key `BLEND`** is accepted wherever a benchmark ticker is (`/analytics/performance`, `/yearly`, `/risk`, `/progress`): `_benchmark_closes_eur` hands it to `_blend_closes_eur`, which loads each part's EUR closes the usual way and joins them with `performance.blend_closes` into one index starting at 100. Everything downstream (`benchmark_return_from`, standard windows, beta) sees an ordinary close series.
- **Definition:** app setting `benchmark_blend`, text `TICKER:weight,TICKER:weight` with weights in percent adding up to 100 (`performance.parse_blend`). Unset means `DEFAULT_BLEND` = 89% `VWCE.DE` + 11% `SYBA.DE` (a euro aggregate bond ETF). `GET /analytics/benchmark-blend` returns `{key, label, parts, is_default}`; `PUT` with `{"blend": "..."}` stores it (422 on a bad one). There is no form for it in the web client: the option "Blend of shares and bonds" uses whatever is stored (keep its text no longer than the other options: a longer one widens the select past a 390px screen) and the card shows the label the API returns.
- **Rebalanced daily:** each day's blend return is the weighted sum of the parts' returns that day. Only days on which every part has a close count, so a holiday on one exchange drops that day for all.
- **A stored blend that cannot be parsed is a 422**, never the default: the `except Exception` blocks around benchmark fetches re-raise `HTTPException` for this.
- `total_return` is False only when a part is a known price-only index; a ticker outside `PERFORMANCE_BENCHMARKS` counts as an ETF adjusted for payouts.

### Web views for the 2026-12-18 additions

- **Risk → Drawdown chart** (`_loadDrawdownChart`, `drawdownNoteText`): a line of `/analytics/drawdown` under the tiles, for the window the Risk select shows. Its own failure hides the block; the tiles already carry the two figures.
- **Performance windows → "On your money"** column (`_perfMwrCellHtml`): `mwr_pct`, or `mwr_annualised_pct` for rows shown per year. The column appears only when a row carries `mwr_pct`.
- **Rebalance → Caps → "Largest companies, counting funds"** (`issuerExposureHtml`, `loadIssuerExposure`, in `#capsIssuers`): `/analytics/issuer-exposure?min_pct=1.5`; "In funds" is `via_funds_eur / total_value_eur`.

### Drawdown series and money-weighted windows (2026-12-18)

- **`GET /analytics/drawdown?window=all|1y`** (`risk_metrics.drawdown_series`): per day how far the portfolio was below its earlier high (`points: [{date, drawdown_pct}]`, 0 at a high), `max_drawdown_pct` with `peak_date` (the high the worst fall started from), `trough_date` and `recovered_date` (first day back at that high; None while still below), and `current_drawdown_pct`. Same snapshots, flow adjustment and left-out portfolios as `/analytics/risk`, so the two agree; a deposit is not a recovery. Under two daily returns the points are empty and the figures None. Charted on the Risk tab (see "Web views" above).
- **Money-weighted return per window.** Each `standard_windows` row of `/analytics/performance` adds `mwr_pct` and, for the annualised windows, `mwr_annualised_pct` (`performance.window_money_weighted`): the opening value as the stake, each day's net flow (`ΔCost − realised gain`, the same flow the time-weighted chain removes) on its day, the last value to close. It answers "what did my euros earn", so money added late in a rise pulls it below the time-weighted figure. The since-inception IRR of the response (`money_weighted_irr_pct`) is still the one from the real transaction dates and is the more exact of the two for that window. None when the window has no time-weighted figure.
- **Still open from the plan:** a blended benchmark (needs the blend from the owner) and holdings as of a past date.

### Fund constituents and issuer exposure (`portf_manager/services/fund_constituents.py`, schema v50, 2026-12-18)

A fund profile says how a fund splits by region and sector; it cannot say that a world fund is 3% one company. `fund_constituents` stores each held fund's largest holdings with their weight in the fund, so a company held directly and again inside funds shows its whole weight.

- **Source: PDT's X-Ray, nothing else.** PDT already resolves the funds of this portfolio. `refresh_from_pdt` reads `GET /portfolio/holdings` and `GET /x-ray?limit=1` (its `sourceSymbols` are the funds), then per fund `GET /x-ray?filterBySourceSymbolIds[]=<symbolId>&useSourceWeights=1&limit=100`: the fund's holdings, largest first, with weights **in the fund**. The X-Ray takes `limit`/`offset`, not `page`/`perPage`, and at most 100 rows. A fund is matched to the pfm asset through the stored `pdt_symbol_quotes` map, then the ISIN. One request per fund (19 funds, about 5 s). A fund whose request fails keeps its old list. pfm multiplies by its **own** value of the fund, so PDT's prices and cash never enter.
- **`POST /analytics/fund-constituents/refresh?max_age_days=N`** runs it (no-op when every stored list is at most N days old). 400 without `PDT_API_TOKEN`, 502 when PDT cannot be read. Read-only on PDT.
- **`GET /analytics/issuer-exposure?min_pct=0.5`** (`issuer_exposure`): per company `direct_eur`, `via_funds_eur`, `total_eur`, `direct_pct`, `total_pct` and the funds it comes through; `funds` (value, `covered_pct`, `as_of`, `stale` after 45 days), `funds_without`, and `covered_pct` (share of the portfolio attributed to a named company). No outside call.
- **It is a floor.** Only the top 100 of a fund are stored (58% of a developed-world index fund by weight); the rest is reported as uncovered and never spread over the known companies. Everything below the top 100 is under 0.1% of its fund.
- **Only shares count** (`STOCK_KIND = "PdtCommonStock"`). PDT's lists for bond funds hold single bonds and some rows that make no sense (a corporate-bond fund 29% in one government bond); they say nothing about one company's weight and are ignored.
- **A list under 20 rows is not used** (`MIN_ROWS`): PDT returns some funds as their top 10 scaled to 100% (one emerging-markets fund: 42% in one company). Such a fund goes to `funds_without` with the reason, as does a fund with no list.
- **Issuer key:** the ISIN; a row without one is keyed by its name. A direct holding is keyed by `assets.symbol`, which is the ISIN for stocks, and keeps pfm's own name.
- **Caps and allocator** use it through `lookthrough_by_symbol` (see `research-rebalance.md`).
- **MCP:** `issuer_exposure`; `position_caps` gains a "counting funds" line.
- **Not done:** the stress test and the region/sector look-through still use `fund_profiles` only. No web page yet.

### Reconciliation against PDT (`portf_manager/services/pdt_reconcile.py`, 2026-12-18)

Portfolio Dividend Tracker holds a second copy of the ledger (pfm pushes to it, see `imports-exports.md`) and prices it from its own sources, so a difference between the two points at an error in one of them. `GET /analytics/dq/pdt-reconcile` reads PDT's `GET /portfolio/holdings` and compares it with pfm's open positions. It reads on both sides and writes nothing to PDT.

- **Matching:** the stored `pdt_symbol_quotes` map (pfm asset id → PDT symbol quote id, filled by the PDT push) first, the ISIN second. Coins have no ISIN and match only through the map. Synthetic assets (`_pdt_exports_asset` is false, the Mintos pool) are left out, as PDT never gets them. A bond is compared in nominal: PDT counts lots of 100 at a percent-of-par price, so its units are ×100.
- **Flags per row:** `units` for any difference beyond export rounding (relative `1e-6`): units come from the ledgers alone, so this is an error, never noise. `value` from €50, or from 2% when that is at least €5: funds are priced days apart by the two systems, so this is a hint. `pdt_stale` / `pfm_stale` for a price older than 7 days (no pfm price at all counts as stale).
- **Also returned:** `only_in_pfm`, `only_in_pdt`, PDT's `cash` per currency (a negative balance means trades booked without an exchange rate), `totals` over the matched rows, and `summary` (the counts, the symbols with a unit mismatch, the currencies below zero).
- **Values on the pfm side** are quantity × latest stored price × live FX, the same as the exposure report, without its sector lookups (those call Yahoo per stock).
- **Action Items:** each run stores `summary` in `app_settings` (`pdt_reconcile_last`); `check_pdt_reconcile` raises one medium data-quality item per unit mismatch (`pdt_reconcile:units:<symbol>`) from a summary at most 7 days old. The check never calls PDT. Value and stale-price findings raise no item: they are reported, not alarmed.
- **Errors:** 400 without `PDT_API_TOKEN`, 502 when PDT cannot be read. Nothing is stored on a failure, so an outage never clears or raises an item.
- **MCP:** `pdt_reconcile` (flagged rows, strays, cash below zero).

### Reports API (`portf_server/routers/reports.py` + `services/pdf_reports.py`)
- `GET /api/v1/reports/portfolio?sections=networth,performance,diversification,health` — general portfolio-report PDF, `sections` a comma-separated subset (default: all four; unknown value → 400). Gathers data by calling other routers' endpoint functions **directly, in-process**, the same `api_key_info={}` reuse pattern `action_items.py` uses for its checks — `networth.get_networth` + `portfolios.get_holdings` (net worth), `analytics.get_performance`/`get_risk` (performance & risk), `analytics.get_diversification` (fund look-through) — so the PDF can never disagree with the page/endpoint each section summarises.
- **The Portfolio Health section reads `db.cache_get("portf:advisor:all")` only — it never triggers a fresh LLM run.** Running the advisor synchronously inside a PDF request risked the same `proxy_read_timeout` class of failure documented for the Spending AI-suggest batch cap; if nothing is cached yet, the PDF says so and points at the Research page instead of blocking.
- Rendering lives in `portf_manager/services/pdf_reports.py` (`build_portfolio_report_pdf` / `build_tax_report_pdf`, see the Analytics API section above for the tax one) — reportlab, already a project dependency, pure-Python (no system libraries added to the Docker image, unlike e.g. WeasyPrint). One page break per section.
- Web: "Report PDF" button on the Analytics page header opens `#portfolioReportModal` (a section checkbox picker), downloads via the existing `apiClient.downloadBlob()`.

### Snapshot history: self-healing (2026-11-29)

`portfolio_snapshots` (one row a day: value and cost in EUR) feeds TWR, risk
metrics and the Net Worth chart. A day's row is only right for the trades known
when it was written, so a later import or edit of a past trade used to leave
every row after it stale (a copy of the live DB had 362 of 719 days with cost
off by > 1 % and 5 missing days; the stale rows inflated the post-June TWR).

- **Mark.** `Database.create_transaction`, `update_transaction` (old and new
  date), `delete_transaction` and `delete_transactions_by_portfolio` call
  `mark_history_dirty(date)`. A date before today is stored in `app_settings`
  key `history_dirty_from` as `YYYY-MM-DD|<UTC stamp>`; one atomic upsert keeps
  the earlier date and always renews the stamp. A failure is logged and never
  fails the write. Bookings (deposits/withdrawals) don't feed the snapshots,
  so they don't mark. Price edits don't mark either.
- **Repair.** The daily `POST /snapshot` (price cron, 20:00) calls
  `_heal_history`: with a mark it starts `_run_backfill(force=False)` in the
  background (`_start_backfill`, one run at a time). A non-force backfill fills
  missing days and recomputes every day from the mark on. The mark is cleared
  only after a successful run and only if unchanged
  (`clear_history_dirty(raw)` deletes where value = the one read at the
  start), so an edit made during the run, or a failed run, leaves it for the
  next night. `PORTF_HISTORY_AUTOREPAIR=0` turns the trigger off (the unit
  tests set it in `tests/conftest.py`).
- **Check.** `snapshot_history_check` (performance.py) recomputes cost per
  trade date (no prices needed) and compares each stored day; exposed as
  `history` in `/data-freshness`.
- **Full rebuild** (`backfill-snapshots?force=true`, the Net Worth "Rebuild
  history" button) is still the only way to fix history written before the
  mark existed. It rewrites every day with the backfill's prices (stored
  price, then Yahoo close, then last earlier price, else cost).

### Risk, Tax and Stress tabs on the design system (UX round 4, 2026-11-29)

- **Correlation heatmap** ("How your holdings move together", `_loadCorrelationHeatmap` in `pfm_analytics.js`, under the Risk tiles). No Chart.js: a real `<table class="pfm-corr">` (caption, row and column headers, the value in every cell) built by `corrHeatmapHtml(corrTopN(d))`. It shows the **12 largest holdings by value** (`CORR_TOP_N`; API `weights`, or `corrWeightsFromHoldings` from `/portfolios/holdings` on a server without them, else the API order with "N of M shown"), 6 on a phone (`CORR_PHONE_N`, rows and columns past it carry `pfm-corr-x`, column headers become numbers). Axis labels are `corrShortName` (fund noise such as UCITS / ETF / Acc / Index / EUR dropped, the stored case kept so "ASML" stays "ASML", ellipsis at 22); the `title` has full name and symbol. Colour is a stepped diverging scale from tokens: `corrStep` bands |r| by 0.2, `data-s` −4..4, CSS mixes `--viz-1` (move together) or `--viz-2` (move opposite) at 18/32/46/60 % into the grey midpoint `--corr-mid` (|r| < 0.2); cell text is the body colour in light mode and the emphasis colour (white) in dark mode, at least 6:1 on every step in both themes (UX round 5: the dark body grey was 2.9-4.3:1 on the darker blues). Cells use a roving tabindex (arrows, Home, End); hover, tap or focus highlights the row and column headers and writes the pair in full in an `aria-live` line. Beside it: the legend (`corrLegendHtml`) and the three most and least correlated pairs (`corrExtremePairs`). The chartjs-chart-matrix script is no longer loaded.
- **Diversification**: the HHI verdict, the fund-overlap kind and the coverage state are chips (`pfm-chip pfm-tag`, good / warn / bad); the "all funds profiled" line is a muted sentence, not a green alert; the largest holding shows its name first, escaped.
- **Stress test card** (`stressSummaryHtml`): asset types are swatch + `vizTypeLabel`, never the enum; top losers are a table, name first and the symbol muted; a zero loss is not red; the two tables sit side by side at their own width (`.pfm-stress-grid`). The retirement line is `stressRetirementHtml`: verdict chips, "still At risk after the drop" when the verdict does not change (never "at risk → at risk"), and "money lasts until X instead of Y".
- **Historical stress test tab** (`stressResultsHtml`): neutral `anKpiTile` tiles with a tone on the loss, no red-tinted cells, holding name first; the explainer is a muted paragraph, the scenario buttons carry `aria-pressed`, and the custom-range row swaps `d-none`/`d-flex` (it used to show permanently because both were set).
- **Tax tab, one KPI row (UX round 6)**: the year selector ("Tax year", `#anTaxYear`) and one KPI row (`#anTaxKpis`, `taxYearKpiTiles(d, year)`, pure, tested) sit at the top of the tab: realised gains, dividend income (gross), interest income (only when non-zero), savings base, estimated IRPF tax and unrealised gain/loss, all from `GET /analytics/tax-estimate`. The same realised-gains figure used to appear three times (estimate, optimizer, report); now the estimate card is "Realised gains by holding" (the per-holding table and the harvesting pointer), the optimizer shows only its own figures (harvestable losses, est. tax saved, deadline, carry-forward, tax now vs after) and says it starts from the figures at the top, and the detailed report shows only Lots sold and Withholding paid above the lot table (the CSV and PDF keep the realised total and gross dividends). All three endpoints compute realised gains with the same FIFO lots (`_lot_eur_amounts`), so the words "the realised gains at the top of the tab" are exact. No calculation or tax wording changed.
- **Tax tab**: the Tax estimate and the Year-end tax optimizer sit side by side from 1800px (`.pfm-tax-top`), the detailed per-lot report keeps the full row. Every figure is an `anKpiTile` (neutral `kpi-card pfm-kpi-compact`; `data-tone` from `anSignTone` only on a signed figure, so a zero gain and the IRPF estimate stay neutral; "Est. tax saved" is green only when above zero). The harvest list appears once, in the optimizer (tax saved, last buy, 2-month rule chips: Harvestable good, 2-month rule / Blocked warn); the estimate card says how many positions are at a loss and links to it (`taxHarvestPointerHtml`, `#anTaxOptimizerCard`). Holding cells are `anHoldingHtml(name, symbol)`: name first, symbol (often an ISIN) muted. No calculation or tax wording changed.
- Tests: `js/tests/ux4_pages.test.mjs`, `stress.test.mjs`, `yearend.test.mjs`; server `tests/unit/test_correlation_api.py`.
- **Detailed tax report on a phone** (UX round 5): the per-lot table (`.pfm-tax-table`) is a `.pfm-cardtable` below 576px: holding, "Sold", "Qty" and "Held" left; the gain on the first line right (`pfm-m-r1`), "Proceeds" and "Cost" under it. The CCY column is hidden there (the native figures already carry the currency). From 576px the table is unchanged.

## Copy (UX round 6)

The Performance tab's history chart is "Portfolio value over time" (was "Net
Worth Over Time"): it plots invested positions' value and cost from
`/analytics/networth-history`, never cash or manual assets. Section headings
are sentence case ("Dividend income", "Portfolio comparison", "Top payers",
"Fees by broker", "Monthly income (last 12 months)").

**Standard windows lead (2026-11-29, UX round 9; replaces the since-funded
lead).** The owner prefers standards (PRODUCT.md: "Helper views ... are
labelled as extras, never the headline"). The market section of
`performanceCardHtml` is now "Your investments against the market, since
<inception>, time-weighted" and always leads with the **since-inception**
difference from the benchmark, per year when annualised ("−2.5 pts a year
behind the benchmark"), then "You X (Y a year) · <benchmark> Z (W a year), in
EUR". Under it one small table (`.pfm-perf-windows`, as wide as its figures)
lists This year (YTD), 1 year and 3 years (per year): You, Benchmark,
Difference; a window without a figure says why in its row ("Your portfolio
is younger than this window" / "Daily history doesn't cover this window").
The period buttons still drive the rest of the tab; on the card they mark
their row (`table-active`, `aria-current`), and a period outside the set
(1M, 5Y) is appended as a cumulative row (`performanceWindows(d, period)`).
Without `standard_windows` (an older server) the All period's fields stand
in for the since-inception row, so the card never goes blank. "Since most of
the money arrived" (`performanceFundedLine`) appears only inside "More ways
to measure this", worded "Extra view, not a standard window: since <date>
(when most of the money arrived), you ...". `performanceNeedsExplaining`,
`performanceLeadsWithFunded` and `performanceAllTimeLine` were removed. The
Dashboard Return tile never showed a since-funded figure (checked; nothing
changed there). The MCP `performance` tool lists the windows ("Standard
windows (time-weighted, vs benchmark in EUR)"). Tests:
`tests/unit/test_twr_history.py` (`TestStandardWindows`, the endpoint
field), `js/tests/ux6_perf.test.mjs`, `mcp/tests/test_analytics.py`.

## Stress tests, risk tiles and tax labels (UX round 7, 2026-11-29)

- **One place since UX round 9:** both cards are on Analytics › Risk ›
  Stress tests (`#anPaneStress`), Instant shock first, then Historical
  replay; each first line points to the other on the same tab (a link that
  scrolls to `#anStressShockCard` / `#anStressReplayCard`). The Risk &
  Diversification pane (`#anPaneRisk`) no longer loads `loadStressCard`; the
  Stress tests tab loads both. See "Tabs in groups" below.
- **Two stress tests, two questions.** The Risk tab card is "Instant shock"
  (`/analytics/stress`: a preset drop by asset type with funds looked
  through, and the retirement verdict after it). The Stress Test tab's card
  is "Historical replay" (`/analytics/stress-test`: each holding's real
  peak-to-trough return in a past crash). Each card's first line says what
  it answers and links to the other. From 1800px the replay shows a "By
  asset type" panel (`stressByTypeRows` / `stressByTypePanelHtml`, summed
  client-side from `assets[].asset_type`) beside its table.
- **Risk tiles** sit in rows of three (`riskTileColClass`); "Volatility" is
  annualised (sub-line).
- **Tax KPI labels** carry no year or "(EUR)": the year is the sub-line
  ("in 2026"), so the label stays short.

## Tabs in groups (UX round 9, 2026-11-29)

Nine tabs wrapped to two rows at 1440, so the page has a group row
(`#analyticsGroups`, plain buttons, `data-cmdk-skip`) and under it the
original Bootstrap tabs as small pills (`#analyticsTabs.pfm-an-subtabs`):

| Group | Views (pane id) |
|---|---|
| Performance | Performance (`anPanePerformance`) |
| Income | Dividends (`anPaneDividends`), Gain / Loss (`anPaneGainLoss`) |
| Risk | Risk & Diversification (`anPaneRisk`), Stress tests (`anPaneStress`: Instant shock + Historical replay) |
| Costs | Fees & Costs (`anPaneFees`) |
| Tax | Tax (`anPaneTax`) |
| Progress | Progress (`anPaneProgress`) |
| Comparison | Comparison (`anPanePortfolios`) |

`AN_TAB_GROUPS` (pfm_analytics.js) is the one map. Every tab button, id and
pane is unchanged, so `?page=analytics&tab=<pane id>`, `pfmShowTab`, the
palette's "Analytics › <view>" items and Back / Forward work as before: any
shown tab re-syncs the group row (`_syncAnalyticsGroups`), a group button
shows its last-used view (`analyticsGroupTarget`). Tabs of other groups get
`.pfm-tab-off` (display none, not `hidden`/`d-none`, which the palette
skips); a one-view group hides the pill row (`data-an-single`). Arrow keys in
the pill row move only between visible pills (`analyticsSubtabStep`, a
capture listener in front of Bootstrap's). Tests: `js/tests/ux9_ui.test.mjs`.

## Must-know gotchas before editing

- **Looked-through weights are a floor and come from PDT only.** Do not scale a fund's stored list up to 100%, do not count non-share rows, and do not use a list under `MIN_ROWS`. `lookthrough_by_symbol` returns empty without valuing anything when no list is stored, so code that calls it (caps, allocator) makes no FX lookup on a database without lists.

- **PDT reconciliation is read-only and must stay so.** `pdt_reconcile.py` uses only `client.get`. A unit mismatch is the one finding that becomes an Action Item; do not promote value differences (funds are priced on different days) without a per-type tolerance.

- Assets abroad: a negative broker-cash ledger means a deposit was never imported, so it counts as 0 with a warning, makes the accounts block `incomplete`, and is never netted against other accounts (bank balances do net). An unclassified account with nothing in it on the valuation day is ignored, or every empty account would block a clean verdict. Never turn `incomplete` into `no_need`: a missing country or price can only hide value. The thresholds are law, not preferences: check the AEAT rules before changing `THRESHOLD_EUR` or `REFILE_INCREASE_EUR`.

- IRR: `money_weighted_irr` never raises; a flow it cannot solve (a date out of range, an overflow, no sign change) gives `money_weighted_irr_pct: null` plus `money_weighted_irr_reason`, and the card shows "Money-weighted (IRR): —. Not available: <reason>." in "More ways to measure this". Never turn a failed IRR into a 500 or a 0.

- Snapshot history: a new write path for `transactions` must call `db.mark_history_dirty(date)` or history goes stale again; never clear `history_dirty_from` except through `clear_history_dirty(raw)` after a successful backfill. Unpriced held positions count at cost (`price_of` returns None, never 0). Never ask Yahoo for an asset that fails `yahoo_priceable`.
- The Performance card leads with the time-weighted return vs the benchmark for the selected window (`returnHeadline`); the money-weighted block below is lifetime. The Dashboard Return tile must keep using `dashReturnView` so the two never disagree. Benchmark returns go through `benchmark_return_from` and trailing windows through `trailing_start`, or the Risk tile and the 1-year row drift apart again. One lead figure per section and one `<details>` that is never opened by code: put a new framing inside "More ways to measure this", not beside the leads. Keep every return label naming its method (money-weighted / time-weighted); unlabelled "Return" figures with different signs side by side were the critique's top trust issue.

_Area: Analytics, fund look-through, PDF reports. Kept here from the CLAUDE.md feature table._

`/tax-report` converts at transaction-date FX (`_fx_on`); its FIFO lots are in the asset's currency (trades in another currency go through `positions.native_transactions` first), so `proceeds`/`cost_basis`/`gain_loss` match the response `currency` and the EUR legs equal what was paid and received; `/fees` at current FX. `TaxTransaction` internal field names differ from the response keys. Fund region weights come from hand-maintained `benchmarks.json`, never yfinance. `by_currency` ≠ `by_currency_exposure`. `compute_exposure()` backs both `/diversification` and Portfolio Health — don't fork it. The Portfolio Health PDF section reads the cache only, never runs the LLM. Risk metrics come only from `risk_metrics.compute_risk_metrics` (flow-adjusted returns) — never from raw snapshot value changes; snapshots are calendar-daily, so don't annualise with 252. Lifetime return/IRR come only from `performance.compute_performance`. Cost, realised gains and flows convert at **transaction-date** FX (`to_eur_transactions`), value at the valuation day's — a snapshot cost at today's FX turns currency moves into fake flows. Benchmarks are compared in EUR (`to_eur_closes`); beta uses weekly returns; Sharpe/Sortino/alpha subtract €STR (`risk_free.py`, stubbed autouse in tests). Real returns use HICP (`inflation.py`, also stubbed) with no fallback; savings rate/emergency fund count only complete months that have bank imports. Good/bad bands live only in `METRIC_RATINGS` (`pfm_core.js`). `/attribution` gain is `end − start − buys + sells + income` at transaction-date FX for flows and boundary-day FX for values; a boundary with no stored price is valued at cost and flagged `priced: false`, never zero. `GET /analytics/stress` (presets, look-through shocks; sector beats class beats type, currency compounds) is not the older `/stress-test` (historical crises). The Tax tab shows the year's realised gains, income, base and estimate once, in `#anTaxKpis`; do not add them back to the optimizer or report cards. The tax optimizer's maths lives in `services/year_end_tax.py`; carry-forward assumes prior-year losses were declared.
- **Sums of `total_amount` across rows go through `services/fx_convert.amount_eur(tx, fx_on)`** (`fx_on(currency, date)`; `fx_on_for(db, current_rate)` builds one; `fx_convert.fx_on` is the one transaction-date FX lookup behind analytics `_fx_on` and portfolios `_get_fx_rate_on`, with one shared memo). `dividend_income` and `dividend_ttm_enrichment` take a required `fx_on`. `tests/unit/test_fx_sum_guard.py` fails on any new `+= …total_amount…` or `sum(…total_amount…)` in `portf_manager/`/`portf_server/` that does not call `amount_eur(`; a justified per-asset sum goes in its `ALLOWED` map with a one-line reason.
- The broker cash check never compares with the balance-sheet "Broker cash" lines: those are the cash ledger, computed from the same rows as the implied cash. Only a hand-entered figure or a provider `account_valuations.cash` counts. Keep the €50 step in the finding key (`broker_cash.finding_key`); a key without the gap never re-opens a checked finding, and a key built from the threshold would change with every price move.
- Return figures read the daily series only through `perf_scope.performance_series` (never `db.get_snapshots()` plus `daily_realised_gains` directly), or a portfolio marked "leave out of performance" leaks back into one figure and the Risk tile and the 1-year row disagree. A new snapshot writer must also write `record_snapshot_parts` for the same day from the same prices, and a new return figure must take `exclude_portfolio_ids` from that helper's `excluded_ids`. Never let the flag touch net worth, holdings, tax, dividends or Data Quality. Never subtract parts without dropping days whose part is missing (a missing row is "not computed", not zero).
- The Performance card's market headline is the GIPS since-inception comparison plus the standard windows table; a custom window (since funded, or anything new) goes inside "More ways to measure this", labelled as an extra. `standard_windows` is additive: never rename its keys (the web card and the MCP tool read them).
- An Analytics tab is added to `#analyticsTabs` with a `data-an-group` on its `<li>` **and** to `AN_TAB_GROUPS`; a new group also needs a button in `#analyticsGroups`. Never rename a pane id (deep links and saved palette recents use it).
- Keep the stress card titles "Instant shock" and "Historical replay" and their cross-links: two cards titled "Stress test" with different figures read as a contradiction. A KPI label never carries the year or a bracketed unit; put it in `sub`.
- **Current value uses today's FX through `portfolios._get_fx_rate`, inside `@fx_scoped`.** A sudden IRR/total-return dip with no new prices is most likely FX: check the response's `fx_rates`/`fx_stale` first. The Performance card shows `fx_note` under "positions value now" (`fxStaleNoteHtml`, pfm_core.js). Until 2026-11-29 a hard-coded seed rate was served for 30 min after every worker reload.
