// pfm_budget.js — the Budget page, cost control and its forecast.
// Classic script sharing one global scope; load order is defined in index.html.

// ─────────────────────────────────────────────────────────────────────────
// Budget page
//
// A budget is a set of planned monthly amounts keyed to categories, brokers
// and debts pfm already tracks. The backend does all the aggregation; this
// file is state, rendering and wiring, plus a handful of pure helpers kept at
// module scope so the DOM-free test runner can reach them.
// ─────────────────────────────────────────────────────────────────────────

// Section order on the page, matching the backend's own.
const BG_SECTION_ORDER = ['income', 'spending', 'debt', 'investment'];

// A line within this much of plan reads as "on track" rather than over/under.
const BG_NEAR_PLAN_PCT = 5;

/**
 * Classify a line's progress against its plan.
 *
 * `favourableWhenUnder` is true for costs (spending, debt) and false for
 * income and contributions, so "over" and "under" alone would be ambiguous —
 * the returned status says whether the line is doing well, not which side of
 * plan it landed on.
 *
 * @returns {{pct: number, status: 'good'|'near'|'bad', barPct: number}}
 *   `pct` is actual as a percentage of plan (0 when nothing was planned),
 *   `barPct` the same value clamped to 100 for a progress bar's width.
 */
function budgetRowStatus(plannedTotal, actualTotal, favourableWhenUnder) {
    const planned = Number(plannedTotal) || 0;
    const actual = Number(actualTotal) || 0;
    const pct = planned ? (actual / planned) * 100 : 0;
    let status;
    if (!planned) {
        // Nothing planned: any activity is unplanned, none is unremarkable.
        status = actual > 0 ? 'bad' : 'near';
    } else if (Math.abs(pct - 100) <= BG_NEAR_PLAN_PCT) {
        status = 'near';
    } else if (favourableWhenUnder) {
        status = pct < 100 ? 'good' : 'bad';
    } else {
        status = pct > 100 ? 'good' : 'bad';
    }
    return { pct, status, barPct: Math.max(0, Math.min(100, pct)) };
}

/**
 * Widths for a budget line's bar: a neutral part up to plan and a separate
 * part for anything past it. Colour is for meaning only, so only the part past
 * plan is coloured: red for a cost (spent more than planned), green for income
 * or contributions (more came in than planned). The bar scales to the larger
 * of plan and actual, so the boundary between the two parts is the plan.
 *
 * @returns {{withinPct: number, overPct: number, overTone: 'bad'|'good'|null,
 *   pct: number, label: string}}
 */
function budgetBarSegments(plannedTotal, actualTotal, favourableWhenUnder) {
    const planned = Math.max(0, Number(plannedTotal) || 0);
    const actual = Math.max(0, Number(actualTotal) || 0);
    const pct = planned ? (actual / planned) * 100 : 0;
    const scale = Math.max(planned, actual);
    if (!scale) return { withinPct: 0, overPct: 0, overTone: null, pct, label: 'nothing planned or spent' };
    const within = Math.min(actual, planned);
    const over = Math.max(0, actual - planned);
    const withinPct = (within / scale) * 100;
    const overPct = (over / scale) * 100;
    const overTone = over > 0 ? (favourableWhenUnder ? 'bad' : 'good') : null;
    let label;
    if (!planned) label = 'not planned';
    else if (over > 0) label = `${Math.round(pct)}% of plan, ${Math.round(pct - 100)}% past it`;
    else label = `${Math.round(pct)}% of plan`;
    return { withinPct, overPct, overTone, pct, label };
}

/**
 * Split each month's actual spend into the part within plan and the part over
 * it, for the Budget's monthly chart (neutral bar, red only above the plan).
 */
function budgetTrendSplit(plannedByMonth, actualByMonth) {
    const planned = plannedByMonth || [];
    const actual = actualByMonth || [];
    const within = actual.map((a, i) => Math.min(Number(a) || 0, Math.max(0, Number(planned[i]) || 0)));
    const over = actual.map((a, i) => Math.max(0, (Number(a) || 0) - Math.max(0, Number(planned[i]) || 0)));
    return { within, over };
}

/**
 * The `count` calendar months ending at `endMonth` ("YYYY-MM"), oldest first.
 * Client mirror of the service's month_range, used for the override grid.
 */
function budgetMonthRange(endMonth, count) {
    if (!count || count < 1) return [];
    let year = parseInt(String(endMonth).slice(0, 4), 10);
    let month = parseInt(String(endMonth).slice(5, 7), 10) - (count - 1);
    while (month <= 0) { month += 12; year -= 1; }
    const months = [];
    for (let i = 0; i < count; i++) {
        months.push(String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0'));
        month += 1;
        if (month > 12) { month = 1; year += 1; }
    }
    return months;
}

/**
 * Expand a line's default monthly amount plus its overrides across months.
 * Mirror of the service's planned_for_months, for the edit grid's preview.
 */
function expandBudgetLineMonths(line, months) {
    // A yearly line stores the YEARLY figure; each month sets a twelfth aside.
    const stored = Number(line && line.monthly_amount) || 0;
    const base = line && line.period === 'yearly' ? stored / 12 : stored;
    const overrides = (line && line.overrides) || {};
    const out = {};
    months.forEach(m => {
        out[m] = Object.prototype.hasOwnProperty.call(overrides, m) ? Number(overrides[m]) : base;
    });
    return out;
}

/**
 * The already-budgeted category a candidate would double-count, or null.
 *
 * Mirrors the server's coverage rule so the Add-line form can say no before a
 * round trip. Reuses _isDescendant, the same tree walk the Spending page's
 * reparent dropdown uses.
 */
function budgetCoverageConflict(tree, existingRefKeys, candidate) {
    const byName = {};
    (tree || []).forEach(node => { byName[node.name] = node; });
    const candidateNode = byName[candidate];
    for (const existing of existingRefKeys || []) {
        if (existing === candidate) return existing;
        const existingNode = byName[existing];
        if (!existingNode || !candidateNode) continue;
        if (_isDescendant(tree, existingNode.id, candidateNode.id)) return existing;
        if (_isDescendant(tree, candidateNode.id, existingNode.id)) return existing;
    }
    return null;
}

/**
 * Months in the period with no imported activity at all.
 *
 * Actuals come from imported bank statements, so a month nobody has imported
 * yet reads as zero spend — i.e. gloriously under budget. Naming those months
 * is the difference between "you underspent" and "we have no data".
 */
function budgetMonthsWithoutActivity(variance) {
    if (!variance || !variance.months) return [];
    return variance.months.filter(month => {
        const total = (variance.sections || []).reduce((sum, section) => {
            const lines = section.lines.reduce((a, l) => a + (l.actual_eur[month] || 0), 0);
            const extra = section.unbudgeted.reduce((a, u) => a + (u.actual_eur[month] || 0), 0);
            return sum + lines + extra;
        }, 0);
        return total === 0;
    });
}

/**
 * The four components behind the net figure, plus what of it you still have.
 *
 * Net is a CASH-FLOW number: income minus every outflow, including debt
 * repayments and contributions. Reading it as "am I better off?" is wrong and
 * the natural mistake to make — income minus spending alone looks healthy while
 * net is negative — so callers should render the arithmetic, not just the
 * result.
 *
 * `kept` is the part of the outflow that is still yours. Contributions count in
 * full. Mortgage principal is money kept too, but a bank statement can't say
 * how much of a payment was principal and how much was interest, so debt is
 * deliberately excluded rather than guessed at.
 */
function budgetNetBreakdown(variance) {
    const totals = { income: 0, spending: 0, debt: 0, investment: 0 };
    ((variance && variance.sections) || []).forEach(section => {
        if (Object.prototype.hasOwnProperty.call(totals, section.key)) {
            totals[section.key] = Number(section.actual_total) || 0;
        }
    });
    return {
        ...totals,
        cashFlow: totals.income - totals.spending - totals.debt - totals.investment,
        kept: totals.investment,
    };
}

window.budgetNetBreakdown = budgetNetBreakdown;
window.budgetMonthsWithoutActivity = budgetMonthsWithoutActivity;
window.budgetRowStatus = budgetRowStatus;
window.budgetBarSegments = budgetBarSegments;
window.budgetTrendSplit = budgetTrendSplit;
window.budgetMonthRange = budgetMonthRange;
window.expandBudgetLineMonths = expandBudgetLineMonths;
window.budgetCoverageConflict = budgetCoverageConflict;

// Page state. Kept on window so the tab handlers and inline onclick handlers
// can reach it, same as the Spending page's own _sp* state.
window._bgBudgets = [];
window._bgSelectedId = null;
window._bgVariance = null;
window._bgLines = [];
window._bgSeedProposals = [];
let _bgTrendChartInstance = null;

// A load failure in the Budget status line: the card error with Try again.
function _bgStatusError(thing, err, retry) {
    const el = document.getElementById('bgStatus');
    if (!el) return;
    el.className = 'mb-2';
    el.innerHTML = cardErrorHtml(thing, err, retry);
}

function _bgStatus(message, kind = 'muted') {
    const el = document.getElementById('bgStatus');
    if (!el) return;
    el.className = 'small mb-2 text-' + kind;
    el.textContent = message || '';
}

function _bgEur(value) {
    return Fmt.amt(Fmt.money(Number(value) || 0, 'EUR', 0));
}

/** Signed euro amount with the colour its favourability implies. */
function _bgVarianceCell(varianceEur, favourable) {
    const amount = Number(varianceEur) || 0;
    const cls = amount === 0 ? 'text-muted' : (favourable ? 'text-success' : 'text-danger');
    const sign = amount > 0 ? '+' : (amount < 0 ? '−' : '');
    return `<span class="${cls} text-nowrap">${sign}${Fmt.amt(Fmt.money(Math.abs(amount), 'EUR', 0))}</span>`;
}

/**
 * A budget KPI tile's variance as words, a figure and a tone. Variance is
 * signed so positive is good (under plan on a cost, more net cash than
 * planned). `kind` 'spending' reads "under plan" / "over plan"; 'net' reads
 * "better than plan" / "worse than plan". The tone goes on the tile
 * (data-tone), never on a span inside it. Pure.
 */
function budgetVarianceTile(varianceEur, kind) {
    const amount = Number(varianceEur) || 0;
    const sign = amount > 0 ? '+' : (amount < 0 ? '−' : '');
    const words = kind === 'net'
        ? (amount > 0 ? 'better than plan' : amount < 0 ? 'worse than plan' : 'as planned')
        : (amount > 0 ? 'under plan' : amount < 0 ? 'over plan' : 'on plan');
    return {
        value: sign + Fmt.money(Math.abs(amount), 'EUR', 0),
        words,
        tone: amount > 0 ? 'pos' : (amount < 0 ? 'neg' : ''),
    };
}
window.budgetVarianceTile = budgetVarianceTile;

/**
 * The Net cash flow tile: the actual figure as the value, then the plan and
 * the difference in words ("Plan +€1,000 · €200 worse than plan"). The value
 * stays neutral: a negative cash flow is not a loss when it went into
 * contributions or principal (see the tile's tooltip). Pure; returns HTML
 * with amounts wrapped for the privacy blur.
 */
function budgetNetTileHtml(net) {
    const n = net || {};
    const signed = v => {
        const x = Number(v) || 0;
        return (x > 0 ? '+' : x < 0 ? '−' : '') + Fmt.money(Math.abs(x), 'EUR', 0);
    };
    const v = budgetVarianceTile(n.variance_eur, 'net');
    const diff = v.tone ? `${Fmt.amt(esc(Fmt.money(Math.abs(Number(n.variance_eur) || 0), 'EUR', 0)))} ${v.words}` : v.words;
    return {
        value: Fmt.amt(esc(signed(n.actual_total))),
        sub: `Plan ${Fmt.amt(esc(signed(n.planned_total)))} · ${diff}`,
    };
}
window.budgetNetTileHtml = budgetNetTileHtml;

/**
 * Progress bar for a budget line: neutral up to plan, coloured only past it.
 * The label goes in the title and aria-label so the meaning is not colour alone.
 */
function _bgProgressBar(plannedTotal, actualTotal, favourableWhenUnder) {
    const seg = budgetBarSegments(plannedTotal, actualTotal, favourableWhenUnder);
    const over = seg.overPct > 0
        ? `<div class="pfm-bgbar-over pfm-bgbar-${seg.overTone}" style="width:${seg.overPct.toFixed(2)}%"></div>`
        : '';
    return `<div class="pfm-bgbar" role="img" aria-label="${esc(seg.label)}" title="${esc(seg.label)}">
        <div class="pfm-bgbar-within" style="width:${seg.withinPct.toFixed(2)}%"></div>${over}
    </div>`;
}

async function loadBudgetPage() {
    _wireBudgetPage();
    try {
        window._bgBudgets = await window.apiClient.getBudgets();
    } catch (err) {
        _bgStatusError('your budgets', err, () => loadBudgetPage());
        // Nothing loaded: no budget to pick or make active.
        window._bgBudgets = [];
        _bgBudgetControlsOff();
        return;
    }
    const empty = document.getElementById('bgEmptyState');
    const main = document.getElementById('bgMain');
    // The Forecast tab needs no budget, so the tabs stay; only the two that are
    // about a budget's lines go away until one exists.
    const hasBudget = window._bgBudgets.length > 0;
    _bgShowBudgetTabs(hasBudget);
    if (main) main.style.display = '';
    if (!hasBudget) {
        if (empty) empty.style.display = '';
        _renderBgBudgetSelect();
        _renderBgScenarios();
        return;
    }
    if (empty) empty.style.display = 'none';

    // Default to the active budget, but keep whatever the user picked if it
    // still exists — reloading the page shouldn't yank them back.
    const known = window._bgBudgets.some(b => b.id === window._bgSelectedId);
    if (!known) {
        const active = window._bgBudgets.find(b => b.is_active);
        window._bgSelectedId = (active || window._bgBudgets[0]).id;
    }
    _renderBgBudgetSelect();
    _renderBgScenarios();
    await _refreshBudgetData();
}
window.loadBudgetPage = loadBudgetPage;

/**
 * Show or hide the tabs that need a budget (Overview, Edit). With none, the
 * Forecast tab takes over if the tab that was showing is gone.
 */
function _bgShowBudgetTabs(hasBudget) {
    const wasHidden = window._bgBudgetTabsHidden === true;
    ['bgTabItemOverview', 'bgTabItemEdit'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('d-none', !hasBudget);
    });
    window._bgBudgetTabsHidden = !hasBudget;
    if (!window.bootstrap) return;
    const pick = id => { const t = document.getElementById(id); if (t) new window.bootstrap.Tab(t).show(); };
    if (!hasBudget) {
        const active = document.querySelector('#bgTabs .nav-link.active');
        if (!active || active.closest('.d-none')) pick('bgTabBtnForecast');
    } else if (wasHidden) {
        pick('bgTabBtnOverview');
    }
}

// The budget picker and "Make active" when the budgets did not load: the
// select says so and is off, the action and the Active chip are hidden.
function _bgBudgetControlsOff() {
    const select = document.getElementById('bgBudgetSelect');
    if (select) {
        select.innerHTML = '<option value="">Not loaded</option>';
        select.disabled = true;
    }
    const btn = document.getElementById('bgActivateBtn');
    if (btn) { btn.classList.add('d-none'); btn.disabled = true; }
    const chip = document.getElementById('bgActiveChip');
    if (chip) chip.classList.add('d-none');
}

function _renderBgBudgetSelect() {
    const select = document.getElementById('bgBudgetSelect');
    if (select) {
        select.disabled = !window._bgBudgets.length;
        select.innerHTML = window._bgBudgets.map(b =>
            `<option value="${b.id}" ${b.id === window._bgSelectedId ? 'selected' : ''}>${esc(b.name)}${b.is_active ? ' (active)' : ''}</option>`
        ).join('');
    }
    const copyFrom = document.getElementById('bgNewCopyFrom');
    if (copyFrom) {
        copyFrom.innerHTML = '<option value="">Empty budget</option>' + window._bgBudgets.map(b =>
            `<option value="${b.id}">Copy of ${esc(b.name)}</option>`
        ).join('');
    }
    const activateBtn = document.getElementById('bgActivateBtn');
    const selected = window._bgBudgets.find(b => b.id === window._bgSelectedId);
    // Active is a status, shown as a chip; a disabled button looked like an
    // action that was off.
    const activeChip = document.getElementById('bgActiveChip');
    if (activateBtn && selected) {
        const on = !!selected.is_active;
        activateBtn.classList.toggle('d-none', on);
        activateBtn.disabled = false;
        if (activeChip) activeChip.classList.toggle('d-none', !on);
    } else {
        // No budget selected (none exist yet): nothing to make active.
        if (activateBtn) { activateBtn.classList.add('d-none'); activateBtn.disabled = true; }
        if (activeChip) activeChip.classList.add('d-none');
    }
}

function _bgSelectedMonths() {
    const select = document.getElementById('bgMonthsSelect');
    const value = parseInt(select && select.value, 10);
    return Number.isFinite(value) && value > 0 ? value : 6;
}

// Skeleton bars of the tiles' final height while their figures load (the
// Overview tiles; never a "—", which reads as "no value").
function _bgKpiSkeleton() {
    [['bgKpiPlanned', 55], ['bgKpiActual', 50], ['bgKpiVariance', 45], ['bgKpiNet', 55]].forEach(([id, w]) => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = `<span class="pfm-skel" style="width:${w}%" aria-hidden="true"></span>`;
    });
    ['bgKpiPlannedSub', 'bgKpiActualSub', 'bgKpiVarianceSub', 'bgKpiNetSub'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.textContent = '';
    });
}

async function _refreshBudgetData() {
    if (!window._bgSelectedId) return;
    // One named loading line; the tiles hold skeletons of their final size.
    _bgStatus('Loading the budget…');
    _bgKpiSkeleton();
    try {
        // The Overview (tiles, variance table, trend) needs only the variance:
        // it renders as soon as that arrives. The Edit tab's lists (lines,
        // categories, brokers, liabilities, loans) follow.
        const varianceP = window.apiClient.getBudgetVariance(window._bgSelectedId, _bgSelectedMonths());
        const restP = Promise.all([
            window.apiClient.getBudgetLines(window._bgSelectedId),
            window.apiClient.getSpendingCategoryTree(),
            window.apiClient.getPortfolios(),
            // Best-effort: a debt line can be linked to the liability it repays,
            // but the page must still render if Net Worth is unavailable.
            window.apiClient.getNetworth().catch(() => ({ items: [] })),
            window.apiClient.getLoans().catch(() => []),
        ]);
        // A failing variance is reported once (below), not also as an
        // unhandled rejection of the lists.
        restP.catch(() => {});
        let variance;
        try {
            variance = await varianceP;
        } catch (err) {
            // No figures: the tiles say so instead of keeping their skeletons.
            ['bgKpiPlanned', 'bgKpiActual', 'bgKpiVariance', 'bgKpiNet'].forEach(id => {
                const el = document.getElementById(id);
                if (!el) return;
                el.textContent = '—';
                // A missing figure has no tone (DESIGN.md, "Missing figure").
                const card = el.closest('.kpi-card');
                if (card) card.dataset.tone = '';
            });
            const area = document.getElementById('bgVarianceArea');
            if (area) area.innerHTML = cardErrorHtml('the budget figures', err, () => _refreshBudgetData());
            throw err;
        }
        window._bgVariance = variance;
        _bgStatus('');
        _renderBgKpis();
        _renderBgVariance();
        _renderBgTrendChart();
        let rest;
        try {
            rest = await restP;
        } catch (err) {
            // The Overview already shows the figures; only the Edit lists failed.
            const body = document.getElementById('bgLinesBody');
            if (body) body.innerHTML = cardErrorRowHtml('the budget lines', err, () => _refreshBudgetData(), 5);
            return;
        }
        const [lines, tree, portfolios, networth, loans] = rest;
        // Rows waiting for Undo stay out (isPendingDelete, pfm_core.js).
        window._bgLines = withoutPendingDeletes('budget-line', lines);
        window._bgCategoryTree = tree;
        window._bgPortfolios = portfolios;
        window._bgLiabilities = ((networth && networth.items) || []).filter(i => i.is_liability);
        window._bgLoans = Array.isArray(loans) ? loans : [];
        _renderBgLines();
        _wireBgLineTypeSelects();
        _wireBgLineLinkSelects();
        _renderBgCategoryDatalist();
        _renderBgPortfolioSelect();
        if (window.initTooltips) window.initTooltips();
    } catch (err) {
        _bgStatus('');
        const area = document.getElementById('bgVarianceArea');
        if (area) area.innerHTML = cardErrorHtml('the budget figures', err, () => _refreshBudgetData());
    }
}

function _bgSection(key) {
    const variance = window._bgVariance;
    if (!variance) return null;
    return variance.sections.find(s => s.key === key) || null;
}

