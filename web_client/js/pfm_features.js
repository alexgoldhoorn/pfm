// pfm_features.js — part of the portfolio_debug.js split.
// Features: watchlist, goals, chat, portfolios, import/export, forecast, rebalance, research, settings — plus the DOMContentLoaded bootstrap (must stay last in load order).
// Classic script (no build step): these files share one global scope
// and MUST load in this order: pfm_core, pfm_pages, pfm_analytics,
// pfm_features. See index.html.


function setupWatchlistPage() {
    const form = document.getElementById('addWatchlistForm');
    const refreshBtn = document.getElementById('refreshWatchlist');
    const status = document.getElementById('watchlistFormStatus');
    if (refreshBtn) refreshBtn.addEventListener('click', loadWatchlist);
    if (!form) return;

    // Autocomplete for the symbol input — suggestions come from holdings + all assets.
    // Fetched asynchronously so the form is immediately usable, suggestions appear once ready.
    let watchlistSymbolSuggestions = [];
    const symInput   = document.getElementById('addWatchlistSymbol');
    const symSuggest = document.getElementById('watchlistSymbolSuggest');
    if (symInput && symSuggest) {
        AssetSearch.buildAutocomplete(symInput, symSuggest, {
            getSuggestions: () => watchlistSymbolSuggestions,
            clearOnEscape: false,
        });
        (async () => {
            try {
                const [holdingsData, assets] = await Promise.all([
                    window.apiClient.getHoldings().catch(() => ({ holdings: [] })),
                    window.apiClient.getAssets().catch(() => []),
                ]);
                const map = new Map();
                (holdingsData.holdings || []).forEach(h => {
                    if (h.symbol) map.set(h.symbol, AssetSearch.enrich(h.symbol, h.name));
                });
                (assets || []).forEach(a => {
                    if (a.symbol && !map.has(a.symbol)) map.set(a.symbol, AssetSearch.enrich(a.symbol, a.name));
                });
                watchlistSymbolSuggestions = [...map.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
            } catch (e) { /* non-fatal — autocomplete just won't suggest */ }
        })();
    }

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const symbol = document.getElementById('addWatchlistSymbol').value.trim();
        if (!symbol) return;
        const buyBelowRaw = document.getElementById('addWatchlistBuyBelow').value;
        const notes = document.getElementById('addWatchlistNotes').value.trim();
        const body = { symbol };
        if (buyBelowRaw !== '') body.buy_below = parseFloat(buyBelowRaw);
        if (notes) body.notes = notes;
        const btn = document.getElementById('addWatchlistBtn');
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Adding…';
        if (status) status.innerHTML = '';
        try {
            await window.apiClient.addWatchlist(body);
            form.reset();
            notify(`Added ${symbol.toUpperCase()} to the watchlist.`, 'success');
            loadWatchlist();
        } catch (err) {
            if (status) status.innerHTML = `<span class="text-danger">Couldn't add ${esc(symbol)}: ${esc(errText(err))}.</span>`;
        } finally {
            btn.disabled = false;
            btn.innerHTML = '<i class="bi bi-plus-lg me-1"></i>Add';
        }
    });
}

// ---------------------------------------------------------------------------
// Goals page
// ---------------------------------------------------------------------------

// Status → label and colours. Mirrors services/goals.py: achieved beats
// everything, overdue is an unmet goal whose date has passed.
const GOAL_STATUS = {
    achieved:  { label: 'Achieved',  badge: 'pfm-chip pfm-tag pfm-chip-good', bar: 'bg-success', icon: 'bi-trophy' },
    on_track:  { label: 'On track',  badge: 'pfm-chip pfm-tag pfm-chip-good', bar: 'bg-success', icon: 'bi-check-lg' },
    off_track: { label: 'Off track', badge: 'pfm-chip pfm-tag pfm-chip-bad',  bar: 'bg-warning', icon: 'bi-x-lg' },
    overdue:   { label: 'Overdue',   badge: 'pfm-chip pfm-tag pfm-chip-bad',  bar: 'bg-danger',  icon: 'bi-clock-history' },
};

// Pure: the status entry for a goal row (older rows only carry on_track).
function goalStatusMeta(g) {
    const key = (g && g.status) || (g && g.on_track ? 'on_track' : 'off_track');
    return { key, ...(GOAL_STATUS[key] || GOAL_STATUS.off_track) };
}
window.goalStatusMeta = goalStatusMeta;

// Pure: 14 → "1 y 2 mo", 7 → "7 mo", 0 → "due".
function formatMonthsLeft(months) {
    const m = parseInt(months, 10);
    if (!Number.isFinite(m)) return '—';
    if (m <= 0) return 'due';
    const y = Math.floor(m / 12);
    const r = m % 12;
    if (y === 0) return `${r} mo`;
    return r ? `${y} y ${r} mo` : `${y} y`;
}
window.formatMonthsLeft = formatMonthsLeft;

// Pure: the follow-up figures since the goal was set, or null for a goal
// without a baseline (created before the baseline existed).
function goalPaceModel(g) {
    if (!g || g.gained_since_start_eur == null) return null;
    const tooEarly = g.actual_monthly_eur == null;
    const required = g.required_monthly_eur;
    let level = 'muted';
    if (!tooEarly && g.pace === 'ahead') level = 'success';
    else if (!tooEarly && g.pace === 'behind') level = 'danger';
    return {
        since: g.start_date || null,
        gained: parseFloat(g.gained_since_start_eur),
        gapClosedPct: g.gap_closed_pct == null ? null : parseFloat(g.gap_closed_pct),
        tooEarly,
        actualMonthly: tooEarly ? null : parseFloat(g.actual_monthly_eur),
        requiredMonthly: required == null ? null : parseFloat(required),
        plannedMonthly: parseFloat(g.monthly_contribution_eur || 0),
        level,
    };
}
window.goalPaceModel = goalPaceModel;

// Pure: the summary counts recounted from the verdict each card shows. A
// retirement goal's card shows its retirement readiness ("At risk") instead
// of the target-pace status, so the header counts that verdict too: never
// "2 on track" above two cards that say "At risk". verdictOf(goal) returns a
// readiness key ('on_track' | 'short' | 'at_risk'), 'none' (shown without a
// verdict: not counted) or null (use the goal's own status).
function goalsVerdictSummary(summary, goals, verdictOf) {
    const out = Object.assign({}, summary || {});
    const list = Array.isArray(goals) ? goals : [];
    if (!list.length || typeof verdictOf !== 'function') return out;
    const counts = { achieved: 0, on_track: 0, off_track: 0, overdue: 0, short: 0, at_risk: 0 };
    list.forEach(g => {
        const v = verdictOf(g);
        const key = v || goalStatusMeta(g).key;
        if (key in counts) counts[key] += 1;
    });
    return Object.assign(out, counts, { total: out.total || list.length });
}
window.goalsVerdictSummary = goalsVerdictSummary;

// Pure: the chips of the summary strip on the Goals page. netCashflow is the
// Net Worth page's net monthly cash flow (null when unknown).
function goalsSummaryChips(summary, netCashflow) {
    if (!summary || !summary.total) return [];
    const chips = [{ text: `${summary.total} goal${summary.total === 1 ? '' : 's'}`, cls: pfmTagClass('') }];
    if (summary.achieved) chips.push({ text: `${summary.achieved} achieved`, cls: pfmTagClass('good') });
    if (summary.on_track) chips.push({ text: `${summary.on_track} on track`, cls: pfmTagClass('good') });
    if (summary.short) chips.push({ text: `${summary.short} short`, cls: pfmTagClass('warn') });
    if (summary.off_track) chips.push({ text: `${summary.off_track} off track`, cls: pfmTagClass('bad') });
    if (summary.at_risk) chips.push({ text: `${summary.at_risk} at risk`, cls: pfmTagClass('bad') });
    if (summary.overdue) chips.push({ text: `${summary.overdue} overdue`, cls: pfmTagClass('bad') });
    const planned = parseFloat(summary.planned_monthly_eur || 0);
    if (planned > 0) {
        const money = v => Fmt.money(v, 'EUR', 0);
        let text = `${money(planned)}/mo planned across open goals`;
        let cls = pfmTagClass('');
        if (netCashflow != null && Number.isFinite(parseFloat(netCashflow))) {
            const net = parseFloat(netCashflow);
            text += ` vs ${money(net)}/mo net cash flow`;
            // several goals can each assume the whole cash flow — flag it
            if (planned > net) cls = pfmTagClass('warn');
        }
        chips.push({ text, cls });
    }
    if (summary.next_target_date) {
        chips.push({ text: `Next due ${Fmt.date(summary.next_target_date)}`, cls: pfmTagClass('') });
    }
    return chips;
}
window.goalsSummaryChips = goalsSummaryChips;

// Pure: "40% of your net cash flow" for a goal's planned contribution, or
// null when the cash flow is unknown or not positive.
function goalPlannedShareText(g, netCashflow) {
    const net = parseFloat(netCashflow);
    const planned = parseFloat((g && g.monthly_contribution_eur) || 0);
    if (!Number.isFinite(net) || net <= 0 || planned <= 0) return null;
    const pct = Math.round(planned / net * 100);
    return pct > 100 ? `more than your net cash flow` : `${pct}% of your net cash flow`;
}
window.goalPlannedShareText = goalPlannedShareText;

// Pure: the opening message for "Ask AI" on a goal card. Plain text with
// the goal's own numbers, so the chat can reason without a tool call and
// still has get_goals for the rest.
function goalChatMessage(g) {
    const money = v => Fmt.money(v, 'EUR', 0);
    const st = goalStatusMeta(g);
    const lines = [`I'd like to review my savings goal "${g.name || 'Goal'}".`, ''];
    lines.push(`- Target: ${money(g.target_amount_eur)} by ${g.target_date ? String(g.target_date).slice(0, 10) : '—'} (${formatMonthsLeft(g.months_left)} left)`);
    lines.push(`- Current net worth: ${money(g.current_networth_eur)} (${parseFloat(g.progress_pct || 0).toFixed(1)}% of target)`);
    lines.push(`- Planned contribution: ${money(g.monthly_contribution_eur)}/month at ${parseFloat(g.expected_return_pct || 0)}% assumed return → projected ${money(g.projected_value_eur)} at the target date (${st.label.toLowerCase()})`);
    if (g.required_monthly_eur != null) lines.push(`- Needed from now: ${money(g.required_monthly_eur)}/month`);
    const pace = goalPaceModel(g);
    if (pace) {
        const sign = pace.gained >= 0 ? '+' : '−';
        let since = `- Since set${pace.since ? ' on ' + Fmt.date(pace.since) : ''}: ${sign}${money(Math.abs(pace.gained))}`;
        if (!pace.tooEarly) since += ` (${money(pace.actualMonthly)}/month actual)`;
        lines.push(since);
    }
    if (g.notes) lines.push(`- Notes: ${g.notes}`);
    lines.push('', 'Is this goal realistic given my income, monthly costs and mortgage? Call get_household_finances (my cash flow, measured spending, budget and loans) and get_goals (my other goals) before answering. Then say what you would change — contribution, date, target or return assumption — and which trade-offs I should weigh.');
    return lines.join('\n');
}
window.goalChatMessage = goalChatMessage;

window.askAiAboutGoal = function(id) {
    const g = (window._goalsCache || []).find(x => x.id === id);
    if (!g) { notify('Goal not found'); return; }
    openChatWithContext(`Goal: ${g.name || id}`, goalChatMessage(g));
};

function _goalPaceHtml(g, netCashflow) {
    const pace = goalPaceModel(g);
    const share = goalPlannedShareText(g, netCashflow);
    if (!pace) {
        return `<div class="small text-muted mt-2"><i class="bi bi-info-circle me-1"></i>No baseline for this goal — edit it and set "net worth when set" to track the pace.</div>`;
    }
    const since = pace.since ? Fmt.date(pace.since) : 'start';
    const sign = pace.gained >= 0 ? '+' : '−';
    const gainedHtml = `<span class="${pace.gained >= 0 ? 'text-success' : 'text-danger'}">${sign}${anFmtEur(Math.abs(pace.gained))}</span>`;
    const closed = pace.gapClosedPct == null ? '' : ` · ${pace.gapClosedPct.toFixed(0)}% of the gap closed`;
    if (pace.tooEarly) {
        return `<div class="small text-muted mt-2">Since ${esc(since)}: ${gainedHtml}${closed}. Pace shows after the first month.${share ? ` Planned ${anFmtEur(pace.plannedMonthly)}/mo is ${esc(share)}.` : ''}</div>`;
    }
    const paceCls = pace.level === 'success' ? 'text-success' : pace.level === 'danger' ? 'text-danger' : 'text-muted';
    const needed = pace.requiredMonthly == null ? '' : ` · needs <strong>${anFmtEur(pace.requiredMonthly)}/mo</strong> from now`;
    return `<div class="small mt-2">
        <span class="text-muted">Since ${esc(since)}:</span> ${gainedHtml}${closed}<br>
        <span class="text-muted">Pace:</span> <strong class="${paceCls}">${anFmtEur(pace.actualMonthly)}/mo</strong> actual · planned ${anFmtEur(pace.plannedMonthly)}/mo${share ? ` <span class="text-muted">(${esc(share)})</span>` : ''}${needed}
    </div>`;
}

// Pure: on a retirement goal, the retirement plan's verdict as one labelled
// context line under the goal's own figures. It is a different model (the
// whole plan to the horizon age, savings measured from bank statements), so
// it is never the goal's verdict. '' without a readiness payload.
function goalRetirementContextHtml(readiness) {
    if (!readiness || !window.retirementGoalLineHtml) return '';
    const line = window.retirementGoalLineHtml(readiness);
    if (!line) return '';
    return `<div class="small text-muted mt-2" data-testid="goalRetireContext">Retirement plan (Net Worth page, its own model: the whole plan to your horizon age): ${line}</div>`;
}
window.goalRetirementContextHtml = goalRetirementContextHtml;

function _goalsSummaryHtml(summary, netCashflow) {
    const chips = goalsSummaryChips(summary, netCashflow);
    if (!chips.length) return '';
    return `<div class="d-flex flex-wrap gap-2 align-items-center">
        ${chips.map(c => `<span class="${c.cls} rounded-pill">${esc(c.text)}</span>`).join('')}
    </div>`;
}

async function loadGoals() {
    const list = document.getElementById('goalsList');
    if (!list) return;
    const summaryEl = document.getElementById('goalsSummary');
    list.innerHTML = '<div class="col-12 text-center text-muted py-4"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</div>';
    _autofillGoalMonthlyFromCashflow();
    try {
        const data = await window.apiClient.getGoalsSummary();
        // Rows waiting for Undo stay out (isPendingDelete, pfm_core.js).
        const goals = withoutPendingDeletes('goal', Array.isArray(data.goals) ? data.goals : []);
        window._goalsCache = goals;
        if (!goals.length) {
            if (summaryEl) summaryEl.innerHTML = '';
            list.innerHTML = '<div class="col-12"><p class="text-muted text-center py-4 mb-0">No goals yet. Add one above to start tracking your progress.</p></div>';
            // Nothing to list: the add form is the page, so open it.
            if (typeof nwOpenDisclosure === 'function') nwOpenDisclosure('goalAddWrap');
            return;
        }
        // Net worth breakdown, cash flow (for the strip) and readiness are all
        // best-effort: a failure hides that extra, never the goals.
        const [nw, cf, readiness] = await Promise.all([
            window.apiClient.getNetworth().catch(() => null),
            window.apiClient.getCashflow().catch(() => null),
            goals.some(g => /retire/i.test(g.name || ''))
                ? window.apiClient.getRetirementReadiness().catch(() => null)
                : Promise.resolve(null),
        ]);
        // Every card's verdict comes from its own projection (the goal's
        // contribution and return to its target date), retirement goals
        // included: the retirement readiness verdict is a different model
        // (the whole plan, savings measured from bank statements) and used
        // to be stamped on every goal named "retire…", so two goals that
        // each projected above target both read "At risk". It is now one
        // labelled context line (goalRetirementContextHtml). The header
        // counts the same verdicts the cards show.
        const shownSummary = goalsVerdictSummary(data.summary, goals, () => null);
        if (summaryEl) summaryEl.innerHTML = _goalsSummaryHtml(shownSummary, cf ? cf.net_monthly_eur : null);
        list.innerHTML = goals.map(g => {
            const isRetire = /retire/i.test(g.name || '') && readiness !== null;
            const readyLine = isRetire ? goalRetirementContextHtml(readiness) : '';
            const progress = Math.max(0, Math.min(100, parseFloat(g.progress_pct || 0)));
            const st = goalStatusMeta(g);
            const trackBadge = `<span class="badge ${st.badge}"><i class="bi ${st.icon} me-1"></i>${st.label}</span>`;
            const monthsLeft = formatMonthsLeft(g.months_left);
            const shortfall = parseFloat(g.shortfall_eur || 0);
            const reqMonthly = g.required_monthly_eur == null ? null : parseFloat(g.required_monthly_eur);
            let statusNote = '';
            if (st.key === 'off_track') {
                statusNote = `<div class="alert alert-warning py-2 small mb-0 mt-2">
                       <i class="bi bi-exclamation-triangle me-1"></i>
                       Need <strong>${anFmtEur(reqMonthly || 0)}/month</strong> to reach this goal
                       ${shortfall > 0 ? `(projected shortfall ${anFmtEur(shortfall)})` : ''}.
                   </div>`;
            } else if (st.key === 'overdue') {
                statusNote = `<div class="alert alert-danger py-2 small mb-0 mt-2">
                       <i class="bi bi-clock-history me-1"></i>
                       Target date passed with ${anFmtEur(g.current_networth_eur)} of ${anFmtEur(g.target_amount_eur)}. Move the date or the target, or delete it if it no longer applies.
                   </div>`;
            } else if (st.key === 'achieved') {
                statusNote = `<div class="alert alert-success py-2 small mb-0 mt-2">
                       <i class="bi bi-trophy me-1"></i>Target reached. Delete the goal, or raise the target to keep going.
                   </div>`;
            }
            return `
                <div class="col-12 col-lg-6" data-pfm-row>
                    <div class="card h-100" id="goalCard${g.id}">
                        <div class="card-body">
                            <div class="d-flex justify-content-between align-items-start mb-2 gap-2">
                                <h2 class="h5 card-title mb-0"><i class="bi bi-bullseye me-2 text-primary"></i>${esc(g.name || 'Goal')}</h2>
                                <div class="d-flex align-items-center gap-2 flex-shrink-0">
                                    ${trackBadge}
                                    <div class="btn-group btn-group-sm">
                                        <button class="btn btn-outline-primary" onclick="window.askAiAboutGoal(${g.id})" title="Discuss this goal in AI Chat">
                                            <i class="bi bi-robot"></i>
                                        </button>
                                        <button class="btn btn-outline-secondary" onclick="window.editGoalRow(${g.id})" title="Edit goal">
                                            <i class="bi bi-pencil"></i>
                                        </button>
                                        <button class="btn btn-outline-danger" onclick="window.deleteGoalRow(${g.id}, this)" title="Delete goal" aria-label="Delete goal ${esc(g.name || '')}">
                                            <i class="bi bi-trash"></i>
                                        </button>
                                    </div>
                                </div>
                            </div>
                            ${g.notes ? `<p class="small text-muted mb-2">${esc(g.notes)}</p>` : ''}
                            <div class="d-flex justify-content-between small text-muted mb-1">
                                <span>${anFmtEur(g.current_networth_eur)} of ${anFmtEur(g.target_amount_eur)}
                                    ${nw ? `<button class="btn btn-sm btn-link p-0 ms-1 align-baseline" type="button" data-bs-toggle="collapse" data-bs-target="#nwBreak${g.id}" aria-expanded="false" title="Where does this number come from?"><i class="bi bi-info-circle"></i></button>` : ''}
                                </span>
                                <span>${progress.toFixed(1)}%</span>
                            </div>
                            ${nw ? `
                            <div class="collapse mb-2" id="nwBreak${g.id}">
                                <table class="table table-sm mb-0 small">
                                    <tbody>
                                        <tr><td>Brokerage (investments)</td><td class="text-end">${anFmtEur(nw.brokerage_eur)}</td></tr>
                                        <tr><td>Bank accounts</td><td class="text-end">${anFmtEur(nw.bank_accounts_eur || 0)}</td></tr>
                                        <tr><td>Broker cash</td><td class="text-end">${anFmtEur(nw.broker_cash_eur || 0)}</td></tr>
                                        <tr><td>Fixed deposits</td><td class="text-end">${anFmtEur(nw.deposits_eur || 0)}</td></tr>
                                        <tr><td>Manual assets</td><td class="text-end">${anFmtEur(nw.manual_assets_eur)}</td></tr>
                                        <tr><td>Manual liabilities</td><td class="text-end text-danger">−${anFmtEur(nw.manual_liabilities_eur)}</td></tr>
                                        <tr><td>Loans</td><td class="text-end text-danger">−${anFmtEur(nw.loans_eur || 0)}</td></tr>
                                        <tr class="border-top fw-semibold"><td>= Current net worth</td><td class="text-end">${anFmtEur(nw.net_worth_eur)}</td></tr>
                                    </tbody>
                                </table>
                            </div>` : ''}
                            <div class="progress mb-3" style="height:12px;" role="progressbar" aria-label="Progress towards ${esc(g.name || 'the goal')}" aria-valuenow="${Math.round(progress)}" aria-valuemin="0" aria-valuemax="100">
                                <div class="progress-bar ${st.bar}" style="width:${progress}%;"></div>
                            </div>
                            <div class="row g-2 small">
                                <div class="col-6">
                                    <div class="text-muted">Target date</div>
                                    <div class="fw-semibold">${g.target_date ? Fmt.date(g.target_date) : '—'}</div>
                                </div>
                                <div class="col-6">
                                    <div class="text-muted">Time left</div>
                                    <div class="fw-semibold">${esc(monthsLeft)}</div>
                                </div>
                                <div class="col-6">
                                    <div class="text-muted">Monthly contribution</div>
                                    <div class="fw-semibold">${anFmtEur(g.monthly_contribution_eur)} <span class="text-muted fw-normal">at ${parseFloat(g.expected_return_pct || 0)}%</span></div>
                                </div>
                                <div class="col-6">
                                    <div class="text-muted">Projected at target</div>
                                    <div class="fw-semibold">${anFmtEur(g.projected_value_eur)}</div>
                                </div>
                            </div>
                            ${_goalPaceHtml(g, cf ? cf.net_monthly_eur : null)}
                            ${statusNote}
                            ${readyLine}
                        </div>
                    </div>
                </div>`;
        }).join('');
    } catch (err) {
        list.innerHTML = `<div class="col-12 py-3">${cardErrorHtml('your goals', err, () => loadGoals())}</div>`;
    }
}

// Suggest a "Monthly €" value when adding a new goal, from the same source
// the Wealth Simulator prefills its monthly contribution from
// (goalSuggestedMonthly): measured savings, else the Monthly Cash Flow
// table. Only touches the field while it's still empty, so it never
// clobbers something the user is already typing/has typed.
async function _autofillGoalMonthlyFromCashflow() {
    const input = document.getElementById('addGoalMonthly');
    if (!input || input.value) return;
    try {
        const prefill = await window.apiClient.getWealthPrefill().catch(() => null);
        const cf = prefill ? null : await window.apiClient.getCashflow().catch(() => null);
        const net = goalSuggestedMonthly(prefill, cf);
        if (net > 0 && !input.value) {
            input.value = net;
            input.placeholder = String(net);
        }
    } catch (_) { /* non-fatal: leave the field empty */ }
}

// Pure: the suggested monthly contribution for a new goal, in whole euros
// (0 when unknown). The wealth prefill's stocks_contribution_monthly first
// (the simulator's source), else the cash flow's net_monthly_eur.
function goalSuggestedMonthly(prefill, cashflow) {
    const p = prefill && prefill.params ? prefill.params.stocks_contribution_monthly : null;
    if (p != null && Number.isFinite(Number(p))) return Math.max(0, Math.round(Number(p)));
    const n = cashflow ? Number(cashflow.net_monthly_eur) : NaN;
    return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
}
window.goalSuggestedMonthly = goalSuggestedMonthly;

// Undo toast instead of a confirmation (deferredDeleteRow, pfm_core.js).
window.deleteGoalRow = function(id, btn) {
    const g = (window._goalsCache || []).find(x => x.id === id);
    deferredDeleteRow(btn, {
        label: g && g.name ? `goal "${g.name}"` : 'goal',
        kind: 'goal',
        key: id,
        commit: () => window.apiClient.deleteGoal(id),
        onCommitted: () => loadGoals(),
    });
};

window.editGoalRow = async function(id) {
    let g = (window._goalsCache || []).find(x => x.id === id);
    if (!g) {
        const goals = await window.apiClient.getGoals().catch(() => []);
        g = goals.find(x => x.id === id);
    }
    if (!g) { notify('Goal not found'); return; }

    document.getElementById('editGoalId').value = g.id;
    document.getElementById('editGoalName').value = g.name || '';
    document.getElementById('editGoalTarget').value = g.target_amount_eur || 0;
    document.getElementById('editGoalDate').value = (g.target_date || '').slice(0, 10);
    document.getElementById('editGoalMonthly').value = g.monthly_contribution_eur || 0;
    document.getElementById('editGoalReturn').value = g.expected_return_pct ?? 6;
    document.getElementById('editGoalStart').value = g.start_networth_eur == null ? '' : g.start_networth_eur;
    document.getElementById('editGoalNotes').value = g.notes || '';
    const startHelp = document.getElementById('editGoalStartHelp');
    if (startHelp) {
        startHelp.textContent = g.start_networth_eur == null
            ? 'Empty: no pace is shown. Enter your net worth when you set this goal, or today\'s to start measuring from now.'
            : `Measured since ${g.start_date ? Fmt.date(g.start_date) : 'creation'}. Change it to reset the baseline.`;
    }
    document.getElementById('editGoalStatus').innerHTML = '';

    bootstrap.Modal.getOrCreateInstance(document.getElementById('editGoalModal')).show();
};

function setupEditGoalModal() {
    const form = document.getElementById('editGoalForm');
    if (!form) return;
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = parseInt(document.getElementById('editGoalId').value);
        const startRaw = document.getElementById('editGoalStart').value;
        const body = {
            name: document.getElementById('editGoalName').value.trim(),
            target_amount_eur: parseFloat(document.getElementById('editGoalTarget').value),
            target_date: document.getElementById('editGoalDate').value,
            monthly_contribution_eur: parseFloat(document.getElementById('editGoalMonthly').value),
            expected_return_pct: parseFloat(document.getElementById('editGoalReturn').value),
            // empty keeps the stored baseline (the API treats null as "unchanged")
            start_networth_eur: startRaw === '' ? null : parseFloat(startRaw),
            notes: document.getElementById('editGoalNotes').value.trim()
        };
        const btn = document.getElementById('editGoalSaveBtn');
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Saving…';
        document.getElementById('editGoalStatus').innerHTML = '';
        try {
            await window.apiClient.updateGoal(id, body);
            bootstrap.Modal.getInstance(document.getElementById('editGoalModal')).hide();
            notify(body.name ? `Saved the goal "${body.name}".` : 'Saved the goal.', 'success');
            loadGoals();
        } catch (err) {
            document.getElementById('editGoalStatus').innerHTML = `<span class="text-danger small">Couldn't save the goal: ${esc(errText(err))}.</span>`;
        } finally {
            btn.disabled = false;
            btn.innerHTML = '<i class="bi bi-check-lg me-1"></i>Save';
        }
    });
}

// ── Decisions page (decision journal) ───────────────────────────────────────
// An action is neither good nor bad, so every action is a neutral tag; the
// word carries it. badge is the full class list of the tag.
const DECISION_ACTIONS = {
    buy:       { label: 'Buy' },
    dca:       { label: 'DCA' },
    sell:      { label: 'Sell' },
    hold:      { label: 'Hold' },
    rebalance: { label: 'Rebalance' },
    traspaso:  { label: 'Traspaso' },
    other:     { label: 'Other' },
};
function decisionActionMeta(action) {
    const m = DECISION_ACTIONS[action] || { label: action ? sentenceCase(action) : 'Other' };
    return { label: m.label, badge: pfmTagClass('') };
}
window.decisionActionMeta = decisionActionMeta;

function decisionStatusMeta(d) {
    const st = d && d.status;
    if (st === 'reviewed') return { label: 'Reviewed', badge: pfmTagClass('') };
    if (st === 'due') return { label: 'Due', badge: pfmTagClass('warn') };
    return { label: 'Open', badge: pfmTagClass('') };
}
window.decisionStatusMeta = decisionStatusMeta;

// "then → now (+x.x%)" with a sign colour; '' without a stored current price.
function decisionPriceMoveHtml(d) {
    if (!d || d.price_at_decision == null || d.price_now == null) return '';
    const cur = d.currency || 'EUR';
    const then = Fmt.money(d.price_at_decision, cur);
    const now = Fmt.money(d.price_now, cur);
    let pct = '';
    if (d.price_change_pct != null && !isNaN(parseFloat(d.price_change_pct))) {
        const v = parseFloat(d.price_change_pct);
        const cls = v > 0 ? 'text-success' : (v < 0 ? 'text-danger' : 'text-muted');
        pct = ` <span class="${cls}">(${Fmt.pct(v, 1, { plus: true })})</span>`;
    }
    return `${esc(then)} → ${esc(now)}${pct}`;
}
window.decisionPriceMoveHtml = decisionPriceMoveHtml;

const _decisionsState = { filter: 'open', items: [] };

function decisionRowHtml(d) {
    const act = decisionActionMeta(d.action);
    const st = decisionStatusMeta(d);
    const move = decisionPriceMoveHtml(d);
    const sym = d.symbol ? `<span class="pfm-asset-id">${esc(d.symbol)}</span>` : '';
    const parts = [];
    if (d.rationale) parts.push(`<div class="small text-muted"><strong>Why:</strong> ${esc(d.rationale)}</div>`);
    if (d.expectation) parts.push(`<div class="small text-muted"><strong>Expected:</strong> ${esc(d.expectation)}</div>`);
    let reviewHtml = '';
    if (d.status === 'reviewed') {
        const tone = { good: 'good', bad: 'bad' }[d.outcome_rating] || '';
        reviewHtml = `<div class="small mt-1"><span class="${pfmTagClass(tone)} me-1">${esc(sentenceCase(d.outcome_rating || 'unclear'))}</span>${d.outcome ? esc(d.outcome) : '<span class="text-muted">No outcome note</span>'}${d.reviewed_at ? ` <span class="text-muted">(reviewed ${esc(Fmt.date(d.reviewed_at))})</span>` : ''}</div>`;
    }
    const reviewOn = d.review_on ? `<span class="text-muted small ms-2">Review ${esc(Fmt.date(d.review_on))}</span>` : '';
    const buttons = d.status === 'reviewed'
        ? `<button class="btn btn-sm btn-outline-secondary" data-dec-act="reopen" data-dec-id="${d.id}"><i class="bi bi-arrow-counterclockwise me-1"></i>Reopen</button>`
        : `<button class="btn btn-sm btn-outline-primary" data-dec-act="review" data-dec-id="${d.id}"><i class="bi bi-check2-square me-1"></i>Review</button>`;
    return `
    <div class="card mb-2" data-pfm-row>
        <div class="card-body py-2 d-flex flex-wrap justify-content-between align-items-start gap-2">
            <div class="flex-grow-1" style="min-width:0;">
                <span class="${act.badge} me-1">${esc(act.label)}</span>
                <span class="${st.badge} me-1">${esc(st.label)}</span>
                <span class="fw-semibold">${esc(d.title)}</span>${sym}
                <div class="small text-muted">Decided ${esc(Fmt.date(d.decided_on))}${reviewOn}${move ? ` <span class="ms-2">${move}</span>` : ''}</div>
                ${parts.join('')}${reviewHtml}
            </div>
            <div class="d-flex flex-wrap gap-1 ms-auto flex-shrink-0">
                ${buttons}
                <button class="btn btn-sm btn-outline-danger" data-dec-act="delete" data-dec-id="${d.id}" title="Delete" aria-label="Delete decision ${esc(d.title || '')}"><i class="bi bi-trash"></i></button>
            </div>
        </div>
    </div>`;
}
window.decisionRowHtml = decisionRowHtml;

function _renderDecisions() {
    const list = document.getElementById('decisionsList');
    if (!list) return;
    let items = _decisionsState.items;
    if (_decisionsState.filter === 'due') items = items.filter(d => d.status === 'due');
    if (!items.length) {
        list.innerHTML = '<p class="text-muted text-center py-4 mb-0">No decisions here yet.</p>';
        return;
    }
    list.innerHTML = items.map(decisionRowHtml).join('');
}

async function loadDecisions() {
    const list = document.getElementById('decisionsList');
    if (!list) return;
    // Due is a client-side view of the open list
    const f = _decisionsState.filter;
    const status = f === 'due' ? 'open' : f;
    try {
        const data = await window.apiClient.getDecisions(status);
        _decisionsState.items = withoutPendingDeletes('decision', Array.isArray(data.items) ? data.items : []);
        _renderDecisions();
    } catch (err) {
        list.innerHTML = `<div class="py-3">${cardErrorHtml('decisions', err, () => loadDecisions())}</div>`;
    }
}
window.loadDecisions = loadDecisions;

function setupDecisionsPage() {
    const page = document.getElementById('decisionsPage');
    if (!page) return;
    const refresh = document.getElementById('refreshDecisions');
    if (refresh) refresh.addEventListener('click', loadDecisions);

    const dateEl = document.getElementById('addDecisionDate');
    const resetDate = () => {
        if (dateEl) { dateEl.value = new Date().toISOString().slice(0, 10); updateDateHint(dateEl); }
    };
    resetDate();

    document.querySelectorAll('#decisionsFilter [data-dec-filter]').forEach(btn => {
        btn.addEventListener('click', () => {
            _decisionsState.filter = btn.dataset.decFilter;
            document.querySelectorAll('#decisionsFilter [data-dec-filter]').forEach(b => b.classList.toggle('active', b === btn));
            loadDecisions();
        });
    });

    const form = document.getElementById('addDecisionForm');
    if (form) form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const val = (id) => document.getElementById(id).value.trim();
        const body = {
            title: val('addDecisionTitle'),
            action: document.getElementById('addDecisionAction').value,
        };
        if (val('addDecisionDate')) body.decided_on = val('addDecisionDate');
        if (val('addDecisionSymbol')) body.symbol = val('addDecisionSymbol').toUpperCase();
        if (val('addDecisionReview')) body.review_on = val('addDecisionReview');
        if (val('addDecisionRationale')) body.rationale = val('addDecisionRationale');
        if (val('addDecisionExpectation')) body.expectation = val('addDecisionExpectation');
        const btn = document.getElementById('addDecisionBtn');
        const status = document.getElementById('decisionFormStatus');
        btn.disabled = true;
        if (status) status.innerHTML = '';
        try {
            await window.apiClient.createDecision(body);
            form.reset();
            resetDate();
            notify('Added the decision.', 'success');
            loadDecisions();
        } catch (err) {
            if (status) status.innerHTML = `<span class="text-danger">Couldn't add the decision: ${esc(errText(err))}.</span>`;
        } finally {
            btn.disabled = false;
        }
    });

    const list = document.getElementById('decisionsList');
    if (list) list.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-dec-act]');
        if (!btn) return;
        const id = parseInt(btn.dataset.decId);
        const d = _decisionsState.items.find(x => x.id === id);
        const act = btn.dataset.decAct;
        try {
            if (act === 'review') {
                if (!d) return;
                document.getElementById('decisionReviewId').value = id;
                document.getElementById('decisionReviewTitle').textContent = d.title;
                document.getElementById('decisionReviewOutcome').value = d.outcome || '';
                document.getElementById('decisionReviewRating').value = d.outcome_rating || 'unclear';
                bootstrap.Modal.getOrCreateInstance(document.getElementById('decisionReviewModal')).show();
            } else if (act === 'reopen') {
                await window.apiClient.reviewDecision(id, { outcome_rating: 'unclear', reviewed: false });
                notify('Decision reopened.', 'success');
                loadDecisions();
            } else if (act === 'delete') {
                deferredDeleteRow(btn, {
                    label: d && d.title ? `decision "${d.title}"` : 'decision',
                    kind: 'decision',
                    key: id,
                    commit: () => window.apiClient.deleteDecision(id),
                    onCommitted: () => loadDecisions(),
                });
            }
        } catch (err) {
            notify('Error: ' + errText(err), 'danger');
        }
    });

    const rform = document.getElementById('decisionReviewForm');
    if (rform) rform.addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = parseInt(document.getElementById('decisionReviewId').value);
        const body = {
            outcome: document.getElementById('decisionReviewOutcome').value.trim() || null,
            outcome_rating: document.getElementById('decisionReviewRating').value,
            reviewed: true,
        };
        const btn = document.getElementById('decisionReviewSaveBtn');
        btn.disabled = true;
        try {
            await window.apiClient.reviewDecision(id, body);
            bootstrap.Modal.getInstance(document.getElementById('decisionReviewModal')).hide();
            notify('Review saved.', 'success');
            loadDecisions();
        } catch (err) {
            notify('Error saving review: ' + err.message, 'danger');
        } finally {
            btn.disabled = false;
        }
    });
}

