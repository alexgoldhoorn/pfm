// Design-system cleanup: status tags are chips with a sentence-case word,
// and script scrolls respect reduced motion.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();

test("actionItemSeverityLabel: sentence case, unknown values as sent", () => {
    assert.equal(win.actionItemSeverityLabel("high"), "High");
    assert.equal(win.actionItemSeverityLabel("medium"), "Medium");
    assert.equal(win.actionItemSeverityLabel("low"), "Low");
    assert.equal(win.actionItemSeverityLabel("odd"), "odd");
    assert.equal(win.actionItemSeverityLabel(undefined), "");
});

test("researchVerdictChip: buy good, sell bad, hold and unknown neutral chips", () => {
    assert.equal(win.researchVerdictChip("BUY"), "pfm-chip pfm-tag pfm-chip-good");
    assert.equal(win.researchVerdictChip("sell"), "pfm-chip pfm-tag pfm-chip-bad");
    assert.equal(win.researchVerdictChip("HOLD"), "pfm-chip pfm-tag");
    assert.equal(win.researchVerdictChip(null), "pfm-chip pfm-tag");
    assert.ok(!/bg-/.test(win.researchVerdictChip("BUY")));
});

test("researchVerdictLabel: sentence case, dash when missing", () => {
    assert.equal(win.researchVerdictLabel("BUY"), "Buy");
    assert.equal(win.researchVerdictLabel("hold"), "Hold");
    assert.equal(win.researchVerdictLabel(""), "—");
});

test("pfmScrollBehavior: smooth unless reduced motion is asked for", () => {
    // the test context's matchMedia matches nothing
    assert.equal(win.pfmScrollBehavior(), "smooth");
    const orig = win.matchMedia;
    win.matchMedia = (q) => ({ matches: /reduced-motion/.test(q) });
    try {
        assert.equal(win.pfmScrollBehavior(), "auto");
    } finally {
        win.matchMedia = orig;
    }
});
