// pfm_init.js — add forms, research, settings, the DOMContentLoaded bootstrap, startup.
// Classic script sharing one global scope; load order is defined in index.html.

// Initialisation
// ---------------------------------------------------------------------------
// Pure: the total a manual transaction books. Split: 0 (the ratio sits in
// quantity); dividend: quantity × amount per unit; sell: proceeds less fees;
// buy: cost plus fees.
function manualTransactionTotal(type, qty, price, fees) {
    const q = Number(qty) || 0;
    const p = Number(price) || 0;
    const f = Number(fees) || 0;
    if (type === 'split') return 0;
    if (type === 'dividend' || type === 'interest') return q * p;
    if (type === 'sell') return q * p - f;
    return q * p + f;
}
window.manualTransactionTotal = manualTransactionTotal;

// Pure: the "Save anyway?" text for a hand-entered transaction that matches
// a stored one (GET /transactions/duplicate-check). '' when nothing matches.
// Plain text: confirmDialog sets it with textContent.
function manualDuplicateText(dup, currency) {
    if (!dup) return '';
    const frac = (String(dup.price).split('.')[1] || '').length;
    const price = Fmt.money(dup.price, currency || 'EUR', Math.min(Math.max(frac, 2), 4));
    const qty = Fmt.num(dup.quantity, 0, 6);
    return `A matching transaction already exists (${Fmt.date(dup.date)}, ${qty} at ${price}). Save anyway?`;
}
window.manualDuplicateText = manualDuplicateText;

// Before a hand-entered transaction is saved: true to save. Asks "Save
// anyway?" only when the server finds a stored match; a failed check saves
// without asking, as hand entry always did. api and ask are injected so
// tests can stand in for the server and the dialog.
async function confirmManualDuplicate(payload, api, ask) {
    let dup = null;
    try {
        dup = (await api.checkTransactionDuplicate(payload) || {}).possible_duplicate;
    } catch (e) {
        return true;
    }
    if (!dup) return true;
    return !!(await ask({
        title: 'Possible duplicate',
        message: manualDuplicateText(dup, payload.currency),
        confirmLabel: 'Save anyway',
        cancelLabel: 'Cancel',
    }));
}
window.confirmManualDuplicate = confirmManualDuplicate;

// Pure: inline messages for the Add / Edit transaction form, keyed by
// field: asset, portfolio, type, date, quantity, price, fees, tax. `v` holds
// the raw texts (quantity, price, fees, tax as typed) and ids. opts.edit:
// asset and broker are not asked. {} when the form can be saved. The same
// rules as the server (portf_server/schemas/bounds.py): quantity more than
// 0 and price 0 or more, except dividend and interest rows, where imports
// keep a reversal or a withholding as a negative price and some carry
// quantity 0.
function transactionFormIssues(v, opts) {
    const o = opts || {};
    const out = {};
    const income = v.type === 'dividend' || v.type === 'interest';
    if (!o.edit && !v.asset) out.asset = 'Pick the asset.';
    if (!o.edit && !v.portfolio) out.portfolio = 'Pick the broker the trade was made in.';
    if (!v.type) out.type = 'Pick the type.';
    const d = pfmDateIssue(v.date, { required: true, today: o.today });
    if (d) out.date = d;
    const q = pfmNumberIssue(v.quantity, Object.assign({ required: true, locale: o.locale }, income ? { min: 0 } : { gt: 0 }));
    if (q) out.quantity = v.type === 'split' && /more than/.test(q) ? 'Enter the split ratio: 2 for 2-for-1, 0.1 for 1-for-10.' : q;
    if (v.type !== 'split') {
        const p = pfmNumberIssue(v.price, Object.assign({ required: true, kind: 'money', locale: o.locale }, income ? {} : { min: 0 }));
        if (p) out.price = p;
    }
    const f = pfmNumberIssue(v.fees, { kind: 'money', min: 0, locale: o.locale });
    if (f) out.fees = f;
    if (v.tax !== undefined) {
        const t = pfmNumberIssue(v.tax, { kind: 'money', min: 0, locale: o.locale });
        if (t) out.tax = t;
    }
    return out;
}
window.transactionFormIssues = transactionFormIssues;

// Server field -> input id, for the 422 messages of POST/PUT /transactions.
const TX_FIELD_INPUTS = {
    asset_id: 'transactionAsset', portfolio_id: 'transactionPortfolio',
    transaction_type: 'transactionType', transaction_date: 'transactionDate',
    quantity: 'transactionQuantity', price: 'transactionPrice', fees: 'transactionFees',
};
const TX_EDIT_FIELD_INPUTS = {
    transaction_type: 'editTxType', transaction_date: 'editTxDate', quantity: 'editTxQty',
    price: 'editTxPrice', fees: 'editTxFees', tax: 'editTxTax', currency: 'editTxCurrency',
};

// Show `issues` ({field: message}) on the inputs `ids` maps them to and
// clear the rest. With `form`, its number and date fields are checked too
// (pfmCheckFields), so every message shows at once. Focus goes to the first
// bad field in form order. true when none.
function _pfmShowIssues(issues, ids, form) {
    const fieldsOk = form ? pfmCheckFields(form) : true;
    let bad = false;
    Object.entries(ids).forEach(([field, id]) => {
        const el = document.getElementById(id);
        if (!el) return;
        // A field pfmCheckFields already flagged keeps its message.
        if (issues[field] || !el.classList.contains('is-invalid') || !el.matches('[data-pfm-num], [data-pfm-date]')) {
            pfmSetFieldError(el, issues[field] || '');
        }
        if (issues[field]) bad = true;
    });
    if (!bad && fieldsOk) return true;
    const root = form || document;
    const first = root.querySelector('.is-invalid');
    if (first) first.focus();
    // Not sent: what was typed is still unsaved.
    const guarded = first && first.closest('form[data-pfm-guard]');
    if (guarded) guarded.dataset.pfmDirty = '1';
    return false;
}

// After a save: reload the Transactions page and point at the row.
async function _txSavedRow(selector, message) {
    if (window.pageManager && window.navigationManager && window.navigationManager.currentPage === 'transactions') {
        await window.pageManager.loadTransactionsPage();
    }
    pfmSaved(message, document.querySelector(selector));
}

// Fill a broker <select> with investment accounts (bank accounts never
// hold trades). Keeps the current choice, else the default broker.
async function _fillBrokerSelect(sel, hintEl) {
    const keep = sel.value;
    sel.querySelectorAll('option:not([value=""])').forEach(o => o.remove());
    try {
        const pfs = (await window.apiClient.getPortfolios()).filter(p => p.account_type !== 'bank');
        pfs.forEach(p => {
            const o = document.createElement('option');
            o.value = p.id; o.textContent = p.name;
            sel.appendChild(o);
        });
        if (keep && sel.querySelector(`option[value="${CSS.escape(keep)}"]`)) sel.value = keep;
        else selectDefaultBroker(sel);
        if (!pfs.length && hintEl) hintEl.textContent = 'No broker yet: add one on the Portfolios page first.';
    } catch (e) {
        if (hintEl) hintEl.textContent = `Couldn't load the brokers: ${errText(e)}.`;
    }
}

// Manual "Add transaction" modal — buy / sell / dividend / interest / split.
function setupAddTransaction() {
    const form = document.getElementById('addTransactionForm');
    const modalEl = document.getElementById('addTransactionModal');
    if (!form || !modalEl) return;
    const $ = id => document.getElementById(id);
    const typeSel = $('transactionType');
    const hint = $('transactionTypeHint');
    const priceInput = $('transactionPrice');
    const assetSel = $('transactionAsset');
    const curTag = $('transactionCurrency');
    // asset id -> its currency, for the price label and the saved row.
    const currencyOf = {};

    function showCurrency() {
        const cur = currencyOf[assetSel.value] || '';
        curTag.textContent = cur;
        curTag.hidden = !cur;
    }

    // Every open: the asset and broker lists as they are now (an asset added
    // since the last open shows), and today's local date.
    async function populate() {
        const keep = assetSel.value;
        assetSel.querySelectorAll('option:not([value=""])').forEach(o => o.remove());
        try {
            const assets = await window.apiClient.getAssets();
            (assets || []).forEach(a => {
                const o = document.createElement('option');
                o.value = a.id; o.textContent = `${a.symbol} — ${a.name || ''}`;
                currencyOf[a.id] = a.currency || '';
                assetSel.appendChild(o);
            });
            if (keep) assetSel.value = keep;
        } catch (e) {
            pfmSetFieldError(assetSel, `Couldn't load the assets: ${errText(e)}.`);
        }
        showCurrency();
        await _fillBrokerSelect($('transactionPortfolio'), $('transactionPortfolioHint'));
        const b = pfmDateBounds();
        $('transactionDate').min = b.min;
        $('transactionDate').max = b.max;
        if (!$('transactionDate').value) { $('transactionDate').value = pfmLocalDate(); updateDateHint($('transactionDate')); }
    }
    modalEl.addEventListener('show.bs.modal', populate);
    assetSel.addEventListener('change', showCurrency);
    form.addEventListener('reset', () => setTimeout(() => {
        hint.style.display = 'none';
        priceInput.required = true;
        showCurrency();
    }, 0));

    // Split = ratio in Quantity, price irrelevant.
    typeSel.addEventListener('change', () => {
        if (typeSel.value === 'split') {
            hint.textContent = 'For a split, put the ratio in Quantity (2-for-1 → 2; 1-for-10 reverse → 0.1). Price is ignored.';
            hint.style.display = '';
            priceInput.value = '0'; priceInput.required = false;
            pfmSetFieldError(priceInput, '');
        } else {
            hint.style.display = 'none';
            priceInput.required = true;
        }
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const type = typeSel.value;
        const raw = {
            asset: assetSel.value, portfolio: $('transactionPortfolio').value, type,
            date: $('transactionDate').value,
            quantity: pfmNumText($('transactionQuantity')), price: pfmNumText(priceInput),
            fees: pfmNumText($('transactionFees')),
        };
        const issues = transactionFormIssues(raw);
        if (!_pfmShowIssues(issues, {
            asset: 'transactionAsset', portfolio: 'transactionPortfolio', type: 'transactionType',
            date: 'transactionDate', quantity: 'transactionQuantity', price: 'transactionPrice', fees: 'transactionFees',
        }, form)) return;
        const qty = parseFloat($('transactionQuantity').value);
        const price = type === 'split' ? 0 : parseFloat(priceInput.value);
        const fees = parseFloat($('transactionFees').value) || 0;
        const payload = {
            asset_id: parseInt(assetSel.value),
            transaction_type: type,
            quantity: qty,
            price: price,
            total_amount: manualTransactionTotal(type, qty, price, fees),
            transaction_date: raw.date,
            portfolio_id: parseInt(raw.portfolio),
            fees: fees,
            currency: currencyOf[assetSel.value] || null,
            description: $('transactionNotes').value || null,
        };
        const btn = modalEl.querySelector('button[type="submit"]');
        if (btn) btn.disabled = true;
        try {
            if (!(await confirmManualDuplicate(payload, window.apiClient, confirmDialog))) return;
            const res = await window.apiClient.createTransaction(payload);
            const label = assetSel.selectedOptions[0] ? assetSel.selectedOptions[0].textContent.split(' — ')[0] : 'the asset';
            pfmMarkClean(form);
            form.reset();
            await pfmHideModal(modalEl);
            await _txSavedRow(`tr[data-tx-id="${res && res.id}"]`, `Added ${txTypeLabel(type).toLowerCase()} of ${label}.`);
        } catch (err) {
            pfmShowSaveError(form, err, TX_FIELD_INPUTS, 'the transaction');
        } finally {
            if (btn) btn.disabled = false;
        }
    });
}

