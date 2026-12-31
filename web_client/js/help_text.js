// Centralized help text for the Portfolio Manager web client.
// Loaded BEFORE the app scripts (pfm_core/pages/analytics/features) so its globals are available when pages render.

// Short metric explanations for tooltips (data-bs-toggle="tooltip" title=...).
window.METRIC_HELP = {
  utCost12: "The 12 months up to the last one your bills cover in full. Each bill is spread evenly over its days, so a bill from mid-month to mid-month counts in both.",
  utUnitCost: "The whole bill divided by what you used: tariff, fixed costs, taxes and extras. It goes up when you use less, because the fixed costs are spread over fewer units.",
  loanLtv: "Loan-to-value: the loan balance as a share of the value of your property assets on Net Worth. Lower is safer; the property value is only as fresh as its 'as of' date.",
  loanEquity: "Property value less the loan balance. Only as good as the property value you entered.",
  loanPaidToDate: "Principal and interest paid since the loan started, rebuilt from the rate history plus the schedule from the recorded balance. Only shown when the history makes it complete.",
  loanRateHistory: "The rates the loan had before its recorded balance. Each one recalculates the payment over the remaining term. The first covers any time before it.",
  loanBorrowed: "The loan's original amount, and how much of it is paid off: the amount borrowed less the balance today.",
  loanInterestLeft: "Interest still to pay until the last scheduled payment, if the rate stays as entered.",
  irr: "Money-Weighted IRR: the yearly interest rate that makes all your purchases, sales, dividends and today's value balance out — the return you earned on your money, including the effect of when you added it. Source: CFA Institute, GIPS 2020 (money-weighted return).",
  totalReturn: "Total Return: total gain (price changes on what you hold, gains on what you sold, dividends and interest) divided by everything you've spent on purchases, all in EUR at the rates on the day. Lifetime, not annualised.",
  totalGain: "Total Gain: unrealised gain on what you hold + realised gain on what you sold + dividends and interest received, in EUR. Costs paid on trades are already inside the purchase and sale amounts; ongoing fund fees are inside the fund's price.",
  annualisedTwr: "Time-weighted return per year since your first trade: daily returns chained with deposits and purchases taken out, so it measures the investments rather than when you added money. This is the figure to compare with a benchmark or a fund's published return. Source: CFA Institute, GIPS 2020.",
  periodReturn: "Period Return: time-weighted return over the selected window from daily snapshots — purchases and sales don't count as gains or losses. Source: CFA Institute, GIPS 2020.",
  attribution: "What drove the return: each position's gain in the window = value at the end − value at the start − purchases + sales + dividends and interest, so money you add is never counted as a gain. The % in the header is the gain on start value, a simple Dietz: gain divided by the start value plus half the net money invested. It is not the time-weighted return in the Performance windows table, so the two YTD figures differ by design. A * marks a position valued at cost at a boundary because no price was stored.",
  ownAccounts: "My own accounts: text that identifies you or your own standing orders in a bank description, so a payment to an account you did not import is still treated as a move between your accounts rather than spending. Put here: your own name as the bank prints it, labels of your own standing orders. Do not put here: a partner's name, a generic bank word such as 'transfer' or 'transferencia', or a tax id that also appears on tax payments, because every row containing it would be marked. Removing an entry does not unmark rows already marked.",
  capLookthrough: "Counting funds: the stock's own weight plus the part of it held inside your funds. Only each fund's largest holdings are known, so it is a minimum. The 5% cap and its trim signal stay on the direct weight; the Next-euro allocator proposes no more of a stock once it reaches the 'counting funds' limit, unless the stock has its own higher cap.",
  issuerExposure: "Largest companies counting funds: what you hold of each company directly plus what your funds hold of it, as a % of the portfolio. Fund lists come from Portfolio Dividend Tracker and cover only each fund's largest holdings, so every figure is a minimum.",
  mwrWindow: "On your money: the money-weighted return over the same window. It counts when you added or withdrew money, so it answers 'what did my euros earn'. The 'You' column (time-weighted) ignores timing and is the one to compare with the benchmark.",
  drawdownChart: "Drawdown: how far the portfolio is below its highest point so far, day by day, measured on returns (deposits and withdrawals don't count). 0% means a new high.",
  gainSplit: "Gain against the euros you paid, on positions you still hold: the part from the price moving in the asset's own currency, the part from the exchange rate since you bought, and the buying costs.",
  positionCaps: "Position caps: the most a symbol, a sector or an asset type may weigh in the portfolio, as a % of total value. Headroom is how much more you could add before the cap (negative = over it). Near = less than 2 percentage points of headroom, breached = over it. A 'default stock cap' row is the allocator's built-in limit for a stock without its own cap. The Next-euro allocator respects these caps.",
  stressTest: "Stress test: applies a preset shock to today's holdings (funds are looked through into equity, bond and sector slices) and shows the loss, the net worth before and after, and the retirement verdict recomputed with the smaller pot. Funds without a profile are assumed to be all equity. It is a what-if on current values, not a forecast.",
  taxDeadline: "Year-end tax planning: days left until 31 December to realise losses. Carry-forward losses from the previous four years offset gains first. 'Tax saved' per candidate is the marginal IRPF saving of selling that position at a loss. A position bought in the last 2 months (or 1 year for unlisted funds) cannot be harvested: the loss is disallowed.",
  researchCalibration: "Calibrated fair value: your past research reports are scored against what the price did. The shrink factor is realised return divided by implied return (0.1 to 1.0); the calibrated fair value moves the stored fair value that fraction of the way from today's price. Hit rate is how often the direction was right. Based on the report's confidence bucket when it has at least 5 scored reports, else all reports. Small samples say little.",
  researchScorecard: "Research scorecard: each stored report is checked against what the price did afterwards, at two points. 'At horizon' is the report's own horizon (default 12 months) after it was written. 'At next report' is the date the next report for the same symbol was written. Direction hit: BUY needs a rise, SELL a fall, HOLD a move within 10%. Target error is (price - fair value) / fair value. Reached target: the price touched the fair value at some point in between. Reports still before their horizon are pending and show the return so far. Manual notes with a fair value count too. Small samples say little.",
  hhi: "Herfindahl Index (HHI): concentration score 0–10000. Above 2500 = concentrated, below 1500 = well diversified.",
  sharpe: "Sharpe Ratio: yearly return above the risk-free rate (the euro overnight rate, €STR), divided by volatility — how much extra return each unit of swing earned. The bands are a common rule of thumb, not an official scale. Source: W. F. Sharpe, 'The Sharpe Ratio', Journal of Portfolio Management, 1994.",
  inception:     "Inception Date: date of your first transaction — where lifetime returns start.",
  sortino:       "Sortino Ratio: like Sharpe, but the denominator only counts swings below the risk-free rate (the downside deviation), so upside jumps aren't treated as risk. The bands are a rule of thumb. Source: F. Sortino & L. Price, 'Performance Measurement in a Downside Risk Framework', Journal of Investing, 1994.",
  calmar:        "Calmar Ratio: annualised return ÷ the size of the worst drop. Above 1 means a typical year earns more than the worst fall cost. The original definition uses 36 months; here it uses the selected window, so treat a 1-year figure as indicative. Source: T. Young, 'Calmar Ratio: A Smoother Tool', Futures, 1991.",
  beta:          "Beta: how much the portfolio tends to move when the benchmark moves, both in EUR. 1.0 = moves with it; above 1 swings more; below 1 swings less. Measured on weekly returns, because daily returns of markets that close at different hours don't line up.",
  alpha:         "Alpha: yearly return above what the portfolio's beta and the benchmark would predict, after the risk-free rate (Jensen's alpha). Positive = beat the market-risk-adjusted expectation. Source: M. Jensen, Journal of Finance, 1968.",
  volatility: "Volatility: annualised standard deviation of daily returns — how much the portfolio value swings. The SRI class is the EU's 1–7 risk scale printed on every fund's key information document (KID), by volatility band; the official class uses 5 years of returns, so this is an indication. Source: Commission Delegated Regulation (EU) 2017/653, Annex II.",
  maxDrawdown: "Max Drawdown: largest peak-to-trough drop over the window, measured on returns (buys and sells don't count as rises or drops).",
  currentDrawdown: "Current Drawdown: how far the portfolio sits below its highest point in the window, measured on returns (buys and sells don't count).",
  vsBenchmark: "Return vs benchmark: your time-weighted return over the window minus the benchmark's return over the same days, in percentage points.",
  riskReturns: "All risk metrics use flow-adjusted (time-weighted) daily returns: money you put in or take out, and trades imported later, are not counted as gains or losses.",
  fairValue: "Fair Value: an estimate of intrinsic worth from fundamentals + an LLM analyst. Compare to current price.",
  yieldOnCost: "Yield on Cost: trailing-12-month dividends from a position divided by what you paid for it.",
  feeDrag: "Fee Drag: total fees paid as a percentage of the amount invested — how much costs eat your capital.",
  ongoingCharges: "Ongoing charges (TER): the fund's yearly running cost as a percentage of its value, the 'ongoing charges' figure on the UCITS key investor document (KIID). It is taken out of the fund's price, so it never appears as a transaction. Set it per fund in the fund profile; funds without one are left out of the average.",
  reductionInYield: "Reduction in yield (RIY): how many percentage points per year the charges take off the return over the horizon, the way the EU PRIIPs key information document shows costs (Delegated Regulation (EU) 2017/653). Here it covers ongoing charges only, on an assumed gross return of 5% a year - an assumption for comparison, not a forecast.",
  marketGrowth: "Market growth: current value minus the money you put in (purchases minus sale proceeds), as a share of that money. Early on most of a portfolio is your own savings; over decades growth should take over. Dividends and interest paid out to cash are shown separately.",
  realReturn: "Real return: your money-weighted return per year (IRR) after Spanish inflation, using (1 + IRR) ÷ (1 + inflation) − 1. This is the growth in what your money can buy — what matters for a pension 20 years out. Inflation: HICP Spain (Eurostat, via the ECB). The bands are a rule of thumb.",
  nw_source: "Source: where this number comes from. Positions are your tracked holdings at the latest price; Broker cash is the cash ledger of a broker; Account API is the value an account reports itself (Indexa); Bank statement is the balance on your latest imported statement; Deposit is a fixed deposit principal; Loan schedule is the balance computed from the loan's terms; Manual is a figure you typed in.",
  nw_stale: "Stale: this figure is older than its freshness limit (positions 4 days, account API 7, bank statement 45, broker cash 60, cash and bank accounts typed by hand 90, property 365, other manual items 180). It is still counted; update it to trust the total.",
  nw_financial_assets: "Financial assets: cash + fixed deposits + investments (positions, account API values, pensions, external investments). Property and other assets are excluded. Not the Dashboard's Total value, which is only your positions plus cash. This is the pot a retirement plan can draw on, since a home you live in does not pay for groceries.",
  rt_verdict: "Retirement verdict: On track means the money lasts to your planning horizon age in the base case. Short means it runs out, but more than ten years after you stop working. At risk means it runs out sooner. The pessimistic line repeats the test with a lower real return.",
  ne_deployable: "Deployable: liquid cash minus the tax reserve (IVA and IRPF still owed on work income) minus the emergency buffer target. Only this part is proposed for investing.",
  ne_buffer: "Emergency buffer: liquid cash minus the tax reserve, measured in months of your average monthly spending (Social Security included). Below the minimum it is rebuilt first; between minimum and target it is topped up; above the maximum the excess is idle cash. The Emergency fund tile counts the same cash before the tax reserve, so it reads more months.",
  ne_tax_reserve: "Tax reserve: IVA and IRPF accrued on work income for quarters that are not yet paid, kept out of the deployable amount.",
  ne_reasons: "Reasons: why each line was chosen (bucket gap to target, cheapest fund, portfolio, caps). The runner-up is the next-best option and why it lost.",
  rt_sustainable: "Sustainable spend: the constant total monthly spend, in today's euros, that your pot and your pensions together can fund from retirement to the horizon age (pensions are included in the figure). The gap is your spending target minus this figure; a negative gap is a surplus.",
  rt_extra_saving: "Save more: the extra amount you would need to put aside every month from today until retirement for the money to last to the horizon age. If no amount of saving is enough, the card says so.",
  rt_before_tax: "Before tax: the screen does not model tax on withdrawals beyond the single withdrawal tax percentage in the plan settings (0 by default), so real spending power will be lower.",
  emergencyFund: "Emergency fund: cash in your bank accounts (and cash entered on Net Worth) divided by your average monthly spending over the last imported months. The usual guideline is 3–6 months; with freelance income, aim for the top of that range before investing more. A rule of thumb, not an official threshold. It counts all your cash; the Next euro \"buffer\" first sets aside the tax still owed, so it reads fewer months.",
  savingsRate: "Savings rate: (income − spending) ÷ income over the last 12 complete months that have imported bank statements, transfers between your own accounts left out. 20% is the savings share of the 50/30/20 rule (E. Warren & A. Warren Tyagi, All Your Worth, 2005). A rule of thumb.",
  calendarYears: "Year by year: the time-weighted return of each calendar year (CFA Institute, GIPS 2020), next to the benchmark in EUR and Spanish inflation over the same months. 'part' marks a year that started late or is still running.",
  latentTax: "If you sold everything today: the extra IRPF savings-base tax this year (19–28%) on your unrealised gains, on top of what this year's sales and dividends already owe; net losses would lower it. Fund gains can be moved to another fund by traspaso without paying tax. Average-cost estimate, not tax advice.",
  benchmark: "Benchmark: a market index measured in EUR over the same days. Choose one with dividends reinvested (an accumulating ETF such as VWCE or IWDA): a price-only index like the S&P 500 leaves out about 1.5–2%/yr of dividends, which flatters the comparison.",
  netWorth: "Net worth: everything you own (positions, cash, deposits, property and other assets) minus loans and other debts, in EUR at current FX rates.",
  positionsValue: "Positions value: what the positions you hold are worth now (held shares × latest price, in EUR). Cash is not included; Invested is what you paid for the same positions.",
  invested: "Invested: cost basis of your currently-held positions (what you paid, in EUR).",
  savingsBase: "Savings Base (base del ahorro): the Spanish IRPF income category for investment income — realised capital gains plus dividends. Taxed on a progressive scale (19/21/23/27/28%), separate from your salary.",
  realisedGain: "Realised gain/loss: profit or loss actually locked in by selling, using FIFO cost basis. Only realised gains are taxed.",
  unrealisedGain: "Unrealised gain/loss: paper profit on positions you still hold (current value − cost basis). Not taxed until you sell.",
  taxEstimate: "Estimated Tax: progressive IRPF savings-base brackets applied to this year's realised gains + dividends. An estimate, not tax advice.",
  foreignAssets: "Assets abroad (Modelo 720 / 721): what you hold in accounts outside Spain on 31 December, per block. Above €50,000 in a block the informative return is due between 1 January and 31 March: Modelo 720 for accounts (also when the Q4 average balance is above €50,000) and for securities and funds, Modelo 721 for crypto. Once filed, a block is filed again only after it grows by more than €20,000. 'Abroad' is the country you set on each broker or account, never guessed from an ISIN. Incomplete means an account has no country or a holding has no price for that day. Informational only.",
  taxHarvest: "Tax-Loss Harvesting: positions currently at an unrealised loss. Selling them would realise a loss that offsets taxable gains (watch the 2-month wash-sale rule).",
  snapshots: "Snapshots: a daily record of your portfolio's total value and cost, saved by the price cron. Risk and period-return charts are built from these, so history starts when snapshots began.",
  diversification: "Diversification: your holdings grouped by asset class, region, sector, country, currency and asset type. Direct holdings use Yahoo Finance fundamentals; fund and ETF positions are looked through using each fund's stored profile (benchmark index weights, or entered by hand) since Yahoo Finance has no geography for funds. Concentration (HHI) measures how lopsided the mix is.",
  pnl: "Gain/loss: current value minus cost basis, in euros. Unrealised while you still hold the position.",
  pnlPct: "Gain/loss %: current value minus cost basis, as a percentage of cost basis.",
  budgetPlanned: "Planned: what the selected budget says you intended for the period — each line's monthly amount, plus any per-month overrides.",
  budgetActual: "Actual: what really happened, from imported bank statements (spending and income) and broker deposits (contributions), excluding transfers between your own accounts.",
  budgetVariance: "Variance: planned minus actual, signed so positive is always the good direction — under budget on a cost, above plan on income or a contribution.",
  budgetUnbudgeted: "Not budgeted: real spending in categories your budget has no line for. Counted in the actual total, so \"under budget\" can't be an artifact of leaving half your spending out of the plan.",
  costCompare: "Month vs normal: one month's spending per category (or merchant) against the average of up to the 6 complete months before it that have imported statements, and against the same month a year earlier. Rows marked one-off still count in the month's actual but are left out of the normal. Only a complete month is compared: a month in progress, a month the imported data stops short of, or a month with nothing imported shows no deltas, because comparing part of a month with a full average would flatter it. Money moved to Invest or House purchase is shown apart, not as spending.",
  costAnomalies: "Unusual charges: a charge far above what that merchant usually bills, a large first charge from a new merchant, a category whose complete-month total is well above its normal, or the same merchant and amount twice within a few days. Deterministic rules, no AI. 'Mark one-off' keeps the row in your totals but stops it counting as normal; 'Dismiss' records it as checked (the same follow-up state as Action Items).",
  costTiers: "Fixed, flexible, optional: monthly spending split by the essentiality you set on each category (Categories tab). A category with no level, and none inherited from its parent, stays 'unclassified' rather than guessed. Money moved to Invest or House purchase is not spending and is left out. Months with no imported statement show no bar, not a zero.",
  oneOff: "One-off: a single unusual payment (a repair, a trip, an annual bill) you do not expect to repeat. It still counts in every total and in the budget's actuals, but it is left out of averages and baselines: the comparison's normal, anomaly detection, budget seeding and the cash-flow forecast.",
  plannedItems: "Planned: one-off expenses, savings or income you know are coming (a trip, a repair, a bonus). Each is placed once, on its date, in the forecast and never enters an average. Overdue means its date is before the date your bank data runs to: mark it done (it is now in your statements) or move the date, otherwise it is not projected. Done items stay in the list but leave the forecast.",
  forecastWhatIf: "What if: add one unsaved amount in a month and see the lowest projected balance with and without it, the month it happens and whether it takes the balance below zero. Nothing is saved; press Clear to go back. If the forecast has no starting balance the answer reads 'not available'.",
  forecastTax: "Estimated quarterly tax: the IVA and IRPF still to pay, worked out from your work income with the percentages in Settings > Allocator. 'Accrued so far' is what the quarter has built up; 'Average of past quarters' is used for quarters that have not started. It is an estimate for planning cash, not a tax return, and it needs the work-income merchants to be ticked in the allocator settings.",
  uncategorizedQueue: "To classify: bank rows with no category, grouped by merchant with the biggest money first. Pick a category and Apply files the whole group in one step; tick 'Also add a rule' (and edit the text to match) so the next import files it by itself. Transfers are not listed, and a category must fit the direction of the money (a Spend category for money out).",
  spendingYear: "Year against last year, like for like: only months that are complete and have imported statements in both years are added up, on both sides. For a year in progress the previous year is cut to the same months and its full total is shown next to it. A month with no imports is unknown, not zero. One-off payments count in the totals and are listed apart; money moved to Invest or House purchase is shown as saved, not spent.",
  dashNetWorth: "Net worth: the big figure is live, worked out now from today's prices and balances, the same total as the Net Worth page (investments, cash, property and other assets, less debts). The change below it and the chart come from the stored daily snapshots, so they end at the latest snapshot; the last point can differ from the live figure by today's moves. One snapshot is stored a day; the history starts at the first snapshot and is not backfilled.",
  dashCashflow: "Coming up: your bank balance at the latest import, the projected balance at month end and the lowest month-end balance over the next three months, then everything dated in the next 30 days in one list. The balances are an estimate from past averages and recurring charges; they cover bank accounts only, not brokers.",
  dashUpcoming: "Dated, next 30 days: what is dated in the next 30 days, in one list: recurring bills on their expected dates, your planned items, the estimated quarterly tax and journal decisions due for review. Bills start at the latest bank import, because a charge after that date has not been seen yet. Amounts are estimates from past charges.",
  dashMonthClose: "Month close: where last month's close stands. The checks that still need a look are listed; the figures are that month's income, spending, savings and net. Closing is a mark, not a lock, and is done on the Budget page.",
  dashLoans: "Loans: what you still owe on each loan, the share of the original amount repaid, the monthly payment and the end date, from the loan details you entered on the Net Worth page.",
  dashSubscriptions: "Subscriptions: recurring charges detected in your bank statements, with what they cost per month and per year and the most expensive ones. A series you marked cancelled or paid elsewhere is left out. 'Missed' means a charge was due and no statement shows it.",
  dashMovers: "Latest movers: the positions whose latest price change moved your portfolio most, in euros, measured between each asset's last two stored prices. That is one day for most assets and longer over a weekend. Positions with a single or an old price are left out.",
  thisWeek: "This week: the open Action Items with a date in the next 7 days (a deadline, a review that has come due), soonest first. It never repeats what Needs attention lists. Everything else is counted underneath; open the Action Items page to see and check them one by one.",
  netWorthHistory: "History: one stored snapshot of your balance sheet a day, taken after each price update or when you press Snapshot now. It starts the day the first snapshot was stored; nothing before that is reconstructed, because a rebuilt past would be a guess. Components shows the same snapshots split into investments, cash, property and other assets, with liabilities below zero.",
  netWorthChange: "What changed: the net-worth change between two stored snapshots, split into what you saved (the change in cash plus what you put into investments), market moves on the investments, debt you paid down, property and other. The parts add up to the change. A part that cannot be worked out says not available instead of a number. The start snaps to the nearest stored snapshot; a window longer than your history is not shown.",
  monthClose: "Month close: a checklist for the end of a month and a mark that says it is done. Imports is the only step that blocks: every bank account with recent rows must reach the last day of the month (Close anyway overrides it). The other steps are reminders: uncategorised outflows, transfers not yet linked, unusual charges, recurring charges that did not arrive, and big new one-off payments. Closing saves the figures and a Markdown report under Reports. It is a mark, not a lock: if rows change later, the page says the figures have changed, and you can close again. Reopen removes the mark and keeps the report.",
  recurringResolutions: "Mark a recurring charge as Cancelled (you ended it: it leaves the yearly total, the forecast and the budget pace, and the cancellations are counted as savings) or Paid another way (you still pay it, but not from this account: it stays in the yearly total, and leaves the forecast and the pace). If it charges this account again, it shows Came back and counts as active until you mark it again or clear the mark.",
  budgetPace: "Pace: for the month in progress, where a cost line is heading by month end. Projected month end = spent so far + recurring charges still to arrive + the line's usual everyday spending (its monthly average over the last complete months, leaving out one-offs and recurring charges) for the part of the month still to come. A bill already paid is not multiplied up. The share of the month that has passed is measured to the date your least up-to-date account's statement runs to, not today. With fewer than 3 complete months to learn from, the month-to-date run rate is used from a quarter of the month on; before that the pace says Too early. On track = projected within the limit. At risk = projected over by at least 10% and 50 EUR. Over = already more than the limit. Irregular = a line spent in only a few of the last months (a yearly bill, a repair): no everyday average is added, so the figure is what is already spent plus the recurring charges still due, and it never raises an alert unless the limit is already passed. No pace is shown for a month with nothing imported.",
  budgetYearly: "Yearly line: the amount is a YEARLY figure (insurance, a holiday). Each month a twelfth is the cash to set aside, but the limit is a rolling 12 months: the line is over only when what was spent in the 12 months ending at that month exceeds the yearly amount. The month a bill lands is measured against the yearly amount less the previous 11 months' spending, so the bill is covered even if nothing was set aside yet. There is no January reset. Months without imported statements count as nothing spent and are named in a warning.",
  budgetRollover: "Carry over: what a cost line under- or overspent in earlier months of the same calendar year moves into the current month (months with imported statements only). The variance is then against 'available' (planned plus carried). The carried amount starts over in January, but a window that spans New Year is still measured as what was carried in + everything planned in it - everything spent in it. Only applies to spending and debt lines.",
  cashflowForecast: "Cash-flow forecast: where this month ends and the next months, deterministic, no AI. It starts from the date each bank account's latest statement runs to, places recurring charges (quarterly and yearly included) on their due dates, and adds income and everyday spending from the average of complete months (one-off rows left out). The balance line is a bank-account balance projection built from the latest stored balances; transfers to your own accounts, such as a broker, are not projected. A figure that cannot be worked out is shown as 'not available', never as 0.",
  cashflowRange: "Range: the low and high come from the smallest and largest everyday-spending month in the baseline, so it shows how much past months varied, not a probability.",
  rebalanceTaxDelta: "Estimated Tax: Spanish IRPF savings-base tax on this plan's realised gains, based on current data and latest prices — an estimate, not a filing figure.",
};

