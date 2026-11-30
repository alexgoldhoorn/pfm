// UX round 7, speed + palette + toast: shared GET requests, Dashboard blocks
// that load when shown, palette tabs and typo matches, the Undo toast's
// countdown and stack, row-named buttons, startup retry announcements.
// Example data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();
const JS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(JS_DIR, f), "utf8");
const INDEX = readFileSync(join(JS_DIR, "..", "index.html"), "utf8");
const CSS = readFileSync(join(JS_DIR, "..", "css", "styles.css"), "utf8");

// ── Shared GET requests ────────────────────────────────────────────────────

// A response-like object whose clone() counts and returns the same payload.
function fakeResponse(body, ok = true) {
    const r = { ok, status: ok ? 200 : 500, clones: 0, body };
    r.clone = () => { r.clones += 1; return { ok, status: r.status, json: async () => body }; };
    return r;
}

function shareEnv() {
    let now = 0;
    const calls = [];
    const pendings = [];
    const doFetch = (url, init) => {
        calls.push({ url, init });
        return new Promise((resolve, reject) => pendings.push({ resolve, reject }));
    };
    return { calls, pendings, doFetch, now: () => now, advance: (ms) => { now += ms; } };
}

const H = { headers: { "X-API-Key": "k" } };

test("getShareKey: only plain /api/ GETs without body, signal or keepalive are shared", () => {
    assert.ok(win.getShareKey("/api/v1/networth/", H));
    assert.equal(win.getShareKey("/index.html", H), null);
    assert.equal(win.getShareKey("/api/v1/networth/", { ...H, method: "POST" }), null);
    assert.equal(win.getShareKey("/api/v1/x", { ...H, body: "{}" }), null);
    assert.equal(win.getShareKey("/api/v1/x", { ...H, signal: {} }), null);
    assert.equal(win.getShareKey("/api/v1/x", { ...H, keepalive: true }), null);
    assert.equal(win.getShareKey("/api/v1/x", { ...H, cache: "no-store" }), null);
    // Job and progress polls always reach the server.
    assert.equal(win.getShareKey("/api/v1/analytics/price-update-status", H), null);
    assert.equal(win.getShareKey("/api/v1/llm/extract-status/abc", H), null);
    assert.equal(win.getShareKey("/api/v1/caps/status", H), null);
    // A status *filter* is an ordinary list.
    assert.ok(win.getShareKey("/api/v1/action-items/?status=open", H));
    // Different keys never share.
    assert.notEqual(win.getShareKey("/api/v1/x", { headers: { "X-API-Key": "a" } }),
        win.getShareKey("/api/v1/x", { headers: { "X-API-Key": "b" } }));
});

test("createGetShare: identical GETs in flight make one request, each caller gets a clone", async () => {
    const env = shareEnv();
    const share = win.createGetShare({ now: env.now, ttlMs: 5000 });
    const a = share.fetch("/api/v1/networth/", H, env.doFetch);
    const b = share.fetch("/api/v1/networth/", H, env.doFetch);
    assert.equal(env.calls.length, 1);
    const resp = fakeResponse({ total: 1 });
    env.pendings[0].resolve(resp);
    const [ra, rb] = await Promise.all([a, b]);
    assert.deepEqual(await ra.json(), { total: 1 });
    assert.deepEqual(await rb.json(), { total: 1 });
    assert.equal(resp.clones, 2);
});

test("createGetShare: an answer is reused for ttlMs, then asked again", async () => {
    const env = shareEnv();
    const share = win.createGetShare({ now: env.now, ttlMs: 5000 });
    const first = share.fetch("/api/v1/portfolios/", H, env.doFetch);
    env.pendings[0].resolve(fakeResponse([]));
    await first;
    await Promise.resolve();
    env.advance(4000);
    await share.fetch("/api/v1/portfolios/", H, env.doFetch);
    assert.equal(env.calls.length, 1);
    env.advance(1500);
    share.fetch("/api/v1/portfolios/", H, env.doFetch);
    assert.equal(env.calls.length, 2);
});

