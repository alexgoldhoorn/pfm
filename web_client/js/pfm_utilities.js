// pfm_utilities.js — the Utilities page: electricity, gas and water bills.
// Classic script sharing one global scope; load order is defined in index.html.
//
// A bill explains a bank charge and is never added to spending. The server does
// the sums (months, 12-month totals, why a bill changed, the bank charge); this
// file draws them and saves bills from a PDF preview or typed by hand.

const UT_KINDS = {
    electricity: { label: 'Electricity', icon: 'bi-lightning-charge' },
    gas: { label: 'Gas', icon: 'bi-fire' },
    water: { label: 'Water', icon: 'bi-droplet' },
};
const UT_CAUSES = [
    ['usage', 'Usage', 'how much you used, and when'],
    ['price', 'Price', 'the tariff per unit'],
    ['fixed', 'Fixed costs', 'power, meter, standing charges'],
    ['tax', 'Tax', 'a different tax rate'],
    ['other', 'Other', 'donations and extras'],
];
const UT_STATUS = {
    linked: { label: 'Paid', tone: '' },
    waiting: { label: 'Waiting for bank data', tone: '' },
    not_found: { label: 'No charge found', tone: 'bad' },
};
// Bills shown before "Show all".
const UT_ROWS = 12;

/** "kWh" or "m³". */
function utUnit(unit) { return unit === 'm3' ? 'm³' : String(unit || ''); }

/** Usage as text, e.g. "240 kWh" or "12.5 m³". */
function utUsage(value, unit) { return `${Fmt.num(value, 0, unit === 'm3' ? 1 : 0)} ${utUnit(unit)}`; }

/** All-in cost per unit as text; a dash without one. */
function utUnitCost(value, unit) {
    return value === null || value === undefined ? '—' : Fmt.money(value, 'EUR', unit === 'm3' ? 2 : 3);
}

/** KPI tile models (loanKpiTileHtml) of one utility. */
function utTiles(u) {
    const unit = utUnit(u.unit);
    const now = u.last_12, before = u.previous_12;
    const need = `needs 12 complete months, has ${u.complete_months}`;
    // A change against the 12 months before, in %; words when there is none.
    const vs = key => {
        if (!now) return need;
        if (!before || !before[key]) return 'the 12 months before are not complete';
        return `${Fmt.pct((now[key] / before[key] - 1) * 100, 1, { plus: true })} vs the 12 months before`;
    };
    const months = u.months.filter(m => m.complete);
    const latest = months[months.length - 1];
    return [
        { label: 'Cost, last 12 months', help: 'utCost12', value: now ? fmtEurWhole(now.total_eur) : '—', sub: vs('total_eur') },
        { label: 'Usage, last 12 months', value: now ? utUsage(now.usage, u.unit) : '—', sub: vs('usage') },
        { label: `Cost per ${unit}`, help: 'utUnitCost', value: now ? utUnitCost(now.unit_cost, u.unit) : '—', sub: vs('unit_cost') },
        { label: 'Latest full month', value: latest ? fmtEurWhole(latest.total_eur) : '—',
            sub: latest ? `${Fmt.month(latest.month)}, ${utUsage(latest.usage, u.unit)}` : 'no month fully covered yet' },
    ];
}
window.utTiles = utTiles;

/** The newest 12 months, each with the same month a year earlier (or null). */
function utChartModel(months, field) {
    const rows = months || [];
    const by = {};
    rows.forEach(m => { by[m.month] = m; });
    return rows.slice(-12).map(m => {
        const [y, mo] = m.month.split('-');
        const was = by[`${Number(y) - 1}-${mo}`];
        return {
            month: m.month, value: m[field], complete: m.complete, estimated: m.estimated,
            before: was && was.complete ? was[field] : null,
        };
    });
}
window.utChartModel = utChartModel;

