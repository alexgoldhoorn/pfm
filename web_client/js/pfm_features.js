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

