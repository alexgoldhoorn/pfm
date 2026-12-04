// Pure helpers behind the AI Chat page: send key, tool chips, exports.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();

const MESSAGES = [
    { role: "user", content: "What is my P&L?", ts: "2026-10-23T10:00:00Z" },
    {
        role: "assistant", content: "You are **up 8%**.\n\n| a | b |\n|---|---|", ts: "2026-10-23T10:00:05Z",
        model: "claude-sonnet-5-5", tier: "main",
        tools_used: [{ name: "get_kpis", arguments: {}, ms: 12, ok: true }],
    },
];

test("chatIsSendKey: Enter and Ctrl/Cmd+Enter send, Shift+Enter does not", () => {
    assert.equal(win.chatIsSendKey({ key: "Enter" }), true);
    assert.equal(win.chatIsSendKey({ key: "Enter", ctrlKey: true }), true);
    assert.equal(win.chatIsSendKey({ key: "Enter", metaKey: true }), true);
    assert.equal(win.chatIsSendKey({ key: "Enter", shiftKey: true }), false);
    assert.equal(win.chatIsSendKey({ key: "a" }), false);
});

test("chatIsSendKey: never while an IME is composing", () => {
    assert.equal(win.chatIsSendKey({ key: "Enter", isComposing: true }), false);
    assert.equal(win.chatIsSendKey({ key: "Enter", keyCode: 229 }), false);
    assert.equal(win.chatIsSendKey({ key: "Enter", ctrlKey: true, isComposing: true }), false);
});

test("chatIsSendKey: on a touch screen Enter is a newline, Ctrl/Cmd+Enter sends", () => {
    assert.equal(win.chatIsSendKey({ key: "Enter" }, true), false);
    assert.equal(win.chatIsSendKey({ key: "Enter", shiftKey: true }, true), false);
    assert.equal(win.chatIsSendKey({ key: "Enter", ctrlKey: true }, true), true);
});

test("chatTierLabel: plain words per tier, guessed from the model for old messages", () => {
    assert.equal(win.chatTierLabel("fast"), "Quick");
    assert.equal(win.chatTierLabel("main", "x"), "Standard");
    assert.equal(win.chatTierLabel("heavy"), "Thorough");
    assert.equal(win.chatTierLabel(null, "claude-haiku-5"), "Quick");
    assert.equal(win.chatTierLabel(undefined, "claude-opus-5-5"), "Thorough");
    assert.equal(win.chatTierLabel(null, "llama3"), "");
    assert.equal(win.chatTierLabel(), "");
});

test("chatToolsHtml: empty for no tools, a chip naming each tool otherwise", () => {
    assert.equal(win.chatToolsHtml([]), "");
    assert.equal(win.chatToolsHtml(undefined), "");
    const html = win.chatToolsHtml([
        { name: "get_kpis", arguments: {}, ms: 12, ok: true },
        { name: "get_holdings", arguments: { portfolio_id: "p1" }, ms: 40, ok: false },
    ]);
    assert.match(html, /Used 2 tools: get_kpis, get_holdings/);
    assert.match(html, /12 ms/);
    assert.match(html, /portfolio_id/);
    assert.match(html, /failed/);
    assert.match(html, /^<details class="chat-tools">/);
});

test("chatToolsHtml: singular wording and escaped names", () => {
    const html = win.chatToolsHtml([{ name: "<b>x</b>", arguments: { q: "<s>" } }]);
    assert.match(html, /Used 1 tool: &lt;b&gt;x&lt;\/b&gt;/);
    assert.ok(!html.includes("<s>"));
    assert.ok(!html.includes("ms</span>"), "no duration when ms is missing");
});

test("chatSessionToMarkdown: heading, one section per turn, model and tools", () => {
    const md = win.chatSessionToMarkdown("Dividend review", MESSAGES);
    assert.ok(md.startsWith("# Dividend review\n"));
    assert.match(md, /## You — /);
    assert.match(md, /## Assistant \(claude-sonnet-5-5\) — /);
    assert.match(md, /What is my P&L\?/);
    assert.match(md, /You are \*\*up 8%\*\*/);
    assert.match(md, /_Tools used: get_kpis_/);
});

test("chatSessionToHtml: a full page with escaped user text and the meta line", () => {
    const html = win.chatSessionToHtml("A <b>name</b>", [
        { role: "user", content: "<script>x</script>", ts: "2026-10-23T10:00:00Z" },
        MESSAGES[1],
    ]);
    assert.ok(html.startsWith("<!doctype html>"));
    assert.match(html, /<title>A &lt;b&gt;name&lt;\/b&gt;<\/title>/);
    assert.ok(!html.includes("<script>x</script>"));
    assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
    assert.match(html, /Assistant · claude-sonnet-5-5 · /);
    assert.match(html, /Tools used: get_kpis/);
    assert.match(html, /class="turn user"/);
});

test("chatExportFilename: slug from the name plus the date and extension", () => {
    const name = win.chatExportFilename("Research: EXA / Q3?", "md");
    assert.match(name, /^research-exa-q3-\d{4}-\d{2}-\d{2}\.md$/);
    assert.match(win.chatExportFilename("", "html"), /^chat-\d{4}-\d{2}-\d{2}\.html$/);
});

// The chat panel takes its height from the measured viewport, so it reaches
// the bottom of the screen whatever the browser's toolbars or top bar do.
test("chatPanelHeight: fills from the panel's top to the bottom of the viewport", () => {
    assert.equal(win.chatPanelHeight({ viewportH: 844, panelTop: 57, bottomGap: 0, min: 300 }), 787);
    assert.equal(win.chatPanelHeight({ viewportH: 740, panelTop: 57, bottomGap: 0, min: 300 }), 683);
});

test("chatPanelHeight: keeps the page's bottom padding free", () => {
    assert.equal(win.chatPanelHeight({ viewportH: 1024, panelTop: 136, bottomGap: 16, min: 420 }), 872);
});

test("chatPanelHeight: never below the minimum, and whole pixels", () => {
    assert.equal(win.chatPanelHeight({ viewportH: 390, panelTop: 136, bottomGap: 16, min: 420 }), 420);
    assert.equal(win.chatPanelHeight({ viewportH: 700.6, panelTop: 57.2, bottomGap: 0, min: 300 }), 643);
});

test("chatPanelHeight: no usable measurement gives null (CSS fallback stays)", () => {
    assert.equal(win.chatPanelHeight({ viewportH: 0, panelTop: 57, bottomGap: 0, min: 300 }), null);
    assert.equal(win.chatPanelHeight({ viewportH: NaN, panelTop: 57, bottomGap: 0, min: 300 }), null);
    assert.equal(win.chatPanelHeight({}), null);
});
