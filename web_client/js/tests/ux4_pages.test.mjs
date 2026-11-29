// UX round 4, off-system pages: correlation heatmap helpers (Analytics →
// Risk) and the Wealth Simulator result-tile tones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();

const corr = {
    symbols: ["US0000000001", "LU0000000001", "ES0000000001"],
    names: ["Example Corp", "EXAMPLE WORLD EQUITY INDEX FUND EUR ACC", ""],
    weights: [10, 70, 20],
    matrix: [
        [1, 0.5, -0.3],
        [0.5, 1, 0.9],
        [-0.3, 0.9, 1],
    ],
};

test("corrShortName: drops fund noise, keeps the stored case, falls back to the symbol", () => {
    assert.equal(win.corrShortName("EXAMPLE WORLD EQUITY INDEX FUND EUR ACC", "LU0000000001"), "EXAMPLE WORLD EQUITY");
    assert.equal(win.corrShortName("EXMPL Holding", "X"), "EXMPL Holding");
    assert.equal(win.corrShortName("Example Global Bond UCITS ETF (Dist)", "X"), "Example Global Bond");
    assert.equal(win.corrShortName("", "ES0000000001"), "ES0000000001");
    const long = win.corrShortName("Example Very Long Developed Markets Name", "X", 18);
    assert.equal(long.length, 18);
    assert.ok(long.endsWith("…"));
});

test("corrTopN: largest by weight first, sub-matrix follows the order", () => {
    const m = win.corrTopN(corr, 2);
    assert.deepEqual(m.items.map(i => i.symbol), ["LU0000000001", "ES0000000001"]);
    assert.deepEqual(JSON.parse(JSON.stringify(m.matrix)), [[1, 0.9], [0.9, 1]]);
    assert.equal(m.omitted, 1);
});

test("corrTopN: without weights keeps the API order", () => {
    const m = win.corrTopN({ ...corr, weights: undefined }, 2);
    assert.deepEqual(m.items.map(i => i.symbol), ["US0000000001", "LU0000000001"]);
});

test("corrWeightsFromHoldings: shares of value by symbol, null without a match", () => {
    const w = win.corrWeightsFromHoldings(["A", "B"], [{ symbol: "A", total_value_eur: 30 }, { symbol: "B", total_value_eur: 10 }, { symbol: "A", total_value_eur: 10 }]);
    assert.deepEqual(JSON.parse(JSON.stringify(w)), [80, 20]);
    assert.equal(win.corrWeightsFromHoldings(["Z"], [{ symbol: "A", total_value_eur: 1 }]), null);
});

test("corrStep / corrWord / corrFmt: diverging bands with a neutral middle", () => {
    assert.equal(win.corrStep(0.1), 0);
    assert.equal(win.corrStep(-0.15), 0);
    assert.equal(win.corrStep(0.45), 2);
    assert.equal(win.corrStep(-0.85), -4);
    assert.equal(win.corrStep(1), 4);
    assert.equal(win.corrWord(0.05), "little or no correlation");
    assert.equal(win.corrWord(0.7), "strong positive");
    assert.equal(win.corrWord(-0.5), "moderate negative");
    assert.equal(win.corrFmt(-0.304), "−0.30");
    assert.equal(win.corrFmt(-0.001), "0.00");
});

test("corrExtremePairs: highest and lowest off-diagonal pairs, no overlap", () => {
    const { high, low } = win.corrExtremePairs(win.corrTopN(corr), 1);
    assert.equal(high[0].v, 0.9);
    assert.equal(low[0].v, -0.3);
});

test("corrHeatmapHtml: a table with names (not ISINs) as headers, values in cells, focusable", () => {
    const html = win.corrHeatmapHtml(win.corrTopN(corr));
    assert.match(html, /<table class="pfm-corr">/);
    assert.match(html, /<caption class="visually-hidden">/);
    assert.match(html, /<th scope="col"[^>]*title="Example World Equity Index Fund EUR Acc · LU0000000001|<th scope="col"[^>]*title="EXAMPLE WORLD EQUITY INDEX FUND EUR ACC · LU0000000001"/);
    assert.match(html, /<span class="pfm-corr-lbl">EXAMPLE WORLD EQUITY<\/span>/);
    assert.ok(!/pfm-corr-lbl">LU0000000001/.test(html));
    assert.match(html, /data-s="4"[^>]*aria-label="EXAMPLE WORLD EQUITY and ES0000000001: 0\.90, very strong positive"/);
    assert.match(html, />−0\.30</);
    // One roving tab stop.
    assert.equal((html.match(/tabindex="0"/g) || []).length, 1);
    // No hard-coded colours: the scale comes from CSS tokens.
    assert.ok(!/rgba?\(|#[0-9a-f]{3,6}\b/i.test(html));
});

test("corrHeatmapHtml: past the phone count, rows and columns are marked to hide", () => {
    const n = 8;
    const d = {
        symbols: Array.from({ length: n }, (_, i) => `S${i}`),
        names: Array.from({ length: n }, (_, i) => `Name ${i}`),
        matrix: Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0.1))),
    };
    const html = win.corrHeatmapHtml(win.corrTopN(d));
    assert.equal((html.match(/<tr class="pfm-corr-x">/g) || []).length, 2);
    assert.match(win.corrLegendHtml(), /Move together/);
});

test("forecastTileTones: neutral tiles, tone only on signed figures", () => {
    const t = win.forecastTileTones({ netWorth: 100, netWorthLow: -5, netWorthHigh: 200 }, 50);
    assert.equal(t.fcSumNetWorthCard, "");
    assert.equal(t.fcSumLowCard, "neg");
    assert.equal(t.fcSumHighCard, "");
    assert.equal(t.fcSumGainsCard, "pos");
    assert.equal(win.forecastTileTones({ netWorth: 1, netWorthLow: 1, netWorthHigh: 1 }, 0).fcSumGainsCard, "");
});
