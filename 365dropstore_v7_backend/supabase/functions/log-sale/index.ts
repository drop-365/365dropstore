// Supabase Edge Function: log-sale
//
// v6: saves the real delivery address when the admin form sends one
//     (returning customers get it auto-filled from their last order).
//
// v5: "log" accepts EITHER the old single-item shape (productId/size/qty)
//     OR `items: [{productId,size,qty,price}, ...]` so one customer buying
//     several articles becomes ONE order. Phone is normalized exactly like
//     the website checkout (strip non-digits, drop a leading "91" or "0").

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

async function sha256Hex(str: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function admin() {
  const url = Deno.env.get("SUPABASE_URL")!;
  const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")!);
  return createClient(url, keys["default"]);
}

async function checkPassword(sb: ReturnType<typeof admin>, password: string) {
  if (!password) return "Password required";
  const { data, error } = await sb
    .from("admin_settings").select("password_hash").eq("id", 1).single();
  if (error || !data) return "Could not verify password";
  if ((await sha256Hex(password)) !== data.password_hash) return "Wrong password";
  return null;
}

function normalizePhone(raw: string): string {
  let p = String(raw || "").replace(/[^\d]/g, "");
  if (p.length === 12 && p.startsWith("91")) p = p.slice(2);
  if (p.length === 11 && p.startsWith("0")) p = p.slice(1);
  return p;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  if (req.method === "GET") {
    return json({
      message: "This endpoint is JSON-only. Open log-sale.html directly -- " +
        "it calls this same URL for its data.",
    });
  }

  try {
    const body = await req.json();
    const sb = admin();
    const bad = await checkPassword(sb, body.password);
    if (bad) return json({ error: bad }, 401);

    if (body.action === "summary") {
      const now = new Date();
      const istOffset = 5.5 * 60 * 60 * 1000;
      const ist = new Date(now.getTime() + istOffset);
      const dayStart = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - istOffset);
      const monthStart = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - istOffset);

      const [dayRes, monRes, prodRes] = await Promise.all([
        sb.from("orders").select("total").in("status", ["confirmed", "fulfilled"])
          .gte("placed_at", dayStart.toISOString()),
        sb.from("orders").select("total").in("status", ["confirmed", "fulfilled"])
          .gte("placed_at", monthStart.toISOString()),
        sb.from("products").select("id,name,price,offer_price").order("name"),
      ]);

      const sum = (r: { data: { total: number }[] | null }) =>
        (r.data || []).reduce((a, x) => a + (Number(x.total) || 0), 0);

      return json({
        today_revenue: sum(dayRes),
        today_orders: (dayRes.data || []).length,
        month_revenue: sum(monRes),
        products: (prodRes.data || []).map((p: Record<string, unknown>) => ({
          id: p.id, name: p.name, price: p.offer_price || p.price,
        })),
      });
    }

    if (body.action === "log") {
      const rawLines: Array<Record<string, unknown>> = Array.isArray(body.items) && body.items.length
        ? body.items
        : [{ productId: body.productId, size: body.size, qty: body.qty, total: body.total }];

      if (!rawLines.length) return json({ error: "Add at least one item" }, 400);
      if (rawLines.length > 20) return json({ error: "Too many line items on one order" }, 400);

      const productIds = [...new Set(rawLines.map((l) => l.productId).filter(Boolean))];
      const { data: prods } = await sb
        .from("products").select("id,name").in("id", productIds as string[]);
      const prodById = new Map<string, { id: string; name: string }>(
        (prods || []).map((p: { id: string; name: string }) => [p.id, p]),
      );

      const lineItems: Array<{ id: string; name: string; size: string; qty: number; price: number }> = [];
      let total = 0;
      for (const l of rawLines) {
        const prod = prodById.get(l.productId as string);
        if (!prod) return json({ error: "Product not found: " + l.productId }, 400);
        const qty = Math.max(1, parseInt(String(l.qty), 10) || 1);
        const lineTotal = Number(l.total ?? l.price);
        if (!(lineTotal > 0)) return json({ error: `Amount must be greater than zero for ${prod.name}` }, 400);
        lineItems.push({ id: prod.id, name: prod.name, size: String(l.size || ""), qty, price: lineTotal / qty });
        total += lineTotal;
      }

      const channel = ["walkin", "whatsapp", "instagram"].includes(body.channel)
        ? body.channel : "walkin";
      const payMode = ["cash", "upi", "cod", "card", "bank"].includes(body.paymentMode)
        ? body.paymentMode : "cash";

      const pin = String(body.pincode || "").trim();
      if (pin && !/^[1-9][0-9]{5}$/.test(pin)) {
        return json({ error: "Pincode must be 6 digits and not start with 0" }, 400);
      }

      const prefix = channel === "walkin" ? "ST" : channel === "instagram" ? "IG" : "WA";
      const orderId = prefix + "-" + Date.now().toString(36).toUpperCase()
        + Math.random().toString(36).slice(2, 5).toUpperCase();

      let placedAt = new Date().toISOString();
      if (body.placedAt && /^\d{4}-\d{2}-\d{2}$/.test(body.placedAt)) {
        const today = new Date().toISOString().slice(0, 10);
        placedAt = body.placedAt === today
          ? new Date().toISOString()
          : new Date(body.placedAt + "T12:00:00+05:30").toISOString();
      }

      const { error } = await sb.from("orders").insert({
        order_id: orderId,
        customer_name: (body.customerName || "").trim() || "Walk-in customer",
        phone: normalizePhone(body.phone),
        address: String(body.address || "").trim().slice(0, 500) || (channel === "walkin" ? "Collected at store" : "Logged manually"),
        pincode: pin,
        total: total,
        status: "fulfilled",
        source: channel === "walkin" ? "store" : channel,
        channel: channel,
        payment_mode: payMode,
        items: lineItems,
        placed_at: placedAt,
      });
      if (error) return json({ error: "Insert failed: " + error.message }, 500);

      return json({ ok: true, order_id: orderId, items_logged: lineItems.length, total });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
