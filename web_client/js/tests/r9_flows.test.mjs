// Round 9, flows: the deferred-delete race (rows pending deletion stay out of
// re-renders, a 404 counts as deleted), Undo labels, error wording outside
// forms, import undo. Example data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();
const JS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(JS_DIR, f), "utf8");

function fakeEnv() {
    let now = 0;
    let seq = 0;
    const timers = new Map();
    const toasts = [];
    const notes = [];
    const env = {
        now: () => now,
        setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; },
        clearTimer: (id) => { timers.delete(id); },
        notify: (msg, level) => notes.push({ msg, level }),
        withKeepalive: (fn) => fn(),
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
        for (let i = 0; i < 8; i++) await Promise.resolve();
    }
    return { env, advance, toasts, notes };
}

const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

// ── Task 1: the deferred-delete race ─────────────────────────────────────

test("isPending: a row waiting for Undo is pending; Undo releases it", async () => {
    const f = fakeEnv();
    const q = win.createDeferredDeleteQueue(f.env);
    q.add({ label: "buy EXCO", kind: "transaction", key: 7, commit: async () => {} });
    assert.equal(q.isPending("transaction", 7), true);
    // the key matches whether the caller has a number or a dataset string
    assert.equal(q.isPending("transaction", "7"), true);
    assert.equal(q.isPending("booking", 7), false);
    assert.equal(q.isPending("transaction", 8), false);
    f.toasts[0].onUndo();
    assert.equal(q.isPending("transaction", 7), false);
});

test("isPending: stays true while the DELETE is in flight and until the reload ran", async () => {
    const f = fakeEnv();
    const q = win.createDeferredDeleteQueue(f.env);
    let release;
    const gate = new Promise((r) => { release = r; });
    const seenAtReload = [];
    q.add({
        label: "goal",
        kind: "goal",
        key: 3,
        commit: () => gate,
        onCommitted: () => { seenAtReload.push(q.isPending("goal", 3)); },
    });
    await f.advance(8000);
    // sent, no answer yet: a re-render now must still leave the row out
    assert.equal(q.isPending("goal", 3), true);
    release();
    await settle();
    // the reload ran while the key was still held, then it was released
    assert.deepEqual(seenAtReload, [true]);
    assert.equal(q.isPending("goal", 3), false);
});

test("deferredDelete: a 404 on the DELETE counts as deleted (no danger toast, no restore)", async () => {
    const f = fakeEnv();
    const q = win.createDeferredDeleteQueue(f.env);
    const log = [];
    let reloaded = 0;
    q.add({
        label: "sell EXCO",
        kind: "transaction",
        key: 9,
        removeUi: () => log.push("remove"),
        restoreUi: (why) => log.push("restore:" + why),
        commit: async () => { throw Object.assign(new Error("Transaction not found"), { status: 404 }); },
        onCommitted: () => { reloaded++; },
    });
    await f.advance(8000);
    assert.deepEqual(log, ["remove"]);
    assert.equal(f.notes.length, 0);
    assert.equal(reloaded, 1);
    assert.equal(q.isPending("transaction", 9), false);
});

test("deferredDelete: another failure restores, says so and releases the key", async () => {
    const f = fakeEnv();
    const q = win.createDeferredDeleteQueue(f.env);
    q.add({
        label: "rule",
        kind: "spending-rule",
        key: 4,
        commit: async () => { throw Object.assign(new Error(""), { status: 500 }); },
    });
    await f.advance(8000);
    assert.equal(f.notes.length, 1);
    assert.match(f.notes[0].msg, /^Could not delete rule: the server hit an internal error\. It is back in the list\.$/);
    assert.equal(q.isPending("spending-rule", 4), false);
});

test("deferredDelete: a later reload of another row keeps a still-pending row out", async () => {
    const f = fakeEnv();
    const q = win.createDeferredDeleteQueue(f.env);
    q.add({ label: "a", kind: "goal", key: 1, commit: async () => {}, delay: 1000 });
    q.add({ label: "b", kind: "goal", key: 2, commit: async () => {} });
    await f.advance(1000);
    // "a" is deleted, "b" still waits: both stay out of any re-render
    assert.equal(q.isPending("goal", 1), true);
    assert.equal(q.isPending("goal", 2), true);
    await f.advance(7000);
    assert.equal(q.isPending("goal", 1), false);
    assert.equal(q.isPending("goal", 2), false);
});

test("withoutPendingDeletes asks the app queue; the row is back once it is no longer pending", () => {
    const rows = [{ id: 11, name: "Example A" }, { id: 12, name: "Example B" }];
    const q = win.pfmDeletes;
    const orig = q.isPending;
    let pending = new Set(["r9-test:11"]);
    q.isPending = (kind, id) => pending.has(`${kind}:${id}`);
    try {
        assert.deepEqual(win.withoutPendingDeletes("r9-test", rows).map((r) => r.id), [12]);
        assert.equal(win.isPendingDelete("r9-test", 11), true);
        // a custom key (watchlist rows are keyed by symbol)
        assert.deepEqual(win.withoutPendingDeletes("r9-test", [{ s: 11 }, { s: 5 }], (r) => r.s).map((r) => r.s), [5]);
        assert.equal(win.withoutPendingDeletes("r9-test", null).length, 0);
        pending = new Set();
        assert.deepEqual(win.withoutPendingDeletes("r9-test", rows).map((r) => r.id), [11, 12]);
    } finally {
        q.isPending = orig;
    }
});

