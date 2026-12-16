# Admin Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the admin panel's flat 20-tab bar with five doors, add a Today landing screen that lists what needs attention, three charts in Money, and a question box that answers from the shop's own data without a language model.

**Architecture:** The 20 existing `.apsec` sections are not touched. `apTab(id)` stays the one function that shows a section, so every existing deep link keeps working; the doors are a grouping layer above it. Today, the charts and Ask are new sections added alongside, reading the data the panel already loads.

**Tech Stack:** Plain ES5-compatible JavaScript in one file, hand-rolled inline SVG for charts, no build step, no dependencies, no framework. Supabase Postgres through the existing `admin-costs` and `admin-orders` edge functions.

**Spec:** `docs/superpowers/specs/2026-12-16-admin-redesign-design.md`

## Global Constraints

- **No backend work.** No new edge function, no migration, no change to any of the 23 deployed functions. Only `admin/panel.html`, `admin/admin.js`, `admin/admin.css` change.
- **No new dependency, no build step, no framework.** The panel is one static page.
- **Every new CSS rule is scoped under `#ap`** and uses an **opaque** background. `#ag *,#ap *{color:inherit}` at `admin.css:415` has specificity (1,0,0) and beats every plain class selector; a translucent tint under dark ink reads correctly in the `light` theme and composites to near-black on the three dark ones.
- **Four themes must all pass:** default dark `#0F0F0F`, `[data-theme="mono"]` `#000`, `[data-theme="ocean"]` `#071018`, `[data-theme="light"]` cream. The founder uses `light`.
- **Never show a computed figure that rests on a number nobody entered.** Null and confirmed-zero are different states. Where coverage is partial, the answer says so in itself, not in a footnote.
- **Nothing customer-facing changes.** No storefront file is touched. No GST claim appears anywhere.
- **`node --check admin/admin.js` must pass after every edit.**
- **One PR, one publish.** Netlify builds cost ~15 credits and auto-publish is locked; the founder publishes.
- Figures shown to the founder are read from the backend, never recalled.

## Review Focus

Five conditions the spec implies that no task's own tests would otherwise exercise, most likely to bite first:

1. **Data not loaded yet.** Today paints before `loadOrdersFromSupabase()` resolves, so a watcher counting zero stuck orders would show a false all-clear — worse than showing nothing. Pinned in Task 2, Step 1.
2. **A saved tab order from before the redesign.** `localStorage["ds_admin_tabs"]` holds a flat list of up to 20 section ids from the old bar. The new sub-navs must use it where it applies and ignore the rest without throwing. Pinned in Task 1, Step 1.
3. **A watcher with nothing to report.** An empty Today must read as "nothing needs you", not as a blank panel that looks broken. Pinned in Task 2, Step 1.
4. **Ask over a period with no orders.** A recognised question about an empty month must say there is no data, not report zero profit as a fact. Pinned in Task 4, Step 1.
5. **A product with no buying price in the margin chart.** It must appear as unknown, not as 100% margin or as zero. Pinned in Task 5, Step 1.

## How this project is tested

There is no test runner and no test framework; adding one is out of scope. The established cycle from the last four sessions, used unchanged here:

- `node --check admin/admin.js` after every edit.
- A throwaway harness page under `public/` that loads `admin.js` with stubs for the globals defined in `index.html` (`SB_APIKEY`, `LS`, `_dspEsc`, `SB_FN_BASE`, `inr`, `showToast`, `orders`, `products`), driven by assertions in the browser. **Delete it before the PR.**
- A contrast sweep across all four themes that composites alpha before scoring.
- Figures cross-checked against the backend with SQL.

Each task's "write the failing test" step means: add the assertion to the harness and watch it fail.

---

### Task 1: Five doors over the existing sections

**Files:**
- Modify: `365dropstore_v7_backend/public/admin/panel.html` (nav markup, lines 9-30)
- Modify: `365dropstore_v7_backend/public/admin/admin.js` (`apTab` at 528, `applyTabOrder` at 1352, `tabArrange`, `_saveTabOrder`)
- Modify: `365dropstore_v7_backend/public/admin/admin.css`