test("createGetShare: an error answer or a failed request is never kept", async () => {
    const env = shareEnv();
    const share = win.createGetShare({ now: env.now });
    const a = share.fetch("/api/v1/x", H, env.doFetch);
    env.pendings[0].resolve(fakeResponse({}, false));
    await a;
    await Promise.resolve();
    share.fetch("/api/v1/x", H, env.doFetch);
    assert.equal(env.calls.length, 2);
    const b = share.fetch("/api/v1/y", H, env.doFetch).catch((e) => e.message);
    env.pendings[2].reject(new Error("offline"));
    assert.equal(await b, "offline");
    await Promise.resolve();
    share.fetch("/api/v1/y", H, env.doFetch);
    assert.equal(env.calls.length, 4);
});

test("createGetShare: a write clears everything; a page load keeps what is in flight", async () => {
    const env = shareEnv();
    const share = win.createGetShare({ now: env.now });
    const done = share.fetch("/api/v1/a", H, env.doFetch);
    env.pendings[0].resolve(fakeResponse(1));
    await done;
    await Promise.resolve();
    share.fetch("/api/v1/b", H, env.doFetch);
    assert.equal(share.size(), 2);
    // Page load: the answered one goes, the one in flight stays shared.
    share.clear();
    assert.equal(share.size(), 1);
    share.fetch("/api/v1/b", H, env.doFetch);
    assert.equal(env.calls.length, 2);
    // A write (DELETE, POST…) passes through and drops every entry.
    share.fetch("/api/v1/a/1", { ...H, method: "DELETE" }, env.doFetch);
    assert.equal(env.calls.length, 3);
    assert.equal(share.size(), 0);
});