test("every deferredDeleteRow caller names its kind and key, and that kind's renderer skips pending rows", () => {
    const all = ["pfm_pages.js", "pfm_analytics.js", "pfm_features.js"].map(read).join("\n");
    const calls = [...all.matchAll(/deferredDeleteRow\([^,]+, \{([\s\S]*?)commit:/g)].map((m) => m[1]);
    assert.ok(calls.length >= 16, `found ${calls.length} callers`);
    const kinds = new Set();
    for (const body of calls) {
        const kind = body.match(/kind: '([a-z-]+)'/);
        assert.ok(kind, `a deferredDeleteRow caller has no kind: ${body.slice(0, 120)}`);
        assert.match(body, /key: /, `${kind[1]} has no key`);
        kinds.add(kind[1]);
    }
    for (const kind of kinds) {
        const filtered = all.includes(`withoutPendingDeletes('${kind}'`)
            || (kind === "transaction" || kind === "booking") && /isPendingDelete\(r\.isBooking \? 'booking' : 'transaction', r\.id\)/.test(all);
        assert.ok(filtered, `the renderer of ${kind} does not skip pending rows`);
    }
    assert.equal(kinds.size, 16);
});

// ── Task 4: Undo labels ───────────────────────────────────────────────────

test("undoLabel adds the details that tell two rows apart", () => {
    assert.equal(win.undoLabel("buy EXCO", ["5 Jan 2026", "€1,000.00"]), "buy EXCO (5 Jan 2026, €1,000.00)");
    assert.equal(win.undoLabel("goal", []), "goal");
    assert.equal(win.undoLabel("rate period", ["", null, "3.000%"]), "rate period (3.000%)");
    assert.equal(win.undoLabel("", "x"), "item (x)");
});

test("no generic Undo labels are left", () => {
    const all = ["pfm_analytics.js", "pfm_features.js"].map(read).join("\n");
    for (const generic of [
        "label: 'net worth item',", "label: 'fixed deposit',", "label: 'cash-flow entry',",
        "label: 'rate period',", "label: 'account valuation',", "label: 'cash booking',",
        "label: symbol ? `${symbol} transaction` : 'transaction',",
    ]) {
        assert.ok(!all.includes(generic), `still generic: ${generic}`);
    }
});

// ── Task 3: error text outside forms ─────────────────────────────────────

const httpErr = (message, status) => Object.assign(new Error(message), status ? { status } : {});

test("errText: an unreachable AI service reads as plain words, never the Python trace", () => {
    const ollama = httpErr("Category suggestion failed: Example (example-model) generate failed after 3 attempts: "
        + "HTTPConnectionPool(host='192.0.2.1', port=11434): Max retries exceeded with url: /api/generate "
        + "(Caused by NewConnectionError('<conn>: Failed to establish a new connection: [Errno 111] Connection refused'))", 502);
    assert.equal(win.errText(ollama), "the AI service isn't reachable right now. Nothing was changed");
    assert.equal(win.errSentence(ollama), "The AI service isn't reachable right now. Nothing was changed.");
    // the Anthropic SDK's own wording
    assert.equal(win.errText(httpErr("Chat failed: Anthropic (claude-x) generate failed after 2 attempts: Connection error.", 502)),
        "the AI service isn't reachable right now. Nothing was changed");
    // the Ollama client's own wording
    assert.equal(win.errText(httpErr("Category suggestion failed: Ollama (llama3.2) generate failed after 3 attempts: "
        + "Cannot connect to Ollama at http://192.0.2.1:11434. Is Ollama running?", 502)),
        "the AI service isn't reachable right now. Nothing was changed");
    // a connection error the chat returns without any provider words, on its 502
    assert.equal(win.errText(httpErr("[Errno 111] Connection refused", 502)), "the AI service isn't reachable right now. Nothing was changed");
});

test("errText: other LLM 502s say the AI could not answer; it stays an error", () => {
    assert.equal(win.errText(httpErr("Chat failed: Anthropic (claude-x) generate failed after 3 attempts: 429 rate limited", 502)),
        "the AI service could not answer right now. Nothing was changed");
    assert.equal(win.errText(httpErr("Suggestion failed: Expecting value: line 1 column 1 (char 0)", 502)),
        "the AI service could not answer right now. Nothing was changed");
    // a 502 that is not about the AI keeps its own detail
    assert.equal(win.errText(httpErr("Sheets pull failed: quota exceeded", 502)), "Sheets pull failed: quota exceeded");
    // a non-AI connection failure on the server
    assert.equal(win.errText(httpErr("HTTPSConnectionPool(host='example.com', port=443): Max retries exceeded", 500)),
        "a service the server needs is not reachable right now");
    // the browser's own network failure is unchanged
    assert.equal(win.errText(new TypeError("Failed to fetch")), "no connection to the server");
});

test("errSentence capitalises and ends with one full stop", () => {
    assert.equal(win.errSentence(new TypeError("Failed to fetch")), "No connection to the server.");
    assert.equal(win.errSentence("Budget 7 not found."), "Budget 7 not found.");
    assert.equal(win.errSentence(null), "Unknown error.");
});

test("notify(… err.message) is left only inside add/edit form save handlers (the forms work)", () => {
    const files = ["pfm_core.js", "pfm_analytics.js", "pfm_features.js"];
    const left = files.flatMap((f) => read(f).split("\n")
        .filter((l) => /notify\(.*\b(err|e|error)\.message/.test(l)).map((l) => l.trim()));
    // the forms round owns these: each is the catch of a form submit/save
    assert.ok(left.length <= 13, `${left.length} raw messages left:\n${left.join("\n")}`);
    const chat = read("pfm_features.js");
    assert.ok(!chat.includes("'Error: ' + err.message, new Date()"), "chat send still shows the raw message");
    assert.ok(!/status\.textContent = err\.message; \}\n\s*\}\);\n\s*\}\n\s*if \(saveBtn/.test(chat), "import suggestions still show the raw message");
});

