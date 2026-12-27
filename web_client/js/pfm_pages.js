// pfm_pages.js — part of the portfolio_debug.js split.
// Pages: page/nav/auth managers, dashboard, transactions, assets, holdings, help/resources.
// Classic script (no build step): these files share one global scope
// and MUST load in this order: pfm_core, pfm_pages, pfm_analytics,
// then the feature files (pfm_features … pfm_palette). See index.html.

// Dashboard Top Positions state + rendering. _dashHoldingsAll backs the KPIs,
// donut and the table when broker=all; _dashTopHoldings backs the table when a
// broker filter is active (separate per-broker fetch).
let _dashHoldingsAll = [];
let _dashTopHoldings = [];

function renderDashTopPositions() {
    const cfg = window.PREFS.dashTopPositions || { n: 5, type: 'all', broker: 'all', sort: 'value' };
    const body = document.querySelector('#dashTopPositionsTable tbody');
    if (!body) return;

    // Right column shows € gain/loss for the "total" sorts, otherwise % gain/loss.
    const isTotal = cfg.sort === 'gain_total' || cfg.sort === 'loss_total';
    const hdr = document.getElementById('dashTopPnlHeader');
    if (hdr) hdr.textContent = isTotal ? 'Gain/loss €' : 'Gain/loss %';

    const rows = topPositions(_dashTopHoldings, { n: cfg.n, type: cfg.type, sort: cfg.sort });
    if (rows.length === 0) {
        body.innerHTML = '<tr><td colspan="5" class="text-center text-muted ps-3 py-3">No positions match this filter.</td></tr>';
        return;
    }
    // Weight is against the whole invested portfolio (all brokers), so the
    // number means the same thing whatever filter the table is showing.
    const investedTotal = _dashHoldingsAll
        .filter(h => parseFloat(h.quantity || 0) > 0)
        .reduce((s, h) => s + parseFloat(h.total_value_eur || h.total_value || 0), 0);
    const maxWeight = Math.max(...rows.map(h => parseFloat(h.total_value_eur || h.total_value || 0)), 1) / (investedTotal || 1);
    body.innerHTML = rows.map(h => {
        const valEur = parseFloat(h.total_value_eur || h.total_value || 0);
        const pnlPct = parseFloat(h.pnl_pct || 0);
        const pnlAmt = parseFloat(h.pnl_amount || 0);
        const metric = isTotal ? pnlAmt : pnlPct;
        const cls = metric >= 0 ? 'text-success' : 'text-danger';
        // Signed with the true minus (The One Minus Rule).
        const txt = isTotal ? Fmt.signed(metric, 2, { plus: true }) : Fmt.pct(metric, 2, { plus: true });
        const name = h.name || h.symbol || '';
        return `
        <tr>
            <td class="ps-3 dash-pos-name">
                <div class="fw-semibold text-truncate" title="${esc(name)}">${esc(name)}</div>
                <div class="small text-muted">${esc(h.symbol || '')} ${assetLinks(h.symbol, name)}</div>
            </td>
            <td class="d-none d-sm-table-cell"><span class="d-inline-flex align-items-center gap-1 small"><span class="pfm-swatch" style="background:${vizTypeColor(h.asset_type)}"></span>${esc(vizTypeLabel(h.asset_type))}</span></td>
            <td class="text-end" title="${esc(fmtEurCents(valEur))}">${Fmt.amt(esc(fmtEurWhole(valEur)))}</td>
            <td class="text-end d-none d-sm-table-cell">${investedTotal > 0 ? `<span class="pfm-weight"><span class="small">${(valEur / investedTotal * 100).toFixed(1)}%</span><span class="pfm-weight-bar"><span style="width:${Math.min(100, (valEur / investedTotal) / maxWeight * 100).toFixed(0)}%"></span></span></span>` : '—'}</td>
            <td class="text-end pe-3 ${cls} fw-semibold">${txt}</td>
        </tr>`;
    }).join('');
}

// Re-fetch the table's backing data if a broker filter is active, else reuse
// the all-broker holdings; then render.
async function refreshDashTopHoldings() {
    const cfg = window.PREFS.dashTopPositions || {};
    if (cfg.broker && cfg.broker !== 'all') {
        const data = await window.apiClient.getHoldings(cfg.broker);
        _dashTopHoldings = (data && data.holdings) || [];
    } else {
        _dashTopHoldings = _dashHoldingsAll;
    }
    renderDashTopPositions();
}

// The Dashboard's bridge from Total value to net worth, from figures already
// loaded: positions + cash = total value; + deposits, property and other
// assets − loans = net worth (GET /networth adds up to its net_worth_eur).
// A difference in how cash is counted (the balance sheet leaves out broker
// ledger cash it cannot trust) is a named term, so the line always adds up.
// null when net worth is unknown. Pure.
function dashNetWorthBridge({ positions, cash, networth }) {
    const nw = networth || {};
    const num = k => { const v = parseFloat(nw[k]); return Number.isFinite(v) ? v : 0; };
    const netWorth = parseFloat(nw.net_worth_eur);
    const a = parseFloat(positions), b = parseFloat(cash);
    if (!Number.isFinite(netWorth) || !Number.isFinite(a) || !Number.isFinite(b)) return null;
    const r2 = v => Math.round(v * 100) / 100;
    const total = r2(a + b);
    const deposits = num('deposits_eur');
    const other = r2(deposits + num('manual_assets_eur'));
    const debts = r2(num('loans_eur') + num('manual_liabilities_eur'));
    const diff = r2(netWorth - (total + other - debts));
    return {
        positions: r2(a), cash: r2(b), total, other, hasDeposits: Math.abs(deposits) >= 0.5,
        debts, adjust: Math.abs(diff) >= 1 ? diff : 0, netWorth: r2(netWorth),
    };
}
window.dashNetWorthBridge = dashNetWorthBridge;

// The bridge as one line of words (money already formatted by fmt). Pure.
function dashNetWorthBridgeText(br, fmt) {
    if (!br) return '';
    const f = fmt || (v => String(v));
    let out = `Positions ${f(br.positions)} + cash ${f(br.cash)} = total value ${f(br.total)}`;
    const tail = [];
    if (Math.abs(br.other) >= 0.5) tail.push(`+ ${br.hasDeposits ? 'deposits, property and other assets' : 'property and other assets'} ${f(br.other)}`);
    if (Math.abs(br.debts) >= 0.5) tail.push(`− loans ${f(br.debts)}`);
    if (br.adjust > 0) tail.push(`+ cash counted only in net worth ${f(br.adjust)}`);
    if (br.adjust < 0) tail.push(`− cash net worth leaves out ${f(-br.adjust)}`);
    out += `; ${tail.length ? tail.join(' ') + ' ' : ''}= net worth ${f(br.netWorth)}`;
    return out;
}
window.dashNetWorthBridgeText = dashNetWorthBridgeText;

function renderDashBridge(br) {
    const node = document.getElementById('dashBridge');
    if (!node) return;
    if (!br) { node.hidden = true; node.innerHTML = ''; dashReserveEnd('dashBridge'); return; }
    // Money goes through Fmt.amt so privacy mode blurs it.
    const parts = [];
    const html = dashNetWorthBridgeText(br, v => { parts.push(v); return `\u0000${parts.length - 1}\u0000`; });
    node.innerHTML = esc(html).replace(/\u0000(\d+)\u0000/g, (m, i) => Fmt.amt(esc(fmtEurWhole(parts[+i]))));
    node.hidden = false;
    dashReserveEnd('dashBridge');
}
window.renderDashBridge = renderDashBridge;

// Try again on a Dashboard tile or table: reload the whole page's figures.
window.pfmReloadDashboard = () => window.pageManager && window.pageManager.loadDashboardPage();

/**
 * One part of the Dashboard summary as {ok, error, data}. When the whole
 * call failed (`s` is {ok: false, e}) every part carries that reason, so
 * each group shows "didn't load" rather than "nothing to show". Pure.
 */
function dashSummaryPart(s, name) {
    if (!s || !s.ok) return { ok: false, error: errText(s && s.e), data: null };
    const p = s.v && s.v.parts ? s.v.parts[name] : null;
    return p && typeof p === 'object' ? p : { ok: false, error: 'missing from the dashboard summary', data: null };
}
window.dashSummaryPart = dashSummaryPart;

/**
 * The words under the KPI tiles from the summary's kpis (pure): Invested's
 * "Worth €X now · N brokers" (money already formatted by fmt), Cash's
 * "N accounts · P% of total" and Open positions' "3 stock · 2 etf".
 */
function dashKpiSublines(k, fmt) {
    const f = fmt || (v => String(v));
    const kp = k || {};
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const invested = [];
    if (kp.positions_value !== null && kp.positions_value !== undefined && kp.open_positions) {
        invested.push(`Worth ${f(kp.positions_value)} now`);
    }
    if (kp.invested_brokers > 0) invested.push(plural(kp.invested_brokers, 'broker'));
    let cash = '';
    const cashFig = kp.cash || {};
    const totalFig = kp.total_value || {};
    if (cashFig.complete && kp.cash_accounts > 0) {
        const share = totalFig.complete && totalFig.value > 0
            ? ` · ${(cashFig.value / totalFig.value * 100).toFixed(0)}% of total` : '';
        cash = plural(kp.cash_accounts, 'account') + share;
    }
    let positions = '';
    if (kp.by_type && typeof kp.by_type === 'object') {
        const parts = Object.entries(kp.by_type).sort((a, b) => b[1] - a[1])
            .map(([t, n]) => `${n} ${vizTypeLabel(t).toLowerCase()}`);
        const n = kp.open_positions || 0;
        positions = parts.length ? parts.join(' · ') : (n === 1 ? '1 position' : n + ' positions');
    }
    return { invested, cash, positions };
}
window.dashKpiSublines = dashKpiSublines;

