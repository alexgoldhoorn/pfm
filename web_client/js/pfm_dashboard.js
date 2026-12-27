// pfm_dashboard.js — net-worth history, month close, Dashboard layout and cards.
// Classic script sharing one global scope; load order is defined in index.html.

// ─────────────────────────────────────────────────────────────────────────
// Cost control 3: net-worth history, recurring resolutions, month close.
// Pure helpers first (window-exported, tested in tests/cost_control3.test.mjs),
// DOM code after. A null figure is "not available", never 0; a failing call
// shows "not available" in its own card and never blanks the page.
// ─────────────────────────────────────────────────────────────────────────

// ── Net-worth history ───────────────────────────────────────────────────────

const NW_HIST_PARTS = [
    { key: 'investments_eur', label: 'Investments', color: '--viz-1' },
    { key: 'cash_eur', label: 'Cash', color: '--viz-neutral' },
    { key: 'property_eur', label: 'Property', color: '--viz-4' },
    { key: 'other_assets_eur', label: 'Other assets', color: '--viz-other' },
    { key: 'liabilities_eur', label: 'Liabilities', color: '--viz-bad', negative: true },
];

/**
 * Chart-ready model of /networth/history. `mode` is 'total' (one line) or
 * 'parts' (stacked components, liabilities drawn below zero).
 */
function nwHistoryModel(history, mode) {
    const snaps = (history && Array.isArray(history.snapshots)) ? history.snapshots : [];
    const count = snaps.length;
    const first = count ? snaps[0].snapshot_date : null;
    const last = count ? snaps[count - 1].snapshot_date : null;
    let note;
    if (count === 0) note = 'No snapshots yet. One is stored after each price update, or press Snapshot now.';
    else if (count === 1) note = `History starts ${Fmt.date(first)}. A second snapshot is needed before there is a line to draw.`;
    else note = `${count} snapshots from ${Fmt.date(first)} to ${Fmt.date(last)}.`;
    const num = v => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
    const series = mode === 'parts'
        ? NW_HIST_PARTS.map(p => ({
            key: p.key, label: p.label, color: p.color,
            data: snaps.map(s => { const v = num(s[p.key]); return v === null ? null : (p.negative ? -v : v); }),
        }))
        : [{ key: 'net_worth_eur', label: 'Net worth', color: '--viz-1', data: snaps.map(s => num(s.net_worth_eur)) }];
    return {
        count, first, last, note,
        hasChart: count >= 2,
        labels: snaps.map(s => s.snapshot_date),
        series,
        warnings: (history && history.warnings) || [],
    };
}
window.nwHistoryModel = nwHistoryModel;

function _isoPlusDays(iso, days) {
    const d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

/**
 * The three "what changed" windows ending at the latest snapshot. A window
 * that starts before the first snapshot is `available: false` (the history is
 * shorter than that), so it is never asked for and never padded.
 */
function nwChangeWindows(history) {
    const snaps = (history && Array.isArray(history.snapshots)) ? history.snapshots : [];
    if (snaps.length < 2) return [];
    const first = snaps[0].snapshot_date;
    const last = snaps[snaps.length - 1].snapshot_date;
    return [
        { key: '1m', label: 'Last month', start: _isoPlusDays(last, -30) },
        { key: '3m', label: 'Last 3 months', start: _isoPlusDays(last, -91) },
        // Name the length: a red figure over ten days reads very differently
        // from one over five years.
        { key: 'all', label: `Since the first snapshot (${Math.round((Date.parse(last) - Date.parse(first)) / 86400000)} days)`, start: first },
    ].map(w => ({ ...w, end: last, available: w.start >= first }));
}
window.nwChangeWindows = nwChangeWindows;

/**
 * One line naming the "What changed" windows the history is still too short
 * for ("Last month and last 3 months appear once …"); '' when all fit. Pure.
 */
function nwChangeLaterNote(windows) {
    const later = (windows || []).filter(w => !w.available).map((w, i) => i ? w.label.charAt(0).toLowerCase() + w.label.slice(1) : w.label);
    if (!later.length) return '';
    const names = later.length === 1 ? later[0] : `${later.slice(0, -1).join(', ')} and ${later[later.length - 1]}`;
    return `${names} ${later.length === 1 ? 'appears' : 'appear'} once the history covers ${later.length === 1 ? 'it' : 'them'}.`;
}
window.nwChangeLaterNote = nwChangeLaterNote;

const NW_CHANGE_PARTS = [
    ['saved_eur', 'Saved'],
    ['market_eur', 'Market moves'],
    ['debt_paid_eur', 'Debt paid down'],
    ['property_change_eur', 'Property'],
    ['other_change_eur', 'Other'],
];

function nwDeltaClass(value) {
    if (value === null || value === undefined || Number.isNaN(Number(value)) || Math.abs(Number(value)) < 0.005) return 'text-muted';
    return Number(value) > 0 ? 'text-success' : 'text-danger';
}

/** Text-ready "what changed" tile; null parts read "not available". */
function nwChangeModel(change) {
    const c = change || {};
    const parts = c.parts || {};
    return {
        range: c.start && c.end ? `${Fmt.date(c.start)} to ${Fmt.date(c.end)}` : '',
        net: ccSignedMoney(c.net_worth_change_eur),
        netClass: nwDeltaClass(c.net_worth_change_eur),
        rows: NW_CHANGE_PARTS.map(([key, label]) => ({
            label,
            text: ccSignedMoney(parts[key]),
            cls: nwDeltaClass(parts[key]),
            missing: parts[key] === null || parts[key] === undefined,
        })),
        warnings: Array.isArray(c.warnings) ? c.warnings : [],
    };
}
window.nwChangeModel = nwChangeModel;

let _nwHistChart = null;
const _nwHist = { mode: 'total', history: null };

function _renderNwHistChart() {
    const canvas = document.getElementById('nwHistChart');
    const wrap = document.getElementById('nwHistChartWrap');
    const legend = document.getElementById('nwHistLegend');
    if (!canvas || !wrap) return;
    if (_nwHistChart) { _nwHistChart.destroy(); _nwHistChart = null; }
    const m = nwHistoryModel(_nwHist.history, _nwHist.mode);
    wrap.style.display = m.hasChart ? '' : 'none';
    if (legend) legend.innerHTML = m.hasChart && _nwHist.mode === 'parts'
        ? m.series.map(s => `<span class="me-3"><span class="pfm-swatch" style="background:var(${s.color});" aria-hidden="true"></span> ${esc(s.label)}</span>`).join('')
        : '';
    if (!m.hasChart) return;
    const parts = _nwHist.mode === 'parts';
    try {
        _nwHistChart = new Chart(canvas, {
            type: parts ? 'bar' : 'line',
            data: {
                labels: m.labels.map(d => Fmt.date(d)),
                datasets: m.series.map(s => ({
                    label: s.label,
                    data: s.data,
                    borderColor: cssVar(s.color),
                    backgroundColor: cssVar(s.color),
                    pointRadius: m.count > 60 ? 0 : 2,
                    tension: 0.1,
                    spanGaps: false,
                    stack: parts ? 'nw' : undefined,
                })),
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false }, tooltip: { callbacks: chartEurTooltip } },
                scales: {
                    x: { stacked: parts, ticks: { maxTicksLimit: 8 } },
                    y: { stacked: parts, ticks: { callback: v => Fmt.money(v, 'EUR', 0) } },
                },
            },
        });
    } catch (err) {
        wrap.style.display = 'none';
        const note = document.getElementById('nwHistoryNote');
        if (note) note.textContent = 'Chart unavailable: ' + err.message;
    }
}

function _nwChangeTileHtml(win, change, error) {
    const head = `<div class="fw-semibold small">${esc(win.label)}</div>`;
    if (error) {
        return `<div class="col-12 col-md-4"><div class="card h-100"><div class="card-body py-2">${head}<div class="small">${cardErrorHtml(`what changed (${String(win.label).toLowerCase()})`, error, () => loadNetworthHistory())}</div></div></div></div>`;
    }
    const m = nwChangeModel(change);
    return `<div class="col-12 col-md-4"><div class="card h-100"><div class="card-body py-2">
        ${head}
        <div class="small text-muted">${esc(m.range)}</div>
        <div class="fs-5 fw-bold ${m.netClass}">${esc(m.net)}</div>
        <table class="table table-sm mb-1"><tbody>${m.rows.map(r => `<tr><td class="ps-0">${esc(r.label)}</td><td class="text-end pe-0 ${r.cls}">${esc(r.text)}</td></tr>`).join('')}</tbody></table>
        ${m.warnings.map(w => `<div class="small text-warning text-break"><i class="bi bi-exclamation-triangle me-1"></i>${esc(w)}</div>`).join('')}
    </div></div></div>`;
}

async function loadNetworthHistory() {
    const note = document.getElementById('nwHistoryNote');
    const row = document.getElementById('nwChangeRow');
    if (!note || !row) return;
    ccApplyHelpTitle('nwHistoryHelp', 'netWorthHistory');
    ccApplyHelpTitle('nwChangeHelp', 'netWorthChange');
    const wire = (id, handler) => {
        const el = document.getElementById(id);
        if (el && !el.dataset.wired) { el.dataset.wired = '1'; el.addEventListener('click', handler); }
    };
    const setMode = mode => {
        _nwHist.mode = mode;
        document.getElementById('nwHistModeTotal')?.classList.toggle('active', mode === 'total');
        document.getElementById('nwHistModeParts')?.classList.toggle('active', mode === 'parts');
        _renderNwHistChart();
    };
    wire('nwHistModeTotal', () => setMode('total'));
    wire('nwHistModeParts', () => setMode('parts'));
    wire('nwHistSnapshot', async () => {
        const btn = document.getElementById('nwHistSnapshot');
        if (btn) btn.disabled = true;
        try {
            const snap = await window.apiClient.takeNetworthSnapshot();
            notify(`Snapshot stored for ${Fmt.date(snap.snapshot_date)}`, 'success');
            await loadNetworthHistory();
        } catch (err) {
            notify('Could not store a snapshot: ' + errText(err), 'danger');
        } finally {
            if (btn) btn.disabled = false;
        }
    });
    if (window.initTooltips) window.initTooltips();

    let history;
    try {
        history = await window.apiClient.getNetworthSnapshots(240);
    } catch (err) {
        _nwHist.history = null;
        _renderNwHistChart();
        note.innerHTML = cardErrorHtml('net worth history', err, () => loadNetworthHistory());
        // "What changed" comes from the same snapshots: never a bare heading.
        row.innerHTML = `<div class="col-12"><div class="small">${cardErrorHtml('what changed', err, () => loadNetworthHistory())}</div></div>`;
        return;
    }
    _nwHist.history = history;
    const m = nwHistoryModel(history, _nwHist.mode);
    // The server's own "history starts" / "no snapshots" warnings repeat the note.
    const extra = m.warnings.filter(x => !/^(history starts|no snapshots)/i.test(x));
    note.innerHTML = esc(m.note) + (extra.length ? ' ' + extra.map(x => `<span class="text-warning">${esc(x)}</span>`).join(' ') : '');
    _renderNwHistChart();

    const windows = nwChangeWindows(history);
    if (!windows.length) {
        row.innerHTML = `<div class="col-12"><div class="small text-muted">${esc(m.count === 1 ? `History starts ${Fmt.date(m.first)}: what changed needs two snapshots.` : 'What changed needs two snapshots.')}</div></div>`;
        return;
    }
    // Only the windows the history covers get a tile; the rest are named in
    // one line instead of empty panels.
    const shown = windows.filter(w => w.available);
    const results = await Promise.all(shown.map(w =>
        window.apiClient.getNetworthSnapshotChange(w.start, w.end).then(c => ({ c }), e => ({ e }))));
    const later = nwChangeLaterNote(windows);
    row.innerHTML = shown.map((w, i) => _nwChangeTileHtml(w, results[i].c, results[i].e)).join('')
        + (later ? `<div class="col-12"><div class="small text-muted">${esc(later)}</div></div>` : '');
}
window.loadNetworthHistory = loadNetworthHistory;

