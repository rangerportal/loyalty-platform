// Netlify Function: the dashboard API (/api/app/*).
// Every query is filtered by the logged-in user's restaurant_id, so a
// restaurant can only ever see its own data.
//
// Roles: owner (everything), manager (everything except team), staff
// (customers, points and bills only).
//
// Env vars: DATABASE_URL (Neon), SESSION_SECRET (long random string).

import type { Config } from "@netlify/functions";
import { neon } from "@neondatabase/serverless";
import {
  hashPassword, verifyPassword, DUMMY_HASH,
  createSessionCookie, clearSessionCookie, readSession,
} from "../../lib/auth.ts";
import {
  type Sql, type Row, HttpError, json, UUID, EMAIL, body, str, optStr, num, dateOrNull, checkWriteOrigin,
  normalizePhone,
} from "../../lib/http.ts";

type Role = "owner" | "manager" | "staff";
interface Ctx { uid: string; rid: string; role: Role }

const MANAGERS: Role[] = ["owner", "manager"];
function need(ctx: Ctx, roles: Role[]) {
  if (!roles.includes(ctx.role)) throw new HttpError(403, "You don't have permission for this. Ask the owner.");
}

// ---------- Segments (shared by customer filters and campaigns) ----------
// Params: $1 restaurant id, $2 segment key, $3 tier id (or null)
export const SEGMENTS: Record<string, string> = {
  all: "All customers",
  new: "New (1 visit)",
  regular: "Regulars (3+ visits)",
  inactive: "Inactive 30+ days",
  inactive_60: "Inactive 60+ days",
  birthday_month: "Birthday this month",
  anniversary_month: "Anniversary this month",
  has_points: "100+ points to spend",
  big_spenders: "Spent ₹5,000+",
  joined_qr: "Joined by QR, no bill yet",
  tier: "Membership tier",
};
const SEGMENT_SQL = `
  c.restaurant_id = $1 and case $2::text
    when 'all' then true
    when 'new' then c.total_visits <= 1
    when 'regular' then c.total_visits >= 3
    when 'inactive' then c.last_visit_at < now() - interval '30 days'
    when 'inactive_60' then c.last_visit_at < now() - interval '60 days'
    when 'birthday_month' then extract(month from c.birthday) = extract(month from now() at time zone 'Asia/Kolkata')
    when 'anniversary_month' then extract(month from c.anniversary) = extract(month from now() at time zone 'Asia/Kolkata')
    when 'has_points' then c.points_balance >= 100
    when 'big_spenders' then c.total_spend >= 5000
    when 'joined_qr' then c.source = 'qr' and c.total_visits = 0
    when 'tier' then (public.tier_for(c.restaurant_id, c.total_spend)).id = $3::uuid
    else false end`;

function segmentParams(ctx: Ctx, segment: unknown, tierId: unknown): [string, string, string | null] {
  const seg = typeof segment === "string" && segment in SEGMENTS ? segment : "all";
  const tier = seg === "tier" && typeof tierId === "string" && UUID.test(tierId) ? tierId : null;
  if (seg === "tier" && !tier) throw new HttpError(400, "Choose a tier");
  return [ctx.rid, seg, tier];
}

// ---------- Auth ----------

async function signup(sql: Sql, req: Request, secret: string) {
  const b = await body(req);
  const name = str(b.name, "Your name", { max: 100 });
  const email = str(b.email, "Email", { max: 200 }).toLowerCase();
  const password = str(b.password, "Password", { min: 8, max: 200 });
  const restaurant = str(b.restaurant, "Restaurant name", { max: 120 });
  if (!EMAIL.test(email)) throw new HttpError(400, "Enter a valid email");
  const hash = await hashPassword(password);
  let rows: Row[];
  try {
    rows = await sql`
      with u as (
        insert into users (email, name, password_hash, last_login_at)
        values (${email}, ${name}, ${hash}, now()) returning id
      ), r as (
        insert into restaurants (name) values (${restaurant}) returning id
      ), m as (
        insert into restaurant_members (restaurant_id, user_id, role) select r.id, u.id, 'owner' from r, u
      ), o as (
        insert into outlets (restaurant_id, name) select id, 'Main Branch' from r
      )
      select u.id as uid, r.id as rid from u, r`;
  } catch (e) {
    if (String((e as Error).message).includes("users_email_key")) {
      throw new HttpError(409, "An account with this email already exists. Please log in.");
    }
    throw e;
  }
  return json({ ok: true }, 200, { "set-cookie": createSessionCookie(rows[0].uid, rows[0].rid, secret) });
}

async function login(sql: Sql, req: Request, secret: string) {
  const b = await body(req);
  const email = str(b.email, "Email").toLowerCase();
  const password = str(b.password, "Password");
  const [user] = await sql`
    select u.id, u.password_hash, m.restaurant_id
    from users u left join restaurant_members m on m.user_id = u.id
    where u.email = ${email} order by m.created_at limit 1`;
  const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, "Wrong email or password");
  if (!user.restaurant_id) throw new HttpError(403, "This account is not linked to a restaurant");
  await sql`update users set last_login_at = now() where id = ${user.id}`;
  return json({ ok: true }, 200, { "set-cookie": createSessionCookie(user.id, user.restaurant_id, secret) });
}

