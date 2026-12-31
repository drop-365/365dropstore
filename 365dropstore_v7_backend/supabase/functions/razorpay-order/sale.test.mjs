// Run: node --test supabase/functions/razorpay-order/sale.test.mjs   (Node 23+ reads the .ts directly)
// Drives the real index.ts against a stand-in database and a stand-in Razorpay. Nothing
// here reaches the internet: fetch is replaced, and any other address throws.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { priceWithSale } from "./sale.ts";

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "jsr:@supabase/supabase-js@2") return { url: "data:text/javascript,export const createClient=()=>globalThis.__db;", shortCircuit: true };
    return next(spec, ctx);
  },
});
let handler;
globalThis.Deno = { env: { get: (k) => ({ SUPABASE_URL: "http://stand-in", SUPABASE_SECRET_KEYS: '{"default":"x"}', RAZORPAY_KEY_ID: "k", RAZORPAY_KEY_SECRET: "s" })[k] }, serve: (h) => { handler = h; } };

const SALE = { id: 1, name: "New Year offer", enabled: true, starts_at: "2020-01-01T00:00:00Z", ends_at: "2099-01-01T00:00:00Z",
  prepaid_code: "NEWYEAR400", prepaid_off: 400, cod_code: "COD400", cod_off: 400, scope: "all", product_ids: [] };
const PRODUCTS = [
  { id: "A", name: "Jean A", category: "Jeans", price: 2199, offer_price: 1199, stock: { 30: 5 } },
  { id: "B", name: "Jean B", category: "Jeans", price: 2199, offer_price: 1199, stock: null },
  { id: "C", name: "Raw", category: "Jeans", price: 2499, offer_price: 1399, stock: null },
  { id: "D", name: "Designer", category: "Jeans", price: 3999, offer_price: 1599, stock: null },
  { id: "E", name: "Cheap", category: "Jeans", price: 1899, offer_price: 999, stock: null },
  { id: "T", name: "Tee", category: "T-Shirts", price: 899, offer_price: 499, stock: null },
];
let db, charged;
function standIn() {
  const t = { products: structuredClone(PRODUCTS), sale_campaign: [structuredClone(SALE)], orders: [],
    site_content: [{ id: 1, content: { paymentConfig: { codCharge: 100, partialCod: true, partialCodAdvance: 199 } } }] };
  return { t, from(name) {
    const f = []; const q = {
      select() { return q; }, eq(c, v) { f.push((r) => r[c] === v); return q; }, in(c, vs) { f.push((r) => vs.includes(r[c])); return q; },
      rows: () => t[name].filter((r) => f.every((x) => x(r))),
      maybeSingle: async () => ({ data: q.rows()[0] ?? null, error: null }), single: async () => ({ data: q.rows()[0] ?? null, error: null }),
      upsert: async (row) => { const old = t[name].find((r) => r.order_id === row.order_id); if (old) Object.assign(old, row); else t[name].push({ ...row }); return { error: null }; },
      then: (ok, no) => Promise.resolve({ data: structuredClone(q.rows()), error: null }).then(ok, no),
    }; return q; } };
}
beforeEach(() => { db = globalThis.__db = standIn(); charged = []; });
globalThis.fetch = async (u, o) => {
  if (u !== "https://api.razorpay.com/v1/orders") throw new Error("unexpected call to " + u);
  const b = JSON.parse(o.body); charged.push(b);
  return new Response(JSON.stringify({ id: "order_1", amount: b.amount, currency: "INR" }), { status: 200 });
};
await import("./index.ts");

const it = (id, qty = 1, price) => { const p = PRODUCTS.find((x) => x.id === id); return { id, name: p.name, size: "30", color: "", qty, price: price ?? p.offer_price }; };
async function send(items, over = {}) {
  const list = items.reduce((a, i) => a + i.qty * i.price, 0);
  const order = { orderId: "DS-TEST123", name: "Test Shopper", phone: "9876543210", addr: "12 Sample Street, Delhi", pin: "110005",
    items, total: list - (over.off ?? 0), paymentMethod: "prepaid", ...over };
  if (order.chargeAmount === undefined) order.chargeAmount = order.paymentMethod === "partial_cod" ? 199 : order.total;
  const r = await handler(new Request("http://x", { method: "POST", body: JSON.stringify({ order }) }));
  return { status: r.status, body: await r.json(), row: db.t.orders[0] };
}

