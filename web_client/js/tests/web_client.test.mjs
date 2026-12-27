// Tests for the web client's pure utilities + a load/smoke test for its
// classic scripts.
//
// No npm dependencies: uses Node's built-in test runner (`node --test`) and the
// `vm` module. The scripts share one global scope in the browser, so we run
// them one by one in a single vm context with minimal DOM stubs — which also
// verifies they load cleanly together (a load-time reference to a later file
// would throw here).
//
// Run:  node --test web_client/js/tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAppIntoContext, FILES } from "./helpers.mjs";

const JS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

test("index.html loads exactly the files the tests load, in the same order", () => {
    const html = readFileSync(join(JS_DIR, "..", "index.html"), "utf8");
    const loaded = [...html.matchAll(/<script src="js\/(pfm_\w+\.js)\?v=/g)].map((m) => m[1]);
    assert.deepEqual(loaded, FILES);
    // A pfm_*.js file that index.html doesn't load is dead in the browser.
    const onDisk = readdirSync(JS_DIR).filter((f) => /^pfm_.*\.js$/.test(f));
    assert.deepEqual(onDisk.sort(), [...loaded].sort());
    // defer, async or a type would change when (or how) a script runs.
    const tags = html.match(/<script\b[^>]*\bsrc="js\/[^>]*>/g);
    for (const tag of tags) {
        assert.doesNotMatch(tag, /\s(defer|async|type)\b/, tag);
    }
});

test("split loads in one scope and defines functions from every file", () => {
    const w = loadAppIntoContext();
    // One representative top-level function from several files —
    // proves they executed without a load-time error.
    assert.equal(typeof w.esc, "function", "pfm_core: esc");
    assert.equal(typeof w.createAPIClient, "function", "pfm_core: createAPIClient");
    assert.equal(typeof w.createPageManager, "function", "pfm_pages: createPageManager");
    assert.equal(typeof w.setupAnalyticsTabs, "function", "pfm_analytics: setupAnalyticsTabs");
    assert.equal(typeof w.setupResearchPage, "function", "pfm_init: setupResearchPage");
    assert.equal(typeof w.setupSettings, "function", "pfm_init: setupSettings");
    // Shared singletons exported onto window.
    assert.equal(typeof w.Fmt, "object", "window.Fmt present");
    assert.ok(w.PREFS && w.PREFS.defaultCurrency === "EUR", "PREFS seeded from defaults");
});

test("esc() escapes all HTML metacharacters (XSS guard)", () => {
    const { esc } = loadAppIntoContext();
    assert.equal(
        esc(`<img src=x onerror="alert('x')">`),
        "&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;"
    );
    assert.equal(esc("a & b"), "a &amp; b");
    // A name that would break out of an attribute is neutralised.
    assert.equal(esc('"><script>'), "&quot;&gt;&lt;script&gt;");
});

test("esc() handles null/undefined/numbers", () => {
    const { esc } = loadAppIntoContext();
    assert.equal(esc(null), "");
    assert.equal(esc(undefined), "");
    assert.equal(esc(42), "42");
    assert.equal(esc(""), "");
});

test("Fmt.num formats with default decimals", () => {
    const w = loadAppIntoContext();
    // en-US locale set in the sandbox; default 2 decimals.
    assert.equal(w.Fmt.num(1234.5), "1,234.50");
    assert.equal(w.Fmt.num(0), "0.00");
    assert.equal(w.Fmt.num(null), "0.00");
});

test("Fmt.date respects the date-format preference", () => {
    const w = loadAppIntoContext();
    assert.equal(w.Fmt.date("2026-05-28"), "2026-05-28"); // iso (default)
    w.PREFS.dateFormat = "dmy";
    assert.equal(w.Fmt.date("2026-05-28"), "28-05-2026");
    w.PREFS.dateFormat = "mdy";
    assert.equal(w.Fmt.date("2026-05-28T14:30:00"), "05-28-2026 14:30");
    assert.equal(w.Fmt.date(""), "");
});

const SAMPLE_HOLDINGS = [
    { symbol: "A", asset_type: "stock", quantity: 1, total_value_eur: 100, pnl_pct: 5, pnl_amount: 10 },
    { symbol: "B", asset_type: "crypto", quantity: 2, total_value_eur: 300, pnl_pct: -8, pnl_amount: -40 },
    { symbol: "C", asset_type: "stock", quantity: 3, total_value_eur: 200, pnl_pct: 20, pnl_amount: 15 },
    { symbol: "D", asset_type: "etf", quantity: 0, total_value_eur: 999, pnl_pct: 99, pnl_amount: 99 },
];

test("topPositions: drops zero-qty, sorts by value desc, slices N", () => {
    const { topPositions } = loadAppIntoContext();
    const r = topPositions(SAMPLE_HOLDINGS, { n: 2, type: "all", sort: "value" });
    assert.deepEqual(r.map((h) => h.symbol), ["B", "C"]); // D dropped (qty 0)
});

test("topPositions: each sort mode orders correctly", () => {
    const { topPositions } = loadAppIntoContext();
    const syms = (sort) =>
        topPositions(SAMPLE_HOLDINGS, { n: "all", type: "all", sort }).map((h) => h.symbol);
    assert.deepEqual(syms("value"), ["B", "C", "A"]);        // 300,200,100
    assert.deepEqual(syms("gain_pct"), ["C", "A", "B"]);     // 20,5,-8
    assert.deepEqual(syms("loss_pct"), ["B", "A", "C"]);     // -8,5,20
    assert.deepEqual(syms("gain_total"), ["C", "A", "B"]);   // 15,10,-40
    assert.deepEqual(syms("loss_total"), ["B", "A", "C"]);   // -40,10,15
});

test("topPositions: type filter + N='all'", () => {
    const { topPositions } = loadAppIntoContext();
    const r = topPositions(SAMPLE_HOLDINGS, { n: "all", type: "stock", sort: "value" });
    assert.deepEqual(r.map((h) => h.symbol), ["C", "A"]);
});

test("topPositions: loss sort still returns rows when nothing is negative", () => {
    const { topPositions } = loadAppIntoContext();
    const winners = [
        { symbol: "X", quantity: 1, total_value_eur: 1, pnl_pct: 5, pnl_amount: 5 },
        { symbol: "Y", quantity: 1, total_value_eur: 1, pnl_pct: 2, pnl_amount: 2 },
    ];
    const r = topPositions(winners, { n: 5, type: "all", sort: "loss_pct" });
    assert.deepEqual(r.map((h) => h.symbol), ["Y", "X"]); // least-positive first
});

const TS_COLUMNS = [
    { key: "symbol", type: "text" },
    { key: "value", type: "num" },
    { key: "date", type: "date" },
    { key: "asset_type", type: "text", filter: "select" },
];
const TS_ROWS = [
    { symbol: "bbb", value: 10, date: "2025-01-02", asset_type: "stock" },
    { symbol: "AAA", value: 30, date: "2025-03-01", asset_type: "crypto" },
    { symbol: "ccc", value: 20, date: "2025-02-01", asset_type: "stock" },
    { symbol: "ddd", value: null, date: "", asset_type: "stock" },
];

test("applyTableState: numeric sort desc, blanks last", () => {
    const { applyTableState } = loadAppIntoContext();
    const r = applyTableState(TS_ROWS, TS_COLUMNS, { sort: { key: "value", dir: "desc" }, filters: {} });
    assert.deepEqual(r.map((x) => x.symbol), ["AAA", "ccc", "bbb", "ddd"]);
});

test("applyTableState: text sort asc is case-insensitive", () => {
    const { applyTableState } = loadAppIntoContext();
    const r = applyTableState(TS_ROWS, TS_COLUMNS, { sort: { key: "symbol", dir: "asc" }, filters: {} });
    assert.deepEqual(r.map((x) => x.symbol), ["AAA", "bbb", "ccc", "ddd"]);
});

test("applyTableState: date sort asc", () => {
    const { applyTableState } = loadAppIntoContext();
    const r = applyTableState(TS_ROWS, TS_COLUMNS, { sort: { key: "date", dir: "asc" }, filters: {} });
    assert.deepEqual(r.map((x) => x.symbol), ["bbb", "ccc", "AAA", "ddd"]);
});

test("applyTableState: select filter keeps matches; 'all' passes through", () => {
    const { applyTableState } = loadAppIntoContext();
    const f = applyTableState(TS_ROWS, TS_COLUMNS, { sort: { key: "symbol", dir: "asc" }, filters: { asset_type: "stock" } });
    assert.deepEqual(f.map((x) => x.symbol), ["bbb", "ccc", "ddd"]);
    const all = applyTableState(TS_ROWS, TS_COLUMNS, { sort: null, filters: { asset_type: "all" } });
    assert.equal(all.length, 4);
});

test("applyTableState: does not mutate input", () => {
    const { applyTableState } = loadAppIntoContext();
    const before = TS_ROWS.map((x) => x.symbol);
    applyTableState(TS_ROWS, TS_COLUMNS, { sort: { key: "value", dir: "asc" }, filters: {} });
    assert.deepEqual(TS_ROWS.map((x) => x.symbol), before);
});

// Guard against the curly-quote-in-HTML-attribute corruption that broke the
// Holdings render (e.g. class=”text-end” instead of class="text-end"). Such
// quotes are valid inside a JS template literal — so the app still parses and
// the other tests pass — but the rendered HTML attribute is broken. We flag any
// `=` immediately followed by a curly quote (U+201C/U+201D), which only happens
// when an attribute value was opened with a curly quote. Legitimate curly quotes
// in display text (e.g. a glossary entry) never follow an `=`.
test("no curly quotes opening HTML attributes in the JS files", () => {
    const offenders = [];
    for (const f of FILES) {
        const src = readFileSync(join(JS_DIR, f), "utf8");
        src.split("\n").forEach((line, i) => {
            if (/=[“”]/.test(line)) {
                offenders.push(`${f}:${i + 1}: ${line.trim().slice(0, 80)}`);
            }
        });
    }
    assert.deepEqual(
        offenders,
        [],
        "Curly quote opening an HTML attribute (use straight \" instead):\n  " +
            offenders.join("\n  ")
    );
});

test("forecastFromPrefill: fills known fields, skips nulls, names sources", () => {
    const { forecastFromPrefill } = loadAppIntoContext();
    const f = forecastFromPrefill({
        params: {
            cash_amount: 7000.4, stocks_amount: 80000, bonds_amount: null,
            stocks_contribution_monthly: 1500, mortgage_principal: 150000,
            mortgage_rate_pct: 3.25, mortgage_payment_monthly: 800,
        },
        sources: { cash_amount: "Balance sheet: cash and fixed deposits" },
        notes: ["Property is not modelled."],
    });
    assert.equal(f.values.fcCashAmount, "7000");
    assert.equal(f.values.fcStocksAmount, "80000");
    assert.equal(f.values.fcMortgageRate, "3.25");
    assert.equal(f.values.fcMonthlyPayment, "800");
    assert.ok(!("fcBondsAmount" in f.values));
    assert.ok(f.lines[0].startsWith("Cash "));
    assert.ok(f.lines[0].endsWith("Balance sheet: cash and fixed deposits"));
    assert.equal(f.lines[f.lines.length - 1], "Property is not modelled.");
    assert.ok(f.lines.some(l => l.startsWith("Mortgage rate 3.25%")));
});

test("forecastFromPrefill: empty or missing response fills nothing", () => {
    const { forecastFromPrefill } = loadAppIntoContext();
    assert.deepEqual(Object.keys(forecastFromPrefill(undefined).values), []);
    assert.deepEqual(Object.keys(forecastFromPrefill({ params: { cash_amount: "x" } }).values), []);
});

test("historyToForecast: returns rate+vol from IRR/volatility with enough snapshots", () => {
    const { historyToForecast } = loadAppIntoContext();
    const h = historyToForecast({ money_weighted_irr_pct: 24.7 }, { volatility_pct: 49.8, snapshots_used: 553 });
    assert.equal(h.ok, true);
    // IRR is nominal; the simulator wants a real rate (minus 2% inflation).
    assert.equal(h.nominalRate, 24.7);
    assert.equal(h.rate, 22.7);
    assert.equal(h.vol, 49.8);
    assert.equal(h.snapshots, 553);
});

test("historyToForecast: too few snapshots → not ok", () => {
    const { historyToForecast } = loadAppIntoContext();
    const h = historyToForecast({ money_weighted_irr_pct: 10 }, { volatility_pct: 12, snapshots_used: 2 });
    assert.equal(h.ok, false);
    assert.match(h.reason, /Not enough history/);
});

test("historyToForecast: missing fields → not ok", () => {
    const { historyToForecast } = loadAppIntoContext();
    const h = historyToForecast({}, { snapshots_used: 100 });
    assert.equal(h.ok, false);
});

test("openChatWithContext is a function in global scope", () => {
    const w = loadAppIntoContext();
    assert.equal(typeof w.openChatWithContext, "function", "openChatWithContext");
});

test("openChatWithContext sets pending context and calls navigationManager.showPage", () => {
    const w = loadAppIntoContext();
    // Stub navigationManager since it's only created on DOMContentLoaded in the real app
    let showPageCalled = false;
    let showPageArg = null;
    w.navigationManager = {
        showPage: (page) => {
            showPageCalled = true;
            showPageArg = page;
        },
    };

    w.openChatWithContext("Research: AAPL", "Hello");

    // Values cross vm realms, so check fields individually
    assert.equal(w._chatPendingContext.threadName, "Research: AAPL");
    assert.equal(w._chatPendingContext.openingMessage, "Hello");
    assert.equal(showPageCalled, true, "navigationManager.showPage was called");
    assert.equal(showPageArg, "chat", "navigationManager.showPage called with 'chat'");
});

test("computeNetWorthChecklist: no mortgage/loans hides the mortgage/home/loan items", () => {
    const { computeNetWorthChecklist } = loadAppIntoContext();
    const { checklist } = computeNetWorthChecklist([], [], []);
    assert.equal(checklist.some((c) => c.key === "home_value"), false);
    assert.equal(checklist.some((c) => c.key === "mortgage_payment"), false);
    assert.equal(checklist.some((c) => c.key === "loan_payment"), false);
    assert.deepEqual(
        [...checklist].map((c) => c.key),
        ["bank_accounts", "monthly_income", "other_expenses"]
    );
    assert.ok(checklist.every((c) => c.done === false));
});

test("computeNetWorthChecklist: mortgage present but no property → home_value missing", () => {
    const { computeNetWorthChecklist } = loadAppIntoContext();
    const items = [{ category: "mortgage", is_liability: true, amount_eur: 279867 }];
    const { checklist } = computeNetWorthChecklist(items, [], []);
    const home = checklist.find((c) => c.key === "home_value");
    assert.ok(home, "home_value item present when a mortgage exists");
    assert.equal(home.done, false);
    assert.ok(checklist.find((c) => c.key === "mortgage_payment"), "mortgage_payment item present when a mortgage exists");
});

test("computeNetWorthChecklist: mortgage + property → home_value done", () => {
    const { computeNetWorthChecklist } = loadAppIntoContext();
    const items = [
        { category: "mortgage", is_liability: true, amount_eur: 279867 },
        { category: "property", is_liability: false, amount_eur: 350000 },
    ];
    const { checklist } = computeNetWorthChecklist(items, [], []);
    assert.equal(checklist.find((c) => c.key === "home_value").done, true);
});

test("computeNetWorthChecklist: bank accounts / income / other expenses detected by category", () => {
    const { computeNetWorthChecklist } = loadAppIntoContext();
    const items = [{ category: "current_account", is_liability: false, amount_eur: 3000 }];
    const cashflow = [
        { category: "salary", amount_eur: 3000 },
        { category: "rest", amount_eur: 500 },
    ];
    const { checklist } = computeNetWorthChecklist(items, cashflow, []);
    assert.equal(checklist.find((c) => c.key === "bank_accounts").done, true);
    assert.equal(checklist.find((c) => c.key === "monthly_income").done, true);
    assert.equal(checklist.find((c) => c.key === "other_expenses").done, true);
});

test("computeNetWorthChecklist: mortgage payment and loan payment tracked separately", () => {
    const { computeNetWorthChecklist } = loadAppIntoContext();
    const items = [
        { category: "mortgage", is_liability: true, amount_eur: 279867 },
        { category: "car_loan", is_liability: true, amount_eur: 12000 },
    ];
    const cashflow = [{ category: "mortgage", amount_eur: 1176 }]; // mortgage payment logged, loan payment not
    const { checklist } = computeNetWorthChecklist(items, cashflow, []);
    assert.equal(checklist.find((c) => c.key === "mortgage_payment").done, true);
    const loanItem = checklist.find((c) => c.key === "loan_payment");
    assert.ok(loanItem, "loan_payment item present when a non-mortgage liability exists");
    assert.equal(loanItem.done, false);
});

test("computeNetWorthChecklist: flags an active deposit past its maturity date", () => {
    const { computeNetWorthChecklist } = loadAppIntoContext();
    const yesterday = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
    const future = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    const deposits = [
        { id: 1, name: "Overdue deposit", status: "active", maturity_date: yesterday },
        { id: 2, name: "Future deposit", status: "active", maturity_date: future },
        { id: 3, name: "Already matured", status: "matured", maturity_date: yesterday },
    ];
    const { attention } = computeNetWorthChecklist([], [], deposits);
    assert.equal(attention.length, 1);
    assert.equal(attention[0].id, 1);
    assert.equal(attention[0].days_overdue, 3);
});

test("computeNetWorthChecklist: flags a bank account with no balance yet", () => {
    const { computeNetWorthChecklist } = loadAppIntoContext();
    const bankAccounts = [
        { portfolio_id: 1, name: "Example Bank", balance: null, currency: null, balance_eur: null, as_of: null },
    ];
    const { missingBalanceAccounts } = computeNetWorthChecklist([], [], [], bankAccounts);
    assert.equal(missingBalanceAccounts.length, 1);
    assert.equal(missingBalanceAccounts[0].portfolio_id, 1);
    assert.equal(missingBalanceAccounts[0].name, "Example Bank");
});

test("computeNetWorthChecklist: no missing-balance accounts when all have a balance", () => {
    const { computeNetWorthChecklist } = loadAppIntoContext();
    const bankAccounts = [
        { portfolio_id: 1, name: "Example Bank", balance: 500.0, currency: "EUR", balance_eur: 500.0, as_of: "2026-01-10" },
    ];
    const { missingBalanceAccounts } = computeNetWorthChecklist([], [], [], bankAccounts);
    assert.equal(missingBalanceAccounts.length, 0);
});

test("computeNetWorthChecklist: no bank accounts at all → no missing-balance items, no crash", () => {
    const { computeNetWorthChecklist } = loadAppIntoContext();
    const { missingBalanceAccounts } = computeNetWorthChecklist([], [], [], []);
    assert.equal(missingBalanceAccounts.length, 0);
    const { missingBalanceAccounts: viaUndefined } = computeNetWorthChecklist([], [], []);
    assert.equal(viaUndefined.length, 0);
});

test("computeNetWorthChecklist: duplicateWarning null when only one of manual/imported exists", () => {
    const { computeNetWorthChecklist } = loadAppIntoContext();
    const manualCashOnly = [{ is_liability: false, category: "current_account", amount: 100 }];
    const importedOnly = [{ portfolio_id: 1, name: "Bank", balance: 500.0, currency: "EUR", balance_eur: 500.0, as_of: "2026-01-10" }];
    assert.equal(computeNetWorthChecklist(manualCashOnly, [], [], []).duplicateWarning, null);
    assert.equal(computeNetWorthChecklist([], [], [], importedOnly).duplicateWarning, null);
});

test("computeNetWorthChecklist: duplicateWarning set when both manual cash and an imported balance exist", () => {
    const { computeNetWorthChecklist } = loadAppIntoContext();
    const items = [{ is_liability: false, category: "savings_account", amount: 100 }];
    const bankAccounts = [{ portfolio_id: 1, name: "Bank", balance: 500.0, currency: "EUR", balance_eur: 500.0, as_of: "2026-01-10" }];
    const result = computeNetWorthChecklist(items, [], [], bankAccounts);
    assert.ok(result.duplicateWarning);
    assert.equal(typeof result.duplicateWarning, "string");
});

test("computeNetWorthChecklist: existing checklist/attention shape unaffected by the new params", () => {
    const { computeNetWorthChecklist } = loadAppIntoContext();
    const result = computeNetWorthChecklist([], [], []);
    assert.ok(Array.isArray(result.checklist));
    assert.ok(Array.isArray(result.attention));
});

test("computeGoalOverlays: goal within the projection's range gets an on-chart line", () => {
    const { computeGoalOverlays } = loadAppIntoContext();
    const goals = [{ id: 1, name: "Small goal", target_amount_eur: 60000, months_left: 120 }];
    const [o] = computeGoalOverlays(goals, -10000, 50000, 30);
    assert.equal(o.offChart, false);
    assert.equal(o.onChartYear, true);
    assert.equal(o.targetYear, 10);
});

test("computeGoalOverlays: goal far outside the natural range is flagged offChart", () => {
    const { computeGoalOverlays } = loadAppIntoContext();
    const goals = [{ id: 1, name: "Retire at 60", target_amount_eur: 1000000, months_left: 192 }];
    // Natural range roughly [-130000, 50000] — a 1,000,000 target dwarfs it.
    const [o] = computeGoalOverlays(goals, -130000, 50000, 30);
    assert.equal(o.offChart, true);
});

test("computeGoalOverlays: target year beyond the slider's years is not marked onChartYear", () => {
    const { computeGoalOverlays } = loadAppIntoContext();
    const goals = [{ id: 1, name: "Long goal", target_amount_eur: 40000, months_left: 600 }]; // 50 years
    const [o] = computeGoalOverlays(goals, 0, 50000, 30);
    assert.equal(o.offChart, false);
    assert.equal(o.onChartYear, false);
});

test("projectAccount/runProjection are exposed at module scope (not trapped in setupForecastPage's closure)", () => {
    const w = loadAppIntoContext();
    assert.equal(typeof w.projectAccount, "function");
    assert.equal(typeof w.runProjection, "function");
});

test("projectAccount: zero rate and zero volatility leaves the mean flat with no band spread", () => {
    const { projectAccount } = loadAppIntoContext();
    const p = projectAccount(1000, 0, 0, 3, 1.96, 0)[3];
    assert.equal(p.year, 3);
    assert.equal(p.mean, 1000);
    assert.equal(p.high, 1000);
    assert.equal(p.low, 1000);
});

test("projectAccount: monthly contribution compounds as an ordinary annuity at zero rate", () => {
    const { projectAccount } = loadAppIntoContext();
    const points = projectAccount(0, 0, 0, 2, 1.96, 100);
    assert.equal(points[1].mean, 1200);
    assert.equal(points[2].mean, 2400);
});

test("runProjection: mortgage paid off in exactly the expected year at 0% interest", () => {
    const { runProjection } = loadAppIntoContext();
    const proj = runProjection(0, 0, 0, 0, 0, 0, 12000, 0, 1000, 5, 1.96, 0, 0);
    assert.equal(proj.mortgagePaidOffYear, 1);
    assert.equal(proj.totalInterestPaid, 0);
});

test("runProjection: mortgage not paid off within the window keeps a running balance", () => {
    const { runProjection } = loadAppIntoContext();
    const proj = runProjection(0, 0, 0, 0, 0, 0, 100000, 0, 100, 5, 1.96, 0, 0);
    assert.equal(proj.mortgagePaidOffYear, null);
    assert.equal(proj.data[5].mortgage, 94000);
});

test("mergeActionItems: combines backend items with open net-worth checklist items", () => {
    const { mergeActionItems } = loadAppIntoContext();
    const backend = [
        { id: "a", category: "errors", severity: "high", title: "A", detail: "", link_page: "diagnostics" },
    ];
    const nw = {
        checklist: [{ key: "bank_accounts", label: "Bank accounts", done: false, hint: "Add one" }],
        attention: [],
    };
    const merged = mergeActionItems(backend, nw, []);
    assert.equal(merged.length, 2);
    assert.ok(merged.some(i => i.id === "networth:bank_accounts"));
});

test("mergeActionItems: done checklist items are excluded", () => {
    const { mergeActionItems } = loadAppIntoContext();
    const nw = { checklist: [{ key: "bank_accounts", label: "Bank accounts", done: true, hint: "" }], attention: [] };
    assert.equal(mergeActionItems([], nw, []).length, 0);
});

test("mergeActionItems: matured deposits become medium-severity items", () => {
    const { mergeActionItems } = loadAppIntoContext();
    const nw = { checklist: [], attention: [{ id: 7, name: "Term Deposit", maturity_date: "2026-01-01", days_overdue: 10 }] };
    const merged = mergeActionItems([], nw, []);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].id, "networth:deposit:7");
    assert.equal(merged[0].severity, "medium");
});

test("mergeActionItems: dismissed ids are filtered out", () => {
    const { mergeActionItems } = loadAppIntoContext();
    const backend = [
        { id: "a", category: "errors", severity: "high", title: "A", detail: "", link_page: "diagnostics" },
    ];
    assert.equal(mergeActionItems(backend, { checklist: [], attention: [] }, ["a"]).length, 0);
});

test("mergeActionItems: sorts by severity high -> medium -> low", () => {
    const { mergeActionItems } = loadAppIntoContext();
    const backend = [
        { id: "low1", category: "errors", severity: "low", title: "L", detail: "", link_page: "x" },
        { id: "high1", category: "errors", severity: "high", title: "H", detail: "", link_page: "x" },
        { id: "med1", category: "errors", severity: "medium", title: "M", detail: "", link_page: "x" },
    ];
    const merged = mergeActionItems(backend, { checklist: [], attention: [] }, []);
    assert.deepEqual(merged.map(i => i.id), ["high1", "med1", "low1"]);
});

test("dedupSpendingRowsByDescription: groups rows sharing a description", () => {
    const { dedupSpendingRowsByDescription } = loadAppIntoContext();
    const rows = [
        { id: 1, description: "MERCADONA", date: "2026-01-05", amount: -10, currency: "EUR", category: "uncategorized" },
        { id: 2, description: "MERCADONA", date: "2026-01-06", amount: -12, currency: "EUR", category: "uncategorized" },
        { id: 3, description: "OTHER SHOP", date: "2026-01-07", amount: -5, currency: "EUR", category: "uncategorized" },
    ];
    const groups = dedupSpendingRowsByDescription(rows);
    assert.equal(groups.length, 2);
    const mercadona = groups.find(g => g.description === "MERCADONA");
    // spread the vm-realm array into the test realm before comparing
    assert.deepEqual([...mercadona.ids], [1, 2]);
    const other = groups.find(g => g.description === "OTHER SHOP");
    assert.deepEqual([...other.ids], [3]);
});

test("dedupSpendingRowsByDescription: empty or missing input returns empty array", () => {
    const { dedupSpendingRowsByDescription } = loadAppIntoContext();
    assert.deepEqual([...dedupSpendingRowsByDescription([])], []);
    assert.deepEqual([...dedupSpendingRowsByDescription(undefined)], []);
});

test("dedupSpendingRowsByDescription: single-row group keeps that row's own fields", () => {
    const { dedupSpendingRowsByDescription } = loadAppIntoContext();
    const rows = [{ id: 5, description: "X", date: "2026-02-01", amount: 100, currency: "USD", category: "uncategorized" }];
    const groups = dedupSpendingRowsByDescription(rows);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].currency, "USD");
    assert.deepEqual([...groups[0].ids], [5]);
});

