// Pure helpers behind the Decisions page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();

test("decisionStatusMeta maps open, due, reviewed to sentence-case tags", () => {
    assert.equal(win.decisionStatusMeta({ status: "open" }).label, "Open");
    assert.match(win.decisionStatusMeta({ status: "due" }).badge, /pfm-chip-warn/);
    assert.match(win.decisionStatusMeta({ status: "reviewed" }).badge, /pfm-chip pfm-tag/);
    assert.doesNotMatch(win.decisionStatusMeta({ status: "reviewed" }).badge, /bg-/);
    assert.equal(win.decisionStatusMeta({}).label, "Open");
});

test("decisionActionMeta: every action is a neutral tag, unknown ones in sentence case", () => {
    for (const a of ["buy", "dca", "sell", "hold", "traspaso"]) {
        assert.equal(win.decisionActionMeta(a).badge, "badge pfm-chip pfm-tag", a);
    }
    assert.equal(win.decisionActionMeta("dca").label, "DCA");
    assert.equal(win.decisionActionMeta("weird").label, "Weird");
    assert.equal(win.decisionActionMeta("rebalance").label, "Rebalance");
});

test("decisionPriceMoveHtml: empty without price, signed with one", () => {
    assert.equal(win.decisionPriceMoveHtml({ price_at_decision: 10, price_now: null }), "");
    assert.equal(win.decisionPriceMoveHtml({ price_at_decision: null, price_now: 10 }), "");
    const up = win.decisionPriceMoveHtml({ price_at_decision: 10, price_now: 12, price_change_pct: 20, currency: "EUR" });
    assert.match(up, /text-success/);
    assert.match(up, /\+20\.0%/);
    assert.match(up, /→/);
    const down = win.decisionPriceMoveHtml({ price_at_decision: 10, price_now: 9, price_change_pct: -10, currency: "EUR" });
    assert.match(down, /text-danger/);
    // The true minus, never a hyphen.
    assert.match(down, /−10\.0%/);
    const nopct = win.decisionPriceMoveHtml({ price_at_decision: 10, price_now: 9, price_change_pct: null });
    assert.ok(!nopct.includes("%"));
});
