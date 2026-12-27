// pfm_invest.js — forecast, rebalancing, next euro, research scorecard, position caps.
// Classic script sharing one global scope; load order is defined in index.html.

// Forecast page
// ---------------------------------------------------------------------------

// Simulator field ids filled by GET /wealth-scenarios/prefill, keyed by the
// API's params name. Rates, volatility, horizon and confidence are
// assumptions and are never filled.
const FORECAST_PREFILL_FIELDS = {
    cash_amount: ['fcCashAmount', 'Cash'],
    stocks_amount: ['fcStocksAmount', 'Stocks'],
    bonds_amount: ['fcBondsAmount', 'Bonds'],
    stocks_contribution_monthly: ['fcStocksContribution', 'Monthly contribution'],
    mortgage_principal: ['fcMortgagePrincipal', 'Mortgage'],
    mortgage_rate_pct: ['fcMortgageRate', 'Mortgage rate'],
    mortgage_payment_monthly: ['fcMonthlyPayment', 'Mortgage payment'],
};

// Pure: the prefill response -> { values: {fieldId: string}, lines: [text] }.
// A null param leaves its field alone and is not mentioned. Each line names
// the value and where it came from; the server's notes follow.
// Unit-tested in web_client/js/tests/.
function forecastFromPrefill(prefill) {
    const params = (prefill && prefill.params) || {};
    const sources = (prefill && prefill.sources) || {};
    const values = {};
    const lines = [];
    for (const [key, [id, label]] of Object.entries(FORECAST_PREFILL_FIELDS)) {
        const v = params[key];
        if (v === null || v === undefined || !Number.isFinite(Number(v))) continue;
        const n = Number(v);
        values[id] = key === 'mortgage_rate_pct' ? String(n) : String(Math.round(n));
        const shown = key === 'mortgage_rate_pct' ? `${n}%` : Fmt.money(Math.round(n), 'EUR', 0);
        lines.push(`${label} ${shown}${sources[key] ? ` — ${sources[key]}` : ''}`);
    }
    return { values, lines: lines.concat((prefill && prefill.notes) || []) };
}
window.forecastFromPrefill = forecastFromPrefill;

// Pure: which empty inputs to fill on page open, from the same prefill
// response as "Fill from my data". Only cash, the mortgage and the monthly
// contribution, and only when
// the field is empty or 0, so a figure the user typed is never replaced.
// The mortgage rate and payment come along with the balance (a balance with a
// 0 payment would project a debt that only grows). `current` maps field id ->
// current string value. Returns { values: {fieldId: string}, lines: [text] }.
function forecastAutoFill(current, prefill) {
    const cur = current || {};
    const isEmpty = id => {
        const v = cur[id];
        return v === undefined || v === null || String(v).trim() === '' || Number(v) === 0;
    };
    const f = forecastFromPrefill(prefill);
    const sources = (prefill && prefill.sources) || {};
    const values = {};
    const lines = [];
    const take = (key) => {
        const id = FORECAST_PREFILL_FIELDS[key][0];
        if (!(id in f.values)) return false;
        values[id] = f.values[id];
        return true;
    };
    const cashId = FORECAST_PREFILL_FIELDS.cash_amount[0];
    if (isEmpty(cashId) && take('cash_amount') && Number(values[cashId]) !== 0) {
        lines.push(`Cash ${Fmt.money(Number(values[cashId]), 'EUR', 0)}${sources.cash_amount ? ` (${sources.cash_amount})` : ''}`);
    }
    const mortId = FORECAST_PREFILL_FIELDS.mortgage_principal[0];
    if (isEmpty(mortId) && take('mortgage_principal') && Number(values[mortId]) !== 0) {
        take('mortgage_rate_pct');
        const payId = FORECAST_PREFILL_FIELDS.mortgage_payment_monthly[0];
        if (isEmpty(payId)) take('mortgage_payment_monthly');
        lines.push(`Mortgage ${Fmt.money(Number(values[mortId]), 'EUR', 0)}${sources.mortgage_principal ? ` (${sources.mortgage_principal})` : ''}`);
    } else {
        // Nothing to amortise: leave the rate and payment alone.
        delete values[mortId];
    }
    // The monthly contribution: the same measured savings that Goals
    // suggests as a goal's contribution and retirement readiness adds until
    // retirement (income minus spending, Invest / House purchase / Building
    // not counted as spending). Only into an empty or 0 field.
    const contribId = FORECAST_PREFILL_FIELDS.stocks_contribution_monthly[0];
    if (isEmpty(contribId) && take('stocks_contribution_monthly') && Number(values[contribId]) !== 0) {
        lines.push(`Monthly contribution ${Fmt.money(Number(values[contribId]), 'EUR', 0)}${sources.stocks_contribution_monthly ? ` (${sources.stocks_contribution_monthly})` : ''}`);
    }
    if (values[contribId] !== undefined && Number(values[contribId]) === 0) delete values[contribId];
    if (values[cashId] !== undefined && Number(values[cashId]) === 0) delete values[cashId];
    return { values, lines };
}
window.forecastAutoFill = forecastAutoFill;

// Inflation assumed when turning a nominal return into the real return the
// simulator's inputs expect: the ECB's 2% medium-term target.
const ASSUMED_INFLATION_PCT = 2;
window.ASSUMED_INFLATION_PCT = ASSUMED_INFLATION_PCT;

// Pure: turn the analytics performance + risk payloads into forecast inputs.
// The money-weighted IRR is nominal, so the real rate takes off
// ASSUMED_INFLATION_PCT; volatility is annualised. Needs ≥3 snapshots.
// Returns { ok, rate, nominalRate, vol, snapshots } or { ok:false, reason }.
// Unit-tested in web_client/js/tests/.
function historyToForecast(perf, risk) {
    const snaps = (risk && risk.snapshots_used) || 0;
    if (snaps < 3) return { ok: false, reason: 'Not enough history yet — need a few more daily snapshots.' };
    const nominal = perf && typeof perf.money_weighted_irr_pct === 'number' ? perf.money_weighted_irr_pct : null;
    const vol = risk && typeof risk.volatility_pct === 'number' ? risk.volatility_pct : null;
    if (nominal == null || vol == null) return { ok: false, reason: 'Return/volatility unavailable.' };
    const rate = Math.round((nominal - ASSUMED_INFLATION_PCT) * 100) / 100;
    return { ok: true, rate, nominalRate: nominal, vol, snapshots: snaps };
}
window.historyToForecast = historyToForecast;

// Pure: decide how to place each selected goal's target on the forecast
// chart. A goal far outside the projection's natural value range (e.g. a
// €1M target against a projection maxing out around €50k) is flagged
// offChart instead of being drawn as a line — otherwise it would flatten
// the entire chart to make room for it. Unit-tested in web_client/js/tests/.
function computeGoalOverlays(goals, naturalMin, naturalMax, years) {
    const range = (naturalMax - naturalMin) || 1;
    const OFF_CHART_FACTOR = 1.5;
    return (goals || []).map(g => {
        const target = g.target_amount_eur || 0;
        const targetYear = Math.max(0, (g.months_left || 0) / 12);
        const offChart = target > naturalMax + range * OFF_CHART_FACTOR
            || target < naturalMin - range * OFF_CHART_FACTOR;
        return {
            id: g.id,
            name: g.name,
            target,
            targetYear,
            onChartYear: targetYear <= years,
            offChart,
        };
    });
}
window.computeGoalOverlays = computeGoalOverlays;

// Per-asset GBM projection, with an optional monthly contribution added
// as an ordinary annuity (annual compounding, deposits at each year-end
// — the same order of approximation as the rest of this model).
// Returns array[0..years] of { year, mean, high, low }
// Module-scope (not trapped in setupForecastPage's closure) so the
// Dashboard's Wealth Simulator preview card can reuse it without duplicating
// the math — see loadDashboardForecastPreview().
// Upper edge of a projection chart's y-axis. A wide confidence band (95% over
// 30 years reaches ~6x the expected value) would otherwise flatten the
// expected path against the baseline, so the axis stops at `factor` times
// the highest expected value and the band is clipped (and labelled) above it.
function projectionAxisMax(data, factor, extraVals) {
    const f = factor || 2.5;
    const meanMax = Math.max(0, ...data.map(p => p.netWorth), ...(extraVals || []));
    const bandMax = Math.max(0, ...data.map(p => p.netWorthHigh), ...(extraVals || []));
    const cap = meanMax * f;
    return (meanMax > 0 && bandMax > cap) ? { max: cap, clipped: true } : { max: bandMax, clipped: false };
}
window.projectionAxisMax = projectionAxisMax;

function projectAccount(startAmount, annualRatePct, volatility, years, sigma, monthlyContribution) {
    const r = annualRatePct / 100;
    const contribution = monthlyContribution || 0;
    const points = [];
    for (let i = 0; i <= years; i++) {
        const grown = startAmount * Math.pow(1 + r, i);
        const contributed = contribution <= 0 ? 0
            : r > 0 ? contribution * 12 * ((Math.pow(1 + r, i) - 1) / r)
            : contribution * 12 * i;
        const mean = grown + contributed;
        const totalVol = volatility * Math.sqrt(i || 0.5);
        points.push({
            year: i,
            mean: Math.max(0, mean),
            high: Math.max(0, mean * Math.exp(sigma * totalVol)),
            low:  Math.max(0, mean * Math.exp(-sigma * totalVol))
        });
    }
    return points;
}
window.projectAccount = projectAccount;

// Full projection: assets + mortgage amortization + net worth.
// Returns { data[], mortgagePaidOffYear, totalInterestPaid }
function runProjection(cashAmt, cashRate, stocksAmt, stocksRate, bondsAmt, bondsRate,
                       mortgagePrincipal, mortgageRate, monthlyPayment, years, sigma, stocksVol,
                       stocksMonthlyContribution) {
    const VOLATILITY = { cash: 0.01, bonds: 0.06, stocks: 0.16 };

    const cashProj   = projectAccount(cashAmt,   cashRate,   VOLATILITY.cash,   years, sigma);
    const stocksProj = projectAccount(stocksAmt, stocksRate, (stocksVol != null ? stocksVol : VOLATILITY.stocks), years, sigma, stocksMonthlyContribution);
    const bondsProj  = projectAccount(bondsAmt,  bondsRate,  VOLATILITY.bonds,  years, sigma);

    let currentMortgage     = mortgagePrincipal;
    const mRate             = mortgageRate / 100 / 12;
    let mortgagePaidOffYear = null;
    let totalInterestPaid   = 0;

    const data = [];

    for (let i = 0; i <= years; i++) {
        // Month-by-month amortization for year i
        if (i > 0 && currentMortgage > 0) {
            for (let m = 0; m < 12; m++) {
                if (currentMortgage <= 0) break;
                const interest = currentMortgage * mRate;
                totalInterestPaid += interest;
                const principal = monthlyPayment - interest;
                currentMortgage -= principal;
            }
            if (currentMortgage < 0) currentMortgage = 0;
            if (currentMortgage === 0 && mortgagePaidOffYear === null) {
                mortgagePaidOffYear = i;
            }
        }

        const assetMean = cashProj[i].mean + stocksProj[i].mean + bondsProj[i].mean;
        const assetHigh = cashProj[i].high + stocksProj[i].high + bondsProj[i].high;
        const assetLow  = cashProj[i].low  + stocksProj[i].low  + bondsProj[i].low;

        data.push({
            year:          i,
            assets:        assetMean,
            assetsHigh:    assetHigh,
            assetsLow:     assetLow,
            mortgage:      currentMortgage,
            netWorth:      assetMean - currentMortgage,
            netWorthHigh:  assetHigh - currentMortgage,
            netWorthLow:   assetLow  - currentMortgage
        });
    }

    return { data, mortgagePaidOffYear, totalInterestPaid };
}
window.runProjection = runProjection;

const FORECAST_CONFIG_KEY = 'pfmForecastConfig';

