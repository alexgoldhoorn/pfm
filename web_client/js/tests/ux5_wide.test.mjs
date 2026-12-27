// UX round 5, wide screens and accessibility: the Dashboard grid plan, label
// placement inside SVG charts, the palette's Enter hint and focus return,
// accessible names in the attention strip and asset links, and the headings
// on the Analytics tabs. Invented data only.
// Run: make test-js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAppIntoContext, readFeatures } from "./helpers.mjs";

const w = loadAppIntoContext();
const plain = (v) => JSON.parse(JSON.stringify(v));
const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f) => readFileSync(join(WEB, f), "utf8");

// ── Dashboard grid plan ─────────────────────────────────────────────────────

const e = (id, h = 0, wide = false) => ({ id, h, wide });

test("dashGridPlan: without heights it is dashGridFullIds and nothing spans two rows", () => {
    const list = [e("att", 0, true), e("a"), e("b"), e("c"), e("inv", 0, true), e("d")];
    assert.deepEqual(plain(w.dashGridPlan(list)), { full: plain(w.dashGridFullIds(list)), tall: [] });
    assert.deepEqual(plain(w.dashGridPlan([])), { full: [], tall: [] });
    assert.deepEqual(plain(w.dashGridPlan(null)), { full: [], tall: [] });
});

test("dashGridPlan: a tall half beside a short one spans two rows and the next half fills the hole", () => {
    // movers 150, cash-flow 400: hole 250 >= upcoming 300 / 2.
    const plan = w.dashGridPlan([e("movers", 150), e("cashflow", 400), e("upcoming", 300), e("cash", 380, true)]);
    assert.deepEqual(plain(plan), { full: ["cash"], tall: ["cashflow"] });
    // The tall one can be on the left too.
    assert.deepEqual(plain(w.dashGridPlan([e("a", 500), e("b", 100), e("c", 200)])), { full: [], tall: ["a"] });
});

test("dashGridPlan: a small difference keeps the plain pairs; a wide next block is never stacked", () => {
    // Hole 40 < 300 / 2: plain pair, upcoming alone before a wide block widens.
    assert.deepEqual(plain(w.dashGridPlan([e("movers", 270), e("cashflow", 310), e("upcoming", 300), e("cash", 380, true)])),
        { full: ["upcoming", "cash"], tall: [] });
    assert.deepEqual(plain(w.dashGridPlan([e("a", 100), e("b", 600), e("wide", 300, true)])), { full: ["wide"], tall: [] });
});

test("dashGridPlan: after a stacked trio the pairing carries on in order", () => {
    const plan = w.dashGridPlan([e("a", 100), e("b", 500), e("c", 300), e("d", 200), e("f", 220), e("g", 150)]);
    assert.deepEqual(plain(plan), { full: ["g"], tall: ["b"] });
});

// ── SVG label placement ─────────────────────────────────────────────────────

test("svgLabelPlace: right of the marker when it fits, flipped to end left of it near the edge", () => {
    assert.deepEqual(plain(w.svgLabelPlace(100, "Paid off Yr 28", 400)), { x: 104, anchor: "start" });
    // 14 characters at 10px ≈ 84px: from x 330 the text would pass 400.
    assert.deepEqual(plain(w.svgLabelPlace(330, "Paid off Yr 28", 400)), { x: 326, anchor: "end" });
    assert.deepEqual(plain(w.svgLabelPlace(330, "Paid off Yr 28", 400, { gap: 6, fontSize: 8 })), { x: 324, anchor: "end" });
    assert.deepEqual(plain(w.svgLabelPlace(0, "", 10)), { x: 4, anchor: "start" });
});

// ── Command palette ─────────────────────────────────────────────────────────

test("pfmPaletteEnterHint: Enter opens only when an option is active", () => {
    assert.equal(w.pfmPaletteEnterHint(0, 5), "open");
    // No match: only Ask AI, not active, so ↓ first.
    assert.equal(w.pfmPaletteEnterHint(-1, 1), "pick");
    // No match and under three letters: no option at all.
    assert.equal(w.pfmPaletteEnterHint(-1, 0), "none");
    assert.equal(w.pfmPaletteEnterHint(3, 2), "pick");
});

test("palette footer has a hint slot the runtime rewrites", () => {
    const src = readFeatures();
    assert.match(src, /id="pfmCmdkEnterHint"/);
    assert.match(src, /pfmPaletteEnterHint\(_cmdk\.active, _cmdk\.results\.length\)/);
});

