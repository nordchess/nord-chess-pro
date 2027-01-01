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

// ---- TOTP / recovery helpers (async, RFC 4226 test vectors) ----
(async () => {
  eval(extract("timingSafeEqual"));
  const start = src.indexOf("// __TOTP_HELPERS_START__");
  const end = src.indexOf("// __TOTP_HELPERS_END__");
  assert(start >= 0 && end > start, "totp helper markers");
  eval(src.slice(start, end));

  // Base32 roundtrip
  const raw = new Uint8Array([0, 1, 2, 250, 251, 252, 10, 99]);
  assert.deepStrictEqual([...base32Decode(base32Encode(raw))], [...raw]);
  assert.strictEqual(base32Encode(new TextEncoder().encode("12345678901234567890")),
    "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");

  // RFC 4226 HOTP vectors, secret = ASCII "12345678901234567890"
  const secretBytes = new TextEncoder().encode("12345678901234567890");
  const vectors = ["755224", "287082", "359152", "969429", "338314",
    "254676", "287922", "162583", "399871", "520489"];
  for (let counter = 0; counter < vectors.length; counter++)
    assert.strictEqual(await hotpCode(secretBytes, counter), vectors[counter]);

  // TOTP verify: current step, ±1 step accepted, wrong code rejected
  const secret = generateTotpSecret();
  assert.strictEqual(secret.length, 32);
  const now = 1700000000000;
  const code = await totpCode(secret, now);
  assert.ok(await verifyTotp(secret, code, now));
  assert.ok(await verifyTotp(secret, code, now + 30000)); // next step, -1 window
  assert.ok(await verifyTotp(secret, code, now - 30000)); // prev step, +1 window
  assert.ok(!(await verifyTotp(secret, code, now + 120000))); // too far
  assert.ok(!(await verifyTotp(secret, "000000" === code ? "111111" : "000000", now)));
  assert.ok(!(await verifyTotp(secret, "12345", now)));

  // Recovery codes: format + normalization
  const codes = generateRecoveryCodes(8);
  assert.strictEqual(codes.length, 8);
  for (const c of codes) assert.match(c, /^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);
  assert.strictEqual(normalizeRecoveryCode(codes[0].toLowerCase().replace(/-/g, " ")),
    normalizeRecoveryCode(codes[0]));

  console.log("All TOTP/recovery tests passed.");
})().catch((e) => { console.error(e); process.exit(1); });