async function changePassword(sql: Sql, ctx: Ctx, req: Request) {
  const b = await body(req);
  const current = str(b.current, "Current password");
  const next = str(b.new, "New password", { min: 8, max: 200 });
  const [u] = await sql`select password_hash from users where id = ${ctx.uid}`;
  if (!u || !(await verifyPassword(current, u.password_hash))) throw new HttpError(400, "Current password is wrong");
  await sql`update users set password_hash = ${await hashPassword(next)} where id = ${ctx.uid}`;
  return json({ ok: true });
}

// ---------- Profile & settings ----------

async function me(sql: Sql, ctx: Ctx, origin: string) {
  const [info] = await sql`
    select u.name as user_name, u.email, m.role, r.id as restaurant_id, r.name as restaurant_name, r.plan, r.slug
    from users u
    join restaurant_members m on m.user_id = u.id and m.restaurant_id = ${ctx.rid}
    join restaurants r on r.id = m.restaurant_id
    where u.id = ${ctx.uid}`;
  const outlets = MANAGERS.includes(ctx.role) ? await sql`
    select id, name, petpooja_restaurant_id, webhook_secret, is_active,
           (select max(o.created_at) from orders o where o.outlet_id = outlets.id) as last_bill_at
    from outlets where restaurant_id = ${ctx.rid} order by created_at` : [];
  return json({
    ...info,
    join_url: `${origin}/join/?r=${info.slug}`,
    outlets: outlets.map(({ webhook_secret, ...o }) => ({
      ...o, webhook_url: `${origin}/api/petpooja?outlet=${o.id}&token=${webhook_secret}`,
    })),
  });
}

async function getSettings(sql: Sql, ctx: Ctx) {
  const [row] = await sql`
    select r.name as restaurant_name, r.phone, r.city, r.google_review_url,
           ls.earn_percent::float, ls.min_bill_amount::float, ls.welcome_bonus, ls.join_bonus,
           ls.send_thank_you, ls.tiers_enabled
    from restaurants r join loyalty_settings ls on ls.restaurant_id = r.id where r.id = ${ctx.rid}`;
  return json(row);
}

async function saveSettings(sql: Sql, ctx: Ctx, req: Request) {
  need(ctx, MANAGERS);
  const b = await body(req);
  const name = str(b.restaurant_name, "Restaurant name", { max: 120 });
  const review = optStr(b.google_review_url, 500);
  if (review && !/^https:\/\/[^\s]+$/.test(review)) throw new HttpError(400, "Google review link must start with https://");
  await sql.transaction([
    sql`update restaurants set name = ${name}, phone = ${optStr(b.phone, 20)}, city = ${optStr(b.city, 60)},
          google_review_url = ${review} where id = ${ctx.rid}`,
    sql`update loyalty_settings set
          earn_percent = ${num(b.earn_percent, "Points %", 0, 100)},
          min_bill_amount = ${num(b.min_bill_amount, "Minimum bill", 0, 10_000_000)},
          welcome_bonus = ${Math.floor(num(b.welcome_bonus, "Welcome bonus", 0, 1_000_000))},
          join_bonus = ${Math.floor(num(b.join_bonus ?? 0, "QR join bonus", 0, 1_000_000))},
          send_thank_you = ${b.send_thank_you !== false},
          tiers_enabled = ${b.tiers_enabled === true},
          updated_at = now()
        where restaurant_id = ${ctx.rid}`,
  ]);
  return json({ ok: true });
}

async function getTiers(sql: Sql, ctx: Ctx) {
  const tiers = await sql`
    select t.id, t.name, t.min_spend::float, t.earn_percent::float,
           (select count(*)::int from customers c where c.restaurant_id = t.restaurant_id
              and (public.tier_for(c.restaurant_id, c.total_spend)).id = t.id) as customers
    from loyalty_tiers t where t.restaurant_id = ${ctx.rid} order by t.min_spend`;
  return json({ tiers });
}

async function saveTiers(sql: Sql, ctx: Ctx, req: Request) {
  need(ctx, MANAGERS);
  const b = await body(req);
  if (!Array.isArray(b.tiers) || b.tiers.length > 8) throw new HttpError(400, "Up to 8 tiers");
  const tiers = b.tiers.map((t: Row, i: number) => ({
    id: typeof t.id === "string" && UUID.test(t.id) ? t.id : null,
    name: str(t.name, `Tier ${i + 1} name`, { max: 30 }),
    min_spend: num(t.min_spend, `Tier ${i + 1} spend`, 0, 100_000_000),
    earn_percent: num(t.earn_percent, `Tier ${i + 1} points %`, 0, 100),
  }));
  const names = new Set(tiers.map((t: Row) => t.name.toLowerCase()));
  if (names.size !== tiers.length) throw new HttpError(400, "Tier names must be different");
  const keep = tiers.filter((t: Row) => t.id).map((t: Row) => t.id);
  await sql.transaction([
    sql`delete from loyalty_tiers where restaurant_id = ${ctx.rid} and not (id = any(${keep}::uuid[]))`,
    // Rename to temporary names first so swapping two names doesn't clash
    sql`update loyalty_tiers set name = id::text where restaurant_id = ${ctx.rid}`,
    ...tiers.map((t: Row) => t.id
      ? sql`update loyalty_tiers set name = ${t.name}, min_spend = ${t.min_spend}, earn_percent = ${t.earn_percent}
            where id = ${t.id} and restaurant_id = ${ctx.rid}`
      : sql`insert into loyalty_tiers (restaurant_id, name, min_spend, earn_percent)
            values (${ctx.rid}, ${t.name}, ${t.min_spend}, ${t.earn_percent})`),
  ]);
  return getTiers(sql, ctx);
}

