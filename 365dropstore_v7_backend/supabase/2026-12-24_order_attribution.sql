-- ───────────────────────────────────────────────────────────────────────────
--  Order attribution — applied 24 Dec 2026
--
--  Why this exists
--  ---------------
--  November 2026 was the biggest traffic month the store has had, and nothing
--  in this database could say where it came from. `source` and `channel` only
--  record which surface an order was placed on, not where the visitor came
--  from, and Netlify's request logs keep 30 days.
--
--  Reconstructing it afterwards took Google Search Console plus publish dates
--  decoded out of Instagram media IDs. The answer: one organic reel on 24 Nov
--  (767,319 views, 99.8% non-followers) put the brand in front of half a
--  million strangers; a slice of them typed "365 drop store" into Google and
--  landed on the homepage; and they abandoned checkout at a much higher rate
--  than warm traffic because they were strangers.
--
--  These columns mean the next one is a single query.
-- ───────────────────────────────────────────────────────────────────────────

alter table public.orders
  add column if not exists utm_source    text,
  add column if not exists utm_medium    text,
  add column if not exists utm_campaign  text,
  add column if not exists utm_content   text,
  add column if not exists landing_page  text,
  add column if not exists referrer_host text,
  add column if not exists first_seen_at timestamptz;

create index if not exists orders_utm_source_placed_at_idx
  on public.orders (utm_source, placed_at desc);

create index if not exists orders_status_utm_source_idx
  on public.orders (status, utm_source);

-- Written by razorpay-order on FIRST insert only (so a retry or a payment-method
-- switch never rewrites it), and by public-orders for any path that gets there
-- first. Because razorpay-order creates the row BEFORE payment, an abandoned
-- checkout carries its attribution too — which is the point.
--
-- Values are sanitised server-side: charset [\w.\-/ ], capped at 60 chars
-- (landing_page 120, referrer_host 80). NULL everywhere means a direct visit,
-- or a browser that sent no referrer.


-- ═══════════════════════════════════════════════════════════════════════════
--  THE QUERIES THIS WAS BUILT FOR
-- ═══════════════════════════════════════════════════════════════════════════

-- Status vocabulary, read off the live table on 24 Dec 2026 — there is no
-- 'paid' status, so do not write one:
--    awaiting_payment  checkout started, never paid   → DROPPED
--    failed            payment attempted and failed    → DROPPED
--    confirmed         paid, not yet shipped           → SOLD
--    fulfilled         paid and delivered              → SOLD
--    pending           transient, written by public-orders
--    cancelled         killed on purpose — excluded from the rate entirely,
--                      because it is neither a sale nor a checkout we lost


-- 1. Which source produces orders, and which produces orders that get dropped.
--    This is the November question, answerable directly from now on.
--    Verified 24 Dec 2026 against 30 days of live data: 174 started, 63 sold,
--    111 dropped, 63.8% abandonment, all of it still 'direct' because nothing
--    was instrumented yet. That 63.8% is the number to watch split by source.
--
-- select
--   coalesce(utm_source, 'direct') as source,
--   count(*) filter (where status in ('confirmed','fulfilled','awaiting_payment','failed')) as started,
--   count(*) filter (where status in ('confirmed','fulfilled'))                             as sold,
--   count(*) filter (where status in ('awaiting_payment','failed'))                         as dropped,
--   round(100.0 * count(*) filter (where status in ('awaiting_payment','failed'))
--         / nullif(count(*) filter (where status in ('confirmed','fulfilled','awaiting_payment','failed')),0), 1)
--                                                                                           as abandon_pct,
--   sum(total) filter (where status in ('confirmed','fulfilled'))                           as revenue
-- from public.orders
-- where placed_at >= now() - interval '30 days'
-- group by 1
-- order by started desc;


-- 2. Did a specific reel sell anything? Tag the link utm_campaign=reel-YYYY-MM-DD
--    and this answers it by name.
--
-- select utm_campaign,
--        count(*) filter (where status in ('confirmed','fulfilled','awaiting_payment','failed')) as started,
--        count(*) filter (where status in ('confirmed','fulfilled'))                             as sold,
--        sum(total) filter (where status in ('confirmed','fulfilled'))                           as revenue
-- from public.orders
-- where utm_campaign is not null
--   and placed_at >= now() - interval '90 days'
-- group by 1 order by started desc;


-- 3. Cold vs warm — the mechanism behind November's abandonment.
--    A visitor who first saw the store the same session they ordered is cold.
--
-- select
--   case
--     when first_seen_at is null then 'unknown'
--     when placed_at - first_seen_at < interval '1 hour' then 'cold (same session)'
--     when placed_at - first_seen_at < interval '2 days' then 'warming (<2d)'
--     else 'returning (2d+)'
--   end                                                                                    as visitor,
--   count(*) filter (where status in ('confirmed','fulfilled','awaiting_payment','failed')) as started,
--   round(100.0 * count(*) filter (where status in ('awaiting_payment','failed'))
--         / nullif(count(*) filter (where status in ('confirmed','fulfilled','awaiting_payment','failed')),0), 1)
--                                                                                          as abandon_pct
-- from public.orders
-- where placed_at >= now() - interval '30 days'
-- group by 1 order by started desc;


-- 4. Daily, by source — for lining spikes up against a posting date.
--
-- select date_trunc('day', placed_at)::date as day,
--        coalesce(utm_source, 'direct')     as source,
--        count(*)                           as started,
--        count(*) filter (where status in ('confirmed','fulfilled')) as sold
-- from public.orders
-- where placed_at >= now() - interval '60 days'
-- group by 1, 2 order by 1 desc, 3 desc;


-- ═══════════════════════════════════════════════════════════════════════════
--  LINKS TO USE
--
--  Instagram bio:
--    https://365dropstore.com/?utm_source=instagram&utm_medium=bio&utm_campaign=profile
--
--  Story link sticker, per reel — use the reel's own date:
--    https://365dropstore.com/?utm_source=instagram&utm_medium=story&utm_campaign=reel-2026-12-24
--
--  NOTE: tagged links only catch people who actually click. November's lesson
--  is that most of them did not — they read the name off the reel and went to
--  Google. That traffic is caught by the referrer fallback in index.html, which
--  records utm_source='instagram', utm_medium='referral' with no campaign, and
--  which deliberately does NOT let a later brand search overwrite it.
-- ═══════════════════════════════════════════════════════════════════════════
