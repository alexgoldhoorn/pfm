// UX round 9, UI: Analytics tab groups, the type scale and the dark page
// surface. Invented data only. Run: make test-js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAppIntoContext } from "./helpers.mjs";

const w = loadAppIntoContext();
const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f) => readFileSync(join(WEB, f), "utf8");
const plain = (v) => JSON.parse(JSON.stringify(v));

// ── Analytics groups ────────────────────────────────────────────────────────

test("AN_TAB_GROUPS: every original tab in exactly one group, every group in the row", () => {
    const html = read("index.html");
    const strip = html.slice(html.indexOf('id="analyticsTabs"'), html.indexOf('<div class="tab-content">', html.indexOf('id="analyticsTabs"')));
    const ids = [...strip.matchAll(/id="(anTab[A-Za-z]+)"/g)].map((m) => m[1]);
    assert.equal(ids.length, 9);
    const grouped = Object.values(plain(w.AN_TAB_GROUPS)).flat();
    assert.deepEqual([...grouped].sort(), [...ids].sort());
    const row = html.slice(html.indexOf('id="analyticsGroups"'), html.indexOf("</ul>", html.indexOf('id="analyticsGroups"')));
    const groups = [...row.matchAll(/data-an-group="([a-z]+)"/g)].map((m) => m[1]);
    assert.deepEqual(groups, Object.keys(plain(w.AN_TAB_GROUPS)));
    // Each tab's <li> names its group, matching the map.
    for (const [, group, id] of strip.matchAll(/data-an-group="([a-z]+)">\s*<button[^>]*id="(anTab[A-Za-z]+)"/g)) {
        assert.equal(w.analyticsGroupOf(id), group, id);
    }
    // The group row is not a tab list the palette scans.
    assert.match(row, /data-cmdk-skip/);
});

test("every pane id and its tab button are kept, so old &tab= links resolve", () => {
    const html = read("index.html");
    for (const pane of ["anPanePerformance", "anPaneProgress", "anPaneDividends", "anPaneGainLoss", "anPaneTax",
        "anPaneRisk", "anPaneFees", "anPaneStress", "anPanePortfolios"]) {
        assert.match(html, new RegExp(`id="${pane}"`));
        assert.match(html, new RegExp(`data-bs-toggle="tab" data-bs-target="#${pane}"`));
    }
});

test("analyticsGroupOf / analyticsGroupTarget: remembered tab, else the first", () => {
    assert.equal(w.analyticsGroupOf("anTabStress"), "risk");
    assert.equal(w.analyticsGroupOf("anTabGainLoss"), "income");
    assert.equal(w.analyticsGroupOf("nope"), "performance");
    assert.equal(w.analyticsGroupTarget("risk", {}), "anTabRisk");
    assert.equal(w.analyticsGroupTarget("risk", { risk: "anTabStress" }), "anTabStress");
    // A remembered id from another group is ignored.
    assert.equal(w.analyticsGroupTarget("income", { income: "anTabTax" }), "anTabDividends");
    assert.equal(w.analyticsGroupTarget("unknown", {}), "anTabPerformance");
});

test("analyticsSubtabStep: arrows wrap among the visible tabs only", () => {
    const ids = ["anTabRisk", "anTabStress"];
    assert.equal(w.analyticsSubtabStep(ids, "anTabRisk", "ArrowRight"), "anTabStress");
    assert.equal(w.analyticsSubtabStep(ids, "anTabStress", "ArrowRight"), "anTabRisk");
    assert.equal(w.analyticsSubtabStep(ids, "anTabRisk", "ArrowLeft"), "anTabStress");
    assert.equal(w.analyticsSubtabStep(ids, "anTabStress", "Home"), "anTabRisk");
    assert.equal(w.analyticsSubtabStep(ids, "anTabRisk", "End"), "anTabStress");
    assert.equal(w.analyticsSubtabStep(ids, "anTabRisk", "Enter"), null);
    assert.equal(w.analyticsSubtabStep([], "anTabRisk", "ArrowRight"), null);
});

test("Stress tests: one tab holds Instant shock, then Historical replay, and loads both", () => {
    const html = read("index.html");
    assert.match(html, /id="anTabStress"><i class="bi bi-lightning-charge me-1"><\/i>Stress tests<\/button>/);
    const risk = html.slice(html.indexOf('id="anPaneRisk"'), html.indexOf("<!-- /#anPaneRisk -->"));
    assert.ok(!risk.includes("Instant shock"));
    const js = read("js/pfm_analytics.js");
    assert.match(js, /anTabStress: +\{ key: 'stress', +loader: \(\) => \{ loadStressCard\(\); loadAnalyticsStress\('2008'\); \} \}/);
    assert.ok(!/anTabRisk:[^\n]*loadStressCard/.test(js));
});

// ── Type scale ──────────────────────────────────────────────────────────────

test("type scale: seven --pfm-fs-* roles; no literal text size left in styles.css", () => {
    const css = read("css/styles.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const roles = [...css.matchAll(/--pfm-fs-([a-z]+):/g)].map((m) => m[1]);
    assert.deepEqual(roles, ["display", "figure", "title", "body", "small", "caption", "micro"]);
    assert.match(css, /--pfm-fs-micro: 0\.6875rem;/);
    // Literal sizes allowed: icon glyphs (rem >= 2, em arrows), inherit, and
    // the token definitions themselves, and the form error line owned by forms.
    const literals = [...css.matchAll(/font-size:\s*([^;}]+)/g)].map((m) => m[1].trim())
        .filter((v) => !v.startsWith("var(--pfm-fs-") && v !== "inherit")
        .filter((v) => !/^(2|2\.5)rem$/.test(v) && !/^0\.7?5?em$|^0\.7em$/.test(v));
    assert.deepEqual(literals.sort(), [".65rem", ".8rem"]);
});