function setupGoalsPage() {
    const form = document.getElementById('addGoalForm');
    const refreshBtn = document.getElementById('refreshGoals');
    const status = document.getElementById('goalFormStatus');
    if (refreshBtn) refreshBtn.addEventListener('click', loadGoals);
    if (!form) return;
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const notesEl = document.getElementById('addGoalNotes');
        const body = {
            name: document.getElementById('addGoalName').value.trim(),
            target_amount_eur: parseFloat(document.getElementById('addGoalTarget').value),
            target_date: document.getElementById('addGoalDate').value,
            monthly_contribution_eur: parseFloat(document.getElementById('addGoalMonthly').value),
            expected_return_pct: parseFloat(document.getElementById('addGoalReturn').value),
            notes: notesEl ? notesEl.value.trim() : ''
        };
        const btn = document.getElementById('addGoalBtn');
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Adding…';
        if (status) status.innerHTML = '';
        try {
            await window.apiClient.createGoal(body);
            form.reset();
            document.getElementById('addGoalReturn').value = '6';
            notify(`Added the goal "${body.name}".`, 'success');
            loadGoals();
        } catch (err) {
            if (status) status.innerHTML = `<span class="text-danger">Couldn't add the goal: ${esc(errText(err))}.</span>`;
        } finally {
            btn.disabled = false;
            btn.innerHTML = '<i class="bi bi-plus-lg me-1"></i>Add';
        }
    });
}

// Dashboard card: one line per goal (status, thin bar, pace), hidden when
// there are no goals. Same GET /goals/summary as the page, so the two agree.
async function loadDashboardGoals() {
    const card = document.getElementById('dashGoalsCard');
    const area = document.getElementById('dashGoalsArea');
    if (!card || !area) return;
    let data;
    try {
        data = await window.apiClient.getGoalsSummary();
    } catch (err) {
        // A hidden card would read as "no goals": say it failed.
        card.style.display = '';
        area.innerHTML = cardErrorHtml('your goals', err, 'loadDashboardGoals');
        return;
    }
    const goals = (data && Array.isArray(data.goals)) ? data.goals : [];
    if (!goals.length) {
        card.style.display = 'none';
        return;
    }
    card.style.display = '';
    const sub = document.getElementById('dashGoalsSummary');
    if (sub) {
        const s = data.summary || {};
        const parts = [];
        if (s.achieved) parts.push(`${s.achieved} achieved`);
        if (s.on_track) parts.push(`${s.on_track} on track`);
        if (s.off_track) parts.push(`${s.off_track} off track`);
        if (s.overdue) parts.push(`${s.overdue} overdue`);
        sub.textContent = parts.join(' · ');
    }
    area.innerHTML = goals.map(g => {
        const st = goalStatusMeta(g);
        // Each goal's verdict is its own projection, retirement goals too
        // (the Goals page says why); "needs" only when it is off track.
        const progress = Math.max(0, Math.min(100, parseFloat(g.progress_pct || 0)));
        const pace = goalPaceModel(g);
        const bits = [];
        if (st.key === 'off_track' && g.required_monthly_eur != null) bits.push(`needs ${fmtEurWhole(g.required_monthly_eur)}/mo`);
        bits.push(`planned ${fmtEurWhole(g.monthly_contribution_eur || 0)}/mo`);
        if (pace && !pace.tooEarly) bits.push(`<span class="${pace.level === 'success' ? 'text-success' : pace.level === 'danger' ? 'text-danger' : ''}">actual ${fmtEurWhole(pace.actualMonthly)}/mo</span>`);
        const verdict = `<span class="badge ${st.badge}">${st.label}</span>`;
        return `<div class="mb-2">
            <div class="d-flex justify-content-between align-items-center small gap-2">
                <span class="text-truncate"><a href="#" class="text-reset text-decoration-none fw-semibold" onclick="window.navigationManager.showPage('goals'); return false;">${esc(g.name || 'Goal')}</a> ${verdict}</span>
                <span class="text-nowrap text-muted">${fmtEurWhole(g.current_networth_eur)} / ${fmtEurWhole(g.target_amount_eur)} · ${esc(formatMonthsLeft(g.months_left))}</span>
            </div>
            <div class="progress" style="height:6px;" title="${progress.toFixed(1)}%">
                <div class="progress-bar ${st.bar}" style="width:${progress}%"></div>
            </div>
            <div class="small text-muted">${bits.join(' · ')}</div>
        </div>`;
    }).join('');
}
window.loadDashboardGoals = loadDashboardGoals;

// ---------------------------------------------------------------------------
// Action Items — cross-cutting maintenance checklist
// ---------------------------------------------------------------------------
// Pure: converts the Net Worth checklist's {checklist, attention} shape into
// action-item-shaped objects, merges with the backend-provided items,
// filters dismissed ids, and sorts by severity. Unit-tested in
// web_client/js/tests/web_client.test.mjs. Follow-up state (checked /
// snoozed) now lives on the server: callers pass activeAckIds(acks) as the
// ids to hide, or [] and annotate afterwards (annotateActionItems).
function mergeActionItems(backendItems, netWorthResult, dismissedIds) {
    backendItems = backendItems || [];
    dismissedIds = dismissedIds || [];
    const nw = netWorthResult || { checklist: [], attention: [] };

    const nwItems = (nw.checklist || [])
        .filter(c => !c.done)
        .map(c => ({
            id: `networth:${c.key}`,
            category: 'networth',
            severity: 'low',
            title: c.label,
            detail: c.hint,
            link_page: 'networth',
            context: {},
        }));

    const attentionItems = (nw.attention || []).map(a => ({
        id: `networth:deposit:${a.id}`,
        category: 'networth',
        severity: 'medium',
        title: `${a.name} matured ${a.days_overdue} day${a.days_overdue === 1 ? '' : 's'} ago`,
        detail: 'Mark it matured to include the payout in your net worth.',
        link_page: 'networth',
        context: { deposit_id: a.id },
    }));

    const dismissedSet = new Set(dismissedIds);
    // The server sends a `priority` (severity base + category weight + urgency)
    // and sorts by it; keep that order. An item without one (the checklist
    // items computed here, or an older server) ranks at its severity's base,
    // so severity still dominates. The sort is stable.
    return backendItems.concat(nwItems, attentionItems)
        .filter(i => !dismissedSet.has(i.id))
        .sort((a, b) => actionItemRank(b) - actionItemRank(a));
}
window.mergeActionItems = mergeActionItems;

// Sort key of an item or group: the server's priority, else the severity base.
const ACTIONITEMS_SEVERITY_BASE = { high: 300, medium: 200, low: 100 };
function actionItemRank(item) {
    if (item && typeof item.priority === 'number') return item.priority;
    return ACTIONITEMS_SEVERITY_BASE[item && item.severity] ?? 0;
}
window.actionItemRank = actionItemRank;

// A group entry ("22 price targets crossed") folds several open items.
function isActionGroup(item) {
    return !!item && item.kind === 'group' && Array.isArray(item.children);
}
window.isActionGroup = isActionGroup;

// Every real item: groups replaced by their children (chat prompts and counts
// work on items, not on entries).
function flattenActionGroups(items) {
    const out = [];
    (items || []).forEach(i => {
        if (isActionGroup(i)) i.children.forEach(c => out.push(Object.assign({ status: 'open' }, c)));
        else out.push(i);
    });
    return out;
}
window.flattenActionGroups = flattenActionGroups;

// How many items an entry list holds: a group counts as the items it folds,
// a plain entry as one. The page header, the severity sections and the
// Dashboard chip all count with this, so their numbers add up.
function actionItemCount(entries) {
    return (entries || []).reduce((n, i) => n + (isActionGroup(i) ? (i.count || i.children.length) : 1), 0);
}
window.actionItemCount = actionItemCount;

// Item counts per entry severity ({high: 2, medium: 40, ...}). A group sits
// under its own (highest) severity, as on the page's sections.
function actionItemSeverityCounts(entries) {
    const counts = {};
    (entries || []).forEach(i => {
        counts[i.severity] = (counts[i.severity] || 0) + actionItemCount([i]);
    });
    return counts;
}
window.actionItemSeverityCounts = actionItemSeverityCounts;

// ── This week (UX round 10): only what is dated this week ───────────────────
// The card lists open entries with a date in the next DASH_WEEK_DAYS days
// (or already past it), never one the attention strip lists, so the two
// cards never repeat each other. Everything else is "N more open items".
const DASH_WEEK_DAYS = 7;

/**
 * Days until an entry's date (pure): `context.days_left`, or a
 * `context.due`/`due_date` (as the server's priority reads them), 0 for a
 * decision review (raised when its review date has come); a group takes its
 * most urgent child. null when the entry has no date.
 */
function actionItemDueDays(item, today) {
    if (!item) return null;
    if (isActionGroup(item)) {
        const days = item.children.map(c => actionItemDueDays(c, today)).filter(d => d !== null);
        return days.length ? Math.min(...days) : null;
    }
    const ctx = item.context || {};
    const left = ctx.days_left;
    if (typeof left === 'number' && isFinite(left)) return Math.round(left);
    const base = new Date(`${String(today || localIsoDay()).slice(0, 10)}T00:00:00Z`);
    for (const key of ['due', 'due_date']) {
        const v = ctx[key];
        if (!v || !/^\d{4}-\d{2}-\d{2}/.test(String(v))) continue;
        const due = new Date(`${String(v).slice(0, 10)}T00:00:00Z`);
        return Math.round((due - base) / 86400000);
    }
    if (String(item.id || '').startsWith('decision:review:')) return 0;
    return null;
}
window.actionItemDueDays = actionItemDueDays;

/** "overdue", "today", "tomorrow" or "in 5 days" for a This week row (pure). */
function dueDaysText(days) {
    if (days === null || days === undefined) return '';
    if (days < 0) return 'overdue';
    if (days === 0) return 'today';
    if (days === 1) return 'tomorrow';
    return `in ${days} days`;
}
window.dueDaysText = dueDaysText;

/**
 * The "This week" card (pure). entries: the open entries (folded groups,
 * as the strip reads them); opts.excludeIds: ids the attention strip lists;
 * opts.stripCount: items the strip names (its high chip); opts.today.
 * Rows are the open entries dated within DASH_WEEK_DAYS that the strip does
 * not list, soonest first; `more` counts every other open item, with the
 * same counting basis as Action Items (a group counts its items), so
 * strip + rows + more = the page's open count.
 */
function thisWeekModel(entries, opts) {
    const o = opts || {};
    const list = (entries || []).filter(i => (i.status || 'open') === 'open');
    const exclude = new Set(o.excludeIds || []);
    const dated = list
        .filter(i => !exclude.has(i.id))
        .map((i, n) => ({ i, n, days: actionItemDueDays(i, o.today) }))
        .filter(x => x.days !== null && x.days <= DASH_WEEK_DAYS)
        .sort((a, b) => a.days - b.days || a.n - b.n);
    const shown = actionItemCount(dated.map(x => x.i));
    const total = actionItemCount(list);
    return {
        rows: dated.map(({ i, days }) => ({
            id: i.id,
            title: i.title || '',
            detail: i.detail || '',
            severity: i.severity || 'low',
            count: isActionGroup(i) ? (i.count || i.children.length) : null,
            page: i.link_page || null,
            due: dueDaysText(days),
        })),
        more: Math.max(0, total - shown - (Number(o.stripCount) || 0)),
        total,
    };
}
window.thisWeekModel = thisWeekModel;

const ACTIONITEMS_CATEGORY_LABELS = ACTIONITEM_CATEGORY_NAMES;
// Severity tags: quiet chips (red, amber, neutral) with the word; see the
// chip rule in docs/features/web-client.md.
const ACTIONITEMS_SEVERITY_BADGE = {
    high: 'pfm-chip pfm-tag pfm-chip-bad', medium: 'pfm-chip pfm-tag pfm-chip-warn', low: 'pfm-chip pfm-tag',
};
// "high" → "High" for a severity tag; an unknown value is shown as sent.
function actionItemSeverityLabel(sev) {
    const map = { high: 'High', medium: 'Medium', low: 'Low' };
    return map[sev] || String(sev || '');
}
window.actionItemSeverityLabel = actionItemSeverityLabel;

// "3 open · 1 checked · 2 snoozed" for the filter bar and the dashboard.
function actionItemsSummaryText(items) {
    const n = { open: 0, checked: 0, snoozed: 0 };
    // A group counts as the items it folds.
    flattenActionGroups(items).forEach(i => { n[i.status || 'open'] = (n[i.status || 'open'] || 0) + 1; });
    const parts = [`${n.open} open`];
    if (n.checked) parts.push(`${n.checked} checked`);
    if (n.snoozed) parts.push(`${n.snoozed} snoozed`);
    return parts.join(' · ');
}
window.actionItemsSummaryText = actionItemsSummaryText;

// Dashboard chip: "51 open action items", the same number as the page's
// "51 open".
function actionItemsChipText(n) {
    return `${n} open action item${n === 1 ? '' : 's'}`;
}
window.actionItemsChipText = actionItemsChipText;

// Categories that are routine housekeeping (owner: "Needs attention" lists
// only what needs action soon): never listed in the strip, even when high;
// they stay on Action Items.
const DASH_ATTN_HOUSEKEEPING = ['data_quality', 'import', 'errors', 'exposure'];
window.DASH_ATTN_HOUSEKEEPING = DASH_ATTN_HOUSEKEEPING;

/**
 * What the attention strip shows of the open action items (pure): the high
 * entries that need action soon (listed; housekeeping categories left out),
 * the medium ones (a count only) and, for the detail, the low and
 * housekeeping counts. Price targets (`watchlist`) are left out here: the
 * strip's Price signals chip already counts them. `show` is false when
 * nothing is high or medium: routine housekeeping stays on Action Items.
 */
function dashAttnActionModel(items) {
    const list = (items || []).filter(i => (i.status || 'open') === 'open' && i.category !== 'watchlist');
    const chores = list.filter(i => DASH_ATTN_HOUSEKEEPING.includes(i.category));
    const rest = list.filter(i => !DASH_ATTN_HOUSEKEEPING.includes(i.category));
    const high = rest.filter(i => i.severity === 'high');
    const medium = rest.filter(i => i.severity === 'medium');
    const low = rest.filter(i => i.severity !== 'high' && i.severity !== 'medium');
    return {
        high, medium,
        highCount: actionItemCount(high),
        mediumCount: actionItemCount(medium),
        lowCount: actionItemCount(low),
        choreCount: actionItemCount(chores),
        priceCount: actionItemCount((items || []).filter(i => (i.status || 'open') === 'open' && i.category === 'watchlist')),
        show: high.length + medium.length > 0,
    };
}
window.dashAttnActionModel = dashAttnActionModel;

// Dashboard-only: compact summary banner for the same action items the full
// Action Items page lists in detail — so a stale import or off-track goal is
// visible without navigating there deliberately. Independent, non-blocking
// (wired into loadDashboardPage alongside Bank Accounts/Spending).
// pre (from the Dashboard summary): {action_items, networth, cashflow}
// parts; without it (Try again) the three are fetched.
async function loadDashboardActionItems(pre) {
    if (!document.getElementById('dashActionItems')) return;
    try {
        await migrateLocalDismissals();
        const p = pre && typeof pre === 'object' && 'action_items' in pre ? pre : null;
        const [backendData, nwData, cfData] = await Promise.all(p
            ? [dashPartPromise(p.action_items), dashPartPromise(p.networth), dashPartPromise(p.cashflow)]
            : [
                window.apiClient.getActionItems('open', { grouped: true }),
                window.apiClient.getNetworth(),
                window.apiClient.getCashflow(),
            ]);
        const nwResult = computeNetWorthChecklist(nwData.items, (cfData && cfData.items) || [], nwData.deposits, nwData.bank_accounts);
        // The server already filtered its own items; the Net Worth checklist
        // items are computed here, so hide the ones checked/snoozed by id.
        const hidden = activeAckIds(backendData.acks || {});
        // Same list as the Action Items page's open view (price targets
        // included, as one folded line), so the chip's count matches the
        // page header. The Alerts chip may name the same triggers.
        const items = mergeActionItems(backendData.items, nwResult, hidden);
        window._dashActionItems = items;
        // The strip only carries what needs action soon (DESIGN.md, "The
        // attention rule"): high items listed, medium as a count, low not at
        // all (the Action Items page and This week have every item).
        const m = dashAttnActionModel(items);
        // This week never repeats what the strip lists (deduped by id).
        renderDashThisWeek({
            entries: items,
            excludeIds: m.show ? m.high.map(i => i.id) : [],
            stripCount: m.show ? m.highCount : 0,
        });
        if (!m.show) { dashAttentionSet('dashActionItems', null); return; }

        // Dismissal keyed by the high and medium item ids, same "reappear
        // only if the set changed" behaviour as the price-signal group.
        const sig = hashStr(m.high.concat(m.medium).map(i => i.id).join(','));
        if (localStorage.getItem('pfmDashActionItemsDismissed') === sig) {
            dashAttentionSet('dashActionItems', null, { dismissed: true }); return;
        }

        const chip = (n, sev) => n ? `<span class="badge ${ACTIONITEMS_SEVERITY_BADGE[sev]}">${n} ${sev}</span>` : '';
        const PREVIEW_N = 6;
        const preview = m.high.slice(0, PREVIEW_N).map(i =>
            `<li class="mb-1"><span class="badge ${ACTIONITEMS_SEVERITY_BADGE.high} me-2">High</span>${esc(i.title)}</li>`
        ).join('');
        const moreHigh = m.highCount - actionItemCount(m.high.slice(0, PREVIEW_N));
        const lines = [];
        if (moreHigh > 0) lines.push(`${moreHigh} more high item${moreHigh === 1 ? '' : 's'}`);
        if (m.mediumCount) lines.push(`${m.mediumCount} medium item${m.mediumCount === 1 ? '' : 's'}`);
        if (m.lowCount) lines.push(`${m.lowCount} low`);
        if (m.choreCount) lines.push(`${m.choreCount} data and import check${m.choreCount === 1 ? '' : 's'}`);
        const priceNote = m.priceCount ? ` The ${m.priceCount} price target${m.priceCount === 1 ? '' : 's'} crossed ${m.priceCount === 1 ? 'is' : 'are'} under Price signals.` : '';
        const rest = lines.length || priceNote ? `<div class="small text-muted mb-1">${lines.length ? esc(lines.join(' · ')) + ' on the Action Items page.' : ''}${esc(priceNote)}</div>` : '';
        const resolved = (backendData.summary && (backendData.summary.checked || 0) + (backendData.summary.snoozed || 0)) || 0;
        const resolvedNote = resolved ? `<span class="small text-muted ms-2">${resolved} checked or snoozed</span>` : '';

        dashAttentionSet('dashActionItems', {
            summaryHtml: `<span>Action items</span>${chip(m.highCount, 'high')}${chip(m.mediumCount, 'medium')}`,
            detailHtml: `
                <div class="fw-semibold mb-1">Action items${resolvedNote}</div>
                ${preview ? `<ul class="list-unstyled mb-1 small">${preview}</ul>` : ''}
                ${rest}
                <a href="#" class="small" data-page="actionitems">Open Action Items <i class="bi bi-arrow-right"></i></a>
                <a href="#" class="small ms-3" data-ai-dash-chat="1" title="Open a chat thread about these items"><i class="bi bi-robot me-1"></i>Ask AI</a>`,
            onDismiss: () => localStorage.setItem('pfmDashActionItemsDismissed', sig),
        });
        if (!window._dashAiChatWired) {
            window._dashAiChatWired = true;
            document.addEventListener('click', (e) => {
                const a = e.target.closest('[data-ai-dash-chat]');
                if (!a) return;
                e.preventDefault();
                openChatWithContext(`Action items ${localIsoDay()}`, actionItemsChatPrompt(flattenActionGroups(window._dashActionItems || [])));
            });
        }
    } catch (e) {
        // Keep the group in the strip: a vanished group reads as "nothing to do".
        dashAttentionSet('dashActionItems', dashAttnFailedPart('Action items', 'action items', e, 'loadDashboardActionItems'));
        renderDashThisWeek(null, e);
    }
}
window.loadDashboardActionItems = loadDashboardActionItems;

// "This week" card: the open entries dated this week that the strip does
// not list (thisWeekModel). view: {entries, excludeIds, stripCount}. It
// stays with one line when nothing is dated ("Nothing due this week"),
// hides only when nothing is open at all, and shows the card error when
// the call failed (err): a vanished card reads as "nothing to do".
function renderDashThisWeek(view, err) {
    const card = document.getElementById('dashThisWeek');
    const area = document.getElementById('dashThisWeekArea');
    if (!card || !area) return;
    if (err) {
        card.style.display = '';
        area.innerHTML = cardErrorHtml("this week's action items", err, 'loadDashboardActionItems');
        dashReserveEnd('dashThisWeek');
        return;
    }
    const v = view || {};
    const m = thisWeekModel(v.entries, { excludeIds: v.excludeIds, stripCount: v.stripCount });
    if (!m.total) { card.style.display = 'none'; dashReserveEnd('dashThisWeek'); return; }
    card.style.display = '';
    ccApplyHelpTitle('dashThisWeekHelp', 'thisWeek');
    if (window.initTooltips) window.initTooltips();
    const more = m.more
        ? `${m.more} ${m.rows.length || v.stripCount ? 'more ' : ''}open item${m.more === 1 ? '' : 's'} on the <a href="#" data-page="actionitems">Action Items</a> page.`
        : '';
    if (!m.rows.length) {
        area.innerHTML = `<div class="small text-muted py-1">Nothing due this week.${more ? ' ' + more : ''}</div>`;
        dashReserveEnd('dashThisWeek');
        return;
    }
    area.innerHTML = '<ul class="list-unstyled mb-0">' + m.rows.map(r => `
        <li class="d-flex flex-wrap align-items-start gap-2 py-1 border-bottom">
            <span class="badge ${ACTIONITEMS_SEVERITY_BADGE[r.severity] || 'pfm-chip pfm-tag'}">${esc(actionItemSeverityLabel(r.severity))}</span>
            <div class="flex-grow-1" style="min-width:0;">
                <div class="fw-semibold text-break">${serverTextHtml(r.title)}${r.count ? ` <span class="badge rounded-pill pfm-chip">${esc(r.count)}</span>` : ''}</div>
                ${r.detail ? `<div class="small text-muted text-break">${serverTextHtml(r.detail)}</div>` : ''}
            </div>
            ${r.due ? `<span class="small text-muted text-nowrap">${esc(r.due)}</span>` : ''}
            ${r.page ? `<a href="#" class="small text-nowrap" data-page="${esc(r.page)}">Open <i class="bi bi-arrow-right"></i></a>` : ''}
        </li>`).join('') + '</ul>'
        + (more ? `<div class="small text-muted mt-2">${more}</div>` : '');
    dashReserveEnd('dashThisWeek');
}
window.renderDashThisWeek = renderDashThisWeek;

// Page state: every item (annotated with status/ack) plus the filters.
const _aiState = { items: [], acks: {}, severity: 'all', showResolved: false, expanded: new Set(), openSev: new Set(['high']), selected: new Set() };

// ── Bulk follow-up (UX round 9) ─────────────────────────────────────────────
// Entries can be selected (a checkbox per open entry, "Select all" per
// severity section) and marked checked or snoozed together through
// POST /action-items/ack/bulk, with one Undo for the whole batch. A group
// entry is selected as a whole: the server acks its open children, as the
// group's own "Mark all checked" does.

// Ids of the entries that can be selected: open ones only (a checked or
// snoozed entry has Reopen instead).
function actionItemSelectableIds(entries) {
    return (entries || []).filter(e => e && e.id && (e.status || 'open') === 'open').map(e => e.id);
}
window.actionItemSelectableIds = actionItemSelectableIds;

// Drop selected ids that are no longer open entries (after a reload).
function pruneActionItemSelection(selected, entries) {
    const keep = new Set(actionItemSelectableIds(entries));
    return new Set([...(selected || [])].filter(id => keep.has(id)));
}
window.pruneActionItemSelection = pruneActionItemSelection;

// "3 selected · 12 items": entries picked, and the items they stand for
// (a group counts its children), so the toolbar says what a click touches.
function actionItemSelectionText(entries, selected) {
    const sel = new Set(selected || []);
    const picked = (entries || []).filter(e => sel.has(e.id));
    if (!picked.length) return '';
    const items = actionItemCount(picked);
    return picked.length === items
        ? `${items} selected`
        : `${picked.length} selected · ${items} items`;
}
window.actionItemSelectionText = actionItemSelectionText;

// State of a section's "Select all" box: 'all', 'some' or 'none'.
function actionItemSectionSelectState(entries, selected) {
    const ids = actionItemSelectableIds(entries);
    const n = ids.filter(id => (selected || new Set()).has(id)).length;
    if (!ids.length || !n) return 'none';
    return n === ids.length ? 'all' : 'some';
}
window.actionItemSectionSelectState = actionItemSectionSelectState;

// Toast line for a finished batch: "Marked 12 items checked", "Snoozed 12
// items for 1 week" / "for 1 month" / "for N days".
function actionItemBulkMessage(status, n, days) {
    const what = `${n} item${n === 1 ? '' : 's'}`;
    if (status === 'snoozed') {
        const span = days === 7 ? '1 week' : days === 30 ? '1 month' : `${days} days`;
        return `Snoozed ${what} for ${span}`;
    }
    if (status === 'open') return `Reopened ${what}`;
    return `Marked ${what} checked`;
}
window.actionItemBulkMessage = actionItemBulkMessage;

// The commit path, kept free of the DOM so it can be tested with a fake
// client: one bulk call, then { ids written, message, undo() } where undo
// reopens exactly those ids in one more call.
async function applyActionItemBulk(api, entryIds, status, opts) {
    const o = opts || {};
    const resp = await api.setActionItemStatusBulk({ ids: [...entryIds], status, note: o.note, days: o.days });
    const ids = (resp && resp.ids) || [];
    return {
        ids,
        message: actionItemBulkMessage(status, ids.length, o.days),
        undo: () => api.setActionItemStatusBulk({ ids, status: 'open' }),
    };
}
window.applyActionItemBulk = applyActionItemBulk;

const AI_SEVERITY_ORDER = ['high', 'medium', 'low'];
const AI_SEVERITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low' };

/** Entries split by severity (high, medium, low, then anything else), each
 *  keeping its incoming priority order. Empty sections are left out. */
function groupActionItemsBySeverity(items) {
    const order = AI_SEVERITY_ORDER.slice();
    (items || []).forEach(i => { if (!order.includes(i.severity)) order.push(i.severity); });
    return order
        .map(sev => ({ severity: sev, items: (items || []).filter(i => i.severity === sev) }))
        .filter(g => g.items.length);
}
window.groupActionItemsBySeverity = groupActionItemsBySeverity;

function _renderActionItems() {
    const wrap = document.getElementById('actionItemsList');
    if (!wrap) return;
    const summaryEl = document.getElementById('aiSummary');
    if (summaryEl) summaryEl.textContent = actionItemsSummaryText(_aiState.items);
    const items = filterActionItems(_aiState.items, { severity: _aiState.severity, showResolved: _aiState.showResolved });
    // Only what is on screen can stay selected (a filter change hides rows).
    _aiState.selected = pruneActionItemSelection(_aiState.selected, items);
    if (!items.length) {
        _syncAiBulkBar();
        const resolved = _aiState.items.filter(i => i.status !== 'open').length;
        const hint = !_aiState.showResolved && resolved
            ? ` <span class="text-muted">${resolved} item${resolved === 1 ? '' : 's'} checked or snoozed — switch on "Show checked &amp; snoozed" to review them.</span>` : '';
        wrap.innerHTML = `<div class="alert alert-success"><i class="bi bi-check-circle me-1"></i>All clear — nothing needs your attention${_aiState.severity !== 'all' ? ' at this severity' : ''}.${hint}</div>`;
        return;
    }
    // One severity picked: a flat list. All: a section per severity, only
    // High open by default so the page starts on what matters most.
    if (_aiState.severity !== 'all') {
        wrap.innerHTML = `${_aiSelectAllHtml(items, _aiState.severity)}<div class="ai-list">${items.map(item => _aiEntryHtml(item)).join('')}</div>`;
        _syncAiBulkBar();
        return;
    }
    wrap.innerHTML = groupActionItemsBySeverity(items).map(g => {
        const open = _aiState.openSev.has(g.severity);
        const label = AI_SEVERITY_LABEL[g.severity] || g.severity;
        return `<details class="ai-sev-section mb-3" data-ai-sev-section="${esc(g.severity)}"${open ? ' open' : ''}>
            <summary class="ai-sev-summary">${esc(label)} <span class="text-muted fw-normal">· ${actionItemCount(g.items)}</span></summary>
            ${_aiSelectAllHtml(g.items, g.severity)}
            <div class="ai-list mt-2">${g.items.map(item => _aiEntryHtml(item)).join('')}</div>
        </details>`;
    }).join('');
    _syncAiBulkBar();
    wrap.querySelectorAll('details[data-ai-sev-section]').forEach(d => {
        d.addEventListener('toggle', () => {
            if (d.open) _aiState.openSev.add(d.dataset.aiSevSection);
            else _aiState.openSev.delete(d.dataset.aiSevSection);
        });
    });
}

// "Select all" for one severity section (or the filtered list): a checkbox
// with a 24px hit area, indeterminate when only some are picked (set in
// _syncAiBulkBar, since indeterminate is not an attribute).
function _aiSelectAllHtml(entries, sev) {
    const n = actionItemSelectableIds(entries).length;
    if (n < 2) return '';
    const state = actionItemSectionSelectState(entries, _aiState.selected);
    const label = AI_SEVERITY_LABEL[sev] || sentenceCase(String(sev));
    return `<label class="pfm-check-line small text-muted mt-2 mb-0">
        <span class="pfm-check-hit"><input class="form-check-input" type="checkbox" data-ai-select-all="${esc(sev)}"${state === 'all' ? ' checked' : ''} aria-label="Select all ${n} open ${esc(label.toLowerCase())} entries"></span>
        <span>Select all</span>
    </label>`;
}

// The entries the visible "Select all" box of a severity acts on.
function _aiSectionEntries(sev) {
    const items = filterActionItems(_aiState.items, { severity: _aiState.severity, showResolved: _aiState.showResolved });
    return _aiState.severity !== 'all' ? items : items.filter(i => i.severity === sev);
}

// Toolbar visibility and count, and each section box's checked/indeterminate.
function _syncAiBulkBar() {
    const bar = document.getElementById('aiBulkBar');
    const visible = filterActionItems(_aiState.items, { severity: _aiState.severity, showResolved: _aiState.showResolved });
    const text = actionItemSelectionText(visible, _aiState.selected);
    if (bar) {
        bar.hidden = !text;
        const count = document.getElementById('aiBulkCount');
        if (count) count.textContent = text;
    }
    document.querySelectorAll('#actionItemsList [data-ai-select-all]').forEach(box => {
        const state = actionItemSectionSelectState(_aiSectionEntries(box.dataset.aiSelectAll), _aiState.selected);
        box.checked = state === 'all';
        box.indeterminate = state === 'some';
    });
}

// Run one bulk action on the selection: commit, reload, one Undo toast.
async function _aiRunBulk(status, days) {
    const ids = [..._aiState.selected];
    if (!ids.length) return;
    const opts = { days };
    if (status === 'checked') {
        const entries = _aiState.items.filter(i => _aiState.selected.has(i.id));
        const note = await noteDialog({
            title: 'Mark as checked',
            message: `${actionItemSelectionText(entries, _aiState.selected)}\n\nWhy are these fine? (optional, shown on each item and to the AI chat)`,
            placeholder: 'e.g. reviewed in the monthly close',
            confirmLabel: 'Mark checked',
        });
        if (note === null) return;
        if (note) opts.note = note;
    }
    let result;
    try {
        result = await applyActionItemBulk(window.apiClient, ids, status, opts);
    } catch (e) {
        notify('Could not save: ' + e.message, 'danger');
        return;
    }
    _aiState.selected = new Set();
    await loadActionItemsPage();
    _aiUndoToast(result);
}

// One toast for the whole batch, 10 s, with Undo that reopens every item it
// wrote. Hover or focus pauses the countdown, as for deletes.
const AI_BULK_UNDO_MS = 10000;
function _aiUndoToast(result) {
    let left = AI_BULK_UNDO_MS;
    let started = Date.now();
    let timer = null;
    let t = null;
    const stop = () => { if (timer) clearTimeout(timer); timer = null; };
    const run = () => { started = Date.now(); timer = setTimeout(() => t && t.close(), left); };
    t = actionToast({
        message: result.message,
        actionLabel: 'Undo',
        actionAriaLabel: `Undo: ${result.message.charAt(0).toLowerCase()}${result.message.slice(1)}`,
        durationMs: AI_BULK_UNDO_MS,
        onAction: async () => {
            stop();
            try {
                await result.undo();
                notify(actionItemBulkMessage('open', result.ids.length), 'success');
            } catch (e) {
                notify('Could not undo: ' + e.message, 'danger');
            }
            await loadActionItemsPage();
        },
        onDismiss: stop,
        onPause: () => { stop(); left = Math.max(0, left - (Date.now() - started)); t.countdown({ remaining: left, total: AI_BULK_UNDO_MS, paused: true }); },
        onResume: () => { if (timer) return; run(); t.countdown({ remaining: left, total: AI_BULK_UNDO_MS, paused: false }); },
    });
    // The shared toast shows a bin icon (it was made for deletes).
    const icon = t.el.querySelector('.bi-trash3');
    if (icon) icon.className = 'bi bi-check2-all text-body-secondary';
    run();
}