function _renderBgKpis() {
    const variance = window._bgVariance;
    if (!variance) return;
    const spending = _bgSection('spending');
    const monthCount = variance.months.length;
    const suffix = monthCount === 1 ? 'this month' : `${monthCount} months`;

    const set = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
    const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };

    _renderBgNetBreakdown();
    // Variance is measured against what is available (planned plus anything
    // carried over), so the planned tile shows the same figure.
    const plan = spending ? (spending.available_total != null ? spending.available_total : spending.planned_total) : null;
    const carry = spending && spending.available_total != null && Math.abs(spending.available_total - spending.planned_total) >= 0.005;
    set('bgKpiPlanned', spending ? _bgEur(plan) : '—');
    setText('bgKpiPlannedSub', carry ? `${suffix}, incl. yearly funds and carry-over` : suffix);
    set('bgKpiActual', spending ? _bgEur(spending.actual_total) : '—');
    setText('bgKpiActualSub', suffix);
    // Variance: the sign and the words carry the meaning; the tile's tone
    // colours the value (no coloured span inside a KPI tile).
    const varTile = spending ? budgetVarianceTile(spending.variance_eur, 'spending') : null;
    set('bgKpiVariance', varTile ? Fmt.amt(esc(varTile.value)) : '—');
    setText('bgKpiVarianceSub', varTile ? varTile.words : '');
    const varCard = document.getElementById('bgKpiVarianceCard');
    if (varCard) {
        if (varTile && varTile.tone) varCard.dataset.tone = varTile.tone;
        else delete varCard.dataset.tone;
    }
    const netTile = budgetNetTileHtml(variance.net);
    set('bgKpiNet', netTile.value);
    set('bgKpiNetSub', netTile.sub);
}

function _renderBgNetBreakdown() {
    const el = document.getElementById('bgNetBreakdown');
    const variance = window._bgVariance;
    if (!el || !variance) return;
    const b = budgetNetBreakdown(variance);
    const sign = b.cashFlow < 0 ? '−' : '+';
    const cls = b.cashFlow < 0 ? 'text-danger' : 'text-success';
    const keptNote = b.kept > 0
        ? ` <span class="ms-1">${_bgEur(b.kept)} of that is contributions — it left your accounts but is still yours.</span>`
        : '';
    el.innerHTML = `<i class="bi bi-calculator me-1"></i>`
        + `Income ${_bgEur(b.income)} − Spending ${_bgEur(b.spending)} `
        + `− Debt ${_bgEur(b.debt)} − Investments ${_bgEur(b.investment)} `
        + `= <strong class="${cls}">${sign}${Fmt.amt(Fmt.money(Math.abs(b.cashFlow), 'EUR', 0))}</strong> cash flow.`
        + keptNote;
}

// Budget overview sections in two groups: the line tables people read first
// (income, spending) and the short ones (debt, investment). From 1800px the
// groups sit side by side and the monthly chart joins the short side. Pure.
function budgetSectionGroups(keys) {
    const main = ['income', 'spending'];
    const ks = keys || [];
    return { main: ks.filter(k => main.includes(k)), side: ks.filter(k => !main.includes(k)) };
}
window.budgetSectionGroups = budgetSectionGroups;

function _renderBgVariance() {
    const area = document.getElementById('bgVarianceArea');
    const variance = window._bgVariance;
    if (!area || !variance) return;
    // Bring the trend card home before the area is rewritten (its canvas
    // holds the Chart.js instance).
    const trendCard = document.getElementById('bgTrendCard');
    const trendHome = document.getElementById('bgTrendHome');
    if (trendCard && trendHome && area.contains(trendCard)) trendHome.appendChild(trendCard);

    const missing = budgetMonthsWithoutActivity(variance);
    const missingNote = missing.length ? `<div class="alert alert-warning py-2 small mb-3">
        <i class="bi bi-info-circle me-1"></i>No bank activity imported for
        <strong>${esc(missing.join(', '))}</strong>, so ${missing.length === 1 ? 'that month counts' : 'those months count'}
        as zero spend and inflates the variance below. Import on the
        <a href="#" data-page="spending">Spending</a> page, or narrow the period.
    </div>` : '';

    const hasAnything = variance.sections.some(s => s.lines.length || s.unbudgeted.length);
    if (!hasAnything) {
        area.innerHTML = `<div class="card"><div class="card-body text-center py-4">
            <p class="mb-1">This budget has no lines yet.</p>
            <p class="text-muted small mb-0">Open the <strong>Edit</strong> tab and seed it from your last 12 months of actual activity.</p>
        </div></div>`;
        return;
    }

    const warningsNote = (variance.warnings && variance.warnings.length) ? `<div class="alert alert-warning py-2 small mb-3"><ul class="mb-0 ps-3">${variance.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div>` : '';
    const throughNote = variance.data_through ? `<div class="small text-muted mb-2"><i class="bi bi-calendar-check me-1"></i>Bank data through ${esc(Fmt.date(variance.data_through))}.</div>` : '';

    // The table's variance covers the whole period, the pace column only the
    // month in progress; the headers say so, so the two never read as a
    // contradiction (a line can be over for the period yet on track this month).
    const monthCount = (variance.months || []).length;
    const periodText = monthCount === 1 ? 'this month' : `the ${monthCount} months shown`;
    const periodLabel = budgetPeriodLabel(monthCount);
    const sectionHtml = key => {
        const section = variance.sections.find(s => s.key === key);
        if (!section || (!section.lines.length && !section.unbudgeted.length)) return '';
        // Over-plan lines first (owner: overspend is an alarm), the rest in
        // their own order.
        const lines = budgetLinesOverFirst(section.lines, section.favourable_when_under);
        const rows = lines.map(line => {
            const pace = paceMeta(line.pace);
            const month = budgetMonthBlock(line.pace);
            const overPlan = budgetLineOverPlan(line, section.favourable_when_under);
            // "This month: heading for €x · <chip>", one line of its own.
            const monthHtml = month
                ? `<span class="text-muted">${esc(month.label)}:</span> ${esc(month.text)} · <span class="badge ${month.badge}">${esc(month.chip)}</span>`
                : '';
            const fund = fundText(line.fund);
            const carried = line.carried_total;
            const pctText = budgetVariancePctText(line.variance_pct, budgetLinePlan(line));
            // Phone (.pfm-cardtable): the line cell is the left column; plan,
            // actual and variance stack on the right with their own labels,
            // and the % column folds into the variance cell.
            return `
            <tr>
                <td class="pfm-m-c1 pfm-m-span3">
                    <div>${esc(_bgLabel(line.label))}
                        ${overPlan ? ` <span class="badge pfm-chip pfm-tag pfm-chip-bad" title="${escapeForAttr(`Spent more than planned over ${periodText}`)}">Over plan</span>` : ''}
                        ${line.tier ? tierBadgeHtml(line.tier) : ''}
                        ${line.period === 'yearly' ? ` <span class="badge pfm-chip pfm-tag" title="${escapeForAttr((window.METRIC_HELP || {}).budgetYearly || '')}">Yearly</span>` : ''}
                        ${line.rollover && line.period !== 'yearly' ? ` <span class="badge pfm-chip pfm-tag" title="${escapeForAttr((window.METRIC_HELP || {}).budgetRollover || '')}">Carry over</span>` : ''}
                    </div>
                    ${line.notes ? `<div class="text-muted small">${esc(line.notes)}</div>` : ''}
                    ${line.link_label ? `<div class="text-muted small">against ${_bgEur(line.link_amount_eur)} outstanding on ${esc(line.link_label)}${line.link_principal_eur !== undefined && line.link_principal_eur !== null ? ` (this month: ${_bgEur(line.link_principal_eur)} principal, ${_bgEur(line.link_interest_eur)} interest)` : ''}</div>` : ''}
                    ${line.link_broken ? `<div class="text-warning small"><i class="bi bi-exclamation-triangle me-1"></i>Linked item no longer exists</div>` : ''}
                    ${fund ? `<div class="text-muted small"><i class="bi bi-piggy-bank me-1"></i>${esc(fund)}</div>` : ''}
                    ${month ? `<div class="small d-none d-sm-block d-md-none" title="${escapeForAttr(month.title)}">${monthHtml}</div>` : ''}
                    ${_bgProgressBar(budgetLinePlan(line), line.actual_total, section.favourable_when_under)}
                </td>
                <td class="text-end pfm-m-c2" data-m-label="Plan">${_bgEur(line.planned_total)}${budgetPlanDiffers(line) ? `<div class="small text-muted" title="Variance is measured against this">available ${_bgEur(budgetLinePlan(line))}${carried ? ` (carried ${Fmt.money(carried, 'EUR', 0)})` : ''}</div>` : ''}</td>
                <td class="text-end pfm-m-c2" data-m-label="Actual">${_bgEur(line.actual_total)}</td>
                <td class="text-end pfm-m-c2">${_bgVarianceCell(line.variance_eur, line.favourable)}${pctText ? `<span class="pfm-m-only small text-muted ms-1">${esc(pctText)}</span>` : ''}</td>
                <td class="text-end text-muted small pfm-m-hide">${pctText ? esc(pctText) : '—'}</td>
                <td class="text-end small d-none d-md-table-cell">${pace ? `<span class="badge ${pace.badge}" title="${escapeForAttr(pace.text)}">${esc(pace.label)}</span>${pace.heading ? `<div class="text-muted">${esc(pace.heading)}</div>` : ''}${pace.months ? `<div class="text-muted">${esc(pace.months)}</div>` : ''}` : '<span class="text-muted">—</span>'}</td>
                ${month ? `<td class="small d-sm-none bg-month-cell" title="${escapeForAttr(month.title)}">${monthHtml}</td>` : ''}
            </tr>`;
        }).join('');

        const suppressed = section.unbudgeted_suppressed ? `
            <tr><td colspan="6" class="text-muted small pfm-m-full">
                <i class="bi bi-info-circle me-1"></i>Deposits into your brokers aren't listed
                separately here: this budget measures contributions from the bank side, and the
                outflow plus the deposit it funds are the same money.
            </td></tr>` : '';

        // Unbudgeted rows sit in the same table so the section total visibly
        // adds up — the whole point of showing them.
        const unbudgeted = section.unbudgeted.map(item => `
            <tr class="table-warning-subtle">
                <td class="text-muted pfm-m-c1"><i class="bi bi-exclamation-circle me-1"></i>${esc(_bgLabel(item.label))} ${item.tier ? tierBadgeHtml(item.tier) : ''} <span class="badge pfm-chip pfm-tag">Not budgeted</span></td>
                <td class="text-end text-muted pfm-m-hide">—</td>
                <td class="text-end pfm-m-c2" data-m-label="Actual">${_bgEur(item.actual_total)}</td>
                <td class="text-end text-muted pfm-m-hide">—</td>
                <td class="text-end text-muted small pfm-m-hide">—</td>
                <td class="d-none d-md-table-cell"></td>
            </tr>`).join('');

        const sectionPace = paceMeta(section.pace);
        const paceBanner = sectionPace ? `<div class="card-body py-2 border-bottom small">
                <span class="badge ${sectionPace.badge} me-1">${esc(sectionPace.label)}</span>
                <strong>This month:</strong> ${esc(sectionPace.text)} ${ccHelpIcon('budgetPace')}
            </div>` : '';
        const tierRows = section.key === 'spending' ? tierTotalsModel(section.tier_totals) : [];
        const tierBanner = tierRows.length ? `<div class="card-body py-2 border-top small d-flex flex-wrap gap-3">
                ${tierRows.map(t => `<span><span class="pfm-swatch" style="background:var(${CC_TIER_COLOR[t.tier]});" aria-hidden="true"></span> ${esc(t.label)} ${_bgEur(t.actual)}${t.planned ? ` <span class="text-muted">of ${_bgEur(t.planned)}</span>` : ''}</span>`).join('')}
            </div>` : '';
        const sectionPlan = section.available_total != null ? section.available_total : section.planned_total;

        return `<div class="card mb-3">
            <div class="card-header py-2 d-flex align-items-center justify-content-between">
                <span class="fw-semibold small">${esc(section.label)}</span>
                <span class="small">${_bgEur(section.actual_total)} of ${_bgEur(sectionPlan)} planned ${_bgVarianceCell(section.variance_eur, section.favourable)}</span>
            </div>
            ${paceBanner}
            <div class="card-body p-0">
                <div class="table-responsive">
                    <table class="table table-sm mb-0 align-middle pfm-cardtable pfm-m-c2-end bg-line-table" style="--pfm-m-cols: minmax(0, 1fr) auto;">
                        <thead><tr class="bg-period-head">
                            <th colspan="5" class="small text-muted fw-normal">${esc(periodLabel)}</th>
                            <th class="text-end small text-muted fw-normal d-none d-md-table-cell">This month</th>
                        </tr><tr>
                            <th>Line</th>
                            <th class="text-end">Planned</th>
                            <th class="text-end">Actual</th>
                            <th class="text-end" title="Actual against plan over ${esc(periodText)}">Variance</th>
                            <th class="text-end">%</th>
                            <th class="text-end d-none d-md-table-cell" title="Where this month is heading by month end; the variance covers ${esc(periodText)}">Pace</th>
                        </tr></thead>
                        <tbody>${rows}${unbudgeted}${suppressed}</tbody>
                    </table>
                </div>
            </div>
            ${tierBanner}
        </div>`;
    };
    const groups = budgetSectionGroups(BG_SECTION_ORDER);
    area.innerHTML = throughNote + warningsNote + missingNote
        + `<div class="bg-split"><div class="bg-split-main">${groups.main.map(sectionHtml).join('')}</div>`
        + `<div class="bg-split-side" id="bgSplitSide">${groups.side.map(sectionHtml).join('')}</div></div>`;
    // Same order on narrow screens as before: the chart comes last.
    const side = document.getElementById('bgSplitSide');
    if (trendCard && side) side.appendChild(trendCard);
}

const BG_TYPE_LABELS = { income: 'Income', spending: 'Spending', debt: 'Debt', investment: 'Investment' };

function _renderBgLines() {
    const body = document.getElementById('bgLinesBody');
    if (!body) return;
    if (!window._bgLines.length) {
        body.innerHTML = '<tr><td colspan="5" class="text-center text-muted py-3">No lines yet — add one above, or seed from actuals.</td></tr>';
        return;
    }
    body.innerHTML = window._bgLines.map(line => {
        const overrideCount = Object.keys(line.overrides || {}).length;
        // A brokerage-keyed investment line can't be reclassified -- its actual
        // comes from Deposit bookings, which the other types can't read.
        const brokerKeyed = line.line_type === 'investment' && /^\d+$/.test(String(line.ref_key));
        const typeCell = brokerKeyed
            ? `${pfmTag(BG_TYPE_LABELS[line.line_type])}
               <div class="text-muted small">broker</div>`
            : `<select class="form-select form-select-sm bg-line-type" data-line-id="${line.id}" style="width:auto;"
                       title="Only Spending counts toward the spending total">
                ${['spending', 'debt', 'investment', 'income']
                    .filter(t => (line.line_type === 'income') === (t === 'income'))
                    .map(t => `<option value="${t}" ${t === line.line_type ? 'selected' : ''}>${esc(BG_TYPE_LABELS[t])}</option>`)
                    .join('')}
               </select>`;
        return `<tr data-line-id="${line.id}">
            <td>${typeCell}</td>
            <td>
                ${esc(_bgLabel(line.label))}
                ${line.line_type === 'debt' ? _bgLiabilitySelect(line) : ''}
            </td>
            <td class="text-end">
                <span id="bgLineAmount${line.id}" data-value="${escapeForAttr(String(line.monthly_amount))}">${_bgEur(line.monthly_amount)}</span>
                <span class="text-muted small">${esc(budgetAmountSuffix(line.period))}</span>
                ${line.period === 'yearly' ? `<div class="text-muted small">${_bgEur(budgetMonthlyShare(line.monthly_amount, line.period))} set aside a month</div>` : ''}
                ${overrideCount ? `<div class="text-muted small">${overrideCount} month${overrideCount === 1 ? '' : 's'} overridden</div>` : ''}
                ${_bgFundControlsHtml(line)}
            </td>
            <td class="text-muted small">${esc(line.notes || '')}</td>
            <td class="text-end text-nowrap">
                <button class="btn btn-sm btn-link p-0 me-2" onclick="editBudgetLineAmount(${line.id})" title="Edit monthly amount" aria-label="Edit amount of ${esc(_bgLabel(line.label))}"><i class="bi bi-pencil"></i></button>
                <button class="btn btn-sm btn-link p-0 me-2" onclick="openBudgetOverrides(${line.id})" title="Per-month overrides" aria-label="Per-month overrides of ${esc(_bgLabel(line.label))}"><i class="bi bi-calendar3"></i></button>
                <button class="btn btn-sm btn-link p-0 text-danger" onclick="deleteBudgetLine(${line.id}, this)" title="Remove line" aria-label="Remove line ${esc(_bgLabel(line.label))}"><i class="bi bi-trash"></i></button>
            </td>
        </tr>`;
    }).join('');
}

/**
 * Period and carry-over controls for a cost line. Income and investment lines
 * get none: the server refuses a yearly or carry-over line of those types.
 */
function _bgFundControlsHtml(line) {
    if (!budgetFundControlsAllowed(line.line_type)) return '';
    const yearly = line.period === 'yearly';
    return `<div class="d-flex flex-wrap justify-content-end align-items-center gap-2 mt-1">
        <select class="form-select form-select-sm bg-line-period" data-line-id="${line.id}" style="width:auto;" aria-label="Amount period">
            <option value="monthly" ${yearly ? '' : 'selected'}>per month</option>
            <option value="yearly" ${yearly ? 'selected' : ''}>per year</option>
        </select>
        ${yearly ? '<span class="small text-muted">rolling 12 months</span>' : `<label class="small mb-0 text-nowrap"><input type="checkbox" class="form-check-input bg-line-rollover me-1" data-line-id="${line.id}" ${line.rollover ? 'checked' : ''}>carry over</label>`}
    </div>`;
}

/** One delegated listener for the period / carry-over controls in the Edit table. */
function _wireBgFundControls() {
    const body = document.getElementById('bgLinesBody');
    if (!body || body.dataset.fundWired) return;
    body.dataset.fundWired = '1';
    body.addEventListener('change', async e => {
        const period = e.target.closest('.bg-line-period');
        const rollover = e.target.closest('.bg-line-rollover');
        if (!period && !rollover) return;
        const el = period || rollover;
        const payload = period ? { period: period.value } : { rollover: rollover.checked };
        try {
            await window.apiClient.updateBudgetLine(window._bgSelectedId, parseInt(el.dataset.lineId, 10), payload);
            _bgStatus(period
                ? (period.value === 'yearly' ? 'Line is now yearly: its amount is the yearly figure.' : 'Line is now monthly.')
                : (rollover.checked ? 'Leftovers now carry over within the year.' : 'Carry over switched off.'), 'success');
        } catch (err) {
            _bgStatus(err.message, 'danger');
        }
        await _refreshBudgetData();
    });
}

/** Reflect the Add form's type and period choices: label, fund row visibility. */
function _bgSyncNewLineFundRow() {
    const type = (document.getElementById('bgNewLineType') || {}).value || 'spending';
    const period = (document.getElementById('bgNewLinePeriod') || {}).value || 'monthly';
    const row = document.getElementById('bgNewLineFundRow');
    const allowed = budgetFundControlsAllowed(type);
    if (row) row.classList.toggle('d-none', !allowed);
    const wrap = document.getElementById('bgNewLineRolloverWrap');
    if (wrap) wrap.classList.toggle('d-none', period === 'yearly');
    const label = document.getElementById('bgNewLineAmountLabel');
    if (label) label.textContent = allowed && period === 'yearly' ? '€ / year' : '€ / month';
    ccApplyHelpTitle('bgNewLinePeriodHelp', 'budgetYearly');
    ccApplyHelpTitle('bgNewLineRolloverHelp', 'budgetRollover');
}

/**
 * Reclassify a line without deleting it.
 *
 * Reclassifying is the lever that keeps money you merely moved out of the
 * spending total: a mortgage charge is Debt, a transfer to a broker or pension
 * is Investment, and only Spending swells "actual spending". The category is
 * unchanged, so the server's coverage rules are unaffected — only the section
 * the line reports under moves.
 */
async function setBudgetLineType(lineId, lineType) {
    try {
        await window.apiClient.updateBudgetLine(window._bgSelectedId, lineId, { line_type: lineType });
        await _refreshBudgetData();
        _bgStatus('Line reclassified as ' + (BG_TYPE_LABELS[lineType] || lineType) + '.', 'success');
    } catch (err) {
        _bgStatus(err.message, 'danger');
        await _refreshBudgetData();
    }
}
window.setBudgetLineType = setBudgetLineType;

function _wireBgLineTypeSelects() {
    document.querySelectorAll('.bg-line-type').forEach(select => {
        if (select.dataset.wired) return;
        select.dataset.wired = '1';
        select.addEventListener('change', e =>
            setBudgetLineType(parseInt(e.target.dataset.lineId, 10), e.target.value));
    });
}

/**
 * Link picker for a debt line.
 *
 * A debt line measures the payments leaving your bank account; the outstanding
 * balance lives on the Net Worth page as a manual liability or as a loan
 * record. Linking the two puts the payment next to the balance it is chipping
 * away at (a loan also shows this month's principal/interest split). It is
 * display only — the balance never enters any budget total, because a bank
 * statement can't say how much of a payment was principal and how much was
 * interest.
 */
function budgetLinkValue(type, id) {
    return id ? `${type === 'loan' ? 'loan' : 'manual'}:${id}` : '';
}
window.budgetLinkValue = budgetLinkValue;

/** Parse a picker value back into {link_id, link_type}; '' clears the link. */
function parseBudgetLink(value) {
    const m = /^(manual|loan):(\d+)$/.exec(String(value || ''));
    if (!m) return { link_id: 0, link_type: 'manual' };
    return { link_id: parseInt(m[2], 10), link_type: m[1] };
}
window.parseBudgetLink = parseBudgetLink;

