# Loyalty platform: Phase 1 (Petpooja → loyalty points)

This is the base of a Reelo-style platform for many restaurants. When a bill is
settled in Petpooja, the customer is saved, points are added and a WhatsApp
thank-you message is queued.

## What's inside

| File | What it does |
|---|---|
| `supabase/migrations/..._init.sql` | Database: restaurants, outlets, customers, orders, points history, message queue. Row-level security keeps each restaurant's data private. |
| `supabase/functions/petpooja-webhook/index.ts` | The URL Petpooja calls for every order. Checks the outlet's secret, saves the raw data and processes the order. |
| `supabase/functions/petpooja-webhook/parse.ts` | Reads the Petpooja payload (order ID, phone, name, amount, status, items). |

## How a bill flows

1. A bill is settled in Petpooja, which sends it to the webhook URL.
2. The webhook checks the outlet ID and secret, then saves the raw payload in `webhook_events`.
3. `process_order()` finds or creates the customer by phone number and adds points
   (`earn_percent` of the bill, plus a one-time welcome bonus).
4. A `welcome_first_visit` or `thank_you_visit` message is added to `message_queue`.
5. If the order is cancelled, its points are taken back and its pending message is skipped.
   If Petpooja sends the same order twice, the second copy is ignored.

## Setup

1. **Create a new Supabase project** (Mumbai region, `ap-south-1`). Keep it separate from your other projects.
2. **Run the database migration**: paste the `.sql` file into the SQL Editor and run it, or use
   `supabase link --project-ref <ref>` and then `supabase db push`.
3. **Deploy the webhook**:
   ```bash
   supabase functions deploy petpooja-webhook --no-verify-jwt
   ```
4. **Add your restaurant and outlet** in the SQL Editor:
   ```sql
   insert into restaurants (name) values ('My Restaurant') returning id;
   insert into outlets (restaurant_id, name, petpooja_restaurant_id)
   values ('<restaurant id>', 'Main Branch', '<petpooja restID>')
   returning id, webhook_secret;
   ```
5. **Give Petpooja this webhook URL** for that outlet:
   ```
   https://<project-ref>.supabase.co/functions/v1/petpooja-webhook?outlet=<outlet id>&token=<webhook_secret>
   ```
6. **Test it with a fake bill**:
   ```bash
   curl -X POST "<webhook URL>" -H "Content-Type: application/json" \
     -d '{"properties":{"Customer":{"details":{"name":"Test","phone":"9876543210"}},
          "Order":{"details":{"orderID":"TEST1","total":"500","status":"Success","order_type":"Dine In"}}}}'
   ```
   You should get back `"result":"processed"` and `"points_earned":25`.

## Change loyalty rules

```sql
update loyalty_settings
set earn_percent = 10, welcome_bonus = 50, min_bill_amount = 100
where restaurant_id = '<id>';
```

## Important: real Petpooja payload

Petpooja's exact data format depends on the integration they turn on for you.
`parse.ts` handles the common formats. Once real orders arrive, check
`webhook_events` and adjust the field names in `parse.ts` if `result` shows `error`.

## Next steps (Phase 1, continued)

- WhatsApp sender: a worker that sends `message_queue` rows through Gupshup, Interakt or Meta.
- Scheduled campaigns: birthday messages and "we miss you" messages for customers who haven't visited in 30+ days.
- Dashboard: login, customer list, points, orders and settings.
