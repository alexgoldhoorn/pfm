// Pure helpers behind the Utilities page. Every bill here is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();
const plain = (html) => String(html).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const month = (m, total, over = {}) => ({ month: m, total_eur: total, usage: total * 4, unit_cost: 0.25, complete: true, estimated: false, ...over });
const FORM = { kind: "gas", supplier: "Example Gas", period_start: "2030-01-01", period_end: "2030-01-31", usage: "200", total_eur: "50" };

test("chart: newest 12 months, each with the same month a year earlier", () => {
    const rows = [];
    for (let i = 0; i < 24; i += 1) rows.push(month(`${2029 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`, i));
    const model = win.utChartModel(rows, "total_eur");
    assert.equal(model.length, 12);
    assert.deepEqual([model[0].month, model[0].value, model[0].before], ["2030-01", 12, 0]);
    assert.equal(win.utChartModel(rows.slice(0, 5), "usage")[0].before, null);
});

test("chart: a month not fully covered is no comparison and is drawn lighter", () => {
    const model = win.utChartModel([month("2029-01", 40, { complete: false }), month("2030-01", 50, { complete: false })], "total_eur");
    assert.equal(model[1].before, null);
    const svg = win.utChartSvg(model, "total_eur", "kWh", 600);
    assert.match(svg, /opacity="0\.45"/);
    assert.doesNotMatch(svg, /NaN|undefined/);
    assert.equal(win.utChartSvg([], "usage", "kWh", 600), "");
});

test("tiles: no 12-month figure is a dash with the reason, never a part total", () => {
    const tiles = win.utTiles({ unit: "kWh", last_12: null, previous_12: null, complete_months: 5, months: [month("2030-01", 40)] });
    assert.equal(tiles[0].value, "—");
    assert.match(tiles[0].sub, /has 5/);
    assert.match(tiles[3].sub, /160 kWh/);
});

test("tiles: the change against the year before carries its sign", () => {
    const tiles = win.utTiles({
        unit: "m3", complete_months: 24, months: [],
        last_12: { total_eur: 110, usage: 90, unit_cost: 1.2222 }, previous_12: { total_eur: 100, usage: 100, unit_cost: 1 },
    });
    assert.match(tiles[0].sub, /^\+10/);
    assert.match(tiles[1].sub, /^−10/);
    assert.equal(tiles[2].label, "Cost per m³");
    assert.equal(tiles[3].value, "—");
});

test("why it changed: causes and total, or the reason there is no split", () => {
    const change = { delta_eur: 5, causes: { usage: -2, price: 7, fixed: 0, tax: 0, other: 0 }, reason: null, days: 28, against_days: 31 };
    const html = plain(win.utChangeHtml({ previous: change, last_year: null }));
    assert.match(html, /Total change \+/);
    assert.match(html, /covers 28 days, that one 31/);
    const none = plain(win.utChangeHtml({ previous: { ...change, causes: null, reason: "One of the bills has no cost parts." } }));
    assert.match(none, /no cost parts/);
    assert.match(win.utChangeHtml({ previous: null, last_year: null }), /second bill/);
});

test("bills: text is escaped, only a missing charge is red, the rest folds", () => {
    const bill = { id: 1, supplier: "<b>X", unit: "kWh", usage: 1, unit_cost: null, total_eur: 5, period_start: "2030-01-01", period_end: "2030-01-31", status: "waiting", data_through: null };
    const html = win.utBillsHtml([bill, { ...bill, id: 2, status: "not_found", data_through: "2030-03-01" }], 1);
    assert.doesNotMatch(html, /<b>X/);
    assert.equal((html.match(/data-ut-extra hidden/g) || []).length, 1);
    assert.match(win.utStatusHtml({ ...bill, status: "not_found" }), /pfm-chip-bad/);
    assert.doesNotMatch(win.utStatusHtml(bill), /pfm-chip-bad/);
});

test("form: the four parts go together and must add up", () => {
    assert.equal(win.utBillBody(FORM).body.variable_eur, null);
    assert.equal(win.utBillBody({ ...FORM, tax_eur: "5" }).field, "variable_eur");
    const parts = { variable_eur: "30", fixed_eur: "10", tax_eur: "10", other_eur: "0" };
    assert.equal(win.utBillBody({ ...FORM, ...parts }).body.other_eur, 0);
    assert.equal(win.utBillBody({ ...FORM, ...parts, tax_eur: "11" }).field, "total_eur");
});

test("form: what is missing is named by its field", () => {
    for (const key of ["supplier", "period_start", "period_end", "usage", "total_eur"]) {
        assert.equal(win.utBillBody({ ...FORM, [key]: "" }).field, key);
    }
    assert.equal(win.utBillBody({ ...FORM, period_end: "2029-12-31" }).field, "period_end");
});

test("form: usage lines are dropped once the usage or period is changed", () => {
    const origin = { ...FORM, usage: 200, source: "pdf", usage_lines: [{ band: "peak" }] };
    const kept = win.utBillBody(FORM, origin).body;
    assert.equal(kept.usage_lines.length, 1);
    assert.equal(kept.source, "pdf");
    assert.equal(win.utBillBody({ ...FORM, usage: "201" }, origin).body.usage_lines, null);
});

test("link dialog: bank text is escaped; without a row it says what to do", () => {
    const bill = { id: 3, status: "waiting" };
    assert.doesNotMatch(win.utLinkHtml(bill, [{ id: 9, date: "2030-02-01", merchant: "<i>M", account: "A" }]), /<i>M/);
    assert.match(win.utLinkHtml(bill, []), /Import the bank statement/);
    assert.match(win.utLinkHtml({ ...bill, status: "linked", linked_date: "2030-02-01" }, []), /Remove the link/);
});

test("gaps are named", () => {
    assert.equal(win.utGapsText([]), "");
    assert.match(win.utGapsText([{ from: "2030-01-16", to: "2030-01-19" }]), /2030-01-16 to 2030-01-19|16/);
});
