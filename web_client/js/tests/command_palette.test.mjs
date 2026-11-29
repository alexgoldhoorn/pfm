// Command palette and keyboard shortcuts: matching, ranking, the key-sequence
// parser and the shortcut map. Invented data. Run: make test-js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";
import { loadAppIntoContext } from "./helpers.mjs";

const w = loadAppIntoContext();
const plain = (v) => JSON.parse(JSON.stringify(v));
const JS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

test("every sidebar page is in PFM_PAGES, once", () => {
    const html = readFileSync(join(JS_DIR, "..", "index.html"), "utf8");
    const sidebar = html.slice(html.indexOf('id="mainNav"'), html.indexOf("sidebar-footer"));
    const linked = [...new Set([...sidebar.matchAll(/data-page="([a-z]+)"/g)].map((m) => m[1]))];
    const pages = w.PFM_PAGES.map((p) => p.page);
    assert.equal(new Set(pages).size, pages.length);
    assert.deepEqual([...linked].sort(), [...pages].sort());
});

test("g letters are unique and every page with one is reachable", () => {
    const letters = w.PFM_PAGES.filter((p) => p.go).map((p) => p.go);
    assert.equal(new Set(letters).size, letters.length);
    const map = w.pfmShortcutMap(w.PFM_PAGES, w.PFM_ACTIONS);
    for (const p of w.PFM_PAGES.filter((x) => x.go)) assert.equal(map.go[p.go], p.page);
    assert.equal(map.go.d, "dashboard");
    assert.equal(map.go.n, "networth");
    assert.equal(map.go.w, "forecast");
    assert.deepEqual(plain(map.single), { "/": "palette", r: "refresh", ".": "privacy", "?": "shortcuts" });
});

test("the Help page lists every g shortcut with its page", () => {
    const sandbox = { window: {} };
    vm.createContext(sandbox);
    vm.runInContext(readFileSync(join(JS_DIR, "help_text.js"), "utf8"), sandbox);
    const body = sandbox.window.PAGE_HELP.shortcuts.body;
    for (const p of w.PFM_PAGES.filter((x) => x.go)) {
        const title = p.title.replace("&", "&amp;");
        assert.ok(body.includes(`<kbd>${p.go.toUpperCase()}</kbd> ${title}`), `missing g ${p.go} ${p.title}`);
    }
});

test("pfmShortcutStep: g then a letter goes to a page", () => {
    const map = w.pfmShortcutMap(w.PFM_PAGES, w.PFM_ACTIONS);
    let s = w.pfmShortcutStep("", "g", map);
    assert.deepEqual(plain(s), { pending: "g", cmd: null });
    s = w.pfmShortcutStep(s.pending, "t", map);
    assert.deepEqual(plain(s), { pending: "", cmd: { type: "page", page: "transactions" } });
    // "g r" is Research; a lone "r" refreshes
    assert.deepEqual(plain(w.pfmShortcutStep("g", "r", map).cmd), { type: "page", page: "research" });
    assert.deepEqual(plain(w.pfmShortcutStep("", "r", map).cmd), { type: "action", id: "refresh" });
});

test("pfmShortcutStep: unknown keys do nothing and clear the pending g", () => {
    const map = w.pfmShortcutMap(w.PFM_PAGES, w.PFM_ACTIONS);
    assert.deepEqual(plain(w.pfmShortcutStep("g", "z", map)), { pending: "", cmd: null });
    assert.deepEqual(plain(w.pfmShortcutStep("", "z", map)), { pending: "", cmd: null });
    assert.deepEqual(plain(w.pfmShortcutStep("", "G", map)), { pending: "", cmd: null });
    assert.deepEqual(plain(w.pfmShortcutStep("", "?", map).cmd), { type: "action", id: "shortcuts" });
    assert.deepEqual(plain(w.pfmShortcutStep("", ".", map).cmd), { type: "action", id: "privacy" });
    assert.deepEqual(plain(w.pfmShortcutStep("", "/", map).cmd), { type: "action", id: "palette" });
});

test("pfmIsTypingTarget: text fields type, toggles and buttons do not", () => {
    assert.equal(w.pfmIsTypingTarget(null), false);
    assert.equal(w.pfmIsTypingTarget({ tagName: "INPUT", type: "text" }), true);
    assert.equal(w.pfmIsTypingTarget({ tagName: "INPUT", type: "number" }), true);
    assert.equal(w.pfmIsTypingTarget({ tagName: "INPUT" }), true);
    assert.equal(w.pfmIsTypingTarget({ tagName: "TEXTAREA" }), true);
    assert.equal(w.pfmIsTypingTarget({ tagName: "SELECT" }), true);
    assert.equal(w.pfmIsTypingTarget({ tagName: "DIV", isContentEditable: true }), true);
    assert.equal(w.pfmIsTypingTarget({ tagName: "INPUT", type: "checkbox" }), false);
    assert.equal(w.pfmIsTypingTarget({ tagName: "BUTTON" }), false);
    assert.equal(w.pfmIsTypingTarget({ tagName: "BODY" }), false);
});

