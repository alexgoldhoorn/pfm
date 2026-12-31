// Test helpers — sandbox setup and shared utilities for fund profile tests
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const JS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

// The files split out of the former single pfm_features.js, in load order.
export const FEATURE_FILES = [
    "pfm_features.js",
    "pfm_nav.js",
    "pfm_chat.js",
    "pfm_portfolios.js",
    "pfm_invest.js",
    "pfm_init.js",
    "pfm_spending.js",
    "pfm_budget.js",
    "pfm_utilities.js",
    "pfm_dashboard.js",
    "pfm_palette.js",
];

// Must match the load order in index.html (web_client.test.mjs checks it).
export const FILES = ["pfm_core.js", "pfm_pages.js", "pfm_analytics.js", ...FEATURE_FILES];

// The feature files as one string, for tests that search their source.
export function readFeatures() {
    return FEATURE_FILES.map((f) => readFileSync(join(JS_DIR, f), "utf8")).join("");
}

// Build a sandbox with just enough browser surface for the files' top-level
// code (window.PREFS from localStorage, applyTheme() reading documentElement,
// the DOMContentLoaded registration in pfm_init). Runtime-only globals
// (bootstrap, Chart, marked, fetch) aren't touched at load.
export function loadAppIntoContext() {
    const noop = () => {};
    const elementStub = {
        setAttribute: noop,
        getAttribute: () => null,
        addEventListener: noop,
        classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
        style: {},
        appendChild: noop,
    };
    const store = {};
    const sandbox = {
        console,
        URLSearchParams,
        setTimeout,
        clearTimeout,
        localStorage: {
            getItem: (k) => (k in store ? store[k] : null),
            setItem: (k, v) => {
                store[k] = String(v);
            },
            removeItem: (k) => {
                delete store[k];
            },
        },
        navigator: { language: "en-US" },
        document: {
            documentElement: elementStub,
            body: elementStub,
            getElementById: () => null,
            querySelector: () => null,
            querySelectorAll: () => [],
            createElement: () => ({ ...elementStub }),
            addEventListener: noop,
        },
        matchMedia: () => ({ matches: false, addEventListener: noop }),
        bootstrap: {},
        fetch: () => Promise.resolve({ ok: true, status: 200, json: async () => ({}) }),
    };
    // window === the global object, mirroring a classic browser script.
    sandbox.window = sandbox;
    vm.createContext(sandbox);

    // One script per file, as in the browser: a load-time reference to a
    // function declared in a later file throws here.
    for (const f of FILES) {
        vm.runInContext(readFileSync(join(JS_DIR, f), "utf8"), sandbox, { filename: f });
    }
    return sandbox;
}
