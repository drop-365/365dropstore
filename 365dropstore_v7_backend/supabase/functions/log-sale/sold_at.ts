// When a sale happened, as sent by the admin "Sold on" box or the order editor.
//
// Any past moment is allowed: sales do get logged days or weeks late. Only the
// future is refused, with five minutes of slack for a phone clock running fast.
// The time must carry its zone (the admin sends UTC), so it can't be misread.
//
// Honesty lives in the database, not here: trigger orders_stamps records when
// each order was really logged and when its date, items, amount or customer
// last changed, and the invoice prints those next to the sale date.

const FUTURE_SLACK_MS = 5 * 60 * 1000;
const EARLIEST_MS = Date.UTC(2000, 0, 1); // only catches a mistyped year such as 0202
const ISO_WITH_ZONE = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

// Orders logged by staff (log-sale). Website orders keep their checkout time:
// their Razorpay payment is stamped with it. `source` is set once, at insert,
// and the order editor can't change it (unlike `channel`).
export const OFFLINE_SOURCES: readonly string[] = ["store", "whatsapp", "instagram"];

export function parseSoldAt(raw: unknown, nowMs: number): { iso?: string; error?: string } {
  if (raw === undefined || raw === null || raw === "") return {};
  const s = String(raw).trim();
  const m = ISO_WITH_ZONE.exec(s);
  if (!m) return { error: "Send the sale time as a full date and time" };
  const t = Date.parse(s);
  // Date.parse rolls 31 Feb over into March; refuse a day the calendar doesn't have.
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const real = new Date(Date.UTC(y, mo - 1, d));
  if (Number.isNaN(t) || real.getUTCMonth() !== mo - 1 || real.getUTCDate() !== d) {
    return { error: "That sale date isn't a real date" };
  }
  if (t > nowMs + FUTURE_SLACK_MS) return { error: "The sale date and time can't be in the future" };
  if (t < EARLIEST_MS) return { error: "Check the year of the sale date" };
  return { iso: new Date(t).toISOString() };
}

// Orders whose date can move. Cancelled ones can't: a date changed while an
// order is cancelled wouldn't be stamped, and restoring it would hide the change.
export const LIVE_STATUSES: readonly string[] = ["pending", "confirmed", "fulfilled"];

export function fmtIST(ms: number): string {
  return new Date(ms).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true,
  });
}

type OrderDates = { source?: string | null; status?: string | null; placed_at?: string | null; logged_at?: string | null };

// Why this order can't move to soldIso, or null if it can. A sale can't have
// happened after it was entered; orders logged before the stamps existed
// (logged_at empty) were entered at their original time.
export function redateRefusal(row: OrderDates, soldIso: string): string | null {
  if (!OFFLINE_SOURCES.includes(String(row.source))) return "Website orders keep their checkout time";
  if (row.status === "cancelled") return "This order is cancelled. Restore it before changing its date";
  if (!LIVE_STATUSES.includes(String(row.status))) return "Only live orders can be re-dated";
  const entered = Date.parse(String(row.logged_at || row.placed_at || ""));
  if (!Number.isNaN(entered) && Date.parse(soldIso) > entered + FUTURE_SLACK_MS) {
    return `A sale can't be dated after it was logged (${fmtIST(entered)})`;
  }
  return null;
}
