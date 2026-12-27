// Duplicate warning on hand entry, and the claimed ids an import save sends
// so two identical statement lines against one stored row add exactly one.
// Example data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAppIntoContext, FEATURE_FILES, readFeatures } from "./helpers.mjs";

const win = loadAppIntoContext();
const JS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(JS_DIR, f), "utf8");

const DUP = { id: 7, date: "2026-03-05", transaction_type: "buy", quantity: 10, price: 25.5, portfolio_id: 1 };

test("manualDuplicateText names date, quantity and price", () => {
    const text = win.manualDuplicateText(DUP, "EUR");
    assert.match(text, /^A matching transaction already exists \(/);
    assert.ok(text.includes(win.Fmt.date("2026-03-05")));
    assert.ok(text.includes("10 at " + win.Fmt.money(25.5, "EUR", 2)));
    assert.match(text, /\)\. Save anyway\?$/);
    assert.equal(win.manualDuplicateText(null, "EUR"), "");
    // a per-share dividend keeps its digits
    assert.ok(win.manualDuplicateText({ ...DUP, price: 0.1234 }, "EUR").includes(win.Fmt.money(0.1234, "EUR", 4)));
});

test("confirmManualDuplicate asks only when the server finds a match", async () => {
    const asked = [];
    const ask = async (o) => { asked.push(o); return false; };
    const api = (dup) => ({ checkTransactionDuplicate: async () => ({ possible_duplicate: dup }) });

    assert.equal(await win.confirmManualDuplicate({ currency: "EUR" }, api(null), ask), true);
    assert.equal(asked.length, 0);

    assert.equal(await win.confirmManualDuplicate({ currency: "EUR" }, api(DUP), ask), false);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].confirmLabel, "Save anyway");
    assert.equal(asked[0].message, win.manualDuplicateText(DUP, "EUR"));

    const yes = async () => true;
    assert.equal(await win.confirmManualDuplicate({}, api(DUP), yes), true);

    // a failed check never blocks a save
    const broken = { checkTransactionDuplicate: async () => { throw new Error("offline"); } };
    assert.equal(await win.confirmManualDuplicate({}, broken, ask), true);
    assert.equal(asked.length, 1);
});

test("the add-transaction form checks before saving, with confirmDialog", () => {
    const f = readFeatures();
    assert.match(f, /if \(!\(await confirmManualDuplicate\(payload, window\.apiClient, confirmDialog\)\)\) return;\s*const res = await window\.apiClient\.createTransaction\(payload\);/);
    assert.ok(read("pfm_core.js").includes("'/api/v1/transactions/duplicate-check?'"));
});

test("importClaimedIds: only flagged rows left out of the save", () => {
    const txs = [
        { is_duplicate: true, duplicate_of: 11 },
        { is_duplicate: false, duplicate_of: null },
        { is_duplicate: true, duplicate_of: 12 },
        { is_duplicate: true },
    ];
    const bks = [{ is_duplicate: true, duplicate_of: 21 }, { is_duplicate: false }];
    // row 2 ticked by hand: its stored row is not claimed, the save decides
    assert.deepEqual(
        JSON.parse(JSON.stringify(win.importClaimedIds(txs, [1, 2], bks, [1]))),
        { claimed_transaction_ids: [11], claimed_booking_ids: [21] },
    );
    assert.deepEqual(
        JSON.parse(JSON.stringify(win.importClaimedIds(txs, [0, 1, 2, 3], bks, [0, 1]))),
        { claimed_transaction_ids: [], claimed_booking_ids: [] },
    );
    assert.deepEqual(
        JSON.parse(JSON.stringify(win.importClaimedIds(null, [], undefined, []))),
        { claimed_transaction_ids: [], claimed_booking_ids: [] },
    );
});

test("every import save that follows a duplicate preview sends the claimed ids", () => {
    const all = ["pfm_core.js", ...FEATURE_FILES].map(read).join("\n");
    const saves = all.match(/saveImportedTransactions\([^)]*_dupAction\(\)[^)]*\)/g) || [];
    assert.equal(saves.length, 3);
    saves.forEach((s) => assert.match(s, /, claimed\)$/));
});
