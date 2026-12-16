# Admin panel redesign — design

**Date:** 2026-12-16
**For:** Abu Fazal, 365 Drop Store
**Status:** awaiting approval

---

## 1. Intent, and why

The admin panel has grown to **20 tabs in one flat row**, 4,263 lines of JavaScript and
459 KB served in one page. The founder's words: *"admin page is too messy."*

The mess is not styling. It is that **nothing is ranked**. The three screens he lives in
(Orders, P&L, Low Stock) sit at the same level as the twelve he touches twice a year
(FAQ, Size Guide, Sequence, Hero Grid, Vault Content…). Every visit starts with a hunt.

He opens the panel to **answer questions about his business**. The redesign should let him
answer them without hunting, and should tell him what needs attention before he asks.

---

## 2. Goals

- **Rank the screens.** Daily work first, rare setup last.
- **Lead with what needs him now**, not with a grid of numbers he has to interpret.
- **Show the money as pictures**, where he currently reads tables.
- **Answer plain questions** about his own data, in English or Hinglish.
- **Cost nothing to run.** His instruction, and a hard constraint, not a preference.
- Work on a phone as well as a laptop.

## 3. Non-goals

- Rewriting the 20 existing screens. They work. This is about getting to them.
- Changing any customer-facing page. Nothing here touches the storefront.
- Touching the returns/loss loop, the P&L maths or the honesty rules shipped 15 Dec.
- A mobile app, a separate domain, or a framework. It stays one static page.

## 4. Anti-goals — what would make this a failure even if it worked

- **Any figure on screen that nobody can trace.** The whole of 15 Dec went into making
  sure a profit number never rests on a figure nobody entered. A redesign that shows a
  confident number from a guess undoes more than it adds.
- **A fourth place to look.** If "Today" becomes another tab he scrolls past, it failed.
- **Anything that costs per use**, including a free tier that could later start charging.
- Hiding a screen so well he cannot find it. Fewer doors, not fewer rooms.

---

## 5. Constraints

| Constraint | Consequence for this design |
|---|---|
| **Costs nothing to run** (his instruction) | No paid model, and no free tier that could start charging. |
| **His business figures are private** | Nothing is sent to a third party. This also rules out free LLM tiers, which are free in money but not in privacy. |
| **He uses a phone** | Chrome's on-device model needs 22 GB free disk and a desktop GPU, and does not run on Android or iOS at all. Browser-local AI is out. |
| **Netlify builds cost ~15 credits** | One PR, one publish, at the end. Nothing lands in pieces. |
| **Publishing is his to do** | The work can be merged but goes live only when he says. |
| **`#ap *{color:inherit}`, four themes** | Every new surface is opaque and scoped under `#ap`, swept in all four themes before it ships. |
| **Only 3 of 22 edge functions are in the repo** | Read the deployed function before changing one. |

---

## 6. Approaches considered

### For the navigation

**A. Restyle the 20 tabs** — group them visually, shrink them, add icons.
Cheapest, lowest risk. Rejected: it ranks nothing. Twenty things styled nicely are still
twenty things, and the hunt remains.

**B. Rewrite the panel as a proper app** (router, components, build step).
Clean result. Rejected: a 4,263-line rewrite with no tests, on a live business tool, for a
problem that is about ordering rather than architecture. Enormous risk for the actual gain.

**C. New navigation wrapping the existing screens — RECOMMENDED, and what this doc
specifies.** The 20 `.apsec` sections stay **exactly as they are, untouched**. Only the nav
changes: five doors, each showing a group of the existing sections. "Today" and the charts
are then added as new sections alongside.

Why C: it gets the whole usability win while touching almost no working code. If a door is
wrong, moving a screen is a one-line change. Nothing that works today can break.

### For the AI

**D. A paid model** (Claude, GPT) behind an edge function. Rejected outright: costs money.

**E. A free-tier model** (Gemini Flash, Groq). Free in money. Rejected: his revenue,
margins and customer data would go to a third party's servers, his global rules say to keep
that private, and a free tier is one pricing change away from being a paid one.

**F. A browser-local model** (Chrome Prompt API / WebLLM). Free and private.
Rejected on facts: the Chrome API needs **22 GB of free disk and a desktop GPU or 16 GB
RAM**, and **does not run on Android or iOS**. It would not work on his phone.

**G. Rules and pattern-matching over his own data — RECOMMENDED.** No model at all. The
intelligence is in what it notices and what it chooses to show him.

Why G, beyond cost: **it cannot invent a number.** Every answer is computed from a row in
his own backend and shows the figures it used. Given that the last three sessions went into
making this dashboard refuse to state a profit it cannot justify, a component that
confidently makes up ₹ figures would be the most damaging thing that could be added to it.

Its honest limit, stated plainly: **it only answers what it has been taught.** When it does
not understand a question it says so and offers the nearest thing it does know. It never
guesses.

---

## 7. The design

### 7.1 Five doors, not twenty tabs

> He approved "four doors". I am proposing **five**, and this is my call, not his: Orders
> is the most-used screen in the panel, and burying a 290-row list inside "Today" would
> make the most common job harder, not easier. Say the word and it folds back in.

