// pfm_spending.js — the Spending page.
// Classic script sharing one global scope; load order is defined in index.html.

// Spending Page
// ---------------------------------------------------------------------------

// Groups selected spending rows by description for AI suggestion review —
// one representative per unique description, keeping every matching row's
// id so an accepted suggestion can be applied to all of them at once.
// Cuts LLM cost/latency: a real account can have the same merchant
// description repeated dozens of times.
function dedupSpendingRowsByDescription(rows) {
    const groups = new Map();
    (rows || []).forEach(r => {
        if (!groups.has(r.description)) {
            groups.set(r.description, {
                description: r.description,
                date: r.date,
                amount: r.amount,
                currency: r.currency,
                category: r.category,
                ids: [],
            });
        }
        groups.get(r.description).ids.push(r.id);
    });
    return Array.from(groups.values());
}
window.dedupSpendingRowsByDescription = dedupSpendingRowsByDescription;

// Pure: the Description cell — the cleaned merchant name first, the raw bank
// text underneath when it differs, so both stay searchable by eye.
function spDescriptionCellHtml(row) {
    const desc = row.description || '';
    const merchant = (row.merchant || '').trim();
    if (!merchant || merchant === desc) return esc(desc);
    return `${esc(merchant)}<div class="small text-muted sp-raw-desc">${esc(desc)}</div>`;
}
window.spDescriptionCellHtml = spDescriptionCellHtml;

// Pure: the class for a Spending amount. An expense is normal life and keeps
// the body text colour (its minus sign already says which way it went); only
// money coming in (income, refunds) is green. Zero stays plain.
function spAmountClass(amount) {
    return Number(amount) > 0 ? 'pfm-amt-in' : '';
}
window.spAmountClass = spAmountClass;

const _SP_CADENCE_LABELS = { weekly: 'Week', monthly: 'Month', quarterly: 'Quarter', yearly: 'Year' };

// Pure: short cadence label for the Recurring table's "Every" column.
function recurringCadenceLabel(cadence) {
    return _SP_CADENCE_LABELS[cadence] || cadence;
}
window.recurringCadenceLabel = recurringCadenceLabel;

// Pure: status + price-change badges for one recurring series.
function recurringStatusBadges(item) {
    // Quiet chips: red only for a missed charge, amber for something to
    // re-check (came back, price up), neutral for settled states.
    const chip = (tone, title, text) => `<span class="badge pfm-chip pfm-tag${tone ? ' pfm-chip-' + tone : ''}"${title ? ` title="${title}"` : ''}>${text}</span>`;
    const badges = [];
    if (item.status === 'missed') badges.push(chip('bad', 'A statement covering the due date is imported, but the charge isn&#39;t in it', 'Missed'));
    if (item.status === 'ended') badges.push(chip('', '', 'Ended'));
    if (item.status === 'cancelled') badges.push(chip('', 'You marked this as cancelled; it is left out of the yearly total and the forecast', 'Cancelled'));
    if (item.status === 'paid_elsewhere') badges.push(chip('', 'You pay this another way (cash, another account); it still counts in the yearly total but not in the forecast', 'Paid another way'));
    if (item.resolution_stale) badges.push(chip('warn', 'Charged again since you marked it. It counts as active; clear the mark or mark it again.', 'Came back'));
    const pct = item.price_change_pct;
    if (pct != null) {
        badges.push(pct > 0
            ? chip('warn', 'Last charge vs the one before', `▲ +${pct}%`)
            : chip('good', 'Last charge vs the one before', `▼ ${pct}%`));
    }
    return badges.join(' ');
}
window.recurringStatusBadges = recurringStatusBadges;

async function _loadSpRecurring() {
    const body = document.getElementById('spRecurringBody');
    const totals = document.getElementById('spRecurringTotals');
    if (!body) return;
    const includeEnded = !!document.getElementById('spRecurringShowEnded')?.checked;
    const sort = window._spRecurringSort || 'status';
    document.getElementById('spRecurringSortStatus')?.classList.toggle('active', sort === 'status');
    document.getElementById('spRecurringSortCost')?.classList.toggle('active', sort === 'yearly_cost');
    let data;
    try {
        data = await window.apiClient.getSpendingRecurring({ includeEnded, sort });
    } catch (err) {
        if (totals) totals.textContent = '';
        body.innerHTML = cardErrorRowHtml('recurring charges', err, () => _loadSpRecurring(), 7);
        return;
    }
    const items = data.items || [];
    if (totals) totals.innerHTML = items.length ? recurringTotalsHtml(recurringTotalsModel(data)) : '';
    body.innerHTML = items.length ? items.map(i => `
        <tr class="${(i.status === 'ended' || i.status === 'cancelled') ? 'text-muted' : ''}">
            <td class="ps-3 text-break"><a href="#" class="sp-recurring-merchant" data-merchant="${escapeForAttr(i.merchant)}" data-portfolio-id="${escapeForAttr(i.portfolio_id)}" title="Show these transactions">${esc(i.merchant)}</a>
                <div class="small text-muted">${esc(i.category)}</div>
                <div class="small text-muted d-sm-none">${esc(recurringCadenceLabel(i.cadence))}${i.next_expected ? ` · next <span class="text-nowrap">${esc(Fmt.date(i.next_expected))}</span>` : ''}</div>
                ${i.resolution && i.resolution.note ? `<div class="small text-muted text-break"><i class="bi bi-chat-left-text me-1"></i>${esc(i.resolution.note)}</div>` : ''}</td>
            <td class="d-none d-md-table-cell">${esc(i.account_name || '')}</td>
            <td class="d-none d-sm-table-cell">${esc(recurringCadenceLabel(i.cadence))}</td>
            <td class="text-end text-nowrap">${Fmt.money(i.typical_amount, i.currency, 2)}</td>
            <td class="text-nowrap d-none d-sm-table-cell">${Fmt.date(i.next_expected)}</td>
            <td class="text-end d-none d-sm-table-cell">${Fmt.money(i.annual_amount, i.currency, 0)}</td>
            <td class="pe-3 text-end"><div class="d-flex flex-wrap justify-content-end align-items-center gap-1">${recurringStatusBadges(i)}${recurringMenuHtml(i)}</div></td>
        </tr>`).join('')
        : '<tr><td colspan="7" class="text-center text-muted py-3">No recurring charges found yet. They show up after three regular charges (two for yearly ones).</td></tr>';
}

function _wireSpRecurringTab() {
    const tabBtn = document.getElementById('spTabBtnRecurring');
    if (tabBtn && !tabBtn.dataset.wired) {
        tabBtn.dataset.wired = '1';
        tabBtn.addEventListener('shown.bs.tab', _loadSpRecurring);
    }
    const showEnded = document.getElementById('spRecurringShowEnded');
    if (showEnded && !showEnded.dataset.wired) {
        showEnded.dataset.wired = '1';
        showEnded.addEventListener('change', _loadSpRecurring);
    }
    const setSort = sort => { window._spRecurringSort = sort; _loadSpRecurring(); };
    const sortStatus = document.getElementById('spRecurringSortStatus');
    if (sortStatus && !sortStatus.dataset.wired) {
        sortStatus.dataset.wired = '1';
        sortStatus.addEventListener('click', () => setSort('status'));
    }
    const sortCost = document.getElementById('spRecurringSortCost');
    if (sortCost && !sortCost.dataset.wired) {
        sortCost.dataset.wired = '1';
        sortCost.addEventListener('click', () => setSort('yearly_cost'));
    }
    const body = document.getElementById('spRecurringBody');
    if (body && !body.dataset.wired) {
        body.dataset.wired = '1';
        body.addEventListener('click', async (e) => {
            const link = e.target.closest('.sp-recurring-merchant');
            if (!link) {
                const resBtn = e.target.closest('.sp-rec-res');
                if (resBtn) {
                    e.preventDefault();
                    await _spRecurringResolve(resBtn.dataset.action, parseInt(resBtn.dataset.portfolioId, 10), resBtn.dataset.merchant);
                }
                return;
            }
            e.preventDefault();
            const search = document.getElementById('spSearch');
            if (search) search.value = link.dataset.merchant;
            // Scope to the series' own account and clear every other filter
            // that might otherwise hide the very transactions this link
            // promises to show (a stale date range, min-amount, sign or
            // category filter left over from a previous look at the table).
            const accountFilter = document.getElementById('spAccountFilter');
            if (accountFilter) accountFilter.value = link.dataset.portfolioId;
            const fromEl = document.getElementById('spFromDate');
            if (fromEl) fromEl.value = '';
            const toEl = document.getElementById('spToDate');
            if (toEl) toEl.value = '';
            const minAbsEl = document.getElementById('spMinAbsAmount');
            if (minAbsEl) minAbsEl.value = '';
            window._spAmountSign = null;
            document.getElementById('spAmountSignNegative')?.classList.remove('active');
            document.getElementById('spAmountSignPositive')?.classList.remove('active');
            const transferSel = document.getElementById('spTransferFilter');
            if (transferSel) transferSel.value = '';
            window._spCategoryFilterSelected = null;
            _updateCategoryFilterButtonLabel();
            window._spTxState.page = 0;
            bootstrap.Tab.getOrCreateInstance(document.getElementById('spTabBtnTransactions')).show();
            await _fetchAndRenderSpendingTable();
        });
    }
}

// Pure: one-line summary of a rule's optional conditions for the Rules table.
// Amounts are in each row's own currency, so no currency symbol is shown.
function ruleConditionSummary(rule, accountNames) {
    const parts = [];
    if (rule.portfolio_id != null) {
        parts.push((accountNames || {})[rule.portfolio_id] || `Account #${rule.portfolio_id} (deleted)`);
    }
    if (rule.amount_sign === 'negative') parts.push('money out');
    else if (rule.amount_sign === 'positive') parts.push('money in');
    const min = rule.min_amount, max = rule.max_amount;
    if (min != null && max != null) parts.push(`${Fmt.num(min, 2, 2)}–${Fmt.num(max, 2, 2)}`);
    else if (min != null) parts.push(`≥ ${Fmt.num(min, 2, 2)}`);
    else if (max != null) parts.push(`≤ ${Fmt.num(max, 2, 2)}`);
    return parts.length ? parts.join(' · ') : 'Any';
}
window.ruleConditionSummary = ruleConditionSummary;

// Pure: the <option> to inject for a rule's account condition when that
// portfolio isn't in the Only-for-account select (deleted) — same fallback
// label as ruleConditionSummary, so editing the rule and saving without
// touching that field keeps the id instead of the select silently reverting
// to "" (which the full-payload PUT would send as amount_sign-style
// null-clears-the-condition, dropping the restriction unnoticed).
function spDeletedAccountOptionHtml(portfolioId) {
    return `<option value="${escapeForAttr(portfolioId)}">${esc(`Account #${portfolioId} (deleted)`)}</option>`;
}
window.spDeletedAccountOptionHtml = spDeletedAccountOptionHtml;

// Pure: raw Rules-form values → the API payload (blank → null, text → number).
function spRulePayloadFromForm(v) {
    const num = s => (s === '' || s == null) ? null : Number(s);
    return {
        pattern: String(v.pattern || '').trim(),
        category: String(v.category || '').trim(),
        priority: (v.priority === '' || v.priority == null) ? 100 : Number(v.priority),
        portfolio_id: v.portfolioId ? Number(v.portfolioId) : null,
        amount_sign: v.sign || null,
        min_amount: num(v.min),
        max_amount: num(v.max),
    };
}
window.spRulePayloadFromForm = spRulePayloadFromForm;

// Rebuilds the Only-for-account <option>s from the current bank accounts
// (window._spAccountNames) — the one place that clears away any synthetic
// "(deleted)" option _ensureRuleAccountSelection added below, so neither a
// data refresh nor cancelling out of an edit leaves it behind once the form
// no longer needs it.
function _rebuildRuleAccountOptions(select) {
    if (!select) return;
    const names = window._spAccountNames || {};
    select.innerHTML = '<option value="">Any account</option>'
        + Object.entries(names).map(([id, name]) => `<option value="${id}">${esc(name)}</option>`).join('');
}

// Sets `select`'s value to `id` (or '' when nullish), adding a synthetic
// spDeletedAccountOptionHtml option first if `id` has no matching <option> —
// otherwise assigning an unknown value resets a <select> to "" silently.
// Covers both loading a rule into the form (editSpendingRule) and a
// _refreshSpendingData rebuild while that rule is still mid-edit.
function _ensureRuleAccountSelection(select, id) {
    if (!select) return;
    const value = (id == null || id === '') ? '' : String(id);
    select.value = value;
    if (value && select.value !== value) {
        select.insertAdjacentHTML('beforeend', spDeletedAccountOptionHtml(value));
        select.value = value;
    }
}

function _readSpRuleForm() {
    const val = id => document.getElementById(id)?.value ?? '';
    return spRulePayloadFromForm({
        pattern: val('spRulePattern'),
        category: _resolveCategoryInput(val('spRuleCategory')),
        priority: val('spRulePriority'),
        portfolioId: val('spRuleAccount'),
        sign: val('spRuleSign'),
        min: val('spRuleMin'),
        max: val('spRuleMax'),
    });
}

function _resetSpRuleForm() {
    const form = document.getElementById('spRuleAddForm');
    if (!form) return;
    form.reset();
    delete form.dataset.editId;
    const submit = document.getElementById('spRuleSubmitBtn');
    if (submit) submit.innerHTML = '<i class="bi bi-plus-lg me-1"></i>Add';
    document.getElementById('spRuleCancelEdit')?.classList.add('d-none');
    const preview = document.getElementById('spRulePreview');
    if (preview) preview.textContent = '';
    // form.reset() restores values, not options — drop any synthetic
    // "(deleted)" option _ensureRuleAccountSelection added while editing.
    _rebuildRuleAccountOptions(document.getElementById('spRuleAccount'));
}

// Cap on unique descriptions sent to the LLM per "Suggest categories (AI)"
// click — a real account's uncategorized backlog can have 1000+ unique
// descriptions; sending them all in one request risks exceeding
// portf_web's nginx proxy_read_timeout (200s) with no useful error. One
// batch per click; the user re-selects and continues manually (see
// #spSelectAllUncategorized) — no auto-chaining needed since applying a
// batch's suggestions removes those rows from the uncategorized filter.
const SP_AI_SUGGEST_BATCH_SIZE = 30;

const SPENDING_PERIOD_KEY = 'pfmSpendingSummaryDays';
const SPENDING_PERIOD_ALLOWED = [7, 30, 90, 365];
const SPENDING_PERIOD_DEFAULT = 30;

// Single source of truth for "which period is the Spent/Income/Transferred
// summary showing" — read by both the Spending page's own selector and the
// Dashboard's merged Spending card, so picking a period on either page is
// reflected on the other the next time it loads (see loadDashboardSpending()
// in the Dashboard section below).
function getSpendingPeriodDays() {
    try {
        const raw = parseInt(localStorage.getItem(SPENDING_PERIOD_KEY), 10);
        return SPENDING_PERIOD_ALLOWED.includes(raw) ? raw : SPENDING_PERIOD_DEFAULT;
    } catch (e) {
        return SPENDING_PERIOD_DEFAULT;
    }
}
function setSpendingPeriodDays(days) {
    try {
        localStorage.setItem(SPENDING_PERIOD_KEY, String(days));
    } catch (e) { /* localStorage unavailable (private mode / quota) — skip persistence */ }
}
window.getSpendingPeriodDays = getSpendingPeriodDays;
window.setSpendingPeriodDays = setSpendingPeriodDays;

