// The two-jeans offer, worked out on the server (31 Dec 2026).
//
// The browser shows the discount, but this file decides it. razorpay-order takes the
// list prices from the products table and the offer from sale_campaign, works the money
// out again, and refuses the order if the answer is not the total the customer was
// looking at. So an order with a code can never get more off than the offer gives, and
// nobody is charged a figure they did not see.
//
// The storefront holds the same rules (saleFor() in index.html). offer.test.mjs runs both
// over the same bags and fails if they ever disagree.

export type Sale = {
  name: string; enabled: boolean; starts_at: string; ends_at: string;
  prepaid_code: string; prepaid_off: number; cod_code: string; cod_off: number;
  scope: string; product_ids: unknown;
};
export type Product = { id: string; category?: string | null; price?: unknown; offer_price?: unknown };
export type Item = { id?: string; name: string; size?: string; color?: string; qty: number; price: number };
export type SoldLine = { id: string; name: string; size: string; color: string; qty: number; price: number; list_price?: number };

export const SALE_PAIR = 2;   // the offer is for 2 jeans; it comes off once per order

export function saleLive(s: Sale | null | undefined, now: number): boolean {
  return !!s && s.enabled === true && now >= Date.parse(s.starts_at) && now < Date.parse(s.ends_at);
}

export function inSale(p: Product, s: Sale): boolean {
  if (s.scope === "selected") return Array.isArray(s.product_ids) && s.product_ids.map(String).includes(String(p.id));
  return /jean/i.test(String(p.category ?? ""));
}

export const listPrice = (p: Product): number => Number(p.offer_price ?? p.price);

export type Priced =
  | { ok: true; code: string; discount: number; list: number; goods: number; lines: SoldLine[] }
  | { ok: false; issue: "ended" | "code" | "count" | "price"; error: string };

// method is the order's payment_mode: prepaid, partial_cod or cod.
export function priceWithSale(
  items: Item[], products: Product[], sale: Sale | null, code: string, method: string, now: number,
): Priced {
  if (!saleLive(sale, now)) return { ok: false, issue: "ended", error: "This offer has ended. Nothing was charged." };
  const s = sale!;
  const prepaid = method === "prepaid";
  const want = prepaid ? s.prepaid_code : s.cod_code;
  const off = Number(prepaid ? s.prepaid_off : s.cod_off) || 0;
  if (!off || String(code).trim().toUpperCase() !== want) {
    return { ok: false, issue: "code", error: "That code does not work with this payment method. Nothing was charged." };
  }

  // One entry per physical pair, in bag order, at the price in our own database.
  const units: { line: number; list: number; takes: boolean }[] = [];
  for (let n = 0; n < items.length; n++) {
    const p = products.find((x) => String(x.id) === String(items[n].id ?? ""));
    const list = p ? listPrice(p) : NaN;
    if (!p || !Number.isFinite(list) || list <= 0) {
      return { ok: false, issue: "price", error: "Something in your bag has changed. Refresh the page and try again. Nothing was charged." };
    }
    for (let i = 0; i < items[n].qty; i++) units.push({ line: n, list, takes: inSale(p, s) });
  }
  const pair = units.filter((u) => u.takes).slice(0, SALE_PAIR);
  if (pair.length < SALE_PAIR) {
    return { ok: false, issue: "count", error: "This offer needs 2 jeans from the sale in one order. Nothing was charged." };
  }

  // Half off each of the first two pairs, so an exchange or a refund on one of them has a
  // clear figure. An odd rupee goes on the first.
  const listSum = units.reduce((a, u) => a + u.list, 0);
  const discount = Math.min(off, pair[0].list + pair[1].list);
  const first = Math.min(pair[0].list, Math.max(Math.ceil(discount / 2), discount - pair[1].list));
  const net = new Map(units.map((u) => [u, u.list]));
  net.set(pair[0], pair[0].list - first);
  net.set(pair[1], pair[1].list - (discount - first));

  // Back to order lines. Two pairs on one line stay on one line when they cost the same.
  const lines: SoldLine[] = [];
  for (const u of units) {
    const it = items[u.line], price = net.get(u)!;
    const last = lines[lines.length - 1] as (SoldLine & { _n?: number }) | undefined;
    if (last && last._n === u.line && last.price === price) { last.qty++; continue; }
    const line: SoldLine & { _n?: number } = {
      id: String(it.id ?? "").slice(0, 40), name: String(it.name), size: String(it.size || ""), color: String(it.color || ""),
      qty: 1, price, _n: u.line,
    };
    if (price !== u.list) line.list_price = u.list;
    lines.push(line);
  }
  for (const l of lines) delete (l as { _n?: number })._n;
  return { ok: true, code: want, discount, list: listSum, goods: listSum - discount, lines };
}
