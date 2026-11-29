// Round 9, forms: one European-aware number parser for every money,
// quantity, price and percent field, inline field errors, transaction
// bounds, the Add transaction / cash modals, and the IRR "not available"
// line. Example data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAppIntoContext } from "./helpers.mjs";

const w = loadAppIntoContext();
const JS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(JS_DIR, f), "utf8");
const INDEX = readFileSync(join(JS_DIR, "..", "index.html"), "utf8");
const val = (t, locale, opts) => {
    const r = w.pfmParseNumber(t, Object.assign({ locale }, opts || {}));
    return r.error || r.value;
};

// ── The parser ────────────────────────────────────────────────────────────
test("pfmParseNumber: comma and dot decimals, groups, signs, symbols", () => {
    for (const loc of ["en-US", "es-ES", "de-DE", "nl-NL"]) {
        const cases = {
            "1,5": 1.5, "12,50": 12.5, "12,5": 12.5, "12.5": 12.5, "12.50": 12.5,
            "1.234,56": 1234.56, "1,234.56": 1234.56, "-3": -3, "−3": -3, "+4": 4,
            "1 234,5": 1234.5, "1 234,5": 1234.5, "€ 12,50": 12.5, "12,50 €": 12.5,
            "-€5": -5, "1500 EUR": 1500, "0,125": 0.125, "0.125": 0.125, ",5": 0.5,
            "1234.567": 1234.567, "1234,567": 1234.567, "1.234.567": 1234567,
            "1,234,567.5": 1234567.5, "12,": 12, "7%": 7, "0": 0, "-0": 0,
        };
        for (const [text, want] of Object.entries(cases)) assert.equal(val(text, loc), want, `${loc} ${text}`);
    }
});

test("pfmParseNumber: one mark before exactly three digits follows the number-format setting", () => {
    // en-US: "." is the decimal mark, "," groups thousands.
    assert.equal(val("1.234", "en-US"), 1.234);
    assert.equal(val("1,234", "en-US"), 1234);
    // es-ES / de-DE / nl-NL: the other way round.
    for (const loc of ["es-ES", "de-DE", "nl-NL"]) {
        assert.equal(val("1.234", loc), 1234, loc);
        assert.equal(val("1,234", loc), 1.234, loc);
    }
    // A mark the setting does not use at all is flagged, never guessed:
    // fr-FR groups with a space, de-CH with an apostrophe.
    assert.equal(val("1.234", "fr-FR"), "ambiguous");
    assert.equal(val("1,234", "fr-FR"), 1.234);
    assert.equal(val("1,234", "de-CH"), "ambiguous");
    assert.equal(val("1’234.5", "de-CH"), 1234.5);
    // A leading zero or more than three digits in front can't be a group.
    assert.equal(val("0.234", "es-ES"), 0.234);
    assert.equal(val("1234.567", "es-ES"), 1234.567);
    // Whole-euro balances (Wealth Simulator) read them as thousands always.
    assert.equal(val("2.500", "en-US", { threeDigits: "group" }), 2500);
});

test("pfmParseNumber: unreadable text is an error, not a number", () => {
    for (const bad of ["abc", "12a", "1.2.3", "1,23,4", "12.345,678,9", "1,2.3", "1e5", ",", "--5", "5-"]) {
        assert.equal(val(bad, "en-US"), "invalid", bad);
    }
    for (const empty of ["", "  ", null, undefined, "€"]) assert.equal(val(empty, "en-US"), "empty", String(empty));
});

test("pfmFormatNumberText round-trips through the parser in every setting", () => {
    for (const loc of ["en-US", "es-ES", "de-DE", "nl-NL", "fr-FR", "de-CH", "en-GB"]) {
        for (const n of [0, 7, 12.5, 0.125, 12.345, 1234, 1234.5, 12345.678, 1234567.25, -42.1, 0.000012]) {
            const text = w.pfmFormatNumberText(n, { locale: loc });
            assert.equal(val(text, loc), n, `${loc} ${n} -> ${text}`);
        }
    }
    assert.equal(w.pfmFormatNumberText(1234.5, { locale: "es-ES", money: true }), "1234,50");
    assert.equal(w.pfmFormatNumberText(1234, { locale: "en-US", money: true }), "1,234");
    assert.equal(w.pfmFormatNumberText(-3, { locale: "en-US" }), "−3");
    assert.equal(w.pfmFormatNumberText("x"), "");
});