// Persists everything the Wealth Simulator's Run button used *except* the
// stocks amount, which always tracks live holdings (loadStartValue()) rather
// than a stale saved figure — read back both by the Forecast page itself
// (prefill on load) and by the Dashboard's live preview card.
function saveForecastConfig(cfg) {
    try {
        localStorage.setItem(FORECAST_CONFIG_KEY, JSON.stringify(cfg));
    } catch (e) { /* localStorage unavailable (private mode / quota) — skip persistence */ }
}
function loadForecastConfig() {
    try {
        const raw = localStorage.getItem(FORECAST_CONFIG_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
}
window.saveForecastConfig = saveForecastConfig;
window.loadForecastConfig = loadForecastConfig;

// ---------------------------------------------------------------------------
// Saved scenarios — pure helpers (unit-tested in web_client/js/tests/)
// ---------------------------------------------------------------------------

// The page's input config (strings, camelCase, the pfmForecastConfig shape)
// against the API's params (numbers, snake_case). One map, two directions.
const FORECAST_PARAM_KEYS = {
    cashAmount: 'cash_amount', cashRate: 'cash_rate_pct',
    stocksAmount: 'stocks_amount', stocksRate: 'stocks_rate_pct', stocksVol: 'stocks_vol_pct',
    stocksContribution: 'stocks_contribution_monthly',
    bondsAmount: 'bonds_amount', bondsRate: 'bonds_rate_pct',
    mortgagePrincipal: 'mortgage_principal', mortgageRate: 'mortgage_rate_pct',
    monthlyPayment: 'mortgage_payment_monthly',
    years: 'years', confidence: 'confidence_z',
};
const FORECAST_PARAM_DEFAULTS = {
    cash_amount: 0, cash_rate_pct: 1.5, stocks_amount: 0, stocks_rate_pct: 8, stocks_vol_pct: 16,
    stocks_contribution_monthly: 0, bonds_amount: 0, bonds_rate_pct: 4,
    mortgage_principal: 0, mortgage_rate_pct: 3.5, mortgage_payment_monthly: 0,
    years: 30, confidence_z: 0.674,
};

function forecastParamsFromInputs(cfg) {
    const out = {};
    Object.entries(FORECAST_PARAM_KEYS).forEach(([inputKey, paramKey]) => {
        const raw = cfg ? cfg[inputKey] : undefined;
        const n = paramKey === 'years' ? parseInt(raw, 10) : parseFloat(raw);
        out[paramKey] = Number.isFinite(n) ? n : FORECAST_PARAM_DEFAULTS[paramKey];
    });
    return out;
}
window.forecastParamsFromInputs = forecastParamsFromInputs;

function forecastInputsFromParams(params) {
    const out = {};
    Object.entries(FORECAST_PARAM_KEYS).forEach(([inputKey, paramKey]) => {
        const v = params && params[paramKey] != null ? params[paramKey] : FORECAST_PARAM_DEFAULTS[paramKey];
        out[inputKey] = String(v);
    });
    return out;
}
window.forecastInputsFromParams = forecastInputsFromParams;

// runProjection() with the API's params object instead of 13 positionals.
function runProjectionFromParams(p) {
    const q = Object.assign({}, FORECAST_PARAM_DEFAULTS, p || {});
    return runProjection(
        q.cash_amount, q.cash_rate_pct, q.stocks_amount, q.stocks_rate_pct,
        q.bonds_amount, q.bonds_rate_pct, q.mortgage_principal, q.mortgage_rate_pct,
        q.mortgage_payment_monthly, q.years, q.confidence_z, q.stocks_vol_pct / 100,
        q.stocks_contribution_monthly
    );
}
window.runProjectionFromParams = runProjectionFromParams;

const WEALTH_TRACKING_STATUS = {
    on_track:    { label: 'On track',          cls: 'pfm-chip pfm-tag pfm-chip-good' },
    ahead:       { label: 'Ahead of plan',     cls: 'pfm-chip pfm-tag pfm-chip-good' },
    behind:      { label: 'Behind plan',       cls: 'pfm-chip pfm-tag pfm-chip-warn' },
    too_early:   { label: 'Too early to tell', cls: 'pfm-chip pfm-tag' },
    no_baseline: { label: 'No baseline',       cls: 'pfm-chip pfm-tag' },
};

function wealthTrackingBadgeHtml(status) {
    const st = WEALTH_TRACKING_STATUS[status] || WEALTH_TRACKING_STATUS.no_baseline;
    return `<span class="badge ${st.cls}">${st.label}</span>`;
}
window.wealthTrackingBadgeHtml = wealthTrackingBadgeHtml;

// "+€1,234" / "−€1,234" — the sign carried outside the money format.
function signedEurWhole(v) {
    const n = parseFloat(v) || 0;
    return (n < 0 ? '−' : '+') + fmtEurWhole(Math.abs(n));
}
window.signedEurWhole = signedEurWhole;

// Plan-vs-actual sentence(s) for one scenario's tracking block.
// compact: a single line for the Dashboard card.
function wealthTrackingHtml(tr, opts) {
    const compact = !!(opts && opts.compact);
    if (!tr) return '';
    const amt = v => Fmt.amt(esc(signedEurWhole(v)));
    const since = tr.baseline_date ? Fmt.date(tr.baseline_date) : null;
    if (tr.status === 'no_baseline') {
        return `<span class="text-muted">No net worth baseline${since ? ` (saved ${esc(since)})` : ''} — the balance sheet was unavailable when this scenario was saved. Re-baseline to start tracking.</span>`;
    }
    if (compact) {
        return `${wealthTrackingBadgeHtml(tr.status)} <span class="text-muted">${amt(tr.actual_change_eur)} vs ${amt(tr.expected_change_eur)} expected since ${esc(since || '?')}</span>`;
    }
    const days = tr.days_elapsed != null ? ` (${tr.days_elapsed} days)` : '';
    const parts = [
        `Since <strong>${esc(since || '?')}</strong>${days}: net worth ${amt(tr.actual_change_eur)}, the plan expected ${amt(tr.expected_change_eur)} (likely range ${amt(tr.expected_low_change_eur)} to ${amt(tr.expected_high_change_eur)}).`,
    ];
    if (tr.gap_eur != null) {
        const pct = tr.gap_pct != null ? ` (${tr.gap_pct >= 0 ? '+' : '−'}${Math.abs(tr.gap_pct).toFixed(1)}% of the baseline net worth)` : '';
        parts.push(`Gap to plan: <strong>${amt(tr.gap_eur)}</strong>${esc(pct)}.`);
    }
    if (tr.status === 'too_early') parts.push('<span class="text-muted">A verdict needs at least 30 days of tracking.</span>');
    if (tr.status === 'behind') parts.push('<span class="text-muted">Check the return assumptions, or re-baseline if the plan has changed.</span>');
    return parts.join(' ');
}
window.wealthTrackingHtml = wealthTrackingHtml;

// The opening message of an AI chat thread about a scenario. `view` is the
// API's scenario (name, params, summary, tracking, baseline_date); for the
// unsaved inputs the caller builds the same shape client-side.
function scenarioChatMessage(view) {
    const p = view.params || {};
    const s = view.summary || {};
    const eur = v => fmtEurWhole(v);
    const lines = [
        `Review my Wealth Simulator scenario "${view.name}"${view.baseline_date ? ` (saved ${view.baseline_date}; it is in get_wealth_scenarios)` : ' (not saved yet)'}.`,
        `Inputs: cash ${eur(p.cash_amount)} at ${p.cash_rate_pct}%, stocks/ETFs ${eur(p.stocks_amount)} at ${p.stocks_rate_pct}% real return with ${p.stocks_vol_pct}% volatility and ${eur(p.stocks_contribution_monthly)}/month added, bonds ${eur(p.bonds_amount)} at ${p.bonds_rate_pct}%` +
            (p.mortgage_principal > 0 ? `, mortgage ${eur(p.mortgage_principal)} at ${p.mortgage_rate_pct}% paying ${eur(p.mortgage_payment_monthly)}/month` : ', no mortgage') +
            `; horizon ${p.years} years.`,
        `Expected net worth at year ${s.horizon_years != null ? s.horizon_years : p.years}: ${eur(s.final_net_worth_eur)} (likely range ${eur(s.final_net_worth_low_eur)} to ${eur(s.final_net_worth_high_eur)})` +
            (s.mortgage_paid_off_year ? `, mortgage paid off in year ${s.mortgage_paid_off_year}.` : '.'),
    ];
    const tr = view.tracking;
    if (tr && tr.status && tr.status !== 'no_baseline') {
        lines.push(`Tracking: ${(WEALTH_TRACKING_STATUS[tr.status] || {}).label || tr.status} — net worth ${signedEurWhole(tr.actual_change_eur)} since ${Fmt.date(tr.baseline_date)} vs ${signedEurWhole(tr.expected_change_eur)} expected.`);
    }
    lines.push('Are the return and volatility assumptions reasonable for my actual portfolio and history? Am I on track, and what single change would improve the outcome most?');
    return lines.join('\n');
}
window.scenarioChatMessage = scenarioChatMessage;

// Pure: data-tone for the Wealth Simulator result tiles, keyed by card id.
// Gains are signed; a net worth only turns red when it is below zero.
function forecastTileTones(finalData, gains) {
    const neg = v => (parseFloat(v) < 0 ? 'neg' : '');
    return {
        fcSumNetWorthCard: neg(finalData && finalData.netWorth),
        fcSumLowCard: neg(finalData && finalData.netWorthLow),
        fcSumHighCard: neg(finalData && finalData.netWorthHigh),
        fcSumGainsCard: anSignTone(gains),
    };
}
window.forecastTileTones = forecastTileTones;

// Euro amount fields on the Wealth Simulator are text inputs that show
// thousands separators ("12,345" or "12.345" by the number-format setting).
// Pure: the typed or shown text -> a number, or null when it is not one.
// The shared pfmParseNumber (pfm_core.js) with one difference: these are
// whole-euro balances, so one mark followed by exactly three digits is
// always thousands ("2.500", "12,345"), whatever the setting.
function parseEuroAmount(text) {
    const p = pfmParseNumber(text, { threeDigits: 'group' });
    return p.error ? null : p.value;
}
window.parseEuroAmount = parseEuroAmount;

// Pure: a number -> the text an amount field shows (grouped, at most two
// decimals, no symbol: the field has its own euro sign). '' for no number.
function formatEuroAmount(n) {
    const v = typeof n === 'number' ? n : parseFloat(n);
    if (!Number.isFinite(v)) return '';
    return Fmt.num(v, 0, 2);
}
window.formatEuroAmount = formatEuroAmount;

// Wait after the last keystroke before the simulator redraws.
const FORECAST_AUTORUN_MS = 400;

// Wealth Simulator inputs and their documented ranges (the same min/max as
// the number fields in index.html). Rates are % a year.
const FORECAST_INPUT_RULES = {
    fcCashRate: { kind: 'pct', min: 0, max: 15, label: 'Cash return' },
    fcStocksRate: { kind: 'pct', min: -5, max: 40, label: 'Stocks return' },
    fcStocksVol: { kind: 'pct', min: 0, max: 100, label: 'Stocks volatility' },
    fcBondsRate: { kind: 'pct', min: -2, max: 15, label: 'Bonds return' },
    fcMortgageRate: { kind: 'pct', min: 0, max: 10, label: 'Mortgage rate' },
    fcCashAmount: { kind: 'eur', label: 'Cash amount' },
    fcStocksAmount: { kind: 'eur', label: 'Stocks amount' },
    fcStocksContribution: { kind: 'eur', label: 'Monthly contribution' },
    fcBondsAmount: { kind: 'eur', label: 'Bonds amount' },
    fcMortgagePrincipal: { kind: 'eur', label: 'Outstanding balance' },
    fcMonthlyPayment: { kind: 'eur', label: 'Monthly payment' },
};
window.FORECAST_INPUT_RULES = FORECAST_INPUT_RULES;
// Amounts above this are a typo, not a plan (and would print in exponent form).
const FORECAST_MAX_EUR = 1e9;

// values: {inputId: raw string}; opts.required: ids that may not be empty
// (the stocks amount when holdings did not load). Returns {inputId: message}
// for every input outside its range; empty when all are valid. Pure.
function forecastInputIssues(values, opts) {
    const req = new Set((opts && opts.required) || []);
    const out = {};
    const pctFmt = v => String(v).replace('-', '−');
    Object.entries(FORECAST_INPUT_RULES).forEach(([id, r]) => {
        if (!values || !(id in values)) return;
        const raw = String(values[id] == null ? '' : values[id]).trim();
        if (r.kind === 'pct') {
            const range = `between ${pctFmt(r.min)} and ${pctFmt(r.max)}%`;
            const n = raw === '' ? NaN : Number(raw);
            if (!Number.isFinite(n)) out[id] = `${r.label}: enter a number ${range}.`;
            else if (n < r.min || n > r.max) out[id] = `${r.label} must be ${range}.`;
            return;
        }
        if (raw === '') {
            if (req.has(id)) out[id] = `${r.label}: enter an amount, your holdings did not load.`;
            return;
        }
        const n = parseEuroAmount(raw);
        if (n === null || !Number.isFinite(n)) out[id] = `${r.label}: enter an amount in euros, for example 25000.`;
        else if (n < 0) out[id] = `${r.label} cannot be negative.`;
        else if (n > FORECAST_MAX_EUR) out[id] = `${r.label} must be at most ${Fmt.money(FORECAST_MAX_EUR, 'EUR', 0)}.`;
    });
    return out;
}
window.forecastInputIssues = forecastInputIssues;

// The polite announcement after a recompute (no markup). Pure.
function forecastAnnounceText(years, netWorth, low, high, fmt) {
    const f = fmt || (v => String(Math.round(v)));
    return `Updated: in year ${years}, projected net worth ${f(netWorth)}, likely ${f(low)} to ${f(high)}.`;
}
window.forecastAnnounceText = forecastAnnounceText;

function setupForecastPage() {
    // DOM refs - asset allocation inputs
    const cashAmountInput   = document.getElementById('fcCashAmount');
    const cashRateInput     = document.getElementById('fcCashRate');
    const stocksAmountInput = document.getElementById('fcStocksAmount');
    const stocksRateInput   = document.getElementById('fcStocksRate');
    const stocksVolInput    = document.getElementById('fcStocksVol');
    const stocksContributionInput = document.getElementById('fcStocksContribution');
    const bondsAmountInput  = document.getElementById('fcBondsAmount');
    const bondsRateInput    = document.getElementById('fcBondsRate');
    const startNote         = document.getElementById('fcStartValueNote');
    const refreshBtn        = document.getElementById('fcRefreshBtn');
    const goalsListEl       = document.getElementById('fcGoalsList');

    // Mortgage inputs
    const mortgagePrincipalInput = document.getElementById('fcMortgagePrincipal');
    const mortgageRateInput      = document.getElementById('fcMortgageRate');
    const monthlyPaymentInput    = document.getElementById('fcMonthlyPayment');
    const mortgageMinNote        = document.getElementById('fcMortgageMinNote');
    const mortgagePayoffBadge    = document.getElementById('fcMortgagePayoffBadge');

    // Settings
    const yearsSlider  = document.getElementById('fcYears');
    const yearsDisplay = document.getElementById('fcYearsDisplay');
    const confSelect   = document.getElementById('fcConfidence');
    const inputsCol    = document.getElementById('fcInputsCol');
    const stickyEl     = document.getElementById('fcStickySum');

    // Chart + summary
    const chartSvg         = document.getElementById('fcChartSvg');
    const chartPlaceholder = document.getElementById('fcChartPlaceholder');
    const summaryRow       = document.getElementById('fcSummaryRow');
    const totalLiquidBadge = document.getElementById('fcTotalLiquidBadge');

    // Saved scenarios
    const scenariosListEl  = document.getElementById('fcScenariosList');
    const scenariosCountEl = document.getElementById('fcScenariosCount');
    const scenarioNameEl   = document.getElementById('fcScenarioName');
    const scenarioSaveBtn  = document.getElementById('fcScenarioSaveBtn');
    const scenarioNoteEl   = document.getElementById('fcScenarioNote');
    const trackingCard     = document.getElementById('fcTrackingCard');
    const trackingNameEl   = document.getElementById('fcTrackingName');
    const trackingBadgeEl  = document.getElementById('fcTrackingBadge');
    const trackingBodyEl   = document.getElementById('fcTrackingBody');
    const askAiBtn         = document.getElementById('fcAskAiBtn');
    const compareLegendEl  = document.getElementById('fcCompareLegend');
    // The API's scenario views, the one last loaded/saved (its tracking card
    // is shown), and the ids overlaid on the chart for comparison.
    let _fcScenarios = [];
    let _fcActiveId = null;
    const _fcCompare = new Set();

    if (!inputsCol) return;

    // Euro amount fields: shown with thousands separators, read through
    // parseEuroAmount (never parseFloat, which stops at the first comma).
    const amountInputs = [cashAmountInput, stocksAmountInput, stocksContributionInput,
        bondsAmountInput, mortgagePrincipalInput, monthlyPaymentInput].filter(Boolean);
    const amt = el => (el ? (parseEuroAmount(el.value) || 0) : 0);
    function formatAmountInput(el) {
        const n = parseEuroAmount(el.value);
        if (n != null) el.value = formatEuroAmount(n);
    }
    // The field being typed in is left alone; it is formatted on blur.
    function formatAmountInputs() {
        amountInputs.forEach(el => { if (document.activeElement !== el) formatAmountInput(el); });
    }
    amountInputs.forEach(el => el.addEventListener('blur', () => formatAmountInput(el)));

    // Prefill from last-used settings (localStorage) — everything except the
    // stocks amount, which always tracks live holdings via loadStartValue().
    // A first-ever visit (nothing saved yet) leaves the HTML's hardcoded
    // default values untouched.
    const savedForecastConfig = loadForecastConfig();
    if (savedForecastConfig) {
        if (savedForecastConfig.cashAmount != null) cashAmountInput.value = savedForecastConfig.cashAmount;
        if (savedForecastConfig.cashRate != null) cashRateInput.value = savedForecastConfig.cashRate;
        if (savedForecastConfig.stocksRate != null) stocksRateInput.value = savedForecastConfig.stocksRate;
        if (savedForecastConfig.stocksVol != null && stocksVolInput) stocksVolInput.value = savedForecastConfig.stocksVol;
        if (savedForecastConfig.stocksContribution != null && stocksContributionInput) stocksContributionInput.value = savedForecastConfig.stocksContribution;
        if (savedForecastConfig.bondsAmount != null) bondsAmountInput.value = savedForecastConfig.bondsAmount;
        if (savedForecastConfig.bondsRate != null) bondsRateInput.value = savedForecastConfig.bondsRate;
        if (savedForecastConfig.mortgagePrincipal != null) mortgagePrincipalInput.value = savedForecastConfig.mortgagePrincipal;
        if (savedForecastConfig.mortgageRate != null) mortgageRateInput.value = savedForecastConfig.mortgageRate;
        if (savedForecastConfig.monthlyPayment != null) monthlyPaymentInput.value = savedForecastConfig.monthlyPayment;
        if (savedForecastConfig.years != null) yearsSlider.value = savedForecastConfig.years;
        if (savedForecastConfig.confidence != null) confSelect.value = savedForecastConfig.confidence;
        if (yearsDisplay) yearsDisplay.textContent = yearsSlider.value;
        syncDerived();
    }

    // Compact EUR formatter - uses abbreviated thousands/millions for chart labels
    function fmtEur(val) {
        const n = Math.round(val);
        if (Math.abs(n) >= 1000) return fmtEurShortSigned(n, { m: 2, k: 1 });
        return Fmt.money(n, 'EUR', 0);
    }

    // Load stocks starting value from holdings API
    async function loadStartValue() {
        if (startNote) startNote.textContent = 'Loading…';
        try {
            const data = await window.apiClient.getHoldings();
            const totalValue = parseFloat((data.summary && data.summary.total_value) || 0);
            stocksAmountInput.value = formatEuroAmount(Math.round(totalValue));
            if (startNote) {
                startNote.textContent = totalValue > 0
                    ? 'Auto-populated from current holdings.'
                    : 'Holdings total is zero or unavailable.';
            }
            updateTotalLiquidBadge();
        } catch (e) {
            // Never a 0 that passes for "no stocks": the field stays empty and
            // the projection waits for a value (forecastInputIssues).
            stocksAmountInput.value = '';
            stocksAmountInput.dataset.loadFailed = '1';
            if (startNote) startNote.innerHTML = cardErrorHtml('your holdings value', e, () => loadStartValue().then(() => scheduleForecast()));
            return;
        }
        delete stocksAmountInput.dataset.loadFailed;
    }

    // Load goals for the chart-overlay checklist
    let _fcGoalsCache = [];
    async function loadForecastGoals() {
        if (!goalsListEl) return;
        goalsListEl.innerHTML = 'Loading…';
        try {
            const goals = await window.apiClient.getGoals();
            _fcGoalsCache = Array.isArray(goals) ? goals : [];
            if (!_fcGoalsCache.length) {
                goalsListEl.innerHTML = '<span class="text-muted">No goals yet — add one on the Goals page.</span>';
                return;
            }
            goalsListEl.innerHTML = _fcGoalsCache.map((g, i) => `
                <label class="pfm-check-line d-flex">
                    <span class="pfm-check-hit"><input class="form-check-input fc-goal-check" type="checkbox" value="${g.id}" id="fcGoal${g.id}"></span>
                    <span>${esc(g.name || 'Goal')} <span class="text-muted">(${anFmtEur(g.target_amount_eur)} by ${g.target_date ? Fmt.date(g.target_date) : '—'})</span></span>
                </label>`).join('');
        } catch (e) {
            goalsListEl.innerHTML = cardErrorHtml('your goals', e, () => loadForecastGoals());
        }
    }
    function selectedForecastGoals() {
        if (!goalsListEl) return [];
        const checked = Array.from(goalsListEl.querySelectorAll('.fc-goal-check:checked')).map(cb => parseInt(cb.value));
        return _fcGoalsCache.filter(g => checked.includes(g.id));
    }
    window._fcLoadGoals = loadForecastGoals;

    // Update total liquid badge
    function updateTotalLiquidBadge() {
        const total = amt(cashAmountInput) + amt(stocksAmountInput) + amt(bondsAmountInput);
        if (totalLiquidBadge) totalLiquidBadge.textContent = 'Starting amount: ' + fmtEur(total);
    }

    // Update mortgage minimum-payment note
    function updateMortgageNote() {
        const principal = amt(mortgagePrincipalInput);
        const rate      = parseFloat(mortgageRateInput.value) || 0;
        const minPmt    = Math.ceil(principal * (rate / 100) / 12);
        if (principal > 0 && minPmt > 0) {
            mortgageMinNote.textContent = `Min interest-only payment: ${fmtEur(minPmt)}/month.`;
            const currentPmt = amt(monthlyPaymentInput);
            if (currentPmt > 0 && currentPmt < minPmt) {
                mortgageMinNote.textContent += ' Warning: payment is below interest — balance will grow!';
            }
        } else {
            mortgageMinNote.textContent = 'Leave at 0 if no mortgage.';
        }
    }

    // After the code (not the user) filled fields: format the amounts and
    // refresh the notes that depend on them.
    function syncDerived() {
        formatAmountInputs();
        updateTotalLiquidBadge();
        updateMortgageNote();
    }
    // SVG chart rendering. `compare` is [{name, data}] — other saved
    // scenarios' expected paths, drawn as dashed lines over this projection.
    function renderChart(projResult, totalStarting, years, goals, compare) {
        const { data, mortgagePaidOffYear } = projResult;
        compare = compare || [];
        const container = document.getElementById('fcChartContainer');
        const W = container.clientWidth || 600;
        const H = chartHeightFor(W, { min: 340, max: 480, ratio: 3.2 });
        const PAD = { top: 20, right: 20, bottom: 40, left: 72 };
        const innerW = W - PAD.left - PAD.right;
        const innerH = H - PAD.top - PAD.bottom;

        // A compared scenario's expected path counts towards the axis (it is
        // a line to read, not a band), so it is never clipped away.
        const compareVals = compare.flatMap(c => c.data.filter(p => p.year <= years).map(p => p.netWorth));
        const allVals = data.flatMap(p => [p.netWorthHigh, p.netWorthLow, p.mortgage, 0]).concat(compareVals);
        const axisCap = projectionAxisMax(data, 2.5, data.map(p => p.mortgage).concat(compareVals));
        const naturalMax = axisCap.max;
        const naturalMin = Math.min(...allVals, 0);

        const overlays = computeGoalOverlays(goals, naturalMin, naturalMax, years);
        const onChartOverlays = overlays.filter(o => !o.offChart);
        const offChartOverlays = overlays.filter(o => o.offChart);
        const goalChipsEl = document.getElementById('fcGoalChips');
        if (goalChipsEl) {
            goalChipsEl.innerHTML = offChartOverlays.map(o => `
                <span class="badge pfm-chip pfm-tag" title="Target is far outside this projection's range, so it isn't drawn as a line">
                    <i class="bi bi-bullseye me-1"></i>${esc(o.name || 'Goal')}: ${fmtEur(o.target)} — off-chart
                </span>`).join('');
        }

        // Round the axis out to "nice" steps (€250k, €500k …) so gridlines
        // land on readable values instead of arbitrary quarters of the range.
        const nt = niceTicks(
            Math.min(naturalMin, ...onChartOverlays.map(o => o.target)),
            Math.max(naturalMax, ...onChartOverlays.map(o => o.target)), 5);
        const maxVal = nt.hi;
        const minVal = nt.lo;
        const range  = maxVal - minVal || 1;

        function xScale(t) {
            return PAD.left + (t / years) * innerW;
        }
        function yScale(v) {
            return PAD.top + innerH - ((v - minVal) / range) * innerH;
        }
        function yTickFmt(v) {
            return fmtEurTick(v, nt.step);
        }
        function pathD(key) {
            return data.map((p, i) =>
                (i === 0 ? 'M' : 'L') + xScale(p.year).toFixed(1) + ',' + yScale(p[key]).toFixed(1)
            ).join(' ');
        }

        // Confidence band polygon: high to low reversed
        const bandPath = pathD('netWorthHigh') + ' '
            + data.slice().reverse().map(p =>
                'L' + xScale(p.year).toFixed(1) + ',' + yScale(p.netWorthLow).toFixed(1)
            ).join(' ') + ' Z';

        // Y-axis ticks
        const yTicks = nt.ticks.map(v => ({ v, y: yScale(v) }));

        // X-axis ticks (every 5 years + final year if needed)
        const xTicks = [];
        for (let t = 0; t <= years; t += 5) xTicks.push({ t, x: xScale(t) });
        if (years % 5 !== 0) xTicks.push({ t: years, x: xScale(years) });

        const startingNetWorth = data[0].netWorth;
        const startY = yScale(startingNetWorth);

        let payoffLine = '';
        if (mortgagePaidOffYear !== null && mortgagePaidOffYear <= years) {
            const px = xScale(mortgagePaidOffYear);
            const payoffText = `Paid off Yr ${mortgagePaidOffYear}`;
            // Near the right edge (a phone, a payoff late in the horizon) the
            // label flips to the line's left so it stays inside the chart.
            const payoffAt = svgLabelPlace(px, payoffText, PAD.left + innerW);
            payoffLine = `
                <line x1="${px.toFixed(1)}" y1="${PAD.top}" x2="${px.toFixed(1)}" y2="${(PAD.top + innerH).toFixed(1)}"
                      style="stroke:var(--viz-good)" stroke-width="1.5" stroke-dasharray="6 4"/>
                <text x="${payoffAt.x.toFixed(1)}" y="${(PAD.top + 14).toFixed(1)}" text-anchor="${payoffAt.anchor}" font-size="11" style="fill:var(--viz-good)">${esc(payoffText)}</text>
            `;
        }

        const hasMortgage = data[0].mortgage > 0;
        const mortgageLine = hasMortgage
            ? `<path d="${pathD('mortgage')}" fill="none" style="stroke:var(--viz-8)" stroke-width="2" stroke-dasharray="5 5"/>`
            : '';

        const zeroLine = minVal < 0
            ? `<line x1="${PAD.left}" y1="${yScale(0).toFixed(1)}" x2="${(PAD.left + innerW).toFixed(1)}" y2="${yScale(0).toFixed(1)}"
                     stroke="currentColor" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="3 3"/>`
            : '';

        // Compared scenarios: dashed expected paths, labelled at their end.
        const COMPARE_COLORS = ['var(--viz-6)', 'var(--viz-2)', 'var(--viz-5)', 'var(--viz-3)'];
        const compareLines = compare.map((c, i) => {
            const color = COMPARE_COLORS[i % COMPARE_COLORS.length];
            const pts = c.data.filter(p => p.year <= years);
            if (pts.length < 2) return '';
            const d = pts.map((p, j) => (j === 0 ? 'M' : 'L') + xScale(p.year).toFixed(1) + ',' + yScale(p.netWorth).toFixed(1)).join(' ');
            const last = pts[pts.length - 1];
            return `
                <path d="${d}" fill="none" style="stroke:${color}" stroke-width="1.8" stroke-dasharray="6 3" stroke-linejoin="round"/>
                <text x="${(xScale(last.year) - 6).toFixed(1)}" y="${(yScale(last.netWorth) - 6).toFixed(1)}" text-anchor="end" font-size="11" style="fill:${color}">${esc(c.name)}</text>`;
        }).join('');
        if (compareLegendEl) compareLegendEl.classList.toggle('d-none', compare.length === 0);

        const GOAL_COLORS = ['var(--viz-7)', 'var(--viz-4)', 'var(--viz-3)', 'var(--viz-5)'];
        const goalLines = onChartOverlays.map((o, i) => {
            const color = GOAL_COLORS[i % GOAL_COLORS.length];
            const gy = yScale(o.target);
            const label = `${esc(o.name || 'Goal')} — ${fmtEur(o.target)}`;
            let marker = `
                <line x1="${PAD.left}" y1="${gy.toFixed(1)}" x2="${(PAD.left + innerW).toFixed(1)}" y2="${gy.toFixed(1)}"
                      style="stroke:${color}" stroke-width="1.5" stroke-dasharray="2 3"/>
                <text x="${(PAD.left + innerW - 4).toFixed(1)}" y="${(gy - 4).toFixed(1)}" text-anchor="end" font-size="11" style="fill:${color}">${label}</text>`;
            if (o.onChartYear) {
                const gx = xScale(o.targetYear);
                marker += `
                <line x1="${gx.toFixed(1)}" y1="${PAD.top}" x2="${gx.toFixed(1)}" y2="${(PAD.top + innerH).toFixed(1)}"
                      style="stroke:${color}" stroke-width="1" stroke-dasharray="2 3" opacity="0.6"/>`;
            }
            return marker;
        }).join('');

        const svg = chartSvg;
        svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
        svg.setAttribute('height', H);
        svg.style.display = 'block';

        const confPct = { '0.674': '50%', '1.0': '68%', '1.96': '95%', '2.576': '99%' }[String(confSelect.value)] || '';
        const clipNote = axisCap.clipped
            ? `<text x="${(PAD.left + innerW - 4).toFixed(1)}" y="${(PAD.top + 12).toFixed(1)}" text-anchor="end" font-size="11" fill="currentColor" fill-opacity="0.6">${confPct} range continues above ${esc(yTickFmt(maxVal))} — hover for its top</text>`
            : '';
        svg.innerHTML = `
            <defs>
                <clipPath id="fcPlotClip"><rect x="${PAD.left}" y="${PAD.top}" width="${innerW}" height="${innerH}"/></clipPath>
            </defs>

            <!-- Grid lines -->
            ${yTicks.map(t => `
                <line x1="${PAD.left}" y1="${t.y.toFixed(1)}" x2="${(PAD.left + innerW).toFixed(1)}" y2="${t.y.toFixed(1)}"
                      stroke="currentColor" stroke-opacity="0.12" stroke-width="1"/>
            `).join('')}

            ${zeroLine}

            <!-- Confidence band (clipped to the plot when the axis is capped) -->
            <g clip-path="url(#fcPlotClip)">
            <path d="${bandPath}" style="fill:var(--viz-1)" opacity="0.14" stroke="none"/>

            <!-- Under net-worth-line fill -->
            <path d="${pathD('netWorth')} L${xScale(years).toFixed(1)},${(PAD.top + innerH).toFixed(1)} L${xScale(0).toFixed(1)},${(PAD.top + innerH).toFixed(1)} Z"
                  style="fill:var(--viz-1)" opacity="0.06"/>

            <!-- Band edges (dashed) -->
            <path d="${pathD('netWorthHigh')}" fill="none" style="stroke:var(--viz-1)" stroke-opacity="0.5" stroke-width="1" stroke-dasharray="4 3"/>
            <path d="${pathD('netWorthLow')}"  fill="none" style="stroke:var(--viz-1)" stroke-opacity="0.5" stroke-width="1" stroke-dasharray="4 3"/>
            </g>
            ${clipNote}

            <!-- Net worth mean line -->
            <path d="${pathD('netWorth')}" fill="none" style="stroke:var(--viz-1)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>

            <!-- Mortgage balance line -->
            ${mortgageLine}

            <!-- Mortgage payoff marker -->
            ${payoffLine}

            <!-- Goal target lines -->
            ${goalLines}

            <!-- Compared scenarios -->
            <g clip-path="url(#fcPlotClip)">${compareLines}</g>

            <!-- Starting net worth marker -->
            <line x1="${PAD.left}" y1="${startY.toFixed(1)}" x2="${(PAD.left + innerW).toFixed(1)}" y2="${startY.toFixed(1)}"
                  stroke="currentColor" stroke-opacity="0.4" stroke-width="1" stroke-dasharray="6 4"/>
            <text x="${(PAD.left + 4).toFixed(1)}" y="${(startY - 4).toFixed(1)}" font-size="11" fill="currentColor" fill-opacity="0.65">Current</text>

            <!-- Y-axis labels -->
            ${yTicks.map(t => `
                <text x="${(PAD.left - 6).toFixed(1)}" y="${(t.y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="currentColor" fill-opacity="0.65">${yTickFmt(t.v)}</text>
            `).join('')}

            <!-- X-axis labels -->
            ${xTicks.map(t => `
                <text x="${t.x.toFixed(1)}" y="${(PAD.top + innerH + 16).toFixed(1)}" text-anchor="middle" font-size="11" fill="currentColor" fill-opacity="0.65">Yr ${t.t}</text>
            `).join('')}

            <!-- Axis lines -->
            <line x1="${PAD.left}" y1="${(PAD.top + innerH).toFixed(1)}" x2="${(PAD.left + innerW).toFixed(1)}" y2="${(PAD.top + innerH).toFixed(1)}" stroke="currentColor" stroke-opacity="0.3" stroke-width="1"/>

            <!-- Endpoint dot on mean net worth -->
            <circle cx="${xScale(years).toFixed(1)}" cy="${yScale(data[years].netWorth).toFixed(1)}" r="5"
                    style="fill:var(--viz-1);stroke:var(--viz-surface);stroke-width:2"/>
        `;

        // Hover: one tooltip per projected year with the expected path, the
        // confidence range, and the mortgage balance when there is one.
        const thisYear = new Date().getFullYear();
        const hoverSeries = [{ y: i => yScale(data[i].netWorth), color: 'var(--viz-1)' }];
        if (hasMortgage) hoverSeries.push({ y: i => yScale(data[i].mortgage), color: 'var(--viz-8)' });
        attachLineHover(svg, {
            W, top: PAD.top, bottom: PAD.top + innerH, left: PAD.left, right: PAD.left + innerW,
            xs: data.map(p => xScale(p.year)),
            series: hoverSeries,
            html: i => {
                const p = data[i];
                const rows = [
                    { label: 'Expected', value: fmtEurWhole(p.netWorth), color: 'var(--viz-1)' },
                    { label: `${confPct} range`.trim(), value: `${fmtEurWhole(p.netWorthLow)} – ${fmtEurWhole(p.netWorthHigh)}` },
                ];
                if (hasMortgage) rows.push({ label: 'Mortgage left', value: fmtEurWhole(p.mortgage), color: 'var(--viz-8)', dashed: true });
                if (i > 0) rows.push({ label: 'vs today', value: signedEurWhole(p.netWorth - data[0].netWorth) });
                compare.forEach((c, k) => {
                    const cp = c.data[i];
                    if (cp) rows.push({ label: c.name, value: fmtEurWhole(cp.netWorth), color: COMPARE_COLORS[k % COMPARE_COLORS.length], dashed: true });
                });
                return chartTipHtml(p.year === 0 ? 'Today' : `Year ${p.year} (${thisYear + p.year})`, rows);
            },
        });

        // The placeholder carries Bootstrap's d-flex (display:flex !important),
        // so an inline display:none never hid it; swap the class instead.
        chartPlaceholder.classList.remove('d-flex');
        chartPlaceholder.classList.add('d-none');
    }

    // Everything the inputs hold, in the pfmForecastConfig shape (strings).
    function collectInputs() {
        return {
            cashAmount: String(amt(cashAmountInput)),
            cashRate: cashRateInput.value,
            stocksAmount: String(amt(stocksAmountInput)),
            stocksRate: stocksRateInput.value,
            stocksVol: stocksVolInput ? stocksVolInput.value : '16',
            stocksContribution: String(amt(stocksContributionInput)),
            bondsAmount: String(amt(bondsAmountInput)),
            bondsRate: bondsRateInput.value,
            mortgagePrincipal: String(amt(mortgagePrincipalInput)),
            mortgageRate: mortgageRateInput.value,
            monthlyPayment: String(amt(monthlyPaymentInput)),
            years: yearsSlider.value,
            confidence: confSelect.value,
        };
    }

    // The scenarios ticked for comparison, as chart series.
    function compareSeries() {
        return _fcScenarios
            .filter(sc => _fcCompare.has(sc.id))
            .map(sc => ({ name: sc.name, data: runProjectionFromParams(sc.params).data }));
    }

    // Run forecast
    // opts.persist false: draw without remembering the inputs (the
    // automatic first run on page open, whose values came from the data).
    // Inline range messages (aria-describedby, aria-invalid) for each input;
    // true when every input is valid. Nothing is computed on invalid input.
    function validateForecastInputs() {
        const values = {};
        Object.keys(FORECAST_INPUT_RULES).forEach(id => {
            const el = document.getElementById(id);
            if (el) values[id] = el.value;
        });
        const required = stocksAmountInput.dataset.loadFailed === '1' ? ['fcStocksAmount'] : [];
        const issues = forecastInputIssues(values, { required });
        Object.keys(FORECAST_INPUT_RULES).forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            const msgId = id + 'Error';
            let msg = document.getElementById(msgId);
            const text = issues[id];
            if (text && !msg) {
                msg = document.createElement('div');
                msg.id = msgId;
                msg.className = 'fc-input-error';
                // After the input group, so it spans the column under it.
                const group = el.closest('.input-group') || el;
                group.insertAdjacentElement('afterend', msg);
            }
            if (msg) {
                msg.textContent = text || '';
                msg.hidden = !text;
            }
            el.classList.toggle('is-invalid', !!text);
            if (text) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid');
            const described = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(x => x && x !== msgId);
            if (text) described.push(msgId);
            if (described.length) el.setAttribute('aria-describedby', described.join(' '));
            else el.removeAttribute('aria-describedby');
        });
        const bad = Object.keys(issues);
        const note = document.getElementById('fcInvalidNote');
        if (note) {
            note.hidden = !bad.length;
            note.textContent = bad.length
                ? (_fcHasResult
                    ? `Not updated: fix the ${bad.length === 1 ? 'highlighted input' : bad.length + ' highlighted inputs'}. The chart and figures show the last valid inputs.`
                    : `Fix the ${bad.length === 1 ? 'highlighted input' : bad.length + ' highlighted inputs'} to see a projection.`)
                : '';
        }
        return { ok: !bad.length, issues };
    }

    function runForecast(opts) {
        const check = validateForecastInputs();
        if (!check.ok) {
            fcAnnounce(`Not updated. ${Object.values(check.issues)[0]}`);
            return;
        }
        const cashAmt    = amt(cashAmountInput);
        const cashRate   = parseFloat(cashRateInput.value)     || 0;
        const stocksAmt  = amt(stocksAmountInput);
        const stocksRate = parseFloat(stocksRateInput.value)   || 0;
        const bondsAmt   = amt(bondsAmountInput);
        const bondsRate  = parseFloat(bondsRateInput.value)    || 0;
        const mortPrincipal = amt(mortgagePrincipalInput);
        const mortRate      = parseFloat(mortgageRateInput.value)      || 0;
        const mortPayment   = amt(monthlyPaymentInput);
        const years         = parseInt(yearsSlider.value)              || 30;
        const sigma         = parseFloat(confSelect.value)             || 1.96;
        const stocksVol     = stocksVolInput ? (parseFloat(stocksVolInput.value) || 16) / 100 : null;
        const stocksContribution = amt(stocksContributionInput);

        // the stocks amount always tracks live holdings, so it is not persisted
        const cfg = collectInputs();
        delete cfg.stocksAmount;
        if (!opts || opts.persist !== false) saveForecastConfig(cfg);

        const proj = runProjection(
            cashAmt, cashRate, stocksAmt, stocksRate, bondsAmt, bondsRate,
            mortPrincipal, mortRate, mortPayment, years, sigma, stocksVol, stocksContribution
        );

        renderChart(proj, cashAmt + stocksAmt + bondsAmt, years, selectedForecastGoals(), compareSeries());

        // Update mortgage payoff badge
        if (proj.mortgagePaidOffYear !== null) {
            mortgagePayoffBadge.textContent = `Paid off year ${proj.mortgagePaidOffYear}`;
            mortgagePayoffBadge.style.display = '';
            mortgagePayoffBadge.className = 'badge pfm-chip pfm-tag pfm-chip-good';
        } else if (mortPrincipal > 0) {
            mortgagePayoffBadge.textContent = 'Not paid off in period';
            mortgagePayoffBadge.style.display = '';
            mortgagePayoffBadge.className = 'badge pfm-chip pfm-tag pfm-chip-warn';
        } else {
            mortgagePayoffBadge.style.display = 'none';
        }

        // Summary cards
        const finalData   = proj.data[years];
        const startLiquid = cashAmt + stocksAmt + bondsAmt;
        const totalContributed = stocksContribution * 12 * years;
        const gains       = finalData.assets - startLiquid - totalContributed;

        document.getElementById('fcSumMean').textContent      = fmtEur(finalData.assets);
        document.getElementById('fcSumYearLabel').textContent  = `mean at year ${years}`;
        document.getElementById('fcSumNetWorth').textContent   = fmtEur(finalData.netWorth);
        document.getElementById('fcSumInterest').textContent   = fmtEur(proj.totalInterestPaid);
        document.getElementById('fcSumGains').textContent      = (gains >= 0 ? '+' : '') + fmtEur(gains);
        document.getElementById('fcSumHigh').textContent       = fmtEur(finalData.netWorthHigh);
        document.getElementById('fcSumLow').textContent        = fmtEur(finalData.netWorthLow);
        // Tiles stay neutral; only a signed figure takes a tone (gains either
        // way, a net worth only when it is negative).
        const tones = forecastTileTones(finalData, gains);
        Object.entries(tones).forEach(([id, tone]) => {
            const card = document.getElementById(id);
            if (!card) return;
            if (tone) card.dataset.tone = tone; else delete card.dataset.tone;
        });

        summaryRow.style.removeProperty('display');

        // The same result in the bar that stays in view below the inputs
        // while the chart and tiles are scrolled away.
        if (stickyEl) {
            document.getElementById('fcStickyYear').textContent = String(years);
            document.getElementById('fcStickyNw').textContent = fmtEur(finalData.netWorth);
            document.getElementById('fcStickyRange').textContent = `likely ${fmtEur(finalData.netWorthLow)} to ${fmtEur(finalData.netWorthHigh)}`;
            _fcHasResult = true;
            syncSticky();
        }
        _fcHasResult = true;
        // The automatic first draw on page open is not announced.
        if (!opts || opts.persist !== false) fcAnnounce(forecastAnnounceText(years, finalData.netWorth, finalData.netWorthLow, finalData.netWorthHigh, fmtEur));
    }

    // The polite live region: the headline after a recompute (debounced by
    // scheduleForecast), or why nothing was recomputed.
    function fcAnnounce(text) {
        const live = document.getElementById('fcLiveAnnounce');
        if (live && live.textContent !== text) live.textContent = text;
    }

    // Show the sticky result bar only when neither the chart nor the result
    // tiles are on screen (no observer: always show it once there is a result).
    let _fcHasResult = false;
    const _fcInView = new Set();
    function syncSticky() {
        if (stickyEl) stickyEl.hidden = !_fcHasResult || _fcInView.size > 0;
    }
    if (stickyEl && typeof IntersectionObserver !== 'undefined') {
        const io = new IntersectionObserver((entries) => {
            entries.forEach(en => { if (en.isIntersecting) _fcInView.add(en.target.id); else _fcInView.delete(en.target.id); });
            syncSticky();
        });
        ['fcChartCard', 'fcSummaryRow'].forEach(id => { const el = document.getElementById(id); if (el) io.observe(el); });
    }

    // Redraw shortly after the last change; the projection is local and
    // takes a few milliseconds, so there is no Run button.
    let _fcAutoTimer = null;
    function scheduleForecast() {
        clearTimeout(_fcAutoTimer);
        _fcAutoTimer = setTimeout(() => runForecast(), FORECAST_AUTORUN_MS);
    }
    // Scenario name typing and goal ticks (they redraw at once) are not inputs.
    const onInputChange = (e) => {
        const t = e.target;
        if (!t || t.closest('#fcScenariosCard') || (t.classList && t.classList.contains('fc-goal-check'))) return;
        scheduleForecast();
    };
    inputsCol.addEventListener('input', onInputChange);
    inputsCol.addEventListener('change', onInputChange);

    // Event listeners
    yearsSlider.addEventListener('input', () => {
        yearsDisplay.textContent = yearsSlider.value;
    });

    [cashAmountInput, stocksAmountInput, bondsAmountInput].forEach(el => {
        el.addEventListener('input', updateTotalLiquidBadge);
    });

    [mortgagePrincipalInput, mortgageRateInput, monthlyPaymentInput].forEach(el => {
        el.addEventListener('input', updateMortgageNote);
    });

    refreshBtn.addEventListener('click', async () => { await loadStartValue(); scheduleForecast(); });
    const stickyBtn = document.getElementById('fcStickyChartBtn');
    if (stickyBtn) {
        stickyBtn.addEventListener('click', () => {
            const card = document.getElementById('fcChartCard');
            if (card) card.scrollIntoView({ behavior: pfmScrollBehavior(), block: 'start' });
        });
    }

    // Opt-in: fill the amounts from the user's own data (balance sheet,
    // loans, bank imports) — GET /wealth-scenarios/prefill.
    const loadNwBtn = document.getElementById('fcLoadNetworth');
    const nwNote = document.getElementById('fcNetworthNote');
    if (loadNwBtn) {
        loadNwBtn.addEventListener('click', async () => {
            if (nwNote) nwNote.textContent = 'Reading your data…';
            try {
                const f = forecastFromPrefill(await window.apiClient.getWealthPrefill());
                for (const [id, value] of Object.entries(f.values)) {
                    const el = document.getElementById(id);
                    if (el) el.value = value;
                }
                if ('fcStocksAmount' in f.values && startNote) {
                    startNote.textContent = 'From your data — the refresh icon puts back the holdings total.';
                }
                syncDerived();
                scheduleForecast();
                if (nwNote) {
                    nwNote.innerHTML = f.lines.length
                        ? '<ul class="mb-0 ps-3">' + f.lines.map(l => `<li>${esc(l)}</li>`).join('') + '</ul>'
                        : 'Nothing to fill in yet.';
                }
            } catch (e) {
                if (nwNote) nwNote.textContent = 'Could not read your data: ' + e.message;
            }
        });
    }

    // Opt-in: set stock return + volatility from the user's own history.
    const useHistBtn = document.getElementById('fcUseHistory');
    const histNote = document.getElementById('fcHistoryNote');
    if (useHistBtn) {
        useHistBtn.addEventListener('click', async () => {
            if (histNote) histNote.textContent = 'Reading your history…';
            try {
                const [perf, risk] = await Promise.all([
                    window.apiClient.getPerformance(null, 'all'),
                    // Trailing year: the simulator projects today's mix, not
                    // whatever the portfolio held in its first months.
                    window.apiClient.getRisk(null, '1y'),
                ]);
                const h = historyToForecast(perf, risk);
                if (!h.ok) { if (histNote) histNote.textContent = h.reason; return; }
                stocksRateInput.value = h.rate.toFixed(1);
                if (stocksVolInput) stocksVolInput.value = Math.round(h.vol);
                if (histNote) {
                    histNote.textContent = `Set from your history: real return ${h.rate.toFixed(1)}%/yr (money-weighted IRR ${h.nominalRate.toFixed(1)}% minus ${ASSUMED_INFLATION_PCT}% assumed inflation), volatility ${Math.round(h.vol)}% over the last 12 months (${h.snapshots} daily snapshots). This is your whole-portfolio figure (incl. crypto), a proxy for the stocks bucket.`;
                }
                scheduleForecast();
            } catch (e) {
                if (histNote) histNote.textContent = 'Could not load history: ' + e.message;
            }
        });
    }

    // ── Saved scenarios ───────────────────────────────────────────────────

    // Put a scenario's params into the inputs and run it.
    function applyParams(params) {
        const v = forecastInputsFromParams(params);
        cashAmountInput.value = v.cashAmount;
        cashRateInput.value = v.cashRate;
        stocksAmountInput.value = v.stocksAmount;
        stocksRateInput.value = v.stocksRate;
        if (stocksVolInput) stocksVolInput.value = v.stocksVol;
        if (stocksContributionInput) stocksContributionInput.value = v.stocksContribution;
        bondsAmountInput.value = v.bondsAmount;
        bondsRateInput.value = v.bondsRate;
        mortgagePrincipalInput.value = v.mortgagePrincipal;
        mortgageRateInput.value = v.mortgageRate;
        monthlyPaymentInput.value = v.monthlyPayment;
        yearsSlider.value = v.years;
        confSelect.value = v.confidence;
        if (yearsDisplay) yearsDisplay.textContent = yearsSlider.value;
        if (startNote) startNote.textContent = 'Stocks value as saved in the scenario — hit refresh for today\'s holdings.';
        syncDerived();
        runForecast();
    }

    function activeScenario() {
        return _fcScenarios.find(sc => sc.id === _fcActiveId) || null;
    }

    function renderTrackingCard() {
        const sc = activeScenario();
        if (!trackingCard) return;
        if (!sc) { trackingCard.classList.add('d-none'); return; }
        trackingCard.classList.remove('d-none');
        if (trackingNameEl) trackingNameEl.textContent = sc.name;
        if (trackingBadgeEl) trackingBadgeEl.innerHTML = wealthTrackingBadgeHtml(sc.tracking && sc.tracking.status);
        if (trackingBodyEl) trackingBodyEl.innerHTML = `<div class="small">${wealthTrackingHtml(sc.tracking)}</div>`;
    }

    function renderScenarioList() {
        if (!scenariosListEl) return;
        if (scenariosCountEl) scenariosCountEl.textContent = _fcScenarios.length ? String(_fcScenarios.length) : '';
        if (!_fcScenarios.length) {
            scenariosListEl.innerHTML = '<span class="text-muted">Nothing saved yet. Set the inputs, then save them under a name to track the plan over time.</span>';
            return;
        }
        scenariosListEl.innerHTML = _fcScenarios.map(sc => {
            const active = sc.id === _fcActiveId;
            const sum = sc.summary || {};
            const tr = sc.tracking || {};
            return `
            <div class="d-flex align-items-start gap-2 py-2 border-bottom ${active ? 'fc-scn-active' : ''}" data-id="${sc.id}"${active ? ' aria-current="true"' : ''}>
                <input type="checkbox" class="form-check-input mt-1 flex-shrink-0" data-action="compare" ${_fcCompare.has(sc.id) ? 'checked' : ''} title="Overlay this scenario's expected path on the chart" aria-label="Compare ${esc(sc.name)}">
                <div class="flex-grow-1" style="min-width:0;">
                    <div class="d-flex align-items-center gap-1 flex-wrap">
                        <a href="#" class="fw-semibold text-truncate text-decoration-none" data-action="load" title="Load this scenario into the inputs">${esc(sc.name)}</a>
                        ${sc.is_primary ? '<i class="bi bi-star-fill text-warning" title="Primary: shown on the Dashboard and watched by Action Items"></i>' : ''}
                        ${active ? '<span class="badge pfm-chip pfm-tag" title="These are the inputs on the left">Loaded</span>' : ''}
                        ${wealthTrackingBadgeHtml(tr.status)}
                    </div>
                    <div class="text-muted">Expected in ${esc(String(sum.horizon_years || sc.params.years))}y: ${Fmt.amt(esc(fmtEurWhole(sum.final_net_worth_eur)))} · saved ${esc(sc.baseline_date ? Fmt.date(sc.baseline_date) : '—')}</div>
                </div>
                <div class="dropdown flex-shrink-0">
                    <button type="button" class="btn btn-sm btn-link p-0 text-muted" data-bs-toggle="dropdown" aria-expanded="false" title="Scenario actions"><i class="bi bi-three-dots-vertical"></i></button>
                    <ul class="dropdown-menu dropdown-menu-end small">
                        <li><a class="dropdown-item" href="#" data-action="load"><i class="bi bi-box-arrow-in-down me-2"></i>Load into inputs</a></li>
                        <li><a class="dropdown-item" href="#" data-action="update"><i class="bi bi-save me-2"></i>Update with current inputs</a></li>
                        <li><a class="dropdown-item" href="#" data-action="primary"><i class="bi ${sc.is_primary ? 'bi-star' : 'bi-star-fill'} me-2"></i>${sc.is_primary ? 'Unset as primary' : 'Set as primary (Dashboard)'}</a></li>
                        <li><a class="dropdown-item" href="#" data-action="rebaseline"><i class="bi bi-arrow-repeat me-2"></i>Re-baseline (track from today)</a></li>
                        <li><a class="dropdown-item" href="#" data-action="chat"><i class="bi bi-chat-dots me-2"></i>Ask AI about it</a></li>
                        <li><hr class="dropdown-divider"></li>
                        <li><a class="dropdown-item text-danger" href="#" data-action="delete"><i class="bi bi-trash me-2"></i>Delete</a></li>
                    </ul>
                </div>
            </div>`;
        }).join('');
    }

    async function loadScenarios() {
        if (!scenariosListEl) return;
        try {
            _fcScenarios = await window.apiClient.getWealthScenarios();
        } catch (e) {
            scenariosListEl.innerHTML = cardErrorHtml('your scenarios', e, () => loadScenarios());
            return;
        }
        // a scenario deleted elsewhere drops out of the comparison and the card
        const ids = new Set(_fcScenarios.map(sc => sc.id));
        Array.from(_fcCompare).forEach(id => { if (!ids.has(id)) _fcCompare.delete(id); });
        if (_fcActiveId != null && !ids.has(_fcActiveId)) _fcActiveId = null;
        renderScenarioList();
        renderTrackingCard();
    }
    window._fcLoadScenarios = loadScenarios;

    function scenarioNote(msg, isError) {
        if (!scenarioNoteEl) return;
        scenarioNoteEl.textContent = msg;
        scenarioNoteEl.classList.toggle('text-danger', !!isError);
    }

    async function saveScenario() {
        const name = (scenarioNameEl && scenarioNameEl.value || '').trim();
        if (!name) { notify('Give the scenario a name first.', 'warning'); if (scenarioNameEl) scenarioNameEl.focus(); return; }
        scenarioSaveBtn.disabled = true;
        try {
            const view = await window.apiClient.createWealthScenario({
                name,
                params: forecastParamsFromInputs(collectInputs()),
                // the first plan saved is the one the Dashboard shows
                is_primary: _fcScenarios.length === 0,
            });
            if (scenarioNameEl) scenarioNameEl.value = '';
            _fcActiveId = view.id;
            await loadScenarios();
            runForecastIfShown();
            scenarioNote(`Saved "${view.name}" — tracking from ${Fmt.date(view.baseline_date)}.`);
            notify(`Scenario "${view.name}" saved.`, 'success');
        } catch (e) {
            scenarioNote(e.message, true);
            notify(e.message, 'danger');
        } finally {
            scenarioSaveBtn.disabled = false;
        }
    }

    function runForecastIfShown() {
        if (chartSvg.style.display !== 'none') runForecast();
    }

    async function scenarioAction(action, sc) {
        try {
            if (action === 'load') {
                _fcActiveId = sc.id;
                applyParams(sc.params);
                renderScenarioList();
                renderTrackingCard();
                scenarioNote(`Loaded "${sc.name}".`);
            } else if (action === 'compare') {
                if (_fcCompare.has(sc.id)) _fcCompare.delete(sc.id); else _fcCompare.add(sc.id);
                runForecastIfShown();
            } else if (action === 'update') {
                const ok = await confirmDialog({
                    title: 'Update scenario',
                    message: `Replace the inputs of "${sc.name}" with the current ones? Tracking restarts from today.`,
                    confirmLabel: 'Update',
                });
                if (!ok) return;
                await window.apiClient.updateWealthScenario(sc.id, { params: forecastParamsFromInputs(collectInputs()) });
                _fcActiveId = sc.id;
                await loadScenarios();
                runForecastIfShown();
                notify(`Scenario "${sc.name}" updated.`, 'success');
            } else if (action === 'primary') {
                await window.apiClient.updateWealthScenario(sc.id, { is_primary: !sc.is_primary });
                await loadScenarios();
            } else if (action === 'rebaseline') {
                const ok = await confirmDialog({
                    title: 'Re-baseline scenario',
                    message: `Track "${sc.name}" from today's net worth instead of ${sc.baseline_date ? Fmt.date(sc.baseline_date) : 'its current baseline'}? The inputs stay as they are.`,
                    confirmLabel: 'Re-baseline',
                });
                if (!ok) return;
                await window.apiClient.rebaselineWealthScenario(sc.id);
                await loadScenarios();
                notify(`"${sc.name}" now tracks from today.`, 'success');
            } else if (action === 'chat') {
                openChatWithContext(`Wealth plan: ${sc.name}`, scenarioChatMessage(sc));
            } else if (action === 'delete') {
                const ok = await confirmDialog({
                    title: 'Delete scenario',
                    message: `Delete "${sc.name}"? Its tracking history is lost.`,
                    confirmLabel: 'Delete',
                    danger: true,
                });
                if (!ok) return;
                await window.apiClient.deleteWealthScenario(sc.id);
                _fcCompare.delete(sc.id);
                if (_fcActiveId === sc.id) _fcActiveId = null;
                await loadScenarios();
                runForecastIfShown();
                notify(`Scenario "${sc.name}" deleted.`, 'success');
            }
        } catch (e) {
            notify(errSentence(e), 'danger');
        }
    }

    if (scenariosListEl) {
        scenariosListEl.addEventListener('click', (e) => {
            const el = e.target.closest('[data-action]');
            if (!el || el.tagName === 'INPUT') return;
            e.preventDefault();
            const row = el.closest('[data-id]');
            const sc = row && _fcScenarios.find(x => x.id === parseInt(row.dataset.id, 10));
            if (sc) scenarioAction(el.dataset.action, sc);
        });
        scenariosListEl.addEventListener('change', (e) => {
            const el = e.target.closest('input[data-action="compare"]');
            if (!el) return;
            const row = el.closest('[data-id]');
            const sc = row && _fcScenarios.find(x => x.id === parseInt(row.dataset.id, 10));
            if (sc) scenarioAction('compare', sc);
        });
    }
    if (scenarioSaveBtn) scenarioSaveBtn.addEventListener('click', saveScenario);
    if (scenarioNameEl) scenarioNameEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveScenario(); } });

    // Ask AI: the loaded scenario when there is one, else the current inputs
    // summarised client-side in the same shape.
    if (askAiBtn) {
        askAiBtn.addEventListener('click', () => {
            const sc = activeScenario();
            if (sc) { openChatWithContext(`Wealth plan: ${sc.name}`, scenarioChatMessage(sc)); return; }
            const params = forecastParamsFromInputs(collectInputs());
            const proj = runProjectionFromParams(params);
            const last = proj.data[proj.data.length - 1];
            openChatWithContext('Wealth Simulator', scenarioChatMessage({
                name: 'current inputs',
                params,
                summary: {
                    horizon_years: params.years,
                    final_net_worth_eur: last.netWorth,
                    final_net_worth_low_eur: last.netWorthLow,
                    final_net_worth_high_eur: last.netWorthHigh,
                    mortgage_paid_off_year: proj.mortgagePaidOffYear,
                },
            }));
        });
    }

    // Re-render on window resize to keep chart responsive
    let resizeTimer;
    window.addEventListener('resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            if (chartSvg.style.display !== 'none') runForecast();
        }, 200);
    });

    // Re-run when goal selection changes, if a chart is already showing
    if (goalsListEl) {
        goalsListEl.addEventListener('change', (e) => {
            if (e.target.classList.contains('fc-goal-check') && chartSvg.style.display !== 'none') {
                runForecast();
            }
        });
    }

    // On page open: fill an empty cash or mortgage field from the user's
    // data (same source as "Fill from my data"), then draw a first forecast
    // so the chart is never empty. A failed prefill still draws the chart
    // from whatever the inputs hold.
    async function autoFillEmpty() {
        const ids = ['fcCashAmount', 'fcMortgagePrincipal', 'fcMonthlyPayment', 'fcStocksContribution'];
        const current = {};
        ids.forEach(id => { const el = document.getElementById(id); if (el) current[id] = String(amt(el)); });
        let fill;
        try {
            fill = forecastAutoFill(current, await window.apiClient.getWealthPrefill());
        } catch (e) {
            return;
        }
        for (const [id, value] of Object.entries(fill.values)) {
            const el = document.getElementById(id);
            if (el) el.value = value;
        }
        if (fill.lines.length && nwNote) {
            nwNote.textContent = `Filled from your data: ${fill.lines.join('; ')}. Change any of them to try a what-if.`;
        }
        syncDerived();
    }

    async function openForecastPage() {
        await Promise.all([loadStartValue(), autoFillEmpty()]);
        runForecast({ persist: false });
    }

    // Expose loadStartValue/loadGoals so navigationManager can call them on page show
    window._fcLoadStartValue = loadStartValue;
    window._fcOpenPage = openForecastPage;
}

