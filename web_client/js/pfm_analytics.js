// pfm_analytics.js — part of the portfolio_debug.js split.
// Analytics: net-worth + dividend + analytics-tab + diversification charts and loaders.
// Classic script (no build step): these files share one global scope
// and MUST load in this order: pfm_core, pfm_pages, pfm_analytics,
// then the feature files (pfm_features … pfm_palette). See index.html.

// Net Worth page — brokerage value (auto) + manual assets/liabilities.
const NW_CATEGORY_LABELS = {
    savings_account: 'Savings account', current_account: 'Current account',
    cash: 'Cash', property: 'Property', vehicle: 'Vehicle', pension: 'Pension',
    investment_external: 'Investment (external)', other: 'Other asset',
    mortgage: 'Mortgage', personal_loan: 'Personal loan', car_loan: 'Car loan',
    credit_card: 'Credit card', other_debt: 'Other debt',
    // legacy values from earlier entries:
    loan: 'Loan', credit: 'Credit / debt',
};
// Type values that count as liabilities (debt). Used to derive is_liability
// from the chosen type (the separate checkbox was removed).
const NW_LIABILITY_CATS = new Set(['mortgage', 'personal_loan', 'car_loan', 'credit_card', 'other_debt', 'loan', 'credit']);
// Bank/cash categories change often enough to warrant a "last updated" /
// staleness hint in the items table — other categories (property, pension…)
// don't need that nudge.
const NW_BANK_CATS = new Set(['savings_account', 'current_account', 'cash']);
const NW_STALE_DAYS = 30;
const CF_INCOME_CATS = new Set(['salary', 'other_income']);
const CF_CATEGORY_LABELS = {
    salary: 'Salary', other_income: 'Other income',
    mortgage: 'Mortgage', loan: 'Loan', rest: 'Other expenses',
};
/**
 * One row of the Manage "Assets & liabilities" table. A debt keeps the body
 * colour: the minus says which way it counts (Red Is For Problems). On a
 * phone (.pfm-cardtable) name and type sit left, EUR then the editable
 * amount right, the delete button in its own column.
 */
function nwItemRowHtml(it) {
    return `
                <tr>
                    <td class="ps-3 pfm-m-c1"><strong>${escapeForAttr(it.name)}</strong>${it.notes ? `<br><small class="text-muted">${escapeForAttr(it.notes)}</small>` : ''}${_updatedLine(it)}</td>
                    <td class="pfm-m-c1">${pfmTag(NW_CATEGORY_LABELS[it.category] || sentenceCase(it.category))}</td>
                    <td class="text-end pfm-m-c2 pfm-m-meta" id="nwAmtCell${it.id}" data-amount="${it.amount}" data-currency="${escapeForAttr(it.currency || 'EUR')}">
                        <button type="button" class="nw-amt-display btn btn-link p-0 text-reset text-decoration-none" title="Update balance" aria-label="Update balance of ${escapeForAttr(it.name)}" onclick="window.editManualAssetAmount(${it.id})">${Fmt.money(it.amount, it.currency, 2)} <i class="bi bi-pencil-square text-muted" style="font-size:0.75em;" aria-hidden="true"></i></button>
                    </td>
                    <td class="text-end pfm-m-c2 pfm-m-r1">${it.is_liability ? '−' : ''}${Fmt.amt(Fmt.money(it.amount_eur, 'EUR', 0))}</td>
                    <td class="pe-3 text-end pfm-m-c3 pfm-m-span2"><button class="btn btn-sm btn-outline-danger" title="Delete asset" aria-label="Delete ${escapeForAttr(it.name)}" onclick="confirmDeleteManualAsset(${it.id}, this)"><i class="bi bi-trash"></i></button></td>
                </tr>`;
}
window.nwItemRowHtml = nwItemRowHtml;

/**
 * Open a collapsed Manage form (a Bootstrap .collapse) and run `then` once
 * it is visible, so a focus or scroll lands on a laid-out field. Opens at
 * once without Bootstrap; runs `then` straight away when already open.
 */
function nwOpenDisclosure(id, then) {
    const el = id && document.getElementById(id);
    let ran = false;
    const done = () => { if (ran) return; ran = true; if (then) then(); };
    if (!el) { done(); return; }
    if (el.classList.contains('show')) { done(); return; }
    if (!window.bootstrap || !bootstrap.Collapse) {
        el.classList.add('show');
        document.querySelectorAll(`[data-bs-target="#${id}"]`).forEach(b => b.setAttribute('aria-expanded', 'true'));
        done();
        return;
    }
    el.addEventListener('shown.bs.collapse', done, { once: true });
    // A show() during a closing transition is ignored and never fires
    // shown.bs.collapse; do not leave the caller waiting.
    setTimeout(done, 600);
    bootstrap.Collapse.getOrCreateInstance(el, { toggle: false }).show();
}
window.nwOpenDisclosure = nwOpenDisclosure;

async function loadNetworthPage() {
    const $ = id => document.getElementById(id);
    _wireNetworthForm();
    _wireLoanForm();
    _wireValuationForm();
    _wireDepositForm();
    _wireCashflowForm();
    // The retirement verdict is built from the same balance sheet: it waits
    // for it and says so when the sheet failed, rather than a verdict beside
    // a failed KPI row.
    const sheetLoad = _loadBalanceSheet();
    _loadLoans();
    _loadValuations();
    loadRetirementCard({ sheet: sheetLoad });
    if (window.loadNetworthHistory) window.loadNetworthHistory();
    const body = $('nwItemsBody');
    if (body) body.innerHTML = '<tr><td colspan="5" class="text-center text-muted py-4"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</td></tr>';
    try {
        const d = await window.apiClient.getNetworth();
        _renderBankAccounts(d.bank_accounts || []);
        // Rows waiting for Undo stay out (isPendingDelete, pfm_core.js).
        const items = withoutPendingDeletes('networth-item', d.items || [])
            .sort((a, b) => (a.is_liability ? 1 : 0) - (b.is_liability ? 1 : 0));
        window._nwItems = items;
        if (!items.length) {
            body.innerHTML = '<tr><td colspan="5" class="text-center text-muted py-4">No off-brokerage items yet. Add cash, property, a mortgage… with <em>Add asset or liability</em>.</td></tr>';
        } else {
            body.innerHTML = items.map(nwItemRowHtml).join('');
        }
        _renderDeposits(withoutPendingDeletes('deposit', d.deposits || []));
        const cf = await _loadCashflow();
        _loadActualSpendingComparison();
        _renderChecklist(d, cf, d.bank_accounts || []);
    } catch (err) {
        if (body) body.innerHTML = cardErrorRowHtml('your assets and liabilities', err, 'loadNetworthPage', 5);
    }
}
window.loadNetworthPage = loadNetworthPage;

// Pure: Net Worth setup checklist + fixed deposits needing attention.
// items = getNetworth().items, cashflowItems = getCashflow().items,
// deposits = getNetworth().deposits. Unit-tested in web_client/js/tests/.
function computeNetWorthChecklist(items, cashflowItems, deposits, bankAccounts) {
    items = items || [];
    cashflowItems = cashflowItems || [];
    deposits = deposits || [];
    bankAccounts = bankAccounts || [];

    const hasMortgage = items.some(it => it.is_liability && it.category === 'mortgage');
    const hasProperty = items.some(it => !it.is_liability && it.category === 'property');
    // Done by a manual savings/current/cash item OR a bank account with an
    // imported balance: the page lists imported accounts (Bank accounts card,
    // balance sheet), so the checklist must not call them missing.
    const hasBankAccount = items.some(it => !it.is_liability && NW_BANK_CATS.has(it.category))
        || bankAccounts.some(a => a.balance !== null && a.balance !== undefined);
    const hasLoanLiability = items.some(it => it.is_liability && it.category !== 'mortgage');
    const hasIncome = cashflowItems.some(it => CF_INCOME_CATS.has(it.category));
    const hasMortgagePayment = cashflowItems.some(it => it.category === 'mortgage');
    const hasLoanPayment = cashflowItems.some(it => it.category === 'loan');
    const hasOtherExpense = cashflowItems.some(it => it.category === 'rest');

    const checklist = [];
    if (hasMortgage) {
        checklist.push({
            key: 'home_value', label: 'Home value', done: hasProperty,
            hint: "Add your home's value as a Property asset — otherwise the mortgage counts as pure debt with no offsetting asset.",
        });
    }
    checklist.push({
        key: 'bank_accounts', label: 'Bank / cash accounts', done: hasBankAccount,
        hint: 'Import a bank statement with a balance on the Spending page, or add a savings, current account or cash balance.',
    });
    checklist.push({
        key: 'monthly_income', label: 'Monthly income', done: hasIncome,
        hint: 'Add your salary or other income.',
    });
    if (hasMortgage) {
        checklist.push({
            key: 'mortgage_payment', label: 'Mortgage payment', done: hasMortgagePayment,
            hint: 'Record your monthly mortgage payment.',
        });
    }
    if (hasLoanLiability) {
        checklist.push({
            key: 'loan_payment', label: 'Loan payment', done: hasLoanPayment,
            hint: 'Record the monthly payment for each loan — personal loan, car loan, credit card, etc.',
        });
    }
    checklist.push({
        key: 'other_expenses', label: 'Other recurring expenses', done: hasOtherExpense,
        hint: 'A rough monthly estimate for everything else — utilities, insurance, subscriptions, groceries, etc.',
    });

    const today = new Date().toISOString().slice(0, 10);
    const attention = deposits
        .filter(d => d.status === 'active' && d.maturity_date < today)
        .map(d => ({
            id: d.id,
            name: d.name,
            maturity_date: d.maturity_date,
            days_overdue: Math.round((new Date(today) - new Date(d.maturity_date)) / 86400000),
        }));

    const missingBalanceAccounts = bankAccounts
        .filter(a => a.balance === null || a.balance === undefined)
        .map(a => ({ portfolio_id: a.portfolio_id, name: a.name }));

    const hasBalanceBearingBankAccount = bankAccounts.some(
        a => a.balance !== null && a.balance !== undefined
    );
    const hasManualCashAsset = items.some(
        it => !it.is_liability && NW_BANK_CATS.has(it.category)
    );
    const duplicateWarning = (hasBalanceBearingBankAccount && hasManualCashAsset)
        ? "You have both a manual cash/bank balance entry and at least one bank account with an imported balance — check you're not counting the same money twice, and remove the outdated manual entry if so."
        : null;

    return { checklist, attention, missingBalanceAccounts, duplicateWarning };
}
window.computeNetWorthChecklist = computeNetWorthChecklist;

// Pure: what the Manage tab's count badge means ('' for none), for its
// title and aria-label: "3 setup items to look at".
function nwManageBadgeLabel(n) {
    const k = Number(n) || 0;
    return k > 0 ? `${pluralize(k, 'setup item')} to look at` : '';
}
window.nwManageBadgeLabel = nwManageBadgeLabel;

function _renderChecklist(nwData, cfData, bankAccounts) {
    const wrap = document.getElementById('nwChecklistWrap');
    const card = document.getElementById('nwChecklistCard');
    if (!wrap || !card) return;
    const { checklist, attention, missingBalanceAccounts, duplicateWarning } = computeNetWorthChecklist(
        nwData.items, (cfData && cfData.items) || [], nwData.deposits, bankAccounts || []
    );
    // The checklist lives on the Manage tab; its count shows on the tab so
    // open setup work stays visible from Overview.
    const open = checklist.filter(c => !c.done).length + attention.length
        + missingBalanceAccounts.length + (duplicateWarning ? 1 : 0);
    const badge = document.getElementById('nwManageBadge');
    if (badge) {
        const what = nwManageBadgeLabel(open);
        badge.textContent = open ? String(open) : '';
        badge.style.display = open ? '' : 'none';
        badge.title = what;
        if (what) badge.setAttribute('aria-label', what);
        else badge.removeAttribute('aria-label');
    }
    if (!checklist.length && !attention.length && !missingBalanceAccounts.length && !duplicateWarning) {
        wrap.style.display = 'none';
        return;
    }
    wrap.style.display = '';

    let html = attention.map(a => `
        <div class="alert alert-warning py-2 small mb-2 d-flex justify-content-between align-items-center">
            <span><i class="bi bi-exclamation-triangle me-1"></i><strong>${esc(a.name)}</strong> matured ${a.days_overdue} day${a.days_overdue === 1 ? '' : 's'} ago — mark it matured to include the payout in your net worth.</span>
            <button class="btn btn-sm btn-outline-success ms-2" onclick="openMatureDepositModal(${a.id}, 0, '${a.maturity_date}')">Mark matured</button>
        </div>`).join('');

    html += missingBalanceAccounts.map(a => `
        <div class="alert alert-warning py-2 small mb-2">
            <i class="bi bi-exclamation-triangle me-1"></i><strong>${esc(a.name)}</strong> has no imported balance yet — it isn't counted in your Net Worth total. Import a bank statement with a balance column on the Spending page, or add a manual cash/current-account entry as a stopgap.
        </div>`).join('');

    if (duplicateWarning) {
        html += `<div class="alert alert-warning py-2 small mb-2"><i class="bi bi-exclamation-triangle me-1"></i>${esc(duplicateWarning)}</div>`;
    }

    html += '<ul class="list-unstyled mb-0">' + checklist.map(c => `
        <li class="mb-1">
            <i class="bi ${c.done ? 'bi-check-circle-fill text-success' : 'bi-circle text-muted'} me-2"></i>
            ${esc(c.label)}
            ${c.done ? '' : `<button class="btn btn-sm btn-link p-0 ms-2" onclick="window.openNwWizard('${c.key}')">Add</button>`}
        </li>`).join('') + '</ul>';

    card.innerHTML = html;
}

function _renderBankAccounts(accounts) {
    const wrap = document.getElementById('nwBankAccountsWrap');
    const body = document.getElementById('nwBankAccountsBody');
    if (!wrap || !body) return;
    if (!accounts.length) { wrap.style.display = 'none'; return; }
    wrap.style.display = '';
    body.innerHTML = accounts.map(a => {
        if (a.balance === null || a.balance === undefined) {
            return `
                <tr>
                    <td class="ps-3 pfm-m-c1">${esc(a.name)}</td>
                    <td class="text-end text-muted pfm-m-c2" colspan="3">No balance imported yet</td>
                </tr>`;
        }
        return `
            <tr>
                <td class="ps-3 pfm-m-c1">${esc(a.name)}</td>
                <td class="text-end pfm-m-c2 pfm-m-meta">${Fmt.money(a.balance, a.currency, 2)}</td>
                <td class="text-end pfm-m-c2 pfm-m-r1">${Fmt.amt(Fmt.money(a.balance_eur, 'EUR', 0))}</td>
                <td class="text-muted small pfm-m-c1 pfm-date" data-m-label="As of">${Fmt.date(a.as_of)}</td>
            </tr>`;
    }).join('');
}

// Up to this many bank accounts read better as rows than as a donut (a
// donut of one or two slices says little and costs a 150-200px circle).
const DASH_BANK_ROWS_MAX = 3;

/**
 * Bank accounts as compact rows (pure): name with its as-of date (and the
 * balance in its own currency when not EUR) and the EUR balance; a total
 * line under two or more balances. An account without an imported balance
 * says so instead of showing 0.
 */
function dashBankRowsHtml(accounts) {
    const list = Array.isArray(accounts) ? accounts : [];
    const has = a => a.balance !== null && a.balance !== undefined;
    const rows = list.map(a => {
        const bits = [];
        if (has(a) && a.currency && a.currency !== 'EUR') bits.push(Fmt.money(a.balance, a.currency, 2));
        if (a.as_of) bits.push(`as of ${Fmt.date(a.as_of)}`);
        const value = has(a)
            ? Fmt.amt(esc(fmtEurWhole(parseFloat(a.balance_eur) || 0)))
            : '<span class="text-muted small">no balance imported yet</span>';
        return `<li class="dash-bank-row">
            <div class="dash-bank-name"><div class="fw-semibold text-truncate">${esc(a.name || '')}</div>${bits.length ? `<div class="small text-muted">${esc(bits.join(' · '))}</div>` : ''}</div>
            <div class="dash-bank-value text-end">${value}</div>
        </li>`;
    }).join('');
    const withBal = list.filter(has);
    const total = withBal.reduce((t, a) => t + (parseFloat(a.balance_eur) || 0), 0);
    const totalRow = withBal.length >= 2
        ? `<li class="dash-bank-row dash-bank-total"><div class="dash-bank-name text-muted small">Total</div><div class="dash-bank-value text-end fw-semibold">${Fmt.amt(esc(fmtEurWhole(total)))}</div></li>`
        : '';
    return `<ul class="list-unstyled mb-0 dash-bank-rows">${rows}${totalRow}</ul>`;
}
window.dashBankRowsHtml = dashBankRowsHtml;

// Dashboard-only: same bank_accounts source as the Net Worth page's card
// above. Up to three accounts are compact rows (dashBankRowsHtml); more are
// a donut + value legend (same component as Allocation by Type), with
// accounts without an imported balance, or with a negative one (an
// overdrawn account can't be an arc), listed under the legend.
function renderDashboardBankAccounts(accounts) {
    const area = document.getElementById('dashBankArea');
    if (!area) return;
    if (!accounts.length) {
        area.innerHTML = `<p class="text-muted small text-center mb-0 py-3">
            No bank accounts yet — add one on the
            <a href="#" onclick="window.navigationManager.showPage('portfolios'); return false;">Brokers</a> page and import a statement on the Spending page.
        </p>`;
        return;
    }
    if (accounts.length <= DASH_BANK_ROWS_MAX) {
        area.innerHTML = dashBankRowsHtml(accounts);
        return;
    }
    const withBal = accounts.filter(a => a.balance !== null && a.balance !== undefined);
    const noBal = accounts.filter(a => a.balance === null || a.balance === undefined);
    const byName = {};
    withBal.forEach(a => { byName[a.name] = a; });
    const { slices, nonPositive } = donutSlices(withBal.map(a => [a.name, parseFloat(a.balance_eur) || 0]), 7);
    const items = slices.map(([name, value, folded], i) => {
        if (name === '__other__') {
            return { key: 'other', label: `${folded.length} other accounts`, value, color: 'var(--viz-other)', detail: folded.join(', ') };
        }
        const acc = byName[name] || {};
        const bits = [];
        if (acc.currency && acc.currency !== 'EUR') bits.push(`${Fmt.money(acc.balance, acc.currency, 2)}`);
        if (acc.as_of) bits.push(`as of ${Fmt.date(acc.as_of)}`);
        return { key: name, label: name, value, color: vizColor(i), detail: bits.join(' · ') };
    });
    const notes = [];
    nonPositive.forEach(([name, v]) => notes.push(`${esc(name)}: ${Fmt.amt(esc(fmtEurWhole(v)))}`));
    noBal.forEach(a => notes.push(`${esc(a.name)}: no balance imported yet`));
    // Oldest as-of date among the plotted accounts: tells you how current
    // the total is without opening each account.
    const dates = withBal.map(a => a.as_of).filter(Boolean).sort();
    const staleNote = dates.length ? `Oldest balance: ${esc(Fmt.date(dates[0]))}` : '';
    const footer = (notes.length || staleNote)
        ? `<div class="pfm-legend-note">${notes.map(n => `<div>${n}</div>`).join('')}${staleNote ? `<div class="mt-1">${staleNote}</div>` : ''}</div>`
        : '';
    const total = withBal.reduce((s, a) => s + (parseFloat(a.balance_eur) || 0), 0);
    renderDonut(area, items, {
        centerLabel: 'Total',
        centerValue: _fmtEurCompact(total),
        footerHtml: footer,
        emptyHtml: `<p class="text-muted small text-center mb-0 py-3">No balances imported yet.</p>${footer}`,
    });
}

async function loadDashboardBankAccounts() {
    const area = document.getElementById('dashBankArea');
    if (!area) return;
    try {
        const nw = await window.apiClient.getNetworth();
        renderDashboardBankAccounts(nw.bank_accounts || []);
    } catch (e) {
        area.innerHTML = cardErrorHtml('bank accounts', e, 'loadDashboardBankAccounts');
    }
}
window.loadDashboardBankAccounts = loadDashboardBankAccounts;

// Dashboard-only: compact sparkline of ACTUAL portfolio value/cost history —
// same GET /api/v1/analytics/networth-history snapshots the Analytics page's
// full "Portfolio value over time" chart uses (value of invested positions only;
// cash isn't tracked historically, hence "Portfolio Value" not "Net Worth"
// in this card's title). Complements the Wealth Simulator card's *projected
// future* with the actual past. Independent, non-blocking.
// Range picker (3M/6M/YTD/1Y/All) is remembered per browser; the fetched
// snapshots are cached so switching range doesn't refetch.
let _dashHistorySnaps = null;
function _dashHistoryRange() {
    try { return localStorage.getItem('pfmDashHistoryRange') || '1y'; } catch (e) { return '1y'; }
}

// Pure: keep the snapshots inside the selected range (always at least the
// last two points, so a sparse history still draws a line).
function filterSnapshotsByRange(snaps, range, today) {
    if (!snaps.length || range === 'all') return snaps.slice();
    const now = today ? new Date(today) : new Date();
    let from;
    if (range === 'ytd') from = new Date(now.getFullYear(), 0, 1);
    else {
        const months = { '3m': 3, '6m': 6, '1y': 12 }[range] || 12;
        from = new Date(now.getFullYear(), now.getMonth() - months, now.getDate());
    }
    const fromIso = from.getFullYear() + '-' + String(from.getMonth() + 1).padStart(2, '0') + '-' + String(from.getDate()).padStart(2, '0');
    const out = snaps.filter(s => String(s.snapshot_date).slice(0, 10) >= fromIso);
    return out.length >= 2 ? out : snaps.slice(-2);
}
window.filterSnapshotsByRange = filterSnapshotsByRange;

// Pure: split a window's value change into the money put in and what the
// market did. `netAdded` is purchases minus sale proceeds inside the window
// (from /analytics/attribution); null while unknown, and then so is the
// market part: it is never guessed from the value alone.
function historyValueSplit(firstValue, lastValue, netAdded) {
    const v0 = parseFloat(firstValue);
    const v1 = parseFloat(lastValue);
    if (!isFinite(v0) || !isFinite(v1)) return null;
    const change = v1 - v0;
    const added = (netAdded == null || !isFinite(parseFloat(netAdded))) ? null : parseFloat(netAdded);
    return { change, added, market: added == null ? null : change - added };
}
window.historyValueSplit = historyValueSplit;

// Pure: the header line for historyValueSplit(). Words carry the direction
// ("you added" / "you took out", a sign on every figure); only the market
// part is coloured, through data-tone. `state` is 'loading' or 'error' while
// the contributions are missing.
function historyValueSplitHtml(split, state) {
    if (!split) return '';
    const signed = v => (v < 0 ? '−' : '+') + Fmt.amt(esc(fmtEurWhole(Math.abs(v))));
    const head = `Value ${signed(split.change)}`;
    if (split.added == null) {
        const why = state === 'error'
            ? 'how much of it was your own money is not available right now'
            : 'working out how much of it was your own money…';
        return `<span class="fw-semibold">${head}</span><span class="text-muted">: ${why}</span>`;
    }
    const addWord = split.added < 0 ? 'you took out' : 'you added';
    const tone = split.market > 0 ? 'pos' : (split.market < 0 ? 'neg' : '');
    return `<span class="fw-semibold">${head}</span>: ${addWord} ${Fmt.amt(esc(fmtEurWhole(Math.abs(split.added))))}, `
        + `the market <span class="pfm-tone fw-semibold"${tone ? ` data-tone="${tone}"` : ''}>${signed(split.market)}</span>`;
}
window.historyValueSplitHtml = historyValueSplitHtml;

// Net money in (purchases − sale proceeds) per window, keyed "start|end", so
// switching back to a range does not ask again.
const _dashHistoryAdded = {};
async function _dashHistoryFillSplit(area, snaps) {
    const el = area.querySelector('#dashHistorySplit');
    if (!el || snaps.length < 2) return;
    const start = String(snaps[0].snapshot_date).slice(0, 10);
    const end = String(snaps[snaps.length - 1].snapshot_date).slice(0, 10);
    const key = start + '|' + end;
    el.dataset.window = key;
    const v0 = snaps[0].total_value_eur;
    const v1 = snaps[snaps.length - 1].total_value_eur;
    let added = _dashHistoryAdded[key];
    let state = 'loading';
    if (added === undefined) {
        try {
            const d = await window.apiClient.getAttributionRange(start, end);
            const t = (d && d.totals) || {};
            added = (t.bought_eur == null || t.sold_eur == null)
                ? null : parseFloat(t.bought_eur) - parseFloat(t.sold_eur);
            if (added != null) _dashHistoryAdded[key] = added;
            else state = 'error';
        } catch (e) {
            added = null;
            state = 'error';
        }
    }
    // A newer range may have been drawn while this one was loading.
    if (el.dataset.window !== key || !document.contains(el)) return;
    el.innerHTML = historyValueSplitHtml(historyValueSplit(v0, v1, added), state);
}

async function loadDashboardNetworthHistory() {
    const area = document.getElementById('dashNetworthArea');
    if (!area) return;
    const picker = document.getElementById('dashHistoryRange');
    const syncPicker = () => {
        if (!picker) return;
        picker.querySelectorAll('[data-range]').forEach(b =>
            b.classList.toggle('active', b.dataset.range === _dashHistoryRange()));
    };
    if (picker && !picker._wired) {
        picker._wired = true;
        picker.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-range]');
            if (!btn) return;
            try { localStorage.setItem('pfmDashHistoryRange', btn.dataset.range); } catch (err) { /* private mode */ }
            syncPicker();
            if (_dashHistorySnaps) renderDashboardNetworthSparkline(area, filterSnapshotsByRange(_dashHistorySnaps, _dashHistoryRange()));
        });
    }
    syncPicker();
    try {
        const d = await window.apiClient.getNetworthHistory();
        const snaps = (d.snapshots || []).slice().sort(
            (a, b) => new Date(a.snapshot_date) - new Date(b.snapshot_date)
        );
        if (snaps.length < 2) {
            area.innerHTML = '<div class="text-muted small text-center py-4">Not enough history yet — snapshots are recorded daily.</div>';
            return;
        }
        _dashHistorySnaps = snaps;
        renderDashboardNetworthSparkline(area, filterSnapshotsByRange(snaps, _dashHistoryRange()));
    } catch (e) {
        area.innerHTML = cardErrorHtml('portfolio value history', e, 'loadDashboardNetworthHistory');
    }
}
window.loadDashboardNetworthHistory = loadDashboardNetworthHistory;

// Compact, dashboard-scale axis formatter — €180k / €1.2M, no decimals below 1k.
function _fmtEurCompact(v) {
    return fmtEurShortSigned(v, { m: 1, k: 0 });
}

// "Nice" axis ticks (1/2/2.5/5 × 10^k steps) covering [min, max], so gridlines
// land on round numbers (€150k, €160k …) instead of arbitrary quarters.
function niceTicks(min, max, count) {
    const target = count || 4;
    if (!(max > min)) { const pad = Math.abs(max) * 0.05 || 1; min -= pad; max += pad; }
    const raw = (max - min) / target;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(st => st >= raw) || 10 * mag;
    const lo = Math.floor(min / step) * step;
    const hi = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v / step) * step);
    return { lo, hi, step, ticks };
}
window.niceTicks = niceTicks;

// Value (solid) and cost basis (dashed) of invested positions; the gap
// between them is unrealised gain. Crosshair tooltip shows both plus the
// gain for the hovered day.
function renderDashboardNetworthSparkline(area, snaps) {
    const W = area.clientWidth || 600;
    const H = chartHeightFor(W, { min: 230, max: 340, ratio: 3.2 });
    const PAD = { top: 12, right: 14, bottom: 26, left: 58 };
    const innerW = W - PAD.left - PAD.right;
    const innerH = H - PAD.top - PAD.bottom;
    const n = snaps.length;

    const values = snaps.map(s => parseFloat(s.total_value_eur || 0));
    const costs = snaps.map(s => parseFloat(s.total_cost_eur || 0));
    const hasCost = costs.some(c => c > 0);
    // Tight range (not forced to zero) so the trend stays visible; nice
    // ticks round it outwards to readable gridline values.
    const all = hasCost ? values.concat(costs) : values;
    const nt = niceTicks(Math.min(...all), Math.max(...all), 4);
    const range = (nt.hi - nt.lo) || 1;

    const xScale = i => PAD.left + (n === 1 ? 0 : (i / (n - 1)) * innerW);
    const yScale = v => PAD.top + innerH - ((v - nt.lo) / range) * innerH;
    const pathOf = arr => arr.map((v, i) =>
        (i === 0 ? 'M' : 'L') + xScale(i).toFixed(1) + ',' + yScale(v).toFixed(1)).join(' ');
    const valuePath = pathOf(values);
    const baseline = (PAD.top + innerH).toFixed(1);
    const areaPath = `${valuePath} L${xScale(n - 1).toFixed(1)},${baseline} L${xScale(0).toFixed(1)},${baseline} Z`;

    const first = values[0];
    const last = values[n - 1];
    const lastCost = costs[n - 1];
    const fmtDate = (dStr, long) => {
        const dt = new Date(dStr);
        if (isNaN(dt)) return String(dStr);
        return long
            ? Fmt.date(String(dStr).slice(0, 10))
            : Fmt.month(dt, { short: true });
    };

    // X-axis: ~5 evenly spaced date labels, always including the last point.
    // Fewer date labels on a narrow (phone) chart so they don't collide.
    const xStep = Math.max(1, Math.floor((n - 1) / (W < 480 ? 2 : 4)));
    const xGrid = [];
    for (let i = 0; i < n; i += xStep) xGrid.push(i);
    if (n - 1 - xGrid[xGrid.length - 1] < xStep / 2 && xGrid.length > 1) xGrid.pop();
    if (xGrid[xGrid.length - 1] !== n - 1) xGrid.push(n - 1);

    const yGridLines = nt.ticks.map(v =>
        `<line x1="${PAD.left}" y1="${yScale(v).toFixed(1)}" x2="${(PAD.left + innerW).toFixed(1)}" y2="${yScale(v).toFixed(1)}" stroke="currentColor" stroke-opacity="0.12"/>`
    ).join('');
    const fmtTick = v => fmtEurTick(v, nt.step);
    const yLabels = nt.ticks.map(v =>
        `<text x="${(PAD.left - 8).toFixed(1)}" y="${(yScale(v) + 3.5).toFixed(1)}" font-size="11" text-anchor="end" fill="currentColor" fill-opacity="0.65">${esc(fmtTick(v))}</text>`
    ).join('');
    const xLabels = xGrid.map((i, k) => {
        const anchor = k === 0 ? 'start' : (i === n - 1 ? 'end' : 'middle');
        return `<text x="${xScale(i).toFixed(1)}" y="${H - 7}" font-size="11" text-anchor="${anchor}" fill="currentColor" fill-opacity="0.65">${esc(fmtDate(snaps[i].snapshot_date))}</text>`;
    }).join('');

    area.innerHTML = `
        <div class="d-flex justify-content-between align-items-end flex-wrap gap-2 mb-2">
            <div>
                <div class="fs-4 fw-bold lh-1 font-tabular">${Fmt.amt(esc(fmtEurWhole(last)))}</div>
                <div class="small text-muted mt-1">Positions value on ${esc(fmtDate(snaps[n - 1].snapshot_date, true))}</div>
            </div>
            <div class="text-end small font-tabular pfm-history-split">
                <div id="dashHistorySplit" title="Value change in this window = money you put in (purchases minus sale proceeds) + what the market did">${historyValueSplitHtml(historyValueSplit(first, last, null), 'loading')}</div>
                <div class="text-muted">since ${esc(fmtDate(snaps[0].snapshot_date, true))}</div>
            </div>
        </div>
        <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:${H}px;display:block;overflow:visible;" role="img" aria-label="Portfolio value history">
            ${yGridLines}
            <path d="${areaPath}" style="fill:var(--viz-1)" opacity="0.10" stroke="none"/>
            ${hasCost ? `<path d="${pathOf(costs)}" fill="none" style="stroke:var(--viz-cost)" stroke-width="1.5" stroke-dasharray="5 4"/>` : ''}
            <path d="${valuePath}" fill="none" style="stroke:var(--viz-1)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
            <circle cx="${xScale(n - 1).toFixed(1)}" cy="${yScale(last).toFixed(1)}" r="3.5" style="fill:var(--viz-1)"/>
            ${yLabels}
            ${xLabels}
        </svg>
        <div class="d-flex gap-3 small text-muted mt-1">
            <span><span class="pfm-swatch pfm-swatch-line" style="background:var(--viz-1);height:3px;width:14px;vertical-align:middle;"></span> Value</span>
            ${hasCost ? `<span><span class="pfm-swatch pfm-swatch-line" style="background:var(--viz-cost);height:2px;width:14px;vertical-align:middle;"></span> Cost basis (dashed) · gap = unrealised gain ${Fmt.amt(esc(fmtEurWhole(last - lastCost)))}</span>` : ''}
        </div>`;

    const svg = area.querySelector('svg');
    const series = [{ y: i => yScale(values[i]), color: 'var(--viz-1)' }];
    if (hasCost) series.push({ y: i => yScale(costs[i]), color: 'var(--viz-cost)' });
    attachLineHover(svg, {
        W, top: PAD.top, bottom: PAD.top + innerH, left: PAD.left, right: PAD.left + innerW,
        xs: snaps.map((_, i) => xScale(i)),
        series,
        html: i => {
            const rows = [{ label: 'Value', value: fmtEurWhole(values[i]), color: 'var(--viz-1)' }];
            if (hasCost) {
                const gain = values[i] - costs[i];
                const gainPct = costs[i] ? (gain / costs[i]) * 100 : 0;
                rows.push({ label: 'Cost basis', value: fmtEurWhole(costs[i]), color: 'var(--viz-cost)', dashed: true });
                rows.push({ label: 'Unrealised', value: `${gain >= 0 ? '+' : '−'}${fmtEurWhole(Math.abs(gain))} (${gain >= 0 ? '+' : '−'}${Math.abs(gainPct).toFixed(1)}%)` });
            }
            if (i > 0) {
                const d = values[i] - first;
                rows.push({ label: 'vs start', value: `${d >= 0 ? '+' : '−'}${fmtEurWhole(Math.abs(d))}` });
            }
            return chartTipHtml(fmtDate(snaps[i].snapshot_date, true), rows);
        },
    });
    _dashHistoryFillSplit(area, snaps);
}

function escapeForAttr(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function _daysSince(dateStr) {
    if (!dateStr) return null;
    const d = new Date(String(dateStr).replace(' ', 'T'));
    if (isNaN(d.getTime())) return null;
    return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
}

// "Last updated" hint for bank/cash rows (updated_at is bumped both on
// create and on the click-to-edit save) — other categories don't need it.
function _updatedLine(it) {
    if (it.as_of) {
        return `<br><small class="text-muted">as of ${esc(Fmt.date(it.as_of))}</small>`;
    }
    if (!NW_BANK_CATS.has(it.category)) return '';
    const days = _daysSince(it.updated_at);
    if (days == null) return '';
    const stale = days > NW_STALE_DAYS;
    const label = days === 0 ? 'today' : days === 1 ? '1 day ago' : `${days} days ago`;
    return `<br><small class="${stale ? 'text-warning' : 'text-muted'}">${stale ? '<i class="bi bi-exclamation-triangle me-1"></i>' : ''}Updated ${label}</small>`;
}


function _todayIso() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const NW_SOURCE_LABELS = {
    positions: 'Positions', cash_ledger: 'Broker cash',
    account_valuation: 'Account API', bank_statement: 'Bank statement',
    fixed_deposit: 'Deposit', loan_schedule: 'Loan schedule', manual: 'Manual',
};

// Pure: the edit control for one balance-sheet line, by edit.kind.
function _balanceSheetEditControl(edit, label) {
    const kind = edit && edit.kind;
    const id = Number(edit && edit.id);
    // The row's name in the accessible name: every row has the same icon.
    const of = label ? ` ${esc(label)}` : '';
    if (kind === 'manual') {
        return `<button class="btn btn-sm btn-outline-secondary" title="Update amount" aria-label="Update amount of${of}" onclick="window.editManualAssetFromSheet(${id})"><i class="bi bi-pencil-square"></i></button>`;
    }
    if (kind === 'loan') {
        return `<button class="btn btn-sm btn-outline-secondary" title="Edit loan" aria-label="Edit loan${of}" onclick="window.editLoan(${id})"><i class="bi bi-pencil-square"></i></button>`;
    }
    if (kind === 'valuation') {
        return `<button class="btn btn-sm btn-outline-secondary" title="Refresh from the account API" onclick="window.refreshValuations()"><i class="bi bi-arrow-clockwise"></i></button>`;
    }
    if (kind === 'bank') {
        return `<a href="#" class="btn btn-sm btn-outline-secondary" title="Import a newer statement" onclick="window.navigationManager.showPage('importexport'); return false;"><i class="bi bi-box-arrow-in-down"></i></a>`;
    }
    if (kind === 'positions') {
        return `<a href="#" class="btn btn-sm btn-outline-secondary" title="Open Brokers" onclick="window.navigationManager.showPage('portfolios'); return false;"><i class="bi bi-briefcase"></i></a>`;
    }
    return '';
}

// Pure: <tbody> HTML for the balance sheet (no DOM access). Unit-tested.
function renderBalanceSheetRows(sheet) {
    const groups = (sheet && sheet.groups) || [];
    if (!groups.length) {
        return '<tr><td colspan="5" class="text-center text-muted py-4">Nothing to show yet.</td></tr>';
    }
    return groups.map(g => {
        // One sign convention (DESIGN.md): what you owe is shown negative
        // everywhere, the Liabilities group and its lines as well as the
        // "Total liabilities" row and the KPI tile. The API sends them
        // positive (an amount owed).
        const sign = g.key === 'liabilities' ? -1 : 1;
        const money = v => Fmt.money(v ? sign * v : 0, 'EUR', 0);
        // Group header: on a phone (.pfm-cardtable) a full-width row, name left
        // and total right, tinted edge to edge.
        const head = `<tr class="table-light pfm-m-sum"><th class="ps-3 pfm-m-c1" colspan="3">${esc(g.label)}</th><th class="text-end pfm-m-c2 text-nowrap">${money(g.total_eur)}</th><th class="pfm-m-hide"></th></tr>`;
        const body = (g.lines || []).map(l => {
            const src = NW_SOURCE_LABELS[l.source] || l.source;
            const asOf = l.as_of ? `<span class="text-nowrap">as of ${esc(Fmt.date(l.as_of))}</span>` : '';
            const warn = l.stale ? '<i class="bi bi-exclamation-triangle text-warning me-1"></i>' : '';
            const amount = l.amount_eur == null
                ? '<span class="text-muted">n/a</span>'
                : money(l.amount_eur);
            const notIn = l.in_total === false ? ' <small class="text-muted">not in total</small>' : '';
            const titleAttr = l.stale && l.note ? ` title="${escapeForAttr(l.note)}"` : '';
            // Phone card: name with source and date under it, EUR right, then
            // the edit control; source and as-of columns show from md. A
            // stale line is not tinted (UX round 6): the warning icon and its
            // date say it, and the note under the KPI row links to the first.
            return `<tr${l.stale ? ' class="nw-stale-line"' : ''}${titleAttr}>
                <td class="ps-3 pfm-m-c1">${esc(l.label)}${notIn}<div class="d-md-none small text-muted">${esc(src)}${asOf ? ' · ' + warn + asOf : ''}</div></td>
                <td class="d-none d-md-table-cell">${pfmTag(src)}</td>
                <td class="d-none d-md-table-cell small">${warn}${asOf}</td>
                <td class="text-end text-nowrap pfm-m-c2">${amount}</td>
                <td class="pe-3 text-end pfm-m-c3">${_balanceSheetEditControl(l.edit, l.label)}</td>
            </tr>`;
        }).join('');
        return head + body;
    }).join('');
}
window.renderBalanceSheetRows = renderBalanceSheetRows;

// Pure: totals footer HTML (a <tfoot>'s rows).
function renderBalanceSheetTotals(t) {
    t = t || {};
    const money = v => Fmt.money(v || 0, 'EUR', 0);
    const row = (label, v, cls) => `<tr class="pfm-m-sum ${cls || ''}"><td class="ps-3 pfm-m-c1" colspan="3">${label}</td><td class="text-end text-nowrap pfm-m-c2">${money(v)}</td><td class="pfm-m-hide"></td></tr>`;
    const help = (k, text) => `${text} <i class="bi bi-info-circle text-muted" data-bs-toggle="tooltip" title="${escapeForAttr((window.METRIC_HELP || {})[k] || '')}"></i>`;
    return row('Total assets', t.assets_eur)
        + row('Total liabilities', -(t.liabilities_eur || 0))
        + row('<strong>Net worth</strong>', t.net_worth_eur, 'table-primary fw-bold')
        + row(help('nw_financial_assets', 'Financial assets (excl. property)'), t.financial_assets_eur);
}
window.renderBalanceSheetTotals = renderBalanceSheetTotals;

// What each Net Worth KPI tile includes, word for word in its tooltip.
const NW_KPI_HELP = {
    net_worth: 'Net worth: total assets minus total liabilities, the same figure as the Net worth row at the foot of the balance sheet. Every line counted in the total, in EUR at live prices and FX rates; lines marked "not in total" are left out.',
    assets: 'Assets: the sum of the Cash, Fixed deposits, Investments, Property and Other assets groups of the balance sheet. Cash is broker cash, imported bank balances and cash typed by hand; Investments are your positions, account API values, pensions and external investments.',
    liabilities: 'Liabilities: the sum of the Liabilities group of the balance sheet: loan balances from their schedules plus debts typed by hand (mortgage, loans, credit cards). Shown with a minus because it is subtracted from your assets.',
};

// Pure: the Net Worth Overview KPI row (four .kpi-card tiles) from the
// balance-sheet totals the page already loads; no figure is computed here.
// Net worth leads, with its basis ("Live, <date>") as the sub-line.
function nwKpiRowHtml(totals, asOf) {
    const t = totals || {};
    const help = window.METRIC_HELP || {};
    const tile = (label, tip, value, sub, lead) => `<div class="col"><div class="card kpi-card${lead ? ' kpi-card-lead' : ''} h-100"><div class="card-body py-3">
            <div class="kpi-label mb-1" tabindex="0" data-bs-toggle="tooltip" data-bs-trigger="hover focus click" title="${escapeForAttr(tip)}">${esc(label)}</div>
            <div class="kpi-value pfm-amt">${value}</div>
            <div class="kpi-sub">${esc(sub)}</div>
        </div></div></div>`;
    const money = v => Fmt.money(v || 0, 'EUR', 0);
    const liab = Number(t.liabilities_eur) || 0;
    return tile('Net worth', NW_KPI_HELP.net_worth, money(t.net_worth_eur), nwBasisLabel('live', asOf), true)
        + tile('Assets', NW_KPI_HELP.assets, money(t.assets_eur), 'What you own')
        + tile('Liabilities', NW_KPI_HELP.liabilities, money(liab ? -liab : 0), 'What you owe')
        + tile('Financial assets', help.nw_financial_assets || '', money(t.financial_assets_eur), 'Cash, deposits and investments');
}
window.nwKpiRowHtml = nwKpiRowHtml;

// Pure: the one quiet line under the KPI row when balance-sheet lines are
// stale ('' when none). The freshness limits are per source (METRIC_HELP
// nw_stale, from portf_manager/services/balance_sheet.py MAX_AGE_*); the
// link scrolls to the first stale line.
function nwStaleNoteHtml(count) {
    const n = Number(count) || 0;
    if (n <= 0) return '';
    const tip = (window.METRIC_HELP || {}).nw_stale || '';
    return `<i class="bi bi-exclamation-triangle text-warning me-1" aria-hidden="true"></i>${esc(pluralize(n, 'line'))} ${n === 1 ? 'is' : 'are'} older than ${n === 1 ? 'its' : 'their'} freshness limit
        <i class="bi bi-info-circle text-muted" tabindex="0" role="img" aria-label="Freshness limits" data-bs-toggle="tooltip" data-bs-trigger="hover focus click" title="${escapeForAttr(tip)}"></i>
        · <a href="#nwBalanceSheet" class="nw-stale-jump">Show ${n === 1 ? 'it' : 'them'}</a>`;
}
window.nwStaleNoteHtml = nwStaleNoteHtml;

// Which kind of figure a net-worth total is: worked out now from live
// prices and balances ('live'), or a stored daily snapshot ('snapshot').
// The Dashboard and the Net Worth page label their totals with this, so two
// different numbers never read as one disagreeing figure.
function nwBasisLabel(basis, isoDate) {
    const when = isoDate ? Fmt.date(String(isoDate).slice(0, 10)) : '';
    if (basis === 'live') return when ? `Live, ${when}` : 'Live';
    return when ? `Stored snapshot of ${when}` : 'Stored snapshot';
}
window.nwBasisLabel = nwBasisLabel;

// The balance sheet's last load on this page: {ok, err}. The KPI row and
// the retirement verdict read it.
const _nwSheet = { ok: null, err: null };

// Pure: the KPI row when the balance sheet failed: the four tiles keep their
// place with a dash (never 0) and one card error under them names why.
function nwKpiErrorHtml(err, retry) {
    const tile = (label, lead) => `<div class="col"><div class="card kpi-card${lead ? ' kpi-card-lead' : ''} h-100"><div class="card-body py-3"><div class="kpi-label mb-1">${esc(label)}</div><div class="kpi-value pfm-kpi-incomplete">—</div></div></div></div>`;
    return tile('Net worth', true) + tile('Assets') + tile('Liabilities') + tile('Financial assets')
        + `<div class="w-100 mt-2">${cardErrorHtml('the net worth figures', err, retry)}</div>`;
}
window.nwKpiErrorHtml = nwKpiErrorHtml;

async function _loadBalanceSheet() {
    const body = document.getElementById('nwBalanceSheetBody');
    const foot = document.getElementById('nwBalanceSheetFoot');
    if (!body) return false;
    try {
        const sheet = await window.apiClient.getBalanceSheet();
        body.innerHTML = renderBalanceSheetRows(sheet);
        if (foot) foot.innerHTML = renderBalanceSheetTotals(sheet.totals);
        const asOf = document.getElementById('nwSheetAsOf');
        if (asOf) asOf.textContent = nwBasisLabel('live', sheet.as_of);
        const kpis = document.getElementById('nwKpis');
        if (kpis) kpis.innerHTML = nwKpiRowHtml(sheet.totals, sheet.as_of);
        const note = document.getElementById('nwStaleNote');
        if (note) {
            // Stale lines and a stale FX rate are separate reasons: one line each.
            note.innerHTML = [nwStaleNoteHtml((sheet.totals || {}).stale_lines), fxStaleNoteHtml(sheet)]
                .filter(Boolean).join('<br>');
            note.classList.toggle('d-none', !note.innerHTML);
            const jump = note.querySelector('.nw-stale-jump');
            if (jump) {
                jump.addEventListener('click', (e) => {
                    e.preventDefault();
                    const first = body.querySelector('tr.nw-stale-line') || document.getElementById('nwBalanceSheet');
                    if (!first) return;
                    first.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    first.setAttribute('tabindex', '-1');
                    first.focus({ preventScroll: true });
                });
            }
        }
        initTooltips();
        _nwSheet.ok = true;
        _nwSheet.err = null;
        return true;
    } catch (err) {
        _nwSheet.ok = false;
        _nwSheet.err = err;
        // Try again reloads the sheet and the verdict built from it.
        const retry = () => { const p = _loadBalanceSheet(); loadRetirementCard({ sheet: p }); return p; };
        body.innerHTML = cardErrorRowHtml('the balance sheet', err, retry, 5);
        if (foot) foot.innerHTML = '';
        const asOf = document.getElementById('nwSheetAsOf');
        if (asOf) asOf.textContent = '';
        const note = document.getElementById('nwStaleNote');
        if (note) { note.innerHTML = ''; note.classList.add('d-none'); }
        const kpis = document.getElementById('nwKpis');
        if (kpis) kpis.innerHTML = nwKpiErrorHtml(err, retry);
        return false;
    }
}

// ---------------------------------------------------------------------------
// Retirement card
// ---------------------------------------------------------------------------

const RT_VERDICTS = {
    on_track: { label: 'On track', cls: pfmTagClass('good') },
    short: { label: 'Short', cls: pfmTagClass('warn') },
    at_risk: { label: 'At risk', cls: pfmTagClass('bad') },
};
const RT_SETUP_COPY = 'Enter your birth date to get a retirement verdict.';

function _rtHelp(key, text) {
    const tip = (window.METRIC_HELP || {})[key] || '';
    return `${text} <i class="bi bi-info-circle text-muted" data-bs-toggle="tooltip" title="${escapeForAttr(tip)}"></i>`;
}

// Pure: the base scenario for a retirement age (or undefined).
function _rtScenario(readiness, age, kase) {
    return ((readiness && readiness.scenarios) || [])
        .find(s => s.retirement_age === age && s.case === kase);
}

// Pure: the card's verdict section as HTML (no DOM access). Unit-tested.
function retirementVerdictHtml(readiness) {
    const r = readiness || {};
    if (r.status === 'needs_setup') {
        return `<p class="mb-0">${esc(RT_SETUP_COPY)}</p>`;
    }
    if (r.status === 'insufficient_data') {
        return `<p class="mb-0 text-muted">${esc(r.reason || 'Not enough data yet.')}</p>`;
    }
    const money = v => Fmt.money(v, 'EUR', 0);
    const plan = r.plan || {};
    const inputs = r.inputs || {};
    const horizon = plan.horizon_age;
    const ages = [];
    (r.scenarios || []).forEach(s => {
        if (s.case === 'base' && !ages.includes(s.retirement_age)) ages.push(s.retirement_age);
    });
    const cols = ages.map(age => {
        const b = _rtScenario(r, age, 'base');
        const p = _rtScenario(r, age, 'pessimistic');
        const v = RT_VERDICTS[b.verdict] || { label: sentenceCase(b.verdict), cls: pfmTagClass('') };
        // the pot is 0 once depleted, so only the verdict says it outlasts the horizon
        const lasts = (b.verdict === 'on_track' && horizon != null)
            ? `Money lasts past ${esc(horizon)}`
            : `Money lasts until age ${esc(b.lasts_until_age)}`;
        const gap = Number(b.gap_monthly_eur);
        let gapLine;
        if (gap <= 0) {
            gapLine = gap === 0
                ? `${_rtHelp('rt_sustainable', 'no gap')}: spending is covered`
                : `${_rtHelp('rt_sustainable', 'surplus of')} ${money(-gap)}/month`;
        } else {
            let save;
            if (b.extra_saving_needed_monthly_eur == null) {
                save = 'not reachable by saving alone';
            } else {
                save = `save ${money(b.extra_saving_needed_monthly_eur)}/month more`;
            }
            gapLine = `${_rtHelp('rt_sustainable', 'short by')} ${money(gap)}/month; ${_rtHelp('rt_extra_saving', save)}`;
        }
        const pess = p ? `<div class="small text-muted">Pessimistic: lasts until ${esc(p.lasts_until_age)}</div>` : '';
        return `<div class="col-12 col-md-6">
            <div class="fw-semibold mb-1">Retire at ${esc(age)}
                <span class="${v.cls} ms-1">${_rtHelp('rt_verdict', v.label)}</span></div>
            <div>${lasts}</div>
            <div>${gapLine}</div>
            ${pess}
        </div>`;
    }).join('');
    const months = inputs.spending_months_used;
    const target = `<div class="mt-3 small">Spending target: <strong>${money(inputs.spending_target_monthly_eur)}/month</strong>
        from ${esc(months != null ? months : '?')} imported months, ${_rtHelp('rt_before_tax', 'before tax')}.${retirementAdjustmentsLineHtml(inputs)}</div>`;
    const incomes = inputs.incomes || [];
    const pens = incomes.length
        ? incomes.map(i => `${esc(i.name)} (${money(i.monthly_eur)}/month from ${esc(i.from_age)})`).join('; ')
        : 'none entered';
    const pensions = `<div class="small">Pensions assumed: ${pens}</div>`
        + retirementSavingsLineHtml(inputs);
    const warns = (r.warnings || []).length
        ? `<ul class="small text-muted mt-2 mb-0">${r.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>`
        : '';
    return `<div class="row g-3">${cols}</div>${target}${pensions}${warns}`;
}
window.retirementVerdictHtml = retirementVerdictHtml;

// Pure: " Measured €X; changes after retirement: A −€250, B +€50." or ''.
function retirementAdjustmentsLineHtml(inputs) {
    const i = inputs || {};
    const adj = i.spending_adjustments || [];
    if (!adj.length || i.spending_measured_monthly_eur == null) return '';
    const signed = v => (v < 0 ? '−' : '+') + Fmt.money(Math.abs(v), 'EUR', 0);
    const list = adj.map(a => `${esc(a.label)} ${signed(Number(a.monthly_eur))}`).join(', ');
    return ` Measured ${Fmt.money(i.spending_measured_monthly_eur, 'EUR', 0)}/month; changes after retirement: ${list}.`;
}
window.retirementAdjustmentsLineHtml = retirementAdjustmentsLineHtml;

// Pure: the Dashboard's Retirement tiles, one per retirement age in the plan
// (base case): how long the money lasts, the verdict, and the monthly gap or
// surplus. Built here rather than with metricTile because the amounts go
// through Fmt.money (its span carries the privacy blur). '' unless status ok.
function retirementTilesHtml(readiness) {
    const r = readiness || {};
    if (r.status !== 'ok') return '';
    const horizon = (r.plan || {}).horizon_age;
    const levels = { on_track: 'good', short: 'ok', at_risk: 'bad' };
    const ages = [];
    (r.scenarios || []).forEach(s => {
        if (s.case === 'base' && !ages.includes(s.retirement_age)) ages.push(s.retirement_age);
    });
    const tip = (window.METRIC_HELP || {}).rt_verdict || '';
    return ages.map(age => {
        const b = _rtScenario(r, age, 'base');
        const p = _rtScenario(r, age, 'pessimistic');
        const v = RT_VERDICTS[b.verdict] || { label: sentenceCase(b.verdict || '') };
        const value = (b.verdict === 'on_track' && horizon != null)
            ? `past ${horizon}` : `to age ${b.lasts_until_age}`;
        const gap = Number(b.gap_monthly_eur);
        let sub;
        if (!Number.isFinite(gap) || gap === 0) {
            sub = 'spending is covered';
        } else if (gap < 0) {
            sub = `surplus ${Fmt.money(-gap, 'EUR', 0)}/mo`;
        } else {
            sub = `short ${Fmt.money(gap, 'EUR', 0)}/mo`;
        }
        if (p && p.lasts_until_age != null) sub += ` · pessimistic: to ${esc(p.lasts_until_age)}`;
        return `<div class="col"><div class="pfm-metric pfm-metric-${levels[b.verdict] || 'neutral'}">
            <div class="pfm-metric-label" data-bs-toggle="tooltip" data-bs-trigger="hover focus click" title="${esc(tip)}">Retire at ${esc(age)} · money lasts</div>
            <div class="pfm-metric-value">${esc(value)}</div>
            <div class="pfm-metric-rating">${esc(v.label)}</div>
            <div class="pfm-metric-sub">${sub}</div>
        </div></div>`;
    }).join('');
}
window.retirementTilesHtml = retirementTilesHtml;

// Pure: the line under the Dashboard's Retirement tiles: the spending target
// and the pensions assumed, so the main assumptions sit next to the verdict.
function retirementTilesNoteHtml(readiness) {
    const r = readiness || {};
    if (r.status === 'needs_setup') return esc(RT_SETUP_COPY);
    if (r.status !== 'ok') return esc(r.reason || 'Not enough data yet for a retirement verdict.');
    const i = r.inputs || {};
    const incomes = i.incomes || [];
    const pens = incomes.length
        ? incomes.map(x => `${esc(x.name)} from ${esc(x.from_age)}`).join(', ')
        : 'none entered';
    const adj = (i.spending_adjustments || []).length
        ? ` (today ${Fmt.money(i.spending_measured_monthly_eur, 'EUR', 0)}, adjusted for life after work)` : '';
    return `Spending target ${Fmt.money(i.spending_target_monthly_eur, 'EUR', 0)}/month${adj}, before tax. Pensions: ${pens}.`;
}
window.retirementTilesNoteHtml = retirementTilesNoteHtml;

// Pure: the savings the projection adds until retirement, and which
// spending categories it leaves out (the API's inputs.savings_excluded:
// Invest, House purchase, Building), so the verdict's main assumption is on
// the card. '' when the API sent no savings figure.
function retirementSavingsLineHtml(inputs) {
    const i = inputs || {};
    if (i.savings_now_yearly_eur == null) return '';
    const monthly = Number(i.savings_now_yearly_eur) / 12;
    const cats = Array.isArray(i.savings_excluded) && i.savings_excluded.length
        ? ` ${i.savings_excluded.map(c => esc(c)).join(', ')} are not counted as spending.` : '';
    return `<div class="small" data-testid="rtSavingsLine">Savings until retirement: ${Fmt.amt(esc(Fmt.money(monthly, 'EUR', 0)))}/month, income minus spending from your bank statements.${cats}</div>`;
}
window.retirementSavingsLineHtml = retirementSavingsLineHtml;

// Pure: the arrays the chart draws, equal length, one entry per path row.
function retirementChartSeries(scenario) {
    const path = (scenario && scenario.path) || [];
    return {
        ages: path.map(p => p.age),
        investments: path.map(p => Number(p.investments_eur) || 0),
        cash: path.map(p => Number(p.cash_eur) || 0),
        loans: path.map(p => Number(p.loans_eur) || 0),
    };
}
window.retirementChartSeries = retirementChartSeries;

// Pure: the base-case verdict key ('on_track' | 'short' | 'at_risk') that a
// retirement goal's card shows, or null when there is none to show.
function retirementGoalVerdict(readiness) {
    if (!readiness || readiness.status !== 'ok') return null;
    const age = (readiness.plan || {}).retirement_age;
    const b = _rtScenario(readiness, age, 'base');
    return b && RT_VERDICTS[b.verdict] ? b.verdict : null;
}
window.retirementGoalVerdict = retirementGoalVerdict;

// Pure: the "Readiness: ..." line on a retirement goal (Goals page).
function retirementGoalLineHtml(readiness) {
    const link = text => `<a href="#" onclick="window.navigationManager.showPage('networth'); return false;">${text}</a>`;
    if (!readiness) return '';
    if (readiness.status === 'insufficient_data') {
        return `Retirement readiness: ${esc(readiness.reason || 'not enough data yet')} ${link('Open Net Worth')}`;
    }
    const age = (readiness.plan || {}).retirement_age;
    const b = readiness.status === 'ok' ? _rtScenario(readiness, age, 'base') : null;
    if (!b) {
        return `Retirement readiness: ${link('set up your plan on the Net Worth page')}`;
    }
    const v = RT_VERDICTS[b.verdict] || { label: String(b.verdict) };
    return link(`Readiness: ${esc(v.label)}, money lasts until ${esc(b.lasts_until_age)}`);
}
window.retirementGoalLineHtml = retirementGoalLineHtml;

function renderRetirementChart(readiness) {
    const wrap = document.getElementById('nwRetirementChartWrap');
    const svg = document.getElementById('nwRetirementChart');
    if (!wrap || !svg) return;
    const plan = readiness.plan || {};
    const base = _rtScenario(readiness, plan.retirement_age, 'base');
    const ser = retirementChartSeries(base);
    const n = ser.ages.length;
    if (n < 2) { wrap.style.display = 'none'; return; }
    wrap.style.display = '';
    const W = wrap.clientWidth || 600;
    const H = chartHeightFor(W, { min: 260, max: 400, ratio: 3.2 });
    const PAD = { top: 12, right: 16, bottom: 30, left: 64 };
    const innerW = W - PAD.left - PAD.right;
    const innerH = H - PAD.top - PAD.bottom;
    const stack = ser.investments.map((v, i) => Math.max(0, v) + Math.max(0, ser.cash[i]));
    const nt = niceTicks(0, Math.max(...stack, ...ser.loans, 1), 5);
    const range = (nt.hi - nt.lo) || 1;
    const a0 = ser.ages[0];
    const a1 = ser.ages[n - 1];
    const xScale = a => PAD.left + ((a - a0) / ((a1 - a0) || 1)) * innerW;
    const yScale = v => PAD.top + innerH - ((v - nt.lo) / range) * innerH;
    const line = arr => arr.map((v, i) =>
        (i === 0 ? 'M' : 'L') + xScale(ser.ages[i]).toFixed(1) + ',' + yScale(v).toFixed(1)).join(' ');
    const base0 = yScale(0).toFixed(1);
    const inv = ser.investments.map(v => Math.max(0, v));
    const area = (top, bottom) => line(top)
        + ser.ages.slice().reverse().map((a, k) =>
            'L' + xScale(a).toFixed(1) + ',' + yScale(bottom[n - 1 - k]).toFixed(1)).join(' ') + ' Z';
    const zeros = inv.map(() => 0);
    const markers = [plan.retirement_age, plan.statutory_age]
        .filter((a, i, arr) => a != null && arr.indexOf(a) === i && a >= a0 && a <= a1);
    const step = Math.max(1, Math.ceil((a1 - a0) / (W < 480 ? 4 : 8)));
    const xTicks = [];
    for (let a = Math.ceil(a0 / step) * step; a <= a1; a += step) xTicks.push(a);
    // The drawn height is the SVG's height: a fixed 260px box squashed the
    // 1620x400 drawing at 1920px wide, so its 11px labels showed at ~7px.
    svg.setAttribute('height', String(H));
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = `
        ${nt.ticks.map(v => `<line x1="${PAD.left}" y1="${yScale(v).toFixed(1)}" x2="${(PAD.left + innerW).toFixed(1)}" y2="${yScale(v).toFixed(1)}" ${SVG_GRID}/>`).join('')}
        <path d="${area(stack, inv)}" style="fill:${vizTypeColor('cash')}" opacity="0.35"/>
        <path d="${area(inv, zeros)}" style="fill:var(--viz-1)" opacity="0.35"/>
        <path d="${line(ser.loans)}" fill="none" style="stroke:var(--viz-cost)" stroke-width="1.5" stroke-dasharray="5 4"/>
        ${markers.map(a => `<line x1="${xScale(a).toFixed(1)}" y1="${PAD.top}" x2="${xScale(a).toFixed(1)}" y2="${base0}" ${SVG_AXIS} stroke-dasharray="2 3"/><text x="${xScale(a).toFixed(1)}" y="${PAD.top + 10}" text-anchor="middle" font-size="11" ${SVG_LABEL}>${esc(a)}</text>`).join('')}
        ${nt.ticks.map(v => `<text x="${(PAD.left - 8).toFixed(1)}" y="${(yScale(v) + 4).toFixed(1)}" text-anchor="end" font-size="11" ${SVG_LABEL}>${fmtEurTick(v, nt.step)}</text>`).join('')}
        ${xTicks.map(a => `<text x="${xScale(a).toFixed(1)}" y="${(PAD.top + innerH + 18).toFixed(1)}" text-anchor="middle" font-size="11" ${SVG_LABEL}>${esc(a)}</text>`).join('')}
        <line x1="${PAD.left}" y1="${base0}" x2="${(PAD.left + innerW).toFixed(1)}" y2="${base0}" ${SVG_AXIS}/>
    `;
}

// Plan form: one labelled input per plan key.
const RT_PLAN_FIELDS = [
    { key: 'birth_date', label: 'Your birth date', type: 'date' },
    { key: 'partner_birth_date', label: 'Partner birth date', type: 'date' },
    { key: 'retirement_age', label: 'Retirement age', type: 'int' },
    { key: 'statutory_age', label: 'State pension age', type: 'int' },
    { key: 'horizon_age', label: 'Plan until age', type: 'int' },
    { key: 'spending_months', label: 'Months of spending to average', type: 'int' },
    { key: 'real_return_pct', label: 'Real return % (base)', type: 'float' },
    { key: 'pessimistic_real_return_pct', label: 'Real return % (pessimistic)', type: 'float' },
    { key: 'cash_real_return_pct', label: 'Real return % on cash', type: 'float' },
    { key: 'withdrawal_tax_pct', label: 'Tax on withdrawals %', type: 'float' },
];
let _rtPlan = {};

function _renderPlanForm(plan, categories) {
    const form = document.getElementById('nwPlanForm');
    if (!form) return;
    _rtPlan = plan || {};
    const excluded = new Set(_rtPlan.excluded_categories || []);
    const cats = Array.from(new Set([...(categories || []), ...excluded])).sort();
    form.innerHTML = RT_PLAN_FIELDS.map(f => `
        <div class="col-6 col-md-3">
            <label class="form-label small mb-1" for="nwPlan_${f.key}">${esc(f.label)}</label>
            <input class="form-control form-control-sm" id="nwPlan_${f.key}" data-key="${f.key}" data-type="${f.type}"
                ${f.type === 'date' ? 'type="date"' : (f.type === 'float' ? 'type="text" inputmode="decimal" autocomplete="off" data-pfm-num="num"' : 'type="number"')}
                value="${escapeForAttr(_rtPlan[f.key] != null ? String(_rtPlan[f.key]) : '')}">
        </div>`).join('') + `
        <div class="col-12 col-md-6">
            <div class="form-check mt-md-4"><input class="form-check-input" type="checkbox" id="nwPlan_spending_includes_loan_payments" ${_rtPlan.spending_includes_loan_payments ? 'checked' : ''}>
            <label class="form-check-label small" for="nwPlan_spending_includes_loan_payments">Imported spending already includes loan payments</label></div>
        </div>
        <div class="col-12 col-md-6">${rtExcludedCategoriesHtml(cats, excluded)}</div>
        <div class="col-12">${rtAdjustmentsHtml(_rtPlan.spending_adjustments)}</div>
        <div class="col-12"><button class="btn btn-sm btn-primary" type="submit"><i class="bi bi-check-lg me-1"></i>Save plan</button></div>`;
    const summary = document.getElementById('nwPlanSummary');
    if (summary) summary.textContent = rtPlanSummary(_rtPlan);
}

/**
 * The "left out of the target" categories as a labelled checkbox list (a
 * fieldset; was a raw multi-select listbox). Pure.
 */
function rtExcludedCategoriesHtml(cats, excluded) {
    const ex = excluded instanceof Set ? excluded : new Set(excluded || []);
    const list = (cats || []).length
        ? cats.map((c, i) => `<div class="form-check"><input class="form-check-input" type="checkbox" name="nwPlanExcluded" id="nwPlanExcl${i}" value="${escapeForAttr(c)}"${ex.has(c) ? ' checked' : ''}><label class="form-check-label small" for="nwPlanExcl${i}">${esc(c)}</label></div>`).join('')
        : '<div class="small text-muted">No spending categories yet.</div>';
    return `<fieldset id="nwPlan_excluded_categories">
            <legend class="form-label small mb-1">Spending categories left out of the target</legend>
            <div class="nw-check-list">${list}</div>
        </fieldset>`;
}
window.rtExcludedCategoriesHtml = rtExcludedCategoriesHtml;

/** One adjustment row (label, monthly amount, remove). Pure. */
function rtAdjustmentRowHtml(a) {
    const x = a || {};
    const amt = x.monthly_eur == null || x.monthly_eur === '' ? '' : String(x.monthly_eur);
    return `<div class="d-flex gap-2 mb-2 align-items-center" data-rt-adj>
            <input class="form-control form-control-sm" type="text" maxlength="80" aria-label="What changes" placeholder="e.g. Children have left home" data-rt-adj-label value="${escapeForAttr(x.label || '')}">
            <input class="form-control form-control-sm text-end" style="max-width:9rem" type="text" inputmode="decimal" autocomplete="off" aria-label="Euros per month (minus = less)" placeholder="-250" data-rt-adj-amount value="${escapeForAttr(amt)}">
            <button type="button" class="btn btn-sm btn-outline-danger" data-rt-adj-del aria-label="Remove this adjustment" title="Remove"><i class="bi bi-x-lg"></i></button>
        </div>`;
}
window.rtAdjustmentRowHtml = rtAdjustmentRowHtml;

/**
 * The "changes after retirement" list: monthly corrections to the measured
 * spending (minus = spent less then). They change the retirement need only.
 * Pure.
 */
function rtAdjustmentsHtml(list) {
    const rows = (list || []).map(rtAdjustmentRowHtml).join('');
    return `<fieldset id="nwPlan_spending_adjustments">
            <legend class="form-label small mb-1">Spending changes after retirement <span class="text-muted">(€/month; minus = less than today)</span></legend>
            <div data-rt-adj-list>${rows}</div>
            <button type="button" class="btn btn-sm btn-outline-secondary" data-rt-adj-add><i class="bi bi-plus-lg me-1"></i>Add a change</button>
        </fieldset>`;
}
window.rtAdjustmentsHtml = rtAdjustmentsHtml;

/**
 * Read the adjustment rows: {items, error}. Empty rows are dropped; a row
 * with a label but no valid amount (or the reverse) is an error. Pure over
 * the given [{label, amount}] strings.
 */
function rtReadAdjustments(rows) {
    const items = [];
    for (const r of rows || []) {
        const label = String(r.label || '').trim();
        const raw = String(r.amount || '').trim();
        if (!label && !raw) continue;
        const n = raw ? pfmParseNumber(raw) : { value: null };
        if (!label) return { items, error: 'Give each spending change a description.' };
        if (n.value == null || !Number.isFinite(n.value)) {
            return { items, error: `Enter a monthly amount for "${label}".` };
        }
        items.push({ label, monthly_eur: Math.round(n.value * 100) / 100 });
    }
    return { items, error: null };
}
window.rtReadAdjustments = rtReadAdjustments;

/** One line saying what the saved plan holds; no amounts. Pure. */
function rtPlanSummary(plan) {
    const p = plan || {};
    const has = v => v !== null && v !== undefined && v !== '';
    const parts = [];
    if (!has(p.birth_date)) parts.push('Birth date not entered');
    if (has(p.retirement_age)) parts.push(`retire at ${p.retirement_age}`);
    if (has(p.horizon_age)) parts.push(`plan until ${p.horizon_age}`);
    if (has(p.real_return_pct)) {
        parts.push(`${Fmt.pct(p.real_return_pct, 2, { min: 0 })} real return`
            + (has(p.pessimistic_real_return_pct) ? ` (${Fmt.pct(p.pessimistic_real_return_pct, 2, { min: 0 })} pessimistic)` : ''));
    }
    if (has(p.withdrawal_tax_pct)) parts.push(`${Fmt.num(p.withdrawal_tax_pct, 0, 2)}% tax on withdrawals`);
    const n = (p.excluded_categories || []).length;
    if (n) parts.push(`${n} spending ${n === 1 ? 'category' : 'categories'} left out`);
    const k = (p.spending_adjustments || []).length;
    if (k) parts.push(`${k} spending ${k === 1 ? 'change' : 'changes'} after retirement`);
    if (!parts.length) return 'No plan saved yet.';
    const text = parts.join(' · ');
    return text.charAt(0).toUpperCase() + text.slice(1) + '.';
}
window.rtPlanSummary = rtPlanSummary;

// Only the fields that differ from the loaded plan.
function _collectPlanChanges() {
    const changes = {};
    RT_PLAN_FIELDS.forEach(f => {
        const el = document.getElementById('nwPlan_' + f.key);
        if (!el) return;
        const raw = el.value.trim();
        let val;
        if (raw === '') val = null;
        else if (f.type === 'int') val = parseInt(raw, 10);
        else if (f.type === 'float') val = parseFloat(raw);
        else val = raw;
        const old = _rtPlan[f.key] != null ? _rtPlan[f.key] : null;
        if (val !== old) changes[f.key] = val;
    });
    const chk = document.getElementById('nwPlan_spending_includes_loan_payments');
    if (chk && chk.checked !== !!_rtPlan.spending_includes_loan_payments) {
        changes.spending_includes_loan_payments = chk.checked;
    }
    const box = document.getElementById('nwPlan_excluded_categories');
    if (box) {
        const now = Array.from(box.querySelectorAll('input[name="nwPlanExcluded"]:checked')).map(o => o.value).sort();
        const before = (_rtPlan.excluded_categories || []).slice().sort();
        if (now.join('\u0000') !== before.join('\u0000')) changes.excluded_categories = now;
    }
    const adjBox = document.getElementById('nwPlan_spending_adjustments');
    if (adjBox) {
        const rows = Array.from(adjBox.querySelectorAll('[data-rt-adj]')).map(r => ({
            label: r.querySelector('[data-rt-adj-label]').value,
            amount: r.querySelector('[data-rt-adj-amount]').value,
        }));
        const read = rtReadAdjustments(rows);
        if (read.error) throw new Error(read.error);
        if (JSON.stringify(read.items) !== JSON.stringify(_rtPlan.spending_adjustments || [])) {
            changes.spending_adjustments = read.items;
        }
    }
    return changes;
}

const RT_QUICK_INCOMES = [
    { label: 'Spanish state pension (self), from 67', name: 'Spanish state pension', owner: 'self', from_age: 67, monthly: '' },
    { label: 'Partner state pension, from 67', name: 'Partner state pension', owner: 'partner', from_age: 67, monthly: '' },
    { label: 'Dutch AOW, 0/month from 67', name: 'Dutch AOW', owner: 'self', from_age: 67, monthly: 0 },
];
let _rtIncomes = [];

function _fillIncomeForm(inc) {
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v == null ? '' : v; };
    set('nwIncId', inc.id);
    set('nwIncName', inc.name);
    set('nwIncOwner', inc.owner || 'self');
    set('nwIncMonthly', inc.monthly_eur != null ? inc.monthly_eur : inc.monthly);
    set('nwIncFrom', inc.from_age);
    set('nwIncTo', inc.to_age);
    set('nwIncSource', inc.source);
    set('nwIncAsOf', inc.as_of);
    const idx = document.getElementById('nwIncIndexed');
    if (idx) idx.checked = inc.indexed !== false;
    // The form waits behind "Add income"; focus once it is open.
    nwOpenDisclosure('nwIncomeWrap', () => {
        const name = document.getElementById('nwIncName');
        if (name) name.focus();
    });
}

function _renderIncomes(incomes) {
    _rtIncomes = withoutPendingDeletes('retirement-income', incomes || []);
    const body = document.getElementById('nwIncomesBody');
    const quick = document.getElementById('nwIncomeQuick');
    if (!body) return;
    if (!_rtIncomes.length) {
        body.innerHTML = '<tr><td colspan="5" class="text-center text-muted">No retirement incomes entered.</td></tr>';
    } else {
        // Phone (.pfm-cardtable): name and whose left, amount and ages right.
        body.innerHTML = _rtIncomes.map(i => `<tr>
            <td class="pfm-m-c1">${esc(i.name)}${i.source ? `<div class="small text-muted">${esc(i.source)}</div>` : ''}</td>
            <td class="pfm-m-c1 pfm-m-meta">${i.owner === 'partner' ? 'Partner' : 'Me'}</td>
            <td class="text-end pfm-m-c2">${Fmt.money(i.monthly_eur, 'EUR', 0)}</td>
            <td class="small pfm-m-c2" data-m-label="Ages">${esc(i.from_age)}${i.to_age != null ? '&ndash;' + esc(i.to_age) : '+'}${i.indexed === false ? ' (not indexed)' : ''}</td>
            <td class="text-end text-nowrap pfm-m-c3 pfm-m-span2">
                <button class="btn btn-sm btn-outline-secondary" type="button" data-inc-edit="${Number(i.id)}" title="Edit" aria-label="Edit income ${esc(i.name)}"><i class="bi bi-pencil"></i></button>
                <button class="btn btn-sm btn-outline-danger" type="button" data-inc-del="${Number(i.id)}" title="Delete" aria-label="Delete income ${esc(i.name)}"><i class="bi bi-trash"></i></button>
            </td></tr>`).join('');
    }
    if (quick) {
        quick.innerHTML = _rtIncomes.length ? '' : RT_QUICK_INCOMES.map((q, k) =>
            `<button class="btn btn-sm btn-outline-primary" type="button" data-inc-quick="${k}">${esc(q.label)}</button>`
        ).join('') + (_rtIncomes.length ? '' :
            ' <a class="small align-self-center" href="https://sede.seg-social.gob.es" target="_blank" rel="noopener">Seguridad Social simulator</a>');
    }
}

let _rtWired = false;
function _wireRetirement() {
    if (_rtWired) return;
    const editBtn = document.getElementById('nwRetirementEditBtn');
    const planForm = document.getElementById('nwPlanForm');
    const incForm = document.getElementById('nwIncomeForm');
    const editCard = document.getElementById('nwRetirementEdit');
    if (!planForm || !incForm || !editCard) return;
    _rtWired = true;
    // The read-out is on the Overview, its inputs on the Manage tab.
    if (editBtn) editBtn.addEventListener('click', () => nwShowRetirementEdit());
    planForm.addEventListener('click', ev => {
        const add = ev.target.closest('[data-rt-adj-add]');
        const del = ev.target.closest('[data-rt-adj-del]');
        if (add) {
            const list = planForm.querySelector('[data-rt-adj-list]');
            list.insertAdjacentHTML('beforeend', rtAdjustmentRowHtml({}));
            const rows = list.querySelectorAll('[data-rt-adj-label]');
            rows[rows.length - 1].focus();
        } else if (del) {
            del.closest('[data-rt-adj]').remove();
        }
    });
    planForm.addEventListener('submit', async ev => {
        ev.preventDefault();
        let changes;
        try { changes = _collectPlanChanges(); } catch (err) { notify(err.message, 'warning'); return; }
        if (!Object.keys(changes).length) { notify('Nothing changed.', 'info'); return; }
        try {
            await window.apiClient.updateRetirementPlan(changes);
            notify('Plan saved.', 'success');
            loadRetirementCard();
        } catch (err) {
            notify(err.message, 'danger');
        }
    });
    incForm.addEventListener('submit', async ev => {
        ev.preventDefault();
        const num = id => { const v = document.getElementById(id).value; return v === '' ? null : Number(v); };
        const txt = id => document.getElementById(id).value.trim();
        const body = {
            name: txt('nwIncName'), owner: document.getElementById('nwIncOwner').value,
            monthly_eur: num('nwIncMonthly'), from_age: num('nwIncFrom'), to_age: num('nwIncTo'),
            indexed: document.getElementById('nwIncIndexed').checked,
            source: txt('nwIncSource') || null, as_of: txt('nwIncAsOf') || null,
        };
        const id = document.getElementById('nwIncId').value;
        try {
            if (id) await window.apiClient.updateRetirementIncome(id, body);
            else await window.apiClient.createRetirementIncome(body);
            incForm.reset();
            document.getElementById('nwIncId').value = '';
            loadRetirementCard();
        } catch (err) {
            notify(err.message, 'danger');
        }
    });
    editCard.addEventListener('click', async ev => {
        const t = ev.target.closest('[data-inc-edit],[data-inc-del],[data-inc-quick]');
        if (!t) return;
        if (t.dataset.incQuick != null) {
            _fillIncomeForm(RT_QUICK_INCOMES[Number(t.dataset.incQuick)]);
        } else if (t.dataset.incEdit != null) {
            const inc = _rtIncomes.find(i => i.id === Number(t.dataset.incEdit));
            if (inc) _fillIncomeForm(inc);
        } else if (t.dataset.incDel != null) {
            const inc = _rtIncomes.find(i => i.id === Number(t.dataset.incDel));
            const incId = t.dataset.incDel;
            deferredDeleteRow(t, {
                label: inc && inc.name ? `income "${inc.name}"` : 'income',
                kind: 'retirement-income',
                key: incId,
                commit: () => window.apiClient.deleteRetirementIncome(incId),
                onCommitted: () => loadRetirementCard(),
            });
        }
    });
}

// opts.sheet: the page's balance-sheet load (a promise of true/false); the
// verdict is built from the same sheet, so it is not shown while that failed.
async function loadRetirementCard(opts) {
    const body = document.getElementById('nwRetirementBody');
    if (!body) return;
    _wireRetirement();
    const api = window.apiClient;
    const [readyRes, planRes, incRes, catRes, sheetRes] = await Promise.allSettled([
        api.getRetirementReadiness(), api.getRetirementPlan(),
        api.getRetirementIncomes(), api.getSpendingCategories(),
        opts && opts.sheet ? opts.sheet : Promise.resolve(_nwSheet.ok !== false),
    ]);
    if (planRes.status === 'fulfilled') {
        const cats = catRes.status === 'fulfilled' && Array.isArray(catRes.value)
            ? catRes.value.map(c => (typeof c === 'string' ? c : c && c.name)).filter(Boolean) : [];
        _renderPlanForm(planRes.value, cats);
    }
    if (incRes.status === 'fulfilled') {
        const v = incRes.value;
        _renderIncomes(Array.isArray(v) ? v : (v && v.items) || []);
    }
    const wrap = document.getElementById('nwRetirementChartWrap');
    if (readyRes.status !== 'fulfilled') {
        body.innerHTML = cardErrorHtml('the retirement verdict', readyRes.reason, () => loadRetirementCard());
        if (wrap) wrap.style.display = 'none';
        return;
    }
    if (sheetRes.status === 'fulfilled' && sheetRes.value === false) {
        // The verdict starts from the balance sheet that just failed here.
        body.innerHTML = cardErrorHtml('the retirement verdict', _nwSheet.err, () => {
            const p = _loadBalanceSheet();
            return loadRetirementCard({ sheet: p });
        }) + '<p class="small text-muted mb-0 mt-1">It starts from the balance sheet, which did not load.</p>';
        if (wrap) wrap.style.display = 'none';
        return;
    }
    const readiness = readyRes.value;
    body.innerHTML = retirementVerdictHtml(readiness);
    if (readiness.status === 'ok') {
        renderRetirementChart(readiness);
    } else if (wrap) {
        wrap.style.display = 'none';
    }
    if (readiness.status === 'needs_setup') {
        body.insertAdjacentHTML('beforeend',
            '<button type="button" class="btn btn-sm btn-outline-primary mt-2" onclick="window.nwShowRetirementEdit(\'nwPlan_birth_date\')">Enter your birth date</button>');
    }
    initTooltips();
}
window.loadRetirementCard = loadRetirementCard;

let _nwLoans = [];

function _renderLoans(loans) {
    _nwLoans = loans || [];
    const tbody = document.getElementById('nwLoansBody');
    if (!tbody) return;
    if (!_nwLoans.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted py-3">No loans yet.</td></tr>';
        return;
    }
    // Phone (.pfm-cardtable): name, rate and end date left; balance and
    // monthly payment right; edit and delete in their own column.
    tbody.innerHTML = _nwLoans.map(l => `<tr>
        <td class="ps-3 pfm-m-c1">${esc(l.name)}${l.lender ? `<br><small class="text-muted">${esc(l.lender)}</small>` : ''}</td>
        <td class="text-end pfm-m-c2">${Fmt.money(l.balance_eur, 'EUR', 0)}</td>
        <td class="text-end pfm-m-c2" data-m-label="Monthly">${Fmt.money(l.monthly_payment_eur, 'EUR', 0)}</td>
        <td class="text-end pfm-m-c1" data-m-label="Rate">${Fmt.num(l.annual_rate_pct, 2, 2)}%</td>
        <td class="pfm-m-c1 pfm-date" data-m-label="Ends">${esc(Fmt.date(l.end_date))}</td>
        <td class="pe-3 text-end text-nowrap pfm-m-c3 pfm-m-span2"><button class="btn btn-sm btn-outline-secondary me-1" title="Edit" aria-label="Edit loan ${esc(l.name)}" onclick="window.editLoan(${Number(l.id)})"><i class="bi bi-pencil-square"></i></button><button class="btn btn-sm btn-outline-danger" title="Delete" aria-label="Delete loan ${esc(l.name)}" onclick="window.confirmDeleteLoan(${Number(l.id)}, this)"><i class="bi bi-trash"></i></button></td>
    </tr>`).join('');
}

async function _loadLoans() {
    try { _renderLoans(await window.apiClient.getLoans()); }
    catch (err) {
        const tbody = document.getElementById('nwLoansBody');
        if (tbody) tbody.innerHTML = cardErrorRowHtml('loans', err, () => _loadLoans(), 6);
    }
}

const NW_LOAN_FIELDS = {
    nwLoanName: 'name', nwLoanPrincipal: 'principal', nwLoanRate: 'annual_rate_pct',
    nwLoanStart: 'start_date', nwLoanTerm: 'term_months', nwLoanExtra: 'extra_payment_eur',
    nwLoanLender: 'lender', nwLoanNotes: 'notes', nwLoanRateAsOf: 'rate_as_of',
    nwLoanBalanceAsOf: 'balance_as_of',
};

function _resetLoanForm() {
    const form = document.getElementById('nwLoanForm');
    if (form) form.reset();
    const id = document.getElementById('nwLoanId');
    if (id) id.value = '';
    const btn = document.getElementById('nwLoanSubmit');
    if (btn) btn.textContent = 'Add loan';
}

window.editLoan = function (id) {
    const loan = _nwLoans.find(l => Number(l.id) === Number(id));
    if (!loan) return;
    Object.entries(NW_LOAN_FIELDS).forEach(([elId, key]) => {
        const el = document.getElementById(elId);
        if (el) el.value = loan[key] == null ? '' : loan[key];
    });
    document.getElementById('nwLoanId').value = String(loan.id);
    document.getElementById('nwLoanSubmit').textContent = 'Save loan';
    // The form waits behind "Add loan"; open it, then bring it into view.
    nwOpenDisclosure('nwLoanFormWrap', () => {
        const form = document.getElementById('nwLoanForm');
        if (form) form.scrollIntoView({ behavior: pfmScrollBehavior(), block: 'center' });
        const name = document.getElementById('nwLoanName');
        if (name) name.focus({ preventScroll: true });
    });
};

// Pure: the confirmation for deleting a loan, naming what goes with it.
// periods: the number of rate periods, or null when it could not be read.
function loanDeleteMessage(loan, periods) {
    const name = loan && loan.name ? `"${loan.name}"` : 'this loan';
    const n = Number(periods);
    const history = periods == null || !Number.isFinite(n)
        ? 'its rate history'
        : (n > 0 ? `its rate history (${pluralize(n, 'rate period')})` : null);
    const goes = [history, 'its payment schedule', 'the comparison with your bank payments'].filter(Boolean);
    return `Delete ${name}? ${pfmJoinAnd(goes).replace(/^./, c => c.toUpperCase())} go with it. This cannot be undone.`;
}
window.loanDeleteMessage = loanDeleteMessage;

// Deleting a loan takes its rate history and schedule with it, so it asks
// first (deletes at scale keep confirmDialog, DESIGN.md); simple rows keep
// the 8 s Undo.
window.confirmDeleteLoan = async function (id, btn) {
    const loan = _nwLoans.find(l => Number(l.id) === Number(id));
    let periods = null;
    try {
        const ov = await window.apiClient.getLoanOverview(id);
        if (ov && Array.isArray(ov.rate_periods)) periods = ov.rate_periods.length;
    } catch (e) { /* the message then names the history without a count */ }
    const ok = await confirmDialog({
        title: 'Delete this loan?',
        message: loanDeleteMessage(loan, periods),
        confirmLabel: 'Delete loan',
        danger: true,
    });
    if (!ok) return;
    if (btn) btn.disabled = true;
    try {
        await window.apiClient.deleteLoan(id);
        notify(`Deleted ${loan && loan.name ? `loan "${loan.name}"` : 'the loan'}`, 'success');
        loadNetworthPage();
    } catch (err) {
        if (btn) btn.disabled = false;
        notify(`Could not delete the loan: ${errText(err)}.`, 'danger');
    }
};

function _wireLoanForm() {
    const form = document.getElementById('nwLoanForm');
    if (!form || form.dataset.wired) return;
    form.dataset.wired = '1';
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const status = document.getElementById('nwLoanStatus');
        const val = id => document.getElementById(id).value.trim();
        const payload = {
            name: val('nwLoanName'),
            principal: parseFloat(val('nwLoanPrincipal')) || 0,
            annual_rate_pct: parseFloat(val('nwLoanRate')) || 0,
            start_date: val('nwLoanStart'),
            term_months: parseInt(val('nwLoanTerm'), 10) || 0,
            extra_payment_eur: parseFloat(val('nwLoanExtra')) || 0,
            lender: val('nwLoanLender') || null,
            notes: val('nwLoanNotes') || null,
            rate_as_of: val('nwLoanRateAsOf') || null,
            balance_as_of: val('nwLoanBalanceAsOf') === '' ? null : parseFloat(val('nwLoanBalanceAsOf')),
        };
        if (!payload.name || !payload.start_date || !payload.term_months) return;
        const editingId = val('nwLoanId');
        status.className = 'small text-muted'; status.textContent = 'Saving…';
        try {
            if (editingId) await window.apiClient.updateLoan(editingId, payload);
            else await window.apiClient.createLoan(payload);
            _resetLoanForm();
            status.textContent = '';
            notify(`${editingId ? 'Saved' : 'Added'} the loan "${payload.name}".`, 'success');
            loadNetworthPage();
        } catch (err) { status.className = 'small text-danger'; status.textContent = `Couldn't save the loan: ${errText(err)}.`; }
    });
    const cancel = document.getElementById('nwLoanCancel');
    if (cancel) cancel.addEventListener('click', _resetLoanForm);
    const detect = document.getElementById('nwLoanDetect');
    if (detect) detect.addEventListener('click', _detectLoanFromBank);
}

// Fill the loan form from a recurring debit in the bank rows. Read-only: the
// user still saves by hand.
async function _detectLoanFromBank() {
    const el = id => document.getElementById(id);
    const status = el('nwLoanStatus');
    status.className = 'small text-muted'; status.textContent = 'Looking at the bank rows…';
    try {
        const q = loanDetectQuery({ category: el('nwLoanDetectCategory').value.trim(),
            principal: el('nwLoanPrincipal').value, term: el('nwLoanTerm').value });
        const proposal = await window.apiClient.detectLoan(q);
        const fill = loanDetectFill(proposal);
        Object.entries(fill.fields).forEach(([id, value]) => { el(id).value = value; });
        // the rate-change fields are hidden until used
        if (fill.fields.nwLoanRateAsOf) el('nwLoanRateRow').classList.add('show');
        status.className = fill.ok ? 'small text-success' : 'small text-warning';
        status.textContent = fill.message;
    } catch (err) { status.className = 'small text-danger'; status.textContent = err.message; }
}

function _renderValuations(allRows, portfolios) {
    const tbody = document.getElementById('nwValuationsBody');
    if (!tbody) return;
    // A valuation is one per account: its key is the portfolio id.
    const rows = withoutPendingDeletes('valuation', allRows, v => v.portfolio_id);
    window._nwValuations = rows;
    window._nwValuationNames = {};
    (portfolios || []).forEach(p => { window._nwValuationNames[p.id] = p.name; });
    if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="text-center text-muted py-3">No account valuations yet.</td></tr>';
        return;
    }
    const names = {};
    (portfolios || []).forEach(p => { names[p.id] = p.name; });
    // Phone (.pfm-cardtable): broker, provider and date left, value and cash
    // right, a last error across the whole card.
    tbody.innerHTML = rows.map(v => `<tr>
        <td class="ps-3 pfm-m-c1">${esc(names[v.portfolio_id] || ('Portfolio ' + v.portfolio_id))}</td>
        <td class="pfm-m-c1 pfm-m-meta">${esc(v.provider)}</td>
        <td class="text-end pfm-m-c2">${Fmt.money(v.value, v.currency || 'EUR', 0)}</td>
        <td class="text-end pfm-m-c2" data-m-label="Cash">${v.cash == null ? '—' : Fmt.money(v.cash, v.currency || 'EUR', 0)}</td>
        <td class="pfm-m-c1 pfm-date" data-m-label="As of">${v.as_of ? esc(Fmt.date(v.as_of)) : '—'}</td>
        <td class="small text-danger pfm-m-full">${esc(v.last_error || '')}</td>
        <td class="pe-3 text-end pfm-m-c3 pfm-m-span2"><button class="btn btn-sm btn-outline-danger" title="Delete" aria-label="Delete valuation of ${esc(names[v.portfolio_id] || ('Portfolio ' + v.portfolio_id))}" onclick="window.confirmDeleteValuation(${Number(v.portfolio_id)}, this)"><i class="bi bi-trash"></i></button></td>
    </tr>`).join('');
}

async function _loadValuations() {
    try {
        const [rows, portfolios] = await Promise.all([
            window.apiClient.getValuations(), window.apiClient.getPortfolios(),
        ]);
        const brokerage = (portfolios || []).filter(p => p.account_type !== 'bank');
        const sel = document.getElementById('nwValPortfolio');
        if (sel) sel.innerHTML = brokerage.map(p => `<option value="${Number(p.id)}">${esc(p.name)}</option>`).join('');
        _renderValuations(rows || [], portfolios);
    } catch (err) {
        const tbody = document.getElementById('nwValuationsBody');
        if (tbody) tbody.innerHTML = cardErrorRowHtml('account valuations', err, () => _loadValuations(), 7);
    }
}

window.refreshValuations = async function () {
    try {
        const res = await window.apiClient.refreshValuations();
        const failed = (res || []).filter(r => !r.ok);
        if (failed.length) notify('Refreshed with errors: ' + failed.map(r => `portfolio ${r.portfolio_id}: ${r.error}`).join('; '));
        else notify(`Refreshed ${(res || []).length} ${pluralWord((res || []).length, 'account')}.`, 'success');
    } catch (err) { notify('Error: ' + errText(err)); }
    loadNetworthPage();
};

window.confirmDeleteValuation = function (pid, btn) {
    const v = (window._nwValuations || []).find(r => String(r.portfolio_id) === String(pid));
    const name = (window._nwValuationNames || {})[pid];
    deferredDeleteRow(btn, {
        label: undoLabel(name ? `valuation of ${name}` : 'account valuation', [v ? Fmt.money(v.value, v.currency || 'EUR', 0) : '']),
        kind: 'valuation',
        key: pid,
        commit: () => window.apiClient.deleteValuation(pid),
        onCommitted: () => loadNetworthPage(),
    });
};

function _wireValuationForm() {
    const form = document.getElementById('nwValuationForm');
    if (form && !form.dataset.wired) {
        form.dataset.wired = '1';
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const status = document.getElementById('nwValStatus');
            const payload = {
                portfolio_id: parseInt(document.getElementById('nwValPortfolio').value, 10),
                provider: 'indexa',
                account_ref: document.getElementById('nwValAccountRef').value.trim(),
            };
            if (!payload.portfolio_id || !payload.account_ref) return;
            status.className = 'small text-muted'; status.textContent = 'Adding…';
            try {
                await window.apiClient.createValuation(payload);
                form.reset();
                status.textContent = '';
                loadNetworthPage();
            } catch (err) { status.className = 'small text-danger'; status.textContent = err.message; }
        });
    }
    const btn = document.getElementById('nwValuationsRefresh');
    if (btn && !btn.dataset.wired) {
        btn.dataset.wired = '1';
        btn.addEventListener('click', () => window.refreshValuations());
    }
}

function _wireNetworthForm() {
    const form = document.getElementById('nwAddForm');
    if (form && !form.dataset.wired) {
        form.dataset.wired = '1';
        const $ = id => document.getElementById(id);
        if ($('nwAsOf') && !$('nwAsOf').value) $('nwAsOf').value = _todayIso();
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const status = $('nwAddStatus');
            const category = $('nwCategory').value;
            const payload = {
                name: $('nwName').value.trim(),
                category: category,
                amount: parseFloat($('nwAmount').value) || 0,
                currency: ($('nwCurrency').value || 'EUR').toUpperCase(),
                // The chosen type determines whether it's a debt (no checkbox).
                is_liability: NW_LIABILITY_CATS.has(category),
                notes: $('nwNotes').value.trim() || null,
                as_of: $('nwAsOf') && $('nwAsOf').value ? $('nwAsOf').value : undefined,
            };
            if (!payload.name) return;
            status.className = 'small text-muted'; status.textContent = 'Adding…';
            try {
                await window.apiClient.createManualAsset(payload);
                form.reset(); $('nwCurrency').value = 'EUR';
                if ($('nwAsOf')) $('nwAsOf').value = _todayIso();
                status.textContent = '';
                notify(`Added ${payload.name}.`, 'success');
                loadNetworthPage();
            } catch (err) { status.className = 'small text-danger'; status.textContent = `Couldn't add ${payload.name}: ${errText(err)}.`; }
        });
    }
    const refresh = document.getElementById('refreshNetworth');
    if (refresh && !refresh.dataset.wired) {
        refresh.dataset.wired = '1';
        refresh.addEventListener('click', () => loadNetworthPage());
    }
}

// Net Worth's forms and lists sit on the Manage tab; switch to it before
// jumping to one of them from the Overview.
function nwShowManage() {
    const btn = document.getElementById('nwTabManage');
    if (!btn || btn.classList.contains('active')) return;
    if (window.bootstrap && bootstrap.Tab) bootstrap.Tab.getOrCreateInstance(btn).show();
}
window.nwShowManage = nwShowManage;

// Overview "Edit" on Retirement: open Manage, bring the plan and incomes card
// into view and focus a field (the first plan input unless one is named).
function nwShowRetirementEdit(focusId) {
    const card = document.getElementById('nwRetirementEdit');
    if (!card) return;
    const go = () => {
        const el = (focusId && document.getElementById(focusId)) || card.querySelector('#nwPlanForm input, #nwPlanForm select');
        const wrap = el && el.closest('.collapse');
        // The plan form waits behind "Edit plan": open it before focusing.
        nwOpenDisclosure(wrap ? wrap.id : 'nwPlanWrap', () => {
            // focus first: a focus() during the smooth scroll stops it short
            if (el) el.focus({ preventScroll: true });
            card.scrollIntoView({ block: 'start' });
        });
    };
    const tab = document.getElementById('nwTabManage');
    // Scroll once the Manage pane is shown (it fades in); at once if it is.
    if (tab && !tab.classList.contains('active') && window.bootstrap) {
        tab.addEventListener('shown.bs.tab', go, { once: true });
        nwShowManage();
    } else {
        nwShowManage();
        go();
    }
}
window.nwShowRetirementEdit = nwShowRetirementEdit;

// Sheet pencil: the editor lives in the manage table, so bring it into view.
window.editManualAssetFromSheet = function (id) {
    const cell = document.getElementById(`nwAmtCell${id}`);
    if (!cell) { notify('Line not found in the manage table', 'warning'); return; }
    nwShowManage();
    cell.scrollIntoView({ block: 'center' });
    window.editManualAssetAmount(id);
    const input = document.getElementById(`nwAmtInput${id}`);
    if (input) input.focus();
};

window.confirmDeleteManualAsset = function (id, btn) {
    const it = (window._nwItems || []).find(r => String(r.id) === String(id));
    deferredDeleteRow(btn, {
        label: it ? undoLabel(`"${it.name}"`, [Fmt.money(it.amount, it.currency || 'EUR', 0)]) : 'net worth item',
        kind: 'networth-item',
        key: id,
        commit: () => window.apiClient.deleteManualAsset(id),
        onCommitted: () => loadNetworthPage(),
    });
};

// Click-to-edit the amount on a manual asset row (e.g. a bank balance you
// update frequently) — swaps the cell for a number input, saves via the
// existing PUT /networth/{id} on blur/Enter, discards on Escape.
window.editManualAssetAmount = function (id) {
    const cell = document.getElementById(`nwAmtCell${id}`);
    if (!cell || cell.dataset.editing) return;
    cell.dataset.editing = '1';
    const amount = parseFloat(cell.dataset.amount) || 0;
    const currency = cell.dataset.currency || 'EUR';
    cell.innerHTML = `<div class="input-group input-group-sm" style="max-width:160px; margin-left:auto;">
        <input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="money" class="form-control form-control-sm text-end" id="nwAmtInput${id}" value="${amount}">
        <span class="input-group-text">${escapeForAttr(currency)}</span>
    </div>`;
    const input = document.getElementById(`nwAmtInput${id}`);
    input.focus();
    input.select();

    let done = false;
    const finish = async (commit) => {
        if (done) return;
        done = true;
        const newAmount = parseFloat(input.value);
        if (!commit || isNaN(newAmount) || newAmount === amount) { loadNetworthPage(); return; }
        try {
            await window.apiClient.updateManualAsset(id, { amount: newAmount });
            if (window.showToast) window.showToast('Balance updated.', 'success');
        } catch (err) {
            notify('Error: ' + errText(err));
        }
        loadNetworthPage();
    };
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
    });
};

function _renderDeposits(deposits) {
    const tbody = document.getElementById('nwDepositsBody');
    window._nwDeposits = deposits || [];
    if (!tbody) return;
    if (!deposits.length) {
        tbody.innerHTML = '<tr><td colspan="8" class="text-center text-muted py-3">No fixed deposits yet.</td></tr>';
        return;
    }
    tbody.innerHTML = deposits.map(d => {
        const statusBadge = d.status === 'active'
            ? pfmTag('Active', 'good')
            : pfmTag(sentenceCase(d.status));
        const matureBtn = d.status === 'active'
            ? `<button class="btn btn-sm btn-outline-success me-1" title="Mark deposit as matured" aria-label="Mark deposit ${escapeForAttr(d.name)} as matured" onclick="openMatureDepositModal(${d.id}, ${d.projected_interest}, '${d.maturity_date}')"><i class="bi bi-check-circle"></i></button>`
            : '';
        // Phone (.pfm-cardtable): name, broker, maturity and status left;
        // principal, rate and interest right; actions in their own column.
        return `<tr>
            <td class="ps-3 pfm-m-c1"><strong>${escapeForAttr(d.name)}</strong>${d.notes ? `<br><small class="text-muted">${escapeForAttr(d.notes)}</small>` : ''}</td>
            <td class="pfm-m-c1" data-m-label="Broker">${d.portfolio_id ? escapeForAttr(String(d.portfolio_id)) : '<span class="text-muted">—</span>'}</td>
            <td class="text-end pfm-m-c2">${Fmt.money(d.principal, d.currency, 2)}</td>
            <td class="text-end pfm-m-c2" data-m-label="Rate">${Fmt.num(d.interest_rate, 2, 2)}%</td>
            <td class="pfm-m-c1 pfm-date" data-m-label="Matures">${Fmt.date(d.maturity_date)}</td>
            <td class="text-end pfm-m-c2" data-m-label="Interest">${Fmt.money(d.projected_interest, d.currency, 2)}</td>
            <td class="pfm-m-c1">${statusBadge}</td>
            <td class="pe-3 text-end text-nowrap pfm-m-c3 pfm-m-span2">${matureBtn}<button class="btn btn-sm btn-outline-danger" title="Delete deposit" aria-label="Delete deposit ${escapeForAttr(d.name)}" onclick="confirmDeleteDeposit(${d.id}, this)"><i class="bi bi-trash"></i></button></td>
        </tr>`;
    }).join('');
}

function _wireDepositForm() {
    const form = document.getElementById('nwDepositForm');
    if (form && !form.dataset.wired) {
        form.dataset.wired = '1';
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const status = document.getElementById('depAddStatus');
            const payload = {
                name: document.getElementById('depName').value.trim(),
                principal: parseFloat(document.getElementById('depPrincipal').value) || 0,
                currency: (document.getElementById('depCurrency').value || 'EUR').toUpperCase(),
                interest_rate: parseFloat(document.getElementById('depRate').value) || 0,
                start_date: document.getElementById('depStart').value,
                maturity_date: document.getElementById('depMaturity').value,
            };
            if (!payload.name || !payload.start_date || !payload.maturity_date) return;
            status.className = 'small text-muted'; status.textContent = 'Adding…';
            try {
                await window.apiClient.createDeposit(payload);
                form.reset();
                document.getElementById('depCurrency').value = 'EUR';
                status.textContent = '';
                notify(`Added the deposit "${payload.name}".`, 'success');
                loadNetworthPage();
            } catch (err) { status.className = 'small text-danger'; status.textContent = `Couldn't add the deposit: ${errText(err)}.`; }
        });
    }

    const extractBtn = document.getElementById('depExtractBtn');
    if (extractBtn && !extractBtn.dataset.wired) {
        extractBtn.dataset.wired = '1';
        extractBtn.addEventListener('click', async () => {
            const text = document.getElementById('depLlmText').value.trim();
            const statusEl = document.getElementById('depExtractStatus');
            const preview = document.getElementById('depExtractPreview');
            if (!text) return;
            statusEl.textContent = 'Extracting…';
            preview.innerHTML = '';
            try {
                const result = await window.apiClient.extractDepositsLLM(text);
                statusEl.textContent = '';
                if (!result.deposits.length) {
                    preview.innerHTML = '<p class="small text-muted">No deposits found in the text.</p>';
                    return;
                }
                let existing = [];
                try { existing = await window.apiClient.getDeposits(); } catch (_) { /* non-fatal */ }
                const dupBadge = '<span class="badge pfm-chip pfm-tag pfm-chip-warn ms-1">Duplicate</span>';
                const deps = result.deposits.map(dep => ({
                    ...dep,
                    is_duplicate: existing.some(e =>
                        e.name === dep.name && e.maturity_date === dep.maturity_date)
                }));
                const dupCount = deps.filter(d => d.is_duplicate).length;
                const dupNote = dupCount > 0
                    ? `<div class="alert alert-warning py-2 small mb-2"><i class="bi bi-exclamation-triangle me-1"></i><strong>${dupCount}</strong> ${pluralWord(dupCount, 'deposit')} already ${pluralWord(dupCount, 'exists', 'exist')} (unchecked below). Check to import anyway.</div>`
                    : '';
                preview.innerHTML = dupNote + `
                    <div class="table-responsive"><table class="table table-sm table-bordered mt-2 mb-2">
                        <thead><tr>
                            <th></th><th>Name</th><th>Principal</th><th>Cur</th>
                            <th>Rate (%)</th><th>Start</th><th>Maturity</th>
                        </tr></thead>
                        <tbody>${deps.map((dep, i) => `
                            <tr class="${dep.is_duplicate ? 'table-warning' : ''}">
                                <td><input type="checkbox" class="form-check-input dep-extract-select" data-idx="${i}" ${dep.is_duplicate ? '' : 'checked'}></td>
                                <td><input type="text" class="form-control form-control-sm" id="dep_name_${i}" value="${escapeForAttr(dep.name)}">${dep.is_duplicate ? dupBadge : ''}</td>
                                <td><input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="money" class="form-control form-control-sm" id="dep_principal_${i}" value="${escapeForAttr(dep.principal)}" data-min="0" style="width:9ch"></td>
                                <td><input type="text" class="form-control form-control-sm" id="dep_currency_${i}" value="${escapeForAttr(dep.currency)}" maxlength="3" style="width:5ch"></td>
                                <td><input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="pct" class="form-control form-control-sm" id="dep_rate_${i}" value="${escapeForAttr(dep.interest_rate)}" data-min="0" style="width:7ch"></td>
                                <td><input type="date" class="form-control form-control-sm" id="dep_start_${i}" value="${escapeForAttr(dep.start_date)}"></td>
                                <td><input type="date" class="form-control form-control-sm" id="dep_maturity_${i}" value="${escapeForAttr(dep.maturity_date)}"></td>
                            </tr>`).join('')}
                        </tbody>
                    </table></div>
                    <button class="btn btn-sm btn-primary" id="depSaveExtracted">
                        <i class="bi bi-cloud-upload me-1"></i>Save selected
                    </button>
                    <span class="small text-muted ms-2" id="depSaveStatus"></span>`;
                document.getElementById('depSaveExtracted').addEventListener('click', async () => {
                    const saveStatus = document.getElementById('depSaveStatus');
                    const checkedIdxs = Array.from(document.querySelectorAll('.dep-extract-select:checked'))
                        .map(cb => parseInt(cb.dataset.idx));
                    if (checkedIdxs.length === 0) { saveStatus.textContent = 'Nothing selected.'; return; }
                    saveStatus.textContent = 'Saving…';
                    try {
                        for (const i of checkedIdxs) {
                            await window.apiClient.createDeposit({
                                name: document.getElementById(`dep_name_${i}`).value,
                                principal: parseFloat(document.getElementById(`dep_principal_${i}`).value),
                                currency: document.getElementById(`dep_currency_${i}`).value.toUpperCase(),
                                interest_rate: parseFloat(document.getElementById(`dep_rate_${i}`).value),
                                start_date: document.getElementById(`dep_start_${i}`).value,
                                maturity_date: document.getElementById(`dep_maturity_${i}`).value,
                            });
                        }
                        preview.innerHTML = '';
                        document.getElementById('depLlmText').value = '';
                        statusEl.textContent = `${checkedIdxs.length} ${pluralWord(checkedIdxs.length, 'deposit')} saved.`;
                        loadNetworthPage();
                    } catch (err) { saveStatus.textContent = 'Error: ' + err.message; }
                });
            } catch (err) { statusEl.textContent = 'Error: ' + err.message; }
        });
    }
}

/**
 * One Monthly Cash Flow row. Every figure keeps the body colour; the sign
 * says the direction (+ income, − expense), so an ordinary mortgage payment
 * is not painted as a problem. Phone layout as nwItemRowHtml.
 */
function cfItemRowHtml(it) {
    const income = CF_INCOME_CATS.has(it.category);
    return `
            <tr>
                <td class="ps-3 pfm-m-c1"><strong>${escapeForAttr(it.label)}</strong>${it.notes ? `<br><small class="text-muted">${escapeForAttr(it.notes)}</small>` : ''}</td>
                <td class="pfm-m-c1">${pfmTag(CF_CATEGORY_LABELS[it.category] || sentenceCase(it.category))}</td>
                <td class="text-end pfm-m-c2 pfm-m-meta">${Fmt.money(it.amount, it.currency, 2)}</td>
                <td class="text-end pfm-m-c2 pfm-m-r1">${income ? '+' : '−'}${Fmt.amt(Fmt.money(it.amount_eur, 'EUR', 0))}</td>
                <td class="pe-3 text-end pfm-m-c3 pfm-m-span2"><button class="btn btn-sm btn-outline-danger" title="Delete entry" aria-label="Delete ${escapeForAttr(it.label)}" onclick="confirmDeleteCashflow(${it.id}, this)"><i class="bi bi-trash"></i></button></td>
            </tr>`;
}
window.cfItemRowHtml = cfItemRowHtml;

async function _loadCashflow() {
    const body = document.getElementById('cfItemsBody');
    if (!body) return null;
    body.innerHTML = '<tr><td colspan="5" class="text-center text-muted py-3"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</td></tr>';
    const eur = v => Fmt.amt(Fmt.money(v, 'EUR', 0));
    try {
        const d = await window.apiClient.getCashflow();
        const el = id => document.getElementById(id);
        if (el('cfIncome')) el('cfIncome').innerHTML = eur(d.income_eur);
        if (el('cfMortgage')) el('cfMortgage').innerHTML = eur(d.by_category.mortgage);
        if (el('cfLoan')) el('cfLoan').innerHTML = eur(d.by_category.loan);
        if (el('cfRest')) el('cfRest').innerHTML = eur(d.by_category.rest);
        if (el('cfNet')) el('cfNet').innerHTML = eur(d.net_monthly_eur);
        const card = el('cfNetCard');
        if (card) card.dataset.tone = d.net_monthly_eur >= 0 ? 'pos' : 'neg';
        const cfItems = withoutPendingDeletes('cashflow', d.items || []);
        window._cfItems = cfItems;
        if (!cfItems.length) {
            body.innerHTML = '<tr><td colspan="5" class="text-center text-muted py-3">No entries yet. Add income and expenses below.</td></tr>';
            return d;
        }
        body.innerHTML = cfItems.map(cfItemRowHtml).join('');
        return d;
    } catch (err) {
        body.innerHTML = cardErrorRowHtml('the cash flow', err, () => _loadCashflow(), 5);
        return null;
    }
}

async function _loadActualSpendingComparison() {
    const row = document.getElementById('cfActualRow');
    if (!row) return;
    try {
        const s = await window.apiClient.getSpendingSummary(30);
        if (!s || (s.spent_eur === 0 && s.income_eur === 0 && s.transferred_eur === 0)) return;
        const eur = v => Fmt.amt(Fmt.money(v, 'EUR', 0));
        const el = id => document.getElementById(id);
        if (el('cfActualIncome')) el('cfActualIncome').innerHTML = eur(s.income_eur);
        if (el('cfActualSpent')) el('cfActualSpent').innerHTML = eur(s.spent_eur);
        if (el('cfActualTransferred')) el('cfActualTransferred').innerHTML = eur(s.transferred_eur);
        row.style.display = '';
    } catch (err) {
        // Silent — this is a supplementary comparison widget, not core Net Worth data.
    }
}

function _wireCashflowForm() {
    const form = document.getElementById('cfAddForm');
    if (form && !form.dataset.wired) {
        form.dataset.wired = '1';
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const status = document.getElementById('cfAddStatus');
            const payload = {
                label: document.getElementById('cfLabel').value.trim(),
                category: document.getElementById('cfCategory').value,
                amount: parseFloat(document.getElementById('cfAmount').value) || 0,
                currency: (document.getElementById('cfCurrency').value || 'EUR').toUpperCase(),
                notes: document.getElementById('cfNotes').value.trim() || null,
            };
            if (!payload.label) return;
            status.className = 'small text-muted'; status.textContent = 'Adding…';
            try {
                await window.apiClient.createCashflowEntry(payload);
                form.reset();
                document.getElementById('cfCurrency').value = 'EUR';
                status.textContent = '';
                notify(`Added "${payload.label}" to the monthly cash flow.`, 'success');
                loadNetworthPage();
            } catch (err) { status.className = 'small text-danger'; status.textContent = `Couldn't add the entry: ${errText(err)}.`; }
        });
    }
}

window.confirmDeleteCashflow = function (id, btn) {
    const it = (window._cfItems || []).find(r => String(r.id) === String(id));
    deferredDeleteRow(btn, {
        label: it ? undoLabel(`cash-flow entry "${it.label}"`, [Fmt.money(it.amount, it.currency || 'EUR', 0)]) : 'cash-flow entry',
        kind: 'cashflow',
        key: id,
        commit: () => window.apiClient.deleteCashflowEntry(id),
        onCommitted: () => loadNetworthPage(),
    });
};

window.confirmDeleteDeposit = function (id, btn) {
    const dep = (window._nwDeposits || []).find(r => String(r.id) === String(id));
    deferredDeleteRow(btn, {
        label: dep ? undoLabel(`fixed deposit "${dep.name}"`, [Fmt.money(dep.principal, dep.currency || 'EUR', 0)]) : 'fixed deposit',
        kind: 'deposit',
        key: id,
        commit: () => window.apiClient.deleteDeposit(id),
        onCommitted: () => loadNetworthPage(),
    });
};

window.openMatureDepositModal = function (id, projectedInterest, maturityDate) {
    document.getElementById('matureDepositId').value = id;
    document.getElementById('matureInterestPaid').value = projectedInterest;
    document.getElementById('maturePayoutDate').value = maturityDate;
    document.getElementById('matureDepositError').textContent = '';

    const confirmBtn = document.getElementById('matureDepositConfirm');
    const newBtn = confirmBtn.cloneNode(true);
    confirmBtn.parentNode.replaceChild(newBtn, confirmBtn);
    newBtn.addEventListener('click', async () => {
        const depId = parseInt(document.getElementById('matureDepositId').value);
        const interest = parseFloat(document.getElementById('matureInterestPaid').value);
        const dt = document.getElementById('maturePayoutDate').value;
        const errEl = document.getElementById('matureDepositError');
        if (!dt || isNaN(interest)) { errEl.textContent = 'Please fill in all fields.'; return; }
        newBtn.disabled = true;
        try {
            await window.apiClient.matureDeposit(depId, { interest_paid: interest, date: dt });
            bootstrap.Modal.getInstance(document.getElementById('depositMatureModal')).hide();
            window.showToast(`Interest of ${Fmt.num(interest, 2, 2)} recorded.`, 'success');
            loadNetworthPage();
        } catch (err) { errEl.textContent = err.message; newBtn.disabled = false; }
    });

    new bootstrap.Modal(document.getElementById('depositMatureModal')).show();
};

// Net Worth Setup Wizard — steps through the checklist items produced by
// computeNetWorthChecklist(), reusing the same create-manual-asset /
// create-cashflow-entry endpoints as the inline forms on the page.
const NW_WIZARD_STEP_DEFS = {
    home_value: {
        title: 'Home value',
        fields: [
            { id: 'wzName', label: 'Name', value: 'Home' },
            { id: 'wzAmount', label: 'Estimated value (EUR)', type: 'number' },
        ],
        submit: (v) => window.apiClient.createManualAsset({
            name: v.wzName, category: 'property', amount: parseFloat(v.wzAmount) || 0,
            currency: 'EUR', is_liability: false,
        }),
    },
    bank_accounts: {
        title: 'Bank / cash account',
        fields: [
            { id: 'wzName', label: 'Name', value: 'Current account' },
            { id: 'wzAmount', label: 'Balance (EUR)', type: 'number' },
        ],
        submit: (v) => window.apiClient.createManualAsset({
            name: v.wzName, category: 'current_account', amount: parseFloat(v.wzAmount) || 0,
            currency: 'EUR', is_liability: false,
        }),
    },
    monthly_income: {
        title: 'Monthly income',
        fields: [
            { id: 'wzLabel', label: 'Label', value: 'Salary' },
            { id: 'wzAmount', label: 'Amount / month (EUR)', type: 'number' },
        ],
        submit: (v) => window.apiClient.createCashflowEntry({
            label: v.wzLabel, category: 'salary', amount: parseFloat(v.wzAmount) || 0, currency: 'EUR',
        }),
    },
    mortgage_payment: {
        title: 'Mortgage payment',
        fields: [
            { id: 'wzLabel', label: 'Label', value: 'Mortgage payment' },
            { id: 'wzAmount', label: 'Amount / month (EUR)', type: 'number' },
        ],
        submit: (v) => window.apiClient.createCashflowEntry({
            label: v.wzLabel, category: 'mortgage', amount: parseFloat(v.wzAmount) || 0, currency: 'EUR',
        }),
    },
    loan_payment: {
        title: 'Loan payment',
        fields: [
            { id: 'wzLabel', label: 'Label', value: 'Loan payment' },
            { id: 'wzAmount', label: 'Amount / month (EUR)', type: 'number' },
        ],
        submit: (v) => window.apiClient.createCashflowEntry({
            label: v.wzLabel, category: 'loan', amount: parseFloat(v.wzAmount) || 0, currency: 'EUR',
        }),
    },
    other_expenses: {
        title: 'Other recurring expenses',
        fields: [
            { id: 'wzLabel', label: 'Label', value: 'Utilities, insurance, subscriptions…' },
            { id: 'wzAmount', label: 'Estimated amount / month (EUR)', type: 'number' },
        ],
        submit: (v) => window.apiClient.createCashflowEntry({
            label: v.wzLabel, category: 'rest', amount: parseFloat(v.wzAmount) || 0, currency: 'EUR',
        }),
    },
};

let _nwWizardSteps = [];
let _nwWizardIdx = 0;

window.openNwWizard = async function (startKey) {
    const [d, cf] = await Promise.all([
        window.apiClient.getNetworth().catch(() => ({ items: [], deposits: [] })),
        window.apiClient.getCashflow().catch(() => ({ items: [] })),
    ]);
    const { checklist } = computeNetWorthChecklist(d.items, cf.items || [], d.deposits, d.bank_accounts || []);
    _nwWizardSteps = checklist;
    _nwWizardIdx = startKey ? Math.max(0, checklist.findIndex(c => c.key === startKey)) : 0;
    _nwWizardRenderStep();
    new bootstrap.Modal(document.getElementById('nwWizardModal')).show();
};

function _nwWizardRenderStep() {
    const total = _nwWizardSteps.length;
    const stepLabelEl = document.getElementById('nwWizardStepLabel');
    const bodyEl = document.getElementById('nwWizardStepBody');
    const nextBtn = document.getElementById('nwWizardNextBtn');
    const skipBtn = document.getElementById('nwWizardSkipBtn');
    const statusEl = document.getElementById('nwWizardStatus');
    statusEl.className = 'small mt-2';
    statusEl.textContent = '';

    if (_nwWizardIdx >= total) {
        stepLabelEl.textContent = 'All done';
        bodyEl.innerHTML = '<p class="text-center text-muted py-3 mb-0"><i class="bi bi-check-circle text-success me-2"></i>Setup complete.</p>';
        nextBtn.textContent = 'Close';
        skipBtn.style.display = 'none';
        nextBtn.onclick = () => bootstrap.Modal.getInstance(document.getElementById('nwWizardModal')).hide();
        return;
    }

    const item = _nwWizardSteps[_nwWizardIdx];
    stepLabelEl.textContent = `Step ${_nwWizardIdx + 1} of ${total}`;
    skipBtn.style.display = '';
    skipBtn.onclick = () => { _nwWizardIdx++; _nwWizardRenderStep(); };

    if (item.done) {
        bodyEl.innerHTML = `<p class="mb-0"><i class="bi bi-check-circle text-success me-2"></i><strong>${esc(item.label)}</strong> already set up.</p>`;
        nextBtn.textContent = 'Continue';
        nextBtn.onclick = () => { _nwWizardIdx++; _nwWizardRenderStep(); };
        return;
    }

    const step = NW_WIZARD_STEP_DEFS[item.key];
    nextBtn.textContent = 'Save & continue';
    bodyEl.innerHTML = `
        <h6>${esc(step.title)}</h6>
        <p class="small text-muted">${esc(item.hint)}</p>` +
        step.fields.map(f => `
            <div class="mb-2">
                <label class="form-label small mb-1">${esc(f.label)}</label>
                <input ${f.type === 'number' ? 'type="text" inputmode="decimal" autocomplete="off" data-pfm-num="money"' : `type="${f.type || 'text'}"`} class="form-control form-control-sm" id="${f.id}" value="${esc(f.value != null ? String(f.value) : '')}">
            </div>`).join('');
    nextBtn.onclick = async () => {
        const values = {};
        step.fields.forEach(f => { values[f.id] = document.getElementById(f.id).value; });
        nextBtn.disabled = true;
        try {
            await step.submit(values);
            nextBtn.disabled = false;
            _nwWizardIdx++;
            _nwWizardRenderStep();
            loadNetworthPage();
        } catch (err) {
            statusEl.className = 'small mt-2 text-danger';
            statusEl.textContent = err.message;
            nextBtn.disabled = false;
        }
    };
}

// What a definition-tooltip trigger needs so a keyboard can reach it. Pure:
// takes facts about the element, returns the attributes to set, or null when
// it must not become a Tab stop (decorative: aria-hidden, inside a control or
// another trigger, a repeat of a definition just before it, or no text yet).
//   info: { focusable, inInteractive, nestedTrigger, ariaHidden, duplicate,
//           hasText, title, ariaLabel, role, trigger }
//   → { tabindex: '0' | null, trigger, ariaLabel: string | null, role }
function tooltipFocusPlan(info) {
    if (!info || info.ariaHidden || info.inInteractive || info.nestedTrigger || info.duplicate) return null;
    const title = (info.title || '').trim();
    if (!title) return null;
    // Focus has to open it too; a 'click' or 'manual' trigger is left alone.
    let trigger = info.trigger || '';
    if (!trigger) trigger = 'hover focus';
    else if (/\bhover\b/.test(trigger) && !/\bfocus\b/.test(trigger)) trigger += ' focus';
    // An icon has no text to name it: its definition becomes its name. A
    // label with text keeps its text as the name; Bootstrap links the open
    // tooltip with aria-describedby while it is focused.
    const iconOnly = !info.hasText && !(info.ariaLabel || '').trim();
    return {
        tabindex: info.focusable ? null : '0',
        trigger,
        ariaLabel: iconOnly ? title : null,
        role: iconOnly && !info.role ? 'img' : null,
    };
}
window.tooltipFocusPlan = tooltipFocusPlan;

const TOOLTIP_NATIVE_FOCUS = 'a[href], button, input, select, textarea, summary, [tabindex]';
const TOOLTIP_INTERACTIVE = 'a[href], button, summary, select, textarea, [role="button"], [role="tab"], .nav-link';

// Apply tooltipFocusPlan to one [data-bs-toggle="tooltip"] element. Runs
// before Bootstrap reads the title (which it moves to data-bs-original-title).
function prepareTooltipTrigger(el) {
    if (!el || !el.getAttribute) return null;
    const title = el.getAttribute('title') || el.getAttribute('data-bs-original-title') || '';
    const parent = el.parentElement;
    const before = (o) => o !== el && typeof o.compareDocumentPosition === 'function'
        && (o.compareDocumentPosition(el) & 4) !== 0;
    const duplicate = !!(parent && parent.querySelectorAll && title
        && [...parent.querySelectorAll('[data-bs-toggle="tooltip"]')].some(o => before(o)
            && (o.getAttribute('title') || o.getAttribute('data-bs-original-title')) === title));
    const info = {
        focusable: el.matches(TOOLTIP_NATIVE_FOCUS),
        inInteractive: !!(parent && parent.closest && parent.closest(TOOLTIP_INTERACTIVE)),
        nestedTrigger: !!(parent && parent.closest && parent.closest('[data-bs-toggle="tooltip"]')),
        ariaHidden: el.getAttribute('aria-hidden') === 'true',
        duplicate,
        hasText: !!(el.textContent || '').trim(),
        title,
        // A label this helper wrote earlier is refreshed, not kept.
        ariaLabel: el.getAttribute('data-pfm-tip-label') ? '' : el.getAttribute('aria-label'),
        role: el.getAttribute('role'),
        trigger: el.getAttribute('data-bs-trigger'),
    };
    const plan = tooltipFocusPlan(info);
    if (!plan) return null;
    if (plan.tabindex !== null) el.setAttribute('tabindex', plan.tabindex);
    el.setAttribute('data-bs-trigger', plan.trigger);
    if (plan.ariaLabel !== null) {
        el.setAttribute('aria-label', plan.ariaLabel);
        el.setAttribute('data-pfm-tip-label', '1');
    }
    if (plan.role) el.setAttribute('role', plan.role);
    return plan;
}
window.prepareTooltipTrigger = prepareTooltipTrigger;

// (Re)initialise Bootstrap tooltips on all [data-bs-toggle="tooltip"] elements.
// Disposes any existing instance first so re-rendered tiles don't leak
// handlers, then makes each definition reachable by keyboard
// (prepareTooltipTrigger) before Bootstrap takes the title over.
function initTooltips() {
    if (!window.bootstrap || !bootstrap.Tooltip) return;
    document.querySelectorAll('[data-bs-toggle="tooltip"]').forEach(el => {
        const existing = bootstrap.Tooltip.getInstance(el);
        if (existing) existing.dispose();
        prepareTooltipTrigger(el);
        new bootstrap.Tooltip(el);
    });
}
window.initTooltips = initTooltips;

// Pure: the portfolios left out of the return figures ("Leave out of
// performance" on the portfolio form), escaped and joined, or ''.
function perfExcludedNames(d) {
    const list = d && Array.isArray(d.excluded_portfolios) ? d.excluded_portfolios : [];
    return list.map(p => (p && p.name ? esc(p.name) : '')).filter(Boolean).join(', ');
}
window.perfExcludedNames = perfExcludedNames;

// Pure: the quiet "Excludes X" line under a return figure (Performance card,
// Dashboard Return and Risk tiles); '' when nothing is left out. withLink
// adds a link to Analytics → Performance, where the left-out part's own
// result is shown.
function perfExcludedLineHtml(d, opts) {
    const names = perfExcludedNames(d);
    if (!names) return '';
    const link = opts && opts.withLink
        ? ' · <a href="#" class="text-decoration-none" onclick="openAnalyticsTab(\'performance\'); return false;">its own result</a>'
        : '';
    return `<span data-testid="perfExcluded">Excludes ${names} (left out of returns)${link}</span>`;
}
window.perfExcludedLineHtml = perfExcludedLineHtml;

// Pure: the left-out part's own lifetime result in one small line, from
// excluded_summary: "<names> (left out): +€X since <date>, money-weighted
// Y% a year". Adds a sentence while its daily history is still missing.
function perfExcludedResultHtml(d) {
    const s = d && d.excluded_summary;
    const names = perfExcludedNames(d);
    if (!s || !names) return '';
    const gain = s.total_gain_eur;
    const gainTxt = gain == null || isNaN(parseFloat(gain))
        ? '—'
        : `<span class="fw-semibold ${_perfCls(gain)}">${Math.round(gain) > 0 ? '+' : ''}${anFmtEur(gain)}</span>`;
    const since = s.inception_date ? ` since ${esc(Fmt.date(s.inception_date))}` : '';
    const irr = _perfPct(s.money_weighted_irr_pct, 1);
    const irrTxt = irr ? `money-weighted <span class="fw-semibold">${irr}</span> a year` : 'money-weighted —';
    const missing = s.history_missing_days > 0
        ? ` Its daily history is not complete yet (${pluralize(s.history_missing_days, 'day')}), so the time-weighted figures above leave those days out until the nightly update fills them.`
        : '';
    return `<div class="small text-muted mt-1" data-testid="perfExcludedResult">${names} (left out): ${gainTxt}${since}, ${irrTxt}.${missing}</div>`;
}
window.perfExcludedResultHtml = perfExcludedResultHtml;

// Pure: what the Dashboard Return tile shows for a /analytics/performance
// payload. The same headline as Analytics → Performance (returnHeadline):
// the time-weighted return over the window (since inception for All, per
// year once it spans a year), then the gap to the benchmark, then the
// money-weighted IRR as a labelled secondary figure. Returns
// { text, unit, tone, title, diff, irr, excluded } (diff, irr and excluded
// are HTML or '').
function dashReturnView(d, period) {
    const head = d ? returnHeadline(d, period || 'all') : null;
    const win = !head || head.key === 'inception' ? 'since your first trade' : head.label.replace('This year (YTD)', 'this year');
    const out = { text: '—', unit: '', tone: '', title: '', diff: '', irr: '', excluded: perfExcludedLineHtml(d, { withLink: true }) };
    if (!head || head.value == null) {
        out.title = head && head.reason === 'younger'
            ? 'Your portfolio is younger than this window'
            : 'Not enough daily history for this window yet';
    } else {
        out.text = Fmt.pct(head.value, head.annual ? 1 : 2, { plus: true });
        out.unit = head.annual ? 'a year' : '';
        out.tone = head.value > 0 ? 'pos' : head.value < 0 ? 'neg' : '';
        out.title = `Time-weighted return ${win}${head.annual ? ', per year' : ''} (GIPS): how the holdings did, whatever you added or took out.`;
        if (head.diff != null) {
            const cls = head.diff > 0 ? 'text-success' : head.diff < 0 ? 'text-danger' : '';
            out.diff = `<span class="fw-semibold ${cls}">${Fmt.pct(head.diff, 1, { plus: true, suffix: ' pts' })}</span>${head.annual ? ' a year' : ''} vs benchmark`;
        }
    }
    const irr = d ? _perfPct(d.money_weighted_irr_pct, 1) : null;
    if (irr) out.irr = `Money-weighted <span class="fw-semibold">${irr}</span> a year`;
    return out;
}
window.dashReturnView = dashReturnView;

// Fetch performance for a period and update just the dashboard Return KPI
async function loadDashboardReturn(period) {
    const el = document.getElementById('dashReturnPct');
    if (!el) return;
    // No colour until there is a figure: a dash or the loading ellipsis
    // stays neutral (DESIGN.md, Missing figure).
    const card = document.getElementById('dashPnlCard');
    if (card) delete card.dataset.tone;
    el.textContent = '…';
    const subEl = document.getElementById('dashCagrLine');
    const irrEl = document.getElementById('dashIrrLine');
    const exclEl = document.getElementById('dashReturnExcluded');
    try {
        const d = await window.apiClient.getPerformance(PREFS.benchmark, period || 'all');
        const v = dashReturnView(d, period || 'all');
        el.innerHTML = esc(v.text) + (v.unit ? `<span class="small text-muted fw-normal ms-1">${esc(v.unit)}</span>` : '');
        el.title = v.title;
        if (card && v.tone) card.dataset.tone = v.tone;
        if (subEl) {
            subEl.innerHTML = v.diff;
            subEl.title = METRIC_HELP.vsBenchmark || '';
        }
        if (irrEl) {
            irrEl.innerHTML = v.irr;
            irrEl.title = METRIC_HELP.irr || '';
        }
        if (exclEl) exclEl.innerHTML = v.excluded;
    } catch (err) {
        // A failed figure is a dash and the card error, never a stale value.
        el.textContent = '—';
        el.title = '';
        if (irrEl) irrEl.innerHTML = '';
        if (exclEl) exclEl.innerHTML = '';
        if (subEl) {
            subEl.title = '';
            subEl.innerHTML = cardErrorHtml('the return', err, () => loadDashboardReturn(period), { tag: 'span' });
        }
    }
}

// ---------------------------------------------------------------------------
// Analytics page
// ---------------------------------------------------------------------------

// Compact euro formatter, no decimals (matches dashboard / forecast style)
function anFmtEur(val) {
    return Fmt.amt(Fmt.money(val, 'EUR', 0));
}

// Euro formatter with 2 decimals, used for dividend / tax detail figures
function anFmtEur2(val) {
    return Fmt.amt(Fmt.money(val, 'EUR', 2));
}

// A gain or loss with its sign: "+€1,234.56" / "−€1,234.56" (DESIGN.md:
// gains carry a "+" on every page; Fmt.money writes the true minus).
function anFmtEur2Signed(val) {
    const n = parseFloat(val || 0);
    return (Math.round(n * 100) > 0 ? '+' : '') + anFmtEur2(n);
}
window.anFmtEur2Signed = anFmtEur2Signed;

function anFmtPct(val) {
    return Fmt.pct(parseFloat(val || 0), 2, { plus: true });
}

// a) Performance section
// Map a period code to a human-readable label for the period-return tile
// Signed percentage, or null when the API had no figure.
function _perfPct(v, digits, suffix) {
    if (v == null || isNaN(parseFloat(v))) return null;
    return Fmt.pct(v, digits, { plus: true }) + (suffix || '');
}

function _perfCls(v) {
    const n = parseFloat(v);
    if (!(n > 0 || n < 0)) return '';
    return n > 0 ? 'text-success' : 'text-danger';
}

// One sentence on why the money-weighted and time-weighted figures differ,
// computed from this portfolio's own IRR and annualised TWR. Returns '' when
// either is missing, so nothing is claimed without the numbers behind it.
function performanceTimingNote(d) {
    if (d.money_weighted_irr_pct == null || d.annualised_twr_pct == null) return '';
    const irr = parseFloat(d.money_weighted_irr_pct);
    const twr = parseFloat(d.annualised_twr_pct);
    if (isNaN(irr) || isNaN(twr)) return '';
    const gap = irr - twr;
    if (Math.abs(gap) < 0.5) {
        return 'Over your history the two methods land within half a point per year of each other, so the timing of your deposits has made little difference.';
    }
    const dir = gap > 0 ? 'higher' : 'lower';
    let text = `Over your history your money-weighted return is ${Math.abs(gap).toFixed(1)} points per year ${dir} than the time-weighted one`;
    // Timing alone rarely explains more than a few points a year. A bigger
    // gap usually comes from a small early base: the first months, with little
    // money in, moved very differently and the time-weighted figure counts
    // them as fully as the rest. Less often the daily history misses a flow.
    // So past 5 points the note names that instead of crediting timing.
    const early = d.early_period;
    if (Math.abs(gap) > 5 && early && early.twr_pct != null && early.start && early.end) {
        // Name the stretch and the holding instead of the generic cause.
        const held = early.top_holding
            ? `, largest holding ${early.top_holding}${early.top_share_pct != null ? ` (${Math.round(early.top_share_pct)}% of the money invested then)` : ''}`
            : '';
        text += `. From ${Fmt.date(early.start)} to ${Fmt.date(early.end)} the portfolio was small${held}, and it returned ${Fmt.pct(early.twr_pct, 1, { plus: true })} in that stretch. The time-weighted figure counts those months as fully as the later ones, when most of your money was in.`;
    } else if (Math.abs(gap) > 5) {
        text += '. A gap this large usually means the early months, when little money was invested, moved very differently from later ones: the time-weighted figure counts those months as fully as the rest. It can also mean the daily history misses a deposit or transfer.';
    } else {
        const why = gap > 0
            ? 'more of your money was invested during the periods that went up'
            : 'more of your money arrived just before periods that went down';
        text += `: ${why}.`;
    }
    if ((irr >= 0) !== (twr >= 0)) {
        text += ' That is why one is positive and the other negative.';
    }
    return text;
}
window.performanceTimingNote = performanceTimingNote;

// "Since funded" extra line inside "More ways to measure this" (never a
// headline: PRODUCT.md, standards first). The backend's funded_since is the
// first day the portfolio's value reached 10% of today's; the time-weighted
// figures from there leave out a small early base. Shown only when that day is
// more than PERF_FUNDED_MIN_GAP_DAYS after inception (closer, it says the same
// as since-inception) and only for the All period. Returns '' otherwise.
const PERF_FUNDED_MIN_GAP_DAYS = 60;
function performanceFundedLine(d, period) {
    if (!d || period !== 'all' || !d.funded_since || !d.inception_date) return '';
    const you = _perfPct(d.funded_twr_pct, 2);
    if (!you) return '';
    const gap = (Date.parse(d.funded_since) - Date.parse(d.inception_date)) / 86400000;
    if (!(gap > PERF_FUNDED_MIN_GAP_DAYS)) return '';
    const perYear = _perfPct(d.funded_twr_annualised_pct, 1, ' a year');
    const bench = _perfPct(d.funded_benchmark_return_pct, 2) || '—';
    return `<div class="small text-muted mt-2" data-testid="perfFundedLine">Extra view, not a standard window: since ${esc(Fmt.date(d.funded_since))} (when most of the money arrived), you <span class="fw-semibold ${_perfCls(d.funded_twr_pct)}">${you}</span>${perYear ? ` (${perYear})` : ''}, benchmark <span class="fw-semibold">${bench}</span>.</div>`;
}
window.performanceFundedLine = performanceFundedLine;

// The standard comparison windows (PRODUCT.md: standards before custom
// rules): since inception per GIPS, calendar year to date, trailing 1 and 3
// years. Rows come from the API's standard_windows; a selected period outside
// that set (1M, 5Y) is appended from the period fields, cumulative only.
// Without standard_windows (an older server) the All period's fields stand in
// for the since-inception row, so the card never goes blank.
const PERF_WINDOW_LABELS = { inception: 'Since inception', ytd: 'This year (YTD)', '1y': '1 year', '3y': '3 years', '5y': '5 years', '1m': '1 month' };
function _perfDiffRow(you, bench) {
    const y = parseFloat(you);
    const b = parseFloat(bench);
    if (you == null || bench == null || isNaN(y) || isNaN(b)) return { difference_pts: null, difference_basis: null };
    return { difference_pts: Math.round((y - b) * 100) / 100, difference_basis: 'cumulative' };
}
function performanceWindows(d, period) {
    if (!d) return [];
    let rows = Array.isArray(d.standard_windows) ? d.standard_windows.map(r => ({ ...r })) : [];
    if (!rows.length && period === 'all') {
        rows = [{
            key: 'inception', start: d.inception_date || null,
            twr_pct: d.period_return_pct, twr_annualised_pct: d.annualised_twr_pct,
            benchmark_return_pct: d.benchmark_return_pct, benchmark_annualised_pct: null,
            ..._perfDiffRow(d.period_return_pct, d.benchmark_return_pct),
            reason: d.period_return_pct == null ? 'no_history' : null,
        }];
    }
    if (period && period !== 'all' && !rows.some(r => r.key === period)) {
        rows.push({
            key: period, start: null, extra: true,
            twr_pct: d.period_return_pct, twr_annualised_pct: null,
            benchmark_return_pct: d.benchmark_return_pct, benchmark_annualised_pct: null,
            ..._perfDiffRow(d.period_return_pct, d.benchmark_return_pct),
            reason: d.period_return_pct == null ? 'no_history' : null,
        });
    }
    return rows;
}
window.performanceWindows = performanceWindows;

// Why a window has no figure, in one short phrase.
function _perfWindowReason(row) {
    return row.reason === 'younger' ? 'Your portfolio is younger than this window' : 'Daily history doesn\'t cover this window';
}

// One row of the standard-windows table: you, the benchmark, the difference,
// each annualised ("a year") for windows over a year. The selected period's
// row is marked (aria-current) so the period buttons still point somewhere.
function performanceWindowRowHtml(row, period, withMwr) {
    const label = esc(PERF_WINDOW_LABELS[row.key] || row.key);
    const current = row.key === period || (row.key === 'inception' && period === 'all');
    const attrs = current ? ' class="table-active" aria-current="true"' : '';
    const head = `<th scope="row" class="fw-normal">${label}</th>`;
    if (_perfPct(row.twr_pct, 2) == null) {
        return `<tr${attrs} data-window="${esc(row.key)}">${head}<td colspan="${withMwr ? 4 : 3}" class="text-muted">${_perfWindowReason(row)}</td></tr>`;
    }
    const annual = row.difference_basis === 'annualised';
    const you = annual ? _perfPct(row.twr_annualised_pct, 1) : _perfPct(row.twr_pct, 2);
    const bench = annual ? _perfPct(row.benchmark_annualised_pct, 1) : _perfPct(row.benchmark_return_pct, 2);
    const unit = annual ? '<span class="text-muted"> a year</span>' : '';
    const diff = row.difference_pts == null ? '—'
        : `${Fmt.pct(row.difference_pts, annual ? 1 : 2, { plus: true, suffix: ' pts' })}${unit}`;
    return `<tr${attrs} data-window="${esc(row.key)}">${head}`
        + `<td class="text-end font-tabular ${_perfCls(annual ? row.twr_annualised_pct : row.twr_pct)}">${you}${unit}</td>`
        + `<td class="text-end font-tabular">${bench || '—'}${bench ? unit : ''}</td>`
        + `<td class="text-end font-tabular fw-semibold ${_perfCls(row.difference_pts)}">${diff}</td>`
        + (withMwr ? _perfMwrCellHtml(row, annual) : '') + '</tr>';
}
// The money-weighted figure of a window, in the row's unit (a year for
// windows over a year), or a dash when it could not be solved.
function _perfMwrCellHtml(row, annual) {
    const v = annual ? row.mwr_annualised_pct : row.mwr_pct;
    const txt = _perfPct(v, annual ? 1 : 2);
    const unit = annual && txt ? '<span class="text-muted"> a year</span>' : '';
    return `<td class="text-end font-tabular text-muted" data-testid="perfMwr">${txt || '—'}${unit}</td>`;
}
window.performanceWindowRowHtml = performanceWindowRowHtml;

// Which figure leads "Your money": the money-weighted IRR per year when the
// history is at least PERF_IRR_LEAD_MIN_DAYS long, else the total return.
// IRR answers "how did my money do" with timing counted and in the same
// per-year unit as the market comparison; total return divides the gain by
// every purchase (recycled money counts twice) and is not annualised.
// Annualising a few months turns noise into a headline (the backend keeps the
// same rule for the time-weighted figure), so a young history leads with the
// total return and the IRR moves under "More ways to measure this".
const PERF_IRR_LEAD_MIN_DAYS = 365;
function performanceLead(d, today) {
    if (!d || _perfPct(d.money_weighted_irr_pct, 1) == null || !d.inception_date) return 'total';
    const now = today ? Date.parse(today) : Date.now();
    const days = (now - Date.parse(d.inception_date)) / 86400000;
    return days >= PERF_IRR_LEAD_MIN_DAYS ? 'irr' : 'total';
}
window.performanceLead = performanceLead;

// The headline return (PRODUCT.md, standards first): the time-weighted
// return per GIPS against the benchmark, over the selected window (since
// inception for All). One function for the Analytics Performance card and the
// Dashboard Return tile, so both lead with the same figure from the same row
// of standard_windows. Returns null when there is no row at all, else
// { key, label, twr, twrAnnual, bench, benchAnnual, diff, annual, reason }:
// annual is true when the window is over a year and both sides are per year
// (then value/bench/diff are per year). twr null = no figure (reason says why).
function returnHeadline(d, period) {
    const rows = performanceWindows(d, period);
    if (!rows.length) return null;
    const want = !period || period === 'all' ? 'inception' : period;
    const row = rows.find(r => r.key === want) || rows.find(r => r.key === 'inception') || rows[0];
    const num = v => (v == null || isNaN(parseFloat(v)) ? null : parseFloat(v));
    const annual = row.difference_basis === 'annualised'
        && num(row.twr_annualised_pct) != null && num(row.benchmark_annualised_pct) != null;
    return {
        key: row.key,
        label: PERF_WINDOW_LABELS[row.key] || row.key,
        start: row.start || (row.key === 'inception' ? d.inception_date || null : null),
        twr: num(row.twr_pct),
        twrAnnual: num(row.twr_annualised_pct),
        bench: num(row.benchmark_return_pct),
        benchAnnual: num(row.benchmark_annualised_pct),
        diff: num(row.difference_pts),
        annual,
        value: annual ? num(row.twr_annualised_pct) : num(row.twr_pct),
        reason: row.reason || null,
    };
}
window.returnHeadline = returnHeadline;

// The timing sentence is shown in the open (not only in the disclosure)
// when the two methods differ by at least this many points a year.
const PERF_TIMING_SHOW_PTS = 2;
function performanceTimingShown(d) {
    if (!d || d.money_weighted_irr_pct == null || d.annualised_twr_pct == null) return false;
    const gap = Math.abs(parseFloat(d.money_weighted_irr_pct) - parseFloat(d.annualised_twr_pct));
    return gap >= PERF_TIMING_SHOW_PTS;
}
window.performanceTimingShown = performanceTimingShown;

// Analytics Performance card, two answers in standard order (PRODUCT.md):
// first the headline, time-weighted against the market (GIPS), over the
// selected window (returnHeadline), with the other standard windows in one
// small table; then, secondary, "Your money": money-weighted (IRR, counts
// when you added money) and the total return (performanceLead picks which
// leads that block). Where the two methods diverge strongly one sentence
// says why (performanceTimingNote). Every other framing (the since-funded
// extra line, the method explainer) sits in one <details>, closed.
function performanceCardHtml(d, period, benchmark, today) {
    const lead = performanceLead(d, today);
    const totalTxt = _perfPct(d.total_return_pct, 2) || '—';
    const irrTxt = _perfPct(d.money_weighted_irr_pct, 1);
    const windows = performanceWindows(d, period);
    const head = returnHeadline(d, period);
    const others = windows.filter(r => !head || r.key !== head.key);
    const benchName = esc(d.benchmark_label || d.benchmark || benchmark);
    const since = d.inception_date ? `since ${esc(Fmt.date(d.inception_date))}` : 'since your first trade';
    const winTxt = !head || head.key === 'inception' ? since : esc(head.label.replace(/^This year \(YTD\)$/, 'this year (YTD)'));
    const tip = (key, text) => `<span data-bs-toggle="tooltip" title="${esc(METRIC_HELP[key] || '')}">${text}</span>`;

    // Headline: the time-weighted return over the window, then the gap.
    let leadHtml;
    if (head && head.value != null) {
        leadHtml = `<div class="display-6 fw-bold font-tabular ${_perfCls(head.value)}" data-testid="perfLead">${_perfPct(head.value, head.annual ? 1 : 2)}${head.annual ? '<span class="fs-6 fw-normal text-muted ms-2">a year</span>' : ''}</div>`;
    } else {
        const why = head && head.reason === 'younger'
            ? 'Your portfolio is younger than this window.'
            : 'Daily history doesn\'t reach your first trade yet. Rebuild history on the Net Worth page.';
        leadHtml = `<div class="display-6 fw-bold text-muted" data-testid="perfLead">—</div><div class="small text-muted">${why}</div>`;
    }
    let diffHtml = '';
    if (head && head.value != null) {
        if (head.diff != null) {
            const word = head.diff >= 0 ? 'ahead of the benchmark' : 'behind the benchmark';
            diffHtml = `<div class="fs-5 fw-semibold font-tabular ${_perfCls(head.diff)}" data-testid="perfDiff">${Fmt.pct(head.diff, head.annual ? 1 : 2, { plus: true, suffix: ' pts' })} <span class="fs-6 fw-normal text-muted">${head.annual ? 'a year ' : ''}${word}</span></div>`;
        } else {
            diffHtml = '<div class="small text-muted" data-testid="perfDiff">Benchmark data is unavailable right now.</div>';
        }
    }
    const youCum = head ? _perfPct(head.twr, 2) : null;
    const benchCum = head ? _perfPct(head.bench, 2) : null;
    const youYear = head && head.annual ? _perfPct(head.twrAnnual, 1, ' a year') : null;
    const benchYear = head && head.annual ? _perfPct(head.benchAnnual, 1, ' a year') : null;
    const vsLine = youCum
        ? `<div class="small text-muted mt-1" data-testid="perfVsLine">${tip('periodReturn', 'You')} <span class="fw-semibold ${_perfCls(head.twr)}">${youCum}</span>${youYear ? ` (${youYear})` : ''} · ${tip('benchmark', benchName)} <span class="fw-semibold">${benchCum || '—'}</span>${benchCum && benchYear ? ` (${benchYear})` : ''}, in EUR</div>`
        : '';
    // The money-weighted column shows only when the server sends it.
    const withMwr = others.some(r => r.mwr_pct != null);
    const table = others.length ? `
            <table class="table table-sm pfm-perf-windows mt-2 mb-0" data-testid="perfWindows">
                <caption class="visually-hidden">Time-weighted return against ${benchName} over the standard windows</caption>
                <thead><tr><th scope="col" class="fw-normal text-muted">Window</th><th scope="col" class="text-end fw-normal text-muted">You</th><th scope="col" class="text-end fw-normal text-muted">Benchmark</th><th scope="col" class="text-end fw-normal text-muted">Difference</th>${withMwr ? `<th scope="col" class="text-end fw-normal text-muted" data-bs-toggle="tooltip" title="${esc(METRIC_HELP.mwrWindow || '')}">On your money</th>` : ''}</tr></thead>
                <tbody>${others.map(r => performanceWindowRowHtml(r, period, withMwr)).join('')}</tbody>
            </table>` : '';

    // Secondary: money-weighted (IRR a year), or the total return for a
    // young history.
    const moneyHtml = lead === 'irr'
        ? `<div class="fs-4 fw-bold font-tabular ${_perfCls(d.money_weighted_irr_pct)}" data-testid="perfIrr" data-bs-toggle="tooltip" title="${esc(METRIC_HELP.irr || '')}">${irrTxt}<span class="fs-6 fw-normal text-muted ms-2">a year</span></div>
            <div class="small text-muted">${tip('totalReturn', 'Total return')} <span class="fw-semibold ${_perfCls(d.total_return_pct)}">${totalTxt}</span>: gain ${anFmtEur(d.total_gain_eur)} on everything you bought, incl. ${anFmtEur(d.income_eur)} dividends &amp; interest.</div>`
        : `<div class="small text-muted" data-bs-toggle="tooltip" title="${esc(METRIC_HELP.totalReturn || '')}">Total return</div>
            <div class="fs-4 fw-bold font-tabular ${_perfCls(d.total_return_pct)}" data-testid="perfIrr">${totalTxt}</div>
            <div class="small text-muted">Gain ${anFmtEur(d.total_gain_eur)} on everything you bought, incl. ${anFmtEur(d.income_eur)} dividends &amp; interest.</div>`;
    // Portfolios left out of the return figures: one quiet line.
    const exclLine = perfExcludedLineHtml(d);
    const excludedLine = exclLine ? `<div class="small text-muted mt-1">${exclLine}</div>` : '';
    const note = performanceTimingNote(d);
    const noteOpen = note && performanceTimingShown(d)
        ? `<p class="small mt-2 mb-0" data-testid="perfTimingNote">${esc(note)}</p>` : '';

    // Everything else, in one closed disclosure.
    const more = [];
    if (lead === 'total' && irrTxt) {
        more.push(`<p class="mb-1" data-testid="perfIrrLine">Money-weighted (IRR): <strong>${irrTxt} a year</strong>. With less than a year of history it is annualised from a few months, so it swings a lot.</p>`);
    } else if (!irrTxt && d.money_weighted_irr_reason) {
        // The server could not solve the IRR (a date or amount out of range):
        // a dash and why, never a number.
        more.push(`<p class="mb-1" data-testid="perfIrrLine">Money-weighted (IRR): <strong class="text-muted">—</strong>. Not available: ${esc(String(d.money_weighted_irr_reason).replace(/[.\s]+$/, ''))}.</p>`);
    }
    const fundedLine = performanceFundedLine(d, 'all');
    if (fundedLine) more.push(fundedLine);
    more.push(`<p class="mt-2 mb-1">The headline is <strong>time-weighted</strong>: it measures the holdings as if one euro had been invested from the start, which is how funds and indices report (GIPS), so it can be compared with the benchmark. "Your money" is <strong>money-weighted</strong>: it counts when you added money, gains on positions you already sold, and dividends. Windows longer than a year are shown per year; shorter ones are not annualised. Total return is the lifetime gain divided by everything you bought, not per year.</p>`);
    if (note && !noteOpen) more.push(`<p class="mb-0">${esc(note)}</p>`);

    return `
        <div class="perf-split">
        <section aria-labelledby="perfMarketHead">
            <h2 class="h6 text-muted mb-2" id="perfMarketHead">Time-weighted return, ${winTxt}, against the market</h2>
            ${leadHtml}
            ${diffHtml}
            ${vsLine}
            ${excludedLine}
            ${table}
        </section>
        <hr class="my-3 perf-split-rule">
        <section aria-labelledby="perfMoneyHead">
            <h2 class="h6 text-muted mb-2" id="perfMoneyHead">Your money, ${since}: money-weighted, counts when you added money</h2>
            ${moneyHtml}
            <div class="small text-muted">${tip('invested', 'Invested')} ${anFmtEur(d.invested_eur)} · ${tip('positionsValue', 'positions value now')} ${anFmtEur(d.current_value_eur)}</div>
            ${perfExcludedResultHtml(d)}
            ${noteOpen}
            ${d.fx_stale ? `<div class="mt-1">${fxStaleNoteHtml(d)}</div>` : ''}
        </section>
        </div>
        <details class="mt-3 small" data-testid="perfMore">
            <summary class="text-primary">More ways to measure this</summary>
            ${more.join('\n            ')}
        </details>`;
}
window.performanceCardHtml = performanceCardHtml;

async function loadAnalyticsPerformance() {
    const body = document.getElementById('anPerformanceBody');
    const select = document.getElementById('anBenchmark');
    if (!body) return;
    const benchmark = select ? select.value : PREFS.benchmark;
    const periodEl = document.querySelector('input[name="anPeriod"]:checked');
    const period = periodEl ? periodEl.value : 'all';
    body.innerHTML = `
        <div class="text-center text-muted py-4">
            <div class="spinner-border spinner-border-sm me-2" role="status"></div>
            Loading performance (fetching benchmark, may take a few seconds)…
        </div>`;
    try {
        const d = await window.apiClient.getPerformance(benchmark, period);
        body.innerHTML = performanceCardHtml(d, period, benchmark);
    } catch (err) {
        body.innerHTML = cardErrorHtml('performance', err, () => loadAnalyticsPerformance());
    }
    initTooltips();
    loadAttributionCard();
}

// ── What drove the return (attribution card) ────────────────────────────────
function _attrSignCls(v) {
    const n = parseFloat(v);
    if (!(n > 0 || n < 0)) return 'text-muted';
    return n > 0 ? 'text-success' : 'text-danger';
}

// Whole euros, in the header and the rows alike (DESIGN.md, "Cents only in
// rows of money that moved": a summary of gains is not a transaction row).
function _attrGain(v) {
    const n = parseFloat(v || 0);
    return (Math.round(n) > 0 ? '+' : '') + Fmt.money(n, 'EUR', 0);
}

// Which rows carry a marker. Decided once for the whole card from the
// position rows (by_asset): 'none' when every position is priced, 'cost' when
// cost-valued rows are at most half (mark those, the usual asterisk), and
// 'priced' when most rows are cost-valued: then an asterisk on nearly every
// row says nothing, so one banner line covers them and only the priced rows
// are marked (the smaller set).
function attributionMarkMode(rows) {
    const list = (rows || []).filter(r => r && typeof r === 'object');
    const cost = list.filter(r => r.priced === false).length;
    if (!cost) return 'none';
    return cost * 2 > list.length ? 'priced' : 'cost';
}
window.attributionMarkMode = attributionMarkMode;

// Compact list rows. labelKey picks the primary label ('symbol', 'asset_type'
// or 'portfolio'); position rows show the name first and the symbol muted.
// mode (attributionMarkMode, default 'cost') picks which rows get a marker.
function attributionRowsHtml(rows, labelKey, mode) {
    const key = labelKey || 'symbol';
    const markMode = mode || 'cost';
    if (!rows || !rows.length) return '<div class="text-muted small">None</div>';
    return rows.map(r => {
        const cls = _attrSignCls(r.gain_eur);
        const share = r.contribution_pct != null && !isNaN(parseFloat(r.contribution_pct))
            ? `<div class="small text-muted">${Fmt.pct(r.contribution_pct, 2)} of start</div>` : '';
        let marker = '';
        if (markMode === 'cost' && r.priced === false) {
            marker = ' <i class="bi bi-asterisk text-warning" role="img" aria-label="Valued at cost" title="Valued at cost at a boundary: no stored price"></i>';
        } else if (markMode === 'priced' && r.priced === true) {
            marker = ' <span class="text-muted pfm-attr-priced" title="Valued at market prices at both ends of the window">priced</span>';
        }
        // Asset types arrive as codes ('mutual_fund'); show the chart's label.
        const label = r[key] == null ? '—' : (key === 'asset_type' ? vizTypeLabel(r[key]) : r[key]);
        // Positions: the name first, the ticker or ISIN muted after it.
        const ident = key === 'symbol'
            ? assetIdentityHtml(r.name, r.symbol, { trunc: true })
            : `<span class="fw-semibold">${esc(label)}</span>`;
        return `<div class="d-flex justify-content-between align-items-start gap-2 py-1 border-bottom">
            <div class="text-truncate" style="min-width:0;">${ident}${marker}</div>
            <div class="text-end text-nowrap"><div class="${cls}">${Fmt.amt(esc(_attrGain(r.gain_eur)))}</div>${share}</div>
        </div>`;
    }).join('');
}
window.attributionRowsHtml = attributionRowsHtml;

// One line above the lists when most positions are valued at cost
// (mode 'priced'); '' otherwise.
function attributionCostBannerHtml(rows, mode) {
    if (mode !== 'priced') return '';
    const list = (rows || []).filter(r => r && typeof r === 'object');
    const all = list.length && list.every(r => r.priced === false);
    const text = all
        ? 'No position has a stored price at the start or end of this window, so every contribution is measured from cost.'
        : 'Most positions have no stored price at the start or end of this window, so their contribution is measured from cost. Rows marked “priced” use market prices at both ends.';
    return `<p class="small text-muted mb-2" data-testid="attrCostBanner"><i class="bi bi-info-circle me-1" aria-hidden="true"></i>${text}</p>`;
}
window.attributionCostBannerHtml = attributionCostBannerHtml;

// Footnote for positions with no stored price at a window boundary: one
// short line, the identifiers behind a <details> so a long list does not
// push the card down. The asterisk ties it to the row markers, so it is
// left out when the rows carry no asterisk (mode 'priced').
function attributionUnpricedHtml(unpriced, mode) {
    const list = (unpriced || []).filter(x => x != null && x !== '');
    if (!list.length) return '';
    const n = list.length;
    const icon = mode === 'priced' ? '' : '<i class="bi bi-asterisk text-warning me-1"></i>';
    return `<details class="small text-muted mt-3">
            <summary>${icon}${n} position${n === 1 ? '' : 's'} valued at cost (no stored price at the start or end of this period)</summary>
            <div class="mt-1 text-break">${list.map(x => esc(x)).join(', ')}</div>
        </details>`;
}
window.attributionUnpricedHtml = attributionUnpricedHtml;

// The attribution header's % is a different measure from the time-weighted
// return in the windows table above (simple Dietz on cost-valued positions),
// so it is named for what it is and never reads as "the YTD return".
const ATTR_RETURN_HELP = 'Gain on start value: this window\'s gain divided by the value at the start plus half the money added (simple Dietz), with positions that have no stored price valued at cost. It is not the time-weighted return in the table above, which chains daily snapshots, so the two differ.';

function attributionHtml(d) {
    const t = d.totals || {};
    const p = d.period || {};
    if (!d.by_asset || !d.by_asset.length) {
        return '<div class="text-muted text-center py-3">No priced positions in this window.</div>';
    }
    const ret = t.return_pct != null && !isNaN(parseFloat(t.return_pct))
        ? Fmt.pct(t.return_pct, 2, { plus: true }) : 'n/a';
    const retCls = t.return_pct != null ? _attrSignCls(t.return_pct) : 'text-muted';
    const mode = attributionMarkMode(d.by_asset);
    const unpriced = attributionUnpricedHtml(d.unpriced, mode);
    return `
        <div class="d-flex flex-wrap align-items-baseline gap-x-3 mb-3" style="column-gap:1.5rem;row-gap:.25rem;">
            <div><span class="fs-4 fw-bold ${_attrSignCls(t.gain_eur)}">${Fmt.amt(esc(_attrGain(t.gain_eur)))}</span>
                <span class="${retCls} ms-1" data-testid="attrReturn" data-bs-toggle="tooltip" title="${esc(ATTR_RETURN_HELP)}">${esc(ret)}</span><span class="small text-muted ms-1">gain on start value</span></div>
            <div class="small text-muted">${Fmt.amt(esc(Fmt.money(t.start_value_eur, 'EUR', 0)))} → ${Fmt.amt(esc(Fmt.money(t.end_value_eur, 'EUR', 0)))}</div>
            <div class="small text-muted">Income ${Fmt.amt(esc(Fmt.money(t.income_eur, 'EUR', 0)))}</div>
            <div class="small text-muted">${esc(Fmt.date(p.start))} – ${esc(Fmt.date(p.end))}</div>
        </div>
        ${attributionCostBannerHtml(d.by_asset, mode)}
        <div class="row g-3">
            <div class="col-12 col-md-6 pfm-wide-quarter"><h2 class="h6 small text-uppercase text-muted">Top contributors</h2>${attributionRowsHtml(d.top_contributors, 'symbol', mode)}</div>
            <div class="col-12 col-md-6 pfm-wide-quarter"><h2 class="h6 small text-uppercase text-muted">Top detractors</h2>${attributionRowsHtml(d.top_detractors, 'symbol', mode)}</div>
            <div class="col-12 col-md-6 pfm-wide-quarter"><h2 class="h6 small text-uppercase text-muted">By asset type</h2>${attributionRowsHtml(d.by_type, 'asset_type', mode)}</div>
            <div class="col-12 col-md-6 pfm-wide-quarter"><h2 class="h6 small text-uppercase text-muted">By broker</h2>${attributionRowsHtml(d.by_portfolio, 'portfolio', mode)}</div>
        </div>${unpriced}`;
}
window.attributionHtml = attributionHtml;

function _attributionPeriod() {
    try {
        const v = localStorage.getItem('pfm.attributionPeriod');
        if (['1m', '3m', 'ytd', '1y', 'all'].includes(v)) return v;
    } catch (e) { /* storage unavailable */ }
    return 'ytd';
}

async function loadAttributionCard() {
    const body = document.getElementById('anAttributionBody');
    if (!body) return;
    const period = _attributionPeriod();
    document.querySelectorAll('#anAttributionPeriods [data-attr-period]').forEach(b =>
        b.classList.toggle('active', b.dataset.attrPeriod === period));
    const help = document.getElementById('anAttributionHelp');
    if (help) help.setAttribute('title', (window.METRIC_HELP || {}).attribution || '');
    body.innerHTML = '<div class="text-center text-muted py-4"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</div>';
    try {
        const d = await window.apiClient.getAttribution(period);
        body.innerHTML = attributionHtml(d);
    } catch (err) {
        body.innerHTML = cardErrorHtml('attribution', err, () => loadAttributionCard());
    }
    initTooltips();
}
window.loadAttributionCard = loadAttributionCard;

(function wireAttributionPeriods() {
    const grp = document.getElementById('anAttributionPeriods');
    if (!grp || grp.dataset.wired) return;
    grp.dataset.wired = '1';
    grp.addEventListener('click', (e) => {
        const b = e.target.closest('[data-attr-period]');
        if (!b) return;
        try { localStorage.setItem('pfm.attributionPeriod', b.dataset.attrPeriod); } catch (err) { /* ignore */ }
        loadAttributionCard();
    });
})();

// b) Portfolio value over time section (SVG line chart)
// Wire the "Backfill history" button once (reconstruct daily snapshots).
function _wireBackfillButton() {
    const btn = document.getElementById('anBackfillBtn');
    if (!btn || btn.dataset.wired) return;
    btn.dataset.wired = '1';
    btn.addEventListener('click', async () => {
        if (!(await confirmDialog({ title: 'Rebuild net-worth history', message: 'Recompute every day of net-worth history from your transactions, the prices stored here (Yahoo closes fill the gaps) and each day\'s exchange rate?\n\nThis can take a minute. Every daily snapshot is rewritten, so returns, risk metrics and the chart all use the same definitions.', confirmLabel: 'Rebuild history' }))) return;
        const orig = btn.innerHTML;
        btn.disabled = true;
        try {
            await window.apiClient.startBackfill(true);
            for (let i = 0; i < 60; i++) {
                await new Promise(r => setTimeout(r, 3000));
                const s = await window.apiClient.getBackfillStatus();
                btn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>${s.running ? (s.total ? `prices ${s.done}/${s.total}` : '…') + (s.added ? ` · ${s.added} days` : '') : 'finishing'}`;
                if (!s.running) {
                    if (s.error) notify('Backfill error: ' + s.error);
                    break;
                }
            }
            loadAnalyticsNetworth();
        } catch (e) {
            notify('Backfill failed: ' + errText(e));
        } finally {
            btn.disabled = false;
            btn.innerHTML = orig;
        }
    });
}

// Bumped on every call so overlapping invocations (e.g. tab-load + a resize)
// don't fight: only the latest one is allowed to touch the DOM after its await,
// which is what kept the "Loading…" spinner up over an already-rendered chart.
let _networthSeq = 0;
async function loadAnalyticsNetworth() {
    _wireBackfillButton();
    const container = document.getElementById('anNetworthContainer');
    const placeholder = document.getElementById('anNetworthPlaceholder');
    const svg = document.getElementById('anNetworthSvg');
    if (!container || !svg) return;
    const seq = ++_networthSeq;
    svg.style.display = 'none';
    placeholder.style.display = 'flex';
    placeholder.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…';
    try {
        const d = await window.apiClient.getNetworthHistory();
        if (seq !== _networthSeq) return; // superseded by a newer call
        const snaps = (d.snapshots || []).slice().sort(
            (a, b) => new Date(a.snapshot_date) - new Date(b.snapshot_date)
        );
        if (snaps.length < 2) {
            svg.style.display = 'none';
            placeholder.style.display = 'flex';
            placeholder.innerHTML = '<span class="text-muted">Not enough history yet — snapshots are recorded daily.</span>';
            return;
        }
        renderNetworthChart(snaps);
        placeholder.style.display = 'none';
        svg.style.display = '';
    } catch (err) {
        if (seq !== _networthSeq) return;
        svg.style.display = 'none';
        placeholder.style.display = 'flex';
        placeholder.innerHTML = cardErrorHtml('portfolio value history', err, () => loadAnalyticsNetworth());
    }
}

// Axis text/gridline colours come from currentColor so every hand-drawn
// chart follows the light/dark theme without its own CSS rule.
const SVG_GRID = 'stroke="currentColor" stroke-opacity="0.12"';
const SVG_AXIS = 'stroke="currentColor" stroke-opacity="0.3"';
const SVG_LABEL = 'fill="currentColor" fill-opacity="0.65"';

// Compact € tick label with just enough decimals for the tick step, so
// adjacent ticks never print the same text (€152.5k vs €153k).
// A negative tick reads "−€1.0M" (true minus before the currency), never
// "€-1.0M".
function fmtEurTick(v, step) {
    return fmtEurShortSigned(v, { m: step % 1e5 ? 2 : 1, k: step % 1e3 ? 1 : 0 });
}
window.fmtEurTick = fmtEurTick;

function renderNetworthChart(snaps) {
    const container = document.getElementById('anNetworthContainer');
    const placeholder = document.getElementById('anNetworthPlaceholder');
    const svg = document.getElementById('anNetworthSvg');
    const W = container.clientWidth || 600;
    const H = chartHeightFor(W, { min: 300, max: 440, ratio: 3.2 });
    const PAD = { top: 16, right: 20, bottom: 36, left: 64 };
    const innerW = W - PAD.left - PAD.right;
    const innerH = H - PAD.top - PAD.bottom;

    const n = snaps.length;
    const values = snaps.map(s => parseFloat(s.total_value_eur || 0));
    const costs = snaps.map(s => parseFloat(s.total_cost_eur || 0));
    // Anchored at zero (unlike the dashboard's tight view) so the size of the
    // gain between the two lines reads in proportion to the whole portfolio.
    const nt = niceTicks(Math.min(0, ...values, ...costs), Math.max(...values, ...costs), 5);
    const range = (nt.hi - nt.lo) || 1;

    const xScale = i => PAD.left + (n === 1 ? 0 : (i / (n - 1)) * innerW);
    const yScale = v => PAD.top + innerH - ((v - nt.lo) / range) * innerH;
    const pathOf = arr => arr.map((v, i) =>
        (i === 0 ? 'M' : 'L') + xScale(i).toFixed(1) + ',' + yScale(v).toFixed(1)).join(' ');
    const baseline = (PAD.top + innerH).toFixed(1);

    const shortDate = dStr => {
        const dt = new Date(dStr);
        return isNaN(dt) ? String(dStr) : Fmt.month(dt, { short: true });
    };
    const longDate = dStr => {
        const dt = new Date(dStr);
        return isNaN(dt) ? String(dStr) : Fmt.date(String(dStr).slice(0, 10));
    };

    // X-axis: ~5 date labels, always including the last point, without a
    // near-duplicate label crammed next to it.
    const step = Math.max(1, Math.floor((n - 1) / (W < 480 ? 2 : 5)));
    const xIdx = [];
    for (let i = 0; i < n; i += step) xIdx.push(i);
    if (xIdx.length > 1 && n - 1 - xIdx[xIdx.length - 1] < step / 2) xIdx.pop();
    if (xIdx[xIdx.length - 1] !== n - 1) xIdx.push(n - 1);

    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('height', H);
    svg.style.display = 'block';
    svg.style.overflow = 'visible';
    svg.innerHTML = `
        ${nt.ticks.map(v => `<line x1="${PAD.left}" y1="${yScale(v).toFixed(1)}" x2="${(PAD.left + innerW).toFixed(1)}" y2="${yScale(v).toFixed(1)}" ${SVG_GRID}/>`).join('')}
        <path d="${pathOf(values)} L${xScale(n - 1).toFixed(1)},${baseline} L${xScale(0).toFixed(1)},${baseline} Z" style="fill:var(--viz-1)" opacity="0.10"/>
        <path d="${pathOf(costs)}" fill="none" style="stroke:var(--viz-cost)" stroke-width="1.5" stroke-dasharray="5 4"/>
        <path d="${pathOf(values)}" fill="none" style="stroke:var(--viz-1)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="${xScale(n - 1).toFixed(1)}" cy="${yScale(values[n - 1]).toFixed(1)}" r="4" style="fill:var(--viz-1)"/>
        ${nt.ticks.map(v => `<text x="${(PAD.left - 8).toFixed(1)}" y="${(yScale(v) + 4).toFixed(1)}" text-anchor="end" font-size="11" ${SVG_LABEL}>${fmtEurTick(v, nt.step)}</text>`).join('')}
        ${xIdx.map((i, k) => `<text x="${xScale(i).toFixed(1)}" y="${(PAD.top + innerH + 18).toFixed(1)}" text-anchor="${k === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}" font-size="11" ${SVG_LABEL}>${esc(shortDate(snaps[i].snapshot_date))}</text>`).join('')}
        <line x1="${PAD.left}" y1="${baseline}" x2="${(PAD.left + innerW).toFixed(1)}" y2="${baseline}" ${SVG_AXIS}/>
    `;

    attachLineHover(svg, {
        W, top: PAD.top, bottom: PAD.top + innerH, left: PAD.left, right: PAD.left + innerW,
        xs: snaps.map((_, i) => xScale(i)),
        series: [
            { y: i => yScale(values[i]), color: 'var(--viz-1)' },
            { y: i => yScale(costs[i]), color: 'var(--viz-cost)' },
        ],
        html: i => {
            const gain = values[i] - costs[i];
            const pct = costs[i] ? (gain / costs[i]) * 100 : 0;
            const sgn = gain >= 0 ? '+' : '−';
            return chartTipHtml(longDate(snaps[i].snapshot_date), [
                { label: 'Value', value: fmtEurWhole(values[i]), color: 'var(--viz-1)' },
                { label: 'Invested', value: fmtEurWhole(costs[i]), color: 'var(--viz-cost)', dashed: true },
                { label: 'Unrealised', value: `${sgn}${fmtEurWhole(Math.abs(gain))} (${sgn}${Math.abs(pct).toFixed(1)}%)` },
            ]);
        },
    });

    placeholder.style.display = 'none';
}

// c) Dividend income section (SVG bar chart + KPIs + top payers table)
async function loadAnalyticsDividends() {
    const body = document.getElementById('anDividendsBody');
    if (!body) return;
    body.innerHTML = '<div class="text-center text-muted py-4"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</div>';
    try {
        const d = await window.apiClient.getDividends();
        const byMonth = d.by_month || {};
        // Last 12 months sorted ascending by month key (e.g. "2026-05")
        const months = Object.keys(byMonth).sort().slice(-12);
        const barChart = renderDividendBars(months, byMonth);

        const yieldByline = d.yield_on_cost || {};
        const bySymbol = d.by_symbol || {};
        const names = d.names || {};
        // Top payers by total received, descending
        const topPayers = Object.keys(bySymbol)
            .map(sym => ({ sym, name: names[sym] || sym, total: parseFloat(bySymbol[sym] || 0), yoc: yieldByline[sym] }))
            .sort((a, b) => b.total - a.total)
            .slice(0, 8);

        const payersRows = topPayers.length
            ? topPayers.map(p => `
                <tr>
                    <td><strong>${p.sym}</strong></td>
                    <td class="text-truncate small text-muted" style="max-width:180px;" title="${esc(p.name)}">${p.name !== p.sym ? esc(p.name) : ''}</td>
                    <td class="text-end">${anFmtEur2(p.total)}</td>
                    <td class="text-end">${p.yoc != null ? parseFloat(p.yoc).toFixed(2) + '%' : '—'}</td>
                </tr>`).join('')
            : '<tr><td colspan="4" class="text-center text-muted small">No dividend payers yet.</td></tr>';

        // Forward income: each holding's trailing-12-month dividends as a
        // forward estimate, + a 12-month calendar from the historical
        // month-of-year pattern scaled to the projected annual total.
        const ttmBySym = d.ttm_by_symbol || {};
        const fwd = Object.entries(ttmBySym).map(([s, v]) => ({ s, name: names[s] || s, v: parseFloat(v) || 0 }))
            .filter(x => x.v > 0).sort((a, b) => b.v - a.v);
        const fwdTotal = fwd.reduce((acc, x) => acc + x.v, 0);
        const fwdRows = fwd.length ? fwd.map(x => `
            <tr>
                <td><strong>${x.s}</strong></td>
                <td class="text-truncate small text-muted" style="max-width:200px;" title="${esc(x.name)}">${x.name !== x.s ? esc(x.name) : ''}</td>
                <td class="text-end">${anFmtEur2(x.v)}</td>
                <td class="text-end text-muted">${fwdTotal > 0 ? (x.v / fwdTotal * 100).toFixed(1) + '%' : '—'}</td>
            </tr>`).join('') : '<tr><td colspan="4" class="text-center text-muted small">No recurring dividends in the last 12 months.</td></tr>';
        // Month-of-year pattern (calendar) from history
        const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const moy = new Array(12).fill(0);
        Object.entries(byMonth).forEach(([k, v]) => {
            const m = parseInt(String(k).split('-')[1], 10) - 1;
            if (m >= 0 && m < 12) moy[m] += parseFloat(v) || 0;
        });
        const moyMax = Math.max(...moy, 1);
        const calBars = MONTHS.map((m, i) => `
            <div class="text-center" style="flex:1 1 0;">
                <div class="d-flex align-items-end justify-content-center" style="height:60px;">
                    <div data-chart-tip="${esc(chartTipHtml(m, [{ label: 'Received (all years)', value: fmtEurCents(moy[i]), color: 'var(--viz-3)' }, { label: 'Share of total', value: (moy.reduce((a, b) => a + b, 0) ? (moy[i] / moy.reduce((a, b) => a + b, 0) * 100).toFixed(1) : '0.0') + '%' }]))}" style="width:60%;background:var(--viz-3);border-radius:3px 3px 0 0;height:${(moy[i] / moyMax * 100).toFixed(0)}%;min-height:2px;"></div>
                </div>
                <div class="small text-muted">${m}</div>
            </div>`).join('');
        const forwardSection = `
            <hr class="my-3">
            <div class="row g-4">
                <div class="col-12 col-lg-6">
                    <h2 class="h6 fw-semibold small text-muted text-uppercase mb-2">Projected forward annual income <i class="bi bi-info-circle text-muted" style="cursor:help;" data-bs-toggle="tooltip" title="Each holding's trailing-12-month dividends, used as a forward estimate. Total ≈ ${esc(fmtEurCents(fwdTotal))}/yr."></i></h2>
                    <div class="table-responsive" style="max-height:300px;overflow:auto;">
                        <table class="table table-sm table-hover mb-0">
                            <thead><tr><th>Symbol</th><th>Name</th><th class="text-end">€/yr</th><th class="text-end">Share</th></tr></thead>
                            <tbody>${fwdRows}</tbody>
                        </table>
                    </div>
                </div>
                <div class="col-12 col-lg-6">
                    <h2 class="h6 fw-semibold small text-muted text-uppercase mb-2">Income by calendar month <span class="text-muted">(historical pattern)</span></h2>
                    <div class="d-flex align-items-end gap-1" style="min-height:80px;">${calBars}</div>
                </div>
            </div>`;

        body.innerHTML = `
            <div class="row g-3 mb-3">
                <div class="col-12 col-md-4">
                    <div class="border rounded p-3 h-100">
                        <div class="small text-muted mb-1">Total Received</div>
                        <div class="fs-5 fw-bold text-success">${anFmtEur(d.total)}</div>
                    </div>
                </div>
                <div class="col-6 col-md-4">
                    <div class="border rounded p-3 h-100">
                        <div class="small text-muted mb-1">Trailing 12 Months</div>
                        <div class="fs-5 fw-bold">${anFmtEur(d.ttm)}</div>
                    </div>
                </div>
                <div class="col-6 col-md-4">
                    <div class="border rounded p-3 h-100">
                        <div class="small text-muted mb-1">Projected Annual</div>
                        <div class="fs-5 fw-bold">${anFmtEur(d.projected_annual)}</div>
                    </div>
                </div>
            </div>
            <div class="row g-4">
                <div class="col-12 col-lg-7">
                    <h2 class="h6 fw-semibold small text-muted text-uppercase mb-2">Monthly income (last 12 months)</h2>
                    ${barChart}
                </div>
                <div class="col-12 col-lg-5">
                    <h2 class="h6 fw-semibold small text-muted text-uppercase mb-2">Top payers</h2>
                    <div class="table-responsive">
                        <table class="table table-sm table-hover mb-0">
                            <thead>
                                <tr>
                                    <th>Symbol</th>
                                    <th>Name</th>
                                    <th class="text-end">Received</th>
                                    <th class="text-end">Yield on Cost <i class="bi bi-info-circle text-muted" style="cursor:help;" data-bs-toggle="tooltip" title="${METRIC_HELP.yieldOnCost}"></i></th>
                                </tr>
                            </thead>
                            <tbody>${payersRows}</tbody>
                        </table>
                    </div>
                </div>
            </div>
            ${forwardSection}`;
        initTooltips();
    } catch (err) {
        body.innerHTML = cardErrorHtml('dividends', err, () => loadAnalyticsDividends());
    }
}

function renderDividendBars(months, byMonth) {
    if (!months.length) {
        return '<p class="text-muted small mb-0">No dividend income recorded yet.</p>';
    }
    const W = 480;
    const H = 220;
    const PAD = { top: 16, right: 8, bottom: 30, left: 50 };
    const innerW = W - PAD.left - PAD.right;
    const innerH = H - PAD.top - PAD.bottom;
    const vals = months.map(m => parseFloat(byMonth[m] || 0));
    const nt = niceTicks(0, Math.max(...vals, 1), 4);
    const slot = innerW / months.length;
    // 2px surface gap between bars, never thinner than 4px.
    const barW = Math.max(4, slot - 2);
    const yScale = v => PAD.top + innerH - (v / (nt.hi || 1)) * innerH;
    const avg = vals.reduce((s, v) => s + v, 0) / vals.length;

    function shortMonth(mKey) {
        // mKey like "2026-05"
        const parts = String(mKey).split('-');
        const dt = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, 1);
        if (isNaN(dt)) return mKey;
        // January carries the year ("Jan ’26"); the other ticks just the month.
        return parts[1] === '01' ? Fmt.month(dt, { short: true }) : Fmt.month(dt).replace(/ \d{4}$/, '');
    }
    function longMonth(mKey) {
        const parts = String(mKey).split('-');
        const dt = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, 1);
        return isNaN(dt) ? mKey : Fmt.month(dt, { long: true });
    }

    const baseline = PAD.top + innerH;
    const bars = months.map((m, i) => {
        const v = vals[i];
        const x = PAD.left + i * slot + (slot - barW) / 2;
        const y = yScale(v);
        const h = Math.max(0, baseline - y);
        const tip = chartTipHtml(longMonth(m), [
            { label: 'Received', value: fmtEurCents(v), color: 'var(--viz-3)' },
            { label: 'vs 12-mo avg', value: (v - avg >= 0 ? '+' : '−') + fmtEurWhole(Math.abs(v - avg)) },
        ]);
        // Full-height transparent hit area so a €0 month is still hoverable.
        return `
            <g data-chart-tip="${esc(tip)}" style="cursor:default">
                <rect x="${(PAD.left + i * slot).toFixed(1)}" y="${PAD.top}" width="${slot.toFixed(1)}" height="${innerH}" fill="transparent"/>
                <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" style="fill:var(--viz-3)" rx="2"/>
            </g>
            <text x="${(x + barW / 2).toFixed(1)}" y="${(baseline + 14).toFixed(1)}" text-anchor="middle" font-size="11" ${SVG_LABEL}>${esc(shortMonth(m))}</text>`;
    }).join('');
    const avgY = yScale(avg);

    return `
        <svg viewBox="0 0 ${W} ${H}" width="100%" style="overflow:visible;" role="img" aria-label="Monthly dividend income">
            ${nt.ticks.map(v => `
                <line x1="${PAD.left}" y1="${yScale(v).toFixed(1)}" x2="${(PAD.left + innerW).toFixed(1)}" y2="${yScale(v).toFixed(1)}" ${SVG_GRID}/>
                <text x="${(PAD.left - 6).toFixed(1)}" y="${(yScale(v) + 4).toFixed(1)}" text-anchor="end" font-size="11" ${SVG_LABEL}>${fmtEurTick(v, nt.step)}</text>
            `).join('')}
            ${bars}
            <line x1="${PAD.left}" y1="${avgY.toFixed(1)}" x2="${(PAD.left + innerW).toFixed(1)}" y2="${avgY.toFixed(1)}" stroke="currentColor" stroke-opacity="0.5" stroke-dasharray="4 3" pointer-events="none"/>
            <text x="${(PAD.left + innerW).toFixed(1)}" y="${(avgY - 4).toFixed(1)}" text-anchor="end" font-size="11" ${SVG_LABEL} pointer-events="none">avg ${fmtEurWhole(avg)}/mo</text>
            <line x1="${PAD.left}" y1="${baseline.toFixed(1)}" x2="${(PAD.left + innerW).toFixed(1)}" y2="${baseline.toFixed(1)}" ${SVG_AXIS}/>
        </svg>`;
}

// ---------------------------------------------------------------------------
// Shared pieces for the Tax, Risk and Stress tabs (design system: neutral
// tiles, colour only on a signed figure, name before symbol).
// ---------------------------------------------------------------------------

// Pure: the tone of a signed figure, 'pos', 'neg' or '' (zero, under half a
// cent, or missing stays neutral).
function anSignTone(v) {
    const n = parseFloat(v);
    if (!isFinite(n) || Math.abs(n) < 0.005) return '';
    return n > 0 ? 'pos' : 'neg';
}
window.anSignTone = anSignTone;

// Pure: a compact neutral KPI tile. `value` is HTML the caller formatted
// (Fmt.amt spans included); label, help and sub are plain text.
function anKpiTile({ label, value, tone = '', help = '', sub = '', id = '' }) {
    const tip = help ? ` data-bs-toggle="tooltip" data-bs-trigger="hover focus click" title="${esc(help)}"` : '';
    return `<div class="card kpi-card pfm-kpi-compact h-100"${id ? ` id="${esc(id)}"` : ''}${tone ? ` data-tone="${esc(tone)}"` : ''}>
        <div class="card-body">
            <div class="kpi-label mb-1"${tip}>${esc(label)}${help ? ' <i class="bi bi-info-circle" aria-hidden="true"></i>' : ''}</div>
            <div class="kpi-value">${value}</div>
            ${sub ? `<div class="kpi-sub">${esc(sub)}</div>` : ''}
        </div>
    </div>`;
}
window.anKpiTile = anKpiTile;

// Pure: a holding as name first and the symbol (often an ISIN) muted after
// it, inline or (block) on its own line. Escapes both.
function anHoldingHtml(name, symbol, block = false) {
    const n = String(name || '').trim();
    const sym = String(symbol || '').trim();
    const main = esc(n || sym);
    if (!n || !sym || n === sym) return main;
    return block
        ? `${main}<div class="small text-muted">${esc(sym)}</div>`
        : `${main} <span class="small text-muted">${esc(sym)}</span>`;
}
window.anHoldingHtml = anHoldingHtml;

// Pure: the Tax estimate card's line about positions at a loss. The full
// list (tax saved, last buy, 2-month rule) is in the Year-end tax optimizer.
function taxHarvestPointerHtml(candidates) {
    const list = candidates || [];
    if (!list.length) return '<p class="small text-muted mb-0">No positions are currently at a loss.</p>';
    const total = list.reduce((a, c) => a + (parseFloat(c.unrealised_loss_eur) || 0), 0);
    return `<p class="small mb-0">${list.length} position${list.length === 1 ? ' is' : 's are'} at a loss
        (${anFmtEur2(total)} unrealised). Selling realises the loss, which offsets gains in the savings base:
        <a href="#anTaxOptimizerCard" class="pfm-tax-jump">see the Year-end tax optimizer</a> for the ones you can sell, the tax each saves and the 2-month rule.</p>`;
}
window.taxHarvestPointerHtml = taxHarvestPointerHtml;

// Pure: the Tax tab's one KPI row for the year (UX round 6), from
// GET /analytics/tax-estimate. The optimizer and the detailed report no
// longer repeat these figures; they refer to "the top of the tab".
function taxYearKpiTiles(d, year) {
    d = d || {};
    const help = window.METRIC_HELP || {};
    const unreal = parseFloat(d.unrealised_gain_eur || 0);
    return [
        // The year is the tile's sub-line, not part of its label (DESIGN.md).
        anKpiTile({ label: 'Realised gains', sub: `in ${year}`, value: anFmtEur2Signed(d.realised_gain_eur), tone: anSignTone(d.realised_gain_eur),
            help: `Net realised capital gains and losses on shares sold in ${year}, computed FIFO (first-in, first-out) across all brokers. Negative when losses outweigh gains.` }),
        anKpiTile({ label: 'Dividend income', sub: `in ${year}, gross`, value: anFmtEur2(d.dividend_income_eur),
            help: `Cash dividends received in ${year}, gross (before withholding at source).` }),
        (d.interest_income_eur || 0) ? anKpiTile({ label: 'Interest income', sub: `in ${year}`, value: anFmtEur2(d.interest_income_eur),
            help: `P2P / savings interest received in ${year} (e.g. Mintos). Taxed in the savings base like dividends.` }) : '',
        anKpiTile({ label: 'Savings base', sub: `${year}`, value: anFmtEur2(d.savings_base_eur), help: help.savingsBase || '' }),
        anKpiTile({ label: 'Estimated IRPF tax', sub: `on ${year}`, value: anFmtEur2(d.estimated_tax_eur), help: help.taxEstimate || '' }),
        anKpiTile({ label: 'Unrealised gain/loss', sub: 'held today', value: anFmtEur2Signed(unreal), tone: anSignTone(unreal), help: help.unrealisedGain || '' }),
    ].filter(Boolean);
}
window.taxYearKpiTiles = taxYearKpiTiles;

// d) Tax estimate section
async function loadAnalyticsTax() {
    const body = document.getElementById('anTaxBody');
    const yearSelect = document.getElementById('anTaxYear');
    if (!body) return;
    // Populate year select once (current year and 2 prior)
    if (yearSelect && !yearSelect.options.length) {
        const cur = new Date().getFullYear();
        for (let y = cur; y >= cur - 2; y--) {
            const opt = document.createElement('option');
            opt.value = String(y);
            opt.textContent = String(y);
            yearSelect.appendChild(opt);
        }
    }
    const year = yearSelect ? yearSelect.value : new Date().getFullYear();
    body.innerHTML = '<div class="text-center text-muted py-4"><div class="spinner-border spinner-border-sm me-2" role="status"></div>Loading…</div>';
    const kpiRow = document.getElementById('anTaxKpis');
    if (kpiRow) kpiRow.innerHTML = '<div class="col-12 w-100 text-center text-muted py-3"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</div>';
    try {
        const d = await window.apiClient.getTaxEstimate(year);
        // Realised gains/losses per symbol (sorted most-negative first by the API)
        const realised = d.realised_by_symbol || [];
        const realisedRows = realised.length
            ? realised.map(r => {
                const v = parseFloat(r.realised_eur || 0);
                const tone = anSignTone(v);
                return `
                <tr>
                    <td><span class="pfm-trunc" title="${esc(r.name || r.symbol || '')}">${anHoldingHtml(r.name, r.symbol)}</span></td>
                    <td class="text-end text-nowrap ${tone === 'pos' ? 'text-success' : tone === 'neg' ? 'text-danger' : ''}">${anFmtEur2(v)}</td>
                </tr>`;
            }).join('')
            : `<tr><td colspan="2" class="text-center text-muted small">No sales realised in ${esc(String(year))}.</td></tr>`;
        const kpis = document.getElementById('anTaxKpis');
        const tilesHtml = taxYearKpiTiles(d, year).map(t => `<div class="col">${t}</div>`).join('');
        if (kpis) kpis.innerHTML = tilesHtml;
        body.innerHTML = `
            ${kpis ? '' : `<div class="row g-3 mb-3 row-cols-2 row-cols-md-3">${tilesHtml}</div>`}
            <p class="small text-muted mb-2">The realised gains at the top of the tab for ${esc(String(year))}, holding by holding. With dividends and interest they make the savings base.
                <i class="bi bi-info-circle text-muted ms-1" tabindex="0" role="img" aria-label="Realised gain" style="cursor:help;" data-bs-toggle="tooltip" title="${esc(METRIC_HELP.realisedGain)}"></i></p>
            <div class="table-responsive">
                <table class="table table-sm table-hover mb-3 w-auto pfm-tax-table">
                    <thead>
                        <tr>
                            <th>Holding</th>
                            <th class="text-end">Realised gain/loss</th>
                        </tr>
                    </thead>
                    <tbody>${realisedRows}</tbody>
                </table>
            </div>
            <h2 class="h6 fw-semibold mb-2">Tax-loss harvesting</h2>
            ${taxHarvestPointerHtml(d.harvest_candidates)}
            ${d.note ? `<p class="text-muted small mt-2 mb-0"><em>${esc(d.note)}</em></p>` : ''}`;
        const jump = body.querySelector('.pfm-tax-jump');
        if (jump) {
            jump.addEventListener('click', (e) => {
                e.preventDefault();
                const target = document.getElementById('anTaxOptimizerCard');
                if (!target) return;
                target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                target.setAttribute('tabindex', '-1');
                target.focus({ preventScroll: true });
            });
        }
        initTooltips();
    } catch (err) {
        body.innerHTML = cardErrorHtml('the tax estimate', err, () => loadAnalyticsTax());
        if (kpiRow) kpiRow.innerHTML = `<div class="col-12 w-100">${cardErrorHtml('the tax year figures', err, () => loadAnalyticsTax())}</div>`;
    }
}

// Analytics tab map: button id → { key for state tracking, loader function }
const _AN_TAB_MAP = {
    anTabPerformance: { key: 'performance', loader: () => { loadAnalyticsPerformance(); loadAnalyticsNetworth(); } },
    anTabDividends:   { key: 'dividends',   loader: () => { loadAnalyticsDividends(); } },
    anTabGainLoss:    { key: 'gainloss',    loader: () => { loadAnalyticsGainLoss(); } },
    anTabTax:         { key: 'tax',         loader: () => { loadAnalyticsTax(); loadAnalyticsTaxReport(); loadTaxOptimizer(); loadForeignAssets(); } },
    anTabRisk:        { key: 'risk',        loader: () => { loadAnalyticsRisk(); _wireDiversificationButtons(); } },
    anTabFees:        { key: 'fees',        loader: () => { loadAnalyticsFees(); } },
    anTabStress:      { key: 'stress',      loader: () => { loadStressCard(); loadAnalyticsStress('2008'); } },
    anTabPortfolios:  { key: 'portfolios',  loader: () => { loadPortfolioComparison(); } },
    anTabProgress:    { key: 'progress',    loader: () => { loadAnalyticsProgress(); } },
};
let _analyticsLoaded = {};
let _analyticsActiveTab = 'performance';

// Analytics sections (UX round 9): nine tabs wrapped to two rows at 1440px,
// so they sit in seven groups. The group row (#analyticsGroups) is plain
// buttons; #analyticsTabs keeps every original Bootstrap tab, and shows only
// the active group's tabs (none when the group has one view). Pane ids, tab
// ids and &tab= links are unchanged. Order = display order inside a group.
const AN_TAB_GROUPS = {
    performance: ['anTabPerformance'],
    income: ['anTabDividends', 'anTabGainLoss'],
    risk: ['anTabRisk', 'anTabStress'],
    costs: ['anTabFees'],
    tax: ['anTabTax'],
    progress: ['anTabProgress'],
    comparison: ['anTabPortfolios'],
};
window.AN_TAB_GROUPS = AN_TAB_GROUPS;

// The group a tab button id belongs to ('performance' for an unknown id).
function analyticsGroupOf(tabId) {
    const hit = Object.entries(AN_TAB_GROUPS).find(([, ids]) => ids.includes(tabId));
    return hit ? hit[0] : 'performance';
}
window.analyticsGroupOf = analyticsGroupOf;

// The tab to show when a group is picked: the one last shown in that group,
// else its first. `last` maps group → tab id.
function analyticsGroupTarget(group, last) {
    const ids = AN_TAB_GROUPS[group] || AN_TAB_GROUPS.performance;
    const remembered = last && last[group];
    return remembered && ids.includes(remembered) ? remembered : ids[0];
}
window.analyticsGroupTarget = analyticsGroupTarget;

// Next visible tab for an arrow / Home / End key inside the sub-tab row, or
// null for any other key. `ids` are the visible tab ids in order.
function analyticsSubtabStep(ids, current, key) {
    if (!ids || !ids.length) return null;
    const i = Math.max(0, ids.indexOf(current));
    if (key === 'ArrowRight' || key === 'ArrowDown') return ids[(i + 1) % ids.length];
    if (key === 'ArrowLeft' || key === 'ArrowUp') return ids[(i - 1 + ids.length) % ids.length];
    if (key === 'Home') return ids[0];
    if (key === 'End') return ids[ids.length - 1];
    return null;
}
window.analyticsSubtabStep = analyticsSubtabStep;

const _anGroupLast = {};

// Mark the group of the shown tab active and show only its tabs.
function _syncAnalyticsGroups(tabId) {
    const group = analyticsGroupOf(tabId);
    _anGroupLast[group] = tabId;
    document.querySelectorAll('#analyticsGroups [data-an-group]').forEach(b => {
        const on = b.dataset.anGroup === group;
        b.classList.toggle('active', on);
        if (on) b.setAttribute('aria-current', 'true');
        else b.removeAttribute('aria-current');
        // A phone's group row scrolls sideways: keep the active group in
        // view (horizontal only, so the page itself never jumps).
        const row = b.closest('#analyticsGroups');
        if (on && row && row.scrollWidth > row.clientWidth) {
            const left = b.offsetLeft - row.offsetLeft;
            if (left < row.scrollLeft || left + b.offsetWidth > row.scrollLeft + row.clientWidth) {
                row.scrollLeft = Math.max(0, left - 16);
            }
        }
    });
    const strip = document.getElementById('analyticsTabs');
    if (!strip) return;
    strip.querySelectorAll(':scope > [data-an-group]').forEach(li => {
        li.classList.toggle('pfm-tab-off', li.dataset.anGroup !== group);
    });
    strip.dataset.anSingle = String((AN_TAB_GROUPS[group] || []).length < 2);
}

// Wire the group row once: a group button shows its tab; any shown tab
// (click, deep link, palette, Back) re-syncs the rows; arrow keys in the
// sub-tab row move only between the visible tabs (Bootstrap's own handler
// would step into the hidden ones of other groups).
function _wireAnalyticsGroups() {
    const groups = document.getElementById('analyticsGroups');
    const strip = document.getElementById('analyticsTabs');
    if (!groups || !strip || groups.dataset.wired) return;
    groups.dataset.wired = '1';
    groups.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-an-group]');
        if (!btn) return;
        const target = document.getElementById(analyticsGroupTarget(btn.dataset.anGroup, _anGroupLast));
        if (target && window.bootstrap) window.bootstrap.Tab.getOrCreateInstance(target).show();
    });
    strip.addEventListener('shown.bs.tab', (e) => _syncAnalyticsGroups(e.target.id));
    strip.addEventListener('keydown', (e) => {
        const visible = [...strip.querySelectorAll(':scope > [data-an-group]:not(.pfm-tab-off) [data-bs-toggle="tab"]')].map(b => b.id);
        const next = analyticsSubtabStep(visible, e.target.id, e.key);
        if (!next) return;
        e.preventDefault();
        e.stopPropagation();
        const btn = document.getElementById(next);
        btn.focus();
        if (window.bootstrap) window.bootstrap.Tab.getOrCreateInstance(btn).show();
    }, true);
    const active = strip.querySelector('[data-bs-toggle="tab"].active');
    _syncAnalyticsGroups(active ? active.id : 'anTabPerformance');
}

function setupAnalyticsTabs() {
    _wireAnalyticsGroups();
    const tabs = document.getElementById('analyticsTabs');
    if (tabs && !tabs.dataset.wired) {
        tabs.dataset.wired = '1';
        // Wire shown.bs.tab on each button; Bootstrap fires this after the pane fades in.
        Object.entries(_AN_TAB_MAP).forEach(([btnId, { key, loader }]) => {
            const btn = document.getElementById(btnId);
            if (!btn) return;
            btn.addEventListener('shown.bs.tab', () => {
                _analyticsActiveTab = key;
                if (!_analyticsLoaded[key]) {
                    _analyticsLoaded[key] = true;
                    loader();
                }
            });
        });
    }
    // Reset per-visit so each page open gets fresh data
    _analyticsLoaded = {};
    // Restore last active tab (or performance)
    const targetBtnId = (Object.entries(_AN_TAB_MAP)
        .find(([, { key }]) => key === _analyticsActiveTab) || ['anTabPerformance'])[0];
    const targetBtn = document.getElementById(targetBtnId);
    if (targetBtn && window.bootstrap) {
        const paneId = targetBtn.dataset.bsTarget;
        const pane = paneId && document.querySelector(paneId);
        if (pane && pane.classList.contains('active')) {
            // Pane already shown — shown.bs.tab won't fire; trigger loader directly
            const { key, loader } = _AN_TAB_MAP[targetBtnId];
            _analyticsLoaded[key] = true;
            loader();
        } else {
            new window.bootstrap.Tab(targetBtn).show();
            // shown.bs.tab fires → loader runs via the listener above
        }
    }
}

// Gain/loss leaderboard: top unrealised winners & losers (from holdings)
// plus realised gains/losses this year (from the tax estimate).
// Pure: the unrealised gain against euros paid, split into price, exchange
// rate and costs. '' when the server did not send the split.
function gainSplitHtml(summary) {
    if (!summary || summary.pnl_eur == null || summary.pnl_price_eur == null) return '';
    const num = v => parseFloat(v) || 0;
    const part = (label, v) => `<div><div class="small text-muted">${label}</div><div class="font-tabular fw-semibold ${num(v) < 0 ? 'text-danger' : (num(v) > 0 ? 'text-success' : '')}">${num(v) > 0 ? '+' : ''}${Fmt.amt(esc(Fmt.money(num(v), 'EUR', 0)))}</div></div>`;
    return `<div class="border rounded p-3 mb-3" data-testid="gainSplit">
        <div class="small text-muted mb-2" data-bs-toggle="tooltip" title="${esc((window.METRIC_HELP || {}).gainSplit || '')}">Gain on what you hold, against the euros you paid <i class="bi bi-info-circle"></i></div>
        <div class="d-flex flex-wrap" style="column-gap:2rem;row-gap:.5rem;">
            ${part('Total', summary.pnl_eur)}${part('From prices', summary.pnl_price_eur)}${part('From exchange rates', summary.pnl_fx_eur)}${part('Buying costs', summary.pnl_costs_eur)}
        </div></div>`;
}
window.gainSplitHtml = gainSplitHtml;

async function loadAnalyticsGainLoss() {
    const body = document.getElementById('anGainLossBody');
    if (!body) return;
    body.innerHTML = '<div class="text-center text-muted py-4"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</div>';
    try {
        const year = (document.getElementById('anTaxYear') || {}).value || new Date().getFullYear();
        const [data, tax, split] = await Promise.all([
            window.apiClient.getHoldings(),
            window.apiClient.getTaxEstimate(year).catch(() => ({ realised_by_symbol: [] })),
            window.apiClient.getHoldingsGainSplit().catch(() => null),
        ]);
        const holdings = (data.holdings || []).filter(h => parseFloat(h.quantity || 0) > 0);
        const hv = h => parseFloat(h.total_value_eur ?? h.total_value ?? 0) || 0;
        const pnl = h => parseFloat(h.pnl_amount || 0);
        const pnlpct = h => parseFloat(h.pnl_pct || 0);

        const byAmt = holdings.slice().sort((a, b) => pnl(b) - pnl(a));
        const byPct = holdings.slice().sort((a, b) => pnlpct(b) - pnlpct(a));
        const winners = byAmt.filter(h => pnl(h) > 0).slice(0, 5);
        const losers = byAmt.filter(h => pnl(h) < 0).reverse().slice(0, 5);
        const bestPct = byPct.filter(h => pnlpct(h) > 0).slice(0, 5);
        const worstPct = byPct.filter(h => pnlpct(h) < 0).reverse().slice(0, 5);

        const row = h => {
            const cls = pnl(h) >= 0 ? 'text-success' : 'text-danger';
            return `<tr>
                <td><strong>${esc(h.symbol)}</strong> <span class="small text-muted">${esc(h.name || '')}</span></td>
                <td class="text-end">${anFmtEur2(hv(h))}</td>
                <td class="text-end ${cls}">${pnl(h) >= 0 ? '+' : ''}${anFmtEur2(pnl(h))}</td>
                <td class="text-end ${cls}">${anFmtPct(pnlpct(h))}</td>
            </tr>`;
        };
        const tbl = (title, rows) => `
            <div class="col-12 col-lg-6">
                <h2 class="h6 fw-semibold small text-muted text-uppercase mb-2">${title}</h2>
                <div class="table-responsive"><table class="table table-sm table-hover mb-3">
                    <thead><tr><th>Holding</th><th class="text-end">Value</th><th class="text-end">Gain/loss €</th><th class="text-end">Gain/loss %</th></tr></thead>
                    <tbody>${rows.length ? rows.map(row).join('') : '<tr><td colspan="4" class="text-center text-muted small">None.</td></tr>'}</tbody>
                </table></div>
            </div>`;

        // Realised this year (from tax estimate's per-symbol FIFO)
        const realised = (tax.realised_by_symbol || []).slice().sort((a, b) => (b.realised_eur || 0) - (a.realised_eur || 0));
        const realisedRows = realised.length ? realised.map(r => {
            const v = parseFloat(r.realised_eur || 0);
            return `<tr><td><strong>${esc(r.symbol)}</strong> <span class="small text-muted">${esc(r.name || '')}</span></td>
                <td class="text-end ${v >= 0 ? 'text-success' : 'text-danger'}">${anFmtEur2(v)}</td></tr>`;
        }).join('') : `<tr><td colspan="2" class="text-center text-muted small">No realised sales in ${year}.</td></tr>`;

        body.innerHTML = `
            <p class="text-muted small mb-3">Unrealised is mark-to-market on current holdings (EUR). Realised is locked-in FIFO gains/losses for ${year}.</p>
            ${gainSplitHtml(split && split.summary)}
            <div class="row g-3">
                ${tbl('Top unrealised winners (€)', winners)}
                ${tbl('Top unrealised losers (€)', losers)}
                ${tbl('Best performers (%)', bestPct)}
                ${tbl('Worst performers (%)', worstPct)}
            </div>
            <h2 class="h6 fw-semibold small text-muted text-uppercase mb-2">Realised gains / losses ${year}</h2>
            <div class="table-responsive" style="max-width:520px;"><table class="table table-sm table-hover mb-0">
                <thead><tr><th>Holding</th><th class="text-end">Realised €</th></tr></thead>
                <tbody>${realisedRows}</tbody>
            </table></div>`;
    } catch (err) {
        body.innerHTML = cardErrorHtml('gains and losses', err, () => loadAnalyticsGainLoss());
    }
}

let _lastTaxReport = null;
// Detailed per-lot FIFO tax report + dividend withholding for the selected year.
async function loadAnalyticsTaxReport() {
    const body = document.getElementById('anTaxReportBody');
    if (!body) return;
    const year = (document.getElementById('anTaxYear') || {}).value || new Date().getFullYear();
    body.innerHTML = '<div class="text-center text-muted py-4"><div class="spinner-border spinner-border-sm me-2"></div>Loading…</div>';
    try {
        const d = await window.apiClient.getTaxReport(year);
        _lastTaxReport = d;
        const lots = d.realised_lots || [];
        // Whether any lot has a non-EUR currency — drives whether to show native columns.
        const hasNonEur = lots.some(l => l.currency && l.currency !== 'EUR');
        const colCount = hasNonEur ? 8 : 7;

        const fmtNative = (val, ccy) => {
            const n = parseFloat(val) || 0;
            const s = n.toLocaleString(Fmt.loc(), { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            return ccy && ccy !== 'EUR' ? `${s} ${ccy}` : s;
        };

        const lotRows = lots.length ? lots.map(l => {
            const isEur = !l.currency || l.currency === 'EUR';
            const gainEur = l.gain_loss_eur != null ? l.gain_loss_eur : l.gain_loss;
            // Phone (.pfm-cardtable): holding, sale date, quantity and days
            // held left; the gain on the first line right, proceeds and cost
            // under it. The currency is already in the native figures.
            return `<tr>
                <td class="pfm-m-c1">${anHoldingHtml(l.name, l.symbol, true)}</td>
                <td class="pfm-m-c1 pfm-date" data-m-label="Sold">${Fmt.date(l.sell_date)}</td>
                <td class="text-end pfm-m-c1" data-m-label="Qty">${Fmt.num(l.quantity, 0, 4)}</td>
                ${hasNonEur ? `<td class="text-center pfm-m-hide"><span class="badge pfm-chip pfm-tag">${esc(l.currency || 'EUR')}</span></td>` : ''}
                <td class="text-end pfm-m-c2" data-m-label="Proceeds">${isEur ? anFmtEur2(l.proceeds) : `<span class="small">${fmtNative(l.proceeds, l.currency)}</span><div class="small text-muted">${anFmtEur2(l.proceeds_eur)}</div>`}</td>
                <td class="text-end pfm-m-c2" data-m-label="Cost">${isEur ? anFmtEur2(l.cost_basis) : `<span class="small">${fmtNative(l.cost_basis, l.currency)}</span><div class="small text-muted">${anFmtEur2(l.cost_basis_eur)}</div>`}</td>
                <td class="text-end pfm-m-c2 pfm-m-r1 ${{ pos: 'text-success', neg: 'text-danger' }[anSignTone(gainEur)] || ''}">${anFmtEur2(gainEur)}${!isEur ? `<div class="small">${fmtNative(l.gain_loss, l.currency)}</div>` : ''}</td>
                <td class="text-end text-muted pfm-m-c1" data-m-label="Held">${l.holding_days != null ? l.holding_days + 'd' : '—'}</td>
            </tr>`;
        }).join('') : `<tr><td colspan="${colCount}" class="text-center text-muted small">No sales realised in ${year}.</td></tr>`;

        body.innerHTML = `
            <p class="small text-muted mb-2">Every sale lot behind the realised gains at the top of the tab, for your IRPF filing. The CSV and PDF also carry the totals and the gross dividends.</p>
            <div class="row g-3 mb-3 row-cols-2 row-cols-md-4 pfm-kpi-row">
                <div class="col">${anKpiTile({ label: 'Lots sold', value: esc(String(d.lot_count ?? 0)) })}</div>
                <div class="col">${anKpiTile({ label: 'Withholding paid', sub: `dividends and interest, ${year}`, value: anFmtEur2((d.dividend_withholding_eur || 0) + (d.interest_withholding_eur || 0)),
                    help: 'Tax already withheld at source on dividends and interest this year, in EUR.' })}</div>
            </div>
            <div class="table-responsive"><table class="table table-sm table-hover mb-2 pfm-tax-table pfm-cardtable pfm-m-c2-end" style="--pfm-m-cols: minmax(0, 1fr) auto;">
                <thead><tr><th>Holding</th><th>Sold</th><th class="text-end">Qty</th>${hasNonEur ? '<th>CCY</th>' : ''}<th class="text-end">Proceeds</th><th class="text-end">Cost basis</th><th class="text-end">Gain/loss €</th><th class="text-end">Held</th></tr></thead>
                <tbody>${lotRows}</tbody>
            </table></div>
            ${d.note ? `<p class="text-muted small mb-0"><em>${esc(d.note)}</em></p>` : ''}`;
    } catch (err) {
        body.innerHTML = cardErrorHtml('the tax report', err, () => loadAnalyticsTaxReport());
    }
}

// Download the current tax report as CSV (built client-side from the JSON).
function downloadTaxReportCsv() {
    const d = _lastTaxReport;
    if (!d) { notify('Open the Tax tab first.'); return; }
    const rows = [['symbol', 'sell_date', 'quantity', 'currency', 'proceeds', 'proceeds_eur', 'cost_basis', 'cost_basis_eur', 'gain_loss', 'gain_loss_eur', 'holding_days']];
    (d.realised_lots || []).forEach(l => rows.push([
        l.symbol, l.sell_date, l.quantity, l.currency || 'EUR',
        l.proceeds, l.proceeds_eur ?? l.proceeds,
        l.cost_basis, l.cost_basis_eur ?? l.cost_basis,
        l.gain_loss, l.gain_loss_eur ?? l.gain_loss,
        l.holding_days,
    ]));
    rows.push([]);
    rows.push(['Realised gain total (EUR)', d.realised_gain_total]);
    rows.push(['Dividends gross (EUR)', d.dividends_gross_eur]);
    rows.push(['Dividend withholding (EUR)', d.dividend_withholding_eur]);
    rows.push(['Interest withholding (EUR)', d.interest_withholding_eur ?? 0]);
    const csv = '﻿' + rows.map(r => r.map(c => {
        const s = c == null ? '' : String(c);
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `tax_report_${d.year}.csv`; a.click();
    URL.revokeObjectURL(url);
}

// ── Stress test (Analytics → Risk) ──────────────────────────────────────────
// Retirement verdicts as words and chips (the retirement service's codes).
const STRESS_VERDICTS = {
    on_track: { label: 'On track', cls: 'pfm-chip-good' },
    short: { label: 'Short', cls: 'pfm-chip-warn' },
    at_risk: { label: 'At risk', cls: 'pfm-chip-bad' },
};
function _stressVerdictChip(v) {
    const m = STRESS_VERDICTS[v] || { label: String(v || 'n/a').replace(/_/g, ' '), cls: '' };
    return `<span class="badge pfm-chip pfm-tag ${m.cls}">${esc(m.label)}</span>`;
}

// Pure: the retirement line of a stress result, from the first scenario row
// on each side of retirement_after. An unchanged verdict reads "still …"
// instead of "at risk → at risk".
function stressRetirementHtml(ra) {
    if (!ra || !(ra.scenarios_before || []).length || !(ra.scenarios_after || []).length) return '';
    const b = ra.scenarios_before[0], a = ra.scenarios_after[0];
    const age = b.retirement_age != null ? ` at ${esc(String(b.retirement_age))}` : '';
    const lastsB = b.lasts_until_age, lastsA = a.lasts_until_age;
    let lasts = '';
    if (lastsA != null && lastsB != null && lastsA !== lastsB) {
        lasts = ` Money lasts until ${esc(String(lastsA))} instead of ${esc(String(lastsB))}.`;
    } else if (lastsA != null) {
        lasts = ` Money lasts until ${esc(String(lastsA))}.`;
    }
    const verdict = a.verdict === b.verdict
        ? `still ${_stressVerdictChip(a.verdict)} after the drop.`
        : `${_stressVerdictChip(b.verdict)} before the drop, ${_stressVerdictChip(a.verdict)} after it.`;
    return `<p class="small mb-3"><i class="bi bi-hourglass-split me-1 text-muted"></i>Retirement${age}: ${verdict}${lasts}</p>`;
}
window.stressRetirementHtml = stressRetirementHtml;

function stressSummaryHtml(r) {
    r = r || {};
    const eur = (v) => Fmt.amt(esc(Fmt.money(v, 'EUR', 0)));
    const pct = r.loss_pct_of_portfolio != null ? esc(Fmt.pct(r.loss_pct_of_portfolio, 1)) : '';
    const lossCell = (v) => `<td class="text-end ${anSignTone(-Math.abs(parseFloat(v) || 0)) ? 'text-danger' : ''}">${eur(v)}</td>`;
    const types = (r.by_asset_type || []).map(t => `<tr>
        <td><span class="pfm-tier-tag"><span class="pfm-swatch" style="background:${vizTypeColor(t.asset_type)};" aria-hidden="true"></span>${esc(vizTypeLabel(t.asset_type))}</span></td>
        <td class="text-end">${eur(t.value_eur)}</td>${lossCell(t.loss_eur)}<td class="text-end">${esc(Fmt.pct(t.loss_pct, 1))}</td></tr>`).join('');
    const losers = (r.top_losers || []).map(l => `<tr>
        <td><span class="pfm-trunc" title="${esc(l.name || l.symbol || '')}">${anHoldingHtml(l.name, l.symbol)}</span></td>
        ${lossCell(l.loss_eur)}<td class="text-end text-muted">${esc(Fmt.pct(l.loss_pct, 1))}</td></tr>`).join('');
    const assumed = (r.assumed_equity || []).length
        ? `<p class="small text-muted mt-2 mb-0"><i class="bi bi-exclamation-circle me-1"></i>Assumed to be all equity (no fund profile): ${(r.assumed_equity || []).map(esc).join(', ')}.</p>` : '';
    return `<div class="d-flex flex-wrap align-items-baseline mb-3" style="column-gap:1.5rem;row-gap:.25rem;">
            <div><span class="fs-4 fw-bold text-danger">−${eur(Math.abs(parseFloat(r.loss_eur) || 0))}</span> <span class="text-danger">${pct ? '−' + pct : ''}</span></div>
            <div class="small text-muted">Net worth ${eur(r.net_worth_before_eur)} → <strong class="text-body">${eur(r.net_worth_after_eur)}</strong></div>
        </div>
        ${stressRetirementHtml(r.retirement_after)}
        <div class="pfm-stress-grid">
            <div><h2 class="h6 dash-section-label">By asset type</h2>
                <div class="table-responsive"><table class="table table-sm mb-0 w-auto"><thead><tr><th>Type</th><th class="text-end">Value</th><th class="text-end">Loss</th><th class="text-end">%</th></tr></thead><tbody>${types || '<tr><td colspan="4" class="text-muted">Nothing held.</td></tr>'}</tbody></table></div></div>
            <div><h2 class="h6 dash-section-label">Top losers</h2>
                <div class="table-responsive"><table class="table table-sm mb-0 w-auto"><thead><tr><th>Holding</th><th class="text-end">Loss</th><th class="text-end">%</th></tr></thead><tbody>${losers || '<tr><td colspan="3" class="text-muted">None.</td></tr>'}</tbody></table></div></div>
        </div>${assumed}`;
}
window.stressSummaryHtml = stressSummaryHtml;

function _stressChosen() {
    try { return localStorage.getItem('pfm.stressScenario') || ''; } catch (e) { return ''; }
}

async function runShockStress() {
    const body = document.getElementById('anShockBody');
    const sel = document.getElementById('anShockSelect');
    if (!body || !sel || !sel.value) return;
    try { localStorage.setItem('pfm.stressScenario', sel.value); } catch (e) { /* storage unavailable */ }
    body.innerHTML = '<div class="text-center text-muted py-4"><div class="spinner-border spinner-border-sm me-2" role="status"></div>Loading…</div>';
    try {
        const r = await window.apiClient.getStressShock(sel.value);
        const desc = (sel._scen || {})[sel.value];
        body.innerHTML = (desc ? `<p class="small text-muted">${esc(desc)}</p>` : '') + stressSummaryHtml(r);
    } catch (err) {
        body.innerHTML = cardErrorHtml('the stress test', err, () => runShockStress(), { verb: 'run' });
    }
}

async function loadStressCard() {
    const sel = document.getElementById('anShockSelect');
    const body = document.getElementById('anShockBody');
    if (!sel || !body) return;
    const help = document.getElementById('anShockHelp');
    if (help) help.setAttribute('title', (window.METRIC_HELP || {}).stressTest || '');
    try {
        if (!sel.options.length) {
            const d = await window.apiClient.getStressScenarios();
            const list = d.scenarios || [];
            sel._scen = {};
            sel.innerHTML = list.map(s => { sel._scen[s.name] = s.description || ''; return `<option value="${esc(s.name)}">${esc(s.label || s.name)}</option>`; }).join('');
            const chosen = _stressChosen();
            if (chosen && list.some(s => s.name === chosen)) sel.value = chosen;
            sel.addEventListener('change', runShockStress);
        }
        await runShockStress();
    } catch (err) {
        body.innerHTML = cardErrorHtml('stress scenarios', err, () => loadStressCard());
    }
    initTooltips();
}
window.loadStressCard = loadStressCard;

// Year-end tax planner extras: deadline, carry-forward and base lines.
function taxDeadlineHtml(opt) {
    opt = opt || {};
    const out = [];
    const dl = opt.deadline;
    if (dl && dl.days_left != null) {
        const d = parseInt(dl.days_left, 10);
        const cls = d <= 30 ? 'text-danger' : 'text-body';
        out.push(`<p class="small mb-1"><i class="bi bi-calendar-event me-1"></i><strong class="${cls}">${esc(String(d))} ${d === 1 ? 'day' : 'days'}</strong> to ${esc(Fmt.date(dl.date) || 'year end')} to realise losses.</p>`);
    }
    const cf = opt.carry_forward;
    if (cf && parseFloat(cf.total_eur)) {
        const years = Object.keys(cf.by_year || {}).sort().map(y => `${esc(y)}: ${anFmtEur2(cf.by_year[y])}`).join(', ');
        out.push(`<p class="small mb-1"><i class="bi bi-arrow-return-right me-1"></i>Loss carry-forward: <strong>${anFmtEur2(cf.total_eur)}</strong>${years ? ` <span class="text-muted">(${years})</span>` : ''}.</p>`);
    }
    if (opt.base_after_carry_forward_eur != null) {
        out.push(`<p class="small mb-1">Taxable base after carry-forward: <strong>${anFmtEur2(opt.base_after_carry_forward_eur)}</strong>.</p>`);
    }
    return out.join('');
}
window.taxDeadlineHtml = taxDeadlineHtml;

// Candidate row: loss, last buy, tax saved, status (2-month rule marker).
function taxCandidateRowHtml(c, blockedMap) {
    const blocked = (blockedMap || {})[String(c.symbol).toUpperCase()];
    let status;
    if (blocked) {
        status = `<span class="badge pfm-chip pfm-tag pfm-chip-warn">Blocked by the 2-month rule${blocked.until ? ' until ' + esc(Fmt.date(blocked.until)) : ''}</span>`;
    } else if (c.wash_sale_risk) {
        status = '<span class="badge pfm-chip pfm-tag pfm-chip-warn" title="Bought in the last 60 days: Spain disallows the loss within 2 months">2-month rule</span>';
    } else {
        status = `<span class="badge pfm-chip pfm-tag pfm-chip-good">Harvestable</span>${c.can_harvest_until ? ` <span class="small text-muted">until ${esc(Fmt.date(c.can_harvest_until))}</span>` : ''}`;
    }
    return `<tr class="${blocked || c.wash_sale_risk ? 'text-muted' : ''}">
        <td class="pfm-m-c1">${anHoldingHtml(c.name, c.symbol, true)}</td>
        <td class="text-end text-danger pfm-m-c2">${anFmtEur2(c.unrealised_loss_eur)}</td>
        <td class="text-end pfm-m-c2 ${blocked || c.wash_sale_risk || !(parseFloat(c.tax_saved_eur) > 0) ? '' : 'text-success'}"><span class="d-sm-none text-muted small">saves </span>${c.tax_saved_eur != null ? anFmtEur2(c.tax_saved_eur) : '—'}</td>
        <td class="pfm-m-c1 pfm-m-meta pfm-date"><span class="d-sm-none">Last buy </span>${c.last_buy ? esc(Fmt.date(c.last_buy)) : '—'}</td>
        <td class="pfm-m-c1">${status}</td></tr>`;
}
window.taxCandidateRowHtml = taxCandidateRowHtml;

// Year-end tax optimizer: current vs after-harvest tax + candidate list.
async function loadTaxOptimizer() {
    const body = document.getElementById('anTaxOptimizerBody');
    if (!body) return;
    const year = (document.getElementById('anTaxYear') || {}).value || new Date().getFullYear();
    body.innerHTML = '<div class="text-center text-muted py-4"><div class="spinner-border spinner-border-sm me-2"></div>Loading…</div>';
    try {
        const d = await window.apiClient.getTaxOptimizer(year);
        const saved = d.estimated_tax_saved_eur || 0;
        const cands = d.candidates || [];
        const blockedMap = {};
        (d.wash_blocked || []).forEach(w => { blockedMap[String(w.symbol).toUpperCase()] = w; });
        const rows = cands.length ? cands.map(c => taxCandidateRowHtml(c, blockedMap)).join('')
            : '<tr><td colspan="5" class="text-center text-muted small">No positions at a loss to harvest.</td></tr>';
        body.innerHTML = `
            <p class="small text-muted mb-2">Starts from the realised gains, dividends and interest at the top of the tab.</p>
            <div class="row g-3 mb-3 row-cols-2 pfm-kpi-row">
                <div class="col">${anKpiTile({ label: 'Harvestable losses', value: anFmtEur2(d.harvestable_loss_eur), tone: anSignTone(d.harvestable_loss_eur) ? 'neg' : '',
                    help: 'Sum of losses you can still harvest this year (excludes positions bought in the last 60 days).' })}</div>
                <div class="col">${anKpiTile({ label: 'Est. tax saved', value: anFmtEur2(saved), tone: saved > 0.005 ? 'pos' : '',
                    help: 'IRPF you would save by selling every harvestable position at a loss before year end.' })}</div>
            </div>
            ${taxDeadlineHtml(d)}
            <p class="small mb-3">Estimated IRPF now: <strong>${anFmtEur2(d.estimated_tax_now_eur)}</strong> → after harvesting eligible losses: <strong>${anFmtEur2(d.estimated_tax_after_harvest_eur)}</strong>.</p>
            <div class="table-responsive">
                <table class="table table-sm table-hover mb-2 pfm-tax-table pfm-cardtable pfm-m-c2-end" style="--pfm-m-cols: minmax(0, 1fr) auto;">
                    <thead><tr><th>Position</th><th class="text-end">Unrealised loss</th><th class="text-end" data-bs-toggle="tooltip" title="Marginal IRPF saved by selling this position at a loss">Tax saved</th><th>Last buy</th><th>Status</th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
            ${d.note ? `<p class="text-muted small mb-0"><em>${esc(d.note)}</em></p>` : ''}
            ${(d.notes || []).map(n => `<p class="text-muted small mb-0">${esc(n)}</p>`).join('')}`;
        initTooltips();
    } catch (err) {
        body.innerHTML = cardErrorHtml('the tax optimizer', err, () => loadTaxOptimizer());
    }
}

// ── Assets abroad (Modelo 720 / 721) ─────────────────────────────────────────
// What the server's verdict reads as, and its tag tone. Filing is an
// obligation with a deadline, so "file" is the alarm tone; "incomplete" is a
// caution; "no need" is a plain fact.
const FOREIGN_VERDICTS = {
    file: { label: f => `File Modelo ${f}`, tone: 'bad' },
    refile: { label: f => `File Modelo ${f} again`, tone: 'bad' },
    incomplete: { label: () => 'Incomplete', tone: 'warn' },
    no_need: { label: () => 'No need to file', tone: '' },
};

// The card's view of GET /analytics/foreign-assets. Pure.
function foreignAssetsModel(d) {
    const data = d || {};
    const provisional = !!data.provisional;
    const blocks = (data.blocks || []).map(b => {
        const v = FOREIGN_VERDICTS[b.verdict] || FOREIGN_VERDICTS.no_need;
        const due = b.verdict === 'file' || b.verdict === 'refile';
        const filed = !!b.declared;
        return {
            key: b.key,
            form: b.form,
            title: b.label,
            verdictLabel: filed ? 'Filed' : v.label(b.form),
            verdictTone: filed ? 'good' : v.tone,
            valueEur: b.value_eur,
            q4Eur: b.q4_average_eur == null ? null : b.q4_average_eur,
            reason: b.reason || '',
            rows: b.rows || [],
            declared: b.declared || null,
            lastDeclared: b.last_declared || null,
            canRecord: due && !filed && !provisional,
            canUndo: filed,
        };
    });
    return {
        year: data.year,
        asOf: data.as_of,
        provisional,
        dueNowYear: data.due_now_year || null,
        deadline: data.deadline || null,
        blocks,
        unclassified: data.unclassified || [],
        notCovered: data.not_covered || [],
        warnings: data.warnings || [],
        note: data.note || '',
    };
}
window.foreignAssetsModel = foreignAssetsModel;

// One holding or account behind a block. Pure.
function foreignAssetRowHtml(r) {
    const what = r.kind === 'bank_account' ? 'Bank account' : r.kind === 'broker_cash' ? 'Cash' : (r.name || r.symbol || '');
    const id = r.isin || (r.kind === 'position' ? r.symbol : '') || '';
    const qty = r.quantity == null ? '' : Fmt.num(r.quantity, 0, 6);
    const value = r.value_eur == null ? '<span class="text-muted">No price</span>' : anFmtEur2(r.value_eur);
    const stale = r.stale_price && r.price_date ? `<div class="small text-muted">${r.kind === 'position' ? 'Price' : 'Balance'} of ${Fmt.date(r.price_date)}</div>` : '';
    const q4 = r.q4_average_eur != null && r.kind !== 'position' ? `<div class="small text-muted">Q4 average ${anFmtEur2(r.q4_average_eur)}</div>` : '';
    return `<tr>
        <td>${esc(what)}${id ? `<div class="small text-muted">${esc(id)}</div>` : ''}</td>
        <td>${esc(r.custodian || '')}<div class="small text-muted">${esc(r.country || '')}</div></td>
        <td class="text-end">${qty}</td>
        <td class="text-end">${value}${stale}${q4}</td>
    </tr>`;
}

// One block: name, verdict tag, figures, the server's reason, its rows. Pure.
function foreignAssetBlockHtml(b, year) {
    const figures = [`Value ${anFmtEur2(b.valueEur)}`];
    if (b.q4Eur != null) figures.push(`Q4 average ${anFmtEur2(b.q4Eur)}`);
    if (b.declared) figures.push(`declared ${anFmtEur2(b.declared.value_eur)}${b.declared.filed_on ? ` on ${Fmt.date(b.declared.filed_on)}` : ''}`);
    const action = b.canRecord
        ? `<button type="button" class="btn btn-sm btn-outline-secondary" onclick="recordForeignDeclaration(${Number(year)}, '${esc(b.key)}')">I filed this</button>`
        : b.canUndo
            ? `<button type="button" class="btn btn-sm btn-link p-0" onclick="undoForeignDeclaration(${Number(year)}, '${esc(b.key)}')">Not filed after all</button>`
            : '';
    const rows = b.rows.length ? `<details class="small mt-2">
            <summary class="fw-semibold">${b.rows.length} ${b.rows.length === 1 ? 'row' : 'rows'} to declare</summary>
            <div class="table-responsive mt-2">
                <table class="table table-sm mb-0">
                    <thead><tr><th>Holding</th><th>Held at</th><th class="text-end">Quantity</th><th class="text-end">Value</th></tr></thead>
                    <tbody>${b.rows.map(foreignAssetRowHtml).join('')}</tbody>
                </table>
            </div>
        </details>` : '';
    return `<div class="py-3 border-top" data-foreign-block="${esc(b.key)}">
        <div class="d-flex flex-wrap align-items-center gap-2">
            <span class="fw-semibold">${esc(b.title)}</span>
            <span class="small text-muted">Modelo ${esc(b.form)}</span>
            ${pfmTag(b.verdictLabel, b.verdictTone)}
            <span class="ms-auto">${action}</span>
        </div>
        <div class="small mt-1">${figures.join(' · ')}</div>
        <div class="small text-muted">${serverTextHtml(b.reason)}</div>
        ${rows}
    </div>`;
}

// The whole card body. Pure.
function foreignAssetsCardHtml(d) {
    const m = foreignAssetsModel(d);
    const nothing = !m.unclassified.length && m.blocks.every(b => !b.rows.length);
    const when = m.provisional
        ? `Position so far, on ${Fmt.date(m.asOf)}. The figures that count are those of 31 December.`
        : `Position on ${Fmt.date(m.asOf)}. File between ${Fmt.date(m.deadline ? m.deadline.from : '')} and ${Fmt.date(m.deadline ? m.deadline.to : '')}.`;
    const unclassified = m.unclassified.length ? `<div class="small mt-3" data-testid="foreignUnclassified">
            <span class="fw-semibold">Country not set:</span>
            ${m.unclassified.map(u => esc(u.name) + (u.suggested_country ? ` (probably ${esc(u.suggested_country)})` : '')).join(', ')}.
            <a href="#" onclick="window.navigationManager.showPage('portfolios'); return false;">Set where each is held</a> to complete the check.
        </div>` : '';
    const notCovered = m.notCovered.length ? `<p class="small text-muted mt-3 mb-0">Not covered (manual net-worth lines carry no country): ${m.notCovered.map(n => esc(n.name)).join(', ')}.</p>` : '';
    const warnings = m.warnings.map(x => `<p class="small text-muted mb-0">${serverTextHtml(x)}</p>`).join('');
    const body = nothing
        ? '<p class="small mb-0">Nothing is recorded as held outside Spain. Set the country on a broker or account that is.</p>'
        : m.blocks.map(b => foreignAssetBlockHtml(b, m.year)).join('');
    // In the filing window the selector may show another year than the one due.
    const dueNow = m.dueNowYear && m.dueNowYear !== m.year
        ? `<p class="small mb-2">The return due now is for ${Number(m.dueNowYear)}. <a href="#" onclick="showForeignAssetsYear(${Number(m.dueNowYear)}); return false;">Show ${Number(m.dueNowYear)}</a></p>`
        : '';
    return `<div data-testid="foreignAssets">
        ${dueNow}
        <p class="small text-muted mb-2">${when}</p>
        ${body}
        ${unclassified}
        ${warnings ? `<div class="mt-3">${warnings}</div>` : ''}
        ${notCovered}
        ${m.note ? `<p class="text-muted small mt-3 mb-0"><em>${esc(m.note)}</em></p>` : ''}
    </div>`;
}
window.foreignAssetsCardHtml = foreignAssetsCardHtml;

let _foreignAssetsData = null;

async function loadForeignAssets() {
    const body = document.getElementById('anForeignAssetsBody');
    if (!body) return;
    const year = (document.getElementById('anTaxYear') || {}).value || new Date().getFullYear();
    body.innerHTML = '<div class="text-center text-muted py-4"><div class="spinner-border spinner-border-sm me-2"></div>Loading…</div>';
    try {
        _foreignAssetsData = await window.apiClient.getForeignAssets(year);
        body.innerHTML = foreignAssetsCardHtml(_foreignAssetsData);
        initTooltips();
    } catch (err) {
        body.innerHTML = cardErrorHtml('the assets abroad check', err, () => loadForeignAssets());
    }
}
window.loadForeignAssets = loadForeignAssets;

// Switch the Tax tab to a year (the selector drives every card on the tab).
window.showForeignAssetsYear = function(year) {
    const sel = document.getElementById('anTaxYear');
    if (!sel) return;
    sel.value = String(year);
    sel.dispatchEvent(new Event('change'));
};

// Record a block as filed with the value the card shows (the Q4 average when
// that is what passed the threshold).
window.recordForeignDeclaration = async function(year, key) {
    const block = ((_foreignAssetsData || {}).blocks || []).find(b => b.key === key);
    if (!block) return;
    const value = Math.max(block.value_eur || 0, block.q4_average_eur || 0);
    const ok = await confirmDialog({
        title: `Modelo ${block.form} filed?`,
        message: `Record ${Fmt.money(value, 'EUR')} as declared for ${block.label.toLowerCase()} in ${year}. Later years are compared with it: a new filing is only due when the value has grown by more than ${Fmt.money(block.refile_increase_eur, 'EUR', 0)}.`,
        confirmLabel: 'Record as filed',
    });
    if (!ok) return;
    try {
        await window.apiClient.saveForeignDeclaration(year, key, { value_eur: value, filed_on: new Date().toISOString().slice(0, 10) });
        notify(`Recorded as filed for ${year}.`, 'success');
        loadForeignAssets();
    } catch (err) {
        notify('Could not record the filing: ' + errText(err));
    }
};

window.undoForeignDeclaration = async function(year, key) {
    try {
        await window.apiClient.deleteForeignDeclaration(year, key);
        notify('Filing record removed.');
        loadForeignAssets();
    } catch (err) {
        notify('Could not remove the filing record: ' + errText(err));
    }
};

// Region keys as the API returns them, and how they read in the UI.
const REGION_LABELS = {
    north_america: 'North America',
    europe_ex_uk: 'Europe ex-UK',
    uk: 'United Kingdom',
    japan: 'Japan',
    pacific_ex_japan: 'Pacific ex-Japan',
    emerging: 'Emerging Markets',
    unknown: 'Unclassified'
};

function regionLabel(key) {
    return REGION_LABELS[key] || key;
}

function overlapGroupLabel(kind) {
    return {
        consolidation_candidate: 'Consolidation candidate',
        similar: 'Similar exposure',
        informational: 'Nested (informational)'
    }[kind] || kind;
}

// Form inputs are percentages; the API stores fractions.
function normalizeWeights(map) {
    const out = {};
    Object.entries(map || {}).forEach(([key, raw]) => {
        const value = parseFloat(raw);
        if (!isFinite(value) || value === 0) return;
        out[key] = Math.round(value) / 100;
    });
    return out;
}

// Mirrors the server's validate_profile so the form fails before the request.
function fundProfileValidate(profile) {
    const problems = [];
    const sum = (map) => Object.values(map || {}).reduce((a, b) => a + parseFloat(b || 0), 0);
    const regions = profile.regions || {};
    if (!Object.keys(regions).length || Math.abs(sum(regions) - 1) >= 0.005) {
        problems.push(`Region weights must total 100% (currently ${(sum(regions) * 100).toFixed(1)}%).`);
    }
    const classes = profile.asset_class || {};
    if (!Object.keys(classes).length || Math.abs(sum(classes) - 1) >= 0.005) {
        problems.push(`Asset class weights must total 100% (currently ${(sum(classes) * 100).toFixed(1)}%).`);
    }
    const sectors = profile.sectors || {};
    if (Object.keys(sectors).length && Math.abs(sum(sectors) - 1) >= 0.005) {
        problems.push(`Sector weights must total 100% or be left empty (currently ${(sum(sectors) * 100).toFixed(1)}%).`);
    }
    const ter = profile.ongoing_charges_pct;
    if (ter != null && (!(ter >= 0) || ter > 10)) {
        problems.push('Ongoing charges (TER) must be between 0% and 10% (or left empty).');
    }
    return problems;
}

// "Ongoing charges" card of the Fees tab. `oc` is the ongoing_charges block
// of GET /analytics/fees.
function ongoingChargesHtml(oc) {
    if (!oc || !oc.fund_value_eur) return '';
    // help_text.js is not loaded by the DOM-free tests.
    const help = typeof METRIC_HELP === 'undefined' ? {} : METRIC_HELP;
    const hasTer = oc.weighted_avg_pct != null;
    const proj = (oc.projection || []).map(p => `
        <tr>
            <td>${p.years} years</td>
            <td class="text-end">${anFmtEur(p.cost_eur)}</td>
            <td class="text-end">${parseFloat(p.riy_pct).toFixed(2)}%</td>
        </tr>`).join('');
    const uncovered = (oc.uncovered || []).map(f => `
        <li>
            <a href="#" onclick="event.preventDefault();openFundProfileModal(${Number(f.asset_id)}, '${esc(String(f.symbol)).replace(/'/g, '&#39;')}', '${esc(String(f.name || '')).replace(/'/g, '&#39;')}')">${esc(f.name || f.symbol)}</a>
            <span class="text-muted">${anFmtEur(f.value_eur)}</span>
        </li>`).join('');
    return `
        <h2 class="h6 fw-semibold small text-muted text-uppercase mt-4 mb-2">Ongoing charges (TER)</h2>
        <div class="row g-3 mb-3">
            <div class="col-6 col-md-3">
                <div class="border rounded p-3 h-100">
                    <div class="small text-muted mb-1" data-bs-toggle="tooltip" title="${help.ongoingCharges || ''}">Weighted TER</div>
                    <div class="fs-5 fw-bold">${hasTer ? parseFloat(oc.weighted_avg_pct).toFixed(2) + '%' : '—'}</div>
                </div>
            </div>
            <div class="col-6 col-md-3">
                <div class="border rounded p-3 h-100">
                    <div class="small text-muted mb-1">Cost per year</div>
                    <div class="fs-5 fw-bold text-warning">${hasTer ? anFmtEur(oc.annual_cost_eur) : '—'}</div>
                </div>
            </div>
            <div class="col-6 col-md-3">
                <div class="border rounded p-3 h-100">
                    <div class="small text-muted mb-1">Funds with a TER</div>
                    <div class="fs-5 fw-bold">${anFmtEur(oc.covered_value_eur)} <span class="small text-muted fw-normal">of ${anFmtEur(oc.fund_value_eur)}</span></div>
                </div>
            </div>
        </div>
        ${proj ? `
        <div class="table-responsive">
            <table class="table table-sm mb-1">
                <thead>
                    <tr>
                        <th>Horizon</th>
                        <th class="text-end">Cost of charges</th>
                        <th class="text-end" data-bs-toggle="tooltip" title="${help.reductionInYield || ''}">Reduction in yield / yr</th>
                    </tr>
                </thead>
                <tbody>${proj}</tbody>
            </table>
        </div>
        <div class="small text-muted mb-2">Assuming ${parseFloat(oc.assumed_gross_return_pct).toFixed(1)}% gross return a year, on today's value, with no new money.</div>` : ''}
        ${uncovered ? `
        <div class="small mb-1">No TER set for these funds (click to set it in the fund profile):</div>
        <ul class="small mb-0">${uncovered}</ul>` : ''}`;
}

window.regionLabel = regionLabel;
window.ongoingChargesHtml = ongoingChargesHtml;
window.overlapGroupLabel = overlapGroupLabel;
window.normalizeWeights = normalizeWeights;
window.fundProfileValidate = fundProfileValidate;

// by_region_equity keys are region codes; the bars want display labels.
function _labelRegions(map) {
    const out = {};
    Object.entries(map || {}).forEach(([key, pct]) => { out[regionLabel(key)] = pct; });
    return out;
}

// Coverage is stated before any breakdown, but the calm state is defined by
// whether anything is actionable (unprofiled/stale funds), not by hitting a
// percentage threshold — classified_pct can sit below 100% forever with
// nothing left to fix, since direct holdings with no country in our data
// (e.g. the synthetic P2P line, bond ISINs) land in region "unknown" by
// design and are not a fund-coverage gap. See "Fund look-through" in
// CLAUDE.md.
function renderCoverageBanner(coverage) {
    if (!coverage) return '';
    const pct = parseFloat(coverage.classified_pct || 0);
    const unprofiled = coverage.unprofiled || [];
    const stale = coverage.stale_profiles || [];
    if (!unprofiled.length && !stale.length) {
        return `<div class="small text-muted mb-3">
            <i class="bi bi-check2 me-1"></i>All held funds have a look-through profile. ${pct.toFixed(0)}% of value classified by region,
            ${parseFloat(coverage.sector_classified_pct || 0).toFixed(0)}% by sector — the remainder is
            holdings with no region in our data, such as direct bonds.
        </div>`;
    }
    const links = unprofiled.map(f => `
        <a href="#" class="fp-open" data-asset="${esc(f.asset_id)}" data-symbol="${esc(f.symbol)}"
           data-name="${esc(f.name || f.symbol)}">${esc(f.name || f.symbol)}</a>
        <span class="text-muted">(${Fmt.money(f.value_eur, 'EUR', 0)})</span>`).join(', ');
    const staleLinks = stale.map(f => `
        <a href="#" class="fp-open" data-asset="${esc(f.asset_id)}" data-symbol="${esc(f.symbol)}"
           data-name="${esc(f.name || f.symbol)}">${esc(f.name || f.symbol)}</a>
        <span class="text-muted">(as of ${esc(f.as_of || '—')})</span>`).join(', ');
    return `<div class="border rounded py-2 px-3 small mb-3">
        <span class="badge pfm-chip pfm-tag pfm-chip-warn me-1">Incomplete</span>
        <strong>${pct.toFixed(0)}% of value classified</strong> by region,
        ${parseFloat(coverage.sector_classified_pct || 0).toFixed(0)}% by sector.
        ${unprofiled.length ? `<div class="mt-1">No look-through profile: ${links}</div>` : ''}
        ${stale.length ? `<div class="mt-1">Profile over a year old: ${staleLinks}</div>` : ''}
    </div>`;
}

function renderOverlapCard(groups) {
    if (!groups || !groups.length) return '';
    const primary = groups.filter(g => g.kind !== 'informational');
    const nested = groups.filter(g => g.kind === 'informational');
    const row = (g) => `
        <div class="border rounded p-2 mb-2">
            <div class="d-flex justify-content-between align-items-start gap-2">
                <div>
                    <span class="badge pfm-chip pfm-tag${g.kind === 'consolidation_candidate' ? ' pfm-chip-warn' : ''} me-1">${esc(overlapGroupLabel(g.kind))}</span>
                    ${g.members.map(m => `<a href="#" class="fp-open" data-asset="${esc(m.asset_id)}" data-symbol="${esc(m.symbol)}" data-name="${esc(m.name)}">${esc(m.name)}</a> <span class="text-muted small">(${esc(m.portfolio_name)})</span>`).join(' + ')}
                    <div class="small text-muted">${esc(g.reason)}${g.transferable ? ' Both are funds, so a traspaso can merge them without realising a gain.' : ''}</div>
                </div>
                <div class="text-nowrap small fw-semibold">${g.combined_pct.toFixed(1)}%</div>
            </div>
        </div>`;
    return `
        <h2 class="h6 fw-semibold small text-muted text-uppercase mt-4 mb-2">Funds holding the same exposure</h2>
        ${primary.map(row).join('')}
        ${nested.length ? `
            <button class="btn btn-sm btn-link p-0" type="button" data-bs-toggle="collapse" data-bs-target="#anOverlapNested">
                Show ${nested.length} nested holding${nested.length > 1 ? 's' : ''} (informational)
            </button>
            <div class="collapse mt-2" id="anOverlapNested">${nested.map(row).join('')}</div>` : ''}`;
}

// Wire the two "Load diversification" triggers (header + inline) once.
function _wireDiversificationButtons() {
    const btn = document.getElementById('anDiversificationBtn');
    const inline = document.getElementById('anDiversificationLoadInline');
    if (btn && !btn.dataset.wired) {
        btn.dataset.wired = '1';
        btn.addEventListener('click', () => loadAnalyticsDiversification());
    }
    if (inline && !inline.dataset.wired) {
        inline.dataset.wired = '1';
        inline.addEventListener('click', () => loadAnalyticsDiversification());
    }
}

// e) Diversification & concentration section
async function loadAnalyticsDiversification() {
    const body = document.getElementById('anDiversificationBody');
    if (!body) return;
    body.innerHTML = `
        <div class="text-center text-muted py-4">
            <div class="spinner-border spinner-border-sm me-2" role="status"></div>
            Loading diversification (fetching sector / country data, may take a few seconds)…
        </div>`;
    try {
        const d = await window.apiClient.getDiversification();
        const hhi = parseFloat(d.concentration_hhi || 0);
        // HHI > 2500 = concentrated, < 1500 = diversified, otherwise moderate
        let hhiLabel, hhiCls;
        if (hhi >= 2500) { hhiLabel = 'Concentrated'; hhiCls = 'pfm-chip-bad'; }
        else if (hhi < 1500) { hhiLabel = 'Diversified'; hhiCls = 'pfm-chip-good'; }
        else { hhiLabel = 'Moderate'; hhiCls = 'pfm-chip-warn'; }
        const largest = parseFloat(d.largest_position_pct || 0);

        const blocks = [
            { title: 'By asset class', data: d.by_asset_class, upper: true },
            { title: 'By region (equity)', data: _labelRegions(d.by_region_equity), upper: false },
            { title: 'By sector', data: d.by_sector, upper: false },
            { title: 'By currency exposure (approximate)', data: d.by_currency_exposure, upper: true },
            { title: 'By asset type', data: d.by_asset_type, upper: true },
            { title: 'By country (direct)', data: d.by_country, upper: false }
        ];
        const cols = blocks.map(b => `
            <div class="col-12 col-md-6 col-lg-3">
                <h2 class="h6 fw-semibold small text-muted text-uppercase mb-2">${b.title}</h2>
                ${renderDiversificationBars(b.data, b.upper)}
            </div>`).join('');

        // Fetched alongside the main call so a failure here degrades to a
        // note instead of blanking the whole diversification section.
        let overlapHtml = '';
        try {
            const overlap = await window.apiClient.getFundOverlap();
            overlapHtml = renderOverlapCard(overlap.groups);
        } catch (err) {
            overlapHtml = `<div class="text-muted small mt-3">Fund overlap unavailable: ${esc(err.message)}</div>`;
        }

        body.innerHTML = `
            ${renderCoverageBanner(d.coverage)}
            <div class="row g-3 mb-3">
                <div class="col-6 col-md-4">
                    <div class="border rounded p-3 h-100">
                        <div class="small text-muted mb-1">Total value</div>
                        <div class="fs-5 fw-bold">${anFmtEur(d.total_value_eur)}</div>
                    </div>
                </div>
                <div class="col-6 col-md-4">
                    <div class="border rounded p-3 h-100">
                        <div class="small text-muted mb-1" data-bs-toggle="tooltip" title="${METRIC_HELP.hhi}">Concentration (HHI)</div>
                        <div class="fs-5 fw-bold">${hhi.toFixed(0)} <span class="badge pfm-chip pfm-tag ${hhiCls} align-middle">${hhiLabel}</span></div>
                    </div>
                </div>
                <div class="col-6 col-md-4">
                    <div class="border rounded p-3 h-100">
                        <div class="small text-muted mb-1" data-bs-toggle="tooltip" title="Your single biggest holding as a share of total portfolio value — a quick read on single-name risk.">Largest holding</div>
                        <div class="fs-5 fw-bold">${largest.toFixed(1)}%</div>
                        ${d.largest_position_symbol ? `<div class="small text-muted text-truncate" title="${esc(d.largest_position_name || d.largest_position_symbol)}">${esc(d.largest_position_name || d.largest_position_symbol)}${d.largest_position_name && d.largest_position_name !== d.largest_position_symbol ? ' · ' + esc(d.largest_position_symbol) : ''}</div>` : ''}
                    </div>
                </div>
            </div>
            <p class="text-muted small mb-3">${METRIC_HELP.diversification}</p>
            <div class="row g-4">${cols}</div>
            ${overlapHtml}`;

        body.querySelectorAll('.fp-open').forEach(a => {
            a.addEventListener('click', (e) => {
                e.preventDefault();
                window.openFundProfileModal(
                    parseInt(a.dataset.asset, 10), a.dataset.symbol, a.dataset.name);
            });
        });
    } catch (err) {
        body.innerHTML = cardErrorHtml('diversification', err, () => loadAnalyticsDiversification());
    }
    initTooltips();
}

// Render a labelled list of horizontal progress bars from a {label: pct} map
// Share bars: every bar is the same quantity (share of portfolio), so one
// hue encodes it — the old per-rank rainbow implied categories meant
// something across blocks when they didn't.
function renderDiversificationBars(map, upper) {
    const entries = Object.entries(map || {})
        .map(([k, v]) => [k, parseFloat(v || 0)])
        .sort((a, b) => b[1] - a[1]);
    if (!entries.length) {
        return '<p class="text-muted small mb-0">No data.</p>';
    }
    return entries.map(([label, pct]) => {
        const shown = upper ? String(label).toUpperCase() : String(label);
        const tip = chartTipHtml(shown, [{ label: 'Share', value: pct.toFixed(2) + '%', color: 'var(--viz-1)' }]);
        return `
            <div class="mb-2" data-chart-tip="${esc(tip)}">
                <div class="d-flex justify-content-between small mb-1">
                    <span class="text-truncate" style="max-width:70%;">${esc(shown)}</span>
                    <span class="text-muted font-tabular">${pct.toFixed(1)}%</span>
                </div>
                <div class="progress" style="height:6px;">
                    <div class="progress-bar" role="progressbar" style="width:${Math.min(100, pct).toFixed(1)}%;background:var(--viz-1);"></div>
                </div>
            </div>`;
    }).join('');
}

const FP_REGION_KEYS = ['north_america', 'europe_ex_uk', 'uk', 'japan', 'pacific_ex_japan', 'emerging'];
const FP_CLASS_KEYS = ['equity', 'bond', 'cash', 'other'];

function _fpWeightRows(containerId, keys, weights, labelFn) {
    const container = document.getElementById(containerId);
    container.innerHTML = keys.map(key => `
        <div class="d-flex align-items-center gap-2 mb-1">
            <label class="small flex-grow-1">${esc(labelFn(key))}</label>
            <input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="pct" data-min="0" data-max="100" class="form-control form-control-sm fp-weight"
                   style="max-width:6rem" data-key="${key}" value="${((weights[key] || 0) * 100).toFixed(1)}">
        </div>`).join('');
}

function _fpCollect(containerId) {
    const map = {};
    document.getElementById(containerId).querySelectorAll('.fp-weight').forEach(input => {
        map[input.dataset.key] = parseFloat(input.value || 0);
    });
    return normalizeWeights(map);
}

// Sectors come from Yahoo Finance and are shown read-only: hand-entering a
// sector split is busywork, and an empty one is honest about a failed fetch.
function _fpRenderSectors(sectors) {
    const entries = Object.entries(sectors || {});
    document.getElementById('fpSectors').innerHTML = entries.length
        ? entries.map(([k, v]) => `${esc(k)} ${(v * 100).toFixed(1)}%`).join(' · ')
        : 'No sector data (normal for a bond fund, or Yahoo Finance had none).';
}

window.openFundProfileModal = async function (assetId, symbol, name) {
    const modal = new bootstrap.Modal(document.getElementById('fpModal'));
    document.getElementById('fpModalTitle').textContent = `${name || symbol} — fund profile`;
    document.getElementById('fpProblems').textContent = '';
    let sectors = {};

    const { benchmarks } = await window.apiClient.getBenchmarks();
    document.getElementById('fpBenchmark').innerHTML =
        '<option value="">(none — no index)</option>' +
        benchmarks.map(b => `<option value="${esc(b.key)}">${esc(b.label)}</option>`).join('');

    const profile = await window.apiClient.getFundProfile(assetId);
    document.getElementById('fpBenchmark').value = (profile && profile.benchmark_key) || '';
    document.getElementById('fpAsOf').value = (profile && profile.as_of) || new Date().toISOString().slice(0, 10);
    document.getElementById('fpHedged').checked = !!(profile && profile.currency_hedged);
    const ter = profile && profile.ongoing_charges_pct;
    document.getElementById('fpTer').value = ter == null ? '' : ter;
    _fpWeightRows('fpRegions', FP_REGION_KEYS, (profile && profile.regions) || {}, regionLabel);
    _fpWeightRows('fpAssetClass', FP_CLASS_KEYS, (profile && profile.asset_class) || {}, k => k);
    sectors = (profile && profile.sectors) || {};
    _fpRenderSectors(sectors);

    document.getElementById('fpRefreshBtn').onclick = async () => {
        const key = document.getElementById('fpBenchmark').value;
        if (!key) { document.getElementById('fpProblems').textContent = 'Pick a benchmark first.'; return; }
        try {
            let filled;
            try {
                // Never force on the first attempt: a hand-edited profile
                // (source='manual') must not be clobbered by a stray click.
                filled = await window.apiClient.refreshFundProfile(assetId, key, false);
            } catch (err) {
                if (err.status !== 409) throw err;
                const proceed = await confirmDialog({
                    title: 'Overwrite hand-edited profile?',
                    message: 'This fund has a hand-edited profile. Replacing it with benchmark data overwrites your edits, including any currency-hedged flag.',
                    confirmLabel: 'Overwrite with benchmark',
                    danger: true,
                });
                if (!proceed) { document.getElementById('fpProblems').textContent = ''; return; }
                filled = await window.apiClient.refreshFundProfile(assetId, key, true);
            }
            _fpWeightRows('fpRegions', FP_REGION_KEYS, filled.regions, regionLabel);
            _fpWeightRows('fpAssetClass', FP_CLASS_KEYS, filled.asset_class, k => k);
            sectors = filled.sectors || {};
            _fpRenderSectors(sectors);
            document.getElementById('fpAsOf').value = filled.as_of || '';
            document.getElementById('fpProblems').textContent = '';
        } catch (err) {
            document.getElementById('fpProblems').textContent = err.message;
        }
    };

    document.getElementById('fpSuggestBtn').onclick = async () => {
        document.getElementById('fpProblems').textContent = 'Asking the model…';
        try {
            const { suggestion, problems } = await window.apiClient.suggestFundProfile(assetId);
            _fpWeightRows('fpRegions', FP_REGION_KEYS, suggestion.regions, regionLabel);
            _fpWeightRows('fpAssetClass', FP_CLASS_KEYS, suggestion.asset_class, k => k);
            sectors = suggestion.sectors || {};
            _fpRenderSectors(sectors);
            // A draft, never saved on its own — review it, then Save.
            document.getElementById('fpProblems').textContent =
                (problems || []).join(' ') + ' Review these values before saving.';
        } catch (err) {
            document.getElementById('fpProblems').textContent = err.message;
        }
    };

    document.getElementById('fpSaveBtn').onclick = async () => {
        const payload = {
            benchmark_key: document.getElementById('fpBenchmark').value || null,
            regions: _fpCollect('fpRegions'),
            asset_class: _fpCollect('fpAssetClass'),
            sectors,
            currency_hedged: document.getElementById('fpHedged').checked,
            hedge_currency: document.getElementById('fpHedged').checked ? 'EUR' : null,
            as_of: document.getElementById('fpAsOf').value,
            ongoing_charges_pct: document.getElementById('fpTer').value === ''
                ? null : parseFloat(document.getElementById('fpTer').value)
        };
        const problems = fundProfileValidate(payload);
        if (problems.length) { document.getElementById('fpProblems').textContent = problems.join(' '); return; }
        try {
            await window.apiClient.saveFundProfile(assetId, payload);
            modal.hide();
            loadAnalyticsDiversification();
        } catch (err) {
            document.getElementById('fpProblems').textContent = err.message;
        }
    };

    modal.show();
};

// Signed percentage for risk tiles ("+1.2%", "−3.4%", "−0.8 pts"): the
// true minus through Fmt.pct, never a hyphen.
function fmtSignedPct(v, digits = 2, suffix = '%') {
    return Fmt.pct(v, digits, { plus: true, suffix });
}
window.fmtSignedPct = fmtSignedPct;

// Months of history behind a risk payload, for the low-confidence label.
function riskHistoryMonths(d) {
    return d && d.history_days ? Math.max(1, Math.round(d.history_days / 30.4)) : null;
}
window.riskHistoryMonths = riskHistoryMonths;

// Dashboard: the four risk tiles that matter day to day, over the trailing
// year. The rest (Sortino, Calmar, beta, alpha, max drawdown) stays on
// Analytics → Risk, where they're read side by side.
async function loadDashboardRisk() {
    const wrap = document.getElementById('dashRisk');
    const tilesEl = document.getElementById('dashRiskTiles');
    const noteEl = document.getElementById('dashRiskNote');
    if (!wrap || !tilesEl) return;
    try {
        const d = await window.apiClient.getRisk(PREFS.benchmark, '1y');
        wrap.removeAttribute('aria-busy');
        if (d.sharpe_ratio == null && d.note) {
            wrap.style.display = 'none';
            return;
        }
        const lowConfidence = !!d.low_confidence;
        const months = riskHistoryMonths(d);
        const vsBench = d.period_return_pct != null && d.benchmark_return_pct != null
            ? d.period_return_pct - d.benchmark_return_pct : null;
        const tiles = [
            { key: 'vsBenchmark', label: 'vs benchmark', value: vsBench,
              text: fmtSignedPct(vsBench, 1, ' pts'),
              help: `${METRIC_HELP.vsBenchmark} Benchmark: ${d.benchmark_label || d.benchmark}.`,
              sub: `You ${fmtSignedPct(d.period_return_pct, 1)} · index ${fmtSignedPct(d.benchmark_return_pct, 1)}` },
            { key: 'currentDrawdown', label: 'Below 12-mo high', value: d.current_drawdown_pct,
              text: fmtSignedPct(d.current_drawdown_pct, 1), help: METRIC_HELP.currentDrawdown,
              sub: d.max_drawdown_pct != null ? `Worst: ${fmtSignedPct(d.max_drawdown_pct, 1)}` : '' },
            { key: 'volatility', label: 'Volatility', value: d.volatility_pct,
              text: d.volatility_pct == null ? '—' : Number(d.volatility_pct).toFixed(1) + '%', help: METRIC_HELP.volatility },
            { key: 'sharpe', label: 'Sharpe', value: d.sharpe_ratio,
              text: d.sharpe_ratio == null ? '—' : pfmTrueMinus(Number(d.sharpe_ratio).toFixed(2)), help: METRIC_HELP.sharpe,
              sub: d.sortino_ratio != null ? `Sortino ${Number(d.sortino_ratio).toFixed(2)}` : '' },
        ];
        tilesEl.innerHTML = tiles
            .map(t => `<div class="col">${metricTile({ ...t, lowConfidence, months })}</div>`)
            .join('');
        if (noteEl) {
            const parts = [];
            if (lowConfidence) parts.push(esc(`Only ${months} months of history — ratings are greyed out until there's about a year.`));
            const excl = perfExcludedLineHtml(d);
            if (excl) parts.push(excl);
            noteEl.innerHTML = parts.join(' ');
        }
        wrap.style.display = '';
        initTooltips();
    } catch (err) {
        // A missing risk row must not look like "no risk": say it failed.
        wrap.removeAttribute('aria-busy');
        tilesEl.innerHTML = '';
        if (noteEl) noteEl.innerHTML = cardErrorHtml('risk metrics', err, 'loadDashboardRisk');
        wrap.style.display = '';
    }
}
window.loadDashboardRisk = loadDashboardRisk;

// Dashboard row: the retirement verdict per retirement age (same readiness
// call as the Net Worth card). Hidden only by the block switch; set-up and
// too-little-data states say so instead of hiding.
async function loadDashboardRetirement() {
    const wrap = document.getElementById('dashRetirement');
    const tilesEl = document.getElementById('dashRetirementTiles');
    const noteEl = document.getElementById('dashRetirementNote');
    if (!wrap || !tilesEl) return;
    try {
        const d = await window.apiClient.getRetirementReadiness();
        wrap.removeAttribute('aria-busy');
        tilesEl.innerHTML = retirementTilesHtml(d);
        if (noteEl) noteEl.innerHTML = retirementTilesNoteHtml(d);
        initTooltips();
    } catch (err) {
        wrap.removeAttribute('aria-busy');
        tilesEl.innerHTML = '';
        if (noteEl) noteEl.innerHTML = cardErrorHtml('the retirement verdict', err, 'loadDashboardRetirement');
    }
}
window.loadDashboardRetirement = loadDashboardRetirement;

// Dashboard → Net Worth, Overview tab, scrolled to the Retirement card.
function openNetWorthRetirement() {
    if (window.navigationManager) window.navigationManager.showPage('networth');
    if (typeof pfmShowTab === 'function') pfmShowTab('networth', 'nwPaneOverview');
    setTimeout(() => {
        const card = document.getElementById('nwRetirement');
        if (card) card.scrollIntoView({ behavior: pfmScrollBehavior(), block: 'start' });
    }, 300);
}
window.openNetWorthRetirement = openNetWorthRetirement;

// "risk-free rate 2.15% (€STR, ECB)" — says when the published rate wasn't used.
function fmtRiskFree(d) {
    if (d.risk_free_rate_pct == null) return 'risk-free rate unavailable';
    const src = { ecb_estr: '€STR average, ECB', setting: 'your setting — ECB unreachable', default: 'assumed — ECB unreachable' }[d.risk_free_source] || d.risk_free_source || '';
    return `risk-free rate ${Number(d.risk_free_rate_pct).toFixed(2)}%/yr${src ? ` (${src})` : ''}`;
}
window.fmtRiskFree = fmtRiskFree;

// Jump from the dashboard to an Analytics tab ('risk', 'progress', …).
function openAnalyticsTab(key) {
    _analyticsActiveTab = key;
    if (window.navigationManager) window.navigationManager.showPage('analytics');
}
window.openAnalyticsTab = openAnalyticsTab;
function openAnalyticsRisk() { openAnalyticsTab('risk'); }
window.openAnalyticsRisk = openAnalyticsRisk;

// ---------------------------------------------------------------------------
// Progress: contributions vs growth, real return, savings habit, safety net
// ---------------------------------------------------------------------------

// Pure: the four rated progress tiles from a /analytics/progress payload.
// No euro amounts in tile text: tiles are escaped plain text, so they can't
// carry the privacy blur; amounts live on the Progress tab. Unit-tested.
function progressTiles(d) {
    const help = window.METRIC_HELP || {};
    const c = d.contributions || {};
    const growthPct = c.net_contributions_eur > 0 ? c.growth_eur / c.net_contributions_eur * 100 : null;
    const r = d.real || {};
    const sv = d.savings || {};
    const months = (sv.months_used || []).length;
    const historyMonths = (c.months || []).length;
    return [
        { key: 'growth', label: 'Market growth', value: growthPct,
          text: fmtSignedPct(growthPct, 1), help: help.marketGrowth,
          sub: 'on top of the money you put in' },
        { key: 'realReturn', label: 'Real return', value: r.real_irr_pct,
          text: fmtSignedPct(r.real_irr_pct, 1, '%/yr'), help: help.realReturn,
          sub: r.real_irr_pct == null ? 'inflation data unavailable'
              : `IRR ${fmtSignedPct(r.irr_pct, 1)} − inflation ${Number(r.inflation_annual_pct).toFixed(1)}%`,
          lowConfidence: historyMonths < 12, months: historyMonths },
        { key: 'emergencyMonths', label: 'Emergency fund', value: sv.emergency_months,
          text: sv.emergency_months == null ? '—' : `${Number(sv.emergency_months).toFixed(1)} mo`,
          help: help.emergencyFund,
          sub: sv.emergency_months == null ? 'needs bank balances and statements' : 'of average spending, before the tax reserve' },
        { key: 'savingsRate', label: 'Savings rate', value: sv.savings_rate_pct,
          text: Fmt.pct(sv.savings_rate_pct, 0),
          help: help.savingsRate,
          sub: months ? `last ${months} imported month${months === 1 ? '' : 's'}` : 'needs imported bank statements',
          lowConfidence: months > 0 && months < 6, months },
    ];
}
window.progressTiles = progressTiles;

// Pure: monthly-return grid rows, newest year first, 12 cells each (null = no data).
function monthlyGridRows(monthly) {
    return Object.keys(monthly || {}).sort().reverse().map(year => ({
        year,
        cells: Array.from({ length: 12 }, (_, i) => {
            const v = monthly[year][String(i + 1).padStart(2, '0')];
            return v == null ? null : v;
        }),
    }));
}
window.monthlyGridRows = monthlyGridRows;

function _progressTilesHtml(d) {
    return progressTiles(d)
        .map(t => `<div class="col">${metricTile(t)}</div>`)
        .join('');
}

// Dashboard row: four progress tiles (skeletons until they arrive), hidden
// when there is nothing to show.
async function loadDashboardProgress() {
    const wrap = document.getElementById('dashProgress');
    const tilesEl = document.getElementById('dashProgressTiles');
    const noteEl = document.getElementById('dashProgressNote');
    if (!wrap || !tilesEl) return;
    try {
        const d = await window.apiClient.getProgress(PREFS.benchmark);
        wrap.removeAttribute('aria-busy');
        if (!(d.contributions && d.contributions.months && d.contributions.months.length)) {
            wrap.style.display = 'none';
            return;
        }
        tilesEl.innerHTML = _progressTilesHtml(d);
        if (noteEl) noteEl.textContent = (d.notes || []).join(' ');
        wrap.style.display = '';
        initTooltips();
    } catch (err) {
        wrap.removeAttribute('aria-busy');
        tilesEl.innerHTML = '';
        if (noteEl) noteEl.innerHTML = cardErrorHtml('progress', err, 'loadDashboardProgress');
        wrap.style.display = '';
    }
}
window.loadDashboardProgress = loadDashboardProgress;

let _progressChart = null;
const _MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function _pctCell(v, digits = 1) {
    if (v == null) return '<span class="text-muted">—</span>';
    const cls = v > 0 ? 'text-success' : (v < 0 ? 'text-danger' : '');
    return `<span class="${cls}">${esc(fmtSignedPct(v, digits))}</span>`;
}

async function loadAnalyticsProgress() {
    const body = document.getElementById('anProgressBody');
    if (!body) return;
    body.innerHTML = '<div class="text-center text-muted py-4"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</div>';
    try {
        const benchmark = document.getElementById('anBenchmark')?.value || PREFS.benchmark;
        const d = await window.apiClient.getProgress(benchmark);
        const c = d.contributions || {};
        const lt = d.latent_tax || {};
        const sv = d.savings || {};
        const years = d.calendar_years || [];
        const grid = monthlyGridRows(d.monthly_returns);

        const yearRows = years.slice().reverse().map(y => `
            <tr>
                <td>${y.year}${y.partial ? ` <span class="text-muted small" title="${esc(`${y.start} → ${y.end}`)}">(part)</span>` : ''}</td>
                <td class="text-end">${_pctCell(y.return_pct)}</td>
                <td class="text-end">${_pctCell(y.benchmark_return_pct)}</td>
                <td class="text-end">${y.inflation_pct == null ? '<span class="text-muted">—</span>' : esc(Number(y.inflation_pct).toFixed(1) + '%')}</td>
                <td class="text-end">${_pctCell(y.real_return_pct)}</td>
            </tr>`).join('');
        const gridRows = grid.map(r => `
            <tr><td>${esc(r.year)}</td>${r.cells.map(v => `<td class="text-end">${_pctCell(v)}</td>`).join('')}</tr>`).join('');

        body.innerHTML = `
            <div class="row g-3 row-cols-2 row-cols-md-4 mb-4">${_progressTilesHtml(d)}</div>

            <h2 class="h6 fw-semibold" data-bs-toggle="tooltip" title="${esc(METRIC_HELP.marketGrowth)}">Money in vs market growth</h2>
            <p class="small mb-2">You put in <strong>${anFmtEur(c.net_contributions_eur)}</strong> (purchases minus sale proceeds). The market added <strong class="${c.growth_eur >= 0 ? 'text-success' : 'text-danger'}">${anFmtEur(c.growth_eur)}</strong>, and dividends and interest paid out <strong>${anFmtEur(d.income_eur)}</strong>.</p>
            <div class="pfm-chart mb-4" style="--pfm-chart-min:240px;"><canvas id="anProgressChart" aria-label="Net contributions and market value by month"></canvas></div>

            <h2 class="h6 fw-semibold" data-bs-toggle="tooltip" title="${esc(METRIC_HELP.calendarYears)}">Year by year</h2>
            <div class="table-responsive mb-1">
                <table class="table table-sm align-middle mb-0">
                    <thead><tr><th>Year</th><th class="text-end">You (TWR)</th><th class="text-end">${esc(d.benchmark_label || d.benchmark || 'Benchmark')}</th><th class="text-end">Inflation</th><th class="text-end">Real</th></tr></thead>
                    <tbody>${yearRows || '<tr><td colspan="5" class="text-muted small">Needs daily snapshot history — Rebuild history on the Performance tab.</td></tr>'}</tbody>
                </table>
            </div>
            <p class="small text-muted mb-4">Time-weighted, in EUR. Real = (1 + return) ÷ (1 + inflation) − 1. Inflation: ${esc((d.real || {}).source || '')}.</p>

            ${grid.length ? `
            <h2 class="h6 fw-semibold">Month by month</h2>
            <div class="table-responsive mb-4">
                <table class="table table-sm small mb-0"><thead><tr><th></th>${_MONTH_ABBR.map(m => `<th class="text-end">${m}</th>`).join('')}</tr></thead><tbody>${gridRows}</tbody></table>
            </div>` : ''}

            <div class="row g-3">
                <div class="col-md-6">
                    <div class="border rounded p-3 h-100">
                        <h2 class="h6 fw-semibold" data-bs-toggle="tooltip" title="${esc(METRIC_HELP.latentTax)}">If you sold everything today</h2>
                        <div class="small">Unrealised gain: <strong>${anFmtEur(lt.unrealised_gain_eur)}</strong></div>
                        <div class="small">Extra IRPF this year: <strong>${anFmtEur(lt.latent_tax_eur)}</strong></div>
                        <div class="small">Value after that tax: <strong>${anFmtEur(lt.after_tax_value_eur)}</strong></div>
                        <div class="small text-muted mt-2">${anFmtEur(lt.fund_unrealised_gain_eur)} of the gain is in index or mutual funds, which you can switch to another fund (traspaso) without paying tax. Estimate, not tax advice.</div>
                    </div>
                </div>
                <div class="col-md-6">
                    <div class="border rounded p-3 h-100">
                        <h2 class="h6 fw-semibold" data-bs-toggle="tooltip" title="${esc(METRIC_HELP.savingsRate)}">Savings habit &amp; safety net</h2>
                        ${sv.months_used && sv.months_used.length ? `
                        <div class="small">Last ${sv.months_used.length} imported months: income <strong>${anFmtEur(sv.income_eur)}</strong>, spending <strong>${anFmtEur(sv.spent_eur)}</strong></div>
                        <div class="small">Average spending: <strong>${anFmtEur(sv.avg_monthly_spend_eur)}</strong>/month</div>
                        <div class="small">Cash in bank accounts: <strong>${sv.cash_eur == null ? '—' : anFmtEur(sv.cash_eur)}</strong></div>
                        <div class="small text-muted mt-2">Transfers between your own accounts are left out. Spending includes taxes paid from the account.</div>`
                        : '<div class="small text-muted">Import bank statements (Spending page) to see your savings rate and how many months of spending your cash covers.</div>'}
                    </div>
                </div>
            </div>
            ${(d.notes || []).length ? `<div class="small text-warning-emphasis mt-3">${d.notes.map(esc).join(' ')}</div>` : ''}`;

        const canvas = document.getElementById('anProgressChart');
        if (canvas && typeof Chart !== 'undefined') {
            if (_progressChart) { _progressChart.destroy(); _progressChart = null; }
            const ms = c.months || [];
            _progressChart = new Chart(canvas, {
                type: 'line',
                data: {
                    labels: ms.map(m => monthKeyLabel(m.month)),
                    datasets: [
                        { label: 'Money put in', data: ms.map(m => m.net_contributions_eur), stepped: true,
                          borderColor: cssVar('--viz-cost'), backgroundColor: 'transparent', pointRadius: 0, borderWidth: 2 },
                        { label: 'Market value', data: ms.map(m => m.value_eur), spanGaps: true,
                          borderColor: cssVar('--viz-1'), backgroundColor: 'transparent', pointRadius: 0, borderWidth: 2 },
                    ],
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: { tooltip: { callbacks: { label: item => ` ${item.dataset.label}: ${fmtEurWhole(item.raw)}` } } },
                    scales: { y: { ticks: { callback: v => fmtEurWhole(v) } } },
                },
            });
        }
    } catch (err) {
        body.innerHTML = cardErrorHtml('progress', err, () => loadAnalyticsProgress());
    }
    initTooltips();
}
window.loadAnalyticsProgress = loadAnalyticsProgress;

// Pure: the column class for risk tile i of n. Three a row from md (nine
// tiles fill 3x3; five a row left a 5+4 hole); two a row on a phone, where
// an odd count lets the first tile (the benchmark, with the longest
// sub-line) take the whole row so the last row is full too.
function riskTileColClass(i, n) {
    return i === 0 && n % 2 === 1 ? 'col col-12 col-md-4' : 'col';
}
window.riskTileColClass = riskTileColClass;

// Pure: one sentence on the worst fall in the window and where it stands now.
function drawdownNoteText(d) {
    if (!d || d.max_drawdown_pct == null) return '';
    const worst = parseFloat(d.max_drawdown_pct);
    if (!(worst < 0)) return 'No fall from a high in this window.';
    const span = d.peak_date && d.trough_date ? `, from ${Fmt.date(d.peak_date)} to ${Fmt.date(d.trough_date)}` : '';
    const now = parseFloat(d.current_drawdown_pct);
    const tail = d.recovered_date
        ? `back at a new high on ${Fmt.date(d.recovered_date)}.`
        : (now < 0 ? `not yet recovered: now ${Fmt.pct(Math.abs(now), 1)} below the high.` : 'now back at the high.');
    return `Worst fall ${Fmt.pct(Math.abs(worst), 1)}${span}; ${tail}`;
}
window.drawdownNoteText = drawdownNoteText;

let _drawdownChart = null;
// The drawdown line under the risk tiles. Its own failure hides the block:
// the tiles above already carry the worst and current drawdown.
async function _loadDrawdownChart(win) {
    const wrap = document.getElementById('anDrawdownWrap');
    const canvas = document.getElementById('anDrawdownChart');
    if (!wrap || !canvas || typeof Chart === 'undefined') return;
    let d;
    try {
        d = await window.apiClient.getDrawdown(win === 'all' ? 'all' : '1y');
    } catch (err) {
        console.warn('Drawdown chart failed to load:', err);
        return;
    }
    const pts = d.points || [];
    if (pts.length < 2) return;
    wrap.style.display = '';
    const note = document.getElementById('anDrawdownNote');
    if (note) note.textContent = drawdownNoteText(d);
    if (_drawdownChart) { _drawdownChart.destroy(); _drawdownChart = null; }
    _drawdownChart = new Chart(canvas, {
        type: 'line',
        data: {
            labels: pts.map(p => Fmt.date(p.date)),
            datasets: [{
                label: 'Below the high', data: pts.map(p => p.drawdown_pct),
                borderColor: cssVar('--pfm-neg', '#b02a37'), backgroundColor: 'transparent',
                pointRadius: 0, borderWidth: 1.5,
            }],
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: { callbacks: { label: item => ` ${fmtSignedPct(item.raw, 1)}` } },
            },
            scales: {
                x: { ticks: { maxTicksLimit: 6, autoSkip: true } },
                y: { max: 0, ticks: { callback: v => `${v}%` } },
            },
        },
    });
}

// f) Risk section
async function loadAnalyticsRisk() {
    const body = document.getElementById('anRiskBody');
    if (!body) return;
    const windowSel = document.getElementById('anRiskWindow');
    if (windowSel && !windowSel._bound) {
        windowSel._bound = true;
        windowSel.addEventListener('change', loadAnalyticsRisk);
    }
    const win = windowSel ? windowSel.value : '1y';
    body.innerHTML = '<div class="text-center text-muted py-4"><div class="spinner-border spinner-border-sm me-2" role="status"></div>Loading…</div>';
    try {
        const benchmarkSel = document.getElementById('anBenchmark');
        const benchmark = benchmarkSel?.value || PREFS.benchmark;
        const d = await window.apiClient.getRisk(benchmark, win);
        // Insufficient history: API returns null metrics plus a note
        if (d.sharpe_ratio == null && d.note) {
            body.innerHTML = `<p class="text-muted small mb-0"><em>${esc(d.note)}</em></p>`;
            return;
        }
        const lowConfidence = !!d.low_confidence;
        const months = riskHistoryMonths(d);
        const vsBench = d.period_return_pct != null && d.benchmark_return_pct != null
            ? d.period_return_pct - d.benchmark_return_pct : null;
        const tiles = [
            { key: 'vsBenchmark', label: 'Return vs benchmark', value: vsBench,
              text: fmtSignedPct(vsBench, 1, ' pts'), help: METRIC_HELP.vsBenchmark,
              sub: `You ${fmtSignedPct(d.period_return_pct, 1)} · ${d.benchmark_label || benchmark} ${fmtSignedPct(d.benchmark_return_pct, 1)} (EUR)` },
            { key: 'currentDrawdown', label: 'Current drawdown', value: d.current_drawdown_pct,
              text: fmtSignedPct(d.current_drawdown_pct, 1), help: METRIC_HELP.currentDrawdown },
            { key: 'maxDrawdown', label: 'Max drawdown', value: d.max_drawdown_pct,
              text: fmtSignedPct(d.max_drawdown_pct, 1), help: METRIC_HELP.maxDrawdown },
            { key: 'volatility', label: 'Volatility', value: d.volatility_pct,
              text: d.volatility_pct == null ? '—' : Number(d.volatility_pct).toFixed(1) + '%', help: METRIC_HELP.volatility,
              sub: 'Annualised' },
            { key: 'sharpe', label: 'Sharpe ratio', value: d.sharpe_ratio,
              text: Fmt.signed(d.sharpe_ratio, 2), help: METRIC_HELP.sharpe },
            { key: 'sortino', label: 'Sortino ratio', value: d.sortino_ratio,
              text: Fmt.signed(d.sortino_ratio, 2), help: METRIC_HELP.sortino },
            { key: 'calmar', label: 'Calmar ratio', value: d.calmar_ratio,
              text: Fmt.signed(d.calmar_ratio, 2), help: METRIC_HELP.calmar },
            { key: 'beta', label: 'Beta', value: d.beta,
              text: Fmt.signed(d.beta, 2), help: METRIC_HELP.beta,
              sub: d.beta_observations ? `${d.beta_observations} weekly returns` : '' },
            { key: 'alpha', label: 'Alpha', value: d.alpha_pct,
              text: fmtSignedPct(d.alpha_pct, 1, '%/yr'), help: METRIC_HELP.alpha },
        ];
        const range = d.start_date && d.end_date
            ? `${Fmt.date(d.start_date)} – ${Fmt.date(d.end_date)}` : '';
        const confNote = lowConfidence
            ? ` · <span class="text-warning-emphasis">only ${months} months of history — ratings greyed out until there's about a year</span>`
            : '';
        body.innerHTML = `
            <div class="row g-3 row-cols-2 row-cols-md-3 pfm-metric-row">
                ${tiles.map((t, i) => `<div class="${riskTileColClass(i, tiles.length)}">${metricTile({ ...t, lowConfidence, months })}</div>`).join('')}
            </div>
            <div class="small text-muted mt-3" data-bs-toggle="tooltip" title="${esc(METRIC_HELP.riskReturns)}">
                <i class="bi bi-info-circle me-1"></i>${esc(range)} · ${d.snapshots_used ?? '—'} daily snapshots · flow-adjusted returns · ${esc(fmtRiskFree(d))}${confNote}
            </div>
            <div class="mt-4" id="anDrawdownWrap" style="display:none;">
                <h2 class="h6 dash-section-label">Drawdown <i class="bi bi-info-circle text-muted" data-bs-toggle="tooltip" title="${esc(METRIC_HELP.drawdownChart || '')}"></i></h2>
                <div class="small text-muted mb-2" id="anDrawdownNote" data-testid="drawdownNote"></div>
                <div style="height:180px;"><canvas id="anDrawdownChart" role="img" aria-label="Portfolio drawdown from its running high, by day"></canvas></div>
            </div>`;
        _loadDrawdownChart(win);
    } catch (err) {
        body.innerHTML = cardErrorHtml('risk metrics', err, () => loadAnalyticsRisk());
    }
    initTooltips();

    // Append the correlation heatmap card below the risk metrics.
    _loadCorrelationHeatmap(body);
}

// ---------------------------------------------------------------------------
// Correlation heatmap (Analytics → Risk & Diversification)
// ---------------------------------------------------------------------------
// The largest holdings by value are shown; past a dozen the cells get too
// small to read and the tail rarely changes the picture.
const CORR_TOP_N = 12;
// On a phone (under 576px) only the first CORR_PHONE_N rows and columns show.
const CORR_PHONE_N = 6;

// Words that make a fund name long without telling two holdings apart.
const CORR_NAME_NOISE = /\b(ucits|etf|acc|accumulating|dist|distributing|inc|income|fund|index|idx|shares?|class|hedged|plc|s\.?a\.?|n\.?v\.?|corp\.?|ltd|eur|usd)\b\.?/gi;

// Pure: a short, readable axis label from an asset name (the symbol, often an
// ISIN, only when there is no name). The name keeps its stored case: title-
// casing an all-caps name breaks brands and acronyms ("ASML" → "Asml").
function corrShortName(name, symbol, max = 22) {
    let n = String(name || '').trim();
    if (!n) return String(symbol || '');
    let short = n.replace(/[()]/g, ' ').replace(CORR_NAME_NOISE, ' ')
        .replace(/\s*[-–·,]\s*$/, '').replace(/\s{2,}/g, ' ').trim();
    if (short.length < 3) short = n;
    return short.length > max ? short.slice(0, max - 1).trimEnd() + '…' : short;
}
window.corrShortName = corrShortName;

// Pure: the heatmap model, the n largest holdings by value (API weights; the
// API order when weights are missing), largest first, with their sub-matrix.
function corrTopN(d, n = CORR_TOP_N) {
    const symbols = (d && d.symbols) || [];
    const names = (d && d.names) || [];
    const weights = (d && d.weights) || [];
    const matrix = (d && d.matrix) || [];
    const hasW = weights.length === symbols.length;
    const order = symbols.map((_, i) => i);
    if (hasW) order.sort((a, b) => (weights[b] || 0) - (weights[a] || 0));
    const pick = order.slice(0, n);
    const items = pick.map(i => ({
        symbol: symbols[i], name: names[i] || '', weight: hasW ? weights[i] : null,
        short: corrShortName(names[i], symbols[i]),
    }));
    const sub = pick.map(i => pick.map(j => {
        const v = parseFloat((matrix[i] || [])[j]);
        return isFinite(v) ? v : 0;
    }));
    return { items, matrix: sub, omitted: Math.max(0, symbols.length - pick.length) };
}
window.corrTopN = corrTopN;

// Pure: value weights (percent) aligned with symbols, from holdings rows
// (total_value_eur); null when no symbol matches.
function corrWeightsFromHoldings(symbols, holdings) {
    const val = {};
    (holdings || []).forEach(h => {
        const v = parseFloat(h.total_value_eur ?? h.total_value ?? 0) || 0;
        val[h.symbol] = (val[h.symbol] || 0) + v;
    });
    const vals = (symbols || []).map(s => val[s] || 0);
    const total = vals.reduce((a, b) => a + b, 0);
    if (!(total > 0)) return null;
    return vals.map(v => Math.round(v / total * 10000) / 100);
}
window.corrWeightsFromHoldings = corrWeightsFromHoldings;

// Pure: the colour step of a correlation, -4..4 (sign times strength band of
// 0.2; |r| under 0.2 is the neutral midpoint).
function corrStep(v) {
    const a = Math.abs(parseFloat(v) || 0);
    const band = a < 0.2 ? 0 : a < 0.4 ? 1 : a < 0.6 ? 2 : a < 0.8 ? 3 : 4;
    return v < 0 && band ? -band : band;
}
window.corrStep = corrStep;

// Pure: a correlation in words ("strong positive").
function corrWord(v) {
    const s = corrStep(v);
    const strength = ['little or no', 'weak', 'moderate', 'strong', 'very strong'][Math.abs(s)];
    if (s === 0) return 'little or no correlation';
    return `${strength} ${s > 0 ? 'positive' : 'negative'}`;
}
window.corrWord = corrWord;

// Pure: a correlation as two decimals with a real minus sign.
function corrFmt(v) {
    const n = parseFloat(v) || 0;
    const t = Math.abs(n).toFixed(2);
    return n < 0 && t !== '0.00' ? '−' + t : t;
}
window.corrFmt = corrFmt;

// Pure: the k most and least correlated pairs of the model (upper triangle).
function corrExtremePairs(model, k = 3) {
    const pairs = [];
    const items = (model && model.items) || [];
    for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
            pairs.push({ a: items[i], b: items[j], v: model.matrix[i][j] });
        }
    }
    const high = pairs.slice().sort((x, y) => y.v - x.v).slice(0, k);
    const low = pairs.slice().sort((x, y) => x.v - y.v).filter(p => !high.includes(p)).slice(0, k);
    return { high, low };
}
window.corrExtremePairs = corrExtremePairs;

// Pure: the heatmap as a real table (row and column headers, the value in
// every cell), so it reads without colour and with a screen reader.
function corrHeatmapHtml(model) {
    const items = model.items;
    const full = it => it.name && it.name !== it.symbol ? `${it.name} · ${it.symbol}` : it.symbol;
    const extra = k => (k >= CORR_PHONE_N ? ' pfm-corr-x' : '');
    const head = items.map((it, j) => `<th scope="col" class="pfm-corr-col${extra(j)}" data-j="${j}" title="${esc(full(it))}">
            <span class="pfm-corr-n">${j + 1}</span><span class="pfm-corr-lbl">${esc(it.short)}</span></th>`).join('');
    const rows = items.map((it, i) => {
        const cells = items.map((jt, j) => {
            if (i === j) {
                return `<td class="pfm-corr-cell pfm-corr-self${extra(j)}" data-i="${i}" data-j="${j}" tabindex="-1" aria-label="${esc(it.short)} with itself">·</td>`;
            }
            const v = model.matrix[i][j];
            const label = `${it.short} and ${jt.short}: ${corrFmt(v)}, ${corrWord(v)}`;
            return `<td class="pfm-corr-cell${extra(j)}" data-i="${i}" data-j="${j}" data-s="${corrStep(v)}" tabindex="${i === 0 && j === 1 ? 0 : -1}" aria-label="${esc(label)}">${corrFmt(v)}</td>`;
        }).join('');
        return `<tr class="${extra(i).trim()}"><th scope="row" class="pfm-corr-row" data-i="${i}" title="${esc(full(it))}"><span class="pfm-corr-n">${i + 1}</span><span class="pfm-corr-rlbl">${esc(it.short)}</span></th>${cells}</tr>`;
    }).join('');
    return `<table class="pfm-corr">
        <caption class="visually-hidden">Correlation of daily returns between your ${items.length} largest holdings; 1 means they move together, −1 opposite.</caption>
        <thead><tr><td class="pfm-corr-corner"></td>${head}</tr></thead>
        <tbody>${rows}</tbody></table>`;
}
window.corrHeatmapHtml = corrHeatmapHtml;

// Pure: the diverging legend, from −1 (move opposite) to +1 (move together).
function corrLegendHtml() {
    const steps = [-4, -3, -2, -1, 0, 1, 2, 3, 4];
    return `<div class="pfm-corr-legend" aria-hidden="true">
        <div class="pfm-corr-legend-bar">${steps.map(s => `<span data-s="${s}"></span>`).join('')}</div>
        <div class="pfm-corr-legend-ticks"><span>−1</span><span>0</span><span>+1</span></div>
        <div class="pfm-corr-legend-ticks"><span>Move opposite</span><span>Move together</span></div>
    </div>`;
}
window.corrLegendHtml = corrLegendHtml;

// Hover or keyboard focus on a cell highlights its row and column and
// writes the pair in full under the table; arrow keys move between cells.
function _wireCorrHeatmap(root, model) {
    const table = root.querySelector('.pfm-corr');
    const detail = root.querySelector('.pfm-corr-detail');
    if (!table) return;
    const n = model.items.length;
    const cellAt = (i, j) => table.querySelector(`td[data-i="${i}"][data-j="${j}"]`);
    const describe = (td) => {
        const i = +td.dataset.i, j = +td.dataset.j;
        table.querySelectorAll('.pfm-corr-on').forEach(el => el.classList.remove('pfm-corr-on'));
        table.querySelectorAll(`th[data-i="${i}"], th[data-j="${j}"]`).forEach(el => el.classList.add('pfm-corr-on'));
        if (!detail) return;
        const a = model.items[i], b = model.items[j];
        const nm = it => `${esc(it.name || it.symbol)}${it.name && it.name !== it.symbol ? ` <span class="text-muted">${esc(it.symbol)}</span>` : ''}`;
        detail.innerHTML = i === j
            ? `${nm(a)}`
            : `${nm(a)} <span class="text-muted">and</span> ${nm(b)}: <strong>${corrFmt(model.matrix[i][j])}</strong> <span class="text-muted">(${esc(corrWord(model.matrix[i][j]))})</span>`;
    };
    table.addEventListener('mouseover', e => { const td = e.target.closest('td.pfm-corr-cell'); if (td) describe(td); });
    table.addEventListener('click', e => { const td = e.target.closest('td.pfm-corr-cell'); if (td) describe(td); });
    table.addEventListener('focusin', e => { const td = e.target.closest('td.pfm-corr-cell'); if (td) describe(td); });
    table.addEventListener('keydown', e => {
        const td = e.target.closest('td.pfm-corr-cell');
        if (!td) return;
        let i = +td.dataset.i, j = +td.dataset.j;
        const moves = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };
        if (e.key === 'Home') j = 0;
        else if (e.key === 'End') j = n - 1;
        else if (moves[e.key]) { i += moves[e.key][0]; j += moves[e.key][1]; }
        else return;
        e.preventDefault();
        const next = cellAt(Math.max(0, Math.min(n - 1, i)), Math.max(0, Math.min(n - 1, j)));
        if (!next || next.offsetParent === null) return;
        td.tabIndex = -1;
        next.tabIndex = 0;
        next.focus();
    });
}

// Renders the correlation heatmap card below the risk metrics.
async function _loadCorrelationHeatmap(parentEl) {
    const card = document.createElement('div');
    card.className = 'card mt-4';
    card.innerHTML = `
        <div class="card-header fw-semibold"><i class="bi bi-grid-3x3-gap me-2 text-secondary"></i>How your holdings move together
            <i class="bi bi-info-circle text-muted ms-1" style="cursor:help;" data-bs-toggle="tooltip" data-bs-trigger="hover focus click" title="Correlation of daily returns over the last 90 days, from −1 (always move in opposite directions) through 0 (unrelated) to +1 (always move together). Holdings that move together add less diversification."></i>
        </div>
        <div class="card-body" id="anCorrelationBody">
            <div class="text-center text-muted py-4"><div class="spinner-border spinner-border-sm me-2" role="status"></div>Loading…</div>
        </div>`;
    parentEl.appendChild(card);
    const corrBody = card.querySelector('#anCorrelationBody');
    try {
        const d = await window.apiClient.getCorrelation();
        const skipped = d.assets_skipped || [];
        const skippedNote = skipped.length
            ? `<span title="${esc(skipped.join(', '))}">${skipped.length} holding${skipped.length === 1 ? '' : 's'} skipped (too little price history)</span>` : '';
        if (!d.symbols || d.symbols.length < 2) {
            corrBody.innerHTML = `<p class="text-muted small mb-0">Needs two or more holdings with at least 10 days of shared price history.${skippedNote ? ' ' + skippedNote + '.' : ''}</p>`;
            initTooltips();
            return;
        }
        // Older servers send no weights: take them from the holdings instead.
        if (!(d.weights && d.weights.length === d.symbols.length)) {
            try {
                const h = await window.apiClient.getHoldings();
                d.weights = corrWeightsFromHoldings(d.symbols, (h && h.holdings) || []);
            } catch (e) { /* keep the API order */ }
        }
        const byValue = !!(d.weights && d.weights.length === d.symbols.length);
        const model = corrTopN(d);
        const { high, low } = corrExtremePairs(model);
        const pairRow = p => `<li><span class="pfm-corr-swatch" data-s="${corrStep(p.v)}"></span><span class="pfm-corr-pair">${esc(p.a.short)} <span class="text-muted">and</span> ${esc(p.b.short)}</span><span class="fw-semibold font-tabular">${corrFmt(p.v)}</span></li>`;
        const shown = model.items.length;
        const note = [
            `${d.days_used} trading days${d.date_range ? ` (${esc(Fmt.date(d.date_range.from))} – ${esc(Fmt.date(d.date_range.to))})` : ''}`,
            model.omitted ? (byValue ? `your ${shown} largest holdings by value; ${model.omitted} smaller not shown` : `${shown} of ${shown + model.omitted} holdings shown`) : '',
            skippedNote,
        ].filter(Boolean).join(' · ');
        corrBody.innerHTML = `
            <div class="pfm-corr-layout">
                <div class="pfm-corr-main">
                    <div class="pfm-corr-wrap">${corrHeatmapHtml(model)}</div>
                    <p class="pfm-corr-phone-note small text-muted mb-0">Showing the ${Math.min(CORR_PHONE_N, shown)} largest on a small screen.</p>
                    <div class="pfm-corr-detail small" aria-live="polite">Point at, tap or focus a cell to see the pair.</div>
                </div>
                <div class="pfm-corr-side">
                    ${corrLegendHtml()}
                    <h2 class="h6 dash-section-label mt-3">Move most together</h2>
                    <ul class="pfm-corr-pairs list-unstyled small mb-3">${high.map(pairRow).join('')}</ul>
                    ${low.length ? `<h2 class="h6 dash-section-label">Move least together</h2>
                    <ul class="pfm-corr-pairs list-unstyled small mb-0">${low.map(pairRow).join('')}</ul>` : ''}
                </div>
            </div>
            <p class="text-muted small mt-3 mb-0">${note}</p>`;
        _wireCorrHeatmap(corrBody, model);
    } catch (err) {
        corrBody.innerHTML = cardErrorHtml('correlations', err, () => _loadCorrelationHeatmap(parentEl));
    }
    initTooltips();
}

// g) Fees & costs section
async function loadAnalyticsFees() {
    const body = document.getElementById('anFeesBody');
    if (!body) return;
    body.innerHTML = '<div class="text-center text-muted py-4"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</div>';
    try {
        const d = await window.apiClient.getFees();
        const drag = parseFloat(d.fee_drag_pct || 0);
        const byBroker = d.by_broker || {};
        const brokers = Object.keys(byBroker).sort(
            (a, b) => parseFloat(byBroker[b].fees_eur || 0) - parseFloat(byBroker[a].fees_eur || 0)
        );
        const rows = brokers.length
            ? brokers.map(name => {
                const b = byBroker[name];
                return `
                <tr>
                    <td><strong>${name}</strong></td>
                    <td class="text-end">${b.tx_count != null ? b.tx_count : '—'}</td>
                    <td class="text-end">${anFmtEur2(b.invested_eur)}</td>
                    <td class="text-end">${anFmtEur2(b.fees_eur)}</td>
                    <td class="text-end">${anFmtEur2(b.tax_eur)}</td>
                    <td class="text-end">${parseFloat(b.fee_drag_pct || 0).toFixed(2)}%</td>
                </tr>`;
            }).join('')
            : '<tr><td colspan="6" class="text-center text-muted small">No fee data yet.</td></tr>';

        body.innerHTML = `
            <div class="row g-3 mb-3">
                <div class="col-6 col-md-3">
                    <div class="border rounded p-3 h-100">
                        <div class="small text-muted mb-1">Total Fees</div>
                        <div class="fs-5 fw-bold text-warning">${anFmtEur(d.total_fees_eur)}</div>
                    </div>
                </div>
                <div class="col-6 col-md-3">
                    <div class="border rounded p-3 h-100">
                        <div class="small text-muted mb-1">Total Tax</div>
                        <div class="fs-5 fw-bold">${anFmtEur(d.total_tax_eur)}</div>
                    </div>
                </div>
                <div class="col-6 col-md-3">
                    <div class="border rounded p-3 h-100">
                        <div class="small text-muted mb-1">Total Invested</div>
                        <div class="fs-5 fw-bold">${anFmtEur(d.total_invested_eur)}</div>
                    </div>
                </div>
                <div class="col-6 col-md-3">
                    <div class="border rounded p-3 h-100">
                        <div class="small text-muted mb-1" data-bs-toggle="tooltip" title="${METRIC_HELP.feeDrag}">Fee Drag</div>
                        <div class="fs-5 fw-bold">${drag.toFixed(2)}%</div>
                    </div>
                </div>
            </div>
            <h2 class="h6 fw-semibold small text-muted text-uppercase mb-2">Fees by broker</h2>
            <div class="table-responsive">
                <table class="table table-sm table-hover mb-0">
                    <thead>
                        <tr>
                            <th>Broker</th>
                            <th class="text-end"># Tx</th>
                            <th class="text-end">Invested</th>
                            <th class="text-end">Fees</th>
                            <th class="text-end">Tax</th>
                            <th class="text-end">Drag %</th>
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
            ${ongoingChargesHtml(d.ongoing_charges)}`;
    } catch (err) {
        body.innerHTML = cardErrorHtml('fees', err, () => loadAnalyticsFees());
    }
    initTooltips();
}

// h) Stress Testing section
async function loadAnalyticsStress(scenario, fromDate, toDate) {
    const body = document.getElementById('anStressBody');
    if (!body) return;

    // Build the scenario selector UI once; preserve it across scenario switches.
    if (!body.dataset.wired) {
        body.dataset.wired = '1';
        const scenarioDefs = [
            { key: '2008', label: '2008 Crisis' },
            { key: '2020', label: '2020 COVID' },
            { key: '2022', label: '2022 Rates' },
            { key: 'dotcom', label: 'Dot-com' },
        ];
        body.innerHTML = `
            <p class="small text-muted mb-3">
                <strong class="text-body">What this measures:</strong> each asset's actual peak-to-trough return during the selected window, applied to your <em>current</em> holdings.
                Assets marked <sup>*</sup> use asset-class averages (no historical data available).
                This is the loss at the crash bottom — not the recovery, and not what you actually held at the time.
                <a href="#" class="ms-1" onclick="event.preventDefault();showPageHelp('stressTest')">Full methodology</a>
            </p>
            <p class="small text-muted mb-3">For one sudden drop by asset type and what it does to your retirement, see <a href="#anStressShockCard" onclick="event.preventDefault();document.getElementById('anStressShockCard').scrollIntoView({block:'start'})">Instant shock</a> above.</p>
            <div class="mb-3">
                <div class="d-flex flex-wrap gap-1" id="stressScenarioBtns">
                    ${scenarioDefs.map(s =>
                        `<button type="button" class="btn btn-sm ${s.key === '2008' ? 'btn-secondary' : 'btn-outline-secondary'}" aria-pressed="${s.key === '2008'}" data-stress-scenario="${s.key}">${esc(s.label)}</button>`
                    ).join('')}
                    <button type="button" class="btn btn-sm btn-outline-secondary" aria-pressed="false" data-stress-scenario="custom">Custom</button>
                </div>
                <div id="stressCustomRow" class="mt-2 d-none align-items-center gap-2 flex-wrap">
                    <input type="date" class="form-control form-control-sm" style="width:auto" id="stressFrom">
                    <span class="text-muted small">to</span>
                    <input type="date" class="form-control form-control-sm" style="width:auto" id="stressTo">
                    <button class="btn btn-sm btn-primary" id="stressRunCustom">Run</button>
                </div>
            </div>
            <div id="stressResults"><div class="text-center text-muted py-3"><div class="spinner-border spinner-border-sm me-2" role="status"></div>Fetching historical data&hellip;</div></div>`;

        document.querySelectorAll('#stressScenarioBtns [data-stress-scenario]').forEach(btn => {
            btn.addEventListener('click', () => {
                const s = btn.dataset.stressScenario;
                document.querySelectorAll('#stressScenarioBtns [data-stress-scenario]').forEach(b => {
                    b.classList.toggle('btn-secondary', b === btn);
                    b.classList.toggle('btn-outline-secondary', b !== btn);
                    b.setAttribute('aria-pressed', String(b === btn));
                });
                const customRow = document.getElementById('stressCustomRow');
                // d-none and d-flex are both !important: swap them, never stack.
                if (s === 'custom') {
                    customRow.classList.replace('d-none', 'd-flex');
                } else {
                    customRow.classList.replace('d-flex', 'd-none');
                    loadAnalyticsStress(s);
                }
            });
        });

        document.getElementById('stressRunCustom').addEventListener('click', () => {
            const from = document.getElementById('stressFrom').value;
            const to = document.getElementById('stressTo').value;
            if (!from || !to) return;
            loadAnalyticsStress(null, from, to);
        });
    }

    const resultsDiv = document.getElementById('stressResults');
    if (!resultsDiv) return;
    resultsDiv.innerHTML = '<div class="text-center text-muted py-3"><div class="spinner-border spinner-border-sm me-2" role="status"></div>Fetching historical data&hellip;</div>';

    try {
        const d = await window.apiClient.getStressTest(scenario, fromDate, toDate);
        _renderStressResults(resultsDiv, d);
    } catch (err) {
        resultsDiv.innerHTML = cardErrorHtml('the stress test', err, () => loadAnalyticsStress(scenario, fromDate, toDate));
    }
}

function _renderStressResults(resultsDiv, d) {
    if (!resultsDiv || !d) return;
    resultsDiv.innerHTML = stressResultsHtml(d);
    initTooltips();
}

// Pure: the historical replay's holdings summed by asset type, largest loss
// first: [{asset_type, value, stressed, loss, pct}] (pct of that type's value).
function stressByTypeRows(assets) {
    const by = new Map();
    (assets || []).forEach(a => {
        const t = a.asset_type || 'other';
        const r = by.get(t) || { asset_type: t, value: 0, stressed: 0, loss: 0 };
        r.value += parseFloat(a.current_value_eur) || 0;
        r.stressed += parseFloat(a.stressed_value_eur) || 0;
        r.loss += parseFloat(a.loss_eur) || 0;
        by.set(t, r);
    });
    return [...by.values()]
        .map(r => ({ ...r, pct: r.value ? (r.loss / r.value) * 100 : 0 }))
        .sort((x, y) => x.loss - y.loss);
}
window.stressByTypeRows = stressByTypeRows;

// Pure: the historical stress test's result (tiles and per-holding table).
// From 1800px the table and a "By asset type" panel sit side by side
// (.pfm-stress-split); below that the panel is hidden and the page is as
// before.
function stressResultsHtml(d) {
    d = d || {};
    const assets = d.assets || [];
    const signStr = (v) => (parseFloat(v) > 0 ? '+' : '');
    const toneCls = (v) => ({ pos: 'text-success', neg: 'text-danger' }[anSignTone(v)] || '');
    const hasFallback = assets.some(a => a.data_source === 'fallback');
    const rows = assets.map(a => {
        const pct = parseFloat(a.historical_return_pct) || 0;
        return `<tr>
            <td class="pfm-m-c1"><span class="pfm-trunc" title="${esc(a.name || a.symbol || '')}">${anHoldingHtml(a.name, a.symbol)}</span></td>
            <td class="text-end pfm-m-hide">${anFmtEur(a.current_value_eur)}</td>
            <td class="text-end pfm-m-c1 pfm-m-meta ${toneCls(pct)}"><span class="d-sm-none">Scenario drop </span>${esc(Fmt.pct(pct, 1, { plus: true }))}${a.data_source === 'fallback' ? '<sup>*</sup>' : ''}</td>
            <td class="text-end pfm-m-hide">${anFmtEur(a.stressed_value_eur)}</td>
            <td class="text-end fw-semibold pfm-m-c2 ${toneCls(a.loss_eur)}">${signStr(a.loss_eur)}${anFmtEur(a.loss_eur)}</td>
        </tr>`;
    }).join('');
    const lossPct = parseFloat(d.total_loss_pct) || 0;
    return `
        <div class="row g-3 mb-4 row-cols-2 row-cols-md-4 pfm-kpi-row">
            <div class="col">${anKpiTile({ label: 'Current value', value: anFmtEur(d.portfolio_current_value_eur) })}</div>
            <div class="col">${anKpiTile({ label: 'Stressed value', value: anFmtEur(d.portfolio_stressed_value_eur) })}</div>
            <div class="col">${anKpiTile({ label: 'Estimated loss', value: `${signStr(d.total_loss_eur)}${anFmtEur(d.total_loss_eur)}`, tone: anSignTone(d.total_loss_eur) })}</div>
            <div class="col">${anKpiTile({ label: 'Loss %', value: esc(Fmt.pct(lossPct, 1, { plus: true })), tone: anSignTone(lossPct) })}</div>
        </div>
        ${assets.length === 0
            ? '<p class="text-muted small">No priced positions found.</p>'
            : `<div class="pfm-stress-split"><div class="pfm-stress-main"><div class="table-responsive">
                <table class="table table-sm table-hover mb-1 pfm-stress-table pfm-cardtable pfm-m-c2-end" style="--pfm-m-cols: minmax(0, 1fr) auto;">
                    <thead>
                        <tr>
                            <th>Holding</th>
                            <th class="text-end">Value</th>
                            <th class="text-end">Scenario drop</th>
                            <th class="text-end">Stressed</th>
                            <th class="text-end">Loss</th>
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
               </div>
               ${hasFallback ? '<p class="text-muted small mb-0">* Estimated: no historical market data for this asset, so the asset-type average is used.</p>' : ''}
               </div>${stressByTypePanelHtml(assets)}</div>`
        }`;
}

// Pure: the "By asset type" side panel of the historical replay.
function stressByTypePanelHtml(assets) {
    const rows = stressByTypeRows(assets);
    if (!rows.length) return '';
    const toneCls = (v) => ({ pos: 'text-success', neg: 'text-danger' }[anSignTone(v)] || '');
    const signStr = (v) => (parseFloat(v) > 0 ? '+' : '');
    return `<aside class="pfm-stress-side" aria-label="Loss by asset type"><h2 class="h6 dash-section-label">By asset type</h2>
        <table class="table table-sm mb-0 w-auto"><thead><tr><th>Type</th><th class="text-end">Value</th><th class="text-end">Loss</th><th class="text-end">%</th></tr></thead>
        <tbody>${rows.map(r => `<tr>
            <td><span class="pfm-tier-tag"><span class="pfm-swatch" style="background:${vizTypeColor(r.asset_type)};" aria-hidden="true"></span>${esc(vizTypeLabel(r.asset_type))}</span></td>
            <td class="text-end">${anFmtEur(r.value)}</td>
            <td class="text-end ${toneCls(r.loss)}">${signStr(r.loss)}${anFmtEur(r.loss)}</td>
            <td class="text-end text-muted">${esc(Fmt.pct(r.pct, 1))}</td></tr>`).join('')}</tbody></table></aside>`;
}
window.stressByTypePanelHtml = stressByTypePanelHtml;
window.stressResultsHtml = stressResultsHtml;

// ---------------------------------------------------------------------------
// Portfolio Comparison tab
// ---------------------------------------------------------------------------

// Module-level Chart.js instance for the portfolio comparison bar chart.
let _portfolioCompChart = null;

async function loadPortfolioComparison() {
    const body = document.getElementById('anPortfoliosBody');
    if (!body) return;
    body.innerHTML = '<div class="text-center text-muted py-4"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</div>';
    try {
        const data = await window.apiClient.getPortfolioComparison();
        if (!data || !data.length) {
            body.innerHTML = '<p class="text-muted small mb-0">No portfolios with transactions found.</p>';
            return;
        }

        // Horizontal bar chart: total return % per portfolio.
        const chartHtml = '<canvas id="portfolioComparisonChart" style="max-height:300px"></canvas>';
        // Build card grid HTML for per-portfolio detail.
        const fmtEur = v => Fmt.money(v, 'EUR', 0);
        const fmtPct = v => Fmt.pct(v, 2, { plus: true });
        const cards = data.map(p => {
            const retCls = p.total_return_pct >= 0 ? 'text-success' : 'text-danger';
            const irrCls = (p.irr_pct != null && p.irr_pct >= 0) ? 'text-success' : 'text-danger';
            return `
            <div class="col">
                <div class="card h-100 shadow-sm">
                    <div class="card-header fw-semibold">${esc(p.name)}</div>
                    <div class="card-body p-3">
                        <div class="d-flex justify-content-between mb-1">
                            <span class="text-muted small">Invested</span>
                            <span class="fw-semibold small">${Fmt.amt(fmtEur(p.invested_eur))}</span>
                        </div>
                        <div class="d-flex justify-content-between mb-1">
                            <span class="text-muted small">Value</span>
                            <span class="fw-semibold small">${Fmt.amt(fmtEur(p.current_value_eur))}</span>
                        </div>
                        <div class="d-flex justify-content-between mb-1">
                            <span class="text-muted small">Gain/loss</span>
                            <span class="fw-semibold small ${retCls}">${Fmt.amt(fmtEur(p.gain_loss_eur))}</span>
                        </div>
                        <div class="d-flex justify-content-between mb-1">
                            <span class="text-muted small">Return</span>
                            <span class="fw-semibold small ${retCls}">${fmtPct(p.total_return_pct)}</span>
                        </div>
                        <div class="d-flex justify-content-between mb-1">
                            <span class="text-muted small">IRR</span>
                            <span class="fw-semibold small ${irrCls}">${p.irr_pct != null ? fmtPct(p.irr_pct) : '—'}</span>
                        </div>
                        <div class="d-flex justify-content-between">
                            <span class="text-muted small">Assets / Transactions</span>
                            <span class="fw-semibold small">${p.asset_count} / ${p.transaction_count}</span>
                        </div>
                    </div>
                </div>
            </div>`;
        }).join('');

        body.innerHTML = `
            <div class="mb-4">${chartHtml}</div>
            <div class="row row-cols-1 row-cols-md-2 row-cols-lg-3 g-3">${cards}</div>`;

        const canvas = document.getElementById('portfolioComparisonChart');
        if (canvas) {
            if (_portfolioCompChart) {
                _portfolioCompChart.destroy();
                _portfolioCompChart = null;
            }
            const labels = data.map(p => p.name);
            const values = data.map(p => p.total_return_pct);
            const colors = data.map(p => p.total_return_pct >= 0 ? 'rgba(25,135,84,0.7)' : 'rgba(220,53,69,0.7)');
            _portfolioCompChart = new Chart(canvas, {
                type: 'bar',
                data: {
                    labels: labels,
                    datasets: [{
                        label: 'Total Return %',
                        data: values,
                        backgroundColor: colors,
                        borderColor: colors.map(c => c.replace('0.7', '1')),
                        borderWidth: 1,
                    }]
                },
                options: {
                    indexAxis: 'y',
                    responsive: true,
                    plugins: {
                        legend: { display: false },
                        tooltip: {
                            callbacks: {
                                label(item) {
                                    const v = item.raw;
                                    return ` ${Fmt.pct(v, 2, { plus: true })}`;
                                }
                            }
                        }
                    },
                    scales: {
                        x: {
                            title: { display: true, text: 'Total Return (%)' },
                            ticks: { callback: v => v + '%' }
                        }
                    }
                }
            });
        }
    } catch (err) {
        body.innerHTML = cardErrorHtml('the portfolio comparison', err, () => loadPortfolioComparison());
    }
}

// ---------------------------------------------------------------------------
// Watchlist page
// ---------------------------------------------------------------------------

// Watchlist sortable-table state (loadWatchlist is a plain function, not a method).
let _watchlistRows = [];
let _watchlistST = null;

async function loadWatchlist() {
    const tbody = document.querySelector('#watchlistTable tbody');
    if (!tbody) return;
    tbody.innerHTML = `
        <tr>
            <td colspan="8" class="text-center py-4">
                <span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>
                Loading watchlist (fetching live prices)…
            </td>
        </tr>`;
    try {
        const items = withoutPendingDeletes('watchlist', await window.apiClient.getWatchlist(), w => w.symbol);
        if (items.length === 0) {
            _watchlistRows = [];
            tbody.innerHTML = '<tr><td colspan="8" class="text-center text-muted py-4">Your watchlist is empty. Add a symbol above to start tracking it.</td></tr>';
            return;
        }
        // Asset type: its chart colour as a dot plus the word (the colour
        // follows the entity), not a saturated badge with the raw code.
        const typeTag = t => (t
            ? `<span class="badge pfm-chip pfm-tag pfm-tier-tag"><span class="pfm-swatch" style="background:${vizTypeColor(t)};" aria-hidden="true"></span>${esc(vizTypeLabel(t))}</span>`
            : '—');
        const renderWatchRow = (w) => {
            const price = w.current_price != null ? parseFloat(w.current_price) : null;
            const buyBelow = w.buy_below != null ? parseFloat(w.buy_below) : null;
            const dist = w.distance_to_buy_pct != null ? parseFloat(w.distance_to_buy_pct) : null;
            const inZone = !!w.in_buy_zone;
            const distCell = dist != null
                ? `<span class="${inZone ? 'text-success fw-semibold' : ''}">${Fmt.pct(dist, 1, { plus: true })}</span>`
                : '—';
            const symCell = inZone
                ? `<strong>${esc(w.symbol)}</strong> <span class="badge pfm-chip pfm-tag pfm-chip-good">Buy zone</span> ${assetLinks(w.symbol, w.name)}`
                : `<strong>${esc(w.symbol)}</strong> ${assetLinks(w.symbol, w.name)}`;
            return `
                <tr class="${inZone ? 'table-success' : ''}">
                    <td class="ps-3">${symCell}</td>
                    <td>${esc(w.name || '')}</td>
                    <td>${typeTag(w.asset_type)}</td>
                    <td class="text-end">${price != null ? price.toLocaleString(Fmt.loc(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'}</td>
                    <td class="text-end">${buyBelow != null ? buyBelow.toLocaleString(Fmt.loc(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'}</td>
                    <td class="text-end">${distCell}</td>
                    <td class="text-muted small">${esc(w.notes || '')}</td>
                    <td class="pe-3">
                        <button class="btn btn-sm btn-outline-danger" onclick="window.deleteWatchlistRow('${(w.symbol || '').replace(/'/g, "\\'")}', this)" title="Remove from watchlist" aria-label="Remove ${esc(w.name || w.symbol || '')} from watchlist">
                            <i class="bi bi-trash"></i>
                        </button>
                    </td>
                </tr>`;
        };
        _watchlistRows = items;

        // Above-table asset-type filter (consistent with Holdings/Assets); writes
        // into the table's state.filters, which applyTableState honours.
        const wTypeSel = document.getElementById('watchlistTypeFilter');
        if (wTypeSel) {
            if (!window.PREFS.tableState) window.PREFS.tableState = {};
            const st = window.PREFS.tableState.watchlist = window.PREFS.tableState.watchlist || { sort: null, filters: {} };
            st.filters = st.filters || {};
            const types = [...new Set(items.map(w => w.asset_type || 'other').filter(Boolean))].sort();
            const cur = st.filters.asset_type || 'all';
            wTypeSel.innerHTML = '<option value="all">All Asset Types</option>' +
                types.map(t => `<option value="${esc(t)}">${esc(vizTypeLabel(t))}</option>`).join('');
            wTypeSel.value = [...wTypeSel.options].some(o => o.value === cur) ? cur : 'all';
            if (!wTypeSel._bound) {
                wTypeSel._bound = true;
                wTypeSel.addEventListener('change', () => {
                    const s = window.PREFS.tableState.watchlist;
                    s.filters = s.filters || {};
                    s.filters.asset_type = wTypeSel.value;
                    savePrefs();
                    if (_watchlistST) _watchlistST.refresh();
                });
            }
        }

        _watchlistST = _watchlistST || makeSortableTable({
            table: document.getElementById('watchlistTable'),
            columns: [
                { key: 'symbol', type: 'text' }, { key: 'name', type: 'text' },
                { key: 'asset_type', type: 'text' }, { key: 'current_price', type: 'num' },
                { key: 'buy_below', type: 'num' }, { key: 'distance_to_buy_pct', type: 'num' },
                { key: 'notes', type: 'text' }, { key: null },
            ],
            getRows: () => _watchlistRows,
            renderRows: (rows, tb) => { tb.innerHTML = rows.length ? rows.map(renderWatchRow).join('') : '<tr><td colspan="8" class="text-center text-muted py-4">No watchlist items match the filter.</td></tr>'; },
            prefsKey: 'watchlist',
        });
        _watchlistST.refresh();
    } catch (err) {
        tbody.innerHTML = cardErrorRowHtml('the watchlist', err, () => loadWatchlist(), 8);
    }
}

// Undo toast instead of a confirmation (deferredDeleteRow, pfm_core.js).
window.deleteWatchlistRow = function(symbol, btn) {
    deferredDeleteRow(btn, {
        label: `${symbol} from the watchlist`,
        kind: 'watchlist',
        key: symbol,
        commit: () => window.apiClient.deleteWatchlist(symbol),
        onCommitted: () => loadWatchlist(),
    });
};

// ── Loans & Mortgage page ─────────────────────────────────────────────────
// Read-only view of one loan (overview, payments vs bank, what-if). Loans are
// added and edited on the Net Worth page. The helpers below are pure so the
// DOM-free tests can import them.

const LM_STATUS = {
    ok: { tone: 'good', label: 'OK' },
    differs: { tone: 'warn', label: 'Differs' },
    missing: { tone: 'bad', label: 'Not charged' },
    pending: { tone: '', label: 'Pending' },
};

function loanStatusBadge(status) {
    const m = LM_STATUS[status] || LM_STATUS.pending;
    return pfmTag(m.label, m.tone);
}
window.loanStatusBadge = loanStatusBadge;

/** The last n reconciliation rows, newest first. */
function loanRecentRows(rows, n) {
    return (rows || []).slice(-(n || 12)).reverse();
}
window.loanRecentRows = loanRecentRows;

/**
 * Query string for the what-if endpoint; null when nothing was entered.
 * A rate change (a new rate, or points) replaces the other options: the
 * server refuses to combine them.
 */
function loanWhatIfQuery(v) {
    const num = x => (x === '' || x === null || x === undefined ? null : Number(x));
    const parts = [];
    const add = (k, val) => parts.push(k + '=' + encodeURIComponent(val));
    const newRate = num(v.newRate), pts = num(v.ratePts);
    const rateOk = newRate !== null && !isNaN(newRate) && newRate >= 0;
    const ptsOk = !rateOk && pts !== null && !isNaN(pts) && pts !== 0;
    if (rateOk || ptsOk) {
        if (rateOk) add('new_rate_pct', String(newRate));
        else add('rate_change_pts', String(pts));
        if (v.rateFrom) add('rate_from', v.rateFrom);
        return parts.join('&');
    }
    const lump = num(v.lump), extra = num(v.extra), ret = num(v.returnPct);
    const lumpOk = lump !== null && !isNaN(lump) && lump > 0;
    const extraOk = extra !== null && !isNaN(extra) && extra > 0 && v.mode !== 'payment';
    if (!lumpOk && !extraOk) return null;
    if (lumpOk) {
        add('lump_sum', String(lump));
        if (v.date) add('lump_date', v.date);
    }
    if (extraOk) add('extra_monthly', String(extra));
    add('mode', v.mode === 'payment' ? 'payment' : 'term');
    if (ret !== null && !isNaN(ret)) add('invest_return_pct', String(ret));
    return parts.join('&');
}
window.loanWhatIfQuery = loanWhatIfQuery;

/** Months as "N y M m" for the before/after table. */
function loanMonthsText(months) {
    const m = Math.max(0, Math.round(months || 0));
    const y = Math.floor(m / 12), r = m % 12;
    return (y ? `${y} y ` : '') + `${r} m`;
}
window.loanMonthsText = loanMonthsText;

/** Before/after rows of a what-if result; `good` is true, false or null (no change). */
function loanWhatIfRows(res) {
    const b = res.baseline, s = res.scenario;
    const payDiff = s.monthly_payment_eur - b.monthly_payment_eur;
    const rows = [
        { label: 'Ends', before: Fmt.date(b.end_date), after: Fmt.date(s.end_date),
          delta: res.months_saved > 0 ? `${loanMonthsText(res.months_saved)} sooner` : '',
          good: res.months_saved > 0 ? true : null },
        { label: 'Monthly payment', before: fmtEurCents(b.monthly_payment_eur), after: fmtEurCents(s.monthly_payment_eur),
          delta: payDiff === 0 ? '' : `${payDiff < 0 ? '−' : '+'}${fmtEurCents(Math.abs(payDiff))}`,
          good: payDiff === 0 ? null : payDiff < 0 },
        { label: 'Interest still to pay', before: fmtEurWhole(b.interest_remaining_eur), after: fmtEurWhole(s.interest_remaining_eur),
          delta: res.interest_saved_eur ? `${res.interest_saved_eur > 0 ? '−' : '+'}${fmtEurWhole(Math.abs(res.interest_saved_eur))}` : '',
          good: res.interest_saved_eur ? res.interest_saved_eur > 0 : null },
    ];
    return rows;
}
window.loanWhatIfRows = loanWhatIfRows;

function loanWhatIfHtml(res) {
    const rc = res.rate_change;
    const cls = g => (g === null ? '' : g ? 'text-success' : 'text-danger');
    const rows = loanWhatIfRows(res).map(r => `<tr><td>${esc(r.label)}</td><td class="text-end">${esc(r.before)}</td><td class="text-end">${esc(r.after)}</td><td class="text-end ${cls(r.good)}">${esc(r.delta)}</td></tr>`).join('');
    let html = '';
    if (rc) {
        html += `<div class="mb-2">Rate ${esc(Fmt.num(rc.previous_rate_pct, 2, 2))}% → <strong>${esc(Fmt.num(rc.new_rate_pct, 2, 2))}%</strong> from ${esc(Fmt.date(rc.from_date))}, on a balance of ${fmtEurWhole(rc.balance_eur)}. The payment is recalculated over the payments that remain.</div>`;
    }
    html += `<div class="table-responsive"><table class="table table-sm mb-2"><thead><tr><th></th><th class="text-end">As scheduled</th><th class="text-end">${rc ? 'With new rate' : 'With extra'}</th><th class="text-end">Change</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    if (rc) {
        const more = rc.interest_diff_eur >= 0;
        html += `<div class="mb-2">${more ? 'Costs' : 'Saves'} <strong>${fmtEurWhole(Math.abs(rc.interest_diff_eur))}</strong> in interest over the rest of the loan and ${rc.payment_diff_eur >= 0 ? 'adds' : 'takes off'} ${fmtEurCents(Math.abs(rc.payment_diff_eur))} a month.</div>`;
    }
    const inv = res.invest;
    if (inv) {
        const diff = inv.gain_minus_interest_saved_eur;
        html += `<div class="border rounded p-2"><div class="fw-semibold">Investing it instead at ${esc(Fmt.num(inv.return_pct, 1, 1))}% a year</div>
            <div>Worth ${fmtEurWhole(inv.value_at_baseline_end_eur)} on ${esc(Fmt.date(res.baseline.end_date))}, a gain of ${fmtEurWhole(inv.gain_eur)} on ${fmtEurWhole(inv.contributed_eur)}.
            That is ${diff >= 0 ? `${fmtEurWhole(diff)} more` : `${fmtEurWhole(-diff)} less`} than the interest saved.</div>
            <div class="text-muted">${esc(inv.note)}</div></div>`;
    }
    return html;
}
window.loanWhatIfHtml = loanWhatIfHtml;

/**
 * A loan's remaining term in words from its months left: "8 months",
 * "1 year", "23 years 4 months"; "Paid off" at 0, "—" when unknown.
 * opts.compact gives the short form a phone tile fits ("23 y 4 mo",
 * "8 mo", "1 y"): the long one needs ~190px at the KPI size. Pure.
 */
function loanTimeLeftText(monthsLeft, opts) {
    if (monthsLeft === null || monthsLeft === undefined || monthsLeft === '') return '—';
    const m = Math.max(0, Math.round(Number(monthsLeft)));
    if (!isFinite(m)) return '—';
    if (m === 0) return 'Paid off';
    const years = Math.floor(m / 12);
    const months = m % 12;
    if (opts && opts.compact) {
        const parts = [];
        if (years) parts.push(`${years} y`);
        if (months || !years) parts.push(`${months} mo`);
        return parts.join(' ');
    }
    if (!years) return pluralize(months, 'month');
    return months ? `${pluralize(years, 'year')} ${pluralize(months, 'month')}` : pluralize(years, 'year');
}
window.loanTimeLeftText = loanTimeLeftText;

/** Summary cards: [{label, value, sub, help}]. */
function loanCards(overview) {
    const s = overview.summary, eq = overview.equity || {};
    const cards = [];
    if (s.principal_eur !== null && s.principal_eur !== undefined) {
        const pct = s.repaid_pct === null || s.repaid_pct === undefined ? '' : ` (${Fmt.num(s.repaid_pct, 1, 1)}%)`;
        cards.push({ label: 'Borrowed', value: fmtEurWhole(s.principal_eur),
            sub: `${fmtEurWhole(s.repaid_eur)} repaid${pct} since ${Fmt.date(s.start_date)}`,
            help: 'loanBorrowed' });
    }
    cards.push(
        { label: 'Balance today', value: fmtEurWhole(s.balance_eur),
          sub: `${s.months_left} payments left` },
        { label: 'Rate', value: `${Fmt.num(s.annual_rate_pct, 2, 2)}%`,
          sub: s.rate_as_of ? `as of ${Fmt.date(s.rate_as_of)}` : 'since the start' },
        { label: 'Monthly payment', value: fmtEurCents(s.monthly_payment_eur),
          sub: `this year so far: ${fmtEurWhole(s.principal_paid_this_year_eur)} principal, ${fmtEurWhole(s.interest_paid_this_year_eur)} interest` },
        // The headline is the time left; the end date is the sub-line.
        // valueShort: the phone form ("27 y 9 mo"); the long one is clipped
        // in a 137px tile at 390px.
        { label: 'Time left', value: loanTimeLeftText(s.months_left),
          valueShort: loanTimeLeftText(s.months_left, { compact: true }),
          sub: `ends ${Fmt.date(s.end_date)}, ${fmtEurWhole(s.interest_remaining_eur)} interest to pay`, help: 'loanInterestLeft' },
    );
    const paid = s.paid_to_date;
    if (paid && paid.complete) {
        cards.push({ label: 'Paid so far', value: fmtEurWhole(paid.total_eur),
            sub: `${fmtEurWhole(paid.principal_eur)} principal, ${fmtEurWhole(paid.interest_eur)} interest since ${Fmt.date(paid.from_date)}`,
            help: 'loanPaidToDate' });
    }
    if (eq.equity_eur === null || eq.equity_eur === undefined) {
        cards.push({ label: 'Equity', value: '—', sub: eq.reason || 'No property value', help: 'loanEquity' });
    } else {
        const asOf = (eq.property || []).map(p => p.as_of).filter(Boolean).sort()[0];
        cards.push({ label: 'Equity', value: fmtEurWhole(eq.equity_eur),
            sub: `${eq.ltv_pct === null ? '' : `${Fmt.num(eq.ltv_pct, 1, 1)}% loan-to-value`}${asOf ? `, property as of ${Fmt.date(asOf)}` : ''}${eq.note ? `. ${eq.note}` : ''}`,
            help: 'loanLtv' });
    }
    return cards;
}
window.loanCards = loanCards;

/**
 * One loan summary tile as a design-system KPI tile (kpi-card: uppercase
 * label, value, muted subline). A card with `help` carries its definition as
 * the label's tooltip. Loan figures are not signed gains, so no data-tone.
 * Pure; returns HTML.
 */
function loanKpiTileHtml(c) {
    const help = c.help ? ((window.METRIC_HELP || {})[c.help] || '') : '';
    const label = help
        ? `<div class="kpi-label mb-1" data-bs-toggle="tooltip" data-bs-trigger="hover focus click" tabindex="0" title="${escapeForAttr(help)}">${esc(c.label)} <i class="bi bi-info-circle" aria-hidden="true"></i></div>`
        : `<div class="kpi-label mb-1">${esc(c.label)}</div>`;
    return `<div class="col"><div class="card kpi-card h-100"><div class="card-body py-3">${label}`
        + (c.valueShort && c.valueShort !== c.value
            ? `<div class="kpi-value"><span class="d-none d-sm-inline">${esc(c.value)}</span><span class="d-sm-none">${esc(c.valueShort)}</span></div>`
            : `<div class="kpi-value">${esc(c.value)}</div>`)
        + `<div class="kpi-sub">${esc(c.sub).replace(/\d{4}-\d{2}-\d{2}/g, '<span class="text-nowrap">$&</span>')}</div></div></div></div>`;
}
window.loanKpiTileHtml = loanKpiTileHtml;

/** Series for the two charts from the yearly schedule. */
function loanChartModel(schedule) {
    const rows = schedule || [];
    return {
        years: rows.map(r => r.year),
        balance: rows.map(r => r.balance_end_eur),
        principal: rows.map(r => r.principal_paid_eur),
        interest: rows.map(r => r.interest_paid_eur),
        // years rebuilt from the rate history, drawn lighter than projected ones
        history: rows.map(r => !!r.history),
    };
}
window.loanChartModel = loanChartModel;

function _lmChartFrame(W, H, PAD, hi, ticks, step, years, xOf) {
    const innerH = H - PAD.top - PAD.bottom;
    const yOf = v => PAD.top + innerH - (v / (hi || 1)) * innerH;
    const every = Math.max(1, Math.ceil(years.length / (W < 480 ? 6 : 10)));
    return {
        yOf,
        axes: `${ticks.map(v => `<line x1="${PAD.left}" y1="${yOf(v).toFixed(1)}" x2="${W - PAD.right}" y2="${yOf(v).toFixed(1)}" ${SVG_GRID}/><text x="${PAD.left - 6}" y="${(yOf(v) + 4).toFixed(1)}" text-anchor="end" font-size="11" ${SVG_LABEL}>${fmtEurTick(v, step)}</text>`).join('')}
            ${years.map((y, i) => (i % every === 0 ? `<text x="${xOf(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="11" ${SVG_LABEL}>${y}</text>` : '')).join('')}
            <line x1="${PAD.left}" y1="${yOf(0).toFixed(1)}" x2="${W - PAD.right}" y2="${yOf(0).toFixed(1)}" ${SVG_AXIS}/>`,
    };
}

/** SVG markup of the balance line. */
function loanBalanceSvg(model, W) {
    const n = model.years.length;
    if (!n) return '';
    W = W || 560;
    const H = chartHeightFor(W, { min: 200, max: 320, ratio: 3.2 }), PAD = { top: 10, right: 12, bottom: 24, left: 52 };
    const innerW = W - PAD.left - PAD.right;
    const nt = niceTicks(0, Math.max(...model.balance, 1), 4);
    const xOf = i => PAD.left + (n === 1 ? innerW / 2 : (i / (n - 1)) * innerW);
    const f = _lmChartFrame(W, H, PAD, nt.hi, nt.ticks, nt.step, model.years, xOf);
    const hist = model.history || [];
    const firstForward = hist.findIndex(h => !h);
    const edge = firstForward < 0 ? n : firstForward;
    const seg = (from, to) => model.balance.slice(from, to).map((v, k) => `${k ? 'L' : 'M'}${xOf(from + k).toFixed(1)},${f.yOf(v).toFixed(1)}`).join(' ');
    // the dashed history line runs up to and including the first projected year
    const histPath = edge > 0 ? seg(0, Math.min(n, edge + 1)) : '';
    const fwdPath = edge < n ? seg(edge, n) : '';
    const dots = model.balance.map((v, i) => {
        const isHist = !!hist[i];
        const tip = chartTipHtml(String(model.years[i]) + (isHist ? ' (rate history)' : ''), [{ label: 'Balance at year end', value: fmtEurWhole(v), color: 'var(--viz-1)' }]);
        const mark = isHist
            ? `<circle cx="${xOf(i).toFixed(1)}" cy="${f.yOf(v).toFixed(1)}" r="${n > 25 ? 2 : 3}" fill="none" style="stroke:var(--viz-1)" stroke-width="1.5"/>`
            : `<circle cx="${xOf(i).toFixed(1)}" cy="${f.yOf(v).toFixed(1)}" r="${n > 25 ? 2 : 3}" style="fill:var(--viz-1)"/>`;
        return `<g data-chart-tip="${esc(tip)}"><circle cx="${xOf(i).toFixed(1)}" cy="${f.yOf(v).toFixed(1)}" r="9" fill="transparent"/>${mark}</g>`;
    }).join('');
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Loan balance by year" style="overflow:visible">${f.axes}${histPath ? `<path d="${histPath}" fill="none" style="stroke:var(--viz-1)" stroke-width="2" stroke-dasharray="4 3" stroke-linejoin="round" opacity="0.7"/>` : ''}${fwdPath ? `<path d="${fwdPath}" fill="none" style="stroke:var(--viz-1)" stroke-width="2" stroke-linejoin="round"/>` : ''}${dots}</svg>`;
}
window.loanBalanceSvg = loanBalanceSvg;

/** SVG markup of the stacked principal/interest bars. */
function loanPaidSvg(model, W) {
    const n = model.years.length;
    if (!n) return '';
    W = W || 560;
    const H = chartHeightFor(W, { min: 200, max: 320, ratio: 3.2 }), PAD = { top: 10, right: 12, bottom: 24, left: 52 };
    const innerW = W - PAD.left - PAD.right;
    const totals = model.principal.map((p, i) => p + model.interest[i]);
    const nt = niceTicks(0, Math.max(...totals, 1), 4);
    const slot = innerW / n;
    const barW = Math.max(3, slot - 2);
    const xOf = i => PAD.left + i * slot + slot / 2;
    const f = _lmChartFrame(W, H, PAD, nt.hi, nt.ticks, nt.step, model.years, xOf);
    const bars = model.years.map((y, i) => {
        const x = xOf(i) - barW / 2;
        const yP = f.yOf(model.principal[i]), yTop = f.yOf(totals[i]), base = f.yOf(0);
        const isHist = !!(model.history || [])[i];
        const tip = chartTipHtml(String(y) + (isHist ? ' (rate history)' : ''), [
            { label: 'Principal', value: fmtEurWhole(model.principal[i]), color: 'var(--viz-principal)' },
            { label: 'Interest', value: fmtEurWhole(model.interest[i]), color: 'var(--viz-interest)' },
        ]);
        return `<g data-chart-tip="${esc(tip)}"${isHist ? ' opacity="0.55"' : ''}><rect x="${(PAD.left + i * slot).toFixed(1)}" y="${PAD.top}" width="${slot.toFixed(1)}" height="${H - PAD.top - PAD.bottom}" fill="transparent"/>
            <rect x="${x.toFixed(1)}" y="${yP.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, base - yP).toFixed(1)}" style="fill:var(--viz-principal)"/>
            <rect x="${x.toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, yP - yTop).toFixed(1)}" style="fill:var(--viz-interest)"/></g>`;
    }).join('');
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Principal and interest paid by year" style="overflow:visible">${f.axes}${bars}</svg>`;
}
window.loanPaidSvg = loanPaidSvg;

/**
 * One "Payments vs bank" row. On a phone (.pfm-cardtable) month and status
 * sit left, the three figures stack right with their own labels.
 */
function loanReconRowHtml(r, scheduledLabel) {
    const diff = r.actual_eur ? `${r.difference_eur > 0 ? '+' : r.difference_eur < 0 ? '−' : ''}${fmtEurCents(Math.abs(r.difference_eur))}` : '—';
    return `
        <tr><td class="pfm-m-c1 pfm-date">${esc(Fmt.month(r.month))}</td><td class="text-end pfm-m-c2" data-m-label="${esc(scheduledLabel)}">${fmtEurCents(r.scheduled_eur)}</td>
        <td class="text-end pfm-m-c2" data-m-label="Bank">${r.actual_eur ? fmtEurCents(r.actual_eur) : '—'}</td>
        <td class="text-end pfm-m-c2" data-m-label="Difference">${diff}</td>
        <td class="pfm-m-c1">${loanStatusBadge(r.status)}</td></tr>`;
}
window.loanReconRowHtml = loanReconRowHtml;

/** Months before the recorded balance, compared with the rate-history payment. */
function loanBeforeAnchorHtml(rows) {
    const recent = loanRecentRows(rows, 12);
    const differs = rows.filter(r => r.status === 'differs').length;
    return `<details class="mt-2"><summary class="small fw-semibold">Before the recorded balance (from the rate history, ${rows.length} months${differs ? `, ${differs} differ` : ''})</summary>
        <div class="table-responsive mt-1"><table class="table table-sm mb-0 pfm-cardtable pfm-m-c2-end" style="--pfm-m-cols: minmax(0, 1fr) auto;"><thead><tr><th>Month</th><th class="text-end">Rate history</th><th class="text-end">Bank</th><th class="text-end">Difference</th><th>Status</th></tr></thead><tbody>${recent.map(r => loanReconRowHtml(r, 'Rate history')).join('')}</tbody></table></div>
        <div class="text-muted small">Newest 12 shown. A difference usually means a period's rate or balance is a little off.</div></details>`;
}
window.loanBeforeAnchorHtml = loanBeforeAnchorHtml;

function loanReconHtml(recon) {
    if (!recon || !recon.rows) {
        return `<p class="text-muted small mb-0">${esc((recon && recon.reason) || 'No bank data to compare with.')}</p>`;
    }
    const rows = loanRecentRows(recon.rows, 12);
    let html = !rows.length ? '<p class="text-muted small mb-0">No scheduled payment has fallen due yet.</p>' : `<div class="table-responsive"><table class="table table-sm mb-0 pfm-cardtable pfm-m-c2-end" style="--pfm-m-cols: minmax(0, 1fr) auto;"><thead><tr><th>Month</th><th class="text-end">Scheduled</th><th class="text-end">Bank</th><th class="text-end">Difference</th><th>Status</th></tr></thead><tbody>${rows.map(r => loanReconRowHtml(r, 'Scheduled')).join('')}</tbody></table></div>`;
    html += `<p class="text-muted small mb-0 mt-2">Debits in the category <strong>${esc(recon.category)}</strong>${recon.data_through ? `; statements reach ${esc(Fmt.date(recon.data_through))}` : ''}.</p>`;
    const before = recon.before_anchor || [];
    const compared = before.filter(b => b.compared);
    if (compared.length) {
        html += loanBeforeAnchorHtml(compared);
    }
    const plain = before.filter(b => !b.compared);
    if (plain.length) {
        html += `<p class="text-muted small mb-0">Before the schedule's start: ${plain.map(b => `${esc(Fmt.month(b.month))} ${fmtEurWhole(b.actual_eur)}`).join(', ')} (no scheduled payment to compare).</p>`;
    }
    return html;
}
window.loanReconHtml = loanReconHtml;

/** Yearly table rows; history years are muted with a badge. */
/**
 * Which yearly-table rows show before "Show all years": the current year and
 * `around` years each side; when the current year is outside the schedule
 * (a future or finished loan), the first `around * 2 + 1` rows. Pure.
 */
function loanScheduleVisible(years, currentYear, around = 2) {
    const ys = (years || []).map(Number);
    const idx = ys.indexOf(Number(currentYear));
    if (idx < 0) return ys.map((_, i) => i < around * 2 + 1);
    // keep the window full near either end of the schedule
    let lo = Math.max(0, idx - around);
    const hi = Math.min(ys.length - 1, lo + around * 2);
    lo = Math.max(0, hi - around * 2);
    return ys.map((_, i) => i >= lo && i <= hi);
}
window.loanScheduleVisible = loanScheduleVisible;

// opts.currentYear: rows outside loanScheduleVisible() get `hidden` and
// data-lm-extra (the "Show all years" toggle reveals them); the current year
// is bold. Without it every row shows.
function loanScheduleRowsHtml(schedule, opts = {}) {
    const rows = schedule || [];
    const cy = opts.currentYear;
    const visible = cy != null ? loanScheduleVisible(rows.map(r => r.year), cy) : null;
    return rows.map((r, i) => {
        const hist = !!r.history;
        const extraAttr = visible && !visible[i] ? ' hidden data-lm-extra="1"' : '';
        const now = cy != null && Number(r.year) === Number(cy);
        const extra = r.history_payments_count
            ? `<div class="text-muted small">incl. ${r.history_payments_count} before the recorded balance: ${fmtEurWhole(r.history_principal_paid_eur)} principal, ${fmtEurWhole(r.history_interest_paid_eur)} interest</div>`
            : '';
        return `<tr class="${hist ? 'table-secondary text-muted' : ''}${now ? ' fw-semibold' : ''}"${extraAttr}${now ? ' aria-current="date"' : ''}><td class="pfm-m-c1">${r.year}${hist ? ` ${pfmTag('History')}` : ''}${extra}</td><td class="text-end pfm-m-c2" data-m-label="Paid">${fmtEurWhole(r.payments_eur)}</td><td class="text-end pfm-m-c1" data-m-label="Principal">${fmtEurWhole(r.principal_paid_eur)}</td><td class="text-end pfm-m-c2" data-m-label="Interest">${fmtEurWhole(r.interest_paid_eur)}</td><td class="text-end pfm-m-c1" data-m-label="Balance">${fmtEurWhole(r.balance_end_eur)}</td></tr>`;
    }).join('');
}
window.loanScheduleRowsHtml = loanScheduleRowsHtml;

/**
 * Month-by-month payments grouped by year: one collapsible block per year.
 * The year of the next payment (or `openYear`) starts open; that payment is
 * highlighted. Rows rebuilt from the rate history carry a badge.
 */
function loanMonthlyHtml(payments, openYear) {
    const rows = payments || [];
    if (!rows.length) return '<p class="text-muted small mb-0">No payments scheduled.</p>';
    const next = rows.find(r => !r.paid);
    const open = String(openYear || (next ? next.date.slice(0, 4) : rows[rows.length - 1].date.slice(0, 4)));
    const years = [];
    rows.forEach(r => {
        const y = r.date.slice(0, 4);
        if (!years.length || years[years.length - 1].year !== y) years.push({ year: y, rows: [] });
        years[years.length - 1].rows.push(r);
    });
    return years.map(g => {
        const sum = k => g.rows.reduce((a, r) => a + (r[k] || 0), 0);
        const hist = g.rows.every(r => r.history);
        const body = g.rows.map(r => {
            const isNext = next && r.date === next.date;
            const cls = isNext ? 'table-primary' : (r.history ? 'table-secondary text-muted' : (r.paid ? '' : 'text-muted'));
            const tag = isNext ? ` ${pfmTag('Next')}` : (r.history ? ` ${pfmTag('History')}` : '');
            return `<tr class="${cls}"><td class="text-nowrap pfm-m-c1">${esc(Fmt.date(r.date))}${tag}</td><td class="text-end pfm-m-c2">${fmtEurCents(r.payment)}</td><td class="text-end pfm-m-c1" data-m-label="Principal">${fmtEurCents(r.principal)}</td><td class="text-end pfm-m-c2" data-m-label="Interest">${fmtEurCents(r.interest)}</td><td class="text-end pfm-m-c1" data-m-label="Balance after">${fmtEurWhole(r.balance)}</td></tr>`;
        }).join('');
        return `<details class="mb-1"${g.year === open ? ' open' : ''}><summary class="small"><span class="fw-semibold">${esc(g.year)}</span>${hist ? ` ${pfmTag('History')}` : ''} <span class="text-muted">· ${g.rows.length} payments · ${fmtEurWhole(sum('principal'))} principal, ${fmtEurWhole(sum('interest'))} interest</span></summary>
            <div class="table-responsive"><table class="table table-sm mb-2 pfm-cardtable pfm-m-c2-end" style="--pfm-m-cols: minmax(0, 1fr) auto;"><thead><tr><th>Date</th><th class="text-end">Payment</th><th class="text-end">Principal</th><th class="text-end">Interest</th><th class="text-end">Balance after</th></tr></thead><tbody>${body}</tbody></table></div></details>`;
    }).join('');
}
window.loanMonthlyHtml = loanMonthlyHtml;

/** Rate-history table body. */
function loanPeriodsHtml(periods) {
    if (!(periods || []).length) {
        return '<tr><td colspan="5" class="text-muted text-center py-2">No earlier rates yet.</td></tr>';
    }
    // Phone (.pfm-cardtable): date and note left, rate and balance right, the
    // two buttons in their own column so the note never squeezes them.
    return periods.map(p => `<tr><td class="pfm-m-c1 pfm-date">${esc(Fmt.date(p.from_date))}</td><td class="text-end pfm-m-c2">${esc(Fmt.num(p.annual_rate_pct, 3, 3))}%</td>
        <td class="text-end pfm-m-c2" data-m-label="Balance then">${p.balance_eur === null || p.balance_eur === undefined ? '—' : fmtEurWhole(p.balance_eur)}</td>
        <td class="small text-muted pfm-m-c1">${esc(p.note || '')}</td>
        <td class="text-end text-nowrap pfm-m-c3 pfm-m-span2"><button type="button" class="btn btn-sm btn-outline-secondary me-1" title="Edit" aria-label="Edit rate from ${esc(Fmt.date(p.from_date))}" data-period-edit="${Number(p.id)}"><i class="bi bi-pencil"></i></button><button type="button" class="btn btn-sm btn-outline-danger" title="Delete" aria-label="Delete rate from ${esc(Fmt.date(p.from_date))}" data-period-delete="${Number(p.id)}"><i class="bi bi-trash"></i></button></td></tr>`).join('');
}
window.loanPeriodsHtml = loanPeriodsHtml;

/** What the rate-history card says about what has been paid so far. */
function loanPaidToDateHtml(summary) {
    const p = summary && summary.paid_to_date;
    if (!summary || !summary.anchored) {
        return '<span class="text-muted">The schedule already runs from the loan start, so nothing earlier is missing. Rate history applies once the loan has a recorded balance and rate date (Net Worth → Loans → Rate change).</span>';
    }
    if (!p || !p.complete) {
        return `<span class="text-muted">The schedule runs from the balance recorded on ${esc(Fmt.date(summary.anchor_date))}; what was paid before is unknown. Add the rates the loan had since the start to rebuild it.</span>`;
    }
    let html = `Paid since ${esc(Fmt.date(p.from_date))}: <strong>${fmtEurWhole(p.principal_eur)}</strong> principal and <strong>${fmtEurWhole(p.interest_eur)}</strong> interest in ${p.payments_count} payments.`;
    if (p.anchor_gap_eur !== null && p.anchor_gap_eur !== undefined && Math.abs(p.anchor_gap_eur) > 1) {
        html += ` <span class="text-warning">The history ends ${fmtEurWhole(Math.abs(p.anchor_gap_eur))} ${p.anchor_gap_eur > 0 ? 'above' : 'below'} the recorded balance: check the rates or add a balance to a period.</span>`;
    }
    return html;
}
window.loanPaidToDateHtml = loanPaidToDateHtml;

/** Request body of a rate period from the form values, or {error}. */
function loanPeriodPayload(v) {
    if (!v.from) return { error: 'Choose the date the rate applies from.' };
    const rate = v.rate === '' || v.rate === null || v.rate === undefined ? NaN : Number(v.rate);
    if (isNaN(rate) || rate < 0 || rate > 50) return { error: 'The rate must be between 0 and 50 %.' };
    const body = { from_date: v.from, annual_rate_pct: rate, note: (v.note || '').trim() || null };
    if (v.balance === '' || v.balance === null || v.balance === undefined) {
        body.balance_eur = null;
    } else {
        const b = Number(v.balance);
        if (isNaN(b) || b < 0) return { error: 'The balance cannot be negative.' };
        body.balance_eur = b;
    }
    return { body };
}
window.loanPeriodPayload = loanPeriodPayload;

/** Query string of the detect call from the loan form's current values. */
function loanDetectQuery(v) {
    const parts = [];
    const add = (k, val) => parts.push(k + '=' + encodeURIComponent(val));
    if (v.category) add('category', v.category);
    if (v.description) add('description', v.description);
    const principal = Number(v.principal), term = parseInt(v.term, 10);
    if (principal > 0) add('principal', String(principal));
    if (term > 0) add('term_months', String(term));
    return parts.join('&');
}
window.loanDetectQuery = loanDetectQuery;

/**
 * Turn a detect proposal into form values and a message. Only keys the
 * proposal knows are returned; the user still saves by hand.
 */
function loanDetectFill(proposal) {
    if (!proposal || !proposal.found) {
        return { fields: {}, message: (proposal && proposal.reason) || 'Nothing detected.', ok: false };
    }
    const f = proposal.form || {};
    const fields = {};
    const map = { start_date: 'nwLoanStart', annual_rate_pct: 'nwLoanRate', principal: 'nwLoanPrincipal',
        term_months: 'nwLoanTerm', rate_as_of: 'nwLoanRateAsOf', balance_as_of: 'nwLoanBalanceAsOf' };
    Object.entries(map).forEach(([key, id]) => { if (f[key] !== undefined && f[key] !== null) fields[id] = f[key]; });
    let message = `Found a payment of ${fmtEurCents(proposal.monthly_payment_eur)} a month over ${proposal.months_observed} months, first on ${Fmt.date(proposal.first_payment_date)}.`;
    const periods = proposal.rate_periods || [];
    if (periods.length) {
        message += ` Earlier rates to add under Rate history after saving: ${periods.map(p => `${Fmt.date(p.from_date)} ${Fmt.num(p.annual_rate_pct, 3, 3)}%`).join(', ')}.`;
    }
    if (proposal.rates_reason) message += ` ${proposal.rates_reason}`;
    (proposal.notes || []).forEach(n => { message += ` ${n}`; });
    return { fields, message, ok: true };
}
window.loanDetectFill = loanDetectFill;

let _lmLoans = [];
let _lmLoanId = null;
let _lmWiTimer = null;
let _lmWiSeq = 0;

async function loadLoansPage() {
    const $ = id => document.getElementById(id);
    _lmWire();
    $('lmStatus').textContent = 'Loading…';
    try {
        _lmLoans = await window.apiClient.getLoans();
    } catch (err) {
        $('lmStatus').innerHTML = cardErrorHtml('your loans', err, 'loadLoansPage');
        return;
    }
    $('lmStatus').textContent = '';
    const has = _lmLoans.length > 0;
    $('lmEmpty').style.display = has ? 'none' : 'block';
    $('lmContent').style.display = has ? 'block' : 'none';
    $('lmPicker').classList.toggle('d-none', _lmLoans.length <= 1);
    if (!has) return;
    if (!_lmLoans.some(l => l.id === _lmLoanId)) _lmLoanId = _lmLoans[0].id;
    $('lmLoanSelect').innerHTML = _lmLoans.map(l => `<option value="${Number(l.id)}" ${l.id === _lmLoanId ? 'selected' : ''}>${esc(l.name)}</option>`).join('');
    await _lmLoadOverview();
}
window.loadLoansPage = loadLoansPage;

function _lmWire() {
    const $ = id => document.getElementById(id);
    if ($('lmLoanSelect').dataset.wired) return;
    $('lmLoanSelect').dataset.wired = '1';
    $('lmLoanSelect').addEventListener('change', e => {
        _lmLoanId = parseInt(e.target.value, 10);
        $('lmCategory').value = '';
        _lmLoadOverview();
    });
    $('lmCategory').addEventListener('change', () => _lmLoadOverview());
    $('lmPeriodForm').addEventListener('submit', _lmSavePeriod);
    $('lmPeriodCancel').addEventListener('click', _lmResetPeriodForm);
    $('lmPeriodsBody').addEventListener('click', e => {
        const edit = e.target.closest('[data-period-edit]');
        const del = e.target.closest('[data-period-delete]');
        if (edit) _lmEditPeriod(Number(edit.dataset.periodEdit));
        if (del) _lmDeletePeriod(Number(del.dataset.periodDelete), del);
    });
    ['lmWiLump', 'lmWiDate', 'lmWiExtra', 'lmWiMode', 'lmWiReturn', 'lmWiNewRate', 'lmWiRatePts', 'lmWiRateFrom'].forEach(id => {
        const el = $(id);
        el.addEventListener('input', _lmScheduleWhatIf);
        el.addEventListener('change', _lmScheduleWhatIf);
    });
}

// "Show all N years" under the yearly table; hidden when every row shows.
function _lmScheduleToggle() {
    const btn = document.getElementById('lmScheduleAll');
    const body = document.getElementById('lmScheduleBody');
    if (!btn || !body) return;
    const extra = body.querySelectorAll('tr[data-lm-extra]');
    const total = body.querySelectorAll('tr').length;
    btn.hidden = !extra.length;
    const label = showing => (showing ? 'Show fewer years' : `Show all ${total} years`);
    btn.textContent = label(false);
    btn.setAttribute('aria-expanded', 'false');
    btn.onclick = () => {
        const showing = btn.getAttribute('aria-expanded') === 'true';
        extra.forEach(tr => { tr.hidden = showing; });
        btn.setAttribute('aria-expanded', String(!showing));
        btn.textContent = label(!showing);
    };
}

async function _lmLoadOverview() {
    const $ = id => document.getElementById(id);
    const id = _lmLoanId;
    $('lmStatus').textContent = 'Loading…';
    try {
        const ov = await window.apiClient.getLoanOverview(id, $('lmCategory').value.trim());
        if (id !== _lmLoanId) return;
        $('lmStatus').textContent = '';
        $('lmCards').innerHTML = loanCards(ov).map(loanKpiTileHtml).join('');
        const note = $('lmAnchorNote');
        note.textContent = ov.summary.anchor_note || '';
        note.style.display = ov.summary.anchor_note ? 'block' : 'none';
        const model = loanChartModel(ov.schedule);
        // Drawn at the real width (no scaled-up viewBox, so labels stay 11px).
        const W = Math.max(320, $('lmBalanceChart').clientWidth || 560);
        $('lmBalanceChart').innerHTML = loanBalanceSvg(model, W);
        $('lmPaidChart').innerHTML = loanPaidSvg(model, W);
        $('lmScheduleBody').innerHTML = loanScheduleRowsHtml(ov.schedule, { currentYear: new Date().getFullYear() });
        _lmScheduleToggle();
        $('lmMonthlyBody').innerHTML = loanMonthlyHtml(ov.payments);
        const hasHistory = (ov.schedule || []).some(r => r.history);
        $('lmHistoryLegend').style.display = hasHistory ? 'block' : 'none';
        _lmRenderPeriods(ov);
        // the yearly table starts collapsed on a phone
        $('lmScheduleDetails').open = window.innerWidth >= 768;
        const recon = ov.reconciliation;
        $('lmReconBody').innerHTML = loanReconHtml(recon);
        const hint = $('lmReconHint');
        hint.textContent = (recon && recon.hint) || '';
        hint.style.display = recon && recon.hint ? 'block' : 'none';
        if (recon && recon.category && !$('lmCategory').value) $('lmCategory').placeholder = recon.category;
        initTooltips();
        _lmFillCategories();
        _lmScheduleWhatIf();
    } catch (err) {
        $('lmStatus').innerHTML = cardErrorHtml('this loan', err, () => _lmLoadOverview());
    }
}

let _lmPeriods = [];

function _lmRenderPeriods(ov) {
    const $ = id => document.getElementById(id);
    _lmPeriods = withoutPendingDeletes('rate-period', ov.rate_periods || []);
    $('lmRateHistoryHelp').setAttribute('title', (window.METRIC_HELP || {}).loanRateHistory || '');
    $('lmPeriodsBody').innerHTML = loanPeriodsHtml(_lmPeriods);
    $('lmPaidToDate').innerHTML = loanPaidToDateHtml(ov.summary);
    // periods describe the time before the recorded balance, so they need one
    const anchored = !!ov.summary.anchored;
    $('lmPeriodForm').querySelectorAll('input,button').forEach(el => { el.disabled = !anchored; });
    if ($('lmPeriodToggle')) $('lmPeriodToggle').disabled = !anchored;
    $('lmPeriodStatus').textContent = '';
}

function _lmResetPeriodForm() {
    const $ = id => document.getElementById(id);
    $('lmPeriodForm').reset();
    $('lmPeriodId').value = '';
    $('lmPeriodSubmit').textContent = 'Add period';
}

function _lmEditPeriod(id) {
    const $ = id2 => document.getElementById(id2);
    const p = _lmPeriods.find(x => Number(x.id) === id);
    if (!p) return;
    $('lmPeriodId').value = String(p.id);
    $('lmPeriodFrom').value = p.from_date;
    $('lmPeriodRate').value = p.annual_rate_pct;
    $('lmPeriodBalance').value = p.balance_eur === null || p.balance_eur === undefined ? '' : p.balance_eur;
    $('lmPeriodNote').value = p.note || '';
    $('lmPeriodSubmit').textContent = 'Save period';
    // The form is behind the "Add period" toggle: Edit opens it.
    nwOpenDisclosure('lmPeriodWrap', () => $('lmPeriodFrom').focus());
}

async function _lmSavePeriod(e) {
    e.preventDefault();
    const $ = id => document.getElementById(id);
    const status = $('lmPeriodStatus');
    const r = loanPeriodPayload({ from: $('lmPeriodFrom').value, rate: $('lmPeriodRate').value,
        balance: $('lmPeriodBalance').value, note: $('lmPeriodNote').value });
    if (r.error) { status.className = 'small text-danger'; status.textContent = r.error; return; }
    status.className = 'small text-muted'; status.textContent = 'Saving…';
    try {
        const editing = $('lmPeriodId').value;
        if (editing) await window.apiClient.updateLoanRatePeriod(_lmLoanId, editing, r.body);
        else await window.apiClient.createLoanRatePeriod(_lmLoanId, r.body);
        _lmResetPeriodForm();
        await _lmLoadOverview();
        notify(editing ? 'Saved the rate period.' : 'Added the rate period.', 'success');
    } catch (err) { status.className = 'small text-danger'; status.textContent = `Couldn't save the rate period: ${errText(err)}.`; }
}

// Undo toast instead of a confirmation; btn is the row's delete button.
function _lmDeletePeriod(id, btn) {
    const loanId = _lmLoanId;
    const p = (_lmPeriods || []).find(r => String(r.id) === String(id));
    deferredDeleteRow(btn, {
        label: p ? `rate period from ${Fmt.date(p.from_date)} (${Fmt.num(p.annual_rate_pct, 3, 3)}%)` : 'rate period',
        kind: 'rate-period',
        key: id,
        commit: () => window.apiClient.deleteLoanRatePeriod(loanId, id),
        onCommitted: () => _lmLoadOverview(),
    });
}

async function _lmFillCategories() {
    const list = document.getElementById('lmCategoryList');
    if (!list || list.dataset.filled) return;
    try {
        const cats = await window.apiClient.getSpendingCategories();
        list.innerHTML = (Array.isArray(cats) ? cats : []).map(c => `<option value="${escapeForAttr(typeof c === 'string' ? c : c.name)}">`).join('');
        list.dataset.filled = '1';
    } catch (err) { /* the field still works as free text */ }
}

function _lmScheduleWhatIf() {
    clearTimeout(_lmWiTimer);
    const $ = id => document.getElementById(id);
    const mode = $('lmWiMode').value;
    // a rate change is run on its own, so the repayment options step aside
    const rateSet = $('lmWiNewRate').value !== '' || $('lmWiRatePts').value !== '';
    $('lmWiNewRate').disabled = $('lmWiRatePts').value !== '' && $('lmWiNewRate').value === '';
    $('lmWiRatePts').disabled = $('lmWiNewRate').value !== '';
    ['lmWiLump', 'lmWiDate', 'lmWiMode', 'lmWiReturn'].forEach(id => { $(id).disabled = rateSet; });
    // extra per month only applies when finishing sooner
    $('lmWiExtra').disabled = rateSet || mode === 'payment';
    _lmWiTimer = setTimeout(_lmRunWhatIf, 350);
}

async function _lmRunWhatIf() {
    const $ = id => document.getElementById(id);
    const q = loanWhatIfQuery({
        lump: $('lmWiLump').value, date: $('lmWiDate').value, extra: $('lmWiExtra').value,
        mode: $('lmWiMode').value, returnPct: $('lmWiReturn').value,
        newRate: $('lmWiNewRate').value, ratePts: $('lmWiRatePts').value, rateFrom: $('lmWiRateFrom').value,
    });
    const out = $('lmWiResult');
    if (!q) { out.className = 'small text-muted'; out.textContent = 'Enter an amount or a new rate to see the effect.'; return; }
    const seq = ++_lmWiSeq;
    try {
        const res = await window.apiClient.getLoanWhatIf(_lmLoanId, q);
        if (seq !== _lmWiSeq) return;
        out.className = 'small';
        out.innerHTML = loanWhatIfHtml(res);
    } catch (err) {
        if (seq !== _lmWiSeq) return;
        out.className = 'small text-danger';
        out.textContent = err.message;
    }
}
