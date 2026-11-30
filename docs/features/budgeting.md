# Budgeting

> Moved out of `CLAUDE.md` on 2026-09-25 so it isn't loaded into every session. CLAUDE.md keeps the must-know gotchas and links here; this file is the full reference. "See the X section" means the matching file in `docs/features/`, or CLAUDE.md.

### Budgeting (`portf_server/routers/budgets.py` + `portf_manager/services/budget.py`)

Named, **open-ended** monthly plans with budget-vs-actual variance. A budget's
amounts apply to any month you look at (no year scoping, no valid-from/to);
several budgets coexist as scenarios (base / best case / worst case) and
exactly one carries `is_active`. Nothing here changes `monthly_cashflow`,
Goals or the Wealth Simulator — the budget is deliberately not their data
source. Design: `docs/superpowers/specs/2026-09-03-budgeting-design.md`.

- **Line addressing**: `budget_lines.line_type` + `ref_key` is the same
  discriminator idiom as `spending_transactions`' `transfer_link_type` +
  `transfer_link_id`. `ref_key` holds a **bare spending-category name** (no FK,
  same convention as `spending_transactions.category`) for `income`,
  `spending`, `debt` — and for an `investment` line too, unless it's
  **broker-keyed**, in which case it's a **`portfolio_id` as text**.
- ⚠️ **An `investment` line has two possible keyings, told apart by shape**:
  `budget_service.is_broker_ref(ref_key)` is `str(ref_key).isdigit()`. All
  digits → broker, actual = net Deposit `bookings`. Otherwise → a Spend-rooted
  spending category, actual = that category's **bank outflows**, exactly like a
  spending line. The bank side is the only way to budget a destination pfm
  doesn't track (a pension plan), and the only one that can be reclassified.
  The router rejects an all-digits *category* name on an investment line so the
  two can never collide. `line_uses_category(line_type, ref_key)` is the
  predicate for "resolves against the category tree" — use it, not a
  `line_type != "investment"` check, anywhere coverage is computed
  (`_category_ref_keys`, `covered_by_type`), or a category-keyed investment
  line's category will also surface as unbudgeted *spending*, doubling it. `overrides` is a JSON object of per-month exceptions
  (`{"2026-03": 450.0}`), parsed by the service (`parse_overrides`, tolerant
  of `NULL`/malformed) — never by the DB layer, which passes the text through.
  `link_id` is an optional link on a debt line, display only; `link_type` (`manual` default | `loan`, schema v44) says whether it is a `manual_assets.id` or a `loans.id`.
- `is_active` exclusivity lives in `db.set_active_budget()` (clears every other
  row in the same transaction), **not** in a constraint.
- **Endpoints** — `GET|POST /api/v1/budgets/`, `GET /summary`,
  `GET|PUT|DELETE /{budget_id}`, `POST /{budget_id}/activate`,
  `GET|POST /{budget_id}/lines`, `POST /{budget_id}/lines/bulk`,
  `PUT|DELETE /{budget_id}/lines/{line_id}`,
  `GET /{budget_id}/variance?months=&end_month=`,
  `GET /{budget_id}/seed-proposals?months=`.
- ⚠️ **`GET /summary` must stay registered before `GET /{budget_id}`** —
  FastAPI matches first, so a single-segment route declared after it is
  swallowed as a budget id (same hazard documented for `research.py`'s
  `compare`/`portfolio-analysis`). `/summary` returns the active budget's
  current-month variance, or `null` when there is no active budget; it's the
  one call behind both the Dashboard card and the Action Items check.
- `/variance`, `/summary` and `/seed-proposals` are plain `def` (blocking
  `_fx`, which is the same lazy-import shim of `portfolios._get_fx_rate` that
  `spending.py` uses).
