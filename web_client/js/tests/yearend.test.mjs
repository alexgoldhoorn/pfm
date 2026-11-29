// Pure helpers behind the year-end additions to the tax optimizer card.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();

test("taxDeadlineHtml: days left, urgent colour inside 30 days", () => {
    const soon = win.taxDeadlineHtml({ deadline: { date: "2026-12-31", days_left: 12 } });
    assert.match(soon, /12 days/);
    assert.match(soon, /text-danger/);
    const far = win.taxDeadlineHtml({ deadline: { date: "2026-12-31", days_left: 90 } });
    assert.ok(!far.includes("text-danger"));
    assert.match(win.taxDeadlineHtml({ deadline: { date: "2026-12-31", days_left: 1 } }), /1 day</);
});

test("taxDeadlineHtml: carry-forward only when non-zero, by year", () => {
    assert.ok(!win.taxDeadlineHtml({ carry_forward: { total_eur: 0, by_year: {} } }).includes("carry-forward"));
    const html = win.taxDeadlineHtml({ carry_forward: { total_eur: 500, by_year: { 2024: 200, 2025: 300 } }, base_after_carry_forward_eur: 1200 });
    assert.match(html, /carry-forward/);
    assert.match(html, /2024/);
    assert.match(html, /2025/);
    assert.match(html, /Taxable base after carry-forward/);
});

test("taxDeadlineHtml: empty object gives empty string", () => {
    assert.equal(win.taxDeadlineHtml({}), "");
    assert.equal(win.taxDeadlineHtml(null), "");
});

test("taxCandidateRowHtml: harvestable shows tax saved and until date", () => {
    const html = win.taxCandidateRowHtml({ symbol: "AAA", name: "Alpha", unrealised_loss_eur: -400, tax_saved_eur: 76, last_buy: "2025-01-02", can_harvest_until: "2026-12-31" }, {});
    assert.match(html, /pfm-chip-good">Harvestable</);
    assert.match(html, /until/);
    assert.match(html, /text-success/);
    // Name first, the symbol muted under it.
    assert.match(html, /<td class="pfm-m-c1">Alpha<div class="small text-muted">AAA<\/div><\/td>/);
    assert.ok(!html.includes("bg-success"));
});

test("taxCandidateRowHtml: blocked symbol shows the 2-month marker with date", () => {
    const html = win.taxCandidateRowHtml({ symbol: "aaa", name: "<x>", unrealised_loss_eur: -400, tax_saved_eur: 76 }, { AAA: { symbol: "AAA", until: "2027-01-15" } });
    assert.match(html, /pfm-chip-warn">Blocked by the 2-month rule until/);
    assert.ok(!html.includes("Harvestable"));
    assert.ok(!html.includes("bg-warning"));
    assert.ok(!html.includes("<x>"));
});

test("taxCandidateRowHtml: no tax saved stays neutral, not green", () => {
    const html = win.taxCandidateRowHtml({ symbol: "AAA", name: "Alpha", unrealised_loss_eur: -400, tax_saved_eur: 0 }, {});
    assert.ok(!html.includes("text-success"));
});

test("taxHarvestPointerHtml: count and total, links to the optimizer instead of a second list", () => {
    const html = win.taxHarvestPointerHtml([{ symbol: "AAA", unrealised_loss_eur: -100 }, { symbol: "BBB", unrealised_loss_eur: -50 }]);
    assert.match(html, /2 positions are at a loss/);
    assert.match(html, /−€150\.00/);
    assert.match(html, /href="#anTaxOptimizerCard"/);
    assert.ok(!html.includes("<table"));
    assert.match(win.taxHarvestPointerHtml([]), /No positions are currently at a loss/);
    assert.match(win.taxHarvestPointerHtml([{ unrealised_loss_eur: -1 }]), /1 position is at a loss/);
});

test("anSignTone: zero and missing are neutral", () => {
    assert.equal(win.anSignTone(0), "");
    assert.equal(win.anSignTone(0.001), "");
    assert.equal(win.anSignTone(null), "");
    assert.equal(win.anSignTone("12.5"), "pos");
    assert.equal(win.anSignTone(-3), "neg");
});

test("anKpiTile: a neutral card, tone only when given, label escaped", () => {
    const plain = win.anKpiTile({ label: "Est. <tax> saved", value: "1" });
    assert.match(plain, /class="card kpi-card pfm-kpi-compact h-100"/);
    assert.ok(!plain.includes("data-tone"));
    assert.ok(!plain.includes("<tax>"));
    assert.ok(!/bg-success|border-danger|bg-light/.test(plain));
    assert.match(win.anKpiTile({ label: "x", value: "1", tone: "pos" }), /data-tone="pos"/);
});

test("anHoldingHtml: name first, symbol muted, no duplicate when equal", () => {
    assert.equal(win.anHoldingHtml("Example Corp", "US0000000001"), 'Example Corp <span class="small text-muted">US0000000001</span>');
    assert.equal(win.anHoldingHtml("", "US0000000001"), "US0000000001");
    assert.equal(win.anHoldingHtml("AAA", "AAA"), "AAA");
    assert.match(win.anHoldingHtml("A<b>", "S", true), /A&lt;b&gt;<div class="small text-muted">S<\/div>/);
});
