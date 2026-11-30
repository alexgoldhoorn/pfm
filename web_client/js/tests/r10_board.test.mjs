// UX round 10, "board": budget row periods, the attention strip and This
// week, Risk above the fold. Invented data. Run: make test-js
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

// ── Budget rows ────────────────────────────────────────────────────────────
const line = (label, planned, actual, extra = {}) => ({ label, planned_total: planned, actual_total: actual, ...extra });

test("budgetLineOverspend / OverPlan: cost lines past their available plan", () => {
    assert.equal(w.budgetLineOverspend(line("A", 600, 900), true), 300);
    assert.equal(w.budgetLineOverPlan(line("A", 600, 900), true), true);
    // Within plan, or less than a euro over: no alarm.
    assert.equal(w.budgetLineOverPlan(line("B", 600, 590), true), false);
    assert.equal(w.budgetLineOverPlan(line("C", 600, 600.4), true), false);
    // Carry-over raises what is available.
    assert.equal(w.budgetLineOverPlan(line("D", 600, 650, { available_total: 700 }), true), false);
    // Income and contributions: more than planned is good news, never "over".
    assert.equal(w.budgetLineOverPlan(line("E", 1000, 1500), false), false);
    assert.equal(w.budgetLineOverspend(null, true), 0);
});

test("budgetLinesOverFirst: over-plan lines first, largest first; the rest keep their order", () => {
    const lines = [line("a", 100, 50), line("b", 100, 120), line("c", 100, 90), line("d", 100, 300)];
    const out = w.budgetLinesOverFirst(lines, true).map((l) => l.label);
    assert.deepEqual(out, ["d", "b", "a", "c"]);
    // Income: order unchanged.
    assert.deepEqual(w.budgetLinesOverFirst(lines, false).map((l) => l.label), ["a", "b", "c", "d"]);
    assert.deepEqual(plain(w.budgetLinesOverFirst(null, true)), []);
});

test("budgetPeriodLabel names the period the bar and variance cover", () => {
    assert.equal(w.budgetPeriodLabel(1), "This month");
    assert.equal(w.budgetPeriodLabel(6), "Last 6 months");
    assert.equal(w.budgetPeriodLabel(0), "This month");
});

test("budgetMonthBlock: labelled 'This month', heading figure and the pace chip", () => {
    const b = w.budgetMonthBlock({ status: "on_track", projected_month_end_eur: 120, limit_eur: 150, actual_to_date_eur: 60 });
    assert.equal(b.label, "This month");
    assert.match(b.text, /^heading for /);
    assert.equal(b.chip, "On track");
    const over = w.budgetMonthBlock({ status: "over", projected_month_end_eur: 220, limit_eur: 150, actual_to_date_eur: 180 });
    assert.equal(over.chip, "Over");
    assert.match(over.badge, /pfm-chip-bad/);
    assert.equal(w.budgetMonthBlock(null), null);
});