test("pfmMatchScore: prefix > word start > initials > substring > subsequence > none", () => {
    const s = (q, t) => w.pfmMatchScore(q, t);
    assert.ok(s("net", "Net Worth") > s("wor", "Net Worth"));
    assert.ok(s("wor", "Net Worth") > s("nw", "Net Worth"));
    assert.ok(s("nw", "Net Worth") > s("et", "Net Worth"));
    assert.ok(s("et", "Net Worth") > s("ntw", "Net Worth"));
    assert.ok(s("ntw", "Net Worth") > 0);
    // Two letters with gaps are too loose to count
    assert.equal(s("nt", "Net Worth"), 0);
    assert.equal(s("zq", "Net Worth"), 0);
    assert.equal(s("", "anything"), 1);
    assert.equal(s("NET", "net worth"), s("net", "Net Worth"));
});

const ITEMS = w.pfmPaletteItems(w.PFM_PAGES, w.PFM_ACTIONS, [
    { symbol: "EXA", name: "Example Corp", asset_type: "stock", is_active: true },
    { symbol: "SMPL", name: "Sample World Index Fund", asset_type: "fund", is_active: true },
    { symbol: "OLD", name: "Old Holdings", asset_type: "stock", is_active: false },
    { name: "No symbol" },
]);

test("pfmPaletteItems: pages carry their group and g keys, assets need a symbol and to be active", () => {
    const nw = ITEMS.find((i) => i.id === "page:networth");
    assert.deepEqual(plain({ sub: nw.sub, keys: nw.keys }), { sub: "Planning", keys: ["g", "n"] });
    assert.equal(ITEMS.find((i) => i.id === "page:about").keys, null);
    assert.deepEqual(plain(ITEMS.find((i) => i.id === "action:privacy").keys), ["."]);
    const assets = plain(ITEMS.filter((i) => i.kind === "asset").map((i) => i.id));
    assert.deepEqual(assets, ["asset:EXA", "asset:SMPL"]);
    assert.equal(ITEMS.find((i) => i.id === "asset:SMPL").sub, "SMPL · Fund");
    assert.equal(ITEMS.find((i) => i.id === "asset:EXA").sub, "EXA · Stock");
});

test("pfmPaletteRank: empty query lists recent first, then pages and actions, no assets", () => {
    const out = plain(w.pfmPaletteRank(ITEMS, "", ["page:budget", "asset:EXA"], 50).map((i) => i.id));
    assert.deepEqual(out.slice(0, 3), ["page:budget", "asset:EXA", "page:dashboard"]);
    assert.ok(!out.includes("asset:SMPL"));
    assert.equal(out.length, w.PFM_PAGES.length + w.PFM_ACTIONS.length + 1);
});

test("pfmPaletteRank: a query keeps matches only, best first", () => {
    const ids = (q, rec) => plain(w.pfmPaletteRank(ITEMS, q, rec || [], 50).map((i) => i.id));
    assert.equal(ids("net")[0], "page:networth");
    assert.equal(ids("nw")[0], "page:networth");
    assert.equal(ids("wealth")[0], "page:forecast");
    assert.equal(ids("exa")[0], "asset:EXA");
    assert.equal(ids("world index")[0], "asset:SMPL");
    // Keywords and the group match, ranked below a title match
    assert.ok(ids("journal").includes("page:decisions"));
    assert.ok(ids("planning").includes("page:goals"));
    assert.deepEqual(ids("zzqx"), []);
    // A tie goes to the recently used item
    const tie = ids("re");
    const recentTie = ids("re", ["page:reports"]);
    assert.ok(recentTie.indexOf("page:reports") <= tie.indexOf("page:reports"));
    assert.equal(w.pfmPaletteRank(ITEMS, "e", [], 5).length, 5);
});

test("pfmPushRecent: most recent first, no repeats, capped", () => {
    assert.deepEqual(plain(w.pfmPushRecent(["a", "b", "c"], "b", 8)), ["b", "a", "c"]);
    assert.deepEqual(plain(w.pfmPushRecent(null, "x")), ["x"]);
    assert.deepEqual(plain(w.pfmPushRecent(["a", "b", "c"], "d", 3)), ["d", "a", "b"]);
});

test("pfmKeyLabel: Ctrl on other systems, the command key on a Mac, g sequences spelled out", () => {
    assert.equal(w.pfmKeyLabel(["ctrl", "k"], false), "Ctrl K");
    assert.equal(w.pfmKeyLabel(["ctrl", "k"], true), "⌘ K");
    assert.equal(w.pfmKeyLabel(["g", "d"], false), "G then D");
    assert.equal(w.pfmKeyLabel(["?"], false), "?");
});