/** SVG of the monthly bars; field is 'total_eur' or 'usage'. */
function utChartSvg(model, field, unit, W) {
    if (!model.length) return '';
    const H = chartHeightFor(W, { min: 200, max: 320, ratio: 3.2 }), PAD = { top: 10, right: 12, bottom: 24, left: 52 };
    const nt = niceTicks(0, Math.max(...model.map(m => Math.max(m.value, m.before || 0)), 1), 4);
    const innerH = H - PAD.top - PAD.bottom;
    const yOf = v => PAD.top + innerH - (v / nt.hi) * innerH;
    const slot = (W - PAD.left - PAD.right) / model.length;
    const barW = Math.min(26, Math.max(4, slot * 0.36));
    const every = W < 480 ? 2 : 1;
    const text = v => (field === 'usage' ? utUsage(v, unit) : fmtEurCents(v));
    const tick = v => (field === 'usage' ? Fmt.num(v, 0, 1) : fmtEurTick(v, nt.step));
    const bar = (x, v, color, faded) => `<rect x="${x.toFixed(1)}" y="${yOf(v).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, yOf(0) - yOf(v)).toFixed(1)}" style="fill:${color}"${faded ? ' opacity="0.45"' : ''}/>`;
    const grid = nt.ticks.map(v => `<line x1="${PAD.left}" y1="${yOf(v).toFixed(1)}" x2="${W - PAD.right}" y2="${yOf(v).toFixed(1)}" ${SVG_GRID}/><text x="${PAD.left - 6}" y="${(yOf(v) + 4).toFixed(1)}" text-anchor="end" font-size="11" ${SVG_LABEL}>${esc(tick(v))}</text>`).join('');
    const bars = model.map((m, i) => {
        const mid = PAD.left + i * slot + slot / 2;
        const rows = [{ label: 'This month', value: text(m.value), color: 'var(--viz-1)' }];
        if (m.before !== null) rows.push({ label: 'A year earlier', value: text(m.before), color: 'var(--viz-neutral)' });
        const note = !m.complete ? ' (not fully covered)' : m.estimated ? ' (estimated)' : '';
        const name = Fmt.month(m.month, { short: true });
        const label = i % every === 0 ? `<text x="${mid.toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="11" ${SVG_LABEL}>${esc(slot < 52 ? name.split(' ')[0] : name)}</text>` : '';
        return `<g data-chart-tip="${esc(chartTipHtml(Fmt.month(m.month) + note, rows))}"><rect x="${(PAD.left + i * slot).toFixed(1)}" y="${PAD.top}" width="${slot.toFixed(1)}" height="${innerH}" fill="transparent"/>
            ${m.before === null ? '' : bar(mid - barW - 1, m.before, 'var(--viz-neutral)', false)}${bar(m.before === null ? mid - barW / 2 : mid + 1, m.value, 'var(--viz-1)', !m.complete)}</g>${label}`;
    }).join('');
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${field === 'usage' ? 'Usage' : 'Cost'} by month, with the same month a year earlier">${grid}<line x1="${PAD.left}" y1="${yOf(0).toFixed(1)}" x2="${W - PAD.right}" y2="${yOf(0).toFixed(1)}" ${SVG_AXIS}/>${bars}</svg>`;
}
window.utChartSvg = utChartSvg;

function utSigned(v) { return Fmt.amt((v > 0 ? '+' : '') + fmtEurCents(v)); }