// The lead KPI tile's figure, chosen in Customize (stored with the layout,
// `lead`): Total value (the default), Net worth or Positions value.
const DASH_LEADS = {
    total_value: {
        label: 'Total value',
        help: 'Total value: current value of your invested positions plus all idle cash (brokerage cash and bank account balances), in EUR at live FX rates. Positions value (what the positions are worth now, the line under Invested and the first tile on Assets) plus Cash. Net Worth\'s Financial assets is larger: it also counts fixed deposits, pensions and account values held outside your positions.',
    },
    net_worth: {
        label: 'Net worth',
        help: 'Net worth: everything you own (positions, cash, deposits, property and other assets) minus loans and other debts, the same figure as the Net Worth page. The line under the bridge shows how Total value becomes net worth.',
    },
    positions_value: {
        label: 'Positions value',
        help: 'Positions value: what the positions you hold are worth now, in EUR at live FX rates, without cash. The same figure as the first tile on Assets.',
    },
};
window.DASH_LEADS = DASH_LEADS;

/** A stored lead choice, or 'total_value' when unset or unknown. Pure. */
function dashLeadResolve(value) {
    return Object.prototype.hasOwnProperty.call(DASH_LEADS, value) ? value : 'total_value';
}
window.dashLeadResolve = dashLeadResolve;

/**
 * The lead tile's figure from the summary (`v` of GET /dashboard/summary):
 * {key, label, help, fig}, fig as {value, complete, missing}. Net worth
 * needs the net worth part, Positions value the holdings. Pure.
 */
function dashLeadFigure(lead, v) {
    const key = dashLeadResolve(lead);
    const kp = (v && v.kpis) || {};
    const parts = (v && v.parts) || {};
    const ok = name => !!(parts[name] && parts[name].ok);
    let fig;
    if (key === 'net_worth') {
        const nw = v && v.bridge ? parseFloat(v.bridge.net_worth_eur) : NaN;
        fig = ok('networth') && Number.isFinite(nw)
            ? { value: nw, complete: true, missing: [] }
            : { value: null, complete: false, missing: ['net worth'] };
    } else if (key === 'positions_value') {
        fig = ok('holdings') && kp.positions_value !== null && kp.positions_value !== undefined
            ? { value: kp.positions_value, complete: true, missing: [] }
            : { value: null, complete: false, missing: ['holdings'] };
    } else {
        fig = kp.total_value || { value: null, complete: false, missing: [] };
    }
    return { key, label: DASH_LEADS[key].label, help: DASH_LEADS[key].help, fig };
}
window.dashLeadFigure = dashLeadFigure;

// Name the lead tile (label and its definition tooltip).
function _dashSetLeadLabel(lead) {
    const label = document.getElementById('dashLeadLabel');
    if (!label || label.dataset.lead === lead.key) return;
    label.dataset.lead = lead.key;
    label.textContent = lead.label;
    const tip = window.bootstrap && window.bootstrap.Tooltip && window.bootstrap.Tooltip.getInstance
        ? window.bootstrap.Tooltip.getInstance(label) : null;
    if (tip) tip.dispose();
    label.setAttribute('title', lead.help);
    label.removeAttribute('data-bs-original-title');
    if (window.initTooltips) window.initTooltips();
}

// The KPI tiles and the bridge from the Dashboard summary (s: {ok, v} or
// {ok: false, e}). A figure with a failed part shows a dash, a muted tile
// and the "incomplete" chip naming the part (DESIGN.md, "Missing figure");
// when the whole call failed the first tile carries the card error.
function renderDashKpis(s) {
    const el = id => document.getElementById(id);
    window._dashLastSummary = s;
    const k = s && s.ok && s.v ? (s.v.kpis || {}) : null;
    const none = { value: null, complete: false, missing: [] };
    const setKpiFigure = (id, subId, fig, what) => {
        const node = el(id);
        if (!node) return;
        const f = fig || none;
        const card = node.closest('.kpi-card');
        if (card) {
            card.classList.toggle('pfm-kpi-incomplete', !f.complete);
            if (!f.complete) delete card.dataset.tone;
        }
        if (f.complete) {
            node.textContent = fmtEurWhole(f.value);
            node.title = fmtEurCents(f.value);
            if (subId && el(subId)) el(subId).textContent = '';
        } else {
            node.textContent = '—';
            node.title = '';
            if (subId && el(subId) && k) el(subId).innerHTML = incompleteChipHtml(f.missing, what);
        }
    };
    if (!k) {
        ['totalValue', 'dashTotalCost', 'dashCash'].forEach(id => setKpiFigure(id, null, none));
        if (el('dashValueSub')) el('dashValueSub').innerHTML = cardErrorHtml('the key figures', s && s.e, 'pfmReloadDashboard', { tag: 'span' });
        ['dashInvestedBrokers', 'dashCashAccounts', 'totalTransactions'].forEach(id => { if (el(id)) el(id).textContent = ''; });
        if (el('totalGainLoss')) { el('totalGainLoss').textContent = 'Unrealised gain/loss —'; el('totalGainLoss').title = ''; }
        if (el('dashPnlPct')) el('dashPnlPct').textContent = '';
        if (el('totalAssets')) el('totalAssets').textContent = '—';
        renderDashBridge(null);
        return;
    }
    const holdingsOk = !!(s.v.parts && s.v.parts.holdings && s.v.parts.holdings.ok);
    const lead = dashLeadFigure(window.dashLeadCurrent ? window.dashLeadCurrent() : 'total_value', s.v);
    _dashSetLeadLabel(lead);
    setKpiFigure('totalValue', 'dashValueSub', lead.fig, lead.label);
    // Another lead keeps Total value one line down, so it is never lost.
    if (lead.key !== 'total_value' && lead.fig.complete && el('dashValueSub')) {
        el('dashValueSub').innerHTML = k.total_value && k.total_value.complete
            ? `Total value ${Fmt.amt(esc(fmtEurWhole(k.total_value.value)))}`
            : `Total value ${incompleteChipHtml(k.total_value ? k.total_value.missing : [], 'Total value')}`;
    }
    setKpiFigure('dashTotalCost', null, k.invested, 'Invested');
    setKpiFigure('dashCash', 'dashCashAccounts', k.cash, 'Cash');
    // Money goes through Fmt.amt so privacy mode blurs it.
    const subs = dashKpiSublines(k, v => `\u0000${v}\u0000`);
    const money = txt => esc(txt).replace(/\u0000([^\u0000]*)\u0000/g, (m, v) => Fmt.amt(esc(fmtEurWhole(parseFloat(v)))));
    if (el('dashInvestedBrokers')) {
        el('dashInvestedBrokers').innerHTML = holdingsOk ? subs.invested.map(money).join(' · ') : incompleteChipHtml(['holdings'], 'Invested');
    }
    if (el('dashCashAccounts') && k.cash && k.cash.complete) el('dashCashAccounts').textContent = subs.cash;
    renderDashBridge(k.total_value && k.total_value.complete && s.v.bridge ? dashNetWorthBridge({
        positions: k.positions_value, cash: k.cash.value, networth: s.v.bridge,
    }) : null);

    // Unrealised gain/loss on open positions — labelled, since its % differs
    // from the Return figure above (which includes realised gains).
    const pnl = k.pnl_eur;
    const hasPnl = pnl !== null && pnl !== undefined;
    if (el('totalGainLoss')) {
        el('totalGainLoss').textContent = hasPnl ? 'Unrealised gain/loss ' + pfmTrueMinus((pnl >= 0 ? '+' : '') + fmtEurWhole(pnl)) : 'Unrealised gain/loss —';
        el('totalGainLoss').title = hasPnl ? 'Unrealised gain/loss on the positions you still hold: ' + fmtEurWhole(pnl) : 'Holdings did not load';
    }
    if (el('dashPnlPct')) {
        const n = parseFloat(k.pnl_pct) || 0;
        el('dashPnlPct').textContent = hasPnl ? '(' + Fmt.pct(n, 2, { plus: true }) + ')' : '';
    }
    // The tile's tone follows its Return value, set by loadDashboardReturn
    // once that value exists (never on a dash).
    if (el('totalAssets')) el('totalAssets').textContent = holdingsOk ? String(k.open_positions) : '—';
    if (el('totalTransactions')) {
        if (holdingsOk) el('totalTransactions').textContent = subs.positions;
        else el('totalTransactions').innerHTML = cardErrorHtml('holdings', new Error(s.v.parts.holdings ? s.v.parts.holdings.error : ''), 'pfmReloadDashboard', { tag: 'span' });
    }
}
window.renderDashKpis = renderDashKpis;

