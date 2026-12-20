// Run: node --test supabase/functions/log-sale/sold_at.test.mjs   (Node 23+ reads the .ts directly)
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSoldAt, OFFLINE_SOURCES } from "./sold_at.ts";

const NOW = Date.parse("2026-12-21T10:00:00Z"); // 3:30 pm IST

test("blank means the sale is happening now", () => {
  for (const v of [undefined, null, ""]) assert.deepEqual(parseSoldAt(v, NOW), {});
});
test("a past IST time is kept to the minute", () => {
  assert.deepEqual(parseSoldAt("2026-12-19T18:30:00+05:30", NOW), { iso: "2026-12-19T13:00:00.000Z" });
});
test("any past date is allowed, however old", () => {
  assert.equal(parseSoldAt("2024-01-05T11:00:00+05:30", NOW).iso, "2024-01-05T05:30:00.000Z");
});
test("the future is refused", () => {
  assert.match(parseSoldAt("2026-12-21T10:06:00Z", NOW).error, /future/);
});
test("a phone clock up to five minutes fast is tolerated", () => {
  assert.equal(parseSoldAt("2026-12-21T10:04:00Z", NOW).iso, "2026-12-21T10:04:00.000Z");
});
test("a mistyped year is refused", () => {
  assert.match(parseSoldAt("0202-12-19T18:30:00+05:30", NOW).error, /year/);
});
test("a date without a time or time zone is refused", () => {
  assert.ok(parseSoldAt("2026-12-19", NOW).error);
  assert.ok(parseSoldAt("2026-12-19T18:30", NOW).error);
});
test("nonsense and impossible dates are refused", () => {
  assert.ok(parseSoldAt("yesterday", NOW).error);
  assert.ok(parseSoldAt("2026-02-31T10:00:00Z", NOW).error);
});
test("only store, WhatsApp and Instagram sales can be re-dated", () => {
  assert.deepEqual([...OFFLINE_SOURCES].sort(), ["instagram", "store", "whatsapp"]);
});

// ── redate: which orders may move, and how far ──
import { redateRefusal } from "./sold_at.ts";
const live = { source: "store", status: "fulfilled", placed_at: "2026-12-21T13:00:00Z", logged_at: "2026-12-21T13:00:00Z" };

test("website orders keep their checkout time", () => {
  assert.match(redateRefusal({ ...live, source: "online" }, "2026-12-20T10:00:00.000Z"), /Website orders/);
  assert.match(redateRefusal({ ...live, source: null }, "2026-12-20T10:00:00.000Z"), /Website orders/);
});
test("a cancelled order must be restored before its date moves", () => {
  assert.match(redateRefusal({ ...live, status: "cancelled" }, "2026-12-20T10:00:00.000Z"), /cancelled.*Restore/);
});
test("orders that are not live can't be re-dated", () => {
  assert.match(redateRefusal({ ...live, status: "awaiting_payment" }, "2026-12-20T10:00:00.000Z"), /live orders/);
});
test("a live store, WhatsApp or Instagram sale can move to any earlier moment", () => {
  for (const source of ["store", "whatsapp", "instagram"]) {
    assert.equal(redateRefusal({ ...live, source }, "2024-03-01T10:00:00.000Z"), null);
  }
});
test("a sale can't be dated after it was logged, shown in India time", () => {
  assert.match(redateRefusal(live, "2026-12-21T13:06:00.000Z"), /after it was logged \(21 Dec 2026, 6:30\spm\)/);
  assert.equal(redateRefusal(live, "2026-12-21T13:04:00.000Z"), null, "five minutes of clock slack");
});
test("an order logged before the stamps existed is capped at its original time", () => {
  const legacy = { ...live, logged_at: null, placed_at: "2026-12-15T04:30:00Z" };
  assert.match(redateRefusal(legacy, "2026-12-16T10:00:00.000Z"), /after it was logged \(15 Dec 2026, 10:00\sam\)/);
  assert.equal(redateRefusal(legacy, "2026-12-14T10:00:00.000Z"), null);
});
