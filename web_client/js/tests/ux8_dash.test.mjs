// UX round 8, Dashboard: five answers, one summary call, nothing jumps.
// Invented data. Run: make test-js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAppIntoContext } from "./helpers.mjs";

const w = loadAppIntoContext();
const JS = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(JS, f), "utf8");
const INDEX = readFileSync(join(JS, "..", "index.html"), "utf8");
const plain = (v) => JSON.parse(JSON.stringify(v));

// ── Layout: the merged block and the default order ─────────────────────────
const DEF = ["attention", "thisweek", "networth", "cashflow", "progress", "risk", "activity"];

test("default order answers the five questions; the upcoming block is retired", () => {
    const ids = [...INDEX.matchAll(/class="dash-block" data-block="(\w+)"/g)].map((m) => m[1]);
    assert.deepEqual(ids.slice(0, 5), ["attention", "thisweek", "networth", "cashflow", "progress"]);
    assert.ok(!ids.includes("upcoming"), "the upcoming block id is retired");
    assert.notEqual(ids[ids.length - 1], "activity", "the page does not end on the transactions table");
    assert.match(INDEX, /data-block="cashflow" data-block-title="Coming up"/);
    // The merged card holds both areas.
    const card = INDEX.slice(INDEX.indexOf('data-block="cashflow"'), INDEX.indexOf('data-block="progress"'));
    assert.match(card, /id="dashCfArea"/);
    assert.match(card, /id="dashUpcomingArea"/);
    assert.deepEqual(plain(w.DASH_RETIRED_BLOCKS), { upcoming: "cashflow" });
});

test("dashLayoutResolve: a retired id stands for the block it was merged into", () => {
    // upcoming came before cashflow: the merged block takes the earlier place
    const saved = { order: ["upcoming", "attention", "cashflow", "networth"], hidden: [] };
    const r = plain(w.dashLayoutResolve(DEF, saved));
    assert.equal(r.order[0], "cashflow");
    assert.equal(r.order.filter((id) => id === "cashflow").length, 1);
    assert.ok(!r.order.includes("upcoming"));
});

test("dashLayoutResolve: the merged block is hidden only when all its old ids were", () => {
    const order = ["attention", "cashflow", "upcoming"];
    assert.deepEqual(plain(w.dashLayoutResolve(DEF, { order, hidden: ["upcoming"] }).hidden), []);
    assert.deepEqual(plain(w.dashLayoutResolve(DEF, { order, hidden: ["cashflow"] }).hidden), []);
    assert.deepEqual(plain(w.dashLayoutResolve(DEF, { order, hidden: ["cashflow", "upcoming"] }).hidden), ["cashflow"]);
    // A layout saved before "upcoming" existed: hiding cashflow still hides it.
    assert.deepEqual(plain(w.dashLayoutResolve(DEF, { order: ["cashflow"], hidden: ["cashflow"] }).hidden), ["cashflow"]);
    // Other blocks are untouched.
    assert.deepEqual(plain(w.dashLayoutResolve(DEF, { order: [], hidden: ["risk", "gone"] }).hidden), ["risk"]);
});

test("dashFoldKeep: six blocks on desktop (Risk included), four on a phone, more on the wide grid", () => {
    assert.equal(w.dashFoldKeep({}), 6);
    assert.equal(w.dashFoldKeep({ phone: true }), 4);
    assert.equal(w.dashFoldKeep({ wide: true }), 8);
    assert.deepEqual(plain(w.dashFoldedIds({ order: DEF, hidden: ["thisweek"] }, 4)), ["risk", "activity"]);
});

test("dashLayoutPayload: the lead is saved only when it is not the default", () => {
    const layout = { order: ["a"], hidden: ["b"] };
    assert.deepEqual(plain(w.dashLayoutPayload(layout, "total_value")), { order: ["a"], hidden: ["b"] });
    assert.deepEqual(plain(w.dashLayoutPayload(layout, "net_worth")), { order: ["a"], hidden: ["b"], lead: "net_worth" });
});

// ── Lead figure ─────────────────────────────────────────────────────────────
const SUMMARY = {
    kpis: {
        total_value: { value: 1500, complete: true, missing: [] },
        positions_value: 1200,
    },
    bridge: { net_worth_eur: 9000 },
    parts: { holdings: { ok: true }, networth: { ok: true } },
};

test("dashLeadResolve: an unknown or missing choice is Total value", () => {
    assert.equal(w.dashLeadResolve(undefined), "total_value");
    assert.equal(w.dashLeadResolve("example"), "total_value");
    assert.equal(w.dashLeadResolve("net_worth"), "net_worth");
    assert.equal(w.dashLeadResolve("positions_value"), "positions_value");
});

