// UX round 5: phone card tables, Net Worth Manage, "What changed" windows,
// scrolling tab strips. Example data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();

test("tabStripScrollTarget: null when the tab is already in view or nothing scrolls", () => {
    const base = { scrollLeft: 0, clientWidth: 300, scrollWidth: 1200, tabWidth: 80 };
    assert.equal(win.tabStripScrollTarget({ ...base, tabLeft: 40 }), null);
    assert.equal(win.tabStripScrollTarget({ ...base, scrollWidth: 300, tabLeft: 250 }), null);
});

test("tabStripScrollTarget: scrolls right past the fade, clamped to the end", () => {
    const base = { scrollLeft: 0, clientWidth: 300, scrollWidth: 1200, tabWidth: 80 };
    // tab at 600..680, 36px spare: right edge 716 - 300
    assert.equal(win.tabStripScrollTarget({ ...base, tabLeft: 600 }), 416);
    // the last tab cannot scroll past the end
    assert.equal(win.tabStripScrollTarget({ ...base, tabLeft: 1120 }), 900);
});

test("tabStripScrollTarget: scrolls left to a tab before the view, never below 0", () => {
    const base = { scrollLeft: 500, clientWidth: 300, scrollWidth: 1200, tabWidth: 80 };
    assert.equal(win.tabStripScrollTarget({ ...base, tabLeft: 200 }), 164);
    assert.equal(win.tabStripScrollTarget({ ...base, tabLeft: 10 }), 0);
});

test("tabStripFade names the edges that hide tabs", () => {
    assert.equal(win.tabStripFade(0, 300, 300), "");
    assert.equal(win.tabStripFade(0, 300, 900), "end");
    assert.equal(win.tabStripFade(600, 300, 900), "start");
    assert.equal(win.tabStripFade(200, 300, 900), "both");
});

test("nwChangeLaterNote names the windows the history does not cover", () => {
    assert.equal(win.nwChangeLaterNote([{ label: "Last month", available: true }]), "");
    assert.equal(win.nwChangeLaterNote([]), "");
    assert.equal(win.nwChangeLaterNote([
        { label: "Last month", available: true },
        { label: "Last 3 months", available: false },
    ]), "Last 3 months appears once the history covers it.");
    assert.equal(win.nwChangeLaterNote([
        { label: "Last month", available: false },
        { label: "Last 3 months", available: false },
        { label: "Since the first snapshot (12 days)", available: true },
    ]), "Last month and last 3 months appear once the history covers them.");
});

test("rtPlanSummary: one line, no amounts, says what is missing", () => {
    assert.equal(win.rtPlanSummary({}), "Birth date not entered.");
    const s = win.rtPlanSummary({
        birth_date: "1980-01-01", retirement_age: 65, horizon_age: 95,
        real_return_pct: 3, pessimistic_real_return_pct: 1, excluded_categories: ["Travel", "Gifts"],
    });
    assert.match(s, /^Retire at 65 · plan until 95 · 3% real return \(1% pessimistic\) · 2 spending categories left out\.$/);
    assert.doesNotMatch(s, /Birth date/);
});

test("rtExcludedCategoriesHtml: a labelled checkbox list, not a multi-select", () => {
    const html = win.rtExcludedCategoriesHtml(["Gifts", "<Travel>"], new Set(["Gifts"]));
    assert.doesNotMatch(html, /<select/);
    assert.match(html, /<fieldset id="nwPlan_excluded_categories">/);
    assert.match(html, /<legend[^>]*>Spending categories left out of the target<\/legend>/);
    assert.equal((html.match(/type="checkbox"/g) || []).length, 2);
    assert.match(html, /value="Gifts" checked/);
    assert.match(html, /for="nwPlanExcl1">&lt;Travel&gt;/);
    assert.match(win.rtExcludedCategoriesHtml([], []), /No spending categories yet/);
});

test("nwItemRowHtml: a debt keeps the body colour with a minus; card cells placed", () => {
    const debt = win.nwItemRowHtml({ id: 4, name: "Example loan", category: "mortgage", is_liability: true,
        amount: 1000, currency: "EUR", amount_eur: 1000 });
    assert.doesNotMatch(debt, /text-danger/);
    assert.match(debt, /pfm-m-c2 pfm-m-r1">−/);
    assert.match(debt, /id="nwAmtCell4"/);
    assert.match(debt, /<button type="button" class="nw-amt-display[^"]*"[^>]*onclick="window.editManualAssetAmount\(4\)"/);
    assert.match(debt, /pfm-m-c3 pfm-m-span2/);
    const asset = win.nwItemRowHtml({ id: 5, name: "<b>x</b>", category: "cash", is_liability: false,
        amount: 10, currency: "EUR", amount_eur: 10 });
    assert.doesNotMatch(asset, /<b>x/);
    assert.doesNotMatch(asset, /pfm-m-r1">−/);
});

test("cfItemRowHtml: income and expenses in body colour, the sign gives the direction", () => {
    const exp = win.cfItemRowHtml({ id: 1, label: "Example mortgage", category: "mortgage", amount: 700, currency: "EUR", amount_eur: 700 });
    const inc = win.cfItemRowHtml({ id: 2, label: "Example salary", category: "salary", amount: 2000, currency: "EUR", amount_eur: 2000 });
    for (const html of [exp, inc]) {
        assert.doesNotMatch(html, /text-danger|text-success|pfm-chip-good/);
        assert.match(html, /pfm-m-c2 pfm-m-r1/);
    }
    assert.match(exp, /pfm-m-r1">−/);
    assert.match(inc, /pfm-m-r1">\+/);
});

test("loan tables: every column has a place in the phone card", () => {
    const row = win.loanReconRowHtml({ month: "2026-05", scheduled_eur: 700, actual_eur: 750, difference_eur: 50, status: "differs" }, "Scheduled");
    assert.match(row, /data-m-label="Scheduled"/);
    assert.match(row, /data-m-label="Bank"/);
    assert.match(row, /data-m-label="Difference"/);
    assert.equal((row.match(/<td class="[^"]*pfm-m-c[12]/g) || []).length, 5);
    const recon = win.loanReconHtml({ category: "Mortgage", data_through: null, before_anchor: [],
        rows: [{ month: "2026-05", scheduled_eur: 700, actual_eur: 750, difference_eur: 50, status: "differs" }] });
    assert.match(recon, /pfm-cardtable/);
    const periods = win.loanPeriodsHtml([{ id: 7, from_date: "2020-01-01", annual_rate_pct: 2.4, balance_eur: null, note: "fixed" }]);
    assert.match(periods, /pfm-m-c3 pfm-m-span2"><button[^>]*aria-label="Edit rate from [^"]+"/);
    assert.match(periods, /aria-label="Delete rate from [^"]+"/);
    const monthly = win.loanMonthlyHtml([{ date: "2026-05-01", payment: 700, principal: 400, interest: 300, balance: 90000, paid: true }], "2026");
    assert.match(monthly, /pfm-cardtable/);
    assert.match(monthly, /data-m-label="Balance after"/);
});