// ---------- Dashboard home ----------

async function stats(sql: Sql, ctx: Ctx) {
  const [totals] = await sql`
    select
      (select count(*)::int from customers where restaurant_id = ${ctx.rid}) as customers,
      (select count(*)::int from customers where restaurant_id = ${ctx.rid} and total_visits >= 2) as repeat_customers,
      (select count(*)::int from customers where restaurant_id = ${ctx.rid} and first_visit_at >= now() - interval '30 days') as new_customers_30d,
      (select count(*)::int from customers where restaurant_id = ${ctx.rid} and last_visit_at < now() - interval '30 days') as inactive_customers,
      (select count(*)::int from customers where restaurant_id = ${ctx.rid}
         and extract(month from birthday) = extract(month from now() at time zone 'Asia/Kolkata')) as birthdays_this_month,
      (select count(*)::int from orders where restaurant_id = ${ctx.rid} and status = 'completed' and ordered_at >= now() - interval '30 days') as bills_30d,
      (select coalesce(sum(amount), 0)::float from orders where restaurant_id = ${ctx.rid} and status = 'completed' and ordered_at >= now() - interval '30 days') as revenue_30d,
      (select coalesce(sum(points_balance), 0)::int from customers where restaurant_id = ${ctx.rid}) as points_outstanding,
      (select count(*)::int from message_queue where restaurant_id = ${ctx.rid} and status = 'pending') as messages_pending,
      (select round(avg(rating)::numeric, 1)::float from feedback where restaurant_id = ${ctx.rid} and rating is not null and submitted_at >= now() - interval '30 days') as rating_30d,
      (select count(*)::int from feedback where restaurant_id = ${ctx.rid} and rating <= 2 and submitted_at >= now() - interval '7 days') as bad_reviews_7d`;
  const daily = await sql`
    select to_char(d, 'YYYY-MM-DD') as day, count(o.id)::int as bills, coalesce(sum(o.amount), 0)::float as revenue
    from generate_series((now() at time zone 'Asia/Kolkata')::date - 13, (now() at time zone 'Asia/Kolkata')::date, interval '1 day') d
    left join orders o on o.restaurant_id = ${ctx.rid} and o.status = 'completed'
      and (o.ordered_at at time zone 'Asia/Kolkata')::date = d::date
    group by d order by d`;
  return json({ ...totals, daily });
}

// ---------- Customers ----------

async function listCustomers(sql: Sql, ctx: Ctx, url: URL) {
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 50);
  const [rid, seg, tier] = segmentParams(ctx, url.searchParams.get("segment"), url.searchParams.get("tier"));
  const sort = ({ recent: "c.last_visit_at desc nulls last", spend: "c.total_spend desc", points: "c.points_balance desc",
    visits: "c.total_visits desc", name: "c.name asc nulls last", newest: "c.created_at desc" } as Row)[url.searchParams.get("sort") ?? "recent"]
    ?? "c.last_visit_at desc nulls last";
  const page = Math.max(1, Math.min(10000, Number(url.searchParams.get("page")) || 1));
  const like = `%${q.replace(/[%_\\]/g, (ch) => "\\" + ch)}%`;
  const rows = await sql.query(`
    select c.id, c.name, c.phone, c.total_visits, c.total_spend::float, c.points_balance, c.last_visit_at,
           c.first_visit_at, c.source, (public.tier_for(c.restaurant_id, c.total_spend)).name as tier,
           count(*) over()::int as total_count
    from customers c
    where ${SEGMENT_SQL} and ($4 = '' or c.phone like $5 or c.name ilike $5)
    order by ${sort} limit 50 offset $6`, [rid, seg, tier, q, like, (page - 1) * 50]);
  return json({ customers: rows.map(({ total_count, ...r }: Row) => r), total: rows[0]?.total_count ?? 0, page });
}