test('_allSpendingCategories includes uncategorized, Transfer, and configured categories, deduplicated and sorted', () => {
    const ctx = loadAppIntoContext();
    ctx.window._spendingAllCategories = ['Groceries', 'Transport', 'Groceries'];
    const result = ctx._allSpendingCategories();
    assert.deepStrictEqual([...result], ['Groceries', 'Transfer', 'Transport', 'uncategorized']);
});

test('_allSpendingCategories merges in extra categories', () => {
    const ctx = loadAppIntoContext();
    ctx.window._spendingAllCategories = ['Groceries'];
    const result = ctx._allSpendingCategories(['Kids', 'Groceries']);
    assert.deepStrictEqual([...result], ['Groceries', 'Kids', 'Transfer', 'uncategorized']);
});

test('_allSpendingCategories handles no configured categories and no extra', () => {
    const { _allSpendingCategories } = loadAppIntoContext();
    const result = _allSpendingCategories();
    assert.deepStrictEqual([...result], ['Transfer', 'uncategorized']);
});

test('_ruleDedupKey treats different-case/whitespace patterns with the same category as equal', () => {
    const { _ruleDedupKey } = loadAppIntoContext();
    assert.equal(_ruleDedupKey('MERCADONA', 'Groceries'), _ruleDedupKey(' mercadona ', 'Groceries'));
});

