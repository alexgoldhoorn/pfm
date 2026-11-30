// Leave a portfolio out of performance: the quiet "Excludes …" line on the
// Performance card and the Dashboard Return tile, and the left-out part's
// own result. Invented data only. Run: make test-js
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

const base = {
    total_return_pct: 12, total_gain_eur: 100, income_eur: 5, invested_eur: 800, current_value_eur: 900,
    inception_date: "2024-01-10", money_weighted_irr_pct: 8.1,
    period_return_pct: 25, annualised_twr_pct: 7.5, benchmark_return_pct: 20, benchmark_label: "Example World",
};
const excluded = {
    ...base,
    excluded_portfolios: [{ id: 7, name: "Example <Employer>" }],
    excluded_summary: {
        total_gain_eur: -1234.4, inception_date: "2023-05-02",
        money_weighted_irr_pct: -6.25, history_missing_days: 0,
    },
};

test("perfExcludedLineHtml: nothing when no portfolio is left out", () => {
    assert.equal(w.perfExcludedLineHtml(base), "");
    assert.equal(w.perfExcludedLineHtml({ ...base, excluded_portfolios: [] }), "");
    assert.equal(w.perfExcludedLineHtml(null), "");
});

test("perfExcludedLineHtml: names the left-out portfolios, escaped", () => {
    const html = w.perfExcludedLineHtml(excluded);
    assert.match(html, /data-testid="perfExcluded"/);
    assert.match(html, /Excludes Example &lt;Employer&gt; \(left out of returns\)/);
    assert.doesNotMatch(html, /<Employer>/);
    assert.doesNotMatch(html, /its own result/);
    const two = w.perfExcludedLineHtml({ excluded_portfolios: [{ name: "Example A" }, { name: "Example B" }] });
    assert.match(two, /Excludes Example A, Example B/);
});

test("perfExcludedLineHtml: the Dashboard version links to Analytics → Performance", () => {
    const html = w.perfExcludedLineHtml(excluded, { withLink: true });
    assert.match(html, /openAnalyticsTab\('performance'\)/);
    assert.match(html, />its own result</);
});

test("perfExcludedResultHtml: signed gain, start date and money-weighted IRR", () => {
    const html = w.perfExcludedResultHtml(excluded);
    assert.match(html, /data-testid="perfExcludedResult"/);
    assert.match(html, /Example &lt;Employer&gt; \(left out\):/);
    assert.match(html, /text-danger/);
    assert.match(html, /1,234/);
    assert.doesNotMatch(html, /\+[^<]*1,234/);
    assert.match(html, /money-weighted <span class="fw-semibold">[−-]6\.3%<\/span> a year/);
    assert.doesNotMatch(html, /not complete yet/);
    assert.equal(w.perfExcludedResultHtml(base), "");
});

test("perfExcludedResultHtml: no IRR is a dash; missing history is said", () => {
    const html = w.perfExcludedResultHtml({
        ...excluded,
        excluded_summary: { ...excluded.excluded_summary, money_weighted_irr_pct: null, history_missing_days: 3 },
    });
    assert.match(html, /money-weighted —/);
    assert.match(html, /not complete yet \(3 days\)/);
});

test("performanceCardHtml: the Excludes line under the headline, the result in Your money", () => {
    const html = w.performanceCardHtml(excluded, "all", "X", TODAY);
    const market = html.slice(html.indexOf('id="perfMarketHead"'), html.indexOf('id="perfMoneyHead"'));
    const money = html.slice(html.indexOf('id="perfMoneyHead"'));
    assert.match(market, /data-testid="perfExcluded"/);
    assert.match(money, /data-testid="perfExcludedResult"/);
    const plain = w.performanceCardHtml(base, "all", "X", TODAY);
    assert.doesNotMatch(plain, /perfExcluded/);
});

test("dashReturnView: carries the Excludes line with its link, empty otherwise", () => {
    assert.equal(w.dashReturnView(base, "all").excluded, "");
    assert.match(w.dashReturnView(excluded, "all").excluded, /Excludes Example &lt;Employer&gt;.*its own result/);
});

test("portfolio form: the checkbox and its help line are there", () => {
    const html = readFileSync(join(WEB, "index.html"), "utf8");
    assert.match(html, /id="portfolioExcludePerf"/);
    assert.match(html, /Leave out of performance returns/);
    assert.match(html, /For employer shares or other holdings you didn't choose: they stay in net worth and tax, but not in your returns\./);
    assert.match(html, /id="dashReturnExcluded"/);
});