/**
 * Options for the picker: manual liabilities, loans, and the current link
 * when it no longer resolves (so the select shows it instead of "none").
 */
function budgetLinkOptions(liabilities, loans, line) {
    const opts = [{ value: '', label: 'Not linked' }];
    (liabilities || []).forEach(l => opts.push({ value: budgetLinkValue('manual', l.id), label: `Repays ${l.name}` }));
    (loans || []).forEach(l => opts.push({ value: budgetLinkValue('loan', l.id), label: `Loan: ${l.name}` }));
    const current = budgetLinkValue(line.link_type, line.link_id);
    if (current && !opts.some(o => o.value === current)) {
        opts.push({ value: current, label: 'Linked item no longer exists' });
    }
    return opts;
}
window.budgetLinkOptions = budgetLinkOptions;

function _bgLiabilitySelect(line) {
    const opts = budgetLinkOptions(window._bgLiabilities, window._bgLoans, line);
    if (opts.length === 1) return '';
    const current = budgetLinkValue(line.link_type, line.link_id);
    return `<select class="form-select form-select-sm mt-1 bg-line-link" data-line-id="${line.id}" style="max-width:16rem;">
        ${opts.map(o => `<option value="${esc(o.value)}" ${o.value === current ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
    </select>${line.link_broken ? '<div class="text-warning small"><i class="bi bi-exclamation-triangle me-1"></i>The linked item no longer exists.</div>' : ''}`;
}

async function setBudgetLineLink(lineId, value) {
    try {
        // link_id 0 clears the link; the API treats an omitted field as "unchanged".
        await window.apiClient.updateBudgetLine(window._bgSelectedId, lineId, parseBudgetLink(value));
        await _refreshBudgetData();
    } catch (err) {
        _bgStatus(err.message, 'danger');
    }
}
window.setBudgetLineLink = setBudgetLineLink;

function _wireBgLineLinkSelects() {
    document.querySelectorAll('.bg-line-link').forEach(select => {
        if (select.dataset.wired) return;
        select.dataset.wired = '1';
        select.addEventListener('change', e =>
            setBudgetLineLink(parseInt(e.target.dataset.lineId, 10), e.target.value));
    });
}

function _renderBgCategoryDatalist() {
    const list = document.getElementById('bgCategoryList');
    if (!list) return;
    const tree = window._bgCategoryTree || [];
    const type = (document.getElementById('bgNewLineType') || {}).value || 'spending';
    const wantedRoot = type === 'income' ? 'Income' : 'Spend';
    // Only offer categories from the root this line type can budget — the
    // server rejects the others anyway, so don't suggest them.
    const options = tree
        .filter(node => !node.is_root && _bgRootOf(tree, node.name) === wantedRoot)
        .map(node => _categoryFullPath(tree, node.name))
        .sort();
    list.innerHTML = options.map(path => `<option value="${escapeForAttr(path)}"></option>`).join('');
}

/** The tree root ("Income"/"Spend") a category sits under, or null. */
function _bgRootOf(tree, name) {
    const byName = {};
    (tree || []).forEach(node => { byName[node.name] = node; });
    let node = byName[name];
    if (!node) return null;
    if (node.is_root) return node.name;
    for (let i = 0; i < 100; i++) {
        if (!node.parent_name) return null;
        const parent = byName[node.parent_name];
        if (!parent) return null;
        if (parent.is_root) return parent.name;
        node = parent;
    }
    return null;
}
window._bgRootOf = _bgRootOf;

function _renderBgPortfolioSelect() {
    const select = document.getElementById('bgNewLinePortfolio');
    if (!select) return;
    const portfolios = (window._bgPortfolios || []).filter(p => p.account_type !== 'bank');
    const tree = window._bgCategoryTree || [];
    const categories = tree
        .filter(node => !node.is_root && _bgRootOf(tree, node.name) === 'Spend')
        .map(node => node.name)
        .sort();
    // Two ways to measure a contribution, so two groups. The broker side reads
    // Deposit bookings; the bank side reads what left the account under a
    // category, which is the only option for a destination pfm doesn't track
    // (a pension plan) and the only one that can be reclassified.
    select.innerHTML = '<option value="">Select a destination…</option>'
        + `<optgroup label="Broker — measured from deposit bookings">`
        + portfolios.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')
        + `</optgroup>`
        + `<optgroup label="Bank category — measured from outflows">`
        + categories.map(name => `<option value="${escapeForAttr(name)}">${esc(_categoryFullPath(tree, name))}</option>`).join('')
        + `</optgroup>`;
}

function _renderBgScenarios() {
    const body = document.getElementById('bgScenariosBody');
    if (!body) return;
    if (!window._bgBudgets.length) {
        body.innerHTML = '<tr><td colspan="7" class="text-center text-muted py-3">No budgets yet.</td></tr>';
        return;
    }
    // Planned totals need each budget's lines; fetch them all, then render.
    Promise.all(window._bgBudgets.map(b =>
        // null: this budget's lines did not load (its totals show a dash,
        // never zeros that look like an empty budget).
        window.apiClient.getBudgetLines(b.id).catch(() => null)
    )).then(allLines => {
        body.innerHTML = window._bgBudgets.map((budget, index) => {
            const totals = { income: 0, spending: 0, debt: 0, investment: 0 };
            const failed = allLines[index] === null;
            (allLines[index] || []).forEach(line => {
                totals[line.line_type] = (totals[line.line_type] || 0) + budgetMonthlyShare(line.monthly_amount, line.period);
            });
            const net = totals.income - totals.spending - totals.debt - totals.investment;
            return `<tr${budget.id === window._bgSelectedId ? ' class="table-active"' : ''}>
                <td>
                    <a href="#" onclick="selectBudget(${budget.id}); return false;">${esc(budget.name)}</a>
                    ${budget.is_active ? ` <span class="${pfmTagClass('')} ms-1">Active</span>` : ''}
                    ${budget.description ? `<div class="text-muted small">${esc(budget.description)}</div>` : ''}
                </td>
                ${failed ? `<td colspan="5" class="text-end">${cardErrorHtml('its lines', 'the server returned an error', () => _renderBgScenarios(), { tag: 'span' })}</td>` : `
                <td class="text-end">${_bgEur(totals.income)}</td>
                <td class="text-end">${_bgEur(totals.spending)}</td>
                <td class="text-end">${_bgEur(totals.debt)}</td>
                <td class="text-end">${_bgEur(totals.investment)}</td>
                <td class="text-end ${net < 0 ? 'text-danger' : ''}">${_bgEur(net)}</td>`}
                <td class="text-end text-nowrap">
                    ${budget.is_active ? '' : `<button class="btn btn-sm btn-link p-0 me-2" onclick="activateBudget(${budget.id})" title="Make active" aria-label="Make ${esc(budget.name)} active"><i class="bi bi-star"></i></button>`}
                    <button class="btn btn-sm btn-link p-0 text-danger" onclick="deleteBudget(${budget.id})" title="Delete budget" aria-label="Delete budget ${esc(budget.name)}"><i class="bi bi-trash"></i></button>
                </td>
            </tr>`;
        }).join('');
    });
}

function _renderBgTrendChart() {
    const canvas = document.getElementById('bgTrendChartCanvas');
    const errorEl = document.getElementById('bgTrendChartError');
    const variance = window._bgVariance;
    if (!canvas || !variance) return;
    if (_bgTrendChartInstance) {
        _bgTrendChartInstance.destroy();
        _bgTrendChartInstance = null;
    }
    // A chart built inside a hidden pane (another Budget tab, or the page not
    // shown yet) measures a 0-wide canvas: the bars get squeezed at the left
    // edge and then animate/stick there once the pane is revealed. Wait until
    // the container has a width, then draw once.
    if (!canvas.parentElement || canvas.parentElement.clientWidth === 0) {
        if (!window._bgTrendWaiter && window.ResizeObserver) {
            window._bgTrendWaiter = new ResizeObserver(() => {
                const el = document.getElementById('bgTrendChartCanvas');
                if (el && el.parentElement && el.parentElement.clientWidth > 0) {
                    window._bgTrendWaiter.disconnect();
                    window._bgTrendWaiter = null;
                    _renderBgTrendChart();
                }
            });
            window._bgTrendWaiter.observe(canvas.parentElement);
        }
        return;
    }
    try {
        const months = variance.months;
        // Costs only — spending plus debt. Investment contributions are
        // deliberately excluded: broker deposits are an order of magnitude
        // larger and lumpier than day-to-day spending (and include moves
        // between your own accounts), so folding them in here buries the
        // comparison the chart exists to make. They have their own section in
        // the table above, and this matches the KPI tiles, which are also
        // spending-only.
        const outflow = ['spending', 'debt'];
        const plannedByMonth = months.map(month => outflow.reduce((sum, key) => {
            const section = variance.sections.find(s => s.key === key);
            return sum + (section ? section.lines.reduce((s, l) => s + (l.planned_eur[month] || 0), 0) : 0);
        }, 0));
        const actualByMonth = months.map(month => outflow.reduce((sum, key) => {
            const section = variance.sections.find(s => s.key === key);
            if (!section) return sum;
            const lineSum = section.lines.reduce((s, l) => s + (l.actual_eur[month] || 0), 0);
            const extraSum = section.unbudgeted.reduce((s, u) => s + (u.actual_eur[month] || 0), 0);
            return sum + lineSum + extraSum;
        }, 0));

        canvas.style.display = '';
        if (errorEl) errorEl.style.display = 'none';
        // Actual spend is a neutral bar; only the part above the planned line
        // is red, so a month under plan shows no red at all. The bars stack;
        // the planned line sits in its own stack so it is not added on top.
        const split = budgetTrendSplit(plannedByMonth, actualByMonth);
        _bgTrendChartInstance = new Chart(canvas, {
            data: {
                labels: months.map(m => monthKeyLabel(m)),
                datasets: [
                    { type: 'bar', label: 'Spent within plan', data: split.within, backgroundColor: cssVar('--viz-neutral'), stack: 'spend', order: 2 },
                    { type: 'bar', label: 'Over plan', data: split.over, backgroundColor: cssVar('--viz-bad'), stack: 'spend', order: 2 },
                    { type: 'line', label: 'Planned spend', data: plannedByMonth, borderColor: cssVar('--viz-1'), backgroundColor: cssVar('--viz-1'), borderWidth: 2, borderDash: [5, 4], pointRadius: 3, fill: false, tension: 0.1, stack: 'plan', order: 1 },
                ],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                    legend: { display: true, position: 'top' },
                    tooltip: {
                        callbacks: {
                            ...chartEurTooltip,
                            footer: items => {
                                const i = items.length ? items[0].dataIndex : -1;
                                return i < 0 ? '' : `Actual spend: ${Fmt.money(actualByMonth[i], 'EUR', 0)}`;
                            },
                        },
                    },
                },
                scales: {
                    x: { stacked: true },
                    y: { stacked: true, beginAtZero: true, ticks: { callback: v => Fmt.money(v, 'EUR', 0) } },
                },
            },
        });
    } catch (err) {
        if (_bgTrendChartInstance) { _bgTrendChartInstance.destroy(); _bgTrendChartInstance = null; }
        canvas.style.display = 'none';
        if (errorEl) {
            errorEl.style.display = '';
            errorEl.textContent = 'Chart unavailable: ' + err.message;
        }
    }
}

// ── Actions ────────────────────────────────────────────────────────────────

async function selectBudget(id) {
    window._bgSelectedId = id;
    _renderBgBudgetSelect();
    _renderBgScenarios();
    await _refreshBudgetData();
    const overviewTab = document.getElementById('bgTabBtnOverview');
    if (overviewTab && window.bootstrap) new window.bootstrap.Tab(overviewTab).show();
}
window.selectBudget = selectBudget;

async function activateBudget(id) {
    try {
        await window.apiClient.activateBudget(id);
        await loadBudgetPage();
        _bgStatus('Active budget updated.', 'success');
    } catch (err) {
        _bgStatus(err.message, 'danger');
    }
}
window.activateBudget = activateBudget;

async function deleteBudget(id) {
    const budget = window._bgBudgets.find(b => b.id === id);
    if (!(await confirmDialog({ title: 'Delete budget', message: `Delete budget "${budget ? budget.name : id}" and all of its lines? This cannot be undone.`, danger: true }))) return;
    try {
        await window.apiClient.deleteBudget(id);
        if (window._bgSelectedId === id) window._bgSelectedId = null;
        await loadBudgetPage();
        _bgStatus('Budget deleted.', 'success');
    } catch (err) {
        _bgStatus(err.message, 'danger');
    }
}
window.deleteBudget = deleteBudget;

// Undo toast instead of a confirmation (deferredDeleteRow, pfm_core.js).
function deleteBudgetLine(lineId, btn) {
    const line = window._bgLines.find(l => l.id === lineId);
    const budgetId = window._bgSelectedId;
    deferredDeleteRow(btn, {
        label: line ? `budget line "${_bgLabel(line.label)}"` : 'budget line',
        kind: 'budget-line',
        key: lineId,
        commit: () => window.apiClient.deleteBudgetLine(budgetId, lineId),
        onCommitted: () => _refreshBudgetData(),
    });
}
window.deleteBudgetLine = deleteBudgetLine;

/**
 * Swap a line's amount cell for an input, commit on Enter or blur.
 * Same latch/Escape/focusout shape as editSpendingCategory.
 */
function editBudgetLineAmount(lineId) {
    const cell = document.getElementById('bgLineAmount' + lineId);
    if (!cell) return;
    const original = cell.dataset.value;
    const wrapper = document.createElement('span');
    wrapper.innerHTML = `<input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="money" data-min="0" class="form-control form-control-sm d-inline-block" style="width:8rem;" value="${escapeForAttr(original)}">`;
    cell.replaceWith(wrapper);
    const input = wrapper.querySelector('input');
    input.focus();
    input.select();

    let done = false;
    const finish = async (commit) => {
        if (done) return;
        done = true;
        const value = parseFloat(input.value);
        if (!commit || !Number.isFinite(value) || String(value) === original) {
            await _refreshBudgetData();
            return;
        }
        const budgetId = window._bgSelectedId;
        const line = (window._bgLines || []).find(l => l.id === lineId);
        const before = parseFloat(original);
        try {
            await window.apiClient.updateBudgetLine(budgetId, lineId, { monthly_amount: value });
            // Saved on blur: Undo writes the previous amount back.
            if (Number.isFinite(before)) {
                const name = line ? `"${_bgLabel(line.label)}"` : 'budget line';
                pfmUndoChangeToast({
                    message: `${name}: ${Fmt.money(before, 'EUR', 2)} → ${Fmt.money(value, 'EUR', 2)} a month`,
                    what: `${Fmt.money(before, 'EUR', 2)} for ${name}`,
                    restore: () => window.apiClient.updateBudgetLine(budgetId, lineId, { monthly_amount: before }),
                    after: () => _refreshBudgetData(),
                });
            }
        } catch (err) {
            _bgStatus('Could not save the amount: ' + errText(err) + '.', 'danger');
        }
        await _refreshBudgetData();
    };
    input.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('focusout', () => finish(true));
}
window.editBudgetLineAmount = editBudgetLineAmount;

/**
 * Per-month override editor: one input per month of the selected period,
 * prefilled with the effective amount. Clearing a cell drops the override.
 */
function openBudgetOverrides(lineId) {
    const line = window._bgLines.find(l => l.id === lineId);
    const row = document.querySelector(`#bgLinesBody tr[data-line-id="${lineId}"]`);
    if (!line || !row) return;
    const existing = document.getElementById('bgOverrideRow');
    if (existing) existing.remove();
    if (existing && existing.dataset.lineId === String(lineId)) return;

    const months = budgetMonthRange(
        (window._bgVariance && window._bgVariance.months.slice(-1)[0]) || new Date().toISOString().slice(0, 7),
        Math.max(_bgSelectedMonths(), 6)
    );
    const effective = expandBudgetLineMonths(line, months);
    const cells = months.map(month => `
        <div class="col-6 col-md-2">
            <label class="form-label small mb-1">${esc(Fmt.month(month))}</label>
            <input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="money" data-min="0" class="form-control form-control-sm bg-override-input"
                   data-month="${escapeForAttr(month)}" value="${escapeForAttr(String(effective[month]))}">
        </div>`).join('');

    const tr = document.createElement('tr');
    tr.id = 'bgOverrideRow';
    tr.dataset.lineId = String(lineId);
    tr.innerHTML = `<td colspan="5" class="bg-body-tertiary">
        <div class="small text-muted mb-2">Per-month amounts for <strong>${esc(_bgLabel(line.label))}</strong>. A month left at the default (${_bgEur(line.monthly_amount)}) stores no override.</div>
        <div class="row g-2">${cells}</div>
        <div class="mt-2 d-flex gap-2">
            <button class="btn btn-sm btn-primary" onclick="saveBudgetOverrides(${lineId})">Save months</button>
            <button class="btn btn-sm btn-outline-secondary" onclick="document.getElementById('bgOverrideRow').remove()">Cancel</button>
        </div>
    </td>`;
    row.after(tr);
}
window.openBudgetOverrides = openBudgetOverrides;

async function saveBudgetOverrides(lineId) {
    const line = window._bgLines.find(l => l.id === lineId);
    const row = document.getElementById('bgOverrideRow');
    if (!line || !row) return;
    const base = Number(line.monthly_amount) || 0;
    // Start from the stored overrides so months outside the visible window
    // aren't silently dropped by editing a shorter period.
    const overrides = { ...(line.overrides || {}) };
    row.querySelectorAll('.bg-override-input').forEach(input => {
        const month = input.dataset.month;
        const value = parseFloat(input.value);
        if (!Number.isFinite(value) || value === base) delete overrides[month];
        else overrides[month] = value;
    });
    try {
        await window.apiClient.updateBudgetLine(window._bgSelectedId, lineId, { overrides });
        await _refreshBudgetData();
        _bgStatus('Monthly overrides saved.', 'success');
    } catch (err) {
        _bgStatus(err.message, 'danger');
    }
}
window.saveBudgetOverrides = saveBudgetOverrides;

function _bgAddLineStatus(message, kind = 'muted') {
    const el = document.getElementById('bgAddLineStatus');
    if (el) {
        el.className = 'small mt-2 text-' + kind;
        el.textContent = message || '';
    }
}

async function _bgAddLine() {
    const type = document.getElementById('bgNewLineType').value;
    const amountEl = document.getElementById('bgNewLineAmount');
    const notesEl = document.getElementById('bgNewLineNotes');
    const refKey = type === 'investment'
        ? document.getElementById('bgNewLinePortfolio').value
        : _resolveCategoryInput(document.getElementById('bgNewLineRef').value.trim());

    const refEl = document.getElementById(type === 'investment' ? 'bgNewLinePortfolio' : 'bgNewLineRef');
    _bgAddLineStatus('');
    pfmSetFieldError(refEl, refKey ? '' : (type === 'investment' ? 'Pick a broker.' : 'Pick a category.'));
    if (!refKey) { refEl.focus(); return; }
    const amountIssue = pfmNumberIssue(pfmNumText(amountEl), { required: true, kind: 'money', min: 0 });
    pfmSetFieldError(amountEl, amountIssue);
    if (amountIssue) { amountEl.focus(); return; }
    const amount = parseFloat(amountEl.value);
    // Same coverage rule the server enforces, checked here so the answer is
    // immediate and names the conflicting line.
    if (type !== 'investment') {
        const existing = window._bgLines
            .filter(l => l.line_type !== 'investment')
            .map(l => l.ref_key);
        const conflict = budgetCoverageConflict(window._bgCategoryTree || [], existing, refKey);
        if (conflict) {
            pfmSetFieldError(refEl, `"${refKey}" overlaps the budgeted category "${conflict}". Budget one or the other.`);
            refEl.focus();
            return;
        }
    }
    const payload = {
        line_type: type,
        ref_key: refKey,
        // For a yearly line this is the YEARLY figure.
        monthly_amount: amount,
        notes: notesEl.value.trim() || null,
    };
    // period / rollover are only valid on spending and debt lines (400 otherwise)
    if (budgetFundControlsAllowed(type)) {
        const period = (document.getElementById('bgNewLinePeriod') || {}).value || 'monthly';
        if (period === 'yearly') payload.period = 'yearly';
        else if ((document.getElementById('bgNewLineRollover') || {}).checked) payload.rollover = true;
    }
    try {
        await window.apiClient.createBudgetLine(window._bgSelectedId, payload);
        amountEl.value = '';
        notesEl.value = '';
        document.getElementById('bgNewLineRef').value = '';
        pfmMarkClean(document.getElementById('bgAddLineForm'));
        _bgAddLineStatus('');
        await _refreshBudgetData();
        notify(`Added the budget line ${refKey}.`, 'success');
        // Focus stays in the form for the next line.
        refEl.focus();
    } catch (err) {
        _bgAddLineStatus(`Couldn't add the line: ${errText(err)}.`, 'danger');
    }
}

async function _bgLoadSeedProposals() {
    const panel = document.getElementById('bgSeedPanel');
    const rows = document.getElementById('bgSeedRows');
    if (!panel || !rows) return;
    panel.style.display = '';
    rows.innerHTML = '<div class="text-muted small">Reading your last 12 months…</div>';
    try {
        window._bgSeedProposals = await window.apiClient.getBudgetSeedProposals(window._bgSelectedId, 12);
    } catch (err) {
        rows.innerHTML = cardErrorHtml('suggestions', err, () => _bgLoadSeedProposals());
        return;
    }
    if (!window._bgSeedProposals.length) {
        rows.innerHTML = '<div class="text-muted small">Nothing to suggest yet — import some bank statements on the Spending page first.</div>';
        return;
    }
    // Anything already budgeted is shown unchecked: applying it would just
    // overwrite a figure the user set deliberately.
    const budgeted = new Set(window._bgLines.map(l => l.line_type + '|' + l.ref_key));
    rows.innerHTML = `<div class="alert alert-info py-2 small mb-2">
        <i class="bi bi-lightbulb me-1"></i><strong>Set the type for anything that isn't day-to-day spending.</strong>
        A mortgage or loan repayment is <strong>Debt</strong>; money moved to a broker or a pension is
        <strong>Investment</strong>. Only <strong>Spending</strong> counts toward your spending total, so
        classifying these here is what stops money you kept from inflating it.
    </div>
    <div class="alert alert-secondary py-2 small mb-2">
        <i class="bi bi-calendar3 me-1"></i>Costs that land in a few months of the year are suggested as <strong>yearly</strong>
        (the amount is then a yearly figure); uneven costs as monthly with <strong>carry-over</strong>. You can switch each one.
        ${ccHelpIcon('budgetYearly')}
    </div>
    <div class="table-responsive"><table class="table table-sm mb-0 align-middle bg-seed-table">
        <thead><tr><th style="width:2rem;"></th><th>Line</th><th>Treat as</th><th>Period</th><th class="text-end">Amount</th><th class="text-muted small">Based on</th></tr></thead>
        <tbody>${window._bgSeedProposals.map((p, i) => {
            const already = budgeted.has(p.line_type + '|' + p.ref_key);
            const m = seedProposalModel(p);
            const brokerKeyed = p.line_type === 'investment' && /^\d+$/.test(String(p.ref_key));
            const typeCell = brokerKeyed
                ? pfmTag(BG_TYPE_LABELS[p.line_type])
                : `<select class="form-select form-select-sm bg-seed-type" data-index="${i}" style="width:auto;">
                    ${['spending', 'debt', 'investment', 'income']
                        .filter(t => (p.line_type === 'income') === (t === 'income'))
                        .map(t => `<option value="${t}" ${t === p.line_type ? 'selected' : ''}>${esc(BG_TYPE_LABELS[t])}</option>`)
                        .join('')}
                   </select>`;
            // only a cost line with a suggestion can be yearly or carry over
            const periodCell = m.hasSuggestion
                ? `<select class="form-select form-select-sm bg-seed-period" data-index="${i}" style="width:auto;" aria-label="Period">
                        <option value="monthly" ${m.period === 'monthly' ? 'selected' : ''}>Monthly</option>
                        <option value="yearly" ${m.period === 'yearly' ? 'selected' : ''}>Yearly</option>
                   </select>
                   <div class="form-check small mt-1 bg-seed-roll-wrap" data-index="${i}">
                        <input type="checkbox" class="form-check-input bg-seed-roll" id="bgSeedRoll${i}" data-index="${i}" ${m.rollover ? 'checked' : ''}>
                        <label class="form-check-label" for="bgSeedRoll${i}">Carry over</label>
                   </div>`
                : '<span class="text-muted small">Monthly</span>';
            const reasonCell = m.hasSuggestion
                ? `<div>${esc(m.reason)}</div><div><span class="${pfmTagClass(m.period === 'yearly' ? 'warn' : '')}">Suggested: ${esc(m.period)}${m.rollover ? ' + carry-over' : ''}</span> <span class="text-nowrap">${esc(m.suggestedAmountText)}</span></div>`
                : `${p.months_seen} month${p.months_seen === 1 ? '' : 's'} of activity`;
            const changeCell = m.changeLabel
                ? `<div class="mt-1"><button type="button" class="btn btn-sm btn-outline-primary py-0 bg-seed-change" data-index="${i}">${esc(m.changeLabel)}${m.change === 'to_yearly' ? ' (' + esc(ccMoney(m.yearlyAmount)) + ' / year)' : ''}</button></div>`
                : '';
            const startAmount = m.period === 'yearly' ? m.yearlyAmount : p.monthly_amount;
            return `<tr>
                <td class="bg-seed-pick"><input type="checkbox" class="form-check-input bg-seed-check" data-index="${i}" ${already ? '' : 'checked'}></td>
                <td class="text-break bg-seed-label">${esc(_bgLabel(p.label))}${already ? ` ${pfmTag('Already budgeted')}` : ''}</td>
                <td data-label="Treat as">${typeCell}</td>
                <td data-label="Period">${periodCell}</td>
                <td class="text-end" data-label="Amount"><input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="money" data-min="0" class="form-control form-control-sm text-end bg-seed-amount" data-index="${i}" value="${escapeForAttr(String(startAmount))}" style="width:7rem;"></td>
                <td class="text-muted small bg-seed-reason">${reasonCell}${changeCell}</td>
            </tr>`;
        }).join('')}</tbody>
    </table></div>`;
    if (window.initTooltips) window.initTooltips();
    window._bgSeedProposals.forEach((_, i) => _bgSeedSyncRow(i));
}

// Show the carry-over box only for a monthly line.
function _bgSeedSyncRow(index) {
    const period = document.querySelector(`.bg-seed-period[data-index="${index}"]`);
    const wrap = document.querySelector(`.bg-seed-roll-wrap[data-index="${index}"]`);
    if (period && wrap) wrap.classList.toggle('d-none', period.value !== 'monthly');
}

// Switching monthly/yearly moves the amount to the other period's figure.
function _bgSeedPeriodChanged(select) {
    const index = parseInt(select.dataset.index, 10);
    const m = seedProposalModel(window._bgSeedProposals[index]);
    const amountEl = document.querySelector(`.bg-seed-amount[data-index="${index}"]`);
    if (amountEl) amountEl.value = String(select.value === 'yearly' ? m.yearlyAmount : m.monthlyAmount);
    _bgSeedSyncRow(index);
}

// "Convert to yearly" / "Add carry-over" on a line that already exists.
async function _bgSeedChange(button) {
    const proposal = window._bgSeedProposals[parseInt(button.dataset.index, 10)];
    const m = seedProposalModel(proposal);
    const payload = seedChangePayload(m);
    const statusEl = document.getElementById('bgSeedStatus');
    if (!payload || !m.existingLineId) return;
    button.disabled = true;
    try {
        await window.apiClient.updateBudgetLine(window._bgSelectedId, m.existingLineId, payload);
        if (statusEl) statusEl.textContent = `${proposal.label}: ${m.changeLabel.toLowerCase()} done.`;
        await _refreshBudgetData();
        await _bgLoadSeedProposals();
    } catch (err) {
        button.disabled = false;
        if (statusEl) statusEl.textContent = err.message;
    }
}

async function _bgApplySeed() {
    const statusEl = document.getElementById('bgSeedStatus');
    const checks = Array.from(document.querySelectorAll('.bg-seed-check')).filter(c => c.checked);
    if (!checks.length) {
        if (statusEl) statusEl.textContent = 'Nothing selected.';
        return;
    }
    const lines = checks.map(check => {
        const index = parseInt(check.dataset.index, 10);
        const proposal = window._bgSeedProposals[index];
        const amountEl = document.querySelector(`.bg-seed-amount[data-index="${index}"]`);
        const typeEl = document.querySelector(`.bg-seed-type[data-index="${index}"]`);
        const periodEl = document.querySelector(`.bg-seed-period[data-index="${index}"]`);
        const rollEl = document.querySelector(`.bg-seed-roll[data-index="${index}"]`);
        const amount = parseFloat(amountEl && amountEl.value);
        return seedLinePayload(proposal, {
            lineType: (typeEl && typeEl.value) || proposal.line_type,
            amount: Number.isFinite(amount) ? amount : proposal.monthly_amount,
            period: (periodEl && periodEl.value) || 'monthly',
            rollover: !!(rollEl && rollEl.checked),
        });
    });
    if (statusEl) statusEl.textContent = 'Saving…';
    try {
        const result = await window.apiClient.bulkUpsertBudgetLines(window._bgSelectedId, lines);
        if (statusEl) statusEl.textContent = `Added ${result.created}, updated ${result.updated}.`;
        await _refreshBudgetData();
    } catch (err) {
        if (statusEl) statusEl.textContent = err.message;
    }
}

async function _bgCreateBudget() {
    const nameEl = document.getElementById('bgNewName');
    const descEl = document.getElementById('bgNewDescription');
    const copyEl = document.getElementById('bgNewCopyFrom');
    const statusEl = document.getElementById('bgCreateStatus');
    const name = (nameEl.value || '').trim();
    pfmSetFieldError(nameEl, name ? '' : 'Give the budget a name.');
    if (!name) { nameEl.focus(); return; }
    const payload = { name, description: descEl.value.trim() || null };
    if (copyEl.value) payload.copy_from_budget_id = parseInt(copyEl.value, 10);
    // The first budget becomes active automatically — otherwise the Dashboard
    // card and Action Items check would stay silent until the user noticed the
    // "Make active" button.
    if (!window._bgBudgets.length) payload.is_active = true;
    try {
        const created = await window.apiClient.createBudget(payload);
        nameEl.value = '';
        descEl.value = '';
        copyEl.value = '';
        pfmMarkClean(document.getElementById('bgCreateForm'));
        if (statusEl) { statusEl.className = 'small mt-2'; statusEl.textContent = ''; }
        window._bgSelectedId = created.id;
        await loadBudgetPage();
        notify(`Created the budget "${created.name}".`, 'success');
        const sel = document.getElementById('bgBudgetSelect');
        if (sel && _pfmVisible(sel)) sel.focus();
    } catch (err) {
        if (statusEl) { statusEl.className = 'small mt-2 text-danger'; statusEl.textContent = `Couldn't create the budget: ${errText(err)}.`; }
    }
}

function _wireBudgetPage() {
    const wire = (id, event, handler) => {
        const el = document.getElementById(id);
        if (el && !el.dataset.wired) {
            el.dataset.wired = '1';
            el.addEventListener(event, handler);
        }
    };
    wire('bgBudgetSelect', 'change', async e => {
        window._bgSelectedId = parseInt(e.target.value, 10);
        _renderBgBudgetSelect();
        _renderBgScenarios();
        await _refreshBudgetData();
    });
    wire('bgMonthsSelect', 'change', () => _refreshBudgetData());
    wire('bgActivateBtn', 'click', () => activateBudget(window._bgSelectedId));
    // Real forms, so Enter in any field adds the line / creates the budget.
    wire('bgAddLineForm', 'submit', e => { e.preventDefault(); _bgAddLine(); });
    wire('bgSeedBtn', 'click', _bgLoadSeedProposals);
    wire('bgSeedApply', 'click', _bgApplySeed);
    wire('bgSeedRows', 'change', e => {
        if (e.target.classList.contains('bg-seed-period')) _bgSeedPeriodChanged(e.target);
    });
    wire('bgSeedRows', 'click', e => {
        const btn = e.target.closest('.bg-seed-change');
        if (btn) _bgSeedChange(btn);
    });
    wire('bgSeedClose', 'click', () => {
        const panel = document.getElementById('bgSeedPanel');
        if (panel) panel.style.display = 'none';
    });
    wire('bgCreateForm', 'submit', e => { e.preventDefault(); _bgCreateBudget(); });
    wire('bgCreateFirstBtn', 'click', () => {
        const tab = document.getElementById('bgTabBtnScenarios');
        const main = document.getElementById('bgMain');
        // The tabs live inside the hidden main block when no budget exists, so
        // reveal it before switching — otherwise the click lands on nothing.
        if (main) main.style.display = '';
        if (tab && window.bootstrap) new window.bootstrap.Tab(tab).show();
        const nameEl = document.getElementById('bgNewName');
        if (nameEl) nameEl.focus();
    });
    wire('bgNewLinePeriod', 'change', _bgSyncNewLineFundRow);
    _wireBgFundControls();
    _wireBgForecast();
    _wireBgMonthClose();
    _bgSyncNewLineFundRow();
    wire('bgNewLineType', 'change', e => {
        _bgSyncNewLineFundRow();
        const isInvestment = e.target.value === 'investment';
        const refEl = document.getElementById('bgNewLineRef');
        const portfolioEl = document.getElementById('bgNewLinePortfolio');
        const labelEl = document.getElementById('bgNewLineRefLabel');
        if (refEl) refEl.style.display = isInvestment ? 'none' : '';
        if (portfolioEl) portfolioEl.style.display = isInvestment ? '' : 'none';
        if (labelEl) labelEl.textContent = isInvestment ? 'Destination' : 'Category';
        _renderBgCategoryDatalist();
    });
}

// ─────────────────────────────────────────────────────────────────────────
// Cost control: comparison, unusual charges, tiers, one-offs, budget pace /
// yearly funds, and the cash-flow forecast tab. Pure helpers come first
// (window-exported, tested in tests/cost_control.test.mjs); the DOM code
// follows. Rules the backend sets and this code must not undo:
//   - a null figure is "not available", never 0 and never a green number;
//   - a comparison or a pace exists only for months with imported statements.
// ─────────────────────────────────────────────────────────────────────────

const CC_NA = 'not available';

/** EUR amount, or the words "not available" for a null/undefined/NaN figure. */
function ccMoney(value, decimals = 0) {
    if (value === null || value === undefined || value === '' || Number.isNaN(Number(value))) return CC_NA;
    return Fmt.money(Number(value), 'EUR', decimals);
}

/** Signed EUR amount ("+€12" / "−€12"), or "not available". */
function ccSignedMoney(value, decimals = 0) {
    if (value === null || value === undefined || value === '' || Number.isNaN(Number(value))) return CC_NA;
    const n = Number(value);
    if (Math.abs(n) < 0.005) return Fmt.money(0, 'EUR', decimals);
    return (n > 0 ? '+' : '−') + Fmt.money(Math.abs(n), 'EUR', decimals);
}

function ccHelpIcon(key) {
    const text = (window.METRIC_HELP || {})[key] || '';
    return `<i class="bi bi-info-circle text-muted" data-bs-toggle="tooltip" title="${escapeForAttr(text)}"></i>`;
}

/** Point a static info icon at its METRIC_HELP sentence. */
function ccApplyHelpTitle(id, key) {
    const el = document.getElementById(id);
    if (!el) return;
    const text = (window.METRIC_HELP || {})[key] || '';
    el.setAttribute('title', text);
    // An icon named by its definition (prepareTooltipTrigger) keeps the name in step.
    if (el.getAttribute('data-pfm-tip-label')) el.setAttribute('aria-label', text);
}

// ── Comparison ──────────────────────────────────────────────────────────────

const CC_COMPARE_STATUS = {
    complete: { label: 'Complete month', tone: 'success', compares: true },
    in_progress: { label: 'Month in progress', tone: 'warning', compares: false },
    partial: { label: 'Imported data ends early', tone: 'warning', compares: false },
    no_imports: { label: 'Nothing imported', tone: 'secondary', compares: false },
};

function compareStatusMeta(status) {
    return CC_COMPARE_STATUS[status] || { label: String(status || 'Unknown'), tone: 'secondary', compares: false };
}

/**
 * Colour class for a spending delta. Lower than normal is good, higher is bad;
 * an unknown delta (null) is neutral, never green.
 */
function compareDeltaClass(delta) {
    if (delta === null || delta === undefined || Number.isNaN(Number(delta))) return 'text-muted';
    const n = Number(delta);
    if (Math.abs(n) < 0.005) return 'text-muted';
    return n < 0 ? 'text-success' : 'text-danger';
}

/**
 * Turn a /spending/compare response into text-ready rows.
 *
 * Deltas are shown only when the backend sent them (complete month). A month
 * that cannot be compared keeps its reason in `notice` and its rows show a dash
 * in the delta columns.
 */
function compareRowsModel(data, limit) {
    const d = data || {};
    const meta = compareStatusMeta(d.status);
    const items = Array.isArray(d.items) ? d.items : [];
    const max = limit && limit > 0 ? limit : items.length;
    const shown = items.slice(0, max);
    const totals = d.totals || {};
    const dash = '—';
    const pctText = pct => (pct === null || pct === undefined ? dash : `${pct > 0 ? '+' : (pct < 0 ? '−' : '')}${Math.abs(Number(pct)).toFixed(1)}%`);
    return {
        status: d.status || null,
        meta,
        compares: !!meta.compares,
        month: d.month || null,
        dataThrough: d.data_through || null,
        notice: Array.isArray(d.warnings) ? d.warnings.join(' ') : '',
        baselineMonths: d.baseline_months || [],
        totals: {
            actual: ccMoney(totals.actual_eur),
            baseline: ccMoney(totals.baseline_eur),
            lastYear: ccMoney(totals.last_year_eur),
            delta: totals.delta_eur === null || totals.delta_eur === undefined ? dash : ccSignedMoney(totals.delta_eur),
            deltaPct: pctText(totals.delta_pct),
            deltaClass: compareDeltaClass(totals.delta_eur),
            oneOff: Number(totals.one_off_eur) > 0 ? ccMoney(totals.one_off_eur) : null,
            savings: totals.savings_eur === null || totals.savings_eur === undefined ? null : ccMoney(totals.savings_eur),
        },
        rows: shown.map(it => ({
            name: it.name,
            tier: it.tier || null,
            actual: ccMoney(it.actual_eur),
            baseline: ccMoney(it.baseline_eur),
            lastYear: ccMoney(it.last_year_eur),
            delta: it.delta_eur === null || it.delta_eur === undefined ? dash : ccSignedMoney(it.delta_eur),
            deltaPct: pctText(it.delta_pct),
            deltaClass: compareDeltaClass(it.delta_eur),
            oneOff: Number(it.one_off_eur) > 0 ? ccMoney(it.one_off_eur) : null,
        })),
        hidden: Math.max(0, items.length - shown.length),
    };
}

/** The last `count` months ending at `currentMonth` ("YYYY-MM"), newest first. */
function ccMonthChoices(currentMonth, count) {
    return budgetMonthRange(currentMonth, count).reverse();
}

/** The month before `month` ("YYYY-MM"): the default comparison month. */
function ccPreviousMonth(month) {
    return budgetMonthRange(month, 2)[0];
}

// ── Unusual charges ─────────────────────────────────────────────────────────

// Every unusual charge is "worth a look", not an alarm: one amber chip, the
// word says which kind.
const CC_ANOMALY_KINDS = {
    large_charge: { label: 'Large charge', badge: 'pfm-chip pfm-tag pfm-chip-warn' },
    new_merchant: { label: 'New merchant', badge: 'pfm-chip pfm-tag pfm-chip-warn' },
    category_spike: { label: 'Category spike', badge: 'pfm-chip pfm-tag pfm-chip-warn' },
    possible_duplicate: { label: 'Possible duplicate', badge: 'pfm-chip pfm-tag pfm-chip-warn' },
};

function anomalyKindMeta(kind) {
    return CC_ANOMALY_KINDS[kind] || { label: String(kind || 'Unusual'), badge: 'pfm-chip pfm-tag' };
}

/**
 * Items not waved away. The id of an anomaly is the id of its Action Item, so
 * the server-side follow-up state (checked / snoozed) applies to both lists.
 */
function anomalyVisibleItems(items, acks, today) {
    return (items || []).filter(item => !ackIsActive((acks || {})[item.id], today));
}

/** Only an anomaly that points at bank rows can be marked one-off. */
function anomalyOneOffIds(item) {
    const ids = item && Array.isArray(item.transaction_ids) ? item.transaction_ids : [];
    return ids.filter(id => Number.isInteger(id));
}

/**
 * Marking one-off is offered for the kinds that flag a payment as unusual. A
 * possible duplicate says "this may have been charged twice": calling it
 * one-off would hide a double charge instead of settling it, so it only has
 * Dismiss.
 */
function anomalyCanMarkOneOff(item) {
    return !!item && item.kind !== 'possible_duplicate' && anomalyOneOffIds(item).length > 0;
}

function anomalyOneOffLabel() {
    return 'Mark one-off';
}

// ── Tiers ───────────────────────────────────────────────────────────────────

const CC_TIERS = ['fixed', 'flexible', 'optional', 'unclassified'];
const CC_TIER_LABEL = { fixed: 'Fixed', flexible: 'Flexible', optional: 'Optional', unclassified: 'Unclassified' };
// Colour follows the tier, never its rank.
const CC_TIER_COLOR = {
    fixed: '--viz-1',
    flexible: '--viz-3',
    optional: '--viz-4',
    unclassified: '--viz-neutral',
};

function tierMeta(tier) {
    return {
        tier,
        label: CC_TIER_LABEL[tier] || String(tier || 'Unclassified'),
        cssVar: CC_TIER_COLOR[tier] || '--viz-other',
    };
}

/**
 * A neutral text tag for a category/line tier in a table row. Empty for none
 * and for 'unclassified': most categories start unmarked, and a tag on every
 * row is noise (the totals strip still counts them under Unclassified). No
 * colour: on Budget rows green, amber and red mean under, at risk and over
 * plan, so the tier's chart colours (viz green / amber) stay in the tier
 * legend and the tiers chart.
 */
function tierBadgeHtml(tier) {
    if (!tier || tier === 'unclassified') return '';
    const meta = tierMeta(tier);
    return `<span class="badge pfm-chip pfm-tag pfm-tier-tag" title="Essentiality: ${esc(meta.label)}">${esc(meta.label)}</span>`;
}

/**
 * Chart data for /spending/tiers. A month with no imported statement is null
 * (a gap), not a zero bar: a missing statement is not a month of no spending.
 */
function tierChartModel(tiers) {
    const months = Array.isArray(tiers) ? tiers : [];
    const labels = months.map(m => monthKeyLabel(m.month) + (m.in_progress ? ' (so far)' : ''));
    const datasets = CC_TIERS.map(tier => ({
        tier,
        label: CC_TIER_LABEL[tier],
        cssVar: CC_TIER_COLOR[tier],
        data: months.map(m => (m.has_imports ? Number(m[`${tier}_eur`]) || 0 : null)),
    }));
    return {
        labels,
        datasets,
        hasData: months.some(m => m.has_imports),
        savings: months.map(m => (m.has_imports ? Number(m.savings_eur) || 0 : null)),
    };
}

/**
 * The month whose top categories are listed under the chart: the latest
 * complete month with imports, else the month in progress.
 */
function tierTopModel(tiers) {
    const months = (Array.isArray(tiers) ? tiers : []).filter(m => m.has_imports);
    if (!months.length) return null;
    const complete = months.filter(m => !m.in_progress);
    const month = complete.length ? complete[complete.length - 1] : months[months.length - 1];
    return {
        month: month.month,
        inProgress: !!month.in_progress,
        total: Number(month.total_eur) || 0,
        columns: CC_TIERS.map(tier => ({
            tier,
            label: CC_TIER_LABEL[tier],
            amount: Number(month[`${tier}_eur`]) || 0,
            items: ((month.top_categories || {})[tier] || []).map(c => ({ name: c.name, amount: Number(c.amount_eur) || 0 })),
        })),
    };
}

/** Budget tier totals as rows, leaving out tiers with nothing in them. */
function tierTotalsModel(tierTotals) {
    const t = tierTotals || {};
    return CC_TIERS
        .filter(tier => t[tier] && (Number(t[tier].planned_eur) || Number(t[tier].actual_eur)))
        .map(tier => ({
            tier,
            label: CC_TIER_LABEL[tier],
            planned: Number(t[tier].planned_eur) || 0,
            actual: Number(t[tier].actual_eur) || 0,
        }));
}

// ── Budget: pace, yearly funds, carry-over ──────────────────────────────────

// Neutral unless the pace needs attention: amber when heading past the limit,
// red once already past it. "On track" is the normal case and stays quiet.
const CC_PACE_STATUS = {
    on_track: { label: 'On track', badge: 'pfm-chip pfm-tag' },
    at_risk: { label: 'At risk', badge: 'pfm-chip pfm-tag pfm-chip-warn' },
    over: { label: 'Over', badge: 'pfm-chip pfm-tag pfm-chip-bad' },
    too_early: { label: 'Too early', badge: 'pfm-chip pfm-tag' },
    irregular: { label: 'Irregular', badge: 'pfm-chip pfm-tag' },
};

/** Badge and sentence for a line's (or the section's) pace; null when there is none. */
function paceMeta(pace) {
    if (!pace || !pace.status) return null;
    const meta = CC_PACE_STATUS[pace.status] || { label: String(pace.status), badge: 'pfm-chip pfm-tag' };
    const projected = ccMoney(pace.projected_month_end_eur);
    const limit = ccMoney(pace.limit_eur);
    const through = pace.data_through ? ` Data through ${Fmt.date(pace.data_through)}.` : '';
    // No projection this early in the month and without a baseline: say so
    // instead of printing a figure that would only be a guess.
    if (pace.status === 'too_early') {
        return {
            status: pace.status, label: meta.label, badge: meta.badge, projected: '—', limit, heading: '',
            text: `Too early to project: ${ccMoney(pace.actual_to_date_eur)} spent so far of ${limit}.${through}`,
            short: `${ccMoney(pace.actual_to_date_eur)} so far of ${limit}`,
        };
    }
    // A lumpy line (spent in only a few months): no everyday average is added,
    // so the figure is what is already spent plus the recurring charges due.
    if (pace.status === 'irregular') {
        const months = irregularMonthsText(pace);
        return {
            status: pace.status, label: meta.label, badge: meta.badge, projected, limit,
            months, heading: `heading for ${projected}`,
            text: `${months}. ${ccMoney(pace.actual_to_date_eur)} spent so far of ${limit}; counting only that and the recurring charges still due, ${projected} by month end.${through}`,
            short: months,
        };
    }
    const text = pace.status === 'over'
        ? `Already over: ${ccMoney(pace.actual_to_date_eur)} spent of ${limit}, heading for ${projected} by month end.${through}`
        : `Heading for ${projected} of ${limit} by month end.${through}`;
    // One line for narrow table rows; the full sentence goes in the title.
    const short = pace.status === 'over'
        ? `${ccMoney(pace.actual_to_date_eur)} spent, heading for ${projected} of ${limit}`
        : `heading for ${projected} of ${limit}`;
    // The desktop "This month" column's line under the badge, in words.
    const heading = `heading for ${projected}`;
    return { status: pace.status, label: meta.label, badge: meta.badge, projected, limit, text, short, heading };
}

/** "Last 12 months: spent €y of €x, €z left", or null for a line without a fund. */
function fundText(fund) {
    if (!fund) return null;
    return `Last 12 months: spent ${ccMoney(fund.spent_eur)} of ${ccMoney(fund.yearly_amount_eur)}, ${ccMoney(fund.remaining_eur)} left`;
}

/** What a line's variance is measured against: available when it carries over. */
// A plan below this (EUR) makes a variance % meaningless (spending €40
// against a €1 plan reads "+3,900%"), so the % is left out.
const BUDGET_PCT_MIN_PLAN_EUR = 10;
// Beyond this the exact % says nothing more: it shows as ">999%".
const BUDGET_PCT_CAP = 999;

/**
 * The budget table's variance % for a line (UX round 6): '' when there is
 * none or the plan is under BUDGET_PCT_MIN_PLAN_EUR, "> 999%" / "< −999%"
 * beyond the cap (mirrored, a no-break space after the comparison so "<−"
 * never reads as an arrow, the true minus), else one decimal ("12.5%",
 * "−4.0%"). Pure.
 */
function budgetVariancePctText(pct, plan) {
    if (pct === null || pct === undefined || pct === '') return '';
    const v = Number(pct);
    if (!isFinite(v)) return '';
    if (Math.abs(Number(plan) || 0) < BUDGET_PCT_MIN_PLAN_EUR) return '';
    if (v > BUDGET_PCT_CAP) return `>\u00a0${BUDGET_PCT_CAP}%`;
    if (v < -BUDGET_PCT_CAP) return `<\u00a0−${BUDGET_PCT_CAP}%`;
    return Fmt.pct(v, 1);
}
window.budgetVariancePctText = budgetVariancePctText;

function budgetLinePlan(line) {
    if (!line) return 0;
    const available = line.available_total;
    return available === null || available === undefined ? Number(line.planned_total) || 0 : Number(available) || 0;
}

/** True when the plan differs from the planned total (carry or fund brought in). */
function budgetPlanDiffers(line) {
    return Math.abs(budgetLinePlan(line) - (Number(line && line.planned_total) || 0)) >= 0.005;
}

// ── Budget rows: the period status and the month block (UX round 10) ─────────
// A row mixes two periods: its bar and variance cover the period selected
// (e.g. 6 months), the pace covers the month in progress. The period status
// ("Over plan") sits by the line name; the month block is labelled "This
// month" so a line far over plan never reads as just "On track".

// Overspend below this (EUR) is rounding, not an alarm.
const BUDGET_OVER_PLAN_MIN_EUR = 1;

/**
 * How far a cost line is past its plan over the period shown, in EUR (pure):
 * actual minus available plan, 0 when within plan or under a euro over, and
 * always 0 for income and contributions (`favourableWhenUnder` false), where
 * more than planned is good news.
 */
function budgetLineOverspend(line, favourableWhenUnder) {
    if (!line || !favourableWhenUnder) return 0;
    const over = (Number(line.actual_total) || 0) - budgetLinePlan(line);
    return over >= BUDGET_OVER_PLAN_MIN_EUR ? over : 0;
}

/** True when a cost line is over plan for the period shown (pure). */
function budgetLineOverPlan(line, favourableWhenUnder) {
    return budgetLineOverspend(line, favourableWhenUnder) > 0;
}

/**
 * A section's lines with the over-plan ones first, largest overspend first;
 * the rest keep their order (pure, returns a new array).
 */
function budgetLinesOverFirst(lines, favourableWhenUnder) {
    const list = (lines || []).map((line, i) => ({ line, i, over: budgetLineOverspend(line, favourableWhenUnder) }));
    list.sort((a, b) => {
        if ((a.over > 0) !== (b.over > 0)) return a.over > 0 ? -1 : 1;
        if (a.over > 0 && b.over !== a.over) return b.over - a.over;
        return a.i - b.i;
    });
    return list.map(x => x.line);
}

/** The period a budget table's figures cover: "This month" or "Last 6 months" (pure). */
function budgetPeriodLabel(monthCount) {
    const n = Number(monthCount) || 0;
    return n <= 1 ? 'This month' : `Last ${n} months`;
}

/**
 * The words of a line's month block (pure): {label: 'This month', text,
 * badge, chip} with text "heading for €x" (or the too-early / irregular
 * short line), or null without a pace.
 */
function budgetMonthBlock(pace) {
    const meta = paceMeta(pace);
    if (!meta) return null;
    const text = meta.status === 'too_early' || meta.status === 'irregular' ? meta.short : meta.heading;
    return { label: 'This month', text, badge: meta.badge, chip: meta.label, title: meta.text };
}

/** A yearly line's monthly share; a monthly line's own amount. */
function budgetMonthlyShare(amount, period) {
    const n = Number(amount) || 0;
    return period === 'yearly' ? n / 12 : n;
}

function budgetAmountSuffix(period) {
    return period === 'yearly' ? 'per year' : 'per month';
}

/** Only cost lines can be yearly or carry over (the server refuses the rest). */
function budgetFundControlsAllowed(lineType) {
    return lineType === 'spending' || lineType === 'debt';
}

// ── Forecast ────────────────────────────────────────────────────────────────

/** Each account's freshness as text-ready rows. */
function forecastAccountsModel(forecast) {
    return ((forecast && forecast.accounts) || []).map(a => ({
        name: a.name,
        through: a.data_through ? Fmt.date(a.data_through) : null,
        daysBehind: a.days_behind,
        stale: !!a.stale,
        balance: ccMoney(a.balance_eur),
        balanceDate: a.balance_date ? Fmt.date(a.balance_date) : null,
        text: a.data_through
            ? `data through ${Fmt.date(a.data_through)}${a.days_behind != null ? ` (${a.days_behind} day${a.days_behind === 1 ? '' : 's'} ago)` : ''}`
            : 'no statement imported',
    }));
}

/** This month's projection as labelled lines plus a status banner. */
function forecastThisMonthModel(forecast) {
    const tm = (forecast && forecast.this_month) || {};
    const range = tm.range || {};
    let banner = null;
    if (tm.status === 'no_imports') banner = `Nothing is imported for ${tm.month || 'this month'} yet: the month is projected from the baseline and the recurring charges alone.`;
    else if (tm.status === 'no_baseline') banner = 'There is no baseline (a complete month of statements) to project everyday spending and income from, so those figures are not available.';
    const line = (label, value, signed) => ({ label, text: signed ? ccSignedMoney(value) : ccMoney(value), missing: value === null || value === undefined });
    return {
        month: tm.month || null,
        status: tm.status || null,
        banner,
        through: tm.data_through ? Fmt.date(tm.data_through) : null,
        elapsedShare: tm.elapsed_share,
        lines: [
            line('Spent so far', tm.spent_to_date_eur),
            line('Recurring still to come', tm.recurring_remaining_eur),
            line('Everyday spending for the rest', tm.variable_remaining_eur),
            line('Projected spending', tm.projected_spending_eur),
            line('Projected income', tm.projected_income_eur),
            line('Projected net', tm.projected_net_eur, true),
            line('Balance at month end', tm.projected_balance_end_eur),
        ],
        rangeText: range.spending_low_eur === null || range.spending_low_eur === undefined || range.spending_high_eur === null || range.spending_high_eur === undefined
            ? null
            : `Spending between ${ccMoney(range.spending_low_eur)} and ${ccMoney(range.spending_high_eur)}`,
        netClass: tm.projected_net_eur === null || tm.projected_net_eur === undefined ? 'text-muted' : (tm.projected_net_eur < 0 ? 'text-danger' : 'text-success'),
    };
}

/** Rows of the month-by-month table; a null figure reads "not available". */
function forecastTableRows(forecast) {
    return ((forecast && forecast.next_months) || []).map(m => ({
        month: m.month,
        label: monthKeyLabel(m.month),
        income: ccMoney(m.income_eur),
        recurring: ccMoney(m.recurring_eur),
        variable: ccMoney(m.variable_eur),
        savings: ccMoney(m.savings_eur),
        net: ccSignedMoney(m.net_eur),
        netClass: m.net_eur === null || m.net_eur === undefined ? 'text-muted' : (m.net_eur < 0 ? 'text-danger' : 'text-success'),
        balance: ccMoney(m.projected_balance_eur),
        below: !!m.balance_below_zero,
        billCount: m.known_bill_count || 0,
    }));
}

/** Upcoming bills as rows, optionally capped. */
function forecastBillRows(forecast, limit) {
    const bills = (forecast && forecast.known_bills) || [];
    const shown = limit && limit > 0 ? bills.slice(0, limit) : bills;
    return {
        rows: shown.map(b => ({
            date: Fmt.date(b.date),
            merchant: b.merchant,
            cadence: b.cadence ? recurringCadenceLabel(b.cadence) : '',
            account: b.account_name || '',
            amount: ccMoney(b.amount_eur, 2),
            savings: b.kind === 'savings',
        })),
        hidden: Math.max(0, bills.length - shown.length),
    };
}

/**
 * Points for the balance chart: the projected balance at the end of this month,
 * then each following month. A null balance stays null (a gap in the line).
 */
function forecastBalancePoints(forecast) {
    if (!forecast) return [];
    const tm = forecast.this_month || {};
    const points = [];
    if (tm.month) points.push({ label: `${monthKeyLabel(tm.month)} (end)`, value: tm.projected_balance_end_eur === undefined ? null : tm.projected_balance_end_eur });
    ((forecast.next_months) || []).forEach(m => points.push({ label: monthKeyLabel(m.month), value: m.projected_balance_eur === undefined ? null : m.projected_balance_eur }));
    return points;
}

/** Sentence for the first month the balance goes below zero, or null. */
function forecastBelowZeroText(forecast) {
    if (!forecast || !forecast.first_below_zero) return null;
    return `The projected balance goes below zero in ${monthKeyLabel(forecast.first_below_zero)}.`;
}

window.ccMoney = ccMoney;
window.ccSignedMoney = ccSignedMoney;
window.compareStatusMeta = compareStatusMeta;
window.compareDeltaClass = compareDeltaClass;
window.compareRowsModel = compareRowsModel;
window.ccMonthChoices = ccMonthChoices;
window.ccPreviousMonth = ccPreviousMonth;
window.anomalyKindMeta = anomalyKindMeta;
window.anomalyVisibleItems = anomalyVisibleItems;
window.anomalyOneOffIds = anomalyOneOffIds;
window.anomalyOneOffLabel = anomalyOneOffLabel;
window.tierMeta = tierMeta;
window.tierBadgeHtml = tierBadgeHtml;
window.tierChartModel = tierChartModel;
window.tierTopModel = tierTopModel;
window.tierTotalsModel = tierTotalsModel;
window.anomalyCanMarkOneOff = anomalyCanMarkOneOff;
window.paceMeta = paceMeta;
window.fundText = fundText;
window.budgetLinePlan = budgetLinePlan;
window.budgetPlanDiffers = budgetPlanDiffers;
window.budgetLineOverspend = budgetLineOverspend;
window.budgetLineOverPlan = budgetLineOverPlan;
window.budgetLinesOverFirst = budgetLinesOverFirst;
window.budgetPeriodLabel = budgetPeriodLabel;
window.budgetMonthBlock = budgetMonthBlock;
window.budgetMonthlyShare = budgetMonthlyShare;
window.budgetAmountSuffix = budgetAmountSuffix;
window.budgetFundControlsAllowed = budgetFundControlsAllowed;
window.forecastAccountsModel = forecastAccountsModel;
window.forecastThisMonthModel = forecastThisMonthModel;
window.forecastTableRows = forecastTableRows;
window.forecastBillRows = forecastBillRows;
window.forecastBalancePoints = forecastBalancePoints;
window.forecastBelowZeroText = forecastBelowZeroText;

// ── Cost control 2: planned items, what-if, tax, seeding, queue, year ──────

/** EUR amount, or a dash for a missing or zero figure (a quiet table cell). */
function ccMoneyOrDash(value, decimals = 0) {
    if (value === null || value === undefined || value === '' || Number.isNaN(Number(value))) return CC_NA;
    if (Math.abs(Number(value)) < 0.005) return '—';
    return Fmt.money(Number(value), 'EUR', decimals);
}

const CC_PLANNED_KIND_LABEL = { spending: 'Spending', savings: 'Savings', income: 'Income' };
const CC_PLANNED_STATUS = {
    projected: { label: 'Projected', tone: 'primary' },
    overdue: { label: 'Overdue', tone: 'danger' },
    beyond_horizon: { label: 'Beyond horizon', tone: 'secondary' },
    unconverted: { label: 'Not converted', tone: 'warning' },
    what_if: { label: 'What-if', tone: 'info' },
    done: { label: 'Done', tone: 'success' },
};

/** Label and Bootstrap tone for a planned item's status; null for none. */
function plannedStatusMeta(status) {
    if (!status) return null;
    return CC_PLANNED_STATUS[status] || { label: String(status), tone: 'secondary' };
}

/**
 * Rows of the Planned card. Items come from /spending/planned (signed amount
 * in its own currency); the status (projected / overdue / beyond_horizon) comes
 * from the forecast's planned_items, matched by id. A done item is "done".
 */
function plannedItemsModel(items, forecast) {
    const byId = {};
    ((forecast && forecast.planned_items) || []).forEach(p => { if (p.id !== null && p.id !== undefined) byId[p.id] = p; });
    return (Array.isArray(items) ? items : []).map(it => {
        const amount = Number(it.amount);
        const status = it.done ? 'done' : ((byId[it.id] || {}).status || null);
        const currency = it.currency || 'EUR';
        return {
            id: it.id,
            date: it.date,
            dateText: Fmt.date(it.date),
            description: it.description,
            notes: it.notes || '',
            kind: it.kind,
            kindLabel: CC_PLANNED_KIND_LABEL[it.kind] || String(it.kind || ''),
            done: !!it.done,
            status: plannedStatusMeta(status),
            amountText: (amount > 0 ? '+' : amount < 0 ? '−' : '') + Fmt.money(Math.abs(amount), currency, 2),
            amountClass: amount > 0 ? 'text-success' : '',
            overdue: status === 'overdue',
        };
    });
}

/**
 * Turn the planned-item form values into an API payload, or an error text.
 * The user types a positive amount; the kind decides the sign (income is
 * positive, spending and savings negative).
 */
function plannedFormPayload(values) {
    const description = String((values && values.description) || '').trim();
    const date = String((values && values.date) || '').trim();
    const kind = values && values.kind;
    const raw = parseFloat(values && values.amount);
    if (!description) return { error: 'Give the item a description.' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'Pick a date.' };
    if (!CC_PLANNED_KIND_LABEL[kind]) return { error: 'Pick spending, savings or income.' };
    if (!Number.isFinite(raw) || raw === 0) return { error: 'Enter an amount above zero.' };
    const magnitude = Math.abs(raw);
    const payload = { date, description, kind, amount: kind === 'income' ? magnitude : -magnitude };
    const notes = String((values && values.notes) || '').trim();
    if (notes) payload.notes = notes;
    return { payload };
}

/**
 * One result line for the what-if row, from a forecast fetched with the
 * extra_* parameters. Returns null when the forecast carries no what-if. A
 * missing lowest balance is "not available", never zero; nothing is saved.
 */
function forecastWhatIfModel(forecast) {
    const w = forecast && forecast.what_if;
    if (!w) return null;
    const low = w.lowest_balance_eur;
    const without = w.lowest_balance_without_eur;
    if (low === null || low === undefined) {
        return {
            available: false,
            tone: 'secondary',
            belowZero: null,
            text: `Lowest balance ${CC_NA}: the forecast has no starting balance to measure it against.`,
        };
    }
    const month = w.lowest_balance_month ? ' in ' + monthKeyLabel(w.lowest_balance_month) : '';
    const withoutText = without === null || without === undefined ? CC_NA : ccMoney(without);
    const verdict = w.goes_below_zero === true
        ? 'It takes the balance below zero.'
        : (w.goes_below_zero === false ? 'The balance stays above zero.' : '');
    return {
        available: true,
        tone: w.goes_below_zero === true ? 'danger' : 'success',
        belowZero: w.goes_below_zero === undefined ? null : w.goes_below_zero,
        text: `Lowest balance with it: ${ccMoney(low)}${month}; without it: ${withoutText}. ${verdict}`.trim(),
    };
}

/** What-if inputs to the forecast's extra parameters, or an error text. */
function forecastWhatIfParams(values) {
    const amount = parseFloat(values && values.amount);
    const month = String((values && values.month) || '');
    if (!Number.isFinite(amount) || amount <= 0) return { error: 'Enter an amount above zero.' };
    if (!/^\d{4}-\d{2}$/.test(month)) return { error: 'Pick a month.' };
    if (!CC_PLANNED_KIND_LABEL[values.kind]) return { error: 'Pick spending, savings or income.' };
    return { params: { amount, date: month, kind: values.kind } };
}

/** Series for the planned-and-tax chart: outflows by month, stacked. */
function forecastExtrasModel(forecast) {
    const months = (forecast && forecast.next_months) || [];
    const series = [
        { key: 'planned_spending_eur', label: 'Planned spending', cssVar: '--viz-3' },
        { key: 'planned_savings_eur', label: 'Planned savings', cssVar: '--viz-2' },
        { key: 'tax_eur', label: 'Estimated tax', cssVar: '--viz-4' },
    ];
    const datasets = series.map(s => ({
        label: s.label,
        cssVar: s.cssVar,
        data: months.map(m => (m[s.key] === null || m[s.key] === undefined ? null : Number(m[s.key]))),
    }));
    return {
        labels: months.map(m => monthKeyLabel(m.month)),
        datasets,
        hasData: datasets.some(d => d.data.some(v => v)),
    };
}

/** Rows of the estimated-tax list; the basis is spelled out. */
function forecastTaxRows(forecast) {
    const basis = { accrued: 'Accrued so far', average: 'Average of past quarters' };
    return ((forecast && forecast.tax_payments) || []).map(t => ({
        quarter: String(t.quarter || '').replace('-', ' '),
        due: Fmt.date(t.due),
        amount: ccMoney(t.amount_eur),
        basis: basis[t.basis] || String(t.basis || ''),
    }));
}

/**
 * Planned, tax and net columns for the month table, one object per next
 * month. Planned is the signed net of the month's planned income, spending
 * and savings; a dash means nothing planned.
 */
function forecastPlannedColumns(forecast) {
    return ((forecast && forecast.next_months) || []).map(m => {
        const parts = [m.planned_income_eur, m.planned_spending_eur, m.planned_savings_eur];
        const known = parts.every(v => v !== null && v !== undefined);
        const net = known ? Number(m.planned_income_eur) - Number(m.planned_spending_eur) - Number(m.planned_savings_eur) : null;
        return {
            month: m.month,
            planned: net === null ? CC_NA : (Math.abs(net) < 0.005 ? '—' : ccSignedMoney(net)),
            plannedClass: net === null || Math.abs(net) < 0.005 ? 'text-muted' : (net < 0 ? 'text-danger' : 'text-success'),
            tax: ccMoneyOrDash(m.tax_eur),
        };
    });
}

/**
 * Display model of one budget seed proposal. `period` and `amount` are the
 * defaults of the toggle; `yearlyAmount` and `monthlyAmount` are what each
 * side of it would save. Only spending lines carry a suggestion.
 */
function seedProposalModel(p) {
    const hasSuggestion = !!(p && p.suggested_period);
    const monthly = Number(p && p.monthly_amount) || 0;
    const suggestedYearly = hasSuggestion && p.suggested_period === 'yearly' && p.suggested_amount !== null && p.suggested_amount !== undefined;
    const yearlyAmount = suggestedYearly ? Number(p.suggested_amount) : Math.round(monthly * 12);
    const change = p && p.change ? p.change : null;
    return {
        hasSuggestion,
        period: hasSuggestion ? p.suggested_period : 'monthly',
        rollover: hasSuggestion && !!p.suggested_rollover,
        monthlyAmount: monthly,
        yearlyAmount,
        suggestedAmountText: hasSuggestion
            ? ccMoney(suggestedYearly ? yearlyAmount : monthly) + (p.suggested_period === 'yearly' ? ' / year' : ' / month')
            : null,
        reason: (p && p.reason) || '',
        change,
        changeLabel: change === 'to_yearly' ? 'Convert to yearly' : (change === 'add_rollover' ? 'Add carry-over' : null),
        existingLineId: (p && p.existing_line_id) || null,
    };
}

/** Line payload for the bulk endpoint; period/rollover only for cost lines. */
function seedLinePayload(proposal, chosen) {
    const line = { line_type: chosen.lineType, ref_key: proposal.ref_key, monthly_amount: chosen.amount };
    if (budgetFundControlsAllowed(chosen.lineType) && proposal.suggested_period) {
        line.period = chosen.period;
        line.rollover = chosen.period === 'monthly' && !!chosen.rollover;
    }
    return line;
}

/** PUT payload for a proposal's "change" on a line that already exists. */
function seedChangePayload(model) {
    if (model.change === 'to_yearly') return { period: 'yearly', monthly_amount: model.yearlyAmount, rollover: false };
    if (model.change === 'add_rollover') return { rollover: true };
    return null;
}

/** Rows of the "To classify" card; every figure is shown as it comes. */
function uncategorizedQueueModel(queue) {
    const groups = (queue && queue.groups) || [];
    const share = queue && queue.share_of_spending_pct;
    return {
        empty: groups.length === 0,
        summary: queue && queue.total_count
            ? `${queue.total_count} row${queue.total_count === 1 ? '' : 's'}, ${ccMoney(queue.total_eur)}`
              + (share === null || share === undefined ? '' : `, ${share}% of spending`)
            : '',
        hidden: Math.max(0, ((queue && queue.total_count) || 0) - groups.reduce((n, g) => n + (g.count || 0), 0)),
        groups: groups.map((g, i) => ({
            index: i,
            merchant: g.merchant,
            direction: g.direction,
            directionLabel: g.direction === 'in' || g.direction === 'income' || g.direction === 'credit' ? 'Money in' : 'Money out',
            count: g.count,
            total: ccMoney(g.total_eur),
            range: g.first_date === g.last_date ? Fmt.date(g.first_date) : `${Fmt.date(g.first_date)} to ${Fmt.date(g.last_date)}`,
            samples: g.sample_descriptions || [],
            ids: g.transaction_ids || [],
            pattern: g.proposed_pattern || '',
        })),
    };
}

/** Payload for /uncategorized-queue/classify, or an error text. */
function classifyPayload(group, category, addRule, pattern) {
    const name = String(category || '').trim();
    if (!name) return { error: 'Pick a category first.' };
    const payload = { transaction_ids: group.ids, category: name, create_rule: !!addRule };
    if (addRule) {
        const text = String(pattern || '').trim();
        if (!text) return { error: 'Enter a pattern for the rule, or untick it.' };
        payload.pattern = text;
    }
    return { payload };
}

/** One-line result of a classification. */
function classifyResultText(result) {
    const r = result || {};
    let text = `Filed ${r.updated || 0} row${r.updated === 1 ? '' : 's'}`;
    if (r.skipped) text += `, ${r.skipped} already had a category`;
    if (r.rule_created) text += `; rule added, ${r.recategorized_by_rule || 0} more ${pluralWord(r.recategorized_by_rule || 0, 'row')} filed by it`;
    else if (r.rule_id) text += '; that rule already existed';
    return text + '.';
}

/** Years offered by the Year picker, newest first. */
function yearChoices(currentYear, count = 6) {
    return Array.from({ length: count }, (_, i) => currentYear - i);
}

/** The Year card: totals like for like, month bars, categories, movers. */
function spendingYearModel(data) {
    const d = data || {};
    const totals = d.totals || {};
    const dash = '—';
    const pctText = v => (v === null || v === undefined ? dash : `${v > 0 ? '+' : ''}${v}%`);
    const line = (label, key, goodWhenLower) => {
        const a = totals.this ? totals.this[key] : null;
        const b = totals.previous ? totals.previous[key] : null;
        const full = totals.previous_full ? totals.previous_full[key] : null;
        const delta = a === null || a === undefined || b === null || b === undefined ? null : a - b;
        let cls = 'text-muted';
        if (delta !== null && Math.abs(delta) >= 0.005) cls = (delta < 0) === goodWhenLower ? 'text-success' : 'text-danger';
        return { label, thisText: ccMoney(a), previousText: ccMoney(b), deltaText: delta === null ? dash : ccSignedMoney(delta), deltaClass: cls, fullText: ccMoney(full) };
    };
    const rate = totals.this ? totals.this.savings_rate_pct : null;
    const prevRate = totals.previous ? totals.previous.savings_rate_pct : null;
    const compared = !!totals.this;
    let note;
    if (!compared) note = 'No month can be compared like for like yet.';
    else if (d.complete) note = `Compared through ${monthKeyLabel(d.compared_through)} (the full year).`;
    else note = `Compared through ${monthKeyLabel(d.compared_through)}: ${d.previous_year} is cut to the same months.`;
    const months = (d.months || {});
    const labelOf = m => monthKeyLabel(m.month);
    const series = key => (months[key] || []).map(m => (m.has_imports ? Number(m.spending_eur) : null));
    const categories = (d.categories || []).map(c => ({
        name: c.category,
        thisText: ccMoney(c.this_eur),
        previousText: ccMoney(c.previous_eur),
        deltaText: c.delta_eur === null || c.delta_eur === undefined ? dash : ccSignedMoney(c.delta_eur),
        pctText: pctText(c.delta_pct),
        deltaClass: compareDeltaClass(c.delta_eur),
        shareText: c.share_pct === null || c.share_pct === undefined ? dash : `${c.share_pct}%`,
        children: (c.children || []).map(k => ({ name: k.category, thisText: ccMoney(k.this_eur), deltaText: k.delta_eur === null || k.delta_eur === undefined ? dash : ccSignedMoney(k.delta_eur), deltaClass: compareDeltaClass(k.delta_eur) })),
    }));
    const mover = e => ({ name: spCategoryLabel(e.category), deltaText: ccSignedMoney(e.delta_eur), pctText: pctText(e.delta_pct), deltaClass: compareDeltaClass(e.delta_eur) });
    return {
        year: d.year,
        previousYear: d.previous_year,
        compared,
        note,
        rows: [
            line('Income', 'income_eur', false),
            line('Spending', 'spending_eur', true),
            line('Saved (Invest, House purchase)', 'savings_eur', false),
            line('Net', 'net_eur', false),
        ],
        rateText: rate === null || rate === undefined ? CC_NA : `${rate}%` + (prevRate === null || prevRate === undefined ? '' : ` (${prevRate}% before)`),
        fullPrevious: totals.previous_full
            ? `Full ${d.previous_year}: spent ${ccMoney(totals.previous_full.spending_eur)}, income ${ccMoney(totals.previous_full.income_eur)}.`
            : `Full ${d.previous_year} ${CC_NA}: nothing imported.`,
        oneOffText: totals.this && Number(totals.this.one_off_eur) > 0 ? `${ccMoney(totals.this.one_off_eur)} of this year's spending is one-off.` : null,
        chart: {
            labels: (months.this || []).map(labelOf),
            thisYear: series('this'),
            previousYear: series('previous'),
            hasData: series('this').concat(series('previous')).some(v => v !== null),
        },
        categories,
        increases: ((d.movers || {}).increases || []).map(mover),
        decreases: ((d.movers || {}).decreases || []).map(mover),
        merchants: (d.merchants || []).map(m => ({ name: m.merchant, thisText: ccMoney(m.this_eur), previousText: ccMoney(m.previous_eur) })),
        oneOffs: (d.one_offs || []).map(r => ({ date: Fmt.date(r.date), description: r.description, amount: ccMoney(Math.abs(r.amount_eur), 2), category: r.category, account: r.account || '' })),
        warnings: d.warnings || [],
    };
}

window.ccMoneyOrDash = ccMoneyOrDash;
window.plannedStatusMeta = plannedStatusMeta;
window.plannedItemsModel = plannedItemsModel;
window.plannedFormPayload = plannedFormPayload;
window.forecastWhatIfModel = forecastWhatIfModel;
window.forecastWhatIfParams = forecastWhatIfParams;
window.forecastExtrasModel = forecastExtrasModel;
window.forecastTaxRows = forecastTaxRows;
window.forecastPlannedColumns = forecastPlannedColumns;
window.seedProposalModel = seedProposalModel;
window.seedLinePayload = seedLinePayload;
window.seedChangePayload = seedChangePayload;
window.uncategorizedQueueModel = uncategorizedQueueModel;
window.classifyPayload = classifyPayload;
window.classifyResultText = classifyResultText;
window.yearChoices = yearChoices;
window.spendingYearModel = spendingYearModel;

// One-off flag helpers for the Transactions table.
function spOneOffBadgeHtml(row) {
    return row && row.one_off
        ? ' <span class="badge pfm-chip pfm-tag" title="One-off: counts in totals, left out of averages and baselines">One-off</span>'
        : '';
}
function spOneOffButtonHtml(row) {
    const on = !!(row && row.one_off);
    const label = on ? 'One-off: click to count it as normal spending again' : 'Mark as one-off (a payment that will not repeat)';
    return `<button type="button" class="btn btn-sm btn-link p-0 sp-oneoff-btn ${on ? 'text-warning' : 'text-muted'}" data-id="${Number(row.id)}" title="${escapeForAttr(label)}" aria-label="${escapeForAttr(label)}"><i class="bi bi-flag${on ? '-fill' : ''}"></i></button>`;
}
window.spOneOffBadgeHtml = spOneOffBadgeHtml;
window.spOneOffButtonHtml = spOneOffButtonHtml;

// ── Spending › Analytics: comparison, unusual charges, tiers ────────────────

window._spCmp = { group: 'category', showAll: false, data: null };
let _spTierChartInstance = null;

function _ccCurrentMonth() {
    return localIsoDay().slice(0, 7);
}

function _ccFillMonthPicker() {
    const sel = document.getElementById('spCmpMonth');
    if (!sel || sel.dataset.filled) return;
    sel.dataset.filled = '1';
    const current = _ccCurrentMonth();
    const choices = ccMonthChoices(current, 13);
    sel.innerHTML = choices.map(m => `<option value="${m}">${esc(monthKeyLabel(m))}${m === current ? ' (in progress)' : ''}</option>`).join('');
    sel.value = ccPreviousMonth(current);
}

function _renderSpCompare() {
    const body = document.getElementById('spCmpBody');
    if (!body) return;
    const model = compareRowsModel(window._spCmp.data, window._spCmp.showAll ? 0 : 12);
    const groupLabel = window._spCmp.group === 'merchant' ? 'Merchant' : 'Category';
    const notice = !model.compares && model.notice
        ? `<div class="alert alert-${model.meta.tone === 'secondary' ? 'secondary' : 'warning'} py-2 small mb-3"><i class="bi bi-info-circle me-1"></i><strong>${esc(model.meta.label)}.</strong> ${esc(model.notice)}</div>`
        : (model.notice ? `<div class="alert alert-info py-2 small mb-3"><i class="bi bi-info-circle me-1"></i>${esc(model.notice)}</div>` : '');
    if (model.status === 'no_imports') {
        body.innerHTML = notice;
        return;
    }
    const t = model.totals;
    const actualLabel = model.status === 'in_progress' ? 'So far' : 'Spent';
    const summary = `
        <div class="row g-2 mb-3 text-center">
            <div class="col-6 col-md-3"><div class="small text-muted">${actualLabel}</div><div class="fw-bold">${esc(t.actual)}</div></div>
            <div class="col-6 col-md-3"><div class="small text-muted">Normal${model.baselineMonths.length ? ` (${model.baselineMonths.length} mo)` : ''}</div><div class="fw-bold">${esc(t.baseline)}</div></div>
            <div class="col-6 col-md-3"><div class="small text-muted">Same month last year</div><div class="fw-bold">${esc(t.lastYear)}</div></div>
            <div class="col-6 col-md-3"><div class="small text-muted">Difference</div><div class="fw-bold ${t.deltaClass}">${esc(t.delta)}${t.deltaPct !== '—' ? ` <span class="small">(${esc(t.deltaPct)})</span>` : ''}</div></div>
        </div>
        ${t.oneOff ? `<div class="small text-muted mb-1">Includes ${esc(t.oneOff)} marked one-off: it counts in what was spent but is left out of the normal.</div>` : ''}
        ${t.savings !== null ? `<div class="small text-muted mb-2">Set aside apart from spending (Invest, House purchase): ${esc(t.savings)}.</div>` : ''}`;
    const rows = model.rows.map(r => `
        <tr>
            <td class="ps-3">${esc(window._spCmp.group === 'merchant' ? r.name : spCategoryLabel(r.name))}${r.tier ? ' ' + tierBadgeHtml(r.tier) : ''}${r.oneOff ? ` <span class="small text-muted">(${esc(r.oneOff)} one-off)</span>` : ''}</td>
            <td class="text-end">${esc(r.actual)}</td>
            <td class="text-end">${esc(r.baseline)}</td>
            <td class="text-end d-none d-md-table-cell">${esc(r.lastYear)}</td>
            <td class="text-end ${r.deltaClass}">${esc(r.delta)}</td>
            <td class="text-end pe-3 ${r.deltaClass} d-none d-sm-table-cell">${esc(r.deltaPct)}</td>
        </tr>`).join('');
    const more = model.hidden
        ? `<div class="px-3 py-2 border-top"><button type="button" class="btn btn-sm btn-link p-0" id="spCmpShowAll">Show all ${model.rows.length + model.hidden} rows</button></div>`
        : (window._spCmp.showAll && model.rows.length > 12 ? '<div class="px-3 py-2 border-top"><button type="button" class="btn btn-sm btn-link p-0" id="spCmpShowAll">Show fewer</button></div>' : '');
    body.innerHTML = `${notice}${summary}
        <div class="table-responsive mx-n3">
            <table class="table table-sm mb-0 align-middle">
                <thead><tr>
                    <th class="ps-3">${groupLabel}</th>
                    <th class="text-end">${actualLabel}</th>
                    <th class="text-end">Normal</th>
                    <th class="text-end d-none d-md-table-cell">Last year</th>
                    <th class="text-end">Δ €</th>
                    <th class="text-end pe-3 d-none d-sm-table-cell">Δ %</th>
                </tr></thead>
                <tbody>${rows || '<tr><td colspan="6" class="text-center text-muted py-3">No spending in this month.</td></tr>'}</tbody>
            </table>
        </div>${more}`;
    const toggle = document.getElementById('spCmpShowAll');
    if (toggle) toggle.addEventListener('click', () => {
        window._spCmp.showAll = !window._spCmp.showAll;
        _renderSpCompare();
    });
}

async function loadSpCompare() {
    const body = document.getElementById('spCmpBody');
    if (!body) return;
    _ccFillMonthPicker();
    const month = (document.getElementById('spCmpMonth') || {}).value || '';
    const baseline = (document.getElementById('spCmpBaseline') || {}).value || '6';
    body.innerHTML = '<div class="pfm-loading"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</div>';
    try {
        window._spCmp.data = await window.apiClient.getSpendingCompare({
            month, baseline_months: baseline, group_by: window._spCmp.group,
        });
        window._spCmp.showAll = false;
        _renderSpCompare();
    } catch (err) {
        body.innerHTML = cardErrorHtml('the comparison', err, () => loadSpCompare());
    }
}
window.loadSpCompare = loadSpCompare;

async function loadSpAnomalies() {
    const body = document.getElementById('spAnomBody');
    const meta = document.getElementById('spAnomMeta');
    if (!body) return;
    body.innerHTML = '<div class="card-body text-muted small"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</div>';
    try {
        const [data, acks] = await Promise.all([
            window.apiClient.getSpendingAnomalies(60),
            window.apiClient.getActionItemAcks().catch(() => ({})),
        ]);
        const items = anomalyVisibleItems(data.items, acks, localIsoDay());
        window._spAnomalies = items;
        if (meta) meta.textContent = data.data_through ? `Data through ${Fmt.date(data.data_through)}` : 'No statement imported';
        if (!items.length) {
            body.innerHTML = `<div class="card-body text-muted small">${data.items && data.items.length ? 'Everything flagged has been dismissed.' : 'Nothing unusual in the last 60 days.'}</div>`;
            return;
        }
        body.innerHTML = '<div class="list-group list-group-flush">' + items.map(item => {
            const kind = anomalyKindMeta(item.kind);
            const canOneOff = anomalyCanMarkOneOff(item);
            return `<div class="list-group-item d-flex flex-wrap justify-content-between align-items-start gap-2" data-anomaly-id="${escapeForAttr(item.id)}">
                <div style="min-width:0;">
                    <span class="badge ${kind.badge} me-2">${esc(kind.label)}</span><span class="text-muted small">${esc(Fmt.date(item.date))}</span>
                    <div>${serverTextHtml(item.detail)}</div>
                </div>
                <div class="d-flex gap-1 flex-shrink-0">
                    ${canOneOff ? `<button type="button" class="btn btn-sm btn-outline-secondary sp-anom-oneoff" data-anomaly-id="${escapeForAttr(item.id)}"><i class="bi bi-flag me-1"></i>${esc(anomalyOneOffLabel(item))}</button>` : ''}
                    <button type="button" class="btn btn-sm btn-outline-secondary sp-anom-dismiss" data-anomaly-id="${escapeForAttr(item.id)}"><i class="bi bi-check2 me-1"></i>Dismiss</button>
                </div>
            </div>`;
        }).join('') + '</div>';
    } catch (err) {
        body.innerHTML = `<div class="card-body">${cardErrorHtml('unusual charges', err, () => loadSpAnomalies())}</div>`;
    }
}
window.loadSpAnomalies = loadSpAnomalies;

async function _spAnomalyAction(button) {
    const id = button.dataset.anomalyId;
    const item = (window._spAnomalies || []).find(i => i.id === id);
    if (!item) return;
    button.disabled = true;
    try {
        if (button.classList.contains('sp-anom-oneoff')) {
            for (const txId of anomalyOneOffIds(item)) await window.apiClient.setSpendingOneOff(txId, true);
            notify('Marked as one-off. It still counts in your totals but no longer in normal spending.', 'success');
            // One-offs change the comparison, the tiers and which charges look unusual.
            await Promise.all([loadSpAnomalies(), loadSpCompare(), loadSpTiers()]);
        } else {
            await setFindingStatus(id, 'checked', { note: 'Dismissed from Spending › Analytics' });
            await loadSpAnomalies();
        }
    } catch (err) {
        button.disabled = false;
        notify('Could not save: ' + errText(err), 'danger');
    }
}

async function loadSpTiers() {
    const canvas = document.getElementById('spTierChartCanvas');
    const errEl = document.getElementById('spTierChartError');
    const legend = document.getElementById('spTierLegend');
    const top = document.getElementById('spTierTop');
    if (!canvas) return;
    if (errEl) errEl.style.display = 'none';
    canvas.style.display = '';
    try {
        const tiers = await window.apiClient.getSpendingTiers(12);
        const model = tierChartModel(tiers);
        if (_spTierChartInstance) { _spTierChartInstance.destroy(); _spTierChartInstance = null; }
        if (legend) {
            legend.innerHTML = CC_TIERS.map(t => `<span><span class="pfm-swatch" style="background:var(${CC_TIER_COLOR[t]});" aria-hidden="true"></span> ${esc(CC_TIER_LABEL[t])}</span>`).join('')
                + '<span class="text-muted">A month with no imported statement has no bar.</span>';
        }
        if (!model.hasData) {
            canvas.style.display = 'none';
            if (errEl) { errEl.className = 'text-muted small'; errEl.textContent = 'No imported statements yet.'; errEl.style.display = ''; }
            if (top) top.innerHTML = '';
            return;
        }
        _spTierChartInstance = new Chart(canvas, {
            type: 'bar',
            data: {
                labels: model.labels,
                datasets: model.datasets.map(ds => ({
                    label: ds.label,
                    data: ds.data,
                    backgroundColor: cssVar(ds.cssVar),
                    stack: 'tiers',
                })),
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false }, tooltip: { callbacks: chartEurTooltip } },
                scales: {
                    x: { stacked: true },
                    y: { stacked: true, beginAtZero: true, ticks: { callback: v => Fmt.money(v, 'EUR', 0) } },
                },
            },
        });
        const topModel = tierTopModel(tiers);
        if (top) {
            top.innerHTML = topModel ? `<div class="fw-semibold mb-1">Top categories in ${esc(monthKeyLabel(topModel.month))}${topModel.inProgress ? ' (so far)' : ''}</div>
                <div class="row g-2">${topModel.columns.map(c => `
                    <div class="col-6 col-md-3">
                        <div><span class="pfm-swatch" style="background:var(${CC_TIER_COLOR[c.tier]});" aria-hidden="true"></span> ${esc(c.label)} <span class="text-muted">${esc(ccMoney(c.amount))}</span></div>
                        ${c.items.length ? '<ul class="list-unstyled mb-0 text-muted">' + c.items.map(i => `<li>${esc(i.name)} ${esc(ccMoney(i.amount))}</li>`).join('') + '</ul>' : '<div class="text-muted">none</div>'}
                    </div>`).join('')}</div>` : '';
        }
    } catch (err) {
        if (_spTierChartInstance) { _spTierChartInstance.destroy(); _spTierChartInstance = null; }
        canvas.style.display = 'none';
        if (errEl) { errEl.className = ''; errEl.innerHTML = cardErrorHtml('the spending tiers', err, () => loadSpTiers()); errEl.style.display = ''; }
    }
}
window.loadSpTiers = loadSpTiers;

