// UX round 6, robust: Undo for single-row deletes (deferred DELETE with fake
// timers), startup status -> action mapping, Wealth Simulator amount fields.
// Example data only.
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

// A fake clock: timers run only when the test advances time.
function fakeEnv() {
    let now = 0;
    let seq = 0;
    const timers = new Map();
    const toasts = [];
    const notes = [];
    const keepaliveCalls = [];
    const env = {
        now: () => now,
        setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; },
        clearTimer: (id) => { timers.delete(id); },
        notify: (msg, level) => notes.push({ msg, level }),
        withKeepalive: (fn) => { keepaliveCalls.push(true); return fn(); },
        showToast: (t) => {
            const toast = { ...t, closed: false, close() { this.closed = true; } };
            toasts.push(toast);
            return toast;
        },
    };
    async function advance(ms) {
        now += ms;
        for (const [id, t] of [...timers]) {
            if (t.at <= now) { timers.delete(id); t.fn(); }
        }
        // let the commit promise chain settle
        for (let i = 0; i < 5; i++) await Promise.resolve();
    }
    return { env, advance, toasts, notes, keepaliveCalls, pendingTimers: () => timers.size };
}

function rowSpy() {
    const log = [];
    return {
        log,
        removeUi: () => log.push("remove"),
        restoreUi: (why) => log.push("restore:" + why),
    };
}

test("deferredDelete: the row goes at once, nothing is sent before the toast runs out", async () => {
    const f = fakeEnv();
    const q = win.createDeferredDeleteQueue(f.env);
    const row = rowSpy();
    let sent = 0;
    q.add({ label: "goal", ...row, commit: async () => { sent++; } });
    assert.deepEqual(row.log, ["remove"]);
    assert.equal(f.toasts.length, 1);
    assert.equal(f.toasts[0].label, "goal");
    await f.advance(7999);
    assert.equal(sent, 0);
    await f.advance(1);
    assert.equal(sent, 1);
    assert.equal(f.toasts[0].closed, true);
    assert.equal(q.size(), 0);
});

test("deferredDelete: Undo puts the row back and sends nothing", async () => {
    const f = fakeEnv();
    const q = win.createDeferredDeleteQueue(f.env);
    const row = rowSpy();
    let sent = 0;
    q.add({ label: "loan", ...row, commit: async () => { sent++; } });
    f.toasts[0].onUndo();
    assert.deepEqual(row.log, ["remove", "restore:undo"]);
    assert.equal(f.toasts[0].closed, true);
    await f.advance(20000);
    assert.equal(sent, 0);
    assert.equal(f.pendingTimers(), 0);
});

test("deferredDelete: a failed DELETE restores the row and says so", async () => {
    const f = fakeEnv();
    const q = win.createDeferredDeleteQueue(f.env);
    const row = rowSpy();
    let reloaded = 0;
    q.add({
        label: "budget line",
        ...row,
        commit: async () => { throw new Error("Server said no"); },
        onCommitted: () => { reloaded++; },
    });
    await f.advance(8000);
    assert.deepEqual(row.log, ["remove", "restore:failed"]);
    assert.equal(reloaded, 0);
    assert.equal(f.notes.length, 1);
    assert.equal(f.notes[0].level, "danger");
    assert.match(f.notes[0].msg, /Could not delete budget line: Server said no/);
});

test("deferredDelete: flush sends every waiting delete with keepalive", async () => {
    const f = fakeEnv();
    const q = win.createDeferredDeleteQueue(f.env);
    const sent = [];
    q.add({ label: "a", commit: async () => { sent.push("a"); } });
    q.add({ label: "b", commit: async () => { sent.push("b"); } });
    await q.flush({ keepalive: true });
    assert.deepEqual(sent, ["a", "b"]);
    assert.equal(f.keepaliveCalls.length, 2);
    assert.equal(q.size(), 0);
    // the timers were cancelled: nothing is sent twice
    await f.advance(10000);
    assert.deepEqual(sent, ["a", "b"]);
});

test("deferredDelete: a plain flush (page change) does not use keepalive", async () => {
    const f = fakeEnv();
    const q = win.createDeferredDeleteQueue(f.env);
    let sent = 0;
    q.add({ label: "a", commit: async () => { sent++; } });
    await q.flush();
    assert.equal(sent, 1);
    assert.equal(f.keepaliveCalls.length, 0);
});

test("deferredDelete: the list reloads only once nothing else is waiting", async () => {
    const f = fakeEnv();
    const q = win.createDeferredDeleteQueue(f.env);
    const reloads = [];
    q.add({ label: "a", commit: async () => {}, onCommitted: () => reloads.push("a"), delay: 1000 });
    q.add({ label: "b", commit: async () => {}, onCommitted: () => reloads.push("b"), delay: 5000 });
    await f.advance(1000);
    // "b" still waits for Undo: reloading now would bring its row back
    assert.deepEqual(reloads, []);
    await f.advance(4000);
    assert.deepEqual(reloads, ["a", "b"]);
});