// Updates the three summary tiles' sublines to the selected period
// ("last 90 days"): a plain day count for every option.
function _updateSpSummaryLabels(days) {
    const el = id => document.getElementById(id);
    // The period goes in each tile's subline; the uppercase label stays short.
    ['spSpentSub', 'spIncomeSub', 'spTransferredSub'].forEach(id => {
        if (el(id)) el(id).textContent = `last ${days} days`;
    });
}

async function loadSpendingPage() {
    _wireSpendingRuleForm();
    _wireSpOwnAccounts();
    _wireSpCategoryAddForm();
    _wireSpendingImportModal();
    _wireSpAddModal();
    _wireSpCategoryCellEditing();
    _wireSpRecurringTab();
    _wireSpOneOff();
    const periodSel = document.getElementById('spSummaryPeriod');
    if (periodSel) {
        // Reflect the persisted choice immediately, before the first
        // _refreshSpendingData() call below, so a returning user sees their
        // last-picked period rather than a flash of the 30-day default.
        periodSel.value = String(getSpendingPeriodDays());
        _updateSpSummaryLabels(getSpendingPeriodDays());
        if (!periodSel.dataset.wired) {
            periodSel.dataset.wired = '1';
            periodSel.addEventListener('change', () => {
                const days = parseInt(periodSel.value, 10);
                setSpendingPeriodDays(days);
                _updateSpSummaryLabels(days);
                _refreshSpendingData();
            });
        }
    }
    const rescanBtn = document.getElementById('spRescanTransfers');
    if (rescanBtn && !rescanBtn.dataset.wired) {
        rescanBtn.dataset.wired = '1';
        rescanBtn.addEventListener('click', async () => {
            rescanBtn.disabled = true;
            const status = document.getElementById('spRescanStatus');
            if (status) { status.className = 'small text-muted mb-2'; status.textContent = 'Scanning…'; }
            try {
                const result = await window.apiClient.rescanTransfers();
                const n = (result && result.transfers_linked) || 0;
                const f = (result && result.transfers_flagged) || 0;
                await _refreshSpendingData();
                if (status) {
                    status.className = (n + f) > 0 ? 'small text-success mb-2' : 'small text-muted mb-2';
                    const parts = [];
                    if (n > 0) parts.push(`linked ${n} transfer${n === 1 ? '' : 's'}`);
                    if (f > 0) parts.push(`flagged ${f} from your own-accounts list`);
                    status.textContent = parts.length
                        ? `Found: ${parts.join(', ')}.`
                        : 'No new transfers found.';
                }
            } catch (err) {
                if (status) { status.className = 'small text-danger mb-2'; status.textContent = 'Error: ' + err.message; }
                else notify('Error: ' + errText(err));
            }
            rescanBtn.disabled = false;
        });
    }
    const rescanCatBtn = document.getElementById('spRescanCategories');
    if (rescanCatBtn && !rescanCatBtn.dataset.wired) {
        rescanCatBtn.dataset.wired = '1';
        rescanCatBtn.addEventListener('click', async () => {
            rescanCatBtn.disabled = true;
            const status = document.getElementById('spRescanStatus');
            if (status) { status.className = 'small text-muted mb-2'; status.textContent = 'Rescanning…'; }
            try {
                const result = await window.apiClient.rescanCategories();
                const n = (result && result.recategorized) || 0;
                await _refreshSpendingData();
                if (status) {
                    status.className = n > 0 ? 'small text-success mb-2' : 'small text-muted mb-2';
                    status.textContent = n > 0
                        ? `Recategorized ${n} row${n === 1 ? '' : 's'}.`
                        : 'No new matches found.';
                }
            } catch (err) {
                if (status) { status.className = 'small text-danger mb-2'; status.textContent = 'Error: ' + err.message; }
                else notify('Error: ' + errText(err));
            }
            rescanCatBtn.disabled = false;
        });
    }
    const selAllUncatBtn = document.getElementById('spSelectAllUncategorized');
    if (selAllUncatBtn && !selAllUncatBtn.dataset.wired) {
        selAllUncatBtn.dataset.wired = '1';
        selAllUncatBtn.addEventListener('click', async () => {
            window._spCategoryFilterSelected = new Set(['uncategorized']);
            window._spTxState.page = 0;
            await _fetchAndRenderSpendingTable();
            document.querySelectorAll('#spTxBody .sp-row-check').forEach(cb => { cb.checked = true; });
            _updateSpBulkBar();
        });
    }
    ['spAccountFilter', 'spFromDate', 'spToDate'].forEach(id => {
        const el = document.getElementById(id);
        if (el && !el.dataset.wired) {
            el.dataset.wired = '1';
            el.addEventListener('change', () => {
                window._spTxState.page = 0;
                _fetchAndRenderSpendingTable();
            });
        }
    });
    const catFilterMenu = document.getElementById('spCategoryFilterMenu');
    if (catFilterMenu && !catFilterMenu.dataset.wired) {
        catFilterMenu.dataset.wired = '1';
        catFilterMenu.addEventListener('change', (e) => {
            if (e.target.matches && e.target.matches('.sp-category-filter-cb')) _onCategoryFilterCheckboxChange();
        });
        // Keep the dropdown open while interacting with checkboxes inside it.
        catFilterMenu.addEventListener('click', (e) => e.stopPropagation());
    }
    const catFilterSelectAllBtn = document.getElementById('spCategoryFilterSelectAll');
    if (catFilterSelectAllBtn && !catFilterSelectAllBtn.dataset.wired) {
        catFilterSelectAllBtn.dataset.wired = '1';
        catFilterSelectAllBtn.addEventListener('click', () => {
            window._spCategoryFilterSelected = null;
            window._spTxState.page = 0;
            _fetchAndRenderSpendingTable();
        });
    }
    const catFilterSelectNoneBtn = document.getElementById('spCategoryFilterSelectNone');
    if (catFilterSelectNoneBtn && !catFilterSelectNoneBtn.dataset.wired) {
        catFilterSelectNoneBtn.dataset.wired = '1';
        catFilterSelectNoneBtn.addEventListener('click', () => {
            window._spCategoryFilterSelected = new Set();
            window._spTxState.page = 0;
            _fetchAndRenderSpendingTable();
        });
    }
    const amountSignNegBtn = document.getElementById('spAmountSignNegative');
    const amountSignPosBtn = document.getElementById('spAmountSignPositive');
    const setAmountSign = (sign) => {
        window._spAmountSign = (window._spAmountSign === sign) ? null : sign;
        if (amountSignNegBtn) amountSignNegBtn.classList.toggle('active', window._spAmountSign === 'negative');
        if (amountSignPosBtn) amountSignPosBtn.classList.toggle('active', window._spAmountSign === 'positive');
        window._spTxState.page = 0;
        _fetchAndRenderSpendingTable();
    };
    if (amountSignNegBtn && !amountSignNegBtn.dataset.wired) {
        amountSignNegBtn.dataset.wired = '1';
        amountSignNegBtn.addEventListener('click', () => setAmountSign('negative'));
    }
    if (amountSignPosBtn && !amountSignPosBtn.dataset.wired) {
        amountSignPosBtn.dataset.wired = '1';
        amountSignPosBtn.addEventListener('click', () => setAmountSign('positive'));
    }
    const transferFilter = document.getElementById('spTransferFilter');
    if (transferFilter && !transferFilter.dataset.wired) {
        transferFilter.dataset.wired = '1';
        transferFilter.addEventListener('change', () => {
            window._spTxState.page = 0;
            _fetchAndRenderSpendingTable();
        });
    }
    const minAbsAmountInput = document.getElementById('spMinAbsAmount');
    if (minAbsAmountInput && !minAbsAmountInput.dataset.wired) {
        minAbsAmountInput.dataset.wired = '1';
        minAbsAmountInput.addEventListener('change', () => {
            window._spTxState.page = 0;
            _fetchAndRenderSpendingTable();
        });
    }
    const searchInput = document.getElementById('spSearch');
    if (searchInput && !searchInput.dataset.wired) {
        searchInput.dataset.wired = '1';
        let searchTimer = null;
        searchInput.addEventListener('input', () => {
            clearTimeout(searchTimer);
            // Wait for a pause in typing so each keystroke isn't a request.
            searchTimer = setTimeout(() => {
                window._spTxState.page = 0;
                _fetchAndRenderSpendingTable();
            }, 300);
        });
    }
    _wireSpendingTablePagination();
    const showAllBtn = document.getElementById('spCategoryChartShowAll');
    if (showAllBtn && !showAllBtn.dataset.wired) {
        showAllBtn.dataset.wired = '1';
        showAllBtn.addEventListener('click', () => {
            window._spCategoryChartShowAll = !window._spCategoryChartShowAll;
            showAllBtn.textContent = window._spCategoryChartShowAll ? 'Show top 8' : 'Show all';
            _renderSpendingCategoryChart(window._spCategoryChartData || {});
        });
    }
    const categoriesTabBtn = document.getElementById('spTabBtnCategories');
    if (categoriesTabBtn && !categoriesTabBtn.dataset.wired) {
        categoriesTabBtn.dataset.wired = '1';
    }
    const analyticsTabBtn = document.getElementById('spTabBtnAnalytics');
    if (analyticsTabBtn && !analyticsTabBtn.dataset.wired) {
        analyticsTabBtn.dataset.wired = '1';
        analyticsTabBtn.addEventListener('shown.bs.tab', () => {
            _renderSpTrendChart();
            _loadSpBreakdownLevel();
            loadSpCostControl();
        });
    }
    const chartTypeBtn = document.getElementById('spCategoryChartTypeToggle');
    if (chartTypeBtn && !chartTypeBtn.dataset.wired) {
        chartTypeBtn.dataset.wired = '1';
        chartTypeBtn.addEventListener('click', () => {
            window._spCategoryChartType = (window._spCategoryChartType === 'pie') ? 'bar' : 'pie';
            chartTypeBtn.textContent = window._spCategoryChartType === 'pie' ? 'Bar chart' : 'Pie chart';
            _renderSpendingCategoryChart(window._spCategoryChartData || {});
        });
    }
    _wireSpendingRulesSort();
    _wireCategoriesSortToggle();
    const whereMore = document.getElementById('spWhereMore');
    if (whereMore && !whereMore.dataset.wired) {
        whereMore.dataset.wired = '1';
        whereMore.addEventListener('click', (e) => {
            e.preventDefault();
            const tab = document.getElementById('spTabBtnAnalytics');
            if (tab && window.bootstrap) bootstrap.Tab.getOrCreateInstance(tab).show();
        });
    }
    await _refreshSpendingData();
}
window.loadSpendingPage = loadSpendingPage;

// Pure: the Income tile's tone, from the amount: money in is green only when
// there is some; a missing figure has no tone (DESIGN.md, "Missing figure").
function spIncomeTone(v) {
    const n = parseFloat(v);
    return Number.isFinite(n) && n > 0 ? 'pos' : '';
}
window.spIncomeTone = spIncomeTone;

// Without rows there is nothing to page through or select.
function _spDisableTableActions() {
    ['spTxPrevPage', 'spTxNextPage', 'spSelectAllUncategorized'].forEach(id => {
        const b = document.getElementById(id);
        if (b) b.disabled = true;
    });
    const info = document.getElementById('spTxPageInfo');
    if (info) info.textContent = '';
}

async function _refreshSpendingData() {
    const selAll = document.getElementById('spSelectAllUncategorized');
    if (selAll) selAll.disabled = false;
    try {
        const [summary, portfolios, categories, categoryTree, rules] = await Promise.all([
            window.apiClient.getSpendingSummary(getSpendingPeriodDays()),
            window.apiClient.getPortfolios(),
            window.apiClient.getSpendingCategories(),
            window.apiClient.getSpendingCategoryTree(),
            window.apiClient.getSpendingRules(),
        ]);
        const eur = v => Fmt.amt(Fmt.money(v, 'EUR', 0));
        const el = id => document.getElementById(id);
        // A previous failure put its reason in the sub line: back to the period.
        _updateSpSummaryLabels(getSpendingPeriodDays());
        if (el('spSpent')) el('spSpent').innerHTML = eur(summary.spent_eur);
        if (el('spIncome')) {
            el('spIncome').innerHTML = eur(summary.income_eur);
            const card = el('spIncome').closest('.kpi-card');
            if (card) card.dataset.tone = spIncomeTone(summary.income_eur);
        }
        if (el('spTransferred')) el('spTransferred').innerHTML = eur(summary.transferred_eur);
        // Wide screens only (CSS); the same donut as the Dashboard's.
        renderDashboardTopCategories(summary.by_category_eur || {}, 'spWhereArea');

        window._spendingAllCategories = categories;
        window._spendingCategoryTree = categoryTree;
        const bankAccounts = (portfolios || []).filter(p => p.account_type === 'bank');
        _populateSpendingAccountFilters(bankAccounts);
        window._spAccountNames = Object.fromEntries(bankAccounts.map(p => [p.id, p.name]));
        const ruleAccountSel = document.getElementById('spRuleAccount');
        if (ruleAccountSel) {
            const keep = ruleAccountSel.value;
            _rebuildRuleAccountOptions(ruleAccountSel);
            _ensureRuleAccountSelection(ruleAccountSel, keep);
        }
        window._spBreakdownPath = ['Spend'];
        await _loadSpBreakdownLevel();
        _renderSpendingRules(rules);
        _renderCategoriesList(categoryTree);
        _renderPossibleDuplicates(categories);
        _populateSpCategoryParentSelect(categoryTree);
        await _fetchAndRenderSpendingTable();
        // own error handling: a failing queue must not blank the table
        loadSpUncategorized();
    } catch (err) {
        const retry = () => _refreshSpendingData();
        const body = document.getElementById('spTxBody');
        if (body) body.innerHTML = cardErrorRowHtml('spending', err, retry, 7);
        window._spendingAllRows = [];
        _spDisableTableActions();
        // The summary tiles: a dash, no tone, and why (never a stale figure).
        const el = id => document.getElementById(id);
        ['spSpent', 'spIncome', 'spTransferred'].forEach(id => {
            const v = el(id);
            if (!v) return;
            v.textContent = '—';
            const card = v.closest('.kpi-card');
            if (card) card.dataset.tone = '';
        });
        const sub = el('spSpentSub');
        if (sub) sub.innerHTML = cardErrorHtml('the spending summary', err, retry, { tag: 'span' });
        const where = el('spWhereArea');
        if (where) where.innerHTML = cardErrorHtml('categories', err, retry);
        // The queue has its own call and its own error: never a spinner left.
        loadSpUncategorized();
    }
}

function _populateSpCategoryParentSelect(tree) {
    const sel = document.getElementById('spCategoryParentInput');
    if (!sel) return;
    sel.innerHTML = tree
        .map(c => `<option value="${escapeForAttr(c.name)}" ${c.name === 'Spend' ? 'selected' : ''}>${esc(c.name)}</option>`)
        .join('');
}

