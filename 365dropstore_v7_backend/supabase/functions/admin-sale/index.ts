// Supabase Edge Function: admin-sale
//
// Reads and saves the two-jeans offer (table sale_campaign) for Admin > Money > Sale.
// The password check and the lockout are the same as admin-costs. Saving here changes the
// shop straight away: the storefront reads the live_sale view, and razorpay-order reads
// the same row when it works out the discount.
//
//   get   -> the offer, whether it is live, and what it has sold so far
//   save  -> checks every field (settings.ts), saves, and returns the same as get

import { createClient } from "jsr:@supabase/supabase-js@2";
import { parseSale, saleResults, saleStatus } from "./settings.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SECRET_KEYS = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")!);
const SERVICE_ROLE_KEY = SECRET_KEYS["default"];

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

async function sha256(s: string): Promise<string> {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function current(sb: any) {
  const { data: sale, error } = await sb.from("sale_campaign").select("*").eq("id", 1).maybeSingle();
  if (error) return json({ error: error.message }, 500);
  if (!sale) return json({ success: true, sale: null, status: "off", results: null, server_now: new Date().toISOString() });
  const { data: orders, error: oErr } = await sb.from("orders")
    .select("order_id,status,total,discount,payment_mode,items")
    .gt("discount", 0).gte("placed_at", sale.starts_at).limit(1000);
  return json({
    success: true, sale, status: saleStatus(sale, Date.now()),
    results: oErr ? null : saleResults(orders ?? []),   // null = could not read, never shown as zero
    server_now: new Date().toISOString(),
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const body = await req.json();
    const { password, action } = body;
    if (!password || !action) return json({ error: "Missing password or action" }, 400);
    const sb = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

    // --- Rate limiting: max 8 failed password attempts per IP per 15 min ---
    const clientIp = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
    const { count: recentFailures } = await sb.from("admin_auth_failures")
      .select("*", { count: "exact", head: true })
      .eq("ip", clientIp).gte("attempted_at", new Date(Date.now() - 15 * 60000).toISOString());
    if ((recentFailures || 0) >= 8) return json({ error: "Too many failed attempts. Try again in 15 minutes." }, 429);

    const { data: settings, error: settingsErr } = await sb.from("admin_settings").select("password_hash").eq("id", 1).single();
    if (settingsErr || !settings) return json({ error: "Could not verify credentials" }, 500);
    if ((await sha256(String(password))) !== settings.password_hash) {
      await sb.from("admin_auth_failures").insert({ ip: clientIp });
      return json({ error: "Incorrect password" }, 401);
    }
    // --- authenticated past this point ---

    if (action === "get") return await current(sb);

    if (action === "save") {
      const { row, error } = parseSale(body.sale, Date.now());
      if (error || !row) return json({ error }, 400);
      if (row.scope === "selected") {
        // A jean deleted since it was picked would sit in the list for ever.
        const { data, error: pErr } = await sb.from("products").select("id").in("id", row.product_ids);
        if (pErr) return json({ error: pErr.message }, 500);
        const real = new Set((data ?? []).map((p: { id: string }) => p.id));
        row.product_ids = row.product_ids.filter((id) => real.has(id));
        if (!row.product_ids.length) return json({ error: "None of the picked jeans exist any more. Pick again." }, 400);
      }
      const { error: upErr } = await sb.from("sale_campaign")
        .upsert({ id: 1, ...row, updated_at: new Date().toISOString() }, { onConflict: "id" });
      if (upErr) return json({ error: upErr.message }, 500);
      return await current(sb);
    }

    return json({ error: "Unknown action: " + action }, 400);
  } catch (err) {
    return json({ error: "Server error: " + (err as Error).message }, 500);
  }
});