// ---------------------------------------------------------------------------
// Dashboard: Wealth Simulator live preview card
// ---------------------------------------------------------------------------

// Compact SVG projection chart for the Dashboard card — mean net-worth line
// + confidence band only, no goal overlays or mortgage-payoff annotations
// (those stay exclusive to the full Wealth Simulator page).
function renderDashboardForecastChart(container, data, years) {
    const W = container.clientWidth || 240;
    const H = chartHeightFor(W, { min: 190, max: 300, ratio: 2.6 });
    // Left padding fits the widest y-axis label; bottom fits year labels.
    const PAD = { top: 10, right: 12, bottom: 22, left: 52 };
    const innerW = W - PAD.left - PAD.right;
    const innerH = H - PAD.top - PAD.bottom;

    const allVals = data.flatMap(p => [p.netWorthHigh, p.netWorthLow]);
    const maxVal = projectionAxisMax(data, 2.5).max;
    const minVal = Math.min(...allVals, 0);
    const range = (maxVal - minVal) || 1;

    const xScale = t => PAD.left + (t / years) * innerW;
    const yScale = v => PAD.top + innerH - ((v - minVal) / range) * innerH;
    const pathD = key => data.map((p, i) =>
        (i === 0 ? 'M' : 'L') + xScale(p.year).toFixed(1) + ',' + yScale(p[key]).toFixed(1)
    ).join(' ');

    const bandPath = pathD('netWorthHigh') + ' '
        + data.slice().reverse().map(p =>
            'L' + xScale(p.year).toFixed(1) + ',' + yScale(p.netWorthLow).toFixed(1)
        ).join(' ') + ' Z';

    const startVal = data[0].netWorth;
    const endVal = data[years].netWorth;
    const fmtCompact = v => _fmtEurCompact(Math.round(v));

    // Y-axis: dashed gridlines + compact value labels at 4 even steps.
    const Y_TICKS = 4;
    const yGrid = [];
    for (let i = 0; i <= Y_TICKS; i++) {
        const v = minVal + range * (i / Y_TICKS);
        yGrid.push({ v, y: yScale(v) });
    }
    // X-axis: year ticks at 4 even steps (rounded to whole years).
    const xTickYears = new Set([0, years]);
    for (let i = 1; i < 4; i++) xTickYears.add(Math.round(years * (i / 4)));
    const xGrid = Array.from(xTickYears).sort((a, b) => a - b);

    const baseline = (PAD.top + innerH).toFixed(1);
    // Gridlines/labels use currentColor so they pick up the theme's ambient
    // text color (light/dark) automatically, no separate dark-mode CSS rule.
    const yGridLines = yGrid.map(g =>
        `<line x1="${PAD.left}" y1="${g.y.toFixed(1)}" x2="${(PAD.left + innerW).toFixed(1)}" y2="${g.y.toFixed(1)}" stroke="currentColor" stroke-opacity="0.15" stroke-dasharray="3 3"/>`
    ).join('');
    const yLabels = yGrid.map(g =>
        `<text x="${(PAD.left - 8).toFixed(1)}" y="${(g.y + 3.5).toFixed(1)}" font-size="11" text-anchor="end" fill="currentColor" fill-opacity="0.6">${esc(_fmtEurCompact(g.v))}</text>`
    ).join('');
    const xGridLines = xGrid.map(t =>
        `<line x1="${xScale(t).toFixed(1)}" y1="${PAD.top}" x2="${xScale(t).toFixed(1)}" y2="${baseline}" stroke="currentColor" stroke-opacity="0.1" stroke-dasharray="3 3"/>`
    ).join('');
    const xLabels = xGrid.map(t =>
        `<text x="${xScale(t).toFixed(1)}" y="${H - 5}" font-size="11" text-anchor="middle" fill="currentColor" fill-opacity="0.6">${t === 0 ? 'Now' : '+' + t + 'y'}</text>`
    ).join('');

    const endPoint = data[years];
    container.innerHTML = `
        <div class="d-flex justify-content-between align-items-end mb-1 font-tabular">
            <div>
                <div class="small text-muted">Expected in ${years}y</div>
                <div class="fs-5 fw-bold lh-1">${Fmt.amt(esc(fmtEurWhole(endVal)))}</div>
            </div>
            <div class="small text-muted text-end" title="Half of simulated outcomes land inside this range">likely range (50%)<br>${Fmt.amt(esc(fmtCompact(endPoint.netWorthLow)))} – ${Fmt.amt(esc(fmtCompact(endPoint.netWorthHigh)))}</div>
        </div>
        <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:${H}px;display:block;overflow:visible;" role="img" aria-label="Wealth projection">
            <defs><clipPath id="dashFcClip"><rect x="${PAD.left}" y="${PAD.top}" width="${innerW}" height="${innerH}"/></clipPath></defs>
            ${xGridLines}
            ${yGridLines}
            <path d="${bandPath}" style="fill:var(--viz-1)" opacity="0.14" stroke="none" clip-path="url(#dashFcClip)"/>
            <path d="${pathD('netWorth')}" fill="none" style="stroke:var(--viz-1)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            <circle cx="${xScale(0).toFixed(1)}" cy="${yScale(startVal).toFixed(1)}" r="3.5" style="fill:var(--viz-neutral)"/>
            <circle cx="${xScale(years).toFixed(1)}" cy="${yScale(endVal).toFixed(1)}" r="4" style="fill:var(--viz-1)"/>
            ${yLabels}
            ${xLabels}
        </svg>
    `;
    const svg = container.querySelector('svg');
    attachLineHover(svg, {
        W, top: PAD.top, bottom: PAD.top + innerH, left: PAD.left, right: PAD.left + innerW,
        xs: data.map(p => xScale(p.year)),
        series: [{ y: i => yScale(data[i].netWorth), color: 'var(--viz-1)' }],
        html: i => {
            const p = data[i];
            const yr = new Date().getFullYear() + Math.round(p.year);
            return chartTipHtml(p.year === 0 ? 'Now' : `Year ${Math.round(p.year)} (${yr})`, [
                { label: 'Expected', value: fmtEurWhole(p.netWorth), color: 'var(--viz-1)' },
                { label: 'Likely low (25th pct)', value: fmtEurWhole(p.netWorthLow) },
                { label: 'Likely high (75th pct)', value: fmtEurWhole(p.netWorthHigh) },
            ]);
        },
    });
}