// One entry: a plain item card, or a group card that expands to its children.
function _aiEntryHtml(item) {
    if (!isActionGroup(item)) return _aiRowHtml(item, false);
    const open = _aiState.expanded.has(item.id);
    const count = item.count || item.children.length;
    const children = open
        ? `<div class="border-top px-2 pt-2">${item.children.map(c => _aiRowHtml(Object.assign({ status: 'open', ack: null }, c), true)).join('')}</div>`
        : '';
    return `
    <div class="card mb-2 ai-group" data-ai-group="${esc(item.id)}">
        ${_aiRowHtml(item, false, { count, open, wrap: false })}
        ${children}
    </div>`;
}

// Card (or, for a child, a slim row) with the follow-up buttons. For a group
// the Check/Snooze buttons carry the group id and act on every open child.
function _aiRowHtml(item, isChild, grp) {
    // Research-linked items carry the specific symbol in context — pass it
    // through as data-symbol so the nav click handler (createNavigationManager
    // in this file) can load it straight into the Workbench instead of
    // landing on a blank Research page.
    const sym = item.link_page === 'research' && item.context && item.context.symbol;
    const symAttr = sym ? ` data-symbol="${esc(sym)}"` : '';
    // Import-stale items carry enough context (which portfolio, since
    // what date) to jump straight to the right upload form pre-filled,
    // instead of leaving the user to figure out where/what to import.
    const imp = item.category === 'import' && item.context && item.context.portfolio_id != null
        ? item.context : null;
    const impAttr = imp
        ? ` data-portfolio-id="${esc(imp.portfolio_id)}" data-account-type="${esc(imp.account_type || 'brokerage')}"`
          + ` data-since-date="${esc(imp.since_date || '')}" data-portfolio-name="${esc(imp.portfolio_name || '')}"`
        : '';
    // Diagnostics items name the tab they live on (price / dq).
    const tabAttr = item.link_page === 'diagnostics' && item.context && item.context.tab
        ? ` data-diag-tab="${esc(item.context.tab)}"` : '';
    const resolved = item.status !== 'open';
    const ack = item.ack || {};
    const statusHtml = resolved
        ? ` ${pfmTag(ackLabel(ack), '', '', item.status === 'snoozed' ? 'bi-alarm' : 'bi-check2')}` : '';
    const noteHtml = ack.note ? `<div class="small text-muted"><i class="bi bi-chat-left-text me-1"></i>${esc(ack.note)}</div>` : '';
    const followUp = resolved
        ? `<button class="btn btn-sm btn-outline-secondary" data-ai-ack="open" data-ai-id="${esc(item.id)}" title="Reopen" aria-label="Reopen: ${esc(item.title)}"><i class="bi bi-arrow-counterclockwise"></i></button>`
        : `<button class="btn btn-sm btn-outline-secondary" data-ai-ack="checked" data-ai-id="${esc(item.id)}" title="${grp ? 'Mark all checked (looked at, fine)' : 'Mark checked (looked at, fine)'}"><i class="bi bi-check2"></i><span class="d-none d-md-inline ms-1">${grp ? 'Mark all checked' : 'Mark checked'}</span></button>
           <div class="btn-group btn-group-sm">
               <button class="btn btn-sm btn-outline-secondary dropdown-toggle" data-bs-toggle="dropdown" title="${grp ? 'Snooze all' : 'Snooze'}" aria-label="${grp ? 'Snooze all' : 'Snooze'}: ${esc(item.title)}"><i class="bi bi-alarm"></i></button>
               <ul class="dropdown-menu dropdown-menu-end">
                   <li><button type="button" class="dropdown-item" data-ai-ack="snoozed" data-ai-days="7" data-ai-id="${esc(item.id)}">Snooze ${grp ? 'all ' : ''}7 days</button></li>
                   <li><button type="button" class="dropdown-item" data-ai-ack="snoozed" data-ai-days="30" data-ai-id="${esc(item.id)}">Snooze ${grp ? 'all ' : ''}30 days</button></li>
               </ul>
           </div>`;
    const countBadge = grp
        ? `<span class="badge rounded-pill pfm-chip ms-1" title="${grp.count} items folded into this entry">${esc(grp.count)}</span>` : '';
    const toggle = grp
        ? `<button class="btn btn-sm btn-outline-secondary" data-ai-toggle="${esc(item.id)}" aria-expanded="${grp.open ? 'true' : 'false'}" title="${grp.open ? 'Hide the items' : 'Show the items'}"><i class="bi ${grp.open ? 'bi-chevron-up' : 'bi-chevron-down'}"></i><span class="ms-1">${grp.open ? 'Hide' : 'Show ' + esc(grp.count)}</span></button>` : '';
    const link = item.link_page
        ? `<a href="#" data-page="${esc(item.link_page)}"${symAttr}${impAttr}${tabAttr} class="btn btn-sm btn-outline-primary">Go to page</a>` : '';
    const chatBtn = grp ? '' : `<button class="btn btn-sm btn-outline-primary" data-ai-chat="${esc(item.id)}" title="Ask AI about this item" aria-label="Ask AI about: ${esc(item.title)}"><i class="bi bi-robot"></i></button>`;
    // Selection box for bulk follow-up: open top-level entries only (a
    // group's children follow their group).
    const select = !isChild && !resolved
        ? `<label class="pfm-check-hit ai-select"><input class="form-check-input" type="checkbox" data-ai-select="${esc(item.id)}"${_aiState.selected.has(item.id) ? ' checked' : ''} aria-label="Select: ${esc(item.title)}"></label>`
        : '';
    const inner = `
        <div class="${isChild ? 'py-2 border-bottom ' : 'card-body py-2 '}d-flex flex-wrap justify-content-between align-items-start gap-2">
            ${select}
            <div class="flex-grow-1" style="min-width:0;">
                <span class="badge ${ACTIONITEMS_SEVERITY_BADGE[item.severity] || 'pfm-chip pfm-tag'} me-2">${esc(actionItemSeverityLabel(item.severity))}</span>
                <span class="text-muted small">${esc(ACTIONITEMS_CATEGORY_LABELS[item.category] || sentenceCase(item.category))}</span>${countBadge}${statusHtml}
                <div class="fw-semibold text-break">${serverTextHtml(item.title)}</div>
                <div class="small text-muted text-break">${serverTextHtml(item.detail)}</div>
                ${noteHtml}
            </div>
            <div class="d-flex flex-wrap gap-1 ms-auto flex-shrink-0">
                ${link}
                ${chatBtn}
                ${toggle}
                ${followUp}
            </div>
        </div>`;
    if (isChild || (grp && grp.wrap === false)) return inner;
    return `<div class="card mb-2${resolved ? ' opacity-75' : ''}">${inner}</div>`;
}

// Writes the follow-up state for one item and re-renders.
window.setActionItemStatus = async function(id, status, opts) {
    const o = opts || {};
    const item = flattenActionGroups(_aiState.items).concat(_aiState.items).find(i => i.id === id);
    if (status === 'checked' && !o.skipNote) {
        const note = await noteDialog({
            title: 'Mark as checked',
            message: `${item ? item.title : id}\n\nWhy is this fine? (optional, shown on the item and to the AI chat)`,
            placeholder: 'e.g. verified against the broker statement',
            confirmLabel: 'Mark checked',
        });
        if (note === null) return;
        if (note) o.note = note;
    }
    try {
        // A group id acts on every open child on the server and stores
        // nothing under the group id, so reload instead of patching state.
        if (String(id).startsWith('group:')) {
            const resp = await window.apiClient.setActionItemStatus({ id, status, note: o.note, days: o.days, until: o.until });
            const n = (resp.children || []).length;
            notify(status === 'snoozed' ? `Snoozed ${n} items for ${o.days} days` : `Marked ${n} items as checked`, 'success');
            await loadActionItemsPage();
            return;
        }
        const ack = await setFindingStatus(id, status, o);
        // A child of a group is not in the folded list: reload so the group's
        // count and children are recomputed by the server.
        if (!_aiState.items.some(i => i.id === id)) {
            notify(status === 'open' ? 'Item reopened' : status === 'snoozed' ? `Snoozed for ${o.days} days` : 'Marked as checked', 'success');
            await loadActionItemsPage();
            return;
        }
        if (ack) _aiState.acks[id] = ack; else delete _aiState.acks[id];
        _aiState.items = annotateActionItems(_aiState.items, _aiState.acks);
        _renderActionItems();
        notify(status === 'open' ? 'Item reopened' : status === 'snoozed' ? `Snoozed for ${o.days} days` : 'Marked as checked', 'success');
    } catch (e) {
        notify('Could not save: ' + errText(e), 'danger');
    }
};

async function loadActionItemsPage() {
    const wrap = document.getElementById('actionItemsList');
    if (!wrap) return;

    const refreshBtn = document.getElementById('refreshActionItems');
    if (refreshBtn && !refreshBtn._wired) {
        refreshBtn._wired = true;
        refreshBtn.addEventListener('click', () => loadActionItemsPage());
    }
    const askBtn = document.getElementById('aiAskAi');
    if (askBtn && !askBtn._wired) {
        askBtn._wired = true;
        askBtn.addEventListener('click', () => {
            openChatWithContext(`Action items ${localIsoDay()}`, actionItemsChatPrompt(flattenActionGroups(_aiState.items)));
        });
    }
    const bar = document.getElementById('aiFilterBar');
    if (bar && !bar._wired) {
        bar._wired = true;
        bar.querySelectorAll('[data-ai-sev]').forEach(btn => {
            btn.addEventListener('click', () => {
                _aiState.severity = btn.dataset.aiSev;
                bar.querySelectorAll('[data-ai-sev]').forEach(b => b.classList.toggle('active', b === btn));
                _renderActionItems();
            });
        });
        const toggle = document.getElementById('aiShowResolved');
        if (toggle) {
            toggle.addEventListener('change', () => { _aiState.showResolved = toggle.checked; _renderActionItems(); });
        }
    }

    if (!wrap._selectWired) {
        wrap._selectWired = true;
        wrap.addEventListener('change', (e) => {
            const box = e.target.closest('[data-ai-select]');
            if (box) {
                if (box.checked) _aiState.selected.add(box.dataset.aiSelect);
                else _aiState.selected.delete(box.dataset.aiSelect);
                _syncAiBulkBar();
                return;
            }
            const all = e.target.closest('[data-ai-select-all]');
            if (all) {
                const ids = actionItemSelectableIds(_aiSectionEntries(all.dataset.aiSelectAll));
                ids.forEach(id => { if (all.checked) _aiState.selected.add(id); else _aiState.selected.delete(id); });
                wrap.querySelectorAll('[data-ai-select]').forEach(b => { b.checked = _aiState.selected.has(b.dataset.aiSelect); });
                _syncAiBulkBar();
            }
        });
        const bulk = document.getElementById('aiBulkBar');
        if (bulk) bulk.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-ai-bulk]');
            if (!btn) return;
            if (btn.dataset.aiBulk === 'clear') {
                _aiState.selected = new Set();
                wrap.querySelectorAll('[data-ai-select]').forEach(b => { b.checked = false; });
                _syncAiBulkBar();
                return;
            }
            _aiRunBulk(btn.dataset.aiBulk, btn.dataset.aiDays ? parseInt(btn.dataset.aiDays, 10) : undefined);
        });
    }
    if (!wrap._actionsWired) {
        wrap._actionsWired = true;
        wrap.addEventListener('click', (e) => {
            const ackBtn = e.target.closest('[data-ai-ack]');
            if (ackBtn) {
                const opts = {};
                if (ackBtn.dataset.aiAck === 'snoozed') opts.days = parseInt(ackBtn.dataset.aiDays, 10) || 30;
                window.setActionItemStatus(ackBtn.dataset.aiId, ackBtn.dataset.aiAck, opts);
                return;
            }
            const toggleBtn = e.target.closest('[data-ai-toggle]');
            if (toggleBtn) {
                const gid = toggleBtn.dataset.aiToggle;
                if (_aiState.expanded.has(gid)) _aiState.expanded.delete(gid); else _aiState.expanded.add(gid);
                _renderActionItems();
                return;
            }
            const chatBtn = e.target.closest('[data-ai-chat]');
            if (chatBtn) {
                const item = flattenActionGroups(_aiState.items).find(i => i.id === chatBtn.dataset.aiChat);
                if (item) openChatWithContext(`Action item: ${item.title.slice(0, 60)}`, actionItemChatPrompt(item));
            }
        });
    }

    wrap.innerHTML = '<div class="pfm-loading"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</div>';
    try {
        await migrateLocalDismissals();
        const [backendData, nwData, cfData] = await Promise.all([
            window.apiClient.getActionItems('all', { grouped: true }),
            window.apiClient.getNetworth(),
            window.apiClient.getCashflow(),
        ]);
        const nwResult = computeNetWorthChecklist(nwData.items, (cfData && cfData.items) || [], nwData.deposits, nwData.bank_accounts);
        _aiState.acks = backendData.acks || {};
        _aiState.items = annotateActionItems(mergeActionItems(backendData.items, nwResult, []), _aiState.acks);
        window._lastActionItems = { items: _aiState.items, acks: _aiState.acks };
        _renderActionItems();
    } catch (err) {
        wrap.innerHTML = cardErrorHtml('action items', err, () => loadActionItemsPage());
    }
}
window.loadActionItemsPage = loadActionItemsPage;

// ---------------------------------------------------------------------------
// History and deep links: every page has an address (?page=<name>, plus
// &tab=<pane id> for a Bootstrap tab), Back / Forward move between pages
// inside the app. The pure parts are parseLaunchParams / pageUrl /
// pageHistoryMode in pfm_core.js.
// ---------------------------------------------------------------------------
function pfmRecordPage(page, requested, tab) {
    let mode;
    try {
        mode = pageHistoryMode(parseLaunchParams(window.location.search).page, page, requested);
        if (mode === 'none') return;
        const url = pageUrl(page, tab, window.location.pathname);
        const state = { pfmPage: page, tab: tab || null };
        if (mode === 'push') window.history.pushState(state, '', url);
        else window.history.replaceState(state, '', url);
    } catch (e) { /* history unavailable (sandboxed frame): navigation still works */ }
}

// Show the Bootstrap tab whose pane id is `tabId` inside `page`. Returns
// false when the page has no such tab (or Bootstrap is not there).
function pfmShowTab(page, tabId) {
    if (!tabId || !PFM_TAB_ID_RE.test(tabId)) return false;
    const root = document.getElementById(page + 'Page');
    const btn = root && root.querySelector(`[data-bs-toggle="tab"][data-bs-target="#${tabId}"], [data-bs-toggle="tab"][href="#${tabId}"]`);
    if (!btn || !window.bootstrap || !bootstrap.Tab || !bootstrap.Tab.getOrCreateInstance) return false;
    try { bootstrap.Tab.getOrCreateInstance(btn).show(); return true; } catch (e) { return false; }
}
window.pfmShowTab = pfmShowTab;

// Back / Forward: show the page the entry names without pushing again.
if (typeof window.addEventListener === 'function') window.addEventListener('popstate', (e) => {
    const nav = window.navigationManager;
    if (!nav || !document.getElementById('appShell') || document.getElementById('appShell').style.display === 'none') return;
    const st = e.state || {};
    const launch = parseLaunchParams(window.location.search);
    const landing = (window.PREFS && window.PREFS.landingPage) || 'dashboard';
    let page = st.pfmPage || launch.page;
    if (!page || !document.getElementById(page + 'Page')) page = landing;
    if (typeof closeCommandPalette === 'function') closeCommandPalette();
    nav.showPage(page, { history: 'none' });
    const tab = st.tab || launch.tab;
    if (tab) pfmShowTab(page, tab);
});

