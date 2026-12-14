import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function hmacVerify(
  secret: string,
  body: string,
  signature: string
): Promise<boolean> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  const computed = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  if (computed.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < computed.length; i++) {
    diff |= computed.charCodeAt(i) ^ signature.charCodeAt(i);
  }
  return diff === 0;
}

function inr(n: number): string {
  return "₹" + Number(n).toLocaleString("en-IN");
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function sendTelegram(text: string): Promise<void> {
  const token = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const chatId = Deno.env.get("TELEGRAM_CHAT_ID");
  if (!token || !chatId) return;
  try {
    const res = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML" }),
      }
    );
    if (!res.ok) console.error("Telegram failed:", await res.text());
    else console.log("Telegram delivered");
  } catch (e) {
    console.error("Telegram error:", e);
  }
}

// ── Order-acceptance email (v24, 2026-12-14) ─────────────────────────
// The customer's first email from us, sent once when payment is captured.
// Carries the tampered-parcel notice in full — founder's instruction is that
// it reaches customers only AFTER the order is placed, never before. The
// dispatch email (admin-orders) repeats the short version days later.
// Same visual shell as the shipped/delivered emails so the three match.
// A failed send never fails the webhook: Razorpay must still get its 200.
function esc(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}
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
const TAMPER_BLOCK = `<div style="margin:18px 0 4px;padding:14px 15px;background:#f7f7f7;border:1px solid #e2e2e2;border-radius:8px;font-size:13px;color:#444;line-height:1.6">
<b style="display:block;color:#111;font-size:13.5px;margin-bottom:7px">Before you accept the parcel — 30 seconds</b>
<p style="margin:0 0 7px">Every 365 Drop parcel leaves us sealed, with our invoice sticker on the packet. When the delivery agent hands it over, look at it first:</p>
<ul style="margin:0 0 7px;padding-left:18px"><li style="margin:2px 0">Is the tape cut, torn, or taped over a second time?</li><li style="margin:2px 0">Is the invoice sticker missing or peeled off?</li><li style="margin:2px 0">Does the packet look opened, re-packed, or lighter than it should?</li></ul>
<p style="margin:0 0 7px"><b style="color:#111">If anything looks off, do not accept it.</b> Tell the agent you are refusing delivery because the seal is broken. The parcel comes straight back to us and we re-ship or refund you in full — you pay nothing.</p>
<p style="margin:0 0 7px">Once a tampered parcel is accepted at the door, we are not able to take responsibility for what is inside it, and we cannot cover the cost.</p>
<p style="margin:0">If you do accept it, please record an unboxing video before opening. That video is what settles any claim, for you and for us.</p>
</div>`;
function confirmedEmail(o: any, paidFallback: number): { subject: string; html: string } {
  const mode = String(o.payment_mode || "prepaid");
  const paidOnline = o.amount_paid_online != null ? Number(o.amount_paid_online) : paidFallback;
  const codDue = Number(o.cod_due) || 0;
  const { goods, fee } = goodsAndFee(o);
  const breakdown = fee > 0
    ? `<br/><span style="font-size:12.5px;color:#8a6d1f">${inr(goods)} for your order + ${inr(fee)} COD charge = ${inr(goods + fee)}, less the ${inr(paidOnline)} you've paid.</span>`
    : "";
  const pay = (mode === "partial_cod" && codDue > 0)
    ? `<div style="margin:14px 0;padding:12px 14px;background:#fff6e5;border:1px solid #f0c36d;border-radius:8px;font-size:14px;color:#6b4e00"><b>${inr(paidOnline)} paid online.</b> Please keep <b>${inr(codDue)}</b> cash ready for the delivery partner.${breakdown}</div>`
    : `<p style="margin:0 0 4px;color:#444;font-size:14px">Paid in full: <b>${inr(o.total || paidOnline)}</b>. Nothing to pay on delivery.</p>`;
  const body = `<p style="margin:0;color:#444;font-size:15px;line-height:1.6">Hi ${esc(firstName(o.customer_name))}, your order <b>${esc(o.order_id)}</b> is confirmed. Thank you — genuinely.</p>
${itemsTable(o.items)}${pay}
<p style="margin:12px 0 0;color:#444;font-size:14px;line-height:1.6">We pack and dispatch within 24 hours, and you'll get the tracking link by email the moment it leaves us. Delivery is usually 3–5 working days, free across India.</p>
${TAMPER_BLOCK}`;
  return { subject: `Order confirmed ✅ (${o.order_id})`, html: shell("Order confirmed!", body) };
}
async function sendEmail(to: string, m: { subject: string; html: string }): Promise<boolean> {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) { console.error("RESEND_API_KEY not set — acceptance email skipped"); return false; }
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "365 Drop Store <orders@365dropstore.com>", to: [to], subject: m.subject, html: m.html }),
    });
    if (!r.ok) { console.error(`Resend said ${r.status}: ${(await r.text()).slice(0, 200)}`); return false; }
    return true;
  } catch (e) {
    console.error("Resend unreachable:", e);
    return false;
  }
}

