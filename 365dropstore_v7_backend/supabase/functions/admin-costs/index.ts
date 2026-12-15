// Supabase Edge Function: admin-costs
//
// Cost entry + P&L read for the admin panel. Auth and IP rate limiting are
// copied from admin-settings so this behaves exactly like the other admin
// functions. Nothing here is reachable from the storefront: every table it
// touches is RLS-enabled with no policies (service role only).
//
// Actions
//   pnl               -> monthly P&L rows + settings + totals + coverage
//   productCosts      -> products with their current cost + units sold
//   saveProductCosts  -> bulk upsert of buying prices (one batch per product)
//   orderCostRows     -> paid orders with their cost row, for shipping entry
//   saveOrderCosts    -> bulk upsert of per-order shipping / COD / packaging
//   saveSettings      -> GST + Razorpay rates + the no-running-costs confirmation
//   saveReturn / deleteReturn / returnsForOrders (returns + losses per order)
//   saveLoss   / deleteLoss  (loss = goods + delivery + packaging, plus a remedy)
//   saveOpex   / deleteOpex
//   saveCourierRate / deleteCourierRate

import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SECRET_KEYS = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")!);
const SERVICE_ROLE_KEY = SECRET_KEYS["default"];

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

async function sha256(s: string): Promise<string> {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join("");
}