// The Investments block: top positions, the allocation donut (with the
// summary's cash) and the Wealth projection preview, from GET /holdings.
async function loadDashboardInvestments() {
    const el = id => document.getElementById(id);
    const settle = p => Promise.resolve(p).then(v => ({ ok: true, v }), e => ({ ok: false, e }));
    const [hR, sR] = await Promise.all([
        settle(window.apiClient.getHoldings(null, { strict: true })),
        window._dashSummaryP || Promise.resolve({ ok: false, e: new Error('the dashboard summary did not run') }),
    ]);
    const holdings = (hR.ok && hR.v && hR.v.holdings) || [];
    const summary = (hR.ok && hR.v && hR.v.summary) || {};
    _dashHoldingsAll = holdings;
    // A partial cash figure is left out of the donut (the footer says so).
    const cashFig = sR.ok && sR.v && sR.v.kpis && sR.v.kpis.cash
        ? sR.v.kpis.cash : { value: null, complete: false, missing: ['the dashboard summary'] };

    // Wealth Simulator live preview (needs the positions' value).
    try {
        if (window.loadDashboardForecastPreview) {
            Promise.resolve(window.loadDashboardForecastPreview(hR.ok ? parseFloat(summary.total_value || 0) : null))
                .catch(e => console.error('Forecast preview failed:', e));
        }
    } catch (e) { console.error('Forecast preview failed:', e); }

    if (hR.ok) {
        await setupDashTopControls();
        await refreshDashTopHoldings();
    } else {
        const topBody = document.querySelector('#dashTopPositionsTable tbody');
        if (topBody) topBody.innerHTML = cardErrorRowHtml('your positions', hR.e, 'loadDashboardInvestments', 6);
    }

    const donutArea = el('dashDonutArea');
    if (donutArea && !hR.ok) {
        donutArea.innerHTML = cardErrorHtml('the allocation', hR.e, 'loadDashboardInvestments');
    } else if (donutArea) {
        const grouped = {};
        holdings.filter(h => parseFloat(h.quantity || 0) > 0).forEach(h => {
            const t = h.asset_type || 'other';
            grouped[t] = (grouped[t] || 0) + parseFloat(h.total_value_eur || h.total_value || 0);
        });
        // Uninvested cash is a real slice of the allocation, not just
        // a KPI — otherwise a cash-heavy portfolio looks 100% invested.
        if (cashFig.complete && cashFig.value > 0) grouped['cash'] = cashFig.value;
        const { slices } = donutSlices(Object.entries(grouped), 7);
        const items = slices.map(([type, value, folded]) => type === '__other__'
            ? { key: 'other', label: 'Other', value, color: vizTypeColor('other'), detail: folded.map(vizTypeLabel).join(', ') }
            : { key: type, label: vizTypeLabel(type), value, color: vizTypeColor(type) });
        // Without cash the slices would pass for the whole allocation.
        renderDonut(donutArea, items, {
            centerLabel: 'Total',
            emptyHtml: '<p class="text-muted small mb-0">No holdings data yet.</p>',
            footerHtml: cashFig.complete ? '' : `<div class="small text-muted mt-2">${incompleteChipHtml(cashFig.missing, 'The allocation')} Cash is left out.</div>`,
        });
    }

    // The table's refresh button reloads this block only.
    const refreshTopBtn = el('refreshTopPositions');
    if (refreshTopBtn && !refreshTopBtn._bound) {
        refreshTopBtn._bound = true;
        refreshTopBtn.addEventListener('click', () => loadDashboardInvestments());
    }
    initTooltips();
}
window.loadDashboardInvestments = loadDashboardInvestments;

// Recent activity: the last ten transactions. On a phone each row is a card
// (.pfm-cardtable): date and asset on the left, type and total on the right.
async function loadDashboardRecentActivity() {
    const tableBody = document.querySelector('#recentTransactionsTable tbody');
    if (!tableBody) return;
    let transactions;
    try {
        transactions = await window.apiClient.getTransactions(10, null, { strict: true });
    } catch (e) {
        tableBody.innerHTML = cardErrorRowHtml('recent transactions', e, 'loadDashboardRecentActivity', 6);
        return;
    }
    if (!transactions.length) {
        tableBody.innerHTML = '<tr><td colspan="6" class="text-center text-muted ps-3 py-3">No transactions yet.</td></tr>';
        return;
    }
    tableBody.innerHTML = transactions.slice(0, 10).map(tx => `
        <tr>
            <td class="ps-3 pfm-date pfm-m-c1 pfm-m-meta">${Fmt.date(tx.transaction_date)}</td>
            <td class="pfm-m-c1" style="max-width:200px;">${assetIdentityHtml(tx.name, tx.symbol, { stack: true, trunc: true })}</td>
            <td class="pfm-m-c2">${txTypeTag(tx.transaction_type)}</td>
            <td class="text-end d-none d-md-table-cell pfm-m-hide">${parseFloat(tx.quantity || 0).toLocaleString(Fmt.loc(), { maximumFractionDigits: 4 })}</td>
            <td class="text-end d-none d-md-table-cell pfm-m-hide">${fmtPrice(tx.price, tx.currency)}</td>
            <td class="text-end pe-3 text-nowrap pfm-m-c2">${Fmt.amt(fmtPrice(tx.total_amount, tx.currency))}</td>
        </tr>`).join('');
}
window.loadDashboardRecentActivity = loadDashboardRecentActivity;

// Populate the Type (from current holdings) and Broker (from portfolios) selects
// and apply saved values. Wire change handlers once.
async function setupDashTopControls() {
    const cfg = window.PREFS.dashTopPositions || { n: 5, type: 'all', broker: 'all', sort: 'value' };
    const elN = document.getElementById('dashTopN');
    const elType = document.getElementById('dashTopType');
    const elBroker = document.getElementById('dashTopBroker');
    const elSort = document.getElementById('dashTopSort');
    if (!elN || !elType || !elBroker || !elSort) return;

    // Type options from the asset types actually present.
    const types = [...new Set(_dashHoldingsAll
        .filter(h => parseFloat(h.quantity || 0) > 0)
        .map(h => h.asset_type || 'other'))].sort();
    elType.innerHTML = '<option value="all">All</option>' +
        types.map(t => `<option value="${esc(t)}">${esc(vizTypeLabel(t))}</option>`).join('');

    // Broker options from portfolios (fetch once — the select keeps its options
    // across dashboard re-visits since the page div is never destroyed).
    if (elBroker.options.length <= 1) {
        try {
            const ps = await window.apiClient.getPortfolios();
            const list = Array.isArray(ps) ? ps : (ps.portfolios || []);
            elBroker.innerHTML = '<option value="all">All</option>' +
                list.map(p => `<option value="${esc(String(p.id))}">${esc(p.name || '')}</option>`).join('');
        } catch (e) { /* keep just "All" */ }
    }

    // Apply saved values (fall back to defaults if an option no longer exists).
    elN.value = String(cfg.n);
    elType.value = [...elType.options].some(o => o.value === cfg.type) ? cfg.type : 'all';
    elBroker.value = [...elBroker.options].some(o => o.value === String(cfg.broker)) ? String(cfg.broker) : 'all';
    elSort.value = cfg.sort;

    // Wire once.
    const save = (patch, refetch) => {
        window.PREFS.dashTopPositions = Object.assign({}, window.PREFS.dashTopPositions, patch);
        savePrefs();
        if (refetch) refreshDashTopHoldings(); else renderDashTopPositions();
    };
    if (!elN._bound) { elN._bound = true; elN.addEventListener('change', () => save({ n: elN.value }, false)); }
    if (!elType._bound) { elType._bound = true; elType.addEventListener('change', () => save({ type: elType.value }, false)); }
    if (!elSort._bound) { elSort._bound = true; elSort.addEventListener('change', () => save({ sort: elSort.value }, false)); }
    if (!elBroker._bound) { elBroker._bound = true; elBroker.addEventListener('change', () => save({ broker: elBroker.value }, true)); }

    const gear = document.getElementById('dashTopConfigBtn');
    const panel = document.getElementById('dashTopControls');
    if (gear && panel && !gear._bound) {
        gear._bound = true;
        gear.addEventListener('click', () => {
            panel.style.display = panel.style.display === 'none' ? '' : 'none';
        });
    }
}

