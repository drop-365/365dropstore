import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SECRET_KEYS = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")!);
const SERVICE_ROLE_KEY = SECRET_KEYS["default"];

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

/* The Razorpay payment reference carried on an order. Every payment the shop takes lands
   in Razorpay, so an order can carry the reference Razorpay gives it. It is printed on the
   customer's invoice, which is why it is checked rather than trusted: letters, digits, -
   and _, nothing else. Razorpay's own look like pay_ABC123xyz456. Blank clears it.

   log-sale/payment_id.ts holds the same rule for logging a new sale, and the panel checks
   it before sending. The three cannot import each other — they deploy apart — so
   payment_id.test.mjs asserts that this copy and log-sale's still agree. */
export const PAYMENT_ID_RE = /^[A-Za-z0-9_-]{6,40}$/;
export const PAYMENT_ID_ERROR = "Payment ID must be 6–40 letters, digits, - or _";
export function parsePaymentId(raw: unknown): { value?: string | null; error?: string } {
  const v = String(raw ?? "").trim();
  if (!v) return { value: null };
  if (!PAYMENT_ID_RE.test(v)) return { error: PAYMENT_ID_ERROR };
  return { value: v };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function sha256(s: string): Promise<string> {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join("");
}

// Same normalization the checkout and log-sale apply, so an admin search
// by phone matches regardless of spaces/+91/leading zero.
function normalizePhone(raw: string): string {
  let p = String(raw || "").replace(/[^\d]/g, "");
  if (p.length === 12 && p.startsWith("91")) p = p.slice(2);
  if (p.length === 11 && p.startsWith("0")) p = p.slice(1);
  return p;
}


// ── Customer shipping emails (v22) ───────────────────────────────
// Sent from admin actions: "shipped" when an AWB is saved, "delivered" when
// the order is marked fulfilled. Never for walk-ins, never twice (tracked in
// shipped_notified_at / delivered_notified_at), and a failed email never
// blocks the admin action — it's reported back instead.
const COURIER_TRACK: Record<string, (a: string) => string> = {
  "Blue Dart": (a) => "https://www.bluedart.com/web/guest/trackdartresultthirdparty?trackFor=0&trackNo=" + encodeURIComponent(a),
  "Delhivery": (a) => "https://www.delhivery.com/track-v2/package/" + encodeURIComponent(a),
  "Xpressbees": (a) => "https://www.xpressbees.com/shipment/tracking?awbNo=" + encodeURIComponent(a),
  "Ecom Express": (a) => "https://www.ecomexpress.in/tracking/?awb_field=" + encodeURIComponent(a),
  "Shiprocket": (a) => "https://shiprocket.co/tracking/" + encodeURIComponent(a),
  "DTDC": () => "https://www.dtdc.com/track-your-shipment/",
  "India Post": () => "https://www.indiapost.gov.in/",
};
function trackUrl(courier: string, awb: string, orderId: string): string {
  const f = COURIER_TRACK[courier];
  return (f && awb) ? f(awb) : `https://365dropstore.com/?track=${encodeURIComponent(orderId)}`;
}
function esc(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}
function inr(n: number): string { return "₹" + Number(n || 0).toLocaleString("en-IN"); }
function firstName(n: string): string {
  const f = String(n || "").trim().split(/\s+/)[0] || "";
  return f ? f.charAt(0).toUpperCase() + f.slice(1).toLowerCase() : "there";
}
function shell(title: string, body: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width"/></head>
<body style="margin:0;padding:0;background:#f5f5f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#fff">
<tr><td style="background:#111;padding:22px 28px;text-align:center">
<div style="color:#fff;font-size:19px;letter-spacing:3px;font-weight:800">365 DROP STORE</div>
<div style="margin-top:4px;color:#d44;font-size:11px;letter-spacing:2px">CLOTHING OR NOTHING</div></td></tr>
<tr><td style="padding:28px 28px 8px"><h2 style="margin:0 0 12px;font-size:21px;color:#111">${title}</h2>${body}</td></tr>
<tr><td style="padding:14px 28px 26px;border-top:1px solid #eee;font-size:13px;color:#777;text-align:center">
Questions? WhatsApp us at <a href="https://wa.me/919990905969" style="color:#111;font-weight:700">9990905969</a>, a real person replies.</td></tr>
<tr><td style="background:#111;padding:14px 28px;text-align:center;color:#888;font-size:11px">365 Drop Store · Delhi · 365dropstore.com</td></tr>
</table></body></html>`;
}
function itemsTable(items: any[]): string {
  const rows = (items || []).map((i) =>
    `<tr><td style="padding:8px 0;border-bottom:1px solid #eee;font-size:14px;color:#111">${esc(i.name)}<br/><span style="color:#888;font-size:12px">Size ${esc(i.size || "—")} · Qty ${esc(i.qty || 1)}</span></td></tr>`).join("");
  return `<table width="100%" cellpadding="0" cellspacing="0" style="margin:14px 0">${rows}</table>`;
}
// The COD charge is not stored on the order, so derive it: order total minus
// the sum of the line items. Without this the customer sees a cash figure
// ₹100 higher than the product page with nothing explaining the difference.
function goodsAndFee(o: any): { goods: number; fee: number } {
  const goods = (o.items || []).reduce(
    (s: number, i: any) => s + (Number(i.price) || 0) * (Number(i.qty) || 1), 0);
  const total = Number(o.total) || goods;
  return { goods, fee: Math.max(0, Math.round(total - goods)) };
}
// Tamper check (2026-11-27, founder-approved wording). Shown only on the
// dispatch email — the customer reads it the day the parcel actually arrives.
const TAMPER_NOTE = `<div style="margin:0 0 4px;padding:12px 14px;background:#f7f7f7;border:1px solid #e2e2e2;border-radius:8px;font-size:13px;color:#444;line-height:1.6"><b style="color:#111">Before you accept it:</b> check that the seal and tape are intact. If the parcel looks opened or re-taped, refuse it at the door and message us — we re-ship free. Once a tampered parcel is accepted we can't cover it.</div>`;
function shippedEmail(o: any, courier: string, awb: string): { subject: string; html: string } {
  const url = trackUrl(courier, awb, o.order_id);
  const cashDue = Number(o.cod_due || (o.payment_mode === "cod" ? o.total : 0));
  const { goods, fee } = goodsAndFee(o);
  const breakdown = fee > 0
    ? `<br/><span style="font-size:12.5px">${inr(goods)} for your order + ${inr(fee)} COD charge${Number(o.amount_paid_online) > 0 ? `, less the ${inr(Number(o.amount_paid_online))} already paid` : ""}.</span>`
    : "";
  const cod = (o.payment_mode === "partial_cod" || o.payment_mode === "cod") && cashDue > 0
    ? `<div style="margin:16px 0;padding:12px 14px;background:#fff6e5;border:1px solid #f0c36d;border-radius:8px;font-size:14px;color:#6b4e00"><b>Please keep ${inr(cashDue)} cash ready</b> to pay the delivery partner.${breakdown}</div>` : "";
  const body = `<p style="margin:0;color:#444;font-size:15px;line-height:1.6">Hi ${esc(firstName(o.customer_name))}, your order <b>${esc(o.order_id)}</b> has shipped.</p>
<p style="margin:10px 0 0;color:#444;font-size:14px">📦 ${esc(courier)} · AWB <b>${esc(awb)}</b></p>
${itemsTable(o.items)}${cod}
<div style="text-align:center;margin:20px 0 6px"><a href="${esc(url)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:13px 32px;border-radius:6px;font-size:14px;font-weight:700;letter-spacing:1px">TRACK MY PACKAGE</a></div>
<p style="text-align:center;margin:8px 0 16px;color:#888;font-size:12.5px">Usually arrives in 3–5 working days.</p>
${TAMPER_NOTE}`;
  return { subject: `Your order is on its way 📦 (${o.order_id})`, html: shell("It's on the way!", body) };
}
function deliveredEmail(o: any): { subject: string; html: string } {
  const body = `<p style="margin:0;color:#444;font-size:15px;line-height:1.6">Hi ${esc(firstName(o.customer_name))}, your order <b>${esc(o.order_id)}</b> has been delivered. Hope the fit is perfect 🖤</p>
${itemsTable(o.items)}
<p style="margin:0 0 12px;color:#444;font-size:14px;line-height:1.6"><b>Size not right?</b> Just WhatsApp us your order number and we'll help you out.</p>
<p style="margin:0 0 16px;color:#444;font-size:14px;line-height:1.6">Wear it loud, and tag <b>@365dropstore</b> on Instagram.</p>`;
  return { subject: `Delivered 🖤 How's the fit? (${o.order_id})`, html: shell("Delivered!", body) };
}
async function sendEmail(to: string, m: { subject: string; html: string }): Promise<{ sent: boolean; to?: string; reason?: string }> {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return { sent: false, reason: "email service not configured" };
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "365 Drop Store <orders@365dropstore.com>", to: [to], subject: m.subject, html: m.html }),
    });
    if (!r.ok) return { sent: false, reason: `email service said ${r.status}: ${(await r.text()).slice(0, 120)}` };
    return { sent: true, to };
  } catch (e) {
    return { sent: false, reason: "email service unreachable" };
  }
}

