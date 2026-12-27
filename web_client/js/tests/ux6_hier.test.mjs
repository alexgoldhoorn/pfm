// UX round 6, hierarchy + copy: Net Worth KPI row and stale note, the Manage
// badge label, the bank-account checklist fix, the Tax tab's one KPI row,
// plurals, budget % cap and pace words, the loan time-left tile and the
// sentence-case headers. Invented data only. Run: make test-js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAppIntoContext, FEATURE_FILES, readFeatures } from "./helpers.mjs";

const w = loadAppIntoContext();
const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f) => readFileSync(join(WEB, f), "utf8");
const text = (html) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
if (!w.METRIC_HELP) w.METRIC_HELP = {};
w.METRIC_HELP.nw_financial_assets = "Financial assets: cash + fixed deposits + investments.";
w.METRIC_HELP.nw_stale = "Stale: older than its freshness limit (bank statement 45).";

test("pluralWord / pluralize: only exactly one is singular, irregular plurals", () => {
    assert.equal(w.pluralize(1, "row"), "1 row");
    assert.equal(w.pluralize(0, "row"), "0 rows");
    assert.equal(w.pluralize(3, "transaction"), "3 transactions");
    assert.equal(w.pluralize(-1, "line"), "-1 line");
    assert.equal(w.pluralWord(2, "entry", "entries"), "entries");
    assert.equal(w.pluralWord(1, "entry", "entries"), "entry");
    assert.equal(w.pluralWord("1", "holding"), "holding");
});

test("no '(s)' plurals left in the web client's text", () => {
    for (const f of ["js/pfm_core.js", "js/pfm_pages.js", "js/pfm_analytics.js", ...FEATURE_FILES.map((f) => `js/${f}`), "js/help_text.js", "index.html"]) {
        const hits = read(f).split("\n").filter((l) => /\b(row|transaction|line|holding|item|deposit|booking|account|asset|error|suggestion|movement|duplicate|loan)\(s\)/.test(l));
        assert.deepEqual(hits, [], `${f} still has a "(s)" plural`);
    }
});

const totals = {
    assets_eur: 11000, liabilities_eur: 2000, net_worth_eur: 9000,
    financial_assets_eur: 6000, liquid_eur: 1000, stale_lines: 3,
};