// Page Manager
// ---------------------------------------------------------------------------
function createPageManager() {
    return {
        hideLoadingSpinners: function() {
            const loadingElements = document.querySelectorAll('.loading, .spinner-border, [data-loading]');
            loadingElements.forEach(el => el.style.display = 'none');
        },

        loadAssetsPage: async function() {
            const tableBody = document.querySelector('#assetsPage tbody');
            if (tableBody) tableBody.innerHTML = '<tr><td colspan="9" class="text-center"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</td></tr>';
            // Force the "held anywhere" set to be recomputed on every full
            // page load (nav or refresh) — otherwise, once cached with a
            // specific portfolio filter selected, it never sees holdings
            // changes from imports/transactions made elsewhere.
            this._heldSymbolsGlobal = null;
            try {
                // Populate broker dropdown once
                const aPortFilter = document.getElementById('assetPortfolioFilter');
                if (aPortFilter && aPortFilter.options.length <= 1) {
                    try {
                        const portfolios = await window.apiClient.getPortfolios();
                        portfolios.forEach(p => {
                            const opt = document.createElement('option');
                            opt.value = p.id;
                            opt.textContent = p.name;
                            aPortFilter.appendChild(opt);
                        });
                        aPortFilter.onchange = () => this._loadHoldingsAndRender();
                    } catch (e) { /* non-fatal */ }
                }

                const assets = await window.apiClient.getAssets();
                this._assetsData = assets;
                this._assetSuggestions = assets
                    .filter(a => a.symbol)
                    .map(a => AssetSearch.enrich(a.symbol, a.name));

                // Wire filters once per page lifecycle
                const page = document.getElementById('assetsPage');
                if (page && !page.dataset.filtersWired) {
                    page.dataset.filtersWired = '1';
                    document.getElementById('assetTypeFilter')
                        ?.addEventListener('change', () => this._renderFilteredAssets());
                    document.getElementById('assetShowZeroHoldings')
                        ?.addEventListener('change', () => this._renderFilteredAssets());
                    document.getElementById('refreshAssets')
                        ?.addEventListener('click', () => this.loadAssetsPage());
                    document.getElementById('resolveTickersBtn')
                        ?.addEventListener('click', () => this._resolveTickersClick());
                    this._setupAssetAutocomplete();
                }

                await this._loadHoldingsAndRender();
                this.hideLoadingSpinners();
            } catch (error) {
                console.error('Error loading assets page:', error);
                if (tableBody) tableBody.innerHTML = cardErrorRowHtml('your assets', error, () => window.pageManager.loadAssetsPage(), 9);
                this.hideLoadingSpinners();
            }
        },

        // Fetches holdings for the selected portfolio (or the all-portfolios
        // aggregate when none is selected), updates the summary cards and the
        // rebalancing target rows, and — the first time it's needed —
        // computes the "held anywhere" symbol set the zero-holding toggle
        // filters against. Delegates to _renderFilteredAssets() for the
        // actual table render.
        _loadHoldingsAndRender: async function() {
            const tableBody = document.querySelector('#assetsPage tbody');
            const aPortFilter = document.getElementById('assetPortfolioFilter');
            const selectedPortfolioId = aPortFilter?.value || null;

            try {
                const data = await window.apiClient.getHoldings(selectedPortfolioId);
                const { holdings = [], summary = {} } = data;
                this._ownedHoldings = holdings;

                if (selectedPortfolioId === null) {
                    // The unfiltered call already is "held anywhere".
                    this._heldSymbolsGlobal = new Set(holdings.map(h => h.symbol));
                } else if (!this._heldSymbolsGlobal) {
                    const all = await window.apiClient.getHoldings(null);
                    this._heldSymbolsGlobal = new Set((all.holdings || []).map(h => h.symbol));
                }

                const fmt = (n) => n !== undefined ? parseFloat(n).toLocaleString(Fmt.loc(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
                const el = id => document.getElementById(id);
                // Totals are in EUR: whole euros with the sign, like every other KPI.
                if (el('holdingsTotalValue')) el('holdingsTotalValue').textContent = summary.total_value !== undefined ? fmtEurWhole(summary.total_value) : '—';
                if (el('holdingsTotalCost'))  el('holdingsTotalCost').textContent  = summary.total_cost !== undefined ? fmtEurWhole(summary.total_cost) : '—';

                const pnl = summary.total_pnl || 0;
                const pnlPct = summary.total_pnl_pct || 0;
                const pnlCard = el('holdingsPnlCard');
                const pnlEl = el('holdingsTotalPnl');
                if (pnlEl) pnlEl.textContent = `${pnl >= 0 ? '+' : ''}${fmtEurWhole(pnl)}`;
                if (el('holdingsTotalPnlPct')) el('holdingsTotalPnlPct').textContent = `${pnlPct >= 0 ? '+' : ''}${fmt(pnlPct)}% of invested`;
                // Neutral tile; only the signed figure takes the gain/loss colour.
                if (pnlCard) pnlCard.dataset.tone = pnl >= 0 ? 'pos' : 'neg';

                setupRebalanceTargets(holdings);

                await this._renderFilteredAssets();
            } catch (error) {
                console.error('Error loading holdings:', error);
                if (tableBody) tableBody.innerHTML = cardErrorRowHtml('your holdings', error, () => window.pageManager._loadHoldingsAndRender(), 9);
            }
        },

        _renderFilteredAssets: async function() {
            const tableBody = document.querySelector('#assetsPage tbody');
            if (!tableBody || !this._assetsData || !this._ownedHoldings) return;

            // One-time migration of the pre-tableState "holdingsSort" pref,
            // must run before the first makeSortableTable() call below seeds
            // a default.
            if (!window.PREFS.tableState || !window.PREFS.tableState.holdings) {
                const legacy = { value: { key: 'total_value_eur', dir: 'desc' }, pnl: { key: 'pnl_amount', dir: 'desc' }, pnlpct: { key: 'pnl_pct', dir: 'desc' }, name: { key: 'name', dir: 'asc' } }[window.PREFS.holdingsSort || 'value'];
                if (legacy) { if (!window.PREFS.tableState) window.PREFS.tableState = {}; window.PREFS.tableState.holdings = { sort: legacy, filters: {} }; }
            }

            const typeVal   = document.getElementById('assetTypeFilter')?.value || '';
            const searchVal = (document.getElementById('assetSearchInput')?.value || '').trim();
            const showZero  = document.getElementById('assetShowZeroHoldings')?.checked || false;

            const assetBySymbol = new Map(this._assetsData.map(a => [a.symbol, a]));
            const hideBelow = parseFloat(window.PREFS.hideBelowEur) || 0;
            const hVal = h => parseFloat(h.total_value_eur ?? h.total_value ?? 0) || 0;

            let ownedRows = this._ownedHoldings
                .filter(h => hideBelow <= 0 || hVal(h) >= hideBelow)
                .map(h => {
                    const a = assetBySymbol.get(h.symbol) || {};
                    return { ...h, exchange: a.exchange || '', auto_price: a.auto_price, id: a.id, owned: true };
                });

            let unownedRows = [];
            if (showZero) {
                const heldAnywhere = this._heldSymbolsGlobal || new Set();
                unownedRows = this._assetsData
                    .filter(a => !heldAnywhere.has(a.symbol))
                    .map(a => ({
                        ...a, quantity: null, avg_price: null, total_value: null,
                        total_value_eur: null, pnl_amount: null, pnl_pct: null, owned: false,
                    }));
            }

            let combined = ownedRows.concat(unownedRows);
            if (typeVal) combined = combined.filter(r => r.asset_type === typeVal);
            if (searchVal) {
                const matched = new Set(
                    AssetSearch.match(searchVal, this._assetSuggestions || [], this._assetsData.length)
                        .map(s => s.symbol)
                );
                const sq = searchVal.toLowerCase();
                combined = combined.filter(r =>
                    matched.has(r.symbol) || (r.exchange || '').toLowerCase().includes(sq)
                );
            }

            this._assetsRows = combined;
            const emptyMsg = '<tr><td colspan="9" class="text-center text-muted py-4">No assets match the current filters.</td></tr>';
            const fmt = (n) => (n !== undefined && n !== null) ? parseFloat(n).toLocaleString(Fmt.loc(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
            // Prices and values are in the asset's own currency; show its sign.
            const money = (n, cur) => (n !== undefined && n !== null) ? Fmt.money(parseFloat(n), cur || 'EUR', 2) : '—';
            const renderRow = (row) => {
                const pnlClass = (row.pnl_amount || 0) >= 0 ? 'text-success' : 'text-danger';
                const symArg = esc(JSON.stringify(row.symbol || ''));
                const nameArg = esc(JSON.stringify(row.name || ''));
                const dash = '<span class="text-muted">—</span>';
                const listing = assetListingText(row.exchange, row.currency);
                const idTitle = [row.name, row.symbol, listing].filter(Boolean).join(' · ');
                const manual = row.auto_price === false ? `<span class="${pfmTagClass('')} me-1" title="Manual price: the daily cron will not overwrite it">Manual</span>` : '';
                return `
                    <tr data-asset-id="${row.id}">
                        <td class="ps-3 pfm-m-c1 pfm-asset-cell" title="${esc(idTitle)}">${assetIdentityHtml(row.name, row.symbol, { stack: true })}</td>
                        <td class="pfm-m-c1" title="${esc(listing)}"><span class="d-inline-flex align-items-center gap-1 small text-nowrap"><span class="pfm-swatch" style="background:${vizTypeColor(row.asset_type)}"></span>${esc(vizTypeLabel(row.asset_type))}</span></td>
                        <td class="text-end pfm-m-hide">${row.owned ? parseFloat(row.quantity).toLocaleString(Fmt.loc(), { maximumFractionDigits: 4 }) : dash}</td>
                        <td class="text-end text-nowrap pfm-m-hide">${row.owned ? (row.cost_approximate ? '<span title="Approximate: a trade in another currency was converted without its trade-date exchange rate">≈ </span>' : '') + money(row.avg_price, row.currency) : dash}</td>
                        <td class="text-end text-nowrap pfm-m-hide">${manual}${row.current_price > 0 ? money(row.current_price, row.currency) : dash}<button type="button" class="btn btn-sm btn-link p-0 ms-1 align-baseline pfm-icon-link" title="Set a manual price for ${esc(row.name || row.symbol || '')}" onclick="setAssetPrice(${row.id}, ${symArg}, ${esc(JSON.stringify(row.currency || ''))})"><i class="bi bi-pencil-square" aria-hidden="true"></i></button></td>
                        <td class="text-end text-nowrap pfm-m-c2">${row.owned ? assetValueCellHtml(row) : dash}</td>
                        <td class="text-end text-nowrap pfm-m-c2 ${row.owned ? pnlClass : ''}">${row.owned ? Fmt.amt(esc(assetGainText(row.pnl_amount, row.currency))) : dash}</td>
                        <td class="text-end text-nowrap pfm-m-hide ${row.owned ? pnlClass : ''}">${row.owned ? (row.pnl_pct >= 0 ? '+' : '') + pfmTrueMinus(fmt(row.pnl_pct)) + '%' : dash}</td>
                        <td class="text-end pe-3 pfm-m-hide">${assetRowMenuHtml(row.symbol, row.name)}</td>
                    </tr>`;
            };
            this._assetsST = this._assetsST || makeSortableTable({
                table: document.getElementById('assetsTable'),
                // Same order as the thead (Exchange and currency live in the
                // Asset and Type cells' titles; the menu column has no key).
                columns: [
                    { key: 'name', type: 'text' }, { key: 'asset_type', type: 'text' },
                    { key: 'quantity', type: 'num' }, { key: 'avg_price', type: 'num' },
                    { key: 'current_price', type: 'num' }, { key: 'total_value_eur', type: 'num' },
                    { key: 'pnl_amount', type: 'num' }, { key: 'pnl_pct', type: 'num' },
                    { key: null },
                ],
                getRows: () => this._assetsRows,
                renderRows: (rows, tbody) => { tbody.innerHTML = rows.length ? rows.map(renderRow).join('') : emptyMsg; },
                prefsKey: 'holdings',
            });
            this._assetsST.refresh();
            initTooltips();
        },

        _resolveTickersClick: async function() {
            const btn = document.getElementById('resolveTickersBtn');
            if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>Finding tickers…'; }
            try {
                const result = await window.apiClient.resolveAssetTickers();
                const { scanned, resolved, failed } = result;
                if (scanned === 0) {
                    showToast('No ISIN assets without tickers found.', 'info');
                } else {
                    const msg = resolved.length
                        ? `Resolved ${resolved.length}/${scanned}: ${resolved.map(r => `${r.symbol} → ${r.ticker}`).join(', ')}.`
                          + (failed.length ? ` Could not resolve: ${failed.map(r => r.symbol).join(', ')}.` : '')
                        : `Scanned ${scanned} assets — none could be resolved via OpenFIGI.`;
                    showToast(msg, resolved.length ? 'success' : 'warning');
                    if (resolved.length) await this.loadAssetsPage();
                }
            } catch (e) {
                showToast('Ticker resolution failed: ' + e.message, 'danger');
            } finally {
                if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-magic me-1" aria-hidden="true"></i>Find tickers'; }
            }
        },

        _setupAssetAutocomplete: function() {
            const input   = document.getElementById('assetSearchInput');
            const suggest = document.getElementById('assetSuggest');
            if (!input || !suggest) return;
            const self = this;
            AssetSearch.buildAutocomplete(input, suggest, {
                getSuggestions: () => self._assetSuggestions || [],
                onSelect: () => self._renderFilteredAssets(),
                onInput:  () => self._renderFilteredAssets(),
                clearOnEscape: true,
            });
        },

        loadDashboardPage: async function() {
            const el = id => document.getElementById(id);

            // A load (first show or Refresh) asks the server again, and the
            // blocks of the previous load stop waiting to be shown.
            if (window.apiClient.clearGetCache) window.apiClient.clearGetCache();
            if (window.dashCancelDeferred) window.dashCancelDeferred();
            if (window.initDashLayout) window.initDashLayout();
            // Late-filling lines keep the height they had last time.
            ['dashKpis', 'dashBridge', 'dashAttention', 'dashThisWeek'].forEach(id => dashReserveStart(id));

            // The first screen is one call (GET /dashboard/summary): the KPI
            // tiles, the bridge, the freshness chip and the attention strip's
            // groups. Each part carries ok/error, so one failing part marks
            // only what it feeds. The investments block awaits it too (cash).
            const summaryP = window.apiClient.getDashboardSummary()
                .then(v => ({ ok: true, v }), e => ({ ok: false, e }));
            window._dashSummaryP = summaryP;

            const s = await summaryP;
            if (!s.ok) console.error('Error loading the dashboard summary:', s.e);
            const part = name => dashSummaryPart(s, name);
            renderDashKpis(s);

            // Every other block has its own endpoints and loads when it is
            // shown: folded, off or below the screen it waits
            // (dashLoadWhenShown). They start once the summary is in: run
            // alongside it they slowed it from about 1.2 s to 4 s (one Python
            // process serves them all), and the KPI row is what the page is
            // for first.
            const whenShown = window.dashLoadWhenShown || ((id, ...fns) => fns.forEach(fn => fn()));
            const loaders = name => (window[name] ? [window[name]] : []);
            whenShown('progress', loadDashboardProgress);
            whenShown('risk', loadDashboardRisk);
            whenShown('retirement', ...loaders('loadDashboardRetirement'));
            whenShown('networth', ...loaders('loadDashboardNetWorth'));
            whenShown('investments', ...loaders('loadDashboardNetworthHistory'), loadDashboardInvestments);
            whenShown('movers', ...loaders('loadDashboardMovers'));
            whenShown('cashflow', ...loaders('loadDashboardComingUp'));
            whenShown('cash', ...loaders('loadDashboardBankAccounts'), ...loaders('loadDashboardSpending'));
            whenShown('subscriptions', ...loaders('loadDashboardSubscriptions'));
            whenShown('loans', ...loaders('loadDashboardLoans'));
            whenShown('goals', ...loaders('loadDashboardGoals'));
            whenShown('budget', ...loaders('loadDashboardBudget'));
            whenShown('monthclose', ...loaders('loadDashboardMonthClose'));
            whenShown('activity', loadDashboardRecentActivity);
            // The Return tile sits above the blocks: always at once.
            const periodSel = el('dashReturnPeriod');
            if (periodSel && !periodSel._bound) {
                periodSel._bound = true;
                periodSel.addEventListener('change', () => loadDashboardReturn(periodSel.value));
            }
            const returnP = loadDashboardReturn(periodSel ? periodSel.value : 'all');

            // The KPI row has its final height once the Return tile is in too.
            Promise.resolve(returnP).catch(() => {}).then(() => dashReserveEnd('dashKpis'));
            loadDataFreshness(part('freshness'));
            loadDashboardAlerts({ price_targets: part('price_targets') });
            if (window.loadDashboardActionItems) {
                window.loadDashboardActionItems({
                    action_items: part('action_items'), networth: part('networth'), cashflow: part('cashflow'),
                });
            }
            if (window.loadDashboardNextEuro) window.loadDashboardNextEuro(part('next_euro'));

            initTooltips();
            this.hideLoadingSpinners();
        },

        loadTransactionsPage: async function() {
            const tableBody = document.querySelector('#transactionsPage tbody');
            if (!tableBody) return;

            tableBody.innerHTML = '<tr><td colspan="10" class="text-center"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</td></tr>';

            // Populate portfolio filter dropdown (once)
            const portfolioFilter = document.getElementById('txPortfolioFilter');
            if (portfolioFilter && portfolioFilter.options.length <= 1) {
                const portfolios = await window.apiClient.getPortfolios();
                portfolios.forEach(p => {
                    const opt = document.createElement('option');
                    opt.value = p.id;
                    opt.textContent = p.name;
                    portfolioFilter.appendChild(opt);
                });
                portfolioFilter.onchange = () => window.pageManager.loadTransactionsPage();
            }

            const selectedPortfolioId = portfolioFilter ? (portfolioFilter.value || null) : null;

            try {
                // Fetch trades and cash bookings together; cash movements
                // to/from the broker are shown inline with the trades.
                const [transactions, allBookings] = await Promise.all([
                    window.apiClient.getTransactions(500, selectedPortfolioId),
                    window.apiClient.getBookings().catch(() => []),
                ]);
                let bookings = Array.isArray(allBookings) ? allBookings : [];
                if (selectedPortfolioId) {
                    bookings = bookings.filter(b => String(b.portfolio_id) === String(selectedPortfolioId));
                }

                // Unify into one date-sorted list (trades + cash bookings).
                // Each row carries filter metadata alongside its HTML.
                const rows = [];
                transactions.forEach(tx => rows.push({
                    id: tx.id,
                    date: tx.transaction_date,
                    txType: tx.transaction_type || '',
                    sym: (tx.symbol || '').toLowerCase(),
                    txName: (tx.name || '').toLowerCase(),
                    isBooking: false,
                    // Sortable column values (read by the shared sortable-table helper).
                    transaction_date: tx.transaction_date,
                    portfolio_name: tx.portfolio_name || '',
                    symbol: tx.symbol || '',
                    transaction_type: tx.transaction_type || '',
                    quantity: tx.quantity,
                    price: tx.price,
                    currency: tx.currency || '',
                    total_amount: tx.total_amount,
                    fees: tx.fees,
                    html: `
                        <tr data-tx-id="${tx.id}">
                            <td class="pfm-date">${Fmt.date(tx.transaction_date)}</td>
                            <td><small>${esc(tx.portfolio_name || '')}</small></td>
                            <td>${assetIdentityHtml(tx.name, tx.symbol)} ${assetLinks(tx.symbol, tx.name)}</td>
                            <td>${txTypeTag(tx.transaction_type)}</td>
                            <td class="text-end">${parseFloat(tx.quantity || 0).toLocaleString(Fmt.loc(), {maximumFractionDigits: 6})}</td>
                            <td class="text-end">${fmtPrice(tx.price, tx.currency)}</td>
                            <td>${tx.currency || ''}</td>
                            <td class="text-end">${fmtPrice(tx.total_amount, tx.currency)}</td>
                            <td class="text-end">${fmtPrice(tx.fees, tx.currency)}</td>
                            <td class="text-nowrap">
                                <div class="btn-group btn-group-sm">
                                    <button class="btn btn-outline-secondary" title="Edit transaction" aria-label="Edit ${esc(txTypeLabel(tx.transaction_type).toLowerCase())} ${esc(tx.name || tx.symbol || '')} of ${esc(Fmt.date(tx.transaction_date))}"
                                        onclick="openEditTransaction(${tx.id})">
                                        <i class="bi bi-pencil"></i>
                                    </button>
                                    <button class="btn btn-outline-danger" title="Delete transaction" aria-label="Delete ${esc(txTypeLabel(tx.transaction_type).toLowerCase())} ${esc(tx.name || tx.symbol || '')} of ${esc(Fmt.date(tx.transaction_date))}"
                                        onclick="confirmDeleteTransaction(${tx.id}, ${esc(JSON.stringify(tx.symbol || ''))}, this)">
                                        <i class="bi bi-trash"></i>
                                    </button>
                                </div>
                            </td>
                        </tr>`
                }));
                bookings.forEach(b => {
                    const isDep = b.action === 'Deposit';
                    rows.push({
                        id: b.id,
                        date: b.date,
                        txType: '',
                        sym: '',
                        txName: '',
                        isBooking: true,
                        // Sortable column values (cash rows have no qty/price/fees).
                        transaction_date: b.date,
                        portfolio_name: b.portfolio_name || '',
                        symbol: '',
                        transaction_type: b.action || '',
                        quantity: null,
                        price: null,
                        currency: b.currency || '',
                        total_amount: b.amount,
                        fees: null,
                        html: `
                        <tr class="tx-cash-row" data-booking-id="${b.id}">
                            <td class="pfm-date">${Fmt.date(b.date)}</td>
                            <td><small>${esc(b.portfolio_name || '')}</small></td>
                            <td><i class="bi bi-cash-coin me-1 text-muted"></i><span class="text-muted">Cash ${isDep ? 'in' : 'out'} (broker)</span></td>
                            <td>${pfmTag(sentenceCase(b.action))}</td>
                            <td class="text-end">—</td>
                            <td class="text-end">—</td>
                            <td>${b.currency || ''}</td>
                            <td class="text-end">${isDep ? '+' : '−'}${fmtPrice(Math.abs(parseFloat(b.amount || 0)), b.currency)}</td>
                            <td class="text-end">—</td>
                            <td class="text-nowrap">
                                <div class="btn-group btn-group-sm">
                                    <button class="btn btn-outline-danger"
                                        onclick="confirmDeleteBooking(${b.id}, this)" title="Delete cash booking">
                                        <i class="bi bi-trash"></i>
                                    </button>
                                </div>
                            </td>
                        </tr>`
                    });
                });

                // Store for client-side filter re-renders; the shared sortable
                // table owns ordering (default: transaction_date desc). Sort-only
                // here — the page keeps its own type/date/asset filter controls.
                this._txAllRows = rows;
                this._txST = this._txST || makeSortableTable({
                    table: document.querySelector('#transactionsPage table'),
                    columns: [
                        { key: 'transaction_date', type: 'date' }, { key: 'portfolio_name', type: 'text' },
                        { key: 'symbol', type: 'text' }, { key: 'transaction_type', type: 'text' },
                        { key: 'quantity', type: 'num' }, { key: 'price', type: 'num' },
                        { key: 'currency', type: 'text' }, { key: 'total_amount', type: 'num' },
                        { key: 'fees', type: 'num' }, { key: null },
                    ],
                    getRows: () => this._txFilteredRows || [],
                    renderRows: (sorted, tbody) => {
                        tbody.innerHTML = sorted.length
                            ? sorted.map(r => r.html).join('')
                            : '<tr><td colspan="10" class="text-center text-muted py-4">No transactions match the current filters.</td></tr>';
                    },
                    prefsKey: 'transactions',
                });

                // Build autocomplete suggestions from unique symbols in loaded transactions
                const symMap = new Map();
                transactions.forEach(tx => {
                    if (tx.symbol && !symMap.has(tx.symbol)) {
                        symMap.set(tx.symbol, AssetSearch.enrich(tx.symbol, tx.name));
                    }
                });
                this._txSuggestions = [...symMap.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));

                // Wire client-side filters once per page lifecycle
                const page = document.getElementById('transactionsPage');
                if (page && !page.dataset.filtersWired) {
                    page.dataset.filtersWired = '1';
                    ['transactionTypeFilter', 'fromDate', 'toDate'].forEach(id => {
                        const el = document.getElementById(id);
                        if (el) el.addEventListener('change', () => this._renderFilteredTx());
                    });
                    this._setupTxAssetAutocomplete();
                }

                this._renderFilteredTx();
            } catch (error) {
                console.error('Error loading transactions:', error);
                tableBody.innerHTML = cardErrorRowHtml('transactions', error, () => window.pageManager.loadTransactionsPage(), 10);
            }

            this.hideLoadingSpinners();
        },

        _renderFilteredTx: function() {
            const tableBody = document.querySelector('#transactionsPage tbody');
            if (!tableBody || !this._txAllRows) return;

            const typeVal = document.getElementById('transactionTypeFilter')?.value || '';
            const fromVal = document.getElementById('fromDate')?.value || '';
            const toVal = document.getElementById('toDate')?.value || '';
            const assetVal = (document.getElementById('txAssetFilter')?.value || '').trim().toLowerCase();

            const filtered = this._txAllRows.filter(r => {
                // A row waiting for Undo stays out of every re-render
                // (isPendingDelete, pfm_core.js): a filter change must not
                // bring it back and invite a second DELETE.
                if (isPendingDelete(r.isBooking ? 'booking' : 'transaction', r.id)) return false;
                if (typeVal) {
                    // Cash bookings carry their action (Deposit/Withdrawal) in
                    // transaction_type; trades use txType (buy/sell/...).
                    if (r.isBooking) {
                        if (r.transaction_type !== typeVal) return false;
                    } else if (r.txType !== typeVal) {
                        return false;
                    }
                }
                if (fromVal && r.date < fromVal) return false;
                if (toVal && r.date > toVal) return false;
                if (assetVal) {
                    if (r.isBooking) return false;
                    if (!r.sym.includes(assetVal) && !r.txName.includes(assetVal)) return false;
                }
                return true;
            });

            // Hand the filtered set to the shared sortable table (it applies the
            // active column sort, then renders the rows' pre-built HTML).
            this._txFilteredRows = filtered;
            if (this._txST) {
                this._txST.refresh();
            } else {
                tableBody.innerHTML = filtered.length
                    ? filtered.map(r => r.html).join('')
                    : '<tr><td colspan="10" class="text-center text-muted py-4">No transactions match the current filters.</td></tr>';
            }
        },

        _setupTxAssetAutocomplete: function() {
            const input = document.getElementById('txAssetFilter');
            const suggest = document.getElementById('txAssetSuggest');
            if (!input || !suggest) return;
            const self = this;
            AssetSearch.buildAutocomplete(input, suggest, {
                getSuggestions: () => self._txSuggestions || [],
                onSelect: () => self._renderFilteredTx(),
                onInput: () => self._renderFilteredTx(),
                clearOnEscape: true,
            });
        },

        loadPortfoliosPage: async function() {
            const tableBody = document.querySelector('#portfoliosTable tbody');
            const footer = document.getElementById('portfoliosFooter');
            if (!tableBody) return;
            tableBody.innerHTML = '<tr><td colspan="7" class="text-center"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</td></tr>';
            if (footer) footer.innerHTML = '';
            try {
                // Portfolios list + per-portfolio EUR values (best-effort; values may be slow)
                const portfolios = await window.apiClient.getPortfolios();
                let values = { portfolios: [], total_value_eur: 0, total_cost_eur: 0, total_pnl_eur: 0 };
                // Values and bank balances may fail on their own: the rows then
                // say so instead of reading "No balance imported" or a total.
                let valuesErr = null, bankErr = null;
                try { values = await window.apiClient.getPortfolioValues(); } catch (e) { valuesErr = e; }
                const valById = {};
                (values.portfolios || []).forEach(v => { valById[v.portfolio_id] = v; });
                // Bank accounts never populate `transactions`, so they're absent from
                // getPortfolioValues() — their balance comes from Net Worth's derived
                // bank_accounts list instead (same source as the Net Worth page's card).
                let bankById = {};
                try {
                    const nw = await window.apiClient.getNetworth();
                    (nw.bank_accounts || []).forEach(b => { bankById[b.portfolio_id] = b; });
                } catch (e) { bankErr = e; }

                const eur = n => Fmt.amt(Fmt.money(Math.round(n), 'EUR', 0));
                const pnlCell = v => {
                    if (!v) return '<td class="text-end text-muted">—</td>';
                    const cls = v.pnl_eur >= 0 ? 'text-success' : 'text-danger';
                    const sign = v.pnl_eur >= 0 ? '+' : '';
                    return `<td class="text-end ${cls}">${sign}${eur(v.pnl_eur)} <small>(${sign}${v.pnl_pct}%)</small></td>`;
                };

                const esc = s => (s || '').replace(/'/g, "\\'");
                // Compact "first → last" date range, or "—"
                const range = (a, b) => {
                    if (!a && !b) return '<span class="text-muted">—</span>';
                    if (a === b) return Fmt.date(a);
                    return `${a ? Fmt.date(a) : '?'} <span class="text-muted">→</span> ${b ? Fmt.date(b) : '?'}`;
                };
                if (portfolios.length === 0) {
                    tableBody.innerHTML = '<tr><td colspan="7" class="text-center text-muted">No brokers yet. Click "Add Portfolio" to create one.</td></tr>';
                } else {
                    const renderBrokerRow = (p) => {
                        const v = valById[p.id];
                        const bank = p.account_type === 'bank' ? bankById[p.id] : null;
                        const site = p.website
                            ? ` <a href="${p.website}" target="_blank" rel="noopener" title="${p.website}${p.website_is_default ? ' (suggested)' : ''}" class="text-decoration-none"><i class="bi bi-box-arrow-up-right small ${p.website_is_default ? 'text-muted' : ''}"></i></a>`
                            : '';
                        const activity = p.account_type === 'bank'
                            ? `<div class="small"><i class="bi bi-receipt me-1 text-muted" title="Bank statement transactions"></i>${range(p.first_spending_date, p.last_spending_date)}</div>`
                            : `
                            <div class="small"><i class="bi bi-graph-up me-1 text-muted" title="Transactions"></i>${range(p.first_transaction_date, p.last_transaction_date)}</div>
                            <div class="small"><i class="bi bi-cash-stack me-1 text-muted" title="Cash deposits/withdrawals"></i>${range(p.first_booking_date, p.last_booking_date)}</div>`;
                        const valueCell = p.account_type === 'bank'
                            ? (bankErr ? '<span class="text-muted">—</span>' : bank && bank.balance_eur != null
                                ? `${eur(bank.balance_eur)}<div class="small text-muted"><i class="bi bi-clock-history me-1"></i>As of ${Fmt.date(bank.as_of)}</div>`
                                : '<span class="text-muted">No balance imported</span>')
                            : `${v ? eur(v.value_eur) : '<span class="text-muted">—</span>'}${v && Math.abs(v.cash_eur || 0) >= 1 ? `<div class="small text-muted" title="Cash balance (deposits − withdrawals + sells − buys + dividends)"><i class="bi bi-cash-coin me-1"></i>${eur(v.cash_eur)} cash</div>` : ''}`;
                        return `
                        <tr>
                            <td class="ps-3"><strong>${esc(p.name)}</strong>${p.is_managed ? ` <span class="${pfmTagClass('')} ms-1" title="Managed by the broker: no price signals">Managed</span>` : ''}${p.exclude_from_performance ? ` <span class="${pfmTagClass('')} ms-1" title="Left out of performance returns; still in net worth and tax">Not in returns</span>` : ''}${p.custody_country && p.custody_country !== 'ES' ? ` <span class="${pfmTagClass('')} ms-1" title="Held outside Spain: counts in the assets abroad check (Modelo 720 / 721)">Held in ${esc(p.custody_country)}</span>` : ''}${site}</td>
                            <td>${p.base_currency || ''}</td>
                            <td class="text-end">${valueCell}</td>
                            ${pnlCell(v)}
                            <td>${activity}</td>
                            <td><small class="text-muted">${esc(p.description || '')}</small></td>
                            <td class="pe-3 text-nowrap">
                                <div class="btn-group btn-group-sm">
                                    <button class="btn btn-outline-secondary" title="Edit" onclick="editPortfolio(${p.id}, '${esc(p.name)}', '${p.base_currency || 'EUR'}', '${esc(p.description)}', '${esc(p.website)}', '${esc(p.account_type || 'brokerage')}', ${p.is_managed ? 1 : 0}, ${p.exclude_from_performance ? 1 : 0}, '${esc(p.custody_country || '')}', '${esc(p.custody_country_suggested || '')}')">
                                        <i class="bi bi-pencil"></i>
                                    </button>
                                    <button class="btn btn-outline-warning" title="Clear all transactions" onclick="clearPortfolioTransactions(${p.id}, '${esc(p.name)}')">
                                        <i class="bi bi-eraser"></i>
                                    </button>
                                    <button class="btn btn-outline-danger" title="Delete portfolio" onclick="deletePortfolio(${p.id}, '${esc(p.name)}')">
                                        <i class="bi bi-trash"></i>
                                    </button>
                                </div>
                            </td>
                        </tr>`;
                    };
                    // Merge per-broker EUR values onto the rows so the shared table
                    // can sort by value_eur / pnl_eur (they live on valByName). Bank
                    // rows have no P&L concept; their value_eur comes from bankById
                    // instead of valById (never populated for bank-type portfolios).
                    this._brokerRows = portfolios.map(p => {
                        if (p.account_type === 'bank') {
                            const b = bankById[p.id];
                            return Object.assign({}, p, {
                                value_eur: b && b.balance_eur != null ? b.balance_eur : null,
                                pnl_eur: null,
                            });
                        }
                        const v = valById[p.id] || {};
                        return Object.assign({}, p, {
                            value_eur: v.value_eur == null ? null : v.value_eur,
                            pnl_eur: v.pnl_eur == null ? null : v.pnl_eur,
                        });
                    });
                    this._brokersST = this._brokersST || makeSortableTable({
                        table: document.getElementById('portfoliosTable'),
                        columns: [
                            { key: 'name', type: 'text' }, { key: 'base_currency', type: 'text' },
                            { key: 'value_eur', type: 'num' }, { key: 'pnl_eur', type: 'num' },
                            { key: 'last_transaction_date', type: 'date' }, { key: 'description', type: 'text' },
                            { key: null },
                        ],
                        getRows: () => this._brokerRows,
                        renderRows: (rows, tbody) => { tbody.innerHTML = rows.length ? rows.map(renderBrokerRow).join('') : '<tr><td colspan="7" class="text-center text-muted">No brokers.</td></tr>'; },
                        prefsKey: 'portfolios',
                    });
                    this._brokersST.refresh();
                    initTooltips();

                    if (footer && (valuesErr || bankErr)) {
                        const errs = [];
                        if (valuesErr) errs.push(cardErrorHtml('broker values', valuesErr, () => window.pageManager.loadPortfoliosPage()));
                        if (bankErr) errs.push(cardErrorHtml('bank balances', bankErr, () => window.pageManager.loadPortfoliosPage()));
                        footer.innerHTML = `<tr><td colspan="7" class="ps-3 py-2">${errs.join('')}</td></tr>`;
                    } else if (footer && (values.total_value_eur || 0) > 0) {
                        const tp = values.total_pnl_eur;
                        const tcls = tp >= 0 ? 'text-success' : 'text-danger';
                        const tsign = tp >= 0 ? '+' : '';
                        const cash = values.total_cash_eur || 0;
                        const nw = values.total_networth_eur != null ? values.total_networth_eur : (values.total_value_eur + cash);
                        footer.innerHTML = `<tr class="fw-bold border-top">
                            <td class="ps-3">Total holdings</td><td></td>
                            <td class="text-end">${eur(values.total_value_eur)}</td>
                            <td class="text-end ${tcls}">${tsign}${eur(tp)}</td>
                            <td colspan="3"></td>
                        </tr>
                        <tr class="text-muted">
                            <td class="ps-3">+ Cash</td><td></td>
                            <td class="text-end">${eur(cash)}</td>
                            <td colspan="4"></td>
                        </tr>
                        <tr class="fw-bold">
                            <td class="ps-3">Total value</td><td></td>
                            <td class="text-end">${eur(nw)}</td>
                            <td colspan="4"></td>
                        </tr>`;
                    }
                }
            } catch (err) {
                tableBody.innerHTML = cardErrorRowHtml('your brokers', err, () => window.pageManager.loadPortfoliosPage(), 7);
            }
        },

        loadAnalyticsPage: function() {
            // Tabbed + lazy: only the active tab's sections load, so opening
            // Analytics no longer fires every endpoint at once. Diversification
            // stays on its own on-demand button inside the Risk tab (its
            // per-holding Yahoo lookup is slow even though now cached/threaded).
            setupAnalyticsTabs();
        },

        loadWatchlistPage: function() {
            loadWatchlist();
        },

        loadGoalsPage: function() {
            loadGoals();
        },

        loadDecisionsPage: function() {
            loadDecisions();
        }
    };
}

// ---------------------------------------------------------------------------
// Help & explainability
// ---------------------------------------------------------------------------

// Open the reusable page-help modal, populated from window.PAGE_HELP[key].
function showPageHelp(key) {
    const help = (window.PAGE_HELP || {})[key];
    if (!help) return;
    const titleEl = document.getElementById('pageHelpTitle');
    const bodyEl = document.getElementById('pageHelpBody');
    if (titleEl) titleEl.textContent = help.title || 'Help';
    if (bodyEl) bodyEl.innerHTML = help.body || '';
    const modalEl = document.getElementById('pageHelpModal');
    if (modalEl && window.bootstrap && bootstrap.Modal) {
        bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }
}
window.showPageHelp = showPageHelp;

// Render the Help page: an accordion of per-page guides (from PAGE_HELP) plus
// the glossary (HELP_GLOSSARY, defined in help_text.js), grouped by category.
function renderHelpPage() {
    const acc = document.getElementById('helpAccordion');
    if (acc && window.PAGE_HELP) {
        acc.innerHTML = Object.entries(window.PAGE_HELP).map(([key, h]) => {
            const bodyText = (h.body || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
            return `
            <div class="accordion-item" data-search-type="guide"
                 data-search-title="${esc(h.title || key)}"
                 data-search-body="${esc(bodyText)}">
                <h2 class="accordion-header">
                    <button class="accordion-button collapsed" type="button" data-bs-toggle="collapse" data-bs-target="#help_${key}">
                        ${h.title || key}
                    </button>
                </h2>
                <div id="help_${key}" class="accordion-collapse collapse">
                    <div class="accordion-body">${h.body || ''}</div>
                </div>
            </div>`;
        }).join('');
    }
    const gl = document.getElementById('helpGlossary');
    if (gl) gl.innerHTML = helpGlossaryHtml(window.HELP_GLOSSARY || []);
    const theoryGrid = document.getElementById('helpTheoryResources');
    if (theoryGrid) {
        theoryGrid.innerHTML = RESOURCE_LINKS
            .filter(g => g.theory)
            .map(group => `
                <div class="col-12 col-lg-6">
                    <div class="card h-100">
                        <div class="card-header fw-semibold">${group.cat}</div>
                        <div class="list-group list-group-flush">
                            ${group.items.map(([name, url, desc, icon]) => `
                                <a class="list-group-item list-group-item-action d-flex align-items-start gap-2"
                                   href="${url}" target="_blank" rel="noopener"
                                   data-search-type="theory"
                                   data-search-title="${esc(name)}" data-search-body="${esc(desc)}">
                                    <i class="bi ${icon} mt-1"></i>
                                    <span><span class="fw-semibold">${name}</span> <i class="bi bi-box-arrow-up-right small text-muted"></i><br>
                                    <span class="small text-muted">${desc}</span></span>
                                </a>`).join('')}
                        </div>
                    </div>
                </div>`).join('');
    }
    const searchInput = document.getElementById('helpSearch');
    if (searchInput) {
        searchInput.removeEventListener('input', _filterHelpSearch);
        searchInput.addEventListener('input', _filterHelpSearch);
    }
    setupHelpAi();
}
window.renderHelpPage = renderHelpPage;

// Glossary markup: one block per category, terms in source order. Each entry
// carries data-search-* so the Help search finds it.
function helpGlossaryHtml(entries) {
    const groups = new Map();
    entries.forEach(e => {
        const cat = e.cat || 'Other';
        if (!groups.has(cat)) groups.set(cat, []);
        groups.get(cat).push(e);
    });
    return [...groups.entries()].map(([cat, items]) => `
        <div class="mb-3">
          <div class="fw-semibold text-uppercase text-muted small mb-2">${esc(cat)}</div>
          ${items.map(e => `
            <div class="mb-2" data-search-type="glossary"
                 data-search-title="${esc(e.term)}" data-search-body="${esc(e.def)}">
              <strong>${esc(e.term)}</strong><div class="text-muted">${esc(e.def)}</div>
            </div>`).join('')}
        </div>`).join('');
}
window.helpGlossaryHtml = helpGlossaryHtml;

// The opening message of a help thread in the AI Chat. The chat answers app
// and terminology questions with its get_app_help tool, and can also look at
// the user's own data, which the old Help-page box could not.
// The note travels with the question (the model needs it), but it is an
// instruction, not what the user typed: chatDisplayText keeps it out of the
// user's bubble and the exports.
const HELP_CHAT_NOTE = '(Asked from the Help page: use get_app_help for how the app works and for terms; look at my data only if the question needs it.)';
function helpChatMessage(question) {
    return `${question}\n\n${HELP_CHAT_NOTE}`;
}
window.helpChatMessage = helpChatMessage;

// Pure: a user message as shown: without the Help page's instruction note
// (also on threads stored before this, which hold the same text).
function chatDisplayText(text) {
    const s = String(text == null ? '' : text);
    return s.replace(/\s*\(Asked from the Help page: use get_app_help[^)]*\)\s*$/, '');
}
window.chatDisplayText = chatDisplayText;

// "Ask the AI Chat" box: opens a new thread in the main chat with the question.
function setupHelpAi() {
    const sendBtn = document.getElementById('helpAiSend');
    const input = document.getElementById('helpAiInput');
    if (!sendBtn || !input || sendBtn._helpAiReady) return;
    sendBtn._helpAiReady = true;

    function send() {
        const q = (input.value || '').trim();
        if (!q) return;
        input.value = '';
        openChatWithContext(`Help: ${q.slice(0, 60)}`, helpChatMessage(q));
    }

    sendBtn.addEventListener('click', send);
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
}

function _filterHelpSearch() {
    const q = (document.getElementById('helpSearch').value || '').trim().toLowerCase();
    const resultsEl = document.getElementById('helpSearchResults');
    const tabsEl = document.getElementById('helpTabs');
    const tabContentEl = document.querySelector('#helpPage .tab-content');
    if (!resultsEl || !tabsEl || !tabContentEl) return;

    if (!q) {
        resultsEl.style.display = 'none';
        resultsEl.innerHTML = '';
        tabsEl.style.display = '';
        tabContentEl.style.display = '';
        return;
    }

    const all = document.querySelectorAll('#helpPage [data-search-title]');
    const groups = { guide: [], glossary: [], theory: [] };
    const labels = { guide: 'App Guide', glossary: 'Glossary', theory: 'Books & Courses' };

    all.forEach(el => {
        const text = ((el.dataset.searchTitle || '') + ' ' + (el.dataset.searchBody || '')).toLowerCase();
        if (text.includes(q) && groups[el.dataset.searchType]) {
            groups[el.dataset.searchType].push(el);
        }
    });

    const total = Object.values(groups).reduce((n, arr) => n + arr.length, 0);
    if (total === 0) {
        resultsEl.innerHTML = `<p class="text-muted small">No results for "<strong>${esc(q)}</strong>".</p>`;
    } else {
        resultsEl.innerHTML = Object.entries(groups)
            .filter(([, hits]) => hits.length)
            .map(([type, hits]) => `
                <div class="mb-3">
                    <div class="fw-semibold small text-muted text-uppercase mb-1">${labels[type]}</div>
                    ${hits.map(el => `
                        <div class="border rounded p-2 mb-1 small">
                            <strong>${esc(el.dataset.searchTitle)}</strong>
                            <div class="text-muted">${esc((el.dataset.searchBody || '').slice(0, 150))}…</div>
                        </div>`).join('')}
                </div>`).join('');
    }
    resultsEl.style.display = '';
    tabsEl.style.display = 'none';
    tabContentEl.style.display = 'none';
}
window._filterHelpSearch = _filterHelpSearch;

// Curated external financial resources, rendered as a card grid.
const RESOURCE_LINKS = [
    { cat: 'Research & analysis', items: [
        ['Yahoo Finance', 'https://finance.yahoo.com', 'Quotes, fundamentals, news — the app\'s own price source.', 'bi-graph-up'],
        ['Simply Wall St', 'https://simplywall.st', 'Visual company analysis, fair value & snowflake.', 'bi-pie-chart'],
        ['Morningstar', 'https://www.morningstar.com', 'Fund/ETF ratings and analysis.', 'bi-star'],
        ['Finviz', 'https://finviz.com', 'Stock screener, heatmaps and news.', 'bi-grid-3x3'],
        ['Koyfin', 'https://www.koyfin.com', 'Charts, dashboards and macro data.', 'bi-bar-chart'],
    ]},
    { cat: 'Tools', items: [
        ['Portfolio Dividend Tracker', 'https://app.portfoliodividendtracker.com/portfolio', 'Dividend tracking with broker auto-imports (your PDT account).', 'bi-cash-coin'],
        ['Portfolio Visualizer', 'https://www.portfoliovisualizer.com', 'Backtesting, asset allocation and Monte Carlo.', 'bi-clipboard-data'],
        ['Curvo', 'https://curvo.eu', 'European index-portfolio builder & backtester.', 'bi-graph-up-arrow'],
        ['TradingView', 'https://www.tradingview.com', 'Advanced charting and ideas.', 'bi-graph-up-arrow'],
        ['Google Finance', 'https://www.google.com/finance', 'Quick quotes and watchlists.', 'bi-google'],
    ]},
    { cat: 'ETFs & funds', items: [
        ['JustETF', 'https://www.justetf.com', 'European ETF database and screener.', 'bi-collection'],
        ['ETF.com', 'https://www.etf.com', 'ETF research and comparisons.', 'bi-collection'],
    ]},
    { cat: 'Brokers', items: [
        ['Indexa Capital', 'https://indexacapital.com', 'Automated index-fund portfolios (ES).', 'bi-bank'],
        ['MyInvestor', 'https://myinvestor.es', 'Spanish broker / neobank.', 'bi-bank'],
        ['Coinbase', 'https://www.coinbase.com', 'Crypto exchange.', 'bi-currency-bitcoin'],
        ['DEGIRO', 'https://www.degiro.com', 'Low-cost European broker.', 'bi-bank'],
        ['Trade Republic', 'https://traderepublic.com', 'Mobile broker (EU).', 'bi-bank'],
        ['Interactive Brokers', 'https://www.interactivebrokers.com', 'Global multi-asset broker.', 'bi-bank'],
    ]},
    { cat: 'Books', theory: true, items: [
        ['One Up On Wall Street', 'https://en.wikipedia.org/wiki/One_Up_on_Wall_Street', 'Peter Lynch — invest in what you know. (read)', 'bi-bookmark-check'],
        ['The Essays of Warren Buffett', 'https://www.google.com/search?q=The+Essays+of+Warren+Buffett+book', 'Buffett on business & investing, by L. Cunningham. (read)', 'bi-bookmark-check'],
        ['The Little Book of Common Sense Investing', 'https://en.wikipedia.org/wiki/The_Little_Book_of_Common_Sense_Investing', 'John Bogle — low-cost index investing. (read)', 'bi-bookmark-check'],
        ['The Wealthy Barber', 'https://en.wikipedia.org/wiki/The_Wealthy_Barber', 'David Chilton — personal-finance basics. (read)', 'bi-bookmark-check'],
        ['The Intelligent Investor', 'https://en.wikipedia.org/wiki/The_Intelligent_Investor', 'Benjamin Graham — value-investing classic.', 'bi-book'],
        ['A Random Walk Down Wall Street', 'https://en.wikipedia.org/wiki/A_Random_Walk_Down_Wall_Street', 'Burton Malkiel — the case for index investing.', 'bi-book'],
        ['The Psychology of Money', 'https://en.wikipedia.org/wiki/The_Psychology_of_Money', 'Morgan Housel — behaviour & wealth.', 'bi-book'],
    ]},
    { cat: 'Courses & learning', theory: true, items: [
        ['Khan Academy — Finance', 'https://www.khanacademy.org/economics-finance-domain/core-finance', 'Free finance & capital-markets lessons.', 'bi-mortarboard'],
        ['Coursera — Financial Markets (Yale)', 'https://www.coursera.org/learn/financial-markets-global', 'Robert Shiller\'s markets course.', 'bi-mortarboard'],
        ['Bogleheads Wiki', 'https://www.bogleheads.org/wiki/Main_Page', 'Index-investing knowledge base & forum.', 'bi-mortarboard'],
        ['Investopedia', 'https://www.investopedia.com', 'Definitions, tutorials and explainers.', 'bi-mortarboard'],
    ]},
];
function renderResourcesPage() {
    const grid = document.getElementById('resourcesGrid');
    if (!grid) return;
    grid.innerHTML = RESOURCE_LINKS.filter(g => !g.theory).map(group => `
        <div class="col-12 col-lg-6">
            <div class="card h-100">
                <div class="card-header fw-semibold">${group.cat}</div>
                <div class="list-group list-group-flush">
                    ${group.items.map(([name, url, desc, icon]) => `
                        <a class="list-group-item list-group-item-action d-flex align-items-start gap-2" href="${url}" target="_blank" rel="noopener">
                            <i class="bi ${icon} mt-1"></i>
                            <span><span class="fw-semibold">${name}</span> <i class="bi bi-box-arrow-up-right small text-muted"></i><br><span class="small text-muted">${desc}</span></span>
                        </a>`).join('')}
                </div>
            </div>
        </div>`).join('');
}
window.renderResourcesPage = renderResourcesPage;
