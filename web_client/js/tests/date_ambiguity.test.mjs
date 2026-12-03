// "*" mark on extracted dates that read both day/month and month/day, and
// the one footnote under the preview table. Example data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppIntoContext } from "./helpers.mjs";

const win = loadAppIntoContext();
const DM = { read_as: "day/month", alternative: "2026-12-03", source: "12/03/2026" };
const MD = { read_as: "month/day", alternative: "2026-03-12", source: "12/03/2026" };

test("withDateMark leaves an unambiguous date alone", () => {
    assert.equal(win.withDateMark("12 Mar 2026", { date: "2026-03-12" }), "12 Mar 2026");
});

test("withDateMark adds a * whose tip names the other reading", () => {
    const html = win.withDateMark("12 Mar 2026", { date_ambiguity: DM });
    assert.ok(html.startsWith('<span class="d-inline-flex align-items-center gap-1">12 Mar 2026'));
    assert.ok(html.includes(`title="Read as day/month; as month/day (US) it is ${win.Fmt.date("2026-12-03")}"`));
    assert.ok(html.endsWith(">*</span></span>"));
});

test("footnote is empty without marked rows", () => {
    assert.equal(win.txDateFootnoteHtml([{ date: "2026-01-01" }]), "");
    assert.equal(win.txDateFootnoteHtml(undefined), "");
});

test("footnote states the reading used, singular and plural", () => {
    assert.ok(win.txDateFootnoteHtml([{ date_ambiguity: DM }, {}]).includes(
        "Ambiguous date: read as day/month (local); read as month/day (US) it gives a different date. Check before saving."));
    assert.ok(win.txDateFootnoteHtml([{ date_ambiguity: MD }, { date_ambiguity: MD }]).includes(
        "Ambiguous dates: read as month/day (US); read as day/month (local) they give a different date."));
});

test("footnote with both readings points to the per-row tip", () => {
    assert.ok(win.txDateFootnoteHtml([{ date_ambiguity: DM }, { date_ambiguity: MD }]).includes(
        "Ambiguous dates: some read as day/month (local), some as month/day (US); hover the * for the other reading."));
});