// ── Recurring: resolutions and totals ───────────────────────────────────────

/** The totals line: yearly and monthly cost, of which paid another way, and what cancellations save. */
function recurringTotalsModel(data) {
    const d = data || {};
    const paidElsewhere = Number(d.paid_elsewhere_annual_eur) || 0;
    const cancelled = Number(d.cancelled_annual_eur) || 0;
    return {
        monthly: ccMoney(d.monthly_total_eur),
        yearly: ccMoney(d.annual_total_eur),
        paidElsewhere: paidElsewhere > 0 ? ccMoney(paidElsewhere) : null,
        saved: cancelled > 0 ? ccMoney(cancelled) : null,
    };
}
window.recurringTotalsModel = recurringTotalsModel;

function recurringTotalsHtml(m) {
    const bits = [`≈ ${esc(m.monthly)}/month · ${esc(m.yearly)}/year`];
    if (m.paidElsewhere) bits.push(`of which paid another way ${esc(m.paidElsewhere)}/year`);
    if (m.saved) bits.push(`<span class="text-success">cancellations save ${esc(m.saved)}/year</span>`);
    return bits.join('<br class="d-sm-none"><span class="d-none d-sm-inline"> · </span>');
}
window.recurringTotalsHtml = recurringTotalsHtml;

/** What the per-row menu offers for a series: mark as, and Clear when it has a mark. */
function recurringMenuActions(item) {
    const marked = !!(item && item.resolution);
    const actions = [];
    if (!item || item.status !== 'cancelled') actions.push({ action: 'cancelled', label: 'Cancelled' });
    if (!item || item.status !== 'paid_elsewhere') actions.push({ action: 'paid_elsewhere', label: 'Paid another way' });
    if (marked) actions.push({ action: 'clear', label: 'Clear' });
    return actions;
}
window.recurringMenuActions = recurringMenuActions;

function recurringMenuHtml(item) {
    // An ended series has nothing left to resolve.
    if (item.status === 'ended') return '';
    const attrs = `data-portfolio-id="${escapeForAttr(item.portfolio_id)}" data-merchant="${escapeForAttr(item.merchant)}"`;
    return `<div class="btn-group btn-group-sm">
        <button class="btn btn-sm btn-outline-secondary dropdown-toggle" data-bs-toggle="dropdown" data-bs-popper-config='{"strategy":"fixed"}' aria-label="Mark ${escapeForAttr(item.merchant)} as" title="Mark this charge as"><i class="bi bi-three-dots"></i></button>
        <ul class="dropdown-menu dropdown-menu-end">${recurringMenuActions(item).map(a =>
            `<li><button type="button" class="dropdown-item sp-rec-res" data-action="${a.action}" ${attrs}>${esc(a.label)}</button></li>`).join('')}</ul>
    </div>`;
}

const SP_REC_RES_TITLES = {
    cancelled: { title: 'Mark as cancelled', ok: 'Marked as cancelled' },
    paid_elsewhere: { title: 'Mark as paid another way', ok: 'Marked as paid another way' },
};

async function _spRecurringResolve(action, portfolioId, merchant) {
    try {
        if (action === 'clear') {
            await window.apiClient.clearRecurringResolution(portfolioId, merchant);
            notify('Mark cleared', 'success');
        } else {
            const t = SP_REC_RES_TITLES[action];
            if (!t) return;
            const note = await noteDialog({
                title: t.title,
                message: `${merchant}\n\nAdd a note if you like (optional).`,
                placeholder: 'e.g. cancelled by phone on the 3rd',
                confirmLabel: 'Save',
            });
            if (note === null) return;
            await window.apiClient.setRecurringResolution({ portfolio_id: portfolioId, merchant, status: action, note });
            notify(t.ok, 'success');
        }
        await _loadSpRecurring();
    } catch (err) {
        notify('Could not save: ' + errText(err), 'danger');
    }
}

// ── Budget: irregular pace ──────────────────────────────────────────────────

/** "irregular: spent in 2 of 12 months" (the counts come from the server). */
function irregularMonthsText(pace) {
    const active = pace && pace.months_with_activity;
    const total = pace && pace.baseline_months;
    if (active === null || active === undefined || total === null || total === undefined) return 'irregular: spent in only a few months';
    return `irregular: spent in ${active} of ${total} months`;
}
window.irregularMonthsText = irregularMonthsText;

// ── Month close ─────────────────────────────────────────────────────────────

const MC_STEP_ICONS = {
    ok: { icon: 'bi-check-circle-fill', cls: 'text-success', word: 'done' },
    todo: { icon: 'bi-x-circle-fill', cls: 'text-danger', word: 'to do' },
    warn: { icon: 'bi-exclamation-triangle-fill', cls: 'text-warning', word: 'check' },
    unknown: { icon: 'bi-question-circle', cls: 'text-muted', word: CC_NA },
};

/** Checklist rows with status icon, text and the page each step links to. */
function monthCloseChecklistModel(checklist) {
    return (Array.isArray(checklist) ? checklist : []).map(step => {
        const meta = MC_STEP_ICONS[step.status] || MC_STEP_ICONS.unknown;
        return {
            key: step.key,
            label: step.label || step.key,
            status: step.status,
            icon: meta.icon,
            cls: meta.cls,
            word: meta.word,
            count: (step.count === null || step.count === undefined) ? null : step.count,
            detail: step.detail || '',
            page: step.link_page || null,
        };
    });
}
window.monthCloseChecklistModel = monthCloseChecklistModel;

/** Text-ready figures; a null figure is "not available", never zero. */
function monthCloseFiguresModel(figures) {
    const f = figures || {};
    const rate = f.savings_rate_pct;
    const vs = f.versus_normal;
    return {
        tiles: [
            { label: 'Income', text: ccMoney(f.income_eur) },
            { label: 'Spending', text: ccMoney(f.spending_eur) },
            { label: 'Saved or invested', text: ccMoney(f.savings_eur) },
            { label: 'Net (income - spending)', text: ccSignedMoney(f.net_eur), cls: nwDeltaClass(f.net_eur) },
            { label: 'Savings rate', text: (rate === null || rate === undefined) ? CC_NA : Fmt.pct(rate, 1) },
        ],
        versus: vs && vs.delta_eur !== null && vs.delta_eur !== undefined
            ? `${ccSignedMoney(vs.delta_eur)} against a normal month of ${ccMoney(vs.baseline_eur)}`
            : null,
        topCategories: (f.top_categories || []).map(c => ({
            name: c.name,
            actual: ccMoney(c.actual_eur),
            delta: (c.delta_eur === null || c.delta_eur === undefined) ? null : ccSignedMoney(c.delta_eur),
            deltaClass: compareDeltaClass(c.delta_eur),
        })),
        budget: f.budget ? {
            name: f.budget.name,
            sections: (f.budget.sections || []).map(s => ({
                label: s.label, planned: ccMoney(s.planned_total), actual: ccMoney(s.actual_total),
            })),
        } : null,
    };
}
window.monthCloseFiguresModel = monthCloseFiguresModel;

/**
 * What the buttons and banners do for a month's state: Close is the normal
 * action when the month is ready; "Close anyway" (force) only when it is not.
 */
function monthCloseStateModel(state) {
    const s = state || {};
    const closed = s.closed || null;
    return {
        ready: !!s.ready,
        isClosed: !!closed,
        stale: !!(closed && closed.stale),
        closeLabel: closed ? 'Close again' : 'Close month',
        showForce: !s.ready,
        showReopen: !!closed,
        reportId: closed && closed.report_id != null ? closed.report_id : null,
        closedAt: closed && closed.closed_at ? String(closed.closed_at).slice(0, 10) : null,
        notes: (closed && closed.notes) || '',
    };
}
window.monthCloseStateModel = monthCloseStateModel;

const _mc = { month: null, state: null };

/** Last 12 complete months, newest first. */
function monthCloseChoices(todayIso) {
    const current = String(todayIso).slice(0, 7);
    return ccMonthChoices(ccPreviousMonth(current), 12);
}
window.monthCloseChoices = monthCloseChoices;

