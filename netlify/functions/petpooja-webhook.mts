// Netlify Function: receives every bill/order from Petpooja.
//
// Webhook URL to give Petpooja for each outlet:
//   https://<your-site>.netlify.app/api/petpooja?outlet=<outlet_id>&token=<webhook_secret>
//
// Needs the environment variable DATABASE_URL (Neon connection string),
// set in Netlify → Site configuration → Environment variables, scope "Functions".

import type { Config } from "@netlify/functions";
import { neon } from "@neondatabase/serverless";
import { parsePetpoojaOrder } from "../../lib/parse.ts";

const json = (body: unknown, status = 200) => Response.json(body, { status });

// Compare secrets without leaking timing information
function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const statusPage = (ok: boolean, message: string) =>
  new Response(
    `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Petpooja webhook</title><style>body{font-family:system-ui,sans-serif;max-width:520px;margin:15vh auto;padding:0 20px;color:#1f2933}
.dot{display:inline-block;width:12px;height:12px;border-radius:50%;background:${ok ? "#2f9e44" : "#c92a2a"};margin-right:8px}
p{color:#52606d;line-height:1.5}</style></head><body><h1><span class="dot"></span>${ok ? "Webhook is working" : "Webhook link problem"}</h1>
<p>${message}</p></body></html>`,
    { status: ok ? 200 : 401, headers: { "content-type": "text/html; charset=utf-8" } },
  );

export default async (req: Request) => {
  const dbUrl = Netlify.env.get("DATABASE_URL");
  if (!dbUrl) return json({ error: "Server not configured" }, 500);
  const sql = neon(dbUrl);

  const url = new URL(req.url);
  const outletId = url.searchParams.get("outlet") ?? "";
  const token = url.searchParams.get("token") ?? req.headers.get("x-webhook-token") ?? "";
  if (!UUID.test(outletId) || !token) {
    if (req.method === "GET") return statusPage(false, "This link is missing the outlet ID or token.");
    return json({ error: "Missing outlet or token" }, 401);
  }

  const [outlet] = await sql`select id, webhook_secret, is_active from outlets where id = ${outletId}`;
  if (!outlet || !outlet.is_active || !safeEqual(token, outlet.webhook_secret)) {
    if (req.method === "GET") return statusPage(false, "This outlet ID or token is not valid. Check the link.");
    return json({ error: "Unauthorized" }, 401);
  }

  // Opening the link in a browser shows a simple status page
  if (req.method === "GET") {
    const [stats] = await sql`
      select count(*)::int as bills, max(received_at) as last
      from webhook_events where outlet_id = ${outletId}`;
    const last = stats.last
      ? new Date(stats.last).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })
      : "none yet";
    return statusPage(
      true,
      `This outlet is connected. Petpooja sends bills to this link automatically.<br>Bills received: <b>${stats.bills}</b><br>Last bill: <b>${last}</b>`,
    );
  }

  // Petpooja may send JSON or form-encoded data
  let payload: unknown;
  try {
    const type = req.headers.get("content-type") ?? "";
    if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) {
      const form = Object.fromEntries((await req.formData()).entries());
      const blob = form.data ?? form.payload ?? form.json;
      payload = typeof blob === "string" ? JSON.parse(blob) : form;
    } else {
      payload = await req.json();
    }
  } catch {
    return json({ error: "Body is not valid JSON" }, 400);
  }

  // Always keep the raw payload
  const [event] = await sql`
    insert into webhook_events (outlet_id, payload) values (${outletId}, ${JSON.stringify(payload)}::jsonb)
    returning id`;

  let o;
  try {
    o = parsePetpoojaOrder(payload);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await sql`update webhook_events set result = 'error', error = ${message} where id = ${event.id}`;
    // 200 so Petpooja doesn't keep retrying a payload we can't read; it's saved for review.
    return json({ success: false, error: message });
  }

  try {
    const [row] = await sql`
      select process_order(
        ${outletId}::uuid, ${o.orderId}, ${o.phone}, ${o.name}, ${o.amount}::numeric,
        ${o.status}, ${o.source}, ${JSON.stringify(o.items)}::jsonb, ${o.orderedAt}::timestamptz
      ) as result`;
    const result = row.result as Record<string, unknown>;
    await sql`update webhook_events set result = ${String(result.result)} where id = ${event.id}`;
    return json({ success: true, ...result });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await sql`update webhook_events set result = 'error', error = ${message} where id = ${event.id}`;
    // Database problem: 500 so Petpooja retries later (duplicates are ignored safely)
    return json({ success: false, error: message }, 500);
  }
};

export const config: Config = {
  path: "/api/petpooja",
  method: ["GET", "POST"],
};