// Manual "Add cash movement" modal on the Transactions page — deposit /
// withdrawal booking.
function setupAddCash() {
    const form = document.getElementById('addCashForm');
    const modalEl = document.getElementById('addCashModal');
    if (!form || !modalEl) return;
    const $ = id => document.getElementById(id);
    const portfolioSel = $('cashPortfolio');

    async function populate() {
        await _fillBrokerSelect(portfolioSel, null);
        const b = pfmDateBounds();
        $('cashDate').min = b.min;
        $('cashDate').max = b.max;
        if (!$('cashDate').value) { $('cashDate').value = pfmLocalDate(); updateDateHint($('cashDate')); }
        if (!$('cashCurrency').value) $('cashCurrency').value = (window.PREFS && window.PREFS.defaultCurrency) || 'EUR';
    }
    modalEl.addEventListener('show.bs.modal', populate);

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const currency = ($('cashCurrency').value || '').trim().toUpperCase();
        const ids = { portfolio: 'cashPortfolio', currency: 'cashCurrency' };
        const issues = {};
        if (!portfolioSel.value) issues.portfolio = 'Pick the broker.';
        if (!/^[A-Z]{3}$/.test(currency)) issues.currency = 'Enter a three-letter currency code, for example EUR.';
        if (!_pfmShowIssues(issues, ids, form)) return;
        const payload = {
            date: $('cashDate').value,
            action: $('cashAction').value,
            amount: parseFloat($('cashAmount').value),
            currency,
            portfolio_id: parseInt(portfolioSel.value),
        };
        const btn = modalEl.querySelector('button[type="submit"]');
        if (btn) btn.disabled = true;
        try {
            const res = await window.apiClient.createBooking(payload);
            pfmMarkClean(form);
            form.reset();
            await pfmHideModal(modalEl);
            await _txSavedRow(`tr[data-booking-id="${res && res.id}"]`, `Added ${payload.action === 'Deposit' ? 'deposit' : 'withdrawal'} of ${Fmt.money(payload.amount, currency)}.`);
        } catch (err) {
            pfmShowSaveError(form, err, { amount: 'cashAmount', date: 'cashDate', currency: 'cashCurrency', portfolio_id: 'cashPortfolio', action: 'cashAction' }, 'the cash movement');
        } finally {
            if (btn) btn.disabled = false;
        }
    });
}

// Research workbench page
function setupPortfolioHealth() {
    const panel = document.getElementById('portfolioHealthPanel');
    if (!panel || panel.dataset.wired) return;
    panel.dataset.wired = '1';
    const $ = id => document.getElementById(id);

    let currentPortfolioId = null;

    function showState(state) {
        $('phIdle').style.display = state === 'idle' ? '' : 'none';
        $('phLoading').style.display = state === 'loading' ? '' : 'none';
        $('phResult').style.display = state === 'result' ? '' : 'none';
        $('phError').style.display = state === 'error' ? '' : 'none';
    }
    showState('idle');

    (async () => {
        try {
            const portfolios = await window.apiClient.getPortfolios();
            const opts = (portfolios || []).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
            ['phPortfolioSelect', 'phRefreshPortfolioSelect'].forEach(id => {
                const sel = $(id);
                if (sel) sel.innerHTML = '<option value="">All portfolios</option>' + opts;
            });
        } catch (e) { /* ignore */ }
    })();

    function syncSelects(sourceId, targetId, val) {
        currentPortfolioId = val || null;
        const target = $(targetId);
        if (target) target.value = val;
    }
    $('phPortfolioSelect').addEventListener('change', e => syncSelects('phPortfolioSelect', 'phRefreshPortfolioSelect', e.target.value));
    $('phRefreshPortfolioSelect').addEventListener('change', e => syncSelects('phRefreshPortfolioSelect', 'phPortfolioSelect', e.target.value));

    const SCORE_LABELS = {
        diversification: 'Diversification',
        risk_adjusted_return: 'Risk / Return',
        income: 'Income',
        fees: 'Fees',
        tax_efficiency: 'Tax Efficiency',
    };

    function scoreClass(s) {
        if (s >= 8) return 'success';
        if (s >= 5) return 'warning';
        return 'danger';
    }

    function renderResult(data) {
        const scores = data.scores || {};
        const vals = Object.values(scores).map(s => s.score || 0);
        const avg = vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0;
        const overallEl = $('phOverallScore');
        overallEl.textContent = `Overall health: ${avg} / 10`;
        overallEl.className = `fw-bold fs-5 text-${scoreClass(avg)}`;

        if (data.generated_at) {
            const diffH = Math.round((Date.now() - new Date(data.generated_at)) / 3600000);
            $('phLastAnalysed').textContent = diffH < 1 ? 'Last analysed just now' : `Last analysed ${diffH}h ago`;
        }

        const warnEl = $('phWarnings');
        if (data.data_warnings && data.data_warnings.length) {
            warnEl.textContent = 'Incomplete data: ' + data.data_warnings.join(', ');
            warnEl.style.display = '';
        } else {
            warnEl.style.display = 'none';
        }

        $('phScores').innerHTML = Object.entries(scores).map(([key, s]) => {
            const cls = scoreClass(s.score || 0);
            return `<div class="col-sm-6 col-md-auto">
                <div class="card text-center h-100 border-${cls}">
                    <div class="card-body py-2 px-3">
                        <div class="text-muted small mb-1">${esc(SCORE_LABELS[key] || key)}</div>
                        <div class="fs-4 fw-bold text-${cls}">${s.score || 0} <span class="fs-6 fw-normal text-muted">/ 10</span></div>
                        <div class="small text-muted mt-1">${esc(s.reason || '')}</div>
                    </div>
                </div>
            </div>`;
        }).join('');

        $('phSummaryText').textContent = data.summary || '';

        $('phRecommendations').innerHTML = (data.recommendations || []).map(r =>
            `<li class="mb-1">${pfmTag(sentenceCase(r.category || ''))} <strong>${esc(r.action || '')}</strong> — <span class="text-muted small">${esc(r.rationale || '')}</span></li>`
        ).join('');

        // Wire context chat button
        const chatBtn = $('phChatBtn');
        if (chatBtn) {
            chatBtn.onclick = () => {
                const scores = data.scores || {};
                let msg = `I've just reviewed my portfolio health analysis.\n\n`;
                msg += `**Scores:**\n`;
                Object.entries(scores).forEach(([key, s]) => {
                    msg += `- ${SCORE_LABELS[key] || key}: ${s.score || 0}/10 — ${s.reason || ''}\n`;
                });
                if (data.recommendations && data.recommendations.length) {
                    msg += `\n**Recommendations:**\n`;
                    data.recommendations.forEach(r => {
                        msg += `- [${r.category || ''}] ${r.action || ''}: ${r.rationale || ''}\n`;
                    });
                }
                if (data.summary) {
                    msg += `\n**Summary:** ${data.summary}\n`;
                }
                msg += `\nLet's discuss these findings. Which area should I focus on improving first?`;
                openChatWithContext('Portfolio Health Analysis', msg);
            };
        }

        showState('result');
    }

    async function runAnalysis(refresh) {
        showState('loading');
        const messages = ['Gathering metrics…', 'Fetching fundamentals…', 'Analysing…'];
        let mi = 0;
        const statusEl = $('phStatusText');
        statusEl.textContent = messages[0];
        const ticker = setInterval(() => { mi = (mi + 1) % messages.length; statusEl.textContent = messages[mi]; }, 2500);
        try {
            const portfolioId = currentPortfolioId ? parseInt(currentPortfolioId) : null;
            const data = await window.apiClient.getPortfolioAnalysis(portfolioId, refresh);
            clearInterval(ticker);
            if (data.error) {
                $('phError').textContent = data.error;
                showState('error');
                return;
            }
            renderResult(data);
        } catch (e) {
            clearInterval(ticker);
            $('phError').textContent = e.message || 'Analysis failed. Try again.';
            showState('error');
        }
    }

    $('phRunBtn').addEventListener('click', () => runAnalysis(false));
    $('phRefreshBtn').addEventListener('click', () => runAnalysis(true));
}