function _renderMonthClose(state) {
    _mc.state = state;
    const m = monthCloseStateModel(state);
    const status = document.getElementById('bgMcStatus');
    const banner = document.getElementById('bgMcBanner');
    const list = document.getElementById('bgMcChecklist');
    const figs = document.getElementById('bgMcFigures');
    const notes = document.getElementById('bgMcNotes');
    if (status) {
        status.className = 'small text-muted mb-2';
        status.textContent = (state.warnings || []).join(' ');
    }
    if (banner) {
        let html = '';
        if (m.isClosed) html += `<div class="alert alert-success py-2 small"><i class="bi bi-lock me-1"></i>Closed on ${esc(Fmt.date(m.closedAt))}.</div>`;
        if (m.stale) html += '<div class="alert alert-warning py-2 small"><i class="bi bi-exclamation-triangle me-1"></i>The figures have changed since this month was closed (rows imported or recategorised afterwards). Close it again to refresh the saved report.</div>';
        banner.innerHTML = html;
    }
    if (list) {
        const rows = monthCloseChecklistModel(state.checklist);
        list.innerHTML = rows.length ? rows.map(r => `
            <div class="list-group-item d-flex flex-wrap align-items-start gap-2">
                <i class="bi ${r.icon} ${r.cls}" role="img" aria-label="${esc(r.word)}"></i>
                <div class="flex-grow-1" style="min-width:0;">
                    <div class="fw-semibold small">${esc(r.label)}${r.count ? ` <span class="badge rounded-pill pfm-chip">${esc(r.count)}</span>` : ''}</div>
                    <div class="small text-muted text-break">${serverTextHtml(r.status === 'unknown' ? `${CC_NA}: ${r.detail}` : r.detail)}</div>
                </div>
                ${r.page ? `<a href="#" class="small text-nowrap" data-page="${esc(r.page)}">Open <i class="bi bi-arrow-right"></i></a>` : ''}
            </div>`).join('')
            : `<div class="list-group-item text-muted small">The checklist is ${CC_NA}.</div>`;
    }
    if (figs) {
        const f = monthCloseFiguresModel(state.figures);
        figs.innerHTML = `
            <div class="row g-2 mb-2">${f.tiles.map(t => `<div class="col-6 col-md"><div class="small text-muted">${esc(t.label)}</div><div class="fw-bold ${t.cls || ''}">${esc(t.text)}</div></div>`).join('')}</div>
            ${f.versus ? `<div class="small mb-2">${esc(f.versus)}</div>` : ''}
            ${f.topCategories.length ? `<div class="table-responsive"><table class="table table-sm mb-2"><thead><tr><th class="ps-0">Biggest categories</th><th class="text-end">Spent</th><th class="text-end pe-0">Against normal</th></tr></thead><tbody>${f.topCategories.map(c => `<tr><td class="ps-0 text-break">${esc(c.name)}</td><td class="text-end">${esc(c.actual)}</td><td class="text-end pe-0 ${c.deltaClass}">${esc(c.delta === null ? '—' : c.delta)}</td></tr>`).join('')}</tbody></table></div>` : ''}
            ${f.budget ? `<div class="small fw-semibold">Budget: ${esc(f.budget.name)}</div><div class="table-responsive"><table class="table table-sm mb-0"><thead><tr><th class="ps-0">Section</th><th class="text-end">Planned</th><th class="text-end pe-0">Actual</th></tr></thead><tbody>${f.budget.sections.map(s => `<tr><td class="ps-0">${esc(s.label)}</td><td class="text-end">${esc(s.planned)}</td><td class="text-end pe-0">${esc(s.actual)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="small text-muted">Budget: ' + CC_NA + ' (no active budget, or nothing imported for the month).</div>'}`;
    }
    if (notes && document.activeElement !== notes) notes.value = m.notes;
    const closeBtn = document.getElementById('bgMcClose');
    if (closeBtn) closeBtn.innerHTML = `<i class="bi bi-check2-square me-1"></i>${esc(m.closeLabel)}`;
    const show = (id, on) => { const el = document.getElementById(id); if (el) el.style.display = on ? '' : 'none'; };
    show('bgMcForce', m.showForce);
    show('bgMcReopen', m.showReopen);
    const rep = document.getElementById('bgMcReport');
    if (rep) {
        rep.style.display = m.reportId !== null ? '' : 'none';
        rep.dataset.reportId = m.reportId !== null ? String(m.reportId) : '';
    }
}

async function loadMonthClose() {
    const select = document.getElementById('bgMcMonth');
    const status = document.getElementById('bgMcStatus');
    if (!select) return;
    ccApplyHelpTitle('bgMcHelp', 'monthClose');
    if (!select.options.length) {
        select.innerHTML = monthCloseChoices(localIsoDay()).map(mo => `<option value="${mo}">${esc(Fmt.month(mo))}</option>`).join('');
    }
    if (status) { status.className = 'small text-muted mb-2'; status.textContent = 'Loading…'; }
    try {
        // First load: let the server pick the last complete month.
        const state = await window.apiClient.getMonthClose(_mc.month || undefined);
        _mc.month = state.month;
        if (![...select.options].some(o => o.value === state.month)) {
            select.insertAdjacentHTML('afterbegin', `<option value="${esc(state.month)}">${esc(Fmt.month(state.month))}</option>`);
        }
        select.value = state.month;
        _renderMonthClose(state);
        if (window.initTooltips) window.initTooltips();
    } catch (err) {
        _mc.state = null;
        if (status) { status.className = 'mb-2'; status.innerHTML = cardErrorHtml('the month close', err, () => loadMonthClose()); }
        ['bgMcBanner', 'bgMcChecklist', 'bgMcFigures'].forEach(id => { const el = document.getElementById(id); if (el) el.innerHTML = ''; });
    }
}
window.loadMonthClose = loadMonthClose;

async function _mcClose(force) {
    if (!_mc.month) return;
    if (force) {
        const ok = await confirmDialog({
            title: 'Close anyway?',
            message: `${Fmt.month(_mc.month, { long: true })} is not fully imported. Closing now saves a report from the data that is there, and the figures may change when the rest is imported. You can close again later.`,
            confirmLabel: 'Close anyway',
            danger: true,
        });
        if (!ok) return;
    }
    const notes = (document.getElementById('bgMcNotes')?.value || '').trim();
    try {
        const state = await window.apiClient.closeMonth({ month: _mc.month, notes, force });
        notify(`${Fmt.month(_mc.month, { long: true })} closed`, 'success');
        _renderMonthClose(state);
    } catch (err) {
        if (err.status === 409) notify(`${Fmt.month(_mc.month, { long: true })} is not ready to close: ${errText(err)}. Use "Close anyway" to close it regardless.`, 'warning');
        else notify('Could not close the month: ' + errText(err), 'danger');
    }
}

function _wireBgMonthClose() {
    const wire = (id, event, handler) => {
        const el = document.getElementById(id);
        if (el && !el.dataset.wired) { el.dataset.wired = '1'; el.addEventListener(event, handler); }
    };
    wire('bgTabBtnClose', 'shown.bs.tab', () => loadMonthClose());
    wire('bgMcRefresh', 'click', () => loadMonthClose());
    wire('bgMcMonth', 'change', e => { _mc.month = e.target.value; loadMonthClose(); });
    wire('bgMcClose', 'click', () => _mcClose(false));
    wire('bgMcForce', 'click', () => _mcClose(true));
    wire('bgMcReopen', 'click', async () => {
        if (!_mc.month) return;
        const ok = await confirmDialog({
            title: 'Reopen this month?',
            message: `${Fmt.month(_mc.month, { long: true })} loses its closed mark. The saved report stays in Reports.`,
            confirmLabel: 'Reopen',
        });
        if (!ok) return;
        try {
            await window.apiClient.reopenMonth(_mc.month);
            notify(`${Fmt.month(_mc.month, { long: true })} reopened`, 'success');
            await loadMonthClose();
        } catch (err) {
            notify('Could not reopen: ' + errText(err), 'danger');
        }
    });
    wire('bgMcReport', 'click', e => {
        e.preventDefault();
        const id = e.currentTarget.dataset.reportId;
        if (!id) return;
        window._reportsOpenId = id;
        window.navigationManager.showPage('reports');
    });
}

// ── Dashboard layout: movable, hideable blocks ──────────────────────────────
// Every direct `.dash-block` child of #dashBlocks is one unit. The saved layout
// is {order, hidden} of block ids, stored on the server (app_settings) so every
// device shows the same dashboard; localStorage only holds a copy to apply
// before the server answers, so the page does not jump on load.

// Block ids that were merged into another block: saved layouts still name
// them. "upcoming" (UX round 8) is now part of "cashflow" ("Coming up").
const DASH_RETIRED_BLOCKS = { upcoming: 'cashflow' };
window.DASH_RETIRED_BLOCKS = DASH_RETIRED_BLOCKS;

/**
 * The layout to show: the saved order limited to blocks that exist, with any
 * block the saved layout does not mention placed after its nearest default
 * predecessor (so a block added in a later version lands where it was designed
 * to sit). Unknown and repeated ids are dropped. A retired id (`retired`,
 * old id → the block it was merged into) stands for its successor: the
 * merged block takes the earlier of the two places, and is hidden only when
 * every one of its ids the saved layout knows was hidden.
 */
function dashLayoutResolve(defaults, saved, retired = DASH_RETIRED_BLOCKS) {
    const known = new Set(defaults);
    const s = saved || {};
    const ret = retired || {};
    const to = id => (Object.prototype.hasOwnProperty.call(ret, id) ? ret[id] : id);
    const savedOrder = Array.isArray(s.order) ? s.order : [];
    const savedHidden = Array.isArray(s.hidden) ? s.hidden : [];
    const order = [];
    savedOrder.map(to).forEach(id => {
        if (known.has(id) && !order.includes(id)) order.push(id);
    });
    defaults.forEach((id, i) => {
        if (order.includes(id)) return;
        let at = 0;
        for (let j = i - 1; j >= 0; j--) {
            const k = order.indexOf(defaults[j]);
            if (k !== -1) { at = k + 1; break; }
        }
        order.splice(at, 0, id);
    });
    const mentioned = new Set(savedOrder.concat(savedHidden));
    const hiddenSet = new Set(savedHidden);
    const hidden = [];
    savedHidden.forEach(raw => {
        const id = to(raw);
        if (!known.has(id) || hidden.includes(id)) return;
        const members = [id].concat(Object.keys(ret).filter(k => ret[k] === id))
            .filter(m => mentioned.has(m));
        if (members.every(m => hiddenSet.has(m))) hidden.push(id);
    });
    return { order, hidden };
}
window.dashLayoutResolve = dashLayoutResolve;

/** `order` with `id` moved one place up (delta -1) or down (+1); ends stay put. */
function dashLayoutMove(order, id, delta) {
    const out = order.slice();
    const i = out.indexOf(id);
    const j = i + delta;
    if (i === -1 || j < 0 || j >= out.length) return out;
    out.splice(i, 1);
    out.splice(j, 0, id);
    return out;
}
window.dashLayoutMove = dashLayoutMove;

const DASH_LAYOUT_CACHE = 'pfmDashLayout';
const _dashLayout = { defaults: null, current: null, loaded: false, wired: false, sortable: null, lead: 'total_value' };

// The lead KPI tile's figure (DASH_LEADS in pfm_pages.js), saved with the layout.
window.dashLeadCurrent = () => _dashLayout.lead || 'total_value';

// Take the lead from a stored layout (server or cache) and show it.
function _dashSetLead(value, rerender) {
    _dashLayout.lead = window.dashLeadResolve ? window.dashLeadResolve(value) : 'total_value';
    const sel = document.getElementById('dashLeadSelect');
    if (sel) sel.value = _dashLayout.lead;
    if (rerender && window._dashLastSummary && window.renderDashKpis) window.renderDashKpis(window._dashLastSummary);
}

/** The layout as saved: {order, hidden} plus `lead` unless it is the default. Pure. */
function dashLayoutPayload(layout, lead) {
    const out = { order: (layout && layout.order) || [], hidden: (layout && layout.hidden) || [] };
    if (lead && lead !== 'total_value') out.lead = lead;
    return out;
}
window.dashLayoutPayload = dashLayoutPayload;

function _dashBlockEls() {
    const root = document.getElementById('dashBlocks');
    return root ? Array.from(root.children).filter(el => el.classList.contains('dash-block')) : [];
}

function _dashLayoutCacheRead() {
    try { return JSON.parse(localStorage.getItem(DASH_LAYOUT_CACHE) || 'null'); } catch (e) { return null; }
}

function _dashLayoutCacheWrite(layout) {
    try { localStorage.setItem(DASH_LAYOUT_CACHE, JSON.stringify(layout)); } catch (e) { /* private mode */ }
}

// Put the blocks in the layout's order and mark the hidden ones.
function applyDashLayout(saved) {
    const root = document.getElementById('dashBlocks');
    if (!root) return;
    const els = _dashBlockEls();
    if (!_dashLayout.defaults) _dashLayout.defaults = els.map(el => el.dataset.block);
    const layout = dashLayoutResolve(_dashLayout.defaults, saved);
    _dashLayout.current = layout;
    const byId = {};
    els.forEach(el => { byId[el.dataset.block] = el; });
    layout.order.forEach(id => root.appendChild(byId[id]));
    els.forEach(el => {
        const off = layout.hidden.includes(el.dataset.block);
        el.classList.toggle('dash-block-off', off);
        const eye = el.querySelector('[data-dash-eye]');
        if (eye) {
            const title = el.dataset.blockTitle || el.dataset.block;
            eye.setAttribute('aria-label', (off ? 'Show ' : 'Hide ') + title);
            eye.setAttribute('title', off ? 'Hidden. Show this block' : 'Hide this block');
            eye.innerHTML = `<i class="bi ${off ? 'bi-eye-slash' : 'bi-eye'}"></i>`;
        }
    });
    _dashApplyFold();
}
window.applyDashLayout = applyDashLayout;

// ── Dashboard fold: the first few sections, the rest one tap away ───────────
// The default first screen answers five questions (DESIGN.md, "Dashboard
// blocks"): what needs me (strip, This week), what changed (Net worth), what
// is coming (Coming up) and how am I tracking (Your progress); the KPI row
// above the blocks answers how much I have. Risk is the sixth block above the
// fold on desktop (owner decision, UX round 10). Phones keep four sections
// under the tiles: the strip moves up into the KPI row there
// (_dashPlaceStrip), so its empty block is not counted, and Risk stays one
// tap away (four tall tiles would push Coming up and Progress off screen).
const DASH_FOLD_KEEP = 6;
const DASH_FOLD_KEEP_PHONE = 4;
// The two-column grid (min-width 1800px, see styles.css) shows about twice
// the blocks in the same height, so more stay above the fold there.
const DASH_FOLD_KEEP_WIDE = 8;
const DASH_WIDE_QUERY = '(min-width: 1800px)';
const DASH_PHONE_QUERY = '(max-width: 575.98px)';
const DASH_FOLD_PREF = 'pfmDashShowAll';

/** How many visible blocks stay above the fold at a width (pure). */
function dashFoldKeep(media) {
    const m = media || {};
    if (m.wide) return DASH_FOLD_KEEP_WIDE;
    if (m.phone) return DASH_FOLD_KEEP_PHONE;
    return DASH_FOLD_KEEP;
}
window.dashFoldKeep = dashFoldKeep;

/**
 * Ids of the visible blocks past the first `keep`, in layout order; a block
 * in `skip` (the attention block while its strip sits in the KPI row) is
 * neither counted nor folded.
 */
function dashFoldedIds(layout, keep, skip) {
    if (!layout) return [];
    const out = new Set(skip || []);
    const visible = layout.order.filter(id => !layout.hidden.includes(id) && !out.has(id));
    return visible.slice(keep);
}
window.dashFoldedIds = dashFoldedIds;

/**
 * Whether the strip moves up into the KPI row (pure): on a phone, outside
 * Customize, when the attention block is shown and the first visible block
 * (a user who moved it down keeps it where they put it).
 */
function dashStripInKpis(layout, opts) {
    const o = opts || {};
    if (!layout || !o.phone || o.editing) return false;
    const visible = layout.order.filter(id => !layout.hidden.includes(id));
    return visible[0] === 'attention';
}
window.dashStripInKpis = dashStripInKpis;

// On a phone the strip sits right under the lead tile, above the secondary
// tiles (UX round 10): what needs me comes before the smaller figures. It
// moves back into its block at other widths and in Customize.
function _dashPlaceStrip(inKpis) {
    const strip = document.getElementById('dashAttention');
    const block = document.querySelector('#dashBlocks > .dash-block[data-block="attention"]');
    const kpis = document.getElementById('dashKpis');
    if (!strip || !block || !kpis) return;
    let slot = document.getElementById('dashAttnPhoneSlot');
    if (inKpis) {
        if (!slot) {
            slot = document.createElement('div');
            slot.id = 'dashAttnPhoneSlot';
            slot.className = 'col-12 dash-attn-phone-slot';
            const lead = kpis.firstElementChild;
            kpis.insertBefore(slot, lead ? lead.nextSibling : null);
        }
        if (strip.parentElement !== slot) slot.appendChild(strip);
    } else {
        if (strip.parentElement !== block) block.appendChild(strip);
        if (slot) slot.remove();
    }
    block.classList.toggle('dash-attn-moved', !!inKpis);
}

// ── Dashboard grid on wide screens (CSS: #dashBlocks at min-width 1800px) ──
// Blocks that need the full row: the strip, and the investments and cash
// groups, which already hold two columns of their own. Every other block
// takes half a row; a block id not listed here (a future block) also does.
const DASH_WIDE_BLOCKS = ['attention', 'investments', 'cash'];

/**
 * Ids that span the full row in the two-column dashboard grid, from the
 * shown blocks in layout order ([{id, wide}]). A half block left alone on
 * its row (its neighbour is wide, hidden, empty or there is none) widens too,
 * so the grid never leaves a hole and never reorders the user's blocks.
 */
function dashGridFullIds(entries) {
    const full = [];
    let pending = null;
    (entries || []).forEach(e => {
        if (e.wide) {
            if (pending) full.push(pending);
            pending = null;
            full.push(e.id);
        } else if (pending) {
            pending = null;
        } else {
            pending = e.id;
        }
    });
    if (pending) full.push(pending);
    return full;
}
window.dashGridFullIds = dashGridFullIds;

/**
 * The wide grid's plan from the shown blocks in layout order, with their
 * natural heights ([{id, wide, h}]): `full` as dashGridFullIds, and `tall`,
 * blocks that span two grid rows. When the two halves of a row differ in
 * height by at least half of the next half block, the taller one spans two
 * rows and that next block sits under the shorter one (CSS auto-placement
 * puts it there without reordering), so a short block beside a tall one
 * leaves no hole. Without heights (h 0) the plan is dashGridFullIds.
 */
function dashGridPlan(entries) {
    const list = entries || [];
    const full = [];
    const tall = [];
    for (let i = 0; i < list.length; i++) {
        const a = list[i];
        const b = list[i + 1];
        if (a.wide) { full.push(a.id); continue; }
        if (!b || b.wide) { full.push(a.id); continue; }
        const c = list[i + 2];
        const ha = Number(a.h) || 0;
        const hb = Number(b.h) || 0;
        const hc = c && !c.wide ? Number(c.h) || 0 : 0;
        if (ha && hb && hc && Math.abs(ha - hb) >= hc / 2) {
            tall.push(ha > hb ? a.id : b.id);
            i += 2;
        } else {
            i += 1;
        }
    }
    return { full, tall };
}
window.dashGridPlan = dashGridPlan;

// A block whose every top-level element is hidden inline (its loader found
// nothing to show) takes no grid cell.
function _dashBlockEmpty(el) {
    // The attention block whose strip moved up into the KPI row (phones).
    if (el.classList.contains('dash-attn-moved')) return true;
    const kids = Array.from(el.children).filter(ch => !ch.classList.contains('dash-block-bar'));
    return kids.length > 0 && kids.every(ch => ch.style.display === 'none');
}

function _dashApplyGrid() {
    const root = document.getElementById('dashBlocks');
    const els = _dashBlockEls();
    const wideGrid = !!(window.matchMedia && window.matchMedia(DASH_WIDE_QUERY).matches)
        && root && !root.classList.contains('dash-editing');
    // Natural heights: .dash-measure turns off the row stretch for one
    // synchronous layout (no paint in between).
    if (wideGrid) root.classList.add('dash-measure');
    const entries = [];
    els.forEach(el => {
        const empty = _dashBlockEmpty(el);
        el.classList.toggle('dash-block-empty', empty);
        const shown = !empty && !el.classList.contains('dash-block-off')
            && !el.classList.contains('dash-block-folded');
        if (shown) {
            entries.push({
                id: el.dataset.block,
                wide: DASH_WIDE_BLOCKS.includes(el.dataset.block),
                h: wideGrid ? el.offsetHeight : 0,
            });
        }
    });
    if (wideGrid) root.classList.remove('dash-measure');
    const plan = dashGridPlan(entries);
    const full = new Set(plan.full);
    const tall = new Set(plan.tall);
    els.forEach(el => {
        el.classList.toggle('dash-span-full', full.has(el.dataset.block));
        el.classList.toggle('dash-span-tall', tall.has(el.dataset.block));
    });
}

// Loaders show and hide cards after the layout is applied: re-pair the grid
// whenever an inline display changes inside #dashBlocks (once per frame).
function _dashWatchGrid() {
    const root = document.getElementById('dashBlocks');
    if (!root || root._gridWatch || !window.MutationObserver) return;
    let queued = false;
    root._gridWatch = new MutationObserver(() => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; _dashApplyGrid(); });
    });
    root._gridWatch.observe(root, { subtree: true, attributes: true, attributeFilter: ['style'] });
    // Cards change height as their loaders fill them: re-plan the wide grid
    // (which block spans two rows) when a block's content resizes. The plan
    // reads natural heights, so its own stretch does not feed back.
    if (window.ResizeObserver) {
        const ro = new ResizeObserver(() => {
            if (queued || !(window.matchMedia && window.matchMedia(DASH_WIDE_QUERY).matches)) return;
            queued = true;
            requestAnimationFrame(() => { queued = false; _dashApplyGrid(); });
        });
        // The card bodies' children: the cards themselves stretch with the row.
        root.querySelectorAll(':scope > .dash-block .card-body > *, :scope > .dash-block > :not(.row)')
            .forEach(el => ro.observe(el));
        root._gridResize = ro;
    }
    // Crossing the grid or phone breakpoint changes how many blocks stay
    // above the fold.
    [DASH_WIDE_QUERY, DASH_PHONE_QUERY].forEach(q => {
        const mq = window.matchMedia && window.matchMedia(q);
        if (mq && mq.addEventListener) mq.addEventListener('change', () => _dashApplyFold());
    });
}