test("dashLeadFigure: each choice reads its own source; a failed one is incomplete", () => {
    assert.equal(w.dashLeadFigure("total_value", SUMMARY).fig.value, 1500);
    assert.equal(w.dashLeadFigure(null, SUMMARY).label, "Total value");
    const nw = w.dashLeadFigure("net_worth", SUMMARY);
    assert.equal(nw.label, "Net worth");
    assert.deepEqual(plain(nw.fig), { value: 9000, complete: true, missing: [] });
    assert.equal(w.dashLeadFigure("positions_value", SUMMARY).fig.value, 1200);
    const failed = { ...SUMMARY, parts: { holdings: { ok: false }, networth: { ok: false } } };
    assert.deepEqual(plain(w.dashLeadFigure("net_worth", failed).fig), { value: null, complete: false, missing: ["net worth"] });
    assert.deepEqual(plain(w.dashLeadFigure("positions_value", failed).fig), { value: null, complete: false, missing: ["holdings"] });
    assert.match(INDEX, /id="dashLeadSelect"/);
});

// ── Summary parts ───────────────────────────────────────────────────────────
test("dashPartData: the data of a loaded part, the part's reason as a throw", () => {
    assert.deepEqual(plain(w.dashPartData({ ok: true, error: null, data: { a: 1 } })), { a: 1 });
    assert.throws(() => w.dashPartData({ ok: false, error: "Example failure", data: null }), /Example failure/);
    assert.throws(() => w.dashPartData(undefined), /missing from the dashboard summary/);
});

test("dashSummaryPart: a failed summary call fails every part with its reason", () => {
    const s = { ok: true, v: { parts: { freshness: { ok: true, data: 1 } } } };
    assert.equal(w.dashSummaryPart(s, "freshness").data, 1);
    assert.equal(w.dashSummaryPart(s, "next_euro").ok, false);
    const down = w.dashSummaryPart({ ok: false, e: new Error("Failed to fetch") }, "next_euro");
    assert.deepEqual(plain(down), { ok: false, error: "no connection to the server", data: null });
});

test("dashKpiSublines: words under the tiles from the server's figures", () => {
    const k = {
        positions_value: 1200, open_positions: 3, invested_brokers: 2, cash_accounts: 1,
        cash: { value: 300, complete: true }, total_value: { value: 1500, complete: true },
        by_type: { stock: 2, etf: 1 },
    };
    const s = w.dashKpiSublines(k, (v) => `[${v}]`);
    assert.deepEqual(plain(s.invested), ["Worth [1200] now", "2 brokers"]);
    assert.equal(s.cash, "1 account · 20% of total");
    assert.equal(s.positions, "2 stock · 1 etf");
    // An incomplete cash figure says nothing (the tile has the chip).
    assert.equal(w.dashKpiSublines({ ...k, cash: { value: null, complete: false } }).cash, "");
});

// ── Attention strip ─────────────────────────────────────────────────────────
test("dashAttnState: skeleton until every group answered, then groups or all clear", () => {
    assert.equal(w.dashAttnState({ settled: 2, total: 3, shown: 1 }), "loading");
    assert.equal(w.dashAttnState({ settled: 3, total: 3, shown: 1 }), "groups");
    assert.equal(w.dashAttnState({ settled: 3, total: 3, shown: 0 }), "clear");
    assert.equal(w.dashAttnState({ settled: 3, total: 3, shown: 0, dismissed: 1 }), "clear-dismissed");
    // The strip starts as a one-line skeleton, never display:none.
    assert.match(INDEX, /<div id="dashAttention" class="mb-4">/);
    assert.match(INDEX, /id="dashAttnState" class="pfm-attn-state"><span class="pfm-skel"/);
});

test("dashAttnActionModel: high listed, medium a count, low left to the page", () => {
    const item = (id, severity) => ({ id, severity, title: id });
    const group = { id: "g", severity: "medium", kind: "group", count: 4, children: [item("c1", "medium"), item("c2", "medium"), item("c3", "medium"), item("c4", "medium")] };
    const m = w.dashAttnActionModel([item("h1", "high"), group, item("m1", "medium"), item("l1", "low"), item("l2", "low")]);
    assert.deepEqual(m.high.map((i) => i.id), ["h1"]);
    assert.equal(m.highCount, 1);
    assert.equal(m.mediumCount, 5);
    assert.equal(m.lowCount, 2);
    assert.equal(m.choreCount, 0);
    assert.equal(m.show, true);
    assert.equal(w.dashAttnActionModel([item("l1", "low")]).show, false, "only housekeeping: no strip group");
});

test("dashNextEuroNeedsAction: lines to place, a buffer to rebuild or idle cash", () => {
    const r = (status, lines, eur, buffer) => ({ status, lines, deployable: { deployable_eur: eur, buffer: { status: buffer } } });
    assert.equal(w.dashNextEuroNeedsAction(r("ok", [{}], 500, "ok")), true);
    assert.equal(w.dashNextEuroNeedsAction(r("ok", [], 0, "rebuild")), true);
    assert.equal(w.dashNextEuroNeedsAction(r("ok", [], 0, "idle")), true);
    assert.equal(w.dashNextEuroNeedsAction(r("ok", [], 0, "topping_up")), false);
    assert.equal(w.dashNextEuroNeedsAction(r("ok", [{}], 0, "ok")), false);
    assert.equal(w.dashNextEuroNeedsAction({ status: "insufficient_data" }), false);
});