// A tab shown inside the current page is written into its address entry
// (replace, not push: Back goes to the previous page, not the previous tab).
document.addEventListener('shown.bs.tab', (e) => {
    const nav = window.navigationManager;
    const btn = e.target;
    if (!nav || !btn || !btn.closest) return;
    const page = nav.currentPage;
    if (!btn.closest('#' + page + 'Page')) return;
    const tab = String(btn.getAttribute('data-bs-target') || btn.getAttribute('href') || '').replace(/^#/, '');
    if (!PFM_TAB_ID_RE.test(tab)) return;
    try {
        window.history.replaceState({ pfmPage: page, tab }, '', pageUrl(page, tab, window.location.pathname));
    } catch (err) { /* ignore */ }
});

// ---------------------------------------------------------------------------
// Scrolling tab strips: below 768px a .nav-tabs bar scrolls sideways on one
// line (Analytics has nine tabs). The active tab is scrolled into view when
// it is shown (click, deep link, Back / Forward) and when its page opens; an
// edge fade (data-fade, CSS) says more tabs are off-screen. Bootstrap's Tab
// sets the tablist / tab / tabpanel roles once an instance exists, so every
// strip gets its instances when first seen.
// ---------------------------------------------------------------------------

/**
 * Where to scroll a strip so the tab sits fully inside it with `pad` px to
 * spare (clear of the fade), or null when it already does. `tabLeft` is
 * measured from the start of the strip's scrolled content. Pure.
 */
function tabStripScrollTarget(m) {
    const pad = m.pad == null ? 36 : m.pad;
    const max = Math.max(0, m.scrollWidth - m.clientWidth);
    if (max <= 0) return null;
    let t = null;
    if (m.tabLeft - pad < m.scrollLeft) t = m.tabLeft - pad;
    else if (m.tabLeft + m.tabWidth + pad > m.scrollLeft + m.clientWidth) t = m.tabLeft + m.tabWidth + pad - m.clientWidth;
    if (t === null) return null;
    t = Math.min(max, Math.max(0, Math.round(t)));
    return Math.abs(t - m.scrollLeft) < 1 ? null : t;
}
window.tabStripScrollTarget = tabStripScrollTarget;

/** Which edges of a strip hide tabs: 'start', 'end', 'both' or ''. Pure. */
function tabStripFade(scrollLeft, clientWidth, scrollWidth) {
    const start = scrollLeft > 1;
    const end = scrollLeft + clientWidth < scrollWidth - 1;
    return start && end ? 'both' : start ? 'start' : end ? 'end' : '';
}
window.tabStripFade = tabStripFade;

function _pfmTabStripFadeSync(strip) {
    const f = tabStripFade(strip.scrollLeft, strip.clientWidth, strip.scrollWidth);
    if ((strip.dataset.fade || '') !== f) strip.dataset.fade = f;
}

// Bring the active tab of one strip into view; skipped while it is hidden.
function pfmSyncTabStrip(strip, smooth) {
    if (!strip || !strip.getBoundingClientRect || !strip.offsetParent) return;
    if (!strip.dataset.stripWired) {
        strip.dataset.stripWired = '1';
        strip.addEventListener('scroll', () => _pfmTabStripFadeSync(strip), { passive: true });
        if (window.bootstrap && bootstrap.Tab && bootstrap.Tab.getOrCreateInstance) {
            strip.querySelectorAll('[data-bs-toggle="tab"]').forEach(b => {
                try { bootstrap.Tab.getOrCreateInstance(b); } catch (e) { /* not a tab */ }
            });
        }
    }
    const active = strip.querySelector('.nav-link.active');
    if (active) {
        const sr = strip.getBoundingClientRect();
        const ar = active.getBoundingClientRect();
        const t = tabStripScrollTarget({
            scrollLeft: strip.scrollLeft, clientWidth: strip.clientWidth, scrollWidth: strip.scrollWidth,
            tabLeft: ar.left - sr.left + strip.scrollLeft, tabWidth: ar.width,
        });
        if (t !== null) {
            if (typeof strip.scrollTo === 'function') strip.scrollTo({ left: t, behavior: smooth ? pfmScrollBehavior() : 'auto' });
            else strip.scrollLeft = t;
        }
    }
    _pfmTabStripFadeSync(strip);
}
window.pfmSyncTabStrip = pfmSyncTabStrip;

// Every visible strip inside `root` (a page; the document by default).
function pfmSyncTabStrips(root) {
    const scope = root || document;
    if (!scope.querySelectorAll) return;
    scope.querySelectorAll('.nav-tabs').forEach(strip => pfmSyncTabStrip(strip, false));
}
window.pfmSyncTabStrips = pfmSyncTabStrips;

if (typeof document.addEventListener === 'function') document.addEventListener('shown.bs.tab', (e) => {
    const strip = e.target && e.target.closest && e.target.closest('.nav-tabs');
    if (strip) pfmSyncTabStrip(strip, true);
});
// A strip that changes size (the window resized, or it was hidden when its
// tab was shown, e.g. Budget's tabs before the budget loads) syncs again.
if (typeof ResizeObserver === 'function' && document.querySelectorAll) {
    const ro = new ResizeObserver(entries => entries.forEach(en => {
        if (en.contentRect && en.contentRect.width > 0) pfmSyncTabStrip(en.target, false);
    }));
    document.querySelectorAll('.nav-tabs').forEach(strip => ro.observe(strip));
}

// ---------------------------------------------------------------------------
// Navigation Manager
// ---------------------------------------------------------------------------
function createNavigationManager() {
    return {
        currentPage: 'dashboard',
        // opts.history: 'push' (default; skipped when the address already
        // names this page), 'replace' (first page after sign-in) or 'none'
        // (Back / Forward, which already moved the address).
        showPage: function(pageName, opts) {
            // A delete still waiting for its Undo is sent now: the next page
            // loads from the server and would show the row again.
            if (window.pfmDeletes) window.pfmDeletes.flush();
            // Unsaved typing in a form on this page: ask before leaving it.
            // Back / Forward already moved the address; put it back on "stay".
            const curPageEl = document.getElementById(this.currentPage + 'Page');
            if (!(opts && opts.force) && pageName !== this.currentPage && curPageEl && pfmDirtyForms(curPageEl).length) {
                pfmConfirmLeave(curPageEl).then(ok => {
                    if (ok) this.showPage(pageName, Object.assign({}, opts, { force: true }));
                    else if (opts && opts.history === 'none') pfmRecordPage(this.currentPage, 'push');
                });
                return;
            }
            const pages = ['dashboardPage', 'assetsPage', 'transactionsPage', 'analyticsPage', 'watchlistPage', 'goalsPage', 'researchPage', 'chatPage', 'importexportPage', 'portfoliosPage', 'forecastPage', 'helpPage', 'versionPage', 'aboutPage', 'resourcesPage', 'networthPage', 'diagnosticsPage', 'actionitemsPage', 'spendingPage', 'budgetPage', 'decisionsPage', 'reportsPage', 'loansPage'];
            pages.forEach(pageId => {
                const page = document.getElementById(pageId);
                if (page) page.style.display = 'none';
            });

            const targetPage = document.getElementById(pageName + 'Page');
            if (targetPage) {
                targetPage.style.display = 'block';
                // Address and current page first: a tab the loader shows
                // records itself against this page, not the previous one.
                this.currentPage = pageName;
                pfmRecordPage(pageName, opts && opts.history, opts && opts.tab);
                this.loadPageData(pageName);
                // A tab left active on the last visit may sit off-screen.
                pfmSyncTabStrips(targetPage);
            }

            // Clear active state on all nav links (sidebar + offcanvas) and set
            // it on every link for this page (there are two copies of each).
            // Only target data-page links, NOT Bootstrap tab buttons (also .nav-link).
            document.querySelectorAll('[data-page]').forEach(
                link => link.classList.remove('active')
            );
            document.querySelectorAll(`[data-page="${pageName}"]`).forEach(
                link => link.classList.add('active')
            );
            // Make sure the active item's section is expanded so it's visible.
            if (typeof expandNavSectionFor === 'function') expandNavSectionFor(pageName);

            // Update mobile topbar to show the current page name.
            const PAGE_TITLES = {
                dashboard: 'Dashboard', assets: 'Assets', transactions: 'Transactions',
                analytics: 'Analytics', watchlist: 'Watchlist',
                goals: 'Goals', research: 'Research', chat: 'AI Chat',
                importexport: 'Import / Export', portfolios: 'Brokers',
                forecast: 'Wealth Simulator', help: 'Help & Guide',
                version: "What's New", about: 'About', resources: 'Resources',
                networth: 'Net Worth', diagnostics: 'Diagnostics',
                actionitems: 'Action Items', spending: 'Spending',
                budget: 'Budget', decisions: 'Decisions', reports: 'Reports',
                loans: 'Loans & Mortgage',
            };
            const titleEl = document.getElementById('mobilePageTitle');
            if (titleEl) titleEl.textContent = PAGE_TITLES[pageName] || pageName;
            // Screen readers hear the page change; the tab title names it too.
            const pageTitle = PAGE_TITLES[pageName] || pageName;
            const live = document.getElementById('pfmLiveRegion');
            if (live) live.textContent = pageTitle;
            document.title = pageTitle + ' · Portfolio Management';

            this.currentPage = pageName;
        },

        loadPageData: function(pageName) {
            if (window.apiClient && window.apiClient.clearGetCache) window.apiClient.clearGetCache();
            switch(pageName) {
                case 'dashboard':    window.pageManager.loadDashboardPage(); break;
                case 'assets':       window.pageManager.loadAssetsPage(); break;
                case 'transactions': window.pageManager.loadTransactionsPage(); break;
                case 'analytics':    window.pageManager.loadAnalyticsPage(); break;
                case 'watchlist':    window.pageManager.loadWatchlistPage(); break;
                case 'goals':        window.pageManager.loadGoalsPage(); break;
                case 'decisions':    window.pageManager.loadDecisionsPage(); break;
                case 'chat':         if (window.chatPageHandlePendingContext) window.chatPageHandlePendingContext(); if (window.fitChatPanelSoon) window.fitChatPanelSoon(); break;
                case 'importexport': if (window.loadImportExportPage) window.loadImportExportPage(); break;
                case 'portfolios':   window.pageManager.loadPortfoliosPage(); break;
                case 'research':     if (window.loadResearchPage) window.loadResearchPage(); break;
                case 'forecast':     if (window._fcOpenPage) window._fcOpenPage(); else if (window._fcLoadStartValue) window._fcLoadStartValue(); if (window._fcLoadGoals) window._fcLoadGoals(); if (window._fcLoadScenarios) window._fcLoadScenarios(); break;
                case 'help':         if (window.renderHelpPage) window.renderHelpPage(); break;
                case 'version':      break;
                case 'about':        break;
                case 'resources':    if (window.renderResourcesPage) window.renderResourcesPage(); break;
                case 'networth':     if (window.loadNetworthPage) window.loadNetworthPage(); break;
                case 'loans':        if (window.loadLoansPage) window.loadLoansPage(); break;
                case 'diagnostics':  if (window.loadDiagnosticsPage) window.loadDiagnosticsPage(); break;
                case 'actionitems':  if (window.loadActionItemsPage) window.loadActionItemsPage(); break;
                case 'spending':     if (window.loadSpendingPage) window.loadSpendingPage(); break;
                case 'budget':       if (window.loadBudgetPage) window.loadBudgetPage(); break;
                case 'reports':      if (window.loadReportsPage) window.loadReportsPage(); break;
            }
        },

        setupNavigation: function() {
            document.addEventListener('click', (e) => {
                const navLink = e.target.closest('[data-page]');
                if (navLink) {
                    e.preventDefault();
                    const page = navLink.dataset.page;
                    // Action Items' stale-import alerts carry which account
                    // and since-what-date to upload — stash it so the Import
                    // page (loaded synchronously inside showPage below) can
                    // pre-select the right form instead of leaving the user
                    // to hunt for the right broker/portfolio themselves.
                    if (page === 'importexport' && navLink.dataset.portfolioId) {
                        window._pendingImportFocus = {
                            portfolioId: navLink.dataset.portfolioId,
                            accountType: navLink.dataset.accountType || 'brokerage',
                            sinceDate: navLink.dataset.sinceDate || '',
                            portfolioName: navLink.dataset.portfolioName || '',
                        };
                    }
                    // Diagnostics items name their tab (price / dq / logs);
                    // loadDiagnosticsPage restores the last tab from this key.
                    if (page === 'diagnostics' && navLink.dataset.diagTab) {
                        try { localStorage.setItem('pfmDiagTab', navLink.dataset.diagTab); } catch (err) { /* ignore */ }
                    }
                    if (page === 'research' && window.resetResearchScorecard) window.resetResearchScorecard();
                    this.showPage(page);
                    // Action Items' research-linked alerts carry the specific
                    // symbol (data-symbol) — load it straight into the Workbench
                    // instead of leaving the Research page blank. Same load
                    // sequence the Compare table's row-click already uses.
                    const sym = navLink.dataset.symbol;
                    if (sym && page === 'research') {
                        const tab = document.querySelector('#researchTabs [data-rtab="workbench"]');
                        if (tab) tab.click();
                        const tickerInput = document.getElementById('researchTicker');
                        const loadBtn = document.getElementById('researchLoadBtn');
                        if (tickerInput && loadBtn) {
                            tickerInput.value = sym;
                            loadBtn.click();
                        }
                    }
                }
            });
        }
    };
}

// ---------------------------------------------------------------------------
// Share target: a statement file shared to the installed app
// ---------------------------------------------------------------------------
// Same names as in sw.js, which parks the shared file here.
const SHARE_CACHE = 'pfm-share';
const SHARE_KEY = '/_shared-file';

// Take the parked file out of the cache (it is removed at once, so it is
// imported at most once). Null when there is none.
async function takeSharedFile() {
    if (!window.caches) return null;
    const cache = await window.caches.open(SHARE_CACHE);
    const resp = await cache.match(SHARE_KEY);
    if (!resp) return null;
    await cache.delete(SHARE_KEY);
    const blob = await resp.blob();
    let name = 'shared-file';
    try {
        name = decodeURIComponent(resp.headers.get('X-Share-Name') || name);
    } catch (e) { /* keep the fallback name */ }
    return {
        file: new File([blob], name, { type: blob.type }),
        count: parseInt(resp.headers.get('X-Share-Count'), 10) || 1,
    };
}

function _shareAccountSelectHtml(portfolios, chosenId) {
    const opts = type => portfolios
        .filter(p => (p.account_type === 'bank') === (type === 'bank'))
        .sort((a, b) => String(a.name).localeCompare(String(b.name)))
        .map(p => `<option value="${esc(String(p.id))}"${p.id === chosenId ? ' selected' : ''}>${esc(p.name)}</option>`)
        .join('');
    const bank = opts('bank');
    const broker = opts('brokerage');
    return `
        <label for="pfmShareAccount" class="form-label small mt-3 mb-1">Account</label>
        <select class="form-select" id="pfmShareAccount">
            <option value="">Choose the account…</option>
            ${bank ? `<optgroup label="Bank accounts">${bank}</optgroup>` : ''}
            ${broker ? `<optgroup label="Brokers">${broker}</optgroup>` : ''}
        </select>
        <div class="form-text">Rows already stored are skipped. If the file cannot be read, nothing is saved.</div>`;
}

// Ask which account the shared file belongs to and import it in one call.
// A failed import (wrong account, unknown format) asks again with the same file.
async function handleSharedLaunch(kind) {
    if (kind !== 'file') {
        notify(kind === 'none'
            ? 'The share contained no file.'
            : 'The shared file could not be received. Open PFM once, then share it again.', 'warning');
        return;
    }
    let shared = null;
    try {
        shared = await takeSharedFile();
    } catch (e) {
        notify('The shared file could not be read: ' + errText(e), 'danger');
        return;
    }
    if (!shared) return;
    const file = shared.file;
    const portfolios = await window.apiClient.getPortfolios();
    if (!portfolios.length) {
        notify('Create an account on the Brokers page first, then share the file again.', 'warning');
        return;
    }
    let chosen = guessShareAccount(file.name, portfolios);
    const kb = Math.max(1, Math.round(file.size / 1024));
    const extra = shared.count > 1 ? `\nOnly the first of the ${shared.count} shared files is imported.` : '';
    for (;;) {
        const ok = await confirmDialog({
            title: 'Import shared file',
            message: `${file.name} (${Fmt.num(kb, 0)} kB)${extra}`,
            detailHtml: _shareAccountSelectHtml(portfolios, chosen),
            confirmLabel: 'Import',
        });
        if (!ok) return;
        const sel = document.getElementById('pfmShareAccount');
        chosen = sel && sel.value ? parseInt(sel.value, 10) : null;
        const account = portfolios.find(p => p.id === chosen);
        if (!account) {
            notify('Choose the account this file belongs to.', 'warning');
            continue;
        }
        notify(`Importing ${file.name} into ${account.name}…`, 'info');
        try {
            const res = await window.apiClient.importStatementFile(account, file);
            const model = shareImportResultModel(account, res);
            const target = account.account_type === 'bank' ? 'spending' : 'transactions';
            model.actions = [{
                label: account.account_type === 'bank' ? 'Open Spending' : 'View transactions',
                onClick: () => window.navigationManager.showPage(target),
            }];
            addUndoImportAction(model, res && res.undo);
            showResultDialog(model);
            // The page underneath shows figures from before the import.
            window.navigationManager.showPage(window.navigationManager.currentPage);
            return;
        } catch (err) {
            notify('Import failed: ' + errText(err), 'danger');
        }
    }
}
window.handleSharedLaunch = handleSharedLaunch;

// ---------------------------------------------------------------------------
// Auth Manager
// ---------------------------------------------------------------------------
function createAuthManager() {
    return {
        isAuthenticated: false,
        showLoginModal: function() {
            const modal = document.getElementById('loginModal');
            if (modal && typeof bootstrap !== 'undefined') {
                // One instance however often it is asked for (startup and the
                // global 401 handler can both call this).
                const modalInstance = bootstrap.Modal.getOrCreateInstance(modal);
                modalInstance.show();
            }
        },
        hideLoginModal: function() {
            const modal = document.getElementById('loginModal');
            if (modal && typeof bootstrap !== 'undefined') {
                const modalInstance = bootstrap.Modal.getInstance(modal);
                if (modalInstance) modalInstance.hide();
            }
        },
        showDashboard: function() {
            // The key is good: setups that call the API run now (pfmWhenReady).
            pfmMarkReady();
            // Only toggle the shell — sidebar/topbar visibility is CSS/media-query
            // controlled, so we must NOT set inline display on #mainNav (it would
            // override the mobile media query that hides the desktop sidebar).
            const shell = document.getElementById('appShell');
            if (shell) {
                shell.style.display = "";
            } else {
                // Legacy fallback for pre-redesign markup
                const nav = document.getElementById("mainNav");
                const content = document.getElementById("mainContent");
                if (nav) nav.style.display = "block";
                if (content) content.style.display = "block";
            }
            // A manifest shortcut (?page=) or a shared file (?shared=) decides
            // the first page; the flags are then dropped from the address so a
            // reload does not repeat them.
            // The address is then rewritten (replaceState) to name the page
            // shown, so a reload or a copied link opens the same page and tab;
            // ?shared= is dropped so a reload does not import again.
            const launch = parseLaunchParams(window.location.search);
            const landing = (window.PREFS && window.PREFS.landingPage) || 'dashboard';
            const page = launch.page && document.getElementById(launch.page + 'Page') ? launch.page : landing;
            const tab = page === launch.page ? launch.tab : null;
            window.navigationManager.showPage(page, { history: 'replace', tab });
            if (tab) pfmShowTab(page, tab);
            this.isAuthenticated = true;
            if (launch.shared) handleSharedLaunch(launch.shared);
        },
        setupLogout: function() {
            // Wire both the desktop and mobile-offcanvas logout buttons
            const buttons = [
                document.getElementById('logoutBtn'),
                document.getElementById('logoutBtnOffcanvas'),
            ].filter(Boolean);
            buttons.forEach((btn) => {
                btn.addEventListener('click', (e) => {
                    e.preventDefault();
                    window.apiClient.clearApiKey();
                    this.isAuthenticated = false;
                    const shell = document.getElementById('appShell');
                    if (shell) {
                        shell.style.display = 'none';
                    } else {
                        const nav = document.getElementById('mainNav');
                        const content = document.getElementById('mainContent');
                        if (nav) nav.style.display = 'none';
                        if (content) content.style.display = 'none';
                    }
                    this.showLoginModal();
                });
            });
        },

        setupLoginForm: function() {
            const form = document.getElementById('loginForm');
            if (!form) return;

            const toggleBtn = document.getElementById('toggleApiKey');
            if (toggleBtn) {
                toggleBtn.addEventListener('click', () => {
                    const input = document.getElementById('apiKey');
                    const icon = toggleBtn.querySelector('i');
                    const isPassword = input.getAttribute('type') !== 'text';
                    input.setAttribute('type', isPassword ? 'text' : 'password');
                    icon.className = isPassword ? 'bi bi-eye-slash' : 'bi bi-eye';
                });
            }

            form.addEventListener('submit', async (e) => {
                e.preventDefault();
                const input = document.getElementById('apiKey');
                const errEl = document.getElementById('apiKeyError');
                const apiKey = input.value.trim();
                if (errEl) errEl.textContent = '';

                if (!apiKey) {
                    if (errEl) errEl.textContent = 'Please enter an API key.';
                    return;
                }

                // Same reading as startup: only 401/403 means a wrong key.
                const result = await window.apiClient.checkApiKey(apiKey);
                const action = startupAuthAction(result);
                if (action === 'enter') {
                    window.apiClient.setApiKey(apiKey);
                    this.hideLoginModal();
                    this.showDashboard();
                } else if (action === 'login') {
                    if (errEl) errEl.textContent = 'Invalid API key. Please try again.';
                } else if (errEl) {
                    errEl.textContent = `Can't reach the server. ${startupErrorText(result)}`;
                }
            });

            // Shared helper: take an API key, persist it, enter the app
            const self = this;
            async function enterWithKey(key) {
                window.apiClient.setApiKey(key);
                localStorage.setItem('apiKey', key);
                self.hideLoginModal();
                self.showDashboard();
            }

            // Username + password login
            const pwForm = document.getElementById('passwordLoginForm');
            if (pwForm) {
                pwForm.addEventListener('submit', async (e) => {
                    e.preventDefault();
                    const errEl = document.getElementById('passwordLoginError');
                    errEl.textContent = '';
                    const u = document.getElementById('loginUsername').value.trim();
                    const p = document.getElementById('loginPassword').value;
                    try {
                        const key = await window.apiClient.loginWithPassword(u, p);
                        await enterWithKey(key);
                    } catch (err) {
                        errEl.textContent = err.message;
                    }
                });
            }

            // First-time account creation → auto sign-in
            const regForm = document.getElementById('registerForm');
            if (regForm) {
                regForm.addEventListener('submit', async (e) => {
                    e.preventDefault();
                    const errEl = document.getElementById('registerError');
                    errEl.textContent = '';
                    const u = document.getElementById('regUsername').value.trim();
                    const email = document.getElementById('regEmail').value.trim();
                    const p = document.getElementById('regPassword').value;
                    try {
                        await window.apiClient.registerUser(u, email, p);
                        const key = await window.apiClient.loginWithPassword(u, p);
                        await enterWithKey(key);
                    } catch (err) {
                        errEl.textContent = err.message;
                    }
                });
            }
        }
    };
}

// ---------------------------------------------------------------------------
// Chat page
// ---------------------------------------------------------------------------

// Pure helpers (window-exported for the DOM-free tests)

// Enter (and Ctrl/Cmd+Enter) sends; Shift+Enter inserts a newline. Never
// while an IME is composing (Enter then confirms the candidate). On a touch
// screen (coarse: true) Enter stays a newline, as phone keyboards expect, and
// the send button sends; Ctrl/Cmd+Enter still works from a tablet keyboard.
function chatIsSendKey(e, coarse = false) {
    if (!e || e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return false;
    if (e.ctrlKey || e.metaKey) return true;
    if (coarse) return false;
    return !e.shiftKey && !e.altKey;
}

// The chat panel's height in px: from its top to the bottom of the visible
// viewport, less the page's own bottom padding. Measured, because CSS viewport
// units and a fixed top-bar height do not hold on every phone browser (the
// panel then stops short of the bottom). null = nothing usable to measure, so
// the CSS height stays. Pure.
function chatPanelHeight({ viewportH, panelTop, bottomGap = 0, min = 0 } = {}) {
    const vh = Number(viewportH);
    const top = Number(panelTop);
    if (!(vh > 0) || !Number.isFinite(top)) return null;
    return Math.max(Math.floor(vh - top - (Number(bottomGap) || 0)), Number(min) || 0);
}
window.chatPanelHeight = chatPanelHeight;

// Size the chat panel to the screen it is actually on. Runs when the page
// opens and whenever the viewport changes (rotation, a browser toolbar
// showing or hiding, a window resize).
function fitChatPanel() {
    const page = document.getElementById('chatPage');
    const panel = page && page.querySelector('.chat-panel');
    if (!panel || !panel.getClientRects().length) return;
    const content = page.closest('.app-content');
    // What the page keeps free under the panel: the content padding, which
    // the phone layout cancels with a negative page margin.
    const gap = Math.max(0,
        (content ? parseFloat(getComputedStyle(content).paddingBottom) || 0 : 0)
        + (parseFloat(getComputedStyle(page).marginBottom) || 0));
    const phone = window.matchMedia('(max-width: 575.98px)').matches;
    const h = chatPanelHeight({
        viewportH: window.innerHeight,
        panelTop: panel.getBoundingClientRect().top + window.scrollY,
        bottomGap: gap,
        min: phone ? 300 : 420,
    });
    if (h) panel.style.height = h + 'px';
}
window.fitChatPanel = fitChatPanel;

// After the page's fade-in (it shifts the panel by a few px while it runs).
function fitChatPanelSoon() {
    requestAnimationFrame(fitChatPanel);
    setTimeout(fitChatPanel, 350);
}
window.fitChatPanelSoon = fitChatPanelSoon;

// Plain words for the model tiers; the exact model goes in a tooltip only.
const CHAT_TIER_LABELS = { fast: 'Quick', main: 'Standard', heavy: 'Thorough' };

// Tier word for a tier id, or guessed from a model slug (older messages
// stored only the model). '' when nothing fits.
function chatTierLabel(tier, model) {
    if (tier && CHAT_TIER_LABELS[tier]) return CHAT_TIER_LABELS[tier];
    const m = String(model || '').toLowerCase();
    if (m.includes('haiku')) return CHAT_TIER_LABELS.fast;
    if (m.includes('sonnet')) return CHAT_TIER_LABELS.main;
    if (m.includes('opus')) return CHAT_TIER_LABELS.heavy;
    return '';
}

// "Used 2 tools" chip with the calls the model made (name, arguments, ms).
function chatToolsHtml(tools) {
    if (!Array.isArray(tools) || !tools.length) return '';
    const names = [...new Set(tools.map(t => t.name))].join(', ');
    const items = tools.map(t => {
        const args = t.arguments && Object.keys(t.arguments).length ? JSON.stringify(t.arguments) : '';
        const ms = typeof t.ms === 'number' ? `<span class="text-muted">${t.ms} ms</span>` : '';
        const bad = t.ok === false ? '<span class="text-danger">failed</span>' : '';
        return `<li><i class="bi bi-tools"></i><code>${esc(t.name)}</code>${args ? `<code>${esc(args)}</code>` : ''}${ms}${bad}</li>`;
    }).join('');
    return `<details class="chat-tools"><summary><i class="bi bi-tools"></i>Used ${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}: ${esc(names)}</summary><ul class="chat-tools-list">${items}</ul></details>`;
}

// Thread as Markdown: a heading, then one section per turn.
function chatSessionToMarkdown(name, messages) {
    const lines = [`# ${name || 'Chat'}`, ''];
    (messages || []).forEach(m => {
        const who = m.role === 'user' ? 'You' : 'Assistant';
        const when = m.ts ? ` — ${Fmt.date(m.ts)}` : '';
        const model = m.role !== 'user' && m.model ? ` (${m.model})` : '';
        const content = m.role === 'user' ? chatDisplayText(m.content) : String(m.content || '');
        lines.push(`## ${who}${model}${when}`, '', content.trim(), '');
        const sources = chatSourcesMarkdown(m.sources);
        if (sources) lines.push(sources);
        const tools = Array.isArray(m.tools_used) ? m.tools_used : [];
        if (tools.length) {
            lines.push(`_Tools used: ${tools.map(t => t.name).join(', ')}_`, '');
        }
    });
    return lines.join('\n');
}

// Markdown to HTML for an export, with each ```chart block embedded as a PNG
// <img> when one is known, else as a <pre> of its JSON. images is an array
// (charts in document order, which is how a thread is exported) or an object
// keyed by the chart's JSON (how a single report is exported); counter, when
// given, carries the array position across several calls.
function chatMarkdownToExportHtml(text, images, counter) {
    const pos = counter || { i: 0 };
    const render = (spec, json) => {
        const idx = pos.i++;
        const src = Array.isArray(images) ? images[idx] : (images ? images[json] : '');
        if (typeof src === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(src)) {
            return `<figure class="chart"><img src="${src}" alt="${esc(spec.title || 'Chart')}"></figure>`;
        }
        return `<pre><code>${esc(json)}</code></pre>`;
    };
    if (typeof marked !== 'undefined' && marked && marked.parse) {
        return safeMarkdownHtml(marked.parse(chatPrepareCharts(text, render), { breaks: true }), text || '');
    }
    return `<p style="white-space:pre-wrap;margin:0">${esc(text || '')}</p>`;
}

// A self-contained page around some body HTML (chat export, report export).
function chatExportPage(title, bodyHtml) {
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title || 'Chat')}</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;color:#1e293b;line-height:1.5}
h1{font-size:1.4rem;margin-bottom:1.5rem}
.turn{margin:0 0 1rem;display:flex;flex-direction:column}
.turn.user{align-items:flex-end}
.meta{font-size:.72rem;color:#64748b;margin-bottom:.2rem}
.bubble{padding:.6rem .9rem;border-radius:1rem;max-width:85%;border:1px solid #e2e8f0;background:#fff}
.turn.user .bubble{background:#0d6efd;color:#fff;border-color:#0d6efd}
.tools{font-size:.72rem;color:#64748b;margin-top:.2rem}
.chat-sources{font-size:.8rem;margin-top:.4rem}.chat-sources ol{margin:.2rem 0 0;padding-left:1.2rem}.chat-sources-label{font-weight:600}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #e2e8f0;padding:.2rem .4rem}
figure.chart{margin:.6rem 0}figure.chart img{max-width:100%;height:auto}
pre{background:#f1f5f9;padding:.5rem;border-radius:.4rem;overflow-x:auto}code{background:#f1f5f9;padding:0 .25rem;border-radius:.25rem}
@media print{body{margin:0}.bubble{max-width:100%}figure.chart{break-inside:avoid}}
</style></head><body>
<h1>${esc(title || 'Chat')}</h1>
${bodyHtml}
</body></html>`;
}

// Thread as a self-contained web page (also what the print/PDF export shows).
// chartImages: optional PNG data URLs of the thread's charts in order.
function chatSessionToHtml(name, messages, chartImages) {
    const counter = { i: 0 };
    const render = (m) => {
        if (m.role === 'user') return `<p style="white-space:pre-wrap;margin:0">${esc(chatDisplayText(m.content))}</p>`;
        return chatMarkdownToExportHtml(String(m.content || ''), chartImages, counter) + chatSourcesHtml(m.sources);
    };
    const turns = (messages || []).map(m => {
        const user = m.role === 'user';
        const meta = [user ? 'You' : 'Assistant', !user && m.model ? m.model : '', m.ts ? Fmt.date(m.ts) : '']
            .filter(Boolean).map(esc).join(' · ');
        const tools = Array.isArray(m.tools_used) && m.tools_used.length
            ? `<div class="tools">Tools used: ${esc(m.tools_used.map(t => t.name).join(', '))}</div>` : '';
        return `<section class="turn ${user ? 'user' : 'assistant'}"><div class="meta">${meta}</div><div class="bubble">${render(m)}</div>${tools}</section>`;
    }).join('\n');
    return chatExportPage(name, turns);
}

window.chatMarkdownToExportHtml = chatMarkdownToExportHtml;
window.chatExportPage = chatExportPage;

// ── Charts in chat ─────────────────────────────────────────────────────
// The model may answer with a fenced ```chart block holding JSON:
// {type: bar|hbar|line|area|pie|combo|waterfall, labels[], series[{name,data[],
// kind?,axis?}], title?, currency?, stacked?, unit?, x_title?, y_title?,
// right_unit?, totals?}.
// chatChartSpec returns a validated, colour-free spec or null (never throws).
const CHAT_CHART_MAX_LABELS = 60;
const CHAT_CHART_MAX_SERIES = 6;
const CHAT_CHART_TYPES = ['bar', 'hbar', 'line', 'area', 'pie', 'combo', 'waterfall'];
const CHAT_CHART_STACKABLE = ['bar', 'hbar', 'area'];

// A short plain string option ('' when absent or not a string).
function _chatChartText(v, max) {
    return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function chatChartSpec(raw) {
    let o = raw;
    if (typeof raw === 'string') {
        try { o = JSON.parse(raw); } catch (e) { return null; }
    }
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    if (!CHAT_CHART_TYPES.includes(o.type)) return null;
    if (!Array.isArray(o.labels) || !o.labels.length || o.labels.length > CHAT_CHART_MAX_LABELS) return null;
    if (!Array.isArray(o.series) || !o.series.length || o.series.length > CHAT_CHART_MAX_SERIES) return null;
    const labels = o.labels.map(l => String(l));
    const series = [];
    for (const s of o.series) {
        if (!s || typeof s !== 'object' || !Array.isArray(s.data) || s.data.length !== labels.length) return null;
        if (!s.data.every(v => typeof v === 'number' && Number.isFinite(v))) return null;
        const item = { name: String(s.name == null ? '' : s.name), data: s.data.slice() };
        if (o.type === 'combo') {
            // An unknown kind or axis falls back to the default (bar, left).
            item.kind = s.kind === 'line' ? 'line' : 'bar';
            item.axis = s.axis === 'right' ? 'right' : 'left';
        }
        series.push(item);
    }
    const currency = typeof o.currency === 'string' && /^[A-Za-z]{3}$/.test(o.currency) ? o.currency.toUpperCase() : 'EUR';
    // A pie and a waterfall show the first series only.
    const single = o.type === 'pie' || o.type === 'waterfall';
    let totals = [];
    if (o.type === 'waterfall' && Array.isArray(o.totals)) {
        totals = [...new Set(o.totals.filter(i => Number.isInteger(i) && i >= 0 && i < labels.length))].sort((a, b) => a - b);
    }
    return {
        type: o.type,
        title: o.title == null ? '' : String(o.title).slice(0, 120),
        labels,
        series: single ? series.slice(0, 1) : series,
        currency,
        stacked: CHAT_CHART_STACKABLE.includes(o.type) && o.stacked === true,
        unit: _chatChartText(o.unit, 24),
        x_title: _chatChartText(o.x_title, 80),
        y_title: _chatChartText(o.y_title, 80),
        right_unit: _chatChartText(o.right_unit, 24),
        totals,
    };
}

// Bars of a waterfall: deltas float from the running sum; a total bar is drawn
// from zero and shows the running sum (its own value only seeds index 0).
function chatWaterfallPoints(spec) {
    const data = spec.series[0].data;
    const totals = new Set(spec.totals || []);
    let running = 0;
    return data.map((v, i) => {
        if (totals.has(i)) {
            if (i === 0) running = v;
            return { start: 0, end: running, value: running, total: true };
        }
        const start = running;
        running += v;
        return { start, end: running, value: v, total: false };
    });
}

// "#rrggbb" or "rgb(r, g, b)" with an alpha; anything else is returned as is.
function chatColourAlpha(c, alpha) {
    const s = String(c || '').trim();
    let m = /^#([0-9a-f]{6})$/i.exec(s);
    if (m) {
        const n = parseInt(m[1], 16);
        return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
    }
    m = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(s);
    return m ? `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${alpha})` : s;
}

// How a value is written: money by default, a plain number plus the unit when
// the spec has one ("%" sticks to the number, other units follow a space).
// right axis values of a combo chart use right_unit and are never money.
function chatChartFormatter(spec, fmtMoney, right) {
    const money = fmtMoney || ((v, c) => Fmt.money(v, c, 2));
    const unit = right ? spec.right_unit : spec.unit;
    if (!unit && !right) return v => money(v, spec.currency);
    const num = v => (Math.round(v * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
    return v => `${num(v)}${unit === '%' ? '%' : (unit ? ' ' + unit : '')}`;
}

// Chart.js config for a spec; colour(i) gives the i-th series/slice colour.
// extras: {fmtTokens: {good, bad, neutral}, onPick(labelIndex, seriesIndex)}.
function chatChartConfig(spec, colour, fmtMoney, extras) {
    const ex = extras || {};
    const tokens = ex.tokens || {};
    const fmtLeft = chatChartFormatter(spec, fmtMoney, false);
    const fmtRight = chatChartFormatter(spec, fmtMoney, true);
    const pie = spec.type === 'pie';
    const hbar = spec.type === 'hbar';
    const waterfall = spec.type === 'waterfall';
    const combo = spec.type === 'combo';
    const area = spec.type === 'area';
    const usesRight = combo && spec.series.some(s => s.axis === 'right');
    const fmtFor = s => (combo && s.axis === 'right') ? fmtRight : fmtLeft;

    let datasets;
    let points = null;
    if (waterfall) {
        points = chatWaterfallPoints(spec);
        const colours = points.map(p => p.total ? (tokens.neutral || colour(2)) : (p.value >= 0 ? (tokens.good || colour(0)) : (tokens.bad || colour(1))));
        datasets = [{ label: spec.series[0].name, data: points.map(p => [p.start, p.end]),
                      backgroundColor: colours, borderColor: colours, borderWidth: 0 }];
    } else {
        datasets = spec.series.map((s, i) => {
            if (pie) {
                return { label: s.name, data: s.data, backgroundColor: spec.labels.map((_, j) => colour(j)),
                         borderColor: 'transparent', borderWidth: 0 };
            }
            const c = colour(i);
            const asLine = spec.type === 'line' || area || (combo && s.kind === 'line');
            const base = asLine
                ? { label: s.name, data: s.data, borderColor: c, borderWidth: 2, pointRadius: 2, tension: 0.2,
                    backgroundColor: area ? chatColourAlpha(c, 0.35) : 'transparent', fill: area }
                : { label: s.name, data: s.data, backgroundColor: c, borderColor: c, borderWidth: 0 };
            if (combo) {
                base.type = asLine ? 'line' : 'bar';
                base.yAxisID = s.axis === 'right' ? 'y1' : 'y';
                // Lines are drawn on top of the bars.
                base.order = asLine ? 0 : 1;
            }
            return base;
        });
    }

    const options = {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
            legend: { display: !waterfall && (pie || spec.series.length > 1), position: 'bottom' },
            title: { display: !!spec.title, text: spec.title },
            tooltip: { callbacks: { label: item => {
                if (waterfall) {
                    const p = points[item.dataIndex];
                    return ` ${p.total ? '' : (p.value > 0 ? '+' : '')}${fmtLeft(p.value)}`;
                }
                const s = spec.series[item.datasetIndex];
                const v = item.raw;
                return ` ${item.dataset.label ? item.dataset.label + ': ' : (pie ? item.label + ': ' : '')}${(s ? fmtFor(s) : fmtLeft)(v)}`;
            } } },
        },
    };
    if (!pie) {
        const valueAxis = (fmt, extra) => Object.assign({ stacked: spec.stacked, ticks: { callback: v => fmt(v) } }, extra || {});
        const titled = (axis, text) => (text ? Object.assign(axis, { title: { display: true, text } }) : axis);
        const category = { stacked: spec.stacked };
        const value = valueAxis(fmtLeft);
        if (hbar) {
            options.indexAxis = 'y';
            options.scales = { x: titled(value, spec.x_title), y: titled(category, spec.y_title) };
        } else {
            options.scales = { x: titled(category, spec.x_title), y: titled(value, spec.y_title) };
            if (usesRight) {
                options.scales.y1 = valueAxis(fmtRight, { position: 'right', grid: { drawOnChartArea: false } });
            }
        }
        if (spec.type === 'line' || area || combo) {
            options.interaction = { mode: 'nearest', intersect: false, axis: 'x' };
        }
    }
    if (ex.onPick) {
        options.onClick = (evt, els) => {
            if (els && els.length) ex.onPick(els[0].index, els[0].datasetIndex);
        };
        options.onHover = (evt, els) => {
            const t = evt && evt.native && evt.native.target;
            if (t && t.style) t.style.cursor = els && els.length ? 'pointer' : 'default';
        };
    }
    return { type: pie ? 'doughnut' : (hbar || waterfall || combo ? 'bar' : (area ? 'line' : spec.type)),
             data: { labels: spec.labels, datasets }, options };
}

// The question a click on a bar, slice or point sends.
function chatChartDrillPrompt(spec, labelIndex, seriesIndex) {
    if (!spec || !Array.isArray(spec.labels) || !(labelIndex >= 0) || labelIndex >= spec.labels.length) return '';
    let text = spec.title
        ? `Break down "${spec.labels[labelIndex]}" from the chart "${spec.title}" in more detail.`
        : `Break down "${spec.labels[labelIndex]}" from the chart above in more detail.`;
    const s = spec.series && spec.series.length > 1 ? spec.series[seriesIndex] : null;
    if (s && s.name) text += ` Focus on the series "${s.name}".`;
    return text;
}

// Replace each valid ```chart fence with a placeholder <div> (JSON kept,
// escaped, in data-chart); an invalid one stays a normal code block. render
// (optional) builds the replacement HTML from (spec, json) instead.
function chatPrepareCharts(text, render) {
    return String(text || '').replace(/(^|\n)```chart[ \t]*\n([\s\S]*?)\n?```[ \t]*(?=\n|$)/g, (m, lead, body) => {
        const spec = chatChartSpec(body);
        if (!spec) return m;
        const json = JSON.stringify(spec);
        if (render) return `${lead}\n${render(spec, json)}\n`;
        return `${lead}\n<div class="chat-chart" data-chart="${esc(json)}"></div>\n`;
    });
}

window.chatChartSpec = chatChartSpec;
window.chatChartConfig = chatChartConfig;
window.chatPrepareCharts = chatPrepareCharts;
window.chatWaterfallPoints = chatWaterfallPoints;
window.chatChartDrillPrompt = chatChartDrillPrompt;
window.chatColourAlpha = chatColourAlpha;

// ── Tables in chat: CSV and click-to-sort ──────────────────────────────
// Rows are arrays of strings (header row first).
function tableToCsv(rows) {
    const cell = v => {
        const s = String(v == null ? '' : v);
        return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return (rows || []).map(r => (r || []).map(cell).join(',')).join('\r\n');
}

// Best-effort number from a table cell: "1,234.50 €", "€1.234,50", "(250)",
// "-12.5%", "3 months". NaN when the cell is not a number.
function chatParseNumber(text) {
    const s = String(text == null ? '' : text).replace(/[  ]/g, ' ').trim();
    const m = /^([-+−(]?)\s*(?:[€$£¥]\s*)?(\d[\d.,\s]*)\s*(?:[€$£¥]|%|[A-Za-z]{1,12}\.?)?\s*(\)?)\s*$/.exec(s);
    if (!m) return NaN;
    const neg = m[1] === '-' || m[1] === '−' || (m[1] === '(' && m[3] === ')');
    let core = m[2].replace(/\s+/g, '').replace(/[.,]+$/, '');
    if (!/\d/.test(core)) return NaN;
    const dots = (core.match(/\./g) || []).length;
    const commas = (core.match(/,/g) || []).length;
    let normal;
    if (dots && commas) {
        const dec = core.lastIndexOf('.') > core.lastIndexOf(',') ? '.' : ',';
        const thou = dec === '.' ? ',' : '.';
        normal = core.split(thou).join('').replace(dec, '.');
    } else if (dots + commas > 1) {
        // The same separator repeated is thousands ("1.234.567").
        normal = core.replace(/[.,]/g, '');
    } else if (dots + commas === 1) {
        const sep = dots ? '.' : ',';
        const [head, tail] = core.split(sep);
        // One separator then exactly three digits reads as thousands, as in
        // the import parsers ("10.000" is 10000), unless the head is 0.
        normal = tail.length === 3 && head !== '0' && head.length <= 3 ? head + tail : head + '.' + tail;
    } else {
        normal = core;
    }
    const n = parseFloat(normal);
    return Number.isFinite(n) ? (neg ? -n : n) : NaN;
}

// Comparator for two cell strings: numbers numerically, text naturally,
// empty cells last; dir is 'asc' or 'desc' (empties stay last either way).
function chatSortCompare(a, b, dir) {
    const sa = String(a == null ? '' : a).trim();
    const sb = String(b == null ? '' : b).trim();
    if (!sa || !sb) return sa === sb ? 0 : (sa ? -1 : 1);
    const na = chatParseNumber(sa);
    const nb = chatParseNumber(sb);
    let cmp;
    if (!Number.isNaN(na) && !Number.isNaN(nb)) cmp = na - nb;
    else cmp = sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' });
    return dir === 'desc' ? -cmp : cmp;
}

window.tableToCsv = tableToCsv;
window.chatParseNumber = chatParseNumber;
window.chatSortCompare = chatSortCompare;

// ── Sources, follow-ups and report titles ──────────────────────────────
// Only http(s) links are shown; the model's text must never become a
// javascript: URL.
function chatSafeSources(sources) {
    if (!Array.isArray(sources)) return [];
    const out = [];
    sources.forEach(s => {
        if (!s || typeof s.url !== 'string') return;
        const url = s.url.trim();
        const m = /^https?:\/\/(?:[^\s/?#@]*@)?([^\s/?#:]+)\S*$/i.exec(url);
        if (!m) return;
        out.push({ title: String(s.title || '').trim() || m[1], url, host: m[1] });
    });
    return out;
}

function chatSourcesHtml(sources) {
    const list = chatSafeSources(sources);
    if (!list.length) return '';
    const items = list.map(s =>
        `<li><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a> <span class="text-muted">${esc(s.host)}</span></li>`).join('');
    // A long list would bury the answer: collapsed unless it is short.
    return `<details class="chat-sources"${list.length <= 3 ? ' open' : ''}><summary class="chat-sources-label"><i class="bi bi-globe2"></i> Sources (${list.length})</summary><ol>${items}</ol></details>`;
}

function chatSourcesMarkdown(sources) {
    const list = chatSafeSources(sources);
    if (!list.length) return '';
    return ['**Sources**', '', ...list.map(s => `- [${s.title.replace(/[\[\]]/g, '')}](${s.url})`), ''].join('\n');
}

// Up to four short follow-up questions as chips.
function chatFollowupsClean(followups) {
    if (!Array.isArray(followups)) return [];
    return followups.filter(f => typeof f === 'string' && f.trim()).map(f => f.trim().slice(0, 200)).slice(0, 4);
}

function chatFollowupsHtml(followups) {
    const list = chatFollowupsClean(followups);
    if (!list.length) return '';
    return `<div class="chat-followups">${list.map(f => `<button type="button" class="chat-suggestion chat-followup">${esc(f)}</button>`).join('')}</div>`;
}

// A default report title from an answer: its first heading or line.
function chatReportDefaultTitle(markdown) {
    const lines = String(markdown || '').replace(/```[\s\S]*?```/g, '').split('\n').map(l => l.trim()).filter(Boolean);
    const line = lines.find(l => /^#{1,6}\s/.test(l)) || lines.find(l => !l.startsWith('<')) || '';
    const t = line.replace(/^#{1,6}\s+/, '').replace(/[*_`>#|]/g, '').trim();
    return (t || 'Chat report').slice(0, 80);
}

window.chatSafeSources = chatSafeSources;
window.chatSourcesHtml = chatSourcesHtml;
window.chatSourcesMarkdown = chatSourcesMarkdown;
window.chatFollowupsClean = chatFollowupsClean;
window.chatFollowupsHtml = chatFollowupsHtml;
window.chatReportDefaultTitle = chatReportDefaultTitle;

// A file name for an exported thread: the name, slugified, plus the date.
// ── Chat: an answer whose connection dropped ─────────────────────────────────
// A chat turn is one request that stays silent until the answer is ready,
// which can take minutes; a phone (or a proxy) may drop it first. The server
// still finishes and saves the turn, so the page waits for the saved answer.
const CHAT_RECOVER_EVERY_MS = 5000;
const CHAT_RECOVER_MAX_MS = 5 * 60 * 1000;

// True when the request was lost on the way (dropped connection, timeout,
// a proxy that stopped waiting), not answered with an error. Pure.
function chatIsConnectionLoss(err) {
    if (!err) return false;
    const status = Number(err.status) || 0;
    if (status) return status === 504 || status === 408;
    const t = errText(err);
    return t === 'no connection to the server' || t === 'the server took too long to answer';
}
window.chatIsConnectionLoss = chatIsConnectionLoss;

// The assistant turn the server saved for the question sent when the thread
// held `before` messages; null while it is still working. Pure.
function chatSavedAnswer(reply, before) {
    const list = Array.isArray(reply) ? reply : ((reply && reply.messages) || []);
    const mine = list.slice(Math.max(0, Number(before) || 0));
    const last = mine[mine.length - 1];
    return mine.length >= 2 && last && last.role === 'assistant' ? last : null;
}
window.chatSavedAnswer = chatSavedAnswer;

// Ask for the thread's messages until the answer is there. Resolves with the
// saved assistant message, or null when the time is up or the thread is no
// longer wanted. A failed check (still offline) is just another miss.
async function chatAwaitSavedAnswer(fetchMessages, before, opts) {
    const o = opts || {};
    const everyMs = o.everyMs || CHAT_RECOVER_EVERY_MS;
    const maxMs = o.maxMs || CHAT_RECOVER_MAX_MS;
    const sleep = o.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
    const stillWanted = o.stillWanted || (() => true);
    for (let waited = 0; waited <= maxMs; waited += everyMs) {
        if (!stillWanted()) return null;
        try {
            const found = chatSavedAnswer(await fetchMessages(), before);
            if (found) return found;
        } catch (e) { /* still no connection: try again */ }
        if (waited + everyMs <= maxMs) await sleep(everyMs);
    }
    return null;
}
window.chatAwaitSavedAnswer = chatAwaitSavedAnswer;

function chatExportFilename(name, ext) {
    const slug = String(name || 'chat').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'chat';
    return `${slug}-${new Date().toISOString().slice(0, 10)}.${ext}`;
}

window.chatIsSendKey = chatIsSendKey;
window.chatTierLabel = chatTierLabel;
window.chatToolsHtml = chatToolsHtml;
window.chatSessionToMarkdown = chatSessionToMarkdown;
window.chatSessionToHtml = chatSessionToHtml;
window.chatExportFilename = chatExportFilename;

// ── Charts and tables on the page (shared by the chat and the reports) ──
function chatChartColour(i) { return cssVar(`--viz-${(i % 8) + 1}`); }
function chatChartTokens() {
    return { good: cssVar('--viz-good'), bad: cssVar('--viz-bad'), neutral: cssVar('--viz-neutral') };
}

function chatDownloadHref(filename, href) {
    const a = document.createElement('a');
    a.href = href; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
}

function chatDownloadText(filename, text, mime) {
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    chatDownloadHref(filename, url);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// A canvas as a PNG data URL on a white page (the canvas itself is transparent).
function chatCanvasPng(canvas) {
    try {
        const out = document.createElement('canvas');
        out.width = canvas.width; out.height = canvas.height;
        const ctx = out.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, out.width, out.height);
        ctx.drawImage(canvas, 0, 0);
        return out.toDataURL('image/png');
    } catch (e) { return ''; }
}

// One PNG per chart block in root, in document order ('' when a block is not
// drawn), the shape chatSessionToHtml takes.
function chatCollectChartImages(root) {
    return Array.from(root.querySelectorAll('.chat-chart')).map(el => {
        const canvas = el.querySelector('canvas');
        return canvas ? chatCanvasPng(canvas) : '';
    });
}

let _chatExpanded = null;
// Show a chart's spec large in the shared modal.
function chatExpandChart(spec, onPick) {
    const modalEl = document.getElementById('pfmChartModal');
    if (!modalEl || typeof bootstrap === 'undefined' || !bootstrap.Modal || typeof Chart === 'undefined') {
        notify('The large view is not available.', 'warning');
        return;
    }
    const titleEl = modalEl.querySelector('.modal-title');
    if (titleEl) titleEl.textContent = spec.title || 'Chart';
    const holder = modalEl.querySelector('.pfm-chart-modal-canvas');
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    const draw = () => {
        if (_chatExpanded) { try { _chatExpanded.destroy(); } catch (e) { /* gone */ } }
        holder.innerHTML = '<canvas></canvas>';
        const pick = onPick ? (li, si) => { modal.hide(); onPick(li, si); } : null;
        _chatExpanded = new Chart(holder.firstChild, chatChartConfig(spec, chatChartColour, null, { tokens: chatChartTokens(), onPick: pick }));
    };
    modalEl.addEventListener('shown.bs.modal', draw, { once: true });
    modalEl.addEventListener('hidden.bs.modal', () => {
        if (_chatExpanded) { try { _chatExpanded.destroy(); } catch (e) { /* gone */ } }
        _chatExpanded = null;
        holder.innerHTML = '';
    }, { once: true });
    modal.show();
}

// Draw the chart placeholders inside root (already in the DOM). opts:
// {onPick(spec, labelIndex, seriesIndex), register(chart)}. Each chart gets a
// small toolbar: PNG download and a large view.
function chatHydrateCharts(root, opts) {
    const o = opts || {};
    root.querySelectorAll('.chat-chart[data-chart]').forEach(el => {
        const raw = el.getAttribute('data-chart') || '';
        try {
            const spec = chatChartSpec(raw);
            if (!spec || typeof Chart === 'undefined') throw new Error('no chart');
            el.removeAttribute('data-chart');
            el.innerHTML = `<div class="chat-chart-bar">
                <button type="button" class="chat-chart-btn" data-chart-act="png" title="Download PNG" aria-label="Download chart as PNG"><i class="bi bi-image"></i></button>
                <button type="button" class="chat-chart-btn" data-chart-act="expand" title="Expand" aria-label="Expand chart"><i class="bi bi-arrows-fullscreen"></i></button>
            </div><div class="chat-chart-canvas"><canvas></canvas></div>`;
            const canvas = el.querySelector('canvas');
            const pick = o.onPick ? (li, si) => o.onPick(spec, li, si) : null;
            const chart = new Chart(canvas, chatChartConfig(spec, chatChartColour, null, { tokens: chatChartTokens(), onPick: pick }));
            if (o.register) o.register(chart);
            el.addEventListener('click', (e) => {
                const btn = e.target.closest('[data-chart-act]');
                if (!btn) return;
                if (btn.dataset.chartAct === 'png') {
                    const png = chatCanvasPng(canvas);
                    if (png) chatDownloadHref(chatExportFilename(spec.title || 'chart', 'png'), png);
                    else notify('Could not export the chart.', 'warning');
                } else {
                    chatExpandChart(spec, pick ? (li, si) => o.onPick(spec, li, si) : null);
                }
            });
        } catch (e) {
            // Chart.js missing or a bad spec: show the data instead.
            el.innerHTML = `<pre class="mb-0"><code>${esc(raw)}</code></pre>`;
        }
    });
}

// Give every table in root a CSV button and click-to-sort headers.
function chatEnhanceTables(root) {
    root.querySelectorAll('table').forEach(table => {
        if (table.dataset.enhanced || !table.tHead || !table.tBodies.length) return;
        table.dataset.enhanced = '1';
        const wrap = document.createElement('div');
        wrap.className = 'chat-table-wrap';
        table.parentNode.insertBefore(wrap, table);
        const bar = document.createElement('div');
        bar.className = 'chat-table-bar';
        bar.innerHTML = '<button type="button" class="chat-chart-btn" title="Download as CSV" aria-label="Download table as CSV"><i class="bi bi-filetype-csv"></i> CSV</button>';
        const scroll = document.createElement('div');
        scroll.className = 'chat-table-scroll';
        scroll.appendChild(table);
        wrap.appendChild(bar);
        wrap.appendChild(scroll);
        bar.querySelector('button').addEventListener('click', () => {
            const rows = Array.from(table.rows).map(r => Array.from(r.cells).map(c => c.textContent.trim()));
            // A BOM so Excel reads the UTF-8 (euro signs) correctly.
            chatDownloadText(chatExportFilename('table', 'csv'), '﻿' + tableToCsv(rows), 'text/csv;charset=utf-8');
        });
        const sortBy = (th) => {
            const col = th.cellIndex;
            const dir = th.getAttribute('aria-sort') === 'ascending' ? 'desc' : 'asc';
            table.querySelectorAll('th').forEach(h => h.removeAttribute('aria-sort'));
            th.setAttribute('aria-sort', dir === 'asc' ? 'ascending' : 'descending');
            const body = table.tBodies[0];
            const rows = Array.from(body.rows).map((row, i) => ({ row, i, text: row.cells[col] ? row.cells[col].textContent : '' }));
            rows.sort((a, b) => chatSortCompare(a.text, b.text, dir) || a.i - b.i);
            rows.forEach(r => body.appendChild(r.row));
        };
        // Figures stay on one line (the CSS keeps .chat-num from wrapping).
        Array.from(table.tBodies).forEach(body => Array.from(body.rows).forEach(row => {
            Array.from(row.cells).forEach(cell => {
                if (!Number.isNaN(chatParseNumber(cell.textContent.trim()))) cell.classList.add('chat-num');
            });
        }));
        table.tHead.querySelectorAll('th').forEach(th => {
            th.classList.add('chat-sortable');
            th.tabIndex = 0;
            th.setAttribute('role', 'button');
            th.title = 'Sort';
            th.addEventListener('click', () => sortBy(th));
            th.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sortBy(th); }
            });
        });
    });
}

// Markdown (with chart blocks) as page HTML; the same for chat and reports.
function chatRenderMarkdown(text) {
    return window.marked ? safeMarkdownHtml(marked.parse(chatPrepareCharts(text), { breaks: true }), text) : esc(text);
}

window.chatHydrateCharts = chatHydrateCharts;
window.chatEnhanceTables = chatEnhanceTables;
window.chatRenderMarkdown = chatRenderMarkdown;
window.chatCollectChartImages = chatCollectChartImages;
window.chatDownloadText = chatDownloadText;

// Starter questions of the empty chat, in three small groups.
const CHAT_STARTERS = [
    { label: 'Portfolio', items: ['What is my total gain/loss?', 'How diversified am I?', 'Where should my next euro go?'] },
    { label: 'Spending', items: ['Where did my money go last month?', 'Which subscriptions could I cancel?', 'What changed in my spending vs. last year?'] },
    { label: 'What if', items: ['What if I lose my job?', 'What if my income drops 30%?', 'What if I buy a house?', 'What if stocks fall 40%: how long to recover?'] },
];
function chatStartersHtml() {
    return `<div class="chat-starter-groups">${CHAT_STARTERS.map(g => `
        <div class="chat-starter-group"><span class="chat-starter-label">${esc(g.label)}</span>
            <div class="chat-suggestions">${g.items.map(q => `<button type="button" class="chat-suggestion">${esc(q)}</button>`).join('')}</div>
        </div>`).join('')}</div>`;
}
window.chatStartersHtml = chatStartersHtml;

const CHAT_TIER_KEY = 'pfmChatTier';
const CHAT_WEB_KEY = 'pfmChatWebSearch';

function setupChatPage() {
    const messagesEl = document.getElementById('chatMessages');
    const inputEl    = document.getElementById('chatInput');
    const sendBtn    = document.getElementById('chatSendBtn');
    const extractBtn = document.getElementById('chatExtractBtn');
    const newBtn     = document.getElementById('chatNewBtn');
    const newBtnMob  = document.getElementById('chatNewBtnMobile');
    const sessionsList = document.getElementById('chatSessionsList');
    const threadNameEl = document.getElementById('chatActiveThreadName');
    const modelSelect  = document.getElementById('chatModelSelect');
    const exportBtn    = document.getElementById('chatExportBtn');
    const exportMenu   = document.getElementById('chatExportMenu');
    const webSearchWrap = document.getElementById('chatWebSearchWrap');
    const webSearchEl  = document.getElementById('chatWebSearch');
    if (!messagesEl || !inputEl) return;

    // Keep the panel filling the screen as the viewport changes.
    window.addEventListener('resize', fitChatPanel);
    window.addEventListener('orientationchange', fitChatPanelSoon);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', fitChatPanel);

    let sessionId = null;
    let sessions = [];
    // The turns shown in the active thread, in order — the export source.
    let currentMessages = [];
    let typingEl = null;

    const EMPTY_HTML = `
        <div class="chat-empty" id="chatEmpty">
            <i class="bi bi-robot"></i>
            <strong>What can I help you with?</strong>
            ${chatStartersHtml()}
            <span class="text-muted small">Or paste a broker statement and click <strong>Extract</strong>.</span>
        </div>`;

    function scrollBottom() { messagesEl.scrollTop = messagesEl.scrollHeight; }

    function removeEmpty() {
        const empty = document.getElementById('chatEmpty');
        if (empty) empty.remove();
    }

    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }

    function renderMarkdown(text) {
        return window.marked ? chatRenderMarkdown(text) : escapeHtml(text);
    }

    // Charts drawn in this thread; destroyed whenever the messages are cleared.
    let chatCharts = [];
    function destroyCharts() {
        chatCharts.forEach(c => { try { c.destroy(); } catch (e) { /* already gone */ } });
        chatCharts = [];
    }

    // A click on a bar, slice or point asks for that item in more detail.
    function pickChart(spec, labelIndex, seriesIndex) {
        if (sendBtn.disabled) { notify('Wait for the current answer first.', 'info'); return; }
        const q = chatChartDrillPrompt(spec, labelIndex, seriesIndex);
        if (!q) return;
        inputEl.value = q;
        autoGrow();
        doSend();
    }

    // Draw the chart placeholders and enhance the tables of a message in the DOM.
    function hydrateCharts(root) {
        chatHydrateCharts(root, { onPick: pickChart, register: c => chatCharts.push(c) });
        chatEnhanceTables(root);
    }

    // Suggestion chips fill the composer and send.
    messagesEl.addEventListener('click', (e) => {
        const chip = e.target.closest('.chat-suggestion');
        if (chip) { inputEl.value = chip.textContent; autoGrow(); doSend(); }
        const save = e.target.closest('.chat-save-report');
        if (save) saveAnswerAsReport(save);
        const copy = e.target.closest('.chat-copy');
        if (copy) {
            const text = copy.dataset.text || '';
            (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject())
                .then(() => notify('Answer copied', 'success'), () => notify('Could not copy', 'warning'));
        }
    });

    // meta: {model, tier, tools_used, sources, followups, error}
    function appendMessage(role, text, ts = null, meta = {}) {
        removeEmpty();
        // Only the latest answer offers follow-ups.
        messagesEl.querySelectorAll('.chat-followups').forEach(el => el.remove());
        const isUser = role === 'user';
        const isError = !!meta.error;
        const bubbleClass = isUser ? 'chat-bubble-user' : (isError ? 'chat-bubble-error' : 'chat-bubble-assistant');
        const body = isUser ? escapeHtml(chatDisplayText(text)) : (isError ? escapeHtml(text) : renderMarkdown(text));
        const metaBits = [];
        if (ts) metaBits.push(`<span>${esc(Fmt.date(ts))}</span>`);
        if (!isUser && meta.model) {
            const tierWord = chatTierLabel(meta.tier, meta.model) || 'Assistant';
            metaBits.push(`<span title="${esc(tierWord)} answer, written by ${esc(meta.model)}"><i class="bi bi-cpu me-1"></i>${esc(tierWord)}</span>`);
        }
        if (!isUser && !isError && text) {
            metaBits.push(`<button type="button" class="chat-copy" title="Copy answer" aria-label="Copy answer" data-text="${escapeForAttr(text)}"><i class="bi bi-clipboard"></i></button>`);
            metaBits.push(`<button type="button" class="chat-copy chat-save-report" title="Save as report" aria-label="Save as report"><i class="bi bi-bookmark-plus"></i></button>`);
        }
        const extras = isUser || isError ? '' : chatToolsHtml(meta.tools_used) + chatSourcesHtml(meta.sources) + chatFollowupsHtml(meta.followups);
        const div = document.createElement('div');
        div.className = `chat-row ${isUser ? 'chat-user' : 'chat-assistant'}`;
        div.innerHTML = `
            <div class="chat-avatar"><i class="bi ${isUser ? 'bi-person-fill' : 'bi-robot'}"></i></div>
            <div class="chat-body">
                <div class="chat-bubble ${bubbleClass}">${body}</div>
                ${metaBits.length ? `<div class="chat-meta">${metaBits.join('')}</div>` : ''}
                ${extras}
            </div>`;
        messagesEl.appendChild(div);
        if (!isUser && !isError) hydrateCharts(div);
        if (!isError) {
            currentMessages.push({ role, content: text, ts, model: meta.model || null, tier: meta.tier || null, tools_used: meta.tools_used || [], sources: meta.sources || [] });
            if (exportBtn) exportBtn.disabled = false;
        }
        scrollBottom();
    }

    function showTyping() {
        hideTyping();
        removeEmpty();
        typingEl = document.createElement('div');
        typingEl.className = 'chat-row chat-assistant';
        typingEl.innerHTML = `
            <div class="chat-avatar"><i class="bi bi-robot"></i></div>
            <div class="chat-body"><div class="chat-bubble chat-bubble-assistant"><span class="chat-typing" aria-label="Thinking"><span></span><span></span><span></span></span></div></div>`;
        messagesEl.appendChild(typingEl);
        scrollBottom();
    }

    function hideTyping() {
        if (typingEl) { typingEl.remove(); typingEl = null; }
    }

    function setBusy(busy) {
        sendBtn.disabled = busy;
        extractBtn.disabled = busy;
        sendBtn.innerHTML = busy ? '<span class="spinner-border spinner-border-sm"></span>' : '<i class="bi bi-send-fill"></i>';
    }

    function autoGrow() {
        inputEl.style.height = 'auto';
        inputEl.style.height = Math.min(inputEl.scrollHeight, 192) + 'px';
    }

    function appendTransactionCard(transactions) {
        if (!transactions || transactions.length === 0) return;
        removeEmpty();

        const rows = transactions.map((tx, i) => `
            <tr>
                <td><input class="form-check-input chat-tx-select" type="checkbox" checked data-idx="${i}"></td>
                <td>${withDateMark(`<input type="date" class="form-control form-control-sm chat-tx-date" data-idx="${i}" value="${escapeForAttr(txDateInputValue(tx.date))}">`, tx)}</td>
                <td>
                    <input type="text" class="form-control form-control-sm chat-tx-symbol mb-1" data-idx="${i}" value="${escapeForAttr(tx.symbol || '')}" placeholder="Symbol">
                    <input type="text" class="form-control form-control-sm chat-tx-name" data-idx="${i}" value="${escapeForAttr(tx.asset_name || '')}" placeholder="Name">
                </td>
                <td>
                    <select class="form-select form-select-sm chat-tx-type" data-idx="${i}">
                        ${['buy','sell','dividend','interest'].map(t => `<option value="${t}" ${(tx.tx_type||'') === t ? 'selected' : ''}>${txTypeLabel(t)}</option>`).join('')}
                    </select>
                </td>
                <td><input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="qty" data-min="0" class="form-control form-control-sm chat-tx-qty" data-idx="${i}" value="${tx.quantity || 0}"></td>
                <td>
                    <input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="price" data-min="0" class="form-control form-control-sm chat-tx-price mb-1" data-idx="${i}" value="${tx.price || 0}">
                    <input type="text" class="form-control form-control-sm chat-tx-currency" data-idx="${i}" value="${escapeForAttr(tx.currency || 'EUR')}" maxlength="3" style="width:5ch">
                </td>
                <td><input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="money" data-min="0" class="form-control form-control-sm chat-tx-fees" data-idx="${i}" value="${parseFloat(tx.fees)||0}"></td>
            </tr>`).join('');

        const card = document.createElement('div');
        card.className = 'align-self-start w-100';
        card.innerHTML = `
            <div class="card">
                <div class="card-header py-1 small d-flex flex-wrap align-items-center gap-2">
                    ${pfmTag(`${transactions.length} found`, 'good', '', 'bi-magic')}<span>Select the transactions to import</span>
                </div>
                <div class="card-body p-2">
                    <div class="table-responsive">
                        <table class="table table-sm mb-2">
                            <thead><tr><th></th><th>Date</th><th>Asset</th><th>Type</th><th>Qty</th><th>Price / Cur</th><th>Fees</th></tr></thead>
                            <tbody>${rows}</tbody>
                        </table>
                    </div>
                    ${txDateFootnoteHtml(transactions)}
                    <button type="button" class="btn btn-primary btn-sm chat-import-btn">
                        <i class="bi bi-check-lg me-1"></i>Import selected
                    </button>
                </div>
            </div>`;

        card.querySelector('.chat-import-btn').addEventListener('click', async (e) => {
            const btn = e.currentTarget;
            const checkedIdxs = Array.from(card.querySelectorAll('.chat-tx-select:checked'))
                .map(cb => parseInt(cb.dataset.idx));
            if (checkedIdxs.length === 0) { notify('Nothing selected.'); return; }
            const f = (cls, i) => card.querySelector(`.${cls}[data-idx="${i}"]`);
            const normalized = checkedIdxs.map(i => ({
                symbol: f('chat-tx-symbol', i).value,
                name: f('chat-tx-name', i).value || f('chat-tx-symbol', i).value,
                asset_type: 'stock',
                tx_type: f('chat-tx-type', i).value,
                date: mergeTxDateTime(f('chat-tx-date', i).value, transactions[i] && transactions[i].date),
                quantity: parseFloat(f('chat-tx-qty', i).value) || 0,
                price: parseFloat(f('chat-tx-price', i).value) || 0,
                currency: (f('chat-tx-currency', i).value || 'EUR').toUpperCase(),
                fees: parseFloat(f('chat-tx-fees', i).value) || 0,
                notes: transactions[i] ? (transactions[i].raw_text || '') : ''
            }));
            const missingDate = normalized.filter(t => !t.date || !t.date.trim());
            if (missingDate.length > 0) {
                notify(`Please fill in a date for: ${missingDate.map(t => t.symbol || '(row)').join(', ')}`);
                return;
            }
            btn.disabled = true;
            btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Saving…';
            try {
                const result = await window.apiClient.saveImportedTransactions(normalized);
                btn.remove();
                appendMessage('assistant', importResultText(result));
            } catch (err) {
                btn.disabled = false;
                btn.innerHTML = '<i class="bi bi-check-lg me-1"></i>Import selected';
                appendMessage('assistant', 'Save failed: ' + errText(err) + '.');
            }
        });

        messagesEl.appendChild(card);
        scrollBottom();
    }

    function renderSessionsList() {
        if (!sessions.length) {
            sessionsList.innerHTML = '<div class="list-group-item text-muted small py-2">No threads yet.</div>';
            return;
        }
        sessionsList.innerHTML = sessions.map(s => `
            <button type="button" class="list-group-item list-group-item-action d-flex align-items-center gap-2 py-2 px-3 ${chatThreadRowClass(s.id === sessionId)}"
                    data-session-id="${esc(s.id)}"${s.id === sessionId ? ' aria-current="true"' : ''} style="font-size:var(--pfm-fs-small);">
                <span class="flex-grow-1 text-truncate" style="min-width:0;">
                    <span class="d-block text-truncate pfm-thread-name">${esc(s.name)}</span>
                    <span class="d-block pfm-thread-date">${Fmt.date(s.last_message_at) || ''}</span>
                </span>
                <span class="badge rounded-pill pfm-chip">${s.message_count || 0}</span>
                <i class="bi bi-pencil chat-rename-session flex-shrink-0" title="Rename thread" style="cursor:pointer;opacity:0.6;font-size:var(--pfm-fs-caption);"></i>
                <i class="bi bi-x chat-delete-session flex-shrink-0" title="Delete thread" style="cursor:pointer;opacity:0.6;"></i>
            </button>`).join('');

        sessionsList.querySelectorAll('[data-session-id]').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                // Rename
                if (e.target.classList.contains('chat-rename-session')) {
                    e.stopPropagation();
                    const id = btn.dataset.sessionId;
                    const currentName = sessions.find(x => x.id === id)?.name || '';
                    const nameWrap = btn.querySelector('.flex-grow-1');
                    const input = document.createElement('input');
                    input.type = 'text';
                    input.className = 'form-control form-control-sm';
                    input.value = currentName;
                    input.style.fontSize = '0.85rem';
                    nameWrap.replaceWith(input);
                    input.focus();
                    input.select();
                    input.addEventListener('click', e => e.stopPropagation());

                    let committed = false;
                    const commit = async () => {
                        if (committed) return;
                        committed = true;
                        const newName = input.value.trim();
                        if (newName && newName !== currentName) {
                            try {
                                await window.apiClient.renameChatSession(id, newName);
                                const s = sessions.find(x => x.id === id);
                                if (s) s.name = newName;
                                if (sessionId === id && threadNameEl) threadNameEl.textContent = newName;
                            } catch (_) { /* revert silently */ }
                        }
                        renderSessionsList();
                    };
                    input.addEventListener('blur', commit);
                    input.addEventListener('keydown', ke => {
                        if (ke.key === 'Enter') { ke.preventDefault(); input.blur(); }
                        if (ke.key === 'Escape') {
                            committed = true;
                            renderSessionsList();
                        }
                    });
                    return;
                }
                // Delete
                if (e.target.classList.contains('chat-delete-session')) {
                    e.stopPropagation();
                    const id = btn.dataset.sessionId;
                    if (!(await confirmDialog({ title: 'Delete chat thread', message: 'Delete this thread and all its messages? This cannot be undone.', danger: true }))) return;
                    await window.apiClient.deleteChatSession(id);
                    sessions = sessions.filter(s => s.id !== id);
                    if (id === sessionId) {
                        if (sessions.length) {
                            await activateSession(sessions[0].id);
                        } else {
                            await createAndActivateSession('New Chat 1');
                        }
                    } else {
                        renderSessionsList();
                    }
                    return;
                }
                hideThreadsPanel();
                await activateSession(btn.dataset.sessionId);
            });
        });
    }

    // On phones the thread list is an offcanvas drawer: close it after a pick.
    function hideThreadsPanel() {
        const panel = document.getElementById('chatThreadsPanel');
        if (panel && panel.classList.contains('show')) {
            window.bootstrap?.Offcanvas?.getInstance(panel)?.hide();
        }
    }

    async function activateSession(id) {
        sessionId = id;
        currentMessages = [];
        if (exportBtn) exportBtn.disabled = true;
        const s = sessions.find(x => x.id === id);
        if (threadNameEl) threadNameEl.textContent = s ? s.name : '';
        destroyCharts();
        messagesEl.innerHTML = EMPTY_HTML;
        renderSessionsList();
        try {
            const { messages } = await window.apiClient.getChatSessionMessages(id);
            if (messages && messages.length) {
                destroyCharts();
                messagesEl.innerHTML = '';
                messages.forEach(m => appendMessage(m.role, m.content, m.ts || null,
                    { model: m.model, tier: m.tier, tools_used: m.tools_used, sources: m.sources, followups: m.followups }));
            }
        } catch (e) {
            if (sessionId === id) messagesEl.innerHTML = `<div class="p-3">${cardErrorHtml("this thread's messages", e, () => activateSession(id))}</div>`;
        }
    }

    async function createAndActivateSession(name) {
        const s = await window.apiClient.createChatSession(name);
        sessions.unshift({ id: s.id, name: s.name, message_count: 0, last_message_at: new Date().toISOString() });
        await activateSession(s.id);
    }

    // The thread's name after a turn: the auto-title on a first exchange.
    function applySessionName(name) {
        const s = sessions.find(x => x.id === sessionId);
        if (!name || !s || s.name === name) return;
        s.name = name;
        if (threadNameEl) threadNameEl.textContent = name;
        renderSessionsList();
    }

    function selectedTier() {
        return modelSelect && modelSelect.style.display !== 'none' && modelSelect.value ? modelSelect.value : null;
    }

    // The web search switch: shown only when the server offers it.
    // The switch says "On" or "Off" in words, not by its knob position alone.
    function showWebSearchState() {
        const st = document.getElementById('chatWebSearchState');
        if (st && webSearchEl) st.textContent = webSearchStateLabel(webSearchEl.checked);
    }

    function webSearchOn() {
        return !!(webSearchWrap && webSearchEl && webSearchWrap.style.display !== 'none' && webSearchEl.checked);
    }

    // One turn: show the question, the typing dots, then the answer with its
    // model and tools (or the error in its own bubble).
    async function sendMessage(text) {
        // What the thread held before this turn, to find its saved answer.
        const before = currentMessages.length;
        const sentIn = sessionId;
        appendMessage('user', text, new Date().toISOString());
        setBusy(true);
        showTyping();
        const turnDone = () => {
            const s = sessions.find(x => x.id === sentIn);
            if (s) {
                s.message_count = (s.message_count || 0) + 2;
                s.last_message_at = new Date().toISOString();
            }
        };
        try {
            const data = await window.apiClient.sendChat(text, sessionId, selectedTier(), webSearchOn());
            hideTyping();
            appendMessage('assistant', data.answer || '(no response)', new Date().toISOString(),
                { model: data.model, tier: data.tier, tools_used: data.tools_used, sources: data.sources, followups: data.followups });
            turnDone();
            applySessionName(data.session_name);
            renderSessionsList();
        } catch (err) {
            // The connection dropped while the server was still working (a
            // long answer on a phone): the turn is saved when it finishes,
            // so keep the typing dots and wait for it.
            let saved = null;
            if (sentIn && chatIsConnectionLoss(err)) {
                saved = await chatAwaitSavedAnswer(
                    () => window.apiClient.getChatSessionMessages(sentIn), before,
                    { stillWanted: () => sessionId === sentIn });
            }
            // The user opened another thread meanwhile: that thread loads the
            // saved turn itself when it is opened again.
            if (sessionId !== sentIn) return;
            hideTyping();
            if (saved) {
                appendMessage('assistant', saved.content || '(no response)', saved.ts || new Date().toISOString(),
                    { model: saved.model, tier: saved.tier, tools_used: saved.tools_used, sources: saved.sources, followups: saved.followups });
                turnDone();
                renderSessionsList();
            } else {
                appendMessage('assistant', errSentence(err), new Date().toISOString(), { error: true });
            }
        } finally {
            setBusy(false);
            inputEl.focus();
        }
    }

    async function doSend() {
        const text = inputEl.value.trim();
        if (!text || sendBtn.disabled) return;
        inputEl.value = '';
        autoGrow();
        await sendMessage(text);
    }

    async function doExtract() {
        const text = inputEl.value.trim();
        if (!text) { notify('Paste a broker statement first.'); return; }
        inputEl.value = '';
        autoGrow();
        appendMessage('user', '[Broker statement — extracting transactions…]', new Date().toISOString());
        setBusy(true);
        showTyping();
        try {
            const data = await window.apiClient.extractTransactions(text);
            hideTyping();
            if (!data.transactions || data.transactions.length === 0) {
                appendMessage('assistant', 'No transactions could be extracted from that text.', new Date().toISOString());
            } else {
                appendTransactionCard(data.transactions);
            }
        } catch (err) {
            hideTyping();
            appendMessage('assistant', 'Could not extract transactions: ' + errText(err) + '.', new Date().toISOString(), { error: true });
        } finally {
            setBusy(false);
        }
    }

    async function doNewChat() {
        const n = sessions.filter(s => s.name.startsWith('New Chat')).length + 1;
        await createAndActivateSession(`New Chat ${n}`);
        inputEl.focus();
    }

    const downloadText = chatDownloadText;

    function doExport(format) {
        if (!currentMessages.length) { notify('Nothing to export yet.'); return; }
        const s = sessions.find(x => x.id === sessionId);
        const name = s ? s.name : 'Chat';
        if (format === 'md') {
            downloadText(chatExportFilename(name, 'md'), chatSessionToMarkdown(name, currentMessages), 'text/markdown;charset=utf-8');
        } else if (format === 'html') {
            downloadText(chatExportFilename(name, 'html'), chatSessionToHtml(name, currentMessages, chatCollectChartImages(messagesEl)), 'text/html;charset=utf-8');
        } else if (format === 'report') {
            writeReport(s, name);
        } else if (format === 'print') {
            const w = window.open('', '_blank');
            if (!w) { notify('Allow pop-ups to print this thread.', 'warning'); return; }
            w.document.open();
            w.document.write(chatSessionToHtml(name, currentMessages, chatCollectChartImages(messagesEl)));
            w.document.close();
            w.focus();
            setTimeout(() => w.print(), 300);
        }
    }

    // Save one answer (its Markdown, charts included) as a report.
    async function saveAnswerAsReport(btn) {
        const copy = btn.closest('.chat-meta') && btn.closest('.chat-meta').querySelector('.chat-copy');
        const md = copy ? (copy.dataset.text || '') : '';
        if (!md.trim()) return;
        const title = await noteDialog({
            title: 'Save as report',
            message: 'Title of the report',
            value: chatReportDefaultTitle(md),
            confirmLabel: 'Save',
        });
        if (title === null) return;
        try {
            await window.apiClient.createReport({
                title: (title || chatReportDefaultTitle(md)).replace(/\s+/g, ' '),
                content_md: md,
                source_session_id: sessionId,
            });
            notify('Saved to Reports.', 'success');
        } catch (err) {
            notify('Could not save the report: ' + errText(err), 'danger');
        }
    }

    // Ask the server to write a structured report from the whole thread (the
    // model call can take a minute), then open it on the Reports page.
    let writingReport = false;
    async function writeReport(session, name) {
        if (writingReport || !sessionId) return;
        writingReport = true;
        const label = exportBtn ? exportBtn.innerHTML : '';
        if (exportBtn) {
            exportBtn.disabled = true;
            exportBtn.innerHTML = '<span class="spinner-border spinner-border-sm"></span><span class="d-none d-sm-inline ms-1">Writing…</span>';
        }
        notify('Writing the report from this thread. This can take up to a minute.', 'info');
        try {
            const report = await window.apiClient.writeReportFromSession(sessionId, (name && !/^New Chat/.test(name)) ? { title: name } : {});
            notify('Report saved.', 'success');
            if (report && report.id != null && window.navigationManager) {
                window._reportsOpenId = report.id;
                window.navigationManager.showPage('reports');
            }
        } catch (err) {
            notify('Could not write the report: ' + errText(err), 'danger');
        } finally {
            writingReport = false;
            if (exportBtn) {
                exportBtn.innerHTML = label;
                exportBtn.disabled = !currentMessages.length;
            }
        }
    }

    // Model picker: tiers from the server, the choice kept per browser.
    async function loadModels() {
        if (!modelSelect) return;
        try {
            const data = await window.apiClient.getChatModels();
            if (webSearchWrap) {
                webSearchWrap.style.display = data.web_search_available === true ? '' : 'none';
                let on = false;
                try { on = localStorage.getItem(CHAT_WEB_KEY) === '1'; } catch (e) { /* no storage */ }
                if (webSearchEl) webSearchEl.checked = on;
                showWebSearchState();
            }
            const tiers = data.tiers || [];
            if (!tiers.length) return;
            let saved = null;
            try { saved = localStorage.getItem(CHAT_TIER_KEY); } catch (e) { /* no storage */ }
            const current = tiers.some(t => t.tier === saved) ? saved : data.default_tier;
            modelSelect.innerHTML = tiers.map(t =>
                `<option value="${esc(t.tier)}" title="${esc(t.model)}" ${t.tier === current ? 'selected' : ''}>${esc(chatTierLabel(t.tier, t.model) || t.tier)}</option>`).join('');
            modelSelect.title = 'Answer depth for the next answer\n' + tiers.map(t => `${chatTierLabel(t.tier, t.model) || t.tier}: ${t.description} (${t.model})`).join('\n');
            modelSelect.style.display = '';
        } catch (e) {
            // No provider configured, or an old server: send without a tier.
            modelSelect.style.display = 'none';
        }
    }

    sendBtn.addEventListener('click', doSend);
    extractBtn.addEventListener('click', doExtract);
    inputEl.addEventListener('keydown', e => {
        const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
        if (chatIsSendKey(e, coarse)) { e.preventDefault(); doSend(); }
    });
    inputEl.addEventListener('input', autoGrow);
    if (newBtn) newBtn.addEventListener('click', () => { hideThreadsPanel(); doNewChat(); });
    if (newBtnMob) newBtnMob.addEventListener('click', doNewChat);
    if (webSearchEl) webSearchEl.addEventListener('change', () => {
        showWebSearchState();
        try { localStorage.setItem(CHAT_WEB_KEY, webSearchEl.checked ? '1' : '0'); } catch (e) { /* no storage */ }
    });
    if (modelSelect) modelSelect.addEventListener('change', () => {
        try { localStorage.setItem(CHAT_TIER_KEY, modelSelect.value); } catch (e) { /* no storage */ }
    });
    if (exportMenu) exportMenu.addEventListener('click', (e) => {
        const item = e.target.closest('[data-export]');
        if (!item) return;
        e.preventDefault();
        doExport(item.dataset.export);
    });

    // A thread opened from another page (Research, Portfolio Health) starts
    // with that page's message as the first turn.
    async function openPendingContext(pending) {
        await createAndActivateSession(pending.threadName);
        await sendMessage(pending.openingMessage);
    }

    // Initialise: load sessions and models, handle pending context. When the
    // thread list does not load, the panel says so with Try again; it never
    // starts a new thread on top of threads it could not see.
    async function initChat() {
        loadModels();
        try {
            sessions = await window.apiClient.listChatSessions();
        } catch (e) {
            sessions = [];
            sessionsList.innerHTML = '<div class="list-group-item text-muted small py-2">Threads did not load.</div>';
            messagesEl.innerHTML = `<div class="p-3">${cardErrorHtml('your chat threads', e, initChat)}</div>`;
            return;
        }

        const pending = window._chatPendingContext;
        window._chatPendingContext = null;

        // Runs at page load, before an API key may exist: a failure here
        // shows in the chat panel instead of an uncaught rejection.
        try {
            if (pending) {
                await openPendingContext(pending);
            } else if (sessions.length) {
                await activateSession(sessions[0].id);
            } else {
                await createAndActivateSession('New Chat 1');
            }
        } catch (e) {
            sessionsList.innerHTML = `<div class="list-group-item small py-2">${cardErrorHtml('a chat thread', e, initChat)}</div>`;
        }
    }
    initChat();

    window.chatPageHandlePendingContext = async function() {
        const pending = window._chatPendingContext;
        if (!pending) return;
        window._chatPendingContext = null;
        await openPendingContext(pending);
    };
}

// ── Reports page: answers and write-ups saved from the chat ───────────────
const _reportsState = { items: [], currentId: null, charts: [] };

function _reportsDestroyCharts() {
    _reportsState.charts.forEach(c => { try { c.destroy(); } catch (e) { /* gone */ } });
    _reportsState.charts = [];
}

function _reportsShowEmpty(text) {
    const empty = document.getElementById('reportEmpty');
    const viewer = document.getElementById('reportViewer');
    const label = document.getElementById('reportEmptyText');
    if (viewer) viewer.style.display = 'none';
    if (empty) empty.style.display = '';
    if (label) label.textContent = text || 'No reports yet.';
}

function _renderReportsList() {
    const list = document.getElementById('reportsList');
    if (!list) return;
    if (!_reportsState.items.length) {
        list.innerHTML = '<div class="list-group-item text-muted small py-2">No reports yet.</div>';
        return;
    }
    list.innerHTML = _reportsState.items.map(r => `
        <button type="button" class="list-group-item list-group-item-action py-2 ${r.id === _reportsState.currentId ? 'active' : ''}" data-report-id="${esc(r.id)}">
            <span class="d-block text-truncate">${esc(r.title || 'Untitled')}</span>
            <span class="d-block small opacity-75">${esc(Fmt.date(r.updated_at || r.created_at) || '')}</span>
        </button>`).join('');
}

function _reportsShow(report) {
    _reportsDestroyCharts();
    _reportsState.currentId = report.id;
    _reportsState.current = report;
    const empty = document.getElementById('reportEmpty');
    const viewer = document.getElementById('reportViewer');
    if (empty) empty.style.display = 'none';
    if (viewer) viewer.style.display = '';
    document.getElementById('reportTitle').textContent = report.title || 'Untitled';
    document.getElementById('reportMeta').textContent = `Saved ${Fmt.date(report.created_at) || ''}`;
    const body = document.getElementById('reportBody');
    body.innerHTML = chatRenderMarkdown(report.content_md || '');
    chatHydrateCharts(body, { register: c => _reportsState.charts.push(c) });
    chatEnhanceTables(body);
    _renderReportsList();
}

async function _reportsOpen(id) {
    try {
        _reportsShow(await window.apiClient.getReport(id));
    } catch (err) {
        notify('Could not open the report: ' + errText(err), 'danger');
    }
}

async function loadReportsPage() {
    const list = document.getElementById('reportsList');
    if (!list) return;
    try {
        const data = await window.apiClient.listReports();
        _reportsState.items = Array.isArray(data && data.items) ? data.items : [];
        _reportsState.error = '';
    } catch (err) {
        // An older server has no /reports (404): the same empty state.
        _reportsState.items = [];
        _reportsState.error = err && err.status === 404 ? '' : (err && err.message) || 'Could not load reports.';
    }
    // A report just written from the chat opens first; else keep the current
    // one when it is still listed; else the newest.
    const fromChat = window._reportsOpenId;
    window._reportsOpenId = null;
    const listed = id => _reportsState.items.some(r => String(r.id) === String(id));
    let openId = null;
    if (fromChat != null) openId = fromChat;
    else if (_reportsState.currentId != null && listed(_reportsState.currentId)) openId = _reportsState.currentId;
    else if (_reportsState.items.length) openId = _reportsState.items[0].id;
    _reportsState.currentId = openId;
    _renderReportsList();
    if (openId != null) {
        await _reportsOpen(openId);
    } else {
        _reportsDestroyCharts();
        _reportsState.current = null;
        _reportsShowEmpty(_reportsState.error ? `Could not load reports: ${_reportsState.error}` : 'No reports yet.');
    }
}
window.loadReportsPage = loadReportsPage;

function setupReportsPage() {
    const page = document.getElementById('reportsPage');
    if (!page) return;
    const byId = id => document.getElementById(id);
    byId('refreshReports').addEventListener('click', loadReportsPage);
    byId('reportsList').addEventListener('click', (e) => {
        const item = e.target.closest('[data-report-id]');
        if (item) _reportsOpen(item.dataset.reportId);
    });
    const current = () => _reportsState.current;
    byId('reportRename').addEventListener('click', async () => {
        const r = current();
        if (!r) return;
        const title = await noteDialog({ title: 'Rename report', message: 'Title of the report', value: r.title || '', confirmLabel: 'Rename' });
        if (!title) return;
        try {
            await window.apiClient.updateReport(r.id, { title: title.replace(/\s+/g, ' ') });
            await loadReportsPage();
        } catch (err) {
            notify('Could not rename the report: ' + errText(err), 'danger');
        }
    });
    byId('reportDelete').addEventListener('click', async () => {
        const r = current();
        if (!r) return;
        if (!(await confirmDialog({ title: 'Delete report', message: `Delete "${r.title || 'Untitled'}"? This cannot be undone.`, confirmLabel: 'Delete', danger: true }))) return;
        try {
            await window.apiClient.deleteReport(r.id);
            _reportsState.currentId = null;
            _reportsState.current = null;
            await loadReportsPage();
        } catch (err) {
            notify('Could not delete the report: ' + errText(err), 'danger');
        }
    });
    byId('reportMd').addEventListener('click', () => {
        const r = current();
        if (r) chatDownloadText(chatExportFilename(r.title, 'md'), String(r.content_md || ''), 'text/markdown;charset=utf-8');
    });
    const pageHtml = () => {
        const r = current();
        return r ? chatExportPage(r.title, chatMarkdownToExportHtml(String(r.content_md || ''), chatCollectChartImages(byId('reportBody')))) : '';
    };
    byId('reportHtml').addEventListener('click', () => {
        const r = current();
        if (r) chatDownloadText(chatExportFilename(r.title, 'html'), pageHtml(), 'text/html;charset=utf-8');
    });
    byId('reportPrint').addEventListener('click', () => {
        if (!current()) return;
        const w = window.open('', '_blank');
        if (!w) { notify('Allow pop-ups to print this report.', 'warning'); return; }
        w.document.open();
        w.document.write(pageHtml());
        w.document.close();
        w.focus();
        setTimeout(() => w.print(), 300);
    });
}

// ---------------------------------------------------------------------------
// Transaction edit / delete
// ---------------------------------------------------------------------------

function setupEditTransactionModal() {
    const form = document.getElementById('editTransactionForm');
    if (!form) return;
    const $ = id => document.getElementById(id);

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = parseInt($('editTxId').value);
        const portfolioRaw = $('editTxPortfolio').value;
        const currency = $('editTxCurrency').value.trim().toUpperCase();
        const type = $('editTxType').value;
        const issues = transactionFormIssues({
            type, date: $('editTxDate').value,
            quantity: pfmNumText($('editTxQty')), price: pfmNumText($('editTxPrice')),
            fees: pfmNumText($('editTxFees')), tax: pfmNumText($('editTxTax')),
        }, { edit: true });
        if (currency && !/^[A-Z]{3}$/.test(currency)) issues.currency = 'Enter a three-letter currency code, for example EUR.';
        if (!_pfmShowIssues(issues, {
            date: 'editTxDate', type: 'editTxType', quantity: 'editTxQty', price: 'editTxPrice',
            fees: 'editTxFees', tax: 'editTxTax', currency: 'editTxCurrency',
        }, form)) return;
        const data = {
            transaction_date: $('editTxDate').value,
            transaction_type: type,
            quantity: parseFloat($('editTxQty').value),
            price: type === 'split' ? 0 : parseFloat($('editTxPrice').value),
            fees: parseFloat($('editTxFees').value) || 0,
            tax: parseFloat($('editTxTax').value) || 0,
            description: $('editTxNotes').value || null,
        };
        if (currency) data.currency = currency;
        if (portfolioRaw) data.portfolio_id = parseInt(portfolioRaw);
        try {
            await window.apiClient.updateTransaction(id, data);
            pfmMarkClean(form);
            await pfmHideModal($('editTransactionModal'));
            await _txSavedRow(`tr[data-tx-id="${id}"]`, 'Saved the transaction.');
        } catch (err) {
            pfmShowSaveError(form, err, TX_EDIT_FIELD_INPUTS, 'the transaction');
        }
    });
}

window.openEditTransaction = async function(id) {
    const tx = await window.apiClient.getTransaction(id);
    document.getElementById('editTxId').value       = tx.id;
    document.getElementById('editTxDate').value     = (tx.transaction_date || '').split('T')[0];
    document.getElementById('editTxType').value     = tx.transaction_type || 'buy';
    document.getElementById('editTxQty').value      = tx.quantity;
    document.getElementById('editTxPrice').value    = tx.price;
    document.getElementById('editTxFees').value     = tx.fees || 0;
    document.getElementById('editTxTax').value      = tx.tax || 0;
    document.getElementById('editTxCurrency').value = tx.currency || '';
    document.getElementById('editTxNotes').value    = tx.description || '';

    // Populate portfolio dropdown (investment transactions only belong to
    // brokerage accounts — bank accounts never populate `transactions`)
    const sel = document.getElementById('editTxPortfolio');
    sel.innerHTML = '<option value="">— none —</option>';
    const portfolios = await window.apiClient.getPortfolios();
    portfolios.filter(p => p.account_type !== 'bank').forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name;
        if (p.id === tx.portfolio_id) opt.selected = true;
        sel.appendChild(opt);
    });

    const form = document.getElementById('editTransactionForm');
    pfmClearFieldErrors(form);
    pfmMarkClean(form);
    bootstrap.Modal.getOrCreateInstance(document.getElementById('editTransactionModal')).show();
};

// Single-row deletes: the row goes at once with an Undo toast, the DELETE
// follows when the toast runs out (deferredDeleteRow, pfm_core.js).
// The label names the row (type, asset, date, amount), so two pending
// deletes of the same asset get different Undo buttons.
window.confirmDeleteTransaction = function(id, symbol, btn) {
    const pm = window.pageManager;
    const r = ((pm && pm._txAllRows) || []).find(x => !x.isBooking && String(x.id) === String(id));
    const thing = r
        ? `${txTypeLabel(r.transaction_type).toLowerCase()} ${r.symbol || symbol || ''}`.trim()
        : (symbol ? `${symbol} transaction` : 'transaction');
    deferredDeleteRow(btn, {
        label: r ? undoLabel(thing, [Fmt.date(r.transaction_date), fmtPrice(r.total_amount, r.currency)]) : thing,
        kind: 'transaction',
        key: id,
        commit: () => window.apiClient.deleteTransaction(id),
        onCommitted: () => window.pageManager.loadTransactionsPage(),
        // Undo after a filter change: re-render from the rows already loaded.
        rerender: () => window.pageManager._renderFilteredTx(),
    });
};

window.confirmDeleteBooking = function(id, btn) {
    const pm = window.pageManager;
    const r = ((pm && pm._txAllRows) || []).find(x => x.isBooking && String(x.id) === String(id));
    deferredDeleteRow(btn, {
        label: r
            ? undoLabel(`cash ${String(r.transaction_type).toLowerCase() === 'deposit' ? 'deposit' : 'withdrawal'}`, [Fmt.date(r.transaction_date), fmtPrice(Math.abs(parseFloat(r.total_amount || 0)), r.currency)])
            : 'cash booking',
        kind: 'booking',
        key: id,
        commit: () => window.apiClient.deleteBooking(id),
        onCommitted: () => window.pageManager.loadTransactionsPage(),
        rerender: () => window.pageManager._renderFilteredTx(),
    });
};

// ---------------------------------------------------------------------------
// Portfolios page
// ---------------------------------------------------------------------------

const KNOWN_BROKERS_HINTS = {
    'myinvestor':            { website: 'https://myinvestor.es',                  description: 'Spanish online bank and low-cost broker.' },
    'indexa capital':        { website: 'https://indexacapital.com',              description: 'Spanish automated index-fund manager (robo-advisor).' },
    'degiro':                { website: 'https://www.degiro.com',                 description: 'European low-cost online broker.' },
    'trade republic':        { website: 'https://traderepublic.com',              description: 'European mobile-first broker and savings app.' },
    'coinbase':              { website: 'https://www.coinbase.com',               description: 'Cryptocurrency exchange and brokerage.' },
    'binance':               { website: 'https://www.binance.com',                description: 'Cryptocurrency exchange.' },
    'mintos':                { website: 'https://www.mintos.com',                 description: 'Peer-to-peer lending marketplace.' },
    'bondora':               { website: 'https://www.bondora.com',                description: 'Peer-to-peer lending platform.' },
    'interactive brokers':   { website: 'https://www.interactivebrokers.com',     description: 'Global online broker with broad market access.' },
    'ibkr':                  { website: 'https://www.interactivebrokers.com',     description: 'Global online broker with broad market access.' },
    'etoro':                 { website: 'https://www.etoro.com',                  description: 'Multi-asset social-investing broker.' },
    'revolut':               { website: 'https://www.revolut.com',                description: 'Fintech app with investing and trading features.' },
    'xtb':                   { website: 'https://www.xtb.com',                    description: 'European online broker (stocks, ETFs, CFDs).' },
};

// Reflects the selected/edited account type (brokerage vs bank) onto the
// Add/Edit Broker modal's title and "Broker website" field — bank accounts
// have no "known broker" auto-fill concept, so the website field is hidden
// and the copy switches from "Broker" to the more generic "Account".
function _updatePortfolioModalForType(accountType) {
    const isBank   = accountType === 'bank';
    const isEdit   = !!document.getElementById('portfolioEditId').value;
    const titleEl  = document.getElementById('portfolioModalTitle');
    const siteGroup = document.getElementById('portfolioWebsiteGroup');
    if (titleEl) {
        titleEl.textContent = isBank
            ? (isEdit ? 'Edit account' : 'Add account')
            : (isEdit ? 'Edit broker' : 'Add broker');
    }
    if (siteGroup) siteGroup.style.display = isBank ? 'none' : '';
    // A bank account has no holdings, so nothing to leave out of returns.
    const exclGroup = document.getElementById('portfolioExcludePerfGroup');
    if (exclGroup) exclGroup.style.display = isBank ? 'none' : '';
    // Bank accounts have no website concept — clear any typed value so a
    // stale website never rides along in the payload once the field is
    // hidden (not just visually hidden with leftover data).
    if (isBank) {
        const websiteEl = document.getElementById('portfolioWebsite');
        if (websiteEl) websiteEl.value = '';
    }
}

function setupPortfoliosPage() {
    const addBtn = document.getElementById('addPortfolioBtn');
    const form   = document.getElementById('portfolioForm');
    const modal  = document.getElementById('portfolioModal');
    if (!addBtn || !form || !modal) return;

    // Always use getOrCreateInstance so all code shares the same Bootstrap
    // modal object — creating a second instance via `new bootstrap.Modal()`
    // overwrites Bootstrap's registry, causing the dismiss buttons to call
    // hide() on the wrong (non-shown) instance and do nothing.
    const bsModal = bootstrap.Modal.getOrCreateInstance(modal);

    const nameInput = document.getElementById('portfolioName');
    nameInput && nameInput.addEventListener('input', () => {
        const hint = KNOWN_BROKERS_HINTS[nameInput.value.trim().toLowerCase()];
        if (!hint) return;
        const desc = document.getElementById('portfolioDescription');
        const site = document.getElementById('portfolioWebsite');
        if (desc && !desc.value) desc.value = hint.description;
        if (site && !site.value) site.value = hint.website;
    });

    const typeSelEl = document.getElementById('portfolioAccountType');
    typeSelEl && typeSelEl.addEventListener('change', () => {
        _updatePortfolioModalForType(typeSelEl.value);
    });

    addBtn.addEventListener('click', () => {
        document.getElementById('portfolioEditId').value = '';
        document.getElementById('portfolioName').value = '';
        document.getElementById('portfolioCurrency').value = 'EUR';
        document.getElementById('portfolioDescription').value = '';
        document.getElementById('portfolioWebsite').value = '';
        const managedEl = document.getElementById('portfolioManaged');
        if (managedEl) managedEl.checked = false;
        const exclPerfEl = document.getElementById('portfolioExcludePerf');
        if (exclPerfEl) exclPerfEl.checked = false;
        const countryEl = document.getElementById('portfolioCustodyCountry');
        if (countryEl) { countryEl.value = ''; countryEl.placeholder = 'e.g. ES'; }
        const typeSel = document.getElementById('portfolioAccountType');
        if (typeSel) { typeSel.value = 'brokerage'; typeSel.disabled = false; }
        const typeHint = document.getElementById('portfolioAccountTypeHint');
        if (typeHint) typeHint.textContent = '';
        _updatePortfolioModalForType('brokerage');
        bsModal.show();
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const id   = document.getElementById('portfolioEditId').value;
        const data = {
            name: document.getElementById('portfolioName').value.trim(),
            base_currency: document.getElementById('portfolioCurrency').value.trim() || 'EUR',
            description: document.getElementById('portfolioDescription').value.trim() || null,
            website: document.getElementById('portfolioWebsite').value.trim() || null,
            is_managed: !!(document.getElementById('portfolioManaged') && document.getElementById('portfolioManaged').checked),
            exclude_from_performance: !!(document.getElementById('portfolioExcludePerf') && document.getElementById('portfolioExcludePerf').checked),
            // An empty field clears the country (the API takes an explicit null).
            custody_country: ((document.getElementById('portfolioCustodyCountry') || {}).value || '').trim().toUpperCase() || null,
        };
        if (!id) {
            const typeSel = document.getElementById('portfolioAccountType');
            data.account_type = typeSel ? typeSel.value : 'brokerage';
            // Defense in depth: bank accounts never carry a website, even if
            // the clear-on-toggle in _updatePortfolioModalForType was somehow
            // bypassed and the input still has a stale value.
            if (data.account_type === 'bank') data.website = null;
        }
        try {
            if (id) {
                await window.apiClient.updatePortfolio(parseInt(id), data);
            } else {
                await window.apiClient.createPortfolio(data);
            }
            bsModal.hide();
            window.pageManager.loadPortfoliosPage();
            // Invalidate portfolio dropdown cache on transactions page
            const filter = document.getElementById('txPortfolioFilter');
            if (filter) { filter.innerHTML = '<option value="">All Portfolios</option>'; }
        } catch (err) {
            notify('Error saving portfolio: ' + err.message);
        }
    });
}

window.setAssetPrice = async function(id, symbol, currency) {
    const val = await noteDialog({
        title: 'Set manual price',
        message: `Set a manual price for ${symbol}${currency ? ' (' + currency + ')' : ''}. The daily price update will stop overwriting it.`,
        confirmLabel: 'Set price',
        placeholder: 'e.g. 12.50',
    });
    if (val === null || val === '') return;
    // Accept a decimal comma ("12,50") as well as a dot.
    const price = parseFloat(val.replace(',', '.'));
    if (!(price > 0)) { notify('Please enter a positive number.'); return; }
    try {
        await window.apiClient.setAssetPrice(id, price);
        window.pageManager.loadAssetsPage();
    } catch (e) {
        notify('Error setting price: ' + errText(e));
    }
};

window.editPortfolio = function(id, name, currency, description, website, accountType, isManaged, excludePerf, custodyCountry, suggestedCountry) {
    document.getElementById('portfolioEditId').value           = id;
    document.getElementById('portfolioName').value             = name;
    document.getElementById('portfolioCurrency').value         = currency;
    document.getElementById('portfolioDescription').value      = description === 'null' ? '' : (description || '');
    document.getElementById('portfolioWebsite').value          = website === 'null' ? '' : (website || '');
    const managedEl = document.getElementById('portfolioManaged');
    if (managedEl) managedEl.checked = !!Number(isManaged);
    const exclPerfEl = document.getElementById('portfolioExcludePerf');
    if (exclPerfEl) exclPerfEl.checked = !!Number(excludePerf);
    const countryEl = document.getElementById('portfolioCustodyCountry');
    if (countryEl) {
        countryEl.value = custodyCountry || '';
        // A known broker's usual country is only a hint: the user confirms it.
        countryEl.placeholder = suggestedCountry ? `probably ${suggestedCountry}` : 'e.g. ES';
    }
    const resolvedType = (accountType === 'null' || !accountType) ? 'brokerage' : accountType;
    const typeSel = document.getElementById('portfolioAccountType');
    if (typeSel) { typeSel.value = resolvedType; typeSel.disabled = true; }
    const typeHint = document.getElementById('portfolioAccountTypeHint');
    if (typeHint) typeHint.textContent = "Account type can't be changed after creation.";
    _updatePortfolioModalForType(resolvedType);
    bootstrap.Modal.getOrCreateInstance(document.getElementById('portfolioModal')).show();
};

window.deletePortfolio = async function(id, name) {
    if (!(await confirmDialog({ title: 'Delete portfolio', message: `Delete portfolio "${name}"?\n\nIts transactions are kept but no longer linked to any portfolio.`, danger: true }))) return;
    try {
        await window.apiClient.deletePortfolio(id);
        window.pageManager.loadPortfoliosPage();
        const filter = document.getElementById('txPortfolioFilter');
        if (filter) { filter.innerHTML = '<option value="">All Portfolios</option>'; }
    } catch (err) {
        notify('Error deleting portfolio: ' + errText(err));
    }
};

window.clearPortfolioTransactions = async function(id, name) {
    const modal = document.getElementById('clearTransactionsModal');
    const bsModal = bootstrap.Modal.getOrCreateInstance(modal);
    const nameEl = document.getElementById('clearPortfolioName');
    const checkbox = document.getElementById('clearConfirmCheck');
    const bookingsCheck = document.getElementById('clearIncludeBookings');
    const confirmBtn = document.getElementById('clearTransactionsConfirmBtn');
    const backupBtn = document.getElementById('clearModalBackupBtn');

    // Reset state
    nameEl.textContent = name;
    checkbox.checked = false;
    if (bookingsCheck) bookingsCheck.checked = true;
    confirmBtn.disabled = true;

    checkbox.onchange = () => { confirmBtn.disabled = !checkbox.checked; };

    backupBtn.onclick = async () => {
        try {
            await window.apiClient.downloadBlob(
                window.apiClient.baseURL + '/api/v1/export/backup',
                'pfm-backup.db'
            );
        } catch (err) { notify('Backup error: ' + errText(err)); }
    };

    confirmBtn.onclick = async () => {
        confirmBtn.disabled = true;
        const includeBookings = bookingsCheck ? bookingsCheck.checked : false;
        try {
            const url = window.apiClient.baseURL + `/api/v1/portfolios/${id}/transactions` +
                (includeBookings ? '?include_bookings=true' : '');
            const resp = await fetch(url, { method: 'DELETE', headers: { 'X-API-Key': window.apiClient.apiKey } });
            const data = await resp.json();
            if (!resp.ok) throw pfmHttpError(resp, data.detail || resp.statusText);
            bsModal.hide();
            checkbox.checked = false;
            const bkMsg = data.deleted_bookings ? ` + ${data.deleted_bookings} ${pluralWord(data.deleted_bookings, 'booking')}` : '';
            window.showToast(`Deleted ${data.deleted} transaction${data.deleted !== 1 ? 's' : ''}${bkMsg} from ${name}.`, 'success');
            window.pageManager.loadPortfoliosPage();
        } catch (err) {
            notify('Error clearing transactions: ' + errText(err));
            confirmBtn.disabled = false;
        }
    };

    bsModal.show();
};

// ---------------------------------------------------------------------------
// Import / Export page (inline, no modals)
// ---------------------------------------------------------------------------

function setupImportExportPage() {
    // --- File import section ---
    const fileBroker      = document.getElementById('ioFileBroker');
    const ioFilePortfolio = document.getElementById('ioFilePortfolio');
    const fileInput       = document.getElementById('ioFileInput');
    const fileInputWrap   = document.getElementById('ioFileInputWrap');
    const filePasteWrap   = document.getElementById('ioFilePasteWrap');
    const filePasteArea   = document.getElementById('ioFilePasteArea');
    const fileHint        = document.getElementById('ioFileHint');
    const fileStep1       = document.getElementById('ioFileStep1');
    const fileStep2       = document.getElementById('ioFileStep2');
    const fileParseBtn    = document.getElementById('ioFileParseBtn');
    const fileSaveBtn     = document.getElementById('ioFileSaveBtn');
    const fileBackBtn     = document.getElementById('ioFileBackBtn');
    const filePreview     = document.getElementById('ioFilePreview');
    if (!fileBroker) return;

    let parsedFile = [];
    let parsedFileBookings = [];
    let parsedFileDeposits = [];
    let _filePortfolios = [];

    // Populate portfolio dropdown and keep a local copy for broker auto-matching.
    // Imported broker CSVs carry investment transactions — exclude bank
    // accounts so they can never become an import target (transactions never
    // belong to a bank-type portfolio).
    (async () => {
        if (ioFilePortfolio && ioFilePortfolio.options.length <= 1) {
            try {
                _filePortfolios = (await window.apiClient.getPortfolios()).filter(p => p.account_type !== 'bank');
                _filePortfolios.forEach(p => {
                    const opt = document.createElement('option');
                    opt.value = p.id; opt.textContent = p.name;
                    ioFilePortfolio.appendChild(opt);
                });
            } catch (e) { /* silent */ }
        }
    })();

    // Map broker dropdown value → canonical portfolio name fragment for auto-selection.
    const BROKER_TO_PORTFOLIO = {
        indexacapital:    'indexa',
        myinvestor:       'myinvestor',
        myinvestor_paste: 'myinvestor',
        mintos:           'mintos',
        coinbase:         'coinbase',
    };

    fileBroker.addEventListener('change', () => {
        const isPaste = fileBroker.value === 'myinvestor_paste';
        if (fileInputWrap) fileInputWrap.style.display = isPaste ? 'none' : '';
        if (filePasteWrap) filePasteWrap.style.display = isPaste ? '' : 'none';
        const h = BROKER_HINTS[fileBroker.value];
        // BROKER_HINTS is a static literal — safe for innerHTML. Never interpolate user/server data here.
        if (h) { fileHint.innerHTML = h; fileHint.style.display = ''; }
        else fileHint.style.display = 'none';
        // Auto-select portfolio matching the chosen broker (user can override).
        if (ioFilePortfolio && _filePortfolios.length) {
            const fragment = BROKER_TO_PORTFOLIO[fileBroker.value];
            if (fragment) {
                const match = _filePortfolios.find(p => p.name.toLowerCase().includes(fragment));
                ioFilePortfolio.value = match ? match.id : '';
            } else {
                ioFilePortfolio.value = '';
            }
        }
    });

    function fileShowStep1() {
        fileStep1.style.display = ''; fileStep2.style.display = 'none';
        fileParseBtn.style.display = ''; fileSaveBtn.style.display = 'none';
        fileBackBtn.style.display = 'none';
        parsedFile = [];
        parsedFileBookings = [];
        parsedFileDeposits = [];
        if (filePasteArea) filePasteArea.value = '';
    }

    fileBackBtn.addEventListener('click', fileShowStep1);

    fileParseBtn.addEventListener('click', async () => {
        const broker   = fileBroker.value;
        const isPaste  = broker === 'myinvestor_paste';
        const file     = isPaste ? null : fileInput.files[0];
        const pasteText = isPaste && filePasteArea ? filePasteArea.value.trim() : '';
        if (!broker)              { notify('Please select a broker.'); return; }
        if (!isPaste && !file)    { notify('Please select a file.'); return; }
        if (isPaste && !pasteText){ notify('Please paste statement text first.'); return; }
        const uploadFile = isPaste
            ? new File([pasteText], 'myinvestor_paste.txt', { type: 'text/plain' })
            : file;
        fileParseBtn.disabled = true;
        fileParseBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Parsing…';
        try {
            const data = await window.apiClient.uploadBrokerFile(broker, uploadFile);
            parsedFile = data.transactions || [];
            parsedFileBookings = data.bookings || [];
            parsedFileDeposits = data.deposits || [];
            fileStep1.style.display = 'none'; fileStep2.style.display = '';
            fileParseBtn.style.display = 'none'; fileBackBtn.style.display = '';
            fileSaveBtn.style.display = (parsedFile.length > 0 || parsedFileBookings.length > 0 || parsedFileDeposits.length > 0) ? '' : 'none';
            let html = _buildPreviewTable(parsedFile, parsedFileBookings, parsedFileDeposits);
            if (data.skipped_count > 0) html += `<p class="text-muted small mt-2">${data.skipped_count} ${pluralWord(data.skipped_count, 'row')} skipped.</p>`;
            filePreview.innerHTML = html;
            _wireImportSymbolSearch(filePreview);
        } catch (err) {
            notify('Error parsing file: ' + errText(err));
        } finally {
            fileParseBtn.disabled = false;
            fileParseBtn.innerHTML = '<i class="bi bi-search me-1"></i>Parse file';
        }
    });

    fileSaveBtn.addEventListener('click', async () => {
        const selected = Array.from(document.querySelectorAll('#ioFilePreview .file-tx-select:checked'))
            .map(cb => {
                const tx = Object.assign({}, parsedFile[parseInt(cb.dataset.idx)]);
                const inp = cb.closest('tr')?.querySelector('.symbol-edit');
                if (inp && inp.value.trim()) tx.symbol = inp.value.trim().toUpperCase();
                return tx;
            });
        const selectedDeps = Array.from(document.querySelectorAll('#ioFilePreview .file-dep-select:checked'))
            .map(cb => parsedFileDeposits[parseInt(cb.dataset.idx)]);
        const selectedBookings = _selectedBookings(document, '#ioFilePreview .file-bk-select', parsedFileBookings);
        if (selected.length === 0 && selectedBookings.length === 0 && selectedDeps.length === 0) {
            notify(importNothingSelectedText(parsedFile, parsedFileBookings, parsedFileDeposits), 'info');
            return;
        }
        const missingDate = selected.filter(t => !t.date || !String(t.date).trim());
        if (missingDate.length > 0) {
            notify(`Please fill in a date for: ${missingDate.map(t => t.symbol || '(row)').join(', ')}`);
            return;
        }
        fileSaveBtn.disabled = true;
        fileSaveBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Saving…';
        try {
            const filePortfolioId = ioFilePortfolio && ioFilePortfolio.value ? parseInt(ioFilePortfolio.value) : null;
            const claimed = importClaimedIds(parsedFile, _checkedIdxs(document, '#ioFilePreview .file-tx-select'),
                parsedFileBookings, _checkedIdxs(document, '#ioFilePreview .file-bk-select'));
            const result = await window.apiClient.saveImportedTransactions(selected, selectedBookings, filePortfolioId, _dupAction(), selectedDeps, claimed);
            showImportResult(result, { actions: [_VIEW_TX_ACTION] });
            fileShowStep1();
        } catch (err) {
            notify('Error saving: ' + errText(err));
        } finally {
            fileSaveBtn.disabled = false;
            fileSaveBtn.innerHTML = '<i class="bi bi-check-lg me-1"></i>Save selected';
        }
    });

    // --- Text / LLM import section ---
    const textarea       = document.getElementById('ioTextarea');
    const textStep1      = document.getElementById('ioTextStep1');
    const textStep2      = document.getElementById('ioTextStep2');
    const extractBtn     = document.getElementById('ioTextExtractBtn');
    const textSaveBtn    = document.getElementById('ioTextSaveBtn');
    const ioTextPortfolio = document.getElementById('ioTextPortfolio');
    const textBackBtn    = document.getElementById('ioTextBackBtn');
    const textPreview    = document.getElementById('ioTextPreview');
    if (!textarea) return;

    // Populate portfolio dropdown asynchronously — AI-extracted rows are
    // investment transactions, so exclude bank accounts as import targets.
    (async () => {
        if (ioTextPortfolio && ioTextPortfolio.options.length <= 1) {
            try {
                const portfolios = (await window.apiClient.getPortfolios()).filter(p => p.account_type !== 'bank');
                portfolios.forEach(p => {
                    const opt = document.createElement('option');
                    opt.value = p.id; opt.textContent = p.name;
                    ioTextPortfolio.appendChild(opt);
                });
            } catch (e) { /* silent */ }
        }
    })();

    let extractedText = [];
    let extractedTextBookings = [];

    function textShowStep1() {
        textStep1.style.display = ''; textStep2.style.display = 'none';
        extractBtn.style.display = ''; textSaveBtn.style.display = 'none';
        textBackBtn.style.display = 'none';
        extractedText = [];
        extractedTextBookings = [];
    }

    textBackBtn.addEventListener('click', textShowStep1);

    extractBtn.addEventListener('click', async () => {
        const text = textarea.value.trim();
        if (!text) { notify('Please paste some broker statement text first.'); return; }
        extractBtn.disabled = true;
        extractBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Extracting…';
        try {
            // Async: extract trades+dividends and cash movements via a background
            // job and poll, so a big statement can't trip the gateway timeout.
            const result = await window.apiClient.extractTransactionsAndBookings(text, (secs) => {
                extractBtn.innerHTML = `<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Extracting… ${secs}s`;
            });
            extractedText = result.transactions || [];
            extractedTextBookings = result.bookings || [];

            // Flag rows that already exist in the DB (best-effort), same as the
            // file-upload preview.
            try {
                const ioPid = ioTextPortfolio && ioTextPortfolio.value ? parseInt(ioTextPortfolio.value) : null;
                const previewTx = extractedText.map(tx => ({
                    symbol: tx.symbol, name: tx.asset_name || tx.symbol, asset_type: 'stock',
                    tx_type: tx.tx_type, date: tx.date, quantity: tx.quantity, price: tx.price,
                    currency: tx.currency || 'EUR', fees: parseFloat(tx.fees) || 0.0
                }));
                const chk = await window.apiClient.checkDuplicates(previewTx, extractedTextBookings, ioPid);
                (chk.transactions || []).forEach((t, i) => { if (extractedText[i]) Object.assign(extractedText[i], { is_duplicate: t.is_duplicate, duplicate_of: t.duplicate_of }); });
                (chk.bookings || []).forEach((b, i) => { if (extractedTextBookings[i]) Object.assign(extractedTextBookings[i], { is_duplicate: b.is_duplicate, duplicate_reason: b.duplicate_reason, duplicate_of: b.duplicate_of }); });
            } catch (e) { /* flagging is optional */ }

            textStep1.style.display = 'none'; textStep2.style.display = '';
            extractBtn.style.display = 'none'; textBackBtn.style.display = '';
            textSaveBtn.style.display = (extractedText.length > 0 || extractedTextBookings.length > 0) ? '' : 'none';
            // A failed cash-movement pass keeps the trades and says so here.
            const extractWarnHtml = (result.warnings || []).map(w =>
                `<div class="alert alert-warning py-1 mb-2 small"><i class="bi bi-exclamation-triangle me-1" aria-hidden="true"></i>${esc(w)}</div>`).join('');
            const dupControl = _dupControl(extractedText, extractedTextBookings);
            const dupBadge = '<span class="badge pfm-chip pfm-tag pfm-chip-warn ms-1">Duplicate</span>';
            // Cash movements extracted from free text/emails often have no
            // explicit date in the source (e.g. a broker notification that
            // states "Nueva aportación: 800,00 €" with the date only in the
            // email metadata) — render a Date input per row so it can be
            // filled in manually, same as the transactions table below.
            const bookingRows = extractedTextBookings.map((b, i) => `
                <tr class="${b.is_duplicate ? 'table-warning' : ''}">
                    <td><input class="form-check-input io-bk-select" type="checkbox" ${b.is_duplicate ? '' : 'checked'} data-idx="${i}"></td>
                    <td>${escapeForAttr(b.action)}</td>
                    <td><input type="date" class="form-control form-control-sm" id="iobk_date_${i}" value="${escapeForAttr(b.date || '')}">
                        ${_bookingDupBadge(b)}</td>
                    <td>${b.amount.toFixed(2)} ${escapeForAttr(b.currency)}</td>
                    <td>${escapeForAttr(b.broker || '')}</td>
                </tr>`).join('');
            const bookingsSummary = extractedTextBookings.length > 0
                ? `<div class="alert alert-info py-1 mb-2 small"><i class="bi bi-bank me-1"></i><strong>${extractedTextBookings.length} cash ${pluralWord(extractedTextBookings.length, 'movement')}</strong> detected — saved with the transactions.</div>
                   <div class="table-responsive mb-2"><table class="table table-sm table-hover">
                   <thead><tr><th></th><th>Type</th><th>Date</th><th>Amount</th><th>Broker</th></tr></thead>
                   <tbody>${bookingRows}</tbody></table></div>`
                : '';
            const rows = extractedText.map((tx, i) => `
                <tr class="${tx.is_duplicate ? 'table-warning' : ''}">
                    <td><input class="form-check-input io-tx-select" type="checkbox" ${tx.is_duplicate ? '' : 'checked'} data-idx="${i}" data-dup="${tx.is_duplicate ? '1' : '0'}"></td>
                    <td>${withDateMark(`<input type="date" class="form-control form-control-sm" id="iotx_date_${i}" value="${escapeForAttr(txDateInputValue(tx.date))}">`, tx)}
                        ${tx.is_duplicate ? dupBadge : ''}</td>
                    <td>
                        <input type="text" class="form-control form-control-sm mb-1" id="iotx_symbol_${i}" value="${escapeForAttr(tx.symbol || '')}" placeholder="Symbol">
                        <input type="text" class="form-control form-control-sm" id="iotx_name_${i}" value="${escapeForAttr(tx.asset_name || '')}" placeholder="Name">
                    </td>
                    <td>
                        <select class="form-select form-select-sm" id="iotx_type_${i}">
                            ${['buy','sell','dividend','interest'].map(t => `<option value="${t}" ${(tx.tx_type||'') === t ? 'selected' : ''}>${txTypeLabel(t)}</option>`).join('')}
                        </select>
                    </td>
                    <td><input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="qty" data-min="0" class="form-control form-control-sm" id="iotx_qty_${i}" value="${tx.quantity || 0}"></td>
                    <td>
                        <input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="price" data-min="0" class="form-control form-control-sm mb-1" id="iotx_price_${i}" value="${tx.price || 0}">
                        <input type="text" class="form-control form-control-sm" id="iotx_currency_${i}" value="${escapeForAttr(tx.currency || 'EUR')}" maxlength="3" style="width:5ch">
                    </td>
                    <td><input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="money" data-min="0" class="form-control form-control-sm" id="iotx_fees_${i}" value="${parseFloat(tx.fees)||0}"></td>
                </tr>`).join('');
            textPreview.innerHTML = extractWarnHtml + (extractedText.length === 0
                ? (bookingsSummary + dupControl || '<div class="alert alert-warning">No transactions or cash movements could be extracted.</div>')
                : bookingsSummary + dupControl
                   + `<p class="text-muted small mb-2">Found <strong>${extractedText.length}</strong> ${pluralWord(extractedText.length, 'transaction')}. Uncheck any to skip.</p>
                   <div class="table-responsive"><table class="table table-sm table-hover">
                   <thead><tr><th></th><th>Date</th><th>Asset</th><th>Type</th><th>Qty</th><th>Price / Cur</th><th>Fees</th></tr></thead>
                   <tbody>${rows}</tbody></table></div>${txDateFootnoteHtml(extractedText)}`);
        } catch (err) {
            notify('Error extracting: ' + errText(err));
        } finally {
            extractBtn.disabled = false;
            extractBtn.innerHTML = '<i class="bi bi-magic me-1"></i>Extract';
        }
    });

    textSaveBtn.addEventListener('click', async () => {
        const checkedIdxs = Array.from(document.querySelectorAll('#ioTextPreview .io-tx-select:checked'))
            .map(cb => parseInt(cb.dataset.idx));
        const checkedBookingIdxs = new Set(Array.from(document.querySelectorAll('#ioTextPreview .io-bk-select:checked'))
            .map(cb => parseInt(cb.dataset.idx)));
        if (checkedIdxs.length === 0 && checkedBookingIdxs.size === 0) {
            notify('Nothing selected to save.'); return;
        }
        const normalized = checkedIdxs.map(i => ({
            symbol: document.getElementById(`iotx_symbol_${i}`).value,
            name: document.getElementById(`iotx_name_${i}`).value || document.getElementById(`iotx_symbol_${i}`).value,
            asset_type: 'stock',
            tx_type: document.getElementById(`iotx_type_${i}`).value,
            date: mergeTxDateTime(document.getElementById(`iotx_date_${i}`).value, extractedText[i] && extractedText[i].date),
            quantity: parseFloat(document.getElementById(`iotx_qty_${i}`).value) || 0,
            price: parseFloat(document.getElementById(`iotx_price_${i}`).value) || 0,
            currency: (document.getElementById(`iotx_currency_${i}`).value || 'EUR').toUpperCase(),
            fees: parseFloat(document.getElementById(`iotx_fees_${i}`).value) || 0,
            notes: extractedText[i] ? (extractedText[i].raw_text || '') : ''
        }));
        const missingDate = normalized.filter(t => !t.date || !t.date.trim());
        if (missingDate.length > 0) {
            notify(`Please fill in a date for: ${missingDate.map(t => t.symbol || '(row)').join(', ')}`);
            return;
        }
        // Cash movements can arrive with no date (see extraction step) —
        // pull back whatever the user filled in and refuse to save any that
        // are still blank, same guard as the transactions above.
        // A ticked duplicate is sent with force (see _selectedBookings).
        const bookingsToSave = extractedTextBookings
            .map((b, i) => Object.assign({}, b, {
                date: (document.getElementById(`iobk_date_${i}`)?.value || '').trim(),
                force: !!b.is_duplicate
            }))
            .filter((b, i) => checkedBookingIdxs.has(i));
        const missingBookingDate = bookingsToSave.filter(b => !b.date);
        if (missingBookingDate.length > 0) {
            notify(`Please fill in a date for ${pluralWord(missingBookingDate.length, 'this cash movement', 'these cash movements')}: ${missingBookingDate.map(b => `${b.action} ${b.amount.toFixed(2)} ${b.currency}`).join(', ')}`);
            return;
        }
        textSaveBtn.disabled = true;
        textSaveBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Saving…';
        try {
            const ioPortfolioId = ioTextPortfolio && ioTextPortfolio.value ? parseInt(ioTextPortfolio.value) : null;
            const claimed = importClaimedIds(extractedText, checkedIdxs, extractedTextBookings, [...checkedBookingIdxs]);
            const result = await window.apiClient.saveImportedTransactions(normalized, bookingsToSave, ioPortfolioId, _dupAction(), [], claimed);
            showImportResult(result, { actions: [_VIEW_TX_ACTION] });
            textShowStep1();
            textarea.value = '';
            if (_ioDataTabLoaded) loadBookings(); else _ioDataTabLoaded = false;
        } catch (err) {
            notify('Error saving: ' + errText(err));
        } finally {
            textSaveBtn.disabled = false;
            textSaveBtn.innerHTML = '<i class="bi bi-check-lg me-1"></i>Save selected';
        }
    });

    // --- Bank Statement import (reuses Spending page logic with different element ids) ---
    const ioSpAccountSelect = document.getElementById('ioSpImportAccountSelect');
    if (ioSpAccountSelect && ioSpAccountSelect.options.length <= 1) {
        (async () => {
            try {
                const portfolios = await window.apiClient.getPortfolios();
                portfolios.filter(p => p.account_type === 'bank').forEach(p => {
                    const opt = document.createElement('option');
                    opt.value = p.id; opt.textContent = p.name;
                    ioSpAccountSelect.appendChild(opt);
                });
            } catch (e) { /* silent */ }
        })();
    }
    _wireSpendingImportModal({
        parseBtn: 'ioSpParseBtn', suggestBtn: 'ioSpSuggestBtn', saveBtn: 'ioSpSaveBtn',
        preview: 'ioSpImportPreview', status: 'ioSpImportStatus', templateLink: 'ioSpDownloadTemplate',
        accountSelect: 'ioSpImportAccountSelect', accountName: 'ioSpImportAccountName',
        fileInput: 'ioSpImportFile', dupSelectId: 'ioSpDuplicateAction',
        onSaved: async () => { if (window.loadSpendingPage) await _refreshSpendingDataIfLoaded(); },
    });

    // --- Export section ---
    const ioCsvBtn = document.getElementById('ioExportCsvBtn');
    const ioPdtBtn = document.getElementById('ioExportPdtBtn');
    const ioCsvPortfolios = document.getElementById('ioExportCsvPortfolios');
    if (ioCsvPortfolios && ioCsvPortfolios.options.length === 0) {
        (async () => {
            try {
                // Investment-transaction CSV export — bank accounts have no
                // transactions, so selecting one would silently export nothing.
                const portfolios = (await window.apiClient.getPortfolios()).filter(p => p.account_type !== 'bank');
                portfolios.forEach(p => {
                    const opt = document.createElement('option');
                    opt.value = p.id; opt.textContent = p.name;
                    ioCsvPortfolios.appendChild(opt);
                });
            } catch (e) { /* silent */ }
        })();
    }
    if (ioCsvBtn) ioCsvBtn.addEventListener('click', async () => {
        try {
            const selectedIds = ioCsvPortfolios
                ? Array.from(ioCsvPortfolios.selectedOptions).map(o => o.value)
                : [];
            const qs = selectedIds.map(id => `portfolio_id=${encodeURIComponent(id)}`).join('&');
            const url = window.apiClient.baseURL + '/api/v1/export/csv' + (qs ? '?' + qs : '');
            await window.apiClient.downloadBlob(url, 'transactions.csv');
        } catch (err) { notify('Export error: ' + errText(err)); }
    });
    if (ioPdtBtn) ioPdtBtn.addEventListener('click', async () => {
        try {
            await window.apiClient.downloadBlob(window.apiClient.baseURL + '/api/v1/export/pdt', 'portfolio_pdt.xlsx');
        } catch (err) { notify('Export error: ' + errText(err)); }
    });
    const ioBackupBtn = document.getElementById('ioExportBackupBtn');
    if (ioBackupBtn) ioBackupBtn.addEventListener('click', async () => {
        try {
            await window.apiClient.downloadBlob(window.apiClient.baseURL + '/api/v1/export/backup', 'pfm-backup.db');
        } catch (err) { notify('Backup error: ' + errText(err)); }
    });
    const ioRestoreBtn = document.getElementById('ioRestoreBackupBtn');
    if (ioRestoreBtn) {
        const restoreModal = document.getElementById('restoreBackupModal');
        const bsRestoreModal = bootstrap.Modal.getOrCreateInstance(restoreModal);
        const restoreFileInput = document.getElementById('restoreFileInput');
        const restoreConfirmBtn = document.getElementById('restoreConfirmBtn');
        const restoreStatusMsg = document.getElementById('restoreStatusMsg');

        ioRestoreBtn.addEventListener('click', () => {
            restoreFileInput.value = '';
            restoreConfirmBtn.disabled = true;
            restoreStatusMsg.textContent = '';
            bsRestoreModal.show();
        });

        restoreFileInput.addEventListener('change', () => {
            restoreConfirmBtn.disabled = !restoreFileInput.files.length;
            restoreStatusMsg.textContent = '';
        });

        restoreConfirmBtn.addEventListener('click', async () => {
            const file = restoreFileInput.files[0];
            if (!file) return;
            restoreConfirmBtn.disabled = true;
            restoreStatusMsg.textContent = 'Restoring…';
            try {
                const formData = new FormData();
                formData.append('file', file);
                const resp = await fetch(
                    window.apiClient.baseURL + '/api/v1/system/restore',
                    { method: 'POST', headers: { 'X-API-Key': window.apiClient.apiKey }, body: formData }
                );
                const data = await resp.json();
                if (!resp.ok) throw pfmHttpError(resp, data.detail || resp.statusText);
                bsRestoreModal.hide();
                const backupNote = data.pre_restore_backup
                    ? ` Pre-restore snapshot saved to ${data.pre_restore_backup}.`
                    : '';
                window.alert(`Database restored successfully.${backupNote}\n\nThe page will reload.`);
                window.location.reload();
            } catch (err) {
                restoreStatusMsg.textContent = 'Error: ' + err.message;
                restoreConfirmBtn.disabled = false;
            }
        });
    }

    // --- Platform Export section ---
    (async () => {
        const platformExportBtn = document.getElementById('platformExportBtn');
        const platformExportSelect = document.getElementById('platformExportSelect');
        const platformExportPortfolio = document.getElementById('platformExportPortfolio');
        const platformExportWarning = document.getElementById('platformExportWarning');
        if (!platformExportBtn) return;

        try {
            // Yahoo Finance / Simply Wall St exports are transactions/positions
            // only — bank accounts hold neither, so exclude them here too.
            const portfolios = (await window.apiClient.getPortfolios()).filter(p => p.account_type !== 'bank');
            portfolios.forEach(p => {
                const opt = document.createElement('option');
                opt.value = p.id;
                opt.textContent = p.name;
                platformExportPortfolio.appendChild(opt);
            });
        } catch (_) {}

        platformExportBtn.addEventListener('click', async () => {
            const platform = platformExportSelect ? platformExportSelect.value : 'yahoo-finance';
            const modeEl = document.querySelector('input[name="platformExportMode"]:checked');
            const mode = modeEl ? modeEl.value : 'transactions';
            const portfolioId = platformExportPortfolio && platformExportPortfolio.value
                ? platformExportPortfolio.value : '';
            const filenames = {
                'yahoo-finance': 'yahoo_finance_portfolio.csv',
                'simply-wall-st': 'simply_wall_st_portfolio.csv',
            };
            const filename = filenames[platform] || 'portfolio.csv';
            let url = `${window.apiClient.baseURL}/api/v1/export/${platform}?mode=${mode}`;
            if (portfolioId) url += `&portfolio_id=${portfolioId}`;

            platformExportBtn.disabled = true;
            if (platformExportWarning) platformExportWarning.classList.add('d-none');

            try {
                const resp = await fetch(url, { headers: { 'X-API-Key': window.apiClient.apiKey } });
                if (!resp.ok) throw pfmHttpError(resp, 'Export failed: ' + resp.status);
                const skippedCount = parseInt(resp.headers.get('X-Skipped-Count') || '0');
                const skippedSymbols = resp.headers.get('X-Skipped-Symbols') || '';
                const blob = await resp.blob();
                const objectUrl = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = objectUrl;
                link.download = filename;
                link.click();
                URL.revokeObjectURL(objectUrl);
                if (skippedCount > 0 && platformExportWarning) {
                    platformExportWarning.textContent =
                        `${skippedCount} ${pluralWord(skippedCount, 'asset')} skipped (no ticker assigned): ${skippedSymbols}`;
                    platformExportWarning.classList.remove('d-none');
                }
            } catch (err) {
                notify('Platform export error: ' + errText(err));
            } finally {
                platformExportBtn.disabled = false;
            }
        });
    })();

    // --- Bookings section ---
    async function loadBookings() {
        const container = document.getElementById('ioBookingsTable');
        if (!container) return;
        try {
            const bookings = await window.apiClient.getBookings();
            if (bookings.length === 0) {
                container.innerHTML = '<p class="text-muted small p-3 mb-0">No bookings found.</p>';
                return;
            }
            const rows = bookings.map(b => `
                <tr data-booking-id="${b.id}">
                    <td class="pfm-date">${Fmt.date(b.date)}</td>
                    <td>${pfmTag(sentenceCase(b.action))}</td>
                    <td class="text-end">${Fmt.money(b.amount, b.currency, 2)}</td>
                    <td>${esc(b.currency)}</td>
                    <td class="text-muted small">${esc(b.portfolio_name || '')}</td>
                </tr>`).join('');
            container.innerHTML = `<table class="table table-sm table-hover mb-0">
                <thead><tr><th>Date</th><th>Action</th><th class="text-end">Amount</th><th>Currency</th><th>Portfolio</th></tr></thead>
                <tbody>${rows}</tbody>
            </table>`;
        } catch (err) {
            container.innerHTML = `<div class="p-3">${cardErrorHtml('cash bookings', err, null)}</div>`;
        }
    }

    const refreshBookingsBtn = document.getElementById('ioRefreshBookingsBtn');
    if (refreshBookingsBtn) refreshBookingsBtn.addEventListener('click', loadBookings);

    // Manual "Add booking" form (deposit / withdrawal)
    const addBookingForm = document.getElementById('addBookingForm');
    const addBookingPortfolio = document.getElementById('addBookingPortfolio');
    if (addBookingPortfolio && addBookingPortfolio.options.length <= 1) {
        (async () => {
            try {
                // Bookings are brokerage cash-flow entries (deposits/withdrawals
                // into an investment account, consumed by IRR and transfer
                // matching as "brokerage Deposit"); bank-account cash movements
                // are tracked separately via Spending's bank-statement import.
                const portfolios = (await window.apiClient.getPortfolios()).filter(p => p.account_type !== 'bank');
                portfolios.forEach(p => {
                    const opt = document.createElement('option');
                    opt.value = p.id; opt.textContent = p.name;
                    addBookingPortfolio.appendChild(opt);
                });
                selectDefaultBroker(addBookingPortfolio);
            } catch (e) { /* silent */ }
        })();
    }
    const addBookingDate = document.getElementById('addBookingDate');
    if (addBookingDate && !addBookingDate.value) {
        addBookingDate.value = pfmLocalDate();
        const b = pfmDateBounds();
        addBookingDate.min = b.min;
        addBookingDate.max = b.max;
    }
    if (addBookingForm) {
        addBookingForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const btn = addBookingForm.querySelector('button[type="submit"]');
            const currency = (document.getElementById('addBookingCurrency').value || '').trim().toUpperCase();
            const issues = {};
            if (!addBookingPortfolio || !addBookingPortfolio.value) issues.portfolio = 'Pick the broker.';
            if (!/^[A-Z]{3}$/.test(currency)) issues.currency = 'Enter a three-letter currency code, for example EUR.';
            if (!_pfmShowIssues(issues, { currency: 'addBookingCurrency', portfolio: 'addBookingPortfolio' }, addBookingForm)) return;
            const payload = {
                date: document.getElementById('addBookingDate').value,
                action: document.getElementById('addBookingAction').value,
                amount: parseFloat(document.getElementById('addBookingAmount').value),
                currency,
                portfolio_id: parseInt(addBookingPortfolio.value),
            };
            btn.disabled = true;
            const orig = btn.innerHTML;
            btn.innerHTML = '<span class="spinner-border spinner-border-sm" aria-hidden="true"></span><span class="visually-hidden">Adding</span>';
            try {
                const res = await window.apiClient.createBooking(payload);
                document.getElementById('addBookingAmount').value = '';
                pfmMarkClean(addBookingForm);
                _ioDataTabLoaded = true;
                await loadBookings();
                const row = res && res.id != null ? document.querySelector(`#ioBookingsTable tr[data-booking-id="${res.id}"]`) : null;
                btn.disabled = false;
                btn.innerHTML = orig;
                notify(`Added ${payload.action === 'Deposit' ? 'deposit' : 'withdrawal'} of ${Fmt.money(payload.amount, currency)}.`, 'success');
                // The row flashes; focus stays in the form for the next one.
                if (row) { row.classList.add('pfm-row-saved'); setTimeout(() => row.classList.remove('pfm-row-saved'), 2600); }
                document.getElementById('addBookingAmount').focus();
            } catch (err) {
                pfmShowSaveError(addBookingForm, err, { amount: 'addBookingAmount', date: 'addBookingDate', currency: 'addBookingCurrency', portfolio_id: 'addBookingPortfolio' }, 'the booking');
            } finally {
                btn.disabled = false;
                btn.innerHTML = orig;
            }
        });
    }

    let _ioDataTabLoaded = false;

    function _triggerDataTabLoad() {
        if (!_ioDataTabLoaded) { _ioDataTabLoaded = true; loadBookings(); }
    }

    // Pre-select the account/broker an Action Items "stale import" alert
    // pointed at, and surface the exact date to resume uploading from —
    // set by the nav click handler in createNavigationManager() before this
    // page loads. One-shot: cleared as soon as it's applied.
    function _applyPendingImportFocus() {
        const pending = window._pendingImportFocus;
        const banner = document.getElementById('ioPendingImportBanner');
        if (!pending) {
            if (banner) banner.style.display = 'none';
            return;
        }
        window._pendingImportFocus = null;
        if (banner) {
            banner.textContent = pending.sinceDate
                ? `Upload transactions for ${pending.portfolioName} from ${pending.sinceDate} onward.`
                : `Upload transactions for ${pending.portfolioName}.`;
            banner.style.display = '';
        }
        if (pending.accountType === 'bank') {
            const sel = document.getElementById('ioSpImportAccountSelect');
            if (sel && Array.from(sel.options).some(o => o.value === String(pending.portfolioId))) {
                sel.value = String(pending.portfolioId);
            }
        } else if (ioFilePortfolio) {
            const guess = Object.keys(BROKER_TO_PORTFOLIO).find(
                k => pending.portfolioName.toLowerCase().includes(BROKER_TO_PORTFOLIO[k])
            );
            if (guess && fileBroker) {
                fileBroker.value = guess;
                fileBroker.dispatchEvent(new Event('change'));
            }
            if (Array.from(ioFilePortfolio.options).some(o => o.value === String(pending.portfolioId))) {
                ioFilePortfolio.value = String(pending.portfolioId);
            }
        }
    }

    function setupImportExportTabs() {
        const dataBtn = document.getElementById('ioTabBtnData');
        if (dataBtn && !dataBtn._ioWired) {
            dataBtn._ioWired = true;
            dataBtn.addEventListener('shown.bs.tab', _triggerDataTabLoad);
            dataBtn.addEventListener('click', () => setTimeout(_triggerDataTabLoad, 50));
        }
        _ioDataTabLoaded = false;
        const importBtn = document.getElementById('ioTabBtnImport');
        if (importBtn && window.bootstrap) {
            const pane = document.getElementById('ioTabImport');
            if (!pane || !pane.classList.contains('active')) {
                new window.bootstrap.Tab(importBtn).show();
            }
        }
        // Wire Sync tab to load config on first show
        const syncBtn = document.getElementById('ioTabBtnSync');
        if (syncBtn && !syncBtn._syncWired) {
            syncBtn._syncWired = true;
            syncBtn.addEventListener('shown.bs.tab', () => {
                if (window._syncPageLoaded) return;
                window._syncPageLoaded = true;
                setupGoogleSheetsPage();
            });
        }
        _applyPendingImportFocus();
    }

    setupImportExportTabs();
    window.loadImportExportPage = () => setupImportExportTabs();
}