// Money from a text input. Blank returns null, so "not entered" stays null
// and never silently becomes 0.
function money(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().replace(/[, ₹]/g, "");
  if (s === "") return null;
  const n = Number(s);
  if (!isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

function intOrNull(v: unknown): number | null {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = parseInt(String(v), 10);
  return isFinite(n) && n >= 0 ? n : null;
}

function cleanDate(v: unknown, fallback: string): string {
  const s = String(v ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : fallback;
}

function str(v: unknown, max = 300): string | null {
  const s = String(v ?? "").trim();
  return s === "" ? null : s.slice(0, max);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json();
    const { password, action } = body;
    if (!password || !action) return json({ error: "Missing password or action" }, 400);

    const sb = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

    // --- Rate limiting: max 8 failed password attempts per IP per 15 min ---
    const clientIp = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
      || req.headers.get("x-real-ip") || "unknown";
    const fifteenMinAgo = new Date(Date.now() - 15 * 60000).toISOString();
    const { count: recentFailures } = await sb
      .from("admin_auth_failures")
      .select("*", { count: "exact", head: true })
      .eq("ip", clientIp)
      .gte("attempted_at", fifteenMinAgo);
    if ((recentFailures || 0) >= 8) {
      return json({ error: "Too many failed attempts. Try again in 15 minutes." }, 429);
    }

    const { data: settings, error: settingsErr } = await sb
      .from("admin_settings").select("password_hash").eq("id", 1).single();
    if (settingsErr || !settings) return json({ error: "Could not verify credentials" }, 500);

    if ((await sha256(password)) !== settings.password_hash) {
      await sb.from("admin_auth_failures").insert({ ip: clientIp });
      return json({ error: "Incorrect password" }, 401);
    }
    // --- authenticated past this point ---

    switch (action) {
      /* ---------------- read: the whole P&L ---------------- */
      case "pnl": {
        const [cfg, monthly, ret, loss, opex, rates, lines] = await Promise.all([
          sb.from("finance_settings").select("*").eq("id", 1).single(),
          sb.from("pnl_monthly").select("*"),
          sb.from("order_returns").select("*").order("initiated_on", { ascending: false }),
          sb.from("business_losses").select("*").order("occurred_on", { ascending: false }),
          sb.from("operating_costs").select("*").order("month", { ascending: false }),
          sb.from("courier_rates").select("*").order("effective_from", { ascending: false }),
          sb.from("pnl_orders").select(
            "order_id,order_date,channel,payment_mode,courier,gmv,units,units_costed,cogs_known," +
            "was_shipped,shipping_cost,cod_remit_fee,packaging_cost,payment_fee," +
            "cod_charge_collected,total_mismatch,output_gst,is_ncr",
          ),
        ]);
        if (monthly.error) return json({ error: monthly.error.message }, 500);

        const o = lines.data || [];
        const coverage = {
          orders: o.length,
          units: o.reduce((a, r) => a + Number(r.units || 0), 0),
          units_costed: o.reduce((a, r) => a + Number(r.units_costed || 0), 0),
          orders_shipped: o.filter((r) => r.was_shipped).length,
          orders_shipping_entered: o.filter((r) => r.shipping_cost !== null).length,
          orders_payment_fee_known: o.filter((r) => r.payment_fee !== null).length,
          orders_total_mismatch: o.filter((r) => r.total_mismatch).length,
        };

        const { count: costBatches } = await sb
          .from("product_costs").select("*", { count: "exact", head: true });

        return json({
          settings: cfg.data || null,
          monthly: monthly.data || [],
          orders: o,
          returns: ret.data || [],
          losses: loss.data || [],
          opex: opex.data || [],
          courier_rates: rates.data || [],
          coverage,
          cost_batches: costBatches || 0,
          generated_at: new Date().toISOString(),
        });
      }

      /* ---------------- read: products for bulk cost entry ---------------- */
      case "productCosts": {
        const { data: prods, error } = await sb
          .from("products")
          .select("id,name,category,fit,price,offer_price,display_order")
          .order("display_order", { ascending: true, nullsFirst: false });
        if (error) return json({ error: error.message }, 500);

        const { data: costs } = await sb
          .from("product_costs").select("*").order("effective_from", { ascending: false });

        // Units sold per product, so he can enter the movers first.
        const { data: sold } = await sb
          .from("pnl_order_lines").select("matched_pid,item_name,qty");
        const soldByPid: Record<string, number> = {};
        const soldByName: Record<string, number> = {};
        for (const r of sold || []) {
          const q = Number(r.qty || 0);
          if (r.matched_pid) soldByPid[r.matched_pid] = (soldByPid[r.matched_pid] || 0) + q;
          const nm = String(r.item_name || "").trim().toLowerCase();
          if (nm) soldByName[nm] = (soldByName[nm] || 0) + q;
        }

        const byPid: Record<string, any[]> = {};
        const nameOnly: any[] = [];
        for (const c of costs || []) {
          if (c.product_id) (byPid[c.product_id] = byPid[c.product_id] || []).push(c);
          else nameOnly.push(c);
        }

        return json({
          products: (prods || []).map((p) => ({
            ...p,
            units_sold: soldByPid[p.id] ?? soldByName[String(p.name || "").trim().toLowerCase()] ?? 0,
            batches: byPid[p.id] || [],
            current_cost: (byPid[p.id] || [])[0]?.unit_cost ?? null,
          })),
          name_only_batches: nameOnly,
        });
      }

      /* ---------------- write: bulk buying prices ---------------- */
      case "saveProductCosts": {
        const rows = Array.isArray(body.rows) ? body.rows : [];
        if (!rows.length) return json({ error: "No rows" }, 400);
        if (rows.length > 500) return json({ error: "Too many rows" }, 400);

        const today = new Date().toISOString().slice(0, 10);
        const out: any[] = [];
        for (const r of rows) {
          const cost = money(r.unit_cost);
          if (cost === null) continue;              // blank = leave untouched
          if (!r.product_id && !r.product_name) continue;
          out.push({
            product_id: str(r.product_id, 80),
            product_name: str(r.product_name, 200),
            unit_cost: cost,
            effective_from: cleanDate(r.effective_from, today),
            qty_purchased: intOrNull(r.qty_purchased),
            supplier: str(r.supplier, 120),
            batch_ref: str(r.batch_ref, 80),
            gst_input_pct: money(r.gst_input_pct),
            note: str(r.note, 300),
          });
        }
        if (!out.length) return json({ error: "Nothing to save - every buying price was blank" }, 400);

        // Replace same-day batches for the same product, so saving twice in a
        // day corrects the figure instead of stacking duplicates.
        for (const row of out) {
          let del = sb.from("product_costs").delete().eq("effective_from", row.effective_from);
          del = row.product_id
            ? del.eq("product_id", row.product_id)
            : del.is("product_id", null).eq("product_name", row.product_name);
          await del;
        }
        const { error } = await sb.from("product_costs").insert(out);
        if (error) return json({ error: error.message }, 500);
        return json({ success: true, saved: out.length });
      }

      /* ---------------- read: orders for shipping entry ---------------- */
      case "orderCostRows": {
        const { data, error } = await sb
          .from("pnl_orders")
          .select("order_id,order_date,channel,payment_mode,gmv,units,courier,shipping_cost,cod_remit_fee,packaging_cost,payment_fee,was_shipped,is_ncr")
          .order("order_date", { ascending: false });
        if (error) return json({ error: error.message }, 500);
        return json({ rows: data || [] });
      }

      /* ---------------- write: bulk per-order costs ---------------- */
      case "saveOrderCosts": {
        const rows = Array.isArray(body.rows) ? body.rows : [];
        if (!rows.length) return json({ error: "No rows" }, 400);
        if (rows.length > 1000) return json({ error: "Too many rows" }, 400);

        const out: any[] = [];
        for (const r of rows) {
          const id = str(r.order_id, 80);
          if (!id) continue;
          const ship = money(r.shipping_cost);
          const cod = money(r.cod_remit_fee);
          const pack = money(r.packaging_cost);
          const courier = str(r.courier, 60);
          if (ship === null && cod === null && pack === null && !courier) continue;
          const row: any = { order_id: id, updated_at: new Date().toISOString() };
          if (ship !== null) row.shipping_cost = ship;
          if (cod !== null) row.cod_remit_fee = cod;
          if (pack !== null) row.packaging_cost = pack;
          if (courier) row.courier = courier;
          out.push(row);
        }
        if (!out.length) return json({ error: "Nothing to save - every field was blank" }, 400);

        // Upsert without clobbering payment_fee, which came from Razorpay.
        const { error } = await sb.from("order_costs")
          .upsert(out, { onConflict: "order_id", ignoreDuplicates: false });
        if (error) return json({ error: error.message }, 500);
        return json({ success: true, saved: out.length });
      }

      /* ---------------- write: settings ---------------- */
      case "saveSettings": {
        const p: any = { updated_at: new Date().toISOString() };
        for (const f of ["gst_low_pct", "gst_high_pct", "gst_threshold", "razorpay_fee_pct", "default_packaging_cost"]) {
          const v = money(body[f]);
          if (v !== null) p[f] = v;
        }
        if (typeof body.gst_registered === "boolean") p.gst_registered = body.gst_registered;
        if (typeof body.gst_charged_on_invoice === "boolean") p.gst_charged_on_invoice = body.gst_charged_on_invoice;
        // "I have no running costs" is a statement he makes, never something
        // inferred from an empty table. Stamp the date so a stale one shows.
        if (typeof body.opex_nil_confirmed === "boolean") {
          p.opex_nil_confirmed = body.opex_nil_confirmed;
          p.opex_nil_confirmed_on = body.opex_nil_confirmed
            ? new Date().toISOString().slice(0, 10)
            : null;
          if (!body.opex_nil_confirmed) p.opex_nil_note = null;
        }
        if (body.opex_nil_note !== undefined) p.opex_nil_note = str(body.opex_nil_note, 300);
        const { error } = await sb.from("finance_settings").update(p).eq("id", 1);
        if (error) return json({ error: error.message }, 500);
        return json({ success: true });
      }

      /* ---------------- write: returns ---------------- */
      case "saveReturn": {
        const kind = ["return", "rto", "exchange", "refused"].includes(body.kind) ? body.kind : "return";
        const row: any = {
          order_id: str(body.order_id, 80),
          kind,
          units: intOrNull(body.units) || 1,
          initiated_on: cleanDate(body.initiated_on, new Date().toISOString().slice(0, 10)),
          resolved_on: /^\d{4}-\d{2}-\d{2}$/.test(String(body.resolved_on || "")) ? body.resolved_on : null,
          reason: str(body.reason, 200),
          refund_amount: money(body.refund_amount) ?? 0,
          return_shipping_cost: money(body.return_shipping_cost),
          fee_charged: money(body.fee_charged) ?? 0,
          restocked: body.restocked === true,
          note: str(body.note, 300),

          // What came BACK. Copied off the order's own items by the panel, so
          // a return always names the jeans it is about, not just "1 item".
          item_name: str(body.item_name, 200),
          item_pid:  str(body.item_pid, 80),
          item_size: str(body.item_size, 40),
          // What the pair coming back cost US. Credited against the P&L only
          // when restocked: one pair in, one pair out, so on an exchange the
          // two buying prices cancel and the real cost is the couriers, the
          // packaging and whatever was refunded, less the exchange fee.
          item_cost_goods: money(body.item_cost_goods),

          // What went OUT in its place. All null on a plain return: nothing
          // was sent, and that is a different state from "sent, cost unknown".
          out_item_name: str(body.out_item_name, 200),
          out_item_pid:  str(body.out_item_pid, 80),
          out_item_size: str(body.out_item_size, 40),
          out_cost_goods:     money(body.out_cost_goods),
          out_shipping_cost:  money(body.out_shipping_cost),
          out_packaging_cost: money(body.out_packaging_cost),
        };
        const RESOLUTIONS = ["refund", "replacement", "credit", "none", "rejected"];
        row.resolution = RESOLUTIONS.includes(body.resolution) ? body.resolution : null;

        // An exchange that names nothing going out is a half-filled record:
        // refuse it rather than let it read as a free swap later.
        if (kind === "exchange" && !row.out_item_name) {
          return json({ error: "An exchange needs the item going back out. Pick it from the catalogue." }, 400);
        }
        // Where the return has got to. The DB also constrains this.
        const STATES = ["requested", "picked_up", "received", "refunded", "closed", "rejected"];
        if (STATES.includes(body.status)) row.status = body.status;
        else if (!body.id) row.status = "requested";

        // return_id is generated by the DB, so never accept one from the client.
        delete row.return_id;

        const q = body.id
          ? await sb.from("order_returns").update(row).eq("id", body.id)
              .select("id,return_id,status").maybeSingle()
          : await sb.from("order_returns").insert(row)
              .select("id,return_id,status").maybeSingle();
        if (q.error) return json({ error: q.error.message }, 500);
        // Hand the new RT- id straight back so the card can show it at once.
        return json({ success: true, row: q.data || null });
      }
      // Returns for the orders currently on screen, so the Orders tab can show
      // them on the card without pulling the whole returns table.
      case "returnsForOrders": {
        const ids = Array.isArray(body.order_ids)
          ? body.order_ids.filter((x: unknown) => typeof x === "string").slice(0, 300)
          : [];
        if (!ids.length) return json({ success: true, returns: [] });
        const [ret, loss] = await Promise.all([
          sb.from("order_returns").select("*").in("order_id", ids)
            .order("created_at", { ascending: false }),
          // Fraud and write-offs hang off the order too, so the card can show
          // both without a second round trip.
          sb.from("business_losses").select("*").in("order_id", ids)
            .order("occurred_on", { ascending: false }),
        ]);
        if (ret.error) return json({ error: ret.error.message }, 500);
        return json({ success: true, returns: ret.data || [], losses: loss.data || [] });
      }
      case "deleteReturn": {
        const { error } = await sb.from("order_returns").delete().eq("id", body.id);
        if (error) return json({ error: error.message }, 500);
        return json({ success: true });
      }

      /* ---------------- write: losses ---------------- */
      case "saveLoss": {
        const cats = ["fraud", "theft", "damage", "courier_lost", "write_off", "other"];

        // A loss on a parcel is three things we already paid for: the jeans,
        // the courier leg that carried it, and the packaging. The panel sends
        // the parts; the total is only COMPUTED when every part is a real
        // entered figure. A missing part is never treated as zero — it is
        // refused, and the founder is told which one is missing.
        const goods = money(body.cost_goods);
        const deliv = money(body.cost_delivery);
        const pack  = money(body.cost_packaging);
        const typed = money(body.amount);

        let amount: number;
        let computed = false;
        if (typed !== null) {
          amount = typed;                       // he typed the figure himself
        } else if (goods !== null && deliv !== null && pack !== null) {
          amount = Math.round((goods + deliv + pack) * 100) / 100;
          computed = true;
        } else {
          const missing = [
            goods === null ? "the buying price of the item" : null,
            deliv === null ? "the delivery charge" : null,
            pack  === null ? "the packaging cost" : null,
          ].filter(Boolean);
          return json({
            error: "Can't total this loss — " + missing.join(" and ") +
                   " is not entered. Enter it, or type the loss amount yourself.",
          }, 400);
        }

        const REMEDIES = ["reship", "refund", "none"];
        const remedy = REMEDIES.includes(body.remedy) ? body.remedy : null;

        const row: any = {
          occurred_on: cleanDate(body.occurred_on, new Date().toISOString().slice(0, 10)),
          category: cats.includes(body.category) ? body.category : "other",
          amount,
          amount_is_computed: computed,
          cost_goods: goods,
          cost_delivery: deliv,
          cost_packaging: pack,
          order_id: str(body.order_id, 80),
          note: str(body.note, 300),

          item_name: str(body.item_name, 200),
          item_pid:  str(body.item_pid, 80),
          item_size: str(body.item_size, 40),

          // What we did for the customer afterwards, and what THAT cost.
          // Kept apart from the loss itself so the P&L can show both.
          remedy,
          remedy_refund: remedy === "refund" ? money(body.remedy_refund) : null,
          out_item_name: remedy === "reship" ? str(body.out_item_name, 200) : null,
          out_item_pid:  remedy === "reship" ? str(body.out_item_pid, 80) : null,
          out_item_size: remedy === "reship" ? str(body.out_item_size, 40) : null,
          out_cost_goods:     remedy === "reship" ? money(body.out_cost_goods) : null,
          out_shipping_cost:  remedy === "reship" ? money(body.out_shipping_cost) : null,
          out_packaging_cost: remedy === "reship" ? money(body.out_packaging_cost) : null,
        };
        if (remedy === "reship" && !row.out_item_name) {
          return json({ error: "Reshipping needs the item you are sending. Pick it from the catalogue." }, 400);
        }
        if (remedy === "refund" && row.remedy_refund === null) {
          return json({ error: "How much did you refund? Enter it, or pick a different remedy." }, 400);
        }
        const q = body.id
          ? await sb.from("business_losses").update(row).eq("id", body.id)
          : await sb.from("business_losses").insert(row);
        if (q.error) return json({ error: q.error.message }, 500);
        return json({ success: true });
      }
      case "deleteLoss": {
        const { error } = await sb.from("business_losses").delete().eq("id", body.id);
        if (error) return json({ error: error.message }, 500);
        return json({ success: true });
      }

      /* ---------------- write: operating costs ---------------- */
      case "saveOpex": {
        const amount = money(body.amount);
        if (amount === null) return json({ error: "Amount is required" }, 400);
        const cats = ["rent", "salary", "marketing", "packaging", "software", "transport", "payment_fees", "other"];
        const month = cleanDate(body.month, new Date().toISOString().slice(0, 10)).slice(0, 8) + "01";
        const row: any = {
          month,
          category: cats.includes(body.category) ? body.category : "other",
          amount,
          note: str(body.note, 300),
        };
        const q = body.id
          ? await sb.from("operating_costs").update(row).eq("id", body.id)
          : await sb.from("operating_costs").insert(row);
        if (q.error) return json({ error: q.error.message }, 500);
        return json({ success: true });
      }
      case "deleteOpex": {
        const { error } = await sb.from("operating_costs").delete().eq("id", body.id);
        if (error) return json({ error: error.message }, 500);
        return json({ success: true });
      }

      /* ---------------- write: courier rate card ---------------- */
      case "saveCourierRate": {
        const base = money(body.base_cost);
        if (base === null) return json({ error: "Base cost is required" }, 400);
        const row: any = {
          courier: str(body.courier, 60) || "Other",
          zone: ["ncr", "rest", "all"].includes(body.zone) ? body.zone : "all",
          base_cost: base,
          cod_fee_flat: money(body.cod_fee_flat) ?? 0,
          cod_fee_pct: money(body.cod_fee_pct) ?? 0,
          effective_from: cleanDate(body.effective_from, new Date().toISOString().slice(0, 10)),
          note: str(body.note, 300),
        };
        const q = body.id
          ? await sb.from("courier_rates").update(row).eq("id", body.id)
          : await sb.from("courier_rates").insert(row);
        if (q.error) return json({ error: q.error.message }, 500);
        return json({ success: true });
      }
      case "deleteCourierRate": {
        const { error } = await sb.from("courier_rates").delete().eq("id", body.id);
        if (error) return json({ error: error.message }, 500);
        return json({ success: true });
      }

      default:
        return json({ error: "Unknown action: " + action }, 400);
    }
  } catch (err) {
    return json({ error: "Server error: " + (err as Error).message }, 500);
  }
});