// ── Spending › To classify (uncategorised queue) ────────────────────────────

window._spQueue = { data: null, showAll: false };
const SP_QUEUE_SHOWN = 5;

function _renderSpQueue() {
    const body = document.getElementById('spQueueBody');
    const meta = document.getElementById('spQueueMeta');
    if (!body) return;
    const q = window._spQueue.data;
    const model = uncategorizedQueueModel(q);
    if (meta) meta.textContent = model.summary;
    if (model.empty) {
        body.innerHTML = '<div class="card-body text-muted small"><i class="bi bi-check-circle text-success me-1"></i>Nothing is waiting to be classified.</div>';
        return;
    }
    const shown = window._spQueue.showAll ? model.groups : model.groups.slice(0, SP_QUEUE_SHOWN);
    body.innerHTML = `<ul class="list-group list-group-flush">${shown.map(g => `
        <li class="list-group-item sp-queue-group" data-index="${g.index}">
            <div class="d-flex flex-wrap justify-content-between gap-1">
                <span class="fw-semibold text-break">${esc(g.merchant)} <span class="badge pfm-chip pfm-tag fw-normal">${esc(g.directionLabel)}</span></span>
                <span class="small text-nowrap">${g.count} row${g.count === 1 ? '' : 's'} &middot; ${esc(g.total)}</span>
            </div>
            <div class="small text-muted">${esc(g.range)}</div>
            ${g.samples.length ? `<ul class="small text-muted mb-2 ps-3">${g.samples.map(t => `<li class="text-break">${esc(t)}</li>`).join('')}</ul>` : ''}
            <div class="d-flex flex-wrap align-items-center gap-2">
                <input type="text" list="spCategoryList" class="form-control form-control-sm w-auto sp-queue-cat" data-index="${g.index}" placeholder="Category" aria-label="Category for ${escapeForAttr(g.merchant)}">
                <label class="pfm-check-line small mb-0">
                    <span class="pfm-check-hit"><input type="checkbox" class="form-check-input sp-queue-rule" id="spQueueRule${g.index}" data-index="${g.index}" ${g.pattern ? 'checked' : ''}></span>
                    <span>Also add a rule</span>
                </label>
                <input type="text" class="form-control form-control-sm w-auto sp-queue-pattern" data-index="${g.index}" value="${escapeForAttr(g.pattern)}" placeholder="Text to match" aria-label="Rule pattern" style="max-width:100%;${g.pattern ? '' : 'display:none;'}">
                <button type="button" class="btn btn-sm btn-primary sp-queue-apply" data-index="${g.index}">Apply</button>
            </div>
        </li>`).join('')}</ul>
        ${model.groups.length > SP_QUEUE_SHOWN ? `<div class="card-body py-2"><button type="button" class="btn btn-sm btn-link p-0" id="spQueueToggle">${window._spQueue.showAll ? 'Show fewer' : `Show all ${model.groups.length} groups`}</button></div>` : ''}
        ${model.hidden > 0 ? `<div class="card-body py-2 small text-muted">${model.hidden} more row${model.hidden === 1 ? '' : 's'} in smaller groups are not listed here.</div>` : ''}`;
}