test("Stale prices left the strip: the header chip says how old prices are", () => {
    const src = read("pfm_core.js");
    const fn = src.slice(src.indexOf("async function loadDashboardAlerts"), src.indexOf("function fmtFetchedAt"));
    assert.doesNotMatch(fn, /stale prices/);
    assert.doesNotMatch(fn, /getDataFreshness/);
});

// ── Failures ────────────────────────────────────────────────────────────────
test("dashFailurePlan: distinct sections, each retry once, a page reload alone", () => {
    const p = w.dashFailurePlan([
        { section: "networth", retry: "loadDashboardNetWorth" },
        { section: "cashflow", retry: "loadDashboardComingUp" },
        { section: "cashflow", retry: "loadDashboardComingUp" },
        { section: "attention", retry: "loadDashboardAlerts" },
    ]);
    assert.equal(p.count, 3);
    assert.deepEqual(plain(p.retries), ["loadDashboardNetWorth", "loadDashboardComingUp", "loadDashboardAlerts"]);
    const reload = w.dashFailurePlan([{ section: "kpis", retry: "pfmReloadDashboard" }, { section: "risk", retry: "loadDashboardRisk" }]);
    assert.deepEqual(plain(reload.retries), ["pfmReloadDashboard"]);
    assert.equal(w.dashFailurePlan([]).count, 0);
    assert.match(INDEX, /id="dashFailLine" hidden/);
});

test("This week: a failed load is a card error, not a vanished card", () => {
    const src = read("pfm_features.js");
    const fn = src.slice(src.indexOf("function renderDashThisWeek"), src.indexOf("window.renderDashThisWeek"));
    assert.match(fn, /cardErrorHtml\("this week's action items", err, 'loadDashboardActionItems'\)/);
    assert.match(src, /renderDashThisWeek\(null, e\)/);
});

test("Coming up: the outlook no longer lists the bills the dated list shows", () => {
    const src = read("pfm_features.js");
    const fn = src.slice(src.indexOf("async function loadDashboardCashflow"), src.indexOf("window.loadDashboardCashflow"));
    assert.doesNotMatch(fn, /Next bills/);
    assert.match(src, /function loadDashboardComingUp\(\)/);
});

// ── Smaller fixes ───────────────────────────────────────────────────────────
test("dashBankRowsHtml: rows with the as-of date, a total, never 0 for a missing balance", () => {
    const html = w.dashBankRowsHtml([
        { name: "Example Bank", balance: 100, balance_eur: 100, currency: "EUR", as_of: "2026-01-31" },
        { name: "Example Savings", balance: 50, balance_eur: 50, currency: "EUR" },
        { name: "Example New", balance: null },
    ]);
    assert.equal((html.match(/class="dash-bank-row"/g) || []).length, 3);
    assert.match(html, /dash-bank-total/);
    assert.match(html, /no balance imported yet/);
    assert.match(html, /Example Bank/);
    assert.doesNotMatch(w.dashBankRowsHtml([{ name: "Solo", balance: 1, balance_eur: 1 }]), /dash-bank-total/);
});

test("dashReserveKey: per element and width band", () => {
    assert.equal(w.dashReserveKey("dashAttention", 1440), "pfmDashH:dashAttention:9");
    assert.equal(w.dashReserveKey("dashAttention", 390), "pfmDashH:dashAttention:2");
});

test("Palette prefetch waits for startup (pfmWhenReady), not just a visible shell", () => {
    const src = read("pfm_features.js");
    const fn = src.slice(src.indexOf("function cmdkPrefetchWhenReady"), src.indexOf("window.cmdkPrefetchWhenReady"));
    assert.match(fn, /pfmWhenReady\(/);
    assert.match(src, /cmdkPrefetchWhenReady\(\);/);
});

test("Recent transactions are card rows on a phone", () => {
    assert.match(INDEX, /id="recentTransactionsTable" style="--pfm-m-cols: minmax\(0, 1fr\) auto;"/);
    assert.match(INDEX, /pfm-cardtable pfm-m-c2-end" id="recentTransactionsTable"/);
});

test("Overspend stays a warning on the Dashboard budget block", () => {
    // Owner decision (UX round 8): over plan is the bad colour, not neutral.
    assert.equal(w.budgetBarSegments(100, 130, true).overTone, "bad");
    const src = read("pfm_features.js");
    assert.match(src, /over: \{ label: 'Over', badge: 'pfm-chip pfm-tag pfm-chip-bad' \}/);
    assert.match(src, /favourable \? 'text-success' : 'text-danger'/);
});
