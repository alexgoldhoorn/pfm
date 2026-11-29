// UX round 4 (phone + identity + chips): pure helpers and the markup they feed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();

test("sentenceCase: codes and shouted words, names keep their case", () => {
    assert.equal(win.sentenceCase("transfer_in"), "Transfer in");
    assert.equal(win.sentenceCase("BUY"), "Buy");
    assert.equal(win.sentenceCase("interest"), "Interest");
    assert.equal(win.sentenceCase("iShares Core"), "IShares Core");
    assert.equal(win.sentenceCase(""), "");
    assert.equal(win.sentenceCase(null), "");
});

test("pfmTagClass / pfmTag: chip tones, neutral by default, escaped text", () => {
    assert.equal(win.pfmTagClass(""), "badge pfm-chip pfm-tag");
    assert.equal(win.pfmTagClass("good"), "badge pfm-chip pfm-tag pfm-chip-good");
    assert.equal(win.pfmTagClass("danger"), "badge pfm-chip pfm-tag pfm-chip-bad");
    assert.equal(win.pfmTagClass("warning"), "badge pfm-chip pfm-tag pfm-chip-warn");
    assert.equal(win.pfmTagClass("primary"), "badge pfm-chip pfm-tag");
    const t = win.pfmTag("<b>x</b>", "warn", ' title="t"', "bi-bank");
    assert.match(t, /^<span class="badge pfm-chip pfm-tag pfm-chip-warn" title="t"><i class="bi bi-bank/);
    assert.match(t, /&lt;b&gt;x&lt;\/b&gt;/);
    assert.doesNotMatch(t, /bg-/);
});

test("txTypeLabel / txTypeTag: sentence case, neutral tag, never the enum", () => {
    assert.equal(win.txTypeLabel("buy"), "Buy");
    assert.equal(win.txTypeLabel("INTEREST"), "Interest");
    assert.equal(win.txTypeLabel("transfer_out"), "Transfer out");
    assert.equal(win.txTypeLabel("odd_thing"), "Odd thing");
    assert.equal(win.txTypeTag(""), "");
    const tag = win.txTypeTag("sell");
    assert.match(tag, />Sell</);
    assert.doesNotMatch(tag, /SELL|bg-|pfm-chip-(good|bad)/);
});

test("assetIdentityHtml: name first, identifier muted, escaped, falls back", () => {
    const h = win.assetIdentityHtml("Example Corp", "US0000000001");
    assert.ok(h.indexOf("Example Corp") < h.indexOf("US0000000001"));
    assert.match(h, /<span class="pfm-asset-name">Example Corp<\/span><span class="pfm-asset-id">US0000000001<\/span>/);
    // no name: the identifier is the primary text, shown once
    const bare = win.assetIdentityHtml("", "EXA");
    assert.match(bare, /pfm-asset-name">EXA</);
    assert.doesNotMatch(bare, /pfm-asset-id/);
    // name equal to the symbol is not repeated
    assert.doesNotMatch(win.assetIdentityHtml("exa", "EXA"), /pfm-asset-id/);
    assert.match(win.assetIdentityHtml(null, null), />—</);
    assert.match(win.assetIdentityHtml("A", "B", { stack: true, trunc: true }), /class="pfm-asset pfm-asset-stack pfm-asset-trunc"/);
    const evil = win.assetIdentityHtml('<img src=x>', '"><b>');
    assert.doesNotMatch(evil, /<img|<b>/);
    assert.match(evil, /title="&lt;img src=x&gt; · &quot;&gt;&lt;b&gt;"/);
});

test("spendingActiveFilterCount counts every narrowing filter", () => {
    assert.equal(win.spendingActiveFilterCount({}), 0);
    assert.equal(win.spendingActiveFilterCount(null), 0);
    assert.equal(win.spendingActiveFilterCount({
        q: "", account: "", from: "", to: "", minAbs: "", sign: null,
        transfer: "", oneOff: "", categories: null,
    }), 0);
    assert.equal(win.spendingActiveFilterCount({
        q: "shop", account: "3", from: "2026-01-01", to: "2026-02-01", minAbs: "10",
        sign: "negative", transfer: "unlinked", oneOff: "true", categories: new Set(["Groceries"]),
    }), 9);
    // "Select none" is still a filter
    assert.equal(win.spendingActiveFilterCount({ categories: new Set() }), 1);
    assert.equal(win.spendingActiveFilterCount({ q: "   " }), 0);
});

test("spendingFilterToggleLabel", () => {
    assert.equal(win.spendingFilterToggleLabel(0), "Filters");
    assert.equal(win.spendingFilterToggleLabel(2), "Filters (2 active)");
});

test("balance sheet rows are phone card rows: group headers and totals full width", () => {
    const sheet = {
        groups: [{ key: "cash", label: "Cash", total_eur: 1000, lines: [{
            id: "l1", label: "Example Account", amount_eur: 1000, source: "manual",
            as_of: "2026-10-01", stale: false, edit: { kind: "manual", id: 7 }, in_total: true,
        }] }],
    };
    const rows = win.renderBalanceSheetRows(sheet);
    assert.match(rows, /<tr class="table-light pfm-m-sum"><th class="ps-3 pfm-m-c1" colspan="3">Cash<\/th><th class="text-end pfm-m-c2/);
    assert.match(rows, /<td class="ps-3 pfm-m-c1">Example Account/);
    assert.match(rows, /class="text-end text-nowrap pfm-m-c2"/);
    assert.match(rows, /class="pe-3 text-end pfm-m-c3"/);
    // source is a neutral tag, not a grey badge
    assert.match(rows, /badge pfm-chip pfm-tag">Manual</);
    assert.doesNotMatch(rows, /bg-secondary/);
    const foot = win.renderBalanceSheetTotals({ assets_eur: 1, liabilities_eur: 0, net_worth_eur: 1, financial_assets_eur: 1, stale_lines: 2 });
    // the stale count moved out of the footer to the note under the KPI row (UX round 6)
    assert.equal((foot.match(/class="pfm-m-sum/g) || []).length, 4);
    assert.doesNotMatch(foot, /stale/);
});

test("retirement, loans, month close and next euro use tags, not saturated badges", () => {
    assert.match(win.loanStatusBadge("ok"), /pfm-chip-good[^>]*>OK/);
    assert.match(win.loanStatusBadge("pending"), /class="badge pfm-chip pfm-tag">Pending/);
    assert.doesNotMatch(win.loanStatusBadge("missing"), /text-bg-/);
    const gauge = win.bufferGaugeHtml({ status: "rebuild", min_months: 3, target_months: 6, max_months: 12, months: 2 });
    assert.match(gauge, /pfm-chip-bad[^>]*>Rebuild/);
    assert.doesNotMatch(gauge, /text-bg-|bg-danger/);
});