test("budget table: period group headers, the Over plan chip by the name, a phone month line", () => {
    const src = read("pfm_features.js");
    const fn = src.slice(src.indexOf("function _renderBgVariance"), src.indexOf("const BG_TYPE_LABELS"));
    assert.match(fn, /budgetLinesOverFirst\(section\.lines, section\.favourable_when_under\)/);
    assert.match(fn, /pfm-chip-bad[^>]*>Over plan</);
    assert.match(fn, /<th colspan="5"[^>]*>\$\{esc\(periodLabel\)\}<\/th>/);
    assert.match(fn, /d-none d-md-table-cell">This month<\/th>/);
    assert.match(fn, /class="small d-sm-none bg-month-cell"/);
    const css = read("../css/styles.css");
    assert.match(css, /\.bg-line-table tbody td\.bg-month-cell \{ grid-column: 1 \/ -1;/);
});

// ── Attention strip and This week ──────────────────────────────────────────
const item = (id, severity, category, extra = {}) => ({ id, severity, category, title: id, ...extra });

test("dashAttnActionModel: housekeeping highs and price targets stay off the strip", () => {
    const items = [
        item("dq:duplicates", "high", "data_quality"),
        item("retirement_readiness", "high", "retirement"),
        item("import:portfolio:1", "medium", "import"),
        item("tax:year-end", "medium", "tax"),
        { id: "group:price_targets", severity: "medium", category: "watchlist", kind: "group", count: 3, children: [item("p1", "medium", "watchlist"), item("p2", "medium", "watchlist"), item("p3", "medium", "watchlist")] },
        item("l1", "low", "budget"),
    ];
    const m = w.dashAttnActionModel(items);
    assert.deepEqual(m.high.map((i) => i.id), ["retirement_readiness"]);
    assert.equal(m.highCount, 1);
    assert.equal(m.mediumCount, 1, "price targets are counted by the Price signals chip");
    assert.equal(m.choreCount, 2);
    assert.equal(m.priceCount, 3);
    assert.equal(m.lowCount, 1);
    assert.equal(m.show, true);
    assert.equal(w.dashAttnActionModel([item("dq:x", "high", "data_quality")]).show, false, "only housekeeping: no group");
});

test("actionItemDueDays: days_left, a due date, a decision review, a group's soonest child", () => {
    assert.equal(w.actionItemDueDays(item("t", "medium", "tax", { context: { days_left: 32 } }), "2026-11-29"), 32);
    assert.equal(w.actionItemDueDays(item("d", "low", "x", { context: { due: "2026-12-02" } }), "2026-11-29"), 3);
    assert.equal(w.actionItemDueDays(item("d", "low", "x", { context: { due_date: "2026-11-27" } }), "2026-11-29"), -2);
    assert.equal(w.actionItemDueDays(item("decision:review:4", "medium", "decisions", { context: {} }), "2026-11-29"), 0);
    assert.equal(w.actionItemDueDays(item("n", "high", "retirement", { context: { verdict: "x" } }), "2026-11-29"), null);
    const g = { id: "group:x", kind: "group", children: [item("a", "low", "x", { context: { days_left: 9 } }), item("b", "low", "x", { context: { days_left: 4 } }), item("c", "low", "x")] };
    assert.equal(w.actionItemDueDays(g, "2026-11-29"), 4);
    assert.equal(w.dueDaysText(-1), "overdue");
    assert.equal(w.dueDaysText(0), "today");
    assert.equal(w.dueDaysText(1), "tomorrow");
    assert.equal(w.dueDaysText(5), "in 5 days");
});

test("thisWeekModel: dated this week only, never what the strip lists; one count basis", () => {
    const entries = [
        item("h", "high", "retirement", { context: { days_left: 1 } }),
        item("soon", "medium", "decisions", { context: { days_left: 5 } }),
        item("late", "medium", "tax", { context: { days_left: 30 } }),
        item("now", "low", "budget", { context: { days_left: 0 } }),
        item("undated", "medium", "allocate"),
        item("done", "medium", "x", { status: "checked", context: { days_left: 0 } }),
    ];
    const m = plain(w.thisWeekModel(entries, { excludeIds: ["h"], stripCount: 1, today: "2026-11-29" }));
    assert.deepEqual(m.rows.map((r) => r.id), ["now", "soon"], "soonest first; strip item and undated/late ones left out");
    assert.equal(m.rows[0].due, "today");
    assert.equal(m.total, 5, "open items only");
    // strip (1) + rows (2) + more (2) = the open count.
    assert.equal(m.more, 2);
});

test("price signals: one count chip", () => {
    assert.equal(w.dashPriceSignalsText(1), "1 price signal");
    assert.equal(w.dashPriceSignalsText(24), "24 price signals");
    const src = read("pfm_core.js");
    const fn = src.slice(src.indexOf("async function loadDashboardAlerts"), src.indexOf("window.loadDashboardAlerts"));
    assert.doesNotMatch(fn, /chip\(buyItems\.length/);
});

test("loadDashboardActionItems hands This week the strip's ids", () => {
    const src = read("pfm_features.js");
    const fn = src.slice(src.indexOf("async function loadDashboardActionItems"), src.indexOf("window.loadDashboardActionItems"));
    assert.match(fn, /excludeIds: m\.show \? m\.high\.map\(i => i\.id\) : \[\]/);
    assert.ok(fn.indexOf("dashAttnActionModel(items)") < fn.indexOf("renderDashThisWeek({"));
});

// ── Fold and the phone strip ───────────────────────────────────────────────
const DEF = ["attention", "thisweek", "networth", "cashflow", "progress", "risk", "goals", "investments"];

test("default order: Risk is the sixth block and above the desktop fold", () => {
    const ids = [...INDEX.matchAll(/class="dash-block" data-block="(\w+)"/g)].map((m) => m[1]);
    assert.deepEqual(ids.slice(0, 6), ["attention", "thisweek", "networth", "cashflow", "progress", "risk"]);
    const layout = w.dashLayoutResolve(ids, null);
    const folded = plain(w.dashFoldedIds(layout, w.dashFoldKeep({})));
    assert.ok(!folded.includes("risk"));
    assert.equal(folded[0], "retirement");
});

test("a saved layout keeps its order", () => {
    const saved = { order: ["networth", "attention", "risk", "thisweek"], hidden: ["goals"] };
    const r = plain(w.dashLayoutResolve(DEF, saved));
    const at = (id) => r.order.indexOf(id);
    assert.ok(at("networth") < at("attention") && at("attention") < at("risk") && at("risk") < at("thisweek"));
    assert.deepEqual(r.hidden, ["goals"]);
});

test("dashStripInKpis: phone, not editing, attention first", () => {
    const layout = { order: DEF, hidden: [] };
    assert.equal(w.dashStripInKpis(layout, { phone: true }), true);
    assert.equal(w.dashStripInKpis(layout, { phone: false }), false);
    assert.equal(w.dashStripInKpis(layout, { phone: true, editing: true }), false);
    assert.equal(w.dashStripInKpis({ order: ["networth", "attention"], hidden: [] }, { phone: true }), false);
    assert.equal(w.dashStripInKpis({ order: DEF, hidden: ["attention"] }, { phone: true }), false);
});

test("dashFoldedIds: a skipped block is neither counted nor folded", () => {
    const layout = { order: DEF, hidden: [] };
    // Phone with the strip in the KPI row: four sections under the tiles.
    assert.deepEqual(plain(w.dashFoldedIds(layout, 4, ["attention"])), ["risk", "goals", "investments"]);
});
