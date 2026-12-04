// Netlify Function: the dashboard API (/api/app/*).
// Every query is filtered by the logged-in user's restaurant_id, so a
// restaurant can only ever see its own data.
//
// Env vars: DATABASE_URL (Neon), SESSION_SECRET (long random string).

import type { Config } from "@netlify/functions";
import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import {
  hashPassword, verifyPassword, DUMMY_HASH,
  createSessionCookie, clearSessionCookie, readSession, type Session,
} from "../../lib/auth.ts";

type Sql = NeonQueryFunction<false, false>;
type Row = Record<string, any>;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function body(req: Request): Promise<Row> {
  try { return (await req.json()) ?? {}; } catch { throw new HttpError(400, "Invalid request"); }
}

function str(v: unknown, field: string, { min = 1, max = 200 } = {}): string {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length < min) throw new HttpError(400, `${field} is required`);
  if (s.length > max) throw new HttpError(400, `${field} is too long`);
  return s;
}

function num(v: unknown, field: string, minV: number, maxV: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || n < minV || n > maxV) throw new HttpError(400, `${field} must be between ${minV} and ${maxV}`);
  return n;
}

// ---------- Auth routes ----------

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
        insert into restaurant_members (restaurant_id, user_id, role)
        select r.id, u.id, 'owner' from r, u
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
  const { uid, rid } = rows[0];
  return json({ ok: true }, 200, { "set-cookie": createSessionCookie(uid, rid, secret) });
}

async function login(sql: Sql, req: Request, secret: string) {
  const b = await body(req);
  const email = str(b.email, "Email").toLowerCase();
  const password = str(b.password, "Password");
  const [user] = await sql`
    select u.id, u.password_hash, m.restaurant_id
    from users u left join restaurant_members m on m.user_id = u.id
    where u.email = ${email}
    order by m.created_at limit 1`;
  const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, "Wrong email or password");
  if (!user.restaurant_id) throw new HttpError(403, "This account is not linked to a restaurant");
  await sql`update users set last_login_at = now() where id = ${user.id}`;
  return json({ ok: true }, 200, { "set-cookie": createSessionCookie(user.id, user.restaurant_id, secret) });
}

// ---------- Dashboard routes (need a session) ----------

async function me(sql: Sql, s: Session, origin: string) {
  const [info] = await sql`
    select u.name as user_name, u.email, m.role, r.id as restaurant_id, r.name as restaurant_name, r.plan
    from users u
    join restaurant_members m on m.user_id = u.id and m.restaurant_id = ${s.rid}
    join restaurants r on r.id = m.restaurant_id
    where u.id = ${s.uid}`;
  if (!info) throw new HttpError(401, "Please log in again");
  const outlets = await sql`
    select id, name, petpooja_restaurant_id, webhook_secret, is_active,
           (select max(o.created_at) from orders o where o.outlet_id = outlets.id) as last_bill_at
    from outlets where restaurant_id = ${s.rid} order by created_at`;
  return json({
    ...info,
    outlets: outlets.map((o) => ({
      ...o,
      webhook_url: `${origin}/api/petpooja?outlet=${o.id}&token=${o.webhook_secret}`,
      webhook_secret: undefined,
    })),
  });
}

async function stats(sql: Sql, s: Session) {
  const [totals] = await sql`
    select
      (select count(*)::int from customers where restaurant_id = ${s.rid}) as customers,
      (select count(*)::int from customers where restaurant_id = ${s.rid} and total_visits >= 2) as repeat_customers,
      (select count(*)::int from customers where restaurant_id = ${s.rid} and first_visit_at >= now() - interval '30 days') as new_customers_30d,
      (select count(*)::int from customers where restaurant_id = ${s.rid} and last_visit_at < now() - interval '30 days') as inactive_customers,
      (select count(*)::int from orders where restaurant_id = ${s.rid} and status = 'completed' and ordered_at >= now() - interval '30 days') as bills_30d,
      (select coalesce(sum(amount), 0)::float from orders where restaurant_id = ${s.rid} and status = 'completed' and ordered_at >= now() - interval '30 days') as revenue_30d,
      (select coalesce(sum(points_balance), 0)::int from customers where restaurant_id = ${s.rid}) as points_outstanding,
      (select count(*)::int from message_queue where restaurant_id = ${s.rid} and status = 'pending') as messages_pending`;
  const daily = await sql`
    select to_char(d, 'YYYY-MM-DD') as day,
           count(o.id)::int as bills,
           coalesce(sum(o.amount), 0)::float as revenue
    from generate_series((now() at time zone 'Asia/Kolkata')::date - 13, (now() at time zone 'Asia/Kolkata')::date, interval '1 day') d
    left join orders o on o.restaurant_id = ${s.rid} and o.status = 'completed'
      and (o.ordered_at at time zone 'Asia/Kolkata')::date = d::date
    group by d order by d`;
  return json({ ...totals, daily });
}