test('_ruleDedupKey treats the same pattern with a different category as distinct', () => {
    const { _ruleDedupKey } = loadAppIntoContext();
    assert.notEqual(_ruleDedupKey('MERCADONA', 'Groceries'), _ruleDedupKey('MERCADONA', 'Food'));
});

test('_ruleDedupKey treats a different pattern with the same category as distinct', () => {
    const { _ruleDedupKey } = loadAppIntoContext();
    assert.notEqual(_ruleDedupKey('MERCADONA', 'Groceries'), _ruleDedupKey('CARREFOUR', 'Groceries'));
});

test("getSpendingPeriodDays: defaults to 30 when nothing is saved", () => {
    const { getSpendingPeriodDays } = loadAppIntoContext();
    assert.equal(getSpendingPeriodDays(), 30);
});

test("getSpendingPeriodDays/setSpendingPeriodDays: round-trips a valid value", () => {
    const w = loadAppIntoContext();
    w.setSpendingPeriodDays(90);
    assert.equal(w.getSpendingPeriodDays(), 90);
});

test("getSpendingPeriodDays: falls back to 30 for a corrupted/invalid stored value", () => {
    const w = loadAppIntoContext();
    w.localStorage.setItem('pfmSpendingSummaryDays', 'not-a-number');
    assert.equal(w.getSpendingPeriodDays(), 30);
    w.localStorage.setItem('pfmSpendingSummaryDays', '999');
    assert.equal(w.getSpendingPeriodDays(), 30);
});

