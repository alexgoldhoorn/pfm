// Numbers that must agree across pages, labels that must not show raw codes,
// and the Wealth Simulator's automatic first fill. Invented data only.
// Run: make test-js
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const w = loadAppIntoContext();
const plain = (v) => JSON.parse(JSON.stringify(v));

// ── Action Items: one counting basis everywhere ─────────────────────────────

const grp = (id, severity, n) => ({
    id, kind: "group", severity, count: n, status: "open",
    children: Array.from({ length: n }, (_, i) => ({ id: `${id}:${i}`, severity })),
});
const one = (id, severity, status = "open") => ({ id, severity, status });

const entries = [
    one("a", "high"), one("b", "high"),
    grp("group:price_targets", "medium", 25), grp("group:budget_pace", "medium", 5), one("c", "medium"),
    grp("group:fund_exposure", "low", 4), one("d", "low"),
];

test("actionItemCount: a group counts as its items, a plain entry as one", () => {
    assert.equal(w.actionItemCount(entries), 2 + 25 + 5 + 1 + 4 + 1);
    assert.equal(w.actionItemCount([]), 0);
    assert.equal(w.actionItemCount(null), 0);
    // A group without `count` falls back to its children.
    assert.equal(w.actionItemCount([{ kind: "group", children: [{}, {}] }]), 2);
});

test("severity sections add up to the header and to the Dashboard chip", () => {
    const header = w.actionItemsSummaryText(entries);
    const sections = w.groupActionItemsBySeverity(entries).map(g => w.actionItemCount(g.items));
    const total = sections.reduce((a, b) => a + b, 0);
    assert.equal(header, `${total} open`);
    assert.deepEqual(plain(sections), [2, 31, 5]);
    assert.equal(w.actionItemsChipText(w.actionItemCount(entries)), `${total} open action items`);
    assert.equal(w.actionItemsChipText(1), "1 open action item");
});

test("actionItemSeverityCounts: items per entry severity", () => {
    assert.deepEqual(plain(w.actionItemSeverityCounts(entries)), { high: 2, medium: 31, low: 5 });
    assert.deepEqual(plain(w.actionItemSeverityCounts([])), {});
});

// ── Net worth: every total names its basis ──────────────────────────────────

test("nwBasisLabel: live versus stored snapshot", () => {
    assert.match(w.nwBasisLabel("live", "2026-11-29"), /^Live, /);
    assert.match(w.nwBasisLabel("snapshot", "2026-11-28"), /^Stored snapshot of /);
    assert.equal(w.nwBasisLabel("live", null), "Live");
    assert.equal(w.nwBasisLabel("snapshot", ""), "Stored snapshot");
});

test("dashNwHeadline: live balance-sheet total first, snapshot as the fallback", () => {
    const snap = { snapshot_date: "2026-11-28", net_worth_eur: 1000 };
    const live = w.dashNwHeadline({ as_of: "2026-11-29", totals: { net_worth_eur: 1010 } }, snap);
    assert.equal(live.value, 1010);
    assert.equal(live.live, true);
    assert.match(live.label, /^Live/);
    for (const sheet of [null, {}, { totals: {} }, { totals: { net_worth_eur: null } }]) {
        const h = w.dashNwHeadline(sheet, snap);
        assert.equal(h.value, 1000);
        assert.equal(h.live, false);
        assert.match(h.label, /^Stored snapshot/);
    }
});

// ── Performance card ────────────────────────────────────────────────────────

test("performanceNeedsExplaining: opposite signs or a gap over 5 points", () => {
    const d = (irr, twr) => ({ money_weighted_irr_pct: irr, annualised_twr_pct: twr });
    assert.equal(w.performanceNeedsExplaining(d(4, -1)), true);
    assert.equal(w.performanceNeedsExplaining(d(12, 6.5)), true);
    assert.equal(w.performanceNeedsExplaining(d(6, 4)), false);
    assert.equal(w.performanceNeedsExplaining(d(6, 1)), false);
    assert.equal(w.performanceNeedsExplaining(d(null, 4)), false);
    assert.equal(w.performanceNeedsExplaining(null), false);
});

test("performanceCardHtml: one closed disclosure, even when the methods disagree; headings are h2", () => {
    // help_text.js is not loaded in this context; the card only reads keys.
    if (!w.METRIC_HELP) w.METRIC_HELP = {};
    const base = { total_return_pct: 5, total_gain_eur: 10, income_eur: 1, invested_eur: 100, current_value_eur: 110 };
    const split = w.performanceCardHtml({ ...base, money_weighted_irr_pct: 3, annualised_twr_pct: -2 }, "all", "SPY");
    assert.match(split, /<details class="mt-3 small" data-testid="perfMore">/);
    assert.ok(!/<details[^>]* open/.test(split));
    assert.equal((split.match(/<details/g) || []).length, 1);
    const close = w.performanceCardHtml({ ...base, money_weighted_irr_pct: 3, annualised_twr_pct: 2 }, "all", "SPY");
    assert.ok(!/<details[^>]* open/.test(close));
    assert.ok(!/<h[3-6]/.test(close));
    assert.match(close, /<h2 [^>]*id="perfMoneyHead"/);
});

