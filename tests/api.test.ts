// End-to-end tests of the dashboard API against a local Postgres.
// Run: TEST_DATABASE_URL=postgres://... node --experimental-strip-types tests/api.test.ts
import assert from "node:assert/strict";
import pg from "pg";
import { handle } from "../netlify/functions/app.mts";
import { handle as handlePublic } from "../netlify/functions/public.mts";

const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });

// Minimal stand-in for the Neon `sql` tagged template (lazy, like Neon's).
function toQuery(strings: TemplateStringsArray, vals: unknown[]) {
  let text = strings[0];
  vals.forEach((_, i) => (text += `$${i + 1}` + strings[i + 1]));
  return { text, vals };
}
const sql: any = (strings: TemplateStringsArray, ...vals: unknown[]) => {
  const q = toQuery(strings, vals);
  return { q, then: (ok: any, err: any) => pool.query(q.text, q.vals).then((r) => r.rows).then(ok, err) };
};
sql.query = (text: string, vals: unknown[] = []) => pool.query(text, vals).then((r) => r.rows);
sql.transaction = async (items: any[]) => {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const out = [];
    for (const it of items) out.push((await c.query(it.q.text, it.q.vals)).rows);
    await c.query("commit");
    return out;
  } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
};

const SECRET = "x".repeat(40);
const BASE = "https://example.test";
async function call(method: string, path: string, body?: unknown, cookie?: string, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { ...extra };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (cookie) headers.cookie = cookie;
  const res = await handle(new Request(BASE + "/api/app" + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  }), sql, SECRET);
  const setCookie = res.headers.get("set-cookie");
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, data: type.includes("json") ? await res.json() : await res.text(), cookie: setCookie?.split(";")[0], type };
}
async function pub(method: string, path: string, body?: unknown) {
  const res = await handlePublic(new Request(BASE + "/api/public" + path, {
    method, headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  }), sql);
  return { status: res.status, data: await res.json() };
}

// --- signup two restaurants
let r = await call("POST", "/signup", { name: "Owner A", email: "A@x.com", password: "password123", restaurant: "Cafe A" });
assert.equal(r.status, 200, JSON.stringify(r.data));
const a = r.cookie!;
r = await call("POST", "/signup", { name: "Owner B", email: "b@x.com", password: "password123", restaurant: "Dhaba B" });
const b = r.cookie!;
r = await call("POST", "/signup", { name: "Dup", email: "a@x.com", password: "password123", restaurant: "X" });
assert.equal(r.status, 409);
r = await call("POST", "/signup", { name: "S", email: "s@x.com", password: "short", restaurant: "X" });
assert.equal(r.status, 400);

// --- login
assert.equal((await call("POST", "/login", { email: "a@x.com", password: "wrong-pass" })).status, 401);
assert.equal((await call("POST", "/login", { email: "nobody@x.com", password: "password123" })).status, 401);
r = await call("POST", "/login", { email: "a@x.com", password: "password123" });
assert.equal(r.status, 200); assert.ok(r.cookie);

// --- auth required, tampered cookie rejected, cross-site write blocked
assert.equal((await call("GET", "/me")).status, 401);
assert.equal((await call("GET", "/me", undefined, a.replace(/.$/, (c) => (c === "A" ? "B" : "A")))).status, 401);
assert.equal((await call("PUT", "/settings", { restaurant_name: "Hack" }, a, { origin: "https://evil.test" })).status, 403);

// --- me
r = await call("GET", "/me", undefined, a);
assert.equal(r.data.restaurant_name, "Cafe A");
assert.equal(r.data.outlets.length, 1);
assert.ok(r.data.outlets[0].webhook_url.startsWith(BASE + "/api/petpooja?outlet="));
assert.equal(r.data.outlets[0].webhook_secret, undefined);

// --- settings
r = await call("PUT", "/settings", { restaurant_name: "Cafe A+", earn_percent: 10, min_bill_amount: 0, welcome_bonus: 20, send_thank_you: true }, a);
assert.equal(r.status, 200, JSON.stringify(r.data));
r = await call("GET", "/settings", undefined, a);
assert.equal(r.data.restaurant_name, "Cafe A+"); assert.equal(r.data.earn_percent, 10);
assert.equal((await call("PUT", "/settings", { restaurant_name: "x", earn_percent: 500, min_bill_amount: 0, welcome_bonus: 0 }, a)).status, 400);

