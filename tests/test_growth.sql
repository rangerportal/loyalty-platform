\set ON_ERROR_STOP on
-- Runs after 001-003. Tiers, feedback requests, daily automations.
insert into restaurants (id, name) values ('11111111-1111-1111-1111-111111111111', 'Tier Cafe');
insert into outlets (id, restaurant_id, name) values ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Main');
select slug like 'tier-cafe-%' as slug_ok from restaurants;
select count(*) as automations from automations where restaurant_id = '11111111-1111-1111-1111-111111111111';
update loyalty_settings set earn_percent = 5, tiers_enabled = true where restaurant_id = '11111111-1111-1111-1111-111111111111';
insert into loyalty_tiers (restaurant_id, name, min_spend, earn_percent) values
  ('11111111-1111-1111-1111-111111111111', 'Silver', 0, 5),
  ('11111111-1111-1111-1111-111111111111', 'Gold', 1000, 10);
\echo '--- first bill 1000 at Silver 5% = 50'
select process_order('aaaaaaaa-0000-0000-0000-000000000001','B1','9876543210','Ravi',1000,'completed','Dine In','[]',now() - interval '40 days')->>'points_earned' as pts;
\echo '--- second bill 1000, spend now 1000 = Gold 10% = 100'
select process_order('aaaaaaaa-0000-0000-0000-000000000001','B2','9876543210','Ravi',1000,'completed','Dine In','[]',now() - interval '40 days') as r;
select kind, status, scheduled_at > now() as later from message_queue order by id;
select count(*) as feedback_rows from feedback;
\echo '--- birthday today + inactive 40 days -> birthday + winback queued, +150 pts'
update customers set birthday = make_date(1990, extract(month from (now() at time zone 'Asia/Kolkata'))::int, extract(day from (now() at time zone 'Asia/Kolkata'))::int);
select points_balance as before from customers;
select run_daily_automations();
select run_daily_automations() as second_run_should_queue_0;
select points_balance as after from customers;
select kind, variables->>'message' as message from message_queue where kind in ('birthday','winback');
