// Broker cash check on Diagnostics › Data quality: the "Broker says" and
// "Gap" cells, the overview chip and the chat hand-off. Invented figures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();

const ROW = {
    portfolio_id: 4,
    portfolio_name: "Example <Broker>",
    implied_cash: 2000,
    actual_cash: 1500,
    actual_cash_amount: 1500,
    actual_cash_currency: "EUR",
    actual_cash_as_of: "2025-02-01",
    actual_cash_source: "manual",
    cash_gap: 500,
    cash_gap_threshold: 80,
    cash_gap_over: true,
    cash_figure_stale: false,
};

test("dqBrokerCashHtml: an Add button without a figure", () => {
    const html = win.dqBrokerCashHtml({ portfolio_id: 4, portfolio_name: "Example <Broker>", actual_cash: null });
    assert.match(html, /dq-cash-edit/);
    assert.match(html, /Add broker cash for Example &lt;Broker&gt;/);
    assert.doesNotMatch(html, /<Broker>/);
});

test("dqBrokerCashHtml: a typed figure can be edited and cleared, an API one only edited", () => {
    const html = win.dqBrokerCashHtml(ROW);
    assert.match(html, /1,500\.00/);
    assert.match(html, /typed in/);
    assert.match(html, /dq-cash-clear/);
    const api = win.dqBrokerCashHtml({ ...ROW, actual_cash_source: "account_valuation" });
    assert.match(api, /Account API/);
    assert.doesNotMatch(api, /dq-cash-clear/);
});

test("dqBrokerCashHtml: a foreign figure also shows its euro value", () => {
    const html = win.dqBrokerCashHtml({ ...ROW, actual_cash_currency: "USD", actual_cash_amount: 300, actual_cash: 150 });
    assert.match(html, /\$300\.00/);
    assert.match(html, /€150\.00/);
});

test("dqCashGapHtml: over the threshold is red and says so in words", () => {
    const html = win.dqCashGapHtml(ROW, "open");
    assert.match(html, /text-danger/);
    assert.match(html, /over €80/);
});

test("dqCashGapHtml: a stale figure warns instead, a checked one is neutral", () => {
    const stale = win.dqCashGapHtml({ ...ROW, cash_figure_stale: true }, "open");
    assert.doesNotMatch(stale, /text-danger/);
    assert.match(stale, /cash figure dated .*trades since then/);
    const checked = win.dqCashGapHtml(ROW, "checked");
    assert.doesNotMatch(checked, /text-danger|text-warning/);
});

test("dqCashGapHtml: within the threshold, and no figure", () => {
    const html = win.dqCashGapHtml({ ...ROW, cash_gap: 20, cash_gap_over: false }, "open");
    assert.match(html, /within €80/);
    assert.doesNotMatch(html, /text-danger/);
    assert.match(win.dqCashGapHtml({ cash_gap: null }, "open"), /—/);
});

test("diagOverviewModel counts open cash findings", () => {
    const cash = [
        { key: "cash:4:500", severity: "warning" },
        { key: "cash:5:-100", severity: "info" },
    ];
    const state = { dups: [], susp: [], cash, acks: { "dq:cash:5:-100": { status: "checked" } } };
    const { chips, badges } = win.diagOverviewModel(state, "2026-11-30T10:00:00Z");
    const dq = chips.find((c) => c.key === "dq");
    assert.equal(dq.value, "1 open finding · 1 checked");
    assert.equal(dq.tone, "danger");
    assert.equal(badges.dq, 1);
});

test("dqFindingChatPrompt('cash') names the portfolio, the figures and the id", () => {
    const text = win.dqFindingChatPrompt("cash", {
        key: "cash:4:500",
        portfolio_name: "Example Broker",
        implied_cash: 2000,
        actual_cash: 1500,
        actual_as_of: "2025-02-01",
        gap: 500,
        threshold: 80,
        stale: true,
    });
    assert.match(text, /Example Broker/);
    assert.match(text, /Finding id: dq:cash:4:500/);
    assert.match(text, /older than the latest trade/);
});

test("dqBrokerCashHtml: a bank account gets no broker cash control", () => {
    assert.match(win.dqBrokerCashHtml({ portfolio_id: 9, account_type: "bank", actual_cash: null }), /—/);
});
