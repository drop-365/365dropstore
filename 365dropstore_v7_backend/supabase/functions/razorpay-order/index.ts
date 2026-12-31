import { createClient } from "jsr:@supabase/supabase-js@2";
import { priceWithSale, type Priced } from "./sale.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// ─────────────────────────────────────────────────────────────────────────
//  Attribution (v24, 24 Dec 2026)
//
//  These values come from the browser, which means they come from anyone.
//  They land in `orders` and are later rendered in admin, so they are treated
//  as hostile: charset-filtered to [word chars . - / space] and length-capped.
//  That strips < > " ' = ( ) entirely, so nothing which survives can open a
//  tag or an attribute even if an admin view forgets to escape.
//
//  Nothing here throws. An order must never fail because attribution was odd.
// ─────────────────────────────────────────────────────────────────────────
const attrText = (v: unknown, max = 60): string | null => {
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/[^\w.\-\/ ]/g, "").slice(0, max);
  return s || null;
};

const attrTime = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) return null;
  if (t > Date.now() + 60_000) return null;                 // no future first-visit
  if (t < Date.parse("2025-01-01T00:00:00Z")) return null;  // nor one predating the store
  return new Date(t).toISOString();
};

// Source aliases. A link gets posted with whatever tag whoever made it felt
// like — `ig`, `insta`, `instagram` — and each variant becomes its own row in
// the report, splitting one channel into several. Folded here, server-side,
// because we cannot control every link that will ever be posted.
//
// Deliberately NOT folded: `google` vs `google-ads` (organic and paid are
// different questions), and `instagram-or-facebook` (the fbclid fallback,
// which is honest about not knowing which it was).
const SOURCE_ALIAS: Record<string, string> = {
  ig: "instagram", insta: "instagram", instagram: "instagram",
  "instagram.com": "instagram", igshopping: "instagram",
  fb: "facebook", facebook: "facebook", "facebook.com": "facebook", meta: "facebook",
  yt: "youtube", youtube: "youtube", "youtube.com": "youtube",
  wa: "whatsapp", whatsapp: "whatsapp", "whatsapp.com": "whatsapp",
  google: "google", "google.com": "google",
};

const canonSource = (v: string | null): string | null =>
  v ? (SOURCE_ALIAS[v.toLowerCase()] ?? v) : null;

function attributionColumns(a: unknown): Record<string, unknown> {
  if (!a || typeof a !== "object") return {};
  const x = a as Record<string, unknown>;
  return {
    utm_source: canonSource(attrText(x.utm_source)),
    utm_medium: attrText(x.utm_medium),
    utm_campaign: attrText(x.utm_campaign),
    utm_content: attrText(x.utm_content),
    landing_page: attrText(x.landing_page, 120),
    referrer_host: canonSource(attrText(x.referrer_host, 80)),
    first_seen_at: attrTime(x.first_seen_at),
  };
}