async function loadSpUncategorized() {
    const body = document.getElementById('spQueueBody');
    if (!body) return;
    ccApplyHelpTitle('spQueueHelp', 'uncategorizedQueue');
    _wireSpQueue();
    try {
        window._spQueue.data = await window.apiClient.getUncategorizedQueue(20, 12);
        _renderSpQueue();
        if (window.initTooltips) window.initTooltips();
    } catch (err) {
        body.innerHTML = `<div class="card-body">${cardErrorHtml('the uncategorised queue', err, () => loadSpUncategorized())}</div>`;
    }
}
window.loadSpUncategorized = loadSpUncategorized;

async function _spQueueApply(button) {
    const index = parseInt(button.dataset.index, 10);
    const model = uncategorizedQueueModel(window._spQueue.data);
    const group = model.groups.find(g => g.index === index);
    const li = button.closest('.sp-queue-group');
    if (!group || !li) return;
    const result = classifyPayload(
        group,
        li.querySelector('.sp-queue-cat').value,
        li.querySelector('.sp-queue-rule').checked,
        li.querySelector('.sp-queue-pattern').value,
    );
    if (result.error) { notify(result.error, 'warning'); return; }
    button.disabled = true;
    try {
        const done = await window.apiClient.classifyUncategorizedGroup(result.payload);
        notify(classifyResultText(done), 'success');
        // the table, rules and the queue all change
        await _refreshSpendingData();
    } catch (err) {
        button.disabled = false;
        notify('Could not classify: ' + errText(err), 'danger');
    }
}

