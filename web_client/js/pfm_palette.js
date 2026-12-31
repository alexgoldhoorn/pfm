// pfm_palette.js — the command palette and keyboard shortcuts.
// Classic script sharing one global scope; load order is defined in index.html.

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
    { page: 'utilities', title: 'Utilities', group: 'Planning', icon: 'bi-lightning-charge', go: 'u', keywords: 'electricity gas water bills kwh' },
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