test("nwKpiRowHtml: four tiles, net worth leads with its live basis", () => {
    const html = w.nwKpiRowHtml(totals, "2026-10-18");
    assert.equal((html.match(/class="card kpi-card/g) || []).length, 4);
    assert.equal((html.match(/kpi-card-lead/g) || []).length, 1);
    const labels = [...html.matchAll(/class="kpi-label[^>]*>([^<]+)</g)].map((m) => m[1]);
    assert.deepEqual(labels, ["Net worth", "Assets", "Liabilities", "Financial assets"]);
    // the lead tile is first and carries the "Live, <date>" sub-line
    assert.ok(html.indexOf("kpi-card-lead") < html.indexOf(">Assets<"));
    assert.match(html, /Live, /);
    assert.match(text(html), /9,000/);
    assert.match(text(html), /11,000/);
    assert.match(text(html), /−€2,000|−2,000/);
    assert.match(text(html), /6,000/);
    // every label is a focusable tooltip saying what it includes
    assert.equal((html.match(/tabindex="0" data-bs-toggle="tooltip"/g) || []).length, 4);
    assert.match(html, /total assets minus total liabilities/);
    assert.match(html, /Cash, Fixed deposits, Investments, Property and Other assets/);
    assert.match(html, /cash \+ fixed deposits \+ investments/);
});

test("nwKpiRowHtml: no liabilities reads 0, not a minus zero", () => {
    const html = w.nwKpiRowHtml({ ...totals, liabilities_eur: 0 }, "2026-10-18");
    assert.doesNotMatch(text(html), /−€0|−0/);
});

test("nwStaleNoteHtml: one quiet line, plural-aware, links to the lines", () => {
    assert.equal(w.nwStaleNoteHtml(0), "");
    assert.equal(w.nwStaleNoteHtml(null), "");
    const three = w.nwStaleNoteHtml(3);
    assert.match(text(three), /^3 lines are older than their freshness limit/);
    assert.match(three, /class="nw-stale-jump">Show them</);
    assert.match(three, /title="Stale: older than its freshness limit/);
    const one = w.nwStaleNoteHtml(1);
    assert.match(text(one), /^1 line is older than its freshness limit/);
    assert.match(one, />Show it</);
});

test("balance sheet footer no longer repeats the stale count", () => {
    const foot = w.renderBalanceSheetTotals(totals);
    assert.doesNotMatch(foot, /stale/);
    assert.match(foot, /Net worth/);
});

test("Net Worth Overview: KPI row and stale note sit above the balance sheet", () => {
    const html = read("index.html");
    const kpis = html.indexOf('id="nwKpis"');
    const note = html.indexOf('id="nwStaleNote"');
    const sheet = html.indexOf('id="nwBalanceSheet"');
    assert.ok(kpis > 0 && kpis < note && note < sheet);
});

test("nwManageBadgeLabel: what the Manage tab's count means", () => {
    assert.equal(w.nwManageBadgeLabel(0), "");
    assert.equal(w.nwManageBadgeLabel(1), "1 setup item to look at");
    assert.equal(w.nwManageBadgeLabel(4), "4 setup items to look at");
});

test("checklist: an imported bank account with a balance counts as done", () => {
    const accounts = [{ portfolio_id: 1, name: "Example Bank", balance: 2500, balance_eur: 2500 }];
    const { checklist, missingBalanceAccounts } = w.computeNetWorthChecklist([], [], [], accounts);
    assert.equal(checklist.find((c) => c.key === "bank_accounts").done, true);
    assert.equal(missingBalanceAccounts.length, 0);
});

test("checklist: an imported account without a balance is not done, and is listed", () => {
    const accounts = [{ portfolio_id: 2, name: "Example Bank", balance: null }];
    const { checklist, missingBalanceAccounts } = w.computeNetWorthChecklist([], [], [], accounts);
    assert.equal(checklist.find((c) => c.key === "bank_accounts").done, false);
    assert.equal(missingBalanceAccounts.length, 1);
    // the hint now mentions importing, not only typing a balance
    assert.match(checklist.find((c) => c.key === "bank_accounts").hint, /Import a bank statement/);
});

test("the setup wizard passes the bank accounts too", () => {
    assert.match(read("js/pfm_analytics.js"), /computeNetWorthChecklist\(d\.items, cf\.items \|\| \[\], d\.deposits, d\.bank_accounts \|\| \[\]\)/);
});

const est = {
    realised_gain_eur: 1200, dividend_income_eur: 300, interest_income_eur: 0,
    savings_base_eur: 1500, estimated_tax_eur: 285, unrealised_gain_eur: -50,
};

test("taxYearKpiTiles: one row with the year's figures; interest only when there is some", () => {
    const tiles = w.taxYearKpiTiles(est, 2026);
    assert.equal(tiles.length, 5);
    const all = tiles.join("");
    assert.match(all, />Realised gains </);
    assert.match(all, /in 2026/);
    assert.match(all, />Dividend income </);
    assert.doesNotMatch(all, /kpi-label[^>]*>[^<]*20\d\d/);
    assert.doesNotMatch(all, /Interest income/);
    assert.match(all, /Savings base/);
    assert.match(all, /Estimated IRPF tax/);
    assert.match(all, /Unrealised gain\/loss/);
    // Gains carry their sign (DESIGN.md, the Plus Sign Rule): realised +, unrealised −.
    assert.match(all, /kpi-value">\+<span class="pfm-amt">€1,200\.00/);
    assert.match(all, /kpi-value"><span class="pfm-amt">−€50\.00/);
    assert.match(all, /gross \(before withholding at source\)/);
    assert.equal(w.taxYearKpiTiles({ ...est, interest_income_eur: 12 }, 2026).length, 6);
});

test("Tax tab: the optimizer and the report no longer repeat realised gains or income", () => {
    const src = read("js/pfm_analytics.js");
    const opt = src.slice(src.indexOf("async function loadTaxOptimizer"), src.indexOf("// Region keys as the API returns them"));
    assert.doesNotMatch(opt, /Realised gains \$\{year\}/);
    assert.doesNotMatch(opt, /Income \(div \+ interest\)/);
    assert.match(opt, /at the top of the tab/);
    const rep = src.slice(src.indexOf("async function loadAnalyticsTaxReport"), src.indexOf("function downloadTaxReportCsv"));
    assert.doesNotMatch(rep, /Realised gain \$\{year\}/);
    assert.doesNotMatch(rep, /Dividends \(gross, EUR\)/);
    assert.match(rep, /at the top of the tab/);
    const html = read("index.html");
    const pane = html.slice(html.indexOf('id="anPaneTax"'), html.indexOf("<!-- /#anPaneTax -->"));
    assert.ok(pane.indexOf('id="anTaxKpis"') < pane.indexOf('id="anTaxBody"'));
    assert.ok(pane.indexOf('id="anTaxYear"') < pane.indexOf('id="anTaxKpis"'));
});

test("budgetVariancePctText: capped, hidden for tiny plans", () => {
    assert.equal(w.budgetVariancePctText(null, 100), "");
    assert.equal(w.budgetVariancePctText(12.345, 100), "12.3%");
    assert.equal(w.budgetVariancePctText(3900, 1), "");
    assert.equal(w.budgetVariancePctText(3900, 9.99), "");
    assert.equal(w.budgetVariancePctText(3900, 10), ">\u00a0999%");
    assert.equal(w.budgetVariancePctText(-1500, 50), "<\u00a0−999%");
    assert.equal(w.budgetVariancePctText(999, 50), "999.0%");
});

test("paceMeta: the This month column reads in words, not an arrow", () => {
    const ok = w.paceMeta({ status: "on_track", projected_month_end_eur: 380, limit_eur: 400, actual_to_date_eur: 150 });
    assert.match(ok.heading, /^heading for .*380/);
    const early = w.paceMeta({ status: "too_early", projected_month_end_eur: null, limit_eur: 400, actual_to_date_eur: 10 });
    assert.equal(early.heading, "");
    assert.doesNotMatch(readFeatures(), /&rarr; \$\{esc\(pace\.projected\)\}/);
});

test("loanTimeLeftText and the Time left tile: duration first, end date under it", () => {
    assert.equal(w.loanTimeLeftText(0), "Paid off");
    assert.equal(w.loanTimeLeftText(1), "1 month");
    assert.equal(w.loanTimeLeftText(8), "8 months");
    assert.equal(w.loanTimeLeftText(12), "1 year");
    assert.equal(w.loanTimeLeftText(280), "23 years 4 months");
    assert.equal(w.loanTimeLeftText(null), "—");
    const cards = w.loanCards({
        summary: { balance_eur: 1000, months_left: 13, annual_rate_pct: 3, rate_as_of: null,
            monthly_payment_eur: 100, end_date: "2030-01-01", principal_paid_this_year_eur: 1,
            interest_paid_this_year_eur: 1, interest_remaining_eur: 50 },
        equity: { equity_eur: null, reason: "No property" },
    });
    assert.equal(cards.some((c) => c.label === "Ends"), false);
    const left = cards.find((c) => c.label === "Time left");
    assert.equal(left.value, "1 year 1 month");
    assert.match(left.sub, /^ends /);
    assert.match(left.sub, /interest to pay/);
});

test("Dashboard price signals: one neutral count chip (UX round 10), Buy and Sell tags neutral", () => {
    const src = read("js/pfm_core.js");
    const block = src.slice(src.indexOf("summaryHtml: `<span class=\"badge pfm-chip\">${esc(dashPriceSignalsText(totalCount))}"), src.indexOf("onDismiss: () => localStorage.setItem('pfmAlertsDismissed'"));
    assert.ok(block.length > 0);
    assert.doesNotMatch(block, /pfm-chip-good|pfm-chip-bad|'good'|'bad'/);
    assert.doesNotMatch(src, /pfmTag\(buy \? 'Buy' : 'Sell', buy \? 'good' : 'bad'\)/);
});

test("copy: sentence-case headers, one 'Rescan' spelling, the Analytics chart named for what it plots", () => {
    const html = read("index.html");
    for (const old of ["Bank Accounts\n", "Fixed Deposits\n", "Monthly Cash Flow\n", "Net Worth Over Time", ">Data Quality <", ">Price Health <",
        "Portfolio Comparison<", "Dividend Income\n", "Target Allocation<", "Trade Plan<", "Possible Duplicate Transactions", "Suspicious Patterns",
        "Add New Asset", "Edit Transaction<", "Mark Deposit as Matured", "Net Worth Setup<", "Edit Goal<", "Re-scan"]) {
        assert.ok(!html.includes(old), `index.html still has "${old.trim()}"`);
    }
    assert.match(html, /<\/i>Portfolio value over time<\/span>/);
    assert.match(html, /Rescan transfers<\/button>/);
    assert.match(html, /Rescan categories<\/button>/);
    assert.doesNotMatch(read("js/help_text.js"), /Re-scan/);
});