// Defaults mirror the Forecast page's hardcoded HTML input values
// (index.html #fcCashRate etc.) so a user who has never opened that page
// sees the same assumptions here as they would there.
const DASH_FORECAST_DEFAULTS = {
    cashAmount: '0', cashRate: '1.5', stocksRate: '8.0', stocksVol: '16',
    stocksContribution: '0', bondsAmount: '0', bondsRate: '4.0',
    mortgagePrincipal: '0', mortgageRate: '3.5', monthlyPayment: '0',
    years: '30', confidence: '1.96',
};

// The primary saved scenario, when there is one, is the plan the card shows:
// its saved inputs (the baseline the tracking refers to) plus the plan-vs-
// actual line. Without one the card falls back to the last-run inputs.
async function loadDashboardForecastPreview(stocksTotalValue) {
    const area = document.getElementById('dashForecastArea');
    if (!area) return;
    let primary = null;
    const retry = () => loadDashboardForecastPreview(stocksTotalValue);
    try {
        const scenarios = await window.apiClient.getWealthScenarios();
        primary = (scenarios || []).find(sc => sc.is_primary) || null;
    } catch (e) {
        // A chart from the last-run inputs would pass for the primary
        // scenario's: say the scenarios did not load instead.
        area.innerHTML = cardErrorHtml('your Wealth Simulator scenarios', e, retry);
        return;
    }
    if (primary) {
        const years = Math.max(1, parseInt(primary.params.years, 10) || 30);
        // the card always shows the 50% band, whatever the scenario saved
        const proj = runProjectionFromParams(Object.assign({}, primary.params, { confidence_z: 0.674 }));
        const start = proj.data[0].netWorth;
        if (proj.data.every(pt => pt.netWorth === start && pt.netWorthHigh === start)) {
            area.innerHTML = '<p class="card-text text-muted small mb-0">The primary scenario has no amounts yet.</p>';
            return;
        }
        renderDashboardForecastChart(area, proj.data, years);
        area.insertAdjacentHTML('beforeend', `
            <div class="small mt-2 d-flex flex-wrap align-items-center gap-1" id="dashForecastPlan">
                <span class="text-muted"><i class="bi bi-star-fill text-warning me-1"></i>${esc(primary.name)}</span>
                <span class="ms-auto">${wealthTrackingHtml(primary.tracking, { compact: true })}</span>
            </div>`);
        return;
    }
    // The inputs chart starts from today's holdings value: without it the
    // projection would start from zero stocks.
    if (stocksTotalValue == null) {
        area.innerHTML = cardErrorHtml('the projection', 'your holdings did not load', null);
        return;
    }
    loadDashboardForecastFromInputs(area, stocksTotalValue);
}
window.loadDashboardForecastPreview = loadDashboardForecastPreview;