// ── Task 2: Undo import ──────────────────────────────────────────────────

test("importUndoConfirmText names the count of each kind and what comes back", () => {
    const text = win.importUndoConfirmText({ batch_id: "b1", counts: { transactions: 2, bookings: 1, deposits: 0, bank_rows: 0, overwritten: 1 } });
    assert.match(text, /^Remove the 2 transactions and 1 cash movement this import added\?/);
    assert.match(text, /1 existing row it overwrote gets its previous values back\./);
    assert.match(text, /Rows that were there before the import stay\./);
    assert.match(win.importUndoConfirmText({ counts: { bank_rows: 3 } }), /^Remove the 3 bank rows this import added\?/);
    assert.equal(win.importUndoCountText({ transactions: 1, bookings: 2, bank_rows: 1 }), "1 transaction, 2 cash movements and 1 bank row");
    assert.equal(win.importUndoCountText({}), "");
});

test("importUndoResultText says what was removed, put back and kept", () => {
    assert.equal(win.importUndoResultText({ removed: { transactions: 2, bookings: 1 }, restored: 0, kept: 0 }),
        "Import undone: removed 2 transactions and 1 cash movement.");
    assert.equal(win.importUndoResultText({ removed: { transactions: 0 }, restored: 1, kept: 1 }),
        "Import undone. 1 row put back as before. 1 changed since the import was kept.");
});

test("addUndoImportAction adds the action only when the import wrote rows", () => {
    const m = win.addUndoImportAction({ actions: [{ label: "View transactions" }] }, { batch_id: "abc", counts: {} });
    assert.deepEqual(m.actions.map((a) => a.label), ["View transactions", "Undo import"]);
    const undo = m.actions[1];
    assert.equal(undo.afterHidden, true);
    assert.equal(undo.danger, true);
    assert.equal(win.addUndoImportAction({ actions: [] }, null).actions.length, 0);
    assert.equal(win.addUndoImportAction({}, { counts: {} }).actions, undefined);
});

test("every import result path can offer Undo import", () => {
    const core = read("pfm_core.js");
    assert.match(core, /function showImportResult\(result, opts\) \{[\s\S]{0,300}addUndoImportAction\(model, result && result\.undo/);
    assert.match(read("pfm_features.js"), /addUndoImportAction\(model, res && res\.undo\);\n\s*showResultDialog\(model\);/);
});

// ── Task 4: wording ──────────────────────────────────────────────────────

test("importNothingSelectedText: all duplicates says so, like the bank import", () => {
    const dup = { is_duplicate: true };
    assert.equal(win.importNothingSelectedText([dup, dup], [dup], []), "Nothing new to import: all 3 rows are already in pfm.");
    assert.equal(win.importNothingSelectedText([dup], [], []), "Nothing new to import: all 1 row is already in pfm.");
    assert.equal(win.importNothingSelectedText([dup, {}], [], []), "No rows selected: tick the rows to import.");
    const all = ["pfm_core.js", "pfm_features.js"].map(read).join("\n");
    assert.ok(!all.includes("notify('No data selected.')"));
});

test("the import preview no longer says bookings were auto-saved", () => {
    assert.ok(!read("pfm_core.js").includes("auto-saved`"));
});

test("inline category and budget edits offer Undo with the previous value", () => {
    const f = read("pfm_features.js");
    assert.match(f, /pfmUndoChangeToast\(\{\s*message: `Category of[\s\S]{0,300}restore: \(\) => window\.apiClient\.updateSpendingCategory\(row\.id, previous\)/);
    assert.match(f, /pfmUndoChangeToast\(\{[\s\S]{0,300}restore: \(\) => window\.apiClient\.updateBudgetLine\(budgetId, lineId, \{ monthly_amount: before \}\)/);
});