function setupResearchPage() {
    const page = document.getElementById('researchPage');
    if (!page || page.dataset.wired) return;
    page.dataset.wired = '1';
    setupPortfolioHealth();
    const $ = id => document.getElementById(id);
    const money = (v, cur) => (v == null ? '—' : (cur ? Fmt.money(v, cur, 2) : Fmt.num(v, 2, 2)));
    let R = { symbol: null, currency: '', price: 0, fundamentals: {}, llm: null };
    // Autocomplete suggestions: {symbol, name, currency, source, acronym, aliases}
    // — populated on page open.
    let suggestions = [];

    // Tabs
    page.querySelectorAll('#researchTabs [data-rtab]').forEach(a => {
        a.addEventListener('click', (e) => {
            e.preventDefault();
            page.querySelectorAll('#researchTabs [data-rtab]').forEach(n => n.classList.remove('active'));
            a.classList.add('active');
            const t = a.dataset.rtab;
            $('researchWorkbench').style.display = t === 'workbench' ? '' : 'none';
            $('researchCompare').style.display = t === 'compare' ? '' : 'none';
            $('researchScorecard').style.display = t === 'scorecard' ? '' : 'none';
            if (t === 'compare') loadCompare();
            if (t === 'scorecard') loadResearchScorecard();
        });
    });

    // Bulk research refresh: generate buy/sell targets for every held +
    // watchlisted symbol missing research or 90+ days stale. Mirrors
    // triggerPriceUpdate() in pfm_core.js (trigger, then poll a status
    // endpoint every few seconds until the background thread finishes).
    const bulkBtn = $('researchBulkRefreshBtn');
    if (bulkBtn) {
        const bulkIcon = $('researchBulkRefreshIcon');
        const bulkLabel = $('researchBulkRefreshLabel');
        const bulkStatus = $('researchBulkRefreshStatus');
        const setBulkRunning = (doneCount, total) => {
            bulkBtn.disabled = true;
            if (bulkIcon) bulkIcon.className = 'spinner-border spinner-border-sm me-1';
            if (bulkLabel) bulkLabel.textContent = total ? `Refreshing ${doneCount}/${total}…` : 'Refreshing…';
        };
        const setBulkDone = (text) => {
            bulkBtn.disabled = false;
            if (bulkIcon) bulkIcon.className = 'bi bi-magic me-1';
            if (bulkLabel) bulkLabel.textContent = 'Refresh all targets';
            if (bulkStatus) bulkStatus.textContent = text || '';
        };
        const pollBulk = async () => {
            try {
                const r = await fetch(window.apiClient.baseURL + '/api/v1/research/bulk-refresh-status', {
                    headers: { 'X-API-Key': window.apiClient.apiKey },
                });
                if (!r.ok) { setBulkDone('Refresh failed.'); return; }
                const s = await r.json();
                if (s.running) {
                    setBulkRunning(s.done, s.total);
                    setTimeout(pollBulk, 3000);
                } else if (s.error) {
                    setBulkDone('Refresh failed: ' + s.error);
                } else {
                    const updated = s.results.filter(x => x.status === 'updated').length;
                    const noData = s.results.filter(x => x.status === 'no_data').length;
                    const errored = s.results.filter(x => x.status === 'error' || x.status === 'failed').length;
                    let text = s.total === 0
                        ? 'Nothing needed refreshing.'
                        : `Updated ${updated} of ${s.total}` +
                          (noData ? ` · ${noData} had no usable data` : '') +
                          (errored ? ` · ${errored} failed (reasons in Diagnostics → Logs)` : '');
                    if ($('researchCompare').style.display !== 'none') loadCompare();
                    else if (R.symbol) load(R.symbol);
                    else text += ' — load a symbol or open the Compare tab to see the results.';
                    setBulkDone(text);
                }
            } catch (e) {
                setBulkDone('Refresh failed: ' + e.message);
            }
        };
        bulkBtn.addEventListener('click', async () => {
            setBulkRunning(0, 0);
            if (bulkStatus) bulkStatus.textContent = '';
            try {
                const resp = await fetch(window.apiClient.baseURL + '/api/v1/research/bulk-refresh', {
                    method: 'POST',
                    headers: { 'X-API-Key': window.apiClient.apiKey },
                });
                if (!resp.ok) { setBulkDone('Failed to start.'); return; }
                const body = await resp.json();
                if (body.total) setBulkRunning(0, body.total);
            } catch (e) {
                setBulkDone('Failed to start: ' + e.message);
                return;
            }
            setTimeout(pollBulk, 1500);
        });
    }

    function recompute() {
        const method = $('rvMethod').value;
        page.querySelectorAll('[data-method]').forEach(el => {
            el.style.display = el.dataset.method === method ? '' : 'none';
        });
        let fair = null;
        if (method === 'pe') {
            const eps = parseFloat($('rvEps').value), pe = parseFloat($('rvTargetPe').value);
            if (eps && pe) fair = eps * pe;
        } else {
            const div = parseFloat($('rvDiv').value), ty = parseFloat($('rvTargetYield').value);
            if (div && ty) fair = div / (ty / 100);
        }
        const mos = parseFloat($('rvMos').value) || 0, prem = parseFloat($('rvPremium').value) || 0;
        const buy = fair != null ? fair * (1 - mos / 100) : null;
        const sell = fair != null ? fair * (1 + prem / 100) : null;
        $('rvFairValue').textContent = money(fair, R.currency);
        $('rvBuyBelow').textContent = money(buy, R.currency);
        $('rvSellAbove').textContent = money(sell, R.currency);
        if (fair && R.price) {
            const up = (fair - R.price) / R.price * 100;
            $('rvUpside').innerHTML = `Upside to fair value: <strong class="${up >= 0 ? 'text-success' : 'text-danger'}">${anFmtPct(up)}</strong> (price ${money(R.price, R.currency)})`;
        } else $('rvUpside').textContent = '';
        return { method, fair, buy, sell };
    }
    ['rvMethod', 'rvEps', 'rvTargetPe', 'rvDiv', 'rvTargetYield', 'rvMos', 'rvPremium'].forEach(id => {
        $(id).addEventListener('input', recompute);
        $(id).addEventListener('change', recompute);
    });

    // Human-readable labels for the camelCase keys yfinance returns.
    const FUND_LABELS = {
        currentPrice: 'Current price', marketCap: 'Market cap',
        trailingPE: 'Trailing P/E', forwardPE: 'Forward P/E',
        trailingEps: 'Trailing EPS', forwardEps: 'Forward EPS',
        dividendRate: 'Dividend rate', dividendYield: 'Dividend yield',
        fiftyTwoWeekLow: '52-week low', fiftyTwoWeekHigh: '52-week high',
        fiftyDayAverage: '50-day average', twoHundredDayAverage: '200-day average',
        beta: 'Beta', priceToBook: 'Price / book', bookValue: 'Book value',
        payoutRatio: 'Payout ratio', profitMargins: 'Profit margin',
        operatingMargins: 'Operating margin', grossMargins: 'Gross margin',
        returnOnEquity: 'Return on equity', returnOnAssets: 'Return on assets',
        revenueGrowth: 'Revenue growth', earningsGrowth: 'Earnings growth',
        debtToEquity: 'Debt / equity', freeCashflow: 'Free cash flow',
        operatingCashflow: 'Operating cash flow', totalRevenue: 'Total revenue',
        totalCash: 'Total cash', totalDebt: 'Total debt', ebitda: 'EBITDA',
        enterpriseValue: 'Enterprise value', sector: 'Sector', industry: 'Industry',
        country: 'Country', longName: 'Name', shortName: 'Name', currency: 'Currency',
        recommendationKey: 'Analyst consensus', recommendationMean: 'Analyst rating (1=buy,5=sell)',
        targetMeanPrice: 'Analyst mean target', targetHighPrice: 'Analyst high target',
        targetLowPrice: 'Analyst low target', numberOfAnalystOpinions: '# analysts',
        previousClose: 'Previous close',
    };
    // Yahoo's recommendationKey is a code — show it human-readable.
    const REC_LABELS = {
        strong_buy: 'Strong buy', buy: 'Buy', hold: 'Hold',
        underperform: 'Underperform', sell: 'Sell', none: 'No rating',
    };
    const FUND_PCT = new Set(['dividendYield', 'payoutRatio', 'profitMargins',
        'operatingMargins', 'grossMargins', 'returnOnEquity', 'returnOnAssets',
        'revenueGrowth', 'earningsGrowth']);
    const FUND_BIG = new Set(['marketCap', 'freeCashflow', 'operatingCashflow',
        'totalRevenue', 'totalCash', 'totalDebt', 'ebitda', 'enterpriseValue']);
    function humanizeFundKey(k) {
        if (FUND_LABELS[k]) return FUND_LABELS[k];
        // camelCase / PascalCase → spaced + capitalized; keep digit groups (52 → "52")
        return k.replace(/([a-z])([A-Z])/g, '$1 $2')
            .replace(/([A-Za-z])([0-9])/g, '$1 $2')
            .replace(/^./, c => c.toUpperCase());
    }
    function compactNum(v) {
        const a = Math.abs(v);
        if (a >= 1e12) return (v / 1e12).toFixed(2) + 'T';
        if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
        if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
        if (a >= 1e3) return (v / 1e3).toFixed(2) + 'k';
        return Fmt.num(v, 0, 2);
    }
    function fmtFundVal(k, v) {
        if (k === 'recommendationKey') return REC_LABELS[v] || String(v).replace(/_/g, ' ');
        if (typeof v !== 'number') return v;
        if (FUND_PCT.has(k)) return Fmt.pct(v * 100, 2);
        if (FUND_BIG.has(k)) return compactNum(v);
        return Fmt.num(v, 0, 2);
    }
    function renderFundamentals(f) {
        const keys = Object.keys(f || {}).filter(k => k !== 'symbol' && f[k] != null);
        $('rsFundamentals').innerHTML = keys.length
            ? keys.map(k => `<div class="d-flex justify-content-between"><span class="text-muted">${humanizeFundKey(k)}</span><span>${fmtFundVal(k, f[k])}</span></div>`).join('')
            : '<span class="text-muted">No fundamentals available.</span>';
    }

    async function loadHistory(sym) {
        try {
            const notes = await window.apiClient.researchHistory(sym);
            $('rvHistory').innerHTML = notes.length ? notes.map(n => `
                <button class="list-group-item list-group-item-action" data-note='${JSON.stringify({ thesis: n.thesis, conviction: n.conviction, method: n.method, assumptions: n.assumptions }).replace(/'/g, "&#39;")}'>
                    <div class="d-flex justify-content-between"><strong>${money(n.fair_value, '')}</strong><small class="text-muted">${Fmt.date(n.created_at)}</small></div>
                    <div class="small text-muted">buy ${money(n.buy_below, '')} · sell ${money(n.sell_above, '')} · conv ${n.conviction ?? '—'}</div>
                </button>`).join('') : '<div class="p-3 text-muted small">No saved research yet.</div>';
            $('rvHistory').querySelectorAll('[data-note]').forEach(b => b.addEventListener('click', () => {
                try {
                    const n = JSON.parse(b.dataset.note);
                    if (n.thesis) $('rvThesis').value = n.thesis;
                    if (n.conviction) $('rvConviction').value = n.conviction;
                    if (n.method) $('rvMethod').value = n.method;
                    const a = n.assumptions || {};
                    if (a.eps != null) $('rvEps').value = a.eps;
                    if (a.target_pe != null) $('rvTargetPe').value = a.target_pe;
                    if (a.annual_dividend != null) $('rvDiv').value = a.annual_dividend;
                    if (a.target_yield != null) $('rvTargetYield').value = a.target_yield;
                    if (a.margin_of_safety != null) $('rvMos').value = a.margin_of_safety;
                    if (a.premium != null) $('rvPremium').value = a.premium;
                    recompute();
                } catch (e) { /* ignore */ }
            }));
        } catch (e) { $('rvHistory').innerHTML = '<div class="p-3 text-danger small">' + esc(e.message) + '</div>'; }
    }

    const pnlCls = v => (v > 0 ? 'text-success' : v < 0 ? 'text-danger' : '');

    function renderSellCalc() {
        const d = R.pos || {};
        const qtyHeld = d.quantity || 0, avg = d.avg_cost || 0, price = d.current_price || 0, cur = d.currency;
        const out = $('rsSellResult');
        if (!qtyHeld) { out.innerHTML = '<span class="text-muted">No position to sell.</span>'; return; }
        let n = parseFloat($('rsSellQty').value);
        const pct = parseFloat($('rsSellPct').value);
        if ((isNaN(n) || n <= 0) && !isNaN(pct) && pct > 0) n = qtyHeld * pct / 100;
        if (isNaN(n) || n <= 0) { out.innerHTML = '<span class="text-muted">Enter a quantity or % to see proceeds and gain/loss.</span>'; return; }
        n = Math.min(n, qtyHeld);
        const proceeds = n * price;
        const costOfSold = n * avg;
        const gain = proceeds - costOfSold;
        const gainPct = costOfSold > 0 ? gain / costOfSold * 100 : 0;
        out.innerHTML = `
            <div class="d-flex justify-content-between"><span class="text-muted">Selling</span><strong>${Fmt.num(n, 0, 4)} sh (${(n / qtyHeld * 100).toFixed(1)}%)</strong></div>
            <div class="d-flex justify-content-between"><span class="text-muted">Proceeds</span><span>${money(proceeds, cur)}</span></div>
            <div class="d-flex justify-content-between"><span class="text-muted">Cost of sold shares</span><span>${money(costOfSold, cur)}</span></div>
            <div class="d-flex justify-content-between"><span class="text-muted">Realised gain/loss</span><strong class="${pnlCls(gain)}">${money(gain, cur)} (${anFmtPct(gainPct)})</strong></div>
            <div class="d-flex justify-content-between"><span class="text-muted">Remaining</span><span>${Fmt.num(qtyHeld - n, 0, 4)} sh</span></div>`;
    }

    function renderCostChart(evolution, price, cur) {
        const svg = $('rsCostChart');
        const pts = (evolution || []).filter(p => p.avg_cost > 0);
        if (pts.length < 1) { svg.innerHTML = '<text x="8" y="20" font-size="12" fill="currentColor" fill-opacity="0.6">No cost history.</text>'; return; }
        const W = svg.clientWidth || 460, H = 180, PAD = { t: 14, r: 14, b: 38, l: 60 };
        const iW = W - PAD.l - PAD.r, iH = H - PAD.t - PAD.b;
        // Scale across avg cost, the live price, AND every transaction price so
        // entry points are visible even when the running average looks flat.
        const txPrices = pts.map(p => p.tx_price).filter(v => v > 0);
        const all = pts.map(p => p.avg_cost).concat(price ? [price] : []).concat(txPrices);
        let lo = Math.min(...all), hi = Math.max(...all);
        const pad = (hi - lo) * 0.08 || hi * 0.05 || 1;
        lo -= pad; hi += pad;
        const rng = (hi - lo) || 1;
        const n = pts.length;
        const x = i => PAD.l + (n === 1 ? iW / 2 : i / (n - 1) * iW);
        const y = v => PAD.t + iH - (v - lo) / rng * iH;
        const cy = v => Math.max(PAD.t, Math.min(PAD.t + iH, y(v)));
        const sym = ({ EUR: '€', USD: '$', GBP: '£' })[cur] || '';
        const fmtY = v => sym + Fmt.num(v, 0, v >= 100 ? 0 : 2);
        const path = pts.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(p.avg_cost).toFixed(1)).join(' ');
        // Transaction markers (buys green, sells red) at their actual price
        const markers = pts.map((p, i) => {
            if (!p.tx_price) return '';
            const col = p.tx_type === 'sell' ? 'var(--viz-bad)' : p.tx_type === 'buy' ? 'var(--viz-good)' : 'var(--viz-neutral)';
            // Sells are squares so buy/sell doesn't rely on red vs green alone.
            return p.tx_type === 'sell'
                ? `<rect x="${(x(i) - 3).toFixed(1)}" y="${(cy(p.tx_price) - 3).toFixed(1)}" width="6" height="6" style="fill:${col}" opacity="0.9" pointer-events="none"/>`
                : `<circle cx="${x(i).toFixed(1)}" cy="${cy(p.tx_price).toFixed(1)}" r="3.2" style="fill:${col}" opacity="0.9" pointer-events="none"/>`;
        }).join('');
        const priceLine = price ? `<line x1="${PAD.l}" y1="${y(price).toFixed(1)}" x2="${(PAD.l + iW).toFixed(1)}" y2="${y(price).toFixed(1)}" stroke="currentColor" stroke-opacity="0.6" stroke-width="1.5" stroke-dasharray="4 3"/><text x="${(PAD.l + iW).toFixed(1)}" y="${(y(price) - 4).toFixed(1)}" text-anchor="end" font-size="11" fill="currentColor" fill-opacity="0.8">price ${fmtY(price)}</text>` : '';
        // Y-axis ticks (currency) + gridlines
        const yt = [lo + rng * 0.1, lo + rng * 0.5, hi - rng * 0.1];
        const yTicks = yt.map(v => `
            <line x1="${PAD.l}" y1="${y(v).toFixed(1)}" x2="${PAD.l + iW}" y2="${y(v).toFixed(1)}" stroke="currentColor" stroke-opacity="0.12"/>
            <text x="${PAD.l - 6}" y="${(y(v) + 3).toFixed(1)}" text-anchor="end" font-size="11" fill="currentColor" fill-opacity="0.65">${fmtY(v)}</text>`).join('');
        // X-axis date ticks (~4)
        const step = Math.max(1, Math.floor((n - 1) / 3));
        const xTicks = [];
        for (let i = 0; i < n; i += step) xTicks.push(i);
        if (xTicks[xTicks.length - 1] !== n - 1) xTicks.push(n - 1);
        const xLabels = xTicks.map(i => {
            const d = new Date(pts[i].date);
            const lbl = isNaN(d) ? pts[i].date : Fmt.month(d, { short: true });
            return `<text x="${x(i).toFixed(1)}" y="${(PAD.t + iH + 14).toFixed(1)}" text-anchor="middle" font-size="11" fill="currentColor" fill-opacity="0.65">${esc(lbl)}</text>`;
        }).join('');
        svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
        svg.innerHTML = `${yTicks}
            <line x1="${PAD.l}" y1="${PAD.t + iH}" x2="${PAD.l + iW}" y2="${PAD.t + iH}" stroke="currentColor" stroke-opacity="0.3"/>
            ${xLabels}
            ${priceLine}
            <path d="${path}" fill="none" style="stroke:var(--viz-1)" stroke-width="2"/>
            ${markers}
            <circle cx="${x(n - 1).toFixed(1)}" cy="${y(pts[n - 1].avg_cost).toFixed(1)}" r="3.5" style="fill:var(--viz-1)"/>
            <text x="${PAD.l}" y="${H - 4}" font-size="11" fill="currentColor" fill-opacity="0.65">avg cost (line) · ● buy · ■ sell · dashed = current price · hover for details</text>`;
        const money2 = v => Fmt.money(v, cur || 'EUR', 2);
        attachLineHover(svg, {
            W, top: PAD.t, bottom: PAD.t + iH, left: PAD.l, right: PAD.l + iW,
            xs: pts.map((_, i) => x(i)),
            series: [{ y: i => y(pts[i].avg_cost), color: 'var(--viz-1)' }],
            html: i => {
                const p = pts[i];
                const rows = [{ label: 'Avg cost', value: money2(p.avg_cost), color: 'var(--viz-1)' }];
                if (p.tx_price) {
                    rows.push({
                        label: p.tx_type ? p.tx_type.charAt(0).toUpperCase() + p.tx_type.slice(1) : 'Trade',
                        value: money2(p.tx_price),
                        color: p.tx_type === 'sell' ? 'var(--viz-bad)' : p.tx_type === 'buy' ? 'var(--viz-good)' : 'var(--viz-neutral)',
                    });
                }
                if (price) {
                    const d = (price - p.avg_cost) / p.avg_cost * 100;
                    rows.push({ label: 'Today vs this cost', value: (d >= 0 ? '+' : '−') + Math.abs(d).toFixed(1) + '%' });
                }
                return chartTipHtml(Fmt.date(p.date), rows);
            },
        });
    }

    function renderTransactions(txns, cur) {
        const tb = $('rsTxBody');
        if (!txns || !txns.length) { tb.innerHTML = '<tr><td colspan="5" class="text-center text-muted small">No transactions.</td></tr>'; return; }
        tb.innerHTML = txns.map(t => `
            <tr>
                <td class="pfm-date">${Fmt.date(t.date)}</td>
                <td>${txTypeTag(t.type)}</td>
                <td class="text-end">${Fmt.num(t.quantity, 0, 4)}</td>
                <td class="text-end">${money(t.price, t.currency || cur)}</td>
                <td class="text-end">${money(t.total, t.currency || cur)}</td>
            </tr>`).join('');
    }

    function renderPosition(d) {
        const card = $('rsPositionCard');
        if (!d.held) { card.style.display = 'none'; return; }
        card.style.display = '';
        const cur = d.currency;
        $('rsCostBasis').textContent = money(d.cost_basis, cur);
        $('rsMarketValue').textContent = money(d.market_value, cur);
        const u = d.unrealised_gain || 0;
        $('rsUnrealised').innerHTML = `<span class="${pnlCls(u)}">${money(u, cur)}${d.unrealised_pct != null ? ` (${anFmtPct(d.unrealised_pct)})` : ''}</span>`;
        const r = d.realised_gain || 0;
        $('rsRealised').innerHTML = `<span class="${pnlCls(r)}">${money(r, cur)}</span>`;
        $('rsSellQty').value = ''; $('rsSellPct').value = '';
        renderSellCalc();
        renderCostChart(d.cost_evolution, d.current_price, cur);
        renderTransactions(d.transactions, cur);
    }

    ['rsSellQty', 'rsSellPct'].forEach(id => {
        const el = $(id);
        if (el) el.addEventListener('input', () => {
            // typing in one clears the other so they don't fight
            if (id === 'rsSellQty') $('rsSellPct').value = '';
            else $('rsSellQty').value = '';
            renderSellCalc();
        });
    });

    const RV_METHOD_LABELS = { pe: 'P/E multiple', dividend_yield: 'Dividend yield', 'ai-bulk': 'AI · bulk refresh' };
    // Shows the price_targets row that actually drives Dashboard/Action Items
    // alerts — separate from the always-live what-if calculator below it,
    // which recomputes from today's fundamentals and can show a very
    // different number (see the calculator's own default target_pe).
    function renderActiveTarget(targets, note) {
        const box = $('rvActiveTarget');
        const hasTarget = targets && (targets.buy_below != null || targets.sell_above != null || targets.fair_value != null);
        if (!hasTarget) { box.style.display = 'none'; return; }
        box.style.display = '';
        $('rvActiveBuyBelow').textContent = money(targets.buy_below, R.currency);
        $('rvActiveFairValue').textContent = money(targets.fair_value, R.currency);
        $('rvActiveSellAbove').textContent = money(targets.sell_above, R.currency);
        const methodLbl = RV_METHOD_LABELS[note && note.method] || 'manual';
        const dateStr = Fmt.date(targets.updated_at || targets.created_at || (note && note.created_at));
        $('rvActiveTargetMeta').textContent = `— ${methodLbl}${dateStr ? ', saved ' + dateStr : ''}`;
    }

    async function load(sym) {
        sym = (sym || '').trim().toUpperCase();
        if (!sym) return;
        $('researchHint').textContent = 'Loading ' + sym + '…';
        try {
            const d = await window.apiClient.researchLookup(sym);
            R = { symbol: sym, currency: d.currency, price: d.current_price, fundamentals: d.fundamentals || {}, llm: null, pos: d, held: d.held, targets: d.targets || null, onWatchlist: d.on_watchlist, watchBuyBelow: d.watch_buy_below };
            $('researchBody').style.display = '';
            $('researchReportBtn').style.display = '';
            $('rsName').innerHTML = assetIdentityHtml(d.name, sym);
            $('rsHeld').textContent = d.held ? 'Held' : 'Not held';
            $('rsHeld').className = pfmTagClass('') + ' ms-1';
            // Watchlist badge (independent of holding)
            const watch = $('rsWatch');
            if (d.on_watchlist) {
                watch.style.display = '';
                watch.textContent = d.watch_buy_below != null ? `Watchlist · buy < ${money(d.watch_buy_below, d.currency)}` : 'Watchlist';
            } else { watch.style.display = 'none'; }
            $('rsPrice').textContent = money(d.current_price, d.currency);
            $('rsAvgCost').textContent = d.avg_cost ? money(d.avg_cost, d.currency) : '—';
            $('rsQty').textContent = d.quantity || '—';
            renderPosition(d);
            renderFundamentals(d.fundamentals);
            // Pre-fill calculator from fundamentals + any existing target.
            $('rvEps').value = d.fundamentals?.trailingEps ?? '';
            $('rvTargetPe').value = d.fundamentals?.trailingPE ? Math.round(d.fundamentals.trailingPE) : 20;
            $('rvDiv').value = d.fundamentals?.dividendRate ?? '';
            $('rvTargetYield').value = d.fundamentals?.dividendYield ? (d.fundamentals.dividendYield * 100).toFixed(1) : 4;
            const t = d.targets || {};
            if (d.latest_note && d.latest_note.thesis) $('rvThesis').value = d.latest_note.thesis;
            renderActiveTarget(t, d.latest_note);
            const calEl = $('rvCalibration');
            if (calEl) {
                const line = calibrationLineHtml(d.calibration, d.currency);
                calEl.innerHTML = line;
                calEl.style.display = line ? '' : 'none';
            }
            const capEl = $('rvCapLine');
            if (capEl) {
                capEl.style.display = 'none';
                window.apiClient.getCapStatus().then(st => {
                    const line = capHeadroomLineHtml(capForSymbol(st, sym));
                    capEl.innerHTML = line;
                    capEl.style.display = line ? '' : 'none';
                    if (line && window.initTooltips) initTooltips();
                }).catch(() => { /* caps are optional here */ });
            }
            recompute();
            $('rvLlmBody').innerHTML = '<span class="text-muted small">Click “Research with web” for an LLM read.</span>';
            $('rvSaveMsg').textContent = '';
            loadHistory(sym);
            $('researchHint').textContent = '';
            // Show "Chat about this" button and wire click handler
            const chatBtn = $('researchChatBtn');
            if (chatBtn) {
                chatBtn.style.display = '';
                chatBtn.onclick = () => {
                    const f = R.fundamentals || {};
                    const upside = (R.price && R.llm && R.llm.fair_value)
                        ? Fmt.pct((R.llm.fair_value - R.price) / R.price * 100, 1, { plus: true })
                        : null;
                    let msg = `I'm researching ${R.symbol}${d.name ? ' (' + d.name + ')' : ''}.\n`;
                    msg += `Current price: ${money(R.price, R.currency)}.\n`;
                    if (R.llm) {
                        if (R.llm.fair_value) msg += `Fair value estimate: ${money(R.llm.fair_value, R.currency)}${upside ? ' (upside: ' + upside + ')' : ''}.\n`;
                        if (R.llm.recommendation) msg += `LLM recommendation: ${R.llm.recommendation.toUpperCase()}.\n`;
                        if (R.llm.confidence != null) msg += `Confidence: ${typeof R.llm.confidence === 'number' && R.llm.confidence <= 1 ? Math.round(R.llm.confidence * 100) + '%' : R.llm.confidence}.\n`;
                        if (R.llm.risks && R.llm.risks.length) msg += `Key risks: ${R.llm.risks.slice(0, 3).join('; ')}.\n`;
                        if (R.llm.catalysts && R.llm.catalysts.length) msg += `Key catalysts: ${R.llm.catalysts.slice(0, 3).join('; ')}.\n`;
                        if (R.llm.summary) msg += `\nLLM analysis summary:\n${R.llm.summary}\n`;
                        if (R.llm.rationale) msg += `\nRationale:\n${R.llm.rationale}\n`;
                    }
                    if (d.latest_note && d.latest_note.thesis) {
                        msg += `\nMy research thesis:\n${d.latest_note.thesis}\n`;
                        if (d.latest_note.conviction) msg += `Conviction: ${d.latest_note.conviction}\n`;
                        if (d.latest_note.llm_summary) msg += `\nPrevious LLM analysis:\n${d.latest_note.llm_summary}\n`;
                    }
                    if (Object.keys(f).length) {
                        const keyFunds = ['trailingPE', 'forwardPE', 'trailingEps', 'dividendYield', 'beta', 'profitMargins', 'debtToEquity', 'returnOnEquity'];
                        const fundLines = keyFunds.filter(k => f[k] != null).map(k => `${humanizeFundKey(k)}: ${fmtFundVal(k, f[k])}`);
                        if (fundLines.length) msg += `\nKey fundamentals:\n${fundLines.join('\n')}\n`;
                    }
                    if (d.targets && (d.targets.buy_below || d.targets.sell_above || d.targets.fair_value)) {
                        msg += `\nPrice targets: buy below ${money(d.targets.buy_below, R.currency)}, fair value ${money(d.targets.fair_value, R.currency)}, sell above ${money(d.targets.sell_above, R.currency)}.\n`;
                    }
                    msg += `\nWhat are the key things I should consider before investing?`;
                    openChatWithContext(`Research: ${R.symbol}`, msg);
                };
            }
            if (window.initTooltips) initTooltips();
        } catch (e) {
            $('researchHint').innerHTML = '<span class="text-danger">' + (e.message || 'lookup failed') + '</span>';
        }
    }

    // ── Ticker autocomplete ────────────────────────────────────────────────
    const tickerInput = $('researchTicker');
    const suggestBox = $('researchSuggest');
    let activeIdx = -1;

    function hideSuggest() { suggestBox.style.display = 'none'; activeIdx = -1; }

    function matchSuggestions(q) {
        return AssetSearch.match(q, suggestions, 10);
    }

    function renderSuggest(q) {
        const matches = matchSuggestions(q);
        if (!matches.length) { hideSuggest(); return; }
        suggestBox.innerHTML = matches.map((s, i) => `
            <button type="button" class="list-group-item list-group-item-action py-1 px-2" data-sym="${esc(s.symbol)}" data-idx="${i}">
                <div class="d-flex justify-content-between align-items-center gap-2">
                    <span class="text-truncate" style="min-width:0;">${assetIdentityHtml(s.name, s.symbol, { trunc: true })}</span>
                    <span class="text-nowrap">${s.currency ? pfmTag(s.currency) : ''} ${pfmTag(s.source === 'watchlist' ? 'Watchlist' : 'Held')}</span>
                </div>
            </button>`).join('');
        suggestBox.querySelectorAll('[data-sym]').forEach(b => {
            b.addEventListener('mousedown', e => {
                // mousedown (not click) so it fires before the input blur hides the box
                e.preventDefault();
                tickerInput.value = b.dataset.sym;
                hideSuggest();
                load(b.dataset.sym);
            });
        });
        activeIdx = -1;
        suggestBox.style.display = '';
    }

    tickerInput.addEventListener('input', () => renderSuggest(tickerInput.value));
    tickerInput.addEventListener('focus', () => { if (tickerInput.value) renderSuggest(tickerInput.value); });
    tickerInput.addEventListener('blur', () => setTimeout(hideSuggest, 150));
    tickerInput.addEventListener('keydown', e => {
        const items = suggestBox.querySelectorAll('[data-sym]');
        if (suggestBox.style.display !== 'none' && items.length) {
            if (e.key === 'ArrowDown') { e.preventDefault(); activeIdx = Math.min(activeIdx + 1, items.length - 1); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); activeIdx = Math.max(activeIdx - 1, 0); }
            else if (e.key === 'Enter') {
                if (activeIdx >= 0) { e.preventDefault(); items[activeIdx].dispatchEvent(new Event('mousedown')); return; }
            }
            items.forEach((it, i) => it.classList.toggle('active', i === activeIdx));
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') return;
        }
        if (e.key === 'Enter') { hideSuggest(); load(tickerInput.value); }
        if (e.key === 'Escape') hideSuggest();
    });

    $('researchLoadBtn').addEventListener('click', () => { hideSuggest(); load(tickerInput.value); });

    // Download an archivable Markdown research report for the loaded ticker.
    $('researchReportBtn').addEventListener('click', async () => {
        if (!R.symbol) return;
        const btn = $('researchReportBtn'); const orig = btn.innerHTML;
        btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Preparing…';
        try {
            const url = window.apiClient.baseURL + `/api/v1/research/${encodeURIComponent(R.symbol)}/report?format=md&download=true`;
            await window.apiClient.downloadBlob(url, `research_${esc(R.symbol)}_${new Date().toISOString().slice(0, 10)}.md`);
        } catch (e) {
            notify('Could not generate report: ' + errText(e));
        } finally { btn.disabled = false; btn.innerHTML = orig; }
    });

    $('rvGenerateBtn').addEventListener('click', async () => {
        if (!R.symbol) return;
        const btn = $('rvGenerateBtn'); const orig = btn.innerHTML;
        btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Researching…';
        try {
            const r = await window.apiClient.generateResearchReport(R.symbol);
            R.llm = r;
            const sources = (r.sources || []).map(s => `<li><a href="${s.url}" target="_blank" rel="noopener">${s.title || s.url}</a> <span class="text-muted small">${s.publisher || ''}</span></li>`).join('');
            const recCls = researchVerdictChip(r.recommendation);
            $('rvLlmBody').innerHTML = `
                <div class="d-flex gap-2 align-items-center mb-2">
                    <span class="badge ${recCls}">${esc(researchVerdictLabel(r.recommendation))}</span>
                    <span class="text-muted small">confidence: ${r.confidence || '—'}</span>
                    ${r.fair_value != null ? `<span class="ms-auto">LLM fair value: <strong>${money(r.fair_value, R.currency)}</strong> <button class="btn btn-sm btn-outline-secondary ms-1" id="rvPullFair">Use ↓</button></span>` : ''}
                </div>
                <p class="mb-2">${r.summary || ''}</p>
                ${r.rationale ? `<p class="small text-muted">${r.rationale}</p>` : ''}
                ${(r.risks || []).length ? `<div class="small"><strong>Risks:</strong> ${(r.risks || []).join('; ')}</div>` : ''}
                ${(r.catalysts || []).length ? `<div class="small"><strong>Catalysts:</strong> ${(r.catalysts || []).join('; ')}</div>` : ''}
                ${sources ? `<div class="small mt-2"><strong>Sources (recent news):</strong><ul class="mb-0">${sources}</ul></div>` : ''}`;
            const pull = $('rvPullFair');
            if (pull) pull.addEventListener('click', () => {
                // Set EPS-implied target so the calculator reflects the LLM fair value when possible.
                if (r.fair_value && R.fundamentals?.trailingEps) {
                    $('rvMethod').value = 'pe';
                    $('rvEps').value = R.fundamentals.trailingEps;
                    $('rvTargetPe').value = (r.fair_value / R.fundamentals.trailingEps).toFixed(1);
                }
                recompute();
            });
        } catch (e) {
            $('rvLlmBody').innerHTML = '<span class="text-danger small">' + esc(e.message || 'failed') + '</span>';
        } finally { btn.disabled = false; btn.innerHTML = orig; }
    });

    $('rvSaveBtn').addEventListener('click', async () => {
        if (!R.symbol) { notify('Load a ticker first.'); return; }
        const c = recompute();
        const assumptions = {
            eps: parseFloat($('rvEps').value) || null,
            target_pe: parseFloat($('rvTargetPe').value) || null,
            annual_dividend: parseFloat($('rvDiv').value) || null,
            target_yield: parseFloat($('rvTargetYield').value) || null,
            margin_of_safety: parseFloat($('rvMos').value) || null,
            premium: parseFloat($('rvPremium').value) || null,
        };
        // Whether saving these values would change an existing alert target.
        // Held assets compare against price_targets (buy + sell); watchlisted
        // symbols against their buy_below. If a different target already exists,
        // ask before overwriting (the user may have set it deliberately).
        let updateTargets = true;
        const hasNew = c.buy != null || c.sell != null || c.fair != null;
        if (hasNew) {
            const t = R.targets || {};
            const near = (a, b) => a != null && b != null && Math.abs(a - b) <= Math.max(0.01, Math.abs(b) * 0.005);
            const existingBuy = R.held ? t.buy_below : (R.onWatchlist ? R.watchBuyBelow : null);
            const existingSell = R.held ? t.sell_above : null;
            const hasExisting = existingBuy != null || existingSell != null;
            const differs = (existingBuy != null && !near(c.buy, existingBuy)) ||
                            (existingSell != null && !near(c.sell, existingSell));
            if (hasExisting && differs) {
                const cur = R.currency || '';
                const fmt = v => v == null ? '—' : Fmt.num(v, 2, 2) + (cur ? ' ' + cur : '');
                // Closing the dialog keeps the existing target (the research
                // note is saved either way), same as the old Cancel.
                updateTargets = await confirmDialog({
                    title: `Replace ${R.symbol}'s alert target?`,
                    message: `Current target:  buy ${fmt(existingBuy)} · sell ${fmt(existingSell)}\n` +
                             `Your research:   buy ${fmt(c.buy)} · sell ${fmt(c.sell)}\n\n` +
                             `The research note is saved either way; this only decides which values the price alerts use.`,
                    confirmLabel: 'Use new values',
                    cancelLabel: 'Keep existing',
                });
            }
        }
        try {
            const res = await window.apiClient.researchSave(R.symbol, {
                thesis: $('rvThesis').value || null,
                conviction: parseInt($('rvConviction').value),
                method: c.method,
                assumptions,
                fair_value: c.fair, buy_below: c.buy, sell_above: c.sell,
                current_price: R.price,
                llm_summary: R.llm ? R.llm.summary : null,
                sources: R.llm ? R.llm.sources : null,
                update_targets: updateTargets,
            });
            let msg;
            if (res.targets_updated || res.watchlist_updated) {
                const where = [res.targets_updated ? 'price target' : null, res.watchlist_updated ? 'watchlist buy zone' : null].filter(Boolean).join(' + ');
                msg = `<span class="text-success">Saved. Updated ${where} — alerts active.</span>`;
            } else if (hasNew && !updateTargets) {
                msg = '<span class="text-success">Saved as research note. Existing alert target kept.</span>';
            } else if (!res.held && !res.watchlist_updated) {
                msg = '<span class="text-success">Saved as research only (not held / not watchlisted — add to watchlist to get alerts).</span>';
            } else {
                msg = '<span class="text-success">Saved.</span>';
            }
            $('rvSaveMsg').innerHTML = msg;
            // Reflect the new target locally so a second save doesn't re-prompt.
            if (res.targets_updated) {
                R.targets = { buy_below: c.buy, sell_above: c.sell, fair_value: c.fair };
                renderActiveTarget(R.targets, { method: c.method, created_at: new Date().toISOString() });
            }
            if (res.watchlist_updated) R.watchBuyBelow = c.buy;
            loadHistory(R.symbol);
        } catch (e) { $('rvSaveMsg').innerHTML = '<span class="text-danger">' + esc(e.message) + '</span>'; }
    });

    async function loadCompare() {
        const body = $('researchCompareBody');
        body.innerHTML = '<tr><td colspan="8" class="text-center py-3"><span class="spinner-border spinner-border-sm"></span></td></tr>';
        try {
            const rows = await window.apiClient.researchCompare();
            if (!rows.length) { body.innerHTML = '<tr><td colspan="8" class="text-center text-muted py-4">No saved research yet.</td></tr>'; return; }
            body.innerHTML = rows.map(r => {
                const up = r.upside_pct;
                const upCls = up == null ? 'text-muted' : up >= 0 ? 'text-success' : 'text-danger';
                return `<tr style="cursor:pointer" data-sym="${esc(r.symbol)}">
                    <td class="ps-3">${assetIdentityHtml(r.name, r.symbol, { stack: true })}</td>
                    <td class="text-end">${money(r.current_price, '')}</td>
                    <td class="text-end">${money(r.fair_value, '')}</td>
                    <td class="text-end ${upCls}">${up == null ? '—' : anFmtPct(up)}</td>
                    <td class="text-end">${money(r.buy_below, '')}</td>
                    <td class="text-end">${money(r.sell_above, '')}</td>
                    <td class="text-center">${r.conviction ?? '—'}</td>
                    <td class="pfm-date">${Fmt.date(r.updated_at)}</td></tr>`;
            }).join('');
            body.querySelectorAll('[data-sym]').forEach(tr => tr.addEventListener('click', () => {
                page.querySelector('#researchTabs [data-rtab="workbench"]').click();
                $('researchTicker').value = tr.dataset.sym; load(tr.dataset.sym);
            }));
        } catch (e) { body.innerHTML = '<tr><td colspan="8" class="text-danger text-center py-3">' + esc(e.message) + '</td></tr>'; }
    }

    // Expose loader (builds the autocomplete suggestion list on each page open).
    window.loadResearchPage = async function () {
        try {
            const [holdings, watch] = await Promise.all([
                window.apiClient.getHoldings().catch(() => ({ holdings: [] })),
                window.apiClient.getWatchlist().catch(() => []),
            ]);
            const bySym = new Map();
            (holdings.holdings || []).forEach(h => {
                if (h.symbol && !bySym.has(h.symbol)) {
                    bySym.set(h.symbol, AssetSearch.enrich(h.symbol, h.name, { currency: h.currency || '', source: 'held' }));
                }
            });
            (Array.isArray(watch) ? watch : (watch.watchlist || [])).forEach(w => {
                if (w.symbol && !bySym.has(w.symbol)) {
                    bySym.set(w.symbol, AssetSearch.enrich(w.symbol, w.name, { currency: w.currency || '', source: 'watchlist' }));
                }
            });
            suggestions = [...bySym.values()];
        } catch (e) { /* ignore */ }
    };
}

