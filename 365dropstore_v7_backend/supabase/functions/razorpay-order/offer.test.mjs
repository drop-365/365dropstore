// Run: node --test supabase/functions/razorpay-order/offer.test.mjs   (Node 23+ reads the .ts directly)
// The storefront shows the discount and sale.ts decides it, so the two must always agree.
// This takes the real offer code out of public/index.html and runs both over the same bags.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { priceWithSale } from "./sale.ts";

const page = readFileSync(new URL("../../../public/index.html", import.meta.url), "utf8");
const from = page.indexOf("var sale,_saleT"), to = page.indexOf("function saleHasCod()");
assert.ok(from > 0 && to > from, "the offer code was not found in index.html");
const shop = new Function("products", "eff", page.slice(from, to) + ";return {use:r=>{sale=saleParse(r)},saleFor,saleCount};");

const fits = ["Jeans", "Jeans", "Jeans", "T-Shirts"];
let s = 11; const rnd = (n) => (s = (s * 1103515245 + 12345) % 2147483648) % n;

test("the page and the server agree on 5,000 random bags", () => {
  let on = 0;
  for (let k = 0; k < 5000; k++) {
    const db = Array.from({ length: 6 }, (_, i) => ({ id: "P" + i, name: "Jean " + i, category: fits[rnd(4)], price: 2199, offer_price: rnd(8) ? 999 + rnd(601) : null }));
    const products = db.map((p) => ({ id: p.id, category: p.category, price: p.price, offerPrice: p.offer_price }));
    const eff = (p) => p.offerPrice ?? p.price;
    const row = { name: "Offer", enabled: true, starts_at: new Date(Date.now() - 1e6).toISOString(), ends_at: new Date(Date.now() + (rnd(10) ? 1e6 : -1e3)).toISOString(),
      server_now: new Date().toISOString(), prepaid_code: "ONLINE", prepaid_off: rnd(3) ? rnd(1001) : 0, cod_code: "CASH", cod_off: rnd(1001),
      scope: rnd(2) ? "all" : "selected", product_ids: ["P0", "P2", "P4"] };
    const page = shop(products, eff); page.use(row);
    const items = Array.from({ length: 1 + rnd(4) }, () => { const p = products[rnd(6)]; return { id: p.id, name: p.id, qty: 1 + rnd(3), price: eff(p) }; });
    for (const [ui, method] of [["prepaid", "prepaid"], ["partial", "partial_cod"], ["cod", "cod"]]) {
      const a = page.saleFor(items, ui), b = priceWithSale(items, db, row, a ? a.code : "ONLINE", method, Date.now());
      assert.equal(!!a, b.ok, JSON.stringify({ row, items, a, b }));
      if (a) { on++; assert.equal(a.off, b.discount); assert.equal(a.code, b.code); }
    }
  }
  assert.ok(on > 2000, "too few bags had the offer on: " + on);
});