test("performanceFundedLine: only for All and when funded well after inception", () => {
    if (!w.METRIC_HELP) w.METRIC_HELP = {};
    const d = {
        inception_date: "2025-01-02", funded_since: "2025-06-10",
        funded_twr_pct: 20.5, funded_twr_annualised_pct: 13.2, funded_benchmark_return_pct: 18,
    };
    const line = w.performanceFundedLine(d, "all");
    assert.match(line, /when most of the money arrived/);
    assert.match(line, /\+20\.50%/);
    assert.match(line, /\+13\.2% a year/);
    assert.match(line, /benchmark <span class="fw-semibold">\+18\.00%/);
    assert.equal(w.performanceFundedLine(d, "ytd"), "");
    assert.equal(w.performanceFundedLine({ ...d, funded_since: "2025-02-01" }, "all"), "");
    assert.equal(w.performanceFundedLine({ ...d, funded_twr_pct: null }, "all"), "");
    const base = { total_return_pct: 5, total_gain_eur: 10, income_eur: 1, invested_eur: 100, current_value_eur: 110 };
    assert.match(w.performanceCardHtml({ ...base, ...d }, "all", "SPY"), /perfFundedLine/);
});

// ── Raw codes ───────────────────────────────────────────────────────────────

test("spCategoryLabel: the catch-all reads as a word, other names unchanged", () => {
    assert.equal(w.spCategoryLabel("uncategorized"), "Uncategorized");
    assert.equal(w.spCategoryLabel("Groceries"), "Groceries");
    assert.equal(w.spCategoryLabel(null), "");
    assert.equal(w._bgLabel("Spend > uncategorized"), "Uncategorized");
    assert.equal(w._bgLabel("uncategorized"), "Uncategorized");
    assert.equal(w._bgLabel("Spend > Groceries"), "Groceries");
});

test("spCategoryCellInnerHtml shows the word but filters keep the stored name", () => {
    const html = w.spCategoryCellInnerHtml({ category: "uncategorized" });
    assert.match(html, />Uncategorized</);
});

// ── Wealth Simulator: fill empty fields on page open ────────────────────────

const prefill = {
    params: { cash_amount: 12000, mortgage_principal: 150000, mortgage_rate_pct: 2.5, mortgage_payment_monthly: 700, stocks_amount: 5000 },
    sources: { cash_amount: "bank accounts", mortgage_principal: "1 loan" },
    notes: [],
};

test("forecastAutoFill: fills empty cash and mortgage (with rate and payment)", () => {
    const f = plain(w.forecastAutoFill({ fcCashAmount: "0", fcMortgagePrincipal: "", fcMonthlyPayment: "0" }, prefill));
    assert.deepEqual(f.values, {
        fcCashAmount: "12000", fcMortgagePrincipal: "150000", fcMortgageRate: "2.5", fcMonthlyPayment: "700",
    });
    assert.equal(f.lines.length, 2);
    assert.match(f.lines[0], /bank accounts/);
    // Stocks are loaded from holdings separately, never by this fill.
    assert.ok(!("fcStocksAmount" in f.values));
});

test("forecastAutoFill: never replaces a typed figure", () => {
    const f = plain(w.forecastAutoFill({ fcCashAmount: "500", fcMortgagePrincipal: "90000", fcMonthlyPayment: "400" }, prefill));
    assert.deepEqual(f.values, {});
    assert.deepEqual(f.lines, []);
    // A typed payment survives even when the balance is filled.
    const g = plain(w.forecastAutoFill({ fcCashAmount: "0", fcMortgagePrincipal: "0", fcMonthlyPayment: "650" }, prefill));
    assert.equal(g.values.fcMonthlyPayment, undefined);
    assert.equal(g.values.fcMortgagePrincipal, "150000");
});

test("forecastAutoFill: no loan or no data leaves the fields alone", () => {
    const empty = { fcCashAmount: "0", fcMortgagePrincipal: "0", fcMonthlyPayment: "0" };
    const noLoan = plain(w.forecastAutoFill(empty, { params: { cash_amount: 0, mortgage_principal: 0, mortgage_rate_pct: 3 } }));
    assert.deepEqual(noLoan.values, {});
    assert.deepEqual(plain(w.forecastAutoFill(empty, null)).values, {});
    assert.deepEqual(plain(w.forecastAutoFill(empty, { params: { cash_amount: null } })).values, {});
});