/** "Why it changed": the latest bill against the one before and last year's. */
function utChangeHtml(changes) {
    const cols = [['previous', 'The bill before'], ['last_year', 'Same period last year']]
        .filter(([key]) => changes && changes[key]).map(([key, label]) => ({ label, c: changes[key] }));
    if (!cols.length) return '<p class="text-muted small mb-0">Needs a second bill to compare with.</p>';
    const row = (label, hint, cell, strong) => `<tr${strong ? ' class="fw-semibold"' : ''}><td>${esc(label)}${hint ? `<span class="text-muted small d-none d-md-inline"> · ${esc(hint)}</span>` : ''}</td>${cols.map(x => `<td class="text-end font-tabular">${cell(x.c)}</td>`).join('')}</tr>`;
    const notes = cols.map(({ label, c }) => {
        const parts = [];
        if (!c.causes) parts.push(c.reason);
        if (c.days !== c.against_days) parts.push(`the latest bill covers ${c.days} days, that one ${c.against_days}.`);
        return parts.length ? `<p class="text-muted small mb-0 mt-2">${esc(label)}: ${esc(parts.join(' '))}</p>` : '';
    }).join('');
    return `<table class="table table-sm mb-0"><thead><tr><th>Latest bill against</th>${cols.map(x => `<th class="text-end">${esc(x.label)}</th>`).join('')}</tr></thead><tbody>
        ${UT_CAUSES.map(([key, label, hint]) => row(label, hint, c => (c.causes ? utSigned(c.causes[key]) : '—'))).join('')}
        ${row('Total change', '', c => utSigned(c.delta_eur), true)}</tbody></table>${notes}`;
}
window.utChangeHtml = utChangeHtml;

/** Rows of the years table. */
function utYearsHtml(years) {
    return (years || []).map(y => `<tr><td>${Number(y.year)}</td><td class="text-end">${Number(y.bills)}</td>
        <td class="text-end">${Fmt.amt(fmtEurCents(y.billed_eur))}</td><td class="text-end">${Fmt.amt(fmtEurCents(y.linked_eur))}</td>
        <td class="text-end">${Fmt.amt(fmtEurCents(y.not_linked_eur))}</td></tr>`).join('');
}
window.utYearsHtml = utYearsHtml;

/** The charge cell of a bill: a word, and the date or how far the data runs. */
function utStatusHtml(b) {
    const s = UT_STATUS[b.status] || UT_STATUS.waiting;
    const sub = b.status === 'linked' ? `${Fmt.date(b.linked_date)}${b.linked_account ? ', ' + b.linked_account : ''}`
        : b.data_through ? `bank rows to ${Fmt.date(b.data_through)}` : 'no bank rows yet';
    return `${pfmTag(s.label, s.tone)} <span class="text-muted small">${esc(sub)}</span>`;
}
window.utStatusHtml = utStatusHtml;

/** Rows of the bills table, newest first; past `limit` they start hidden. */
function utBillsHtml(bills, limit) {
    if (!bills.length) return '<tr><td colspan="7" class="text-muted small">No bills of this kind.</td></tr>';
    return bills.map((b, i) => {
        const id = Number(b.id);
        const name = escapeForAttr(`${b.supplier} ${Fmt.date(b.period_start)}`);
        const btn = (act, icon, label) => `<button type="button" class="btn btn-sm btn-outline-secondary" data-ut-${act}="${id}" title="${label}" aria-label="${label}: ${name}"><i class="bi ${icon}"></i></button>`;
        return `<tr data-ut-row="${id}"${i >= limit ? ' data-ut-extra hidden' : ''}>
            <td class="pfm-m-c1"><span class="text-nowrap">${esc(Fmt.date(b.period_start))} –</span> <span class="text-nowrap">${esc(Fmt.date(b.period_end))}</span></td>
            <td class="pfm-m-c1 pfm-m-meta text-break">${esc(b.supplier)}</td>
            <td class="text-end pfm-m-c2" data-m-label="Usage">${esc(utUsage(b.usage, b.unit))}</td>
            <td class="text-end pfm-m-c2" data-m-label="Per ${escapeForAttr(utUnit(b.unit))}">${esc(utUnitCost(b.unit_cost, b.unit))}</td>
            <td class="text-end fw-semibold pfm-m-c2 pfm-m-r1">${Fmt.amt(fmtEurCents(b.total_eur))}</td>
            <td class="pfm-m-c1">${utStatusHtml(b)}</td>
            <td class="text-end text-nowrap pfm-m-full">${btn('link', 'bi-link-45deg', 'Bank charge')} ${btn('edit', 'bi-pencil', 'Edit')} ${btn('delete', 'bi-trash', 'Delete')}</td></tr>`;
    }).join('');
}
window.utBillsHtml = utBillsHtml;