test("deferredDelete: Undo of the last waiting row lets earlier reloads run", async () => {
    const f = fakeEnv();
    const q = win.createDeferredDeleteQueue(f.env);
    const reloads = [];
    q.add({ label: "a", commit: async () => {}, onCommitted: () => reloads.push("a"), delay: 1000 });
    q.add({ label: "b", commit: async () => {}, onCommitted: () => reloads.push("b") });
    await f.advance(1000);
    assert.deepEqual(reloads, []);
    f.toasts[1].onUndo();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert.deepEqual(reloads, ["a"]);
});

test("deferredDelete: hover or focus pauses the countdown; resume gives at least 2 s", async () => {
    const f = fakeEnv();
    const q = win.createDeferredDeleteQueue(f.env);
    let sent = 0;
    q.add({ label: "rule", commit: async () => { sent++; } });
    await f.advance(7500);
    f.toasts[0].onPause();
    await f.advance(60000);
    assert.equal(sent, 0);
    f.toasts[0].onResume();
    await f.advance(1999);
    assert.equal(sent, 0);
    await f.advance(1);
    assert.equal(sent, 1);
});

test("deferredDelete: Dismiss sends the delete now", async () => {
    const f = fakeEnv();
    const q = win.createDeferredDeleteQueue(f.env);
    let sent = 0;
    q.add({ label: "cap", commit: async () => { sent++; } });
    await f.toasts[0].onDismiss();
    assert.equal(sent, 1);
    assert.equal(q.size(), 0);
});

test("deferredDelete: needs a commit function", () => {
    const q = win.createDeferredDeleteQueue(fakeEnv().env);
    assert.throws(() => q.add({ label: "x" }), /commit function/);
});

test("pfmWithKeepalive marks the fetches fn starts and restores fetch", async () => {
    const seen = [];
    const orig = win.fetch;
    win.fetch = (url, init) => { seen.push(init); return Promise.resolve({ ok: true }); };
    const patched = win.fetch;
    await win.pfmWithKeepalive(() => win.fetch("/api/v1/goals/1", { method: "DELETE" }));
    assert.equal(seen[0].keepalive, true);
    assert.equal(seen[0].method, "DELETE");
    assert.equal(win.fetch, patched);
    win.fetch = orig;
});

