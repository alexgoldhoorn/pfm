// UX round 5, tiles + Assets + colour rules: the Assets table helpers, the
// budget and loan KPI tiles, the chat selected row and the colour tokens.
// Invented data only. Run: make test-js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAppIntoContext, readFeatures } from "./helpers.mjs";

const w = loadAppIntoContext();
const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f) => readFileSync(join(WEB, f), "utf8");
const text = (html) => html.replace(/<[^>]+>/g, "");
if (!w.METRIC_HELP) w.METRIC_HELP = {};

test("assetListingText: exchange and currency as one phrase, N/A dropped", () => {
    assert.equal(w.assetListingText("Example Exchange", "USD"), "Example Exchange · USD");
    assert.equal(w.assetListingText("N/A", "EUR"), "EUR");
    assert.equal(w.assetListingText("", ""), "");
    assert.equal(w.assetListingText(null, undefined), "");
});

test("assetRowMenuHtml: one named button, research first, links escaped", () => {
    const h = w.assetRowMenuHtml("US0000000001", "Example Corp");
    assert.equal((h.match(/<button[^>]*data-bs-toggle="dropdown"/g) || []).length, 1);
    assert.match(h, /aria-label="Research and links for Example Corp"/);
    assert.match(h, /"strategy":"fixed"/);
    assert.ok(h.indexOf("Research and valuation") < h.indexOf("Yahoo Finance"));
    assert.match(h, /finance\.yahoo\.com\/quote\/US0000000001/);
    assert.match(h, /openResearchModal\(&quot;US0000000001&quot;, &quot;Example Corp&quot;\)/);
    // no symbol: research only, no outside links
    const bare = w.assetRowMenuHtml("", "Example Corp");
    assert.doesNotMatch(bare, /yahoo|simplywall/);
    const evil = w.assetRowMenuHtml('"><b>', "<img src=x>");
    assert.doesNotMatch(evil, /<img|<b>/);
});

test("Assets table: thead keys match the sortable columns, 9 columns", () => {
    const html = read("index.html");
    const table = html.slice(html.indexOf('id="assetsTable"'), html.indexOf("</thead>", html.indexOf('id="assetsTable"')));
    const keys = [...table.matchAll(/data-key="([a-z_]+)"/g)].map((m) => m[1]);
    assert.deepEqual(keys, ["name", "asset_type", "quantity", "avg_price", "current_price", "total_value_eur", "pnl_amount", "pnl_pct"]);
    assert.equal((table.match(/<th\b/g) || []).length, 9);
    assert.doesNotMatch(table, /Exchange|Currency|Links/);
    const pages = read("js/pfm_pages.js");
    const cols = pages.slice(pages.indexOf("table: document.getElementById('assetsTable')"));
    const colKeys = [...cols.slice(0, cols.indexOf("],")).matchAll(/key: '([a-z_]+)'/g)].map((m) => m[1]);
    assert.deepEqual(colKeys, keys);
});

test("Assets filter bar: Refresh and Find tickers have visible words, no info button", () => {
    const html = read("index.html");
    assert.match(html, /id="refreshAssets"[^>]*>\s*<i[^>]*><\/i>Refresh/);
    assert.match(html, /id="resolveTickersBtn"[^>]*>\s*<i[^>]*><\/i>Find tickers/);
    assert.doesNotMatch(html, /btn-outline-info|btn-success\b/);
});

test("Summary tiles: Assets, Budget and Spending use kpi-card anatomy", () => {
    const html = read("index.html");
    for (const id of ["holdingsTotalValue", "holdingsTotalCost", "holdingsTotalPnl", "bgKpiPlanned", "bgKpiActual", "bgKpiVariance", "bgKpiNet", "spSpent", "spIncome", "spTransferred"]) {
        assert.match(html, new RegExp(`class="kpi-value[^"]*" id="${id}"`), id);
    }
    // Assets names match the Dashboard: Invested is the cost basis.
    assert.match(html, />Positions value</);
    assert.match(html, /title="Invested: cost basis[^"]*">Invested</);
    assert.doesNotMatch(html, />Total Value<|>Total Cost<|>Total P\/L</);
});

test("budgetVarianceTile: sign, words and tone", () => {
    const over = w.budgetVarianceTile(-120, "spending");
    assert.equal(over.words, "over plan");
    assert.equal(over.tone, "neg");
    assert.match(over.value, /^−/);
    const under = w.budgetVarianceTile(80, "spending");
    assert.equal(under.words, "under plan");
    assert.equal(under.tone, "pos");
    assert.match(under.value, /^\+/);
    assert.deepEqual([w.budgetVarianceTile(0, "spending").words, w.budgetVarianceTile(0, "spending").tone], ["on plan", ""]);
    assert.equal(w.budgetVarianceTile(-5, "net").words, "worse than plan");
    assert.equal(w.budgetVarianceTile(5, "net").words, "better than plan");
});

test("budgetNetTileHtml: actual as the value, plan and difference in words", () => {
    const t = w.budgetNetTileHtml({ planned_total: -100, actual_total: -300, variance_eur: -200 });
    assert.match(text(t.value), /^−.*300/);
    assert.match(text(t.sub), /^Plan −.*100 · .*200 worse than plan$/);
    assert.match(t.value, /pfm-amt/);
    assert.doesNotMatch(t.value + t.sub, /text-(success|danger)/);
    assert.match(text(w.budgetNetTileHtml({ planned_total: 50, actual_total: 50, variance_eur: 0 }).sub), /· as planned$/);
});

test("loanKpiTileHtml: kpi-card tile, help as the label tooltip, dates kept whole", () => {
    w.METRIC_HELP.exampleHelp = 'Help "quoted"';
    const h = w.loanKpiTileHtml({ label: "Borrowed", value: "€1", sub: "since 2026-01-01", help: "exampleHelp" });
    assert.match(h, /class="card kpi-card h-100"/);
    assert.match(h, /class="kpi-label mb-1" data-bs-toggle="tooltip"[^>]*title="Help &quot;quoted&quot;"/);
    assert.match(h, /<span class="text-nowrap">2026-01-01<\/span>/);
    assert.doesNotMatch(h, /data-tone/);
    assert.doesNotMatch(w.loanKpiTileHtml({ label: "Rate", value: "2%", sub: "" }), /tooltip/);
});

test("Colour rules: loan pair tokens, cash neutral, no stray hex fallback", () => {
    const css = read("css/styles.css");
    assert.match(css, /--viz-principal: var\(--viz-1\)/);
    assert.match(css, /--viz-interest: var\(--viz-neutral\)/);
    const an = read("js/pfm_analytics.js");
    assert.doesNotMatch(an, /label: 'Interest'[^\n]*viz-2/);
    assert.match(an, /fill:\$\{vizTypeColor\('cash'\)\}/);
    const html = read("index.html");
    assert.match(html, /background:var\(--viz-neutral\);" aria-hidden="true"><\/span> Cash/);
    const feat = readFeatures();
    assert.doesNotMatch(feat, /#dc2626/);
    assert.match(feat, /key: 'cash_eur', label: 'Cash', color: '--viz-neutral'/);
    assert.doesNotMatch(feat, /bg-success text-white/);
});

test("Chat: the open thread is a tinted selected row; web search says On or Off", () => {
    assert.equal(w.chatThreadRowClass(true), "pfm-row-selected");
    assert.equal(w.chatThreadRowClass(false), "");
    assert.equal(w.webSearchStateLabel(true), "On");
    assert.equal(w.webSearchStateLabel(false), "Off");
    assert.match(read("index.html"), /id="chatWebSearchState">Off</);
});
