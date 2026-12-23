// Supabase Edge Function: public-orders (v3 — with email and attribution)
import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SECRET_KEYS = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")!);
const SERVICE_ROLE_KEY = SECRET_KEYS["default"];

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// ─────────────────────────────────────────────────────────────────────────
//  Attribution (v3, 24 Dec 2026) — kept identical to razorpay-order.
//  Browser-supplied, therefore hostile: charset-filtered to
//  [word chars . - / space] and length-capped, which removes < > " ' = ( )
//  outright. Nothing here throws; an order never fails over attribution.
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
  if (t > Date.now() + 60_000) return null;
  if (t < Date.parse("2025-01-01T00:00:00Z")) return null;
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

function bad(msg: string, status = 400) {
  return new Response(JSON.stringify({ error: msg }), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return bad("POST only", 405);

  try {
    const raw = await req.text();
    if (raw.length > 20000) return bad("Payload too large");
    const { order } = JSON.parse(raw);
    if (!order) return bad("Missing order");

    if (typeof order.orderId !== "string" || !/^DS-[A-Z0-9]{6,20}$/.test(order.orderId)) return bad("Invalid order id");
    if (typeof order.name !== "string" || order.name.trim().length < 2 || order.name.length > 80) return bad("Invalid name");
    if (typeof order.phone !== "string" || !/^[6-9]\d{9}$/.test(order.phone)) return bad("Invalid phone");
    // Email is optional — validate only if provided
    const email = (typeof order.email === "string" && order.email.trim()) ? order.email.trim() : null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad("Invalid email");
    if (typeof order.addr !== "string" || order.addr.trim().length < 8 || order.addr.length > 500) return bad("Invalid address");
    if (typeof order.pin !== "string" || !/^\d{6}$/.test(order.pin)) return bad("Invalid pincode");
    if (!Array.isArray(order.items) || order.items.length < 1 || order.items.length > 20) return bad("Invalid items");
    for (const it of order.items) {
      if (typeof it.name !== "string" || it.name.length > 120) return bad("Invalid item");
      if (typeof it.qty !== "number" || it.qty < 1 || it.qty > 10) return bad("Invalid qty");
      if (typeof it.price !== "number" || it.price < 0 || it.price > 100000) return bad("Invalid price");
    }
    if (typeof order.total !== "number" || order.total < 0 || order.total > 500000) return bad("Invalid total");

    const sb = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
    const insertData: Record<string, unknown> = {
      order_id: order.orderId,
      customer_name: order.name.trim(),
      phone: order.phone,
      address: order.addr.trim(),
      pincode: order.pin,
      items: order.items.map((it: any) => ({
        name: String(it.name), size: String(it.size || ""), color: String(it.color || ""),
        qty: it.qty, price: it.price
      })),
      total: order.total,
      status: "pending",
      placed_at: new Date().toISOString()
    };
    if (email) insertData.email = email;
    // v3: attribution. In the Razorpay flow razorpay-order has already created
    // this row, so this insert loses the 23505 race below — which is correct:
    // the attribution written at checkout-start is the one that counts. This
    // line matters for any path that reaches here first.
    Object.assign(insertData, attributionColumns(order.attribution));

    const { error } = await sb.from("orders").insert(insertData);

    if (error) {
      if (error.code === "23505") {
        return new Response(JSON.stringify({ success: true, duplicate: true }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      return bad(error.message, 500);
    }
    return new Response(JSON.stringify({ success: true }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    return bad("Server error: " + (e as Error).message, 500);
  }
});