test("type scale: inline font sizes in the shell use the tokens", () => {
    const html = read("index.html");
    assert.ok(![...html.matchAll(/style="[^"]*font-size:\s*[0-9.]/g)].length);
});

// ── Dark surfaces ───────────────────────────────────────────────────────────

test("dark mode: the page steps below the card surface", () => {
    const css = read("css/styles.css");
    assert.match(css, /\[data-bs-theme="dark"\] \{\s*--pfm-page-bg: #1a1d20;\s*\}/);
    assert.match(css, /\[data-bs-theme="dark"\] body \{ background-color: var\(--pfm-page-bg\); \}/);
});

// ── Action Items: bulk follow-up ────────────────────────────────────────────

const entries = [
    { id: "goals:1", severity: "medium", status: "open", title: "Goal A" },
    { id: "group:price_targets", kind: "group", severity: "medium", status: "open", count: 3,
      children: [{ id: "research:A" }, { id: "research:B" }, { id: "research:C" }] },
    { id: "goals:2", severity: "medium", status: "checked", title: "Goal B" },
    { id: "import:portfolio:4", severity: "high", title: "Stale import" },
];

test("actionItemSelectableIds / prune: open entries only, missing ones dropped", () => {
    assert.deepEqual(plain(w.actionItemSelectableIds(entries)), ["goals:1", "group:price_targets", "import:portfolio:4"]);
    const kept = w.pruneActionItemSelection(new Set(["goals:1", "goals:2", "gone:1"]), entries);
    assert.deepEqual([...kept], ["goals:1"]);
});

test("actionItemSelectionText: entries and, when a group is in, the items behind them", () => {
    assert.equal(w.actionItemSelectionText(entries, new Set()), "");
    assert.equal(w.actionItemSelectionText(entries, new Set(["goals:1"])), "1 selected");
    assert.equal(w.actionItemSelectionText(entries, new Set(["goals:1", "group:price_targets"])), "2 selected · 4 items");
});

test("actionItemSectionSelectState: none, some, all of a section's open entries", () => {
    const medium = entries.filter((e) => e.severity === "medium");
    assert.equal(w.actionItemSectionSelectState(medium, new Set()), "none");
    assert.equal(w.actionItemSectionSelectState(medium, new Set(["goals:1"])), "some");
    // The checked entry is not selectable, so two open ones make "all".
    assert.equal(w.actionItemSectionSelectState(medium, new Set(["goals:1", "group:price_targets"])), "all");
    assert.equal(w.actionItemSectionSelectState([], new Set(["x"])), "none");
});

test("actionItemBulkMessage: one line per action", () => {
    assert.equal(w.actionItemBulkMessage("checked", 12), "Marked 12 items checked");
    assert.equal(w.actionItemBulkMessage("checked", 1), "Marked 1 item checked");
    assert.equal(w.actionItemBulkMessage("snoozed", 5, 7), "Snoozed 5 items for 1 week");
    assert.equal(w.actionItemBulkMessage("snoozed", 5, 30), "Snoozed 5 items for 1 month");
    assert.equal(w.actionItemBulkMessage("snoozed", 2, 14), "Snoozed 2 items for 14 days");
    assert.equal(w.actionItemBulkMessage("open", 3), "Reopened 3 items");
});

test("applyActionItemBulk: one call for the batch, Undo reopens exactly what was written", async () => {
    const calls = [];
    const api = {
        async setActionItemStatusBulk(body) {
            calls.push(plain(body));
            // The server expands the group into its open children.
            return body.status === "open" ? { status: "open", ids: body.ids }
                : { status: body.status, ids: ["goals:1", "research:A", "research:B", "research:C"] };
        },
    };
    const r = await w.applyActionItemBulk(api, ["goals:1", "group:price_targets"], "snoozed", { days: 7 });
    assert.deepEqual(calls[0], { ids: ["goals:1", "group:price_targets"], status: "snoozed", days: 7 });
    assert.equal(r.message, "Snoozed 4 items for 1 week");
    await r.undo();
    assert.deepEqual(calls[1], { ids: ["goals:1", "research:A", "research:B", "research:C"], status: "open" });
    assert.equal(calls.length, 2);
    // A failed commit throws, so nothing claims success.
    const bad = { async setActionItemStatusBulk() { throw new Error("offline"); } };
    await assert.rejects(() => w.applyActionItemBulk(bad, ["goals:1"], "checked"), /offline/);
});

test("Action Items page: the bulk toolbar is a labelled toolbar with the three actions", () => {
    const html = read("index.html");
    const bar = html.slice(html.indexOf('id="aiBulkBar"'), html.indexOf("</div>", html.indexOf('id="aiBulkBar"')));
    assert.match(bar, /role="toolbar" aria-label="Selected action items" data-pfm-sticky-bottom hidden/);
    assert.match(bar, /data-ai-bulk="checked"/);
    assert.match(bar, /data-ai-bulk="snoozed" data-ai-days="7"[^>]*>.*Snooze 1 week/);
    assert.match(bar, /data-ai-bulk="snoozed" data-ai-days="30">Snooze 1 month/);
    assert.match(read("js/pfm_core.js"), /'\/api\/v1\/action-items\/ack\/bulk'/);
});
