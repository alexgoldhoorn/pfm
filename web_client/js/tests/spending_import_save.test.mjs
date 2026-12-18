// Bank statement import: a second click on Save while the first save is
// still running must not post the rows again. Otherwise the second request
// finds every row as a duplicate and its "0 saved" result replaces the
// first one's message. Example data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

function fakeEl() {
    const handlers = {};
    return {
        dataset: {},
        style: {},
        disabled: false,
        textContent: "",
        innerHTML: "",
        value: "",
        addEventListener: (type, fn) => { handlers[type] = fn; },
        click: () => handlers.click && handlers.click(),
    };
}

function setup() {
    const win = loadAppIntoContext();
    const els = {};
    win.document.getElementById = (id) => (els[id] = els[id] || fakeEl());
    win.showImportResult = () => {};
    const posts = [];
    const pending = [];
    win.apiClient = {
        createSpendingRule: async () => ({}),
        saveSpendingTransactions: (accountId, rows) => {
            posts.push(rows.length);
            return new Promise((resolve) => {
                pending.push(() => resolve({ saved: rows.length, duplicates_skipped: 0 }));
            });
        },
    };
    win._spImportPreview = {
        account_portfolio_id: 7,
        rows: [{ date: "2026-12-10", description: "Example Shop", amount: -12.5, currency: "EUR", category: "Groceries" }],
    };
    let savedCalls = 0;
    win._wireSpendingImportModal({
        parseBtn: "p", suggestBtn: "s", saveBtn: "save", preview: "pv", status: "st",
        templateLink: "t", accountSelect: "a", accountName: "n", dupSelectId: "d",
        onSaved: async () => { savedCalls += 1; },
    });
    return { win, els, posts, release: () => pending.forEach((r) => r()), savedCalls: () => savedCalls };
}

test("double click on Save posts the rows once", async () => {
    const ctx = setup();
    const first = ctx.els.save.click();
    const second = ctx.els.save.click();
    ctx.release();
    await Promise.all([first, second]);
    assert.deepEqual(ctx.posts, [1]);
    assert.equal(ctx.els.st.textContent, "Saved 1 row.");
    assert.equal(ctx.savedCalls(), 1);
});

test("Save is disabled while saving and re-enabled after a failure", async () => {
    const ctx = setup();
    ctx.win.apiClient.saveSpendingTransactions = async () => {
        assert.equal(ctx.els.save.disabled, true);
        throw new Error("Save failed");
    };
    await ctx.els.save.click();
    assert.equal(ctx.els.save.disabled, false);
    assert.equal(ctx.els.st.textContent, "Save failed");
});