function _dashShowAll() {
    try { return localStorage.getItem(DASH_FOLD_PREF) === '1'; } catch (e) { return false; }
}

function _dashApplyFold() {
    const root = document.getElementById('dashBlocks');
    if (!root || !_dashLayout.current) return;
    const mm = q => !!(window.matchMedia && window.matchMedia(q).matches);
    const phone = mm(DASH_PHONE_QUERY);
    const inKpis = dashStripInKpis(_dashLayout.current, { phone, editing: root.classList.contains('dash-editing') });
    _dashPlaceStrip(inKpis);
    const extra = dashFoldedIds(_dashLayout.current, dashFoldKeep({ wide: mm(DASH_WIDE_QUERY), phone }), inKpis ? ['attention'] : []);
    const showAll = _dashShowAll();
    const folded = new Set(showAll ? [] : extra);
    const els = _dashBlockEls();
    els.forEach(el => el.classList.toggle('dash-block-folded', folded.has(el.dataset.block)));
    _dashApplyGrid();
    let fold = document.getElementById('dashFold');
    if (!extra.length) { if (fold) fold.remove(); return; }
    if (!fold) {
        fold = document.createElement('div');
        fold.id = 'dashFold';
        fold.className = 'dash-fold';
        fold.addEventListener('click', e => {
            if (!e.target.closest('button')) return;
            try { localStorage.setItem(DASH_FOLD_PREF, _dashShowAll() ? '0' : '1'); } catch (err) { /* private mode */ }
            _dashApplyFold();
        });
    }
    const titles = extra.map(id => {
        const el = els.find(x => x.dataset.block === id);
        return el ? (el.dataset.blockTitle || id) : id;
    });
    fold.innerHTML = showAll
        ? `<button type="button" class="btn btn-sm btn-outline-secondary" aria-expanded="true"><i class="bi bi-chevron-up me-1"></i>Show fewer sections</button>`
        : `<button type="button" class="btn btn-sm btn-outline-secondary" aria-expanded="false"><i class="bi bi-chevron-down me-1"></i>Show ${extra.length} more sections</button>
           <div class="small text-muted mt-1">${esc(titles.join(' · '))}</div>`;
    // Sits after the last section shown: before the first folded one, or at the end.
    const firstFolded = els.find(el => folded.has(el.dataset.block));
    if (firstFolded) root.insertBefore(fold, firstFolded);
    else root.appendChild(fold);
}