/** Sentence about days no bill covers; '' when there are none. */
function utGapsText(gaps) {
    if (!gaps || !gaps.length) return '';
    return `No bill covers ${gaps.map(g => (g.from === g.to ? Fmt.date(g.from) : `${Fmt.date(g.from)} to ${Fmt.date(g.to)}`)).join('; ')}. Months with a gap are left out of the 12-month totals.`;
}
window.utGapsText = utGapsText;

// Form field -> its input. Cost parts are all filled in, or all empty.
const UT_FIELDS = {
    kind: 'utKind', supplier: 'utSupplier', invoice_ref: 'utRef', issued_on: 'utIssued', due_on: 'utDue',
    period_start: 'utFrom', period_end: 'utTo', usage: 'utUsageInput', total_eur: 'utTotal',
    variable_eur: 'utVariable', fixed_eur: 'utFixed', tax_eur: 'utTax', other_eur: 'utOther', notes: 'utNotes',
};
const UT_NUMBERS = ['usage', 'total_eur', 'variable_eur', 'fixed_eur', 'tax_eur', 'other_eur'];

/**
 * Request body from the form's values, or {field, error}. `origin` is the bill
 * the form was filled from: its usage lines are kept only while the usage and
 * the period are what they belong to.
 */
function utBillBody(v, origin) {
    const o = origin || {};
    const body = { source: o.source || 'manual' };
    Object.keys(UT_FIELDS).forEach(key => {
        const text = String(v[key] === null || v[key] === undefined ? '' : v[key]).trim();
        body[key] = text === '' ? null : UT_NUMBERS.includes(key) ? Number(text) : text;
    });
    if (!body.supplier) return { field: 'supplier', error: 'Enter the supplier.' };
    if (!body.period_start) return { field: 'period_start', error: 'Enter a date.' };
    if (!body.period_end) return { field: 'period_end', error: 'Enter a date.' };
    if (body.period_end < body.period_start) return { field: 'period_end', error: 'The period ends before it starts.' };
    if (body.usage === null || !(body.usage >= 0)) return { field: 'usage', error: 'Enter the usage on the bill.' };
    if (!Number.isFinite(body.total_eur) || body.total_eur === null) return { field: 'total_eur', error: 'Enter the total of the bill.' };
    const parts = ['variable_eur', 'fixed_eur', 'tax_eur', 'other_eur'];
    const empty = parts.filter(p => body[p] === null);
    if (empty.length && empty.length < parts.length) return { field: empty[0], error: 'Fill in all four parts (0 is fine), or none.' };
    if (!empty.length) {
        const sum = parts.reduce((s, p) => s + body[p], 0);
        if (!(Math.abs(sum - body.total_eur) <= 0.0201)) return { field: 'total_eur', error: `The parts add up to ${fmtEurCents(sum)}.` };
    }
    const same = ['kind', 'period_start', 'period_end', 'usage'].every(k => body[k] === o[k]);
    body.usage_lines = same && o.usage_lines ? o.usage_lines : null;
    return { body };
}
window.utBillBody = utBillBody;

// ── State and wiring ──────────────────────────────────────────────────────

let _utSummary = [];
let _utBills = [];
let _utKind = null;
let _utField = 'total_eur';
let _utSeq = 0;
// The form: the bill it was filled from, and the PDFs still to go through.
let _utOrigin = null;
let _utQueue = [];
let _utQueueSize = 0;