// Per-page help: what's shown, where data comes from, how it's computed.
// `body` is HTML rendered inside a Bootstrap modal.
window.PAGE_HELP = {
  dashboard: {
    title: "Dashboard",
    body: `
      <p>Your portfolio at a glance: total value, amount invested, cash, return and open positions.</p>
      <ul class="mb-2">
        <li><strong>Total value</strong> is your positions plus all idle cash. <strong>Invested</strong> is what you paid for the positions you hold, with what they're worth now on the line below. Both are in EUR. Foreign-currency holdings are converted at live FX rates.</li>
        <li><strong>Cash</strong> combines uninvested cash in your brokerage accounts (deposits/withdrawals/sells/dividends/interest not yet reinvested) with your bank account balances into one figure — included in Total value. See the Bank accounts card for the per-account breakdown.</li>
        <li><strong>Return</strong> defaults to lifetime (cost-basis) return. Switching to YTD / 1Y uses daily snapshots, so it only covers the period since snapshots began.</li>
        <li>The <strong>Risk, last 12 months</strong> row shows your return against the benchmark, how far you are below the 12-month high, volatility and Sharpe. Green / amber / red come with a word (Good, Pullback, Behind…); hover a label for the ranges. Volatility is described, not coloured — how much swing is acceptable depends on you. The same numbers, plus more, are on Analytics → Risk.</li>
        <li><strong>Top Positions</strong> and the <strong>allocation donut</strong> reflect current open positions by EUR value, plus a Cash slice.</li>
        <li>The <strong>Goals</strong> card (shown once you have a goal) gives one line per goal: status, progress towards the target, time left, and the monthly amount needed against what you planned and your actual pace since the goal was set. Click a goal name to open the Goals page.</li>
        <li>The first screen answers five questions: how much you have (the tiles and the line under them that adds up to net worth), what needs you (Needs attention and This week), what changed (Net worth), what is coming (Coming up: the cash-flow outlook and everything dated in the next 30 days) and how you are tracking (Your progress). The rest is one tap away under <em>Show more sections</em>.</li>
        <li><strong>Customize</strong> (top right) lets you drag the blocks below the KPI tiles into your own order and hide the ones you don't use, and choose the <em>lead figure</em> on the first tile (Total value, Net worth or Positions value); the layout is saved on the server, so the phone and the desktop match. <em>Reset layout</em> brings the default back.</li>
        <li>The <strong>Needs attention</strong> strip below the KPI tiles only holds what needs an action soon, with money, a deadline or a risk: <em>price signals</em> (one count of the price targets crossed and watchlist buy zones; open it for the list), <em>action items</em> (high ones listed, medium ones as a count; low ones and data or import checks stay on the Action Items page) and the <em>next euro</em> when there is money to place or the cash buffer needs rebuilding. Routine housekeeping is on the Action Items page; how old the prices are is the chip at the top. Click a group to expand it; the × hides it until something changes. When nothing needs you, the strip says so.</li>
        <li>Hover any chart for exact values — the history chart shows value, cost basis and unrealised gain for each day; donuts show the amount and share of each slice.</li>
        <li><strong>Portfolio Value History</strong> plots actual daily snapshots (past) — cash isn't tracked historically, so it's positions-only, like the current value under Invested above. The <strong>Wealth Simulator</strong> card below it is a projection of the future, not history.</li>
      </ul>
      <p class="text-muted small mb-0">Prices come from Yahoo Finance and are refreshed daily at 20:00 UTC.</p>`
  },
  analytics: {
    title: "Analytics",
    body: `
      <p>Seven tabs covering every angle of portfolio analysis. All values in EUR, prices from Yahoo Finance refreshed daily at 20:00 UTC.</p>
      <ul class="mb-2 small">
        <li><strong>Performance</strong>: total return (FIFO cost basis), money-weighted IRR, and period return vs a market benchmark over a selectable window (YTD / 1Y / 3Y / All). Period return needs daily snapshots.</li>
        <li><strong>Dividends</strong>: monthly bar chart of dividend income, trailing-12-month total, projected annual income, yield on cost per position, and an upcoming dividend calendar.</li>
        <li><strong>Gain/loss</strong>: unrealised winners and losers leaderboard for your open positions, plus a year-by-year realised gains summary with a tax-report CSV export.</li>
        <li><strong>Tax</strong>: Spanish IRPF savings-base estimate — FIFO realised gains + dividends + interest taxed on the progressive 19/21/23/27/28% brackets. Also shows tax-loss harvesting candidates (open losses, with 2-month wash-sale flag). An estimate, not tax advice.</li>
        <li><strong>Risk</strong>: current and maximum drawdown, volatility, Sharpe, Sortino, Calmar, beta and alpha over the last 12 months or all history — computed from flow-adjusted daily snapshot returns (needs at least 3 snapshots). Each rated metric shows a Good / OK / Weak label; hover it for the ranges. Under a year of history the ratings are greyed out as low confidence.</li>
        <li>The <strong>Tax</strong> tab also has <strong>Assets abroad (Modelo 720 / 721)</strong>: the 31 December value of what you hold outside Spain per block (accounts, securities and funds, crypto), whether the informative return is due, and the rows to declare. Set the country on each broker or account under Brokers; record a filing with "I filed this" so later years are compared with it.</li>
        <li><strong>Risk</strong> also holds a <strong>Stress test</strong> card (preset shocks: loss, net worth before and after, retirement verdict). The <strong>Tax</strong> optimizer shows days left to 31 December, carry-forward losses and the tax each harvest would save.</li>
        <li><strong>Fees</strong>: total fees and withholding tax paid per broker, plus fee drag % of amount invested.</li>
        <li><strong>Diversification</strong>: sector, country, currency and asset-type breakdown with Herfindahl concentration index (HHI). Fetches fundamentals from Yahoo Finance — can be slow.</li>
      </ul>
      <p class="text-muted small mb-0">Hover any metric label for its definition. The Portfolio value over time chart uses daily snapshots; history starts from the first recorded snapshot.</p>
      <hr class="my-3">
      <h3 class="h6 fw-semibold">Metrics Explained</h3>
      <p class="fw-semibold mb-1">Return metrics</p>
      <ul class="mb-2">
        <li><strong>Total Return</strong> — total gain (price, sales, dividends, interest) ÷ everything you bought. Simple, not annualised.</li>
        <li><strong>IRR (money-weighted)</strong> — your return per year, including the effect of when you added money. Answers "how did <em>my</em> money do?"</li>
        <li><strong>TWR (time-weighted, Period Return)</strong> — strips out deposits and purchases. Answers "how did my <em>investments</em> do?" — the one to compare with a benchmark or a fund's published return.</li>
        <li><strong>Alpha</strong> — return beyond what market exposure (Beta) and the risk-free rate predict.</li>
      </ul>
      <p class="small text-muted mb-2">All amounts are in EUR: what you paid at the exchange rate on the day you paid it, what you hold at today's rate — so currency gains and losses count as return. Benchmarks are converted to EUR the same way.</p>
      <p class="fw-semibold mb-1">Risk metrics</p>
      <ul class="mb-2">
        <li><strong>Volatility</strong> — annualised std dev of daily returns. Higher = bumpier ride.</li>
        <li><strong>Sharpe</strong> — return above the risk-free rate (€STR) per unit of total volatility. Penalises all swings equally.</li>
        <li><strong>Sortino</strong> — like Sharpe but only penalises swings below the risk-free rate.</li>
        <li><strong>Max Drawdown</strong> — worst peak-to-trough drop in the window. <strong>Current Drawdown</strong> — how far below the window's high you are now.</li>
        <li><strong>Calmar</strong> — annualised return ÷ worst drop. Combines return and worst-case loss in one number.</li>
        <li><strong>Beta</strong> — market sensitivity, from weekly returns. Not good or bad by itself; depends on your goals.</li>
      </ul>
      <p class="fw-semibold mb-1">Sources</p>
      <ul class="small mb-2">
        <li>Time- and money-weighted returns: CFA Institute, <em>Global Investment Performance Standards (GIPS) 2020</em>.</li>
        <li>Sharpe ratio: W. F. Sharpe, "The Sharpe Ratio", <em>Journal of Portfolio Management</em>, 1994.</li>
        <li>Sortino ratio: F. Sortino &amp; L. Price, "Performance Measurement in a Downside Risk Framework", <em>Journal of Investing</em>, 1994.</li>
        <li>Calmar ratio: T. Young, "Calmar Ratio: A Smoother Tool", <em>Futures</em>, 1991.</li>
        <li>Alpha: M. Jensen, "The Performance of Mutual Funds in the Period 1945–1964", <em>Journal of Finance</em>, 1968.</li>
        <li>Risk-free rate: ECB, euro short-term rate (€STR), ECB Data Portal.</li>
        <li>SRI risk classes: Commission Delegated Regulation (EU) 2017/653 (PRIIPs KID), Annex II.</li>
      </ul>
      <p class="small text-muted mb-0">The Good / OK / Weak bands for Sharpe, Sortino, Calmar and alpha are common rules of thumb, not official thresholds.</p>`
  },
  watchlist: {
    title: "Watchlist",
    body: `
      <p>Securities you are considering but do not own yet.</p>
      <ul class="mb-2">
        <li>Set a <strong>Buy below</strong> price; <strong>Distance to Buy</strong> shows how far the current price is from your target.</li>
        <li>Prices are fetched live from Yahoo Finance when the page loads, so it may take a few seconds.</li>
      </ul>
      <p class="text-muted small mb-0">This is a tracking aid, not a recommendation to buy.</p>`
  },
  reports: {
    title: "Reports",
    body: `
      <p>Write-ups you saved from the AI Chat. A report is Markdown and can hold charts and tables, exactly as in the chat.</p>
      <ul class="mb-2">
        <li>Save one answer with the bookmark button under it, or the whole thread with <strong>Export, Write report from this thread</strong>.</li>
        <li>Pick a report on the left to read it. Charts can be downloaded or expanded and tables sorted or saved as CSV.</li>
        <li><strong>Rename</strong>, <strong>delete</strong>, download as <strong>Markdown</strong> or as a <strong>web page</strong> (charts embedded as images), or <strong>print</strong> it for a PDF.</li>
      </ul>`
  },
  loans: {
    title: "Loans & Mortgage",
    body: `
      <p>One page for each loan you entered on Net Worth: where it stands, what is left to pay, whether the bank charges what the schedule says, and what an extra repayment would change. Add or edit loans on Net Worth; the only thing you change here is the rate history.</p>
      <ul>
        <li><strong>Cards.</strong> What you borrowed and how much of it is repaid, the balance today, rate (with the date it applies from), the monthly payment, the end date and the interest still to pay. <em>Equity</em> is the value of your <code>property</code> assets on Net Worth less the loan balance; with several loans the balance of all of them is used.</li>
        <li><strong>Amortisation.</strong> Balance at the end of each year, and how much of what you pay each year is principal and how much is interest. The yearly table is under the charts; it opens on this year and two years each side, and <em>Show all years</em> lists the whole schedule. If the loan has a recorded balance and rate date, the schedule starts there; add the rates it had before under <em>Rate history</em> and the earlier years appear dashed and lighter, marked <em>history</em>. <em>Monthly payments</em> below it lists every payment, past and future, by year: the payment, how much is principal and interest, and the balance after it; the next one is highlighted.</li>
        <li><strong>Rate history.</strong> The rates the loan had before its recorded balance (a first period from the loan start, then one per revision, optionally with the lender's balance on that date). Each period recalculates the payment over the remaining term. It adds what you paid so far, past years in the table, and compares the bank debits of those years with the rebuilt payment. The balance today, the end date and the interest still to pay do not change.</li>
        <li><strong>Payments vs bank.</strong> The scheduled payment against the debits in a bank category (the one named like the loan, else <em>Mortgage</em>; type another to override). <em>Differs</em> means the bank charged another amount; two months in a row with the same difference usually means the rate was revised, so update the rate and balance on Net Worth. <em>Not charged</em> appears only when a statement reaches past the month; <em>Pending</em> means the statement does not cover the month yet.</li>
        <li><strong>What if I pay extra?</strong> A lump sum and/or an extra amount each month, used either to finish sooner (same payment) or to lower the payment (same end date). The optional investment comparison is a simple compound return before tax and costs. It is not advice. A <strong>rate change</strong> (a new rate, or a change in points, from a date) recalculates the payment over the payments that remain and shows the new payment and the interest difference; it is shown on its own, never combined with a repayment.</li>
        <li><strong>Detect from bank.</strong> On Net Worth, the loan form can fill itself from a recurring monthly debit in your bank rows (enter the principal and months to get the rate). Nothing is saved until you save the form.</li>
      </ul>`
  },
  utilities: {
    title: "Utilities",
    body: `
      <p>Electricity, gas and water from the bills themselves: what you used, what a unit really costs, and why a bill went up or down. The payments stay on Spending; a bill only explains them and is never counted twice.</p>
      <ul>
        <li><strong>Adding bills.</strong> Upload one or more Som Energia PDFs: each is shown for checking before it is saved, and a figure that does not add up is left empty with the reason. Other bills are typed: supplier, period, usage and total are enough. The PDF itself is not kept.</li>
        <li><strong>By month.</strong> A bill is spread evenly over its days. A lighter bar is a month your bills do not cover in full; it is left out of the 12-month totals. Bills longer than 45 days give an estimate per month, not a reading.</li>
        <li><strong>Why it changed.</strong> The difference with another bill, split into usage, price (the tariff), fixed costs, tax and other; the parts add up to the total change. Moving usage to a cheaper hour counts as usage. It needs the cost parts of both bills.</li>
        <li><strong>Bank charge.</strong> A bill is linked by itself when exactly one bank row has the amount around the due date and names the supplier. <em>Waiting for bank data</em> means your statements do not reach that far yet. <em>No charge found</em> means they do and it is not there; after a week it also shows in Action Items. When the bank uses another name, link one bill by hand and the next ones follow.</li>
      </ul>`
  },
  decisions: {
    title: "Decisions",
    body: `
      <p>A journal for your investment decisions. Write one down when you make it, then look back when the time comes.</p>
      <ul>
        <li><strong>Record</strong> the decision with why you made it (rationale) and what you expect to happen. If you give a symbol we know, the latest stored price is saved with it.</li>
        <li><strong>Review on</strong> sets the date to look back. Once it passes the decision shows as <em>due</em>, and the Action Items page raises a reminder.</li>
        <li><strong>Review</strong> closes a decision: write what happened and rate it good, neutral, bad or unclear. <strong>Reopen</strong> clears the review.</li>
        <li>Open decisions show the price then and now, so you can see how it moved since the day you decided.</li>
      </ul>
      <p class="text-muted small mb-0">The point is to judge the reasoning, not only the result: a good decision can have a bad outcome and the other way round.</p>`
  },
  goals: {
    title: "Goals",
    body: `
      <p>Set financial targets and check whether your current net worth plus monthly contributions keep you on track.</p>
      <ul class="mb-2">
        <li>The strip at the top counts goals per status and adds up the monthly contributions your open goals assume — amber when that is more than your net monthly cash flow, because several goals can't each have the whole of it.</li>
        <li>Each goal projects forward from your current net worth using your <strong>monthly contribution</strong> and an assumed annual <strong>return %</strong> (compounded).</li>
        <li>Status: <strong>On track</strong> / <strong>Off track</strong> compare the projected value at the target date with the target; <strong>Achieved</strong> means your net worth is already past the target; <strong>Overdue</strong> means the date passed without reaching it.</li>
        <li><strong>Since set</strong> shows how your net worth has moved since the goal was created and the share of the gap that closed, and <strong>Pace</strong> compares the actual monthly change with what you planned and with what is still needed from now. It needs the goal's baseline (stored automatically for new goals; older goals get one via Edit → "Net worth when set"), and the first month shows no pace. Net worth includes market moves, so a bad month is not a missed deposit.</li>
        <li>The <i class="bi bi-robot"></i> button opens AI Chat with the goal's numbers filled in, so you can ask whether it is realistic and what to change. The chat can also read all goals itself (<em>get_goals</em>).</li>
        <li>Goals also appear as a card on the Dashboard (one line each) and off-track or overdue goals as Action Items.</li>
        <li>The "Monthly €" field is pre-filled with your current net Monthly Cash Flow (income − expenses, from the Net Worth page) when adding a new goal — still yours to edit, and different goals can assume different contributions.</li>
        <li>Click the <i class="bi bi-info-circle"></i> next to a goal's current/target figures to see the breakdown (brokerage + fixed deposits + manual assets − liabilities) behind the current net-worth number — useful when it's lower (or more negative) than you expect.</li>
      </ul>
      <p class="text-muted small mb-0">Assumed returns are your inputs — actual results will vary.</p>`
  },
  forecast: {
    title: "Wealth Simulator",
    body: `
      <p>Projects your future net worth using a Geometric Brownian Motion (GBM) model per asset class, plus deterministic mortgage amortization.</p>

      <h3 class="h6 fw-semibold mt-2 mb-1">Inputs</h3>
      <ul class="small mb-2">
        <li><strong>Stocks / ETFs</strong> value is auto-populated from your live holdings when the page loads. Hit the refresh icon <i class="bi bi-arrow-clockwise"></i> to reload it.</li>
        <li><strong>Fill from my data</strong> fills the amounts from what pfm already knows: <strong>Cash</strong> = bank balances, cash lines and fixed deposits from the balance sheet; <strong>Stocks</strong> and <strong>Bonds</strong> = all investments (brokers, pensions, external accounts), split by the bond share after fund look-through; the <strong>mortgage</strong> balance, rate and payment from your loans (several loans are combined, the rate weighted by balance), or, with no loan entered, the balance from a manual Net Worth line in category Mortgage and the payment from Monthly Cash Flow (the rate is then left as it is); the <strong>Monthly contribution</strong> = average net savings over the last complete months of bank imports (or your Monthly Cash Flow entries when there are none). Each filled value says where it came from underneath. Returns, volatility, horizon and confidence are assumptions and are never touched. Property is not modelled.</li>
        <li><strong>Use my history</strong> sets the Stocks annual return from your money-weighted IRR since inception, minus 2% assumed inflation (the ECB's target) to make it a real return like the other inputs, and the volatility from the last 12 months of daily snapshots.</li>
        <li><strong>Annual return %</strong> per asset class is your assumed long-run real return, e.g. 8% for stocks, 4% for bonds, 1.5% for cash.</li>
        <li><strong>Volatility %</strong> (stocks only) controls how wide the confidence band is. Default 16%; your historical figure may differ.</li>
        <li><strong>Monthly contribution</strong> (under Stocks / ETFs) is added to the stocks bucket each month before compounding — it does not apply to cash or bonds.</li>
        <li><strong>Goals</strong> — tick any goal to overlay its target on the chart: a dashed line at the target amount, plus a marker at the target date if it falls within the years shown. A target far outside the chart's natural range (e.g. a much larger goal than the current projection) is shown as a small chip above the chart instead of a line, so it doesn't flatten everything else.</li>
      </ul>

      <h3 class="h6 fw-semibold mt-2 mb-1">Saved scenarios</h3>
      <ul class="small mb-2">
        <li><strong>Save</strong> stores the inputs under a name (e.g. "Base case", "Pay mortgage faster", "Retire at 60") together with a <strong>baseline</strong>: today's date and your balance-sheet net worth. The first scenario you save becomes the <strong>primary</strong> one (★), shown on the Dashboard and watched by Action Items; change it from a scenario's menu.</li>
        <li><strong>Load</strong> puts a scenario back into the inputs (the stocks value as saved — hit refresh for today's holdings). <strong>Update with current inputs</strong> overwrites it and restarts its tracking from today.</li>
        <li>Tick the box next to scenarios to <strong>compare</strong> them: their expected paths are drawn as dashed lines on the chart and appear in the hover tooltip.</li>
        <li><strong>Plan vs actual</strong> (the card under the chart, for the loaded scenario) compares how your net worth has <em>changed</em> since the baseline with the change the scenario expected over the same days. <strong>On track</strong> means the real change lies inside the scenario's confidence band; <strong>Ahead</strong>/<strong>Behind</strong> means outside it. It works on changes, not levels, because the simulator models liquid assets minus the mortgage while the balance sheet also holds property and other manual lines. A verdict needs 30 days. <strong>Re-baseline</strong> restarts tracking from today without touching the inputs — use it when the plan itself changed (a big purchase, an inheritance).</li>
        <li><strong>Ask AI</strong> opens a chat thread with the scenario's inputs, expected outcome and tracking; the assistant can also read every saved scenario itself.</li>
      </ul>

      <h3 class="h6 fw-semibold mt-2 mb-1">Chart</h3>
      <ul class="small mb-2">
        <li>The <strong>mean</strong> line is deterministic compound growth. The <strong>shaded band</strong> is the GBM confidence interval, widening over time as uncertainty compounds.</li>
        <li><strong>50% likely range</strong> (default): half of the simulated outcomes fall inside the band. <strong>95%</strong>: ~1 in 20 outcomes falls outside. <strong>99%</strong> is wider but still not exhaustive — extreme events aren't modelled. Whatever the band, the y-axis stops at 2.5× the expected path so the expected line stays readable.</li>
        <li>Net Worth = cash + stocks + bonds − remaining mortgage balance at each year.</li>
        <li>The chart and the result tiles <strong>update as you change any input</strong>; there is nothing to run. On a phone the chart comes first and the inputs follow; while you edit them, a bar at the bottom keeps the projected net worth in view.</li>
      </ul>

      <p class="text-muted small mb-0">A statistical projection, not financial advice. See the <em>Methodology</em> panel on the page for the exact GBM formula.</p>`
  },
  transactions: {
    title: "Transactions",
    body: `
      <p>Your full transaction history — buys, sells and dividends across all brokers.</p>
      <ul class="mb-2">
        <li>Filter by portfolio, type and date range.</li>
        <li>Import from a broker file or pasted text (AI extraction), or add transactions manually.</li>
        <li>Export everything as CSV or in Portfolio Dividend Tracker (PDT) XLSX format.</li>
      </ul>
      <p class="text-muted small mb-0">Cost basis for tax and gain/loss uses FIFO from these records.</p>`
  },
  assets: {
    title: "Assets",
    body: `
      <p>Your current open positions with cost basis, live price and profit/loss, plus the full catalogue of securities and funds you track — all in EUR.</p>
      <ul class="mb-2">
        <li>Each asset has a symbol, type, exchange and currency. Assets are created automatically when you import transactions, or added manually here.</li>
        <li><strong>Avg Price</strong> is your FIFO cost basis; <strong>Current Price</strong> is the latest Yahoo Finance quote, refreshed daily at 20:00 UTC.</li>
        <li><strong>Gain/loss</strong> is unrealised gain/loss on positions you still hold. Quantity, cost and gain/loss are blank for assets you don't currently hold — tick <strong>"Show assets with no holding"</strong> to include them in the table.</li>
        <li><strong>Research</strong> opens an LLM-generated fair-value analysis from fundamentals — informational, not advice.</li>
        <li><strong>Rebalancing</strong> compares your current allocation against your target percentages and suggests buys/sells to close the drift. Its <strong>Trade Plan</strong> section goes further: set constraints (cash budget, max trades, max sell gain, excluded/locked symbols) and generate an actual proposed trade list, shown as three strategies (tax-minimal, closest to target, balanced) covering all portfolios combined — planning output only, review before placing orders.</li>
      </ul>
      <p class="text-muted small mb-0">Prices from Yahoo Finance, refreshed daily at 20:00 UTC; converted to EUR at live FX rates.</p>`
  },
  portfolios: {
    title: "Portfolios",
    body: `
      <p>Broker and account groups used to organise your transactions.</p>
      <ul class="mb-2">
        <li>Each import automatically creates a matching portfolio if one does not exist.</li>
        <li>You can also create an account directly here with the <strong>Add Portfolio</strong> button — pick <strong>Brokerage</strong> for an investment account, or <strong>Bank</strong> to set up a checking/savings account for use with <strong>Spending</strong> tracking before importing anything. The account type can't be changed later, so choose carefully at creation time.</li>
        <li>Filter transactions and analytics by portfolio elsewhere in the app.</li>
      </ul>`
  },
  importexport: {
    title: "Import / Export",
    body: `
      <p>Bring data in and out, manage cash bookings, back up your database and sync with Google Sheets.</p>
      <ul class="mb-2">
        <li><strong>File import</strong> supports IndexaCapital, MyInvestor, Mintos, Coinbase CSV and PDT XLSX; <strong>text import</strong> uses AI extraction for any broker statement.</li>
        <li><strong>Import Bank Statement</strong> lets you bring in a bank/checking account CSV from this page too — the same import flow as the <strong>Spending</strong> page, just accessible here alongside your other imports.</li>
        <li><strong>Bookings</strong> are cash deposits and withdrawals (no asset).</li>
        <li><strong>Backup</strong>: <em>Download DB backup</em> saves a full SQLite snapshot of your data. <em>Restore DB backup</em> replaces the live database from a .db or .db.gz file — a pre-restore snapshot is auto-saved if <code>PFM_BACKUP_DIR</code> is set.</li>
        <li><strong>Google Sheets sync</strong> pulls from / pushes to a spreadsheet in PDT format shared with the service account.</li>
      </ul>`
  },
  networth: {
    title: "Net Worth",
    body: `
      <p>Your complete financial picture: brokerage investments plus off-brokerage assets and liabilities, all converted to EUR.</p>
      <p class="small"><strong>History.</strong> A snapshot of the balance sheet is stored once a day. The <em>History</em> card draws net worth over time (or stacked by component) and <em>What changed</em> splits the move over the last month, 3 months or since the first snapshot into saved, market moves, debt paid down, property and other. History starts the day the first snapshot was stored.</p>
      <ul class="mb-2">
        <li><strong>Investments</strong> are auto-calculated from your portfolio positions. <strong>Fixed Deposits</strong> tracks active term deposits — only <em>active</em> ones count toward net worth, so click "Mark as Matured" once a deposit's term ends (this doesn't happen automatically) to record the interest and stop it inflating a stale total.</li>
        <li>Add <strong>manual assets</strong> (cash, property, pension) and <strong>liabilities</strong> (mortgage, loans) to complete the picture. If you carry a mortgage, add your home's value too — otherwise the debt is counted with nothing offsetting it, which can make net worth look far more negative than reality. For a home's value, use a current market estimate (cadastral value or a comparable local listing), not the original purchase price — it's just a rough offset, not used for anything else.</li>
        <li>For balances that change often (a bank account, say), click the € amount in the table to edit it in place — no need to delete and re-add. Bank/cash rows show when they were last updated, flagged in amber past 30 days.</li>
        <li>The <strong>Setup checklist</strong> card flags common gaps — home value, bank accounts, income, mortgage/loan payments, other recurring expenses — and overdue-but-still-active deposits; the "Run setup wizard" button walks through filling them in one at a time.</li>
        <li><strong>Retirement.</strong> The Overview shows the verdict and the projection; its <strong>Edit</strong> button opens the <em>Retirement plan and incomes</em> card on the Manage tab (birth date, returns, horizon, and the pensions or other incomes you expect).</li>
        <li><strong>Monthly Cash Flow</strong> tracks rough recurring income (salary, other) vs expenses (mortgage payment, loan, rest) for your own reference — it does not currently feed Goals or Forecast projections.</li>
        <li>FIRE goals project from total net worth, not just the brokerage value.</li>
        <li>If you import bank statements on the <strong>Spending</strong> page, an "Actual" comparison appears here for the last 30 days — read-only, doesn't change the manual figures above.</li>
      </ul>
      <p class="text-muted small mb-0">All amounts converted to EUR at live FX rates.</p>`
  },
  budget: {
    title: "Budget",
    body: `
      <p>What you <em>planned</em> to earn, spend, invest and repay each month, compared against what actually happened. Everything on the actual side is data the app already holds — imported bank statements and broker deposits — so a budget needs no separate bookkeeping.</p>
      <p class="small"><strong>Month close.</strong> The <em>Month close</em> tab walks through a finished month: imports, uncategorised rows, transfers, unusual charges and missing recurring charges, then the month's figures. Close saves them with a report; Reopen removes the mark.</p>
      <ul class="mb-2">
        <li><strong>Budgets are open-ended.</strong> A line's monthly amount applies to every month you look at; you edit it in place as life changes rather than rebuilding it each January. For costs that land in one month (insurance, holidays), use the <i class="bi bi-calendar3"></i> per-month override editor on that line instead of smearing the cost across the year.</li>
        <li><strong>Start with "Seed from actuals"</strong> on the Edit tab. It reads your last 12 complete months and proposes a line per top-level category with a suggested amount — review, adjust, apply. Nothing is written until you click Apply.</li>
        <li><strong>Four kinds of line.</strong> Spending and Income match against categorized bank rows; Debt is a spending category tracked separately so mortgage/loan repayments don't hide inside general spending; Investment matches deposits into a broker account.</li>
        <li><strong>One line per branch.</strong> You can budget a group ("Housing") or its children ("Rent", "Utilities"), but not both — a parent's actual already includes its children, so both lines would count the same euros. The app blocks the overlap and names the conflicting line.</li>
        <li><strong>"Not budgeted" rows</strong> show real spending in categories with no line, and they count toward the actual total. Without them, "under budget" could just mean most of your spending isn't in the plan.</li>
        <li><strong>Variance is signed so positive is good</strong> — under plan on a cost, above plan on income or a contribution. Green is favourable regardless of which way round the line reads.</li>
        <li><strong>Pace.</strong> For the month in progress each cost line shows where it is heading by month end (<em>On track</em>, <em>At risk</em>, <em>Over</em>): spent so far, plus recurring charges still to come, plus the line's usual everyday spending for the rest of the month, measured to the date your least up-to-date account's statement runs to. <em>Too early</em> means there is no baseline yet and little of the month has passed. A month with nothing imported shows no pace. <em>Irregular</em> marks a line spent in only a few months of the last year ("irregular: spent in 2 of 12 months"): its pace is what is already spent plus recurring charges still due, with no everyday average. The table's <em>This month</em> column is this pace; the variance next to it covers the whole period you picked, so a line can be over for the period yet on track this month.</li>
        <li><strong>Colours.</strong> Bars are grey up to plan; only the part past plan is coloured (red for a cost, green for income). In the monthly chart only the spend above that month's plan is red.</li>
        <li><strong>Planned items and what-if</strong> (Forecast tab). Add known future expenses or income and they are placed on their dates in the forecast, next to an estimated quarterly tax. The what-if row tries one extra amount without saving it.</li>
        <li><strong>Seeding</strong> now suggests, per category, whether to plan it monthly, yearly or monthly with carry-over, with the reason; you can switch each, and an existing line can be converted to yearly or given carry-over.</li>
        <li><strong>Yearly lines and carry over.</strong> Spending and debt lines can be <em>yearly</em> (enter the yearly figure; a twelfth is the cash to set aside each month, and the line is over only when the last 12 months of spending exceed the yearly figure) or carry what is left over from month to month within the calendar year. Variance is then against what is available.</li>
        <li><strong>Forecast tab.</strong> Where this month ends and the next 12 months, with the projected bank balance, the bills known to be coming, how fresh each account's data is and the assumptions. It works without a budget.</li>
        <li><strong>Scenarios.</strong> Create several budgets (base, best case, worst case) and duplicate one into another as a starting point. Exactly one is <em>active</em>: that's the one the Dashboard card and Action Items use.</li>
      </ul>
      <p class="text-muted small mb-0">Amounts are converted to EUR at today's rate and exclude transfers between your own accounts — the same conventions as the Spending page, so the two reconcile. Actual figures come from the Spending page's imports, so a month with no statement imported will read as under budget.</p>`
  },
  spending: {
    title: "Spending",
    body: `
      <p>Categorized day-to-day spending imported from your bank/checking accounts — separate from the investment transactions tracked elsewhere in the app.</p>
      <ul class="mb-2">
        <li><strong>Import a statement</strong> (CSV: date, description, amount) via the button top-right, or from the <strong>Import Bank Statement</strong> card on the Import/Export page — both open the same import flow. If any imported rows look like duplicates of what's already saved, a <strong>Skip / Add anyway / Overwrite existing</strong> selector appears so you decide how to handle them before saving. Each row is matched against your saved <strong>category rules</strong> (a keyword in the description, e.g. "MERCADONA" → Groceries); anything left uncategorized can be resolved with the <strong>"Suggest categories (AI)"</strong> button — review and edit before saving. Accepting a suggestion creates a new rule automatically, so future imports for that merchant auto-categorize.</li>
        <li><strong>Transfers</strong> between your own accounts (e.g. checking → savings, or checking → a brokerage account already tracked here) are detected automatically by matching an outflow in one account to an inflow of the same amount within a few days in another — shown separately, not counted as spending. Use "Rescan transfers" if you import a matching account's statement later.</li>
        <li>Select one or more rows with the checkbox column to <strong>bulk recategorize or delete</strong> them via the action bar that appears above the table — there's no single-row delete button, so even one row needs to be checked first.</li>
        <li><strong>Search</strong> matches the bank's description and the cleaned-up merchant name (card numbers, towns and reference codes stripped).</li>
        <li><strong>Click a category</strong> in the table to change it by hand at any time. If other uncategorized rows share the merchant, you're offered a rule that files them all.</li>
        <li><strong>Rules</strong> can be limited to one account, money in or out, and an amount range. Lower priority numbers are tried first.</li>
        <li><strong>Recurring</strong> lists charges that arrive at a steady interval for a steady amount. <em>Missed</em> means a statement covering the due date is imported but the charge isn't in it. The <strong>...</strong> menu on a row marks it <em>Cancelled</em> (leaves the yearly total and the forecast; counted as savings) or <em>Paid another way</em> (still in the yearly total, out of the forecast); <em>Came back</em> means it charged again after you marked it. Switch the order to <em>By yearly cost</em> to review subscriptions dearest first.</li>
        <li>When a statement has a balance column, the import preview warns if the balances don't add up, which usually means missing rows.</li>
        <li><strong>One-off.</strong> Flag a payment as one-off (the flag button on a row, or the bulk bar) when it will not repeat. It still counts in your totals but is left out of averages, comparisons and the forecast.</li>
        <li><strong>Analytics</strong> also compares a month with your normal and with last year, flags unusual charges (mark one-off or dismiss) and splits spending into fixed, flexible and optional by month.</li>
        <li>On a very wide screen (1800px and up) <strong>To classify</strong> and a <strong>Where it went</strong> category chart sit beside the transactions table.</li>
        <li><strong>To classify</strong> (top of Transactions) groups uncategorized rows by merchant, biggest money first: pick a category, optionally add a rule, and the whole group is filed in one step. <strong>Analytics</strong> also has a Year card comparing a year with the one before, like for like.</li>
        <li><strong>Essentiality</strong> (Categories tab, spending categories only) says how hard a category is to cut: <em>Fixed</em> is contractual and hard to change within months (mortgage, insurance, school), <em>Flexible</em> is needed but the amount can come down (groceries, energy, transport), <em>Optional</em> can stop (restaurants, subscriptions, travel). <strong>Suggest with AI</strong> proposes a level for each category that has none; nothing is saved until you accept. The AI Chat uses these levels to answer "what should I cut first?".</li>
      </ul>
      <p class="text-muted small mb-0">A read-only summary of the last 30 days also appears on the Net Worth page, next to your manual Monthly Cash Flow entries, for comparison.</p>`
  },
  progress: {
    title: "Your progress",
    body: `
      <p>Numbers for a long-term investor: where your money came from, how each year went after inflation, what tax would take, and whether your saving habit and cash buffer are in place.</p>
      <ul class="small mb-2">
        <li><strong>Market growth</strong> — value minus the money you put in (purchases minus sale proceeds). Early on most of a portfolio is your own savings; with time, growth should take over.</li>
        <li><strong>Real return</strong> — your yearly return (IRR) after Spanish inflation. If it's above zero, your money buys more than it did.</li>
        <li><strong>Year by year</strong> — time-weighted return per calendar year, the way funds report theirs, next to the benchmark in EUR and inflation. Bad years are normal: the MSCI World index fell about 18% in US dollars in 2022 (about 13% in euros).</li>
        <li><strong>If you sold everything today</strong> — the IRPF savings-base tax (19–28%) your unrealised gains would add this year. Funds can be switched with a traspaso without paying it; ETFs and shares can't.</li>
        <li><strong>Savings rate</strong> — share of income not spent, from imported bank statements.</li>
        <li><strong>Emergency fund</strong> — months of spending your bank cash covers. Build this before investing more.</li>
      </ul>
      <p class="fw-semibold mb-1">Sources</p>
      <ul class="small mb-2">
        <li>Time-weighted and money-weighted returns: CFA Institute, <em>GIPS 2020</em>.</li>
        <li>Inflation: HICP Spain, Eurostat (via the ECB Data Portal).</li>
        <li>Savings tax: Ley 35/2006 del IRPF (base del ahorro; art. 49 for offsetting losses against dividends and interest).</li>
        <li>Savings-rate band: the 50/30/20 rule (E. Warren &amp; A. Warren Tyagi, <em>All Your Worth</em>, 2005).</li>
      </ul>
      <p class="small text-muted mb-0">The coloured bands are rules of thumb, not official thresholds. Not tax or investment advice.</p>`
  },
  stressTest: {
    title: "Stress Testing — Methodology",
    body: `
      <p>Stress testing answers: <em>"If a historical crash happened today, how much would my current portfolio lose at the worst point?"</em></p>
      <p>For each open position the tool fetches the asset's <strong>actual historical return</strong> over the scenario window from Yahoo Finance, then applies that percentage to the current EUR value. Assets without a matching Yahoo symbol use an asset-class average (marked <sup>*</sup>).</p>

      <h3 class="h6 fw-semibold mt-3 mb-1">Preset scenarios</h3>
      <table class="table table-sm small mb-3">
        <thead class="table-light"><tr><th>Scenario</th><th>Window</th><th>Duration</th><th>What happened</th></tr></thead>
        <tbody>
          <tr><td>2008 Crisis</td><td>Oct 2007 → Mar 2009</td><td>~17 months</td><td>Global banking collapse; S&amp;P 500 −57%</td></tr>
          <tr><td>2020 COVID</td><td>19 Feb → 23 Mar 2020</td><td>33 days</td><td>Pandemic panic selling; S&amp;P 500 −34%</td></tr>
          <tr><td>2022 Rates</td><td>31 Dec 2021 → 12 Oct 2022</td><td>~9.5 months</td><td>Aggressive rate hikes; S&amp;P 500 −25%, bonds −15%</td></tr>
          <tr><td>Dot-com</td><td>24 Mar 2000 → 9 Oct 2002</td><td>~2.5 years</td><td>Tech bubble burst; Nasdaq −78%</td></tr>
        </tbody>
      </table>

      <h3 class="h6 fw-semibold mt-3 mb-1">Asset-class fallback rates (used when no Yahoo data is available)</h3>
      <table class="table table-sm small mb-3">
        <thead class="table-light"><tr><th>Asset type</th><th>2008</th><th>2020</th><th>2022</th><th>Dot-com</th></tr></thead>
        <tbody>
          <tr><td>Stock / ETF / Index</td><td class="text-danger">−50%</td><td class="text-danger">−32%</td><td class="text-danger">−22%</td><td class="text-danger">−60%</td></tr>
          <tr><td>Mutual fund</td><td class="text-danger">−40%</td><td class="text-danger">−25%</td><td class="text-danger">−18%</td><td class="text-danger">−45%</td></tr>
          <tr><td>Bond</td><td class="text-danger">−5%</td><td class="text-success">+5%</td><td class="text-danger">−15%</td><td class="text-success">+5%</td></tr>
          <tr><td>Crypto</td><td>0%</td><td class="text-danger">−50%</td><td class="text-danger">−65%</td><td>0%</td></tr>
          <tr><td>Commodity</td><td class="text-danger">−30%</td><td class="text-danger">−20%</td><td class="text-success">+20%</td><td class="text-danger">−15%</td></tr>
          <tr><td>Cash</td><td>0%</td><td>0%</td><td>0%</td><td>0%</td></tr>
        </tbody>
      </table>
      <p class="small text-muted">Crypto fallback is 0% for 2008 and dot-com because Bitcoin did not exist (no data, not because it was unaffected).</p>

      <h3 class="h6 fw-semibold mt-3 mb-1">Custom date range</h3>
      <p class="small">Enter any start and end date to replay that window against your current holdings. Custom runs are <strong>not cached</strong> — each click fetches live data from Yahoo Finance. The S&amp;P 500 return over that window is used as the equity fallback for assets without historical data.</p>

      <h3 class="h6 fw-semibold mt-3 mb-1">Limitations</h3>
      <ul class="small mb-2">
        <li><strong>Snapshot, not simulation.</strong> The result is the loss at the crash bottom. It does not model the recovery, nor any action you might have taken (rebalancing, stop-losses, new contributions).</li>
        <li><strong>Dividends ignored.</strong> Income received during the crash window is not counted.</li>
        <li><strong>Today's holdings, not historical ones.</strong> The tool applies past returns to your <em>current</em> positions — it does not reconstruct what you actually held during that period.</li>
        <li><strong>Preset results cached 7 days.</strong> The four named scenarios are cached in the database; custom ranges always run live.</li>
        <li><strong>FX effects not modelled.</strong> All EUR conversions use current FX rates, not crisis-era rates.</li>
      </ul>
      <p class="text-muted small mb-0">Informational only, not financial advice.</p>`
  },
  research: {
    title: "Research",
    body: `
      <p>Deep-dive on any ticker: fundamentals, your position, a thesis, and an LLM valuation backed by live news.</p>
      <h3 class="h6 fw-semibold mt-3 mb-1">Portfolio Health</h3>
      <p>Click <strong>Run analysis</strong> to get a scored health report across five dimensions (Diversification, Risk/Return, Income, Fees, Tax Efficiency), each rated 1–10 with an explanation and a prioritised action list. Results are cached — adjust the cache duration in Settings → Portfolio Advisor.</p>
      <h3 class="h6 fw-semibold mt-3 mb-1">Workbench</h3>
      <ul class="mb-2">
        <li>Search any symbol → see Yahoo Finance fundamentals (P/E, yield, sector), your cost basis and gain/loss, set fair/buy/sell prices, write a thesis and get an AI analysis with news citations.</li>
        <li>Under the targets, a muted line shows the <strong>calibrated fair value</strong> (the stored fair value shrunk by how your past reports scored) and the headroom left under the symbol's <strong>position cap</strong>. The Scorecard tab has the calibration table.</li>
        <li><strong>Save</strong> a research note to version your thinking over time. Saved price targets are pushed to your alerts so you get notified when a price is crossed.</li>
      </ul>
      <h3 class="h6 fw-semibold mt-3 mb-1">Compare</h3>
      <p class="mb-0">Shows the latest saved note per symbol with current price vs fair value and upside %.</p>
      <p class="text-muted small mt-2 mb-0">LLM analysis is informational, not financial advice. Fundamentals from Yahoo Finance.</p>`
  },
  diagnostics: {
    title: "Diagnostics",
    body: `
      <p>Three tabs: <strong>Price health</strong> monitors live price data; <strong>Data quality</strong> runs automated checks on your transaction records; <strong>Logs</strong> shows warnings, errors and every LLM call. The overview chips above the tabs summarise all three, and each tab shows a count of what is still open.</p>
      <p class="small"><strong>Following up.</strong> Every Data quality finding can be marked <em>checked</em> (looked at, fine — add a note saying why) or <em>snoozed</em> for a while. The state is stored on the server, so your phone, your laptop and the AI chat all see the same list, and the Action Items page only counts findings nobody has checked. A finding id names one concrete occurrence, so a new duplicate never hides behind an old check. <strong>Discuss with AI</strong> opens a chat thread with today's freshness, last run and open findings as context; the chat can also read them itself (<code>get_diagnostics</code>) and record your decision (<code>set_action_item_status</code>).</p>

      <h3 class="h6 fw-semibold mt-3 mb-1">Price health tab</h3>
      <ul class="mb-2 small">
        <li><strong>Freshness</strong>: hours since the last price refresh. <em>Fresh</em> = under 30 h; <em>Aging</em> = 30–48 h or one or more stale holdings; <em>Very stale</em> = over 48 h.</li>
        <li><strong>Stale &amp; unpriced holdings</strong>: auto-priced assets whose latest stored price is older than 4 days, or that have never been priced. Assets with auto-price disabled (manual prices) are excluded.</li>
        <li><strong>Update history</strong>: each daily run (20:00 UTC) logs duration, updated/skipped/error counts, the symbols that failed (with the API error) and the ones skipped.</li>
      </ul>

      <h3 class="h6 fw-semibold mt-3 mb-1">Data quality tab</h3>

      <p class="small mb-1"><strong>Cash &amp; Position Reconciliation</strong><br>
      For each portfolio, computes:<br>
      <code>Implied Cash = Deposits − Withdrawals − Buy costs + Sell proceeds + Dividends + Interest</code><br>
      <em>Positions value</em> = held shares × latest stored price (EUR). <em>Total Accounted</em> = Implied Cash + Positions value.
      Compare <em>Implied Cash</em> against your broker's actual cash balance to spot missing transactions.</p>

      <p class="small mb-1"><strong>Possible Duplicate Transactions</strong><br>
      Groups transactions by portfolio / asset / type, then flags pairs where:
      <ul class="small mb-1">
        <li><strong>LIKELY</strong> (red): same calendar date <em>and</em> quantity within ±1% <em>and</em> price within ±1%.</li>
        <li><strong>POSSIBLE</strong> (yellow): dates within ±3 days <em>and</em> quantity within ±5% <em>and</em> price within ±5%.</li>
      </ul>
      Use <em>Delete older</em> to remove the earlier of the two, or pick a specific row from the dropdown. Mark findings that are intentional (e.g. two separate partial fills on the same day) as <em>checked</em>, with a note.</p>

      <p class="small mb-1"><strong>Suspicious Patterns</strong><br>
      Five automated checks run chronologically across all transactions:
      <ul class="small mb-0">
        <li><strong>zero_price</strong> (warning): a buy or sell recorded with price = 0 (splits and dividends are exempt).</li>
        <li><strong>zero_qty</strong> (warning): a buy or sell with quantity = 0.</li>
        <li><strong>negative_position</strong> (warning): a sell that would push the running held quantity below zero — usually a missing buy.</li>
        <li><strong>dividend_before_buy</strong> (info): a dividend recorded before the first buy for that asset — may indicate an import ordering issue.</li>
        <li><strong>price_outlier</strong> (warning): a buy/sell price that is more than 5× or less than 0.2× the median price for that asset (requires at least 3 price data points). Common cause: GBX/GBP unit confusion.</li>
      </ul></p>
      <p class="text-muted small mb-0">Checked and snoozed findings are stored on the server (shared by every device and the AI chat); "Show checked" at the foot of a card lists them again, and a finding can be reopened at any time.</p>`
  },
  actionitems: {
    title: "Action Items",
    body: `
      <p>A single checklist of everything that needs your attention across the app — pulled from Diagnostics, Net Worth, Goals, Watchlist, Budget, Spending, Allocation and Research so you don't have to visit each page separately.</p>
      <p class="small"><strong>Following up.</strong> <em>Checked</em> means you looked at it and it is fine (add a note saying why); <em>Snooze</em> hides it for a week or a month. Both are stored on the server, shared by every device and the AI chat. Filter by severity, and switch on <em>Show checked &amp; snoozed</em> to review or reopen earlier decisions. <strong>Ask AI</strong> on an item opens a chat thread about that one finding; the button in the header does it for every open item. In the chat you can also say "mark that as checked" — the assistant records it with <code>set_action_item_status</code>.</p>
      <p class="small"><strong>Groups.</strong> Three or more similar open items (every price target crossed, budget lines on pace to exceed their limit, several stale imports) are folded into one row with a count. Open it with <em>Show</em> to see the items; each keeps its own Checked and Snooze. Checked or Snooze on the group row applies to every item in it at once. The list is sorted by priority: severity first, then what costs money or has a deadline, then routine housekeeping.</p>
      <ul class="mb-2 small">
        <li><strong>Broker Imports</strong>: a broker/portfolio with transaction history but no activity in 60+ days.</li>
        <li><strong>Data quality</strong>: possible duplicate transactions or suspicious patterns (same checks as the Diagnostics Data quality tab).</li>
        <li><strong>Errors</strong>: the most recent price-update run had failures, or held positions have no research note from the last 90 days. That is about your own review of the holding, not its price: stale prices show on Diagnostics.</li>
        <li><strong>Goals</strong>: a savings goal is projected to miss its target.</li>
        <li><strong>Price Alerts</strong>: a watchlist symbol dropped into its buy zone, or a held position crossed a saved price target.</li>
        <li><strong>Net Worth</strong>: setup gaps (missing bank balance, income, etc.) or a fixed deposit past maturity — same checklist as the Net Worth page.</li>
        <li><strong>Budget / Spending / Allocation / Fund Exposure / Retirement</strong>: overruns, missed recurring charges, idle cash, funds without a look-through profile, a retirement plan that falls short.</li>
      </ul>
      <p class="text-muted small mb-0">Item ids name one concrete occurrence, so checking an item hides it only until the underlying issue changes (e.g. a new failing price-update run gets its own item). Data quality items count only the findings nobody has checked on the Diagnostics page.</p>`
  },
  chat: {
    title: "Chat",
    body: `
      <p>Ask questions about your portfolio in natural language, or paste a broker statement to extract transactions.</p>
      <ul class="mb-2">
        <li>Answers are generated by an LLM using your portfolio data — informational, not financial advice.</li>
        <li><strong>Enter</strong> sends; <strong>Shift+Enter</strong> adds a new line. On a phone or tablet Enter adds a new line and the send button sends.</li>
        <li>The <strong>answer depth</strong> picker chooses how much effort the next answer gets: <strong>Quick</strong> is cheap and fast, <strong>Standard</strong> suits most questions, <strong>Thorough</strong> reasons the most. Each answer shows its depth; hover it for the exact model.</li>
        <li><strong>Used N tools</strong> under an answer opens the data lookups the model made (tool, arguments, time) — if it isn't there, the answer came from the summary context only.</li>
        <li>A new thread is <strong>named automatically</strong> after its first answer; rename it from the thread list at any time.</li>
        <li><strong>Export</strong> saves the thread as Markdown or a web page (charts embedded as images), or opens the print dialog for a PDF. <strong>Write report from this thread</strong> asks the assistant for a structured report (up to a minute) and opens it on the Reports page.</li>
        <li><strong>Charts</strong> have a download (PNG) and an expand button; click a bar, slice or point to ask for that item in more detail. <strong>Tables</strong> have a CSV button and sort when you click a header.</li>
        <li>Under the latest answer, <strong>follow-up chips</strong> send a suggested next question, and <strong>Sources</strong> lists the web pages used. The bookmark button under an answer saves it as a report.</li>
        <li><strong>Web search</strong> (shown when the server offers it) lets the assistant look things up online. Searches leave this machine; your personal figures are not included in the queries.</li>
        <li><strong>Extract</strong> pulls buy/sell transactions out of pasted text for you to review before saving.</li>
        <li>Questions about the app itself ("how do I import from Coinbase?") or a term ("what is capex?") are answered from this Help and its glossary (tool <em>get_app_help</em>). The box at the bottom of the Help page opens such a thread here.</li>
      </ul>`
  },
  shortcuts: {
    title: "Keyboard shortcuts and search",
    body: `
      <p>Every page and common action is a few keys away. Press <kbd>?</kbd> anywhere for this list.</p>
      <ul class="mb-2">
        <li><strong>Ctrl K</strong> (<strong>⌘K</strong> on a Mac), <kbd>/</kbd>, or <strong>Search</strong> at the top of the sidebar (the magnifier on a phone) opens the <strong>command palette</strong>. Type part of a page, action or asset name: a word start, the initials (<em>nw</em> for Net Worth) or a few letters in order all match. <kbd>↑</kbd> <kbd>↓</kbd> move, <kbd>Enter</kbd> opens, <kbd>Esc</kbd> closes. With an empty search the items you used last come first.</li>
        <li>Choosing an <strong>asset</strong> opens it in the Research workbench. <strong>Ask AI</strong> (at the bottom when you typed three letters or more) starts a new chat thread with what you typed as the question.</li>
        <li>Actions: refresh this page, refresh prices, new transaction, add asset, settings, privacy blur, dark mode, this list.</li>
        <li><kbd>G</kbd> then a letter goes to a page: <kbd>D</kbd> Dashboard, <kbd>A</kbd> Action Items, <kbd>S</kbd> Spending, <kbd>T</kbd> Transactions, <kbd>I</kbd> Assets, <kbd>K</kbd> Brokers, <kbd>Y</kbd> Analytics, <kbd>R</kbd> Research, <kbd>J</kbd> Decisions, <kbd>E</kbd> Reports, <kbd>V</kbd> Watchlist, <kbd>B</kbd> Budget, <kbd>U</kbd> Utilities, <kbd>O</kbd> Goals, <kbd>W</kbd> Wealth Simulator, <kbd>N</kbd> Net Worth, <kbd>L</kbd> Loans &amp; Mortgage, <kbd>C</kbd> AI Chat, <kbd>M</kbd> Import / Export, <kbd>X</kbd> Diagnostics, <kbd>H</kbd> Help &amp; Guide.</li>
        <li><kbd>R</kbd> refreshes the current page's data; <kbd>.</kbd> turns the privacy blur on or off.</li>
      </ul>
      <p class="text-muted small mb-0">Single keys only work when you are not typing in a field and no dialog is open, so they never get in the way of typing. Browser shortcuts are left alone.</p>`
  },
};