// The Import/Export page's Bank Statement card can save spending rows before
// the Spending page has ever been visited (window._spendingAllRows unset) —
// only refresh Spending's own cached data if it's actually been loaded once,
// to avoid touching DOM elements that don't exist yet.
async function _refreshSpendingDataIfLoaded() {
    if (typeof window._spendingAllRows !== 'undefined') {
        await _refreshSpendingData();
    }
}

// ---------------------------------------------------------------------------
// Google Sheets sync page
// ---------------------------------------------------------------------------
// "3 transactions, 1 dividend" from {transactions, dividends, bookings}; "" when all 0.
function pdtApiCountsText(c) {
    const one = { transactions: 'transaction', dividends: 'dividend', bookings: 'booking' };
    return Object.keys(one)
        .filter(k => c && c[k] > 0)
        .map(k => `${Fmt.num(c[k], 0)} ${c[k] === 1 ? one[k] : k}`)
        .join(', ');
}

// Server-written lines as an escaped list; "" for none.
function pdtApiListHtml(lines) {
    const items = (lines || []).filter(Boolean);
    if (!items.length) return '';
    return `<ul class="small mb-0 mt-2 ps-3">${items.map(l => `<li>${esc(l)}</li>`).join('')}</ul>`;
}

// What the PDT comparison found besides the rows to create.
function pdtApiNotesHtml(r) {
    const lines = [];
    (r.problems || []).forEach(p => lines.push(`Not pushed: ${p}`));
    (r.changed || []).forEach(c => lines.push(c));
    const extra = pdtApiCountsText(r.only_in_pdt);
    if (extra) lines.push(`Only in PDT, left alone: ${extra}.`);
    (r.notes || []).forEach(n => lines.push(n));
    return pdtApiListHtml(lines);
}