test("setSpendingPeriodDays: persists across a fresh getSpendingPeriodDays call for every allowed value", () => {
    const w = loadAppIntoContext();
    [7, 30, 90, 365].forEach(days => {
        w.setSpendingPeriodDays(days);
        assert.equal(w.getSpendingPeriodDays(), days);
    });
});

test('_categorySimilarity: identical strings (case/whitespace-insensitive) score 1', () => {
    const ctx = loadAppIntoContext();
    assert.equal(ctx._categorySimilarity('Groceries', 'Groceries'), 1);
    assert.equal(ctx._categorySimilarity('Groceries', '  groceries  '), 1);
});

test('_categorySimilarity: near-duplicate pair scores above threshold, distinct pair below', () => {
    const ctx = loadAppIntoContext();
    assert.ok(ctx._categorySimilarity('Subscription', 'Subscriptions') >= ctx.SP_CATEGORY_SIMILARITY_THRESHOLD);
    assert.ok(ctx._categorySimilarity('Groceries', 'Insurance') < ctx.SP_CATEGORY_SIMILARITY_THRESHOLD);
});

test('txDateInputValue: strips the time so <input type="date"> can show an LLM datetime', () => {
    const ctx = loadAppIntoContext();
    assert.equal(ctx.txDateInputValue('2026-09-15T11:31:32'), '2026-09-15');
    assert.equal(ctx.txDateInputValue('2026-09-15 11:31:32'), '2026-09-15');
    assert.equal(ctx.txDateInputValue('2026-09-15'), '2026-09-15');
    assert.equal(ctx.txDateInputValue(''), '');
    assert.equal(ctx.txDateInputValue(null), '');
    assert.equal(ctx.txDateInputValue('15/09/2026'), '');
});

