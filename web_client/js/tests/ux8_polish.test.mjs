// UX round 8, polish: the true minus on percentages and points, one month
// format, one wording per HTTP status, failure states off the Dashboard,
// neutral tier tags, goal verdicts, loan delete confirmation, the Help note
// kept out of the chat bubble. Example data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();
const JS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(JS_DIR, f), "utf8");

// ── Signed numbers and percentages ───────────────────────────────────────
test("Fmt.pct / Fmt.signed: true minus, optional plus, dash for missing", () => {
    assert.equal(win.Fmt.pct(-4.5), "−4.5%");
    assert.equal(win.Fmt.pct(4.5, 1, { plus: true }), "+4.5%");
    assert.equal(win.Fmt.pct(-0.01, 1), "0.0%");
    assert.equal(win.Fmt.pct(null), "—");
    assert.equal(win.Fmt.pct(-7.79, 2, { plus: true, suffix: " pts" }), "−7.79 pts");
    assert.equal(win.Fmt.pct(10, 2, { min: 0 }), "10%");
    assert.equal(win.Fmt.signed(-0.76, 2), "−0.76");
    assert.doesNotMatch(win.Fmt.signed(-1234.5, 2), /-/);
});

test("shared percent helpers carry the true minus", () => {
    assert.equal(win.fmtSignedPct(-3.4, 1), "−3.4%");
    assert.equal(win.fmtSignedPct(-1.25, 1, " pts"), "−1.3 pts");
    assert.equal(win.fmtSignedPct(2, 1), "+2.0%");
    assert.equal(win.budgetVariancePctText(-4, 1000), "−4.0%");
});

test("no hand-built hyphen signs in percent builders outside the Dashboard", () => {
    // (loadDashboardReturn belongs to the Dashboard round and is left out.)
    const src = read("pfm_features.js") + read("pfm_analytics.js").replace(/async function loadDashboardReturn[\s\S]*?\n}\n/, "");
    assert.doesNotMatch(src, /\? '\+' : ''\) \+ [a-zA-Z.]+\.toFixed\(\d\) \+ '%'/);
    assert.doesNotMatch(src, /toFixed\(2\)\} pts/);
});

// ── Months and dates ─────────────────────────────────────────────────────
test("Fmt.month: 'Oct 2026', short 'Oct ’26', long 'October 2026'", () => {
    assert.equal(win.Fmt.month("2026-10"), "Oct 2026");
    assert.equal(win.Fmt.month("2026-10-28"), "Oct 2026");
    assert.equal(win.Fmt.month("2026-10", { short: true }), "Oct ’26");
    assert.equal(win.Fmt.month("2026-10", { long: true }), "October 2026");
    assert.equal(win.Fmt.month(new Date(2026, 0, 5), { short: true }), "Jan ’26");
    assert.equal(win.Fmt.month("not a month"), "not a month");
    assert.equal(win.monthKeyLabel("2026-05"), "May 2026");
    assert.equal(win.monthKeyLabel("2026-05", true), "May ’26");
});

test("chart and prose dates go through Fmt.date / Fmt.month, never toLocaleDateString", () => {
    for (const f of ["pfm_analytics.js", "pfm_features.js", "pfm_pages.js"]) {
        assert.doesNotMatch(read(f), /toLocaleDateString/, f);
    }
    // .map(monthKeyLabel) would pass the index as the "short" flag.
    assert.doesNotMatch(read("pfm_features.js"), /\.map\(monthKeyLabel\)/);
});

// ── Cents ────────────────────────────────────────────────────────────────
test("What drove the return: header and rows both in whole euros", () => {
    const html = win.attributionHtml({
        totals: { gain_eur: 1234.56, return_pct: 2.5, start_value_eur: 1000, end_value_eur: 2234.56, income_eur: 12.34 },
        period: { start: "2026-01-01", end: "2026-11-29" },
        by_asset: [{ symbol: "X1", name: "Example Corp", gain_eur: -50.4, contribution_pct: -1, priced: true }],
        top_contributors: [], top_detractors: [{ symbol: "X1", name: "Example Corp", gain_eur: -50.4, contribution_pct: -1, priced: true }],
        by_type: [], by_portfolio: [],
    });
    assert.doesNotMatch(html, /€[\d,]+\.\d\d/);
    assert.match(html, /−€50</);
});

// ── Errors ───────────────────────────────────────────────────────────────
test("pfmStatusReason: one wording per status", () => {
    assert.equal(win.pfmStatusReason(500), "the server hit an internal error");
    assert.equal(win.pfmStatusReason(503), "the server is not answering right now");
    assert.equal(win.pfmStatusReason(404), "the server does not know this request (not found)");
    assert.equal(win.pfmStatusReason(200), "");
});