function _populateSpendingAccountFilters(bankAccounts) {
    const filterSel = document.getElementById('spAccountFilter');
    const importSel = document.getElementById('spImportAccountSelect');
    const opts = bankAccounts.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    if (filterSel) filterSel.innerHTML = '<option value="">All accounts</option>' + opts;
    if (importSel) importSel.innerHTML = '<option value="">— New account —</option>' + opts;
}

let _spTrendChartInstance = null;

async function _renderSpTrendChart() {
    const canvas = document.getElementById('spTrendChartCanvas');
    if (!canvas) return;
    canvas.style.display = '';
    const trendErrEl = document.getElementById('spTrendChartError');
    if (trendErrEl) trendErrEl.style.display = 'none';
    try {
        const months = await window.apiClient.getSpendingTrend(12);
        if (_spTrendChartInstance) {
            _spTrendChartInstance.destroy();
            _spTrendChartInstance = null;
        }
        _spTrendChartInstance = new Chart(canvas, {
            data: {
                labels: months.map(m => monthKeyLabel(m.month)),
                datasets: [
                    {
                        type: 'bar',
                        label: 'Spent',
                        data: months.map(m => m.spent_eur),
                        // Spending is normal life, not an alarm: neutral bar.
                        backgroundColor: cssVar('--viz-neutral'),
                    },
                    {
                        type: 'bar',
                        label: 'Income',
                        data: months.map(m => m.income_eur),
                        backgroundColor: cssVar('--viz-good'),
                    },
                    {
                        type: 'line',
                        label: 'Net',
                        data: months.map(m => m.net_eur),
                        // The spent bars are neutral grey now, so the net line
                        // takes the accent to stay distinct from them.
                        borderColor: cssVar('--viz-1'),
                        backgroundColor: cssVar('--viz-1'),
                        fill: false,
                    },
                ],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: true, position: 'top' }, tooltip: { callbacks: chartEurTooltip } },
                scales: { y: { ticks: { callback: v => Fmt.money(v, 'EUR', 0) } } },
            },
        });
    } catch (err) {
        if (_spTrendChartInstance) {
            _spTrendChartInstance.destroy();
            _spTrendChartInstance = null;
        }
        canvas.style.display = 'none';
        const errEl = document.getElementById('spTrendChartError');
        if (errEl) {
            errEl.innerHTML = cardErrorHtml('the spending trend', err, () => _renderSpTrendChart());
            errEl.style.display = '';
        }
    }
}
window._renderSpTrendChart = _renderSpTrendChart;

function _spPathAfterCrumbClick(path, depth) {
    return path.slice(0, depth + 1);
}
window._spPathAfterCrumbClick = _spPathAfterCrumbClick;

function _spFindBreakdownChild(children, name) {
    return (children || []).find(c => c.name === name);
}
window._spFindBreakdownChild = _spFindBreakdownChild;

async function _loadSpBreakdownLevel() {
    const path = window._spBreakdownPath || ['Spend'];
    const parent = path[path.length - 1];
    const days = getSpendingPeriodDays();
    let data;
    try {
        data = await window.apiClient.getSpendingCategoryBreakdown(parent, days);
    } catch (err) {
        const atTopLevel = path.length === 1;
        if (err.status === 400 && atTopLevel) {
            // Fresh install / no sub-categories yet under Spend -- empty
            // state, not an error.
            window._spBreakdownChildren = [];
            _renderSpBreadcrumb();
            _renderSpendingCategoryChart({});
            return;
        }
        window._spBreakdownChildren = [];
        _renderSpBreadcrumb();
        const canvas = document.getElementById('spCategoryChartCanvas');
        if (canvas) canvas.style.display = 'none';
        if (_spCategoryChartInstance) {
            _spCategoryChartInstance.destroy();
            _spCategoryChartInstance = null;
        }
        const errEl = document.getElementById('spCategoryChartError');
        if (errEl) {
            errEl.innerHTML = cardErrorHtml('the category breakdown', err, () => _loadSpBreakdownLevel());
            errEl.style.display = '';
        }
        return;
    }
    window._spBreakdownChildren = data.children;
    _renderSpBreadcrumb();
    _renderSpendingCategoryChart(
        Object.fromEntries(data.children.map(c => [c.name, c.amount_eur]))
    );
}
window._loadSpBreakdownLevel = _loadSpBreakdownLevel;

function _renderSpBreadcrumb() {
    const el = document.getElementById('spCategoryBreakdownPath');
    if (!el) return;
    const path = window._spBreakdownPath || ['Spend'];
    el.innerHTML = path
        .map((name, i) => `<a href="#" data-depth="${i}">${esc(name)}</a>`)
        .join(' <span class="text-muted">&gt;</span> ');
    el.querySelectorAll('a').forEach(a => a.addEventListener('click', (e) => {
        e.preventDefault();
        window._spBreakdownPath = _spPathAfterCrumbClick(window._spBreakdownPath, Number(a.dataset.depth));
        _loadSpBreakdownLevel();
    }));
}
window._renderSpBreadcrumb = _renderSpBreadcrumb;

let _spCategoryChartInstance = null;
// Pie slices use the --viz-1..8 series tokens, resolved at render time
// (canvas can't read var()) so light and dark mode each get their palette.
function spCategoryChartColors() {
    return Array.from({ length: VIZ_SLOTS }, (_, i) => cssVar(`--viz-${i + 1}`));
}

function _renderSpendingCategoryChart(byCategoryEur) {
    window._spCategoryChartData = byCategoryEur || {};
    const canvas = document.getElementById('spCategoryChartCanvas');
    if (!canvas) return;
    canvas.style.display = '';
    const catErrEl = document.getElementById('spCategoryChartError');
    if (catErrEl) catErrEl.style.display = 'none';
    const showAll = !!window._spCategoryChartShowAll;
    let entries = Object.entries(window._spCategoryChartData).sort((a, b) => b[1] - a[1]);
    if (!showAll) entries = entries.slice(0, 8);

    if (_spCategoryChartInstance) {
        _spCategoryChartInstance.destroy();
        _spCategoryChartInstance = null;
    }
    if (!entries.length) return;

    const labels = entries.map(([cat]) => cat);
    // Shown names; `labels` keeps the stored names for the click lookup.
    const shownLabels = labels.map(spCategoryLabel);
    const values = entries.map(([, amt]) => amt);
    const chartType = window._spCategoryChartType || 'bar';

    const handleCategoryClick = (evt, elements) => {
        if (!elements.length) return;
        const clickedName = labels[elements[0].index];
        const child = _spFindBreakdownChild(window._spBreakdownChildren, clickedName);
        if (!child) return;
        if (child.has_children) {
            window._spBreakdownPath = (window._spBreakdownPath || ['Spend']).concat([child.name]);
            _loadSpBreakdownLevel();
        } else {
            openSpCategoryTransactionsModal(child.name, getSpendingPeriodDays());
        }
    };

    if (chartType === 'pie') {
        _spCategoryChartInstance = new Chart(canvas, {
            type: 'pie',
            data: {
                labels: shownLabels,
                datasets: [{
                    data: values,
                    backgroundColor: (pal => labels.map((_, i) => pal[i % pal.length]))(spCategoryChartColors()),
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                onClick: handleCategoryClick,
                plugins: {
                    legend: { display: true, position: 'right' },
                    tooltip: {
                        callbacks: {
                            label(item) {
                                const total = values.reduce((s, v) => s + v, 0);
                                const pct = total > 0 ? (item.raw / total * 100).toFixed(1) : '0.0';
                                return ` ${item.label}: ${Fmt.money(item.raw, 'EUR', 0)} (${pct}%)`;
                            }
                        }
                    }
                }
            }
        });
    } else {
        _spCategoryChartInstance = new Chart(canvas, {
            type: 'bar',
            data: {
                labels: shownLabels,
                datasets: [{
                    label: 'Spent (30d, EUR)',
                    data: values,
                    backgroundColor: cssVar('--viz-neutral'),
                    borderColor: cssVar('--viz-neutral'),
                    borderWidth: 1,
                }]
            },
            options: {
                indexAxis: 'y',
                responsive: true,
                maintainAspectRatio: false,
                onClick: handleCategoryClick,
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            label(item) { return ` ${Fmt.money(item.raw, 'EUR', 0)}`; }
                        }
                    }
                },
                scales: {
                    x: {
                        title: { display: true, text: 'EUR (30d)' },
                        ticks: { callback: v => Fmt.money(v, 'EUR', 0) }
                    }
                }
            }
        });
    }
}

async function openSpCategoryTransactionsModal(categoryName, days) {
    const endDate = new Date().toISOString().slice(0, 10);
    const startDate = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

    const titleEl = document.getElementById('spCategoryTxModalTitle');
    const bodyEl = document.getElementById('spCategoryTxModalBody');
    const linkEl = document.getElementById('spCategoryTxModalViewLink');
    if (titleEl) titleEl.textContent = `${spCategoryLabel(categoryName)} — transactions`;
    if (bodyEl) bodyEl.innerHTML = '<tr><td colspan="3" class="text-center text-muted py-2"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</td></tr>';

    new bootstrap.Modal(document.getElementById('spCategoryTxModal')).show();

    let result;
    try {
        result = await window.apiClient.getSpendingTransactions({
            categories: [categoryName],
            start_date: startDate,
            end_date: endDate,
            sort_by: 'date',
            sort_dir: 'desc',
            limit: 200,
        });
    } catch (err) {
        if (bodyEl) bodyEl.innerHTML = cardErrorRowHtml('these transactions', err, () => openSpCategoryTransactionsModal(categoryName, days), 3);
        return;
    }
    const rows = result.items || [];
    if (bodyEl) {
        bodyEl.innerHTML = rows.length ? rows.map(r => `
            <tr>
                <td class="pfm-date">${Fmt.date(r.date)}</td>
                <td>${esc(r.description)}</td>
                <td class="text-end ${spAmountClass(r.amount)}">${Fmt.money(r.amount, r.currency, 2)}</td>
            </tr>`).join('') : '<tr><td colspan="3" class="text-center text-muted py-2">No transactions in this period.</td></tr>';
    }
    if (linkEl) {
        linkEl.onclick = (e) => {
            e.preventDefault();
            window._spCategoryFilterSelected = new Set([categoryName]);
            const fromEl = document.getElementById('spFromDate');
            const toEl = document.getElementById('spToDate');
            if (fromEl) fromEl.value = startDate;
            if (toEl) toEl.value = endDate;
            bootstrap.Modal.getInstance(document.getElementById('spCategoryTxModal'))?.hide();
            new window.bootstrap.Tab(document.getElementById('spTabBtnTransactions')).show();
            window._spTxState.page = 0;
            _fetchAndRenderSpendingTable();
        };
    }
}
window.openSpCategoryTransactionsModal = openSpCategoryTransactionsModal;

// Dashboard-only: spending by top-level category as a donut + value legend
// (same component as Allocation by Type and Bank accounts). Categories are
// already rolled up to their top Spend group server-side; past six slices
// the rest fold into "Other" so no generated colours appear.
// Also drives Spending's wide-screen "Where it went" card (areaId).
function renderDashboardTopCategories(byCategoryEur, areaId = 'dashTopCategoriesArea') {
    const area = document.getElementById(areaId);
    if (!area) return;
    const { slices } = donutSlices(Object.entries(byCategoryEur || {}), 7);
    const items = slices.map(([cat, amt, folded], i) => cat === '__other__'
        ? { key: 'other', label: `Other (${folded.length})`, value: amt, color: 'var(--viz-other)', detail: folded.slice(0, 8).join(', ') + (folded.length > 8 ? '…' : '') }
        : { key: cat, label: spCategoryLabel(cat), value: amt, color: vizColor(i) });
    renderDonut(area, items, {
        centerLabel: 'Spent',
        centerValue: _fmtEurCompact(items.reduce((s, it) => s + it.value, 0)),
        emptyHtml: '<p class="text-muted small mb-0 text-center py-3">No spending imported for this period.</p>',
    });
}

// Compact Spent/Income/Net/Transferred row above the donut — same summary
// object as the donut, so one fetch drives both.
function renderDashboardSpendingStats(summary) {
    const area = document.getElementById('dashSpendingStatsArea');
    if (!area) return;
    const eur = v => Fmt.amt(esc(fmtEurWhole(v)));
    const net = (parseFloat(summary.income_eur) || 0) - (parseFloat(summary.spent_eur) || 0);
    area.innerHTML = `
        <div>
            <div class="small text-muted">Spent</div>
            <div class="fw-bold">${eur(summary.spent_eur)}</div>
        </div>
        <div>
            <div class="small text-muted">Income</div>
            <div class="fw-bold">${eur(summary.income_eur)}</div>
        </div>
        <div title="Income minus spending, transfers excluded">
            <div class="small text-muted">Net</div>
            <div class="fw-bold" style="color:${net >= 0 ? 'var(--viz-good)' : 'var(--viz-bad)'}">${net >= 0 ? '+' : '−'}${eur(Math.abs(net))}</div>
        </div>
        <div title="Moves between your own accounts — excluded from spending">
            <div class="small text-muted">Transferred</div>
            <div class="fw-bold text-muted">${eur(summary.transferred_eur)}</div>
        </div>
    `;
}

async function loadDashboardSpending() {
    const statsArea = document.getElementById('dashSpendingStatsArea');
    const catArea = document.getElementById('dashTopCategoriesArea');
    if (!statsArea && !catArea) return;

    const periodSel = document.getElementById('dashSpendingPeriod');
    if (periodSel) {
        periodSel.value = String(getSpendingPeriodDays());
        if (!periodSel.dataset.wired) {
            periodSel.dataset.wired = '1';
            periodSel.addEventListener('change', () => {
                setSpendingPeriodDays(parseInt(periodSel.value, 10));
                loadDashboardSpending();
            });
        }
    }

    try {
        const summary = await window.apiClient.getSpendingSummary(getSpendingPeriodDays());
        renderDashboardSpendingStats(summary);
        renderDashboardTopCategories(summary.by_category_eur || {});
    } catch (e) {
        if (statsArea) statsArea.innerHTML = cardErrorHtml('spending', e, 'loadDashboardSpending');
        if (catArea) catArea.innerHTML = '';
    }
}
window.loadDashboardSpending = loadDashboardSpending;

window._spTxState = window._spTxState || { page: 0, pageSize: 50, sortBy: 'date', sortDir: 'desc' };

// window._spCategoryFilterSelected: null = no filter ("All categories" --
// every checkbox checked); a Set = the exact checked subset, including an
// empty Set for "Select none" (definitionally zero matches, handled without
// a network call below rather than sent to the server as a filter).
function _renderCategoryFilterOptions(categories) {
    const wrap = document.getElementById('spCategoryFilterOptions');
    if (!wrap) return;
    const selected = window._spCategoryFilterSelected;
    wrap.innerHTML = categories.map((c, i) => `
        <div class="form-check">
            <input class="form-check-input sp-category-filter-cb" type="checkbox" value="${esc(c)}" id="spCatFilterCb${i}" ${(!selected || selected.has(c)) ? 'checked' : ''}>
            <label class="form-check-label small" for="spCatFilterCb${i}">${esc(spCategoryLabel(c))}</label>
        </div>`).join('');
    _updateCategoryFilterButtonLabel();
}

