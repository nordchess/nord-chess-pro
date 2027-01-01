// Unit tests for pure helpers, extracted from src/index.js so the Worker
// stays a single module with only a default export.
// Run: node test/helpers.test.js
const fs = require("fs");
const assert = require("assert");
const src = fs.readFileSync(__dirname + "/../src/index.js", "utf8");
function extract(name) {
  const start = src.indexOf("function " + name);
  assert(start >= 0, name + " not found");
  let depth = 0, i = src.indexOf("{", start);
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") depth++;
    if (src[j] === "}" && --depth === 0) return src.slice(start, j + 1);
  }
  throw new Error("unterminated " + name);
}
eval(extract("normalizePhone"));
eval(extract("eloChange"));
eval(extract("validUsername"));
eval(extract("validPhone"));

// Phone normalization (BD)
assert.strictEqual(normalizePhone("+8801712345678"), "01712345678");
assert.strictEqual(normalizePhone("8801712345678"), "01712345678");
assert.strictEqual(normalizePhone("01712-345 678"), "01712345678");
assert.strictEqual(normalizePhone("01712345678"), "01712345678");
assert.strictEqual(normalizePhone(""), null);
assert.ok(validPhone(normalizePhone("+8801912345678")));
assert.ok(!validPhone(normalizePhone("01212345678")));

// Elo K=32
assert.strictEqual(eloChange(800, 800, 1), 16);
assert.strictEqual(eloChange(800, 800, 0), -16);
assert.strictEqual(eloChange(800, 800, 0.5), 0);
assert.strictEqual(eloChange(800, 1200, 1), 29); // upset win
assert.strictEqual(eloChange(1200, 800, 1), 3); // expected win
assert.ok(eloChange(800, 2100, 0) >= -1 && eloChange(800, 2100, 0) <= 0);

// Username rules
assert.ok(validUsername("walid_99"));
assert.ok(!validUsername("ab"));
assert.ok(!validUsername("bad name!"));

console.log("All helper tests passed.");