async function _dashLayoutSave() {
    const layout = dashLayoutPayload(_dashLayout.current, _dashLayout.lead);
    _dashLayoutCacheWrite(layout);
    try {
        await window.apiClient.saveDashboardLayout(layout);
    } catch (err) {
        notify('Could not save the dashboard layout: ' + errText(err), 'danger');
    }
}

function setDashEditing(on) {
    const root = document.getElementById('dashBlocks');
    if (!root) return;
    root.classList.toggle('dash-editing', on);
    document.getElementById('dashEditBar')?.classList.toggle('dash-edit-on', on);
    document.getElementById('dashCustomizeBtn')?.classList.toggle('active', on);
    // Drag is an extra: without the library (blocked CDN) the arrows still work.
    if (on && !_dashLayout.sortable && window.Sortable && typeof window.Sortable.create === 'function') {
        try {
            _dashLayout.sortable = window.Sortable.create(root, {
                draggable: '.dash-block',
                handle: '.dash-block-handle',
                animation: 150,
                onEnd: () => {
                    const order = _dashBlockEls().map(el => el.dataset.block);
                    applyDashLayout({ order, hidden: _dashLayout.current.hidden });
                    _dashLayoutSave();
                },
            });
        } catch (err) {
            _dashLayout.sortable = null;
        }
    }
    // The strip goes back into its block while editing (phones).
    _dashApplyFold();
}
window.setDashEditing = setDashEditing;

function _dashLayoutWire() {
    const root = document.getElementById('dashBlocks');
    _dashBlockEls().forEach(el => {
        if (el.querySelector(':scope > .dash-block-bar')) return;
        // data-block-title is authored markup; dataset gives it decoded, so escape.
        const title = esc(el.dataset.blockTitle || el.dataset.block);
        const bar = document.createElement('div');
        bar.className = 'dash-block-bar';
        bar.innerHTML = `
            <span class="dash-block-handle" title="Drag to move"><i class="bi bi-grip-vertical text-muted"></i><span class="dash-block-title">${title}</span></span>
            <button type="button" class="btn btn-sm btn-link" data-dash-move="-1" aria-label="Move ${title} up" title="Move up"><i class="bi bi-arrow-up"></i></button>
            <button type="button" class="btn btn-sm btn-link" data-dash-move="1" aria-label="Move ${title} down" title="Move down"><i class="bi bi-arrow-down"></i></button>
            <button type="button" class="btn btn-sm btn-link" data-dash-eye></button>`;
        el.prepend(bar);
    });
    root.addEventListener('click', e => {
        const btn = e.target.closest('[data-dash-move], [data-dash-eye]');
        const block = btn && btn.closest('.dash-block');
        if (!block || !_dashLayout.current) return;
        const id = block.dataset.block;
        const cur = _dashLayout.current;
        if (btn.hasAttribute('data-dash-eye')) {
            const hidden = cur.hidden.includes(id) ? cur.hidden.filter(x => x !== id) : cur.hidden.concat(id);
            applyDashLayout({ order: cur.order, hidden });
        } else {
            applyDashLayout({ order: dashLayoutMove(cur.order, id, Number(btn.dataset.dashMove)), hidden: cur.hidden });
            btn.focus();
        }
        _dashLayoutSave();
    });
    document.getElementById('dashCustomizeBtn')?.addEventListener('click', () =>
        setDashEditing(!root.classList.contains('dash-editing')));
    // Done hides the edit bar it sits in: focus goes back to Customize.
    document.getElementById('dashLayoutDone')?.addEventListener('click', () => {
        setDashEditing(false);
        document.getElementById('dashCustomizeBtn')?.focus();
    });
    document.getElementById('dashLeadSelect')?.addEventListener('change', e => {
        _dashSetLead(e.target.value, true);
        _dashLayoutSave();
    });
    document.getElementById('dashLayoutReset')?.addEventListener('click', async () => {
        const ok = await confirmDialog({
            title: 'Reset the dashboard layout?',
            message: 'Every block goes back to its default place and hidden blocks are shown again.',
            confirmLabel: 'Reset',
        });
        if (!ok) return;
        applyDashLayout(null);
        _dashSetLead(null, true);
        _dashLayoutSave();
    });
}

// Called on every dashboard load: wires once, then asks the server once.
async function initDashLayout() {
    const root = document.getElementById('dashBlocks');
    if (!root) return;
    if (!_dashLayout.wired) {
        _dashLayout.wired = true;
        _dashLayoutWire();
        _dashWatchGrid();
        dashWatchFailures();
        const cached = _dashLayoutCacheRead();
        _dashSetLead(cached && cached.lead, false);
        applyDashLayout(cached);
    }
    if (_dashLayout.loaded) return;
    try {
        const saved = await window.apiClient.getDashboardLayout();
        _dashLayout.loaded = true;
        // Don't move blocks under the user's hands if they already started editing.
        if (!root.classList.contains('dash-editing')) {
            applyDashLayout(saved);
            _dashSetLead(saved && saved.lead, true);
        }
        _dashLayoutCacheWrite(dashLayoutPayload(_dashLayout.current, _dashLayout.lead));
    } catch (err) {
        // The cached (or default) layout stays; the next dashboard load retries.
    }
}
window.initDashLayout = initDashLayout;

// ── Dashboard: load a block when it is shown ───────────────────────────────
// A folded block ("Show N more sections"), a block switched off in Edit and
// a block below the screen load their data only when they come into view
// (400px early), so the first screen gets the server to itself. A block
// whose cards are all hidden (its loader decides whether it shows at all)
// loads at once.

/**
 * Run `load` once `el` is shown: not parked (env.isParked) and either empty
 * (env.isEmpty, it takes no space, so its loader decides) or within 400px of
 * the viewport. Watches the class attribute while parked. Without
 * IntersectionObserver it loads at once. Returns { cancel(), done() }.
 * env: { IntersectionObserver, MutationObserver, isParked(el), isEmpty(el) }.
 */
function pfmLoadWhenShown(el, load, env) {
    const e = env || {};
    const IO = 'IntersectionObserver' in e ? e.IntersectionObserver : window.IntersectionObserver;
    const MO = 'MutationObserver' in e ? e.MutationObserver : window.MutationObserver;
    const isParked = e.isParked || (x => x.classList.contains('dash-block-folded') || x.classList.contains('dash-block-off'));
    const isEmpty = e.isEmpty || (() => false);
    let fired = false;
    let io = null;
    let mo = null;
    const stop = () => {
        if (io) { io.disconnect(); io = null; }
        if (mo) { mo.disconnect(); mo = null; }
    };
    const run = () => {
        if (fired) return;
        fired = true;
        stop();
        load();
    };
    const check = () => {
        if (fired) return;
        if (isParked(el)) {
            if (io) { io.disconnect(); io = null; }
            return;
        }
        if (!IO || isEmpty(el)) { run(); return; }
        if (!io) {
            io = new IO(entries => {
                if (entries.some(en => en.isIntersecting)) run();
            }, { rootMargin: '400px 0px' });
            io.observe(el);
        }
    };
    if (!el || (!MO && isParked(el))) { run(); return { cancel() {}, done: () => fired }; }
    if (MO) {
        mo = new MO(check);
        mo.observe(el, { attributes: true, attributeFilter: ['class'] });
    }
    check();
    return { cancel() { fired = true; stop(); }, done: () => fired };
}
window.pfmLoadWhenShown = pfmLoadWhenShown;

// The pending block loads of the last Dashboard load; a new load (Refresh,
// coming back to the page) cancels them and schedules its own.
let _dashDeferred = [];

function dashCancelDeferred() {
    _dashDeferred.forEach(h => h.cancel());
    _dashDeferred = [];
}
window.dashCancelDeferred = dashCancelDeferred;