function _updateCategoryFilterButtonLabel() {
    const btn = document.getElementById('spCategoryFilterBtn');
    if (!btn) return;
    const selected = window._spCategoryFilterSelected;
    if (!selected) btn.textContent = 'All categories';
    else if (selected.size === 0) btn.textContent = 'No categories';
    else if (selected.size === 1) btn.textContent = spCategoryLabel([...selected][0]);
    else btn.textContent = `${selected.size} categories`;
}

function _onCategoryFilterCheckboxChange() {
    const boxes = document.querySelectorAll('.sp-category-filter-cb');
    const checked = Array.from(boxes).filter(cb => cb.checked).map(cb => cb.value);
    window._spCategoryFilterSelected = (checked.length === boxes.length) ? null : new Set(checked);
    _updateCategoryFilterButtonLabel();
    window._spTxState.page = 0;
    _fetchAndRenderSpendingTable();
}

/**
 * How many Spending filters narrow the table. `f` holds the raw values:
 * q, account, from, to, minAbs (strings), sign (null|'negative'|'positive'),
 * transfer and oneOff (select values, '' = all rows), categories (null = all
 * categories, else the Set or array that is checked). Pure.
 */
function spendingActiveFilterCount(f) {
    const v = f || {};
    const set = x => x !== null && x !== undefined && String(x).trim() !== '';
    let n = 0;
    ['q', 'account', 'from', 'to', 'minAbs', 'sign', 'transfer', 'oneOff'].forEach(k => { if (set(v[k])) n += 1; });
    if (v.categories != null) n += 1;
    return n;
}
window.spendingActiveFilterCount = spendingActiveFilterCount;

/** Text of the phone filter toggle: "Filters" or "Filters (2 active)". Pure. */
function spendingFilterToggleLabel(n) {
    return n > 0 ? `Filters (${n} active)` : 'Filters';
}
window.spendingFilterToggleLabel = spendingFilterToggleLabel;

// Refresh the phone filter toggle from the controls' current values.
function _updateSpFilterToggle() {
    const label = document.getElementById('spFiltersLabel');
    if (!label) return;
    const val = id => (document.getElementById(id) || {}).value || '';
    label.textContent = spendingFilterToggleLabel(spendingActiveFilterCount({
        q: val('spSearch').trim(), account: val('spAccountFilter'),
        from: val('spFromDate'), to: val('spToDate'), minAbs: val('spMinAbsAmount'),
        sign: window._spAmountSign, transfer: val('spTransferFilter'),
        oneOff: val('spOneOffFilter'), categories: window._spCategoryFilterSelected,
    }));
}

async function _fetchAndRenderSpendingTable() {
    _updateSpFilterToggle();
    const st = window._spTxState;
    const cats = _allSpendingCategories();
    _renderCategoryFilterOptions(cats);
    _populateSpCategoryDatalist(cats);

    const tbody = document.getElementById('spTxBody');
    const selected = window._spCategoryFilterSelected;
    if (selected && selected.size === 0) {
        // "Select none" -- zero matches by definition, no need to ask the server.
        window._spendingAllRows = [];
        if (tbody) tbody.innerHTML = '<tr><td colspan="7" class="text-center text-muted py-3">No transactions match the current filters.</td></tr>';
        const pageInfo0 = document.getElementById('spTxPageInfo');
        if (pageInfo0) pageInfo0.textContent = 'Page 1 of 1 (0 total)';
        const prevBtn0 = document.getElementById('spTxPrevPage');
        const nextBtn0 = document.getElementById('spTxNextPage');
        if (prevBtn0) prevBtn0.disabled = true;
        if (nextBtn0) nextBtn0.disabled = true;
        _updateSpBulkBar();
        return;
    }

    const params = {
        limit: st.pageSize,
        offset: st.page * st.pageSize,
        sort_by: st.sortBy,
        sort_dir: st.sortDir,
    };
    const accountId = document.getElementById('spAccountFilter')?.value;
    const fromDate = document.getElementById('spFromDate')?.value;
    const toDate = document.getElementById('spToDate')?.value;
    if (accountId) params.portfolio_id = accountId;
    if (fromDate) params.start_date = fromDate;
    if (toDate) params.end_date = toDate;
    if (selected && selected.size > 0) params.categories = [...selected];
    if (window._spAmountSign) params.amount_sign = window._spAmountSign;
    const minAbsAmount = document.getElementById('spMinAbsAmount')?.value;
    if (minAbsAmount) params.min_abs_amount = minAbsAmount;
    const q = (document.getElementById('spSearch')?.value || '').trim();
    if (q) params.q = q;
    if (document.getElementById('spTransferFilter')?.value === 'unlinked') {
        params.transfer_linked = 'false';
    }
    const oneOffFilter = document.getElementById('spOneOffFilter')?.value;
    if (oneOffFilter === 'true' || oneOffFilter === 'false') params.one_off = oneOffFilter;

    let result;
    try {
        result = await window.apiClient.getSpendingTransactions(params);
    } catch (err) {
        if (tbody) tbody.innerHTML = cardErrorRowHtml('bank transactions', err, () => _fetchAndRenderSpendingTable(), 7);
        window._spendingAllRows = [];
        _spDisableTableActions();
        return;
    }
    // Rows waiting for Undo stay out (isPendingDelete, pfm_core.js).
    const rows = withoutPendingDeletes('spending', result.items || []);
    window._spendingAllRows = rows;

    if (tbody) {
        tbody.innerHTML = rows.length ? rows.map(r => `
            <tr>
                <td class="ps-3 pfm-m-c1"><label class="pfm-check-hit"><input type="checkbox" class="form-check-input sp-row-check" data-id="${r.id}" aria-label="Select transaction"></label></td>
                <td class="pfm-m-c2 pfm-m-meta pfm-date">${Fmt.date(r.date)}</td>
                <td class="pfm-m-hide">${esc(r.portfolio_name || '')}</td>
                <td class="pfm-m-c2">${spDescriptionCellHtml(r)}${spOneOffBadgeHtml(r)}</td>
                <td class="sp-cat-cell pfm-m-c2" data-id="${r.id}" title="Click to change category" style="cursor:pointer;">${spCategoryCellInnerHtml(r)}</td>
                <td class="text-end text-nowrap pfm-m-c3 ${spAmountClass(r.amount)}">${Fmt.money(r.amount, r.currency, 2)}</td>
                <td class="pe-3 text-end pfm-m-c3">${spOneOffButtonHtml(r)}</td>
            </tr>`).join('') : '<tr><td colspan="7" class="text-center text-muted py-3">No transactions match the current filters.</td></tr>';
    }
    _updateSpBulkBar();

    const total = result.total || 0;
    const pageCount = Math.max(1, Math.ceil(total / st.pageSize));
    const pageInfo = document.getElementById('spTxPageInfo');
    if (pageInfo) pageInfo.textContent = `Page ${st.page + 1} of ${pageCount} (${total} total)`;
    const prevBtn = document.getElementById('spTxPrevPage');
    const nextBtn = document.getElementById('spTxNextPage');
    if (prevBtn) prevBtn.disabled = st.page <= 0;
    if (nextBtn) nextBtn.disabled = st.page >= pageCount - 1;

    document.querySelectorAll('#spendingPage th[data-key]').forEach(th => {
        const arrow = th.querySelector('.pfm-sort-arrow') || (() => {
            const s = document.createElement('span');
            s.className = 'pfm-sort-arrow ms-1';
            th.appendChild(s);
            return s;
        })();
        arrow.textContent = th.dataset.key === st.sortBy ? (st.sortDir === 'asc' ? '▲' : '▼') : '';
    });

    _wireSpBulkActions();
}

function _wireSpendingTablePagination() {
    const table = document.querySelector('#spPaneTransactions table');
    if (table && !table.dataset.sortWired) {
        table.dataset.sortWired = '1';
        table.querySelectorAll('th[data-key]').forEach(th => {
            th.style.cursor = 'pointer';
            th.addEventListener('click', () => {
                const key = th.dataset.key;
                const st = window._spTxState;
                if (st.sortBy === key) {
                    st.sortDir = st.sortDir === 'asc' ? 'desc' : 'asc';
                } else {
                    st.sortBy = key;
                    st.sortDir = key === 'description' || key === 'category' || key === 'portfolio_name' ? 'asc' : 'desc';
                }
                st.page = 0;
                _fetchAndRenderSpendingTable();
            });
        });
    }
    const prevBtn = document.getElementById('spTxPrevPage');
    if (prevBtn && !prevBtn.dataset.wired) {
        prevBtn.dataset.wired = '1';
        prevBtn.addEventListener('click', () => {
            if (window._spTxState.page > 0) {
                window._spTxState.page -= 1;
                _fetchAndRenderSpendingTable();
            }
        });
    }
    const nextBtn = document.getElementById('spTxNextPage');
    if (nextBtn && !nextBtn.dataset.wired) {
        nextBtn.dataset.wired = '1';
        nextBtn.addEventListener('click', () => {
            window._spTxState.page += 1;
            _fetchAndRenderSpendingTable();
        });
    }
    const pageSizeSel = document.getElementById('spTxPageSize');
    if (pageSizeSel && !pageSizeSel.dataset.wired) {
        pageSizeSel.dataset.wired = '1';
        pageSizeSel.addEventListener('change', () => {
            window._spTxState.pageSize = parseInt(pageSizeSel.value, 10);
            window._spTxState.page = 0;
            _fetchAndRenderSpendingTable();
        });
    }
}

// Budget line labels arrive as full paths ("Spend > Food > Groceries"). The
// root says nothing on a budget page, so show "Food > Groceries".
function _bgLabel(label) {
    return spCategoryLabel(String(label || '').replace(/^(Spend|Income) > /, ''));
}
window._bgLabel = _bgLabel;

function _categoryFullPath(tree, name) {
    const byName = new Map(tree.map(c => [c.name, c]));
    const parts = [name];
    let node = byName.get(name);
    while (node && node.parent_name) {
        parts.unshift(node.parent_name);
        node = byName.get(node.parent_name);
    }
    return parts.join(' > ');
}
window._categoryFullPath = _categoryFullPath;

function _resolveCategoryInput(value) {
    const trimmed = value.trim();
    return trimmed.includes(' > ') ? trimmed.split(' > ').pop() : trimmed;
}
window._resolveCategoryInput = _resolveCategoryInput;

function _allSpendingCategories(extra) {
    const tree = window._spendingCategoryTree || [];
    const names = [...new Set(['uncategorized', 'Transfer',
        ...(window._spendingAllCategories || []), ...(extra || [])])];
    return names
        .map(n => tree.some(c => c.name === n) ? _categoryFullPath(tree, n) : n)
        .sort();
}

function _levenshteinDistance(a, b) {
    const m = a.length, n = b.length;
    const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            dp[i][j] = a[i - 1] === b[j - 1]
                ? dp[i - 1][j - 1]
                : 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]);
        }
    }
    return dp[m][n];
}

function _categorySimilarity(a, b) {
    const la = a.trim().toLowerCase(), lb = b.trim().toLowerCase();
    if (la === lb) return 1;
    if (!la.length || !lb.length) return 0;
    return 1 - _levenshteinDistance(la, lb) / Math.max(la.length, lb.length);
}

const SP_CATEGORY_SIMILARITY_THRESHOLD = 0.75;

function _findSimilarCategories(candidate, existing, excludeExact = true) {
    return existing.filter(c => {
        const score = _categorySimilarity(candidate, c);
        return excludeExact ? (score >= SP_CATEGORY_SIMILARITY_THRESHOLD && score < 1) : score >= SP_CATEGORY_SIMILARITY_THRESHOLD;
    });
}

function _findDuplicatePairs(categories) {
    const pairs = [];
    for (let i = 0; i < categories.length; i++) {
        for (let j = i + 1; j < categories.length; j++) {
            const score = _categorySimilarity(categories[i], categories[j]);
            if (score >= SP_CATEGORY_SIMILARITY_THRESHOLD) pairs.push([categories[i], categories[j]]);
        }
    }
    return pairs;
}

window._categorySimilarity = _categorySimilarity;
window._findSimilarCategories = _findSimilarCategories;
window._findDuplicatePairs = _findDuplicatePairs;
window.SP_CATEGORY_SIMILARITY_THRESHOLD = SP_CATEGORY_SIMILARITY_THRESHOLD;

// Async: resolves true when there's no similar category or the user
// confirms creating a separate one anyway.
async function _warnIfSimilarCategory(candidate, excludeName) {
    const existing = (window._spendingAllCategories || []).filter(c => c !== excludeName);
    const matches = _findSimilarCategories(candidate, existing);
    if (!matches.length) return true;
    return confirmDialog({
        title: 'Similar category exists',
        message: `"${candidate}" looks like existing categor${matches.length > 1 ? 'ies' : 'y'} ${matches.map(m => `"${m}"`).join(', ')}.\n\nCreate it as a new, separate category anyway? Near-duplicates split your spending totals.`,
        confirmLabel: 'Create anyway',
        cancelLabel: 'Go back',
    });
}
window._warnIfSimilarCategory = _warnIfSimilarCategory;

function _populateSpCategoryDatalist(categories) {
    const list = document.getElementById('spCategoryList');
    if (!list) return;
    list.innerHTML = categories.map(c => `<option value="${esc(c)}">`).join('');
}


function _selectedSpendingIds() {
    return Array.from(document.querySelectorAll('#spTxBody .sp-row-check:checked'))
        .map(cb => parseInt(cb.dataset.id, 10));
}

function _updateSpBulkBar() {
    const ids = _selectedSpendingIds();
    const bar = document.getElementById('spBulkBar');
    const count = document.getElementById('spSelectedCount');
    if (count) count.textContent = String(ids.length);
    if (bar) bar.style.display = ids.length > 0 ? '' : 'none';
    const selectAll = document.getElementById('spSelectAll');
    const rowChecks = document.querySelectorAll('#spTxBody .sp-row-check');
    if (selectAll) selectAll.checked = rowChecks.length > 0 && ids.length === rowChecks.length;
}

// Pure: the one-line offer shown after a single-row category change.
function spRuleOfferText(merchant, category, count) {
    if (!count) return '';
    return `Also file ${count} other uncategorized "${merchant}" row${count === 1 ? '' : 's'} as ${category}?`;
}
window.spRuleOfferText = spRuleOfferText;

// Pure: the Transfer badge. A transfer with a counterpart row is plain; one
// flagged without a counterpart gets a muted marker whose tooltip says why.
// A missing transfer_source (older API) reads as marked by hand.
function spTransferBadge(row) {
    if (!row.is_transfer) return '';
    const badge = ' <span class="badge pfm-chip pfm-tag ms-1">Transfer</span>';
    if (row.transfer_link_id !== null && row.transfer_link_id !== undefined) return badge;
    const why = row.transfer_source === 'pattern'
        ? 'Flagged by your own-accounts list'
        : 'Marked by hand';
    return `${badge} <span class="small text-muted ms-1" title="${why}">no counterpart</span>`;
}
window.spTransferBadge = spTransferBadge;

