// Stale FX note: when the server valued holdings with the last good FX rate
// (fx_stale / fx_note from portf_server/fx_context.py) the Analytics
// Performance card and the Net Worth page say so in one muted line.
// Invented data only. Run: make test-js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAppIntoContext } from "./helpers.mjs";

const w = loadAppIntoContext();
w.METRIC_HELP = w.METRIC_HELP || {};
const JS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

const NOTE = "Exchange rates could not be refreshed: USD uses the last good rate from 2026-11-28 20:00 UTC. EUR values of those holdings may be slightly off.";

test("fxStaleNoteHtml: empty when every rate was fresh", () => {
    assert.equal(w.fxStaleNoteHtml(null), "");
    assert.equal(w.fxStaleNoteHtml({}), "");
    assert.equal(w.fxStaleNoteHtml({ fx_stale: false, fx_note: null }), "");
});

test("fxStaleNoteHtml: a muted inline note with the server's sentence", () => {
    const html = w.fxStaleNoteHtml({ fx_stale: true, fx_note: NOTE });
    assert.match(html, /^<span class="text-muted small" data-testid="fxStaleNote">/);
    assert.match(html, /USD uses the last good rate/);
    // Inline only: it sits inside the Net Worth page's <p> note.
    assert.doesNotMatch(html, /<(div|p)\b/);
});

test("fxStaleNoteHtml: escapes the server text and has a fallback sentence", () => {
    const html = w.fxStaleNoteHtml({ fx_stale: true, fx_note: "<b>x</b>" });
    assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
    assert.match(w.fxStaleNoteHtml({ fx_stale: true }), /could not be refreshed/);
});

const perf = {
    total_return_pct: 12, total_gain_eur: 100, income_eur: 5, invested_eur: 800, current_value_eur: 900,
    inception_date: "2024-01-10", money_weighted_irr_pct: 8.1,
    period_return_pct: 25, annualised_twr_pct: 7.5, benchmark_return_pct: 20, benchmark_label: "Example World",
};

test("performanceCardHtml: shows the FX note only when FX is stale", () => {
    assert.doesNotMatch(w.performanceCardHtml(perf, "all", "X", "2026-11-29"), /fxStaleNote/);
    const html = w.performanceCardHtml({ ...perf, fx_stale: true, fx_note: NOTE }, "all", "X", "2026-11-29");
    assert.match(html, /data-testid="fxStaleNote"/);
});

test("Net Worth page puts the FX note in the stale-note line", () => {
    const src = readFileSync(join(JS_DIR, "pfm_analytics.js"), "utf8");
    assert.match(src, /fxStaleNoteHtml\(sheet\)/);
});