**Interfaces:**
- Consumes: `apTab(t)`, `_tabKey(b)`, `_tabsEl()`, `applyTabOrder()` as they stand.
- Produces: `AP_DOORS` — an ordered array of `{id, label, sections:[sectionId]}`; `apDoor(doorId)` which shows that door and calls `apTab` on its first section; `_doorOf(sectionId)` returning the door id that holds a section.

The door map, exactly:

| door | label | sections, in order |
|---|---|---|
| `today` | Today | `today` |
| `orders` | Orders | `orders`, `lifeline` |
| `money` | Money | `pnl`, `dashboard` |
| `catalogue` | Catalogue | `products`, `add`, `lowstock`, `fits`, `sequence`, `vault` |
| `site` | Site | `site`, `faq`, `sizeguide`, `banner`, `instagrid`, `stories`, `wall`, `reviews` |

`settings` is reached by a gear in the nav, not a door. The Dashboard tab keeps every block it has and sits in Money labelled **Analytics** (spec §12, answered).

- [ ] **Step 1: Write the failing checks**

In the harness, with `localStorage["ds_admin_tabs"]` pre-set to an old flat order including ids now spread across doors:

```js
assert(AP_DOORS.flatMap(d=>d.sections).length===20, "all 20 sections are in a door");
assert(new Set(AP_DOORS.flatMap(d=>d.sections)).size===20, "no section in two doors");
assert(_doorOf("lifeline")==="orders");
apTab("lifeline");                                    // an existing deep link
assert(document.getElementById("tab-lifeline").style.display==="block");
assert(document.querySelector("#ap .apdoor.act").dataset.door==="orders", "deep link opens its door");
applyTabOrder();                                      // Review Focus 2: stale saved order
assert(true, "applyTabOrder did not throw on ids outside the current door");
```

- [ ] **Step 2: Run the checks and watch them fail**

Open the harness; expect `AP_DOORS is not defined`.

- [ ] **Step 3: Add `AP_DOORS`, `apDoor(doorId)` and `_doorOf(sectionId)` to `admin.js`**

`apTab` keeps its whole body and gains one line at the end: mark the containing door active. Do not move the lazy-loader `if` chain — a section inside a closed door must still load the first time it is opened.

- [ ] **Step 4: Replace the nav markup in `panel.html`**

Five `<button class="apdoor" data-door="…" onclick="apDoor('…')">` plus the gear. The old `.atab` buttons move into a per-door `<nav class="apsub">`, keeping their existing `onclick="apTab('…')"` untouched.

- [ ] **Step 5: Scope `applyTabOrder` and `tabArrange` to the open door's sub-nav**

`_tabsEl()` returns the sub-nav of the open door instead of the one global bar. The stored key stays `ds_admin_tabs` and stays a flat list of section ids; ids not in the open door are skipped, so a saved order from before the redesign still applies where it can. The Arrange and Reset controls keep working, per door.

- [ ] **Step 6: Style the doors and sub-nav under `#ap`, opaque, all four themes**

Below 768px the five doors become a fixed bottom bar and the sub-nav scrolls horizontally; the gear moves into the Site door's sub-nav so the bottom bar stays at five. This is the only layout the spec pins (§7.1); Task 5 Step 3 checks it.

- [ ] **Step 7: Run `node --check` and the harness checks**

Expected: PASS, and all 20 sections reachable by clicking through.

- [ ] **Step 8: Commit**

```bash
git add -- 365dropstore_v7_backend/public/admin/panel.html 365dropstore_v7_backend/public/admin/admin.js 365dropstore_v7_backend/public/admin/admin.css
git commit -m "group admin sections into five doors" -- 365dropstore_v7_backend/public/admin/panel.html 365dropstore_v7_backend/public/admin/admin.js 365dropstore_v7_backend/public/admin/admin.css
```

---

### Task 2: Today, and the seven watchers

**Files:**
- Modify: `admin/panel.html` (new `<div class="apsec" id="tab-today">`)
- Modify: `admin/admin.js`
- Modify: `admin/admin.css`