// Glossary of financial terms and abbreviations used across the app, grouped
// for the Help page. Also exported to portf_server/data/app_help.json (run
// `node scripts/export_app_help.mjs`) so the AI chat's get_app_help tool can
// answer "what does X mean?"; a JS test fails when that file is stale.
window.HELP_GLOSSARY = [
  // Company fundamentals (Research page, Yahoo Finance data)
  { cat: "Company fundamentals", term: "CapEx (capital expenditure)", def: "Money a company spends on long-lived assets: factories, equipment, data centres, software it capitalises. It is not an expense in the income statement in the year paid (it is depreciated over time) but it is cash out. Free cash flow = operating cash flow − CapEx." },
  { cat: "Company fundamentals", term: "OpEx (operating expenses)", def: "The day-to-day costs of running the business (salaries, rent, marketing, R&D), expensed in the year they occur. Contrast with CapEx." },
  { cat: "Company fundamentals", term: "Operating cash flow (OCF)", def: "Cash generated by the business's normal operations in a period, after working-capital changes and before investing or financing flows." },
  { cat: "Company fundamentals", term: "FCF (free cash flow)", def: "Operating cash flow minus CapEx: the cash left to pay dividends, buy back shares, pay down debt or acquire. Harder to flatter with accounting choices than earnings." },
  { cat: "Company fundamentals", term: "FCF yield", def: "Free cash flow per share divided by the share price (or FCF / market cap). A cash-based alternative to the earnings yield (1 / P/E)." },
  { cat: "Company fundamentals", term: "Revenue", def: "Total sales in a period (the top line), before any costs." },
  { cat: "Company fundamentals", term: "Gross margin", def: "(Revenue − cost of goods sold) / revenue. How much of each euro of sales is left after the direct cost of producing it." },
  { cat: "Company fundamentals", term: "Operating margin", def: "Operating income (EBIT) / revenue: profit from the core business after operating expenses, before interest and tax." },
  { cat: "Company fundamentals", term: "Profit margin (net margin)", def: "Net income / revenue: what is left for shareholders from each euro of sales after all costs, interest and tax." },
  { cat: "Company fundamentals", term: "EBIT", def: "Earnings Before Interest and Taxes — operating profit." },
  { cat: "Company fundamentals", term: "EBITDA", def: "Earnings Before Interest, Taxes, Depreciation and Amortisation. A rough proxy for operating cash generation that ignores CapEx, so it flatters capital-heavy companies." },
  { cat: "Company fundamentals", term: "D&A (depreciation & amortisation)", def: "The yearly non-cash charge that spreads the cost of past CapEx (depreciation) or acquired intangibles (amortisation) over their useful life." },
  { cat: "Company fundamentals", term: "EPS (earnings per share)", def: "Net income divided by the number of shares. Trailing EPS uses the last 12 months; forward EPS uses analysts' estimate for the next 12 months." },
  { cat: "Company fundamentals", term: "P/E (price-to-earnings)", def: "Share price / EPS: how many years of current earnings you pay for. Trailing P/E uses past earnings, forward P/E analysts' estimates. Only comparable within similar businesses." },
  { cat: "Company fundamentals", term: "PEG ratio", def: "P/E divided by the expected earnings growth rate (in %). Around 1 is often read as growth priced fairly; it inherits all the uncertainty of the growth estimate." },
  { cat: "Company fundamentals", term: "P/B (price-to-book)", def: "Share price / book value per share. Book value is assets minus liabilities on the balance sheet; useful for banks and insurers, less so for asset-light companies." },
  { cat: "Company fundamentals", term: "P/S (price-to-sales)", def: "Market cap / revenue. Used for companies without profits yet; ignores margins." },
  { cat: "Company fundamentals", term: "Market cap", def: "Share price × shares outstanding: what the market values the equity at." },
  { cat: "Company fundamentals", term: "EV (enterprise value)", def: "Market cap + debt − cash: the price of the whole business, independent of how it is financed." },
  { cat: "Company fundamentals", term: "EV/EBITDA", def: "Enterprise value divided by EBITDA. A valuation multiple that, unlike P/E, compares companies with different debt levels." },
  { cat: "Company fundamentals", term: "ROE (return on equity)", def: "Net income / shareholders' equity: profit generated per euro the owners have in the business. High debt can inflate it." },
  { cat: "Company fundamentals", term: "ROA (return on assets)", def: "Net income / total assets: how profitably a company uses everything it owns." },
  { cat: "Company fundamentals", term: "ROIC (return on invested capital)", def: "After-tax operating profit / (debt + equity invested). Above the cost of capital means growth creates value." },
  { cat: "Company fundamentals", term: "Debt / equity", def: "Total debt / shareholders' equity (Yahoo shows it as a percentage, so 150 = 1.5×). A leverage measure; normal levels differ a lot by sector." },
  { cat: "Company fundamentals", term: "Net debt", def: "Total debt minus cash. Negative means the company holds more cash than debt (a net cash position)." },
  { cat: "Company fundamentals", term: "Current ratio", def: "Current assets / current liabilities: can the company pay what falls due within a year? Below 1 can signal liquidity pressure." },
  { cat: "Company fundamentals", term: "Payout ratio", def: "Dividends / net income. Above ~100% means the dividend is paid from more than the year's earnings and may not be sustainable." },
  { cat: "Company fundamentals", term: "Dividend yield", def: "Dividends per share over the last (or next) 12 months / current share price." },
  { cat: "Company fundamentals", term: "Buyback", def: "A company repurchasing its own shares, returning cash to shareholders and raising EPS by reducing the share count." },
  { cat: "Company fundamentals", term: "Moat", def: "A durable competitive advantage (brand, network effects, switching costs, cost advantage) that protects a company's returns from competitors." },
  { cat: "Company fundamentals", term: "Fair value / margin of safety", def: "Fair value is your estimate of what a share is worth; buying well below it leaves a margin of safety against being wrong. The Research page stores fair, buy-below and sell-above prices." },

  // Returns and risk
  { cat: "Returns & risk", term: "IRR", def: "Internal Rate of Return — the money-weighted annual return that accounts for the timing and size of your buys/sells." },
  { cat: "Returns & risk", term: "TWR", def: "Time-Weighted Return — return that strips out the effect of deposits/withdrawals, for comparing to a benchmark." },
  { cat: "Returns & risk", term: "CAGR", def: "Compound Annual Growth Rate — the constant yearly rate that turns the start value into the end value over the period." },
  { cat: "Returns & risk", term: "Real return", def: "Return after inflation (the app uses euro-area HICP). A 5% gain in a 3% inflation year is about 2% real." },
  { cat: "Returns & risk", term: "HICP", def: "Harmonised Index of Consumer Prices — the euro area's official inflation measure, used for real returns." },
  { cat: "Returns & risk", term: "€STR", def: "Euro Short-Term Rate — the ECB's overnight rate, used as the risk-free rate in Sharpe, Sortino and alpha." },
  { cat: "Returns & risk", term: "Volatility", def: "Annualised standard deviation of returns: how widely the value swings. Not the same as the risk of permanent loss." },
  { cat: "Returns & risk", term: "Sharpe ratio", def: "(Return − risk-free rate) / volatility: return earned per unit of total risk." },
  { cat: "Returns & risk", term: "Sortino ratio", def: "Like Sharpe but divides by downside volatility only, so upside swings are not penalised." },
  { cat: "Returns & risk", term: "Calmar ratio", def: "Annualised return / maximum drawdown." },
  { cat: "Returns & risk", term: "Beta", def: "How much the portfolio tends to move when the benchmark moves 1%. 1 = in line, below 1 = less sensitive." },
  { cat: "Returns & risk", term: "Alpha", def: "Return above what beta and the benchmark explain, after the risk-free rate." },
  { cat: "Returns & risk", term: "Max drawdown", def: "The largest peak-to-trough drop in portfolio value over the recorded history." },
  { cat: "Returns & risk", term: "HHI", def: "Herfindahl-Hirschman Index — a 0–10000 concentration score; lower means more diversified." },
  { cat: "Returns & risk", term: "Yield on cost", def: "Trailing-12-month dividends from a position divided by what you paid for it." },
  { cat: "Returns & risk", term: "Rebalancing", def: "Buying or selling to bring the portfolio back to its target allocation after markets have moved it." },
  { cat: "Returns & risk", term: "Look-through", def: "Seeing a fund's underlying holdings (asset class, region, sector) instead of counting the fund as one opaque line." },
  { cat: "Returns & risk", term: "GBM", def: "Geometric Brownian Motion — the stochastic model the Wealth Simulator uses to project future value." },
  { cat: "Returns & risk", term: "Monte Carlo", def: "Running many random simulated futures to see the range of outcomes (e.g. the 10th–90th percentile band) rather than one projection." },

  // Funds and ETFs
  { cat: "Funds & ETFs", term: "ETF / Index fund", def: "ETF = exchange-traded fund, bought on an exchange like a share; index fund = a mutual fund that tracks an index (e.g. Indexa Capital holdings). Tracked as separate asset types." },
  { cat: "Funds & ETFs", term: "TER / OCF (ongoing charges)", def: "Total Expense Ratio / Ongoing Charges Figure: the fund's yearly cost as a % of what you hold, taken out of the fund's value daily. Shown on the Analytics fees view." },
  { cat: "Funds & ETFs", term: "Reduction in yield", def: "How much all costs together lower your yearly return, e.g. 0.4% a year." },
  { cat: "Funds & ETFs", term: "NAV", def: "Net Asset Value — a fund's value per unit, calculated once a day; mutual funds are bought and sold at the NAV." },
  { cat: "Funds & ETFs", term: "Accumulating vs distributing", def: "Accumulating (Acc) funds reinvest dividends inside the fund; distributing (Dist) funds pay them out (taxed in Spain when paid)." },
  { cat: "Funds & ETFs", term: "UCITS", def: "EU fund regulation. EU retail investors can generally only buy UCITS ETFs (often Irish or Luxembourg domiciled)." },
  { cat: "Funds & ETFs", term: "ISIN", def: "International Securities Identification Number — a 12-character code (e.g. IE00…) that identifies a security; the ticker can differ per exchange, the ISIN does not." },
  { cat: "Funds & ETFs", term: "Tracking error", def: "How closely a fund follows its index; the gap comes from costs, sampling and cash drag." },
  { cat: "Funds & ETFs", term: "Currency hedged", def: "A fund share class that offsets currency moves (e.g. USD vs EUR) so you get the asset's local return, at a small cost." },
  { cat: "Funds & ETFs", term: "Robo-advisor (managed account)", def: "An account where a provider chooses and rebalances the funds (e.g. Indexa Capital). The app tracks its holdings but never suggests trades in it." },
  { cat: "Funds & ETFs", term: "GBX", def: "UK pence — some London-listed prices are quoted in pence (÷100 for GBP)." },

  // Spanish tax
  { cat: "Spanish tax", term: "IRPF", def: "Impuesto sobre la Renta de las Personas Físicas — Spanish personal income tax; investment income sits in the “savings base”." },
  { cat: "Spanish tax", term: "Base del ahorro (savings base)", def: "The part of IRPF for investment income: gains, dividends, interest. Taxed in brackets of 19%–30% (2025 rates), separately from salary." },
  { cat: "Spanish tax", term: "FIFO", def: "First-In, First-Out — the oldest shares are sold first when computing cost basis and realised gains (mandatory in Spain for identical securities)." },
  { cat: "Spanish tax", term: "Traspaso", def: "A transfer between Spanish-registered mutual funds without selling: the gain is not taxed until you finally sell. Not available for ETFs or most stocks." },
  { cat: "Spanish tax", term: "Antiaplicación (wash-sale rule)", def: "Art. 33.5 LIRPF: a loss on a sale cannot be declared if you buy the same security within 2 months before or after (1 year for unlisted fund units); it is deferred until those shares are sold." },
  { cat: "Spanish tax", term: "Modelo 720 / 721", def: "Informative returns on assets held outside Spain, filed from 1 January to 31 March: 720 for accounts and for securities and funds, 721 for crypto. Due when a block is above €50,000, and again only after it grows by more than €20,000." },
  { cat: "Spanish tax", term: "Tax-loss harvesting", def: "Selling a position at a loss to offset gains realised in the same year. Losses not used can be carried forward four years." },
  { cat: "Spanish tax", term: "Loss carry-forward", def: "Net savings-base losses that could not be offset in a year can offset gains in the following four years." },
  { cat: "Spanish tax", term: "Retención", def: "Tax withheld at source (19% in Spain on dividends and interest) and credited against your final IRPF bill. Foreign withholding can partly be credited too." },
  { cat: "Spanish tax", term: "Modelo 720 / 721", def: "Information returns for assets held abroad over €50,000 (720: accounts, securities, property; 721: crypto held abroad)." },
  { cat: "Spanish tax", term: "Modelo 130", def: "Quarterly IRPF prepayment for the self-employed (autónomos); the cash-flow forecast can reserve for it." },

  // Personal finance and loans
  { cat: "Personal finance & loans", term: "Net worth", def: "Everything you own (investments, cash, property, other assets) minus everything you owe (mortgage, loans)." },
  { cat: "Personal finance & loans", term: "Savings rate", def: "The share of income not spent in a month: (income − spending) / income." },
  { cat: "Personal finance & loans", term: "Emergency fund", def: "Cash to cover several months of essential spending (often 3–6) without selling investments." },
  { cat: "Personal finance & loans", term: "FIRE", def: "Financial Independence, Retire Early — a savings/investing target where assets cover your living costs." },
  { cat: "Personal finance & loans", term: "Safe withdrawal rate", def: "The share of a portfolio you can spend each year with a low chance of running out (the classic '4% rule' comes from US data over 30 years)." },
  { cat: "Personal finance & loans", term: "Euribor", def: "The euro interbank rate that Spanish variable mortgages follow (usually 12-month Euribor + a spread)." },
  { cat: "Personal finance & loans", term: "TIN / TAE", def: "TIN is the nominal interest rate; TAE (APR) is the effective yearly rate including compounding and fees, the one to compare offers with." },
  { cat: "Personal finance & loans", term: "Amortisation", def: "Paying down a loan's principal. In a French (annuity) mortgage early payments are mostly interest; an extra payment can shorten the term or lower the instalment." },
  { cat: "Personal finance & loans", term: "LTV (loan-to-value)", def: "Outstanding loan / property value. Lower LTV means more equity in the home." },
  { cat: "Personal finance & loans", term: "Fixed / flexible / optional spending", def: "The app's essentiality levels: fixed is contractual (mortgage, insurance), flexible can come down (groceries, energy), optional can stop (restaurants, subscriptions)." },
  { cat: "Personal finance & loans", term: "PDT", def: "Portfolio Dividend Tracker — the spreadsheet format this app imports/exports and syncs with Google Sheets." },
];