async function loadUtilitiesPage(savedId) {
    const $ = id => document.getElementById(id);
    _utWire();
    const seq = ++_utSeq;
    $('utStatus').textContent = 'Loading…';
    try {
        const [summary, bills] = await Promise.all([window.apiClient.getUtilitySummary(), window.apiClient.getUtilityBills()]);
        if (seq !== _utSeq) return;
        _utSummary = summary.utilities;
        _utBills = bills;
    } catch (err) {
        if (seq === _utSeq) $('utStatus').innerHTML = cardErrorHtml('your utility bills', err, () => loadUtilitiesPage());
        return;
    }
    $('utStatus').textContent = '';
    const saved = _utBills.find(b => b.id === savedId);
    if (saved) _utKind = saved.kind;
    if (!_utSummary.some(u => u.kind === _utKind)) _utKind = _utSummary.length ? _utSummary[0].kind : null;
    $('utEmpty').style.display = _utKind ? 'none' : 'block';
    $('utContent').style.display = _utKind ? 'block' : 'none';
    _utRender();
}
window.loadUtilitiesPage = loadUtilitiesPage;

function _utRender() {
    const $ = id => document.getElementById(id);
    const u = _utSummary.find(x => x.kind === _utKind);
    if (!u) return;
    $('utKinds').innerHTML = _utSummary.map(x => {
        const k = UT_KINDS[x.kind];
        const on = x.kind === _utKind;
        return `<button type="button" class="btn btn-outline-secondary${on ? ' active' : ''}" data-ut-kind="${esc(x.kind)}" aria-pressed="${on}"><i class="bi ${k.icon} me-1"></i>${k.label}</button>`;
    }).join('');
    $('utKinds').classList.toggle('d-none', _utSummary.length < 2);
    $('utCards').innerHTML = utTiles(u).map(loanKpiTileHtml).join('');
    _utDrawChart(u);
    $('utChange').innerHTML = utChangeHtml(u.changes);
    $('utYearsBody').innerHTML = utYearsHtml(u.years);
    $('utGaps').textContent = utGapsText(u.gaps);
    const bills = withoutPendingDeletes('utility-bill', _utBills.filter(b => b.kind === _utKind));
    $('utBillsBody').innerHTML = utBillsHtml(bills, UT_ROWS);
    const all = $('utBillsAll');
    all.hidden = bills.length <= UT_ROWS;
    all.textContent = `Show all ${bills.length} bills`;
    initTooltips();
}

function _utDrawChart(u) {
    const $ = id => document.getElementById(id);
    const box = $('utChart');
    box.innerHTML = utChartSvg(utChartModel(u.months, _utField), _utField, u.unit, Math.max(300, box.clientWidth || 560));
    $('utFields').querySelectorAll('[data-ut-field]').forEach(b => {
        const on = b.dataset.utField === _utField;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
    });
    $('utEstimated').textContent = u.months.slice(-12).some(m => m.estimated)
        ? 'Some bills cover more than 45 days, so their months are an even split, not a reading.' : '';
}

function _utWire() {
    const $ = id => document.getElementById(id);
    if ($('utilitiesPage').dataset.wired) return;
    $('utilitiesPage').dataset.wired = '1';
    $('utKinds').addEventListener('click', e => {
        const b = e.target.closest('[data-ut-kind]');
        if (b) { _utKind = b.dataset.utKind; _utRender(); }
    });
    $('utFields').addEventListener('click', e => {
        const b = e.target.closest('[data-ut-field]');
        if (b) { _utField = b.dataset.utField; _utDrawChart(_utSummary.find(x => x.kind === _utKind)); }
    });
    $('utBillsAll').addEventListener('click', () => {
        $('utBillsBody').querySelectorAll('[data-ut-extra]').forEach(tr => { tr.hidden = false; });
        $('utBillsAll').hidden = true;
    });
    $('utBillsBody').addEventListener('click', e => {
        const b = e.target.closest('button');
        if (!b) return;
        const bill = id => _utBills.find(x => x.id === Number(id));
        if (b.dataset.utEdit) {
            // An upload that was cancelled halfway must not resume on Save.
            _utQueue = [];
            _utOpenForm(bill(b.dataset.utEdit), { title: 'Edit bill' });
        }
        if (b.dataset.utLink) _utOpenLink(bill(b.dataset.utLink));
        if (b.dataset.utDelete) _utDelete(bill(b.dataset.utDelete), b);
    });
    document.querySelectorAll('[data-ut-type]').forEach(b => b.addEventListener('click', () => {
        _utQueue = [];
        _utOpenForm({ kind: _utKind || 'electricity' }, { title: 'Add bill' });
    }));
    document.querySelectorAll('[data-ut-upload]').forEach(b => b.addEventListener('click', () => $('utFiles').click()));
    $('utFiles').addEventListener('change', () => {
        _utQueue = Array.from($('utFiles').files);
        _utQueueSize = _utQueue.length;
        $('utFiles').value = '';
        _utNextFile();
    });
    $('utKind').addEventListener('change', _utUnitLabel);
    $('utForm').addEventListener('submit', _utSave);
    $('utSkip').addEventListener('click', () => _utNextFile());
    $('utLinkBody').addEventListener('click', e => {
        const b = e.target.closest('[data-ut-pick]');
        if (b) _utSetLink(Number(b.dataset.utBill), b.dataset.utPick ? Number(b.dataset.utPick) : null);
    });
}

