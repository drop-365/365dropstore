// Run: node --test supabase/functions/admin-orders/payment_id.test.mjs
// Nothing imports this file; node --test runs it. It changes no API and no schema.
// The Razorpay reference is checked in three places that deploy apart and so cannot
// import each other: log-sale (logging a sale), admin-orders (editing one) and the
// panel (before either is called). This runs the same cases through all three and
// fails if they ever stop agreeing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "jsr:@supabase/supabase-js@2") {
      return { url: "data:text/javascript,export const createClient=()=>({});", shortCircuit: true };
    }
    return next(specifier, context);
  },
});
globalThis.Deno = {
  env: { get: (k) => ({ SUPABASE_URL: "http://stand-in", SUPABASE_SECRET_KEYS: '{"default":"stand-in"}' })[k] },
  serve: () => {},
};
const adminOrders = await import("./index.ts");
const logSale = await import("../log-sale/payment_id.ts");

// [what was typed, what should be stored, or null for "refused"]
const CASES = [
  ["pay_ABC123xyz456", "pay_ABC123xyz456"],          // what Razorpay's own look like
  ["  pay_ABC123xyz456  ", "pay_ABC123xyz456"],      // pasted with spaces around it
  ["123456789012", "123456789012"],                  // a bank/UPI reference, all digits
  ["abc-123_XYZ", "abc-123_XYZ"],                    // - and _ are allowed
  ["a".repeat(40), "a".repeat(40)],                  // the longest allowed
  ["", null], ["   ", null], [null, null], [undefined, null],   // blank means "none"
  ["abc12", null],                                   // 5 characters is too short
  ["a".repeat(41), null],                            // one over the limit
  ["pay_abc 123", null],                             // a space inside it
  ["pay_abc.123", null],                             // a dot
  ["pay/abc123", null], ["pay_abc<b>", null],        // anything that is not a reference
  ["pay_abc;DROP TABLE orders", null],
  ["रसीद123", null],                                  // not plain letters and digits
];
const isBlank = (v) => v == null || String(v).trim() === "";

for (const [where, mod] of [["log-sale", logSale], ["admin-orders", adminOrders]]) {
  test(`${where}: a reference is kept, anything else is refused`, () => {
    for (const [input, want] of CASES) {
      const got = mod.parsePaymentId(input);
      if (want === null && !isBlank(input)) {
        assert.ok(got.error, `${where} should refuse ${JSON.stringify(input)}`);
        assert.equal(got.value, undefined, `${where} must not store a refused reference`);
      } else {
        assert.equal(got.error, undefined, `${where} should accept ${JSON.stringify(input)}`);
        assert.equal(got.value, want, `${where} stored the wrong value for ${JSON.stringify(input)}`);
      }
    }
  });
}

test("the two functions agree, case for case", () => {
  for (const [input] of CASES) {
    assert.deepEqual(logSale.parsePaymentId(input), adminOrders.parsePaymentId(input),
      `the two disagree on ${JSON.stringify(input)}`);
  }
  assert.equal(String(logSale.PAYMENT_ID_RE), String(adminOrders.PAYMENT_ID_RE));
  assert.equal(logSale.PAYMENT_ID_ERROR, adminOrders.PAYMENT_ID_ERROR);
});

test("the panel checks the same shape before it calls either", () => {
  const admin = readFileSync(new URL("../../../public/admin/admin.js", import.meta.url), "utf8");
  const m = admin.match(/const _RZP_RE\s*=\s*(\/.+?\/)\s*;/);
  assert.ok(m, "the panel should hold a _RZP_RE to check against");
  assert.equal(m[1], String(adminOrders.PAYMENT_ID_RE), "the panel's rule has drifted from the server's");
  // and it is actually used on both paths, not just declared
  assert.ok(/_RZP_RE\.test\(paymentId\)/.test(admin), "the sale form should check it");
  assert.ok(/_RZP_RE\.test\(updates\.paymentId\)/.test(admin), "the order editor should check it");
});

test("a blank clears a reference that was there", () => {
  // This is how a wrong id comes off an order: the editor sends "", the column goes null.
  assert.deepEqual(adminOrders.parsePaymentId(""), { value: null });
});