function setupGoogleSheetsPage() {
    const syncSheetInput  = document.getElementById('syncSheetId');
    const syncConfigInfo  = document.getElementById('syncConfigInfo');
    const syncStatus      = document.getElementById('syncStatus');
    const syncSaveIdBtn   = document.getElementById('syncSaveIdBtn');
    const syncSaveStatus  = document.getElementById('syncSaveStatus');
    const syncPullBtn     = document.getElementById('syncPullBtn');
    const syncPushBtn     = document.getElementById('syncPushBtn');
    const syncBackupBtn   = document.getElementById('syncBackupBtn');
    const syncDownloadBtn = document.getElementById('syncDownloadBtn');
    const pullModal       = document.getElementById('syncPullModal');
    const pushModal       = document.getElementById('syncPushModal');
    const pullConfirmBtn  = document.getElementById('syncPullConfirmBtn');
    const pushConfirmBtn  = document.getElementById('syncPushConfirmBtn');
    const pushBackupCheck = document.getElementById('syncPushBackupCheck');
    const pushModalStatus = document.getElementById('syncPushModalStatus');

    async function loadSyncConfig() {
        if (!syncConfigInfo) return;
        try {
            const cfg = await window.apiClient.getSyncConfig();
            const saStatus = cfg.service_account_configured
                ? `${pfmTag('Configured', 'good')} <code class="small">${cfg.service_account_email || ''}</code>`
                : `${pfmTag('Not configured', 'bad')} — set <code>GOOGLE_SERVICE_ACCOUNT_FILE</code>`;
            syncConfigInfo.innerHTML = `
                <div class="d-flex flex-column gap-1">
                    <div><span class="text-muted small me-2">Service account:</span>${saStatus}</div>
                    ${cfg.service_account_configured && cfg.service_account_email ?
                        `<div class="alert alert-info py-1 mb-0 small"><i class="bi bi-info-circle me-1"></i>Share your Google Sheet with <strong>${cfg.service_account_email}</strong> (Editor access).</div>` : ''}
                </div>`;
            const pdtApiInfo = document.getElementById('pdtApiInfo');
            if (pdtApiInfo) {
                pdtApiInfo.innerHTML = '<span class="text-muted small me-2">API token:</span>' + (cfg.api_token_configured
                    ? pfmTag('Configured', 'good')
                    : `${pfmTag('Not configured', 'bad')} — set <code>PDT_API_TOKEN</code> (PDT › Integrations › API)`);
            }
            const pdtBtn = document.getElementById('pdtApiPushBtn');
            if (pdtBtn) pdtBtn.disabled = !cfg.api_token_configured;
            if (cfg.default_spreadsheet_id && syncSheetInput && !syncSheetInput.value)
                syncSheetInput.value = cfg.default_spreadsheet_id;
        } catch (e) {
            if (syncConfigInfo) syncConfigInfo.innerHTML = `<span class="text-danger small">${esc(e.message)}</span>`;
        }
    }

    function setSyncStatus(msg, type = 'info') {
        if (!syncStatus) return;
        syncStatus.innerHTML = `<div class="alert alert-${type} py-2 small mb-0">${msg}</div>`;
    }

    function getSheetId() {
        return syncSheetInput && syncSheetInput.value.trim() ? syncSheetInput.value.trim() : null;
    }

    // Save spreadsheet ID explicitly
    if (syncSaveIdBtn) syncSaveIdBtn.addEventListener('click', async () => {
        const id = getSheetId();
        if (!id) { if (syncSaveStatus) syncSaveStatus.textContent = 'Enter a spreadsheet ID first.'; return; }
        try {
            syncSaveIdBtn.disabled = true;
            await window.apiClient.saveSyncConfig(id);
            if (syncSaveStatus) { syncSaveStatus.textContent = 'Saved.'; setTimeout(() => { syncSaveStatus.textContent = ''; }, 2000); }
        } catch (e) {
            if (syncSaveStatus) syncSaveStatus.textContent = `Error: ${e.message}`;
        } finally {
            syncSaveIdBtn.disabled = false;
        }
    });

    // Pull — show confirmation modal
    if (syncPullBtn) syncPullBtn.addEventListener('click', () => {
        if (pullModal && window.bootstrap) new window.bootstrap.Modal(pullModal).show();
    });

    // Pull confirmed
    if (pullConfirmBtn) pullConfirmBtn.addEventListener('click', async () => {
        const bsModal = window.bootstrap && window.bootstrap.Modal.getInstance(pullModal);
        if (bsModal) bsModal.hide();
        const sheetId = getSheetId();
        syncPullBtn.disabled = true;
        syncPullBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Pulling…';
        setSyncStatus('Pulling data from Google Sheet…');
        try {
            if (sheetId) await window.apiClient.saveSyncConfig(sheetId).catch(() => {});
            const r = await window.apiClient.syncPull(sheetId);
            setSyncStatus(
                `Pulled from <code>${esc(r.spreadsheet_id)}</code>: `
                + `${r.imported_transactions} transactions, ${r.imported_dividends} dividends, `
                + `${r.imported_bookings} bookings.`
                + (r.errors.length ? `<br>${r.errors.length} ${pluralWord(r.errors.length, 'error')}: ${esc(r.errors[0])}` : ''),
                r.errors.length ? 'warning' : 'success'
            );
        } catch (err) {
            setSyncStatus(`Pull failed: ${esc(err.message)}`, 'danger');
        } finally {
            syncPullBtn.disabled = false;
            syncPullBtn.innerHTML = '<i class="bi bi-cloud-arrow-down me-2"></i>Pull from Sheet';
        }
    });

    // Push — show confirmation modal
    if (syncPushBtn) syncPushBtn.addEventListener('click', () => {
        if (pushModalStatus) pushModalStatus.innerHTML = '';
        if (pushModal && window.bootstrap) new window.bootstrap.Modal(pushModal).show();
    });

    // Push confirmed
    if (pushConfirmBtn) pushConfirmBtn.addEventListener('click', async () => {
        const sheetId = getSheetId();
        const doBackup = pushBackupCheck && pushBackupCheck.checked;
        pushConfirmBtn.disabled = true;
        pushConfirmBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Working…';
        if (pushModalStatus) pushModalStatus.innerHTML = '';

        try {
            if (sheetId) await window.apiClient.saveSyncConfig(sheetId).catch(() => {});

            if (doBackup) {
                if (pushModalStatus) pushModalStatus.innerHTML = '<div class="alert alert-info py-1 small mb-2"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Duplicating data tabs as backup…</div>';
                const bk = await window.apiClient.syncBackup(sheetId);
                if (pushModalStatus) pushModalStatus.innerHTML = `<div class="alert alert-success py-1 small mb-2"><i class="bi bi-check-circle me-1"></i>Backup tabs updated: <a href="${bk.backup_url}" target="_blank">open sheet</a></div>`;
            }

            if (pushModalStatus) pushModalStatus.innerHTML += '<div class="alert alert-info py-1 small mb-0"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Pushing data…</div>';
            const r = await window.apiClient.syncPush(sheetId);

            const bsModal = window.bootstrap && window.bootstrap.Modal.getInstance(pushModal);
            if (bsModal) bsModal.hide();
            setSyncStatus(
                `Pushed to <a href="${esc(r.spreadsheet_url)}" target="_blank" rel="noopener">${esc(r.spreadsheet_id)}</a>: `
                + `${r.transactions_written} transactions, ${r.dividends_written} dividends, `
                + `${r.bookings_written} bookings.`
                + (r.warnings || []).map(w => `<br><i class="bi bi-exclamation-triangle me-1"></i>${esc(w)}`).join(''),
                (r.warnings || []).length ? 'warning' : 'success'
            );
        } catch (err) {
            if (pushModalStatus) pushModalStatus.innerHTML += `<div class="alert alert-danger py-1 small mb-0">${esc(err.message)}</div>`;
        } finally {
            pushConfirmBtn.disabled = false;
            pushConfirmBtn.innerHTML = '<i class="bi bi-cloud-arrow-up me-2"></i>Push';
        }
    });

    // Standalone backup button — overwrites fixed Backup tabs in same sheet
    if (syncBackupBtn) syncBackupBtn.addEventListener('click', async () => {
        const sheetId = getSheetId();
        syncBackupBtn.disabled = true;
        syncBackupBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Backing up…';
        setSyncStatus('Duplicating data tabs as backup tabs…');
        try {
            const bk = await window.apiClient.syncBackup(sheetId);
            setSyncStatus(`Backup tabs updated: <a href="${bk.backup_url}" target="_blank">open sheet</a>`, 'success');
        } catch (err) {
            setSyncStatus(`Backup failed: ${esc(err.message)}`, 'danger');
        } finally {
            syncBackupBtn.disabled = false;
            syncBackupBtn.innerHTML = '<i class="bi bi-copy me-2"></i>Backup tabs';
        }
    });

    // Download as Excel
    if (syncDownloadBtn) syncDownloadBtn.addEventListener('click', async () => {
        const sheetId = getSheetId();
        syncDownloadBtn.disabled = true;
        syncDownloadBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Downloading…';
        setSyncStatus('Exporting sheet as Excel…');
        try {
            await window.apiClient.syncDownload(sheetId, 'xlsx');
            setSyncStatus('Excel file downloaded.', 'success');
        } catch (err) {
            setSyncStatus(`Download failed: ${esc(err.message)}`, 'danger');
        } finally {
            syncDownloadBtn.disabled = false;
            syncDownloadBtn.innerHTML = '<i class="bi bi-file-earmark-arrow-down me-2"></i>Download as Excel';
        }
    });

    // Direct PDT API push: preview first, then create only what PDT lacks
    const pdtApiBtn    = document.getElementById('pdtApiPushBtn');
    const pdtApiStatus = document.getElementById('pdtApiStatus');
    const PDT_API_BTN_HTML = '<i class="bi bi-cloud-arrow-up me-2"></i>Push to PDT';

    function setPdtApiStatus(html, type = 'info') {
        if (pdtApiStatus) pdtApiStatus.innerHTML = `<div class="alert alert-${type} py-2 small mb-0">${html}</div>`;
    }

    function setPdtApiBusy(label) {
        if (!pdtApiBtn) return;
        pdtApiBtn.disabled = !!label;
        pdtApiBtn.innerHTML = label
            ? `<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>${esc(label)}`
            : PDT_API_BTN_HTML;
    }

    async function runPdtApiPush(force) {
        setPdtApiBusy('Sending to PDT…');
        const r = await window.apiClient.pdtApiSync(true, force);
        const made = pdtApiCountsText(r.created);
        setPdtApiStatus(
            `Created in PDT: ${esc(made || 'nothing')}.` + pdtApiNotesHtml(r),
            (r.problems || []).length ? 'warning' : 'success'
        );
    }

    if (pdtApiBtn) pdtApiBtn.addEventListener('click', async () => {
        setPdtApiBusy('Checking PDT…');
        if (pdtApiStatus) pdtApiStatus.innerHTML = '';
        try {
            const plan = await window.apiClient.pdtApiSync(false);
            const todo = pdtApiCountsText(plan.to_create);
            if (!todo) {
                setPdtApiStatus(
                    `PDT is up to date (${esc(pdtApiCountsText(plan.in_sync) || 'no rows')}).` + pdtApiNotesHtml(plan),
                    (plan.problems || []).length ? 'warning' : 'success'
                );
                return;
            }
            const ok = await confirmDialog({
                title: 'Push to PDT',
                message: `Create in PDT: ${todo}.\nAlready there: ${pdtApiCountsText(plan.in_sync) || 'nothing'}.`,
                detailHtml: pdtApiNotesHtml(plan),
                confirmLabel: 'Push',
            });
            if (!ok) { setPdtApiStatus('Nothing was sent.'); return; }
            try {
                await runPdtApiPush(false);
            } catch (err) {
                if (!err.forceAvailable) throw err;
                // PDT only warns (a broker/exchange it finds unusual): ask, then force
                const again = await confirmDialog({
                    title: 'PDT has warnings',
                    message: 'PDT accepts these rows only when told to ignore its warnings. Push anyway?',
                    detailHtml: pdtApiListHtml(err.lines),
                    confirmLabel: 'Push anyway',
                });
                if (!again) { setPdtApiStatus('Nothing was sent.'); return; }
                await runPdtApiPush(true);
            }
        } catch (err) {
            setPdtApiStatus(`${esc(errText(err))}${pdtApiListHtml(err.lines)}`, 'danger');
        } finally {
            setPdtApiBusy('');
        }
    });

    loadSyncConfig();
}

