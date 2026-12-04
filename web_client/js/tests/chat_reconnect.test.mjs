// AI Chat: a long answer whose connection dropped is picked up from the
// saved thread instead of ending in "No connection to the server."
// Invented data only. Run: make test-js
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const w = loadAppIntoContext();

const user = { role: "user", content: "Example question" };
const answer = { role: "assistant", content: "Example answer", model: "example-model" };

test("chatIsConnectionLoss: a dropped fetch or a timeout, not a server error", () => {
    assert.equal(w.chatIsConnectionLoss(new TypeError("Failed to fetch")), true);
    assert.equal(w.chatIsConnectionLoss(new TypeError("Load failed")), true);
    assert.equal(w.chatIsConnectionLoss(new TypeError("NetworkError when attempting to fetch resource.")), true);
    const aborted = new Error("The operation was aborted"); aborted.name = "AbortError";
    assert.equal(w.chatIsConnectionLoss(aborted), true);
    // The proxy gave up waiting: the server may still be working.
    assert.equal(w.chatIsConnectionLoss(Object.assign(new Error("Gateway Timeout"), { status: 504 })), true);
    assert.equal(w.chatIsConnectionLoss(Object.assign(new Error("AI service failed"), { status: 502 })), false);
    assert.equal(w.chatIsConnectionLoss(Object.assign(new Error("Invalid key"), { status: 401 })), false);
    assert.equal(w.chatIsConnectionLoss(null), false);
});

test("chatSavedAnswer: the assistant turn saved after the question", () => {
    assert.equal(w.chatSavedAnswer([user, answer], 0).content, "Example answer");
    assert.equal(w.chatSavedAnswer({ messages: [user, answer, user, answer] }, 2).content, "Example answer");
    // Still working: only the question is saved, or nothing yet.
    assert.equal(w.chatSavedAnswer([user], 0), null);
    assert.equal(w.chatSavedAnswer([], 0), null);
    // An older answer is not this turn's answer.
    assert.equal(w.chatSavedAnswer([user, answer], 2), null);
    assert.equal(w.chatSavedAnswer([user, answer, user], 2), null);
    assert.equal(w.chatSavedAnswer(null, 0), null);
});

test("chatAwaitSavedAnswer: polls until the answer is saved", async () => {
    const replies = [[user], new Error("offline"), [user], [user, answer]];
    let calls = 0, sleeps = 0;
    const got = await w.chatAwaitSavedAnswer(
        async () => { const r = replies[calls++]; if (r instanceof Error) throw r; return r; },
        0, { everyMs: 5000, maxMs: 60000, sleep: async () => { sleeps++; } });
    assert.equal(got.content, "Example answer");
    assert.equal(calls, 4);
    assert.equal(sleeps, 3);
});

test("chatAwaitSavedAnswer: gives up after the time limit", async () => {
    let calls = 0;
    const got = await w.chatAwaitSavedAnswer(async () => { calls++; return [user]; }, 0,
        { everyMs: 5000, maxMs: 20000, sleep: async () => {} });
    assert.equal(got, null);
    assert.equal(calls, 5);
});

test("chatAwaitSavedAnswer: stops when the thread is no longer the open one", async () => {
    let calls = 0;
    const got = await w.chatAwaitSavedAnswer(async () => { calls++; return [user]; }, 0,
        { everyMs: 5000, maxMs: 60000, sleep: async () => {}, stillWanted: () => calls < 2 });
    assert.equal(got, null);
    assert.equal(calls, 2);
});