// stocksTotalValue: current holdings total (already fetched for the KPI
// cards) — always live, never read from pfmForecastConfig.
function loadDashboardForecastFromInputs(area, stocksTotalValue) {
    const cfg = Object.assign({}, DASH_FORECAST_DEFAULTS, loadForecastConfig() || {});

    const cashAmt    = parseFloat(cfg.cashAmount)    || 0;
    const cashRate   = parseFloat(cfg.cashRate)      || 0;
    const stocksAmt  = parseFloat(stocksTotalValue)  || 0;
    const stocksRate = parseFloat(cfg.stocksRate)    || 0;
    const stocksVol  = (parseFloat(cfg.stocksVol) || 16) / 100;
    const stocksContribution = parseFloat(cfg.stocksContribution) || 0;
    const bondsAmt   = parseFloat(cfg.bondsAmount)   || 0;
    const bondsRate  = parseFloat(cfg.bondsRate)     || 0;
    const mortPrincipal = parseFloat(cfg.mortgagePrincipal) || 0;
    const mortRate      = parseFloat(cfg.mortgageRate)      || 0;
    const mortPayment   = parseFloat(cfg.monthlyPayment)    || 0;
    const years  = Math.max(1, parseInt(cfg.years, 10) || 30);
    // The preview always shows the 50% "likely range": a wider band at this
    // card size leaves the expected path as a flat line along the bottom.
    const sigma  = 0.674;

    const totalStarting = cashAmt + stocksAmt + bondsAmt;
    if (totalStarting <= 0) {
        area.innerHTML = `
            <p class="card-text text-muted small mb-0">
                Project your portfolio growth over time using Geometric Brownian Motion.
                Your current portfolio value is pre-filled automatically.
            </p>`;
        return;
    }

    const proj = runProjection(
        cashAmt, cashRate, stocksAmt, stocksRate, bondsAmt, bondsRate,
        mortPrincipal, mortRate, mortPayment, years, sigma, stocksVol, stocksContribution
    );
    renderDashboardForecastChart(area, proj.data, years);
}

// ---------------------------------------------------------------------------
// Rebalancing (Holdings page)
// ---------------------------------------------------------------------------

// Friendly label for an asset type code
function rebalanceTypeLabel(type) {
    const labels = { stock: 'Stocks', etf: 'ETFs', index: 'Index funds', crypto: 'Crypto', bond: 'Bonds', commodity: 'Commodities', p2p: 'P2P' };
    return labels[type] || (type ? type.charAt(0).toUpperCase() + type.slice(1) : 'Other');
}

// Build the target-allocation form rows, merging saved targets with the
// asset types present in current holdings, then refresh the analysis table.
async function setupRebalanceTargets(holdings) {
    const rowsEl = document.getElementById('rebalanceTargetsRows');
    if (!rowsEl) return;

    let saved = [];
    try {
        saved = await window.apiClient.getRebalanceTargets();
    } catch (err) {
        console.error('Error loading rebalance targets:', err);
    }

    // Union of asset types from holdings and saved targets
    const types = new Set();
    (holdings || []).forEach(h => { if (h.asset_type) types.add(h.asset_type); });
    (saved || []).forEach(t => { if (t.asset_type) types.add(t.asset_type); });

    const savedMap = {};
    (saved || []).forEach(t => { savedMap[t.asset_type] = t.target_pct; });

    const ordered = Array.from(types).sort();
    if (ordered.length === 0) {
        rowsEl.innerHTML = '<p class="text-muted small mb-0">No asset types to allocate yet.</p>';
        return;
    }

    rowsEl.innerHTML = ordered.map(type => `
        <div class="row g-2 align-items-center mb-2">
            <div class="col-7">
                <span class="pfm-swatch" style="background:${vizTypeColor(type)}" aria-hidden="true"></span> ${esc(rebalanceTypeLabel(type))}
            </div>
            <div class="col-5">
                <div class="input-group input-group-sm">
                    <input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="pct" class="form-control rebalance-target-input" data-asset-type="${type}"
                           data-min="0" data-max="100" value="${savedMap[type] !== undefined ? savedMap[type] : 0}">
                    <span class="input-group-text">%</span>
                </div>
            </div>
        </div>`).join('');

    // Recompute the running total whenever an input changes
    rowsEl.querySelectorAll('.rebalance-target-input').forEach(inp => {
        inp.addEventListener('input', updateRebalanceTotal);
    });
    updateRebalanceTotal();

    // Show analysis if targets are already saved
    if ((saved || []).length > 0) {
        loadRebalanceAnalysis();
    }
    loadNextEuroCard();
}

// Update the running total and warn (red) if not 100%
function updateRebalanceTotal() {
    const totalEl = document.getElementById('rebalanceTargetsTotal');
    if (!totalEl) return;
    let total = 0;
    document.querySelectorAll('.rebalance-target-input').forEach(inp => {
        total += parseFloat(inp.value) || 0;
    });
    totalEl.textContent = total.toFixed(1) + '%';
    const off = Math.abs(total - 100) > 0.05;
    totalEl.className = off ? 'text-danger' : 'text-success';
}

// ── Next euro (allocator) ────────────────────────────────────────────────
// Buffer status: the tag's tone, the gauge fill and the word.
const NE_STATUS_TONE = { rebuild: 'bad', topping_up: 'warn', ok: 'good', idle: '', unknown: '' };
const NE_STATUS_FILL = {
    rebuild: 'var(--pfm-neg)', topping_up: 'var(--pfm-warn)', ok: 'var(--pfm-pos)',
    idle: 'var(--viz-neutral)', unknown: 'var(--viz-neutral)',
};
const NE_STATUS_LABEL = {
    rebuild: 'Rebuild', topping_up: 'Topping up', ok: 'OK', idle: 'Idle cash', unknown: 'Unknown',
};
function _neStatusTag(status, extraCls) {
    return `<span class="${pfmTagClass(NE_STATUS_TONE[status])}${extraCls || ''}">${esc(NE_STATUS_LABEL[status] || sentenceCase(status))}</span>`;
}

function _neHelp(key, text) {
    const tip = (window.METRIC_HELP || {})[key] || '';
    return `${esc(text)} <i class="bi bi-info-circle text-muted" data-bs-toggle="tooltip" title="${escapeForAttr(tip)}"></i>`;
}
function _neMoney(v) {
    if (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) return 'n/a';
    return Fmt.money(Number(v), 'EUR');
}

// Pure: horizontal bar with markers at min/target/max and the current months.
function bufferGaugeHtml(buffer) {
    const b = buffer || {};
    const status = b.status || 'unknown';
    const badge = _neStatusTag(status);
    const min = Number(b.min_months), target = Number(b.target_months), max = Number(b.max_months);
    const cur = b.months == null ? null : Number(b.months);
    if (![min, target, max].every(Number.isFinite) || max <= 0) {
        return `<div class="small text-muted">Buffer: ${_neHelp('ne_buffer', 'not available')} ${badge}</div>`;
    }
    const top = Math.max(max * 1.25, cur || 0, 1);
    const pct = (m) => Math.min(100, Math.max(0, (m / top) * 100)).toFixed(1);
    const marker = (m, label) =>
        `<span class="position-absolute top-0 bottom-0 border-start border-dark" style="left:${pct(m)}%;" data-marker="${esc(label)}" title="${esc(label)} ${esc(m)} months"></span>`;
    const fillColor = NE_STATUS_FILL[status] || 'var(--viz-neutral)';
    const fill = cur == null ? '' : `<div class="progress-bar" style="width:${pct(cur)}%;background:${fillColor};" data-current="${esc(cur)}"></div>`;
    const curTxt = cur == null ? 'n/a' : `${cur.toFixed(1)} months`;
    return `
        <div class="d-flex justify-content-between small mb-1">
            <span>${_neHelp('ne_buffer', 'Buffer')}: ${esc(curTxt)} ${badge}</span>
            <span class="text-muted">min ${esc(min)} · target ${esc(target)} · max ${esc(max)}</span>
        </div>
        <div class="progress position-relative" style="height:14px;overflow:visible;">
            ${fill}${marker(min, 'min')}${marker(target, 'target')}${marker(max, 'max')}
        </div>`;
}