// --- test bills for A
for (let i = 0; i < 5; i++) {
  r = await call("POST", "/test-bill", {}, a);
  assert.equal(r.data.result, "processed", JSON.stringify(r.data));
}

// --- stats & lists
r = await call("GET", "/stats", undefined, a);
assert.equal(r.data.bills_30d, 5); assert.equal(r.data.daily.length, 14);
assert.ok(r.data.customers >= 1);
r = await call("GET", "/customers", undefined, a);
assert.ok(r.data.customers.length >= 1);
const cust = r.data.customers[0];
r = await call("GET", "/customers?q=" + cust.phone.slice(-4), undefined, a);
assert.ok(r.data.customers.some((c: any) => c.id === cust.id));
r = await call("GET", "/customers?segment=inactive", undefined, a);
assert.equal(r.data.customers.length, 0);
r = await call("GET", "/orders", undefined, a);
assert.equal(r.data.total, 5);

// --- data isolation: B sees nothing of A
r = await call("GET", "/customers", undefined, b);
assert.equal(r.data.customers.length, 0);
assert.equal((await call("GET", "/customers/" + cust.id, undefined, b)).status, 404);
assert.equal((await call("POST", "/customers/" + cust.id + "/points", { type: "add", points: 999 }, b)).status, 404);
r = await call("GET", "/orders", undefined, b);
assert.equal(r.data.total, 0);

// --- customer detail, edit, redeem
r = await call("GET", "/customers/" + cust.id, undefined, a);
const bal = r.data.customer.points_balance;
assert.ok(r.data.ledger.length >= 1);
r = await call("PUT", "/customers/" + cust.id, { name: "Renamed", birthday: "1990-05-17", whatsapp_opt_in: true }, a);
assert.equal(r.status, 200);
r = await call("POST", "/customers/" + cust.id + "/points", { type: "redeem", points: bal + 1 }, a);
assert.equal(r.status, 400); assert.match(r.data.error, /Not enough points/);
r = await call("POST", "/customers/" + cust.id + "/points", { type: "redeem", points: bal, note: "Free dessert" }, a);
assert.equal(r.data.points_balance, 0);
r = await call("POST", "/customers/" + cust.id + "/points", { type: "add", points: 10 }, a);
assert.equal(r.data.points_balance, 10);
r = await call("GET", "/customers/" + cust.id, undefined, a);
assert.equal(r.data.customer.name, "Renamed");
assert.equal(r.data.customer.points_balance, 10);
const ledgerSum = r.data.ledger.reduce((t: number, l: any) => t + l.change, 0);
assert.equal(ledgerSum, 10);

// --- outlets
assert.equal((await call("POST", "/outlets", { name: "Branch 2" }, a)).status, 200);
r = await call("GET", "/me", undefined, a);
assert.equal(r.data.outlets.length, 2);

// ================= growth features =================
// --- tiers
r = await call("PUT", "/tiers", { tiers: [{ name: "Silver", min_spend: 0, earn_percent: 5 }, { name: "Gold", min_spend: 1000, earn_percent: 10 }] }, a);
assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.tiers.length, 2);
const gold = r.data.tiers.find((t: any) => t.name === "Gold");
// swap names + delete one, in one save
r = await call("PUT", "/tiers", { tiers: [{ id: gold.id, name: "Platinum", min_spend: 2000, earn_percent: 12 }] }, a);
assert.equal(r.data.tiers.length, 1); assert.equal(r.data.tiers[0].name, "Platinum");
assert.equal((await call("PUT", "/tiers", { tiers: [{ name: "A", min_spend: 0, earn_percent: 1 }, { name: "a", min_spend: 1, earn_percent: 2 }] }, a)).status, 400);
r = await call("GET", "/settings", undefined, a);
r = await call("PUT", "/settings", { ...r.data, tiers_enabled: true, join_bonus: 25, google_review_url: "https://g.page/r/test/review" }, a);
assert.equal(r.status, 200, JSON.stringify(r.data));
assert.equal((await call("PUT", "/settings", { restaurant_name: "x", earn_percent: 5, min_bill_amount: 0, welcome_bonus: 0, google_review_url: "javascript:alert(1)" }, a)).status, 400);

