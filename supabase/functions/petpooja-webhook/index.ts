// Supabase Edge Function: receives every bill/order from Petpooja.
//
// Webhook URL to give Petpooja for each outlet:
//   https://<project-ref>.supabase.co/functions/v1/petpooja-webhook?outlet=<outlet_id>&token=<webhook_secret>
//
// Deploy with JWT verification OFF (Petpooja can't send a Supabase login token):
//   supabase functions deploy petpooja-webhook --no-verify-jwt

import { createClient } from "jsr:@supabase/supabase-js@2";
import { parsePetpoojaOrder } from "./parse.ts";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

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

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  const url = new URL(req.url);
  const outletId = url.searchParams.get("outlet") ?? "";
  const token = url.searchParams.get("token") ?? req.headers.get("x-webhook-token") ?? "";
  if (!UUID.test(outletId) || !token) return json({ error: "Missing outlet or token" }, 401);

  const { data: outlet } = await supabase
    .from("outlets")
    .select("id, webhook_secret, is_active")
    .eq("id", outletId)
    .maybeSingle();
  if (!outlet || !outlet.is_active || !safeEqual(token, outlet.webhook_secret)) {
    return json({ error: "Unauthorized" }, 401);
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
  const { data: event } = await supabase
    .from("webhook_events")
    .insert({ outlet_id: outletId, payload })
    .select("id")
    .single();

  let o;
  try {
    o = parsePetpoojaOrder(payload);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (event) await supabase.from("webhook_events").update({ result: "error", error: message }).eq("id", event.id);
    // 200 so Petpooja doesn't keep retrying a payload we can't read; it's saved for review.
    return json({ success: false, error: message });
  }

  try {
    const { data, error } = await supabase.rpc("process_order", {
      p_outlet_id: outletId,
      p_order_id: o.orderId,
      p_phone: o.phone,
      p_name: o.name,
      p_amount: o.amount,
      p_status: o.status,
      p_source: o.source,
      p_items: o.items,
      p_ordered_at: o.orderedAt,
    });
    if (error) throw new Error(error.message);

    if (event) await supabase.from("webhook_events").update({ result: data?.result }).eq("id", event.id);
    return json({ success: true, ...data });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (event) await supabase.from("webhook_events").update({ result: "error", error: message }).eq("id", event.id);
    // Database problem: return 500 so Petpooja retries later (duplicates are ignored safely)
    return json({ success: false, error: message }, 500);
  }
});