// Payment breakdown for the Telegram alert — reads straight off the order row
// (payment_mode / amount_paid_online / cod_due) so it never drifts from what
// razorpay-order wrote. Partial COD alerts MUST show the cash still to collect.
function paymentBlock(orderRow: Record<string, unknown>, paymentIdFallback: number): string {
  const total = Number(orderRow.total) || 0;
  const mode = (orderRow.payment_mode as string) || "prepaid";
  const paidOnline = orderRow.amount_paid_online != null
    ? Number(orderRow.amount_paid_online)
    : paymentIdFallback;
  const codDue = Number(orderRow.cod_due) || 0;

  if (mode === "partial_cod" && codDue > 0) {
    return (
      `<b>Payment mode:</b> Partial COD\n` +
      `<b>Paid online now:</b> ${inr(paidOnline)}\n` +
      `⚠️ <b>COLLECT AT DELIVERY:</b> ${inr(codDue)}`
    );
  }
  if (mode === "cod") {
    return (
      `<b>Payment mode:</b> Cash on Delivery\n` +
      `⚠️ <b>COLLECT AT DELIVERY:</b> ${inr(total)}`
    );
  }
  return `<b>Payment mode:</b> Prepaid\n<b>Amount:</b> ${inr(paidOnline)}`;
}