// --- campaigns
r = await call("GET", "/campaigns/audience?segment=all", undefined, a);
const audience = r.data.count; assert.ok(audience >= 1);
r = await call("GET", "/customers/" + cust.id, undefined, a);
const before = r.data.customer.points_balance;
r = await call("POST", "/campaigns", { name: "Diwali", segment: "all", message: "Hi {name}, {bonus} pts at {restaurant}! You have {points}.", bonus_points: 50 }, a);
assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.recipients, audience);
r = await call("GET", "/customers/" + cust.id, undefined, a);
assert.equal(r.data.customer.points_balance, before + 50);
r = await call("GET", "/messages", undefined, a);
const camMsg = r.data.messages.find((m: any) => m.kind === "campaign" && m.customer_id === cust.id);
assert.match(camMsg.message, /^Hi Renamed, 50 pts at Cafe A\+! You have \d+\.$/);
r = await call("POST", "/campaigns", { name: "Later", segment: "regular", message: "See you", scheduled_at: new Date(Date.now() + 86400000).toISOString() }, a);
const later = r.data.id;
r = await call("GET", "/campaigns", undefined, a);
assert.equal(r.data.campaigns.find((c: any) => c.id === later).status, "scheduled");
assert.equal((await call("POST", `/campaigns/${later}/cancel`, {}, a)).status, 200);
assert.equal((await call("POST", "/campaigns", { name: "x", segment: "tier", message: "y" }, a)).status, 400);
r = await call("GET", "/campaigns/audience?segment=tier&tier=" + gold.id, undefined, a);
assert.equal(r.status, 200);

// --- automations
r = await call("GET", "/automations", undefined, a);
assert.equal(r.data.automations.length, 4);
assert.equal((await call("PUT", "/automations/winback", { enabled: true, days: 45, bonus_points: 30, message: "Miss you {name}" }, a)).status, 200);
assert.equal((await call("PUT", "/automations/winback", { enabled: true, days: 2, bonus_points: 30, message: "x" }, a)).status, 400);
assert.equal((await call("PUT", "/automations/hack", { enabled: true, message: "x" }, a)).status, 404);

// --- feedback (created by process_order for test bills)
const fb = (await pool.query("select token from feedback f join restaurants r on r.id = f.restaurant_id where r.name = 'Cafe A+' limit 2")).rows;
assert.equal(fb.length, 2);
r = await pub("GET", "/feedback/" + fb[0].token); assert.equal(r.data.restaurant, "Cafe A+"); assert.equal(r.data.submitted, false);
r = await pub("POST", "/feedback/" + fb[0].token, { rating: 5, comment: "Great food" });
assert.equal(r.data.google_review_url, "https://g.page/r/test/review");
assert.equal((await pub("POST", "/feedback/" + fb[0].token, { rating: 1 })).status, 400);
r = await pub("POST", "/feedback/" + fb[1].token, { rating: 2, comment: "Slow" }); assert.equal(r.data.google_review_url, null);
assert.equal((await pub("GET", "/feedback/zzz")).status, 404);
r = await call("GET", "/feedback", undefined, a);
assert.equal(r.data.summary.responses, 2); assert.equal(r.data.summary.average, 3.5);
r = await call("GET", "/feedback?rating=2", undefined, a); assert.equal(r.data.feedback.length, 1);