async function listCustomers(sql: Sql, s: Session, url: URL) {
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 50);
  const segment = url.searchParams.get("segment") ?? "all";
  const page = Math.max(1, Math.min(1000, Number(url.searchParams.get("page")) || 1));
  const like = `%${q.replace(/[%_\\]/g, (c) => "\\" + c)}%`;
  const rows = await sql`
    select id, name, phone, total_visits, total_spend::float, points_balance, last_visit_at, first_visit_at,
           count(*) over()::int as total_count
    from customers
    where restaurant_id = ${s.rid}
      and (${q} = '' or phone like ${like} or name ilike ${like})
      and case ${segment}
            when 'new' then total_visits = 1
            when 'regular' then total_visits >= 3
            when 'inactive' then last_visit_at < now() - interval '30 days'
            else true end
    order by last_visit_at desc nulls last
    limit 50 offset ${(page - 1) * 50}`;
  return json({ customers: rows.map(({ total_count, ...r }) => r), total: rows[0]?.total_count ?? 0, page });
}

async function getCustomer(sql: Sql, s: Session, id: string) {
  if (!UUID.test(id)) throw new HttpError(404, "Customer not found");
  const [customer] = await sql`
    select id, name, phone, email, birthday, anniversary, total_visits, total_spend::float, points_balance,
           first_visit_at, last_visit_at, whatsapp_opt_in
    from customers where id = ${id} and restaurant_id = ${s.rid}`;
  if (!customer) throw new HttpError(404, "Customer not found");
  const ledger = await sql`
    select change, reason, note, created_at from points_ledger
    where customer_id = ${id} and restaurant_id = ${s.rid} order by created_at desc limit 50`;
  const orders = await sql`
    select petpooja_order_id, source, amount::float, status, points_earned, ordered_at from orders
    where customer_id = ${id} and restaurant_id = ${s.rid} order by ordered_at desc limit 50`;
  return json({ customer, ledger, orders });
}

async function updateCustomer(sql: Sql, s: Session, id: string, req: Request) {
  if (!UUID.test(id)) throw new HttpError(404, "Customer not found");
  const b = await body(req);
  const date = (v: unknown, f: string) => {
    if (v === null || v === "" || v === undefined) return null;
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new HttpError(400, `${f} must be a date`);
    return v;
  };
  const name = typeof b.name === "string" ? b.name.trim().slice(0, 100) || null : null;
  const rows = await sql`
    update customers set
      name = ${name},
      birthday = ${date(b.birthday, "Birthday")}::date,
      anniversary = ${date(b.anniversary, "Anniversary")}::date,
      whatsapp_opt_in = ${b.whatsapp_opt_in !== false}
    where id = ${id} and restaurant_id = ${s.rid} returning id`;
  if (!rows.length) throw new HttpError(404, "Customer not found");
  return json({ ok: true });
}

async function adjustPoints(sql: Sql, s: Session, id: string, req: Request) {
  if (!UUID.test(id)) throw new HttpError(404, "Customer not found");
  const b = await body(req);
  const type = b.type === "redeem" ? "redeem" : b.type === "add" ? "manual" : null;
  if (!type) throw new HttpError(400, "Choose redeem or add");
  const points = Math.floor(num(b.points, "Points", 1, 1_000_000));
  const note = typeof b.note === "string" ? b.note.trim().slice(0, 200) || null : null;
  const change = type === "redeem" ? -points : points;
  const rows = await sql`
    with c as (
      update customers set points_balance = points_balance + ${change}
      where id = ${id} and restaurant_id = ${s.rid} and points_balance + ${change} >= 0
      returning id, points_balance
    ), l as (
      insert into points_ledger (restaurant_id, customer_id, change, reason, note)
      select ${s.rid}, c.id, ${change}, ${type}, ${note} from c
    )
    select points_balance from c`;
  if (!rows.length) {
    const [exists] = await sql`select points_balance from customers where id = ${id} and restaurant_id = ${s.rid}`;
    if (!exists) throw new HttpError(404, "Customer not found");
    throw new HttpError(400, `Not enough points. Balance is ${exists.points_balance}.`);
  }
  return json({ ok: true, points_balance: rows[0].points_balance });
}