test('mergeTxDateTime: keeps the extracted time only while the date is unchanged', () => {
    const ctx = loadAppIntoContext();
    assert.equal(ctx.mergeTxDateTime('2026-09-15', '2026-09-15T11:31:32'), '2026-09-15T11:31:32');
    assert.equal(ctx.mergeTxDateTime('2026-09-16', '2026-09-15T11:31:32'), '2026-09-16');
    assert.equal(ctx.mergeTxDateTime('2026-09-15', '2026-09-15'), '2026-09-15');
    assert.equal(ctx.mergeTxDateTime('2026-09-15', undefined), '2026-09-15');
    assert.equal(ctx.mergeTxDateTime('', '2026-09-15T11:31:32'), '');
});

test('_categorySimilarity: empty string never scores 1 against a non-empty string', () => {
    const ctx = loadAppIntoContext();
    assert.equal(ctx._categorySimilarity('', 'Groceries'), 0);
    assert.equal(ctx._categorySimilarity('Groceries', ''), 0);
});

test('_findSimilarCategories: excludes an exact match by default, includes it when excludeExact is false', () => {
    const ctx = loadAppIntoContext();
    const existing = ['Subscription', 'Groceries', 'Insurance'];
    assert.deepEqual([...ctx._findSimilarCategories('Subscription', existing)], []);
    assert.deepEqual([...ctx._findSimilarCategories('Subscriptions', existing)], ['Subscription']);
    assert.deepEqual([...ctx._findSimilarCategories('Subscription', existing, false)], ['Subscription']);
});

test('_findSimilarCategories: no matches when nothing is close', () => {
    const ctx = loadAppIntoContext();
    assert.deepEqual([...ctx._findSimilarCategories('Vacation', ['Groceries', 'Insurance'])], []);
});

test('_findDuplicatePairs: returns pairs scoring above threshold, each pair once', () => {
    const ctx = loadAppIntoContext();
    const pairs = ctx._findDuplicatePairs(['Subscription', 'Subscriptions', 'Groceries']);
    assert.equal(pairs.length, 1);
    assert.deepEqual([...pairs[0]], ['Subscription', 'Subscriptions']);
});

test('_findDuplicatePairs: empty list when no category is close to another', () => {
    const ctx = loadAppIntoContext();
    assert.deepEqual([...ctx._findDuplicatePairs(['Groceries', 'Insurance', 'Vacation'])], []);
});

test('_isDescendant: detects a direct child', () => {
    const ctx = loadAppIntoContext();
    const tree = [
        { id: 1, name: 'Spend', parent_id: null },
        { id: 2, name: 'Insurance', parent_id: 1 },
    ];
    assert.equal(ctx._isDescendant(tree, 1, 2), true);
});

test('_isDescendant: detects a multi-level descendant', () => {
    const ctx = loadAppIntoContext();
    const tree = [
        { id: 1, name: 'Spend', parent_id: null },
        { id: 2, name: 'Insurance', parent_id: 1 },
        { id: 3, name: 'Car Insurance', parent_id: 2 },
    ];
    assert.equal(ctx._isDescendant(tree, 1, 3), true);
});

test('_isDescendant: returns false for an unrelated node', () => {
    const ctx = loadAppIntoContext();
    const tree = [
        { id: 1, name: 'Spend', parent_id: null },
        { id: 2, name: 'Insurance', parent_id: 1 },
        { id: 3, name: 'Income', parent_id: null },
    ];
    assert.equal(ctx._isDescendant(tree, 1, 3), false);
});