const KNOWN_COURIERS = [
  "Delhivery", "Shiprocket", "Blue Dart", "DTDC", "Ecom Express",
  "Xpressbees", "Borzo", "India Post", "Other",
];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json();
    const { password, action, orderId, status, trackingId, courierPartner, courierOrderId, phone, name } = body;
    // body.updates is read by the "update" action below
    if (!password || !action) return json({ error: "Missing password or action" }, 400);

    const sb = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
    const { data: settings, error: sErr } = await sb
      .from("admin_settings").select("password_hash").eq("id", 1).single();
    if (sErr || !settings) return json({ error: "Could not verify credentials" }, 500);
    if (await sha256(password) !== settings.password_hash) return json({ error: "Incorrect password" }, 401);

    // ── Real orders: everything the customer actually committed to ──
    // All of them, however many. One request returns at most the API's "Max rows"
    // (1,000 by default), so read a page at a time until the counted total is in.
    // order_id breaks ties, so orders sharing a sale minute keep one fixed order.
    // A sale logged while we read shifts every older order down a place, which would
    // otherwise repeat one across the page edge, so an order already held is skipped:
    // the panel adds up money per order, and one counted twice is worse than one that
    // waits for the next load.
    if (action === "list") {
      const PAGE = 1000;
      const orders: any[] = [];
      const seen = new Set<string>();
      let read = 0;   // rows received, not rows kept, or the next page would re-read them
      for (;;) {
        const { data, error, count } = await sb.from("orders").select("*", { count: "exact" })
          .neq("status", "awaiting_payment")
          .order("placed_at", { ascending: false }).order("order_id", { ascending: false })
          .range(read, read + PAGE - 1);
        if (error) return json({ error: error.message }, 500);
        const page = data ?? [];
        read += page.length;
        for (const o of page) {
          if (seen.has(o.order_id)) continue;
          seen.add(o.order_id);
          orders.push(o);
        }
        if (!page.length || read >= (count ?? Infinity)) break;
      }
      return json({ success: true, orders });
    }

    // ── Abandoned checkouts ──────────────────────────────────────
    if (action === "listAbandoned") {
      const { data, error } = await sb.from("orders").select("*")
        .eq("status", "awaiting_payment")
        .order("placed_at", { ascending: false }).limit(200);
      if (error) return json({ error: error.message }, 500);

      const now = Date.now();
      // Recovery tracking: did this person buy after abandoning? (same phone,
      // a real order placed no earlier than 2h before the abandoned attempt)
      const phones = [...new Set((data ?? []).map((o: any) => o.phone).filter(Boolean))];
      let bought: any[] = [];
      if (phones.length) {
        const { data: b } = await sb.from("orders").select("order_id,phone,placed_at,total")
          .in("status", ["confirmed", "fulfilled"]).in("phone", phones).limit(1000);
        bought = b ?? [];
      }
      const rows = (data ?? []).map((o: any) => {
        const t = o.placed_at ? new Date(o.placed_at).getTime() : NaN;
        const later = bought
          .filter((b: any) => b.phone === o.phone && new Date(b.placed_at).getTime() >= t - 2 * 3600 * 1000)
          .sort((a: any, b: any) => new Date(a.placed_at).getTime() - new Date(b.placed_at).getTime())[0];
        return {
          ...o,
          minutes_ago: Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 60000)) : null,
          recovered_order_id: later ? later.order_id : null,
          recovered_total: later ? later.total : null,
        };
      });
      return json({ success: true, orders: rows });
    }

    // ── WhatsApp recovery: mark / unmark an abandoned checkout as messaged ──
    if (action === "setRecovery") {
      if (!orderId || typeof orderId !== "string") return json({ error: "Missing orderId" }, 400);
      const sent = body.sent !== false;
      const { data, error } = await sb.from("orders")
        .update({ recovery_wa_sent_at: sent ? new Date().toISOString() : null })
        .eq("order_id", orderId).eq("status", "awaiting_payment")
        .select("order_id,recovery_wa_sent_at").maybeSingle();
      if (error) return json({ error: error.message }, 500);
      if (!data) return json({ error: "No abandoned checkout with that id" }, 404);
      return json({ success: true, order: data });
    }

    // ── Customer Lifeline: one search box for order id / phone / email / AWB / name ──
    // Returns the customer's whole history (incl. abandoned checkouts), internal
    // comments, and the product cards (photo, price, sizes) for every item ordered.
    if (action === "lookup") {
      const raw = String(body.q || "").trim().slice(0, 120);
      let type = String(body.type || "auto");
      if (!raw) return json({ error: "Type an order ID, phone, email or AWB" }, 400);
      const esc = (v: string) => v.replace(/[%_\\]/g, (c) => "\\" + c);
      if (type === "auto") {
        if (/^(DS|ST)-[A-Z0-9]+$/i.test(raw)) type = "order";
        else if (raw.includes("@")) type = "email";
        else if (/^[+\d][\d\s-]{8,}$/.test(raw) && /^[6-9]\d{9}$/.test(normalizePhone(raw))) type = "phone";
        else if (/^[A-Za-z0-9-]{6,40}$/.test(raw) && /\d/.test(raw)) type = "awb";
        else type = "name";
      }
      let phoneKey = "", emailKey = "", anchor = "";
      const pick = (o: any) => { anchor = o.order_id; phoneKey = o.phone || ""; emailKey = (o.email || "").toLowerCase(); };

      if (type === "order") {
        const { data } = await sb.from("orders").select("order_id,phone,email").eq("order_id", raw.toUpperCase()).maybeSingle();
        if (!data) return json({ success: true, found: false, type, message: "No order with that ID" });
        pick(data);
      } else if (type === "awb") {
        const q1 = await sb.from("orders").select("order_id,phone,email,placed_at").eq("tracking_id", raw).order("placed_at", { ascending: false }).limit(1);
        const q2 = await sb.from("orders").select("order_id,phone,email,placed_at").eq("courier_order_id", raw).order("placed_at", { ascending: false }).limit(1);
        const data = [...(q1.data ?? []), ...(q2.data ?? [])];
        if (!data || !data.length) {
          // maybe it was a name after all
          type = "name";
        } else pick(data[0]);
      } else if (type === "phone") {
        phoneKey = normalizePhone(raw);
        if (!/^[6-9]\d{9}$/.test(phoneKey)) return json({ error: "That phone number doesn't look right" }, 400);
      } else if (type === "email") {
        emailKey = raw.toLowerCase();
      }
      if (type === "name") {
        const { data } = await sb.from("orders").select("order_id,customer_name,phone,email,placed_at,total,status")
          .ilike("customer_name", `%${esc(raw)}%`).order("placed_at", { ascending: false }).limit(200);
        const byCust: Record<string, any> = {};
        for (const o of data ?? []) {
          const k = o.phone || (o.email || "").toLowerCase() || o.order_id;
          if (!byCust[k]) byCust[k] = { phone: o.phone, email: o.email, name: o.customer_name, orders: 0, last: o.placed_at, sample: o.order_id };
          byCust[k].orders++;
        }
        const matches = Object.values(byCust).slice(0, 25);
        if (matches.length !== 1) return json({ success: true, found: matches.length > 0, type, matches, message: matches.length ? "" : "No customer with that name" });
        phoneKey = matches[0].phone || ""; emailKey = (matches[0].email || "").toLowerCase(); anchor = matches[0].sample;
      }

      // whole history: every order under any phone OR email this customer has used.
      // Start from what we searched, then follow the trail ONE more hop (a phone's
      // orders reveal their emails and vice versa), capped so a shared email can't
      // pull in unrelated people.
      const seen: Record<string, any> = {};
      const phones = new Set<string>(), emails = new Set<string>();
      const qPhones = new Set<string>(), qEmails = new Set<string>();
      if (phoneKey) phones.add(phoneKey);
      if (emailKey) emails.add(emailKey);
      for (let hop = 0; hop < 2; hop++) {
        for (const ph of [...phones].filter((x) => !qPhones.has(x)).slice(0, 4)) {
          qPhones.add(ph);
          const { data } = await sb.from("orders").select("*").eq("phone", ph).order("placed_at", { ascending: false }).limit(300);
          for (const o of data ?? []) seen[o.order_id] = o;
        }
        for (const em of [...emails].filter((x) => !qEmails.has(x)).slice(0, 4)) {
          qEmails.add(em);
          const { data } = await sb.from("orders").select("*").ilike("email", esc(em)).order("placed_at", { ascending: false }).limit(300);
          for (const o of data ?? []) seen[o.order_id] = o;
        }
        for (const o of Object.values(seen) as any[]) {
          if (o.phone && phones.size < 4) phones.add(o.phone);
          if (o.email && emails.size < 4) emails.add(String(o.email).toLowerCase());
        }
      }
      if (!phoneKey) phoneKey = [...phones][0] || "";
      if (!emailKey) emailKey = [...emails][0] || "";
      const orders = Object.values(seen).sort((a: any, b: any) => new Date(b.placed_at).getTime() - new Date(a.placed_at).getTime());
      if (!orders.length) return json({ success: true, found: false, type, message: "No orders for that customer yet" });
      if (!anchor) anchor = (orders.find((o: any) => o.status !== "awaiting_payment") || orders[0]).order_id;

      // internal comments
      let notes: any[] = [];
      {
        const byId: Record<string, any> = {};
        for (const ph of phones) { const { data } = await sb.from("customer_notes").select("*").eq("phone", ph).limit(200); for (const n of data ?? []) byId[n.id] = n; }
        for (const em of emails) { const { data } = await sb.from("customer_notes").select("*").ilike("email", esc(em)).limit(200); for (const n of data ?? []) byId[n.id] = n; }
        notes = Object.values(byId).sort((a: any, b: any) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
      }

      // product cards for everything they ordered (by id, falling back to name)
      const ids = new Set<string>(), names = new Set<string>();
      for (const o of orders as any[]) for (const it of (o.items || [])) { if (it.id) ids.add(String(it.id)); if (it.name) names.add(String(it.name)); }
      const products: Record<string, any> = {};
      const keep = (p: any) => ({ id: p.id, name: p.name, fit: p.fit, category: p.category, price: p.price, offer_price: p.offer_price,
        images: (Array.isArray(p.images) ? p.images : []).slice(0, 4), sizes: p.sizes || [], oosizes: p.oosizes || [],
        description: (p.description || "").slice(0, 400), shade: p.shade || "" });
      if (ids.size) {
        const { data } = await sb.from("products").select("*").in("id", [...ids].slice(0, 200));
        for (const p of data ?? []) products[p.id] = keep(p);
      }
      const missingNames = [...names].filter((n) => !Object.values(products).some((p: any) => (p.name || "").toLowerCase() === n.toLowerCase()));
      if (missingNames.length) {
        const { data } = await sb.from("products").select("*").in("name", missingNames.slice(0, 200));
        for (const p of data ?? []) products[p.id] = keep(p);
      }

      return json({ success: true, found: true, type, anchor, customer: { phone: phoneKey, email: emailKey, phones: [...phones], emails: [...emails] }, orders, notes, products });
    }

    // ── Customer Lifeline: internal comments ──
    if (action === "addNote") {
      const note = String(body.note || "").trim();
      if (!note || note.length > 2000) return json({ error: "Comment must be 1–2000 characters" }, 400);
      const phoneN = body.phone ? normalizePhone(String(body.phone)) : "";
      const emailN = String(body.email || "").trim().toLowerCase().slice(0, 200);
      if (!phoneN && !emailN) return json({ error: "No customer to attach this comment to" }, 400);
      const row = { phone: phoneN || null, email: emailN || null,
        order_id: body.orderId ? String(body.orderId).slice(0, 40) : null,
        note, author: String(body.author || "Admin").trim().slice(0, 60) || "Admin" };
      const { data, error } = await sb.from("customer_notes").insert(row).select("*").single();
      if (error) return json({ error: error.message }, 500);
      return json({ success: true, note: data });
    }
    if (action === "deleteNote") {
      const id = Number(body.noteId);
      if (!Number.isInteger(id) || id < 1) return json({ error: "Invalid comment id" }, 400);
      const { error } = await sb.from("customer_notes").delete().eq("id", id);
      if (error) return json({ error: error.message }, 500);
      return json({ success: true });
    }

    if (action === "setStatus") {
      const allowed = ["pending", "confirmed", "fulfilled", "cancelled", "failed"];
      if (!orderId || !allowed.includes(status)) return json({ error: "Invalid orderId or status" }, 400);
      const { data: before } = await sb.from("orders").select("*").eq("order_id", orderId).maybeSingle();
      const { error } = await sb.from("orders")
        .update({ status, updated_at: new Date().toISOString() })
        .eq("order_id", orderId);
      if (error) return json({ error: error.message }, 500);
      let email: Record<string, unknown> | null = null;
      if (status === "fulfilled" && before && !before.delivered_notified_at && before.channel !== "walkin") {
        if (!before.email) email = { sent: false, reason: "no email on this order" };
        else {
          email = await sendEmail(before.email, deliveredEmail(before));
          if (email.sent) await sb.from("orders").update({ delivered_notified_at: new Date().toISOString() }).eq("order_id", orderId);
        }
      }
      return json({ success: true, email });
    }

    // ── Tracking ─────────────────────────────────────────────────
    // Sets or clears the AWB + courier for one order. Requires BOTH a
    // real tracking id and a courier once either is set, so the
    // customer-facing tracker never shows a courier name with no
    // number to actually check it against, or vice versa. Sending
    // both as empty strings clears tracking (e.g. entered by mistake).
    if (action === "setTracking") {
      if (!orderId) return json({ error: "Missing orderId" }, 400);
      const tid = String(trackingId || "").trim();
      const courier = String(courierPartner || "").trim();
      if ((tid && !courier) || (!tid && courier)) {
        return json({ error: "Enter both a tracking ID and a courier, or leave both blank to clear." }, 400);
      }
      // Internal only: the courier's own order/booking id (e.g. Shiprocket
      // order id). Can be saved before an AWB exists. Never returned by the
      // customer-facing order-status / orders-by-phone functions.
      const coid = String(courierOrderId || "").trim();
      if (tid.length > 60 || courier.length > 40 || coid.length > 60) return json({ error: "That looks too long — check for a paste error." }, 400);
      const { data: before } = await sb.from("orders").select("*").eq("order_id", orderId).maybeSingle();
      const { error } = await sb.from("orders").update({
        tracking_id: tid || null,
        courier_partner: courier || null,
        courier_order_id: coid || null,
        tracking_added_at: tid ? new Date().toISOString() : null,
        updated_at: new Date().toISOString(),
      }).eq("order_id", orderId);
      if (error) return json({ error: error.message }, 500);
      let email: Record<string, unknown> | null = null;
      const awbChanged = !!tid && (!before || before.tracking_id !== tid || !before.shipped_notified_at);
      if (tid && before && awbChanged && before.channel !== "walkin" && ["confirmed", "fulfilled", "pending"].includes(before.status)) {
        if (!before.email) email = { sent: false, reason: "no email on this order" };
        else {
          email = await sendEmail(before.email, shippedEmail(before, courier, tid));
          if (email.sent) await sb.from("orders").update({ shipped_notified_at: new Date().toISOString() }).eq("order_id", orderId);
        }
      }
      return json({ success: true, couriers: KNOWN_COURIERS, email });
    }

    // ── Edit an order (admin) ─────────────────────────────────────
    // Whitelisted fields only; everything validated. Phone is normalised
    // so an edited order still joins the right customer's history.
    if (action === "update") {
      if (!orderId || typeof orderId !== "string") return json({ error: "Missing orderId" }, 400);
      const u = (body.updates && typeof body.updates === "object") ? body.updates : {};
      const patch: Record<string, unknown> = {};
      const bad = (m: string) => json({ error: m }, 400);
      if (u.name !== undefined) { const v = String(u.name).trim(); if (v.length < 1 || v.length > 80) return bad("Name must be 1–80 characters"); patch.customer_name = v; }
      if (u.phone !== undefined) { const v = normalizePhone(u.phone); if (v && !/^[6-9]\d{9}$/.test(v)) return bad("Phone must be a 10-digit Indian mobile number"); patch.phone = v; }
      if (u.address !== undefined) { const v = String(u.address).trim(); if (v.length > 500) return bad("Address is too long"); patch.address = v; }
      if (u.pincode !== undefined) { const v = String(u.pincode).trim(); if (v && !/^[1-9][0-9]{5}$/.test(v)) return bad("Pincode must be 6 digits and not start with 0"); patch.pincode = v; }
      if (u.channel !== undefined) { if (!["website", "whatsapp", "instagram", "walkin"].includes(u.channel)) return bad("Unknown channel"); patch.channel = u.channel; }
      if (u.paymentMode !== undefined) { if (!["prepaid", "partial_cod", "cod", "cash", "upi", "card", "bank"].includes(u.paymentMode)) return bad("Unknown payment mode"); patch.payment_mode = u.paymentMode; }
      // The Razorpay payment reference. Blank clears it, which is how a wrong one comes off.
      if (u.paymentId !== undefined) { const r = parsePaymentId(u.paymentId); if (r.error) return bad(r.error); patch.payment_id = r.value; }
      for (const [k, col] of [["amountPaidOnline", "amount_paid_online"], ["codDue", "cod_due"]] as const) {
        if (u[k] !== undefined && u[k] !== null && u[k] !== "") { const v = Number(u[k]); if (!Number.isFinite(v) || v < 0 || v > 500000) return bad(k + " must be a valid amount"); patch[col] = Math.round(v); }
        else if (u[k] === null || u[k] === "") patch[col] = null;
      }
      if (u.items !== undefined) {
        if (!Array.isArray(u.items) || u.items.length < 1 || u.items.length > 20) return bad("An order needs 1–20 items");
        const items = [];
        for (const it of u.items) {
          const name = String(it?.name || "").trim(); const qty = Number(it?.qty); const price = Number(it?.price);
          if (!name || name.length > 120) return bad("Every item needs a product name");
          if (!Number.isInteger(qty) || qty < 1 || qty > 50) return bad(`Quantity for ${name} must be 1–50`);
          if (!Number.isFinite(price) || price < 0 || price > 100000) return bad(`Price for ${name} is not valid`);
          items.push({ id: String(it?.id || "").slice(0, 40), name, size: String(it?.size || "").slice(0, 10), color: String(it?.color || "").slice(0, 30), qty, price });
        }
        patch.items = items;
      }
      if (u.total !== undefined) { const v = Number(u.total); if (!Number.isFinite(v) || v < 0 || v > 500000) return bad("Total must be a valid amount"); patch.total = Math.round(v); }
      if (!Object.keys(patch).length) return bad("Nothing to update");
      patch.updated_at = new Date().toISOString();
      const { data, error } = await sb.from("orders").update(patch).eq("order_id", orderId).select("*").maybeSingle();
      if (error) return json({ error: error.message }, 500);
      if (!data) return json({ error: "No order found with that id" }, 404);
      return json({ success: true, order: data });
    }

    // ── Customer history ─────────────────────────────────────────
    // Every order for one person, by phone (exact, normalized) or by
    // name (partial match — a customer's name is typed differently
    // order to order, phone is the reliable key when you have it).
    // Used by Admin → Orders → "Look up a customer" to see someone's
    // full buying trend: how many times, how much, which channels.
    if (action === "customerHistory") {
      const cleanPhone = phone ? normalizePhone(phone) : "";
      const cleanName = (name || "").trim();
      if (!cleanPhone && !cleanName) return json({ error: "Enter a phone number or a name" }, 400);

      let q = sb.from("orders").select("*").neq("status", "awaiting_payment");
      q = cleanPhone ? q.eq("phone", cleanPhone) : q.ilike("customer_name", `%${cleanName}%`);
      const { data, error } = await q.order("placed_at", { ascending: false }).limit(200);
      if (error) return json({ error: error.message }, 500);

      const rows = data ?? [];
      const paid = rows.filter((o: any) => ["confirmed", "fulfilled"].includes(o.status));
      const lifetimeSpend = paid.reduce((s: number, o: any) => s + (Number(o.total) || 0), 0);
      const channels: Record<string, number> = {};
      rows.forEach((o: any) => { const c = o.channel || "website"; channels[c] = (channels[c] || 0) + 1; });

      return json({
        success: true,
        orders: rows,
        summary: {
          totalOrders: rows.length,
          paidOrders: paid.length,
          lifetimeSpend,
          channels,
          firstOrderAt: rows.length ? rows[rows.length - 1].placed_at : null,
          lastOrderAt: rows.length ? rows[0].placed_at : null,
        },
      });
    }

    // ── Delete ───────────────────────────────────────────────────
    if (action === "delete") {
      if (!orderId || typeof orderId !== "string") return json({ error: "Invalid orderId" }, 400);
      const { data, error } = await sb.from("orders")
        .delete().eq("order_id", orderId).select("order_id");
      if (error) return json({ error: error.message }, 500);
      if (!data || !data.length) return json({ error: "No order found with that id" }, 404);
      return json({ success: true, deleted: data.length });
    }

    return json({ error: "Unknown action: " + action }, 400);
  } catch (e) {
    return json({ error: "Server error: " + (e as Error).message }, 500);
  }
});
