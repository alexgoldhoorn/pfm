// UX round 7, wide + defects + copy: the one minus rule, the KPI row class,
// loan time left on a phone, budget % cap, risk tile grid, the two stress
// tests, the balance-sheet sign, the Assets Value column, chart text sizes
// and the List First toggles. Invented data only. Run: make test-js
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
const JS = ["js/pfm_core.js", "js/pfm_pages.js", "js/pfm_analytics.js", ...FEATURE_FILES.map((f) => `js/${f}`)];

test("pfmTrueMinus: the sign becomes U+2212 in front of the currency", () => {
    assert.equal(w.pfmTrueMinus("-€1,234.50"), "−€1,234.50");
    assert.equal(w.pfmTrueMinus("€ -1.234,50"), "−€ 1.234,50");
    assert.equal(w.pfmTrueMinus("-1.234,50 €"), "−1.234,50 €");
    assert.equal(w.pfmTrueMinus("€1,234.50"), "€1,234.50");
    assert.equal(w.pfmTrueMinus("−€5"), "−€5");
    // a hyphen after the first digit is not a sign
    assert.equal(w.pfmTrueMinus("2026-11-29"), "2026-11-29");
});

test("Fmt.money: negative amounts use the true minus, positive ones unchanged", () => {
    assert.equal(w.Fmt.money(-1234.5, "EUR"), "−€1,234.50");
    assert.equal(w.Fmt.money(-12, "USD", 0), "−$12");
    assert.equal(w.Fmt.money(-3, "USDT", 0), "−3 USDT");
    assert.equal(w.Fmt.money(1234.5, "EUR"), "€1,234.50");
    assert.doesNotMatch(w.Fmt.money(-1, "EUR"), /-/);
});

test("compact euro figures: sign first, never '€-1.0M'", () => {
    assert.equal(w.fmtEurShortSigned(-1000000), "−€1.0M");
    assert.equal(w.fmtEurShortSigned(180000), "€180k");
    assert.equal(w.fmtEurShortSigned(-35000), "−€35k");
    assert.equal(w.fmtEurShortSigned(-400), "−€400");
    assert.equal(w.fmtEurShortSigned(0), "€0");
    assert.equal(w.fmtEurTick(-1000000, 500000), "−€1.0M");
    assert.equal(w.fmtEurTick(152500, 2500), "€152.5k");
    assert.equal(w.fmtEurTick(-500, 250), "−€500");
});

test("no hand-built '€' + number strings left in the compact formatters", () => {
    for (const f of JS) {
        const hits = read(f).split("\n").filter((l) => /'€' \+ \(?[a-z]/.test(l));
        assert.deepEqual(hits, [], `${f} builds a euro string by hand`);
    }
});

test("budgetVariancePctText: the caps mirror each other and never read as an arrow", () => {
    assert.equal(w.budgetVariancePctText(5000, 100), "> 999%");
    assert.equal(w.budgetVariancePctText(-5000, 100), "< −999%");
    assert.equal(w.budgetVariancePctText(-4, 100), "−4.0%");
    assert.doesNotMatch(w.budgetVariancePctText(-5000, 100), /<-|<−/);
});

test("loanTimeLeftText compact form and the Time left tile on a phone", () => {
    assert.equal(w.loanTimeLeftText(333, { compact: true }), "27 y 9 mo");
    assert.equal(w.loanTimeLeftText(8, { compact: true }), "8 mo");
    assert.equal(w.loanTimeLeftText(24, { compact: true }), "2 y");
    assert.equal(w.loanTimeLeftText(0, { compact: true }), "Paid off");
    assert.equal(w.loanTimeLeftText(333), "27 years 9 months");
    const html = w.loanKpiTileHtml({ label: "Time left", value: "27 years 9 months", valueShort: "27 y 9 mo", sub: "ends 2054-08-01" });
    assert.match(html, /<span class="d-none d-sm-inline">27 years 9 months<\/span><span class="d-sm-none">27 y 9 mo<\/span>/);
    // a tile without a short form is unchanged
    assert.match(w.loanKpiTileHtml({ label: "Rate", value: "2.00%", sub: "" }), /<div class="kpi-value">2.00%<\/div>/);
});

test("riskTileColClass: nine tiles fill 3x3, and two a row on a phone with the first full", () => {
    assert.equal(w.riskTileColClass(0, 9), "col col-12 col-md-4");
    assert.equal(w.riskTileColClass(1, 9), "col");
    assert.equal(w.riskTileColClass(0, 8), "col");
    const src = read("js/pfm_analytics.js");
    assert.match(src, /row g-3 row-cols-2 row-cols-md-3 pfm-metric-row/);
    assert.doesNotMatch(src, /Volatility \(ann\.\)/);
});

test("stressByTypeRows: holdings summed per type, largest loss first", () => {
    const rows = w.stressByTypeRows([
        { asset_type: "etf", current_value_eur: 1000, stressed_value_eur: 600, loss_eur: -400 },
        { asset_type: "bond", current_value_eur: 500, stressed_value_eur: 475, loss_eur: -25 },
        { asset_type: "etf", current_value_eur: 1000, stressed_value_eur: 500, loss_eur: -500 },
    ]);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].asset_type, "etf");
    assert.equal(rows[0].value, 2000);
    assert.equal(rows[0].loss, -900);
    assert.equal(rows[0].pct, -45);
    assert.equal(rows[1].asset_type, "bond");
    assert.equal(w.stressByTypeRows([]).length, 0);
    const html = w.stressResultsHtml({ assets: [{ symbol: "EX1", name: "Example Corp", asset_type: "stock", current_value_eur: 100, stressed_value_eur: 60, loss_eur: -40, historical_return_pct: -40 }], total_loss_eur: -40, total_loss_pct: -40 });
    assert.match(html, /pfm-stress-split/);
    assert.match(html, /By asset type/);
    assert.match(html, /−40\.0%/);
    assert.match(html, /pfm-kpi-row/);
});