test("the share wraps window.fetch and the page loads clear it", () => {
    const core = read("pfm_core.js");
    assert.match(core, /window\.fetch = \(input, init\) => share\.fetch\(input, init, baseFetch\)/);
    assert.match(read("pfm_features.js"), /loadPageData: function\(pageName\) \{\s*if \(window\.apiClient && window\.apiClient\.clearGetCache\) window\.apiClient\.clearGetCache\(\);/);
    assert.match(read("pfm_pages.js"), /loadDashboardPage: async function\(\) \{[\s\S]{0,400}clearGetCache\(\)/);
});

// ── Dashboard blocks that load when shown ──────────────────────────────────

// Fake observers: the test decides when an element intersects or changes.
function observers() {
    const ios = [];
    const mos = [];
    class IO {
        constructor(cb, opts) { this.cb = cb; this.opts = opts; this.els = []; this.off = false; ios.push(this); }
        observe(el) { this.els.push(el); }
        disconnect() { this.off = true; }
        fire(isIntersecting) { if (!this.off) this.cb([{ isIntersecting }]); }
    }
    class MO {
        constructor(cb) { this.cb = cb; this.off = false; mos.push(this); }
        observe() {}
        disconnect() { this.off = true; }
        fire() { if (!this.off) this.cb([]); }
    }
    return { ios, mos, IO, MO };
}

function block(classes) {
    const set = new Set(classes || []);
    return { classList: { contains: (c) => set.has(c), add: (c) => set.add(c), remove: (c) => set.delete(c) } };
}

test("pfmLoadWhenShown: a block on screen loads once it intersects", () => {
    const o = observers();
    let n = 0;
    win.pfmLoadWhenShown(block(), () => { n += 1; }, { IntersectionObserver: o.IO, MutationObserver: o.MO });
    assert.equal(n, 0);
    assert.equal(o.ios.length, 1);
    assert.match(o.ios[0].opts.rootMargin, /400px/);
    o.ios[0].fire(false);
    assert.equal(n, 0);
    o.ios[0].fire(true);
    o.ios[0].fire(true);
    assert.equal(n, 1);
    assert.ok(o.ios[0].off && o.mos[0].off);
});

test("pfmLoadWhenShown: a folded block waits until unfolded, then for the screen", () => {
    const o = observers();
    const el = block(["dash-block-folded"]);
    let n = 0;
    win.pfmLoadWhenShown(el, () => { n += 1; }, { IntersectionObserver: o.IO, MutationObserver: o.MO });
    assert.equal(o.ios.length, 0);
    el.classList.remove("dash-block-folded");
    o.mos[0].fire();
    assert.equal(o.ios.length, 1);
    o.ios[0].fire(true);
    assert.equal(n, 1);
});

test("pfmLoadWhenShown: an empty block, no observers or no element load at once", () => {
    let n = 0;
    const o = observers();
    win.pfmLoadWhenShown(block(), () => { n += 1; }, { IntersectionObserver: o.IO, MutationObserver: o.MO, isEmpty: () => true });
    assert.equal(n, 1);
    win.pfmLoadWhenShown(block(), () => { n += 1; }, { IntersectionObserver: null, MutationObserver: null });
    assert.equal(n, 2);
    win.pfmLoadWhenShown(null, () => { n += 1; }, {});
    assert.equal(n, 3);
});

test("pfmLoadWhenShown: cancel stops a block that has not loaded", () => {
    const o = observers();
    let n = 0;
    const h = win.pfmLoadWhenShown(block(), () => { n += 1; }, { IntersectionObserver: o.IO, MutationObserver: o.MO });
    h.cancel();
    o.ios[0].fire(true);
    assert.equal(n, 0);
    assert.equal(h.done(), true);
});

test("Dashboard: the summary goes first, then the blocks load when shown", () => {
    // UX round 8: run alongside the summary the block calls slowed the first
    // figure from about 1.2 s to 4 s, so they start once it is in.
    const src = read("pfm_pages.js");
    const start = src.indexOf("loadDashboardPage: async function");
    const holdings = src.indexOf("await summaryP", start);
    const shown = src.indexOf("whenShown('progress', loadDashboardProgress)", start);
    assert.ok(holdings > start && shown > holdings, "block loads start after the summary");
    // "upcoming" is part of "cashflow" (Coming up) since UX round 8.
    for (const id of ["risk", "networth", "investments", "movers", "cashflow", "cash", "subscriptions", "loans", "goals", "retirement", "budget", "monthclose", "activity"]) {
        assert.match(src, new RegExp(`whenShown\\('${id}'`), id);
    }
    // Each block's loader is called once per load, from whenShown only.
    assert.doesNotMatch(src.slice(holdings), /window\.loadDashboardBudget\(\)|loadDashboardRisk\(\)/);
});

// ── Budget loading ─────────────────────────────────────────────────────────

test("Budget: skeleton tiles and one named loading line, no bare Loading…", () => {
    for (const id of ["bgKpiPlanned", "bgKpiActual", "bgKpiVariance", "bgKpiNet"]) {
        assert.match(INDEX, new RegExp(`id="${id}"><span class="pfm-skel"`), id);
    }
    assert.match(INDEX, /<div id="bgVarianceArea"><\/div>/);
    const src = read("pfm_features.js");
    assert.match(src, /_bgStatus\('Loading the budget…'\)/);
    assert.doesNotMatch(src, /_bgStatus\('Loading…'\)/);
    // The Overview renders from the variance alone, before the Edit lists.
    const fn = src.slice(src.indexOf("async function _refreshBudgetData"));
    assert.ok(fn.indexOf("_renderBgKpis()") < fn.indexOf("await restP"));
});

// ── Palette: tabs and typos ────────────────────────────────────────────────

test("pfmTypoDistance: substitutions, insertions, deletions and swaps count one", () => {
    assert.equal(win.pfmTypoDistance("stress", "stress"), 0);
    assert.equal(win.pfmTypoDistance("strss", "stress"), 1);
    assert.equal(win.pfmTypoDistance("mangae", "manage"), 1);
    assert.equal(win.pfmTypoDistance("budgte", "budget"), 1);
    assert.equal(win.pfmTypoDistance("stres", "strass"), 2);
    assert.equal(win.pfmTypoDistance("abcdefgh", "zzzzzzzz", 2), 3);
});

test("pfmMatchScore: a typo matches from four letters, below every real match", () => {
    assert.ok(win.pfmMatchScore("stess", "Stress test") > 0);
    assert.ok(win.pfmMatchScore("mangae", "Manage") > 0);
    assert.ok(win.pfmMatchScore("dashbaord", "Dashboard") > 0);
    assert.equal(win.pfmMatchScore("txa", "Tax"), 0);
    assert.equal(win.pfmMatchScore("zzqxv", "Analytics › Stress Test"), 0);
    const typo = win.pfmMatchScore("budgte", "Budget");
    assert.ok(typo > 0 && typo < win.pfmMatchScore("budg", "Budget"));
    assert.ok(typo < win.pfmMatchScore("get", "Budget"));
});

const PAGES = [
    { page: "analytics", title: "Analytics", group: "Insights", icon: "bi-bar-chart-line", keywords: "performance risk tax" },
    { page: "networth", title: "Net Worth", group: "Planning", icon: "bi-piggy-bank" },
    { page: "budget", title: "Budget", group: "Planning", icon: "bi-clipboard-data" },
];
const TABS = [
    { page: "analytics", tab: "anPaneStress", label: " Stress Test " },
    { page: "analytics", tab: "anPaneTax", label: "Tax" },
    { page: "networth", tab: "nwPaneManage", label: "Manage" },
    { page: "budget", tab: "bgPaneForecast", label: "Forecast" },
    { page: "budget", tab: "bgPaneForecast", label: "Forecast" },
    { page: "unknown", tab: "x", label: "Lost" },
    { page: "budget", tab: "bgPaneEmpty", label: "  " },
];

test("pfmTabItems: 'Page › Tab' items for known pages, once each", () => {
    const items = win.pfmTabItems(TABS, PAGES);
    assert.deepEqual(Array.from(items, (i) => i.title), ["Analytics › Stress Test", "Analytics › Tax", "Net Worth › Manage", "Budget › Forecast"]);
    const stress = items[0];
    assert.equal(stress.kind, "tab");
    assert.equal(stress.page, "analytics");
    assert.equal(stress.tab, "anPaneStress");
    assert.equal(stress.id, "tab:analytics:anPaneStress");
});

test("palette: typing a tab's name lands on the tab; tabs hide on an empty query", () => {
    const items = win.pfmPaletteItems(PAGES, [], [], TABS);
    const top = (q) => win.pfmPaletteRank(items, q, [], 10)[0];
    assert.equal(top("stress").title, "Analytics › Stress Test");
    assert.equal(top("tax").title, "Analytics › Tax");
    assert.equal(top("manage").title, "Net Worth › Manage");
    assert.equal(top("forecast").title, "Budget › Forecast");
    assert.equal(top("strss").title, "Analytics › Stress Test");
    assert.equal(top("mangae").title, "Net Worth › Manage");
    // The page itself still wins on its own name.
    assert.equal(top("analytics").title, "Analytics");
    const empty = win.pfmPaletteRank(items, "", [], 20);
    assert.ok(empty.every((i) => i.kind !== "tab"));
    const recent = win.pfmPaletteRank(items, "", ["tab:networth:nwPaneManage"], 20);
    assert.equal(recent[0].title, "Net Worth › Manage");
});

test("palette: a tab item opens its page, then the tab (as ?page=&tab=)", () => {
    const src = read("pfm_features.js");
    assert.match(src, /item\.kind === 'tab'\) \{\s*\/\/[^\n]*\n\s*window\.navigationManager\.showPage\(item\.page, \{ tab: item\.tab \}\);\s*pfmShowTab\(item\.page, item\.tab\);/);
    assert.match(src, /_cmdkTabs\(\)/);
});

// ── Undo toast ─────────────────────────────────────────────────────────────

function fakeQueueEnv() {
    let now = 0;
    let seq = 0;
    const timers = new Map();
    const counts = [];
    const env = {
        now: () => now,
        setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; },
        clearTimer: (id) => { timers.delete(id); },
        notify: () => {},
        showToast: (t) => ({ durationMs: t.durationMs, close() {}, countdown: (c) => counts.push({ ...c }) }),
    };
    return { env, counts, advance: (ms) => { now += ms; } };
}

test("Undo countdown follows the queue: start, pause with time left, resume", () => {
    const f = fakeQueueEnv();
    const q = win.createDeferredDeleteQueue(f.env);
    const id = q.add({ label: "goal", commit: async () => {} });
    assert.deepEqual(f.counts[0], { remaining: 8000, total: 8000, paused: false });
    f.advance(3000);
    q.pause(id);
    assert.deepEqual(f.counts[1], { remaining: 5000, total: 8000, paused: true });
    q.resume(id);
    assert.deepEqual(f.counts[2], { remaining: 5000, total: 8000, paused: false });
    f.advance(4500);
    q.pause(id);
    q.resume(id);
    // Resumed with at least two seconds, as before.
    assert.equal(f.counts.at(-1).remaining, 2000);
});

test("pfmCountdownLabel: whole seconds, never negative", () => {
    assert.equal(win.pfmCountdownLabel(8000), "8 s");
    assert.equal(win.pfmCountdownLabel(7001), "8 s");
    assert.equal(win.pfmCountdownLabel(0), "0 s");
    assert.equal(win.pfmCountdownLabel(-50), "0 s");
});

test("Undo toasts: own stack bottom right, centred on phones, bar or seconds", () => {
    const core = read("pfm_core.js");
    assert.match(core, /function actionToast\(o\) \{\s*const opts = o \|\| \{\};\s*const host = _pfmActionToastHost\(\);/);
    assert.match(core, /class="pfm-toast-timer" aria-hidden="true"/);
    const block = CSS.slice(CSS.indexOf("UX round 7: speed, palette and Undo toast"));
    assert.match(block, /\.pfm-action-toasts \{[^}]*position: fixed;[^}]*right: 0; bottom: var\(--pfm-toast-lift, 0px\)/);
    assert.match(block, /@media \(max-width: 575\.98px\) \{\s*\.pfm-action-toasts \{[^}]*align-items: center;/);
    assert.match(block, /@media \(prefers-reduced-motion: reduce\) \{\s*\.pfm-toast-timer \{ display: none; \}\s*\.pfm-toast-secs \{ display: inline; \}/);
});

// ── Row-named buttons ──────────────────────────────────────────────────────

test("row buttons name their row: watchlist, net worth items, loans, periods, caps", () => {
    const an = read("pfm_analytics.js");
    assert.match(an, /aria-label="Remove \$\{esc\(w\.name \|\| w\.symbol \|\| ''\)\} from watchlist"/);
    const item = win.nwItemRowHtml({ id: 4, name: "Example car", category: "vehicle", is_liability: false, amount: 1, amount_eur: 1, currency: "EUR" });
    assert.match(item, /aria-label="Delete Example car"/);
    assert.match(item, /aria-label="Update balance of Example car"/);
    const periods = win.loanPeriodsHtml([{ id: 7, from_date: "2020-01-01", annual_rate_pct: 2.4, balance_eur: null, note: null }]);
    assert.match(periods, /aria-label="Edit rate from [^"]+"/);
    assert.match(periods, /aria-label="Delete rate from [^"]+"/);
    const cap = win.capRowHtml({ id: 7, scope: "symbol", key: "EXA", max_pct: 5, current_pct: 6, headroom_pct: -1, headroom_eur: -10, status: "breached", implicit: false });
    assert.match(cap, /aria-label="Edit cap on EXA"/);
    assert.match(cap, /aria-label="Delete cap on EXA"/);
    const cf = win.cfItemRowHtml({ id: 2, label: "Example salary", category: "salary", amount: 1, amount_eur: 1, currency: "EUR" });
    assert.match(cf, /aria-label="Delete Example salary"/);
    // No per-row button keeps a bare, identical name.
    const all = read("pfm_analytics.js") + read("pfm_features.js") + read("pfm_pages.js");
    for (const bare of ['aria-label="Delete asset"', 'aria-label="Edit loan"', 'aria-label="Delete loan"', 'aria-label="Delete deposit"', 'aria-label="Delete entry"', 'aria-label="Edit income"', 'aria-label="Delete transaction"', 'aria-label="Edit"', 'aria-label="Delete"']) {
        assert.ok(!all.includes(bare), bare);
    }
});

// ── Startup retries ────────────────────────────────────────────────────────

test("startupRetryAnnouncement: silent before the first retry, then says it tried", () => {
    assert.equal(win.startupRetryAnnouncement(0, 2000), "");
    assert.equal(win.startupRetryAnnouncement(1, 5000), "Tried again: still no answer. Next try in 5 s.");
    assert.equal(win.startupRetryAnnouncement(3, 20000), "Tried again (3 times): still no answer. Next try in 20 s.");
});

test("startup: a failed retry updates the state in place (focus stays), politely", () => {
    const src = read("pfm_features.js");
    const fn = src.slice(src.indexOf("function _pfmBootShowUnreachable"), src.indexOf("function _pfmBootCountdown"));
    // The existing section is updated, never re-rendered, so focus survives.
    assert.match(fn, /if \(existing\) \{[\s\S]*?live\.textContent = startupRetryAnnouncement\(tries, waitMs\);\s*return;\s*\}/);
    assert.match(fn, /id="pfmStartupLive" role="status" aria-live="polite"/);
    // Focus moves only when the state is first built.
    assert.equal((fn.match(/\.focus\(\)/g) || []).length, 1);
});