// Pure: deployable amount with its liquid / tax reserve / buffer parts.
function renderDeployableSummary(dep) {
    const d = dep || {};
    const badge = d.buffer && d.buffer.status
        ? _neStatusTag(d.buffer.status, ' ms-2') : '';
    if (d.status === 'insufficient_data' || d.deployable_eur == null) {
        return `<div class="text-muted small">${_neHelp('ne_deployable', 'Deployable')}: not available${d.reason ? ' — ' + esc(d.reason) : ''}</div>`;
    }
    const reserve = d.tax_reserve ? d.tax_reserve.reserve_eur : null;
    const bufTarget = d.buffer ? d.buffer.target_eur : null;
    const coming = (d.coming_in || []).length
        ? `<div class="small text-muted mt-1">Coming in: ${(d.coming_in || []).map(c => `${esc(c.label)} ${_neMoney(c.amount_eur)}${c.date ? ' (' + esc(Fmt.date(c.date)) + ')' : ''}`).join(' · ')}</div>` : '';
    const warns = (d.warnings || []).length
        ? `<ul class="small text-warning mb-0 mt-1">${d.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : '';
    return `
        <div class="d-flex flex-wrap align-items-baseline gap-3">
            <div><span class="fs-4 fw-semibold">${Fmt.amt(_neMoney(d.deployable_eur))}</span>
                <span class="small text-muted">${_neHelp('ne_deployable', 'deployable')}</span>${badge}</div>
            <div class="small text-muted">
                ${Fmt.amt(_neMoney(d.liquid_eur))} liquid
                − ${Fmt.amt(_neMoney(reserve))} ${_neHelp('ne_tax_reserve', 'tax reserve')}
                − ${Fmt.amt(_neMoney(bufTarget))} ${_neHelp('ne_buffer', 'buffer target')}
            </div>
        </div>${coming}${warns}`;
}

function _neList(title, items) {
    if (!items || !items.length) return '';
    return `<div class="mt-3"><div class="small fw-semibold">${esc(title)}</div><ul class="small mb-0">${items.join('')}</ul></div>`;
}

// Pure: the proposal. A non-ok status shows its reasons and no lines.
function renderNextEuroLines(result) {
    const r = result || {};
    const warnings = _neList('Warnings', (r.warnings || []).map(w => `<li class="text-warning">${esc(w)}</li>`));
    if (r.status && r.status !== 'ok') {
        const reasons = (r.reasons && r.reasons.length) ? r.reasons : [r.reason || r.status];
        return `<div class="alert alert-secondary small mb-0"><ul class="mb-0">${reasons.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>${warnings}`;
    }
    const buckets = (r.buckets || []).length ? `
        <div class="table-responsive"><table class="table table-sm align-middle mb-3">
            <thead><tr><th>Bucket</th><th class="text-end">Target</th><th class="text-end">Before</th><th class="text-end">After</th><th class="text-end">Gap</th><th class="text-end">Allocated</th></tr></thead>
            <tbody>${r.buckets.map(b => `<tr>
                <td>${esc(b.asset_type)}</td>
                <td class="text-end">${Number(b.target_pct || 0).toFixed(1)}%</td>
                <td class="text-end">${Number(b.before_pct || 0).toFixed(1)}%</td>
                <td class="text-end">${Number(b.after_pct || 0).toFixed(1)}%</td>
                <td class="text-end">${Fmt.amt(_neMoney(b.gap_eur))}</td>
                <td class="text-end">${Fmt.amt(_neMoney(b.allocated_eur))}</td></tr>`).join('')}</tbody>
        </table></div>` : '';
    const lines = (r.lines || []).map(l => `
        <div class="border rounded p-2 mb-2">
            <div class="d-flex justify-content-between">
                <span><strong>${esc(l.symbol || l.name)}</strong> <span class="text-muted small">${esc(l.name && l.symbol ? l.name : '')}${l.portfolio_name ? ' · ' + esc(l.portfolio_name) : ''}</span></span>
                <span class="fw-semibold">${Fmt.amt(_neMoney(l.amount_eur))}</span>
            </div>
            <ul class="small mb-1 mt-1" data-help="reasons">${(l.reasons || []).map(x => `<li>${esc(x)}</li>`).join('')}</ul>
            ${l.runner_up ? `<div class="small text-muted">Runner-up ${esc(l.runner_up.symbol)}: ${esc(l.runner_up.why_not)}</div>` : ''}
        </div>`).join('');
    const unalloc = Number(r.unallocated_eur) > 0.005
        ? `<div class="small text-muted">Unallocated: ${Fmt.amt(_neMoney(r.unallocated_eur))}</div>` : '';
    const traspasos = _neList('Traspasos (switch between funds, no tax)', (r.traspasos || []).map(t =>
        `<li>${esc(t.from_symbol)} → ${esc(t.to_symbol)}: ${Fmt.amt(_neMoney(t.amount_eur))}${(t.reasons || []).length ? ' — ' + t.reasons.map(esc).join('; ') : ''}</li>`));
    const blocked = _neList('Blocked (buying back now would lose the tax loss)', (r.blocked || []).map(b =>
        `<li>${esc(b.symbol)}: loss ${Fmt.amt(_neMoney(b.loss_eur))}, safe from ${esc(b.safe_from)} — ${esc(b.reason)}</li>`));
    const research = _neList('Needs research', (r.needs_research || []).map(n =>
        `<li>${esc(n.symbol)} (${Number(n.weight_pct || 0).toFixed(1)}% of the portfolio)</li>`));
    return `${buckets}<div class="small fw-semibold mb-1">${_neHelp('ne_reasons', 'Proposed lines')}</div>${lines || '<p class="text-muted small">No lines.</p>'}${unalloc}${traspasos}${blocked}${research}${warnings}`;
}

window.bufferGaugeHtml = bufferGaugeHtml;
window.renderDeployableSummary = renderDeployableSummary;
window.renderNextEuroLines = renderNextEuroLines;

let _neLastSummary = '';

function _neCopyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text);
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } finally { document.body.removeChild(ta); }
    return Promise.resolve();
}

async function _neShowProposal() {
    const amtEl = document.getElementById('neAmount');
    const raw = amtEl ? amtEl.value.trim() : '';
    const sections = ['neBuckets', 'neExtras'];
    const linesEl = document.getElementById('neLines');
    const copyBtn = document.getElementById('neCopy');
    _neLastSummary = '';
    if (copyBtn) copyBtn.disabled = true;
    if (linesEl) linesEl.innerHTML = '<div class="spinner-border spinner-border-sm"></div>';
    try {
        const r = await window.apiClient.getNextEuro(raw === '' ? undefined : raw);
        sections.forEach(id => { const e = document.getElementById(id); if (e) e.innerHTML = ''; });
        if (linesEl) linesEl.innerHTML = renderNextEuroLines(r);
        _neLastSummary = r.chat_summary || '';
        if (copyBtn) copyBtn.disabled = !_neLastSummary;
        if (typeof initTooltips === 'function') initTooltips();
    } catch (e) {
        _neLastSummary = '';
        if (copyBtn) copyBtn.disabled = true;
        if (linesEl) linesEl.innerHTML = cardErrorHtml('the proposal', e, null);
    }
}

let _neLoadedSettings = {};

async function _neLoadSettings() {
    const form = document.getElementById('neSettingsForm');
    if (!form) return;
    try {
        const st = await window.apiClient.getAllocatorSettings();
        _neLoadedSettings = st;
        form.querySelectorAll('input[data-key]').forEach(inp => {
            const v = st[inp.dataset.key];
            inp.value = v == null ? '' : v;
        });
        const chosen = new Set(st.work_income_merchants || []);
        const all = Array.from(new Set([...(st.income_merchants || []), ...chosen])).sort();
        const box = document.getElementById('neMerchants');
        if (box) {
            box.innerHTML = all.length ? all.map((m, i) => `
                <div class="form-check"><input class="form-check-input ne-merchant" type="checkbox" id="neMerch${i}" value="${escapeForAttr(m)}" ${chosen.has(m) ? 'checked' : ''}>
                <label class="form-check-label" for="neMerch${i}">${esc(m)}</label></div>`).join('')
                : '<span class="text-muted">No income merchants found in the last 12 months.</span>';
        }
    } catch (e) {
        const err = document.getElementById('neSettingsError');
        if (err) err.textContent = e.message;
    }
}

async function loadNextEuroCard(opts) {
    const sum = document.getElementById('neSummary');
    if (!sum) return;
    try {
        const dep = await window.apiClient.getDeployable();
        sum.innerHTML = renderDeployableSummary(dep);
        const g = document.getElementById('neGauge');
        if (g) g.innerHTML = dep.buffer ? bufferGaugeHtml(dep.buffer) : '';
        if (typeof initTooltips === 'function') initTooltips();
    } catch (e) {
        sum.innerHTML = cardErrorHtml('the next-euro suggestion', e, () => loadNextEuroCard(opts));
    }
    if (!(opts && opts.skipSettings)) await _neLoadSettings();
    if (!window._neWired) {
        window._neWired = true;
        const btn = document.getElementById('neProposeBtn');
        if (btn) btn.addEventListener('click', _neShowProposal);
        const copy = document.getElementById('neCopy');
        if (copy) copy.addEventListener('click', async () => {
            if (!_neLastSummary) return;
            try { await _neCopyText(_neLastSummary); notify('Copied for chat', 'success'); }
            catch (e) { notify('Could not copy: ' + errText(e), 'error'); }
        });
        const form = document.getElementById('neSettingsForm');
        if (form) form.addEventListener('submit', async (ev) => {
            ev.preventDefault();
            const err = document.getElementById('neSettingsError');
            if (err) err.textContent = '';
            const body = {};
            form.querySelectorAll('input[data-key]').forEach(inp => {
                if (inp.value === '') return;
                const v = Number(inp.value);
                if (v !== _neLoadedSettings[inp.dataset.key]) body[inp.dataset.key] = v;
            });
            const chosen = Array.from(form.querySelectorAll('.ne-merchant:checked')).map(c => c.value).sort();
            const before = (_neLoadedSettings.work_income_merchants || []).slice().sort();
            if (JSON.stringify(chosen) !== JSON.stringify(before)) body.work_income_merchants = chosen;
            if (!Object.keys(body).length) { notify('Nothing changed', 'info'); return; }
            try {
                const saved = await window.apiClient.updateAllocatorSettings(body);
                _neLoadedSettings = { ..._neLoadedSettings, ...saved };
                notify('Allocator settings saved', 'success');
                await loadNextEuroCard({ skipSettings: true });
                _neShowProposal();
            } catch (e) {
                if (err) err.textContent = e.message;
                notify(errSentence(e), 'danger');
            }
        });
    }
}
window.loadNextEuroCard = loadNextEuroCard;

// Dashboard: one attention group with the headline and the top three lines.
/**
 * Whether the next-euro proposal belongs in the attention strip (pure): only
 * when it asks for an action with money: there are lines to place, or the
 * buffer needs rebuilding, or cash sits idle. A routine top-up or nothing to
 * place stays on the Assets page.
 */
function dashNextEuroNeedsAction(r) {
    if (!r || r.status === 'insufficient_data' || !r.deployable || r.deployable.deployable_eur == null) return false;
    const b = r.deployable.buffer || {};
    if (b.status === 'rebuild' || b.status === 'idle') return true;
    return r.status === 'ok' && (r.lines || []).length > 0 && Number(r.deployable.deployable_eur) > 0;
}
window.dashNextEuroNeedsAction = dashNextEuroNeedsAction;

// pre: the next_euro part of the Dashboard summary (else fetched).
async function loadDashboardNextEuro(pre) {
    if (!document.getElementById('dashNextEuro')) return;
    try {
        const r = pre && typeof pre === 'object' && 'ok' in pre ? dashPartData(pre) : await window.apiClient.getNextEuro();
        if (!dashNextEuroNeedsAction(r)) {
            dashAttentionSet('dashNextEuro', null); return;
        }
        const d = r.deployable, b = d.buffer || {};
        const months = b.months == null ? 'n/a' : Number(b.months).toFixed(1);
        const status = b.status === 'ok' ? 'OK' : (NE_STATUS_LABEL[b.status] || b.status || 'unknown').toLowerCase();
        const top = (r.status === 'ok' ? (r.lines || []) : []).slice(0, 3)
            .map(l => `<li>${assetIdentityHtml(l.name, l.symbol)} ${Fmt.amt(_neMoney(l.amount_eur))}</li>`).join('');
        const noTargets = r.status === 'targets_incomplete';
        const why = ((r.reasons && r.reasons.length) ? r.reasons : []).map(x => esc(x)).join('; ');
        const empty = noTargets
            ? `Set allocation targets first${why ? ': ' + why : ''}.`
            : 'Nothing to place right now.';
        dashAttentionSet('dashNextEuro', {
            // "€0 deployable" says nothing: the buffer is then the reason.
            summaryHtml: Number(d.deployable_eur) > 0
                ? `<span>Next euro: ${Fmt.amt(_neMoney(d.deployable_eur))} deployable · buffer after tax reserve ${esc(months)} months (${esc(status)})</span>`
                : `<span>Next euro: buffer after tax reserve ${esc(months)} months (${esc(status)})</span>`,
            detailHtml: `<div class="fw-semibold mb-1">Next euro</div>
                ${top ? `<ul class="list-unstyled mb-1 small">${top}</ul>` : `<div class="small text-muted mb-1">${esc(empty)}</div>`}
                <a href="#" class="small" data-page="assets">Open Assets <i class="bi bi-arrow-right"></i></a>`,
            onDismiss: () => {},
        });
    } catch (e) {
        dashAttentionSet('dashNextEuro', dashAttnFailedPart('Next euro', 'the next-euro suggestion', e, 'loadDashboardNextEuro'));
    }
}
window.loadDashboardNextEuro = loadDashboardNextEuro;

// ── Research scorecard (Research page, Scorecard tab) ───────────────────────
// A "point" is one scoring of a report: {date, price, realised_return_pct,
// target_error_pct, direction_hit, reached_target}, or null while pending.
function _scSigned(v, digits = 1) {
    const n = parseFloat(v);
    if (v == null || isNaN(n)) return null;
    return (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(digits) + '%';
}

// "+12.3% (err −4.1%)" for a scored point, "pending" for null.
function scorecardPointText(point) {
    if (!point) return 'pending';
    const ret = _scSigned(point.realised_return_pct);
    const err = _scSigned(point.target_error_pct);
    if (ret == null) return err != null ? `err ${err}` : 'n/a';
    return err != null ? `${ret} (err ${err})` : ret;
}
window.scorecardPointText = scorecardPointText;

// Hit marks for a point: direction (good/bad tag) and reached-target.
function scorecardHitBadge(point) {
    if (!point) return '';
    const out = [];
    if (point.direction_hit != null) {
        out.push(point.direction_hit
            ? `<span class="${pfmTagClass('good')} me-1" title="Direction was right">Hit</span>`
            : `<span class="${pfmTagClass('bad')} me-1" title="Direction was wrong">Miss</span>`);
    }
    if (point.reached_target != null) {
        out.push(point.reached_target
            ? `<span class="${pfmTagClass('good')}" title="Price reached the fair value">Target reached</span>`
            : `<span class="${pfmTagClass('')}" title="Price never reached the fair value">No target</span>`);
    }
    return out.join('');
}
window.scorecardHitBadge = scorecardHitBadge;

function _scRetCls(v) {
    const n = parseFloat(v);
    return v == null || isNaN(n) ? 'text-muted' : n >= 0 ? 'text-success' : 'text-danger';
}

function _scPointCell(point) {
    if (!point) return '<span class="text-muted">pending</span>';
    return `<span class="${_scRetCls(point.realised_return_pct)}">${esc(scorecardPointText(point))}</span><div>${scorecardHitBadge(point)}</div>`;
}

// One <tr> of the all-entries table.
// Research verdict tag: BUY green, SELL red, HOLD and anything else neutral,
// always with the word ("Buy", "Hold", "Sell").
function researchVerdictChip(rec) {
    const r = String(rec || '').toUpperCase();
    return r === 'BUY' ? 'pfm-chip pfm-tag pfm-chip-good'
        : r === 'SELL' ? 'pfm-chip pfm-tag pfm-chip-bad' : 'pfm-chip pfm-tag';
}
window.researchVerdictChip = researchVerdictChip;
function researchVerdictLabel(rec) {
    const r = String(rec || '').trim();
    return r ? r.charAt(0).toUpperCase() + r.slice(1).toLowerCase() : '—';
}
window.researchVerdictLabel = researchVerdictLabel;

function scorecardRowHtml(entry) {
    const e = entry || {};
    const cur = e.currency || '';
    const money = v => (v == null ? '—' : esc(cur ? Fmt.money(v, cur, 2) : Fmt.num(v, 2, 2)));
    const implied = _scSigned(e.implied_return_pct);
    const rec = e.recommendation;
    const recCls = researchVerdictChip(rec);
    const now = e.now
        ? `<span class="${_scRetCls(e.now.realised_return_pct)}">${esc(_scSigned(e.now.realised_return_pct) || 'n/a')}</span>`
        : '<span class="text-muted">—</span>';
    return `<tr>
        <td class="ps-3">${assetIdentityHtml(e.name, e.symbol, { stack: true })}</td>
        <td class="text-nowrap">${esc(e.date ? Fmt.date(e.date) : '')}</td>
        <td>${pfmTag(sentenceCase(e.source || ''))}</td>
        <td>${rec ? `<span class="badge ${recCls}">${esc(researchVerdictLabel(rec))}</span>` : '<span class="text-muted">—</span>'}</td>
        <td>${e.confidence ? esc(e.confidence) : '<span class="text-muted">—</span>'}</td>
        <td class="text-end text-nowrap">${money(e.fair_value)} vs ${money(e.price_at_report)}${implied ? `<div class="small ${_scRetCls(e.implied_return_pct)}">${esc(implied)} implied</div>` : ''}</td>
        <td>${_scPointCell(e.at_horizon)}</td>
        <td>${_scPointCell(e.at_next)}</td>
        <td class="text-end">${now}</td>
    </tr>`;
}
window.scorecardRowHtml = scorecardRowHtml;

// A tile for one comparison point's aggregate.
function scorecardTileHtml(title, agg) {
    agg = agg || {};
    if (!agg.n) {
        return `<div class="card h-100"><div class="card-body"><div class="small text-uppercase text-muted">${esc(title)}</div><div class="text-muted mt-2">Nothing scored yet.</div></div></div>`;
    }
    const pct = v => (v == null ? '—' : esc(Fmt.num(v, 0, 0)) + '%');
    const sg = v => esc(_scSigned(v) || '—');
    return `<div class="card h-100"><div class="card-body">
        <div class="small text-uppercase text-muted">${esc(title)}</div>
        <div class="fs-4 fw-bold">${pct(agg.direction_hit_rate_pct)} <span class="fs-6 fw-normal text-muted">direction hit rate, ${esc(String(agg.n))} scored</span></div>
        <dl class="row small mb-0 mt-2">
            <dt class="col-7 fw-normal text-muted">Median |target error|</dt><dd class="col-5 text-end mb-1">${agg.median_abs_target_error_pct == null ? '—' : esc(Fmt.num(agg.median_abs_target_error_pct, 1, 1)) + '%'}</dd>
            <dt class="col-7 fw-normal text-muted">Mean implied return</dt><dd class="col-5 text-end mb-1">${sg(agg.mean_implied_return_pct)}</dd>
            <dt class="col-7 fw-normal text-muted">Mean realised return</dt><dd class="col-5 text-end mb-1">${sg(agg.mean_realised_return_pct)}</dd>
            <dt class="col-7 fw-normal text-muted">Reached target</dt><dd class="col-5 text-end mb-0">${pct(agg.reached_target_rate_pct)}</dd>
        </dl></div></div>`;
}
window.scorecardTileHtml = scorecardTileHtml;

function scorecardBreakdownHtml(title, groups) {
    const names = Object.keys(groups || {});
    if (!names.length) return '';
    const pct = v => (v == null ? '—' : esc(Fmt.num(v, 0, 0)) + '%');
    const cell = a => (a && a.n ? `${pct(a.direction_hit_rate_pct)} <span class="text-muted">(${esc(String(a.n))})</span>` : '<span class="text-muted">—</span>');
    const err = a => (a && a.n && a.median_abs_target_error_pct != null ? esc(Fmt.num(a.median_abs_target_error_pct, 1, 1)) + '%' : '—');
    return `<h2 class="h6 small text-uppercase text-muted mt-3">${esc(title)}</h2>
        <div class="table-responsive"><table class="table table-sm mb-0">
        <thead><tr><th></th><th class="text-end">Hit rate at horizon</th><th class="text-end">Hit rate at next</th><th class="text-end">Median err at horizon</th></tr></thead>
        <tbody>${names.map(n => `<tr><td>${esc(n)}</td><td class="text-end">${cell(groups[n].at_horizon)}</td><td class="text-end">${cell(groups[n].at_next)}</td><td class="text-end">${err(groups[n].at_horizon)}</td></tr>`).join('')}</tbody></table></div>`;
}
window.scorecardBreakdownHtml = scorecardBreakdownHtml;

function scorecardRankHtml(title, entries) {
    if (!entries || !entries.length) return '';
    const items = entries.map(e => {
        const pt = e.at_horizon || e.at_next;
        return `<li class="list-group-item px-0 py-1 d-flex justify-content-between small"><span><strong>${esc(e.symbol)}</strong> <span class="text-muted">${esc(e.recommendation || '')} ${esc(e.date ? Fmt.date(e.date) : '')}</span></span><span class="${_scRetCls(pt && pt.realised_return_pct)}">${esc(scorecardPointText(pt))}</span></li>`;
    }).join('');
    return `<h2 class="h6 small text-uppercase text-muted">${esc(title)}</h2><ul class="list-group list-group-flush">${items}</ul>`;
}

function scorecardHtml(d) {
    d = d || {};
    const t = d.totals || {};
    const entries = d.entries || [];
    if (!entries.length) {
        return '<p class="text-muted text-center py-4 mb-0">No stored research to score yet.</p>';
    }
    return `${calibrationTableHtml(d.calibration)}<div class="row g-3 mb-3">
            <div class="col-12 col-md-6">${scorecardTileHtml('At horizon', t.at_horizon)}</div>
            <div class="col-12 col-md-6">${scorecardTileHtml('At next report', t.at_next)}</div>
        </div>
        <div class="card mb-3"><div class="card-body">
            ${scorecardBreakdownHtml('By recommendation', d.by_recommendation)}
            ${scorecardBreakdownHtml('By confidence', d.by_confidence)}
        </div></div>
        <div class="row g-3 mb-3">
            <div class="col-12 col-md-6">${scorecardRankHtml('Best five', d.best)}</div>
            <div class="col-12 col-md-6">${scorecardRankHtml('Worst five', d.worst)}</div>
        </div>
        <div class="card"><div class="card-header fw-semibold">All entries</div>
        <div class="table-responsive"><table class="table table-sm table-hover mb-0">
            <thead><tr><th class="ps-3">Symbol</th><th>Date</th><th>Source</th><th>Rec.</th><th>Conf.</th><th class="text-end">Fair vs price then</th><th>At horizon</th><th>At next report</th><th class="text-end">Now</th></tr></thead>
            <tbody>${entries.map(scorecardRowHtml).join('')}</tbody>
        </table></div></div>`;
}
window.scorecardHtml = scorecardHtml;

const _scorecardState = { loaded: false };
// Forget the loaded flag so the next tab click re-queries (once per page visit).
function resetResearchScorecard() { _scorecardState.loaded = false; }
window.resetResearchScorecard = resetResearchScorecard;

async function loadResearchScorecard(force) {
    const body = document.getElementById('scorecardBody');
    if (!body) return;
    if (_scorecardState.loaded && !force) return;
    _scorecardState.loaded = true;
    const symInput = document.getElementById('scorecardSymbol');
    const symbol = symInput ? symInput.value.trim() : '';
    const help = document.getElementById('scorecardHelp');
    if (help) help.setAttribute('title', (window.METRIC_HELP || {}).researchScorecard || '');
    body.innerHTML = '<div class="text-center text-muted py-4"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</div>';
    try {
        const d = await window.apiClient.getResearchScorecard(symbol);
        body.innerHTML = scorecardHtml(d);
        const pend = document.getElementById('scorecardPending');
        if (pend) pend.textContent = `${d.total || 0} entries · ${d.pending || 0} pending`;
    } catch (err) {
        _scorecardState.loaded = false;
        body.innerHTML = `<div class="py-3">${cardErrorHtml('the scorecard', err, () => loadResearchScorecard(force))}</div>`;
    }
    initTooltips();
}
window.loadResearchScorecard = loadResearchScorecard;

(function wireScorecard() {
    document.addEventListener('DOMContentLoaded', () => {
        const input = document.getElementById('scorecardSymbol');
        if (input) input.addEventListener('keydown', e => { if (e.key === 'Enter') loadResearchScorecard(true); });
        const btn = document.getElementById('scorecardRefresh');
        if (btn) btn.addEventListener('click', () => loadResearchScorecard(true));
    });
})();

// ── Position caps (Rebalance page + Research workbench) ─────────────────────
function capStatusBadge(status) {
    const tone = { ok: 'good', near: 'warn', breached: 'bad' }[status] || '';
    const label = { ok: 'OK', near: 'Near', breached: 'Breached' }[status] || (status ? sentenceCase(status) : 'n/a');
    return pfmTag(label, tone);
}
window.capStatusBadge = capStatusBadge;

function _capPp(v) {
    const n = parseFloat(v);
    if (v == null || isNaN(n)) return '—';
    return Fmt.pct(n, 1, { plus: true, suffix: ' pp' });
}

// One table row of the Caps card. Implicit rows (the allocator's default
// stock cap) are muted and have no edit or delete buttons.
function capRowHtml(row) {
    row = row || {};
    const implicit = !!row.implicit;
    const head = parseFloat(row.headroom_pct);
    const headCls = !isNaN(head) && head < 0 ? 'text-danger' : '';
    const label = implicit ? '<div class="small">default stock cap</div>' : (row.note ? `<div class="small text-muted">${esc(row.note)}</div>` : '');
    const actions = implicit || row.id == null ? '' :
        `<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-1 me-1" data-cap-edit="${Number(row.id)}" title="Edit" aria-label="Edit cap on ${esc(row.key || '')}"><i class="bi bi-pencil"></i></button>` +
        `<button type="button" class="btn btn-sm btn-outline-danger py-0 px-1" data-cap-del="${Number(row.id)}" title="Delete" aria-label="Delete cap on ${esc(row.key || '')}"><i class="bi bi-trash"></i></button>`;
    // With the part held inside funds added (symbol rows only).
    const through = row.scope === 'symbol' && parseFloat(row.via_funds_pct) > 0 && row.lookthrough_pct != null
        ? `<div class="small text-muted text-nowrap" data-testid="capLookthrough">${esc(Fmt.num(row.lookthrough_pct, 1, 1))}% counting funds</div>` : '';
    const blocked = row.buy_blocked
        ? ' ' + pfmTag('No new buys', 'warn', ' title="At the limit counting funds: the allocator proposes no more of it."') : '';
    return `<tr class="${implicit ? 'text-muted' : ''}">
        <td>${pfmTag(sentenceCase(row.scope || ''))} <strong>${esc(row.key || '')}</strong>${label}</td>
        <td class="text-end">${esc(Fmt.num(row.current_pct, 1, 1))}%${through}</td>
        <td class="text-end">${esc(Fmt.num(row.max_pct, 1, 1))}%</td>
        <td class="text-end ${headCls}">${Fmt.amt(esc(Fmt.money(row.headroom_eur, 'EUR', 0)))}<div class="small">${esc(_capPp(row.headroom_pct))}</div></td>
        <td>${capStatusBadge(row.status)}${blocked}</td>
        <td class="text-end text-nowrap">${actions}</td>
    </tr>`;
}
window.capRowHtml = capRowHtml;

function capsTableHtml(status) {
    const caps = (status && status.caps) || [];
    if (!caps.length) return '<p class="text-muted small mb-0">No caps yet.</p>';
    return `<div class="table-responsive"><table class="table table-sm mb-2">
        <thead><tr><th>Cap</th><th class="text-end">Now</th><th class="text-end">Max</th><th class="text-end">Headroom</th><th>Status</th><th></th></tr></thead>
        <tbody>${caps.map(capRowHtml).join('')}</tbody></table></div>${capsLookthroughNoteHtml(status)}`;
}
window.capsTableHtml = capsTableHtml;

// The line under the caps table that says what "counting funds" does, or ''
// when the server has no such limit.
function capsLookthroughNoteHtml(status) {
    const max = parseFloat(status && status.lookthrough_max_pct);
    if (!(max > 0)) return '';
    const n = Number(status.buy_blocked) || 0;
    const now = n ? `${n} ${n === 1 ? 'stock is' : 'stocks are'} at that limit now.` : 'No stock is at that limit now.';
    return `<p class="small text-muted mb-2" data-testid="capsLookthroughNote" data-bs-toggle="tooltip" title="${esc((window.METRIC_HELP || {}).capLookthrough || '')}"><i class="bi bi-layers me-1"></i>The allocator proposes no more of a stock at ${esc(Fmt.num(max, 1, 1))}% counting funds. ${now}</p>`;
}
window.capsLookthroughNoteHtml = capsLookthroughNoteHtml;

// "Largest companies, counting funds": direct, via funds and total weight.
// Pure; '' when there is nothing to show.
function issuerExposureHtml(d) {
    const rows = (d && d.issuers) || [];
    const total = parseFloat(d && d.total_value_eur);
    if (!rows.length || !(total > 0)) return '';
    const pct = v => `${esc(Fmt.num(v, 1, 1))}%`;
    const body = rows.map(r => {
        const via = (parseFloat(r.via_funds_eur) || 0) / total * 100;
        const n = (r.sources || []).length;
        const funds = n ? `<div class="small text-muted">in ${n} ${n === 1 ? 'fund' : 'funds'}</div>` : '';
        return `<tr><td><span class="pfm-trunc" title="${esc(r.name || r.isin || '')}">${esc(r.name || r.isin || '')}</span>${funds}</td>
            <td class="text-end font-tabular">${parseFloat(r.direct_pct) > 0 ? pct(r.direct_pct) : '—'}</td>
            <td class="text-end font-tabular">${via > 0 ? pct(via) : '—'}</td>
            <td class="text-end font-tabular fw-semibold">${pct(r.total_pct)}</td></tr>`;
    }).join('');
    const without = (d.funds_without || []).map(f => esc(f.name || f.symbol || '')).join(', ');
    const stale = (d.funds || []).filter(f => f.stale).length;
    const notes = [
        `Fund lists hold only each fund's largest holdings, so every figure is a minimum.`,
        without ? `Not looked through: ${without}.` : '',
        stale ? `${stale} fund ${stale === 1 ? 'list is' : 'lists are'} over 45 days old.` : '',
    ].filter(Boolean).join(' ');
    return `<h2 class="h6 fw-semibold mt-3 mb-2"><i class="bi bi-layers me-2"></i>Largest companies, counting funds <i class="bi bi-info-circle text-muted" data-bs-toggle="tooltip" title="${esc((window.METRIC_HELP || {}).issuerExposure || '')}"></i></h2>
        <div class="table-responsive"><table class="table table-sm mb-2" data-testid="issuerExposure">
        <thead><tr><th>Company</th><th class="text-end">Direct</th><th class="text-end">In funds</th><th class="text-end">Total</th></tr></thead>
        <tbody>${body}</tbody></table></div>
        <p class="small text-muted mb-2">${notes}</p>`;
}
window.issuerExposureHtml = issuerExposureHtml;

async function loadIssuerExposure() {
    const el = document.getElementById('capsIssuers');
    if (!el) return;
    try {
        el.innerHTML = issuerExposureHtml(await window.apiClient.getIssuerExposure());
    } catch (err) {
        el.innerHTML = cardErrorHtml('companies counting funds', err, () => loadIssuerExposure());
    }
    initTooltips();
}
window.loadIssuerExposure = loadIssuerExposure;

// The cap row for a symbol (explicit wins over the implicit default), or null.
function capForSymbol(status, symbol) {
    const sym = String(symbol || '').toUpperCase();
    const rows = ((status && status.caps) || []).filter(r => r.scope === 'symbol' && String(r.key || '').toUpperCase() === sym);
    return rows.find(r => !r.implicit) || rows[0] || null;
}
window.capForSymbol = capForSymbol;

// Muted workbench line "Cap 5%: headroom €X", or ''.
function capHeadroomLineHtml(row) {
    if (!row) return '';
    const over = parseFloat(row.headroom_eur) < 0;
    return `<i class="bi bi-rulers me-1"></i>Cap ${esc(Fmt.num(row.max_pct, 1, 1))}%${row.implicit ? ' (default)' : ''}: ${over ? 'over by' : 'headroom'} ${Fmt.amt(esc(Fmt.money(Math.abs(parseFloat(row.headroom_eur)), 'EUR', 0)))} ${capStatusBadge(row.status)}`;
}
window.capHeadroomLineHtml = capHeadroomLineHtml;

const _capState = { editId: null };

function _capResetForm() {
    _capState.editId = null;
    const f = document.getElementById('capForm');
    if (f && f.reset) f.reset();
    const sub = document.getElementById('capSubmit');
    if (sub) sub.innerHTML = '<i class="bi bi-plus-lg me-1"></i>Add cap';
    const can = document.getElementById('capCancel');
    if (can) can.style.display = 'none';
}

async function loadCapsCard() {
    const body = document.getElementById('capsBody');
    if (!body) return;
    const help = document.getElementById('capsHelp');
    if (help) help.setAttribute('title', (window.METRIC_HELP || {}).positionCaps || '');
    try {
        const st = await window.apiClient.getCapStatus();
        // Rows waiting for Undo stay out (isPendingDelete, pfm_core.js).
        if (st && Array.isArray(st.caps)) st.caps = withoutPendingDeletes('cap', st.caps);
        body.innerHTML = capsTableHtml(st);
        const asOf = document.getElementById('capsAsOf');
        if (asOf) asOf.textContent = st.as_of ? 'as of ' + Fmt.date(st.as_of) : '';
        body.querySelectorAll('[data-cap-edit]').forEach(b => b.addEventListener('click', () => {
            const row = (st.caps || []).find(r => String(r.id) === b.dataset.capEdit);
            if (!row) return;
            _capState.editId = row.id;
            document.getElementById('capScope').value = row.scope;
            document.getElementById('capKey').value = row.key;
            document.getElementById('capMax').value = row.max_pct;
            document.getElementById('capNote').value = row.note || '';
            document.getElementById('capSubmit').innerHTML = '<i class="bi bi-check-lg me-1"></i>Save cap';
            document.getElementById('capCancel').style.display = '';
        }));
        body.querySelectorAll('[data-cap-del]').forEach(b => b.addEventListener('click', async () => {
            const row = (st.caps || []).find(r => String(r.id) === b.dataset.capDel);
            const capId = b.dataset.capDel;
            deferredDeleteRow(b, {
                label: row && row.key ? `cap on ${row.key}` : 'cap',
                kind: 'cap',
                key: capId,
                commit: () => window.apiClient.deleteCap(capId),
                onCommitted: () => loadCapsCard(),
            });
        }));
    } catch (err) {
        body.innerHTML = cardErrorHtml('position caps', err, () => loadCapsCard());
    }
    initTooltips();
    loadIssuerExposure();
}
window.loadCapsCard = loadCapsCard;

(function wireCapsForm() {
    document.addEventListener('DOMContentLoaded', () => {
        const f = document.getElementById('capForm');
        if (!f) return;
        f.addEventListener('submit', async (e) => {
            e.preventDefault();
            const body = {
                scope: document.getElementById('capScope').value,
                key: document.getElementById('capKey').value.trim(),
                max_pct: parseFloat(document.getElementById('capMax').value),
                note: document.getElementById('capNote').value.trim() || null,
            };
            const keyEl = document.getElementById('capKey');
            pfmSetFieldError(keyEl, body.key ? '' : 'Enter the symbol, sector or asset type to cap.');
            if (!body.key) { keyEl.focus(); f.dataset.pfmDirty = '1'; return; }
            const editing = _capState.editId != null;
            try {
                if (editing) {
                    await window.apiClient.updateCap(_capState.editId, { key: body.key, max_pct: body.max_pct, note: body.note });
                } else {
                    await window.apiClient.createCap(body);
                }
                _capResetForm();
                await loadCapsCard();
                notify(`${editing ? 'Saved' : 'Added'} the cap on ${body.key}.`, 'success');
            } catch (err) {
                pfmShowSaveError(f, err, { key: 'capKey', max_pct: 'capMax', scope: 'capScope' }, 'the cap');
            }
        });
        const can = document.getElementById('capCancel');
        if (can) can.addEventListener('click', _capResetForm);
    });
})();

// ── Research calibration ────────────────────────────────────────────────────
// Muted line under the stored targets, or '' without calibration data.
function calibrationLineHtml(cal, currency) {
    if (!cal) return '';
    const hit = cal.hit_rate_pct != null ? `, hit rate ${esc(Fmt.num(cal.hit_rate_pct, 0, 0))}% on ${esc(Fmt.num(cal.n, 0, 0))}` : `, n ${esc(Fmt.num(cal.n, 0, 0))}`;
    const basis = cal.basis === 'at_horizon' ? 'at horizon' : cal.basis === 'at_next' ? 'at next report' : (cal.basis || '');
    return `<i class="bi bi-sliders me-1"></i>Calibrated fair value ${esc(Fmt.money(cal.adjusted_fair_value, currency))} (shrink ${esc(Fmt.num(cal.shrink_factor, 2, 2))}${hit}, ${esc(basis)})`;
}
window.calibrationLineHtml = calibrationLineHtml;

function _calRowHtml(label, b) {
    if (!b) return '';
    const pct = v => (v == null || isNaN(parseFloat(v))) ? '—' : esc(Fmt.num(v, 1, 1)) + '%';
    const ratio = b.implied_vs_realised != null ? esc(Fmt.num(b.implied_vs_realised, 2, 2)) + '×' : '—';
    const basis = b.basis === 'at_horizon' ? 'horizon' : b.basis === 'at_next' ? 'next report' : (b.basis || '—');
    return `<tr><td class="ps-3">${esc(label)}</td><td class="text-end">${esc(Fmt.num(b.n, 0, 0))}</td><td>${esc(basis)}</td>
        <td class="text-end">${pct(b.direction_hit_rate_pct)}</td><td class="text-end">${pct(b.median_abs_target_error_pct)}</td>
        <td class="text-end">${pct(b.mean_implied_return_pct)} → ${pct(b.mean_realised_return_pct)} <span class="text-muted">(${ratio})</span></td>
        <td class="text-end">${b.shrink_factor != null ? esc(Fmt.num(b.shrink_factor, 2, 2)) : '—'}</td></tr>`;
}

// Calibration table for the Scorecard tab: overall plus each confidence bucket.
function calibrationTableHtml(cal) {
    if (!cal || !cal.overall || !cal.overall.n) return '';
    const rows = [_calRowHtml('Overall', cal.overall)]
        .concat(Object.keys(cal.by_confidence || {}).map(k => _calRowHtml(k, cal.by_confidence[k])));
    return `<div class="card mb-3"><div class="card-header fw-semibold">Calibration
            <i class="bi bi-info-circle text-muted ms-1" data-bs-toggle="tooltip" title="${esc((window.METRIC_HELP || {}).researchCalibration || '')}"></i>
            ${cal.as_of ? `<span class="small text-muted fw-normal ms-2">as of ${esc(Fmt.date(cal.as_of))}</span>` : ''}</div>
        <div class="table-responsive"><table class="table table-sm mb-0">
            <thead><tr><th class="ps-3">Bucket</th><th class="text-end">n</th><th>Basis</th><th class="text-end">Hit rate</th><th class="text-end">Median error</th><th class="text-end">Implied → realised</th><th class="text-end">Shrink</th></tr></thead>
            <tbody>${rows.join('')}</tbody></table></div></div>`;
}
window.calibrationTableHtml = calibrationTableHtml;

// One muted line naming what a robo-advisor manages (never traded), or ''.
function rebalanceManagedLineHtml(managed) {
    const m = managed || {};
    const value = parseFloat(m.value_eur);
    if (!(value > 0)) return '';
    const names = (m.portfolios || []).map(p => (p && typeof p === 'object' ? (p.name || p.portfolio) : p)).filter(Boolean);
    const pct = m.pct != null && !isNaN(parseFloat(m.pct)) ? ` (${esc(Fmt.num(m.pct, 1, 1))}%)` : '';
    return `<i class="bi bi-robot me-1"></i>Managed by a robo-advisor, never traded: ${Fmt.amt(esc(Fmt.money(value, 'EUR', 0)))}${pct}${names.length ? ' in ' + names.map(esc).join(', ') : ''}`;
}
window.rebalanceManagedLineHtml = rebalanceManagedLineHtml;

// Fetch and render the rebalance analysis table + action list
async function loadRebalanceAnalysis() {
    const tbody = document.querySelector('#rebalanceAnalysisTable tbody');
    const actionsEl = document.getElementById('rebalanceActions');
    if (!tbody) return;

    loadCapsCard();
    tbody.innerHTML = '<tr><td colspan="5" class="text-center"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</td></tr>';
    if (actionsEl) actionsEl.innerHTML = '';

    try {
        const data = await window.apiClient.getRebalanceAnalysis();
        const allocations = data.allocations || [];
        // Wrapped in Fmt.amt, matching Fmt.amt's blur-under-privacy-mode
        // convention (Task 5 fix — this table and the Trade Plan section
        // below it were two spots that hadn't caught up to it yet; not
        // every money value on the page uses Fmt.amt, e.g. the Assets
        // page's positions table).
        const fmtEur = (v) => Fmt.amt(Fmt.money(parseFloat(v || 0), 'EUR', 0));

        if (allocations.length === 0) {
            tbody.innerHTML = '<tr><td colspan="5" class="text-center text-muted small">No allocation data.</td></tr>';
        } else {
            tbody.innerHTML = allocations.map(a => {
                const drift = a.drift_pct || 0;
                const absDrift = Math.abs(drift);
                let driftClass = 'text-success';
                if (absDrift >= 5) driftClass = 'text-danger';
                else if (absDrift >= 2) driftClass = 'text-warning';
                let action = '<span class="text-muted">—</span>';
                if (a.drift_eur < -0.5) action = `<span class="text-success">BUY ${fmtEur(Math.abs(a.drift_eur))}</span>`;
                else if (a.drift_eur > 0.5) action = `<span class="text-danger">SELL ${fmtEur(Math.abs(a.drift_eur))}</span>`;
                return `
                <tr>
                    <td><span class="pfm-swatch" style="background:${vizTypeColor(a.asset_type)}" aria-hidden="true"></span> ${esc(rebalanceTypeLabel(a.asset_type))}</td>
                    <td class="text-end">${(a.current_pct || 0).toFixed(1)}%</td>
                    <td class="text-end">${(a.target_pct || 0).toFixed(1)}%</td>
                    <td class="text-end ${driftClass}">${Fmt.pct(drift, 1, { plus: true })}</td>
                    <td class="text-end">${action}</td>
                </tr>`;
            }).join('');
        }

        const managedEl = document.getElementById('rebalanceManaged');
        if (managedEl) {
            const line = rebalanceManagedLineHtml(data.managed);
            managedEl.innerHTML = line;
            managedEl.style.display = line ? '' : 'none';
        }

        // Actions to rebalance list
        const actions = (data.actions || []).filter(a => a.action && a.action !== 'hold' && Math.abs(a.amount_eur || 0) > 0.5);
        if (actionsEl) {
            if (actions.length === 0) {
                actionsEl.innerHTML = '<div class="alert alert-success py-2 small mb-0"><i class="bi bi-check-circle me-1"></i>Portfolio is balanced &mdash; no action needed.</div>';
            } else {
                actionsEl.innerHTML = '<h2 class="h6 fw-semibold mb-2"><i class="bi bi-list-check me-2"></i>Actions to rebalance</h2>'
                    + '<ul class="list-group list-group-flush">'
                    + actions.map(a => {
                        const isBuy = (a.action || '').toLowerCase() === 'buy';
                        const cls = isBuy ? 'text-success' : 'text-danger';
                        const icon = isBuy ? 'bi-arrow-down-circle' : 'bi-arrow-up-circle';
                        const verb = isBuy ? 'Buy' : 'Sell';
                        return `<li class="list-group-item px-0 py-1 small">
                            <i class="bi ${icon} ${cls} me-2"></i>
                            <span class="${cls} fw-semibold">${verb} ${fmtEur(Math.abs(a.amount_eur))}</span>
                            of ${rebalanceTypeLabel(a.asset_type)}
                            ${a.reason ? `<span class="text-muted">&mdash; ${a.reason}</span>` : ''}
                        </li>`;
                    }).join('')
                    + '</ul>';
            }
        }
    } catch (err) {
        console.error('Error loading rebalance analysis:', err);
        tbody.innerHTML = cardErrorRowHtml('the rebalance analysis', err, () => loadRebalanceAnalysis(), 5);
    }
}

// Wire up the Save Targets form (called once at init)
function setupRebalanceForm() {
    const form = document.getElementById('rebalanceTargetsForm');
    if (!form) return;
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const targets = [];
        document.querySelectorAll('.rebalance-target-input').forEach(inp => {
            targets.push({
                asset_type: inp.dataset.assetType,
                target_pct: parseFloat(inp.value) || 0
            });
        });
        const btn = document.getElementById('rebalanceSaveBtn');
        const orig = btn ? btn.innerHTML : '';
        if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Saving…'; }
        try {
            await window.apiClient.setRebalanceTargets(targets);
            await loadRebalanceAnalysis();
        } catch (err) {
            notify('Error saving targets: ' + errText(err));
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = orig; }
        }
    });
}

