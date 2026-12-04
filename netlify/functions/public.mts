// Netlify Function: public API for customers (/api/public/*).
// No login. Used by the QR join page and the feedback page.
//   GET  /api/public/r/:slug            restaurant name, join bonus, tiers
//   POST /api/public/r/:slug/join       join the loyalty program
//   POST /api/public/r/:slug/points     check points by phone
//   GET  /api/public/feedback/:token    feedback form info
//   POST /api/public/feedback/:token    submit rating + comment

import type { Config } from "@netlify/functions";
import { neon } from "@neondatabase/serverless";
import {
  type Sql, HttpError, json, body, optStr, num, dateOrNull, normalizePhone, checkWriteOrigin,
} from "../../lib/http.ts";

const SLUG = /^[a-z0-9-]{3,40}$/;

async function restaurantBySlug(sql: Sql, slug: string) {
  if (!SLUG.test(slug)) throw new HttpError(404, "Restaurant not found");
  const [r] = await sql`
    select r.id, r.name, r.city, ls.join_bonus, ls.earn_percent::float, ls.tiers_enabled
    from restaurants r join loyalty_settings ls on ls.restaurant_id = r.id
    where r.slug = ${slug} and r.is_active`;
  if (!r) throw new HttpError(404, "Restaurant not found");
  return r;
}

async function info(sql: Sql, slug: string) {
  const r = await restaurantBySlug(sql, slug);
  const tiers = r.tiers_enabled ? await sql`
    select name, min_spend::float, earn_percent::float from loyalty_tiers where restaurant_id = ${r.id} order by min_spend` : [];
  return json({ name: r.name, city: r.city, join_bonus: r.join_bonus, earn_percent: r.earn_percent, tiers });
}

async function join(sql: Sql, slug: string, req: Request) {
  const r = await restaurantBySlug(sql, slug);
  const b = await body(req);
  const phone = normalizePhone(b.phone);
  if (!phone) throw new HttpError(400, "Enter a valid 10-digit mobile number");
  const name = optStr(b.name, 100);
  if (!name) throw new HttpError(400, "Enter your name");
  if (b.consent !== true) throw new HttpError(400, "Please agree to receive offers on WhatsApp");
  const birthday = dateOrNull(b.birthday, "Birthday");
  const anniversary = dateOrNull(b.anniversary, "Anniversary");
  // New customer: create with join bonus. Existing: fill in missing details only.
  const [row] = await sql`
    with ins as (
      insert into customers (restaurant_id, phone, name, birthday, anniversary, source, points_balance, whatsapp_opt_in)
      values (${r.id}, ${phone}, ${name}, ${birthday}::date, ${anniversary}::date, 'qr', ${r.join_bonus}, true)
      on conflict (restaurant_id, phone) do nothing
      returning id, points_balance
    ), led as (
      insert into points_ledger (restaurant_id, customer_id, change, reason, note)
      select ${r.id}, id, ${r.join_bonus}, 'join_bonus', 'Joined by QR' from ins where ${r.join_bonus} > 0
    ), upd as (
      update customers set
        name = coalesce(name, ${name}),
        birthday = coalesce(birthday, ${birthday}::date),
        anniversary = coalesce(anniversary, ${anniversary}::date),
        whatsapp_opt_in = true
      where restaurant_id = ${r.id} and phone = ${phone} and not exists (select 1 from ins)
      returning id, points_balance
    )
    select true as is_new, points_balance from ins union all select false, points_balance from upd`;
  return json({ joined: true, is_new: row?.is_new ?? false, points_balance: row?.points_balance ?? 0, restaurant: r.name });
}

async function points(sql: Sql, slug: string, req: Request) {
  const r = await restaurantBySlug(sql, slug);
  const b = await body(req);
  const phone = normalizePhone(b.phone);
  if (!phone) throw new HttpError(400, "Enter a valid 10-digit mobile number");
  const [c] = await sql`
    select c.points_balance, c.total_visits, (public.tier_for(c.restaurant_id, c.total_spend)).name as tier
    from customers c where c.restaurant_id = ${r.id} and c.phone = ${phone}`;
  if (!c) return json({ found: false });
  return json({ found: true, points_balance: c.points_balance, visits: c.total_visits, tier: c.tier });
}

const TOKEN = /^[0-9a-f]{24}$/;

async function feedbackInfo(sql: Sql, token: string) {
  if (!TOKEN.test(token)) throw new HttpError(404, "This feedback link is not valid");
  const [f] = await sql`
    select f.rating, f.submitted_at, r.name as restaurant, c.name as customer
    from feedback f join restaurants r on r.id = f.restaurant_id left join customers c on c.id = f.customer_id
    where f.token = ${token}`;
  if (!f) throw new HttpError(404, "This feedback link is not valid");
  return json({ restaurant: f.restaurant, customer: f.customer, submitted: !!f.submitted_at, rating: f.rating });
}

async function feedbackSubmit(sql: Sql, token: string, req: Request) {
  if (!TOKEN.test(token)) throw new HttpError(404, "This feedback link is not valid");
  const b = await body(req);
  const rating = Math.round(num(b.rating, "Rating", 1, 5));
  const comment = optStr(b.comment, 1000);
  const [f] = await sql`
    update feedback f set rating = ${rating}, comment = ${comment}, submitted_at = now()
    from restaurants r
    where f.token = ${token} and r.id = f.restaurant_id and f.submitted_at is null
      and f.created_at > now() - interval '30 days'
    returning r.google_review_url`;
  if (!f) throw new HttpError(400, "This feedback link has already been used or has expired");
  return json({ ok: true, google_review_url: rating >= 4 ? f.google_review_url : null });
}

export default async (req: Request) => {
  const dbUrl = Netlify.env.get("DATABASE_URL");
  if (!dbUrl) return json({ error: "Server not configured" }, 500);
  return handle(req, neon(dbUrl));
};

export async function handle(req: Request, sql: Sql): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/public/, "").replace(/\/+$/, "");
  const m = req.method;
  try {
    checkWriteOrigin(req, url);
    let mm: RegExpMatchArray | null;
    if ((mm = path.match(/^\/r\/([^/]+)$/)) && m === "GET") return await info(sql, mm[1]);
    if ((mm = path.match(/^\/r\/([^/]+)\/join$/)) && m === "POST") return await join(sql, mm[1], req);
    if ((mm = path.match(/^\/r\/([^/]+)\/points$/)) && m === "POST") return await points(sql, mm[1], req);
    if ((mm = path.match(/^\/feedback\/([^/]+)$/))) {
      if (m === "GET") return await feedbackInfo(sql, mm[1]);
      if (m === "POST") return await feedbackSubmit(sql, mm[1], req);
    }
    return json({ error: "Not found" }, 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
}

export const config: Config = {
  path: "/api/public/*",
};
