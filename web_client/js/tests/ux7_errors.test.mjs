// UX round 7, errors and naming: one card-error format, plain error reasons,
// incomplete figures, the Total value -> net worth bridge, Wealth Simulator
// input ranges, and no API calls before startup. Example data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();
const JS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(JS_DIR, f), "utf8");
const INDEX = readFileSync(join(JS_DIR, "..", "index.html"), "utf8");

// ── errText ───────────────────────────────────────────────────────────────
test("errText: a FastAPI body in the message becomes its detail, never JSON", () => {
    assert.equal(win.errText(new Error('{"detail":"Internal Server Error"}')), "the server hit an internal error");
    assert.equal(win.errText(new Error('{"detail":"Budget 7 not found"}')), "Budget 7 not found");
    assert.equal(win.errText({ detail: [{ msg: "field required" }, { msg: "bad date" }] }), "field required; bad date");
});

test("errText: network, timeout and proxy pages read as sentences", () => {
    assert.equal(win.errText(new TypeError("Failed to fetch")), "no connection to the server");
    assert.equal(win.errText(new Error("NetworkError when attempting to fetch resource.")), "no connection to the server");
    const abort = new Error("The operation was aborted."); abort.name = "AbortError";
    assert.equal(win.errText(abort), "the server took too long to answer");
    assert.equal(win.errText(new Error("<html><body>502 Bad Gateway</body></html>")), "the server is not answering right now");
    assert.equal(win.errText(new Error("Bad Gateway")), "the server is not answering right now");
});

test("errText: the client's own 'Failed to load X' says the server failed (with status when known)", () => {
    assert.equal(win.errText(new Error("Failed to load net worth")), "the server returned an error");
    const e = new Error("Failed to load budgets"); e.status = 503;
    assert.equal(win.errText(e), "the server is not answering right now");
    // One wording per status: a 500 reads the same whether or not the API
    // method read the body (pfmHttpError keeps the status).
    const bare = win.pfmHttpError({ status: 500 }, "Failed to load bank accounts");
    assert.equal(bare.status, 500);
    assert.equal(win.errText(bare), "the server hit an internal error");
    assert.equal(win.errText(new Error("Internal Server Error")), "the server hit an internal error");
    const odd = new Error("Failed to load x"); odd.status = 418;
    assert.equal(win.errText(odd), "the server answered with error 418");
    assert.equal(win.errText(null), "unknown error");
    assert.equal(win.errText("plain words."), "plain words");
});