// Settings modal — browser-local preferences (theme, formats, defaults, privacy)
function setupSettings() {
    const modalEl = document.getElementById('settingsModal');
    if (!modalEl) return;
    const bs = new bootstrap.Modal(modalEl);
    const $ = id => document.getElementById(id);

    function load() {
        $('setTheme').value = PREFS.theme;
        $('setPrivacy').checked = !!PREFS.privacy;
        $('setNumberLocale').value = PREFS.numberLocale || '';
        $('setDateFormat').value = PREFS.dateFormat;
        $('setDecimals').value = PREFS.decimals;
        $('setBenchmark').value = PREFS.benchmark;
        $('setLandingPage').value = PREFS.landingPage;
        $('setDefaultCurrency').value = PREFS.defaultCurrency || 'EUR';
        $('setRowsPerPage').value = PREFS.rowsPerPage;
        $('setHoldingsSort').value = PREFS.holdingsSort || 'value';
        $('setHideBelowEur').value = PREFS.hideBelowEur || 0;
        // Populate the broker select from the user's portfolios (by name).
        // This preference preselects the portfolio in the Add Transaction and
        // Add Booking forms (via selectDefaultBroker()), both investment
        // write-paths — exclude bank accounts so a bank account can never
        // become the default target there.
        (async () => {
            try {
                const sel = $('setDefaultBroker');
                const pfs = (await window.apiClient.getPortfolios()).filter(p => p.account_type !== 'bank');
                sel.innerHTML = '<option value="">— none —</option>' +
                    (pfs || []).map(p => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('');
                sel.value = PREFS.defaultBroker || '';
            } catch (e) { /* ignore */ }
        })();
        // Load advisor cache TTL from server
        (async () => {
            try {
                const cfg = await window.apiClient.getAdvisorSettings();
                const ttlSel = $('setAdvisorTtl');
                if (ttlSel) ttlSel.value = String(cfg.cache_ttl_hours);
            } catch (e) { /* ignore */ }
        })();
        // Check current push subscription state
        (async () => {
            const el = $('setPushNotif');
            const lbl = $('setPushNotifLabel');
            if (!el || !('serviceWorker' in navigator) || !('PushManager' in window)) {
                if (el) { el.disabled = true; }
                if (lbl) lbl.textContent = 'Not supported';
                return;
            }
            try {
                const reg = await navigator.serviceWorker.ready;
                const sub = await reg.pushManager.getSubscription();
                el.checked = !!sub;
                if (lbl) lbl.textContent = sub ? 'Enabled' : 'Disabled';
            } catch (e) {
                if (lbl) lbl.textContent = 'Unavailable';
            }
        })();
        // Pre-fill the username for the password form from the last login
        const u = localStorage.getItem('pfm_username');
        if (u && $('setPwUser')) $('setPwUser').value = u;
    }
    function openModal(e) { if (e) e.preventDefault(); load(); bs.show(); if (window.initTooltips) initTooltips(); }

    ['settingsBtn', 'settingsBtnOffcanvas'].forEach(id => {
        const el = $(id);
        if (el) el.addEventListener('click', openModal);
    });

    $('settingsSaveBtn').addEventListener('click', () => {
        PREFS.theme = $('setTheme').value;
        PREFS.privacy = $('setPrivacy').checked;
        PREFS.numberLocale = $('setNumberLocale').value;
        PREFS.dateFormat = $('setDateFormat').value;
        PREFS.decimals = Math.max(0, Math.min(6, parseInt($('setDecimals').value) || 0));
        PREFS.benchmark = $('setBenchmark').value;
        PREFS.landingPage = $('setLandingPage').value;
        PREFS.defaultCurrency = $('setDefaultCurrency').value || 'EUR';
        PREFS.rowsPerPage = Math.max(10, Math.min(500, parseInt($('setRowsPerPage').value) || 50));
        PREFS.defaultBroker = $('setDefaultBroker').value || '';
        PREFS.holdingsSort = $('setHoldingsSort').value || 'value';
        PREFS.hideBelowEur = Math.max(0, parseFloat($('setHideBelowEur').value) || 0);
        // Persist advisor cache TTL to server
        const ttlSel = $('setAdvisorTtl');
        if (ttlSel) window.apiClient.putAdvisorSettings(parseInt(ttlSel.value) || 24).catch(() => {});
        savePrefs();
        applyTheme();
        applyPrivacy();
        applyDefaultCurrency();
        applyDateInputLocale();
        // Reflect the default benchmark in the analytics selector if present.
        const bm = document.getElementById('anBenchmark');
        if (bm) bm.value = PREFS.benchmark;
        bs.hide();
        // Re-render the current page so number/date formatting updates everywhere.
        const active = document.querySelector('.page-content[style*="block"]');
        const page = active ? active.id.replace('Page', '') : null;
        if (page && window.navigationManager) window.navigationManager.showPage(page);
    });

    $('settingsResetBtn').addEventListener('click', () => {
        Object.assign(PREFS, PREFS_DEFAULTS);
        savePrefs();
        load();
        applyTheme();
        applyPrivacy();
        applyDateInputLocale();
    });

    // Change password
    const pwBtn = $('setChangePwBtn');
    if (pwBtn) pwBtn.addEventListener('click', async () => {
        const status = $('setChangePwStatus');
        const user = ($('setPwUser').value || '').trim();
        const cur = $('setPwCurrent').value;
        const nw = $('setPwNew').value;
        status.className = 'small text-muted';
        if (!user || !cur || !nw) { status.className = 'small text-danger'; status.textContent = 'Fill in all three fields.'; return; }
        if (nw.length < 8) { status.className = 'small text-danger'; status.textContent = 'New password must be at least 8 characters.'; return; }
        pwBtn.disabled = true;
        status.textContent = 'Changing…';
        try {
            await window.apiClient.changePassword(user, cur, nw);
            status.className = 'small text-success';
            status.textContent = 'Password changed.';
            $('setPwCurrent').value = ''; $('setPwNew').value = '';
        } catch (e) {
            status.className = 'small text-danger';
            status.textContent = e.message || 'Failed.';
        } finally { pwBtn.disabled = false; }
    });

    // Push notification toggle — subscribe or unsubscribe on change.
    (async () => {
        const el = $('setPushNotif');
        const lbl = $('setPushNotifLabel');
        if (!el) return;
        el.addEventListener('change', async () => {
            if (el.checked) {
                try {
                    const perm = await Notification.requestPermission();
                    if (perm !== 'granted') {
                        el.checked = false;
                        if (lbl) lbl.textContent = 'Permission denied';
                        return;
                    }
                    const { public_key: rawKey } = await window.apiClient.getVapidKey();
                    if (!rawKey) { el.checked = false; return; }
                    // Convert VAPID public key (base64url unpadded) to Uint8Array
                    const padding = '='.repeat((4 - rawKey.length % 4) % 4);
                    const b64 = (rawKey + padding).replace(/-/g, '+').replace(/_/g, '/');
                    const key = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
                    const reg = await navigator.serviceWorker.ready;
                    const sub = await reg.pushManager.subscribe({
                        userVisibleOnly: true,
                        applicationServerKey: key,
                    });
                    const j = sub.toJSON();
                    await window.apiClient.subscribePush({
                        endpoint: j.endpoint,
                        p256dh: j.keys.p256dh,
                        auth: j.keys.auth,
                    });
                    if (lbl) lbl.textContent = 'Enabled';
                } catch (e) {
                    console.error('Push subscribe failed:', e);
                    el.checked = false;
                    if (lbl) lbl.textContent = 'Failed';
                }
            } else {
                try {
                    const reg = await navigator.serviceWorker.ready;
                    const sub = await reg.pushManager.getSubscription();
                    if (sub) {
                        const j = sub.toJSON();
                        await window.apiClient.unsubscribePush({
                            endpoint: j.endpoint,
                            p256dh: j.keys.p256dh,
                            auth: j.keys.auth,
                        });
                        await sub.unsubscribe();
                    }
                    if (lbl) lbl.textContent = 'Disabled';
                } catch (e) {
                    console.error('Push unsubscribe failed:', e);
                }
            }
        });
    })();

    // Apply the saved default benchmark to the analytics selector on first load.
    const bm = document.getElementById('anBenchmark');
    if (bm && PREFS.benchmark) bm.value = PREFS.benchmark;
}

document.addEventListener('DOMContentLoaded', function() {
    window.apiClient         = createAPIClient();
    window.authManager       = createAuthManager();
    window.navigationManager = createNavigationManager();
    window.pageManager       = createPageManager();
    window.modalManager      = createModalManager();

    applyTheme();
    applyPrivacy();
    applyChartJsDefaults();
    applyDefaultCurrency();
    setupSidebarSections();
    setupSettings();
    setupAddTransaction();
    setupAddCash();
    // Setups that call the API at once wait for the startup key check
    // (pfmWhenReady): nothing but that check runs while the server is down.
    pfmWhenReady(setupResearchPage);

    window.authManager.setupLoginForm();
    window.authManager.setupLogout();
    window.navigationManager.setupNavigation();
    window.modalManager.setupAddAssetModal();
    setupEditTransactionModal();
    setupPortfoliosPage();
    setupFileImportModal();
    setupLlmImportModal();
    pfmWhenReady(setupImportExportPage);
    pfmWhenReady(setupChatPage);
    setupExportButtons();
    setupForecastPage();
    setupRebalanceForm();
    setupRebalancePlanForm();
    setupResearchModal();
    pfmWhenReady(setupWatchlistPage);
    setupGoalsPage();
    setupDecisionsPage();
    setupReportsPage();
    setupEditGoalModal();

    const refreshTxPage = document.getElementById('refreshTransactionsPage');
    if (refreshTxPage) {
        refreshTxPage.addEventListener('click', () => window.pageManager.loadTransactionsPage());
    }

    const refreshDashTx = document.getElementById('refreshTransactions');
    if (refreshDashTx) {
        refreshDashTx.addEventListener('click', () => window.pageManager.loadDashboardPage());
    }

    // Analytics page wiring
    const refreshAnalytics = document.getElementById('refreshAnalytics');
    if (refreshAnalytics) {
        refreshAnalytics.addEventListener('click', () => window.pageManager.loadAnalyticsPage());
    }
    const anBenchmark = document.getElementById('anBenchmark');
    if (anBenchmark) {
        anBenchmark.addEventListener('change', () => loadAnalyticsPerformance());
    }
    document.querySelectorAll('input[name="anPeriod"]').forEach(radio => {
        radio.addEventListener('change', () => loadAnalyticsPerformance());
    });
    const anTaxYear = document.getElementById('anTaxYear');
    if (anTaxYear) {
        anTaxYear.addEventListener('change', () => { loadAnalyticsTax(); loadAnalyticsTaxReport(); loadTaxOptimizer(); loadForeignAssets(); });
    }
    const anTaxReportCsvBtn = document.getElementById('anTaxReportCsvBtn');
    if (anTaxReportCsvBtn) {
        anTaxReportCsvBtn.addEventListener('click', downloadTaxReportCsv);
    }
    const anTaxReportPdfBtn = document.getElementById('anTaxReportPdfBtn');
    if (anTaxReportPdfBtn) {
        anTaxReportPdfBtn.addEventListener('click', async () => {
            const year = (document.getElementById('anTaxYear') || {}).value || new Date().getFullYear();
            anTaxReportPdfBtn.disabled = true;
            try {
                const url = window.apiClient.baseURL + `/api/v1/analytics/tax-report/pdf?year=${encodeURIComponent(year)}`;
                await window.apiClient.downloadBlob(url, `irpf_tax_report_${year}.pdf`);
            } catch (err) {
                notify('Failed to download tax report PDF: ' + errText(err));
            } finally {
                anTaxReportPdfBtn.disabled = false;
            }
        });
    }
    const openPortfolioReportModal = document.getElementById('openPortfolioReportModal');
    if (openPortfolioReportModal) {
        openPortfolioReportModal.addEventListener('click', () => {
            const modalEl = document.getElementById('portfolioReportModal');
            if (modalEl) new bootstrap.Modal(modalEl).show();
        });
    }
    const prDownloadBtn = document.getElementById('prDownloadBtn');
    if (prDownloadBtn) {
        prDownloadBtn.addEventListener('click', async () => {
            const sections = ['networth', 'performance', 'diversification', 'health']
                .filter(s => (document.getElementById(`prSec${s.charAt(0).toUpperCase()}${s.slice(1)}`) || {}).checked);
            if (!sections.length) { notify('Select at least one section.'); return; }
            prDownloadBtn.disabled = true;
            const origHtml = prDownloadBtn.innerHTML;
            prDownloadBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Generating…';
            try {
                const url = window.apiClient.baseURL + `/api/v1/reports/portfolio?sections=${encodeURIComponent(sections.join(','))}`;
                await window.apiClient.downloadBlob(url, 'portfolio_report.pdf');
                const modalEl = document.getElementById('portfolioReportModal');
                const inst = modalEl && bootstrap.Modal.getInstance(modalEl);
                if (inst) inst.hide();
            } catch (err) {
                notify('Failed to generate report: ' + errText(err));
            } finally {
                prDownloadBtn.disabled = false;
                prDownloadBtn.innerHTML = origHtml;
            }
        });
    }
    // Re-render the net worth chart on resize when the analytics page is
    // visible — debounced so a drag-resize doesn't fire a burst of reloads.
    let _nwResizeTimer = null;
    window.addEventListener('resize', () => {
        if (!(window.navigationManager && window.navigationManager.currentPage === 'analytics')) return;
        clearTimeout(_nwResizeTimer);
        _nwResizeTimer = setTimeout(() => loadAnalyticsNetworth(), 300);
    });

    // Global 401/403 handling: when the API key expires or is rotated, every /api
    // call returns 401. Clear it and show the login modal once — instead of a
    // confusing per-card error like "Failed to load bookings".
    if (!window.__fetchPatchedFor401) {
        window.__fetchPatchedFor401 = true;
        const _origFetch = window.fetch.bind(window);
        let _authPrompted = false;
        window.fetch = async function(input, init) {
            const resp = await _origFetch(input, init);
            try {
                const url = typeof input === 'string' ? input : (input && input.url) || '';
                // Only a refused key (401/403) signs out; the startup check
                // (window.__pfmBooting) decides that itself.
                if ((resp.status === 401 || resp.status === 403) && url.includes('/api/') && !url.includes('/auth/') && !window.__pfmBooting) {
                    if (!_authPrompted) {
                        _authPrompted = true;
                        localStorage.removeItem('apiKey');
                        if (window.apiClient && window.apiClient.clearApiKey) window.apiClient.clearApiKey();
                        if (window.authManager && window.authManager.showLoginModal) window.authManager.showLoginModal();
                        setTimeout(() => { _authPrompted = false; }, 3000);
                    }
                }
            } catch (e) { /* ignore */ }
            return resp;
        };
    }

    const existingKey = localStorage.getItem('apiKey');
    const sso = sharedLoginOutcome(window.location.search);
    if (sso) {
        finishSharedLogin(sso, existingKey);
    } else if (existingKey) {
        pfmStartWithKey(existingKey);
    } else {
        window.authManager.showLoginModal();
    }
    showSharedLoginButton();
});

// The "Sign in with passkey" button, only when the server has a shared login.
async function showSharedLoginButton() {
    const block = document.getElementById('ssoBlock');
    if (block && await window.apiClient.sharedLoginEnabled()) block.hidden = false;
}

// Back from the login server. The address is cleaned first, so a reload does
// not try the used-up ticket again. A key that was already stored still counts
// when the sign-in did not work.
async function finishSharedLogin(outcome, existingKey) {
    window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    let problem = 'The sign-in did not work. Try again or use the password.';
    if (outcome === 'done') {
        try {
            pfmStartWithKey(await window.apiClient.sharedLoginKey());
            return;
        } catch (err) {
            problem = err.message;
        }
    }
    if (existingKey) {
        pfmStartWithKey(existingKey);
        return;
    }
    const el = document.getElementById('ssoError');
    if (el) el.textContent = problem;
    window.authManager.showLoginModal();
}

// ---------------------------------------------------------------------------
// Startup with a stored key. While the key is checked the app shell shows
// with a quiet "Connecting…" line (no blank page). A server that cannot be
// reached (no connection, a timeout, a 5xx) keeps the key and shows "Can't
// reach the server" with the last error, a Retry button and automatic
// retries (startupRetryDelay: 2 s, 5 s, 10 s, 20 s, then every 30 s). Only
// a refused key (401/403, startupAuthAction) forgets it and shows the login.
// ---------------------------------------------------------------------------
const _pfmBoot = { attempt: 0, fails: 0, timer: null, tick: null, due: 0, key: null, running: false };

function _pfmBootEl() {
    let el = document.getElementById('pfmStartup');
    if (el) return el;
    const content = document.getElementById('mainContent');
    if (!content) return null;
    el = document.createElement('div');
    el.id = 'pfmStartup';
    el.className = 'pfm-startup';
    content.prepend(el);
    return el;
}

// Shell visible but inert (no navigation into pages that would fail).
function _pfmBootShell(on) {
    const shell = document.getElementById('appShell');
    if (!shell) return;
    if (on) shell.style.display = '';
    shell.classList.toggle('pfm-booting', !!on);
    ['mainNav'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.toggleAttribute('inert', !!on);
    });
    document.querySelectorAll('.mobile-topbar').forEach(el => el.toggleAttribute('inert', !!on));
}

