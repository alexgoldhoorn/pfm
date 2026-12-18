// Pure helpers behind "counting funds", the money-weighted column, the
// drawdown note and the gain split.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();

const capRow = extra => ({ id: 1, scope: "symbol", key: "AAA", max_pct: 5, current_pct: 4.9, headroom_pct: 0.1, headroom_eur: 100, status: "near", implicit: false, ...extra });

test("capRowHtml: a stock also held in funds shows its weight counting funds", () => {
    const html = win.capRowHtml(capRow({ lookthrough_pct: 6.06, via_funds_pct: 1.13, buy_blocked: false }));
    assert.match(html, /data-testid="capLookthrough"[^>]*>6\.1% counting funds/);
    assert.ok(!html.includes("No new buys"));
});

test("capRowHtml: no fund part, a sector row or an older server adds no line", () => {
    assert.ok(!win.capRowHtml(capRow({ lookthrough_pct: 4.9, via_funds_pct: 0 })).includes("counting funds"));
    assert.ok(!win.capRowHtml(capRow({ scope: "sector", lookthrough_pct: 9, via_funds_pct: 3 })).includes("counting funds"));
    assert.ok(!win.capRowHtml(capRow({})).includes("counting funds"));
});

test("capRowHtml: a stock at the limit counting funds is tagged", () => {
    const html = win.capRowHtml(capRow({ lookthrough_pct: 7.4, via_funds_pct: 2.5, buy_blocked: true }));
    assert.match(html, /pfm-chip-warn[^>]*>No new buys/);
});

test("capsLookthroughNoteHtml: states the limit and how many stocks are at it", () => {
    assert.equal(win.capsLookthroughNoteHtml({ caps: [] }), "");
    assert.match(win.capsLookthroughNoteHtml({ lookthrough_max_pct: 7, buy_blocked: 0 }), /at 7\.0% counting funds\. No stock is at that limit now\./);
    assert.match(win.capsLookthroughNoteHtml({ lookthrough_max_pct: 7, buy_blocked: 1 }), /1 stock is at that limit now\./);
    assert.match(win.capsLookthroughNoteHtml({ lookthrough_max_pct: 7, buy_blocked: 2 }), /2 stocks are at that limit now\./);
});

test("issuerExposureHtml: direct, in funds and total per company", () => {
    const html = win.issuerExposureHtml({
        total_value_eur: 1000,
        issuers: [
            { isin: "US0000000001", name: "Example <Corp>", direct_eur: 50, via_funds_eur: 12, direct_pct: 5, total_pct: 6.2, sources: [{ symbol: "F1" }, { symbol: "F2" }] },
            { isin: "US0000000002", name: "Other Corp", direct_eur: 0, via_funds_eur: 20, direct_pct: 0, total_pct: 2, sources: [{ symbol: "F1" }] },
        ],
        funds: [{ symbol: "F1", stale: true }, { symbol: "F2", stale: false }],
        funds_without: [{ symbol: "F3", name: "Small <Fund>" }],
    });
    assert.ok(!html.includes("<Corp>") && html.includes("Example &lt;Corp&gt;"));
    assert.match(html, /in 2 funds/);
    assert.match(html, /in 1 fund</);
    // Example Corp: 5.0% direct, 12 of 1000 = 1.2% in funds, 6.2% total.
    assert.match(html, />5\.0%<\/td>\s*<td[^>]*>1\.2%<\/td>\s*<td[^>]*>6\.2%</);
    // Other Corp is held only inside funds.
    assert.match(html, />—<\/td>\s*<td[^>]*>2\.0%<\/td>\s*<td[^>]*>2\.0%</);
    assert.match(html, /Not looked through: Small &lt;Fund&gt;\./);
    assert.match(html, /1 fund list is over 45 days old\./);
});

test("issuerExposureHtml: nothing to show gives an empty string", () => {
    assert.equal(win.issuerExposureHtml(null), "");
    assert.equal(win.issuerExposureHtml({ total_value_eur: 1000, issuers: [] }), "");
});

const winRow = extra => ({ key: "ytd", twr_pct: 12.37, twr_annualised_pct: null, benchmark_return_pct: 10, benchmark_annualised_pct: null, difference_pts: 2.37, difference_basis: "cumulative", ...extra });

test("performanceWindowRowHtml: the money-weighted cell appears only when asked", () => {
    const without = win.performanceWindowRowHtml(winRow({ mwr_pct: 8.17 }), "all");
    assert.ok(!without.includes("perfMwr"));
    const withCell = win.performanceWindowRowHtml(winRow({ mwr_pct: 8.17 }), "all", true);
    assert.match(withCell, /data-testid="perfMwr">\+?8\.17%/);
});

test("performanceWindowRowHtml: a window over a year shows the yearly money-weighted figure", () => {
    const row = winRow({ key: "3y", twr_annualised_pct: 9.1, benchmark_annualised_pct: 8, difference_pts: 1.1, difference_basis: "annualised", mwr_pct: 30, mwr_annualised_pct: 10.81 });
    const html = win.performanceWindowRowHtml(row, "all", true);
    assert.match(html, /data-testid="perfMwr">\+?10\.8%<span class="text-muted"> a year/);
});

test("performanceWindowRowHtml: an unsolved figure is a dash, an uncovered window spans the extra column", () => {
    assert.match(win.performanceWindowRowHtml(winRow({ mwr_pct: null }), "all", true), /data-testid="perfMwr">—</);
    assert.match(win.performanceWindowRowHtml({ key: "3y", twr_pct: null, reason: "younger" }, "all", true), /colspan="4"/);
    assert.match(win.performanceWindowRowHtml({ key: "3y", twr_pct: null, reason: "younger" }, "all"), /colspan="3"/);
});

test("drawdownNoteText: worst fall, its dates and where it stands", () => {
    const open = win.drawdownNoteText({ max_drawdown_pct: -9.74, peak_date: "2024-10-07", trough_date: "2024-11-24", recovered_date: null, current_drawdown_pct: -6.33 });
    assert.match(open, /^Worst fall 9\.7%, from .*2024.* to .*2024.*; not yet recovered: now 6\.3% below the high\.$/);
    const closed = win.drawdownNoteText({ max_drawdown_pct: -4, peak_date: "2024-01-02", trough_date: "2024-02-02", recovered_date: "2024-03-02", current_drawdown_pct: 0 });
    assert.match(closed, /back at a new high on /);
    assert.equal(win.drawdownNoteText({ max_drawdown_pct: 0 }), "No fall from a high in this window.");
    assert.equal(win.drawdownNoteText({ max_drawdown_pct: null }), "");
});

test("gainSplitHtml: total, prices, exchange rates and costs with their signs", () => {
    const html = win.gainSplitHtml({ pnl_eur: 1200, pnl_price_eur: 1000, pnl_fx_eur: 250, pnl_costs_eur: -50 });
    assert.match(html, /data-testid="gainSplit"/);
    assert.match(html, /From exchange rates<\/div><div class="font-tabular fw-semibold text-success">\+/);
    assert.match(html, /Buying costs<\/div><div class="font-tabular fw-semibold text-danger">/);
    assert.ok(html.includes("−€50"));
});

test("gainSplitHtml: an answer without the split shows nothing", () => {
    assert.equal(win.gainSplitHtml(null), "");
    assert.equal(win.gainSplitHtml({ total_pnl: 5 }), "");
});