// Pure: the live preview line under the own-accounts input.
function spOwnPatternPreviewText(count) {
    if (count === 1) return 'Would mark 1 row as a transfer';
    if (count === 0) return 'Would mark 0 rows';
    return `Would mark ${count} rows as transfers`;
}
window.spOwnPatternPreviewText = spOwnPatternPreviewText;

// Pure: the confirm text shown before an own-account pattern is applied.
function spOwnPatternConfirmMessage(count) {
    const rows = count === 1 ? '1 row' : `${count} rows`;
    const verb = count === 1 ? 'will be marked as a transfer' : 'will be marked as transfers';
    return `${rows} ${verb}. Their current categories will be replaced by "Transfer".`;
}
window.spOwnPatternConfirmMessage = spOwnPatternConfirmMessage;

// Pure: rules can't target "Transfer", so no rule is made for that category.
function spShouldCreateRule(category) {
    return String(category || '').trim().toLowerCase() !== 'transfer';
}
window.spShouldCreateRule = spShouldCreateRule;

// Pure: the category cell's inner markup (text + optional Transfer badge).
// Shared by the row template and the cancel/no-op revert path below, so a
// cancelled edit can restore the cell locally without re-rendering the whole
// table (which would drop every other row's checked checkbox).
function spCategoryCellInnerHtml(row) {
    const badge = spTransferBadge(row);
    return `<span class="sp-cat-text border-bottom border-secondary-subtle">${esc(spCategoryLabel(row.category))}</span>${badge}`;
}
window.spCategoryCellInnerHtml = spCategoryCellInnerHtml;

function _wireSpCategoryCellEditing() {
    const tbody = document.getElementById('spTxBody');
    if (!tbody || tbody.dataset.catEditWired) return;
    tbody.dataset.catEditWired = '1';
    tbody.addEventListener('click', (e) => {
        const cell = e.target.closest('.sp-cat-cell');
        if (!cell || cell.querySelector('input')) return;
        const id = Number(cell.dataset.id);
        const row = (window._spendingAllRows || []).find(r => r.id === id);
        if (!row) return;
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'form-control form-control-sm';
        input.setAttribute('list', 'spCategoryList');
        input.value = row.category;
        cell.innerHTML = '';
        cell.appendChild(input);
        input.focus();
        input.select();
        let done = false;
        const finish = async (save) => {
            if (done) return;
            done = true;
            if (save) await _commitSpCategoryEdit(row, input.value, cell);
            else cell.innerHTML = spCategoryCellInnerHtml(row);
        };
        input.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
            if (ev.key === 'Escape') finish(false);
        });
        input.addEventListener('blur', () => finish(true));
    });
}
window._wireSpCategoryCellEditing = _wireSpCategoryCellEditing;

async function _commitSpCategoryEdit(row, rawValue, cell) {
    const category = _resolveCategoryInput(rawValue).trim();
    // No real change or a declined near-duplicate: revert just this cell,
    // no network round-trip and no full-table re-render (which would clear
    // every other row's checked checkbox).
    if (!category || category === row.category) { cell.innerHTML = spCategoryCellInnerHtml(row); return; }
    if (!(await _warnIfSimilarCategory(category))) { cell.innerHTML = spCategoryCellInnerHtml(row); return; }
    const previous = row.category;
    try {
        await window.apiClient.updateSpendingCategory(row.id, category);
    } catch (err) {
        // A real failure did reach the server and nothing changed there, so a
        // full refetch (and the bulk-selection reset that comes with it) is an
        // acceptable cost here — unlike the cancel/no-op paths above.
        notify('Could not change the category: ' + errText(err), 'danger');
        await _fetchAndRenderSpendingTable();
        return;
    }
    // Saved on blur: Undo writes the previous category back.
    pfmUndoChangeToast({
        message: `Category of "${row.description || 'transaction'}" is now ${spCategoryLabel(category)}`,
        what: `category ${spCategoryLabel(previous)}`,
        restore: () => window.apiClient.updateSpendingCategory(row.id, previous),
        after: () => _refreshSpendingData(),
    });
    await _refreshSpendingData();
    await _offerRuleForMerchant(row, category);
}
window._commitSpCategoryEdit = _commitSpCategoryEdit;

async function _offerRuleForMerchant(row, category) {
    const status = document.getElementById('spBulkStatus');
    const merchant = (row.merchant || '').trim();
    if (!status || !merchant || category === 'Transfer' || category === 'uncategorized') return;
    let preview;
    try {
        preview = await window.apiClient.previewSpendingRule({
            pattern: merchant, category, exclude_ids: [row.id],
        });
    } catch (e) {
        // No offer is better than a wrong one; the category change itself succeeded.
        return;
    }
    const text = spRuleOfferText(merchant, category, preview.match_count);
    if (!text) return;
    status.className = 'small px-3 pt-2';
    status.innerHTML = `${esc(text)} <button type="button" class="btn btn-sm btn-outline-primary ms-2" id="spRuleOfferBtn">Create rule</button>`;
    document.getElementById('spRuleOfferBtn').addEventListener('click', async () => {
        try {
            try {
                await window.apiClient.createSpendingRule(merchant, category);
            } catch (err) {
                // An identical rule already exists: rescanning is still what the user asked for.
                if (!/already exists/i.test(err.message)) throw err;
            }
            const res = await window.apiClient.rescanCategories();
            await _refreshSpendingData();
            const n = (res && res.recategorized) || 0;
            status.className = 'small text-success px-3 pt-2';
            status.textContent = `Rule added. ${n} uncategorized row${n === 1 ? '' : 's'} newly categorized.`;
        } catch (err) {
            status.className = 'small text-danger px-3 pt-2';
            status.textContent = 'Error: ' + err.message;
        }
    });
}
window._offerRuleForMerchant = _offerRuleForMerchant;

function _wireSpBulkActions() {
    document.querySelectorAll('#spTxBody .sp-row-check').forEach(cb => {
        cb.addEventListener('change', _updateSpBulkBar);
    });
    const selectAll = document.getElementById('spSelectAll');
    if (selectAll && !selectAll.dataset.wired) {
        selectAll.dataset.wired = '1';
        selectAll.addEventListener('change', () => {
            document.querySelectorAll('#spTxBody .sp-row-check').forEach(cb => { cb.checked = selectAll.checked; });
            _updateSpBulkBar();
        });
    }
    const recatBtn = document.getElementById('spBulkRecategorizeBtn');
    if (recatBtn && !recatBtn.dataset.wired) {
        recatBtn.dataset.wired = '1';
        recatBtn.addEventListener('click', async () => {
            const ids = _selectedSpendingIds();
            const category = _resolveCategoryInput(document.getElementById('spBulkCategorySelect')?.value || '');
            if (!ids.length || !category) return;
            if (!(await _warnIfSimilarCategory(category))) return;
            recatBtn.disabled = true;
            let succeeded = 0, failed = 0;
            for (const id of ids) {
                try {
                    await window.apiClient.updateSpendingCategory(id, category);
                    succeeded++;
                } catch (err) { failed++; }
            }
            await _refreshSpendingData();
            const status = document.getElementById('spBulkStatus');
            if (status) {
                status.className = failed > 0 ? 'small text-danger px-3 pt-2' : 'small text-success px-3 pt-2';
                status.textContent = failed > 0
                    ? `Recategorized ${succeeded} of ${ids.length} (${failed} failed).`
                    : `Recategorized ${succeeded} of ${ids.length}.`;
            }
            recatBtn.disabled = false;
        });
    }
    const applyRulesBtn = document.getElementById('spBulkApplyRulesBtn');
    if (applyRulesBtn && !applyRulesBtn.dataset.wired) {
        applyRulesBtn.dataset.wired = '1';
        applyRulesBtn.addEventListener('click', async () => {
            const ids = _selectedSpendingIds();
            if (!ids.length) return;
            applyRulesBtn.disabled = true;
            const status = document.getElementById('spBulkStatus');
            if (status) { status.className = 'small text-muted px-3 pt-2'; status.textContent = 'Applying rules…'; }
            try {
                const result = await window.apiClient.rescanCategories(ids);
                const n = (result && result.recategorized) || 0;
                await _refreshSpendingData();
                if (status) {
                    status.className = n > 0 ? 'small text-success px-3 pt-2' : 'small text-muted px-3 pt-2';
                    status.textContent = n > 0
                        ? `Applied rules to ${n} of ${ids.length} selected ${pluralWord(ids.length, 'row')}.`
                        : 'No selected rows matched a rule.';
                }
            } catch (err) {
                if (status) { status.className = 'small text-danger px-3 pt-2'; status.textContent = 'Error: ' + err.message; }
                else notify('Error: ' + errText(err));
            }
            applyRulesBtn.disabled = false;
        });
    }
    // Marking by hand exists because the matcher can only pair a counterpart
    // that was actually imported; a move to an account you don't track would
    // otherwise count as spending forever, on every surface.
    [['spBulkMarkTransferBtn', true], ['spBulkUnmarkTransferBtn', false]].forEach(([btnId, flag]) => {
        const btn = document.getElementById(btnId);
        if (!btn || btn.dataset.wired) return;
        btn.dataset.wired = '1';
        btn.addEventListener('click', async () => {
            const ids = _selectedSpendingIds();
            if (!ids.length) return;
            btn.disabled = true;
            let succeeded = 0, failed = 0;
            for (const id of ids) {
                try {
                    await window.apiClient.setSpendingTransferFlag(id, flag);
                    succeeded++;
                } catch (err) { failed++; }
            }
            await _refreshSpendingData();
            const status = document.getElementById('spBulkStatus');
            if (status) {
                const verb = flag ? 'Marked' : 'Unmarked';
                status.className = failed > 0 ? 'small text-danger px-3 pt-2' : 'small text-success px-3 pt-2';
                status.textContent = failed > 0
                    ? `${verb} ${succeeded} of ${ids.length} (${failed} failed).`
                    : `${verb} ${succeeded} ${pluralWord(succeeded, 'row')} as ${flag ? 'transfers' : 'not transfers'} — they now ${flag ? 'drop out of' : 'count toward'} your spending totals.`;
            }
            btn.disabled = false;
        });
    });

    const delBtn = document.getElementById('spBulkDeleteBtn');
    if (delBtn && !delBtn.dataset.wired) {
        delBtn.dataset.wired = '1';
        delBtn.addEventListener('click', async () => {
            const ids = _selectedSpendingIds();
            if (!ids.length) return;
            // One row: delete with Undo. Two or more keep the confirmation.
            if (ids.length === 1) {
                const id = ids[0];
                const cb = document.querySelector(`#spTxBody .sp-row-check[data-id="${id}"]`);
                const row = (window._spendingAllRows || []).find(r => r.id === id);
                deferredDeleteRow(cb, {
                    label: row && row.description
                        ? undoLabel(`transaction "${row.description}"`, [Fmt.date(row.date), Fmt.money(row.amount, row.currency || 'EUR', 2)])
                        : 'bank transaction',
                    kind: 'spending',
                    key: id,
                    commit: () => window.apiClient.deleteSpendingTransaction(id),
                    onCommitted: () => _refreshSpendingData(),
                });
                if (cb) cb.checked = false;
                _updateSpBulkBar();
                return;
            }
            if (!(await confirmDialog({ title: `Delete ${ids.length} transaction${ids.length === 1 ? '' : 's'}`, message: `Delete the ${ids.length} selected bank transaction${ids.length === 1 ? '' : 's'}? Spending totals and budgets are recalculated without them. This cannot be undone.`, danger: true }))) return;
            delBtn.disabled = true;
            let succeeded = 0, failed = 0;
            for (const id of ids) {
                try {
                    await window.apiClient.deleteSpendingTransaction(id);
                    succeeded++;
                } catch (err) { failed++; }
            }
            await _refreshSpendingData();
            const status = document.getElementById('spBulkStatus');
            if (status) {
                status.className = failed > 0 ? 'small text-danger px-3 pt-2' : 'small text-success px-3 pt-2';
                status.textContent = failed > 0
                    ? `Deleted ${succeeded} of ${ids.length} (${failed} failed).`
                    : `Deleted ${succeeded} of ${ids.length}.`;
            }
            delBtn.disabled = false;
        });
    }
    const suggestBtn = document.getElementById('spBulkSuggestBtn');
    if (suggestBtn && !suggestBtn.dataset.wired) {
        suggestBtn.dataset.wired = '1';
        suggestBtn.addEventListener('click', async () => {
            const ids = _selectedSpendingIds();
            const allRows = window._spendingAllRows || [];
            const selectedRows = allRows.filter(r => ids.includes(r.id) && r.category === 'uncategorized');
            const status = document.getElementById('spBulkStatus');
            if (!selectedRows.length) {
                if (status) { status.className = 'small text-muted px-3 pt-2'; status.textContent = 'No uncategorized rows selected.'; }
                return;
            }
            suggestBtn.disabled = true;
            if (status) { status.className = 'small text-muted px-3 pt-2'; status.textContent = 'Asking AI for category suggestions…'; }
            try {
                const allGroups = dedupSpendingRowsByDescription(selectedRows);
                const groups = allGroups.slice(0, SP_AI_SUGGEST_BATCH_SIZE);
                const { suggestions } = await window.apiClient.suggestSpendingCategories(
                    groups.map(g => ({
                        date: g.date, description: g.description, amount: g.amount,
                        currency: g.currency, category: g.category,
                    }))
                );
                const byDesc = new Map(suggestions.map(s => [s.description, s]));
                window._spSuggestGroups = groups
                    .filter(g => byDesc.has(g.description))
                    .map(g => ({
                        ...g,
                        suggestedCategory: byDesc.get(g.description).category,
                        suggestedPattern: byDesc.get(g.description).suggested_pattern,
                    }));
                _renderSpSuggestReviewPanel();
                if (status) {
                    status.textContent = allGroups.length > groups.length
                        ? `Sent ${groups.length} of ${allGroups.length} unique descriptions in this selection. Apply this batch, then use "Select all uncategorized" again to continue with the rest.`
                        : `${window._spSuggestGroups.length} ${pluralWord(window._spSuggestGroups.length, 'suggestion')} ready for review below.`;
                }
            } catch (err) {
                if (status) { status.className = 'small text-danger px-3 pt-2'; status.textContent = 'Could not get suggestions: ' + errText(err) + '.'; }
            }
            suggestBtn.disabled = false;
        });
    }
}

