// Budget wide-screen split: which sections go in which column.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();

test("budgetSectionGroups: income and spending first, the rest beside them, order kept", () => {
    const g = win.budgetSectionGroups(["income", "spending", "debt", "investment"]);
    assert.deepEqual([...g.main], ["income", "spending"]);
    assert.deepEqual([...g.side], ["debt", "investment"]);
    const none = win.budgetSectionGroups(undefined);
    assert.deepEqual([...none.main], []);
    assert.deepEqual([...none.side], []);
});