// --- public join page
const slug = (await call("GET", "/me", undefined, a)).data.slug;
r = await pub("GET", "/r/" + slug); assert.equal(r.data.name, "Cafe A+"); assert.equal(r.data.join_bonus, 25); assert.equal(r.data.tiers.length, 1);
assert.equal((await pub("POST", `/r/${slug}/join`, { phone: "12345", name: "X", consent: true })).status, 400);
assert.equal((await pub("POST", `/r/${slug}/join`, { phone: "9123456789", name: "X" })).status, 400);
r = await pub("POST", `/r/${slug}/join`, { phone: "+91 91234 56789", name: "Neha", birthday: "1995-03-02", consent: true });
assert.equal(r.data.is_new, true); assert.equal(r.data.points_balance, 25);
r = await pub("POST", `/r/${slug}/join`, { phone: "9123456789", name: "Other", consent: true });
assert.equal(r.data.is_new, false); assert.equal(r.data.points_balance, 25);
r = await pub("POST", `/r/${slug}/points`, { phone: "9123456789" }); assert.equal(r.data.points_balance, 25);
r = await pub("POST", `/r/${slug}/points`, { phone: "9000000000" }); assert.equal(r.data.found, false);
assert.equal((await pub("GET", "/r/does-not-exist")).status, 404);
r = await call("GET", "/customers?segment=joined_qr", undefined, a); assert.equal(r.data.total, 1);
assert.equal(r.data.customers[0].name, "Neha");

// --- add customer manually
assert.equal((await call("POST", "/customers", { phone: "9988776655", name: "Walk-in" }, a)).status, 200);
assert.equal((await call("POST", "/customers", { phone: "9988776655" }, a)).status, 409);

// --- reports + CSV
r = await call("GET", "/reports?days=30", undefined, a);
assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.summary.bills, 5); assert.equal(r.data.weekly.length, 8);
assert.ok(r.data.by_source.length >= 1); assert.ok(r.data.top_customers.length >= 1);
r = await call("GET", "/customers.csv", undefined, a);
assert.equal(r.status, 200); assert.match(r.type, /text\/csv/); assert.match(r.data, /Name,Phone,Email/); assert.match(r.data, /Neha/);
assert.equal(r.data.trim().split("\r\n").length, 1 + (await call("GET", "/customers", undefined, a)).data.total);

// --- team & roles
assert.equal((await call("POST", "/team", { name: "Sam", email: "sam@x.com", password: "password123", role: "staff" }, a)).status, 200);
assert.equal((await call("POST", "/team", { name: "Sam", email: "sam@x.com", password: "password123", role: "staff" }, a)).status, 409);
r = await call("POST", "/login", { email: "sam@x.com", password: "password123" });
const staff = r.cookie!;
assert.equal((await call("GET", "/customers", undefined, staff)).status, 200);
assert.equal((await call("POST", "/customers/" + cust.id + "/points", { type: "redeem", points: 1 }, staff)).status, 200);
assert.equal((await call("POST", "/customers/" + cust.id + "/points", { type: "add", points: 100 }, staff)).status, 403);
assert.equal((await call("PUT", "/settings", { restaurant_name: "Hacked", earn_percent: 5, min_bill_amount: 0, welcome_bonus: 0 }, staff)).status, 403);
assert.equal((await call("GET", "/customers.csv", undefined, staff)).status, 403);
assert.equal((await call("POST", "/campaigns", { name: "x", segment: "all", message: "y" }, staff)).status, 403);
assert.equal((await call("GET", "/me", undefined, staff)).data.outlets.length, 0);
r = await call("GET", "/team", undefined, a);
const sam = r.data.team.find((t: any) => t.email === "sam@x.com");
assert.equal((await call("PUT", "/team/" + sam.id, { role: "manager" }, a)).status, 200);
assert.equal((await call("GET", "/customers.csv", undefined, staff)).status, 200);
assert.equal((await call("POST", "/team", { name: "Z", email: "z@x.com", password: "password123" }, staff)).status, 403);
assert.equal((await call("PUT", "/team/" + sam.id, { remove: true }, a)).status, 200);
assert.equal((await call("GET", "/customers", undefined, staff)).status, 401);
// B can't touch A's team
assert.equal((await call("PUT", "/team/" + sam.id, { role: "staff" }, b)).status, 404);

// --- password change
assert.equal((await call("PUT", "/password", { current: "wrong", new: "newpassword1" }, a)).status, 400);
assert.equal((await call("PUT", "/password", { current: "password123", new: "newpassword1" }, a)).status, 200);
assert.equal((await call("POST", "/login", { email: "a@x.com", password: "newpassword1" })).status, 200);

// --- logout clears cookie
r = await call("POST", "/logout", {}, a);
assert.match(r.cookie!, /^lp_session=$/);

console.log("api tests passed");
await pool.end();