// ---------------------------------------------------------------------------
// Rebalance Trade Plan (Assets page, Rebalancing card)
// ---------------------------------------------------------------------------

const REBALANCE_STRATEGIES = ['tax_minimal', 'closest_to_target', 'balanced'];
const REBALANCE_STRATEGY_LABELS = {
    tax_minimal: 'Tax-minimal',
    closest_to_target: 'Closest to target',
    balanced: 'Balanced',
};

// Human label for a strategy code. Falls back to a title-cased version of an
// unexpected value rather than throwing, and never returns undefined.
function rebalanceStrategyLabel(strategy) {
    if (REBALANCE_STRATEGY_LABELS[strategy]) return REBALANCE_STRATEGY_LABELS[strategy];
    if (!strategy) return 'Unknown';
    const s = String(strategy);
    return s.charAt(0).toUpperCase() + s.slice(1);
}
window.rebalanceStrategyLabel = rebalanceStrategyLabel;

// Same drift thresholds loadRebalanceAnalysis() already uses for the
// Analysis table's drift column: green <2%, amber 2-5%, red >=5%.
function rebalanceDriftClass(driftPct) {
    const abs = Math.abs(driftPct || 0);
    if (abs >= 5) return 'text-danger';
    if (abs >= 2) return 'text-warning';
    return 'text-success';
}
window.rebalanceDriftClass = rebalanceDriftClass;

// Formats a EUR amount, or "—" (never "null"/"NaN") when the value is
// missing — used for estimated_gain_eur/estimated_tax_eur, which the API
// sends as null on every BUY trade (only meaningful for a SELL). The "—"
// placeholder is left unwrapped (nothing to blur); a real figure is wrapped
// in Fmt.amt, matching Fmt.amt's blur-under-privacy-mode convention (not
// every money value on the page uses it — see pfm_core.js's `amt()`).
function rebalanceFmtEur(v, decimals) {
    if (v === null || v === undefined) return '—';
    const d = decimals != null ? decimals : 2;
    return Fmt.amt(Fmt.money(v, 'EUR', d));
}
window.rebalanceFmtEur = rebalanceFmtEur;

// Parses a comma/newline-separated symbol list from a textarea into a clean
// array: trimmed, uppercased (matching how a typed symbol is normalised
// elsewhere in this codebase, e.g. the watchlist add flow), empties dropped.
function rebalanceParseSymbolList(text) {
    return String(text || '')
        .split(/[,\n]/)
        .map(s => s.trim().toUpperCase())
        .filter(Boolean);
}
window.rebalanceParseSymbolList = rebalanceParseSymbolList;

// Builds the POST /api/v1/rebalance/plan request body from raw form field
// values. An empty cash-budget field must become null (no budget), never 0
// (an explicit zero budget) — same for max_trades/min_trade_eur falling
// back to the API's own defaults when left blank, and for max_sell_gain_eur
// (empty = no cap, not a 0 cap).
function buildRebalancePlanRequest(fields) {
    fields = fields || {};
    const strategy = REBALANCE_STRATEGIES.includes(fields.strategy) ? fields.strategy : 'balanced';
    const cashBudget = String(fields.cashBudget == null ? '' : fields.cashBudget).trim();
    const maxTrades = String(fields.maxTrades == null ? '' : fields.maxTrades).trim();
    const minTradeEur = String(fields.minTradeEur == null ? '' : fields.minTradeEur).trim();
    const maxSellGain = String(fields.maxSellGainEur == null ? '' : fields.maxSellGainEur).trim();
    return {
        strategy,
        cash_budget_eur: cashBudget === '' ? null : parseFloat(cashBudget),
        allow_sells: !!fields.allowSells,
        max_trades: maxTrades === '' ? 12 : parseInt(maxTrades, 10),
        min_trade_eur: minTradeEur === '' ? 100 : parseFloat(minTradeEur),
        max_sell_gain_eur: maxSellGain === '' ? null : parseFloat(maxSellGain),
        excluded_symbols: rebalanceParseSymbolList(fields.excludedSymbols),
        locked_symbols: rebalanceParseSymbolList(fields.lockedSymbols),
    };
}
window.buildRebalancePlanRequest = buildRebalancePlanRequest;

// Renders a Bootstrap warning alert as a bullet list, or '' when there are
// no warnings. Every warning string is server-echoed (it can carry back
// user-supplied excluded_symbols/locked_symbols/asset_type text) so it MUST
// be esc()'d before reaching innerHTML.
function rebalanceWarningsHtml(warnings) {
    const list = (warnings || []).filter(Boolean);
    if (list.length === 0) return '';
    return '<div class="alert alert-warning py-2 small mb-2"><ul class="mb-0 ps-3">'
        + list.map(w => `<li>${esc(w)}</li>`).join('')
        + '</ul></div>';
}
window.rebalanceWarningsHtml = rebalanceWarningsHtml;