function csvCell(v: unknown) {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formulas
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function exportCustomers(sql: Sql, ctx: Ctx) {
  need(ctx, MANAGERS);
  const rows = await sql`
    select c.name, c.phone, c.email, c.birthday, c.anniversary, c.total_visits, c.total_spend, c.points_balance,
           (public.tier_for(c.restaurant_id, c.total_spend)).name as tier,
           to_char(c.first_visit_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as first_visit,
           to_char(c.last_visit_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as last_visit,
           c.source, c.whatsapp_opt_in
    from customers c where c.restaurant_id = ${ctx.rid} order by c.total_spend desc`;
  const head = ["Name", "Phone", "Email", "Birthday", "Anniversary", "Visits", "Total spent", "Points", "Tier",
    "First visit", "Last visit", "Joined via", "WhatsApp OK"];
  const keys = ["name", "phone", "email", "birthday", "anniversary", "total_visits", "total_spend", "points_balance", "tier",
    "first_visit", "last_visit", "source", "whatsapp_opt_in"];
  const fmt = (v: unknown) => v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === "boolean" ? (v ? "Yes" : "No") : v;
  const csv = "﻿" + [head, ...rows.map((r) => keys.map((k) => fmt(r[k])))].map((r) => r.map(csvCell).join(",")).join("\r\n");
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="customers-${new Date().toISOString().slice(0, 10)}.csv"`,
      "cache-control": "no-store",
    },
  });
}

async function addCustomer(sql: Sql, ctx: Ctx, req: Request) {
  const b = await body(req);
  const phone = normalizePhone(b.phone);
  if (!phone) throw new HttpError(400, "Enter a valid 10-digit mobile number");
  const rows = await sql`
    insert into customers (restaurant_id, phone, name, birthday, anniversary, source)
    values (${ctx.rid}, ${phone}, ${optStr(b.name, 100)}, ${dateOrNull(b.birthday, "Birthday")}::date,
            ${dateOrNull(b.anniversary, "Anniversary")}::date, 'manual')
    on conflict (restaurant_id, phone) do nothing returning id`;
  if (!rows.length) throw new HttpError(409, "A customer with this number already exists");
  return json({ id: rows[0].id });
}

async function getCustomer(sql: Sql, ctx: Ctx, id: string) {
  if (!UUID.test(id)) throw new HttpError(404, "Customer not found");
  const [customer] = await sql`
    select c.id, c.name, c.phone, c.email, c.birthday, c.anniversary, c.total_visits, c.total_spend::float,
           c.points_balance, c.first_visit_at, c.last_visit_at, c.whatsapp_opt_in, c.source,
           (public.tier_for(c.restaurant_id, c.total_spend)).name as tier,
           (select round(avg(rating)::numeric, 1)::float from feedback f where f.customer_id = c.id and f.rating is not null) as avg_rating
    from customers c where c.id = ${id} and c.restaurant_id = ${ctx.rid}`;
  if (!customer) throw new HttpError(404, "Customer not found");
  const [ledger, orders, messages, feedback] = await Promise.all([
    sql`select change, reason, note, created_at from points_ledger
        where customer_id = ${id} and restaurant_id = ${ctx.rid} order by created_at desc limit 50`,
    sql`select petpooja_order_id, source, amount::float, status, points_earned, ordered_at from orders
        where customer_id = ${id} and restaurant_id = ${ctx.rid} order by ordered_at desc limit 50`,
    sql`select kind, status, scheduled_at, sent_at from message_queue
        where customer_id = ${id} and restaurant_id = ${ctx.rid} order by created_at desc limit 20`,
    sql`select rating, comment, submitted_at from feedback
        where customer_id = ${id} and restaurant_id = ${ctx.rid} and submitted_at is not null order by submitted_at desc limit 20`,
  ]);
  return json({ customer, ledger, orders, messages, feedback });
}

async function updateCustomer(sql: Sql, ctx: Ctx, id: string, req: Request) {
  if (!UUID.test(id)) throw new HttpError(404, "Customer not found");
  const b = await body(req);
  const email = optStr(b.email, 200);
  if (email && !EMAIL.test(email)) throw new HttpError(400, "Enter a valid email");
  const rows = await sql`
    update customers set
      name = ${optStr(b.name, 100)}, email = ${email},
      birthday = ${dateOrNull(b.birthday, "Birthday")}::date,
      anniversary = ${dateOrNull(b.anniversary, "Anniversary")}::date,
      whatsapp_opt_in = ${b.whatsapp_opt_in !== false}
    where id = ${id} and restaurant_id = ${ctx.rid} returning id`;
  if (!rows.length) throw new HttpError(404, "Customer not found");
  return json({ ok: true });
}

async function adjustPoints(sql: Sql, ctx: Ctx, id: string, req: Request) {
  if (!UUID.test(id)) throw new HttpError(404, "Customer not found");
  const b = await body(req);
  const type = b.type === "redeem" ? "redeem" : b.type === "add" ? "manual" : null;
  if (!type) throw new HttpError(400, "Choose redeem or add");
  if (type === "manual") need(ctx, MANAGERS);
  const points = Math.floor(num(b.points, "Points", 1, 1_000_000));
  const note = optStr(b.note, 200);
  const change = type === "redeem" ? -points : points;
  const rows = await sql`
    with c as (
      update customers set points_balance = points_balance + ${change}
      where id = ${id} and restaurant_id = ${ctx.rid} and points_balance + ${change} >= 0
      returning id, points_balance
    ), l as (
      insert into points_ledger (restaurant_id, customer_id, change, reason, note)
      select ${ctx.rid}, c.id, ${change}, ${type}, ${note} from c
    )
    select points_balance from c`;
  if (!rows.length) {
    const [exists] = await sql`select points_balance from customers where id = ${id} and restaurant_id = ${ctx.rid}`;
    if (!exists) throw new HttpError(404, "Customer not found");
    throw new HttpError(400, `Not enough points. Balance is ${exists.points_balance}.`);
  }
  return json({ ok: true, points_balance: rows[0].points_balance });
}

// ---------- Bills ----------

async function listOrders(sql: Sql, ctx: Ctx, url: URL) {
  const page = Math.max(1, Math.min(10000, Number(url.searchParams.get("page")) || 1));
  const status = url.searchParams.get("status") === "cancelled" ? "cancelled" : url.searchParams.get("status") === "completed" ? "completed" : "";
  const rows = await sql`
    select o.petpooja_order_id, o.source, o.amount::float, o.status, o.points_earned, o.ordered_at,
           c.id as customer_id, c.name as customer_name, c.phone, ot.name as outlet_name,
           count(*) over()::int as total_count
    from orders o left join customers c on c.id = o.customer_id join outlets ot on ot.id = o.outlet_id
    where o.restaurant_id = ${ctx.rid} and (${status} = '' or o.status = ${status})
    order by o.ordered_at desc limit 50 offset ${(page - 1) * 50}`;
  return json({ orders: rows.map(({ total_count, ...r }) => r), total: rows[0]?.total_count ?? 0, page });
}

// ---------- Campaigns ----------

function checkMessage(m: unknown) {
  const s = str(m, "Message", { max: 1000 });
  return s;
}

async function campaignAudience(sql: Sql, ctx: Ctx, url: URL) {
  need(ctx, MANAGERS);
  const p = segmentParams(ctx, url.searchParams.get("segment"), url.searchParams.get("tier"));
  const [r] = await sql.query(`select count(*)::int as n from customers c where ${SEGMENT_SQL} and c.whatsapp_opt_in`, p);
  return json({ count: r.n });
}

async function listCampaigns(sql: Sql, ctx: Ctx) {
  need(ctx, MANAGERS);
  const campaigns = await sql`
    select c.id, c.name, c.segment, c.message, c.bonus_points, c.recipients, c.scheduled_at, c.created_at,
           case when c.status = 'cancelled' then 'cancelled' when c.scheduled_at > now() then 'scheduled' else 'sent' end as status,
           (select count(*)::int from message_queue m where m.campaign_id = c.id and m.status = 'sent') as delivered,
           (select count(*)::int from orders o join message_queue m on m.customer_id = o.customer_id and m.campaign_id = c.id
              where o.ordered_at > c.scheduled_at and o.ordered_at < c.scheduled_at + interval '14 days' and o.status = 'completed') as visits_after
    from campaigns c where c.restaurant_id = ${ctx.rid} order by c.created_at desc limit 100`;
  return json({ campaigns, segments: SEGMENTS });
}

async function createCampaign(sql: Sql, ctx: Ctx, req: Request) {
  need(ctx, MANAGERS);
  const b = await body(req);
  const name = str(b.name, "Campaign name", { max: 100 });
  const message = checkMessage(b.message);
  const bonus = Math.floor(num(b.bonus_points ?? 0, "Bonus points", 0, 100_000));
  const [rid, seg, tier] = segmentParams(ctx, b.segment, b.tier);
  let when = new Date();
  if (b.scheduled_at) {
    when = new Date(String(b.scheduled_at));
    if (isNaN(when.getTime())) throw new HttpError(400, "Invalid schedule time");
    if (when.getTime() > Date.now() + 90 * 86400000) throw new HttpError(400, "Schedule within the next 90 days");
    if (when.getTime() < Date.now()) when = new Date();
  }
  // One statement: create the campaign, queue a message per customer, give bonus points.
  const [r] = await sql.query(`
    with aud as (
      select c.id, c.name, c.points_balance from customers c where ${SEGMENT_SQL} and c.whatsapp_opt_in
    ), rest as (select name from restaurants where id = $1),
    cam as (
      insert into campaigns (restaurant_id, name, segment, message, bonus_points, scheduled_at, created_by, recipients)
      select $1, $4, $2, $5, $6, $7, $8, (select count(*) from aud) returning id, scheduled_at, recipients
    ), q as (
      insert into message_queue (restaurant_id, customer_id, campaign_id, kind, template, variables, scheduled_at)
      select $1, aud.id, cam.id, 'campaign', 'campaign', jsonb_build_object('message',
        replace(replace(replace(replace($5, '{name}', coalesce(aud.name, 'there')), '{restaurant}', rest.name),
          '{points}', (aud.points_balance + $6)::text), '{bonus}', $6::text)), cam.scheduled_at
      from aud, cam, rest
    ), pts as (
      update customers set points_balance = points_balance + $6
      where $6 > 0 and id in (select id from aud) returning id
    ), led as (
      insert into points_ledger (restaurant_id, customer_id, change, reason, note)
      select $1, id, $6, 'bonus', 'Campaign: ' || $4 from pts
    )
    select id, recipients from cam`,
    [rid, seg, tier, name, message, bonus, when.toISOString(), ctx.uid]);
  return json(r);
}

async function cancelCampaign(sql: Sql, ctx: Ctx, id: string) {
  need(ctx, MANAGERS);
  if (!UUID.test(id)) throw new HttpError(404, "Campaign not found");
  const rows = await sql`
    update campaigns set status = 'cancelled' where id = ${id} and restaurant_id = ${ctx.rid}
      and status <> 'cancelled' and scheduled_at > now() returning id, bonus_points`;
  if (!rows.length) throw new HttpError(400, "Only scheduled campaigns that haven't gone out can be cancelled");
  await sql`update message_queue set status = 'skipped', error = 'campaign cancelled' where campaign_id = ${id} and status = 'pending'`;
  return json({ ok: true });
}

// ---------- Automations ----------

async function getAutomations(sql: Sql, ctx: Ctx) {
  need(ctx, MANAGERS);
  const rows = await sql`
    select a.kind, a.enabled, a.days, a.bonus_points, a.message,
           (select count(*)::int from message_queue m where m.restaurant_id = a.restaurant_id and m.kind = a.kind
              and m.created_at >= now() - interval '30 days') as sent_30d
    from automations a where a.restaurant_id = ${ctx.rid}
    order by array_position(array['birthday','anniversary','winback','feedback'], a.kind)`;
  return json({ automations: rows });
}

async function saveAutomation(sql: Sql, ctx: Ctx, kind: string, req: Request) {
  need(ctx, MANAGERS);
  if (!["birthday", "anniversary", "winback", "feedback"].includes(kind)) throw new HttpError(404, "Not found");
  const b = await body(req);
  const days = kind === "winback" ? Math.floor(num(b.days, "Days", 7, 365))
    : kind === "feedback" ? Math.floor(num(b.days, "Hours", 0, 72)) : 0;
  const rows = await sql`
    update automations set enabled = ${b.enabled === true}, days = ${days},
      bonus_points = ${kind === "feedback" ? 0 : Math.floor(num(b.bonus_points ?? 0, "Bonus points", 0, 100_000))},
      message = ${checkMessage(b.message)}, updated_at = now()
    where restaurant_id = ${ctx.rid} and kind = ${kind} returning kind`;
  if (!rows.length) throw new HttpError(404, "Not found");
  return json({ ok: true });
}

// ---------- Feedback ----------

async function listFeedback(sql: Sql, ctx: Ctx, url: URL) {
  const rating = Number(url.searchParams.get("rating")) || 0;
  const page = Math.max(1, Math.min(10000, Number(url.searchParams.get("page")) || 1));
  const [summary] = await sql`
    select count(*) filter (where rating is not null)::int as responses,
           count(*)::int as requested,
           round(avg(rating)::numeric, 1)::float as average,
           count(*) filter (where rating = 5)::int as r5, count(*) filter (where rating = 4)::int as r4,
           count(*) filter (where rating = 3)::int as r3, count(*) filter (where rating = 2)::int as r2,
           count(*) filter (where rating = 1)::int as r1
    from feedback where restaurant_id = ${ctx.rid}`;
  const rows = await sql`
    select f.rating, f.comment, f.submitted_at, c.id as customer_id, c.name as customer_name, c.phone,
           count(*) over()::int as total_count
    from feedback f left join customers c on c.id = f.customer_id
    where f.restaurant_id = ${ctx.rid} and f.submitted_at is not null and (${rating} = 0 or f.rating = ${rating})
    order by f.submitted_at desc limit 50 offset ${(page - 1) * 50}`;
  return json({ summary, feedback: rows.map(({ total_count, ...r }) => r), total: rows[0]?.total_count ?? 0, page });
}

// ---------- Reports ----------

async function reports(sql: Sql, ctx: Ctx, url: URL) {
  need(ctx, MANAGERS);
  const days = [7, 30, 90, 365].includes(Number(url.searchParams.get("days"))) ? Number(url.searchParams.get("days")) : 30;
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const [summary, bySource, top, weekly, weekday, tiers] = await Promise.all([
    sql`select count(*)::int as bills, coalesce(sum(o.amount), 0)::float as revenue,
               coalesce(avg(o.amount), 0)::float as avg_bill,
               count(distinct o.customer_id)::int as customers,
               count(distinct o.customer_id) filter (where c.first_visit_at >= ${since})::int as new_customers,
               count(distinct o.customer_id) filter (where c.first_visit_at < ${since})::int as returning_customers,
               coalesce(sum(o.amount) filter (where c.first_visit_at < ${since}), 0)::float as returning_revenue,
               (select coalesce(-sum(change), 0)::int from points_ledger where restaurant_id = ${ctx.rid} and reason = 'redeem' and created_at >= ${since}) as points_redeemed,
               (select coalesce(sum(change), 0)::int from points_ledger where restaurant_id = ${ctx.rid} and change > 0 and reason <> 'reversal' and created_at >= ${since}) as points_issued
        from orders o left join customers c on c.id = o.customer_id
        where o.restaurant_id = ${ctx.rid} and o.status = 'completed' and o.ordered_at >= ${since}`,
    sql`select coalesce(nullif(source, ''), 'Other') as source, count(*)::int as bills, sum(amount)::float as revenue
        from orders where restaurant_id = ${ctx.rid} and status = 'completed' and ordered_at >= ${since}
        group by 1 order by revenue desc`,
    sql`select c.id, c.name, c.phone, count(*)::int as visits, sum(o.amount)::float as spend
        from orders o join customers c on c.id = o.customer_id
        where o.restaurant_id = ${ctx.rid} and o.status = 'completed' and o.ordered_at >= ${since}
        group by c.id order by spend desc limit 10`,
    sql`select to_char(w, 'YYYY-MM-DD') as week,
               count(distinct o.customer_id) filter (where c.first_visit_at >= w)::int as new_customers,
               count(distinct o.customer_id) filter (where c.first_visit_at < w)::int as returning_customers
        from generate_series(date_trunc('week', now() at time zone 'Asia/Kolkata') - interval '7 weeks',
                             date_trunc('week', now() at time zone 'Asia/Kolkata'), interval '1 week') w
        left join orders o on o.restaurant_id = ${ctx.rid} and o.status = 'completed'
          and (o.ordered_at at time zone 'Asia/Kolkata') >= w and (o.ordered_at at time zone 'Asia/Kolkata') < w + interval '1 week'
        left join customers c on c.id = o.customer_id
        group by w order by w`,
    sql`select extract(isodow from o.ordered_at at time zone 'Asia/Kolkata')::int as dow, count(*)::int as bills,
               sum(o.amount)::float as revenue
        from orders o where o.restaurant_id = ${ctx.rid} and o.status = 'completed' and o.ordered_at >= ${since}
        group by 1 order by 1`,
    sql`select coalesce((public.tier_for(c.restaurant_id, c.total_spend)).name, 'No tier') as tier, count(*)::int as customers
        from customers c where c.restaurant_id = ${ctx.rid} group by 1 order by 2 desc`,
  ]);
  return json({ days, summary: summary[0], by_source: bySource, top_customers: top, weekly, weekday, tiers });
}

// ---------- Messages outbox ----------

async function listMessages(sql: Sql, ctx: Ctx, url: URL) {
  need(ctx, MANAGERS);
  const page = Math.max(1, Math.min(10000, Number(url.searchParams.get("page")) || 1));
  const rows = await sql`
    select m.kind, m.status, m.scheduled_at, m.sent_at, m.variables->>'message' as message, m.template,
           c.id as customer_id, c.name as customer_name, c.phone, count(*) over()::int as total_count
    from message_queue m join customers c on c.id = m.customer_id
    where m.restaurant_id = ${ctx.rid} order by m.created_at desc limit 50 offset ${(page - 1) * 50}`;
  return json({ messages: rows.map(({ total_count, ...r }) => r), total: rows[0]?.total_count ?? 0, page });
}

// ---------- Branches ----------

async function addOutlet(sql: Sql, ctx: Ctx, req: Request) {
  need(ctx, MANAGERS);
  const b = await body(req);
  const name = str(b.name, "Branch name", { max: 100 });
  await sql`insert into outlets (restaurant_id, name) values (${ctx.rid}, ${name})`;
  return json({ ok: true });
}

async function updateOutlet(sql: Sql, ctx: Ctx, id: string, req: Request) {
  need(ctx, MANAGERS);
  if (!UUID.test(id)) throw new HttpError(404, "Branch not found");
  const b = await body(req);
  const rows = await sql`
    update outlets set name = ${str(b.name, "Branch name", { max: 100 })},
      petpooja_restaurant_id = ${optStr(b.petpooja_restaurant_id, 60)}, is_active = ${b.is_active !== false}
    where id = ${id} and restaurant_id = ${ctx.rid} returning id`;
  if (!rows.length) throw new HttpError(404, "Branch not found");
  return json({ ok: true });
}

const SAMPLE_PEOPLE = [
  ["Aarav Sharma", "9810011001"], ["Priya Patel", "9820022002"], ["Rohan Das", "9830033003"],
  ["Ananya Iyer", "9840044004"], ["Kabir Singh", "9850055005"], ["Meera Nair", "9860066006"],
];

async function testBill(sql: Sql, ctx: Ctx, req: Request) {
  need(ctx, MANAGERS);
  const b = await body(req);
  const outletId = typeof b.outlet_id === "string" && UUID.test(b.outlet_id) ? b.outlet_id : null;
  const [outlet] = await sql`
    select id from outlets where restaurant_id = ${ctx.rid} and (${outletId}::uuid is null or id = ${outletId}::uuid)
    order by created_at limit 1`;
  if (!outlet) throw new HttpError(404, "Branch not found");
  const [name, phone] = SAMPLE_PEOPLE[Math.floor(Math.random() * SAMPLE_PEOPLE.length)];
  const amount = 150 + Math.floor(Math.random() * 18) * 50;
  const source = ["Dine In", "Takeaway", "Zomato", "Swiggy"][Math.floor(Math.random() * 4)];
  const orderId = `TEST-${Date.now().toString(36).toUpperCase()}`;
  const [row] = await sql`
    select process_order(${outlet.id}::uuid, ${orderId}, ${phone}, ${name}, ${amount}::numeric,
                         'completed', ${source}, '[]'::jsonb, now()) as result`;
  return json({ ...row.result, name, phone, amount, source });
}

// ---------- Team ----------

async function listTeam(sql: Sql, ctx: Ctx) {
  need(ctx, MANAGERS);
  const team = await sql`
    select u.id, u.name, u.email, m.role, u.last_login_at, m.created_at
    from restaurant_members m join users u on u.id = m.user_id
    where m.restaurant_id = ${ctx.rid}
    order by array_position(array['owner','manager','staff'], m.role), m.created_at`;
  return json({ team, me: ctx.uid });
}

async function addTeam(sql: Sql, ctx: Ctx, req: Request) {
  need(ctx, ["owner"]);
  const b = await body(req);
  const name = str(b.name, "Name", { max: 100 });
  const email = str(b.email, "Email", { max: 200 }).toLowerCase();
  if (!EMAIL.test(email)) throw new HttpError(400, "Enter a valid email");
  const role = b.role === "manager" ? "manager" : "staff";
  const password = str(b.password, "Password", { min: 8, max: 200 });
  const [existing] = await sql`select id from users where email = ${email}`;
  if (existing) throw new HttpError(409, "This email already has an account");
  await sql`
    with u as (insert into users (email, name, password_hash) values (${email}, ${name}, ${await hashPassword(password)}) returning id)
    insert into restaurant_members (restaurant_id, user_id, role) select ${ctx.rid}, id, ${role} from u`;
  return json({ ok: true });
}

async function updateTeam(sql: Sql, ctx: Ctx, uid: string, req: Request) {
  need(ctx, ["owner"]);
  if (!UUID.test(uid) || uid === ctx.uid) throw new HttpError(400, "You can't change your own access");
  const b = await body(req);
  if (b.remove === true) {
    const rows = await sql`delete from restaurant_members where restaurant_id = ${ctx.rid} and user_id = ${uid} and role <> 'owner' returning user_id`;
    if (!rows.length) throw new HttpError(404, "Team member not found");
    // Remove the login too if it isn't used by any other restaurant
    await sql`delete from users where id = ${uid} and not exists (select 1 from restaurant_members where user_id = ${uid})`;
    return json({ ok: true });
  }
  const role = b.role === "manager" ? "manager" : "staff";
  const rows = await sql`update restaurant_members set role = ${role}
    where restaurant_id = ${ctx.rid} and user_id = ${uid} and role <> 'owner' returning user_id`;
  if (!rows.length) throw new HttpError(404, "Team member not found");
  if (typeof b.password === "string" && b.password) {
    const pw = str(b.password, "Password", { min: 8, max: 200 });
    await sql`update users set password_hash = ${await hashPassword(pw)} where id = ${uid}`;
  }
  return json({ ok: true });
}

// ---------- Router ----------

export default async (req: Request) => {
  const dbUrl = Netlify.env.get("DATABASE_URL");
  const secret = Netlify.env.get("SESSION_SECRET");
  if (!dbUrl || !secret || secret.length < 32) return json({ error: "Server not configured" }, 500);
  return handle(req, neon(dbUrl), secret);
};

// Separated from the default export so tests can pass in a local database.
export async function handle(req: Request, sql: Sql, secret: string): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/app/, "").replace(/\/+$/, "") || "/";
  const method = req.method;

  try {
    checkWriteOrigin(req, url);
    if (method === "POST" && path === "/signup") return await signup(sql, req, secret);
    if (method === "POST" && path === "/login") return await login(sql, req, secret);
    if (method === "POST" && path === "/logout") return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });

    const s = readSession(req, secret);
    if (!s) throw new HttpError(401, "Please log in");
    const [m] = await sql`select role from restaurant_members where user_id = ${s.uid} and restaurant_id = ${s.rid}`;
    if (!m) throw new HttpError(401, "Please log in again");
    const ctx: Ctx = { uid: s.uid, rid: s.rid, role: m.role };

    const route = `${method} ${path}`;
    switch (route) {
      case "GET /me": return await me(sql, ctx, url.origin);
      case "PUT /password": return await changePassword(sql, ctx, req);
      case "GET /stats": return await stats(sql, ctx);
      case "GET /settings": return await getSettings(sql, ctx);
      case "PUT /settings": return await saveSettings(sql, ctx, req);
      case "GET /tiers": return await getTiers(sql, ctx);
      case "PUT /tiers": return await saveTiers(sql, ctx, req);
      case "GET /customers": return await listCustomers(sql, ctx, url);
      case "POST /customers": return await addCustomer(sql, ctx, req);
      case "GET /customers.csv": return await exportCustomers(sql, ctx);
      case "GET /orders": return await listOrders(sql, ctx, url);
      case "GET /campaigns": return await listCampaigns(sql, ctx);
      case "POST /campaigns": return await createCampaign(sql, ctx, req);
      case "GET /campaigns/audience": return await campaignAudience(sql, ctx, url);
      case "GET /automations": return await getAutomations(sql, ctx);
      case "GET /feedback": return await listFeedback(sql, ctx, url);
      case "GET /reports": return await reports(sql, ctx, url);
      case "GET /messages": return await listMessages(sql, ctx, url);
      case "POST /outlets": return await addOutlet(sql, ctx, req);
      case "POST /test-bill": return await testBill(sql, ctx, req);
      case "GET /team": return await listTeam(sql, ctx);
      case "POST /team": return await addTeam(sql, ctx, req);
    }
    let mm: RegExpMatchArray | null;
    if ((mm = path.match(/^\/customers\/([^/]+)$/))) {
      if (method === "GET") return await getCustomer(sql, ctx, mm[1]);
      if (method === "PUT") return await updateCustomer(sql, ctx, mm[1], req);
    }
    if ((mm = path.match(/^\/customers\/([^/]+)\/points$/)) && method === "POST") return await adjustPoints(sql, ctx, mm[1], req);
    if ((mm = path.match(/^\/campaigns\/([^/]+)\/cancel$/)) && method === "POST") return await cancelCampaign(sql, ctx, mm[1]);
    if ((mm = path.match(/^\/automations\/([a-z]+)$/)) && method === "PUT") return await saveAutomation(sql, ctx, mm[1], req);
    if ((mm = path.match(/^\/outlets\/([^/]+)$/)) && method === "PUT") return await updateOutlet(sql, ctx, mm[1], req);
    if ((mm = path.match(/^\/team\/([^/]+)$/)) && method === "PUT") return await updateTeam(sql, ctx, mm[1], req);
    return json({ error: "Not found" }, 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
}

export const config: Config = {
  path: "/api/app/*",
};
