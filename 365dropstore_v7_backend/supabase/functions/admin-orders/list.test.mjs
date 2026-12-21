// Run: node --test supabase/functions/admin-orders/list.test.mjs   (Node 23+ reads the .ts directly)
// Drives the real index.ts "list" action against a stand-in database (stand_in_db.mjs)
// that caps every request at "Max rows" and shuffles ties the way Postgres may.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { standInClient } from "./stand_in_db.mjs";

// index.ts imports supabase-js from jsr:, which Node can't load: hand it the stand-in.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "jsr:@supabase/supabase-js@2") {
      return { url: "data:text/javascript,export const createClient=()=>globalThis.__standInDb;", shortCircuit: true };
    }
    return next(specifier, context);
  },
});
let handler;
globalThis.Deno = {
  env: { get: (k) => ({ SUPABASE_URL: "http://stand-in", SUPABASE_SECRET_KEYS: '{"default":"stand-in"}' })[k] },
  serve: (h) => { handler = h; },
};
await import("./index.ts");

const PASSWORD = "stand-in password";   // made up; the real one is never used in tests
const admin_settings = [{ id: 1, password_hash: createHash("sha256").update(PASSWORD).digest("hex") }];

// n real orders, one an hour from 1 Jan 2024 (every ninth cancelled), plus abandoned
// checkouts the list must leave out. tied = [first, count] gives that run of orders one
// shared sale minute, the way back-dated WhatsApp sales can.
function makeOrders(n, { abandoned = 0, tied = null } = {}) {
  const t0 = Date.parse("2024-01-01T04:30:00Z"), hour = 3600000, rows = [];
  for (let i = 0; i < n; i++) {
    const slot = tied && i >= tied[0] && i < tied[0] + tied[1] ? tied[0] : i;
    rows.push({ order_id: "DS-" + String(i + 1).padStart(5, "0"), status: i % 9 === 0 ? "cancelled" : "confirmed",
      placed_at: new Date(t0 + slot * hour).toISOString(), total: 1000 + i });
  }
  for (let j = 0; j < abandoned; j++) {
    rows.push({ order_id: "DS-A" + String(j + 1).padStart(4, "0"), status: "awaiting_payment",
      placed_at: new Date(t0 + j * 1.5 * hour).toISOString(), total: 999 });
  }
  let s = 42;   // stored in no particular order, like a real table
  for (let i = rows.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1); [rows[i], rows[j]] = [rows[j], rows[i]];
  }
  return rows;
}

async function list(db, password = PASSWORD) {
  globalThis.__standInDb = db;
  const res = await handler(new Request("http://stand-in/admin-orders", {
    method: "POST", body: JSON.stringify({ password, action: "list" }),
  }));
  return { status: res.status, body: await res.json() };
}

function assertEveryOrderOnceNewestFirst(got, n) {
  assert.equal(got.length, n, `expected ${n} orders, got ${got.length}`);
  assert.equal(new Set(got.map((o) => o.order_id)).size, n, "an order came back twice");
  assert.ok(got.every((o) => o.status !== "awaiting_payment"), "an abandoned checkout got in");
  for (let i = 1; i < got.length; i++) {
    const a = got[i - 1], b = got[i];
    assert.ok(a.placed_at > b.placed_at || (a.placed_at === b.placed_at && a.order_id > b.order_id),
      `not newest first at ${i}: ${a.order_id} then ${b.order_id}`);
  }
}

test("every real order comes back, not just the newest 500", async () => {
  const { status, body } = await list(standInClient({ admin_settings, orders: makeOrders(1234, { abandoned: 300 }) }));
  assert.equal(status, 200);
  assert.equal(body.success, true);
  assertEveryOrderOnceNewestFirst(body.orders, 1234);
});

test("a row cap smaller than one page can't cut the list short", async () => {
  const { body } = await list(standInClient({ admin_settings, orders: makeOrders(1234) }, { maxRows: 300 }));
  assertEveryOrderOnceNewestFirst(body.orders, 1234);
});

test("orders sharing a sale minute across a page edge are neither repeated nor dropped", async () => {
  // 400 orders share one minute and sit at positions 800-1199, across the 1,000-row edge.
  const { body } = await list(standInClient({ admin_settings, orders: makeOrders(1500, { tied: [300, 400] }) }));
  assertEveryOrderOnceNewestFirst(body.orders, 1500);
});

test("an order placed while the list is being read is not listed twice", async () => {
  // Two pages. A new order lands just before the second page is read and pushes every
  // older order one place down, so the second page starts with the last one already listed.
  const orders = makeOrders(1500);
  const db = standInClient({ admin_settings, orders }, {
    beforeRequest: (n) => {   // request 1 checks the password, 2 is the first page, 3 the second
      if (n === 3) orders.push({ order_id: "WA-NEW01", status: "confirmed", placed_at: "2026-12-21T10:00:00.000Z", total: 1 });
    },
  });
  const { status, body } = await list(db);
  assert.equal(status, 200);
  assertEveryOrderOnceNewestFirst(body.orders.filter((o) => o.order_id !== "WA-NEW01"), 1500);
  assert.ok(body.orders.filter((o) => o.order_id === "WA-NEW01").length <= 1, "the new order came back twice");
});

test("exactly one page, one past it, and two full pages", async () => {
  for (const n of [1000, 1001, 2000]) {
    const { status, body } = await list(standInClient({ admin_settings, orders: makeOrders(n) }));
    assert.equal(status, 200, `n=${n}`);
    assertEveryOrderOnceNewestFirst(body.orders, n);
  }
});

test("at today's size it is still one request for the orders", async () => {
  const db = standInClient({ admin_settings, orders: makeOrders(336, { abandoned: 312 }) });
  const { body } = await list(db);
  assertEveryOrderOnceNewestFirst(body.orders, 336);
  assert.equal(db.requests(), 2, "one for the password, one for the orders");
});

test("no orders is an empty list", async () => {
  const { status, body } = await list(standInClient({ admin_settings, orders: makeOrders(0, { abandoned: 5 }) }));
  assert.equal(status, 200);
  assert.deepEqual(body.orders, []);
});

test("a failure on a later page is an error, never a partial list", async () => {
  // request 1 checks the password, 2 is the first page, 3 the second
  const { status, body } = await list(standInClient({ admin_settings, orders: makeOrders(2500) }, { failOnRequest: 3 }));
  assert.equal(status, 500);
  assert.equal(body.orders, undefined);
  assert.match(body.error, /stand-in failure/);
});

test("a wrong password still gets nothing", async () => {
  const { status, body } = await list(standInClient({ admin_settings, orders: makeOrders(10) }), "wrong");
  assert.equal(status, 401);
  assert.equal(body.orders, undefined);
});