test("the two stress tests say which question each answers and link to each other", () => {
    const html = read("index.html");
    assert.match(html, />Instant shock </);
    assert.match(html, />Historical replay</);
    assert.doesNotMatch(html, /Historical stress test</);
    // UX round 9: both live in the Stress tests tab; each link scrolls to the other.
    assert.match(html, /scrollIntoView\(\{block:'start'\}\)">Historical replay<\/a> below/);
    assert.match(read("js/pfm_analytics.js"), /scrollIntoView\(\{block:'start'\}\)">Instant shock<\/a> above/);
    const pane = html.slice(html.indexOf('id="anPaneStress"'), html.indexOf("<!-- /#anPaneStress -->"));
    assert.ok(pane.indexOf('id="anStressShockCard"') > 0 && pane.indexOf('id="anStressShockCard"') < pane.indexOf('id="anStressReplayCard"'));
});

test("balance sheet: what is owed is negative in the group, its lines, the total and the tile", () => {
    const sheet = {
        groups: [
            { key: "cash", label: "Cash", total_eur: 500, lines: [{ label: "Example Bank", amount_eur: 500, source: "manual", edit: {} }] },
            { key: "liabilities", label: "Liabilities", total_eur: 1500, lines: [{ label: "Example Loan", amount_eur: 1500, source: "loan_schedule", edit: {} }] },
        ],
    };
    const rows = text(w.renderBalanceSheetRows(sheet));
    assert.match(rows, /Liabilities\s*−€1,500/);
    assert.match(rows, /Example Loan.*−€1,500/);
    assert.match(rows, /Cash\s*€500/);
    assert.match(text(w.renderBalanceSheetTotals({ assets_eur: 500, liabilities_eur: 1500, net_worth_eur: -1000 })), /Total liabilities\s*−€1,500/);
    assert.match(text(w.nwKpiRowHtml({ liabilities_eur: 1500 }, "2026-11-01")), /Liabilities\s*−€1,500/);
    assert.doesNotMatch(text(w.nwKpiRowHtml({ liabilities_eur: 0 }, "2026-11-01")), /−€0/);
});

test("assetValueCellHtml: the EUR value the column sorts by, own currency under it", () => {
    const usd = w.assetValueCellHtml({ currency: "USD", total_value: 1200, total_value_eur: 1100 });
    assert.match(usd, /€1,100</);
    assert.match(usd, /small text-muted[^>]*><span class="pfm-amt">\$1,200</);
    const eur = w.assetValueCellHtml({ currency: "EUR", total_value: 50, total_value_eur: 50 });
    assert.equal(text(eur), "€50");
    // no EUR value from the API: the own-currency figure, not a blank
    assert.match(w.assetValueCellHtml({ currency: "GBP", total_value: 10 }), /£10</);
    // Cents Rule: a position's gain/loss in whole units, signed.
    assert.equal(w.assetGainText(12.6, "EUR"), "+€13");
    assert.equal(w.assetGainText(-1234.4, "EUR"), "−€1,234");
    assert.equal(w.assetGainText(0.2, "EUR"), "€0");
    assert.equal(w.assetGainText(null, "EUR"), "—");
});

test("every KPI tile row carries the shared .pfm-kpi-row class", () => {
    const html = read("index.html");
    // each .row that directly holds a .kpi-card column
    const rows = [...html.matchAll(/<div class="row ([^"]*)"[^>]*>\s*(?:<!--[\s\S]*?-->\s*)?<div class="col[^"]*">\s*<div class="card kpi-card/g)];
    assert.ok(rows.length >= 7, `found ${rows.length} KPI rows`);
    for (const m of rows) assert.match(m[1], /pfm-kpi-row/, `row "${m[1]}" lacks pfm-kpi-row`);
    assert.match(html, /id="lmCards"/);
    assert.match(html, /row-cols-xl-4 pfm-kpi-row" id="lmCards"/);
    const css = read("css/styles.css");
    assert.match(css, /\.pfm-kpi-row\[class\*="row-cols-"\]:not\(:has\(> \* > \.kpi-card-lead\)\) \{\s*max-width: calc\(var\(--pfm-kpi-n, 4\) \* \(21rem/);
    assert.match(css, /\.pfm-kpi-row:has\(> \* > \.kpi-card-lead\) > :has\(> \.kpi-card-lead\) \{ flex-grow: 1\.4; max-width: 28rem; \}/);
    assert.doesNotMatch(css, /\.dash-kpis > \.col \{/);
});

test("KPI labels carry no bracketed qualifier or year", () => {
    const html = read("index.html");
    const labels = [...html.matchAll(/class="kpi-label[^"]*"[^>]*>([^<]*)</g)].map((m) => m[1]);
    for (const l of labels) assert.doesNotMatch(l, /\(|\b20\d\d\b/, `label "${l}"`);
    const tiles = w.taxYearKpiTiles({ realised_gain_eur: 1, dividend_income_eur: 1, interest_income_eur: 1 }, 2026).join("");
    for (const m of tiles.matchAll(/class="kpi-label[^"]*"[^>]*>([^<]*)</g)) assert.doesNotMatch(m[1], /\(|20\d\d/);
});

test("Net Worth › Manage cash flow figures are compact KPI tiles, not shadowed cards", () => {
    const html = read("index.html");
    const cf = html.slice(html.indexOf("<!-- Monthly Cash Flow section -->"), html.indexOf("<!-- Entries table -->", html.indexOf("<!-- Monthly Cash Flow section -->")));
    assert.equal((cf.match(/kpi-card pfm-kpi-compact/g) || []).length, 8);
    assert.doesNotMatch(cf, /<div class="card h-100">/);
});

test("SVG chart text is never under 11px", () => {
    for (const f of JS) {
        const small = [...read(f).matchAll(/font-size="(\d+(?:\.\d+)?)"/g)].filter((m) => Number(m[1]) < 11);
        assert.deepEqual(small.map((m) => m[0]), [], `${f} draws chart text under 11px`);
    }
    assert.match(read("js/pfm_core.js"), /Chart\.defaults\.font\.size = 12;/);
});

test("the retirement chart takes its drawn height (no fixed 260px box)", () => {
    assert.doesNotMatch(read("index.html"), /id="nwRetirementChart"[^>]*height="260"/);
    assert.match(read("js/pfm_analytics.js"), /svg\.setAttribute\('height', String\(H\)\)/);
});

test("List First: Goals and Loans rate history forms wait behind outline toggles", () => {
    const html = read("index.html");
    assert.match(html, /id="goalAddToggle" data-bs-toggle="collapse" data-bs-target="#goalAddWrap"/);
    assert.match(html, /<div class="collapse" id="goalAddWrap">/);
    assert.match(html, /id="lmPeriodToggle" data-bs-toggle="collapse" data-bs-target="#lmPeriodWrap"/);
    assert.match(html, /<div class="collapse" id="lmPeriodWrap">\s*<form id="lmPeriodForm"/);
    // editing a period opens its form
    assert.match(read("js/pfm_analytics.js"), /nwOpenDisclosure\('lmPeriodWrap'/);
});

test("Budget: Active is a status chip, not a disabled button", () => {
    assert.match(read("index.html"), /id="bgActiveChip"[^>]*>.*Active<\/span>/);
    const src = readFeatures();
    assert.doesNotMatch(src, /'<i class="bi bi-star-fill me-1"><\/i>Active'/);
});

test("date cells in tables never wrap", () => {
    assert.match(read("css/styles.css"), /td\.pfm-date \{ white-space: nowrap; \}/);
    for (const f of JS) {
        const bare = read(f).split("\n").filter((l) => /<td[^>]*>\$\{(?:esc\()?Fmt\.date\([a-z_.]+\)\)?\}<\/td>/.test(l))
            .flatMap((l) => l.match(/<td[^>]*>\$\{(?:esc\()?Fmt\.date\([a-z_.]+\)\)?\}<\/td>/g))
            .filter((cell) => !/pfm-date|text-nowrap/.test(cell));
        assert.deepEqual(bare, [], `${f} has a date cell that can wrap`);
    }
});

test("styles.css: no section header text outside a comment", () => {
    const src = read("css/styles.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const stray = src.split("\n").filter((l) => /====|\*\//.test(l));
    assert.deepEqual(stray, [], "a section header lost its /* opener, so the next rule is dropped");
});
