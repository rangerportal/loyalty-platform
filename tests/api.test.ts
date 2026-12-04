// End-to-end tests of the dashboard API against a local Postgres.
// Run: TEST_DATABASE_URL=postgres://... node --experimental-strip-types tests/api.test.ts
import assert from "node:assert/strict";
import pg from "pg";
import { handle } from "../netlify/functions/app.mts";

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
  return { status: res.status, data: await res.json(), cookie: setCookie?.split(";")[0] };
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

// --- logout clears cookie
r = await call("POST", "/logout", {}, a);
assert.match(r.cookie!, /^lp_session=$/);

console.log("api tests passed");
await pool.end();