test('_categoryFullPath: builds a nested path from parent pointers', () => {
    const ctx = loadAppIntoContext();
    const tree = [
        { name: 'Spend', parent_name: null },
        { name: 'Insurance', parent_name: 'Spend' },
        { name: 'Car Insurance', parent_name: 'Insurance' },
    ];
    assert.equal(ctx._categoryFullPath(tree, 'Car Insurance'), 'Spend > Insurance > Car Insurance');
});

test('_categoryFullPath: a root-level category returns just its own name', () => {
    const ctx = loadAppIntoContext();
    const tree = [{ name: 'Spend', parent_name: null }];
    assert.equal(ctx._categoryFullPath(tree, 'Spend'), 'Spend');
});

test('_resolveCategoryInput: extracts the leaf from a full path', () => {
    const ctx = loadAppIntoContext();
    assert.equal(ctx._resolveCategoryInput('Spend > Insurance > Car Insurance'), 'Car Insurance');
});

test('_resolveCategoryInput: a bare name with no path separator is unchanged', () => {
    const ctx = loadAppIntoContext();
    assert.equal(ctx._resolveCategoryInput('Groceries'), 'Groceries');
});

test('_resolveCategoryInput: trims surrounding whitespace', () => {
    const ctx = loadAppIntoContext();
    assert.equal(ctx._resolveCategoryInput('  Groceries  '), 'Groceries');
});

test('_allSpendingCategories: renders a tree-known category as its full path', () => {
    const ctx = loadAppIntoContext();
    ctx.window._spendingAllCategories = ['Car Insurance'];
    ctx.window._spendingCategoryTree = [
        { name: 'Spend', parent_name: null },
        { name: 'Insurance', parent_name: 'Spend' },
        { name: 'Car Insurance', parent_name: 'Insurance' },
    ];
    const result = ctx._allSpendingCategories();
    assert.ok([...result].includes('Spend > Insurance > Car Insurance'));
});

test('_allSpendingCategories: a category not in the tree falls back to its bare name', () => {
    const ctx = loadAppIntoContext();
    ctx.window._spendingAllCategories = ['Groceries'];
    ctx.window._spendingCategoryTree = [];
    const result = ctx._allSpendingCategories();
    assert.ok([...result].includes('Groceries'));
});

test('_spPathAfterCrumbClick: clicking the last crumb keeps the full path', () => {
    const ctx = loadAppIntoContext();
    assert.deepEqual(ctx._spPathAfterCrumbClick(['Spend', 'Insurance'], 1), ['Spend', 'Insurance']);
});

test('_spPathAfterCrumbClick: clicking an earlier crumb truncates the path', () => {
    const ctx = loadAppIntoContext();
    assert.deepEqual(ctx._spPathAfterCrumbClick(['Spend', 'Insurance', 'Car Insurance'], 0), ['Spend']);
});

test('_spFindBreakdownChild: finds a child by name', () => {
    const ctx = loadAppIntoContext();
    const children = [{ name: 'Insurance', amount_eur: 50, has_children: true }, { name: 'Groceries', amount_eur: 15, has_children: false }];
    assert.deepEqual(ctx._spFindBreakdownChild(children, 'Groceries'), { name: 'Groceries', amount_eur: 15, has_children: false });
});

test('_spFindBreakdownChild: returns undefined for an unknown name', () => {
    const ctx = loadAppIntoContext();
    const children = [{ name: 'Insurance', amount_eur: 50, has_children: true }];
    assert.equal(ctx._spFindBreakdownChild(children, 'Nonexistent'), undefined);
});

// ── Budget page helpers ────────────────────────────────────────────────────

const BG_TREE = [
    { id: 1, name: 'Spend', parent_id: null, parent_name: null, is_root: 1 },
    { id: 2, name: 'Housing', parent_id: 1, parent_name: 'Spend', is_root: 0 },
    { id: 3, name: 'Rent', parent_id: 2, parent_name: 'Housing', is_root: 0 },
    { id: 4, name: 'Utilities', parent_id: 2, parent_name: 'Housing', is_root: 0 },
    { id: 5, name: 'Groceries', parent_id: 1, parent_name: 'Spend', is_root: 0 },
    { id: 6, name: 'Income', parent_id: null, parent_name: null, is_root: 1 },
    { id: 7, name: 'Salary', parent_id: 6, parent_name: 'Income', is_root: 0 },
];

test('budgetRowStatus: a cost under plan is good, over plan is bad', () => {
    const { budgetRowStatus } = loadAppIntoContext();
    assert.equal(budgetRowStatus(400, 300, true).status, 'good');
    assert.equal(budgetRowStatus(400, 600, true).status, 'bad');
});

test('budgetRowStatus: income and contributions read the other way round', () => {
    const { budgetRowStatus } = loadAppIntoContext();
    assert.equal(budgetRowStatus(3000, 3300, false).status, 'good');
    assert.equal(budgetRowStatus(3000, 2000, false).status, 'bad');
});

test('budgetRowStatus: within a few percent of plan is neither', () => {
    const { budgetRowStatus } = loadAppIntoContext();
    assert.equal(budgetRowStatus(400, 405, true).status, 'near');
    assert.equal(budgetRowStatus(400, 395, false).status, 'near');
});

test('budgetRowStatus: nothing planned means any activity is unplanned', () => {
    const { budgetRowStatus } = loadAppIntoContext();
    const spent = budgetRowStatus(0, 120, true);
    assert.equal(spent.status, 'bad');
    assert.equal(spent.pct, 0);
    assert.equal(budgetRowStatus(0, 0, true).status, 'near');
});

test('budgetRowStatus: the bar percentage is clamped so a big overrun still fits', () => {
    const { budgetRowStatus } = loadAppIntoContext();
    const result = budgetRowStatus(100, 500, true);
    assert.equal(result.pct, 500);
    assert.equal(result.barPct, 100);
});

test('budgetMonthRange: counts back from the end month, oldest first', () => {
    const { budgetMonthRange } = loadAppIntoContext();
    // Spread into a host array: values built inside the vm carry the
    // sandbox's Array prototype, which assert/strict's deepEqual rejects.
    assert.deepEqual([...budgetMonthRange('2026-02', 3)], ['2025-12', '2026-01', '2026-02']);
    assert.deepEqual([...budgetMonthRange('2026-05', 1)], ['2026-05']);
    assert.deepEqual([...budgetMonthRange('2026-01', 0)], []);
});

test('budgetMonthRange: crosses a year boundary correctly', () => {
    const { budgetMonthRange } = loadAppIntoContext();
    const months = budgetMonthRange('2026-01', 14);
    assert.equal(months.length, 14);
    assert.equal(months[0], '2024-12');
    assert.equal(months[months.length - 1], '2026-01');
});

test('expandBudgetLineMonths: overrides win, other months take the default', () => {
    const { expandBudgetLineMonths } = loadAppIntoContext();
    const line = { monthly_amount: 400, overrides: { '2026-03': 550 } };
    assert.deepEqual({ ...expandBudgetLineMonths(line, ['2026-02', '2026-03']) }, {
        '2026-02': 400,
        '2026-03': 550,
    });
});

