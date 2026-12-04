-- Growth features: join page + QR, membership tiers, automations,
-- campaigns, feedback, staff roles.

-- ---------- Restaurant profile ----------
alter table public.restaurants
  add column slug text unique,
  add column google_review_url text,
  add column phone text,
  add column city text;

create or replace function public.make_slug(n text)
returns text language sql volatile as $$
  select trim(both '-' from left(regexp_replace(lower(coalesce(n, 'restaurant')), '[^a-z0-9]+', '-', 'g'), 30))
         || '-' || substr(md5(random()::text), 1, 4);
$$;

create or replace function public.restaurants_set_slug()
returns trigger language plpgsql as $$
begin
  if new.slug is null then new.slug := public.make_slug(new.name); end if;
  return new;
end;
$$;
create trigger restaurants_slug before insert on public.restaurants
  for each row execute function public.restaurants_set_slug();
update public.restaurants set slug = public.make_slug(name) where slug is null;
alter table public.restaurants alter column slug set not null;

-- ---------- Points ledger: more reasons ----------
alter table public.points_ledger drop constraint points_ledger_reason_check;
alter table public.points_ledger add constraint points_ledger_reason_check
  check (reason in ('earn','welcome_bonus','redeem','reversal','manual','expiry','bonus','join_bonus'));

-- ---------- Membership tiers ----------
create table public.loyalty_tiers (
  id             uuid primary key default gen_random_uuid(),
  restaurant_id  uuid not null references public.restaurants(id) on delete cascade,
  name           text not null,
  min_spend      numeric(14,2) not null default 0,   -- lifetime spend needed
  earn_percent   numeric(5,2) not null,               -- replaces the base % for this tier
  created_at     timestamptz not null default now(),
  unique (restaurant_id, name)
);
create index loyalty_tiers_rid_idx on public.loyalty_tiers (restaurant_id, min_spend);

alter table public.loyalty_settings
  add column tiers_enabled boolean not null default false,
  add column join_bonus integer not null default 0;

-- Tier for a given lifetime spend (null = base level)
create or replace function public.tier_for(p_rid uuid, p_spend numeric)
returns public.loyalty_tiers language sql stable as $$
  select t.* from public.loyalty_tiers t
  join public.loyalty_settings s on s.restaurant_id = t.restaurant_id and s.tiers_enabled
  where t.restaurant_id = p_rid and t.min_spend <= coalesce(p_spend, 0)
  order by t.min_spend desc limit 1;
$$;

-- ---------- Automations ----------
create table public.automations (
  restaurant_id  uuid not null references public.restaurants(id) on delete cascade,
  kind           text not null check (kind in ('birthday','anniversary','winback','feedback')),
  enabled        boolean not null default false,
  days           integer not null default 0,   -- winback: days since last visit; feedback: hours after bill
  bonus_points   integer not null default 0,
  message        text not null,
  updated_at     timestamptz not null default now(),
  primary key (restaurant_id, kind)
);

create or replace function public.create_default_automations(p_rid uuid)
returns void language sql as $$
  insert into public.automations (restaurant_id, kind, enabled, days, bonus_points, message) values
    (p_rid, 'birthday',    true,  0,  100, 'Happy birthday {name}! 🎂 We''ve added {bonus} bonus points to your account. Celebrate with us at {restaurant}!'),
    (p_rid, 'anniversary', true,  0,  100, 'Happy anniversary {name}! 💐 Enjoy {bonus} bonus points on your next visit to {restaurant}.'),
    (p_rid, 'winback',     true,  30, 50,  'We miss you, {name}! It''s been a while. Here are {bonus} bonus points — see you soon at {restaurant}.'),
    (p_rid, 'feedback',    true,  2,  0,   'Thanks for visiting {restaurant}, {name}! How was your experience? {link}')
  on conflict do nothing;
$$;

create or replace function public.create_default_settings()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.loyalty_settings (restaurant_id) values (new.id) on conflict do nothing;
  perform public.create_default_automations(new.id);
  return new;
end;
$$;
select public.create_default_automations(id) from public.restaurants;