function _utUnitLabel() {
    document.getElementById('utUsageUnit').textContent = document.getElementById('utKind').value === 'water' ? 'm³' : 'kWh';
}

// Fill and show the form. opts: {title, problems: [string], skip: bool}.
function _utOpenForm(bill, opts) {
    const $ = id => document.getElementById(id);
    const o = opts || {};
    _utOrigin = bill;
    pfmClearFieldErrors($('utForm'));
    Object.entries(UT_FIELDS).forEach(([key, id]) => {
        const value = bill[key];
        $(id).value = value === null || value === undefined ? '' : value;
    });
    _utUnitLabel();
    $('utFormTitle').textContent = o.title;
    $('utProblems').innerHTML = (o.problems || []).map(p => `<li>${serverTextHtml(p)}</li>`).join('');
    $('utProblemsBox').hidden = !(o.problems || []).length;
    $('utParts').open = bill.variable_eur !== null && bill.variable_eur !== undefined || !!(o.problems || []).length;
    $('utSkip').hidden = !o.skip;
    delete $('utForm').dataset.pfmDirty;
    bootstrap.Modal.getOrCreateInstance($('utModal')).show();
}

// Read the next PDF and show it for checking. A file that cannot be read, or
// is saved already, is named in a message and passed over.
async function _utNextFile() {
    const $ = id => document.getElementById(id);
    while (_utQueue.length) {
        const file = _utQueue.shift();
        const nth = _utQueueSize > 1 ? ` (${_utQueueSize - _utQueue.length} of ${_utQueueSize})` : '';
        $('utStatus').textContent = `Reading ${file.name}${nth}…`;
        try {
            const read = await window.apiClient.parseUtilityBill(file);
            $('utStatus').textContent = '';
            if (read.duplicate_id) { notify(`${file.name} is already saved.`, 'info'); continue; }
            _utOpenForm(read.bill, { title: `Check the bill${nth}`, problems: read.problems.concat(read.warnings), skip: true });
            return;
        } catch (err) {
            $('utStatus').textContent = '';
            notify(`Couldn't read ${file.name}: ${errText(err).replace(/\.$/, '')}.`, 'danger');
        }
    }
    await pfmHideModal($('utModal'));
}

