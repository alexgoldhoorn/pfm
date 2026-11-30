// UX round 6, performance: the distilled Analytics Performance card (one lead
// figure, one market comparison, one closed disclosure), the attribution
// card's cost-valued markers, and keyboard-reachable definition tooltips.
// Invented data only. Run: make test-js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAppIntoContext } from "./helpers.mjs";

const w = loadAppIntoContext();
w.METRIC_HELP = w.METRIC_HELP || {};
const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const TODAY = "2026-11-29";

// ── Performance card ────────────────────────────────────────────────────────

const perf = {
    total_return_pct: 12, total_gain_eur: 100, income_eur: 5, invested_eur: 800, current_value_eur: 900,
    inception_date: "2024-01-10", money_weighted_irr_pct: 8.1,
    period_return_pct: 25, annualised_twr_pct: 7.5, benchmark_return_pct: 20, benchmark_label: "Example World",
};

test("performanceLead: IRR with a year of history, total return otherwise", () => {
    assert.equal(w.performanceLead(perf, TODAY), "irr");
    assert.equal(w.performanceLead({ ...perf, inception_date: "2026-06-01" }, TODAY), "total");
    assert.equal(w.performanceLead({ ...perf, money_weighted_irr_pct: null }, TODAY), "total");
    assert.equal(w.performanceLead({ ...perf, inception_date: null }, TODAY), "total");
    assert.equal(w.performanceLead(null, TODAY), "total");
});

test("performanceCardHtml: time-weighted vs the benchmark leads; IRR is the labelled secondary figure", () => {
    const html = w.performanceCardHtml(perf, "all", "X", TODAY);
    // Standard order (PRODUCT.md): the market block first.
    assert.ok(html.indexOf('id="perfMarketHead"') < html.indexOf('id="perfMoneyHead"'));
    const market = html.slice(html.indexOf('id="perfMarketHead"'), html.indexOf('id="perfMoneyHead"'));
    assert.match(market, /Time-weighted return, since [^,]+, against the market/);
    // Older server (no standard_windows): the All fields stand in.
    assert.match(market, /data-testid="perfLead">\+25\.00%</);
    assert.match(market, /data-testid="perfDiff">\+5\.00 pts <span[^>]*>ahead of the benchmark/);
    const money = html.slice(html.indexOf('id="perfMoneyHead"'), html.indexOf("<details"));
    assert.match(money, /money-weighted, counts when you added money/);
    assert.match(money, /data-testid="perfIrr"[^>]*>\+8\.1%<span[^>]*>a year<\/span>/);
    assert.match(money, /Total return<\/span> <span class="fw-semibold text-success">\+12\.00%<\/span>/);
    // One lead figure: only one display-size number in the card.
    assert.equal((html.match(/display-6/g) || []).length, 1);
    assert.ok(!/perfIrrLine/.test(html));
});

test("performanceCardHtml: a young history shows total return in the money block, IRR in the disclosure", () => {
    const html = w.performanceCardHtml({ ...perf, inception_date: "2026-06-01" }, "all", "X", TODAY);
    assert.match(html, /data-testid="perfIrr">\+12\.00%</);
    const more = html.slice(html.indexOf("<details"));
    assert.match(more, /data-testid="perfIrrLine">Money-weighted \(IRR\): <strong>\+8\.1% a year<\/strong>/);
});

test("performanceCardHtml: a selected window leads; without its history the lead says why", () => {
    const html = w.performanceCardHtml(perf, "1y", "X", TODAY);
    const market = html.slice(html.indexOf('id="perfMarketHead"'), html.indexOf("<details"));
    // Older server without standard_windows and a non-All period: the 1y
    // row comes from the period fields and leads.
    assert.match(market, /Time-weighted return, 1 year, against the market/);
    assert.match(market, /data-testid="perfLead">\+25\.00%</);
    const all = w.performanceCardHtml(perf, "all", "X", TODAY);
    const m2 = all.slice(all.indexOf('id="perfMarketHead"'), all.indexOf("<details"));
    assert.match(m2, /You<\/span> <span class="fw-semibold text-success">\+25\.00%<\/span>/);
    assert.match(m2, /Example World<\/span> <span class="fw-semibold">\+20\.00%<\/span>, in EUR/);
});