-- ---------- Campaigns ----------
create table public.campaigns (
  id             uuid primary key default gen_random_uuid(),
  restaurant_id  uuid not null references public.restaurants(id) on delete cascade,
  name           text not null,
  segment        text not null,
  message        text not null,
  bonus_points   integer not null default 0,
  status         text not null default 'sent' check (status in ('scheduled','sent','cancelled')),
  scheduled_at   timestamptz not null default now(),
  recipients     integer not null default 0,
  created_by     uuid references public.users(id) on delete set null,
  created_at     timestamptz not null default now()
);
create index campaigns_rid_idx on public.campaigns (restaurant_id, created_at desc);

alter table public.message_queue
  add column campaign_id uuid references public.campaigns(id) on delete set null,
  add column kind text;  -- thank_you, welcome, campaign, birthday, anniversary, winback, feedback
create index message_queue_rid_idx on public.message_queue (restaurant_id, created_at desc);
create index message_queue_kind_idx on public.message_queue (customer_id, kind, created_at desc);

-- ---------- Feedback ----------
create table public.feedback (
  id             uuid primary key default gen_random_uuid(),
  restaurant_id  uuid not null references public.restaurants(id) on delete cascade,
  customer_id    uuid references public.customers(id) on delete set null,
  order_id       uuid references public.orders(id) on delete set null,
  token          text not null unique default encode(gen_random_bytes(12), 'hex'),
  rating         smallint check (rating between 1 and 5),
  comment        text,
  created_at     timestamptz not null default now(),
  submitted_at   timestamptz
);
create index feedback_rid_idx on public.feedback (restaurant_id, submitted_at desc);

-- ---------- Customers: how they joined ----------
alter table public.customers add column source text not null default 'bill' check (source in ('bill','qr','manual'));

-- ---------- Staff: allow 'manager' and 'staff' (already in check) ----------