// v19: stock check before creating the order.
// Failure alerting: anything that stops a customer from paying pings Telegram.
// Never allowed to throw.
async function alertFailure(where: string, detail: string, ctx?: Record<string, unknown>) {
  try {
    const token = Deno.env.get("TELEGRAM_BOT_TOKEN");
    const chat = Deno.env.get("TELEGRAM_CHAT_ID");
    console.error(`[${where}] ${detail}`, ctx ?? "");
    if (!token || !chat) return;
    const lines = [`\u{1f6a8} CHECKOUT FAILURE`, ``, `Where: ${where}`, `Error: ${detail}`];
    if (ctx) for (const [k, v] of Object.entries(ctx)) lines.push(`${k}: ${v}`);
    lines.push(``, `Time: ${new Date().toISOString()}`);
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text: lines.join("\n") }),
    });
  } catch (_) { /* best-effort */ }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  let orderIdForAlert = "unknown";

  try {
    const raw = await req.text();
    if (raw.length > 20000) return json({ error: "Payload too large" }, 400);
    const { order } = JSON.parse(raw);
    if (!order) return json({ error: "Missing order" }, 400);
    orderIdForAlert = String(order.orderId || "unknown");

    if (typeof order.orderId !== "string" || !/^DS-[A-Z0-9]{6,20}$/.test(order.orderId)) return json({ error: "Invalid order id" }, 400);
    if (typeof order.name !== "string" || order.name.trim().length < 2 || order.name.length > 80) return json({ error: "Invalid name" }, 400);
    if (typeof order.phone !== "string" || !/^[6-9]\d{9}$/.test(order.phone)) return json({ error: "Invalid phone" }, 400);
    const email = (typeof order.email === "string" && order.email.trim()) ? order.email.trim() : null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Invalid email" }, 400);
    if (typeof order.addr !== "string" || order.addr.trim().length < 8 || order.addr.length > 500) return json({ error: "Invalid address" }, 400);
    if (typeof order.pin !== "string" || !/^\d{6}$/.test(order.pin)) return json({ error: "Invalid pincode" }, 400);
    if (!Array.isArray(order.items) || order.items.length < 1 || order.items.length > 20) return json({ error: "Invalid items" }, 400);
    for (const it of order.items) {
      if (typeof it.name !== "string" || it.name.length > 120) return json({ error: "Invalid item" }, 400);
      if (typeof it.qty !== "number" || it.qty < 1 || it.qty > 10) return json({ error: "Invalid qty" }, 400);
      if (typeof it.price !== "number" || it.price < 0 || it.price > 100000) return json({ error: "Invalid price" }, 400);
    }
    if (typeof order.total !== "number" || order.total < 1 || order.total > 500000) return json({ error: "Invalid total" }, 400);

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")!);
    const sb = createClient(supabaseUrl, secretKeys["default"]);

    // v19: never sell what isn't on the shelf (only products with stock tracking on).
    // Checked before anything is created or charged; the database deducts on payment.
    {
      const ids = [...new Set(order.items.map((i: any) => String(i.id || "")).filter(Boolean))];
      const names = [...new Set(order.items.filter((i: any) => !i.id).map((i: any) => String(i.name)))];
      const prods: any[] = [];
      if (ids.length) { const { data } = await sb.from("products").select("id,name,stock").in("id", ids); prods.push(...(data ?? [])); }
      if (names.length) { const { data } = await sb.from("products").select("id,name,stock").in("name", names); prods.push(...(data ?? [])); }
      const need: Record<string, { p: any; size: string; qty: number }> = {};
      for (const it of order.items) {
        const p = prods.find((x) => it.id ? x.id === String(it.id) : String(x.name).toLowerCase() === String(it.name).toLowerCase());
        const size = String(it.size || "");
        if (!p || !size || !p.stock || typeof p.stock !== "object" || !(size in p.stock)) continue;
        const k = p.id + "|" + size;
        need[k] = need[k] || { p, size, qty: 0 };
        need[k].qty += Number(it.qty) || 1;
      }
      const short: string[] = [];
      for (const { p, size, qty } of Object.values(need)) {
        const have = Number(p.stock[size]) || 0;
        if (qty > have) short.push(have <= 0 ? `${p.name} in size ${size} just sold out` : `Only ${have} left of ${p.name} in size ${size}`);
      }
      if (short.length) return json({ error: short.join(". ") + ". Please update your bag.", stockIssue: true }, 409);
    }

    const paymentMethod = ["prepaid", "partial_cod", "cod"].includes(order.paymentMethod)
      ? order.paymentMethod
      : "prepaid";

    let chargeAmount = Number(order.chargeAmount);
    if (!Number.isFinite(chargeAmount) || chargeAmount <= 0) chargeAmount = order.total;
    chargeAmount = Math.min(Math.round(chargeAmount), order.total);
    if (paymentMethod === "prepaid") chargeAmount = order.total;

    // COD charge read from admin settings server-side (never trusted from the browser).
    let codCharge = 0;
    if (paymentMethod === "partial_cod" || (paymentMethod === "cod" && order.coupon)) {
      try {
        const { data: sc } = await sb.from("site_content").select("content").eq("id", 1).single();
        const cfg = sc?.content?.paymentConfig ?? {};
        const vault = cfg.vault;
        codCharge = Number(
          (vault && vault.enabled && vault.codCharge != null) ? vault.codCharge : cfg.codCharge,
        ) || 0;
      } catch (_) {
        codCharge = 0;
      }
    }

    // v26: the two-jeans offer (see sale.ts). Only an order that carries a code comes
    // through here; every other order takes the same path as before. The prices, the dates
    // and the money off all come from our own tables, and the total the customer was shown
    // has to match the answer, or the order stops here before anything is created or charged.
    let priced: Extract<Priced, { ok: true }> | null = null;
    if (order.coupon) {
      const ids = [...new Set(order.items.map((i: any) => String(i.id || "")).filter(Boolean))];
      const [sale, prods] = await Promise.all([
        sb.from("sale_campaign").select("*").eq("id", 1).maybeSingle(),
        sb.from("products").select("id,category,price,offer_price").in("id", ids),
      ]);
      if (sale.error || prods.error) {
        await alertFailure("razorpay-order / offer lookup", (sale.error || prods.error)!.message, { order: order.orderId });
        return json({ error: "Could not check the offer. Please try again. Nothing was charged." }, 500);
      }
      const r = priceWithSale(order.items, prods.data ?? [], sale.data, String(order.coupon), paymentMethod, Date.now());
      if (!r.ok) return json({ error: r.error, saleIssue: r.issue }, 409);
      if (order.total !== r.goods + (paymentMethod === "cod" ? codCharge : 0)) {
        return json({ error: "A price changed while you were shopping. Refresh the page and try again. Nothing was charged.", saleIssue: "price" }, 409);
      }
      priced = r;
    }

    const codDue = paymentMethod === "partial_cod"
      ? Math.max(0, order.total - chargeAmount) + codCharge
      : 0;

    // v17: the order total is what the customer actually pays (Partial COD
    // includes the COD charge).
    const grandTotal = paymentMethod === "partial_cod" ? chargeAmount + codDue : order.total;

    // v18: the SAME order id is reused when a customer retries or switches
    // payment method (e.g. "pay full" → closes → "pay ₹149 now"). Previously the
    // first attempt's row was kept unchanged (ignoreDuplicates), so a switch to
    // Partial COD could leave the order marked "prepaid, fully paid" and the
    // cash-at-delivery amount would never be collected. Now: a retry UPDATES the
    // pending row with the new method/amounts — but a row that is already paid
    // (or otherwise finalised) is never touched.
    const { data: existing, error: exErr } = await sb.from("orders")
      .select("*").eq("order_id", order.orderId).maybeSingle();
    if (exErr) {
      await alertFailure("razorpay-order / lookup", exErr.message, { order: order.orderId });
      return json({ error: "Could not check order: " + exErr.message }, 500);
    }
    if (existing && !["awaiting_payment", "failed", "pending"].includes(existing.status)) {
      return json({ error: "This order has already been placed. Refresh the page to start a new one." }, 409);
    }

    const insertData: Record<string, unknown> = {
      order_id: order.orderId,
      customer_name: order.name.trim(),
      phone: order.phone,
      address: order.addr.trim(),
      pincode: order.pin,
      items: priced ? priced.lines : order.items.map((it: any) => ({
        id: String(it.id || "").slice(0, 40),
        name: String(it.name), size: String(it.size || ""), color: String(it.color || ""),
        qty: it.qty, price: it.price,
      })),
      total: grandTotal,
      status: "awaiting_payment",
      payment_mode: paymentMethod,
      amount_paid_online: chargeAmount,
      cod_due: codDue,
      wall_optin: order.wallOptin !== false,
    };
    if (!existing) {
      insertData.placed_at = new Date().toISOString();   // keep the original time on retries
      // v24: attribution is written ONCE, on the first insert, for the same
      // reason as placed_at — a retry or a payment-method switch must not
      // rewrite where the customer came from. And because this row is created
      // BEFORE payment, an abandoned checkout carries its attribution too.
      // That is the whole point: the question worth answering is which source
      // produces orders that get started and then dropped.
      Object.assign(insertData, attributionColumns(order.attribution));
    }
    if (email) insertData.email = email;
    if (priced) Object.assign(insertData, { coupon_code: priced.code, discount: priced.discount });
    // The same order tried again without the offer (it ended, or the bag changed).
    else if (existing?.coupon_code) Object.assign(insertData, { coupon_code: null, discount: 0 });

    const { error: insertErr } = await sb.from("orders").upsert(insertData, { onConflict: "order_id" });
    if (insertErr) {
      await alertFailure("razorpay-order / db write", insertErr.message, {
        order: order.orderId, phone: order.phone, total: grandTotal,
      });
      return json({ error: "Could not create order record: " + insertErr.message }, 500);
    }

    const keyId = Deno.env.get("RAZORPAY_KEY_ID")!;
    const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET")!;
    const auth = btoa(`${keyId}:${keySecret}`);

    const res = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: Math.round(chargeAmount * 100),
        currency: "INR",
        receipt: order.orderId.slice(0, 40),
        notes: {
          ds_order_id: order.orderId,
          payment_mode: paymentMethod,
          order_total: String(grandTotal),
          cod_due: String(codDue),
          ...(priced ? { coupon: priced.code, discount: String(priced.discount) } : {}),
        },
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      const msg = data?.error?.description || "Razorpay order creation failed";
      await alertFailure("razorpay-order / razorpay api", msg, {
        order: order.orderId, charging: chargeAmount, mode: paymentMethod,
      });
      return json({ error: msg }, 500);
    }

    return json({
      orderId: data.id,
      amount: data.amount,
      currency: data.currency,
      keyId,
      dsOrderId: order.orderId,
      paymentMode: paymentMethod,
      codDue,
    });
  } catch (e) {
    await alertFailure("razorpay-order / unhandled", String(e), { order: orderIdForAlert });
    return json({ error: String(e) }, 500);
  }
});
