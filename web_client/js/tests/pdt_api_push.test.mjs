// Text helpers behind the "Push to PDT" card (Import/Export, Sync tab).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();

test("pdtApiCountsText names only the kinds with rows, singular for one", () => {
    assert.equal(win.pdtApiCountsText({ transactions: 3, dividends: 1, bookings: 0 }), "3 transactions, 1 dividend");
    assert.equal(win.pdtApiCountsText({ transactions: 0, dividends: 0, bookings: 0 }), "");
    assert.equal(win.pdtApiCountsText(null), "");
});

test("pdtApiListHtml escapes server lines and is empty for none", () => {
    assert.equal(win.pdtApiListHtml([]), "");
    const html = win.pdtApiListHtml(["<b>Example Corp</b> refused"]);
    assert.ok(html.includes("&lt;b&gt;Example Corp&lt;/b&gt; refused"));
    assert.ok(!html.includes("<b>"));
});

test("pdtApiNotesHtml lists problems, changed rows, PDT-only rows and notes", () => {
    const html = win.pdtApiNotesHtml({
        problems: ["Broker 'Example Bank' is not in PDT's broker list (2 rows not pushed)."],
        changed: ["buy Example Corp on 2026-01-05 (Example Broker) differs from the copy in PDT; fix it there by hand."],
        only_in_pdt: { transactions: 1, dividends: 0, bookings: 0 },
        notes: ["Example Coin is 'Example' in PDT (EXC, Crypto, EUR)."],
    });
    assert.ok(html.includes("Not pushed: Broker &#39;Example Bank&#39;") || html.includes("Not pushed: Broker 'Example Bank'"));
    assert.ok(html.includes("differs from the copy in PDT"));
    assert.ok(html.includes("Only in PDT, left alone: 1 transaction."));
    assert.ok(html.includes("Example Coin is"));
    assert.equal(win.pdtApiNotesHtml({}), "");
});