test('expandBudgetLineMonths: a zero override is kept, not treated as absent', () => {
    const { expandBudgetLineMonths } = loadAppIntoContext();
    const line = { monthly_amount: 400, overrides: { '2026-03': 0 } };
    assert.deepEqual({ ...expandBudgetLineMonths(line, ['2026-03']) }, { '2026-03': 0 });
});

test('expandBudgetLineMonths: a line with no overrides is all default', () => {
    const { expandBudgetLineMonths } = loadAppIntoContext();
    assert.deepEqual({ ...expandBudgetLineMonths({ monthly_amount: 400 }, ['2026-03']) }, { '2026-03': 400 });
});

test('budgetCoverageConflict: a child of a budgeted parent conflicts', () => {
    const { budgetCoverageConflict } = loadAppIntoContext();
    assert.equal(budgetCoverageConflict(BG_TREE, ['Housing'], 'Rent'), 'Housing');
});

test('budgetCoverageConflict: a parent of a budgeted child conflicts too', () => {
    const { budgetCoverageConflict } = loadAppIntoContext();
    assert.equal(budgetCoverageConflict(BG_TREE, ['Rent'], 'Housing'), 'Rent');
});

test('budgetCoverageConflict: the same category twice conflicts', () => {
    const { budgetCoverageConflict } = loadAppIntoContext();
    assert.equal(budgetCoverageConflict(BG_TREE, ['Groceries'], 'Groceries'), 'Groceries');
});

test('budgetCoverageConflict: a sibling branch is fine', () => {
    const { budgetCoverageConflict } = loadAppIntoContext();
    assert.equal(budgetCoverageConflict(BG_TREE, ['Groceries'], 'Rent'), null);
    assert.equal(budgetCoverageConflict(BG_TREE, [], 'Rent'), null);
});

test('budgetCoverageConflict: a category not in the tree never conflicts', () => {
    const { budgetCoverageConflict } = loadAppIntoContext();
    assert.equal(budgetCoverageConflict(BG_TREE, ['Housing'], 'Unknown'), null);
});

test('_bgRootOf: resolves a nested category to its tree root', () => {
    const ctx = loadAppIntoContext();
    assert.equal(ctx._bgRootOf(BG_TREE, 'Rent'), 'Spend');
    assert.equal(ctx._bgRootOf(BG_TREE, 'Salary'), 'Income');
    assert.equal(ctx._bgRootOf(BG_TREE, 'Spend'), 'Spend');
    assert.equal(ctx._bgRootOf(BG_TREE, 'uncategorized'), null);
});

test('budgetMonthsWithoutActivity: names months with no imported activity', () => {
    const { budgetMonthsWithoutActivity } = loadAppIntoContext();
    const variance = {
        months: ['2026-07', '2026-08', '2026-09'],
        sections: [
            {
                lines: [{ actual_eur: { '2026-07': 100, '2026-08': 0, '2026-09': 0 } }],
                unbudgeted: [{ actual_eur: { '2026-07': 0, '2026-08': 50, '2026-09': 0 } }],
            },
        ],
    };
    // July has a line, August only an unbudgeted row — only September is empty.
    assert.deepEqual([...budgetMonthsWithoutActivity(variance)], ['2026-09']);
});

test('budgetMonthsWithoutActivity: a budget with no lines at all reports every month', () => {
    const { budgetMonthsWithoutActivity } = loadAppIntoContext();
    const variance = {
        months: ['2026-07', '2026-08'],
        sections: [{ lines: [], unbudgeted: [] }],
    };
    assert.deepEqual([...budgetMonthsWithoutActivity(variance)], ['2026-07', '2026-08']);
});

test('budgetMonthsWithoutActivity: tolerates a missing or empty payload', () => {
    const { budgetMonthsWithoutActivity } = loadAppIntoContext();
    assert.deepEqual([...budgetMonthsWithoutActivity(null)], []);
    assert.deepEqual([...budgetMonthsWithoutActivity({})], []);
});

test('budgetNetBreakdown: net subtracts every outflow, not just spending', () => {
    const { budgetNetBreakdown } = loadAppIntoContext();
    const variance = {
        sections: [
            { key: 'income', actual_total: 33774 },
            { key: 'spending', actual_total: 28120 },
            { key: 'debt', actual_total: 5880 },
            { key: 'investment', actual_total: 4165 },
        ],
    };
    const b = budgetNetBreakdown(variance);
    assert.equal(b.cashFlow, 33774 - 28120 - 5880 - 4165);
    // The natural misreading -- income minus spending alone -- is positive
    // while the real cash flow is negative. That gap is why the UI spells the
    // arithmetic out.
    assert.ok(b.income - b.spending > 0);
    assert.ok(b.cashFlow < 0);
});

test('budgetNetBreakdown: kept counts contributions but never debt', () => {
    const { budgetNetBreakdown } = loadAppIntoContext();
    const b = budgetNetBreakdown({
        sections: [
            { key: 'income', actual_total: 1000 },
            { key: 'spending', actual_total: 200 },
            { key: 'debt', actual_total: 300 },
            { key: 'investment', actual_total: 400 },
        ],
    });
    // A statement can't split a debt payment into principal and interest, so
    // debt is excluded rather than guessed at.
    assert.equal(b.kept, 400);
});

test('budgetNetBreakdown: missing sections count as zero', () => {
    const { budgetNetBreakdown } = loadAppIntoContext();
    const b = budgetNetBreakdown({ sections: [{ key: 'income', actual_total: 500 }] });
    assert.equal(b.cashFlow, 500);
    assert.equal(b.kept, 0);
});

test('budgetNetBreakdown: tolerates a missing payload', () => {
    const { budgetNetBreakdown } = loadAppIntoContext();
    assert.equal(budgetNetBreakdown(null).cashFlow, 0);
    assert.equal(budgetNetBreakdown({}).kept, 0);
});

test("errorDetailFromBody reads FastAPI detail, validation lists and plain text", () => {
    const w = loadAppIntoContext();
    const f = w.errorDetailFromBody;
    assert.equal(
        f('{"detail":"Gemini (m) generate failed after 3 attempts: timed out"}'),
        "Gemini (m) generate failed after 3 attempts: timed out"
    );
    assert.equal(f('{"detail":[{"msg":"field required"},{"msg":"bad"}]}'), "field required; bad");
    assert.equal(f("Bad Gateway"), "Bad Gateway");
    assert.equal(f("", "Chat failed"), "Chat failed");
    assert.equal(f(null, "x"), "x");
    assert.ok(f("y".repeat(500)).endsWith("…"));
});

test("logEntrySummary describes LLM calls with attempts and errors", () => {
    const w = loadAppIntoContext();
    const s = w.logEntrySummary({
        level: "WARNING",
        event: "llm.call",
        message: "raw",
        details: {
            provider: "Gemini", operation: "generate", model: "gemini-2.5-flash",
            outcome: "succeeded after retry", attempts: 2, duration_ms: 812,
            errors: ["Timeout: read timed out"],
        },
    });
    assert.equal(s.badge, "badge pfm-chip pfm-tag pfm-chip-warn");
    assert.equal(
        s.text,
        "Gemini generate (gemini-2.5-flash) — succeeded after retry, 2 attempts, 812 ms"
    );
    assert.deepEqual([...s.extra], ["Timeout: read timed out"]);
});