function _wireSpQueue() {
    const body = document.getElementById('spQueueBody');
    if (!body || body.dataset.wired) return;
    body.dataset.wired = '1';
    body.addEventListener('click', e => {
        const apply = e.target.closest('.sp-queue-apply');
        if (apply) { _spQueueApply(apply); return; }
        if (e.target.closest('#spQueueToggle')) {
            window._spQueue.showAll = !window._spQueue.showAll;
            _renderSpQueue();
        }
    });
    body.addEventListener('change', e => {
        if (!e.target.classList.contains('sp-queue-rule')) return;
        const pattern = e.target.closest('.sp-queue-group').querySelector('.sp-queue-pattern');
        pattern.style.display = e.target.checked ? '' : 'none';
    });
}

// ── Spending › Analytics: Year against last year ────────────────────────────

let _spYearChartInstance = null;

function _spYearDeltaTable(rows) {
    return `<div class="table-responsive"><table class="table table-sm mb-0 align-middle">
        <thead><tr><th class="ps-0">&nbsp;</th><th class="text-end">This year</th><th class="text-end">Last year</th><th class="text-end">Change</th><th class="text-end d-none d-sm-table-cell">Full last year</th></tr></thead>
        <tbody>${rows.map(r => `<tr>
            <td class="ps-0">${esc(r.label)}</td>
            <td class="text-end">${esc(r.thisText)}</td>
            <td class="text-end">${esc(r.previousText)}</td>
            <td class="text-end ${r.deltaClass}">${esc(r.deltaText)}</td>
            <td class="text-end d-none d-sm-table-cell text-muted">${esc(r.fullText)}</td>
        </tr>`).join('')}</tbody></table></div>`;
}