test("two ₹1,199 jeans online: ₹1,998 is charged and stored", async () => {
  const r = await send([it("A"), it("B")], { coupon: "NEWYEAR400", off: 400 });
  assert.equal(r.status, 200); assert.equal(charged[0].amount, 199800);
  assert.equal(r.row.total, 1998); assert.equal(r.row.cod_due, 0); assert.equal(r.row.coupon_code, "NEWYEAR400"); assert.equal(r.row.discount, 400);
  assert.deepEqual(r.row.items.map((i) => [i.id, i.qty, i.price, i.list_price]), [["A", 1, 999, 1199], ["B", 1, 999, 1199]]);
  assert.equal(charged[0].notes.coupon, "NEWYEAR400");
});
test("two ₹1,199 jeans on COD: ₹199 now, ₹1,899 cash, ₹2,098 in all", async () => {
  const r = await send([it("A"), it("B")], { coupon: "COD400", off: 400, paymentMethod: "partial_cod" });
  assert.equal(r.status, 200); assert.equal(charged[0].amount, 19900);
  assert.equal(r.row.amount_paid_online, 199); assert.equal(r.row.cod_due, 1899); assert.equal(r.row.total, 2098);
  const goods = r.row.items.reduce((a, i) => a + i.qty * i.price, 0);
  assert.equal(r.row.total - goods, 100, "total minus items must still be the COD charge (P&L, invoice, emails)");
});
test("costlier jeans get ₹400 off their own real total", async () => {
  for (const [a, b, want] of [["C", "D", 2598], ["D", "D", 2798], ["E", "E", 1598], ["C", "A", 2198]]) {
    db = globalThis.__db = standIn(); charged = [];
    const r = await send(a === b ? [it(a, 2)] : [it(a), it(b)], { coupon: "NEWYEAR400", off: 400 });
    assert.equal(r.status, 200, a + b); assert.equal(charged[0].amount, want * 100); assert.equal(r.row.total, want);
  }
});
test("two of the same jean stay one line", async () => {
  const r = await send([it("A", 2)], { coupon: "NEWYEAR400", off: 400 });
  assert.deepEqual(r.row.items.map((i) => [i.qty, i.price]), [[2, 999]]);
});
test("three jeans: ₹400 comes off once", async () => {
  const r = await send([it("A", 3)], { coupon: "NEWYEAR400", off: 400 });
  assert.equal(r.row.total, 3597 - 400); assert.deepEqual(r.row.items.map((i) => [i.qty, i.price]), [[2, 999], [1, 1199]]);
  assert.equal(r.row.items.reduce((a, i) => a + i.qty, 0), 3);
});
const refused = async (items, over, issue) => {
  const r = await send(items, over);
  assert.equal(r.status, 409, JSON.stringify(r.body)); assert.equal(r.body.saleIssue, issue); assert.match(r.body.error, /Nothing was charged/);
  assert.equal(charged.length, 0, "nothing may be charged"); assert.equal(db.t.orders.length, 0, "no order may be written");
};
test("one jean is refused", () => refused([it("A")], { coupon: "NEWYEAR400", off: 400 }, "count"));
test("a jean and a tee is refused", () => refused([it("A"), it("T")], { coupon: "NEWYEAR400", off: 400 }, "count"));
test("the COD code does not work online, and the other way round", async () => {
  await refused([it("A", 2)], { coupon: "COD400", off: 400 }, "code");
  await refused([it("A", 2)], { coupon: "NEWYEAR400", off: 400, paymentMethod: "partial_cod" }, "code");
});
test("a made-up code is refused", () => refused([it("A", 2)], { coupon: "FREE", off: 400 }, "code"));
test("a bigger discount than the offer is refused", () => refused([it("A", 2)], { coupon: "NEWYEAR400", off: 900 }, "price"));
test("a faked jean price is refused", () => refused([it("A", 2, 500)], { coupon: "NEWYEAR400", off: 400 }, "price"));
test("a jean that is not in the shop is refused", () => refused([{ ...it("A", 2), id: "ZZZ" }], { coupon: "NEWYEAR400", off: 400 }, "price"));
test("off, not started and ended are all refused", async () => {
  for (const patch of [{ enabled: false }, { starts_at: "2098-01-01T00:00:00Z" }, { ends_at: "2021-01-01T00:00:00Z" }]) {
    db = globalThis.__db = standIn(); Object.assign(db.t.sale_campaign[0], patch);
    await refused([it("A", 2)], { coupon: "NEWYEAR400", off: 400 }, "ended");
  }
  db.t.sale_campaign.length = 0; await refused([it("A", 2)], { coupon: "NEWYEAR400", off: 400 }, "ended");
});
test("only the picked jeans count when the sale is on selected jeans", async () => {
  Object.assign(db.t.sale_campaign[0], { scope: "selected", product_ids: ["A", "C"] });
  await refused([it("A"), it("B")], { coupon: "NEWYEAR400", off: 400 }, "count");
  const r = await send([it("B"), it("A"), it("C")], { coupon: "NEWYEAR400", off: 400 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.row.items.map((i) => [i.id, i.price]), [["B", 1199], ["A", 999], ["C", 1199]]);
});
test("sold out still stops the order first", async () => {
  db.t.products[0].stock = { 30: 1 };
  const r = await send([it("A", 2)], { coupon: "NEWYEAR400", off: 400 });
  assert.equal(r.status, 409); assert.equal(r.body.stockIssue, true); assert.equal(charged.length, 0);
});
test("switching from online to COD updates the same order", async () => {
  await send([it("A", 2)], { coupon: "NEWYEAR400", off: 400 });
  const r = await send([it("A", 2)], { coupon: "COD400", off: 400, paymentMethod: "partial_cod" });
  assert.equal(db.t.orders.length, 1); assert.equal(r.row.coupon_code, "COD400"); assert.equal(r.row.cod_due, 1899);
});
test("trying again after the offer ends clears the discount from the order", async () => {
  await send([it("A", 2)], { coupon: "NEWYEAR400", off: 400 });
  const r = await send([it("A", 2)]);
  assert.equal(r.status, 200); assert.equal(r.row.total, 2398); assert.equal(r.row.coupon_code, null); assert.equal(r.row.discount, 0);
  assert.equal(charged[1].amount, 239800);
});
test("an ordinary order never touches the offer or its columns", async () => {
  delete db.t.sale_campaign;   // would throw if it were read
  const r = await send([it("A")]);
  assert.equal(r.status, 200); assert.equal(charged[0].amount, 119900);
  assert.deepEqual(Object.keys(r.row).filter((k) => /coupon|discount/.test(k)), []);
  assert.deepEqual(r.row.items, [{ id: "A", name: "Jean A", size: "30", color: "", qty: 1, price: 1199 }]);
  assert.deepEqual(Object.keys(charged[0].notes), ["ds_order_id", "payment_mode", "order_total", "cod_due"]);
});
test("ordinary partial COD is unchanged", async () => {
  const r = await send([it("A")], { paymentMethod: "partial_cod" });
  assert.equal(charged[0].amount, 19900); assert.equal(r.row.cod_due, 1100); assert.equal(r.row.total, 1299);
});
test("the money always adds up, over 5,000 random bags", () => {
  let s = 7; const rnd = (n) => (s = (s * 1103515245 + 12345) % 2147483648) % n;
  for (let k = 0; k < 5000; k++) {
    const sale = { ...SALE, prepaid_off: rnd(1001), scope: rnd(2) ? "all" : "selected", product_ids: ["A", "C", "E"] };
    const items = Array.from({ length: 1 + rnd(4) }, () => it(PRODUCTS[rnd(6)].id, 1 + rnd(3)));
    const r = priceWithSale(items, PRODUCTS, sale, "newyear400", "prepaid", Date.now());
    if (!r.ok) continue;
    const sum = r.lines.reduce((a, l) => a + l.qty * l.price, 0), qty = (x) => x.reduce((a, i) => a + i.qty, 0);
    assert.equal(sum, r.goods); assert.equal(r.list - r.discount, r.goods); assert.equal(qty(r.lines), qty(items));
    assert.ok(r.lines.every((l) => l.price >= 0 && Number.isInteger(l.price)));
    assert.equal(r.discount, sale.prepaid_off);
  }
});
