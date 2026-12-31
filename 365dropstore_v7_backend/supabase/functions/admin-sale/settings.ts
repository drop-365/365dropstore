// Checks what the Sale screen sends before it is saved. Pure, so settings.test.mjs can
// run every rule. The table repeats the important ones as constraints.

export type SaleRow = {
  name: string; enabled: boolean; starts_at: string; ends_at: string;
  prepaid_code: string; prepaid_off: number; cod_code: string; cod_off: number;
  scope: "all" | "selected"; product_ids: string[];
};

export const MAX_OFF = 1000;

const time = (v: unknown): number => {
  // A time with no zone would be read as UTC here and as India time on his screen.
  if (typeof v !== "string" || !/(Z|[+-]\d{2}:\d{2})$/.test(v)) return NaN;
  return Date.parse(v);
};

export function parseSale(raw: unknown, now: number): { row?: SaleRow; error?: string } {
  const x = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const bad = (error: string) => ({ error });

  const name = String(x.name ?? "").trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 40) return bad("Give the sale a name, 2 to 40 letters.");
  if (/[<>]/.test(name)) return bad("The sale name can't contain < or >.");

  const code = (v: unknown) => String(v ?? "").trim().toUpperCase();
  const prepaid_code = code(x.prepaid_code), cod_code = code(x.cod_code);
  for (const [label, c] of [["online", prepaid_code], ["COD", cod_code]]) {
    if (!/^[A-Z0-9]{3,20}$/.test(c)) return bad(`The ${label} code needs 3 to 20 letters or numbers, no spaces.`);
  }
  if (prepaid_code === cod_code) return bad("The online code and the COD code must be different.");

  const rupees = (v: unknown) => (v === "" || v === null || v === undefined ? NaN : Number(v));
  const prepaid_off = rupees(x.prepaid_off), cod_off = rupees(x.cod_off);
  for (const [label, n] of [["online", prepaid_off], ["COD", cod_off]] as const) {
    if (!Number.isInteger(n) || n < 0 || n > MAX_OFF) return bad(`Money off for ${label} must be a whole number from 0 to ${MAX_OFF}.`);
  }
  if (!prepaid_off && !cod_off) return bad("Money off is ₹0 for both codes. Enter an amount for at least one.");

  const s = time(x.starts_at), e = time(x.ends_at);
  if (!Number.isFinite(s)) return bad("Pick a start date and time.");
  if (!Number.isFinite(e)) return bad("Pick an end date and time.");
  if (e <= s) return bad("The sale has to end after it starts.");
  if (e - s > 366 * 86400000) return bad("The sale is longer than a year. Check the end date.");
  const enabled = x.enabled === true;
  if (enabled && e <= now) return bad("The end time has already passed. Pick a later one to switch the sale on.");

  const scope = x.scope === "selected" ? "selected" : "all";
  const product_ids = scope === "selected" && Array.isArray(x.product_ids)
    ? [...new Set(x.product_ids.map((v) => String(v).slice(0, 80)).filter(Boolean))].slice(0, 500) : [];
  if (scope === "selected" && !product_ids.length) return bad("Pick at least one jean, or choose all jeans.");

  return { row: { name, enabled, starts_at: new Date(s).toISOString(), ends_at: new Date(e).toISOString(),
    prepaid_code, prepaid_off, cod_code, cod_off, scope, product_ids } };
}

export function saleStatus(r: { enabled: boolean; starts_at: string; ends_at: string }, now: number): "off" | "scheduled" | "live" | "ended" {
  if (now >= Date.parse(r.ends_at)) return "ended";
  if (!r.enabled) return "off";
  return now < Date.parse(r.starts_at) ? "scheduled" : "live";
}

// What the offer has brought in, from the orders that carry its codes.
export function saleResults(orders: any[]) {
  const paid = orders.filter((o) => ["confirmed", "fulfilled"].includes(o.status));
  const sum = (xs: any[], f: (o: any) => number) => xs.reduce((a, o) => a + (Number(f(o)) || 0), 0);
  return {
    orders: paid.length,
    jeans: sum(paid, (o) => sum(o.items ?? [], (i) => i.qty)),
    sales: sum(paid, (o) => o.total),
    given: sum(paid, (o) => o.discount),
    prepaid: paid.filter((o) => o.payment_mode === "prepaid").length,
    cod: paid.filter((o) => o.payment_mode !== "prepaid").length,
    unpaid: orders.filter((o) => o.status === "awaiting_payment").length,
  };
}