function _pfmBootClear() {
    clearTimeout(_pfmBoot.timer);
    clearInterval(_pfmBoot.tick);
    _pfmBoot.timer = null;
    _pfmBoot.tick = null;
    _pfmBoot.fails = 0;
    const el = document.getElementById('pfmStartup');
    if (el) el.remove();
    _pfmBootShell(false);
    window.__pfmBooting = false;
}

function _pfmBootShowChecking() {
    const el = _pfmBootEl();
    if (!el) return;
    el.innerHTML = '<p class="pfm-loading text-muted small mb-0" role="status"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Connecting to the server…</p>';
}

// Pure: what the polite status line says after a retry that failed again
// (`tries` retries so far, `waitMs` until the next one). Empty before the
// first retry: the heading itself is announced then.
function startupRetryAnnouncement(tries, waitMs) {
    if (!tries) return '';
    const s = Math.max(1, Math.round((Number(waitMs) || 0) / 1000));
    return `Tried again${tries > 1 ? ` (${tries} times)` : ''}: still no answer. Next try in ${s} s.`;
}
window.startupRetryAnnouncement = startupRetryAnnouncement;

// The "Can't reach the server" state. Built and focused once (the heading is
// read out); a later failure only updates the error text and the polite
// status line in place, so the focus (heading or Retry now) stays where it
// is instead of dropping to <body> with a re-render.
function _pfmBootShowUnreachable(result, tries, waitMs) {
    const el = _pfmBootEl();
    if (!el) return;
    const existing = el.querySelector('.pfm-startup-error');
    if (existing) {
        const err = el.querySelector('#pfmStartupError');
        if (err) err.textContent = startupErrorText(result);
        const live = el.querySelector('#pfmStartupLive');
        if (live) live.textContent = startupRetryAnnouncement(tries, waitMs);
        return;
    }
    el.innerHTML = `
        <section class="pfm-startup-error" aria-labelledby="pfmStartupTitle">
            <i class="bi bi-cloud-slash pfm-startup-icon" aria-hidden="true"></i>
            <h1 class="h4 mb-2" id="pfmStartupTitle" tabindex="-1">Can't reach the server</h1>
            <p class="mb-2">Portfolio Manager could not load your data. You are still signed in, and it keeps trying on its own.</p>
            <p class="small text-muted mb-3"><span class="fw-semibold">Last error:</span> <span id="pfmStartupError"></span><br><span id="pfmStartupNext" aria-live="off"></span></p>
            <button type="button" class="btn btn-primary btn-sm" id="pfmStartupRetry"><i class="bi bi-arrow-clockwise me-1" aria-hidden="true"></i>Retry now</button>
            <p class="visually-hidden" id="pfmStartupLive" role="status" aria-live="polite"></p>
        </section>`;
    el.querySelector('#pfmStartupError').textContent = startupErrorText(result);
    el.querySelector('#pfmStartupRetry').addEventListener('click', () => pfmStartWithKey(_pfmBoot.key, { manual: true }));
    // Announce the state once (a heading in focus is read out); the
    // countdown stays silent, a failed retry speaks through #pfmStartupLive.
    const h = el.querySelector('#pfmStartupTitle');
    if (h) h.focus();
}