test("pfmFocusReturnTarget: the opener if still there, else a re-rendered twin, else the fallback", () => {
    const main = { id: "mainContent", tagName: "MAIN", isConnected: true };
    const btn = { id: "refreshX", tagName: "BUTTON", isConnected: true };
    const gone = { id: "refreshX", tagName: "BUTTON", isConnected: false };
    const byId = (id) => (id === "refreshX" ? btn : null);
    assert.equal(w.pfmFocusReturnTarget(btn, byId, main), btn);
    assert.equal(w.pfmFocusReturnTarget(gone, byId, main), btn);
    assert.equal(w.pfmFocusReturnTarget({ ...gone, id: "" }, byId, main), main);
    // Nothing was focused (<body>): never return to body.
    assert.equal(w.pfmFocusReturnTarget({ tagName: "BODY", isConnected: true }, byId, main), main);
    assert.equal(w.pfmFocusReturnTarget(null, byId, main), main);
    // A hidden opener (a collapsed menu) is not used.
    assert.equal(w.pfmFocusReturnTarget(btn, () => null, main, () => false), main);
});

// ── Accessible names ────────────────────────────────────────────────────────

test("dashAttnLabels: each strip group names itself and says how a dismissed group comes back", () => {
    const a = w.dashAttnLabels("dashAlerts", false);
    assert.equal(a.toggle, "Show price signal details");
    assert.equal(w.dashAttnLabels("dashAlerts", true).toggle, "Hide price signal details");
    assert.equal(w.dashAttnLabels("dashActionItems", false).dismiss, "Dismiss action items until something changes");
    assert.match(a.dismissTip, /comes back by itself/);
    const names = ["dashAlerts", "dashActionItems", "dashNextEuro"].map((s) => w.dashAttnLabels(s, false));
    assert.equal(new Set(names.map((n) => n.toggle)).size, 3);
    assert.equal(new Set(names.map((n) => n.dismiss)).size, 3);
});

test("assetLinks: both links carry the asset name in their accessible name, escaped", () => {
    const html = w.assetLinks("EXMP", "Example <Corp>");
    assert.match(html, /aria-label="View Example &lt;Corp&gt; on Yahoo Finance"/);
    assert.match(html, /aria-label="Search for Example &lt;Corp&gt; on Simply Wall St"/);
    // Without a name the symbol stands in.
    assert.match(w.assetLinks("EXMP"), /aria-label="View EXMP on Yahoo Finance"/);
    assert.equal(w.assetLinks(""), "");
});

test("Dashboard section links say which details they open", () => {
    const html = read("index.html");
    assert.match(html, /aria-label="Progress details">details/);
    assert.match(html, /aria-label="Risk details">details/);
});

// ── Headings ────────────────────────────────────────────────────────────────

test("Analytics Risk, Tax and Stress and the Wealth Simulator notes use h2 styled h6, no h5/h6 elements", () => {
    const an = read("js/pfm_analytics.js");
    // The only h6 left is the net-worth wizard step inside a modal.
    const h6 = an.match(/<h6[ >][^\n]*/g) || [];
    assert.deepEqual(h6, ["<h6>${esc(step.title)}</h6>"]);
    for (const t of ["Move most together", "Move least together", "By asset type", "Top losers", "Tax-loss harvesting"]) {
        assert.match(an, new RegExp(`<h2 class="h6[^"]*">${t}</h2>`));
    }
    const html = read("index.html");
    assert.match(html, /<h2 class="h6 fw-semibold">Geometric Brownian Motion \(GBM\)<\/h2>/);
    assert.match(html, /<h2 class="h6 fw-semibold">Mortgage amortization<\/h2>/);
});

// ── Wide layout hooks ───────────────────────────────────────────────────────

test("Performance card wraps its two sections in .perf-split", () => {
    w.METRIC_HELP = w.METRIC_HELP || {};
    const html = w.performanceCardHtml({ total_return_pct: "5", period_return_pct: "4", benchmark_return_pct: "3" }, "1y", "EXMP");
    assert.match(html, /<div class="perf-split">\s*<section aria-labelledby="perfMarketHead">/);
    assert.match(html, /<hr class="my-3 perf-split-rule">/);
});

test("styles.css ends with the round 5 block and its input width utilities", () => {
    const css = read("css/styles.css");
    const at = css.lastIndexOf("Section: UX round 5");
    assert.ok(at > 0);
    for (const c of ["pfm-w-amount", "pfm-w-date", "pfm-w-pct", "pfm-w-select", "pfm-w-search", "dash-span-tall", "pfm-check-line"]) {
        assert.ok(css.indexOf(c, at) > 0, c);
    }
});
