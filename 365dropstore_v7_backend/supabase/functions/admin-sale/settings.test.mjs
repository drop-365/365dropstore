// Run: node --test supabase/functions/admin-sale/settings.test.mjs   (Node 23+ reads the .ts directly)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { parseSale, saleStatus, saleResults } from "./settings.ts";

const NOW = Date.parse("2026-12-31T09:00:00Z");
const good = { name: "New Year offer", enabled: true, starts_at: "2026-12-31T18:00:00+05:30", ends_at: "2027-01-07T23:59:59+05:30",
  prepaid_code: "newyear400", prepaid_off: "400", cod_code: "COD400", cod_off: 400, scope: "all", product_ids: ["A"] };
const err = (patch) => parseSale({ ...good, ...patch }, NOW).error;

test("a good sale is tidied and kept", () => {
  const { row } = parseSale(good, NOW);
  assert.equal(row.prepaid_code, "NEWYEAR400"); assert.equal(row.prepaid_off, 400);
  assert.equal(row.ends_at, "2027-01-07T18:29:59.000Z"); assert.deepEqual(row.product_ids, []);
});
test("every bad field is refused with a reason", () => {
  assert.match(err({ name: "" }), /name/); assert.match(err({ name: "<b>x" }), /</);
  assert.match(err({ prepaid_code: "NEW YEAR" }), /online code/); assert.match(err({ cod_code: "" }), /COD code/);
  assert.match(err({ cod_code: "NewYear400" }), /different/);
  for (const v of ["", null, -1, 12.5, 1001, "abc"]) assert.match(err({ prepaid_off: v }), /whole number/, String(v));
  assert.match(err({ prepaid_off: 0, cod_off: 0 }), /₹0/);
  assert.match(err({ starts_at: "2026-12-31T18:00" }), /start/); assert.match(err({ ends_at: "" }), /end/);
  assert.match(err({ ends_at: "2026-12-30T00:00:00Z" }), /after it starts/); assert.match(err({ ends_at: "2072-01-07T00:00:00Z" }), /year/);
  assert.match(err({ scope: "selected", product_ids: [] }), /at least one jean/);
});
test("it cannot be switched on after it has ended, but can be saved off", () => {
  const old = { starts_at: "2026-11-01T00:00:00Z", ends_at: "2026-11-09T00:00:00Z" };
  assert.match(err(old), /already passed/); assert.equal(err({ ...old, enabled: false }), undefined);
});
test("one code can be left at ₹0", () => { assert.equal(err({ cod_off: 0 }), undefined); });
test("status", () => {
  const s = (p) => saleStatus({ enabled: true, starts_at: "2026-12-31T08:00:00Z", ends_at: "2027-01-07T18:29:59Z", ...p }, NOW);
  assert.equal(s({}), "live"); assert.equal(s({ enabled: false }), "off"); assert.equal(s({ starts_at: "2027-01-01T00:00:00Z" }), "scheduled");
  assert.equal(s({ ends_at: "2026-12-31T08:30:00Z" }), "ended");
});
test("results count paid orders only", () => {
  assert.deepEqual(saleResults([
    { status: "confirmed", total: 1998, discount: 400, payment_mode: "prepaid", items: [{ qty: 2 }] },
    { status: "fulfilled", total: "2098", discount: 400, payment_mode: "partial_cod", items: [{ qty: 1 }, { qty: 1 }] },
    { status: "awaiting_payment", total: 1998, discount: 400, payment_mode: "prepaid", items: [{ qty: 2 }] },
    { status: "cancelled", total: 1998, discount: 400, payment_mode: "prepaid", items: [{ qty: 2 }] },
  ]), { orders: 2, jeans: 4, sales: 4096, given: 800, prepaid: 1, cod: 1, unpaid: 1 });
});

// The real index.ts against a stand-in database.
registerHooks({ resolve(spec, ctx, next) {
  if (spec === "jsr:@supabase/supabase-js@2") return { url: "data:text/javascript,export const createClient=()=>globalThis.__db;", shortCircuit: true };
  return next(spec, ctx);
} });
let handler;
globalThis.Deno = { env: { get: (k) => ({ SUPABASE_URL: "http://x", SUPABASE_SECRET_KEYS: '{"default":"x"}' })[k] }, serve: (h) => { handler = h; } };
const t = { admin_settings: [{ id: 1, password_hash: createHash("sha256").update("made-up").digest("hex") }], admin_auth_failures: [],
  sale_campaign: [], products: [{ id: "A" }, { id: "B" }], orders: [] };
globalThis.__db = { from(name) { const f = []; let count = false; const q = {
  select(_c, o) { count = !!o?.count; return q; }, eq(c, v) { f.push((r) => r[c] === v); return q; }, in(c, vs) { f.push((r) => vs.includes(r[c])); return q; },
  gt(c, v) { f.push((r) => r[c] > v); return q; }, gte(c, v) { f.push((r) => Date.parse(r[c]) >= Date.parse(v)); return q; }, limit() { return q; },
  single: async () => ({ data: rows()[0], error: null }), maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
  insert: async (r) => { t[name].push({ attempted_at: new Date().toISOString(), ...r }); return { error: null }; },
  upsert: async (r) => { t[name] = [r]; return { error: null }; },
  then: (ok, no) => Promise.resolve({ data: rows(), error: null, count: count ? rows().length : null }).then(ok, no) };
  const rows = () => t[name].filter((r) => f.every((x) => x(r))); return q; } };
await import("./index.ts");
const call = async (b) => { const r = await handler(new Request("http://x", { method: "POST", headers: { "x-forwarded-for": "1.1.1.1" }, body: JSON.stringify(b) })); return [r.status, await r.json()]; };
const later = { ...good, starts_at: new Date(Date.now() - 864e5).toISOString(), ends_at: new Date(Date.now() + 864e5).toISOString() };

test("save, then get, with picked jeans that still exist", async () => {
  let [st, b] = await call({ password: "made-up", action: "save", sale: { ...later, scope: "selected", product_ids: ["A", "GONE"] } });
  assert.equal(st, 200, JSON.stringify(b)); assert.deepEqual(b.sale.product_ids, ["A"]); assert.equal(b.status, "live");
  [st, b] = await call({ password: "made-up", action: "get" }); assert.equal(b.sale.prepaid_code, "NEWYEAR400"); assert.equal(b.results.orders, 0);
});
test("a wrong password changes nothing and locks after 8 tries", async () => {
  const before = JSON.stringify(t.sale_campaign);
  for (let i = 0; i < 8; i++) assert.equal((await call({ password: "no", action: "save", sale: later }))[0], 401);
  assert.equal((await call({ password: "made-up", action: "save", sale: later }))[0], 429);
  assert.equal(JSON.stringify(t.sale_campaign), before);
});