- **`line_type` IS editable on `PUT`; `ref_key` is not.** Reclassifying is the
  lever that keeps money you merely moved out of the spending total — a
  mortgage charge is `debt`, a transfer to a broker or pension is
  `investment`, and only `spending` swells the spending figure. The category is
  unchanged so the coverage space is identical; only the reporting section
  moves. Validation re-runs (an Income category can't become a spending line),
  excluding the line's own `ref_key` so it can't conflict with itself.
  Retargeting a line at a *different* category is still a delete plus a
  create, so the coverage check can't be sidestepped.

**Variance conventions** (all of these are load-bearing):
- Calendar months keyed `YYYY-MM` off `date[:7]`, EUR at **today's** rate,
  transfers excluded — identical to `GET /api/v1/spending/trend`, and the two
  **reconcile to the cent**. That equality is the invariant to re-check after
  touching either surface.
- Investment actuals read net `bookings` (Deposits − Withdrawals) for the
  portfolio, never `spending_transactions` — a bank→broker transfer is already
  `is_transfer=1` on the spending side, so the same euros can't be counted twice.
- **`variance_eur` is signed so positive always means favourable**:
  `planned − actual` for spending/debt (costs are good under plan),
  `actual − planned` for income and investment (earning and contributing are
  good over plan). Every line/section also carries an explicit `favourable`
  bool so no client re-derives the direction. `variance_pct` is `None` when
  nothing was planned.
- **No two category lines on the same branch** in one budget (`Housing` and
  `Housing > Rent` would double-count, since a parent's actual sums its
  children's subtree) — 400 via `coverage_conflict`. On `POST /lines/bulk` the
  check must consider **the rest of the batch**, not just stored lines, or two
  overlapping lines arriving together both pass; the handler builds the
  post-save key set first, then validates each candidate against
  `final_keys - {candidate}`. Bulk also validates the whole batch before
  writing anything.
- An income line's category must sit under the `Income` root, spending/debt
  under `Spend` (`db.get_spending_category_root`) — 400 on mismatch, mirroring
  `PUT /api/v1/spending/{id}`.
- ⚠️ **Unbudgeted actuals are attributed by SIGN, not by tree root.** Filtering
  on the category's root silently drops three real cases: a refund in a Spend
  category (positive but Spend-rooted), a charge in an Income category, and
  anything unfiled — including **`uncategorized`, which exists in a real
  database as a parentless `is_root=0` node with no root at all**. Sign
  attribution is what `/spending/summary` and `/spending/trend` do; this cost a
  real reconciliation bug during implementation and is regression-tested in
  `tests/unit/test_budget_service.py`.
- Uncovered spend rolls up to its **highest ancestor that is neither budgeted
  nor an ancestor of something budgeted** (`budgeted_or_above` +
  `uncovered_rollup_key`). With no lines, everything rolls to the direct
  children of Income/Spend; with a line on `Housing > Rent`, a stray
  `Housing > Utilities` charge reports as `Utilities` (naming the line worth
  adding) rather than as a second, confusing `Housing` row. Unbudgeted totals
  count toward each section's `actual_total` but never its `planned_total`, so
  "under budget" can't be an artifact of leaving spending out of the plan.
- ⚠️ **`net` is a CASH-FLOW figure**: `income − spending − debt − investment`,
  i.e. everything that left the accounts. Reading it as "am I better off?" is
  wrong and is the natural mistake — income minus spending alone can look
  healthy while net is negative, because debt repayments and contributions are
  outflows too. The Overview therefore renders the arithmetic explicitly
  (`#bgNetBreakdown`, from the pure `budgetNetBreakdown(variance)`) rather than
  showing the result alone, and names the part that is still yours
  (`kept` = investment contributions). **`kept` deliberately excludes debt**:
  mortgage principal is money kept too, but a bank statement can't say how much
  of a payment was principal and how much was interest, so it isn't guessed at.
- **A debt line can link to the `manual_assets` liability it repays or to a loan record**, via
  `budget_lines.link_id` + `link_type` (`manual` | `loan`, v44); the variance response resolves it into `link_label` +
  `link_amount_eur` so the Overview can print "against X outstanding" under the
  line, and the Edit tab renders a picker on debt rows only (value `manual:<id>` /
  `loan:<id>`, `parseBudgetLink`). A loan link takes the balance from
  `loans.balance_on` today and adds `link_principal_eur` / `link_interest_eur`,
  the scheduled split of the payment falling in the current month (absent when
  none falls there). This is
  **display only — the balance never enters any total**, for the same
  principal/interest reason. A link pointing at a deleted liability or loan
  degrades to nulls plus `link_broken: true` (the UI says "Linked item no
  longer exists"), never a 500. On `PUT`, `link_id: 0` means "clear the
  link" (an omitted field means "unchanged"), is normalized to NULL and resets
  `link_type` to `manual`. A bulk save without `link_type` keeps the stored one.
- Debt lines share the Spend tree with spending lines, so the **Debt section's
  `unbudgeted` list is always empty by design** — uncovered charges are
  reported once, in the Spending section.
- ⚠️ **A section reports ONE measurement basis, never the sum of two.** As soon
  as a budget holds any category-keyed (bank-side) investment line,
  `compute_budget_variance` sets `bank_basis` and the Investments section's
  broker-side `unbudgeted` list is emptied, flagged by
  `unbudgeted_suppressed: true` on the section (the Overview explains it in a
  table footer row). A bank outflow to a broker and that broker's Deposit are
  the same euros; summing them doubles the total, and broker deposits are
  inflated further by moves between the user's own accounts. Confirmed on real
  data, where the broker-side figure was an order of magnitude larger than the
  bank-side one describing the same money.
- `subtree_names`/`build_children_index` are shared with
  `/spending/categories/breakdown`, which previously carried its own copy of
  the same tree walk. Don't reintroduce a local copy.

**Seeding**: `propose_budget_lines(db, months, fx)` averages the last N
**complete** months (the current partial month is excluded, so a mid-month run
doesn't halve every average) per direct child of Spend/Income, plus one
investment line per portfolio with net deposits. Writes nothing — the UI
reviews and applies via bulk upsert, the same "nothing is written until Apply"
shape as the Spending page's AI category suggestions. Every proposal carries a
`line_type` the review panel lets you change before applying, because
seeding **never guesses** which outflows are really debt or contributions —
that's a judgement about intent, not a pattern in the data.

⚠️ **Transactions can be filed against a tree root directly**, not against one
of its children, and walking only the children misses that money entirely — a
real account had nearly all its income booked straight against `Income`, and
seeding proposed an amount an order of magnitude below the real one. So per root, seeding compares the
root's own direct activity against the sum of its children's and proposes
whichever side holds more; a root line and its child lines can't coexist
(the root covers the whole subtree, so `coverage_conflict` rejects the pair).
A proposed root line's amount is the **whole subtree** total, not the
root-direct rows alone, since that's what the line will actually measure.

**Action Items**: `check_budget_overruns` (`services/action_items.py`) returns
early when `months_without_activity(summary)` is non-empty — with nothing
imported for the month yet every line reads as zero actual, so costs look
heroically under plan and contributions look behind, and flagging that at every
month-start would train the user to ignore the whole category. Otherwise it
emits
`category: "budget"` items — one per line missing plan by both
`BUDGET_OVERRUN_PCT` (10%) and `BUDGET_OVERRUN_EUR` (€50), reading "over
budget" for costs and "behind plan" for contributions (income is skipped;
that's what `check_goals_off_track` is for), plus one low-severity
`budget:unbudgeted` when more than `BUDGET_UNBUDGETED_SHARE` (15%) of the
month's spending falls outside the budget. Silent with no active budget.

**Web**: new top-level "Budget" page under the **Planning** nav section, tabs
Overview / Edit / Scenarios (`#bgTabs`), plus a Dashboard card
(`#dashBudgetCard`, `loadDashboardBudget()`) hidden unless an active budget has
lines. From 1800px the Overview is two columns: income and spending tables on
the left, debt, investments and the monthly chart on the right
(`budgetSectionGroups`, `.bg-split`; see `web-client.md` → UX leftovers). Pure helpers are module-scope and `window.`-exported for the DOM-free
test runner: `budgetRowStatus` (planned-vs-actual classification, direction
aware), `budgetMonthRange`, `expandBudgetLineMonths`, `budgetCoverageConflict`
(client mirror of the server rule, reusing `_isDescendant`),
`budgetMonthsWithoutActivity`, `budgetNetBreakdown`, `_bgRootOf`. The Edit tab's category input is
backed by a breadcrumb `<datalist>` filtered to the root the selected line type
can budget, via the existing `_categoryFullPath`/`_resolveCategoryInput`
helpers.

The Edit tab renders a **type selector per line** (`.bg-line-type` →
`setBudgetLineType`) and the seed-proposal panel one per proposal
(`.bg-seed-type`), because reclassifying is the main thing a user does to a
seeded budget. Both are omitted for a broker-keyed investment line, which can't
become anything else — its actual comes from `bookings`, which no other line
type reads. The investment picker in the add-line form offers brokers and
Spend-rooted categories in two `<optgroup>`s, labelled by how each is measured.

⚠️ **A month with no imported statement reads as zero spend, i.e. gloriously
under budget** — actuals only exist for what's been imported on the Spending
page, so this bites every time you look at the current month before importing
it. `budgetMonthsWithoutActivity(variance)` names those months (no activity in
any section, budgeted or not); the Overview tab renders them as a warning
banner above the tables, and the Dashboard card replaces its net line with an
explanation and **suppresses the per-section variance figure entirely** rather
than showing a flattering green number. Keep that suppression if you touch the
card — a €0-actual month showing a large "under budget" figure is the misleading case
this exists to prevent.

The Overview trend chart plots **spending + debt only**, deliberately
excluding investment contributions: broker deposits are an order of magnitude
larger and lumpier than day-to-day spending (and include moves between your
own accounts), so folding them in buries the comparison the chart exists to
make. This matches the KPI tiles, which are also spending-only; investment
lines still appear in their own section of the variance table.

### Pace, yearly lines, rollover and tiers (2026-11-15, schema v43)

`budget_lines.period` (`monthly` | `yearly`) and `rollover` (0/1) are new; both
are valid only on `spending` and `debt` lines (400 otherwise). Actual totals
are unchanged, so variance still reconciles with `/spending/trend` to the cent.

- ⚠️ **On a yearly line `monthly_amount` stores the YEARLY figure.** Each month
  sets aside a twelfth (`set_aside_eur`; a per-month override replaces the
  twelfth): that is the cash to put aside, not the limit, and `planned_total`
  of such a line is only the set-aside over the window. **The limit is a
  rolling 12 months, with no January reset.** In month m `available_eur` is the
  yearly amount less what the line spent in the 11 months before m, so a bill
  is covered whenever the 12 months ending at it stay within the yearly amount
  (a 1,200 line with one 1,200 bill and nothing in the 11 months before reads
  as covered), and the line is over only when they do not. `carried_eur` is
  `available_eur` less that month's twelfth. For a window, `available_total` is
  set so that the variance is the fund left at the window's **last** month.
  `fund` is `{yearly_amount_eur, window_start, window_end, spent_eur,
  remaining_eur}` for the 12 months ending at the window's last month, and
  `fund_balance_eur` the amount left at each window month. A month of that
  span without imports cannot be known: it counts as nothing spent and a
  warning names it, instead of the zero passing silently.
- **Rollover** (`rollover=1`, spending and debt, monthly lines). What earlier
  months of the same calendar year left over or overspent carries into the
  month: `carried_eur`, `available_eur` per month and `carried_total`. Months
  without imports do not take part (carrying an empty month would invent a
  surplus). **The per-month carry resets in January**, and what was left at the
  end of December is forfeited from those figures.
- ⚠️ **Variance on rollover and fund lines is against `available_total`**, and
  the section and net figures follow. Every other line has `available_total ==
  planned_total`. **Rollover window rule:** `available_total` is the carry into
  the window's first month + the sum of planned over the window, so the window
  variance is `carry in + sum(planned) - sum(actual)`. The January reset only
  changes the per-month `carried_eur`/`available_eur`; it never changes the
  window total, so a December overspend is not hidden by a window that spans
  New Year, and an underspend built inside the window does not vanish.
  Clients must show "available" next to the plan where they differ; the Action
  Item and the MCP/chat output do.
- **Pace** (month in progress only). Each cost line, and the spending section,
  gains `pace`. **Projected month end = actual to date + recurring charges
  still due this month + the line's baseline everyday average x the share of
  the month still to come.** The baseline everyday average is the line's
  category subtree's average monthly spend over the baseline months with
  one-off rows and rows of a recurring series left out: the rule is
  `cashflow_forecast.everyday_outflows` / `baseline_month_list`, shared with the
  forecast. A lump sum paid early in the month is neither extrapolated nor
  counted twice. Without a reliable baseline (fewer than
  `MIN_RELIABLE_BASELINE_MONTHS` = 3 complete months) the month-to-date run rate
  stands in once at least 25 % of the month has elapsed
  (`PACE_MIN_ELAPSED_SHARE`); before that the pace is `status: "too_early"` with
  `projected_month_end_eur` and `projected_over_eur` null, no
  `meaningful_overshoot` and no Action Item. Fields: `elapsed_share`,
  `actual_to_date_eur`, `limit_eur` (the line's available amount), `method`
  (`baseline` | `run_rate` | `month_complete` | null), `baseline_everyday_eur`,
  `baseline_months`, `expected_recurring_remaining_eur` (per account after its
  own last import; a series marked cancelled or paid elsewhere adds nothing), `everyday_remaining_eur`, `projected_month_end_eur`,
  `projected_over_eur`, `months_with_activity` and `status`: `over` (more than
  the limit is already spent), `at_risk` (projected past the limit by both 50
  EUR and 10 %, the overrun check's thresholds), `on_track`, `irregular` or
  `too_early`. **Lumpy lines.** A line with a reliable baseline of at least 6
  months whose categories had everyday spending in at most a third of those
  months (and at least one) is `irregular` (`method: "irregular"`): no
  everyday average is added, the projection is actual to date plus recurring
  charges still due, `meaningful_overshoot` is false and no Action Item is
  raised; more than the limit already spent is still `over`. The activity count
  is `count_active_months`, the same one the yearly suggestion uses, and the
  rule is `is_lumpy`. The section-level pace is unchanged. **The elapsed share
  and the baseline months are measured to the earliest last-import date over
  the accounts that have rows in the window** (see `spending.md`), not to
  today and not to the freshest account. **No pace for a month with nothing
  imported** (zero spent would read as on track). The pace is an estimate; say
  so wherever it is shown, and never print a figure for `too_early`.
- **Tiers.** Spending and debt lines carry `tier` (the category's inherited
  essentiality; null for broker-keyed or non-category lines, `unclassified`
  stays unclassified), unbudgeted spending rows too, and the spending section
  has `tier_totals` (`planned_eur`/`actual_eur` per tier; the actuals add up
  to the section's `actual_total`).
- **Action Item:** `budget:pace:<line_id>:<YYYY-MM>` ("On pace to exceed"),
  low severity, one per line and month, never together with the
  `budget:line:<id>` overrun item of the same line. See `action-items.md`.
- The response also has `data_through` (the earliest last-import date over the
  accounts with rows in the window) and `warnings`. MCP `budget_summary` and the chat's `get_household_finances`
  print available totals, the fund, the carry, the pace (or "too early") and
  the data-through date. Web: `web-client.md` → Cost control.

### Seed suggestions: yearly and carry-over (2026-11-17)

`GET /budgets/{id}/seed-proposals` (`budget.propose_budget_lines`, writes
nothing) keeps its fields. For **spending** lines it adds, over the last 12
complete months with imports (one-off rows and transfers out). A month is
complete by the data-through rule the forecast baseline uses: it must end on or
before the earliest last import over the accounts that have rows in the window:
`months_with_activity`, `suggested_period`, `suggested_amount`,
`suggested_rollover` and `reason`.

- `yearly` when the category had spending in at most 4 of those months, or its
  two largest months hold at least 70% of the total; `suggested_amount` is the
  12-month total rounded up to the next 10 (**the YEARLY figure**, as the line
  stores it). Otherwise `monthly`, amount as before.
- `suggested_rollover: true` for a monthly suggestion with activity in at least
  6 months and a coefficient of variation above 0.5, unless the category's
  essentiality (own or inherited) is `fixed`.
- Fewer than 6 complete months with imports: every suggestion stays `monthly`
  and `reason` says the history is too short.
- With a budget, a category that already has a line carries `existing_line_id`
  and `change` (`to_yearly`, `add_rollover` or null). Applying a change uses the
  existing bulk and line `PUT` endpoints; the proposal itself changes nothing.

### Colour meaning on the Budget page (2026-11-29)

Neutral by default; colour only where it means something. From a design
critique that found the page "a wall of red".

- **Line bars** (`_bgProgressBar`, pure part `budgetBarSegments(planned,
  actual, favourableWhenUnder)`): a neutral fill (`--viz-neutral`) up to plan
  and a separate segment for anything past it. The bar scales to the larger of
  plan and actual, so the boundary between the two parts is the plan. The
  segment past plan is red (`--pfm-neg`) for costs and green (`--pfm-pos`) for
  income/contributions; under plan nothing is coloured. A cost with nothing
  planned is all red segment. The label (`"125% of plan, 25% past it"`) is the
  bar's `title` and `aria-label`. Used by the Overview table and the Dashboard
  "Budget this month" block. `budgetRowStatus` is kept (tested) but no longer
  drives a colour.
- **Monthly chart** (`_renderBgTrendChart`, pure part `budgetTrendSplit`):
  stacked bars "Spent within plan" (neutral) + "Over plan" (red, only the part
  above that month's plan), planned spend a dashed `--viz-1` line in its own
  stack (`stack: 'plan'`) so it is not added on top. The tooltip footer gives
  the month's total actual.
- **Pace chips** (`CC_PACE_STATUS`): On track / Too early / Irregular are a
  neutral `.pfm-chip`; At risk is amber (`.pfm-chip-warn`); Over is red
  (`.pfm-chip-bad`). All 12px (`.pfm-tag`), AA in both themes.
- **Variance vs pace:** the variance covers the whole selected period, the pace
  only the month in progress, so a line can be over for six months yet on track
  this month. Since UX round 10 a group header row says "This month" over the
  pace column (headed "Pace") and "Last N months" over the rest; the phone
  row says "This month:", and both headers carry a title naming the period.
- **Tags:** essentiality (`tierBadgeHtml`) is a neutral text chip, no dot
  and no border (UX round 8: its viz green / amber dot read as a verdict next
  to the green/red variance and amber/red pace chips; the coloured swatches
  stay in the tier legend under the Spending section and the tiers chart); "yearly", "carry over" and
  "not budgeted" are neutral `.pfm-chip pfm-tag` (no more white on cyan).
- CSS for all of this sits in one block at the end of `styles.css`
  ("Budget & Spending colour meaning").

## Line tables on phones (2026-11-29)

Below 576px each Overview section table (`.bg-line-table`) is a
`.pfm-cardtable`: the line cell (name, tags, notes, the "This month:" pace
row and the bar) on the left, and "Plan", "Actual" and the variance stacked on
the right, each figure with its own muted label (`data-m-label`). The % column
is hidden and its value folds into the variance cell (`pfm-m-only`), so nothing
is clipped at 390px. Unbudgeted rows show only "Actual". From 576px the table
is unchanged. Budget type tags, "Active" and the seed "Suggested: yearly" /
"Already budgeted" tags are chips (`pfmTag`). See `web-client.md`, UX round 4.

## Copy and the variance % (UX round 6, 2026-11-29)

- The desktop "This month" column reads "heading for €x" under the pace badge
  (`paceMeta(pace).heading`), and the phone line "heading for €x of €y"
  (`short`); no bare arrow. "Too early" has no heading.
- The variance % goes through `budgetVariancePctText(pct, plan)`: hidden when
  the line's plan (`budgetLinePlan`, available when it carries over) is under
  **€10** (`BUDGET_PCT_MIN_PLAN_EUR`: €40 against a €1 plan read "+3,900%"),
  and capped at **±999%** (`BUDGET_PCT_CAP`, shown as ">999%" / "<−999%").
  The euro variance is always shown; only the % display changes.

## Active chip and the % cap (UX round 7, 2026-11-29)

- The active budget shows a neutral "Active" chip (`#bgActiveChip`);
  "Make active" is shown only for another budget (it used to be a disabled
  outline button reading "Active").
- The capped variance reads "> 999%" / "< −999%" with a no-break space, so
  "<−" is never read as an arrow; other negative % use the true minus.

## Failure states and tags (UX round 8, 2026-11-29)

- When the budgets list fails, the picker reads "Not loaded" and is disabled,
  and "Make active" and the Active chip are hidden (`_bgBudgetControlsOff`);
  with no budget at all the button is hidden too. A failed variance leaves
  the four tiles at a dash with no tone; a failed Edit-tab list (lines,
  categories, brokers) shows its card error in the lines table and keeps the
  Overview figures that did load.
- Over plan stays red and at risk amber on every row: only the tier tag went
  neutral (owner decision: overspend is an alarm).
- The trend chart's months read "Jun 2026" (`monthKeyLabel`; `.map(monthKeyLabel)`
  passed the index as the short flag).

## Two periods in one row (UX round 10, 2026-11-29)

A row's bar and variance cover the period selected (e.g. 6 months), its pace
only the month in progress, so a line far over plan could read "On track".
Now:

- **Period status:** a cost line (`favourable_when_under`) more than €1 over
  its available plan for the period gets a red "Over plan" chip by its name
  (`budgetLineOverspend`, `budgetLineOverPlan`, `BUDGET_OVER_PLAN_MIN_EUR`).
  Income and contributions never get it.
- **Order:** over-plan lines come first in each section, largest overspend
  first; the rest keep their order (`budgetLinesOverFirst`). The table has no
  sort control, so this is the order.
- **Headers:** a group header row names the periods: `budgetPeriodLabel(n)`
  ("Last 6 months" / "This month") over Line … %, and "This month" over the
  pace column (now headed "Pace").
- **Month block:** "This month: heading for €x · <pace chip>"
  (`budgetMonthBlock(pace)`, too-early and irregular lines use their short
  line). On a phone it is its own full-width cell (`td.bg-month-cell`,
  `d-sm-none`, `grid-column: 1 / -1`) under the period figures; between 576
  and 767px it stays a line in the name cell.
- Tests: `web_client/js/tests/r10_board.test.mjs`.

## Must-know gotchas before editing

"Add a budget line" (`#bgAddLineForm`) and "Create a budget" (`#bgCreateForm`) are real forms: Enter submits, the handlers are wired to `submit` (not the buttons' `click`, which would run twice). A missing category/broker, amount or name is an inline field message (`pfmSetFieldError`); amount fields are `data-pfm-num` text fields read through the shared parser (web-client.md, "Forms").

Variance % text comes only from `budgetVariancePctText` (threshold and cap above).

_Area: Budgeting. Kept here from the CLAUDE.md feature table._

`GET /summary` must stay before `/{budget_id}`. Positive variance always means favourable. Attribute unbudgeted actuals by SIGN, not tree root. Budget and `/spending/trend` must reconcile to the cent. An all-digits investment `ref_key` is a broker — use `line_uses_category()`. `net` is cash flow, not "better off". Never show a flattering variance for a month with nothing imported. On a yearly line `monthly_amount` is the YEARLY figure and `planned_total` only the set-aside; its limit is a rolling 12 months (yearly amount less the 11 months before, no January reset). Variance on fund/rollover lines is against `available_total`; a rollover window total is carry-in + planned - actual and the January reset only touches the per-month carry. Pace = actual + recurring still due + baseline everyday average x share of month left (`cashflow_forecast.everyday_outflows`, not a run rate); without a baseline it is a run rate from 25% of the month, else `too_early` (null projection, no Action Item). It exists only for a month with imports and is an estimate. Seed proposals only suggest `yearly`/rollover (`existing_line_id` + `change`) and write nothing; a suggested yearly `suggested_amount` is the YEARLY figure. A lumpy line (everyday spending in at most a third of a 6+ month baseline) has pace status `irregular`: no everyday average, no Action Item. Bar and chart colour means "past plan" only: never colour a whole bar by status (use `budgetBarSegments`), and keep the pace column labelled as this month, since variance and pace cover different periods. A new column in the Overview line tables needs a `pfm-m-*` class (or `pfm-m-hide`) for the phone card; the line cell spans three card rows (`pfm-m-span3`), one per right-hand figure. The Overview KPI tiles are kpi-cards: only the Spending variance tile takes `data-tone` (`budgetVarianceTile`, with "under plan" / "over plan" in the subline); Net cash flow shows the actual figure with "Plan ±€A · €B better/worse than plan" (`budgetNetTileHtml`) and stays neutral. Never put `_bgVarianceCell`'s coloured span inside a tile.