test("performanceCardHtml: a strong divergence says why in the open, a small one only in the disclosure", () => {
    const far = w.performanceCardHtml({ ...perf, money_weighted_irr_pct: 8.8, annualised_twr_pct: -7.6 }, "all", "X", TODAY);
    const top = far.slice(0, far.indexOf("<details"));
    assert.match(top, /data-testid="perfTimingNote"/);
    const near = w.performanceCardHtml({ ...perf, money_weighted_irr_pct: 8.1, annualised_twr_pct: 7.5 }, "all", "X", TODAY);
    assert.ok(!/perfTimingNote/.test(near));
    assert.equal(w.performanceTimingShown({ money_weighted_irr_pct: 5, annualised_twr_pct: 3 }), true);
    assert.equal(w.performanceTimingShown({ money_weighted_irr_pct: 5, annualised_twr_pct: 4 }), false);
    assert.equal(w.performanceTimingShown({ money_weighted_irr_pct: null, annualised_twr_pct: 4 }), false);
});

test("performanceCardHtml: no history to inception says why and drops the empty line", () => {
    const html = w.performanceCardHtml({ ...perf, period_return_pct: null }, "all", "X", TODAY);
    assert.match(html, /Daily history doesn't reach your first trade yet/);
    assert.ok(!/perfVsLine/.test(html));
});

test("performanceCardHtml: since-funded is only a labelled extra line, behind one closed details", () => {
    const d = {
        ...perf, inception_date: "2024-01-10", funded_since: "2024-09-01",
        period_return_pct: -4.5, annualised_twr_pct: -1.8, benchmark_return_pct: 30,
        funded_twr_pct: 21.4, funded_twr_annualised_pct: 9.6, funded_benchmark_return_pct: 18.2,
    };
    const html = w.performanceCardHtml(d, "all", "X", TODAY);
    const top = html.slice(0, html.indexOf("<details"));
    const more = html.slice(html.indexOf("<details"));
    // The headline stays since inception, even when it is negative.
    assert.match(top, /−34\.50 pts/);
    assert.ok(!/when most of the money arrived/.test(top));
    assert.match(more, /data-testid="perfFundedLine">Extra view, not a standard window: since/);
    assert.match(more, /money-weighted/);
    assert.ok(!/<details[^>]* open/.test(html));
    assert.match(more, /<summary class="text-primary">More ways to measure this<\/summary>/);
});

// ── Standard windows ────────────────────────────────────────────────────────

const windows = [
    { key: "inception", start: "2022-01-03", twr_pct: 40, twr_annualised_pct: 7.9, benchmark_return_pct: 30,
      benchmark_annualised_pct: 6.1, difference_pts: 1.8, difference_basis: "annualised", reason: null },
    { key: "ytd", start: "2026-01-01", twr_pct: 4.2, twr_annualised_pct: null, benchmark_return_pct: 5,
      benchmark_annualised_pct: null, difference_pts: -0.8, difference_basis: "cumulative", reason: null },
    { key: "1y", start: "2025-11-28", twr_pct: 9, twr_annualised_pct: null, benchmark_return_pct: 8,
      benchmark_annualised_pct: null, difference_pts: 1, difference_basis: "cumulative", reason: null },
    { key: "3y", start: "2023-11-28", twr_pct: null, twr_annualised_pct: null, benchmark_return_pct: null,
      benchmark_annualised_pct: null, difference_pts: null, difference_basis: null, reason: "younger" },
];

test("performanceWindows: the API's standard set, plus a selected non-standard period", () => {
    const d = { ...perf, standard_windows: windows };
    assert.deepEqual(w.performanceWindows(d, "all").map(r => r.key), ["inception", "ytd", "1y", "3y"]);
    const five = w.performanceWindows({ ...d, period_return_pct: 12, benchmark_return_pct: 10 }, "5y");
    assert.deepEqual(five.map(r => r.key), ["inception", "ytd", "1y", "3y", "5y"]);
    assert.equal(five[4].difference_pts, 2);
    assert.equal(five[4].difference_basis, "cumulative");
    // Older server: the All fields stand in for since inception.
    const old = w.performanceWindows(perf, "all");
    assert.equal(old.length, 1);
    assert.equal(old[0].key, "inception");
    assert.equal(old[0].difference_pts, 5);
    assert.equal(w.performanceWindows(null, "all").length, 0);
});

test("performanceCardHtml: since inception leads per year, the windows sit in one table", () => {
    const d = { ...perf, standard_windows: windows };
    const html = w.performanceCardHtml(d, "all", "X", TODAY);
    const market = html.slice(html.indexOf('id="perfMarketHead"'), html.indexOf("<details"));
    assert.match(market, /data-testid="perfLead">\+7\.9%<span[^>]*>a year<\/span>/);
    assert.match(market, /data-testid="perfDiff">\+1\.8 pts <span[^>]*>a year ahead of the benchmark/);
    assert.match(market, /\+40\.00%<\/span> \(\+7\.9% a year\)/);
    assert.match(market, /\+30\.00%<\/span> \(\+6\.1% a year\), in EUR/);
    assert.match(market, /<table class="table table-sm pfm-perf-windows/);
    assert.match(market, /data-window="ytd">.*?−0\.80 pts<\/td>/);
    assert.match(market, /data-window="3y">.*?younger than this window/);
    assert.ok(!/data-window="inception"/.test(market));
    assert.equal((html.match(/data-testid="perfDiff"/g) || []).length, 1);
    assert.equal((html.match(/display-6/g) || []).length, 1);
});

test("performanceCardHtml: a selected window leads with its own row; since inception moves to the table", () => {
    const d = { ...perf, standard_windows: windows };
    const html = w.performanceCardHtml(d, "ytd", "X", TODAY);
    const market = html.slice(html.indexOf('id="perfMarketHead"'), html.indexOf("<details"));
    assert.match(market, /Time-weighted return, this year \(YTD\), against the market/);
    assert.match(market, /data-testid="perfLead">\+4\.20%</);
    assert.match(market, /data-testid="perfDiff">−0\.80 pts <span[^>]*>behind the benchmark/);
    assert.match(market, /data-window="inception"/);
    assert.ok(!/data-window="ytd"/.test(market));
});

test("returnHeadline and dashReturnView: the Dashboard tile shows the Performance headline", () => {
    const d = { ...perf, standard_windows: windows };
    const h = w.returnHeadline(d, "all");
    assert.equal(h.key, "inception");
    assert.equal(h.annual, true);
    assert.equal(h.value, 7.9);
    assert.equal(h.diff, 1.8);
    const v = w.dashReturnView(d, "all");
    assert.equal(v.text, "+7.9%");
    assert.equal(v.unit, "a year");
    assert.equal(v.tone, "pos");
    assert.match(v.diff, /\+1\.8 pts<\/span> a year vs benchmark/);
    assert.match(v.irr, /Money-weighted <span class="fw-semibold">\+8\.1%<\/span> a year/);
    const y = w.dashReturnView(d, "1y");
    assert.equal(y.text, "+9.00%");
    assert.equal(y.unit, "");
    assert.match(y.diff, /\+1\.0 pts<\/span> vs benchmark/);
    // A window the portfolio is too young for: a dash, never a number.
    const t = w.dashReturnView(d, "3y");
    assert.equal(t.text, "—");
    assert.equal(t.tone, "");
    assert.match(t.title, /younger/);
    assert.equal(w.dashReturnView(null, "all").text, "—");
});

test("performanceWindowRowHtml: a 3-year window reads per year", () => {
    const row = { key: "3y", twr_pct: 30, twr_annualised_pct: 9.1, benchmark_return_pct: 25,
        benchmark_annualised_pct: 7.7, difference_pts: 1.4, difference_basis: "annualised" };
    const html = w.performanceWindowRowHtml(row, "all");
    assert.match(html, /3 years/);
    assert.match(html, /\+9\.1%<span class="text-muted"> a year<\/span>/);
    assert.match(html, /\+1\.4 pts<span class="text-muted"> a year<\/span>/);
    assert.ok(!/aria-current/.test(html));
});

// ── Attribution: cost-valued markers ────────────────────────────────────────

const pos = (priced, over) => ({ symbol: "EXA", name: "Example Corp", gain_eur: 10, contribution_pct: 1, priced, ...over });

test("attributionMarkMode: none, the minority cost rows, or the minority priced rows", () => {
    assert.equal(w.attributionMarkMode([pos(true), pos(true)]), "none");
    assert.equal(w.attributionMarkMode([pos(false), pos(true), pos(true)]), "cost");
    // Exactly half: mark the cost rows, as before.
    assert.equal(w.attributionMarkMode([pos(false), pos(true)]), "cost");
    assert.equal(w.attributionMarkMode([pos(false), pos(false), pos(true)]), "priced");
    assert.equal(w.attributionMarkMode([]), "none");
    assert.equal(w.attributionMarkMode(null), "none");
});

test("attributionRowsHtml: 'priced' mode marks priced rows only, no asterisks", () => {
    const html = w.attributionRowsHtml([pos(false), pos(true, { symbol: "EXB" })], "symbol", "priced");
    assert.ok(!html.includes("bi-asterisk"));
    assert.equal((html.match(/pfm-attr-priced/g) || []).length, 1);
    // Default mode is unchanged: cost rows get the asterisk.
    const dflt = w.attributionRowsHtml([pos(false), pos(true)], "symbol");
    assert.equal((dflt.match(/bi-asterisk/g) || []).length, 1);
    assert.ok(!dflt.includes("pfm-attr-priced"));
    assert.match(dflt, /aria-label="Valued at cost"/);
});

test("attributionHtml: mostly cost-valued gets one banner line and keeps the details list", () => {
    const rows = [pos(false, { symbol: "EXA" }), pos(false, { symbol: "EXB" }), pos(true, { symbol: "EXC" })];
    const d = {
        period: { start: "2026-01-01", end: "2026-11-01" },
        totals: { gain_eur: 30, return_pct: 1, start_value_eur: 1, end_value_eur: 2, income_eur: 0 },
        by_asset: rows, top_contributors: rows, top_detractors: [],
        by_type: [{ asset_type: "etf", gain_eur: 30, priced: false }], by_portfolio: [{ portfolio: "Broker A", gain_eur: 30, priced: false }],
        unpriced: ["EXA", "EXB"],
    };
    const html = w.attributionHtml(d);
    assert.match(html, /data-testid="attrCostBanner"/);
    assert.match(html, /Most positions have no stored price/);
    assert.ok(!html.includes("bi-asterisk"));
    assert.equal((html.match(/pfm-attr-priced/g) || []).length, 1);
    assert.match(html, /<details[\s\S]*2 positions valued at cost/);
    // Few cost-valued rows: no banner, the asterisks stay.
    const few = w.attributionHtml({ ...d, by_asset: [rows[0], rows[2], rows[2]], top_contributors: [rows[0], rows[2]], unpriced: ["EXA"] });
    assert.ok(!/attrCostBanner/.test(few));
    assert.match(few, /bi-asterisk/);
});

test("attributionCostBannerHtml: every row at cost says so", () => {
    assert.equal(w.attributionCostBannerHtml([pos(false)], "cost"), "");
    assert.match(w.attributionCostBannerHtml([pos(false), pos(false)], "priced"), /No position has a stored price/);
});

// ── Keyboard-reachable definition tooltips ──────────────────────────────────

const info = (over) => ({
    focusable: false, inInteractive: false, nestedTrigger: false, ariaHidden: false, duplicate: false,
    hasText: true, title: "Definition", ariaLabel: null, role: null, trigger: null, ...over,
});

test("tooltipFocusPlan: a text label becomes a Tab stop opened by focus", () => {
    const p = w.tooltipFocusPlan(info());
    assert.equal(p.tabindex, "0");
    assert.equal(p.trigger, "hover focus");
    assert.equal(p.ariaLabel, null);
    assert.equal(p.role, null);
});

test("tooltipFocusPlan: an icon is named by its definition", () => {
    const p = w.tooltipFocusPlan(info({ hasText: false }));
    assert.equal(p.ariaLabel, "Definition");
    assert.equal(p.role, "img");
    // An existing name and role are kept.
    const named = w.tooltipFocusPlan(info({ hasText: false, ariaLabel: "About X", role: "button" }));
    assert.equal(named.ariaLabel, null);
    assert.equal(named.role, null);
});

test("tooltipFocusPlan: triggers keep click, gain focus, and native controls get no tabindex", () => {
    assert.equal(w.tooltipFocusPlan(info({ trigger: "hover focus click" })).trigger, "hover focus click");
    assert.equal(w.tooltipFocusPlan(info({ trigger: "hover" })).trigger, "hover focus");
    assert.equal(w.tooltipFocusPlan(info({ trigger: "click" })).trigger, "click");
    assert.equal(w.tooltipFocusPlan(info({ focusable: true })).tabindex, null);
});

test("tooltipFocusPlan: decorative or nested triggers add no Tab stop", () => {
    for (const k of ["ariaHidden", "inInteractive", "nestedTrigger", "duplicate"]) {
        assert.equal(w.tooltipFocusPlan(info({ [k]: true })), null, k);
    }
    assert.equal(w.tooltipFocusPlan(info({ title: "  " })), null);
    assert.equal(w.tooltipFocusPlan(null), null);
});

// A minimal element: attributes, matches() for [tabindex], a parent.
function fakeEl({ attrs = {}, text = "", parent = null, order = 0 } = {}) {
    const a = { "data-bs-toggle": "tooltip", ...attrs };
    const el = {
        order, textContent: text, parentElement: parent,
        getAttribute: (k) => (k in a ? a[k] : null),
        setAttribute: (k, v) => { a[k] = String(v); },
        matches: (sel) => sel.includes("[tabindex]") && "tabindex" in a,
        compareDocumentPosition: (other) => (other.order > order ? 4 : 2),
        attrs: a,
    };
    return el;
}
function fakeParent({ inside = false } = {}) {
    const kids = [];
    return {
        kids,
        closest: (sel) => (inside && sel.includes("button") ? {} : null),
        querySelectorAll: () => kids,
    };
}

test("prepareTooltipTrigger: sets tabindex, trigger and the icon's name", () => {
    const parent = fakeParent();
    const icon = fakeEl({ attrs: { title: "What this means" }, parent });
    parent.kids.push(icon);
    const plan = w.prepareTooltipTrigger(icon);
    assert.ok(plan);
    assert.equal(icon.attrs.tabindex, "0");
    assert.equal(icon.attrs["data-bs-trigger"], "hover focus");
    assert.equal(icon.attrs["aria-label"], "What this means");
    assert.equal(icon.attrs.role, "img");
    // A later run after the title changed refreshes the name it wrote.
    icon.attrs.title = "New meaning";
    w.prepareTooltipTrigger(icon);
    assert.equal(icon.attrs["aria-label"], "New meaning");
});

test("prepareTooltipTrigger: inside a button, or a repeat of the definition before it, stays out of Tab order", () => {
    const inBtn = fakeEl({ attrs: { title: "Tab help" }, parent: fakeParent({ inside: true }) });
    assert.equal(w.prepareTooltipTrigger(inBtn), null);
    assert.ok(!("tabindex" in inBtn.attrs));
    const parent = fakeParent();
    const label = fakeEl({ attrs: { title: "Same" }, text: "Label", parent, order: 1 });
    const icon = fakeEl({ attrs: { title: "Same" }, parent, order: 2 });
    parent.kids.push(label, icon);
    assert.ok(w.prepareTooltipTrigger(label));
    assert.equal(w.prepareTooltipTrigger(icon), null);
    assert.ok(!("tabindex" in icon.attrs));
});

test("prepareTooltipTrigger: Bootstrap's moved title still counts", () => {
    const el = fakeEl({ attrs: { "data-bs-original-title": "Moved" }, text: "Label", parent: fakeParent() });
    assert.ok(w.prepareTooltipTrigger(el));
    assert.equal(el.attrs.tabindex, "0");
});

test("styles.css: the round 6 performance block sits at the end with the icon hit area", () => {
    const css = readFileSync(join(WEB, "css/styles.css"), "utf8");
    const at = css.lastIndexOf("Section: UX round 6, performance");
    assert.ok(at > 0);
    assert.ok(css.indexOf('.bi[data-bs-toggle="tooltip"][tabindex]::after', at) > 0);
    assert.ok(css.indexOf("width: 24px; height: 24px", at) > 0);
});
