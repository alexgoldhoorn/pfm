// UX round 4, truth and navigation: the Dashboard history split, the
// Performance card's since-funded lead, page addresses (history and deep
// links), the palette's no-match case and the page headings. Invented data only.
// Run: make test-js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAppIntoContext } from "./helpers.mjs";

const w = loadAppIntoContext();
const plain = (v) => JSON.parse(JSON.stringify(v));
const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f) => readFileSync(join(WEB, f), "utf8");
if (!w.METRIC_HELP) w.METRIC_HELP = {};

// ── Dashboard history: value change = money in + market ───────────────────

test("historyValueSplit: the market part is the change minus net money in", () => {
    assert.deepEqual(plain(w.historyValueSplit(1000, 1600, 400)), { change: 600, added: 400, market: 200 });
    // Money taken out: the market part is larger than the change.
    assert.deepEqual(plain(w.historyValueSplit(1000, 900, -300)), { change: -100, added: -300, market: 200 });
    // A fall despite deposits.
    assert.deepEqual(plain(w.historyValueSplit(1000, 1100, 250)), { change: 100, added: 250, market: -150 });
    // Contributions unknown: no market figure is made up.
    assert.deepEqual(plain(w.historyValueSplit(1000, 1600, null)), { change: 600, added: null, market: null });
    assert.equal(w.historyValueSplit(undefined, 1600, 1), null);
});

test("historyValueSplitHtml: words and signs carry the direction; only the market part is toned", () => {
    const up = w.historyValueSplitHtml(w.historyValueSplit(1000, 1600, 400));
    assert.match(up, /Value \+/);
    assert.match(up, /you added /);
    assert.match(up, /the market <span class="pfm-tone fw-semibold" data-tone="pos">\+/);
    assert.equal((up.match(/data-tone/g) || []).length, 1);
    // No gain/loss colour classes anywhere in the line.
    assert.ok(!/text-success|text-danger|--viz-good|--viz-bad/.test(up));

    const out = w.historyValueSplitHtml(w.historyValueSplit(1000, 900, -300));
    assert.match(out, /Value −/);
    assert.match(out, /you took out /);

    const down = w.historyValueSplitHtml(w.historyValueSplit(1000, 1100, 250));
    assert.match(down, /data-tone="neg">−/);

    const flat = w.historyValueSplitHtml(w.historyValueSplit(1000, 1100, 100));
    assert.ok(!/data-tone/.test(flat));

    const loading = w.historyValueSplitHtml(w.historyValueSplit(1000, 1600, null), "loading");
    assert.match(loading, /Value \+/);
    assert.ok(!/market|data-tone/.test(loading));
    assert.match(w.historyValueSplitHtml(w.historyValueSplit(1, 2, null), "error"), /not available/);
});

// ── Performance card: since-funded lead when the all-time TWR misleads ──────

const perfBase = {
    total_return_pct: 12, total_gain_eur: 100, income_eur: 5, invested_eur: 800, current_value_eur: 900,
    inception_date: "2024-01-10", funded_since: "2024-09-01",
    period_return_pct: -4.5, annualised_twr_pct: -1.8, benchmark_return_pct: 30, benchmark_label: "Example World",
    funded_twr_pct: 21.4, funded_twr_annualised_pct: 9.6, funded_benchmark_return_pct: 18.2,
    money_weighted_irr_pct: 8.1,
};

test("performanceLeadsWithFunded: All, flagged and funded well after inception", () => {
    assert.equal(w.performanceLeadsWithFunded(perfBase, "all"), true);
    assert.equal(w.performanceLeadsWithFunded(perfBase, "ytd"), false);
    // Not flagged (IRR and TWR agree): no change of lead.
    assert.equal(w.performanceLeadsWithFunded({ ...perfBase, annualised_twr_pct: 7.5 }, "all"), false);
    // Funded within 60 days of inception.
    assert.equal(w.performanceLeadsWithFunded({ ...perfBase, funded_since: "2024-02-20" }, "all"), false);
    assert.equal(w.performanceLeadsWithFunded({ ...perfBase, funded_twr_pct: null }, "all"), false);
});

test("performanceCardHtml: leads with since-funded, keeps all-time as a labelled second line", () => {
    const html = w.performanceCardHtml(perfBase, "all", "X");
    assert.match(html, /against the market, since [^,]+ \(when most of the money arrived\), time-weighted/);
    // Lead figures are the funded ones, difference included.
    const lead = html.slice(html.indexOf('id="perfMarketHead"'), html.indexOf("perfAllTimeLine"));
    assert.match(lead, /\+21\.40%/);
    assert.match(lead, /\+9\.6% a year/);
    assert.match(lead, /\+18\.20%/);
    assert.match(lead, /\+3\.20 pts/);
    assert.match(lead, /ahead of the benchmark/);
    // All-time stays visible, labelled, with its own benchmark and difference.
    assert.match(html, /All-time \(incl\. the small early months\): you <span class="fw-semibold">−4\.50%<\/span> \(−1\.8% a year\), benchmark <span class="fw-semibold">\+30\.00%<\/span>, −34\.50 pts behind it\./);
    // The plain funded line is not repeated under a funded lead.
    assert.ok(!/perfFundedLine/.test(html));
    assert.match(html, /The market comparison starts on/);
});