function _renderSpYear(data) {
    const body = document.getElementById('spYearBody');
    if (!body) return;
    const m = spendingYearModel(data);
    if (_spYearChartInstance) { _spYearChartInstance.destroy(); _spYearChartInstance = null; }
    const moverList = (title, list) => `<div class="col-12 col-md-6"><div class="fw-semibold small mb-1">${esc(title)}</div>
        ${list.length ? '<ul class="list-unstyled small mb-0">' + list.map(x => `<li class="d-flex justify-content-between gap-2"><span class="text-break">${esc(x.name)}</span><span class="text-nowrap ${x.deltaClass}">${esc(x.deltaText)} <span class="text-muted">${esc(x.pctText)}</span></span></li>`).join('') + '</ul>' : '<div class="small text-muted">none</div>'}</div>`;
    body.innerHTML = `
        ${m.warnings.length ? `<div class="alert alert-warning py-2 small"><ul class="mb-0 ps-3">${m.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
        <div class="small text-muted mb-2">${esc(m.note)}</div>
        ${m.compared ? _spYearDeltaTable(m.rows) : ''}
        <div class="small mt-2">Savings rate: ${esc(m.rateText)}</div>
        <div class="small text-muted">${esc(m.fullPrevious)}</div>
        ${m.oneOffText ? `<div class="small text-muted">${esc(m.oneOffText)}</div>` : ''}
        <div class="fw-semibold small mt-3 mb-1">Spending by month</div>
        <div class="pfm-chart" style="--pfm-chart-min:240px;"><canvas id="spYearChartCanvas"></canvas></div>
        <div id="spYearChartNote" class="small text-muted mt-1">A month with no imported statement has no bar: it is unknown, not zero.</div>
        ${m.compared ? `
        <div class="fw-semibold small mt-3 mb-1">By category</div>
        <div class="table-responsive"><table class="table table-sm mb-0 align-middle">
            <thead><tr><th class="ps-0">Category</th><th class="text-end">${esc(String(m.year))}</th><th class="text-end">${esc(String(m.previousYear))}</th><th class="text-end">Change</th><th class="text-end d-none d-sm-table-cell">Share</th></tr></thead>
            <tbody>${m.categories.map(c => `<tr>
                <td class="ps-0">${esc(spCategoryLabel(c.name))}</td>
                <td class="text-end">${esc(c.thisText)}</td>
                <td class="text-end">${esc(c.previousText)}</td>
                <td class="text-end ${c.deltaClass}">${esc(c.deltaText)} <span class="text-muted small">${esc(c.pctText)}</span></td>
                <td class="text-end d-none d-sm-table-cell text-muted">${esc(c.shareText)}</td>
            </tr>`).join('') || '<tr><td colspan="5" class="text-muted text-center py-2">No spending in the compared months.</td></tr>'}</tbody>
        </table></div>
        <div class="row g-3 mt-1">${moverList('Biggest increases', m.increases)}${moverList('Biggest decreases', m.decreases)}</div>
        <div class="fw-semibold small mt-3 mb-1">Top merchants</div>
        <div class="table-responsive"><table class="table table-sm mb-0 align-middle">
            <thead><tr><th class="ps-0">Merchant</th><th class="text-end">${esc(String(m.year))}</th><th class="text-end">${esc(String(m.previousYear))}</th></tr></thead>
            <tbody>${m.merchants.map(x => `<tr><td class="ps-0 text-break">${esc(x.name)}</td><td class="text-end">${esc(x.thisText)}</td><td class="text-end">${esc(x.previousText)}</td></tr>`).join('') || '<tr><td colspan="3" class="text-muted text-center py-2">none</td></tr>'}</tbody>
        </table></div>
        <div class="fw-semibold small mt-3 mb-1">One-off payments (counted in the totals)</div>
        ${m.oneOffs.length ? `<div class="table-responsive"><table class="table table-sm mb-0 align-middle">
            <tbody>${m.oneOffs.map(r => `<tr><td class="ps-0 text-nowrap">${esc(r.date)}</td><td class="text-break">${esc(r.description)}</td><td class="d-none d-sm-table-cell">${esc(r.category)}</td><td class="text-end">${esc(r.amount)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="small text-muted">none</div>'}` : ''}`;
    const canvas = document.getElementById('spYearChartCanvas');
    const note = document.getElementById('spYearChartNote');
    if (!canvas) return;
    if (!m.chart.hasData) {
        canvas.style.display = 'none';
        if (note) note.textContent = 'No imported statements in these two years.';
        return;
    }
    try {
        _spYearChartInstance = new Chart(canvas, {
            type: 'bar',
            data: {
                labels: m.chart.labels,
                datasets: [
                    { label: String(m.previousYear), data: m.chart.previousYear, backgroundColor: cssVar('--viz-neutral') },
                    { label: String(m.year), data: m.chart.thisYear, backgroundColor: cssVar('--viz-1') },
                ],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: true, position: 'top' }, tooltip: { callbacks: chartEurTooltip } },
                scales: { y: { beginAtZero: true, ticks: { callback: v => Fmt.money(v, 'EUR', 0) } } },
            },
        });
    } catch (err) {
        canvas.style.display = 'none';
        if (note) note.textContent = 'Chart unavailable: ' + err.message;
    }
}

async function loadSpYear() {
    const body = document.getElementById('spYearBody');
    const select = document.getElementById('spYearSelect');
    if (!body || !select) return;
    ccApplyHelpTitle('spYearHelp', 'spendingYear');
    if (!select.options.length) {
        const current = new Date().getFullYear();
        select.innerHTML = yearChoices(current).map(y => `<option value="${y}">${y}</option>`).join('');
    }
    if (!select.dataset.wired) {
        select.dataset.wired = '1';
        select.addEventListener('change', () => loadSpYear());
    }
    body.innerHTML = '<div class="pfm-loading"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</div>';
    try {
        _renderSpYear(await window.apiClient.getSpendingYear(parseInt(select.value, 10)));
        if (window.initTooltips) window.initTooltips();
    } catch (err) {
        body.innerHTML = cardErrorHtml('the year view', err, () => loadSpYear());
    }
}
window.loadSpYear = loadSpYear;

function loadSpCostControl() {
    ccApplyHelpTitle('spCmpHelp', 'costCompare');
    ccApplyHelpTitle('spAnomHelp', 'costAnomalies');
    ccApplyHelpTitle('spTierHelp', 'costTiers');
    ccApplyHelpTitle('spOneOffHelp', 'oneOff');
    _wireSpCostControl();
    // Independent cards: one failing must not blank the others.
    loadSpCompare();
    loadSpAnomalies();
    loadSpTiers();
    loadSpYear();
    if (window.initTooltips) window.initTooltips();
}
window.loadSpCostControl = loadSpCostControl;

function _wireSpCostControl() {
    const wire = (id, event, handler) => {
        const el = document.getElementById(id);
        if (el && !el.dataset.wired) {
            el.dataset.wired = '1';
            el.addEventListener(event, handler);
        }
    };
    wire('spCmpMonth', 'change', () => loadSpCompare());
    wire('spCmpBaseline', 'change', () => loadSpCompare());
    const setGroup = group => {
        window._spCmp.group = group;
        document.getElementById('spCmpGroupCategory')?.classList.toggle('active', group === 'category');
        document.getElementById('spCmpGroupMerchant')?.classList.toggle('active', group === 'merchant');
        loadSpCompare();
    };
    wire('spCmpGroupCategory', 'click', () => setGroup('category'));
    wire('spCmpGroupMerchant', 'click', () => setGroup('merchant'));
    const anom = document.getElementById('spAnomBody');
    if (anom && !anom.dataset.wired) {
        anom.dataset.wired = '1';
        anom.addEventListener('click', e => {
            const btn = e.target.closest('.sp-anom-oneoff, .sp-anom-dismiss');
            if (btn) _spAnomalyAction(btn);
        });
    }
}

// ── Spending › Transactions: one-off toggle, filter and bulk buttons ────────

function _wireSpOneOff() {
    const tbody = document.getElementById('spTxBody');
    if (tbody && !tbody.dataset.oneOffWired) {
        tbody.dataset.oneOffWired = '1';
        tbody.addEventListener('click', async e => {
            const btn = e.target.closest('.sp-oneoff-btn');
            if (!btn) return;
            const id = Number(btn.dataset.id);
            const row = (window._spendingAllRows || []).find(r => r.id === id);
            if (!row) return;
            btn.disabled = true;
            try {
                await window.apiClient.setSpendingOneOff(id, !row.one_off);
                await _fetchAndRenderSpendingTable();
            } catch (err) {
                btn.disabled = false;
                notify('Could not save: ' + errText(err), 'danger');
            }
        });
    }
    const filter = document.getElementById('spOneOffFilter');
    if (filter && !filter.dataset.wired) {
        filter.dataset.wired = '1';
        filter.addEventListener('change', () => {
            window._spTxState.page = 0;
            _fetchAndRenderSpendingTable();
        });
    }
    [['spBulkMarkOneOffBtn', true], ['spBulkUnmarkOneOffBtn', false]].forEach(([btnId, flag]) => {
        const btn = document.getElementById(btnId);
        if (!btn || btn.dataset.wired) return;
        btn.dataset.wired = '1';
        btn.addEventListener('click', async () => {
            const ids = _selectedSpendingIds();
            if (!ids.length) return;
            btn.disabled = true;
            let succeeded = 0, failed = 0;
            for (const id of ids) {
                try { await window.apiClient.setSpendingOneOff(id, flag); succeeded++; } catch (err) { failed++; }
            }
            await _refreshSpendingData();
            const status = document.getElementById('spBulkStatus');
            if (status) {
                status.className = failed > 0 ? 'small text-danger px-3 pt-2' : 'small text-success px-3 pt-2';
                status.textContent = failed > 0
                    ? `Updated ${succeeded} of ${ids.length} (${failed} failed).`
                    : `${succeeded} ${pluralWord(succeeded, 'row')} ${flag ? 'marked as one-off: still in your totals, left out of averages and baselines' : 'counted as normal spending again'}.`;
            }
            btn.disabled = false;
        });
    });
}

// ── Budget › Forecast tab ───────────────────────────────────────────────────

let _bgFcChartInstance = null;
window._bgFc = { data: null, showAllBills: false, planned: [], whatIf: null };

function _bgFcMonths() {
    const value = parseInt((document.getElementById('bgFcMonths') || {}).value, 10);
    return Number.isFinite(value) && value > 0 ? value : 12;
}

function _renderBgFcWarnings(fc) {
    const el = document.getElementById('bgFcWarnings');
    if (!el) return;
    const below = forecastBelowZeroText(fc);
    const warnings = (fc.warnings || []);
    el.innerHTML = (below ? `<div class="alert alert-danger py-2 small mb-2"><i class="bi bi-exclamation-triangle me-1"></i>${esc(below)}</div>` : '')
        + (warnings.length ? `<div class="alert alert-warning py-2 small mb-3"><ul class="mb-0 ps-3">${warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div>` : '');
}

function _renderBgFcFreshness(fc) {
    const el = document.getElementById('bgFcFreshness');
    if (!el) return;
    const accounts = forecastAccountsModel(fc);
    if (!accounts.length) {
        el.innerHTML = '<div class="small text-muted"><i class="bi bi-info-circle me-1"></i>No bank account yet. Import a statement on the Spending page.</div>';
        return;
    }
    el.innerHTML = '<div class="small text-muted mb-1">Bank data</div>' + accounts.map(a => `
        <div class="d-flex flex-wrap justify-content-between small border-bottom py-1">
            <span>${esc(a.name)} ${a.stale ? pfmTag('Stale', 'warn') : ''}</span>
            <span class="text-muted">${esc(a.text)} &middot; balance ${esc(a.balance)}${a.balanceDate ? ' (' + esc(a.balanceDate) + ')' : ''}</span>
        </div>`).join('');
}

function _renderBgFcThisMonth(fc) {
    const el = document.getElementById('bgFcThisMonth');
    if (!el) return;
    const m = forecastThisMonthModel(fc);
    el.innerHTML = `<div class="card">
        <div class="card-header py-2 d-flex justify-content-between align-items-center flex-wrap gap-1">
            <span class="fw-semibold small">This month${m.month ? ' (' + esc(monthKeyLabel(m.month)) + ')' : ''}</span>
            <span class="small text-muted">${m.through ? 'Data through ' + esc(m.through) : 'No data'}</span>
        </div>
        <div class="card-body py-2">
            ${m.banner ? `<div class="alert alert-secondary py-2 small mb-2"><i class="bi bi-info-circle me-1"></i>${esc(m.banner)}</div>` : ''}
            <div class="row g-2">
                ${m.lines.map(l => `<div class="col-6 col-md-3"><div class="small text-muted">${esc(l.label)}</div><div class="fw-bold ${l.missing ? 'text-muted' : (l.label === 'Projected net' ? m.netClass : '')}">${esc(l.text)}</div></div>`).join('')}
            </div>
            ${m.rangeText ? `<div class="small text-muted mt-2">${esc(m.rangeText)} ${ccHelpIcon('cashflowRange')}</div>` : ''}
        </div></div>`;
}

function _renderBgFcTable(fc) {
    const body = document.getElementById('bgFcTableBody');
    if (!body) return;
    const rows = forecastTableRows(fc);
    const extras = forecastPlannedColumns(fc);
    if (!rows.length) {
        body.innerHTML = '<tr><td colspan="9" class="text-center text-muted py-3">No months to project.</td></tr>';
        return;
    }
    body.innerHTML = rows.map((r, i) => `<tr${r.below ? ' class="table-danger"' : ''}>
        <td class="ps-3 text-nowrap">${esc(r.label)}${r.billCount ? `<div class="small text-muted" title="Known bills this month">${r.billCount} bill${r.billCount === 1 ? '' : 's'}</div>` : ''}</td>
        <td class="text-end">${esc(r.income)}</td>
        <td class="text-end">${esc(r.recurring)}</td>
        <td class="text-end">${esc(r.variable)}</td>
        <td class="text-end">${esc(r.savings)}</td>
        <td class="text-end ${extras[i].plannedClass}">${esc(extras[i].planned)}</td>
        <td class="text-end">${esc(extras[i].tax)}</td>
        <td class="text-end ${r.netClass}">${esc(r.net)}</td>
        <td class="text-end pe-3 ${r.below ? 'text-danger fw-bold' : ''}">${esc(r.balance)}${r.below ? ' <i class="bi bi-exclamation-triangle" title="Below zero"></i>' : ''}</td>
    </tr>`).join('');
}

function _renderBgFcBills(fc) {
    const body = document.getElementById('bgFcBillsBody');
    const toggle = document.getElementById('bgFcBillsToggle');
    if (!body) return;
    const model = forecastBillRows(fc, window._bgFc.showAllBills ? 0 : 15);
    body.innerHTML = model.rows.length ? model.rows.map(b => `<tr>
        <td class="ps-3">${esc(b.date)}</td>
        <td>${esc(b.merchant)}${b.savings ? ` ${pfmTag('Savings')}` : ''}${b.account ? `<div class="small text-muted">${esc(b.account)}</div>` : ''}</td>
        <td class="d-none d-sm-table-cell">${esc(b.cadence)}</td>
        <td class="text-end pe-3">${esc(b.amount)}</td>
    </tr>`).join('') : '<tr><td colspan="4" class="text-center text-muted py-3">No recurring charges are known yet.</td></tr>';
    if (toggle) {
        const total = (fc.known_bills || []).length;
        toggle.style.display = total > 15 ? '' : 'none';
        toggle.textContent = window._bgFc.showAllBills ? 'Show fewer' : `Show all ${total}`;
    }
}

function _renderBgFcChart(fc) {
    const canvas = document.getElementById('bgFcChartCanvas');
    const note = document.getElementById('bgFcChartNote');
    if (!canvas) return;
    if (_bgFcChartInstance) { _bgFcChartInstance.destroy(); _bgFcChartInstance = null; }
    const points = forecastBalancePoints(fc);
    const known = points.filter(p => p.value !== null);
    if (!known.length) {
        canvas.style.display = 'none';
        if (note) note.textContent = `Projected balance ${CC_NA}: it needs a stored bank balance and a baseline of complete months.`;
        return;
    }
    canvas.style.display = '';
    if (note) note.textContent = known.length < points.length ? 'Months without a balance are left as gaps: they are not available, not zero.' : '';
    const good = cssVar('--viz-1');
    const bad = cssVar('--viz-bad', '#b02a37');
    try {
        _bgFcChartInstance = new Chart(canvas, {
            type: 'line',
            data: {
                labels: points.map(p => p.label),
                datasets: [{
                    label: 'Projected balance',
                    data: points.map(p => p.value),
                    borderColor: good,
                    backgroundColor: good,
                    spanGaps: false,
                    tension: 0.1,
                    segment: { borderColor: ctx => ((ctx.p1.parsed.y < 0 || ctx.p0.parsed.y < 0) ? bad : good) },
                }],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false }, tooltip: { callbacks: chartEurTooltip } },
                scales: { y: { ticks: { callback: v => Fmt.money(v, 'EUR', 0) } } },
            },
        });
    } catch (err) {
        canvas.style.display = 'none';
        if (note) note.textContent = 'Chart unavailable: ' + err.message;
    }
}

function _renderBgFcAssumptions(fc) {
    const el = document.getElementById('bgFcAssumptions');
    if (!el) return;
    el.innerHTML = (fc.assumptions || []).map(a => `<li>${esc(a)}</li>`).join('')
        || '<li class="text-muted">No assumptions reported.</li>';
}

let _bgFcExtrasChart = null;

function _renderBgFcExtras(fc) {
    const canvas = document.getElementById('bgFcExtrasCanvas');
    const legend = document.getElementById('bgFcExtrasLegend');
    const note = document.getElementById('bgFcExtrasNote');
    if (!canvas) return;
    if (_bgFcExtrasChart) { _bgFcExtrasChart.destroy(); _bgFcExtrasChart = null; }
    const model = forecastExtrasModel(fc);
    if (legend) {
        legend.innerHTML = model.datasets.map(d => `<span><span class="pfm-swatch" style="background:var(${d.cssVar});" aria-hidden="true"></span> ${esc(d.label)}</span>`).join('');
    }
    if (!model.hasData) {
        canvas.style.display = 'none';
        if (note) note.textContent = 'No planned items or estimated tax fall in these months.';
        return;
    }
    canvas.style.display = '';
    if (note) note.textContent = 'Tax is an estimate from your allocator settings; planned items are the ones you entered above.';
    try {
        _bgFcExtrasChart = new Chart(canvas, {
            type: 'bar',
            data: {
                labels: model.labels,
                datasets: model.datasets.map(d => ({ label: d.label, data: d.data, backgroundColor: cssVar(d.cssVar), stack: 'extras' })),
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false }, tooltip: { callbacks: chartEurTooltip } },
                scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true, ticks: { callback: v => Fmt.money(v, 'EUR', 0) } } },
            },
        });
    } catch (err) {
        canvas.style.display = 'none';
        if (note) note.textContent = 'Chart unavailable: ' + err.message;
    }
}

function _renderBgFcTax(fc) {
    const body = document.getElementById('bgFcTaxBody');
    if (!body) return;
    const rows = forecastTaxRows(fc);
    body.innerHTML = rows.length ? rows.map(t => `<tr>
        <td class="ps-3">${esc(t.quarter)}</td>
        <td>${esc(t.due)}</td>
        <td class="text-end">${esc(t.amount)}</td>
        <td class="pe-3 small">${esc(t.basis)}</td>
    </tr>`).join('') : '<tr><td colspan="4" class="text-center text-muted py-3">No tax payment is estimated: tick your work-income merchants in Settings > Allocator, or switch the estimate on above.</td></tr>';
}

function _renderBgFcWhatIf(fc) {
    const el = document.getElementById('bgWiResult');
    if (!el) return;
    if (!window._bgFc.whatIf) { el.innerHTML = ''; return; }
    const m = forecastWhatIfModel(fc);
    el.innerHTML = m
        ? `<div class="alert alert-${m.tone} py-2 mb-0"><i class="bi bi-lightbulb me-1"></i>${esc(m.text)} <span class="text-muted">Nothing is saved.</span></div>`
        : `<div class="text-muted">What-if ${CC_NA}.</div>`;
}

function _renderBgPlanned(fc) {
    const body = document.getElementById('bgPlanBody');
    if (!body) return;
    // Rows waiting for Undo stay out (isPendingDelete, pfm_core.js).
    const rows = plannedItemsModel(withoutPendingDeletes('planned-item', window._bgFc.planned), fc);
    if (!rows.length) {
        body.innerHTML = '<tr><td colspan="6" class="text-center text-muted py-3">Nothing planned. Add a one-off expense or income you know is coming (a trip, a repair, a bonus).</td></tr>';
        return;
    }
    body.innerHTML = rows.map(r => `<tr${r.overdue ? ' class="table-warning"' : ''}${r.done ? ' style="opacity:.6;"' : ''}>
        <td class="ps-3 text-nowrap">${esc(r.dateText)}</td>
        <td class="text-break">${esc(r.description)}${r.notes ? `<div class="small text-muted">${esc(r.notes)}</div>` : ''}</td>
        <td class="d-none d-sm-table-cell">${esc(r.kindLabel)}</td>
        <td class="text-end text-nowrap ${r.amountClass}">${esc(r.amountText)}</td>
        <td>${r.status ? pfmTag(r.status.label, r.status.tone) : ''}</td>
        <td class="pe-3 text-end text-nowrap">
            ${r.done ? '' : `<button type="button" class="btn btn-sm btn-link p-0 me-2 bg-plan-done" data-id="${Number(r.id)}" title="Mark done (it is now in your statements)" aria-label="Mark ${esc(r.description)} done"><i class="bi bi-check2-circle"></i></button>`}
            <button type="button" class="btn btn-sm btn-link p-0 me-2 bg-plan-edit" data-id="${Number(r.id)}" title="Edit" aria-label="Edit ${esc(r.description)}"><i class="bi bi-pencil"></i></button>
            <button type="button" class="btn btn-sm btn-link p-0 text-danger bg-plan-delete" data-id="${Number(r.id)}" title="Delete" aria-label="Delete ${esc(r.description)}"><i class="bi bi-trash"></i></button>
        </td>
    </tr>`).join('');
}

function _bgPlanStatus(text, tone) {
    const el = document.getElementById('bgPlanStatus');
    if (!el) return;
    el.className = 'small mb-2 text-' + (tone || 'muted');
    el.textContent = text;
}

function _bgPlanResetForm() {
    const form = document.getElementById('bgPlanForm');
    if (form) form.reset();
    const id = document.getElementById('bgPlanEditId');
    if (id) id.value = '';
    const submit = document.getElementById('bgPlanSubmit');
    if (submit) submit.textContent = 'Add';
    const cancel = document.getElementById('bgPlanCancel');
    if (cancel) cancel.style.display = 'none';
}

async function _bgPlanSubmit(e) {
    e.preventDefault();
    const result = plannedFormPayload({
        date: document.getElementById('bgPlanDate').value,
        description: document.getElementById('bgPlanDesc').value,
        amount: document.getElementById('bgPlanAmount').value,
        kind: document.getElementById('bgPlanKind').value,
    });
    if (result.error) { _bgPlanStatus(result.error, 'danger'); return; }
    const editId = document.getElementById('bgPlanEditId').value;
    try {
        if (editId) await window.apiClient.updatePlannedItem(Number(editId), result.payload);
        else await window.apiClient.createPlannedItem(result.payload);
        _bgPlanResetForm();
        _bgPlanStatus('');
        await loadCashflowForecast();
        notify(editId ? 'Saved the planned item.' : 'Added the planned item.', 'success');
    } catch (err) {
        _bgPlanStatus(`Couldn't save the planned item: ${errText(err)}.`, 'danger');
    }
}

async function _bgPlanAction(button) {
    const id = Number(button.dataset.id);
    const item = (window._bgFc.planned || []).find(i => i.id === id);
    if (!item) return;
    try {
        if (button.classList.contains('bg-plan-done')) {
            await window.apiClient.updatePlannedItem(id, { done: true });
            _bgPlanStatus('Marked done: it no longer enters the forecast.', 'success');
            await loadCashflowForecast();
        } else if (button.classList.contains('bg-plan-delete')) {
            deferredDeleteRow(button, {
                label: undoLabel(`planned item "${item.description}"`, [Fmt.date(item.date)]),
                kind: 'planned-item',
                key: id,
                commit: () => window.apiClient.deletePlannedItem(id),
                onCommitted: () => loadCashflowForecast(),
            });
        } else if (button.classList.contains('bg-plan-edit')) {
            document.getElementById('bgPlanEditId').value = String(id);
            document.getElementById('bgPlanDate').value = item.date;
            document.getElementById('bgPlanDesc').value = item.description;
            document.getElementById('bgPlanAmount').value = String(Math.abs(item.amount));
            document.getElementById('bgPlanKind').value = item.kind;
            document.getElementById('bgPlanSubmit').textContent = 'Save';
            document.getElementById('bgPlanCancel').style.display = '';
            _bgPlanStatus('Editing: change the fields and save.', 'muted');
        }
    } catch (err) {
        _bgPlanStatus(err.message, 'danger');
    }
}

async function loadCashflowForecast() {
    const status = document.getElementById('bgFcStatus');
    if (!document.getElementById('bgPaneForecast')) return;
    ccApplyHelpTitle('bgFcHelp', 'cashflowForecast');
    ccApplyHelpTitle('bgFcBalanceHelp', 'cashflowForecast');
    ccApplyHelpTitle('bgFcPlannedHelp', 'plannedItems');
    ccApplyHelpTitle('bgFcWhatIfHelp', 'forecastWhatIf');
    ccApplyHelpTitle('bgFcTaxHelp', 'forecastTax');
    if (status) { status.className = 'small text-muted mb-2'; status.textContent = 'Loading…'; }
    try {
        const includeTax = !document.getElementById('bgFcIncludeTax') || document.getElementById('bgFcIncludeTax').checked;
        const [fc, planned] = await Promise.all([
            window.apiClient.getCashflowForecast(_bgFcMonths(), window._bgFc.whatIf, includeTax),
            window.apiClient.getPlannedItems(true),
        ]);
        window._bgFc.data = fc;
        window._bgFc.planned = planned;
        window._bgFc.showAllBills = false;
        if (status) status.textContent = `As of ${Fmt.date(fc.as_of)}${fc.data_through ? ' · bank data through ' + Fmt.date(fc.data_through) : ' · no bank data'}.`;
        _renderBgFcWarnings(fc);
        _renderBgFcFreshness(fc);
        _renderBgFcThisMonth(fc);
        _renderBgPlanned(fc);
        _renderBgFcWhatIf(fc);
        _renderBgFcChart(fc);
        _renderBgFcExtras(fc);
        _renderBgFcTax(fc);
        _renderBgFcTable(fc);
        _renderBgFcBills(fc);
        _renderBgFcAssumptions(fc);
        if (window.initTooltips) window.initTooltips();
    } catch (err) {
        // a rejected what-if must not break every later reload
        window._bgFc.whatIf = null;
        if (status) { status.className = 'mb-2'; status.innerHTML = cardErrorHtml('the cash-flow forecast', err, 'loadCashflowForecast'); }
    }
}
window.loadCashflowForecast = loadCashflowForecast;

function _wireBgForecast() {
    const tab = document.getElementById('bgTabBtnForecast');
    if (tab && !tab.dataset.wired) {
        tab.dataset.wired = '1';
        tab.addEventListener('shown.bs.tab', () => loadCashflowForecast());
    }
    const months = document.getElementById('bgFcMonths');
    if (months && !months.dataset.wired) {
        months.dataset.wired = '1';
        months.addEventListener('change', () => loadCashflowForecast());
    }
    const refresh = document.getElementById('bgFcRefresh');
    if (refresh && !refresh.dataset.wired) {
        refresh.dataset.wired = '1';
        refresh.addEventListener('click', () => loadCashflowForecast());
    }
    const wire = (id, event, handler) => {
        const el = document.getElementById(id);
        if (el && !el.dataset.wired) {
            el.dataset.wired = '1';
            el.addEventListener(event, handler);
        }
    };
    wire('bgFcIncludeTax', 'change', () => loadCashflowForecast());
    wire('bgPlanForm', 'submit', _bgPlanSubmit);
    wire('bgPlanCancel', 'click', () => { _bgPlanResetForm(); _bgPlanStatus('', 'muted'); });
    wire('bgPlanBody', 'click', e => {
        const btn = e.target.closest('.bg-plan-done, .bg-plan-edit, .bg-plan-delete');
        if (btn) _bgPlanAction(btn);
    });
    wire('bgWhatIfForm', 'submit', e => {
        e.preventDefault();
        const result = forecastWhatIfParams({
            amount: document.getElementById('bgWiAmount').value,
            month: document.getElementById('bgWiMonth').value,
            kind: document.getElementById('bgWiKind').value,
        });
        const out = document.getElementById('bgWiResult');
        if (result.error) { if (out) out.innerHTML = `<div class="text-danger">${esc(result.error)}</div>`; return; }
        window._bgFc.whatIf = result.params;
        loadCashflowForecast();
    });
    wire('bgWiClear', 'click', () => {
        window._bgFc.whatIf = null;
        const form = document.getElementById('bgWhatIfForm');
        if (form) form.reset();
        loadCashflowForecast();
    });
    const toggle = document.getElementById('bgFcBillsToggle');
    if (toggle && !toggle.dataset.wired) {
        toggle.dataset.wired = '1';
        toggle.addEventListener('click', () => {
            window._bgFc.showAllBills = !window._bgFc.showAllBills;
            if (window._bgFc.data) _renderBgFcBills(window._bgFc.data);
        });
    }
}

// ── Dashboard card ─────────────────────────────────────────────────────────

/**
 * Compact current-month planned-vs-actual bars on the Dashboard.
 *
 * Best-effort and self-hiding, like the Bank Accounts and Spending cards: no
 * active budget, no card, no error.
 */
async function loadDashboardBudget() {
    const card = document.getElementById('dashBudgetCard');
    const area = document.getElementById('dashBudgetArea');
    if (!card || !area) return;
    let summary;
    try {
        summary = await window.apiClient.getBudgetSummary();
    } catch (err) {
        // A hidden card would read as "no budget": say it failed.
        card.style.display = '';
        if (area) area.innerHTML = cardErrorHtml('the budget', err, 'loadDashboardBudget');
        return;
    }
    if (!summary) {
        card.style.display = 'none';
        return;
    }
    const sections = BG_SECTION_ORDER
        .map(key => summary.sections.find(s => s.key === key))
        .filter(s => s && (s.planned_total > 0 || s.actual_total > 0));
    if (!sections.length) {
        card.style.display = 'none';
        return;
    }
    card.style.display = '';
    const nameEl = document.getElementById('dashBudgetName');
    if (nameEl) nameEl.textContent = summary.budget_name;
    // Nothing imported for this month yet: show the plan, but don't dress a
    // missing statement up as a favourable variance.
    const noActivity = budgetMonthsWithoutActivity(summary).length > 0;
    // One pace line, only when the backend has one: it exists for the month in
    // progress once something is imported, and not under the no-activity rule.
    const spendingSection = summary.sections.find(s => s.key === 'spending');
    const dashPace = noActivity ? null : paceMeta(spendingSection && spendingSection.pace);
    const dashPaceHtml = dashPace
        ? `<div class="small border-top pt-2 mt-2"><span class="badge ${dashPace.badge} me-1">${esc(dashPace.label)}</span>Spending: ${esc(dashPace.text)}</div>`
        : '';
    area.innerHTML = sections.map(section => `
        <div class="mb-2">
            <div class="d-flex justify-content-between small">
                <span>${esc(section.label)}</span>
                <span>${_bgEur(section.actual_total)} / ${_bgEur(section.planned_total)} ${noActivity ? '' : _bgVarianceCell(section.variance_eur, section.favourable)}</span>
            </div>
            ${_bgProgressBar(section.planned_total, section.actual_total, section.favourable_when_under)}
        </div>`).join('') + dashPaceHtml + (noActivity ? `
        <div class="small text-muted border-top pt-2 mt-2">
            <i class="bi bi-info-circle me-1"></i>Nothing imported for this month yet — actuals will fill in once you import a statement.
        </div>` : `
        <div class="d-flex justify-content-between small border-top pt-2 mt-2">
            <span class="fw-semibold">Net this month</span>
            <span>${_bgEur(summary.net.actual_total)} vs ${_bgEur(summary.net.planned_total)} planned</span>
        </div>`);
}
window.loadDashboardBudget = loadDashboardBudget;