function _renderSpSuggestReviewPanel() {
    const panel = document.getElementById('spSuggestReviewPanel');
    if (!panel) return;
    const groups = window._spSuggestGroups || [];
    if (!groups.length) { panel.style.display = 'none'; panel.innerHTML = ''; return; }
    const categories = _allSpendingCategories(groups.map(g => g.suggestedCategory));
    _populateSpCategoryDatalist(categories);
    panel.style.display = '';
    panel.innerHTML = `
        <div class="card">
            <div class="card-header small fw-semibold">Review AI suggestions</div>
            <div class="card-body py-2">
                ${groups.map((g, i) => `
                    <div class="d-flex align-items-center gap-2 mb-1">
                        <input type="checkbox" class="form-check-input sp-suggest-check" data-idx="${i}" checked>
                        <span class="small flex-grow-1">${esc(g.description)} <span class="text-muted">(&times;${g.ids.length})</span></span>
                        <input type="text" class="form-control form-control-sm sp-suggest-pattern" style="max-width:160px;" data-idx="${i}" value="${escapeForAttr(g.suggestedPattern)}" title="Rule pattern (matches as a substring)">
                        <input type="text" list="spCategoryList" class="form-control form-control-sm w-auto sp-suggest-category" data-idx="${i}" value="${escapeForAttr(g.suggestedCategory)}">
                    </div>`).join('')}
                <div class="d-flex gap-2 mt-2">
                    <button class="btn btn-sm btn-primary" id="spSuggestApplyBtn">Apply</button>
                    <button class="btn btn-sm btn-outline-secondary" id="spSuggestDiscardBtn">Discard</button>
                </div>
            </div>
        </div>`;
    panel.querySelectorAll('.sp-suggest-pattern').forEach(inp => {
        inp.addEventListener('input', () => {
            window._spSuggestGroups[parseInt(inp.dataset.idx, 10)].suggestedPattern = inp.value;
        });
    });
    panel.querySelectorAll('.sp-suggest-category').forEach(inp => {
        inp.addEventListener('input', () => {
            window._spSuggestGroups[parseInt(inp.dataset.idx, 10)].suggestedCategory = _resolveCategoryInput(inp.value);
        });
    });
    document.getElementById('spSuggestApplyBtn').addEventListener('click', _applySpSuggestions);
    document.getElementById('spSuggestDiscardBtn').addEventListener('click', () => {
        window._spSuggestGroups = [];
        panel.style.display = 'none'; panel.innerHTML = '';
    });
}

function _ruleDedupKey(pattern, category) {
    return JSON.stringify([pattern.trim().toLowerCase(), category]);
}

async function _applySpSuggestions() {
    const panel = document.getElementById('spSuggestReviewPanel');
    const applyBtn = document.getElementById('spSuggestApplyBtn');
    const discardBtn = document.getElementById('spSuggestDiscardBtn');
    if (applyBtn) applyBtn.disabled = true;
    if (discardBtn) discardBtn.disabled = true;
    const checks = panel.querySelectorAll('.sp-suggest-check');
    const accepted = Array.from(checks)
        .filter(c => c.checked)
        .map(c => window._spSuggestGroups[parseInt(c.dataset.idx, 10)]);
    const status = document.getElementById('spBulkStatus');
    if (!accepted.length) {
        window._spSuggestGroups = [];
        panel.style.display = 'none'; panel.innerHTML = '';
        return;
    }
    const flagged = accepted
        .map(g => ({ typed: g.suggestedCategory, matches: _findSimilarCategories(g.suggestedCategory, window._spendingAllCategories || []) }))
        .filter(f => f.matches.length);
    if (flagged.length && !(await confirmDialog({
        title: 'Similar categories',
        message: `${flagged.length} suggested categor${flagged.length > 1 ? 'ies look' : 'y looks'} like an existing one:\n` +
            flagged.map(f => `"${f.typed}" ↔ "${f.matches[0]}"`).join('\n') +
            '\n\nApply anyway? Near-duplicates split your spending totals.',
        confirmLabel: 'Apply anyway',
        cancelLabel: 'Go back',
    }))) return;
    if (status) { status.className = 'small text-muted px-3 pt-2'; status.textContent = 'Applying…'; }
    let succeeded = 0, failed = 0;
    const createdRuleKeys = new Set();
    for (const g of accepted) {
        const pattern = (g.suggestedPattern || '').trim();
        if (pattern) {
            const key = _ruleDedupKey(pattern, g.suggestedCategory);
            if (!createdRuleKeys.has(key)) {
                createdRuleKeys.add(key);
                try { await window.apiClient.createSpendingRule(pattern, g.suggestedCategory); }
                catch (e) { /* rule creation failing shouldn't block applying the category itself */ }
            }
        }
        for (const id of g.ids) {
            try { await window.apiClient.updateSpendingCategory(id, g.suggestedCategory); succeeded++; }
            catch (e) { failed++; }
        }
    }
    window._spSuggestGroups = [];
    panel.style.display = 'none'; panel.innerHTML = '';
    let rescanned = 0;
    if (createdRuleKeys.size > 0) {
        try {
            const result = await window.apiClient.rescanCategories();
            rescanned = (result && result.recategorized) || 0;
        } catch (e) { /* rescan failing shouldn't block reporting the apply result */ }
    }
    await _refreshSpendingData();
    if (status) {
        status.className = failed > 0 ? 'small text-danger px-3 pt-2' : 'small text-success px-3 pt-2';
        const rescanNote = rescanned > 0 ? ` Rescan matched ${rescanned} more row${rescanned === 1 ? '' : 's'}.` : '';
        status.textContent = (failed > 0
            ? `Applied to ${succeeded} ${pluralWord(succeeded, 'row')}, ${failed} failed.`
            : `Applied to ${succeeded} ${pluralWord(succeeded, 'row')}.`) + rescanNote;
    }
}

window._spRulesSortState = window._spRulesSortState || { key: null, dir: 'asc' };

function _renderSpendingRules(allRules) {
    const rules = withoutPendingDeletes('spending-rule', allRules || []);
    window._spRulesData = rules;
    const st = window._spRulesSortState;
    const sorted = st.key ? [...rules].sort((a, b) => {
        const cmp = st.key === 'priority'
            ? (a.priority ?? 100) - (b.priority ?? 100)
            : String(a[st.key]).toLowerCase().localeCompare(String(b[st.key]).toLowerCase());
        return st.dir === 'asc' ? cmp : -cmp;
    }) : rules;
    const body = document.getElementById('spRulesBody');
    if (!body) return;
    const names = window._spAccountNames || {};
    body.innerHTML = sorted.length ? sorted.map(r => `
        <tr>
            <td class="ps-3">${esc(r.pattern)}</td>
            <td>${esc(r.category)}</td>
            <td class="d-none d-md-table-cell small text-muted">${esc(ruleConditionSummary(r, names))}</td>
            <td class="text-end">${esc(String(r.priority ?? 100))}</td>
            <td class="pe-3 text-end text-nowrap">
                <button class="btn btn-sm btn-outline-secondary" onclick="window.editSpendingRule(${r.id})" title="Edit" aria-label="Edit rule ${esc(r.pattern)}"><i class="bi bi-pencil"></i></button>
                <button class="btn btn-sm btn-outline-danger" onclick="window.deleteSpendingRule(${r.id}, this)" title="Delete" aria-label="Delete rule ${esc(r.pattern)}"><i class="bi bi-trash"></i></button>
            </td>
        </tr>`).join('') : '<tr><td colspan="5" class="text-center text-muted py-2">No rules yet.</td></tr>';
    document.querySelectorAll('#spPaneRules th[data-key]').forEach(th => {
        const arrow = th.querySelector('.pfm-sort-arrow') || (() => {
            const s = document.createElement('span');
            s.className = 'pfm-sort-arrow ms-1';
            th.appendChild(s);
            return s;
        })();
        arrow.textContent = th.dataset.key === st.key ? (st.dir === 'asc' ? '▲' : '▼') : '';
    });
}

function _wireSpendingRulesSort() {
    const rulesTable = document.querySelector('#spPaneRules table');
    if (rulesTable && !rulesTable.dataset.sortWired) {
        rulesTable.dataset.sortWired = '1';
        rulesTable.querySelectorAll('th[data-key]').forEach(th => {
            th.style.cursor = 'pointer';
            th.addEventListener('click', () => {
                const key = th.dataset.key;
                const st = window._spRulesSortState;
                st.dir = (st.key === key && st.dir === 'asc') ? 'desc' : 'asc';
                st.key = key;
                _renderSpendingRules(window._spRulesData || []);
            });
        });
    }
}

window._spCategoriesSortDir = window._spCategoriesSortDir || 'asc';

function _isDescendant(tree, ancestorId, candidateId) {
    let node = tree.find(c => c.id === candidateId);
    while (node && node.parent_id != null) {
        if (node.parent_id === ancestorId) return true;
        node = tree.find(c => c.id === node.parent_id);
    }
    return false;
}
window._isDescendant = _isDescendant;

// ── Spending categories: essentiality (fixed / flexible / optional) ─────────
const SPENDING_ESSENTIALITY = [
    { value: 'fixed', label: 'Fixed' },
    { value: 'flexible', label: 'Flexible' },
    { value: 'optional', label: 'Optional' },
];

// <option>s for the selector: a blank first, the current level selected.
function spendingEssentialityOptions(current) {
    return `<option value="">—</option>` + SPENDING_ESSENTIALITY.map(o =>
        `<option value="${o.value}" ${o.value === current ? 'selected' : ''}>${o.label}</option>`).join('');
}

// True for a category below the fixed "Spend" root (walks the parent chain;
// a cycle or a missing parent ends the walk).
function spendingCategoryIsSpend(tree, cat) {
    const byName = new Map((tree || []).map(c => [c.name, c]));
    let cur = cat;
    for (let i = 0; cur && i < 50; i++) {
        if (cur.is_root) return cur.name === 'Spend' && cur !== cat;
        cur = byName.get(cur.parent_name);
    }
    return false;
}

// Keep only suggestions for known Spend categories with a valid level.
function spendingEssentialitySuggestions(suggestions, tree) {
    const levels = new Set(SPENDING_ESSENTIALITY.map(o => o.value));
    const byName = new Map((tree || []).map(c => [c.name, c]));
    const seen = new Set();
    const out = [];
    (Array.isArray(suggestions) ? suggestions : []).forEach(s => {
        const cat = s && byName.get(s.name);
        if (!cat || seen.has(s.name) || !levels.has(s.essentiality) || !spendingCategoryIsSpend(tree, cat)) return;
        seen.add(s.name);
        out.push({ name: s.name, essentiality: s.essentiality, reason: String(s.reason || '').slice(0, 300) });
    });
    return out;
}
window.spendingEssentialityOptions = spendingEssentialityOptions;
window.spendingCategoryIsSpend = spendingCategoryIsSpend;
window.spendingEssentialitySuggestions = spendingEssentialitySuggestions;

async function _saveEssentiality(name, value) {
    await window.apiClient.setCategoryEssentiality(name, value || null);
    const cat = (window._spCategoriesListData || []).find(c => c.name === name);
    if (cat) cat.essentiality = value || null;
}

// Wire the per-row selectors and the "Suggest with AI" panel once.
function _wireEssentiality() {
    const list = document.getElementById('spCategoriesList');
    if (list && !list.dataset.essWired) {
        list.dataset.essWired = '1';
        list.addEventListener('change', async (e) => {
            const sel = e.target.closest('.sp-essential');
            if (!sel) return;
            try {
                await _saveEssentiality(sel.dataset.catName, sel.value);
            } catch (err) {
                notify('Could not save: ' + errText(err), 'danger');
                _renderCategoriesList(window._spCategoriesListData || []);
            }
        });
    }
    const btn = document.getElementById('spEssentialSuggestBtn');
    if (btn && !btn.dataset.wired) {
        btn.dataset.wired = '1';
        btn.addEventListener('click', _suggestEssentiality);
    }
}

async function _suggestEssentiality() {
    const btn = document.getElementById('spEssentialSuggestBtn');
    const panel = document.getElementById('spEssentialPanel');
    if (!btn || !panel) return;
    const label = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Thinking…';
    try {
        const data = await window.apiClient.suggestCategoryEssentiality();
        const tree = window._spCategoriesListData || [];
        const items = spendingEssentialitySuggestions(data && data.suggestions, tree);
        if (!items.length) {
            panel.style.display = 'none';
            notify('No new suggestions: every spending category already has a level.', 'info');
            return;
        }
        _renderEssentialPanel(panel, items);
    } catch (err) {
        notify('Could not get suggestions: ' + errText(err), 'danger');
    } finally {
        btn.disabled = false;
        btn.innerHTML = label;
    }
}

function _renderEssentialPanel(panel, items) {
    panel.style.display = '';
    panel.innerHTML = `
        <div class="card-header d-flex align-items-center justify-content-between flex-wrap gap-2">
            <span class="fw-semibold">Suggested levels</span>
            <span class="d-flex gap-1">
                <button type="button" class="btn btn-sm btn-primary" data-ess-act="accept">Accept selected</button>
                <button type="button" class="btn btn-sm btn-outline-secondary" data-ess-act="all">Select all</button>
                <button type="button" class="btn btn-sm btn-outline-secondary" data-ess-act="close">Dismiss</button>
            </span>
        </div>
        <div class="list-group list-group-flush">${items.map((s, i) => `
            <label class="list-group-item d-flex align-items-start gap-2">
                <input class="form-check-input mt-1 flex-shrink-0" type="checkbox" data-ess-idx="${i}" checked>
                <span class="flex-grow-1" style="min-width:0;">
                    <span class="fw-semibold">${esc(s.name)}</span>
                    <select class="form-select form-select-sm d-inline-block w-auto ms-1 align-baseline" data-ess-level="${i}" aria-label="Level for ${escapeForAttr(s.name)}">${spendingEssentialityOptions(s.essentiality).replace('<option value="">—</option>', '')}</select>
                    ${s.reason ? `<span class="d-block small text-muted">${esc(s.reason)}</span>` : ''}
                </span>
            </label>`).join('')}</div>`;
    panel.onclick = async (e) => {
        const act = e.target.closest('[data-ess-act]');
        if (!act) return;
        if (act.dataset.essAct === 'close') { panel.style.display = 'none'; return; }
        if (act.dataset.essAct === 'all') {
            panel.querySelectorAll('[data-ess-idx]').forEach(cb => { cb.checked = true; });
            return;
        }
        const chosen = Array.from(panel.querySelectorAll('[data-ess-idx]:checked')).map(cb => {
            const i = Number(cb.dataset.essIdx);
            return { name: items[i].name, value: panel.querySelector(`[data-ess-level="${i}"]`).value };
        });
        if (!chosen.length) { notify('Nothing selected.'); return; }
        act.disabled = true;
        let saved = 0;
        for (const c of chosen) {
            try { await _saveEssentiality(c.name, c.value); saved++; } catch (err) {
                notify(`Could not save "${c.name}": ${errText(err)}`, 'danger');
            }
        }
        panel.style.display = 'none';
        if (saved) notify(`Saved ${saved} ${saved === 1 ? 'level' : 'levels'}.`, 'success');
        _renderCategoriesList(window._spCategoriesListData || []);
    };
}