// Summary chips for one plan: drift after, trade count, estimated gain/tax.
// Values are all numbers off the response (never raw user text), so no
// esc() is needed on them — only the tooltip text, which is our own static
// METRIC_HELP string, not server data.
function rebalanceSummaryChipsHtml(summary) {
    summary = summary || {};
    const driftPct = summary.max_abs_drift_pct_after || 0;
    const driftClass = rebalanceDriftClass(driftPct);
    const tradeCount = summary.trade_count != null ? summary.trade_count : 0;
    const taxHelp = (window.METRIC_HELP && window.METRIC_HELP.rebalanceTaxDelta) || '';
    const chip = (label, valueHtml, extraAttrs) => `<span class="${pfmTagClass('')} me-1 mb-1"${extraAttrs || ''}>${label}: ${valueHtml}</span>`;
    return '<div class="d-flex flex-wrap mb-2">'
        + chip('Drift after', `<strong class="${driftClass}">${Fmt.pct(driftPct, 1)}</strong>`)
        + chip('Trades', `<strong>${tradeCount}</strong>`)
        + chip('Est. gain', `<strong>${rebalanceFmtEur(summary.estimated_realized_gain_eur)}</strong>`)
        + chip('Est. tax', `<strong>${rebalanceFmtEur(summary.estimated_tax_delta_eur)}</strong>`,
               ` data-bs-toggle="tooltip" title="${esc(taxHelp)}" style="cursor:help;"`)
        + '</div>';
}
window.rebalanceSummaryChipsHtml = rebalanceSummaryChipsHtml;

// One trade row. Symbol, reason and the asset-type code are server-echoed
// text (the type code can, in principle, carry an unbounded string — see
// CLAUDE.md's rebalance section) so all three go through esc(); side is a
// fixed BUY/SELL enum from the API.
function rebalanceTradeRowHtml(trade) {
    trade = trade || {};
    const side = trade.side === 'SELL' ? 'SELL' : 'BUY';
    const sideClass = side === 'SELL' ? 'text-danger' : 'text-success';
    const typeLabel = esc(rebalanceTypeLabel(trade.asset_type));
    return `
        <tr>
            <td>${esc(trade.symbol)}</td>
            <td><span class="pfm-swatch" style="background:${vizTypeColor(trade.asset_type)}" aria-hidden="true"></span> ${typeLabel}</td>
            <td class="${sideClass} fw-semibold">${side}</td>
            <td class="text-end">${Fmt.num(trade.quantity, 0, 4)}</td>
            <td class="text-end">${rebalanceFmtEur(trade.price_eur)}</td>
            <td class="text-end">${rebalanceFmtEur(trade.amount_eur)}</td>
            <td class="text-end">${rebalanceFmtEur(trade.estimated_gain_eur)}</td>
            <td class="text-end">${rebalanceFmtEur(trade.estimated_tax_eur)}</td>
            <td class="small text-muted">${esc(trade.reason)}</td>
        </tr>`;
}
window.rebalanceTradeRowHtml = rebalanceTradeRowHtml;

// Full trades table for one plan, or a muted empty-state line.
function rebalanceTradesTableHtml(trades) {
    trades = trades || [];
    if (trades.length === 0) {
        return '<p class="text-muted small mb-0">No trades proposed.</p>';
    }
    return '<div class="table-responsive"><table class="table table-sm table-hover mb-0">'
        + '<thead><tr><th>Symbol</th><th>Type</th><th>Side</th>'
        + '<th class="text-end">Qty</th><th class="text-end">Price</th>'
        + '<th class="text-end">Amount</th><th class="text-end">Gain</th>'
        + '<th class="text-end">Tax</th><th>Reason</th></tr></thead>'
        + `<tbody>${trades.map(rebalanceTradeRowHtml).join('')}</tbody>`
        + '</table></div>';
}
window.rebalanceTradesTableHtml = rebalanceTradesTableHtml;

// Full content for one strategy's tab pane: summary chips, that plan's own
// warnings, then its trades table.
//
// The backend deliberately repeats every top-level `warnings` entry (missing
// price, stale FX, ...) inside each plan's own `warnings` too, so a plan
// rendered in isolation still carries that context. The UI already shows the
// top-level list once above the tabs (see renderRebalancePlanResults), so a
// plan's own warnings are filtered down to strings NOT already shown there —
// otherwise every shared data-quality warning prints twice on screen.
// `topLevelWarnings` defaults to [] so any genuinely plan-specific warning
// still renders when called without it.
function rebalancePlanTabHtml(plan, topLevelWarnings) {
    plan = plan || {};
    const top = topLevelWarnings || [];
    const ownWarnings = (plan.warnings || []).filter(w => !top.includes(w));
    return rebalanceSummaryChipsHtml(plan.summary)
        + rebalanceWarningsHtml(ownWarnings)
        + rebalanceTradesTableHtml(plan.trades);
}
window.rebalancePlanTabHtml = rebalancePlanTabHtml;

// One-line header rendered above the tabs on a successfully-rendered plan:
// "Generated {time} · {strategy label} · max {max_trades} trades". Uses the
// response's own `generated_at` + echoed `inputs` (the effective request,
// defaults included) so a rendered plan is self-labeled with what produced
// it — closing the same gap that made a stale plan hard to tell apart from a
// fresh one. `inputs.strategy`/`inputs.max_trades` are constrained server
// fields (enum / bounded int), but esc() anyway for the same reason every
// other server-echoed value in this section is: cheap, and it costs nothing
// to be consistent.
function rebalancePlanHeaderHtml(data) {
    data = data || {};
    const inputs = data.inputs || {};
    const parts = [];
    if (data.generated_at) parts.push(`Generated ${esc(Fmt.date(data.generated_at))}`);
    parts.push(esc(rebalanceStrategyLabel(inputs.strategy)));
    if (inputs.max_trades != null) parts.push(`max ${esc(String(inputs.max_trades))} trades`);
    if ((inputs.managed_symbols || []).length) parts.push(`Kept at weight: ${inputs.managed_symbols.map(esc).join(', ')}`);
    if (parts.length === 0) return '';
    return `<p class="text-muted small mb-2">${parts.join(' &middot; ')}</p>`;
}
window.rebalancePlanHeaderHtml = rebalancePlanHeaderHtml;

// Turns the raw text of a thrown fetch error (getRebalancePlan throws
// new Error(await resp.text())) into a readable message. A 422 body is
// either Pydantic's `{"detail": [...]}` array or the service-level
// `{"detail": "<message>"}` string — handle both without crashing.
function rebalancePlanErrorMessage(raw) {
    if (!raw) return 'Error generating plan.';
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) { return String(raw); }
    const detail = parsed && parsed.detail;
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail)) {
        const msgs = detail.map(d => (d && (d.msg || d.message)) || JSON.stringify(d));
        return msgs.length ? msgs.join('; ') : 'Invalid request.';
    }
    return String(raw);
}
window.rebalancePlanErrorMessage = rebalancePlanErrorMessage;

// Renders the /plan response into the results area. Ruling: the form's
// Strategy select only chooses which tab starts active — the backend
// always returns all 3 plans in `plans` regardless of the request's
// `strategy` field (see RebalancePlanRequest's own docstring), so all 3
// tabs are rendered here every time, never filtered.
function renderRebalancePlanResults(data, activeStrategy) {
    data = data || {};
    const resultsEl = document.getElementById('rbpResults');
    const emptyHint = document.getElementById('rbpEmptyHint');
    if (!resultsEl) return;
    resultsEl.style.display = '';
    if (emptyHint) emptyHint.style.display = 'none';

    const headerEl = document.getElementById('rbpHeader');
    if (headerEl) headerEl.innerHTML = rebalancePlanHeaderHtml(data);

    const topWarnings = data.warnings || [];
    const topWarningsEl = document.getElementById('rbpWarnings');
    if (topWarningsEl) topWarningsEl.innerHTML = rebalanceWarningsHtml(topWarnings);

    const plansByStrategy = {};
    (data.plans || []).forEach(p => { if (p && p.strategy) plansByStrategy[p.strategy] = p; });

    const active = REBALANCE_STRATEGIES.includes(activeStrategy) ? activeStrategy : 'balanced';
    REBALANCE_STRATEGIES.forEach(strategy => {
        const pane = document.getElementById('rbpPane-' + strategy);
        if (pane) {
            const plan = plansByStrategy[strategy];
            pane.innerHTML = plan
                ? rebalancePlanTabHtml(plan, topWarnings)
                : '<p class="text-muted small mb-0">No plan returned for this strategy.</p>';
        }
    });

    // Same pattern used elsewhere in this codebase (e.g. setupSpendingPage's
    // tab switch) for activating a Bootstrap tab from JS — bootstrap.Tab
    // handles hiding whichever tab/pane was previously active, so we don't
    // have to toggle 'show'/'active' by hand. Fall back to manual class
    // toggling when bootstrap isn't loaded (e.g. under test).
    const activeBtn = document.getElementById('rbpTab-' + active);
    if (activeBtn && window.bootstrap && window.bootstrap.Tab) {
        new window.bootstrap.Tab(activeBtn).show();
    } else {
        REBALANCE_STRATEGIES.forEach(strategy => {
            const pane = document.getElementById('rbpPane-' + strategy);
            const tabBtn = document.getElementById('rbpTab-' + strategy);
            const isActive = strategy === active;
            if (pane) { pane.classList.toggle('show', isActive); pane.classList.toggle('active', isActive); }
            if (tabBtn) { tabBtn.classList.toggle('active', isActive); tabBtn.setAttribute('aria-selected', isActive ? 'true' : 'false'); }
        });
    }

    if (window.initTooltips) window.initTooltips();
}
window.renderRebalancePlanResults = renderRebalancePlanResults;

// Populates the 3 result tabs' label text from the same
// REBALANCE_STRATEGY_LABELS mapping rebalanceStrategyLabel() reads, so the
// tab button text isn't a fourth hand-written copy of the 3 strategy
// labels (the <select> options in index.html are genuine static markup and
// are left alone — this only touches the JS-owned label span inside each
// tab button). Called once at init since the tab labels never change.
function rebalanceInitTabLabels() {
    REBALANCE_STRATEGIES.forEach(strategy => {
        const labelEl = document.getElementById('rbpTabLabel-' + strategy);
        if (labelEl) labelEl.textContent = rebalanceStrategyLabel(strategy);
    });
}
window.rebalanceInitTabLabels = rebalanceInitTabLabels;

// Wire up the Generate Plan form (called once at init).
function setupRebalancePlanForm() {
    rebalanceInitTabLabels();
    const form = document.getElementById('rebalancePlanForm');
    if (!form) return;
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const strategyEl = document.getElementById('rbpStrategy');
        const strategy = strategyEl ? strategyEl.value : 'balanced';
        const fields = {
            strategy,
            cashBudget: (document.getElementById('rbpCashBudget') || {}).value,
            maxTrades: (document.getElementById('rbpMaxTrades') || {}).value,
            minTradeEur: (document.getElementById('rbpMinTradeEur') || {}).value,
            maxSellGainEur: (document.getElementById('rbpMaxSellGainEur') || {}).value,
            allowSells: !!(document.getElementById('rbpAllowSells') || {}).checked,
            excludedSymbols: (document.getElementById('rbpExcludedSymbols') || {}).value,
            lockedSymbols: (document.getElementById('rbpLockedSymbols') || {}).value,
        };
        const requestBody = buildRebalancePlanRequest(fields);

        const btn = document.getElementById('rbpGenerateBtn');
        const orig = btn ? btn.innerHTML : '';
        if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Generating…'; }
        const errorEl = document.getElementById('rbpError');
        if (errorEl) errorEl.innerHTML = '';

        try {
            const data = await window.apiClient.getRebalancePlan(requestBody);
            renderRebalancePlanResults(data, strategy);
        } catch (err) {
            // A failed/errored request must not leave the previous
            // successful plan's results on screen next to the new error —
            // the two would show state from two different moments. Hide
            // the results area (and restore the "set options and generate"
            // hint) alongside the error message.
            const resultsEl = document.getElementById('rbpResults');
            if (resultsEl) resultsEl.style.display = 'none';
            const emptyHint = document.getElementById('rbpEmptyHint');
            if (emptyHint) emptyHint.style.display = '';
            if (errorEl) {
                errorEl.innerHTML = `<div class="alert alert-danger py-2 small mb-0">${esc(rebalancePlanErrorMessage(err.message))}</div>`;
            }
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = orig; }
        }
    });
}
window.setupRebalancePlanForm = setupRebalancePlanForm;

// ---------------------------------------------------------------------------
// Research / Valuation (Holdings page modal)
// ---------------------------------------------------------------------------

let _researchSymbol = null;

// Render a research report object into the modal body
function renderResearchReport(report) {
    const body = document.getElementById('researchReportBody');
    const generatedEl = document.getElementById('researchGeneratedAt');
    if (!body) return;

    if (!report) {
        body.innerHTML = '<p class="text-muted text-center py-4 mb-0">No analysis yet. Click <strong>Generate / Refresh Analysis</strong> to run the LLM.</p>';
        if (generatedEl) generatedEl.textContent = '';
        return;
    }

    const rec = (report.recommendation || '').toUpperCase();
    const recClass = researchVerdictChip(rec);

    const fmtNum = (v) => (v === undefined || v === null || v === '') ? '—'
        : parseFloat(v).toLocaleString(Fmt.loc(), { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    const fairValue = report.fair_value;
    const current = report.current_price;
    const confidence = report.confidence;

    const listBlock = (title, icon, items) => {
        if (!items || items.length === 0) return '';
        return `<h2 class="h6 fw-semibold mt-3 mb-1"><i class="bi ${icon} me-2"></i>${title}</h2>
            <ul class="small mb-0">${items.map(i => `<li>${i}</li>`).join('')}</ul>`;
    };

    body.innerHTML = `
        <div class="d-flex align-items-center gap-3 mb-3 flex-wrap">
            <span class="badge ${recClass} fs-6">${esc(researchVerdictLabel(rec))}</span>
            ${confidence !== undefined && confidence !== null ? `<span class="small text-muted">Confidence: <strong>${typeof confidence === 'number' && confidence <= 1 ? Math.round(confidence * 100) + '%' : confidence}</strong></span>` : ''}
        </div>
        <div class="row g-2 mb-3">
            <div class="col-6 col-md-4">
                <div class="border rounded p-2 text-center">
                    <div class="small text-muted">Fair Value</div>
                    <div class="fw-bold">${fmtNum(fairValue)}</div>
                </div>
            </div>
            <div class="col-6 col-md-4">
                <div class="border rounded p-2 text-center">
                    <div class="small text-muted">Current Price</div>
                    <div class="fw-bold">${fmtNum(current)}</div>
                </div>
            </div>
            <div class="col-6 col-md-4">
                <div class="border rounded p-2 text-center">
                    <div class="small text-muted">Avg Cost</div>
                    <div class="fw-bold">${fmtNum(report.avg_cost)}</div>
                </div>
            </div>
        </div>
        ${report.summary ? `<p class="mb-2">${report.summary}</p>` : ''}
        ${report.rationale ? `<h2 class="h6 fw-semibold mt-3 mb-1"><i class="bi bi-chat-left-text me-2"></i>Rationale</h2><p class="small mb-0">${report.rationale}</p>` : ''}
        ${listBlock('Risks', 'bi-exclamation-triangle', report.risks)}
        ${listBlock('Catalysts', 'bi-rocket-takeoff', report.catalysts)}
    `;

    if (generatedEl) {
        generatedEl.textContent = report.generated_at ? 'Generated: ' + Fmt.date(report.generated_at) : '';
    }

    // Pre-fill suggested targets from the report if present
    if (report.buy_below !== undefined && report.buy_below !== null) {
        const el = document.getElementById('researchBuyBelow');
        if (el && !el.value) el.value = report.buy_below;
    }
    if (report.sell_above !== undefined && report.sell_above !== null) {
        const el = document.getElementById('researchSellAbove');
        if (el && !el.value) el.value = report.sell_above;
    }
}

// Open the research modal for a symbol, load cached report + targets
// The web-search switch's state as a word. Pure.
function webSearchStateLabel(on) {
    return on ? 'On' : 'Off';
}
window.webSearchStateLabel = webSearchStateLabel;

// Chat thread list: the open thread is a selected row (the primary subtle
// tint and weight 600, like the current sidebar page), never Bootstrap's
// saturated list-group "active". Pure.
function chatThreadRowClass(selected) {
    return selected ? 'pfm-row-selected' : '';
}
window.chatThreadRowClass = chatThreadRowClass;

window.openResearchModal = async function(symbol, name) {
    _researchSymbol = symbol;
    const symEl = document.getElementById('researchModalSymbol');
    if (symEl) symEl.textContent = name ? `${name} (${symbol})` : symbol;
    const linksEl = document.getElementById('researchModalLinks');
    if (linksEl) linksEl.innerHTML = assetLinks(symbol, name);
    const statusEl = document.getElementById('researchTargetsStatus');
    if (statusEl) statusEl.textContent = '';
    const buyEl = document.getElementById('researchBuyBelow');
    const sellEl = document.getElementById('researchSellAbove');
    if (buyEl) buyEl.value = '';
    if (sellEl) sellEl.value = '';
    const body = document.getElementById('researchReportBody');
    if (body) body.innerHTML = '<p class="text-muted text-center py-4 mb-0"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</p>';

    new bootstrap.Modal(document.getElementById('researchModal')).show();

    // Load cached report and saved price targets in parallel
    try {
        const [report, targets] = await Promise.all([
            window.apiClient.getResearchReport(symbol),
            window.apiClient.getPriceTargets(symbol).catch(() => ({}))
        ]);
        if (targets && targets.buy_below !== undefined && targets.buy_below !== null && buyEl) buyEl.value = targets.buy_below;
        if (targets && targets.sell_above !== undefined && targets.sell_above !== null && sellEl) sellEl.value = targets.sell_above;
        renderResearchReport(report);
    } catch (err) {
        if (body) body.innerHTML = `<p class="text-danger text-center py-4 mb-0">Error: ${esc(err.message)}</p>`;
    }
};

// Wire up Generate button + targets form (called once at init)
function setupResearchModal() {
    const genBtn = document.getElementById('researchGenerateBtn');
    if (genBtn) {
        genBtn.addEventListener('click', async () => {
            if (!_researchSymbol) return;
            const orig = genBtn.innerHTML;
            genBtn.disabled = true;
            genBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Analyzing…';
            const body = document.getElementById('researchReportBody');
            if (body) body.innerHTML = '<p class="text-muted text-center py-4 mb-0"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Running analysis (this can take ~10s)…</p>';
            try {
                const report = await window.apiClient.generateResearchReport(_researchSymbol);
                renderResearchReport(report);
            } catch (err) {
                if (body) body.innerHTML = `<p class="text-danger text-center py-4 mb-0">Error: ${esc(err.message)}</p>`;
            } finally {
                genBtn.disabled = false;
                genBtn.innerHTML = orig;
            }
        });
    }

    const form = document.getElementById('researchTargetsForm');
    if (form) {
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (!_researchSymbol) return;
            const statusEl = document.getElementById('researchTargetsStatus');
            const buyVal = document.getElementById('researchBuyBelow').value;
            const sellVal = document.getElementById('researchSellAbove').value;
            const body = {
                buy_below: buyVal === '' ? null : parseFloat(buyVal),
                sell_above: sellVal === '' ? null : parseFloat(sellVal)
            };
            try {
                await window.apiClient.setPriceTargets(_researchSymbol, body);
                if (statusEl) { statusEl.className = 'small mt-2 text-success'; statusEl.textContent = 'Targets saved.'; }
            } catch (err) {
                if (statusEl) { statusEl.className = 'small mt-2 text-danger'; statusEl.textContent = 'Error: ' + err.message; }
            }
        });
    }
}

// ---------------------------------------------------------------------------
// Export helpers (Transactions page buttons)
// ---------------------------------------------------------------------------

function setupExportButtons() {
    const csvBtn = document.getElementById('exportCsvBtn');
    const pdtBtn = document.getElementById('exportPdtBtn');

    if (csvBtn) csvBtn.addEventListener('click', async () => {
        try {
            await window.apiClient.downloadBlob(window.apiClient.baseURL + '/api/v1/export/csv', 'transactions.csv');
        } catch (err) { notify('Export error: ' + errText(err)); }
    });
    if (pdtBtn) pdtBtn.addEventListener('click', async () => {
        try {
            await window.apiClient.downloadBlob(window.apiClient.baseURL + '/api/v1/export/pdt', 'portfolio_pdt.xlsx');
        } catch (err) { notify('Export error: ' + errText(err)); }
    });
}

// ---------------------------------------------------------------------------
