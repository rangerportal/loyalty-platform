# Loyalty platform: Phase 1 (Petpooja → loyalty points)

This is the base of a Reelo-style platform for many restaurants. When a bill is
settled in Petpooja, the customer is saved, points are added and a WhatsApp
thank-you message is queued.

**Stack:** Netlify (functions + website) · Neon Postgres (database) · GitHub (auto-deploy)

## What's inside

| Path | What it does |
|---|---|
| `db/migrations/001_init.sql` | Database: restaurants, outlets, customers, orders, points history, message queue, and the `process_order()` function. |
| `netlify/functions/petpooja-webhook.mts` | The URL Petpooja calls for every order (`/api/petpooja`). Checks the outlet's secret, saves the raw data and processes the order. |
| `lib/parse.ts` | Reads the Petpooja payload (order ID, phone, name, amount, status, items). |
| `db/migrations/002_users.sql` | Dashboard logins (`users`), linked to restaurants. |
| `db/migrations/003_growth_features.sql` | QR join page, membership tiers, automations, campaigns, feedback, `run_daily_automations()`. |
| `netlify/functions/public.mts` | Customer-facing API at `/api/public/*`: QR join, check points, feedback. |
| `netlify/functions/daily-automations.mts` | Runs every day at 9:00 AM IST: birthday, anniversary and win-back messages. |
| `public/join/`, `public/feedback/` | Customer pages: join by QR / check points, and rate a visit. |
| `netlify/functions/app.mts` | Dashboard API at `/api/app/*`: signup, login, stats, customers, points, bills, settings, branches, test bills. |
| `lib/auth.ts` | Password hashing (scrypt) and signed login cookies. |
| `public/app/` | The dashboard (plain HTML/CSS/JS, works on phones). Open `/app`. |
| `tests/` | Database tests (`psql -f tests/test_schema.sql`), parser tests (`npm test`), API tests (`tests/api.test.ts`) and a local dev server (`tests/dev-server.ts`). |

## How a bill flows

1. A bill is settled in Petpooja, which sends it to the webhook URL.
2. The webhook checks the outlet ID and secret, then saves the raw payload in `webhook_events`.
3. `process_order()` finds or creates the customer by phone number and adds points
   (`earn_percent` of the bill, plus a one-time welcome bonus).
4. A `welcome_first_visit` or `thank_you_visit` message is added to `message_queue`.
5. If the order is cancelled, its points are taken back and its pending message is skipped.
   If Petpooja sends the same order twice, the second copy is ignored.

## Setup

1. **Neon:** create a project and run the files in `db/migrations/` in order in the SQL Editor.
2. **Netlify:** import this GitHub repo as a new site. In **Site configuration → Environment
   variables**, add `DATABASE_URL` (your Neon connection string) and `SESSION_SECRET`
   (a random string of 40+ characters), then redeploy.
3. **Add a restaurant and outlet** in the Neon SQL Editor:
   ```sql
   insert into restaurants (name) values ('My Restaurant');
   insert into outlets (restaurant_id, name, petpooja_restaurant_id)
   select id, 'Main Branch', '<petpooja restID>' from restaurants where name = 'My Restaurant'
   returning id, webhook_secret;
   ```
4. **Give Petpooja this webhook URL** for that outlet:
   ```
   https://<your-site>.netlify.app/api/petpooja?outlet=<outlet id>&token=<webhook_secret>
   ```
5. **Test it with a fake bill:**
   ```bash
   curl -X POST "<webhook URL>" -H "Content-Type: application/json" \
     -d '{"properties":{"Customer":{"details":{"name":"Test","phone":"9876543210"}},
          "Order":{"details":{"orderID":"TEST1","total":"500","status":"Success","order_type":"Dine In"}}}}'
   ```

## Change loyalty rules

```sql
update loyalty_settings
set earn_percent = 10, welcome_bonus = 50, min_bill_amount = 100
where restaurant_id = '<id>';
```

## Important: real Petpooja payload

Petpooja's exact data format depends on the integration they turn on for you.
`lib/parse.ts` handles the common formats. Once real orders arrive, check
`webhook_events` and adjust the field names if `result` shows `error`.

## Next steps

- WhatsApp sender: a scheduled function that sends `message_queue` rows through Gupshup, Interakt or Meta.
- Scheduled campaigns: birthday messages and "we miss you" messages for customers who haven't visited in 30+ days.
- Password reset by email (owners can already reset staff passwords).
- A message sender that delivers `message_queue` through a WhatsApp Business API provider.