function _pfmBootCountdown() {
    const next = document.getElementById('pfmStartupNext');
    if (!next) return;
    const s = Math.max(0, Math.ceil((_pfmBoot.due - Date.now()) / 1000));
    next.textContent = s > 0 ? `Trying again in ${s} s.` : 'Trying again…';
}

async function pfmStartWithKey(key, opts) {
    if (!key || _pfmBoot.running) return;
    _pfmBoot.key = key;
    _pfmBoot.running = true;
    clearTimeout(_pfmBoot.timer);
    clearInterval(_pfmBoot.tick);
    if (opts && opts.manual) _pfmBoot.attempt = 0;
    window.__pfmBooting = true;
    _pfmBootShell(true);
    if (!document.querySelector('#pfmStartup .pfm-startup-error')) _pfmBootShowChecking();
    else {
        const next = document.getElementById('pfmStartupNext');
        if (next) next.textContent = 'Trying again…';
    }
    const result = await window.apiClient.checkApiKey(key);
    _pfmBoot.running = false;
    const action = startupAuthAction(result);
    if (action === 'enter') {
        _pfmBootClear();
        _pfmBoot.attempt = 0;
        window.apiClient.setApiKey(key);
        window.authManager.showDashboard();
        return;
    }
    if (action === 'login') {
        _pfmBootClear();
        window.apiClient.clearApiKey();
        const shell = document.getElementById('appShell');
        if (shell) shell.style.display = 'none';
        window.authManager.showLoginModal();
        return;
    }
    // Failed checks since the state showed (a manual retry counts too; the
    // backoff restarts on one, the count does not).
    _pfmBoot.fails += 1;
    const tries = _pfmBoot.fails - 1;
    const wait = startupRetryDelay(_pfmBoot.attempt++);
    _pfmBootShowUnreachable(result, tries, wait);
    _pfmBoot.due = Date.now() + wait;
    _pfmBootCountdown();
    _pfmBoot.tick = setInterval(_pfmBootCountdown, 1000);
    _pfmBoot.timer = setTimeout(() => pfmStartWithKey(key), wait);
}
window.pfmStartWithKey = pfmStartWithKey;

// Back online: try at once instead of waiting out the backoff.
if (typeof window.addEventListener === 'function') {
    window.addEventListener('online', () => {
        if (window.__pfmBooting && _pfmBoot.key && !_pfmBoot.running) pfmStartWithKey(_pfmBoot.key, { manual: true });
    });
}

// ---------------------------------------------------------------------------