test("performanceCardHtml: unflagged All keeps the all-time lead and the funded line", () => {
    const d = { ...perfBase, annualised_twr_pct: 7.5, period_return_pct: 25 };
    const html = w.performanceCardHtml(d, "all", "X");
    assert.match(html, /against the market, All-Time, time-weighted/);
    assert.match(html, /perfFundedLine/);
    assert.ok(!/perfAllTimeLine/.test(html));
});

// ── Page addresses ──────────────────────────────────────────────────────────

test("parseLaunchParams: reads a tab pane id, rejects anything selector-unsafe", () => {
    assert.deepEqual(plain(w.parseLaunchParams("?page=analytics&tab=anPaneRisk")), { page: "analytics", shared: null, tab: "anPaneRisk" });
    assert.equal(w.parseLaunchParams('?page=analytics&tab=a"],x').tab, null);
    assert.equal(w.parseLaunchParams("?page=analytics&tab=#anPaneRisk").tab, null);
    assert.equal(w.parseLaunchParams("?page=analytics&tab=").tab, null);
});

test("pageUrl: ?page= with an optional tab, the same form as the manifest shortcuts", () => {
    assert.equal(w.pageUrl("spending", null, "/"), "/?page=spending");
    assert.equal(w.pageUrl("analytics", "anPaneRisk", "/index.html"), "/index.html?page=analytics&tab=anPaneRisk");
    assert.equal(w.pageUrl("analytics", "bad tab", "/"), "/?page=analytics");
    // Round trip through the launch parser.
    const url = w.pageUrl("networth", "nwPaneManage", "/");
    assert.deepEqual(plain(w.parseLaunchParams(url.slice(url.indexOf("?")))), { page: "networth", shared: null, tab: "nwPaneManage" });
    const manifest = JSON.parse(read("manifest.json"));
    for (const s of manifest.shortcuts) {
        const page = w.parseLaunchParams(s.url.slice(s.url.indexOf("?"))).page;
        assert.equal(w.pageUrl(page, null, "/"), s.url.startsWith("/") ? s.url : "/" + s.url);
    }
});

test("pageHistoryMode: push a new page, never a duplicate; explicit modes win", () => {
    assert.equal(w.pageHistoryMode("dashboard", "spending"), "push");
    assert.equal(w.pageHistoryMode(null, "spending"), "push");
    assert.equal(w.pageHistoryMode("spending", "spending"), "none");
    assert.equal(w.pageHistoryMode("spending", "spending", "push"), "none");
    assert.equal(w.pageHistoryMode(null, "dashboard", "replace"), "replace");
    assert.equal(w.pageHistoryMode("dashboard", "spending", "none"), "none");
});

// ── Command palette: a typo never preselects Ask AI ─────────────────────────

test("pfmPaletteResults: no match leaves nothing active; Ask AI only by choice", () => {
    const none = w.pfmPaletteResults([], "netwrth zz");
    assert.equal(none.noMatch, true);
    assert.equal(none.active, -1);
    assert.equal(none.results.length, 1);
    assert.equal(none.results[0].kind, "ask");

    const some = w.pfmPaletteResults([{ id: "page:networth", kind: "page", title: "Net Worth" }], "net");
    assert.equal(some.noMatch, false);
    assert.equal(some.active, 0);
    assert.equal(some.results[0].id, "page:networth");
    assert.equal(some.results[some.results.length - 1].kind, "ask");

    // Under three letters there is no Ask AI at all.
    const short = w.pfmPaletteResults([], "zq");
    assert.equal(short.results.length, 0);
    assert.equal(short.active, -1);

    const empty = w.pfmPaletteResults([{ id: "a", kind: "page", title: "A" }], "");
    assert.equal(empty.active, 0);
    assert.equal(empty.noMatch, false);
});

test("pfmPaletteStep: from nothing active, Down picks the first and Up the last", () => {
    assert.equal(w.pfmPaletteStep(-1, 1, 1), 0);
    assert.equal(w.pfmPaletteStep(-1, 3, -1), 2);
    assert.equal(w.pfmPaletteStep(0, 3, 1), 1);
    assert.equal(w.pfmPaletteStep(2, 3, 1), 0);
    assert.equal(w.pfmPaletteStep(0, 3, -1), 2);
    assert.equal(w.pfmPaletteStep(-1, 0, 1), -1);
});

// ── Headings: one h1 per page, no level skipped below it ────────────────────

test("index.html: one h1 per page, at the size the h4 title had", () => {
    const html = read("index.html");
    const pageIds = [...html.matchAll(/<div[^>]+id="([a-z]+Page)"[^>]*class="[^"]*page-content/g)].map((m) => m[1]);
    assert.ok(pageIds.length >= 20, `found ${pageIds.length} pages`);
    const h1s = html.match(/<h1 /g) || [];
    assert.equal(h1s.length, pageIds.length);
    // The page title keeps the size it had as an h4.
    assert.ok(/<h1 class="h4 mb-0"><i class="bi bi-speedometer2/.test(html));
});

// ── Contrast: light-mode caution text ──────────────────────────────────────

test("styles.css: light-mode .text-warning uses --pfm-warn; chart focus keeps the keyboard ring", () => {
    const css = read("css/styles.css");
    assert.match(css, /:root:not\(\[data-bs-theme="dark"\]\) \.text-warning \{ color: var\(--pfm-warn\) !important; \}/);
    // A bare svg[tabindex]:focus { outline: none } out-specified the shared ring.
    assert.ok(!/svg\[tabindex\]:focus \{ outline: none; \}/.test(css));
    assert.match(css, /svg\[tabindex\]:focus:not\(:focus-visible\) \{ outline: none; \}/);
});