/** Load a Dashboard block's data (`fns`, each called once) when it is shown. */
function dashLoadWhenShown(blockId, ...fns) {
    const root = document.getElementById('dashBlocks');
    const el = root ? root.querySelector(`:scope > .dash-block[data-block="${blockId}"]`) : null;
    const load = () => fns.forEach(fn => {
        try {
            Promise.resolve(fn()).catch(err => console.error(`Dashboard ${blockId} failed:`, err));
        } catch (err) { console.error(`Dashboard ${blockId} failed:`, err); }
    });
    _dashDeferred.push(pfmLoadWhenShown(el, load, { isEmpty: _dashBlockEmpty }));
}
window.dashLoadWhenShown = dashLoadWhenShown;

// ── Dashboard: "N sections didn't load · Retry all" ─────────────────────────
// Each section fails on its own with its card error; when two or more did,
// one line above the blocks says how many and retries only those.

/**
 * The failed Dashboard sections from the error markers on the page
 * ([{section, retry}]): the number of distinct sections and the retries for
 * "Retry all", each once. 'pfmReloadDashboard' (the KPI row's retry) reloads
 * the summary and every shown block, so it then runs alone. Pure.
 */
function dashFailurePlan(entries) {
    const sections = new Set();
    const retries = [];
    (entries || []).forEach(e => {
        if (!e || !e.section) return;
        sections.add(e.section);
        if (e.retry && !retries.includes(e.retry)) retries.push(e.retry);
    });
    return {
        count: sections.size,
        retries: retries.includes('pfmReloadDashboard') ? ['pfmReloadDashboard'] : retries,
    };
}
window.dashFailurePlan = dashFailurePlan;

// Error markers on the Dashboard: card errors (their section is their block,
// or the KPI row) and strip groups that did not load (data-dash-failed).
function _dashCollectFailures() {
    const page = document.getElementById('dashboardPage');
    if (!page) return [];
    const out = [];
    page.querySelectorAll('.pfm-card-error').forEach(el => {
        if (el.closest('#dashFailLine') || el.closest('#dashAttentionDetail')) return;
        const block = el.closest('.dash-block');
        if (block && (block.classList.contains('dash-block-off') || block.classList.contains('dash-block-folded'))) return;
        const btn = el.querySelector('[data-pfm-retry]');
        out.push({ section: block ? block.dataset.block : 'kpis', retry: btn ? btn.dataset.pfmRetry : '' });
    });
    page.querySelectorAll('[data-dash-failed]').forEach(el => {
        if (el.style.display === 'none') return;
        out.push({ section: 'attention', retry: el.dataset.dashFailed });
    });
    return out;
}

function _dashRenderFailLine() {
    const line = document.getElementById('dashFailLine');
    if (!line) return;
    const plan = dashFailurePlan(_dashCollectFailures());
    const key = plan.count >= 2 ? `${plan.count}|${plan.retries.join(',')}` : '';
    if (line.dataset.key === key) return;
    line.dataset.key = key;
    line._plan = plan;
    if (!key) { line.hidden = true; line.innerHTML = ''; return; }
    line.innerHTML = '<i class="bi bi-exclamation-circle pfm-card-error-icon" aria-hidden="true"></i>'
        + `<span>${plan.count} sections didn't load</span> · `
        + '<button type="button" class="btn btn-link btn-sm pfm-retry" data-dash-retry-all>Retry all</button>';
    line.hidden = false;
}

// Watch the Dashboard for card errors appearing and going (once per frame).
function dashWatchFailures() {
    const page = document.getElementById('dashboardPage');
    const line = document.getElementById('dashFailLine');
    if (!page || !line || page._failWatch || !window.MutationObserver) return;
    let queued = false;
    page._failWatch = new MutationObserver(() => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; _dashRenderFailLine(); });
    });
    page._failWatch.observe(page, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-dash-failed', 'class'] });
    line.addEventListener('click', e => {
        const btn = e.target.closest('[data-dash-retry-all]');
        if (!btn || !line._plan) return;
        btn.disabled = true;
        btn.textContent = 'Trying again…';
        line._plan.retries.forEach(id => pfmRunRetry(id));
    });
}
window.dashWatchFailures = dashWatchFailures;

// ── Dashboard: Net worth card ───────────────────────────────────────────────

/**
 * The "what changed" window the card shows: the last month when the history
 * reaches back that far, else since the first snapshot; null under two snapshots.
 */
function dashNwWindow(history) {
    const wins = nwChangeWindows(history);
    if (!wins.length) return null;
    return wins.find(w => w.key === '1m' && w.available) || wins.find(w => w.key === 'all');
}
window.dashNwWindow = dashNwWindow;

/**
 * The card's headline: the live balance-sheet total (the same figure the Net
 * Worth page shows) when it loaded, else the latest stored snapshot. The
 * label always names which one it is.
 */
function dashNwHeadline(sheet, latestSnapshot) {
    const raw = sheet && sheet.totals ? sheet.totals.net_worth_eur : null;
    const live = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
    if (Number.isFinite(live)) {
        return { value: live, label: nwBasisLabel('live', sheet.as_of), live: true };
    }
    const snap = latestSnapshot || {};
    return { value: snap.net_worth_eur, label: nwBasisLabel('snapshot', snap.snapshot_date), live: false };
}
window.dashNwHeadline = dashNwHeadline;

let _dashNwChart = null;

async function loadDashboardNetWorth() {
    const area = document.getElementById('dashNwArea');
    if (!area) return;
    ccApplyHelpTitle('dashNwHelp', 'dashNetWorth');
    let history;
    // The live total is optional: without it the card falls back to the
    // latest snapshot and says so.
    const sheetP = window.apiClient.getBalanceSheet().catch(() => null);
    try {
        history = await window.apiClient.getNetworthSnapshots(240);
    } catch (err) {
        area.innerHTML = cardErrorHtml('net worth history', err, 'loadDashboardNetWorth');
        return;
    }
    const m = nwHistoryModel(history, 'total');
    if (!m.count) {
        area.innerHTML = `<div class="text-muted small">${esc(m.note)}</div>`;
        return;
    }
    const latest = history.snapshots[m.count - 1];
    const win = dashNwWindow(history);
    let change = null;
    let changeError = null;
    if (win) {
        try {
            change = nwChangeModel(await window.apiClient.getNetworthSnapshotChange(win.start, win.end));
        } catch (err) {
            changeError = err.message;
        }
    }
    const head = dashNwHeadline(await sheetP, latest);
    let changeHtml;
    if (!win) changeHtml = `<div class="small text-muted mt-2">${esc(m.note)}</div>`;
    else if (!change) changeHtml = `<div class="mt-2">${cardErrorHtml('what changed', changeError, 'loadDashboardNetWorth')}</div>`;
    else {
        const rows = change.rows.filter(r => !r.missing && r.text !== Fmt.money(0, 'EUR', 0));
        changeHtml = `
            <div class="small text-muted mt-2">${esc(win.label)}, to the snapshot of ${esc(Fmt.date(win.end))}</div>
            <div class="fs-5 fw-bold ${change.netClass}">${Fmt.amt(esc(change.net))}</div>
            ${rows.map(r => `<div class="d-flex justify-content-between small"><span class="text-muted">${esc(r.label)}</span><span class="${r.cls}">${Fmt.amt(esc(r.text))}</span></div>`).join('')}`;
    }
    area.innerHTML = `
        <div class="row g-3 align-items-center">
            <div class="col-12 col-md-4">
                <div class="small text-muted">${esc(head.label)}</div>
                <div class="fs-3 fw-bold">${Fmt.amt(esc(ccMoney(head.value)))}</div>
                ${changeHtml}
            </div>
            <div class="col-12 col-md-8">
                <div id="dashNwChartWrap" class="pfm-chart" style="--pfm-chart-min:190px;--pfm-chart-max:320px;${m.hasChart ? '' : 'display:none;'}"><canvas id="dashNwChart"></canvas></div>
            </div>
        </div>`;
    if (_dashNwChart) { _dashNwChart.destroy(); _dashNwChart = null; }
    if (!m.hasChart) return;
    try {
        const s = m.series[0];
        _dashNwChart = new Chart(document.getElementById('dashNwChart'), {
            type: 'line',
            data: {
                labels: m.labels.map(d => Fmt.date(d)),
                datasets: [{
                    label: s.label, data: s.data, borderColor: cssVar(s.color), backgroundColor: cssVar(s.color),
                    pointRadius: m.count > 60 ? 0 : 2, tension: 0.1, spanGaps: false,
                }],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false }, tooltip: { callbacks: chartEurTooltip } },
                scales: {
                    x: { ticks: { maxTicksLimit: 6 } },
                    y: { ticks: { callback: v => Fmt.money(v, 'EUR', 0) } },
                },
            },
        });
    } catch (err) {
        const wrap = document.getElementById('dashNwChartWrap');
        if (wrap) wrap.style.display = 'none';
    }
}
window.loadDashboardNetWorth = loadDashboardNetWorth;

// ── Dashboard: Cash-flow outlook card ───────────────────────────────────────

/**
 * Text-free model of the forecast for the dashboard card. A figure the
 * forecast could not work out stays null (the card prints "not available");
 * bills dated before the data-through date are already in the balance.
 */
function dashCashflowModel(fc, maxBills = 5) {
    const f = fc || {};
    const num = v => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
    const through = f.data_through || null;
    const tm = f.this_month || {};
    const months = Array.isArray(f.next_months) ? f.next_months : [];
    let low = null;
    months.forEach(mo => {
        const v = num(mo.projected_balance_eur);
        if (v !== null && (low === null || v < low.value)) low = { value: v, month: mo.month };
    });
    const upcoming = (Array.isArray(f.known_bills) ? f.known_bills : [])
        .filter(b => b && b.date && (!through || String(b.date) >= through))
        .sort((a, b) => String(a.date).localeCompare(String(b.date)));
    return {
        hasData: !!through,
        dataThrough: through,
        month: tm.month || null,
        balanceNow: num((f.balance || {}).start_eur),
        monthEnd: num(tm.projected_balance_end_eur),
        low: low ? low.value : null,
        lowMonth: low ? low.month : null,
        monthsAhead: months.length,
        bills: upcoming.slice(0, maxBills).map(b => ({
            date: b.date, merchant: b.merchant || '', amount: num(b.amount_eur), kind: b.kind || 'spending',
        })),
        moreBills: Math.max(0, upcoming.length - maxBills),
        belowZero: f.first_below_zero || null,
        staleAccounts: (Array.isArray(f.accounts) ? f.accounts : []).filter(a => a && a.stale).map(a => a.name || ''),
    };
}
window.dashCashflowModel = dashCashflowModel;