**Interfaces:**
- Consumes: `orders` (global array), `_pnl`, `_prodCost`, `loadOrdersFromSupabase()`, `loadPnl(force)`, `plFn(action)`, `inr(n)`, `_dspEsc(s)`, `apTab(id)`.
- Produces: `WATCHERS` — an array of `{id, test(ctx) -> {n, text, goTo} | null, severity:"warn"|"note"}`; `todayCtx()` returning `{orders, pnl, products, ready:boolean}`; `todayHtml(ctx)` returning the HTML string; `renderToday()` which paints `todayHtml(todayCtx())` into the section.

A watcher returns `null` when it has nothing to report. `ctx.ready` is false until the data has loaded.

The seven, with their exact conditions (verified against the live backend on 16 Dec):

1. `stuck_shipped` — `status==="confirmed"` and `tracking_id` set and `tracking_added_at` older than **7 days**. *(19 orders carry tracking and one was ever marked delivered.)*
2. `last_size` — reuses `renderStockAlert`'s existing threshold. Do not invent a second one.
3. `returns_open` — `_pnl.returns` with no resolution, `initiated_on` older than 7 days.
4. `total_mismatch` — `Math.abs(order.total - sum(items[].price*qty)) > 1`.
5. `unpaid_checkouts` — `status==="awaiting_payment"`. Shown as a count **and** a total, worded as interest, never as expected revenue.
6. `no_buy_price` — products with no entry in `_prodCost`, because it blocks the profit line.
7. `negative_contribution` — straight from the `pnl_orders` view via `plFn("pnl")`. No new arithmetic.

- [ ] **Step 1: Write the failing checks**

```js
// Review Focus 1 - no false all-clear before data lands
assert(todayHtml({ready:false}).indexOf("Checking")>-1, "says it is still checking");
assert(todayHtml({ready:false}).indexOf("nothing needs you")===-1, "no all-clear while loading");
// Review Focus 3 - a genuinely quiet day
assert(todayHtml({ready:true,orders:[],pnl:{returns:[]},products:[]}).indexOf("nothing needs you")>-1);
// each watcher returns null rather than a zero row
assert(WATCHERS.every(w=>w.test({ready:true,orders:[],pnl:{returns:[]},products:[]})===null));
// the stuck-order rule, on a fixture
const d=new Date(Date.now()-8*864e5).toISOString();
assert(WATCHERS.find(w=>w.id==="stuck_shipped")
  .test({ready:true,orders:[{status:"confirmed",tracking_id:"X",tracking_added_at:d}],pnl:{returns:[]},products:[]}).n===1);
```

- [ ] **Step 2: Run the checks and watch them fail**

- [ ] **Step 3: Add `todayCtx()`, `WATCHERS`, `todayHtml(ctx)` and `renderToday()` to `admin.js`**

Each watcher's `text` names the thing in his register: short, plain, no jargon. Every row carries a button that calls `apTab` on the screen that fixes it.

- [ ] **Step 4: Add the `tab-today` section to `panel.html` and make Today the landing door**

- [ ] **Step 5: Style it under `#ap`, opaque, all four themes**

- [ ] **Step 6: Run `node --check` and the harness checks**

- [ ] **Step 7: Verify every watcher against the live backend with SQL**

If a watcher says 19 orders are stuck, 19 orders are stuck. Record each count next to its query.

- [ ] **Step 8: Commit**

---

### Task 3: The three charts in Money

**Files:**
- Modify: `admin/panel.html`, `admin/admin.js`, `admin/admin.css`

**Interfaces:**
- Consumes: `_pnl`, `plRows()`, `plTotals()`, `inr(n)`.
- Produces: `marginSeries(lines)` returning `[{pid, name, units, revenue, margin, unknown:boolean}]`; `svgBars(series, opts)` and `svgFunnel(stages, opts)`, both returning an SVG string; `renderMoneyCharts()`.

**Read the `dataviz` skill before writing a line of chart code**, and run its palette validator rather than eyeballing colours. One axis per chart, never two scales.

1. **GMV by week**, previous period ghosted behind it.
2. **What each product earns**, sorted by margin, from the **`pnl_order_lines`** view — the same view the P&L tab reads, so the two cannot disagree.
3. **Where orders are stuck**, confirmed through to delivered.