// ---------------------------------------------------------------------------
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
    if (existingKey) {
        pfmStartWithKey(existingKey);
    } else {
        window.authManager.showLoginModal();
    }
});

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

// ===========================================================================
// Command palette and keyboard shortcuts
// ===========================================================================
// Ctrl/Cmd+K or "/" opens the palette (pages, actions, assets); "g" then a
// letter goes to a page; "?" lists every shortcut; "r" refreshes the page;
// "." toggles the privacy blur. A new sidebar page needs a row in PFM_PAGES
// (and, if it gets a key, the PAGE_HELP.shortcuts list in help_text.js).

// Every sidebar page in sidebar order: its id, title, sidebar group, icon and
// the letter after "g" (null: palette only). The letters must stay unique.
const PFM_PAGES = [
    { page: 'dashboard', title: 'Dashboard', group: 'Main', icon: 'bi-house-door', go: 'd' },
    { page: 'actionitems', title: 'Action Items', group: 'Main', icon: 'bi-list-check', go: 'a' },
    { page: 'spending', title: 'Spending', group: 'Main', icon: 'bi-wallet2', go: 's' },
    { page: 'transactions', title: 'Transactions', group: 'Portfolio', icon: 'bi-arrow-left-right', go: 't' },
    { page: 'assets', title: 'Assets', group: 'Portfolio', icon: 'bi-coin', go: 'i' },
    { page: 'portfolios', title: 'Brokers', group: 'Portfolio', icon: 'bi-briefcase', go: 'k', keywords: 'portfolios accounts' },
    { page: 'analytics', title: 'Analytics', group: 'Insights', icon: 'bi-bar-chart-line', go: 'y', keywords: 'performance risk tax' },
    { page: 'research', title: 'Research', group: 'Insights', icon: 'bi-search-heart', go: 'r', keywords: 'workbench scorecard health' },
    { page: 'decisions', title: 'Decisions', group: 'Insights', icon: 'bi-journal-check', go: 'j', keywords: 'journal' },
    { page: 'reports', title: 'Reports', group: 'Insights', icon: 'bi-file-earmark-text', go: 'e' },
    { page: 'watchlist', title: 'Watchlist', group: 'Insights', icon: 'bi-eye', go: 'v' },
    { page: 'budget', title: 'Budget', group: 'Planning', icon: 'bi-clipboard-data', go: 'b' },
    { page: 'goals', title: 'Goals', group: 'Planning', icon: 'bi-bullseye', go: 'o' },
    { page: 'forecast', title: 'Wealth Simulator', group: 'Planning', icon: 'bi-graph-up-arrow', go: 'w', keywords: 'forecast projection' },
    { page: 'networth', title: 'Net Worth', group: 'Planning', icon: 'bi-piggy-bank', go: 'n', keywords: 'balance sheet' },
    { page: 'loans', title: 'Loans & Mortgage', group: 'Planning', icon: 'bi-house', go: 'l' },
    { page: 'chat', title: 'AI Chat', group: 'Tools', icon: 'bi-robot', go: 'c' },
    { page: 'importexport', title: 'Import / Export', group: 'Tools', icon: 'bi-box-arrow-in-down', go: 'm', keywords: 'upload statement csv' },
    { page: 'diagnostics', title: 'Diagnostics', group: 'Tools', icon: 'bi-activity', go: 'x', keywords: 'data quality logs prices' },
    { page: 'resources', title: 'Resources', group: 'Tools', icon: 'bi-link-45deg', go: null },
    { page: 'help', title: 'Help & Guide', group: 'Help', icon: 'bi-question-circle', go: 'h', keywords: 'glossary' },
    { page: 'version', title: "What's New", group: 'Help', icon: 'bi-newspaper', go: null, keywords: 'changelog version' },
    { page: 'about', title: 'About', group: 'Help', icon: 'bi-info-circle', go: null },
];
window.PFM_PAGES = PFM_PAGES;

