-- =====================================================================
-- Phase 1: multi-restaurant loyalty + CRM platform (Reelo-style)
-- Every row belongs to one restaurant (tenant). Row-level security makes
-- sure a restaurant's staff only ever see their own data.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------- Tenants -------------------------------------------------

create table public.restaurants (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  plan         text not null default 'trial' check (plan in ('trial','basic','pro','enterprise')),
  is_active    boolean not null default true,
  created_at   timestamptz not null default now()
);

-- Who can log in to which restaurant's dashboard
create table public.restaurant_members (
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  user_id       uuid not null references auth.users(id) on delete cascade,
  role          text not null default 'staff' check (role in ('owner','manager','staff')),
  created_at    timestamptz not null default now(),
  primary key (restaurant_id, user_id)
);

-- Branches. Each outlet links to one Petpooja outlet and has its own webhook secret.
create table public.outlets (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references public.restaurants(id) on delete cascade,
  name                    text not null,
  petpooja_restaurant_id  text,              -- Petpooja's restID / menu sharing code
  webhook_secret          text not null default encode(gen_random_bytes(24), 'hex'),
  is_active               boolean not null default true,
  created_at              timestamptz not null default now(),
  unique (petpooja_restaurant_id)
);

-- Loyalty rules, one row per restaurant
create table public.loyalty_settings (
  restaurant_id        uuid primary key references public.restaurants(id) on delete cascade,
  earn_percent         numeric(5,2) not null default 5.00,   -- % of bill given back as points (1 point = ₹1)
  min_bill_amount      numeric(12,2) not null default 0,
  welcome_bonus        integer not null default 0,
  points_expiry_days   integer,                               -- null = never expire
  send_thank_you       boolean not null default true,
  updated_at           timestamptz not null default now()
);

-- ---------- Customers & orders --------------------------------------

create table public.customers (
  id              uuid primary key default gen_random_uuid(),
  restaurant_id   uuid not null references public.restaurants(id) on delete cascade,
  phone           text not null,                    -- normalised: 10-digit Indian mobile
  name            text,
  email           text,
  birthday        date,
  anniversary     date,
  total_visits    integer not null default 0,
  total_spend     numeric(14,2) not null default 0,
  points_balance  integer not null default 0,
  first_visit_at  timestamptz,
  last_visit_at   timestamptz,
  whatsapp_opt_in boolean not null default true,
  created_at      timestamptz not null default now(),
  unique (restaurant_id, phone)
);
create index customers_last_visit_idx on public.customers (restaurant_id, last_visit_at);
create index customers_birthday_idx   on public.customers (restaurant_id, (extract(month from birthday)), (extract(day from birthday)));

create table public.orders (
  id                 uuid primary key default gen_random_uuid(),
  restaurant_id      uuid not null references public.restaurants(id) on delete cascade,
  outlet_id          uuid not null references public.outlets(id) on delete cascade,
  customer_id        uuid references public.customers(id) on delete set null,
  petpooja_order_id  text not null,
  source             text,                 -- dine-in, takeaway, Zomato, Swiggy...
  amount             numeric(12,2) not null default 0,
  status             text not null default 'completed' check (status in ('completed','cancelled')),
  points_earned      integer not null default 0,
  items              jsonb not null default '[]'::jsonb,
  ordered_at         timestamptz not null default now(),
  created_at         timestamptz not null default now(),
  unique (outlet_id, petpooja_order_id)
);
create index orders_restaurant_time_idx on public.orders (restaurant_id, ordered_at desc);

-- Every change to a customer's points, so balances can always be audited
create table public.points_ledger (
  id             bigint generated always as identity primary key,
  restaurant_id  uuid not null references public.restaurants(id) on delete cascade,
  customer_id    uuid not null references public.customers(id) on delete cascade,
  order_id       uuid references public.orders(id) on delete set null,
  change         integer not null,
  reason         text not null check (reason in ('earn','welcome_bonus','redeem','reversal','manual','expiry')),
  note           text,
  created_at     timestamptz not null default now()
);
create index points_ledger_customer_idx on public.points_ledger (customer_id, created_at desc);

-- Outgoing WhatsApp/SMS messages. A separate worker sends these.
create table public.message_queue (
  id             bigint generated always as identity primary key,
  restaurant_id  uuid not null references public.restaurants(id) on delete cascade,
  customer_id    uuid not null references public.customers(id) on delete cascade,
  order_id       uuid references public.orders(id) on delete set null,
  channel        text not null default 'whatsapp' check (channel in ('whatsapp','sms','email')),
  template       text not null,
  variables      jsonb not null default '{}'::jsonb,
  status         text not null default 'pending' check (status in ('pending','sent','failed','skipped')),
  scheduled_at   timestamptz not null default now(),
  sent_at        timestamptz,
  error          text,
  created_at     timestamptz not null default now()
);
create index message_queue_pending_idx on public.message_queue (status, scheduled_at) where status = 'pending';

