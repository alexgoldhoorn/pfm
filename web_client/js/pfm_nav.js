// pfm_nav.js — history and deep links, tab strips, navigation, share target, auth.
// Classic script sharing one global scope; load order is defined in index.html.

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
                loans: 'Loans & Mortgage', utilities: 'Utilities',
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
                case 'utilities':    if (window.loadUtilitiesPage) window.loadUtilitiesPage(); break;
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