// Commands that are not a page. `key` is the single-key shortcut, if any.
const PFM_ACTIONS = [
    { id: 'refresh', title: 'Refresh this page', icon: 'bi-arrow-clockwise', key: 'r', keywords: 'reload' },
    { id: 'prices', title: 'Refresh prices', icon: 'bi-graph-up-arrow', keywords: 'update yahoo quotes' },
    { id: 'newtx', title: 'New transaction', icon: 'bi-plus-circle', keywords: 'add buy sell' },
    { id: 'newasset', title: 'Add asset', icon: 'bi-plus-square', keywords: 'new instrument' },
    { id: 'settings', title: 'Open settings', icon: 'bi-gear', keywords: 'preferences' },
    { id: 'privacy', title: 'Toggle privacy blur', icon: 'bi-eye-slash', key: '.', keywords: 'hide amounts' },
    { id: 'theme', title: 'Toggle dark mode', icon: 'bi-circle-half', keywords: 'theme light' },
    { id: 'shortcuts', title: 'Keyboard shortcuts', icon: 'bi-keyboard', key: '?', keywords: 'help keys' },
];
window.PFM_ACTIONS = PFM_ACTIONS;

// The shortcut map the key handler and the "?" overlay both read:
// `go` letter → page, single key → action id.
function pfmShortcutMap(pages, actions) {
    const go = {};
    const single = { '/': 'palette' };
    (pages || []).forEach(p => { if (p.go) go[p.go] = p.page; });
    (actions || []).forEach(a => { if (a.key) single[a.key] = a.id; });
    return { go, single };
}
window.pfmShortcutMap = pfmShortcutMap;

// One step of the key-sequence parser. `pending` is '' or 'g' (waiting for
// the page letter). Returns the new pending state and the command, if any:
// {type:'page', page} or {type:'action', id}.
function pfmShortcutStep(pending, key, map) {
    if (pending === 'g') {
        const page = map.go[String(key).toLowerCase()];
        return { pending: '', cmd: page ? { type: 'page', page } : null };
    }
    if (key === 'g') return { pending: 'g', cmd: null };
    const id = map.single[key];
    return { pending: '', cmd: id ? { type: 'action', id } : null };
}
window.pfmShortcutStep = pfmShortcutStep;

// True when a key press belongs to the focused control (typing), so a
// single-key shortcut must not fire.
function pfmIsTypingTarget(el) {
    if (!el) return false;
    if (el.isContentEditable) return true;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag !== 'INPUT') return false;
    const type = String(el.type || 'text').toLowerCase();
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes(type);
}
window.pfmIsTypingTarget = pfmIsTypingTarget;

// How well `query` matches `text`: 0 is no match, higher is better.
// Whole-text prefix > word prefix > substring > subsequence (fewer gaps win).
function pfmMatchScore(query, text) {
    const q = String(query || '').toLowerCase().trim();
    const t = String(text || '').toLowerCase();
    if (!q) return 1;
    if (!t) return 0;
    if (t.startsWith(q)) return 100 - Math.min(20, t.length - q.length) / 10;
    const words = t.split(/[^a-z0-9]+/).filter(Boolean);
    if (words.some(w => w.startsWith(q))) return 80;
    // Initials: "nw" → Net Worth, "ai" → Action Items.
    if (q.length >= 2 && words.map(w => w[0]).join('').startsWith(q)) return 75;
    if (t.includes(q)) return 60;
    // Letters in order with gaps only from three letters on: shorter
    // queries would match nearly every long name.
    if (q.length < 3) return 0;
    let pos = -1;
    let gaps = 0;
    let inOrder = true;
    for (const ch of q) {
        if (ch === ' ') continue;
        const next = t.indexOf(ch, pos + 1);
        if (next < 0) { inOrder = false; break; }
        if (pos >= 0 && next > pos + 1) gaps += 1;
        pos = next;
    }
    if (inOrder) return Math.max(10, 40 - gaps * 5);
    // A typo, from four letters on: one wrong, missing, extra or swapped
    // letter against a word or the start of a word ("strss", "mangae"); two
    // from seven letters. Ranked below every real match.
    if (q.length < 4 || /\s/.test(q)) return 0;
    const allowed = q.length >= 7 ? 2 : 1;
    let best = Infinity;
    for (const w of words) {
        best = Math.min(best, pfmTypoDistance(q, w, allowed),
            pfmTypoDistance(q, w.slice(0, q.length), allowed));
        if (best === 1) break;
    }
    return best <= allowed ? (best <= 1 ? 30 : 20) : 0;
}
window.pfmMatchScore = pfmMatchScore;

// Edit distance between two strings where swapping two neighbouring letters
// counts as one edit (optimal string alignment). Returns max + 1 as soon as
// the distance must exceed `max` (default no limit).
function pfmTypoDistance(a, b, max) {
    const s = String(a || '');
    const t = String(b || '');
    const limit = max === undefined ? Infinity : max;
    if (Math.abs(s.length - t.length) > limit) return limit + 1;
    let prev2 = null;
    let prev = Array.from({ length: t.length + 1 }, (_, j) => j);
    for (let i = 1; i <= s.length; i++) {
        const cur = [i];
        let rowMin = i;
        for (let j = 1; j <= t.length; j++) {
            const cost = s[i - 1] === t[j - 1] ? 0 : 1;
            let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
            if (prev2 && i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
                v = Math.min(v, prev2[j - 2] + 1);
            }
            cur.push(v);
            if (v < rowMin) rowMin = v;
        }
        if (rowMin > limit) return limit + 1;
        prev2 = prev;
        prev = cur;
    }
    return Math.min(prev[t.length], limit + 1);
}
window.pfmTypoDistance = pfmTypoDistance;

// Score of one palette item: every word of the query has to match the title
// or the item's other words (group, symbol, keywords; those count less).
function pfmItemScore(query, item) {
    const tokens = String(query || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) return 1;
    const whole = pfmMatchScore(query, item.title);
    if (whole >= 60) return whole + 5;
    let total = 0;
    for (const tok of tokens) {
        const s = Math.max(pfmMatchScore(tok, item.title), pfmMatchScore(tok, item.extra || '') * 0.7);
        if (!s) return 0;
        total += s;
    }
    return total / tokens.length;
}
window.pfmItemScore = pfmItemScore;

// Order palette items. Empty query: recently used first (most recent on top),
// then the rest in their given order (assets and tabs only when recent). A query: matches only, best first,
// a recent item winning a tie. At most `limit` items.
function pfmPaletteRank(items, query, recent, limit) {
    const rec = Array.isArray(recent) ? recent : [];
    const recIdx = id => { const i = rec.indexOf(id); return i < 0 ? Infinity : i; };
    const max = limit || 50;
    const indexed = (items || []).map((item, i) => ({ item, i }));
    if (!String(query || '').trim()) {
        return indexed
            .filter(x => (x.item.kind !== 'asset' && x.item.kind !== 'tab') || recIdx(x.item.id) !== Infinity)
            .sort((a, b) => (recIdx(a.item.id) - recIdx(b.item.id)) || (a.i - b.i))
            .slice(0, max).map(x => x.item);
    }
    return indexed
        .map(x => ({ ...x, s: pfmItemScore(query, x.item) }))
        .filter(x => x.s > 0)
        .sort((a, b) => (b.s - a.s) || (recIdx(a.item.id) - recIdx(b.item.id)) || (a.i - b.i))
        .slice(0, max).map(x => x.item);
}
window.pfmPaletteRank = pfmPaletteRank;

// Pure: the palette's option list for ranked matches and the typed query.
// From three typed letters "Ask AI" is added last. When nothing else matches,
// no option is active (`active` -1): Enter on a typo does nothing and never
// starts an LLM call; Ask AI needs an arrow key or a click.
function pfmPaletteResults(ranked, query) {
    const results = (ranked || []).slice();
    const q = String(query || '').trim();
    const noMatch = !!q && results.length === 0;
    if (q.length >= 3) {
        results.push({ id: 'ask', kind: 'ask', title: `Ask AI: “${q}”`, sub: 'Opens a new chat thread', icon: 'bi-robot', keys: null, question: q });
    }
    return { results, noMatch, active: noMatch || !results.length ? -1 : 0 };
}
window.pfmPaletteResults = pfmPaletteResults;

// Pure: the active option after an arrow key (dir +1 / -1) over `n` options;
// from "none active" (-1) Down goes to the first and Up to the last.
function pfmPaletteStep(active, n, dir) {
    if (!n) return -1;
    if (active < 0) return dir > 0 ? 0 : n - 1;
    return (active + dir + n) % n;
}
window.pfmPaletteStep = pfmPaletteStep;

// Pure: what the palette footer says Enter does, from the active option and
// the number of options. 'open' (an option is active), 'pick' (nothing
// active but Ask AI is there: ↓ first), 'none' (no option at all).
function pfmPaletteEnterHint(active, n) {
    if (active >= 0 && active < n) return 'open';
    return n > 0 ? 'pick' : 'none';
}
window.pfmPaletteEnterHint = pfmPaletteEnterHint;

// Pure: where focus goes when an overlay closes without navigating. The
// element that had focus when it opened, if it is still in the page and
// visible; else a fresh element with the same id (a list re-rendered while
// the overlay was open); else `fallback` (the main content), so focus never
// drops to <body>. `prev` and the results of `byId` are element-like objects
// ({id, isConnected, tagName, hidden?}); `visible(el)` says whether it shows.
function pfmFocusReturnTarget(prev, byId, fallback, visible) {
    const usable = el => !!el && el.isConnected !== false && el.tagName !== 'BODY'
        && el.tagName !== 'HTML' && (!visible || visible(el));
    if (usable(prev)) return prev;
    if (prev && prev.id && byId) {
        const again = byId(prev.id);
        if (usable(again)) return again;
    }
    return fallback || null;
}
window.pfmFocusReturnTarget = pfmFocusReturnTarget;

// Browser side of pfmFocusReturnTarget: focus without scrolling the page.
function _pfmReturnFocus(prev) {
    const main = document.getElementById('mainContent');
    const target = pfmFocusReturnTarget(prev, id => document.getElementById(id), main,
        el => !!(el.offsetParent || el.getClientRects().length));
    if (target && target.focus) target.focus({ preventScroll: true });
}

// Move `id` to the front of the recent list, keeping at most `max`.
function pfmPushRecent(list, id, max) {
    const out = [id].concat((Array.isArray(list) ? list : []).filter(x => x !== id));
    return out.slice(0, max || 8);
}
window.pfmPushRecent = pfmPushRecent;

// Display form of a shortcut: ['ctrl','k'] → "Ctrl K" (or "⌘ K" on a Mac),
// ['g','d'] → "G then D".
function pfmKeyLabel(keys, isMac) {
    const name = k => ({ ctrl: isMac ? '⌘' : 'Ctrl', '/': '/', '?': '?', '.': '.' }[k] || String(k).toUpperCase());
    if (keys.length === 2 && keys[0] === 'g') return `G then ${name(keys[1])}`;
    return keys.map(name).join(' ');
}
window.pfmKeyLabel = pfmKeyLabel;

// An asset type as the charts name it ('ETF', 'Mutual fund'); a type the
// charts do not know is shown in sentence case, never as the raw code.
function _paletteTypeLabel(type) {
    const raw = String(type || '').replace(/_/g, ' ');
    const label = vizTypeLabel(type);
    return label === raw ? sentenceCase(raw) : label;
}

// Palette items for the tabs inside pages: "Analytics › Stress Test". `tabs`
// is [{page, tab (pane id), label}] (from the page's .nav-tabs, _cmdkTabs);
// a tab of a page not in `pages`, without a label or seen twice is left out.
function pfmTabItems(tabs, pages) {
    const byPage = new Map((pages || []).map(p => [p.page, p]));
    const seen = new Set();
    const out = [];
    (tabs || []).forEach(t => {
        const page = t && byPage.get(t.page);
        const label = String((t && t.label) || '').replace(/\s+/g, ' ').trim();
        if (!page || !label || !t.tab) return;
        const id = `tab:${t.page}:${t.tab}`;
        if (seen.has(id)) return;
        seen.add(id);
        out.push({
            id, kind: 'tab', title: `${page.title} › ${label}`, sub: page.group, icon: page.icon,
            keys: null, extra: `${page.group} ${page.keywords || ''}`, page: t.page, tab: t.tab,
        });
    });
    return out;
}
window.pfmTabItems = pfmTabItems;

// All palette items: pages, actions, (once loaded) assets and page tabs.
function pfmPaletteItems(pages, actions, assets, tabs) {
    const pageItems = (pages || []).map(p => ({
        id: 'page:' + p.page, kind: 'page', title: p.title, sub: p.group, icon: p.icon,
        keys: p.go ? ['g', p.go] : null, extra: `${p.group} ${p.keywords || ''}`, page: p.page,
    }));
    const actionItems = (actions || []).map(a => ({
        id: 'action:' + a.id, kind: 'action', title: a.title, sub: 'Action', icon: a.icon,
        keys: a.key ? [a.key] : null, extra: a.keywords || '', action: a.id,
    }));
    const assetItems = (assets || [])
        .filter(a => a && a.symbol && a.is_active !== false)
        .map(a => ({
            id: 'asset:' + a.symbol, kind: 'asset', title: a.name || a.symbol,
            // Name as the title; ticker or ISIN and the type's display label muted.
            sub: `${a.symbol}${a.asset_type ? ' · ' + _paletteTypeLabel(a.asset_type) : ''}`,
            icon: 'bi-search', keys: null, extra: `${a.symbol} ${a.ticker || ''}`, symbol: a.symbol,
        }));
    return pageItems.concat(pfmTabItems(tabs, pages), actionItems, assetItems);
}
window.pfmPaletteItems = pfmPaletteItems;

// ── Palette and shortcut runtime (browser only) ────────────────────────────
const PFM_RECENT_KEY = 'pfmPaletteRecent';
const _cmdk = { el: null, keysEl: null, results: [], active: 0, returnFocus: null, assets: null, assetsLoading: false, tabs: null, pending: '', pendingTimer: null };

function _cmdkIsMac() {
    const p = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || navigator.userAgent || '';
    return /mac|iphone|ipad/i.test(p);
}

function _cmdkRecent() {
    try { return JSON.parse(localStorage.getItem(PFM_RECENT_KEY) || '[]'); } catch (e) { return []; }
}

function _cmdkRemember(id) {
    try { localStorage.setItem(PFM_RECENT_KEY, JSON.stringify(pfmPushRecent(_cmdkRecent(), id, 8))); } catch (e) { /* not stored */ }
}

// A Bootstrap modal or offcanvas, or one of our overlays, is open.
function _cmdkOverlayOpen() {
    return !!document.querySelector('.modal.show, .offcanvas.show, .pfm-cmdk-backdrop:not([hidden])');
}

// Same sequence as a Research link with data-symbol (setupNavigation).
function _cmdkOpenResearch(symbol) {
    if (window.resetResearchScorecard) window.resetResearchScorecard();
    window.navigationManager.showPage('research');
    const tab = document.querySelector('#researchTabs [data-rtab="workbench"]');
    if (tab) tab.click();
    const input = document.getElementById('researchTicker');
    const btn = document.getElementById('researchLoadBtn');
    if (input && btn) { input.value = symbol; btn.click(); }
}

function _cmdkShowModal(id) {
    const el = document.getElementById(id);
    if (el && window.bootstrap && bootstrap.Modal) bootstrap.Modal.getOrCreateInstance(el).show();
}

// Pages whose header has its own refresh button; the others reload through
// showPage (which re-runs the page loader).
const PFM_REFRESH_BUTTONS = {
    dashboard: 'refreshTransactions', assets: 'refreshAssets', transactions: 'refreshTransactionsPage',
    analytics: 'refreshAnalytics', watchlist: 'refreshWatchlist', goals: 'refreshGoals',
    decisions: 'refreshDecisions', reports: 'refreshReports', actionitems: 'refreshActionItems',
    diagnostics: 'refreshDiagnostics', networth: 'refreshNetworth',
};

function _cmdkAnnounce(text) {
    const live = document.getElementById('pfmLiveRegion');
    if (live) live.textContent = text;
}

function pfmRunAction(id) {
    const nav = window.navigationManager;
    switch (id) {
        case 'palette': openCommandPalette(); break;
        case 'shortcuts': openShortcutsHelp(); break;
        case 'refresh': {
            const page = nav.currentPage;
            const btn = document.getElementById(PFM_REFRESH_BUTTONS[page] || '');
            if (btn && !btn.disabled) btn.click(); else nav.showPage(page);
            const p = PFM_PAGES.find(x => x.page === page);
            _cmdkAnnounce(`Refreshing ${p ? p.title : page}`);
            break;
        }
        case 'prices': if (typeof triggerPriceUpdate === 'function') triggerPriceUpdate(); break;
        case 'newtx': _cmdkShowModal('addTransactionModal'); break;
        case 'newasset': _cmdkShowModal('addAssetModal'); break;
        case 'settings': { const b = document.getElementById('settingsBtn'); if (b) b.click(); break; }
        case 'privacy':
            PREFS.privacy = !PREFS.privacy;
            savePrefs();
            applyPrivacy();
            _cmdkAnnounce(PREFS.privacy ? 'Amounts blurred' : 'Amounts shown');
            break;
        case 'theme': {
            const dark = document.documentElement.getAttribute('data-bs-theme') === 'dark';
            PREFS.theme = dark ? 'light' : 'dark';
            savePrefs();
            applyTheme();
            // Charts take their colours when drawn: draw the page again.
            nav.showPage(nav.currentPage);
            _cmdkAnnounce(dark ? 'Light mode' : 'Dark mode');
            break;
        }
    }
}
window.pfmRunAction = pfmRunAction;

function _cmdkRun(item) {
    if (!item) return;
    closeCommandPalette(item.kind === 'page' || item.kind === 'tab' || item.kind === 'asset' || item.kind === 'ask');
    if (item.kind !== 'ask') _cmdkRemember(item.id);
    if (item.kind === 'page') window.navigationManager.showPage(item.page);
    else if (item.kind === 'tab') {
        // Same as a ?page=&tab= link: the page, then its tab.
        window.navigationManager.showPage(item.page, { tab: item.tab });
        pfmShowTab(item.page, item.tab);
    } else if (item.kind === 'asset') _cmdkOpenResearch(item.symbol);
    else if (item.kind === 'ask') openChatWithContext(item.question.slice(0, 60), item.question);
    else pfmRunAction(item.action);
}

function _cmdkBuild() {
    const wrap = document.createElement('div');
    wrap.className = 'pfm-cmdk-backdrop';
    wrap.id = 'pfmCmdk';
    wrap.hidden = true;
    wrap.innerHTML = `
        <div class="pfm-cmdk" role="dialog" aria-modal="true" aria-label="Command palette">
            <div class="pfm-cmdk-search">
                <i class="bi bi-search" aria-hidden="true"></i>
                <input id="pfmCmdkInput" type="text" role="combobox" aria-expanded="true"
                       aria-controls="pfmCmdkList" aria-autocomplete="list" aria-label="Search pages, tabs, actions and assets"
                       placeholder="Search pages, tabs, actions, assets…" autocomplete="off" spellcheck="false">
                <button type="button" class="btn-close pfm-cmdk-close" aria-label="Close" tabindex="-1"></button>
            </div>
            <ul id="pfmCmdkList" class="pfm-cmdk-list" role="listbox" aria-label="Results"></ul>
            <div class="pfm-cmdk-foot" aria-hidden="true">
                <span><kbd class="pfm-kbd">↑</kbd><kbd class="pfm-kbd">↓</kbd> move</span>
                <span id="pfmCmdkEnterHint"><kbd class="pfm-kbd">Enter</kbd> open</span>
                <span><kbd class="pfm-kbd">Esc</kbd> close</span>
            </div>
            <div id="pfmCmdkCount" class="visually-hidden" role="status" aria-live="polite"></div>
        </div>`;
    document.body.appendChild(wrap);
    const input = wrap.querySelector('#pfmCmdkInput');
    const list = wrap.querySelector('#pfmCmdkList');
    input.addEventListener('input', () => { _cmdk.active = 0; _cmdkRender(); });
    input.addEventListener('keydown', e => {
        const n = _cmdk.results.length;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            _cmdk.active = pfmPaletteStep(_cmdk.active, n, e.key === 'ArrowDown' ? 1 : -1);
            _cmdkPaintActive(true);
        } else if (e.key === 'Home' && e.ctrlKey) {
            e.preventDefault(); _cmdk.active = 0; _cmdkPaintActive(true);
        } else if (e.key === 'End' && e.ctrlKey) {
            e.preventDefault(); _cmdk.active = Math.max(0, n - 1); _cmdkPaintActive(true);
        } else if (e.key === 'Enter') {
            e.preventDefault();
            // Nothing active (no match): Enter does nothing.
            if (_cmdk.active >= 0) _cmdkRun(_cmdk.results[_cmdk.active]);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            closeCommandPalette();
        } else if (e.key === 'Tab') {
            // The input is the dialog's only stop: keep focus inside.
            e.preventDefault();
        }
    });
    // mousedown would move focus off the input; click runs the item.
    list.addEventListener('mousedown', e => e.preventDefault());
    list.addEventListener('click', e => {
        const li = e.target.closest('[data-idx]');
        if (li) _cmdkRun(_cmdk.results[parseInt(li.dataset.idx, 10)]);
    });
    list.addEventListener('mousemove', e => {
        const li = e.target.closest('[data-idx]');
        if (li && parseInt(li.dataset.idx, 10) !== _cmdk.active) {
            _cmdk.active = parseInt(li.dataset.idx, 10);
            _cmdkPaintActive(false);
        }
    });
    wrap.addEventListener('mousedown', e => { if (e.target === wrap) closeCommandPalette(); });
    wrap.querySelector('.pfm-cmdk-close').addEventListener('click', () => closeCommandPalette());
    _cmdk.el = wrap;
}

function _cmdkPaintActive(scroll) {
    const input = document.getElementById('pfmCmdkInput');
    const list = document.getElementById('pfmCmdkList');
    let activeId = '';
    list.querySelectorAll('[data-idx]').forEach(li => {
        const on = parseInt(li.dataset.idx, 10) === _cmdk.active;
        li.classList.toggle('active', on);
        li.setAttribute('aria-selected', on ? 'true' : 'false');
        if (on) {
            activeId = li.id;
            if (scroll) li.scrollIntoView({ block: 'nearest' });
        }
    });
    if (activeId) input.setAttribute('aria-activedescendant', activeId);
    else input.removeAttribute('aria-activedescendant');
    // The footer names what Enter does now: nothing while no option is active.
    const hint = document.getElementById('pfmCmdkEnterHint');
    if (hint) {
        const mode = pfmPaletteEnterHint(_cmdk.active, _cmdk.results.length);
        hint.hidden = mode === 'none';
        hint.innerHTML = mode === 'pick'
            ? '<kbd class="pfm-kbd">↓</kbd> then <kbd class="pfm-kbd">Enter</kbd> ask AI'
            : '<kbd class="pfm-kbd">Enter</kbd> open';
    }
}

function _cmdkRender() {
    const input = document.getElementById('pfmCmdkInput');
    const list = document.getElementById('pfmCmdkList');
    const query = input.value;
    const mac = _cmdkIsMac();
    const items = pfmPaletteItems(PFM_PAGES, PFM_ACTIONS, _cmdk.assets, _cmdkTabs());
    const recent = _cmdkRecent();
    const q = query.trim();
    const view = pfmPaletteResults(pfmPaletteRank(items, query, recent, 40), query);
    const ranked = view.results;
    _cmdk.results = ranked;
    if (view.active < 0) _cmdk.active = -1;
    else if (_cmdk.active < 0 || _cmdk.active >= ranked.length) _cmdk.active = 0;
    const showRecentTag = !q;
    const noMatchLi = `<li class="pfm-cmdk-empty" role="presentation">No page, action or asset matches. ${ranked.length ? 'Press ↓ to ask AI instead, or try fewer letters.' : 'Try fewer letters.'}</li>`;
    list.innerHTML = (view.noMatch ? noMatchLi : '') + (ranked.length ? ranked.map((it, i) => `
        <li id="pfmCmdkOpt${i}" role="option" data-idx="${i}" aria-selected="false" class="pfm-cmdk-item">
            <i class="bi ${esc(it.icon || 'bi-dot')}" aria-hidden="true"></i>
            <span class="pfm-cmdk-title">${esc(it.title)}</span>
            <span class="pfm-cmdk-sub">${showRecentTag && recent.includes(it.id) ? 'Recent · ' : ''}${esc(it.sub || '')}</span>
            ${it.keys ? `<span class="pfm-cmdk-keys" aria-label="Shortcut ${esc(pfmKeyLabel(it.keys, mac))}">${it.keys.map(k => `<kbd class="pfm-kbd">${esc(pfmKeyLabel([k], mac))}</kbd>`).join('')}</span>` : ''}
        </li>`).join('') : (view.noMatch ? '' : noMatchLi));
    _cmdkPaintActive(true);
    const count = document.getElementById('pfmCmdkCount');
    if (count) {
        count.textContent = view.noMatch
            ? (ranked.length ? 'No matches. Press Down to ask AI instead.' : 'No matches.')
            : (ranked.length === 1 ? '1 result' : `${ranked.length} results`);
    }
}

// The tabs of every page, read from the DOM once per palette opening: each
// .nav-tabs button with a data-bs-target, its label without badges. A strip
// marked data-cmdk-skip (a result's own tabs) and a hidden tab (Budget's
// Overview and Edit while there is no budget) are left out. A page not
// visited yet may still have its content hidden: its tabs count.
function _cmdkTabs() {
    if (_cmdk.tabs) return _cmdk.tabs;
    const out = [];
    PFM_PAGES.forEach(p => {
        const root = document.getElementById(p.page + 'Page');
        if (!root) return;
        // Tab strips are .nav-tabs, or .nav-pills for the grouped Analytics
        // sub-tabs (round 9). A sub-tab hidden only because another group is
        // open is still a destination: showing it switches the group.
        root.querySelectorAll(':is(.nav-tabs, .nav-pills):not([data-cmdk-skip]) [data-bs-toggle="tab"][data-bs-target^="#"]').forEach(btn => {
            const item = btn.closest('.nav-item') || btn;
            const groupHidden = !!btn.closest('#analyticsTabs');
            if (!groupHidden && (btn.classList.contains('d-none') || item.classList.contains('d-none') || btn.hidden || item.hidden)) return;
            const copy = btn.cloneNode(true);
            copy.querySelectorAll('.badge, .visually-hidden, [aria-hidden="true"]').forEach(x => x.remove());
            out.push({ page: p.page, tab: btn.getAttribute('data-bs-target').slice(1), label: copy.textContent });
        });
    });
    _cmdk.tabs = out;
    return out;
}

// Assets come from the light /assets list, fetched once per page load (a few
// seconds after the app shows, or when the palette first opens); the list
// redraws when they arrive. An empty answer (not logged in yet) is retried.
function _cmdkLoadAssets() {
    if (_cmdk.assets || _cmdk.assetsLoading || !window.apiClient || !window.apiClient.getAssets) return;
    _cmdk.assetsLoading = true;
    window.apiClient.getAssets().then(list => {
        _cmdk.assets = Array.isArray(list) && list.length ? list : null;
        if (_cmdk.el && !_cmdk.el.hidden) _cmdkRender();
    }).catch(() => { /* pages and actions still work */ }).finally(() => { _cmdk.assetsLoading = false; });
}

function openCommandPalette() {
    if (!document.body) return;
    if (!_cmdk.el) _cmdkBuild();
    if (!_cmdk.el.hidden) return;
    if (_cmdkOverlayOpen()) return;
    _cmdk.returnFocus = document.activeElement;
    _cmdk.el.hidden = false;
    document.body.classList.add('pfm-cmdk-open');
    const input = document.getElementById('pfmCmdkInput');
    input.value = '';
    _cmdk.active = 0;
    _cmdk.tabs = null;
    _cmdkRender();
    input.focus();
    _cmdkLoadAssets();
}
window.openCommandPalette = openCommandPalette;

// `navigated`: focus goes to the new page's content instead of back to the
// control that opened the palette.
function closeCommandPalette(navigated) {
    if (!_cmdk.el || _cmdk.el.hidden) return;
    _cmdk.el.hidden = true;
    document.body.classList.remove('pfm-cmdk-open');
    if (navigated) {
        const main = document.getElementById('mainContent');
        if (main) main.focus({ preventScroll: true });
    } else {
        _pfmReturnFocus(_cmdk.returnFocus);
    }
    _cmdk.returnFocus = null;
}
window.closeCommandPalette = closeCommandPalette;

// The "?" overlay: every shortcut, generated from the same map.
function _cmdkShortcutRows() {
    const mac = _cmdkIsMac();
    const general = [
        [pfmKeyLabel(['ctrl', 'k'], mac) + ' or /', 'Open the command palette'],
        ['?', 'Show this list'],
        ['R', 'Refresh this page'],
        ['.', 'Toggle privacy blur'],
        ['Esc', 'Close the palette or this list'],
    ];
    const pages = PFM_PAGES.filter(p => p.go).map(p => [pfmKeyLabel(['g', p.go], mac), p.title]);
    return { general, pages };
}

function openShortcutsHelp() {
    if (!document.body) return;
    let wrap = document.getElementById('pfmKeysHelp');
    if (!wrap) {
        wrap = document.createElement('div');
        wrap.className = 'pfm-cmdk-backdrop';
        wrap.id = 'pfmKeysHelp';
        wrap.hidden = true;
        const rows = _cmdkShortcutRows();
        const table = list => list.map(([k, what]) => `<tr><td class="pfm-keys-k">${k.split(' ').map(part => ['or', 'then'].includes(part) ? `<span class="text-muted small">${esc(part)}</span>` : `<kbd class="pfm-kbd">${esc(part)}</kbd>`).join(' ')}</td><td>${esc(what)}</td></tr>`).join('');
        wrap.innerHTML = `
            <div class="pfm-cmdk pfm-keys" role="dialog" aria-modal="true" aria-labelledby="pfmKeysTitle">
                <div class="d-flex align-items-center justify-content-between px-3 pt-3 pb-2">
                    <h2 class="h6 mb-0" id="pfmKeysTitle">Keyboard shortcuts</h2>
                    <button type="button" class="btn-close" id="pfmKeysClose" aria-label="Close"></button>
                </div>
                <div class="pfm-keys-body px-3 pb-3">
                    <p class="small text-muted mb-2">Single keys work when you are not typing in a field and no dialog is open.</p>
                    <div class="row g-3">
                        <div class="col-12 col-md-6"><h3 class="pfm-keys-h">General</h3><table class="table table-sm mb-0"><tbody>${table(rows.general)}</tbody></table></div>
                        <div class="col-12 col-md-6"><h3 class="pfm-keys-h">Go to a page</h3><table class="table table-sm mb-0"><tbody>${table(rows.pages)}</tbody></table></div>
                    </div>
                </div>
            </div>`;
        document.body.appendChild(wrap);
        const close = () => {
            wrap.hidden = true;
            document.body.classList.remove('pfm-cmdk-open');
            _pfmReturnFocus(wrap._returnFocus);
            wrap._returnFocus = null;
        };
        wrap._close = close;
        wrap.querySelector('#pfmKeysClose').addEventListener('click', close);
        wrap.addEventListener('mousedown', e => { if (e.target === wrap) close(); });
        wrap.addEventListener('keydown', e => {
            if (e.key === 'Escape' || e.key === '?') { e.preventDefault(); close(); }
            // The close button is the only stop: keep focus inside.
            else if (e.key === 'Tab') e.preventDefault();
        });
    }
    if (!wrap.hidden || _cmdkOverlayOpen()) return;
    wrap._returnFocus = document.activeElement;
    wrap.hidden = false;
    document.body.classList.add('pfm-cmdk-open');
    wrap.querySelector('#pfmKeysClose').focus();
}
window.openShortcutsHelp = openShortcutsHelp;

function _cmdkOnKeydown(e) {
    if (e.defaultPrevented || e.isComposing) return;
    // The app is behind the login screen until the shell shows.
    const shell = document.getElementById('appShell');
    if (!shell || shell.style.display === 'none') return;
    const k = e.key;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (k === 'k' || k === 'K')) {
        if (_cmdk.el && !_cmdk.el.hidden) { e.preventDefault(); closeCommandPalette(); return; }
        if (_cmdkOverlayOpen()) return;
        e.preventDefault();
        openCommandPalette();
        return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (pfmIsTypingTarget(e.target) || _cmdkOverlayOpen()) {
        _cmdk.pending = '';
        return;
    }
    const step = pfmShortcutStep(_cmdk.pending, k, pfmShortcutMap(PFM_PAGES, PFM_ACTIONS));
    clearTimeout(_cmdk.pendingTimer);
    _cmdk.pending = step.pending;
    // "g" waits 1.5 s for its letter.
    if (step.pending) {
        e.preventDefault();
        _cmdk.pendingTimer = setTimeout(() => { _cmdk.pending = ''; }, 1500);
        return;
    }
    if (!step.cmd || e.repeat) return;
    e.preventDefault();
    if (step.cmd.type === 'page') {
        window.navigationManager.showPage(step.cmd.page);
        const main = document.getElementById('mainContent');
        if (main) main.focus({ preventScroll: true });
    } else {
        pfmRunAction(step.cmd.id);
    }
}

// The palette's asset list is fetched in the background, 5 s after the app
// has started (pfmWhenReady): never during the booting or "Can't reach the
// server" screen, and not while the first page is still loading.
function cmdkPrefetchWhenReady(delayMs = 5000) {
    pfmWhenReady(() => setTimeout(() => {
        const shell = document.getElementById('appShell');
        if (shell && shell.style.display !== 'none') _cmdkLoadAssets();
    }, delayMs));
}
window.cmdkPrefetchWhenReady = cmdkPrefetchWhenReady;

if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('DOMContentLoaded', () => {
        document.addEventListener('keydown', _cmdkOnKeydown);
        const mac = _cmdkIsMac();
        document.querySelectorAll('[data-cmdk-hint]').forEach(el => { el.textContent = mac ? '⌘K' : 'Ctrl K'; });
        document.querySelectorAll('[data-cmdk-open]').forEach(btn => {
            btn.addEventListener('click', e => { e.preventDefault(); openCommandPalette(); });
            btn.setAttribute('aria-keyshortcuts', mac ? 'Meta+K' : 'Control+K');
        });
        cmdkPrefetchWhenReady();
    });
}