- [ ] **Step 1: Write the failing checks**

```js
// Review Focus 5 - a product with no buying price
const s=marginSeries([{pid:"p1",name:"A",units:3,revenue:3297,cost:null}]);
assert(s[0].unknown===true, "flagged unknown, not zero and not 100%");
assert(svgBars(s,{}).indexOf("not entered")>-1, "says so on the chart");
assert(svgBars([],{}).indexOf("<svg")>-1, "empty series still renders");
```

- [ ] **Step 2: Run the checks and watch them fail**

- [ ] **Step 3: Implement `marginSeries(lines)`, `svgBars`, `svgFunnel`, `renderMoneyCharts`**

Hand-rolled SVG; no chart library. Validated palette from the `dataviz` skill.

- [ ] **Step 4: Mount them in the Money door above Analytics**

- [ ] **Step 5: Run `node --check` and the harness checks**

- [ ] **Step 6: Cross-check each chart's totals against the P&L tab for the same range**

- [ ] **Step 7: Commit**

---

### Task 4: Ask

**Files:**
- Modify: `admin/panel.html`, `admin/admin.js`, `admin/admin.css`

**Interfaces:**
- Consumes: `plRows()`, `plTotals()`, `_pnl`, `orders`, `inr(n)`.
- Produces: `askParse(q)` returning `{measure, period:{from,to}, product}` or `null`; `askAnswer(q, ctx)` returning `{text, working:[string], gap:string|null, goTo}` or `null`, where `ctx` is `{rows}` from `plRows()`.

`askParse` matches a measure (profit, GMV, units, returns, stock, fees), a period (this month, last week, since &lt;month&gt;, custom), and optionally a product or fit. Hinglish and English map to the same measures: *kitna / how much*, *mahina / month*, *bika / sold*, *wapas / returned*. `askAnswer` then calls the existing P&L code read-only — wrapped, not rewritten.

- [ ] **Step 1: Write the failing checks**

```js
assert(askParse("is mahine kitna profit hua?").measure==="profit");
assert(askParse("how much profit this month").measure==="profit");
assert(askParse("wqxyz nonsense")===null, "refuses rather than guessing");
// Review Focus 4 - recognised question, empty period
const a=askAnswer("profit last week", {rows:[]});
assert(a.text.indexOf("No orders")>-1, "says there is no data");
assert(a.text.indexOf("₹0")===-1, "does not report zero profit as a fact");
// partial coverage is stated in the answer itself
assert(askAnswer("profit this month",{rows:FIXTURE_PARTIAL}).gap.indexOf("buying price")>-1);
```

- [ ] **Step 2: Run the checks and watch them fail**

- [ ] **Step 3: Implement `askParse` and `askAnswer` in `admin.js`**

On no match, `askAnswer` returns `null` and the box lists what it can answer. It never guesses.

- [ ] **Step 4: Add the Ask box at the top of Today**

Every answer shows its working underneath, and the gap where coverage is partial.

- [ ] **Step 5: Run `node --check` and the harness checks**

- [ ] **Step 6: Cross-check three real answers against the P&L tab for the same period**

- [ ] **Step 7: Commit**

---

### Task 5: Whole-panel verification

**Files:** none changed unless a check fails.

- [ ] **Step 1: Click through all 20 original screens and confirm each still does what it did**

Against the list in spec §7.1. Any screen that cannot be reached is a bug in Task 1.

- [ ] **Step 2: Contrast sweep, alpha-composited, all four themes, empty and full states**

Expected: 0 failures. The bug this catches has appeared twice; the sweep is invalid unless it composites alpha before scoring.

- [ ] **Step 3: Check the panel on a phone-width viewport**

Five doors as a bottom bar; the sub-nav readable.

- [ ] **Step 4: Delete the harness page and confirm it is gone**

- [ ] **Step 5: `node --check admin/admin.js`**

- [ ] **Step 6: Open one PR with all three files and no money figures in the description**

The auto-mode classifier blocks a PR body containing revenue figures. Link the spec and this plan.