test("logEntrySummary falls back to the message and exception", () => {
    const w = loadAppIntoContext();
    const s = w.logEntrySummary({
        level: "error", message: "price fetch failed", details: { exception: "ValueError('x')" },
    });
    assert.equal(s.level, "ERROR");
    assert.equal(s.badge, "badge pfm-chip pfm-tag pfm-chip-bad");
    assert.equal(s.text, "price fetch failed");
    assert.deepEqual([...s.extra], ["ValueError('x')"]);
    assert.equal(w.logEntrySummary({ level: "INFO", message: "m" }).badge, "badge pfm-chip pfm-tag");
});

test("_selectedBookings: only ticked rows, ticked duplicates forced", () => {
    const ctx = loadAppIntoContext();
    const bookings = [
        { date: "2026-07-20", amount: 1500, is_duplicate: true },
        { date: "2026-07-28", amount: 2000, is_duplicate: false },
        { date: "2026-07-29", amount: 50, is_duplicate: false },
    ];
    // Row 0 (a duplicate) ticked by hand, row 1 ticked, row 2 unticked.
    const root = {
        querySelectorAll: (sel) => {
            assert.equal(sel, ".file-bk-select:checked");
            return [{ dataset: { idx: "0" } }, { dataset: { idx: "1" } }];
        },
    };
    const out = ctx._selectedBookings(root, ".file-bk-select", bookings);
    // JSON round-trip: the arrays come from the sandbox's realm.
    assert.equal(
        JSON.stringify(out.map((b) => [b.amount, b.force])),
        JSON.stringify([[1500, true], [2000, false]]),
    );
    // The preview rows themselves are not mutated.
    assert.equal(bookings[0].force, undefined);
});

test("_bookingDupBadge: tooltip carries the escaped reason", () => {
    const ctx = loadAppIntoContext();
    assert.equal(ctx._bookingDupBadge({ is_duplicate: false }), "");
    const badge = ctx._bookingDupBadge({
        is_duplicate: true,
        duplicate_reason: 'same amount on 2024-03-04 (#101) <b>"x"</b>',
    });
    assert.match(badge, /title="Matches same amount on 2024-03-04 \(#101\)/);
    assert.ok(!badge.includes("<b>"));
});

// ── Performance card: method-naming copy ────────────────────────────────────

test("performanceTimingNote: says nothing without both returns", () => {
    const c = loadAppIntoContext();
    assert.equal(c.performanceTimingNote({ money_weighted_irr_pct: 5, annualised_twr_pct: null }), "");
    assert.equal(c.performanceTimingNote({ money_weighted_irr_pct: null, annualised_twr_pct: 3 }), "");
});

test("performanceTimingNote: IRR above TWR credits timing and flags opposite signs", () => {
    const c = loadAppIntoContext();
    const t = c.performanceTimingNote({ money_weighted_irr_pct: 2.0, annualised_twr_pct: -1.5 });
    assert.match(t, /3\.5 points per year higher/);
    assert.match(t, /during the periods that went up/);
    assert.match(t, /one is positive and the other negative/);
});

test("performanceTimingNote: IRR below TWR, same sign, no sign sentence", () => {
    const c = loadAppIntoContext();
    const t = c.performanceTimingNote({ money_weighted_irr_pct: 4.0, annualised_twr_pct: 6.0 });
    assert.match(t, /2\.0 points per year lower/);
    assert.match(t, /just before periods that went down/);
    assert.doesNotMatch(t, /positive and the other negative/);
});

test("performanceTimingNote: a small gap says timing made little difference", () => {
    const c = loadAppIntoContext();
    assert.match(c.performanceTimingNote({ money_weighted_irr_pct: 5.2, annualised_twr_pct: 5.0 }), /little difference/);
});

test("_bgLabel strips the Spend/Income root only", () => {
    const c = loadAppIntoContext();
    assert.equal(c._bgLabel("Spend > Food > Groceries"), "Food > Groceries");
    assert.equal(c._bgLabel("Income > Salary"), "Salary");
    assert.equal(c._bgLabel("Groceries"), "Groceries");
    assert.equal(c._bgLabel(null), "");
});

test("performanceTimingNote: a gap over 5 points names a small early base first, then a history gap", () => {
    const c = loadAppIntoContext();
    const t = c.performanceTimingNote({ money_weighted_irr_pct: 8.8, annualised_twr_pct: -7.6 });
    assert.match(t, /early months, when little money was invested/);
    assert.match(t, /misses a deposit or transfer/);
    assert.ok(t.indexOf("early months") < t.indexOf("misses a deposit"));
    const small = c.performanceTimingNote({ money_weighted_irr_pct: 4.0, annualised_twr_pct: 6.0 });
    assert.doesNotMatch(small, /early months|misses a deposit/);
});

test("performanceTimingNote: with early_period it names the stretch, its return and the holding", () => {
    const c = loadAppIntoContext();
    const t = c.performanceTimingNote({
        money_weighted_irr_pct: 8.8, annualised_twr_pct: -11.0,
        early_period: { start: "2025-01-05", end: "2025-07-15", twr_pct: -37.2, top_holding: "Example Corp", top_share_pct: 53.4 },
    });
    assert.match(t, /the portfolio was small, largest holding Example Corp \(53% of the money invested then\)/);
    assert.match(t, /returned −37\.2% in that stretch/);
    assert.doesNotMatch(t, /misses a deposit/);
    // Without a holding name the sentence still reads.
    const bare = c.performanceTimingNote({
        money_weighted_irr_pct: 8.8, annualised_twr_pct: -11.0,
        early_period: { start: "2025-01-05", end: "2025-07-15", twr_pct: -37.2, top_holding: null },
    });
    assert.match(bare, /the portfolio was small, and it returned/);
});

test("dashFoldedIds: visible blocks past the first N, hidden ones skipped", () => {
    const c = loadAppIntoContext();
    const layout = { order: ["a", "b", "c", "d", "e"], hidden: ["b"] };
    assert.deepEqual([...c.dashFoldedIds(layout, 2)], ["d", "e"]);
    assert.deepEqual([...c.dashFoldedIds(layout, 10)], []);
    assert.deepEqual([...c.dashFoldedIds(null, 2)], []);
});

test("groupActionItemsBySeverity: fixed order, keeps item order, drops empty", () => {
    const c = loadAppIntoContext();
    const items = [
        { id: "1", severity: "low" }, { id: "2", severity: "high" },
        { id: "3", severity: "low" }, { id: "4", severity: "info" },
    ];
    const g = c.groupActionItemsBySeverity(items);
    assert.deepEqual([...g.map(x => x.severity)], ["high", "low", "info"]);
    assert.deepEqual([...g[1].items.map(i => i.id)], ["1", "3"]);
});

test("performanceTimingNote: past 5 points it names the early base, not timing", () => {
    const c = loadAppIntoContext();
    const t = c.performanceTimingNote({ money_weighted_irr_pct: 8.8, annualised_twr_pct: -7.6 });
    assert.match(t, /early months, when little money was invested/);
    assert.doesNotMatch(t, /during the periods that went up/);
    assert.match(t, /one is positive and the other negative/);
});
