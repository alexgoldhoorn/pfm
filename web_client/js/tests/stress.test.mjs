// Pure helper behind the Stress test card.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();

const result = {
    loss_eur: 3000, loss_pct_of_portfolio: 30, net_worth_before_eur: 50000, net_worth_after_eur: 47000,
    by_asset_type: [{ asset_type: "etf", value_eur: 10000, loss_eur: 3000, loss_pct: 30 }],
    top_losers: [{ symbol: "AAA", name: "Alpha <Corp>", value_eur: 6000, loss_eur: 1800, loss_pct: 30 }],
    assumed_equity: ["FND1"],
    retirement_after: {
        scenarios_before: [{ retirement_age: 62, verdict: "on_track", lasts_until_age: 95 }],
        scenarios_after: [{ retirement_age: 62, verdict: "at_risk", lasts_until_age: 80 }],
    },
};

test("stressSummaryHtml: loss in red, net worth before and after", () => {
    const html = win.stressSummaryHtml(result);
    assert.match(html, /text-danger/);
    assert.match(html, /Net worth/);
    assert.match(html, /30[.,]0%/);
});

test("stressSummaryHtml: by-type table, losers escaped, assumed equity note", () => {
    const html = win.stressSummaryHtml(result);
    assert.match(html, /By asset type/);
    // Asset types read as words with their chart colour, never the raw enum.
    assert.match(html, /ETF<\/span><\/td>/);
    assert.ok(!html.includes(">etf<"));
    assert.ok(!html.includes("<Corp>"));
    assert.match(html, /Alpha &lt;Corp&gt;/);
    assert.match(html, /Assumed to be all equity[^<]*FND1/);
});

test("stressSummaryHtml: retirement verdict before and after, as chips", () => {
    const html = win.stressSummaryHtml(result);
    assert.match(html, /pfm-chip-good">On track<\/span> before the drop, <span[^>]*pfm-chip-bad">At risk<\/span> after it/);
    assert.match(html, /Money lasts until 80 instead of 95/);
});

test("stressRetirementHtml: an unchanged verdict reads 'still', not 'at risk → at risk'", () => {
    const html = win.stressRetirementHtml({
        scenarios_before: [{ retirement_age: 65, verdict: "at_risk", lasts_until_age: 74 }],
        scenarios_after: [{ retirement_age: 65, verdict: "at_risk", lasts_until_age: 69 }],
    });
    assert.match(html, /Retirement at 65: still <span[^>]*>At risk<\/span> after the drop\./);
    assert.ok(!html.includes("→"));
    assert.match(html, /until 69 instead of 74/);
    assert.equal(win.stressRetirementHtml(null), "");
});

test("stressSummaryHtml: top losers put the name first and the symbol muted", () => {
    const html = win.stressSummaryHtml(result);
    assert.match(html, /Alpha &lt;Corp&gt; <span class="small text-muted">AAA<\/span>/);
    assert.ok(!/<strong>AAA<\/strong>/.test(html));
});

test("stressSummaryHtml: a zero loss is not red", () => {
    const html = win.stressSummaryHtml({ by_asset_type: [{ asset_type: "bond", value_eur: 100, loss_eur: 0, loss_pct: 0 }] });
    assert.match(html, /Bond/);
    assert.ok(!/text-danger">[^<]*<span class="pfm-amt">[^<]*0<\/span><\/td>/.test(html.split("By asset type")[1]));
});

test("stressResultsHtml: neutral tiles, tone on the loss, name before symbol, no tinted cells", () => {
    const html = win.stressResultsHtml({
        portfolio_current_value_eur: 1000, portfolio_stressed_value_eur: 600, total_loss_eur: -400, total_loss_pct: -40,
        assets: [{ symbol: "US0000000001", name: "Example Corp", current_value_eur: 1000, historical_return_pct: -40, stressed_value_eur: 600, loss_eur: -400, data_source: "fallback" }],
    });
    assert.match(html, /kpi-card[^"]*" data-tone="neg"/);
    assert.ok(!html.includes("rgba("));
    assert.ok(!html.includes("border rounded p-3"));
    assert.match(html, /Example Corp <span class="small text-muted">US0000000001<\/span>/);
    assert.match(html, /<sup>\*<\/sup>/);
    assert.doesNotThrow(() => win.stressResultsHtml({}));
});

test("stressSummaryHtml: no retirement line when absent, tolerates empty", () => {
    const html = win.stressSummaryHtml({ ...result, retirement_after: null, assumed_equity: [] });
    assert.ok(!html.includes("Retirement"));
    assert.ok(!html.includes("Assumed"));
    assert.doesNotThrow(() => win.stressSummaryHtml({}));
});