```
┌──────────────────────────────────────────────────────────────┐
│  365 ADMIN      Today   Orders   Money   Catalogue   Site  ⚙ │
└──────────────────────────────────────────────────────────────┘
```

| Door | Holds (existing sections, unchanged) |
|---|---|
| **Today** | *new* — replaces the Dashboard tab |
| **Orders** | Orders · Customer Lifeline |
| **Money** | P&L · Payments |
| **Catalogue** | Products · Add/Edit · Low Stock · Fits Manager · Sequence · Vault Content |
| **Site** | Edit Site · FAQ · Size Guide · Live Banner · Hero Grid · Story Updates · Star Wall · Reviews |
| **⚙** | Settings — a gear, not a door |

All 20 accounted for. Within a door holding more than one screen, a small sub-nav. On a
phone the five doors become a bottom bar.

### 7.2 Today — the landing screen

Not a grid of numbers. **A list of things to act on**, each a button to the thing itself.

```
Today                                     Tuesday 16 Dec

  ⚠  10 orders were shipped over a week ago and
     never closed out                                → Orders
  ⚠  2 orders' totals do not match what is in them    → P&L
  ⚠  16 products are down to one size                → Low Stock
  ◆  302 checkouts never got paid, ₹3,96,066 between
     them                                            → Orders
                                                 ─────────────
  This week      ₹24,180 GMV · 18 orders · 21 units
  vs last week   +12%        +3         +4
```

*(Every count above was read from the backend on 16 Dec and is real. The week
tiles are layout placeholders. Two watchers are silent today and so are absent:
no return has been open over a week, and — corrected — **all 88 products now
have a buying price**, so the gap this dashboard was built to expose has closed.
Only 1 order still has incomplete cost of goods.)*

Each line is a **watcher**: a rule over his data that appears only when it is true. A quiet
day shows a short list. That is the signal.

The watchers for v1 — each a real condition already visible in the backend:

1. Orders shipped but never marked delivered
2. Products down to their last size
3. Returns open longer than 7 days
4. Orders where the total does not match the line items
5. Money sitting in abandoned checkouts
6. Products with no buying price (because it blocks the profit line)
7. Any order whose contribution is negative once all costs are in

### 7.3 The charts

Three, in **Money**. The `dataviz` skill gets read before a line of chart code is written,
and every colour goes through its validator rather than being eyeballed.

- **GMV by week**, with the previous period ghosted behind it.
- **What each product actually earns** — a bar chart sorted by margin, not by units sold.
  Until buying prices are entered this shows the gap honestly rather than a flat zero.
- **Where orders are stuck** — confirmed through to delivered, so a pile-up at one stage is
  visible at a glance.

### 7.4 Ask — the question box

Sits at the top of **Today**. He types a question; it answers with the figures underneath.

```
┌────────────────────────────────────────────────────────┐
│  Ask about your shop…                                  │
└────────────────────────────────────────────────────────┘

  "is mahine kitna profit hua?"

  ₹18,420 contribution in December so far.
  From  ₹1,24,900 GMV − ₹68,200 goods − ₹20,480 courier
        − ₹640 packaging − ₹2,920 Razorpay − ₹14,240 other
  Buying prices are missing on 31 of 88 products, so the
  goods figure covers 64% of units.           [open the P&L]
```

*(Figures above are layout placeholders, not real ones.)*

**How it works:** the question is matched against known shapes — a measure (profit, GMV,
units, returns, stock, fees), a period (this month, last week, since August), and
optionally a product or fit. Hinglish and English keywords map to the same measures
(*kitna / how much*, *mahina / month*, *bika / sold*). It then runs the same calculation the
P&L tab already runs, and shows the working.

**When it does not understand**, it says so and lists what it can answer. It never guesses.

**Where coverage is incomplete, it says so** — as above, inside its own answer, not in a
footnote. The rule from 15 Dec holds: never a figure that rests on a number nobody entered.

**The upgrade path is deliberately left open.** The answer layer is built as
*question → facts → sentence*. If he ever wants open-ended questions, a model can be put in
front of the same fact layer without rewriting it, and the figures would still come from
his data rather than from the model.

---

## 8. What is left to the builder

- Exact wording of each watcher. Keep it in his register: short, plain, no jargon.
- The sub-nav inside a door: tabs or a dropdown, whichever reads better on a phone.
- Which question shapes ship in v1. Start from the seven watchers plus the P&L measures;
  more can be added without touching the structure.
- Chart library or hand-rolled SVG. Prefer no new dependency unless one earns its place.
- Where "Today" stores dismissals, if a watcher should be dismissible at all.

## 9. Risks

| Risk | Mitigation |
|---|---|
| A screen gets lost in the regrouping | All 20 are listed in §7.1 and checked off after the build. |
| The question box answers something subtly wrong | It shows its working on every answer, and refuses rather than guesses. |
| A new surface is unreadable in a dark theme | Opaque backgrounds, scoped under `#ap`, swept in all four themes — the check that caught the 1.03:1 bug twice. |
| The change is too big to review in one go | Nav first, then Today, then charts, then Ask — each separately testable inside the one PR. |

