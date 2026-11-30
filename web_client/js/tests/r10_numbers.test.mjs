// Round 10, numbers: goals verdicts from their own projection, one savings
// source for Goals and the Wealth Simulator, the retirement savings line,
// and the attribution header named for what it measures.
// Invented data only. Run: make test-js
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const w = loadAppIntoContext();
const plain = o => JSON.parse(JSON.stringify(o));

test("goalsVerdictSummary: each goal counts its own status, not the retirement verdict", () => {
    const goals = [
        { id: 1, name: "Retirement (Example)", status: "on_track" },
        { id: 2, name: "Early retirement", status: "on_track" },
    ];
    const s = w.goalsVerdictSummary({ total: 2, on_track: 2 }, goals, () => null);
    assert.equal(s.on_track, 2);
    assert.equal(s.at_risk, 0);
});

test("goalRetirementContextHtml: the plan's verdict is a labelled context line", () => {
    const r = { status: "insufficient_data", reason: "No imported months yet" };
    const html = w.goalRetirementContextHtml(r);
    assert.match(html, /data-testid="goalRetireContext"/);
    assert.match(html, /Retirement plan \(Net Worth page, its own model/);
    assert.equal(w.goalRetirementContextHtml(null), "");
});

test("goalSuggestedMonthly: the simulator's measured savings first, then the cash flow", () => {
    assert.equal(w.goalSuggestedMonthly({ params: { stocks_contribution_monthly: 812.4 } }, { net_monthly_eur: 300 }), 812);
    assert.equal(w.goalSuggestedMonthly({ params: { stocks_contribution_monthly: null } }, { net_monthly_eur: 300.6 }), 301);
    assert.equal(w.goalSuggestedMonthly(null, { net_monthly_eur: -50 }), 0);
    assert.equal(w.goalSuggestedMonthly(null, null), 0);
});

test("forecastAutoFill: an empty monthly contribution takes the measured savings", () => {
    const prefill = {
        params: { stocks_contribution_monthly: 900, cash_amount: 0 },
        sources: { stocks_contribution_monthly: "Bank imports: average net savings over 6 complete months" },
    };
    const f = plain(w.forecastAutoFill({ fcStocksContribution: "0" }, prefill));
    assert.equal(f.values.fcStocksContribution, "900");
    assert.match(f.lines.join(" "), /Monthly contribution €900 \(Bank imports/);
    // A typed figure is never replaced; a 0 from the data fills nothing.
    assert.ok(!("fcStocksContribution" in plain(w.forecastAutoFill({ fcStocksContribution: "250" }, prefill)).values));
    const zero = { params: { stocks_contribution_monthly: 0 }, sources: {} };
    assert.ok(!("fcStocksContribution" in plain(w.forecastAutoFill({ fcStocksContribution: "" }, zero)).values));
});

test("retirementSavingsLineHtml: names the savings and the categories left out", () => {
    const html = w.retirementSavingsLineHtml({ savings_now_yearly_eur: 12000, savings_excluded: ["Invest", "House purchase", "Building"] });
    assert.match(html, /Savings until retirement: <span class="pfm-amt">€1,000<\/span>\/month/);
    assert.match(html, /Invest, House purchase, Building are not counted as spending/);
    assert.equal(w.retirementSavingsLineHtml({}), "");
});

test("attributionHtml: the header % is the gain on start value, not a YTD return", () => {
    const d = {
        totals: { gain_eur: 120, return_pct: 3.5, start_value_eur: 1000, end_value_eur: 1200, income_eur: 5 },
        period: { start: "2026-01-01", end: "2026-11-29" },
        by_asset: [{ symbol: "EXMP", name: "Example Corp", gain_eur: 120, priced: true }],
        top_contributors: [], top_detractors: [], by_type: [], by_portfolio: [],
    };
    const html = w.attributionHtml(d);
    assert.match(html, /data-testid="attrReturn"[^>]*>\+3\.50%<\/span><span class="small text-muted ms-1">gain on start value</);
    assert.doesNotMatch(html, /YTD return/);
});