function _renderCategoriesList(tree) {
    window._spCategoriesListData = tree;
    if (!tree.length) {
        const wrap = document.getElementById('spCategoriesList');
        if (wrap) wrap.innerHTML = '<div class="list-group-item text-center text-muted py-2">No categories yet.</div>';
        return;
    }
    const byParent = new Map();
    tree.forEach(c => {
        const key = c.parent_name || null;
        if (!byParent.has(key)) byParent.set(key, []);
        byParent.get(key).push(c);
    });
    const dir = window._spCategoriesSortDir;
    const sortSiblings = list => [...list].sort((a, b) => {
        const cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
        return dir === 'asc' ? cmp : -cmp;
    });
    const rowHtml = (c, depth) => {
        const indent = 'ps-' + Math.min(depth, 5);
        const editControl = c.is_root
            ? ''
            : `<button class="btn btn-sm btn-outline-secondary" onclick="window.editSpendingCategory(${c.id})" title="Edit" aria-label="Edit category ${esc(c.name)}"><i class="bi bi-pencil"></i></button>`;
        const essential = !c.is_root && spendingCategoryIsSpend(tree, c)
            ? `<select class="form-select form-select-sm sp-essential" data-cat-name="${escapeForAttr(c.name)}" aria-label="Essentiality of ${escapeForAttr(c.name)}" title="How hard is it to cut? Fixed, flexible or optional.">${spendingEssentialityOptions(c.essentiality)}</select>`
            : '';
        return `
        <div class="list-group-item d-flex align-items-center justify-content-between gap-2 ${indent}" data-cat-id="${c.id}">
            <span class="flex-grow-1" id="spCategoryNameCell${c.id}" data-value="${escapeForAttr(c.name)}" data-parent="${escapeForAttr(c.parent_name || '')}">${esc(c.name)}</span>
            <span class="d-flex align-items-center gap-1 flex-shrink-0">${essential}${editControl}</span>
        </div>`;
    };
    const renderChildren = (parentName, depth) =>
        sortSiblings(byParent.get(parentName) || []).map(c => rowHtml(c, depth) + renderChildren(c.name, depth + 1)).join('');
    const wrap = document.getElementById('spCategoriesList');
    if (!wrap) return;
    wrap.innerHTML = renderChildren(null, 0);
    _wireEssentiality();
}

function _renderPossibleDuplicates(categories) {
    const card = document.getElementById('spDuplicatesCard');
    const list = document.getElementById('spDuplicatesList');
    if (!card || !list) return;
    const pairs = _findDuplicatePairs(categories);
    window._spDuplicatePairs = pairs;
    card.style.display = pairs.length ? '' : 'none';
    list.innerHTML = pairs.map(([a, b], i) => `
        <div class="list-group-item d-flex align-items-center justify-content-between">
            <span class="small">"${esc(a)}" &harr; "${esc(b)}"</span>
            <div class="d-flex gap-2">
                <button class="btn btn-sm btn-outline-secondary" onclick="window.mergeSpendingCategories(${i}, 0)">Merge into "${esc(a)}"</button>
                <button class="btn btn-sm btn-outline-secondary" onclick="window.mergeSpendingCategories(${i}, 1)">Merge into "${esc(b)}"</button>
            </div>
        </div>`).join('');
}

window.mergeSpendingCategories = async function (pairIndex, keepIdx) {
    const pair = (window._spDuplicatePairs || [])[pairIndex];
    if (!pair) return;
    const winner = pair[keepIdx];
    const loser = pair[1 - keepIdx];
    if (!(await confirmDialog({ title: 'Merge categories', message: `Merge "${loser}" into "${winner}"?\n\nEvery transaction and rule using "${loser}" moves to "${winner}".`, confirmLabel: 'Merge', danger: true }))) return;
    try {
        await window.apiClient.renameSpendingCategory(loser, winner);
    } catch (err) {
        notify('Error: ' + errText(err));
    }
    await _refreshSpendingData();
};

function _wireCategoriesSortToggle() {
    const catSortBtn = document.getElementById('spCategoriesSortToggle');
    if (catSortBtn && !catSortBtn.dataset.wired) {
        catSortBtn.dataset.wired = '1';
        catSortBtn.addEventListener('click', () => {
            window._spCategoriesSortDir = window._spCategoriesSortDir === 'asc' ? 'desc' : 'asc';
            const icon = catSortBtn.querySelector('i');
            if (icon) icon.className = window._spCategoriesSortDir === 'asc' ? 'bi bi-sort-alpha-down' : 'bi bi-sort-alpha-up';
            _renderCategoriesList(window._spCategoriesListData || []);
        });
    }
}

window.editSpendingCategory = function (id) {
    const cell = document.getElementById(`spCategoryNameCell${id}`);
    if (!cell || cell.dataset.editing) return;
    cell.dataset.editing = '1';
    const originalName = cell.dataset.value;
    const originalParent = cell.dataset.parent;
    const tree = window._spCategoriesListData || [];
    const cat = tree.find(c => c.name === originalName);
    const parentOptions = tree
        .filter(c => c.id !== cat.id && !_isDescendant(tree, cat.id, c.id))
        .map(c => `<option value="${escapeForAttr(c.name)}" ${c.name === originalParent ? 'selected' : ''}>${esc(c.name)}</option>`)
        .join('');
    cell.outerHTML = `
        <span class="d-flex gap-1" id="spCategoryEditRow${id}">
            <input class="form-control form-control-sm" style="max-width:180px;" id="spCategoryNameCell${id}" value="${escapeForAttr(originalName)}">
            <select class="form-select form-select-sm" style="max-width:160px;" id="spCategoryParentCell${id}">${parentOptions}</select>
        </span>`;
    const input = document.getElementById(`spCategoryNameCell${id}`);
    const parentSelect = document.getElementById(`spCategoryParentCell${id}`);
    const wrapperEl = document.getElementById(`spCategoryEditRow${id}`);
    input.focus();
    input.select();

    let done = false;
    const finish = async (commit) => {
        if (done) return;
        done = true;
        const newName = input.value.trim();
        const newParent = parentSelect.value;
        if (!commit) {
            await _refreshSpendingData();
            return;
        }
        try {
            if (newName && newName !== originalName) {
                if (!(await _warnIfSimilarCategory(newName, originalName))) { await _refreshSpendingData(); return; }
                await window.apiClient.renameSpendingCategory(originalName, newName);
            }
            if (newParent && newParent !== originalParent) {
                await window.apiClient.reparentSpendingCategory(newName || originalName, newParent);
            }
        } catch (err) {
            notify('Error: ' + errText(err));
        }
        await _refreshSpendingData();
    };
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
    });
    parentSelect.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') finish(false);
    });
    wrapperEl.addEventListener('focusout', (e) => {
        if (!wrapperEl.contains(e.relatedTarget)) finish(true);
    });
};

// Undo toast instead of a confirmation (deferredDeleteRow, pfm_core.js).
window.deleteSpendingRule = function (id, btn) {
    const rule = (window._spRulesData || []).find(r => r.id === id);
    deferredDeleteRow(btn, {
        label: rule && rule.pattern ? `rule "${rule.pattern}"` : 'rule',
        kind: 'spending-rule',
        key: id,
        commit: () => window.apiClient.deleteSpendingRule(id),
        onCommitted: () => _refreshSpendingData(),
    });
};

// Loads a rule into the Rules form; the form's submit then saves it (PUT).
window.editSpendingRule = function (id) {
    const rule = (window._spRulesData || []).find(r => r.id === id);
    const form = document.getElementById('spRuleAddForm');
    if (!rule || !form) return;
    const set = (elId, v) => { const el = document.getElementById(elId); if (el) el.value = v ?? ''; };
    set('spRulePattern', rule.pattern);
    set('spRuleCategory', rule.category);
    set('spRulePriority', rule.priority ?? 100);
    _ensureRuleAccountSelection(document.getElementById('spRuleAccount'), rule.portfolio_id);
    set('spRuleSign', rule.amount_sign ?? '');
    set('spRuleMin', rule.min_amount ?? '');
    set('spRuleMax', rule.max_amount ?? '');
    form.dataset.editId = String(id);
    const submit = document.getElementById('spRuleSubmitBtn');
    if (submit) submit.innerHTML = '<i class="bi bi-check-lg me-1"></i>Save';
    document.getElementById('spRuleCancelEdit')?.classList.remove('d-none');
    document.getElementById('spRulePattern')?.focus();
    _scheduleSpRulePreview();
};

let _spRulePreviewTimer = null;
// Bumped on every scheduled request; a response only writes to the DOM if
// it's still the most recently scheduled one when it resolves, so a slow
// earlier response can't clobber a faster later one.
let _spRulePreviewSeq = 0;

// Debounced "Matches N uncategorized rows" line under the Rules form.
function _scheduleSpRulePreview() {
    clearTimeout(_spRulePreviewTimer);
    _spRulePreviewTimer = setTimeout(async () => {
        const out = document.getElementById('spRulePreview');
        if (!out) return;
        const seq = ++_spRulePreviewSeq;
        const p = _readSpRuleForm();
        if (!p.pattern) { out.textContent = ''; return; }
        try {
            const res = await window.apiClient.previewSpendingRule({
                pattern: p.pattern,
                category: p.category || null,
                portfolio_id: p.portfolio_id,
                amount_sign: p.amount_sign,
                min_amount: p.min_amount,
                max_amount: p.max_amount,
            });
            // A newer request has since started; its result wins.
            if (seq !== _spRulePreviewSeq) return;
            const examples = (res.sample || []).slice(0, 3)
                .map(r => esc(r.merchant || r.description)).join(', ');
            out.innerHTML = res.match_count
                ? `Matches ${res.match_count} uncategorized row${res.match_count === 1 ? '' : 's'}${examples ? `, e.g. ${examples}` : ''}.`
                : 'Matches no uncategorized rows right now.';
        } catch (err) {
            if (seq !== _spRulePreviewSeq) return;
            out.textContent = 'Preview unavailable: ' + err.message;
        }
    }, 400);
}

// ---- "My own accounts" card ------------------------------------------------
window._spOwnPatterns = window._spOwnPatterns || [];
let _spOwnPreviewTimer = null;
// Same latest-request-wins guard as the rule preview.
let _spOwnPreviewSeq = 0;

function _renderSpOwnPatterns() {
    const list = document.getElementById('spOwnList');
    if (!list) return;
    const items = window._spOwnPatterns;
    list.innerHTML = items.length
        ? items.map((p, i) => `
            <li class="list-group-item d-flex align-items-center justify-content-between py-1">
                <span class="text-break">${esc(p)}</span>
                <button type="button" class="btn btn-sm btn-outline-danger ms-2" data-own-remove="${i}" aria-label="Remove ${esc(p)}"><i class="bi bi-x-lg"></i></button>
            </li>`).join('')
        : '<li class="list-group-item text-muted small py-2">Nothing here yet.</li>';
}

async function _saveSpOwnPatterns(patterns) {
    const status = document.getElementById('spOwnStatus');
    try {
        const res = await window.apiClient.setOwnAccountPatterns(patterns);
        window._spOwnPatterns = res.patterns || patterns;
        _renderSpOwnPatterns();
        const n = res.flagged || 0;
        if (status) {
            status.className = 'small text-muted mt-2';
            status.textContent = `Saved. ${n} row${n === 1 ? '' : 's'} newly marked as transfers.`;
        }
        if (n > 0) await _fetchAndRenderSpendingTable();
        return true;
    } catch (err) {
        if (status) {
            status.className = 'small text-danger mt-2';
            status.textContent = 'Error: ' + err.message;
        }
        return false;
    }
}

function _scheduleSpOwnPreview() {
    clearTimeout(_spOwnPreviewTimer);
    _spOwnPreviewTimer = setTimeout(async () => {
        const out = document.getElementById('spOwnPreview');
        if (!out) return;
        const seq = ++_spOwnPreviewSeq;
        const pattern = (document.getElementById('spOwnInput')?.value || '').trim();
        if (!pattern) { out.textContent = ''; return; }
        try {
            const res = await window.apiClient.previewOwnAccountPattern(pattern);
            if (seq !== _spOwnPreviewSeq) return;
            out.textContent = spOwnPatternPreviewText(res.count || 0);
        } catch (err) {
            if (seq !== _spOwnPreviewSeq) return;
            out.textContent = err.message;
        }
    }, 400);
}

async function _loadSpOwnPatterns() {
    try {
        const res = await window.apiClient.getOwnAccountPatterns();
        window._spOwnPatterns = res.patterns || [];
        _renderSpOwnPatterns();
    } catch (err) {
        const status = document.getElementById('spOwnStatus');
        if (status) { status.className = 'small text-danger mt-2'; status.textContent = 'Error: ' + err.message; }
    }
}

// Disables the Add and remove buttons while a save is in flight.
function _setSpOwnBusy(busy) {
    const card = document.getElementById('spOwnForm')?.closest('.card') || document;
    card.querySelectorAll('#spOwnForm button, [data-own-remove]').forEach(b => {
        b.disabled = busy;
    });
}

function _wireSpOwnAccounts() {
    const form = document.getElementById('spOwnForm');
    if (!form || form.dataset.wired) return;
    form.dataset.wired = '1';
    document.getElementById('spOwnInput')?.addEventListener('input', _scheduleSpOwnPreview);
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = document.getElementById('spOwnInput');
        const value = (input.value || '').trim();
        if (!value) return;
        // Drop any pending or in-flight preview so it can't repaint afterwards.
        clearTimeout(_spOwnPreviewTimer);
        _spOwnPreviewSeq++;
        _setSpOwnBusy(true);
        try {
            let count = 0;
            try {
                const res = await window.apiClient.previewOwnAccountPattern(value);
                count = res.count || 0;
            } catch (err) {
                notify('Could not check which rows this pattern would change. Nothing was changed.', 'danger');
                return;
            }
            if (count > 0) {
                const go = await confirmDialog({
                    title: 'Mark rows as transfers?',
                    message: spOwnPatternConfirmMessage(count),
                    confirmLabel: 'Add pattern',
                });
                if (!go) return;
            }
            const ok = await _saveSpOwnPatterns([...window._spOwnPatterns, value]);
            if (ok) {
                input.value = '';
                const out = document.getElementById('spOwnPreview');
                if (out) out.textContent = '';
            }
        } finally {
            _setSpOwnBusy(false);
        }
    });
    document.getElementById('spOwnList')?.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-own-remove]');
        if (!btn) return;
        const idx = Number(btn.dataset.ownRemove);
        const next = window._spOwnPatterns.filter((_, i) => i !== idx);
        _setSpOwnBusy(true);
        try {
            const ok = await _saveSpOwnPatterns(next);
            if (ok) notify('Removed. Rows already marked as transfers stay marked.');
        } finally {
            _setSpOwnBusy(false);
        }
    });
    document.getElementById('spOwnHelp')?.setAttribute('title', (window.METRIC_HELP || {}).ownAccounts || '');
    _loadSpOwnPatterns();
    if (typeof initTooltips === 'function') initTooltips();
}

function _wireSpendingRuleForm() {
    const form = document.getElementById('spRuleAddForm');
    if (!form || form.dataset.wired) return;
    form.dataset.wired = '1';
    form.querySelectorAll('input, select').forEach(el => {
        el.addEventListener('input', _scheduleSpRulePreview);
        el.addEventListener('change', _scheduleSpRulePreview);
    });
    document.getElementById('spRuleCancelEdit')?.addEventListener('click', _resetSpRuleForm);
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const p = _readSpRuleForm();
        if (!p.pattern || !p.category) return;
        if (!(await _warnIfSimilarCategory(p.category))) return;
        const status = document.getElementById('spRuleStatus');
        const editId = form.dataset.editId ? Number(form.dataset.editId) : null;
        try {
            if (editId) {
                await window.apiClient.updateSpendingRule(editId, p);
            } else {
                const { pattern, category, ...conditions } = p;
                await window.apiClient.createSpendingRule(pattern, category, conditions);
            }
            _resetSpRuleForm();
            let rescanned = 0;
            try {
                const result = await window.apiClient.rescanCategories();
                rescanned = (result && result.recategorized) || 0;
            } catch (e2) { /* rescan failing shouldn't block reporting the rule was saved */ }
            await _refreshSpendingData();
            if (status) {
                status.className = 'small text-success mt-2';
                const verb = editId ? 'Rule saved.' : 'Rule added.';
                status.textContent = rescanned > 0
                    ? `${verb} Applied to ${rescanned} uncategorized row${rescanned === 1 ? '' : 's'}.`
                    : verb;
            }
        } catch (err) {
            if (status) { status.className = 'small text-danger mt-2'; status.textContent = 'Error: ' + err.message; }
            else notify('Error: ' + err.message, 'danger');
        }
    });
}