## 10. What the builder check raised, and how each is settled

A reviewer read this document before it went to the founder and listed what they
would have had to guess. Checked against the live backend on 16 Dec; these are my calls
unless marked otherwise.

**Still the founder's to answer — see §12.** What happens to the Dashboard tab.

1. **Every watcher is computable from Supabase. No new edge function.** Verified against
   `public.orders`, which carries `status`, `tracking_id`, `tracking_added_at`,
   `delivered_notified_at`, `pay_fail_at` and `abandoned_email_sent_at`. Live counts:
   302 `awaiting_payment` (₹3,96,066), 273 `fulfilled`, 30 `cancelled`, 21 `confirmed`
   of which 19 carry tracking but only 1 was ever marked delivered. The definitions:
   - *Shipped but never closed out*: `status='confirmed'` and `tracking_id` set and
     `tracking_added_at` older than **7 days** — the 7 is my call, and one number to change.
   - *Unpaid checkouts*: `status='awaiting_payment'`. Shown as a count and a total, never
     as expected revenue — it is not money, it is interest.
   - *Down to the last size*: reuses Low Stock's existing threshold rather than a new one.
   - *Returns open past 7 days*: `order_returns` with no resolution, by `initiated_on`.
   - *Total does not match the line items*: `orders.total` against the sum of `items`,
     tolerance ₹1 for rounding.
   - *Negative contribution*: straight from the **`pnl_orders`** view, which already
     computes it per order. No new arithmetic.
2. **Per-product margin comes from the `pnl_order_lines` view**, which already allocates
   cost per line. This is why the chart cannot disagree with the P&L tab: it is the same
   view. Not sale-price-minus-buying-price, which would ignore courier and fees.
3. **Ask calls the existing P&L code as it stands**, wrapped read-only. Pulling a function
   out so it can be called twice is not changing the maths; §3 forbids changing the
   formulas, not tidying how they are reached. If a wrap turns out to need a real
   refactor, that stops and comes back here.
4. **`apTab(id)` stays the single switch.** The doors are a grouping on top of it, so every
   existing deep link keeps working — the abandoned-checkout buttons, the order cards and
   "open in Lifeline" all call it directly today.
5. **"Costs nothing to run" means no per-use billing.** Supabase reads already happen on
   every visit; Today reuses the loaders the tabs already use and adds no new call. The
   limit it rules out is a meter, not a database read.
6. **The upgrade path is intent, not a required boundary.** No module interface has to be
   built for a model that may never be added.

## 11. Verification before it ships

- All 20 original screens reachable, and each still does what it did.
- Contrast swept across all four themes, in both empty and full states.
- Every watcher checked against the real backend — if it says three orders are stuck, three
  orders are stuck.
- Every figure the question box gives cross-checked against the P&L tab for the same period.
- `node --check` on every edit, as per existing practice.

---

## 12. The one open question

**What happens to the Dashboard tab?**

§7.1 says Today replaces it, and §9 says nothing that works today can break. Both cannot
be true. The Dashboard tab is not an empty shell — it holds a CSV export, six date ranges
including a custom one, a channel breakdown, a payment-method breakdown, a COD-due block,
top products, daily revenue, and customer stats with top customers by lifetime spend.
Today as designed has none of that, and is not meant to: Today is a short list of things
to act on, and the moment it grows a date-range picker and nine blocks it becomes the
screen it was supposed to replace.

Three ways out:

- **Today replaces it, and what is worth keeping moves into Money.** The CSV export and
  the breakdowns go to Money; the rest goes. Cleanest, and the only one that honours the
  "no fourth place to look" anti-goal — but it does delete working screens.
- **Both exist: Today is the landing screen, Dashboard moves into Money as "Analytics".**
  Nothing is lost. The cost is two overview screens, which is the mess this redesign is
  meant to end.
- **Today is built on top of the Dashboard tab**, keeping its range picker and blocks and
  adding the watchers above them. Least disruptive, and the least improvement.

The answer turns on something only he knows: whether he actually uses the Dashboard tab,
or whether it became a screen he scrolls past. The first option is my recommendation, on
the assumption that he does not — but that assumption is exactly the kind this document
is not allowed to make for him.

### ANSWERED, 16 Dec

> *"Go ahead and ensure nothing breaks in backend to run the business smoothly"*

**Option two: nothing is deleted.** The Dashboard tab keeps every block it has and moves
into **Money** as "Analytics". Today becomes the landing screen above it.

This accepts the cost named above — two overview screens rather than one — because his
instruction ranked continuity over tidiness, and because a screen that turns out to be
dead weight can be dropped later in one line, while a screen deleted today has to be
rebuilt. The "no fourth place to look" anti-goal in §4 is therefore **relaxed, knowingly**:
Today must earn the landing slot on its own, and if it does, Analytics can go then.

**No backend work.** No new edge function, no migration, no change to any of the 23
deployed functions. Only `panel.html`, `admin.js` and `admin.css` change.
