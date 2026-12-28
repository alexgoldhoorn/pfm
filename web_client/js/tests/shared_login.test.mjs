// The return address of a shared login (/?sso=done or /?sso=failed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();

test("sharedLoginOutcome reads only its own parameter", () => {
    assert.equal(win.sharedLoginOutcome("?sso=done"), "done");
    assert.equal(win.sharedLoginOutcome("?a=1&sso=failed&b=2"), "failed");
    for (const search of ["", undefined, "?shared=file", "?sso=", "?sso=doneX", "?xsso=done"]) {
        assert.equal(win.sharedLoginOutcome(search), null, String(search));
    }
});