function _wireSpCategoryAddForm() {
    const form = document.getElementById('spCategoryAddForm');
    if (form && !form.dataset.wired) {
        form.dataset.wired = '1';
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const name = document.getElementById('spCategoryNameInput').value.trim();
            const parentName = document.getElementById('spCategoryParentInput').value;
            if (!name) return;
            if (!(await _warnIfSimilarCategory(name))) return;
            const status = document.getElementById('spCategoryAddStatus');
            try {
                await window.apiClient.createSpendingCategory(name, parentName);
                form.reset();
                await _refreshSpendingData();
                if (status) { status.className = 'small text-success mt-2'; status.textContent = 'Category added.'; }
            } catch (err) {
                if (status) { status.className = 'small text-danger mt-2'; status.textContent = 'Error: ' + err.message; }
                else notify('Error: ' + err.message);
            }
        });
    }
}

// Pure: the form values of "Add bank transaction" -> one /spending/save row,
// or the message to show. The amount is typed positive; the direction gives
// the sign. A blank category is "uncategorized".
function spManualRow(f) {
    const date = String(f.date || '').trim();
    const dateIssue = pfmDateIssue(date, { required: true });
    if (dateIssue) return { error: dateIssue };
    const description = String(f.description || '').trim();
    if (!description) return { error: 'Enter a description.' };
    const amount = parseFloat(f.amount);
    if (!isFinite(amount) || amount <= 0) return { error: 'Enter an amount above 0.' };
    const currency = String(f.currency || '').trim().toUpperCase() || 'EUR';
    if (!/^[A-Z]{3}$/.test(currency)) return { error: 'Currency is a 3-letter code, e.g. EUR.' };
    const category = String(f.category || '').trim() || 'uncategorized';
    return { row: { date, description, amount: f.direction === 'in' ? amount : -amount, currency, category } };
}
window.spManualRow = spManualRow;

function _wireSpAddModal() {
    const modal = document.getElementById('spAddModal');
    const form = document.getElementById('spAddForm');
    if (!modal || !form || form.dataset.wired) return;
    form.dataset.wired = '1';
    const el = id => document.getElementById(id);
    let accounts = [];
    modal.addEventListener('show.bs.modal', async () => {
        el('spAddError').textContent = '';
        if (!el('spAddDate').value) el('spAddDate').value = pfmLocalDate();
        el('spAddDate').max = pfmDateBounds().max;
        try {
            accounts = (await window.apiClient.getPortfolios()).filter(p => p.account_type === 'bank');
        } catch (err) {
            el('spAddError').textContent = `Could not load the bank accounts: ${errText(err)}.`;
            return;
        }
        const sel = el('spAddAccount');
        const keep = sel.value || document.getElementById('spAccountFilter')?.value || '';
        sel.innerHTML = accounts.length
            ? accounts.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')
            : '<option value="">No bank account yet: import a statement or add one on Brokers</option>';
        if (accounts.some(p => String(p.id) === keep)) sel.value = keep;
        sel.dispatchEvent(new Event('change'));
    });
    el('spAddAccount').addEventListener('change', () => {
        const acc = accounts.find(p => String(p.id) === el('spAddAccount').value);
        if (acc && acc.base_currency) el('spAddCurrency').value = acc.base_currency;
    });
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const accountId = parseInt(el('spAddAccount').value, 10);
        if (!accountId) { el('spAddError').textContent = 'Choose a bank account.'; return; }
        const { row, error } = spManualRow({
            date: el('spAddDate').value,
            description: el('spAddDescription').value,
            amount: el('spAddAmount').value,
            currency: el('spAddCurrency').value,
            category: el('spAddCategory').value,
            direction: el('spAddDirIn').checked ? 'in' : 'out',
        });
        if (error) { el('spAddError').textContent = error; return; }
        el('spAddError').textContent = '';
        const btn = el('spAddSaveBtn');
        btn.disabled = true;
        try {
            let result = await window.apiClient.saveSpendingTransactions(accountId, [row], 'skip');
            if (!result.saved && result.duplicates_skipped) {
                const again = await confirmDialog({
                    title: 'Already there?',
                    message: 'This account already has a row with this date, amount and description. Add it anyway?',
                    confirmLabel: 'Add anyway',
                });
                if (!again) return;
                result = await window.apiClient.saveSpendingTransactions(accountId, [row], 'add');
            }
            // The server files a category that does not fit money in/out
            // under "uncategorized" rather than refusing the row.
            const refiled = row.category !== 'uncategorized' && result.uncategorized > 0;
            const note = refiled
                ? `"${row.category}" does not fit money ${row.amount < 0 ? 'out' : 'in'}, so it was saved as uncategorized. Click its category in the table to change it.`
                : null;
            // The result dialog carries Undo: Spending rows have no delete.
            showImportResult(result, { kind: 'spending', title: 'Transaction added', note, afterModal: modal });
            bootstrap.Modal.getOrCreateInstance(modal).hide();
            ['spAddDescription', 'spAddAmount', 'spAddCategory'].forEach(id => { el(id).value = ''; });
            await _refreshSpendingData();
        } catch (err) {
            el('spAddError').textContent = `Could not add it: ${errText(err)}.`;
        } finally {
            btn.disabled = false;
        }
    });
}

// `ids` lets the same import-modal logic drive both the Spending page's own
// modal (default ids below, unchanged behavior) and the Import/Export page's
// Bank Statement card (its own id set + onSaved callback, see
// setupImportExportPage).
function _wireSpendingImportModal(ids) {
    ids = ids || {
        parseBtn: 'spParseBtn', suggestBtn: 'spSuggestBtn', saveBtn: 'spSaveBtn',
        preview: 'spImportPreview', status: 'spImportStatus', templateLink: 'spDownloadTemplate',
        accountSelect: 'spImportAccountSelect', accountName: 'spImportAccountName',
        dupSelectId: 'spDuplicateAction', onSaved: () => _refreshSpendingData(),
    };
    const parseBtn = document.getElementById(ids.parseBtn);
    const suggestBtn = document.getElementById(ids.suggestBtn);
    const saveBtn = document.getElementById(ids.saveBtn);
    const preview = document.getElementById(ids.preview);
    const status = document.getElementById(ids.status);
    const templateLink = document.getElementById(ids.templateLink);
    if (templateLink && !templateLink.dataset.wired) {
        templateLink.dataset.wired = '1';
        templateLink.addEventListener('click', (e) => { e.preventDefault(); downloadGenericBankTemplate(); });
    }
    if (parseBtn && !parseBtn.dataset.wired) {
        parseBtn.dataset.wired = '1';
        parseBtn.addEventListener('click', async () => {
            const fileInput = document.getElementById(ids.fileInput || 'spImportFile');
            const file = fileInput.files[0];
            if (!file) { status.textContent = 'Choose a file first.'; return; }
            const accountId = document.getElementById(ids.accountSelect).value || null;
            const accountName = document.getElementById(ids.accountName).value.trim() || null;
            status.textContent = 'Parsing…';
            try {
                const result = await window.apiClient.uploadBankStatement(file, accountId, accountName);
                window._spImportPreview = result;
                _renderSpImportPreview(result, ids);
                status.textContent = `${result.rows.length} ${pluralWord(result.rows.length, 'row')} parsed, ${result.duplicate_count} ${pluralWord(result.duplicate_count, 'duplicate')}, ${result.skipped_count} skipped.`;
                suggestBtn.style.display = result.rows.some(r => r.category === 'uncategorized') ? 'inline-block' : 'none';
                saveBtn.style.display = 'inline-block';
            } catch (err) { status.textContent = err.message; }
        });
    }
    if (suggestBtn && !suggestBtn.dataset.wired) {
        suggestBtn.dataset.wired = '1';
        suggestBtn.addEventListener('click', async () => {
            const preview_ = window._spImportPreview;
            if (!preview_) return;
            const uncategorized = preview_.rows.filter(r => r.category === 'uncategorized');
            status.textContent = 'Asking AI for category suggestions…';
            try {
                const { suggestions } = await window.apiClient.suggestSpendingCategories(uncategorized);
                const byDesc = new Map(suggestions.map(s => [s.description, s]));
                preview_.rows.forEach(r => {
                    const s = byDesc.get(r.description);
                    if (s && r.category === 'uncategorized') {
                        r.category = s.category;
                        r._suggestedPattern = s.suggested_pattern;
                        r._aiSuggested = true;
                    }
                });
                _renderSpImportPreview(preview_, ids);
                status.textContent = 'Suggestions applied — review and edit before saving.';
            } catch (err) { status.textContent = 'Could not get suggestions: ' + errText(err) + '.'; }
        });
    }
    if (saveBtn && !saveBtn.dataset.wired) {
        saveBtn.dataset.wired = '1';
        saveBtn.addEventListener('click', async () => {
            const preview_ = window._spImportPreview;
            // A second click while a save runs would post the rows again and
            // its "all duplicates" result would replace the real one.
            if (!preview_ || saveBtn.disabled) return;
            saveBtn.disabled = true;
            status.textContent = 'Saving…';
            try {
                // AI-accepted suggestions become permanent rules so future imports auto-match.
                const newRules = preview_.rows.filter(
                    r => r._aiSuggested && r._suggestedPattern && spShouldCreateRule(r.category)
                );
                for (const r of newRules) {
                    await window.apiClient.createSpendingRule(r._suggestedPattern, r.category);
                }
                const result = await window.apiClient.saveSpendingTransactions(
                    preview_.account_portfolio_id, preview_.rows, _spDupAction(ids.dupSelectId)
                );
                status.textContent = `Saved ${result.saved} ${pluralWord(result.saved, 'row')}.`;
                showImportResult(result, { kind: 'spending' });
                window._spImportPreview = null;
                preview.innerHTML = '';
                saveBtn.style.display = 'none';
                suggestBtn.style.display = 'none';
                await ids.onSaved();
            } catch (err) {
                status.textContent = err.message;
            } finally {
                saveBtn.disabled = false;
            }
        });
    }
}

// Shown above the spending import preview when some rows already exist in
// the DB, mirroring the investment-import `_dupControl` pattern (pfm_core.js)
// for consistency. The rendered <select id="{dupSelectId}"> value is read by
// the save handler via _spDupAction(dupSelectId). dupSelectId defaults to
// the original Spending-page control id.
function _spDupControl(rows, dupSelectId) {
    dupSelectId = dupSelectId || 'spDuplicateAction';
    const dupCount = (rows || []).filter(r => r.is_duplicate).length;
    if (dupCount === 0) return '';
    return `
        <div class="alert alert-warning py-2 small d-flex flex-wrap align-items-center gap-2 mb-2">
            <span><i class="bi bi-exclamation-triangle me-1"></i><strong>${dupCount}</strong> ${pluralWord(dupCount, 'row')} already ${pluralWord(dupCount, 'exists', 'exist')} (marked <span class="badge pfm-chip pfm-tag pfm-chip-warn">Duplicate</span> below).</span>
            <label class="ms-auto mb-0 d-flex align-items-center">On duplicates:
                <select id="${dupSelectId}" class="form-select form-select-sm d-inline-block w-auto ms-1">
                    <option value="skip">Skip duplicates</option>
                    <option value="add">Add anyway</option>
                    <option value="overwrite">Overwrite existing</option>
                </select>
            </label>
        </div>`;
}

// Reads the current duplicate_action choice from the import modal. Defaults
// to 'skip' (safe default, matching prior hard-coded behavior) when the
// control isn't rendered — i.e. no duplicates were found in the preview.
// dupSelectId defaults to the original Spending-page control id.
function _spDupAction(dupSelectId) {
    const el = document.getElementById(dupSelectId || 'spDuplicateAction');
    return el ? el.value : 'skip';
}

// Pure: warning above the import preview when stated balances don't add up.
function spBalanceWarningHtml(breaks) {
    if (!breaks || !breaks.length) return '';
    const lines = breaks.slice(0, 5).map(b => {
        const where = b.kind === 'gap_before_file'
            ? 'since your last import'
            : 'missing from this file';
        return `<li>${esc(Fmt.date(b.date))} · ${esc(b.description)}: expected ${Fmt.money(b.expected, b.currency, 2)}, statement says ${Fmt.money(b.actual, b.currency, 2)} (rows likely ${where})</li>`;
    }).join('');
    const more = breaks.length > 5 ? `<li>…and ${breaks.length - 5} more</li>` : '';
    return `<div class="alert alert-warning small py-2">
        <strong>Balance doesn't add up at ${breaks.length} point${breaks.length === 1 ? '' : 's'}.</strong>
        Some transactions may be missing. You can still save.
        <ul class="mb-0 mt-1">${lines}${more}</ul>
    </div>`;
}
window.spBalanceWarningHtml = spBalanceWarningHtml;

// ids defaults to the original Spending-page preview/dup-select ids.
function _renderSpImportPreview(result, ids) {
    ids = ids || { preview: 'spImportPreview', dupSelectId: 'spDuplicateAction' };
    const preview = document.getElementById(ids.preview);
    if (!preview) return;
    preview.innerHTML = `
        ${spBalanceWarningHtml(result.balance_breaks)}
        ${_spDupControl(result.rows, ids.dupSelectId)}
        <div class="table-responsive" style="max-height:300px;">
            <table class="table table-sm">
                <thead><tr><th>Date</th><th>Description</th><th>Amount</th><th>Category</th></tr></thead>
                <tbody>
                    ${result.rows.map(r => `
                        <tr class="${r.is_duplicate ? 'table-warning' : ''}">
                            <td class="pfm-date">${esc(Fmt.date(r.date))}</td>
                            <td>${esc(r.description)}</td>
                            <td class="text-end">${Fmt.money(r.amount, r.currency, 2)}</td>
                            <td>${esc(spCategoryLabel(r.category))}${r.is_duplicate ? ' <span class="badge pfm-chip pfm-tag pfm-chip-warn">Duplicate</span>' : ''}</td>
                        </tr>`).join('')}
                </tbody>
            </table>
        </div>`;
}

// Generates and downloads the generic bank-statement CSV import template.
function downloadGenericBankTemplate() {
    const csv = [
        'date,description,amount,currency',
        '2026-01-05,MERCADONA COMPRA,-24.50,EUR',
        '2026-01-06,NOMINA EMPRESA SL,2100.00,EUR',
        '2026-01-10,TRASPASO A AHORRO,-500.00,EUR',
    ].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'generic_bank_import_template.csv';
    document.body.appendChild(a); a.click();
    document.body.removeChild(a); URL.revokeObjectURL(url);
}
window.downloadGenericBankTemplate = downloadGenericBankTemplate;