async function _utSave(e) {
    e.preventDefault();
    const $ = id => document.getElementById(id);
    const form = $('utForm');
    pfmClearFieldErrors(form);
    const values = {};
    Object.entries(UT_FIELDS).forEach(([key, id]) => { values[key] = $(id).value; });
    const r = utBillBody(values, _utOrigin);
    if (r.error) {
        if (r.field.endsWith('_eur')) $('utParts').open = true;
        pfmSetFieldError($(UT_FIELDS[r.field]), r.error);
        $(UT_FIELDS[r.field]).focus();
        return;
    }
    const id = _utOrigin && _utOrigin.id;
    $('utSaveBtn').disabled = true;
    try {
        const bill = id ? await window.apiClient.updateUtilityBill(id, r.body) : await window.apiClient.createUtilityBill(r.body);
        delete form.dataset.pfmDirty;
        const more = _utQueue.length > 0;
        if (more) await _utNextFile(); else await pfmHideModal($('utModal'));
        await loadUtilitiesPage(bill.id);
        const said = `Saved the ${UT_KINDS[bill.kind].label.toLowerCase()} bill of ${fmtEurCents(bill.total_eur)}.`;
        if (more) notify(said, 'success');
        else pfmSaved(said, document.querySelector(`[data-ut-row="${Number(bill.id)}"]`));
        bill.warnings.forEach(w => notify(w, 'warning'));
    } catch (err) {
        pfmShowSaveError(form, err, UT_FIELDS, 'the bill');
    } finally {
        $('utSaveBtn').disabled = false;
    }
}

// Undo toast instead of a confirmation; btn is the row's delete button.
function _utDelete(bill, btn) {
    deferredDeleteRow(btn, {
        label: undoLabel(`${bill.supplier} bill`, [`${Fmt.date(bill.period_start)} to ${Fmt.date(bill.period_end)}`]),
        kind: 'utility-bill',
        key: bill.id,
        commit: () => window.apiClient.deleteUtilityBill(bill.id),
        onCommitted: () => loadUtilitiesPage(),
    });
}

/** The choices of the bank-charge dialog for one bill. */
function utLinkHtml(bill, rows) {
    const id = Number(bill.id);
    const linked = bill.status === 'linked'
        ? `<p>Linked to the charge of ${esc(Fmt.date(bill.linked_date))}${bill.linked_merchant ? ` by <span class="text-break">${esc(bill.linked_merchant)}</span>` : ''}.</p>
           <button type="button" class="btn btn-sm btn-outline-secondary" data-ut-bill="${id}" data-ut-pick="">Remove the link</button>` : '';
    if (linked) return linked;
    if (!rows.length) return '<p class="mb-0">No bank row has this amount around the due date. Import the bank statement of those days, or check with the bank whether it was paid.</p>';
    return `<p class="small text-muted">Bank rows with the same amount around the due date.</p><ul class="list-group">${rows.map(r => `
        <li class="list-group-item d-flex justify-content-between align-items-center gap-2"><span class="text-break">${esc(Fmt.date(r.date))} · ${esc(r.merchant || '')}<br><span class="text-muted small">${esc(r.account || '')}</span></span>
        <button type="button" class="btn btn-sm btn-outline-primary flex-shrink-0" data-ut-bill="${id}" data-ut-pick="${Number(r.id)}">Link</button></li>`).join('')}</ul>`;
}
window.utLinkHtml = utLinkHtml;

async function _utOpenLink(bill) {
    const $ = id => document.getElementById(id);
    $('utLinkTitle').textContent = `Bank charge of ${fmtEurCents(bill.total_eur)}`;
    $('utLinkBody').innerHTML = '<p class="text-muted mb-0">Loading…</p>';
    bootstrap.Modal.getOrCreateInstance($('utLinkModal')).show();
    try {
        const rows = bill.status === 'linked' ? [] : await window.apiClient.getUtilityCandidates(bill.id);
        $('utLinkBody').innerHTML = utLinkHtml(bill, rows);
    } catch (err) {
        $('utLinkBody').innerHTML = cardErrorHtml('the bank rows', err, () => _utOpenLink(bill));
    }
}

async function _utSetLink(billId, spendingId) {
    try {
        await window.apiClient.linkUtilityBill(billId, spendingId);
        await pfmHideModal(document.getElementById('utLinkModal'));
        await loadUtilitiesPage(billId);
        pfmSaved(spendingId ? 'Linked the bank charge.' : 'Removed the link.', document.querySelector(`[data-ut-row="${billId}"]`));
    } catch (err) {
        notify(`Couldn't change the link: ${errText(err).replace(/\.$/, '')}.`, 'danger');
    }
}
