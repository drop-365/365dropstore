-- Two-jeans offer with a prepaid code and a COD code (31 Dec 2026).
--
-- One row, edited from Admin > Money > Sale through the admin-sale function.
-- Shoppers read it through live_sale, and only while it is on and inside its
-- dates: row level security hides it at every other moment, so an offer that is
-- being prepared never shows. razorpay-order reads the same row with the service
-- key and works the discount out again, so a browser can never invent one.

create table if not exists public.sale_campaign (
  id           integer primary key default 1 check (id = 1),
  name         text        not null default 'New Year offer' check (char_length(name) between 2 and 40),
  enabled      boolean     not null default false,
  starts_at    timestamptz not null,
  ends_at      timestamptz not null,
  prepaid_code text        not null check (prepaid_code ~ '^[A-Z0-9]{3,20}$'),
  prepaid_off  integer     not null check (prepaid_off between 0 and 1000),
  cod_code     text        not null check (cod_code ~ '^[A-Z0-9]{3,20}$'),
  cod_off      integer     not null check (cod_off between 0 and 1000),
  scope        text        not null default 'all' check (scope in ('all','selected')),
  product_ids  jsonb       not null default '[]'::jsonb check (jsonb_typeof(product_ids) = 'array'),
  updated_at   timestamptz not null default now(),
  check (ends_at > starts_at),
  check (prepaid_code <> cod_code),
  check (prepaid_off > 0 or cod_off > 0)
);
comment on table public.sale_campaign is
  'The two-jeans offer. Money off applies once per order when at least 2 eligible jeans are in it. Written only by admin-sale.';

alter table public.sale_campaign enable row level security;
revoke all on public.sale_campaign from anon, authenticated;
grant select on public.sale_campaign to anon, authenticated;
drop policy if exists "Shoppers can read the offer while it is live" on public.sale_campaign;
create policy "Shoppers can read the offer while it is live" on public.sale_campaign
  for select to anon, authenticated
  using (enabled and now() >= starts_at and now() < ends_at);

-- server_now lets the page count down by our clock, not the phone's.
create or replace view public.live_sale with (security_invoker = true) as
  select name, starts_at, ends_at, prepaid_code, prepaid_off, cod_code, cod_off,
         scope, product_ids, now() as server_now
  from public.sale_campaign
  where enabled and now() >= starts_at and now() < ends_at;
revoke all on public.live_sale from anon, authenticated;
grant select on public.live_sale to anon, authenticated;

-- What the offer did to an order. Item prices are stored after the discount, so
-- total minus items is still the COD charge everywhere it is worked out that way
-- (P&L, invoices, emails).
alter table public.orders add column if not exists coupon_code text;
alter table public.orders add column if not exists discount integer not null default 0;
comment on column public.orders.coupon_code is 'Offer code used, set by razorpay-order. NULL = none.';
comment on column public.orders.discount is 'Rupees taken off by coupon_code. Already inside the item prices and the total.';

insert into public.sale_campaign
  (id, name, enabled, starts_at, ends_at, prepaid_code, prepaid_off, cod_code, cod_off, scope)
values
  (1, 'New Year offer', true, now(), '2027-01-07 23:59:59+05:30', 'NEWYEAR400', 400, 'COD400', 400, 'all')
on conflict (id) do nothing;