test("the API client keeps the status on its 'Failed to load' errors", () => {
    const core = read("pfm_core.js");
    assert.doesNotMatch(core, /if \(!(response|resp|r)\.ok\) throw new Error\(/);
});

test("pfmRetryFocusTarget: new Try again, else the heading, else a control", () => {
    const attrs = {};
    const head = { hasAttribute: (k) => k in attrs, setAttribute: (k, v) => { attrs[k] = v; } };
    const scope = (map) => ({ querySelector: (sel) => {
        for (const [k, v] of Object.entries(map)) if (sel.includes(k)) return v;
        return null;
    }, hasAttribute: () => true });
    const again = { id: "again" };
    assert.equal(win.pfmRetryFocusTarget(scope({ "[data-pfm-retry]": again, ".card-header": head })), again);
    assert.equal(win.pfmRetryFocusTarget(scope({ ".card-header": head })), head);
    assert.equal(attrs.tabindex, "-1");
    assert.equal(win.pfmRetryFocusTarget(null), null);
});

// ── Failure states ───────────────────────────────────────────────────────
test("Net Worth: a failed balance sheet keeps the four tiles with dashes and one card error", () => {
    const html = win.nwKpiErrorHtml(new Error("Internal Server Error"), null);
    assert.equal((html.match(/class="card kpi-card/g) || []).length, 4);
    assert.match(html, /Couldn't load the net worth figures: the server hit an internal error\./);
    assert.doesNotMatch(html, /data-tone/);
});

test("Spending: Income takes the gain tone only for a real amount", () => {
    assert.equal(win.spIncomeTone(120), "pos");
    assert.equal(win.spIncomeTone(0), "");
    assert.equal(win.spIncomeTone(null), "");
    assert.equal(win.spIncomeTone("—"), "");
    const html = readFileSync(join(JS_DIR, "..", "index.html"), "utf8");
    assert.doesNotMatch(html, /kpi-card h-100" data-tone="pos">\s*<div class="card-body py-3">\s*<div class="kpi-label mb-1" id="spIncomeLabel"/);
});

// ── Budget tiers ─────────────────────────────────────────────────────────
test("tier tags in tables are neutral text; the legend keeps its swatches", () => {
    for (const t of ["fixed", "flexible", "optional"]) {
        assert.doesNotMatch(win.tierBadgeHtml(t), /pfm-swatch|pfm-chip-(good|bad|warn)/);
    }
    assert.match(read("pfm_features.js"), /tierRows\.map\(t => `<span><span class="pfm-swatch"/);
});

// ── Goals ────────────────────────────────────────────────────────────────
test("goalsVerdictSummary: the header counts the verdict the cards show", () => {
    const goals = [{ name: "Retire at 60", status: "on_track" }, { name: "Retire at 65", status: "on_track" }];
    const s = win.goalsVerdictSummary({ total: 2, on_track: 2 }, goals, () => "at_risk");
    assert.equal(s.on_track, 0);
    assert.equal(s.at_risk, 2);
    const texts = win.goalsSummaryChips(s, null).map((c) => c.text);
    assert.ok(texts.includes("2 at risk"));
    assert.ok(!texts.some((t) => /on track/.test(t)));
    const none = win.goalsVerdictSummary({ total: 1, on_track: 1 }, [goals[0]], () => "none");
    assert.equal(none.on_track, 0);
    const plain = win.goalsVerdictSummary({ total: 1 }, [{ name: "House", status: "off_track" }], () => null);
    assert.equal(plain.off_track, 1);
});

// ── Loans ────────────────────────────────────────────────────────────────
test("loanDeleteMessage names what goes with the loan", () => {
    const m = win.loanDeleteMessage({ name: "Example mortgage" }, 3);
    assert.match(m, /Delete "Example mortgage"\?/);
    assert.match(m, /rate history \(3 rate periods\)/);
    assert.match(m, /payment schedule/);
    assert.match(win.loanDeleteMessage(null, null), /Its rate history, its payment schedule/);
    assert.doesNotMatch(win.loanDeleteMessage({ name: "L" }, 0), /rate history/);
});

// ── Chat ─────────────────────────────────────────────────────────────────
test("chatDisplayText keeps the Help page's instruction out of the bubble", () => {
    const sent = win.helpChatMessage("What is capex?");
    assert.match(sent, /get_app_help/);
    assert.equal(win.chatDisplayText(sent), "What is capex?");
    assert.equal(win.chatDisplayText("Plain question (with brackets)"), "Plain question (with brackets)");
    assert.match(read("pfm_features.js"), /escapeHtml\(chatDisplayText\(text\)\)/);
});

// ── Small copy ───────────────────────────────────────────────────────────
test("incomplete chip points to the page Refresh, not a retry that isn't there", () => {
    const html = win.incompleteChipHtml(["bank balances"], "Cash");
    assert.match(html, /Use Refresh at the top of the page/);
    assert.doesNotMatch(html, /Refresh to try again/);
});