test("single-row deletes use deferredDelete, bulk ones keep confirmDialog", () => {
    const all = ["pfm_core.js", "pfm_analytics.js", "pfm_features.js"].map(read).join("\n");
    for (const title of [
        "Delete goal", "Delete item", "Delete cash-flow entry",
        "Delete fixed deposit", "Remove from watchlist", "Delete rule",
        "Remove budget line", "Delete planned item", "Delete cash booking",
        "Delete decision", "Delete cap", "Delete income", "Delete rate period",
        "Delete valuation",
    ]) {
        assert.ok(!all.includes(`title: '${title}'`), `${title} still asks for confirmation`);
    }
    // A loan takes its rate history and schedule with it: it asks first (UX round 8).
    for (const title of ["Delete portfolio", "Delete budget", "Delete chat thread", "Delete this loan?"]) {
        assert.ok(all.includes(`title: '${title}'`), `${title} should keep its confirmation`);
    }
    // spending: one selected row uses Undo, two or more the confirmation
    assert.match(read("pfm_features.js"), /if \(ids\.length === 1\) \{[\s\S]{0,400}deferredDeleteRow\(cb,/);
});

test("navigation sends waiting deletes before the next page loads", () => {
    assert.match(read("pfm_features.js"), /showPage: function\(pageName, opts\) \{[\s\S]{0,300}pfmDeletes\.flush\(\)/);
});

// ── Startup ─────────────────────────────────────────────────────────────

test("startupAuthAction: only 401 and 403 forget the key", () => {
    assert.equal(win.startupAuthAction({ status: 200 }), "enter");
    assert.equal(win.startupAuthAction({ status: 401 }), "login");
    assert.equal(win.startupAuthAction({ status: 403 }), "login");
    for (const r of [{ status: 500 }, { status: 502 }, { status: 503 }, { status: 404 }, { status: 429 },
        { error: "network", message: "Failed to fetch" }, { error: "timeout" }, null, {}]) {
        assert.equal(win.startupAuthAction(r), "retry", JSON.stringify(r));
    }
});

test("startupRetryDelay backs off 2, 5, 10, 20 s, then stays at 30 s", () => {
    assert.deepEqual([0, 1, 2, 3, 4, 5, 12].map(win.startupRetryDelay), [2000, 5000, 10000, 20000, 30000, 30000, 30000]);
    assert.equal(win.startupRetryDelay(-1), 2000);
    assert.equal(win.startupRetryDelay(undefined), 2000);
});

test("startupErrorText names what went wrong", () => {
    assert.equal(win.startupErrorText({ status: 502, statusText: "Bad Gateway" }), "The server is not answering right now.");
    assert.equal(win.startupErrorText({ status: 500 }), "The server hit an internal error.");
    assert.equal(win.startupErrorText({ status: 418 }), "The server answered with error 418.");
    assert.equal(win.startupErrorText({ error: "timeout", message: "No answer within 10 seconds" }), "No answer within 10 seconds.");
    // Plain words only: the browser's "(Failed to fetch)" stays out.
    assert.equal(win.startupErrorText({ error: "network", message: "Failed to fetch" }), "No connection to the server.");
    assert.equal(win.startupErrorText(null), "No answer from the server.");
});

test("checkApiKey never throws: network errors and timeouts become results", async () => {
    const client = win.apiClient || win.createAPIClient();
    const orig = win.fetch;
    win.fetch = () => Promise.reject(new TypeError("Failed to fetch"));
    assert.deepEqual({ ...(await client.checkApiKey("k", 50)) }, { error: "network", message: "Failed to fetch" });
    win.fetch = () => Promise.resolve({ status: 503, statusText: "Service Unavailable" });
    assert.deepEqual({ ...(await client.checkApiKey("k", 50)) }, { status: 503, statusText: "Service Unavailable" });
    win.fetch = () => Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    const r = await client.checkApiKey("k", 10000);
    assert.equal(r.error, "timeout");
    assert.match(r.message, /10 seconds/);
    win.fetch = orig;
});

test("the global auth handler signs out on 401 and 403 only, never during the startup check", () => {
    const src = read("pfm_features.js");
    assert.match(src, /\(resp\.status === 401 \|\| resp\.status === 403\)[^\n]*!window\.__pfmBooting/);
    // the old bootstrap (any non-200 deletes the key, no .catch) is gone
    assert.ok(!src.includes("validateApiKey(existingKey).then"));
});

// ── Wealth Simulator ────────────────────────────────────────────────────

test("parseEuroAmount reads grouped amounts in either convention", () => {
    const cases = {
        "12,345": 12345, "12.345": 12345, "1,234,567": 1234567, "1.234.567": 1234567,
        "12 345": 12345, "12 345": 12345, "€ 2.500": 2500, "1,234.50": 1234.5,
        "1.234,50": 1234.5, "99,9": 99.9, "1.5": 1.5, "0": 0, "700": 700, "-500": -500,
        "1500 EUR": 1500,
    };
    for (const [text, want] of Object.entries(cases)) assert.equal(win.parseEuroAmount(text), want, text);
    for (const bad of ["", "  ", "abc", "12a", ",", null, undefined]) assert.equal(win.parseEuroAmount(bad), null, String(bad));
});

test("formatEuroAmount groups thousands and round-trips through parseEuroAmount", () => {
    win.PREFS.numberLocale = "en-US";
    assert.equal(win.formatEuroAmount(1234567), "1,234,567");
    assert.equal(win.formatEuroAmount(1234.5), "1,234.5");
    assert.equal(win.formatEuroAmount("x"), "");
    for (const loc of ["en-US", "de-DE", "nl-NL", "es-ES"]) {
        win.PREFS.numberLocale = loc;
        for (const n of [0, 700, 12000, 150000, 1234567, 1234.5]) {
            assert.equal(win.parseEuroAmount(win.formatEuroAmount(n)), n, `${loc} ${n}`);
        }
    }
    win.PREFS.numberLocale = "";
});

test("Wealth Simulator: amount fields are text with a decimal keypad, no Run button", () => {
    for (const id of ["fcCashAmount", "fcStocksAmount", "fcStocksContribution", "fcBondsAmount", "fcMortgagePrincipal", "fcMonthlyPayment"]) {
        const m = new RegExp(`<input[^>]*id="${id}"[^>]*>`).exec(INDEX);
        assert.ok(m, id);
        assert.match(m[0], /type="text"/, id);
        assert.match(m[0], /inputmode="decimal"/, id);
    }
    assert.ok(!INDEX.includes('id="fcRunBtn"'));
    // phone: the results column comes first, the inputs after it
    assert.match(INDEX, /fc-results-col order-first order-lg-0/);
    assert.match(INDEX, /id="fcStickySum"/);
});

test("Wealth Simulator recomputes on input, debounced", () => {
    const src = read("pfm_features.js");
    assert.match(src, /const FORECAST_AUTORUN_MS = 400;/);
    assert.match(src, /inputsCol\.addEventListener\('input', onInputChange\)/);
    // amounts are read through the parser, never parseFloat of the shown text
    assert.ok(!/parseFloat\((cash|stocks|bonds)AmountInput\.value\)/.test(src));
    assert.ok(!/parseFloat\((mortgagePrincipal|monthlyPayment)Input\.value\)/.test(src));
});