// v17: short, stable failure reason saved on the order ("why didn't they pay?")
function failReason(p: Record<string, unknown>): string {
  const r = String(p.error_reason || "").trim();
  const d = String(p.error_description || "").trim();
  return (r && d ? `${r}: ${d}` : r || d || "unknown").slice(0, 200);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS")
    return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const rawBody = await req.text();
    const signature = req.headers.get("x-razorpay-signature") || "";
    if (!signature) return json({ error: "Missing signature" }, 401);

    const webhookSecret = Deno.env.get("RAZORPAY_WEBHOOK_SECRET");
    if (!webhookSecret) {
      console.error("RAZORPAY_WEBHOOK_SECRET not set");
      return json({ error: "Server misconfigured" }, 500);
    }

    const valid = await hmacVerify(webhookSecret, rawBody, signature);
    if (!valid) {
      console.error("Webhook signature mismatch");
      return json({ error: "Invalid signature" }, 401);
    }

    const event = JSON.parse(rawBody);
    const eventType = event?.event;
    const payment = event?.payload?.payment?.entity;
    if (!payment) return json({ error: "No payment entity" }, 400);

    console.log(
      `Webhook: ${eventType} | pay: ${payment.id} | rzp_order: ${payment.order_id}`
    );

    if (eventType !== "payment.captured" && eventType !== "payment.failed") {
      return json({ ok: true, skipped: eventType });
    }

    if (!payment.order_id) {
      console.error(`Payment ${payment.id} has no order_id — not from our checkout flow, nothing to reconcile`);
      await sendTelegram(
        `ℹ️ <b>Payment with no linked order</b>\n\n` +
          `<b>Payment:</b> ${payment.id}\n` +
          `<b>Amount:</b> ${inr(payment.amount / 100)}\n` +
          `<b>Status:</b> ${eventType}\n\n` +
          `This wasn't created through the site checkout (no Razorpay order attached) — check the Razorpay Dashboard if unexpected.`
      );
      return json({ ok: true, skipped: "no_order_id" });
    }

    const keyId = Deno.env.get("RAZORPAY_KEY_ID")!;
    const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET")!;
    const auth = btoa(`${keyId}:${keySecret}`);

    const orderRes = await fetch(
      `https://api.razorpay.com/v1/orders/${payment.order_id}`,
      { headers: { Authorization: `Basic ${auth}` } }
    );
    if (!orderRes.ok) {
      console.error(`Failed to fetch Razorpay order: ${orderRes.status}`);
      return json({ error: "Could not fetch Razorpay order" }, 500);
    }
    const rzpOrder = await orderRes.json();
    const dsOrderId = rzpOrder.receipt;
    if (!dsOrderId) {
      console.error(`No receipt on Razorpay order ${payment.order_id}`);
      return json({ error: "No receipt" }, 400);
    }

    const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")!);
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      secretKeys["default"]
    );

    const MAX_RETRIES = 3;
    const RETRY_DELAY = 8000;
    let orderRow = null;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      const { data } = await supabase
        .from("orders")
        .select("*")
        .eq("order_id", dsOrderId);

      if (data && data.length > 0) {
        orderRow = data[0];
        console.log(`Order ${dsOrderId} found on attempt ${attempt}`);
        break;
      }

      if (attempt < MAX_RETRIES) {
        console.log(
          `Order ${dsOrderId} not found (attempt ${attempt}/${MAX_RETRIES}), waiting ${RETRY_DELAY / 1000}s...`
        );
        await sleep(RETRY_DELAY);
      } else {
        console.error(
          `Order ${dsOrderId} not found after ${MAX_RETRIES} attempts`
        );
      }
    }

    // ── payment.failed ──────────────────────────────────────────
    // v17: a failed attempt does NOT end the order. The customer can retry,
    // switch to Partial COD, or be won back on WhatsApp — so the order stays
    // "awaiting_payment" (and therefore in the admin recovery list) and we
    // just record WHY it failed. Only a still-unpaid order is touched: a late
    // "failed" event for an order that was since paid is ignored.
    if (eventType === "payment.failed") {
      if (!orderRow) return json({ ok: true, skipped: "failed_no_order" });
      if (!["awaiting_payment", "failed", "pending"].includes(orderRow.status as string)) {
        return json({ ok: true, skipped: "failed_but_order_already_" + orderRow.status });
      }
      const reason = failReason(payment);
      const firstFailure = !orderRow.pay_fail_at;
      const { error } = await supabase.from("orders").update({
        status: "awaiting_payment",
        pay_fail_reason: reason,
        pay_fail_at: new Date().toISOString(),
        pay_fail_count: (Number(orderRow.pay_fail_count) || 0) + 1,
      }).eq("order_id", dsOrderId);
      if (error) {
        console.error(`Failure-reason update failed: ${error.message}`);
        return json({ error: "Database update failed" }, 500);
      }
      if (firstFailure) {
        await sendTelegram(
          `❌ <b>PAYMENT FAILED</b>\n\n` +
            `<b>Order:</b> ${dsOrderId}\n` +
            `<b>Customer:</b> ${orderRow.customer_name || "—"} (${orderRow.phone || "—"})\n` +
            `<b>Reason:</b> ${reason}\n\n` +
            `They were shown retry / pay-on-delivery / WhatsApp options. If they don't come back, they'll be in Admin → Win back abandoned checkouts.`
        );
      }
      return json({ ok: true, order_id: dsOrderId, recorded_failure: reason });
    }

    // ── payment.captured ───────────────────────────────────────
    const newStatus = "confirmed";
    let didUpdate = false;
    let emailed: string | null = null;
    if (orderRow) {
      if (orderRow.status !== newStatus) {
        const updateData: Record<string, string> = { status: newStatus, payment_id: payment.id };
        const { error } = await supabase
          .from("orders")
          .update(updateData)
          .eq("order_id", dsOrderId);

        if (error) {
          console.error(`Update failed: ${error.message}`);
          return json({ error: "Database update failed" }, 500);
        }
        console.log(`Order ${dsOrderId} updated to ${newStatus}`);
        didUpdate = true;
      } else {
        console.log(
          `Order ${dsOrderId} already ${newStatus} — skipping notifications (duplicate webhook)`
        );
      }

      if (didUpdate) {
        const items = (orderRow.items || []) as Array<{
          name?: string;
          size?: string;
          color?: string;
          qty?: number;
          price?: number;
        }>;
        const itemLines = items
          .map(
            (i) =>
              `  • ${i.name || "Item"} (${i.size || "-"}, ${i.color || "-"}) ×${i.qty || 1} — ${inr((i.price || 0) * (i.qty || 1))}`
          )
          .join("\n");

        const retried = Number(orderRow.pay_fail_count) || 0;
        const msg =
          `🛒 <b>NEW ORDER — 365 Drop Store</b>\n` +
          `\n` +
          `<b>Order:</b> ${dsOrderId}\n` +
          `<b>Status:</b> ✅ Confirmed${retried ? ` (paid after ${retried} failed attempt${retried > 1 ? "s" : ""})` : ""}\n` +
          `${paymentBlock(orderRow, payment.amount / 100)}\n` +
          `<i>Payment ID: ${payment.id}</i>\n` +
          `\n` +
          `<b>Customer:</b> ${orderRow.customer_name || "—"}\n` +
          `<b>Phone:</b> ${orderRow.phone || "—"}\n` +
          `<b>Email:</b> ${orderRow.email || "not provided"}\n` +
          `<b>Address:</b> ${orderRow.address || "—"} — ${orderRow.pincode || ""}\n` +
          `\n` +
          `<b>Items:</b>\n${itemLines}\n` +
          `\n` +
          `<b>Order value:</b> ${inr(orderRow.total || 0)}\n` +
          `\n` +
          `📦 Pack and ship this order!`;

        await sendTelegram(msg);

        // Customer's order-acceptance email. Sent once (confirmed_notified_at),
        // never for walk-ins, never without an email on the order. Wrapped so a
        // Resend outage can't stop Razorpay getting its 200 — a webhook that
        // errors here would be retried and could double-charge our own logic.
        try {
          if (!orderRow.confirmed_notified_at && orderRow.channel !== "walkin" && orderRow.email) {
            const ok = await sendEmail(orderRow.email, confirmedEmail(orderRow, payment.amount / 100));
            if (ok) {
              emailed = orderRow.email;
              await supabase.from("orders")
                .update({ confirmed_notified_at: new Date().toISOString() })
                .eq("order_id", dsOrderId);
              console.log(`Acceptance email sent for ${dsOrderId}`);
            } else {
              console.error(`Acceptance email FAILED for ${dsOrderId} — order is still confirmed`);
            }
          }
        } catch (e) {
          console.error("Acceptance email threw:", e);
        }
      }
    } else {
      console.error(`Sending fallback Telegram — order ${dsOrderId} missing`);
      await sendTelegram(
        `⚠️ <b>PAYMENT RECEIVED — ORDER NOT FOUND</b>\n\n` +
          `<b>Payment:</b> ${payment.id}\n` +
          `<b>Amount:</b> ${inr(payment.amount / 100)}\n` +
          `<b>Internal ID:</b> ${dsOrderId}\n\n` +
          `Order row missing in Supabase. Check admin panel.`
      );
    }

    return json({ ok: true, order_id: dsOrderId, status: newStatus, emailed });
  } catch (e) {
    console.error("Webhook error:", e);
    return json({ error: String(e) }, 500);
  }
});
