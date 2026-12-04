// Assets abroad (Modelo 720 / 721): the Tax-tab card's model and markup.
// Invented data only. Run: make test-js
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const w = loadAppIntoContext();
w.METRIC_HELP = w.METRIC_HELP || {};

const row = {
    portfolio_id: 3, custodian: "Example <Broker> DE", country: "DE", kind: "position",
    name: "Example Corp", symbol: "US0000000001", isin: "US0000000001", quantity: 200,
    value_eur: 60000, q4_average_eur: null, price_date: "2025-12-30", stale_price: false,
};
const blockOf = (over) => ({
    key: "securities", form: "720", label: "Securities and funds", value_eur: 60000,
    q4_average_eur: null, threshold_eur: 50000, refile_increase_eur: 20000,
    last_declared: null, declared: null, verdict: "file",
    reason: "The value of €60,000.00 is above the €50,000 threshold.", rows: [row], ...over,
});
const data = (over) => ({
    year: 2025, as_of: "2025-12-31", provisional: false,
    deadline: { from: "2026-01-01", to: "2026-03-31", days_left: 40 },
    blocks: [
        blockOf({ key: "accounts", label: "Accounts", value_eur: 1000, q4_average_eur: 1200, verdict: "no_need", rows: [] }),
        blockOf(),
        blockOf({ key: "crypto", form: "721", label: "Crypto", value_eur: 0, verdict: "incomplete", rows: [] }),
    ],
    unclassified: [], not_covered: [], warnings: [], note: "Informational only.", ...over,
});

test("foreignAssetsModel: one entry per block with a label and tone per verdict", () => {
    const m = w.foreignAssetsModel(data());
    assert.deepEqual(Array.from(m.blocks, b => b.key), ["accounts", "securities", "crypto"]);
    assert.deepEqual(Array.from(m.blocks, b => b.verdictLabel), ["No need to file", "File Modelo 720", "Incomplete"]);
    assert.deepEqual(Array.from(m.blocks, b => b.verdictTone), ["", "bad", "warn"]);
    assert.equal(m.blocks[0].q4Eur, 1200);
    assert.equal(m.blocks[1].q4Eur, null);
    assert.equal(m.provisional, false);
});

test("foreignAssetsModel: refile, and a filed block reads Filed", () => {
    const m = w.foreignAssetsModel(data({ blocks: [
        blockOf({ verdict: "refile" }),
        blockOf({ key: "crypto", form: "721", declared: { value_eur: 60000, filed_on: "2026-02-01" } }),
    ] }));
    assert.equal(m.blocks[0].verdictLabel, "File Modelo 720 again");
    assert.equal(m.blocks[0].verdictTone, "bad");
    assert.equal(m.blocks[1].verdictLabel, "Filed");
    assert.equal(m.blocks[1].verdictTone, "good");
});

test("foreignAssetsModel: only a due block of a closed year can be recorded", () => {
    const closed = w.foreignAssetsModel(data());
    assert.deepEqual(Array.from(closed.blocks, b => b.canRecord), [false, true, false]);
    const open = w.foreignAssetsModel(data({ provisional: true }));
    assert.deepEqual(Array.from(open.blocks, b => b.canRecord), [false, false, false]);
    const filed = w.foreignAssetsModel(data({ blocks: [blockOf({ declared: { value_eur: 1, filed_on: null } })] }));
    assert.equal(filed.blocks[0].canRecord, false);
    assert.equal(filed.blocks[0].canUndo, true);
});

test("foreignAssetsModel: an empty or missing response does not throw", () => {
    assert.equal(w.foreignAssetsModel(null).blocks.length, 0);
    assert.equal(w.foreignAssetsModel({}).unclassified.length, 0);
});

test("foreignAssetsCardHtml: verdict tags, escaped custodian, rows behind details", () => {
    const html = w.foreignAssetsCardHtml(data());
    assert.match(html, /data-testid="foreignAssets"/);
    assert.match(html, /File Modelo 720/);
    assert.match(html, /pfm-tag/);
    assert.match(html, /Example &lt;Broker&gt; DE/);
    assert.doesNotMatch(html, /<Broker>/);
    assert.match(html, /<details/);
    assert.match(html, /US0000000001/);
    assert.match(html, /recordForeignDeclaration\(2025, 'securities'\)/);
    assert.match(html, /Informational only\./);
    assert.doesNotMatch(html, /badge bg-|text-bg-/);
});

test("foreignAssetsCardHtml: a provisional year says so and offers no recording", () => {
    const html = w.foreignAssetsCardHtml(data({ provisional: true, as_of: "2026-12-04", year: 2026 }));
    assert.match(html, /so far/i);
    assert.doesNotMatch(html, /recordForeignDeclaration/);
});

test("foreignAssetsCardHtml: unclassified accounts are named with their suggestion", () => {
    const html = w.foreignAssetsCardHtml(data({ unclassified: [
        { portfolio_id: 9, name: "Example <Unset>", account_type: "brokerage", suggested_country: "NL" },
        { portfolio_id: 10, name: "Example Bank", account_type: "bank", suggested_country: null },
    ] }));
    assert.match(html, /Example &lt;Unset&gt; \(probably NL\)/);
    assert.match(html, /Example Bank/);
    assert.match(html, /showPage\('portfolios'\)/);
});

test("foreignAssetsCardHtml: nothing abroad reads as a plain sentence", () => {
    const html = w.foreignAssetsCardHtml(data({ blocks: [
        blockOf({ key: "accounts", value_eur: 0, verdict: "no_need", rows: [] }),
        blockOf({ value_eur: 0, verdict: "no_need", rows: [] }),
        blockOf({ key: "crypto", form: "721", value_eur: 0, verdict: "no_need", rows: [] }),
    ] }));
    assert.match(html, /Nothing is recorded as held outside Spain/);
});

test("foreignAssetsCardHtml: a row without a value shows a dash, a stale price its date", () => {
    const html = w.foreignAssetsCardHtml(data({ blocks: [blockOf({ rows: [
        { ...row, value_eur: null, price_date: null },
        { ...row, name: "Example Old", stale_price: true, price_date: "2025-12-01" },
    ] })] }));
    assert.match(html, /No price/);
    assert.match(html, /Price of/);
});

test("foreignAssetsCardHtml: points at the year that is due now when another is shown", () => {
    const html = w.foreignAssetsCardHtml(data({ year: 2026, provisional: true, as_of: "2026-02-01", due_now_year: 2025 }));
    assert.match(html, /The return due now is for 2025/);
    assert.match(html, /showForeignAssetsYear\(2025\)/);
    const same = w.foreignAssetsCardHtml(data({ due_now_year: 2025 }));
    assert.doesNotMatch(same, /The return due now/);
    assert.doesNotMatch(w.foreignAssetsCardHtml(data()), /The return due now/);
});

test("foreignAssetsCardHtml: an old bank balance shows its date as a balance, not a price", () => {
    const html = w.foreignAssetsCardHtml(data({ blocks: [blockOf({ key: "accounts", label: "Accounts", rows: [
        { ...row, kind: "bank_account", name: "Example Bank NL", isin: null, quantity: null, stale_price: true, price_date: "2025-02-01" },
    ] })] }));
    assert.match(html, /Balance of/);
    assert.doesNotMatch(html, /Price of/);
});