async function listOrders(sql: Sql, s: Session, url: URL) {
  const page = Math.max(1, Math.min(1000, Number(url.searchParams.get("page")) || 1));
  const rows = await sql`
    select o.petpooja_order_id, o.source, o.amount::float, o.status, o.points_earned, o.ordered_at,
           c.id as customer_id, c.name as customer_name, c.phone, ot.name as outlet_name,
           count(*) over()::int as total_count
    from orders o
    left join customers c on c.id = o.customer_id
    join outlets ot on ot.id = o.outlet_id
    where o.restaurant_id = ${s.rid}
    order by o.ordered_at desc
    limit 50 offset ${(page - 1) * 50}`;
  return json({ orders: rows.map(({ total_count, ...r }) => r), total: rows[0]?.total_count ?? 0, page });
}

async function getSettings(sql: Sql, s: Session) {
  const [row] = await sql`
    select r.name as restaurant_name, ls.earn_percent::float, ls.min_bill_amount::float, ls.welcome_bonus,
           ls.send_thank_you
    from restaurants r join loyalty_settings ls on ls.restaurant_id = r.id where r.id = ${s.rid}`;
  return json(row);
}

async function saveSettings(sql: Sql, s: Session, req: Request) {
  const b = await body(req);
  const name = str(b.restaurant_name, "Restaurant name", { max: 120 });
  const earn = num(b.earn_percent, "Points %", 0, 100);
  const minBill = num(b.min_bill_amount, "Minimum bill", 0, 10_000_000);
  const welcome = Math.floor(num(b.welcome_bonus, "Welcome bonus", 0, 1_000_000));
  const thankYou = b.send_thank_you !== false;
  await sql.transaction([
    sql`update restaurants set name = ${name} where id = ${s.rid}`,
    sql`update loyalty_settings set earn_percent = ${earn}, min_bill_amount = ${minBill},
          welcome_bonus = ${welcome}, send_thank_you = ${thankYou}, updated_at = now()
        where restaurant_id = ${s.rid}`,
  ]);
  return json({ ok: true });
}

async function addOutlet(sql: Sql, s: Session, req: Request) {
  const b = await body(req);
  const name = str(b.name, "Branch name", { max: 100 });
  const [{ count }] = await sql`select count(*)::int as count from outlets where restaurant_id = ${s.rid}`;
  if (count >= 50) throw new HttpError(400, "Branch limit reached");
  await sql`insert into outlets (restaurant_id, name) values (${s.rid}, ${name})`;
  return json({ ok: true });
}

const SAMPLE_PEOPLE = [
  ["Aarav Sharma", "9810011001"], ["Priya Patel", "9820022002"], ["Rohan Das", "9830033003"],
  ["Ananya Iyer", "9840044004"], ["Kabir Singh", "9850055005"], ["Meera Nair", "9860066006"],
];

async function testBill(sql: Sql, s: Session, req: Request) {
  const b = await body(req);
  const outletId = typeof b.outlet_id === "string" && UUID.test(b.outlet_id) ? b.outlet_id : null;
  const [outlet] = await sql`
    select id from outlets where restaurant_id = ${s.rid} and (${outletId}::uuid is null or id = ${outletId}::uuid)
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

  // Block cross-site form posts: every write must be JSON (browsers can't send
  // that cross-site without permission), and must come from this site.
  if (method !== "GET") {
    const type = req.headers.get("content-type") ?? "";
    const origin = req.headers.get("origin");
    if (!type.includes("application/json") || (origin && origin !== url.origin)) {
      return json({ error: "Invalid request" }, 403);
    }
  }

  try {
    if (method === "POST" && path === "/signup") return await signup(sql, req, secret);
    if (method === "POST" && path === "/login") return await login(sql, req, secret);
    if (method === "POST" && path === "/logout") return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });

    const s = readSession(req, secret);
    if (!s) throw new HttpError(401, "Please log in");

    if (method === "GET" && path === "/me") return await me(sql, s, url.origin);
    if (method === "GET" && path === "/stats") return await stats(sql, s);
    if (method === "GET" && path === "/customers") return await listCustomers(sql, s, url);
    if (method === "GET" && path === "/orders") return await listOrders(sql, s, url);
    if (method === "GET" && path === "/settings") return await getSettings(sql, s);
    if (method === "PUT" && path === "/settings") return await saveSettings(sql, s, req);
    if (method === "POST" && path === "/outlets") return await addOutlet(sql, s, req);
    if (method === "POST" && path === "/test-bill") return await testBill(sql, s, req);

    const m = path.match(/^\/customers\/([^/]+)(\/points)?$/);
    if (m) {
      if (method === "GET" && !m[2]) return await getCustomer(sql, s, m[1]);
      if (method === "PUT" && !m[2]) return await updateCustomer(sql, s, m[1], req);
      if (method === "POST" && m[2]) return await adjustPoints(sql, s, m[1], req);
    }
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