-- ---------- process_order v2: tiers + feedback request ----------
create or replace function public.process_order(
  p_outlet_id   uuid,
  p_order_id    text,
  p_phone       text,
  p_name        text,
  p_amount      numeric,
  p_status      text,
  p_source      text,
  p_items       jsonb,
  p_ordered_at  timestamptz
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_rid        uuid;
  v_rname      text;
  v_phone      text := public.normalize_phone(p_phone);
  v_settings   public.loyalty_settings;
  v_customer   public.customers;
  v_order      public.orders;
  v_tier       public.loyalty_tiers;
  v_fb_auto    public.automations;
  v_fb_token   text;
  v_is_new     boolean := false;
  v_points     integer := 0;
  v_earn_pct   numeric;
begin
  select o.restaurant_id, r.name into v_rid, v_rname
  from public.outlets o join public.restaurants r on r.id = o.restaurant_id
  where o.id = p_outlet_id and o.is_active;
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

  if exists (select 1 from public.orders where outlet_id = p_outlet_id and petpooja_order_id = p_order_id) then
    return jsonb_build_object('result', 'ignored', 'reason', 'duplicate');
  end if;

  if v_phone is null or length(v_phone) <> 10 then
    insert into public.orders (restaurant_id, outlet_id, petpooja_order_id, source, amount, items, ordered_at)
    values (v_rid, p_outlet_id, p_order_id, p_source, coalesce(p_amount, 0), coalesce(p_items, '[]'), coalesce(p_ordered_at, now()))
    on conflict (outlet_id, petpooja_order_id) do nothing;
    return jsonb_build_object('result', 'stored_without_customer');
  end if;

  select * into v_settings from public.loyalty_settings where restaurant_id = v_rid;

  insert into public.customers (restaurant_id, phone, name, first_visit_at)
  values (v_rid, v_phone, nullif(trim(p_name), ''), coalesce(p_ordered_at, now()))
  on conflict (restaurant_id, phone) do nothing
  returning * into v_customer;
  v_is_new := found;
  if not v_is_new then
    select * into v_customer from public.customers
      where restaurant_id = v_rid and phone = v_phone for update;
  end if;

  -- Earn rate: the customer's tier (by lifetime spend before this bill), else the base rate
  v_tier := public.tier_for(v_rid, v_customer.total_spend);
  v_earn_pct := coalesce(v_tier.earn_percent, v_settings.earn_percent, 0);
  if v_settings.restaurant_id is not null and coalesce(p_amount, 0) >= v_settings.min_bill_amount then
    v_points := floor(coalesce(p_amount, 0) * v_earn_pct / 100);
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
    first_visit_at = coalesce(first_visit_at, v_order.ordered_at),
    last_visit_at  = greatest(coalesce(last_visit_at, v_order.ordered_at), v_order.ordered_at)
  where id = v_customer.id
  returning * into v_customer;

  if v_customer.whatsapp_opt_in then
    if coalesce(v_settings.send_thank_you, false) then
      insert into public.message_queue (restaurant_id, customer_id, order_id, kind, template, variables)
      values (v_rid, v_customer.id, v_order.id,
              case when v_is_new then 'welcome' else 'thank_you' end,
              case when v_is_new then 'welcome_first_visit' else 'thank_you_visit' end,
              jsonb_build_object(
                'name', coalesce(v_customer.name, 'there'),
                'restaurant', v_rname,
                'points_earned', v_points,
                'points_balance', v_customer.points_balance));
    end if;

    -- Feedback request (sent a few hours after the bill)
    select * into v_fb_auto from public.automations where restaurant_id = v_rid and kind = 'feedback' and enabled;
    if found then
      insert into public.feedback (restaurant_id, customer_id, order_id)
      values (v_rid, v_customer.id, v_order.id) returning token into v_fb_token;
      insert into public.message_queue (restaurant_id, customer_id, order_id, kind, template, variables, scheduled_at)
      values (v_rid, v_customer.id, v_order.id, 'feedback', 'feedback_request',
              jsonb_build_object('name', coalesce(v_customer.name, 'there'), 'restaurant', v_rname,
                                 'feedback_token', v_fb_token, 'message', v_fb_auto.message),
              now() + make_interval(hours => greatest(v_fb_auto.days, 0)));
    end if;
  end if;

  return jsonb_build_object(
    'result', 'processed',
    'customer_id', v_customer.id,
    'new_customer', v_is_new,
    'points_earned', v_points,
    'points_balance', v_customer.points_balance,
    'tier', v_tier.name);
end;
$$;

-- ---------- Daily automations (birthday, anniversary, win-back) ----------
-- Queues messages and gives bonus points. Safe to run more than once a day:
-- each customer gets each automation at most once per period.
create or replace function public.run_daily_automations(p_today date default (now() at time zone 'Asia/Kolkata')::date)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  a record;
  c record;
  v_count int := 0;
  v_text  text;
begin
  for a in select au.*, r.name as rname from public.automations au
           join public.restaurants r on r.id = au.restaurant_id and r.is_active
           where au.enabled and au.kind in ('birthday','anniversary','winback')
  loop
    for c in
      select cu.* from public.customers cu
      where cu.restaurant_id = a.restaurant_id and cu.whatsapp_opt_in
        and case a.kind
          when 'birthday' then cu.birthday is not null
               and extract(month from cu.birthday) = extract(month from p_today)
               and extract(day from cu.birthday) = extract(day from p_today)
          when 'anniversary' then cu.anniversary is not null
               and extract(month from cu.anniversary) = extract(month from p_today)
               and extract(day from cu.anniversary) = extract(day from p_today)
          when 'winback' then cu.last_visit_at is not null
               and cu.last_visit_at < p_today - make_interval(days => greatest(a.days, 1))
          end
        and not exists (
          select 1 from public.message_queue m
          where m.customer_id = cu.id and m.kind = a.kind
            and m.created_at > case when a.kind = 'winback'
                                    then greatest(cu.last_visit_at, now() - make_interval(days => greatest(a.days, 1)))
                                    else now() - interval '300 days' end)
    loop
      v_text := replace(replace(replace(a.message,
                  '{name}', coalesce(c.name, 'there')),
                  '{restaurant}', a.rname),
                  '{bonus}', a.bonus_points::text);
      insert into public.message_queue (restaurant_id, customer_id, kind, template, variables)
      values (a.restaurant_id, c.id, a.kind, a.kind,
              jsonb_build_object('name', coalesce(c.name, 'there'), 'restaurant', a.rname, 'message', v_text,
                                 'bonus', a.bonus_points));
      if a.bonus_points > 0 then
        insert into public.points_ledger (restaurant_id, customer_id, change, reason, note)
        values (a.restaurant_id, c.id, a.bonus_points, 'bonus', initcap(a.kind) || ' bonus');
        update public.customers set points_balance = points_balance + a.bonus_points where id = c.id;
      end if;
      v_count := v_count + 1;
    end loop;
  end loop;
  return jsonb_build_object('queued', v_count, 'date', p_today);
end;
$$;