-- Raw copy of every webhook call, for debugging and replay
create table public.webhook_events (
  id           bigint generated always as identity primary key,
  outlet_id    uuid references public.outlets(id) on delete set null,
  payload      jsonb not null,
  result       text,
  error        text,
  received_at  timestamptz not null default now()
);

-- ---------- Helpers -------------------------------------------------

-- Turn "+91 98765-43210", "09876543210" etc. into "9876543210"
create or replace function public.normalize_phone(p text)
returns text language sql immutable as $$
  select case
    when d is null or d = '' then null
    when length(d) = 12 and left(d, 2) = '91' then right(d, 10)
    when length(d) = 11 and left(d, 1) = '0'  then right(d, 10)
    else d
  end
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) s;
$$;

-- Is the logged-in user a member of this restaurant?
create or replace function public.is_member(rid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.restaurant_members
    where restaurant_id = rid and user_id = auth.uid()
  );
$$;

-- ---------- Core: process one Petpooja order -------------------------
-- Called by the webhook with the service role. Safe to call twice for the
-- same order (duplicates are ignored). A cancellation reverses the points.

create or replace function public.process_order(
  p_outlet_id   uuid,
  p_order_id    text,
  p_phone       text,
  p_name        text,
  p_amount      numeric,
  p_status      text,         -- 'completed' or 'cancelled'
  p_source      text,
  p_items       jsonb,
  p_ordered_at  timestamptz
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_rid        uuid;
  v_phone      text := public.normalize_phone(p_phone);
  v_settings   public.loyalty_settings;
  v_customer   public.customers;
  v_order      public.orders;
  v_is_new     boolean := false;
  v_points     integer := 0;
begin
  select restaurant_id into v_rid from public.outlets where id = p_outlet_id and is_active;
  if v_rid is null then
    return jsonb_build_object('result', 'error', 'reason', 'unknown_or_inactive_outlet');
  end if;

  -- ---- Cancellation: reverse an order we already counted ----
  if p_status = 'cancelled' then
    select * into v_order from public.orders
      where outlet_id = p_outlet_id and petpooja_order_id = p_order_id for update;
    if not found or v_order.status = 'cancelled' then
      return jsonb_build_object('result', 'ignored', 'reason', 'nothing_to_cancel');
    end if;
    update public.orders set status = 'cancelled' where id = v_order.id;
    update public.message_queue set status = 'skipped', error = 'order cancelled'
      where order_id = v_order.id and status = 'pending';
    if v_order.customer_id is not null then
      update public.customers set
        points_balance = greatest(points_balance - v_order.points_earned, 0),
        total_visits   = greatest(total_visits - 1, 0),
        total_spend    = greatest(total_spend - v_order.amount, 0)
      where id = v_order.customer_id;
      if v_order.points_earned > 0 then
        insert into public.points_ledger (restaurant_id, customer_id, order_id, change, reason)
        values (v_rid, v_order.customer_id, v_order.id, -v_order.points_earned, 'reversal');
      end if;
    end if;
    return jsonb_build_object('result', 'cancelled', 'order_id', v_order.id);
  end if;

  -- ---- New order ----
  -- Skip if we've already seen it (Petpooja may retry)
  if exists (select 1 from public.orders where outlet_id = p_outlet_id and petpooja_order_id = p_order_id) then
    return jsonb_build_object('result', 'ignored', 'reason', 'duplicate');
  end if;

  -- Orders without a valid phone are stored but can't earn points
  if v_phone is null or length(v_phone) <> 10 then
    insert into public.orders (restaurant_id, outlet_id, petpooja_order_id, source, amount, items, ordered_at)
    values (v_rid, p_outlet_id, p_order_id, p_source, coalesce(p_amount, 0), coalesce(p_items, '[]'), coalesce(p_ordered_at, now()))
    on conflict (outlet_id, petpooja_order_id) do nothing;
    return jsonb_build_object('result', 'stored_without_customer');
  end if;

  select * into v_settings from public.loyalty_settings where restaurant_id = v_rid;

  -- Find or create the customer
  insert into public.customers (restaurant_id, phone, name, first_visit_at)
  values (v_rid, v_phone, nullif(trim(p_name), ''), coalesce(p_ordered_at, now()))
  on conflict (restaurant_id, phone) do nothing
  returning * into v_customer;
  v_is_new := found;
  if not v_is_new then
    select * into v_customer from public.customers
      where restaurant_id = v_rid and phone = v_phone for update;
  end if;

  -- Points for this bill
  if v_settings.restaurant_id is not null and coalesce(p_amount, 0) >= v_settings.min_bill_amount then
    v_points := floor(coalesce(p_amount, 0) * v_settings.earn_percent / 100);
  end if;

  insert into public.orders (restaurant_id, outlet_id, customer_id, petpooja_order_id, source,
                             amount, points_earned, items, ordered_at)
  values (v_rid, p_outlet_id, v_customer.id, p_order_id, p_source,
          coalesce(p_amount, 0), v_points, coalesce(p_items, '[]'), coalesce(p_ordered_at, now()))
  returning * into v_order;

  if v_points > 0 then
    insert into public.points_ledger (restaurant_id, customer_id, order_id, change, reason)
    values (v_rid, v_customer.id, v_order.id, v_points, 'earn');
  end if;

  if v_is_new and coalesce(v_settings.welcome_bonus, 0) > 0 then
    insert into public.points_ledger (restaurant_id, customer_id, order_id, change, reason)
    values (v_rid, v_customer.id, v_order.id, v_settings.welcome_bonus, 'welcome_bonus');
    v_points := v_points + v_settings.welcome_bonus;
  end if;

  update public.customers set
    name           = coalesce(customers.name, nullif(trim(p_name), '')),
    total_visits   = total_visits + 1,
    total_spend    = total_spend + coalesce(p_amount, 0),
    points_balance = points_balance + v_points,
    last_visit_at  = greatest(coalesce(last_visit_at, v_order.ordered_at), v_order.ordered_at)
  where id = v_customer.id
  returning * into v_customer;

  -- Queue the thank-you WhatsApp message
  if coalesce(v_settings.send_thank_you, false) and v_customer.whatsapp_opt_in then
    insert into public.message_queue (restaurant_id, customer_id, order_id, template, variables)
    values (v_rid, v_customer.id, v_order.id,
            case when v_is_new then 'welcome_first_visit' else 'thank_you_visit' end,
            jsonb_build_object(
              'name', coalesce(v_customer.name, 'there'),
              'restaurant', (select name from public.restaurants where id = v_rid),
              'points_earned', v_points,
              'points_balance', v_customer.points_balance));
  end if;

  return jsonb_build_object(
    'result', 'processed',
    'customer_id', v_customer.id,
    'new_customer', v_is_new,
    'points_earned', v_points,
    'points_balance', v_customer.points_balance);
end;
$$;

-- Only the server (service role) may call this
revoke all on function public.process_order(uuid, text, text, text, numeric, text, text, jsonb, timestamptz) from public, anon, authenticated;

-- New restaurants get default loyalty settings automatically
create or replace function public.create_default_settings()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.loyalty_settings (restaurant_id) values (new.id) on conflict do nothing;
  return new;
end;
$$;
create trigger restaurants_default_settings
  after insert on public.restaurants
  for each row execute function public.create_default_settings();

-- ---------- Row-level security --------------------------------------

alter table public.restaurants        enable row level security;
alter table public.restaurant_members enable row level security;
alter table public.outlets            enable row level security;
alter table public.loyalty_settings   enable row level security;
alter table public.customers          enable row level security;
alter table public.orders             enable row level security;
alter table public.points_ledger      enable row level security;
alter table public.message_queue      enable row level security;
alter table public.webhook_events     enable row level security;  -- server only, no policies

create policy "members read their restaurant" on public.restaurants
  for select to authenticated using (public.is_member(id));

create policy "members see their team" on public.restaurant_members
  for select to authenticated using (public.is_member(restaurant_id));

create policy "members read outlets" on public.outlets
  for select to authenticated using (public.is_member(restaurant_id));

create policy "members read settings" on public.loyalty_settings
  for select to authenticated using (public.is_member(restaurant_id));
create policy "members update settings" on public.loyalty_settings
  for update to authenticated using (public.is_member(restaurant_id)) with check (public.is_member(restaurant_id));

create policy "members read customers" on public.customers
  for select to authenticated using (public.is_member(restaurant_id));
create policy "members update customers" on public.customers
  for update to authenticated using (public.is_member(restaurant_id)) with check (public.is_member(restaurant_id));

create policy "members read orders" on public.orders
  for select to authenticated using (public.is_member(restaurant_id));

create policy "members read points" on public.points_ledger
  for select to authenticated using (public.is_member(restaurant_id));

create policy "members read messages" on public.message_queue
  for select to authenticated using (public.is_member(restaurant_id));