// One forecast call feeds both the Cash-flow outlook and the Upcoming card:
// the outlook asks for a fresh one on each dashboard load, Upcoming reuses it.
let _dashFcPromise = null;
function _dashForecast(fresh) {
    if (fresh || !_dashFcPromise) {
        const p = window.apiClient.getCashflowForecast(3);
        _dashFcPromise = p;
        // A failed forecast is asked again next time, not reused.
        p.catch(() => { if (_dashFcPromise === p) _dashFcPromise = null; });
    }
    return _dashFcPromise;
}

// The "Coming up" block: the outlook asks for a fresh forecast, the dated
// list reuses it. Its Try again runs both.
function loadDashboardComingUp() {
    return Promise.all([loadDashboardCashflow(), loadDashboardUpcoming()]);
}
window.loadDashboardComingUp = loadDashboardComingUp;

async function loadDashboardCashflow() {
    const area = document.getElementById('dashCfArea');
    if (!area) return;
    ccApplyHelpTitle('dashCfHelp', 'dashCashflow');
    let fc;
    try {
        fc = await _dashForecast(true);
    } catch (err) {
        area.innerHTML = cardErrorHtml('the cash-flow forecast', err, 'loadDashboardComingUp');
        return;
    }
    const m = dashCashflowModel(fc);
    if (!m.hasData) {
        area.innerHTML = '<div class="text-muted small">No bank statements imported yet, so there is nothing to project.</div>';
        return;
    }
    const tile = (label, value, sub, cls) => `
        <div class="col-12 col-sm-4">
            <div class="small text-muted">${esc(label)}</div>
            <div class="fs-5 fw-bold ${cls || ''}">${Fmt.amt(esc(ccMoney(value)))}</div>
            <div class="small text-muted">${esc(sub || '')}</div>
        </div>`;
    const neg = v => (v !== null && v < 0 ? 'text-danger' : '');
    const tiles = [
        tile('Bank balance', m.balanceNow, `data through ${Fmt.date(m.dataThrough)}`, neg(m.balanceNow)),
        tile('Projected month end', m.monthEnd, m.month ? monthKeyLabel(m.month) : '', neg(m.monthEnd)),
        tile(`Lowest, next ${m.monthsAhead} months`, m.low, m.lowMonth ? `end of ${monthKeyLabel(m.lowMonth)}` : '', neg(m.low)),
    ].join('');
    const notes = [];
    if (m.belowZero) notes.push(`<div class="small text-danger"><i class="bi bi-exclamation-triangle me-1"></i>The projected balance goes below zero in ${esc(monthKeyLabel(m.belowZero))}.</div>`);
    if (m.staleAccounts.length) notes.push(`<div class="small text-warning"><i class="bi bi-exclamation-triangle me-1"></i>No recent import for ${esc(m.staleAccounts.join(', '))}; the outlook starts from older data.</div>`);
    // The bills themselves are in the dated list below (loadDashboardUpcoming):
    // the outlook and that list used to show the same bills twice.
    area.innerHTML = `
        <div class="row g-3">${tiles}</div>
        ${notes.length ? `<div class="mt-2">${notes.join('')}</div>` : ''}
        <div class="small text-muted mt-2">An estimate from past averages and recurring charges; bank accounts only.</div>`;
}
window.loadDashboardCashflow = loadDashboardCashflow;

// ── Dashboard: Upcoming card ────────────────────────────────────────────────

const DASH_UPCOMING_ICONS = { bill: 'bi-receipt', planned: 'bi-calendar-event', tax: 'bi-bank', review: 'bi-journal-check' };

/**
 * One dated list for the next `days` days: recurring bills, open planned
 * items, estimated tax and journal decisions due for review. `amount` is the
 * signed effect on the bank balance (null for a review or an unconverted
 * item). Bills run from the data-through date, because a charge after the
 * latest import has not been seen yet; an item dated before `today` is
 * `overdue`. Either source may be null (it failed): the other still lists.
 */
function dashUpcomingModel(fc, decisions, today, days = 30, max = 8) {
    const f = fc || {};
    const num = v => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
    const to = _isoPlusDays(today, days);
    const from = f.data_through && f.data_through < today ? f.data_through : today;
    const events = [];
    (Array.isArray(f.known_bills) ? f.known_bills : []).forEach(b => {
        if (!b || !b.date || b.date < from || b.date > to) return;
        const amt = num(b.amount_eur);
        events.push({ date: b.date, type: 'bill', label: b.merchant || '', amount: amt === null ? null : -amt, tag: b.kind === 'savings' ? 'savings' : '' });
    });
    (Array.isArray(f.planned_items) ? f.planned_items : []).forEach(p => {
        if (!p || !p.date || p.date > to || p.status === 'done' || p.status === 'what_if') return;
        events.push({ date: p.date, type: 'planned', label: p.description || '', amount: num(p.amount_eur), tag: 'planned' });
    });
    (Array.isArray(f.tax_payments) ? f.tax_payments : []).forEach(t => {
        if (!t || !t.due || t.due < from || t.due > to) return;
        const amt = num(t.amount_eur);
        events.push({ date: t.due, type: 'tax', label: 'Quarterly tax ' + (t.quarter || ''), amount: amt === null ? null : -amt, tag: 'estimate' });
    });
    ((decisions && Array.isArray(decisions.items)) ? decisions.items : []).forEach(d => {
        if (!d || !d.review_on || d.review_on > to || d.reviewed_at) return;
        events.push({ date: d.review_on, type: 'review', label: 'Review: ' + (d.title || d.symbol || 'decision'), amount: null, tag: '' });
    });
    events.forEach(e => { e.overdue = e.date < today; });
    events.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
    const out = events.reduce((sum, e) => sum + (e.amount !== null && e.amount < 0 ? -e.amount : 0), 0);
    return { from, to, items: events.slice(0, max), more: Math.max(0, events.length - max), count: events.length, outEur: out };
}
window.dashUpcomingModel = dashUpcomingModel;

function _todayIso() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

async function loadDashboardUpcoming() {
    const area = document.getElementById('dashUpcomingArea');
    if (!area) return;
    ccApplyHelpTitle('dashUpcomingHelp', 'dashUpcoming');
    const [fc, dec] = await Promise.all([
        _dashForecast(false).then(v => ({ v, ok: true }), e => ({ e, ok: false })),
        window.apiClient.getDecisions('open').then(v => ({ v, ok: true }), e => ({ e, ok: false })),
    ]);
    const m = dashUpcomingModel(fc.v, dec.v, _todayIso());
    const missing = [];
    if (!fc.ok) missing.push(cardErrorHtml('bills, planned items and tax', fc.e, 'loadDashboardComingUp'));
    if (!dec.ok) missing.push(cardErrorHtml('decision reviews', dec.e, 'loadDashboardUpcoming'));
    const notes = missing.length ? `<div class="mt-1">${missing.join('')}</div>` : '';
    // "Nothing dated" is only true when every source answered.
    if (!m.count && missing.length) {
        area.innerHTML = notes;
        return;
    }
    if (!m.count) {
        area.innerHTML = `<div class="text-muted small">Nothing dated in the next 30 days.</div>${notes}`;
        return;
    }
    const rows = m.items.map(e => `
        <tr>
            <td class="ps-0 text-nowrap ${e.overdue ? 'text-danger' : 'text-muted'}">${esc(Fmt.date(e.date))}</td>
            <td class="text-truncate" style="max-width:0;width:100%;">
                <i class="bi ${DASH_UPCOMING_ICONS[e.type] || 'bi-dot'} text-muted me-1"></i>${esc(e.label)}
                ${e.overdue ? pfmTag('Overdue', 'bad') : ''}
                ${e.tag ? pfmTag(sentenceCase(e.tag)) : ''}
            </td>
            <td class="text-end pe-0 text-nowrap ${e.amount !== null && e.amount > 0 ? 'text-success' : ''}">${e.amount === null ? '' : Fmt.amt(esc(ccSignedMoney(e.amount, 2)))}</td>
        </tr>`).join('');
    area.innerHTML = `
        <table class="table table-sm mb-1"><tbody>${rows}</tbody></table>
        <div class="d-flex flex-wrap justify-content-between small text-muted">
            <span>${m.more ? `and ${m.more} more · ` : ''}until ${esc(Fmt.date(m.to))}</span>
            <span>Going out: ${Fmt.amt(esc(ccMoney(m.outEur)))}</span>
        </div>${notes}`;
}
window.loadDashboardUpcoming = loadDashboardUpcoming;

// ── Dashboard: Month close card ─────────────────────────────────────────────

/** The month-close state for the card: what is still open, and the figures. */
function dashMonthCloseModel(mc) {
    const c = mc || {};
    const list = Array.isArray(c.checklist) ? c.checklist : [];
    const open = list.filter(i => i && i.status !== 'ok');
    const fig = c.figures || {};
    let state;
    if (c.closed) state = c.closed.stale ? 'closed_stale' : 'closed';
    else state = c.ready ? 'ready' : 'open';
    return {
        month: c.month || null,
        state,
        total: list.length,
        openCount: open.length,
        open: open.map(i => ({ label: i.label || i.key || '', detail: i.detail || '', page: i.link_page || '' })),
        figures: [
            ['Income', fig.income_eur], ['Spending', fig.spending_eur],
            ['Savings', fig.savings_eur], ['Net', fig.net_eur],
        ].map(([label, value]) => ({ label, value: value === undefined ? null : value })),
    };
}
window.dashMonthCloseModel = dashMonthCloseModel;

const DASH_MC_STATE = {
    closed: [pfmTagClass('good'), 'Closed'],
    closed_stale: [pfmTagClass('warn'), 'Closed, changed since'],
    ready: [pfmTagClass(''), 'Ready to close'],
    open: [pfmTagClass(''), 'Not closed'],
};

