/* The Razorpay payment reference carried on a hand-logged sale.

   Every payment the shop takes lands in Razorpay, so a sale logged from the panel can
   carry the reference Razorpay gives it. It is printed on the customer's invoice, which
   is why it is checked here rather than trusted: a reference is letters, digits, - and _,
   and nothing else. Razorpay's own look like pay_ABC123xyz456.

   Imported by log-sale/index.ts (the "log" action) and unit-tested by payment_id.test.mjs.
   admin-orders holds the same rule for editing an order, and the panel checks it before
   sending so the message arrives without a round trip. Change one, change all three. */

export const PAYMENT_ID_RE = /^[A-Za-z0-9_-]{6,40}$/;
export const PAYMENT_ID_ERROR = "Payment ID must be 6–40 letters, digits, - or _";

/** `{ value }` with the reference to store (null for none), or `{ error }`. */
export function parsePaymentId(raw: unknown): { value?: string | null; error?: string } {
  const v = String(raw ?? "").trim();
  if (!v) return { value: null };
  if (!PAYMENT_ID_RE.test(v)) return { error: PAYMENT_ID_ERROR };
  return { value: v };
}