// ── cardErrorHtml ─────────────────────────────────────────────────────────
test("cardErrorHtml: one sentence, escaped, with a Try again button by name", () => {
    const html = win.cardErrorHtml("net worth", new Error('{"detail":"<b>boom</b>"}'), "loadDashboardNetWorth");
    assert.match(html, /Couldn't load net worth: &lt;b&gt;boom&lt;\/b&gt;\./);
    assert.match(html, /data-pfm-retry="loadDashboardNetWorth"/);
    assert.match(html, />Try again</);
    assert.doesNotMatch(html, /\{"detail"/);
    // No role="alert" on a first load: many cards failing at once would shout.
    assert.doesNotMatch(html, /role="alert"/);
    assert.match(win.cardErrorHtml("x", "y", null, { alert: true }), /role="alert"/);
});

test("cardErrorHtml: a function retry registers under a stable id; no retry, no button", () => {
    const fn = () => 1;
    const a = win.cardErrorHtml("goals", "e", fn);
    const b = win.cardErrorHtml("goals", "e", fn);
    const id = a.match(/data-pfm-retry="([^"]+)"/)[1];
    assert.ok(id.startsWith("r:goals:"));
    assert.equal(b.match(/data-pfm-retry="([^"]+)"/)[1], id);
    assert.doesNotMatch(win.cardErrorHtml("goals", "e", null), /pfm-retry/);
    assert.match(win.cardErrorHtml("the stress test", "e", null, { verb: "run" }), /Couldn't run the stress test/);
    assert.match(win.cardErrorRowHtml("loans", "e", "loadLoansPage", 6), /^<tr><td colspan="6"/);
});

// ── composeFigure ─────────────────────────────────────────────────────────
test("composeFigure: complete only when every part loaded; names what is missing", () => {
    const full = win.composeFigure([
        { name: "holdings", value: 1000, ok: true },
        { name: "brokerage cash", value: "250.5", ok: true },
    ]);
    assert.equal(full.complete, true);
    assert.equal(full.value, 1250.5);
    assert.deepEqual([...full.missing], []);
    const part = win.composeFigure([
        { name: "holdings", value: 1000, ok: true },
        { name: "brokerage cash", value: 0, ok: false },
        { name: "bank balances", value: 0, ok: false },
    ]);
    assert.equal(part.complete, false);
    assert.deepEqual([...part.missing], ["brokerage cash", "bank balances"]);
    assert.equal(win.composeFigure([]).complete, false);
});

test("incompleteChipHtml: amber word with the missing parts in its tooltip, never a tone", () => {
    const html = win.incompleteChipHtml(["brokerage cash", "bank balances"], "Cash");
    assert.match(html, /pfm-chip-warn/);
    assert.match(html, />incomplete</);
    assert.match(html, /Cash is incomplete: brokerage cash and bank balances did not load/);
    assert.doesNotMatch(html, /pfm-chip-good|pfm-chip-bad/);
    assert.equal(win.pfmJoinAnd(["a", "b", "c"]), "a, b and c");
});

// ── Dashboard wiring ──────────────────────────────────────────────────────
test("Dashboard: KPI figures come from the summary's per-part figures", () => {
    // UX round 8: the server composes the figures (GET /dashboard/summary,
    // kpis.total_value = {value, complete, missing}); the tiles show them.
    const src = read("pfm_pages.js");
    assert.match(src, /window\.apiClient\.getDashboardSummary\(\)/);
    assert.match(src, /setKpiFigure\('totalValue', 'dashValueSub', lead\.fig/);
    assert.match(src, /kpis\.total_value|k\.total_value/);
    assert.match(src, /setKpiFigure\('dashCash'/);
    // The old fallback that turned a failure into zeros is gone.
    assert.doesNotMatch(src, /return \[\{ holdings: \[\], summary: \{\} \}, \[\], null, null\]/);
});

test("Attention strip: a failed group stays with a 'didn't load' chip and the card error", () => {
    const part = win.dashAttnFailedPart("Action items", "action items", new Error("Failed to fetch"), "loadDashboardActionItems");
    assert.match(part.summaryHtml, /didn't load/);
    assert.match(part.summaryHtml, /pfm-chip-warn/);
    assert.match(part.detailHtml, /Couldn't load action items: no connection to the server\./);
    const src = read("pfm_features.js");
    assert.doesNotMatch(src, /dashAttentionSet\('dashActionItems', null\);\n\s*renderDashThisWeek\(null\);/);
});

// ── Bridge ────────────────────────────────────────────────────────────────
test("dashNetWorthBridge: adds up to net worth, a cash difference is a named term", () => {
    const nw = { net_worth_eur: 300000, deposits_eur: 0, manual_assets_eur: 250000, loans_eur: 100000, manual_liabilities_eur: 0 };
    const br = win.dashNetWorthBridge({ positions: 120000, cash: 30000, networth: nw });
    assert.equal(br.total, 150000);
    assert.equal(br.adjust, 0);
    const text = win.dashNetWorthBridgeText(br, (v) => `€${v}`);
    assert.equal(text, "Positions €120000 + cash €30000 = total value €150000; + property and other assets €250000 − loans €100000 = net worth €300000");
    const off = win.dashNetWorthBridge({ positions: 120000, cash: 30500, networth: nw });
    assert.equal(off.adjust, -500);
    assert.match(win.dashNetWorthBridgeText(off, (v) => `€${v}`), /− cash net worth leaves out €500 = net worth €300000$/);
    assert.equal(win.dashNetWorthBridge({ positions: 1, cash: 1, networth: {} }), null);
    // Each term really sums: total + other - debts + adjust = net worth.
    assert.equal(off.total + off.other - off.debts + off.adjust, off.netWorth);
});

// ── Naming ────────────────────────────────────────────────────────────────
test("Naming: the history figure is positions value; the first Analytics tab is Performance", () => {
    const an = read("pfm_analytics.js");
    assert.match(an, /Positions value on \$\{/);
    assert.doesNotMatch(an, /Invested value on/);
    assert.doesNotMatch(INDEX, /Performance &amp; Net Worth<\/button>/);
    assert.match(INDEX, /id="anTabPerformance"><i class="bi bi-speedometer2 me-1"><\/i>Performance<\/button>/);
    assert.doesNotMatch(INDEX, /Performance vs benchmark, net worth history/);
    const help = read("help_text.js");
    assert.match(help, /netWorth: "Net worth: everything you own[^"]*minus loans/);
    assert.match(help, /positionsValue: "[^"]*Cash is not included/);
});

test("Naming: buffer and emergency fund say how they differ", () => {
    const help = read("help_text.js");
    assert.match(help, /emergencyFund: "[^\n]*tax still owed/);
    assert.match(help, /ne_buffer: "Emergency buffer: liquid cash minus the tax reserve/);
    assert.match(read("pfm_features.js"), /buffer after tax reserve/);
});

// ── Wealth Simulator ──────────────────────────────────────────────────────
test("forecastInputIssues: out-of-range rates and bad amounts are named; valid input is empty", () => {
    const ok = win.forecastInputIssues({ fcCashRate: "1.5", fcStocksRate: "-5", fcStocksVol: "16", fcCashAmount: "25.000", fcMonthlyPayment: "" });
    assert.deepEqual({ ...ok }, {});
    const bad = win.forecastInputIssues({ fcStocksRate: "999", fcCashRate: "", fcBondsRate: "-3", fcCashAmount: "abc", fcBondsAmount: "-10" });
    assert.match(bad.fcStocksRate, /Stocks return must be between −5 and 40%/);
    assert.match(bad.fcCashRate, /Cash return: enter a number between 0 and 15%/);
    assert.match(bad.fcBondsRate, /between −2 and 15%/);
    assert.match(bad.fcCashAmount, /enter an amount in euros/);
    assert.match(bad.fcBondsAmount, /cannot be negative/);
    const huge = win.forecastInputIssues({ fcCashAmount: "5000000000" });
    assert.match(huge.fcCashAmount, /at most/);
    const req = win.forecastInputIssues({ fcStocksAmount: "" }, { required: ["fcStocksAmount"] });
    assert.match(req.fcStocksAmount, /holdings did not load/);
});

test("forecastInputIssues: the rules match the number fields' data-min/data-max in index.html", () => {
    for (const [id, r] of Object.entries(win.FORECAST_INPUT_RULES)) {
        if (r.kind !== "pct") continue;
        const m = INDEX.match(new RegExp(`id="${id}"[^>]*data-min="(-?[\\d.]+)" data-max="(-?[\\d.]+)"`));
        assert.ok(m, id);
        assert.equal(Number(m[1]), r.min, id);
        assert.equal(Number(m[2]), r.max, id);
    }
});

test("Wealth Simulator: invalid input does not compute; a polite live region carries the headline", () => {
    const src = read("pfm_features.js");
    assert.match(src, /const check = validateForecastInputs\(\);\n\s*if \(!check\.ok\) \{/);
    assert.match(INDEX, /id="fcLiveAnnounce" aria-live="polite"/);
    assert.match(INDEX, /id="fcInvalidNote" hidden/);
    assert.equal(
        win.forecastAnnounceText(30, 1000, 800, 1200, (v) => `€${v}`),
        "Updated: in year 30, projected net worth €1000, likely €800 to €1200.",
    );
});

// ── Startup ───────────────────────────────────────────────────────────────
test("Startup: API-calling setups wait for the key check; chat never creates a thread after a failed list", () => {
    const src = read("pfm_features.js");
    for (const fn of ["setupChatPage", "setupImportExportPage", "setupWatchlistPage", "setupResearchPage"]) {
        assert.match(src, new RegExp(`pfmWhenReady\\(${fn}\\)`), fn);
    }
    assert.match(src, /showDashboard: function\(\) \{\n[^\n]*\n\s*pfmMarkReady\(\);/);
    const init = src.slice(src.indexOf("async function initChat()"), src.indexOf("initChat();\n"));
    const failBranch = init.slice(init.indexOf("} catch (e) {"), init.indexOf("const pending"));
    assert.match(failBranch, /return;/);
    assert.doesNotMatch(failBranch, /createAndActivateSession/);
});

test("pfmWhenReady: queued until pfmMarkReady, then immediate", () => {
    const w = loadAppIntoContext();
    const ran = [];
    w.pfmWhenReady(() => ran.push(1));
    assert.deepEqual(ran, []);
    w.pfmMarkReady();
    assert.deepEqual(ran, [1]);
    w.pfmWhenReady(() => ran.push(2));
    assert.deepEqual(ran, [1, 2]);
});

// ── Inventory: no old-style card errors left in the converted areas ──────
test("No raw 'Error loading …: <message>' card errors remain", () => {
    for (const f of ["pfm_pages.js", "pfm_analytics.js", "pfm_features.js"]) {
        const src = read(f);
        assert.doesNotMatch(src, /innerHTML = `<div class="text-danger small">Error loading/, f);
        assert.doesNotMatch(src, /Could not load bank accounts\./, f);
        assert.doesNotMatch(src, /are \$\{CC_NA\}: \$\{esc\(err\.message\)\}/, f);
    }
});

test("Failed delete toast: a network failure reads as a sentence, not 'Failed to fetch'", () => {
    const src = read("pfm_core.js");
    assert.match(src, /const why = errText\(err\);\n\s*if \(e\.notify\) e\.notify\(`Could not delete \$\{entry\.label\}: \$\{why\}\. It is back in the list\.`/);
    assert.equal(win.errText(new TypeError("Failed to fetch")), "no connection to the server");
});