async function loadDashboardMonthClose() {
    const area = document.getElementById('dashMcArea');
    if (!area) return;
    ccApplyHelpTitle('dashMcHelp', 'dashMonthClose');
    let mc;
    try {
        mc = await window.apiClient.getMonthClose();
    } catch (err) {
        area.innerHTML = cardErrorHtml('the month close', err, 'loadDashboardMonthClose');
        return;
    }
    const m = dashMonthCloseModel(mc);
    const [badgeCls, badgeText] = DASH_MC_STATE[m.state];
    const checks = m.openCount
        ? `<ul class="list-unstyled small mb-0">${m.open.map(i => `
            <li class="mb-1"><i class="bi bi-exclamation-circle text-warning me-1"></i><strong>${esc(i.label)}</strong>${i.detail ? ': ' + serverTextHtml(i.detail) : ''}
            ${i.page ? `<a href="#" class="ms-1" data-page="${esc(i.page)}">open</a>` : ''}</li>`).join('')}</ul>`
        : `<div class="small text-muted">${m.total ? `All ${m.total} checks pass.` : 'No checks to show.'}</div>`;
    area.innerHTML = `
        <div class="row g-3">
            <div class="col-12 col-lg-7">
                <div class="mb-2"><span class="fw-semibold">${esc(m.month ? monthKeyLabel(m.month) : '')}</span>
                    <span class="${badgeCls} ms-1">${esc(badgeText)}</span>
                    ${m.openCount ? `<span class="small text-muted ms-1">${m.openCount} of ${m.total} checks need a look</span>` : ''}</div>
                ${checks}
            </div>
            <div class="col-12 col-lg-5">
                <div class="row g-2">${m.figures.map(f => `
                    <div class="col-6"><div class="small text-muted">${esc(f.label)}</div><div class="fw-semibold">${Fmt.amt(esc(ccMoney(f.value)))}</div></div>`).join('')}
                </div>
            </div>
        </div>`;
}
window.loadDashboardMonthClose = loadDashboardMonthClose;

// ── Dashboard: Loans card ───────────────────────────────────────────────────

/** Per loan: balance, share of the original amount repaid, payment, end date. */
function dashLoansModel(loans) {
    const num = v => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
    const rows = (Array.isArray(loans) ? loans : []).map(l => {
        const balance = num(l.balance_eur);
        const principal = num(l.principal);
        // Only meaningful for a EUR loan with a known original amount
        const repaid = balance !== null && principal && principal > 0 && (l.currency || 'EUR') === 'EUR'
            ? Math.min(100, Math.max(0, (1 - balance / principal) * 100)) : null;
        return {
            name: l.name || 'Loan', lender: l.lender || '', balance,
            repaidPct: repaid === null ? null : Math.round(repaid * 10) / 10,
            payment: num(l.monthly_payment_eur), endDate: l.end_date || null,
        };
    });
    const known = rows.filter(r => r.balance !== null);
    return { rows, totalBalance: known.length ? known.reduce((s, r) => s + r.balance, 0) : null };
}
window.dashLoansModel = dashLoansModel;

async function loadDashboardLoans() {
    const card = document.getElementById('dashLoansCard');
    const area = document.getElementById('dashLoansArea');
    if (!card || !area) return;
    ccApplyHelpTitle('dashLoansHelp', 'dashLoans');
    let m;
    try {
        m = dashLoansModel(await window.apiClient.getLoans());
    } catch (err) {
        // A hidden card would read as "no loans": say it failed.
        card.style.display = '';
        area.innerHTML = cardErrorHtml('your loans', err, 'loadDashboardLoans');
        return;
    }
    // Hidden until a loan exists, like Goals and Budget
    card.style.display = m.rows.length ? '' : 'none';
    area.innerHTML = m.rows.map(r => `
        <div class="mb-3">
            <div class="d-flex flex-wrap justify-content-between align-items-baseline gap-2">
                <span class="fw-semibold">${esc(r.name)}${r.lender ? ` <span class="small text-muted fw-normal">${esc(r.lender)}</span>` : ''}</span>
                <span class="fs-5 fw-bold">${Fmt.amt(esc(ccMoney(r.balance)))}</span>
            </div>
            ${r.repaidPct === null ? '' : `
            <div class="progress my-1" style="height:.5rem;" role="progressbar" aria-label="Share repaid" aria-valuenow="${r.repaidPct}" aria-valuemin="0" aria-valuemax="100">
                <div class="progress-bar" style="width:${r.repaidPct}%;background:var(--viz-good, var(--bs-success));"></div>
            </div>`}
            <div class="d-flex flex-wrap justify-content-between small text-muted gap-2">
                <span>${r.repaidPct === null ? '' : esc(Fmt.num(r.repaidPct, 1, 1)) + '% repaid'}</span>
                <span>${Fmt.amt(esc(ccMoney(r.payment, 2)))} a month${r.endDate ? ' · until ' + esc(Fmt.date(r.endDate)) : ''}</span>
            </div>
        </div>`).join('')
        + (m.rows.length > 1 ? `<div class="small text-muted">Total owed: ${Fmt.amt(esc(ccMoney(m.totalBalance)))}</div>` : '');
}
window.loadDashboardLoans = loadDashboardLoans;

// ── Dashboard: Subscriptions card ───────────────────────────────────────────

/**
 * Recurring charges for the card: the totals, the most expensive live series
 * and what needs a look (a missed charge, or a charge that came back after the
 * series was marked cancelled or paid elsewhere).
 */
function dashSubsModel(rec, max = 5) {
    const r = rec || {};
    const num = v => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
    const items = Array.isArray(r.items) ? r.items : [];
    // A series with a live resolution is not being paid; a stale one is again
    const live = items.filter(i => i && (!i.resolution || i.resolution_stale));
    const top = live.slice().sort((a, b) => (num(b.annual_amount_eur) || 0) - (num(a.annual_amount_eur) || 0));
    return {
        count: live.length,
        monthly: num(r.monthly_total_eur),
        yearly: num(r.annual_total_eur),
        top: top.slice(0, max).map(i => ({ merchant: i.merchant || '', cadence: i.cadence || '', yearly: num(i.annual_amount_eur), missed: i.status === 'missed' })),
        more: Math.max(0, top.length - max),
        missed: live.filter(i => i.status === 'missed').map(i => i.merchant || ''),
        returned: items.filter(i => i && i.resolution && i.resolution_stale).map(i => i.merchant || ''),
    };
}
window.dashSubsModel = dashSubsModel;

async function loadDashboardSubscriptions() {
    const area = document.getElementById('dashSubsArea');
    if (!area) return;
    ccApplyHelpTitle('dashSubsHelp', 'dashSubscriptions');
    let m;
    try {
        m = dashSubsModel(await window.apiClient.getSpendingRecurring({ sort: 'yearly_cost' }));
    } catch (err) {
        area.innerHTML = cardErrorHtml('recurring charges', err, 'loadDashboardSubscriptions');
        return;
    }
    if (!m.count) {
        area.innerHTML = '<div class="text-muted small">No recurring charges detected yet.</div>';
        return;
    }
    const tile = (label, html) => `<div class="col-4"><div class="small text-muted">${esc(label)}</div><div class="fs-5 fw-bold">${html}</div></div>`;
    const notes = [];
    if (m.returned.length) notes.push(`<div class="small text-danger"><i class="bi bi-exclamation-triangle me-1"></i>Charged again after you marked it: ${esc(m.returned.join(', '))}</div>`);
    if (m.missed.length) notes.push(`<div class="small text-warning"><i class="bi bi-exclamation-triangle me-1"></i>Due but not seen: ${esc(m.missed.join(', '))}</div>`);
    area.innerHTML = `
        <div class="row g-3">
            <div class="col-12 col-lg-6">
                <div class="row g-2">
                    ${tile('Per year', Fmt.amt(esc(ccMoney(m.yearly))))}
                    ${tile('Per month', Fmt.amt(esc(ccMoney(m.monthly))))}
                    ${tile('Series', esc(String(m.count)))}
                </div>
                ${notes.length ? `<div class="mt-2">${notes.join('')}</div>` : ''}
            </div>
            <div class="col-12 col-lg-6">
                <div class="small text-muted mb-1">Most expensive, per year</div>
                <table class="table table-sm mb-0"><tbody>${m.top.map(t => `
                    <tr>
                        <td class="ps-0 text-truncate" style="max-width:0;width:100%;">${esc(t.merchant)} <span class="small text-muted">${esc(t.cadence)}</span></td>
                        <td class="text-end pe-0 text-nowrap">${Fmt.amt(esc(ccMoney(t.yearly)))}</td>
                    </tr>`).join('')}</tbody></table>
                ${m.more ? `<div class="small text-muted mt-1">and ${m.more} more</div>` : ''}
            </div>
        </div>`;
}
window.loadDashboardSubscriptions = loadDashboardSubscriptions;

// ── Dashboard: Latest movers card ───────────────────────────────────────────

/** Rows for the two columns, plus the note about what the move is measured over. */
function dashMoversModel(mv) {
    const d = mv || {};
    const rows = list => (Array.isArray(list) ? list : []).map(r => ({
        symbol: r.symbol || '', name: r.name || '',
        pct: r.change_pct, eur: r.change_eur, priceDate: r.price_date || null,
    }));
    const up = rows(d.up);
    const down = rows(d.down);
    return { up, down, empty: !up.length && !down.length, asOf: d.as_of || null, counted: d.counted || 0, skipped: d.skipped || 0 };
}
window.dashMoversModel = dashMoversModel;

async function loadDashboardMovers() {
    const area = document.getElementById('dashMoversArea');
    if (!area) return;
    ccApplyHelpTitle('dashMoversHelp', 'dashMovers');
    let m;
    try {
        m = dashMoversModel(await window.apiClient.getMovers(3));
    } catch (err) {
        area.innerHTML = cardErrorHtml('movers', err, 'loadDashboardMovers');
        return;
    }
    if (m.empty) {
        area.innerHTML = `<div class="text-muted small">${m.counted ? 'No price moved since the previous update.' : 'No position has two recent prices to compare yet.'}</div>`;
        return;
    }
    const col = (title, list, cls) => `
        <div class="col-12 col-md-6">
            <div class="small text-muted mb-1">${esc(title)}</div>
            ${list.length ? `<table class="table table-sm mb-0"><tbody>${list.map(r => `
                <tr>
                    <td class="ps-0 text-truncate" style="max-width:0;width:100%;">${assetIdentityHtml(r.name, r.symbol, { trunc: true })}</td>
                    <td class="text-end text-nowrap ${cls}">${esc(pfmTrueMinus((r.pct > 0 ? '+' : '') + Fmt.num(r.pct, 2, 2)))}%</td>
                    <td class="text-end pe-0 text-nowrap ${cls}">${Fmt.amt(esc(ccSignedMoney(r.eur)))}</td>
                </tr>`).join('')}</tbody></table>` : '<div class="small text-muted">None.</div>'}
        </div>`;
    area.innerHTML = `
        <div class="row g-3">${col('Up', m.up, 'text-success')}${col('Down', m.down, 'text-danger')}</div>
        <div class="small text-muted mt-2">Since each asset's previous stored price${m.asOf ? `, latest ${esc(Fmt.date(m.asOf))}` : ''}${m.skipped ? ` · ${m.skipped} positions without a recent pair of prices left out` : ''}.</div>`;
}
window.loadDashboardMovers = loadDashboardMovers;

