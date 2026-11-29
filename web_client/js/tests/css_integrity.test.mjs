// styles.css must have balanced braces. Two merges this month left an
// @media block unclosed, which silently nested every later rule inside it
// (wide-screen and hit-area rules then never applied on desktop).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const CSS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "css", "styles.css");

// Brace depth after each line, ignoring comments and string literals.
function braceReport(css) {
    const src = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
        .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, (m) => " ".repeat(m.length));
    let depth = 0;
    let minDepth = 0;
    for (const ch of src) {
        if (ch === "{") depth += 1;
        else if (ch === "}") { depth -= 1; minDepth = Math.min(minDepth, depth); }
    }
    return { depth, minDepth };
}

test("styles.css: every { has a matching }", () => {
    const { depth, minDepth } = braceReport(readFileSync(CSS, "utf8"));
    assert.equal(minDepth, 0, "a } closes more than was opened");
    assert.equal(depth, 0, "an unclosed block (often an @media) nests every later rule");
});

test("styles.css: no @media block is opened inside another @media", () => {
    const src = readFileSync(CSS, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    let depth = 0;
    const mediaDepths = [];
    const re = /@media[^{]*\{|\{|\}/g;
    let m;
    while ((m = re.exec(src))) {
        if (m[0].startsWith("@media")) { mediaDepths.push(depth); depth += 1; }
        else if (m[0] === "{") depth += 1;
        else depth -= 1;
    }
    assert.ok(mediaDepths.every((d) => d === 0), `an @media opened at depth ${Math.max(...mediaDepths)}`);
});