test("parseEuroAmount is the shared parser in whole-euro mode", () => {
    assert.equal(w.parseEuroAmount("12.345"), 12345);
    assert.equal(w.parseEuroAmount("99,9"), 99.9);
    assert.equal(w.parseEuroAmount("abc"), null);
    assert.match(read("pfm_features.js"), /function parseEuroAmount\(text\) \{\n\s*const p = pfmParseNumber\(text, \{ threeDigits: 'group' \}\);/);
});

// ── Field messages ────────────────────────────────────────────────────────
test("pfmNumberIssue: required, bounds, unreadable and ambiguous text each say what to do", () => {
    const L = { locale: "en-US" };
    assert.equal(w.pfmNumberIssue("", L), "");
    assert.equal(w.pfmNumberIssue("", { ...L, required: true, kind: "money" }), "Enter an amount.");
    assert.equal(w.pfmNumberIssue("", { ...L, required: true }), "Enter a number.");
    assert.equal(w.pfmNumberIssue("0", { ...L, gt: 0 }), "Must be more than 0.");
    assert.equal(w.pfmNumberIssue("-1", { ...L, min: 0 }), "Must be 0 or more.");
    assert.equal(w.pfmNumberIssue("101", { ...L, max: 100 }), "Must be at most 100.");
    assert.equal(w.pfmNumberIssue("1000000000000000", L), "Must be at most 1,000,000,000,000.");
    assert.equal(w.pfmNumberIssue("2.5", { ...L, integer: true }), "Enter a whole number.");
    assert.match(w.pfmNumberIssue("12a", L), /^"12a" is not a number\. Use digits and one decimal mark, for example 12\.50\.$/);
    assert.match(w.pfmNumberIssue("12a", { locale: "es-ES" }), /for example 12,50\.$/);
    assert.equal(w.pfmNumberIssue("1.234", { locale: "fr-FR" }),
        '"1.234" could be 1234 or 1,234. Type 1234 for the whole number, or 1,234 for the decimal.');
    assert.equal(w.pfmNumberIssue("12,50", { locale: "en-US", min: 0, required: true }), "");
});

test("pfmLocalDate is the local calendar day, not the UTC one", () => {
    // 00:30 local on 1 March: toISOString() would give 28 February east of UTC.
    assert.equal(w.pfmLocalDate(new Date(2026, 2, 1, 0, 30)), "2026-03-01");
    assert.equal(w.pfmLocalDate(new Date(2026, 11, 31, 23, 59)), "2026-12-31");
});

test("pfmDateIssue: 1970-01-01 up to a year from today", () => {
    const today = new Date(2026, 10, 29);
    assert.deepEqual({ ...w.pfmDateBounds(today) }, { min: "1970-01-01", max: "2027-11-29" });
    assert.equal(w.pfmDateIssue("2026-11-29", { today }), "");
    assert.equal(w.pfmDateIssue("2027-11-29", { today }), "");
    assert.match(w.pfmDateIssue("2999-01-01", { today }), /^Pick a date between 1970-01-01 and 2027-11-29\.$/);
    assert.match(w.pfmDateIssue("0001-01-01", { today }), /^Pick a date between/);
    assert.equal(w.pfmDateIssue("", { today, required: true }), "Enter a date.");
    assert.equal(w.pfmDateIssue("2026-13-45", { today }), "Enter a valid date.");
});

test("server 422s become per-field messages, never [object Object]", () => {
    const detail = [
        { loc: ["body", "price"], msg: "Price must be 0 or more.", type: "pfm_bounds" },
        { loc: ["body", "transaction_date"], msg: "Value error, Date must be between 1970-01-01 and 2027-11-29.", type: "value_error" },
    ];
    assert.deepEqual({ ...w.pfmFieldErrorsFromDetail(detail) }, {
        price: "Price must be 0 or more.",
        transaction_date: "Date must be between 1970-01-01 and 2027-11-29.",
    });
    assert.deepEqual({ ...w.pfmFieldErrorsFromDetail("Asset not found") }, {});
    const e = w.pfmHttpError({ status: 422 }, detail);
    assert.equal(e.status, 422);
    assert.equal(e.message, "Price must be 0 or more.; Date must be between 1970-01-01 and 2027-11-29.");
    assert.equal(e.fields.price, "Price must be 0 or more.");
    assert.equal(w.errText(e).includes("[object Object]"), false);
    // A plain string detail stays as it is.
    assert.equal(w.pfmHttpError({ status: 400 }, "Asset with symbol 'EXMP' already exists").message, "Asset with symbol 'EXMP' already exists");
});

// ── Transactions ──────────────────────────────────────────────────────────
test("manualTransactionTotal books fees on the right side", () => {
    assert.equal(w.manualTransactionTotal("buy", 10, 12.5, 1), 126);
    assert.equal(w.manualTransactionTotal("sell", 10, 12.5, 1), 124);
    assert.equal(w.manualTransactionTotal("dividend", 10, 0.5, 0), 5);
    assert.equal(w.manualTransactionTotal("split", 2, 99, 1), 0);
});

test("transactionFormIssues: negative price and fees, zero quantity, huge numbers and far dates are refused", () => {
    const today = new Date(2026, 10, 29);
    const ok = { asset: "1", portfolio: "2", type: "buy", date: "2026-11-01", quantity: "1,5", price: "12,50", fees: "0" };
    assert.deepEqual({ ...w.transactionFormIssues(ok, { today, locale: "es-ES" }) }, {});
    const bad = w.transactionFormIssues({ ...ok, price: "-1", fees: "-2", quantity: "0", date: "2999-01-01" }, { today, locale: "en-US" });
    assert.equal(bad.price, "Must be 0 or more.");
    assert.equal(bad.fees, "Must be 0 or more.");
    assert.equal(bad.quantity, "Must be more than 0.");
    assert.match(bad.date, /^Pick a date between/);
    assert.match(w.transactionFormIssues({ ...ok, quantity: "1000000000000000" }, { today, locale: "en-US" }).quantity, /at most/);
    const missing = w.transactionFormIssues({ type: "", date: "", quantity: "", price: "", fees: "" }, { today });
    assert.deepEqual(Object.keys(missing).sort(), ["asset", "date", "portfolio", "price", "quantity", "type"]);
    // A split ignores the price and asks for a ratio.
    const split = w.transactionFormIssues({ ...ok, type: "split", price: "", quantity: "0" }, { today, locale: "en-US" });
    assert.equal(split.price, undefined);
    assert.match(split.quantity, /split ratio/);
    // Dividend and interest rows may carry a negative price (a reversal or
    // a withholding, as imports store them) and quantity 0, like the server.
    const rev = w.transactionFormIssues({ ...ok, type: "dividend", price: "-15,86", quantity: "0" }, { today, locale: "es-ES" });
    assert.deepEqual({ ...rev }, {});
    assert.equal(w.transactionFormIssues({ ...ok, type: "interest", quantity: "-1" }, { today, locale: "en-US" }).quantity, "Must be 0 or more.");
    // The edit form has no asset or broker to ask for, and checks tax.
    const edit = w.transactionFormIssues({ type: "buy", date: "2026-11-01", quantity: "1", price: "1", fees: "0", tax: "-1" }, { today, edit: true, locale: "en-US" });
    assert.deepEqual({ ...edit }, { tax: "Must be 0 or more." });
});

// ── Markup ────────────────────────────────────────────────────────────────
test("money, quantity, price and percent fields are text with a decimal keypad, never type=number", () => {
    const inputs = INDEX.match(/<input[^>]*>/g);
    const numberIds = inputs.filter((t) => /type="number"/.test(t)).map((t) => (t.match(/id="([^"]+)"/) || [])[1]);
    // Only whole-number counts stay number fields.
    assert.deepEqual(numberIds.sort(), ["nwIncFrom", "nwIncTo", "nwLoanTerm", "neSetMaxLines", "rbpMaxTrades", "setDecimals", "setRowsPerPage", "spRulePriority"].sort());
    for (const id of ["transactionQuantity", "transactionPrice", "transactionFees", "cashAmount", "nwAmount", "nwLoanPrincipal",
        "depPrincipal", "cfAmount", "bgPlanAmount", "addGoalTarget", "addWatchlistBuyBelow", "spRuleMin", "capMax",
        "bgNewLineAmount", "addBookingAmount", "editTxQty", "editTxPrice", "lmPeriodRate"]) {
        const tag = inputs.find((t) => t.includes(`id="${id}"`));
        assert.ok(tag, id);
        assert.match(tag, /type="text" inputmode="decimal"/, id);
        assert.match(tag, /data-pfm-num="(money|qty|price|pct|num)"/, id);
        assert.doesNotMatch(tag, /\s(step|min|max)="/, id);
    }
    // Rendered inputs follow the same rule.
    for (const f of ["pfm_features.js", "pfm_analytics.js"]) {
        assert.doesNotMatch(read(f), /<input type="number"[^>]*(price|qty|fees|amount|principal|rate|weight|target)/i, f);
    }
});

test("Add transaction / cash: sentence case, a required broker, dates checked", () => {
    for (const s of ["Transaction type *", "Price per unit *", ">Add transaction<", ">Add cash movement<", "Asset type *", ">Save changes<", ">Stock split<"]) {
        assert.ok(INDEX.includes(s), s);
    }
    for (const s of ["Transaction Type", "Price per Unit", "Add Transaction<", "Add Cash<", "Asset Type", "Save Changes", "Stock Split"]) {
        assert.ok(!INDEX.includes(s), s);
    }
    assert.match(INDEX, /<select class="form-select" id="transactionPortfolio" required>/);
    assert.match(INDEX, /<select class="form-select" id="cashPortfolio" required>/);
    assert.match(INDEX, /id="transactionDate" data-pfm-date required/);
    assert.match(INDEX, /<form id="addTransactionForm" data-pfm-guard data-pfm-reset novalidate data-pfm-self-check>/);
    const src = read("pfm_features.js");
    // The asset list is filled on every open, not once per page load.
    const setup = src.slice(src.indexOf("function setupAddTransaction()"), src.indexOf("function setupAddCash()"));
    assert.doesNotMatch(setup, /populated/);
    assert.match(setup, /modalEl\.addEventListener\('show\.bs\.modal', populate\)/);
    assert.match(setup, /currency: currencyOf\[assetSel\.value\]/);
    assert.match(setup, /portfolio_id: parseInt\(raw\.portfolio\)/);
    // Defaults are today's local date.
    assert.doesNotMatch(src, /(cashDate|transactionDate|addBookingDate)[^\n]*toISOString/);
});

test("Budget create and add line are real forms, so Enter submits them", () => {
    assert.match(INDEX, /<form class="card-body py-2" id="bgAddLineForm" data-pfm-guard>/);
    assert.match(INDEX, /<form class="card-body py-2" id="bgCreateForm" data-pfm-guard>/);
    assert.match(INDEX, /<button type="submit" class="btn btn-sm btn-primary" id="bgAddLineBtn">/);
    assert.match(INDEX, /<button type="submit" class="btn btn-sm btn-primary" id="bgCreateBtn">/);
    const src = read("pfm_features.js");
    assert.match(src, /wire\('bgAddLineForm', 'submit'/);
    assert.match(src, /wire\('bgCreateForm', 'submit'/);
    assert.doesNotMatch(src, /wire\('bgAddLineBtn', 'click'/);
});

test("forms: a bad field stops the submit; modals focus their first field; nothing drops focus to body", () => {
    const core = read("pfm_core.js");
    assert.match(core, /document\.addEventListener\('submit', e => \{[\s\S]{0,500}if \(!pfmCheckFields\(form\)\) \{\s*e\.preventDefault\(\);\s*e\.stopImmediatePropagation\(\);/);
    // Forms that check everything themselves (selects too) opt out of the guard.
    assert.match(core, /if \(form\.hasAttribute\('data-pfm-self-check'\)\) return;/);
    assert.match(core, /document\.addEventListener\('shown\.bs\.modal'[\s\S]{0,600}\.find\(_pfmVisible\);\s*if \(first\) first\.focus\(\);/);
    assert.match(core, /document\.addEventListener\('hide\.bs\.modal'[\s\S]{0,300}form\[data-pfm-guard\]\[data-pfm-dirty\]/);
    assert.match(core, /addEventListener\('beforeunload'/);
    const feat = read("pfm_features.js");
    assert.match(feat, /showPage: function\(pageName, opts\) \{[\s\S]{0,800}pfmDirtyForms\(curPageEl\)/);
    assert.match(feat, /setDashEditing\(false\);\s*document\.getElementById\('dashCustomizeBtn'\)\?\.focus\(\);/);
});

test("form save errors read as sentences: the asset modal no longer shows the raw body", () => {
    const core = read("pfm_core.js");
    assert.doesNotMatch(core, /Failed to create asset: \$\{error\}/);
    assert.doesNotMatch(core, /'Error creating asset: ' \+ error\.message/);
    assert.match(core, /It appears on Assets once it has a transaction\./);
});

// ── Performance card ──────────────────────────────────────────────────────
test("performanceCardHtml: an IRR the server could not solve shows a dash and the reason", () => {
    if (!w.METRIC_HELP) w.METRIC_HELP = {};
    const base = { total_return_pct: 5, total_gain_eur: 10, income_eur: 1, invested_eur: 100, current_value_eur: 110 };
    const html = w.performanceCardHtml({ ...base, money_weighted_irr_pct: null, money_weighted_irr_reason: "a transaction date is out of range" }, "all", "SPY");
    assert.match(html, /Money-weighted \(IRR\): <strong class="text-muted">—<\/strong>\. Not available: a transaction date is out of range\./);
    assert.doesNotMatch(html, /data-testid="perfLead">[^<]*NaN/);
    const none = w.performanceCardHtml({ ...base, money_weighted_irr_pct: null }, "all", "SPY");
    assert.doesNotMatch(none, /Not available/);
});
