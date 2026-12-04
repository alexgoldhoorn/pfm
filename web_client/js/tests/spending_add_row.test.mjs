// "Add bank transaction" on Spending: the form values become one
// /spending/save row. Example data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OK = { date: "2026-11-20", description: " Plumber ", amount: "85.5", currency: "eur", category: "", direction: "out" };

test("money out is saved negative, trimmed, uncategorized by default", () => {
    assert.deepEqual({ ...win.spManualRow(OK).row }, {
        date: "2026-11-20", description: "Plumber", amount: -85.5, currency: "EUR", category: "uncategorized",
    });
});

test("money in keeps the amount positive and the chosen category", () => {
    const { row } = win.spManualRow({ ...OK, direction: "in", category: " Salary " });
    assert.equal(row.amount, 85.5);
    assert.equal(row.category, "Salary");
});

test("blank currency falls back to EUR", () => {
    assert.equal(win.spManualRow({ ...OK, currency: "" }).row.currency, "EUR");
});

test("each missing or bad field has its own message", () => {
    assert.equal(win.spManualRow({ ...OK, date: "" }).error, "Enter a date.");
    assert.equal(win.spManualRow({ ...OK, description: "  " }).error, "Enter a description.");
    assert.equal(win.spManualRow({ ...OK, amount: "" }).error, "Enter an amount above 0.");
    assert.equal(win.spManualRow({ ...OK, amount: "0" }).error, "Enter an amount above 0.");
    assert.equal(win.spManualRow({ ...OK, amount: "NaN" }).error, "Enter an amount above 0.");
    assert.equal(win.spManualRow({ ...OK, currency: "EURO" }).error, "Currency is a 3-letter code, e.g. EUR.");
});

test("the Spending page has the button and the form", () => {
    const html = readFileSync(join(ROOT, "index.html"), "utf8");
    assert.ok(html.includes('data-bs-target="#spAddModal"'));
    for (const id of ["spAddForm", "spAddAccount", "spAddDirOut", "spAddDirIn", "spAddDate", "spAddAmount", "spAddCurrency", "spAddDescription", "spAddCategory", "spAddError", "spAddSaveBtn"]) {
        assert.ok(html.includes(`id="${id}"`), id);
    }
});
