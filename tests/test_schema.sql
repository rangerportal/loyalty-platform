\set ON_ERROR_STOP on
-- Minimal stand-ins for Supabase's auth schema and roles
drop role if exists anon; drop role if exists authenticated; drop role if exists service_role;
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated, service_role;

\i ../supabase/migrations/20261204000001_init.sql

grant select, insert, update, delete on all tables in schema public to authenticated, service_role;
grant execute on function public.process_order(uuid,text,text,text,numeric,text,text,jsonb,timestamptz) to service_role;

-- Two restaurants, one outlet each, one owner each
insert into auth.users values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b');
insert into restaurants (id, name) values
  ('11111111-1111-1111-1111-111111111111', 'My Cafe'),
  ('22222222-2222-2222-2222-222222222222', 'Client Dhaba');
insert into restaurant_members values
  ('11111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-00000000000a', 'owner'),
  ('22222222-2222-2222-2222-222222222222', '00000000-0000-0000-0000-00000000000b', 'owner');
insert into outlets (id, restaurant_id, name, petpooja_restaurant_id) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'My Cafe - Main', 'pp1'),
  ('bbbbbbbb-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'Client Dhaba - HQ', 'pp2');
update loyalty_settings set earn_percent = 10, welcome_bonus = 50, min_bill_amount = 100
  where restaurant_id = '11111111-1111-1111-1111-111111111111';

\echo '--- 1. new customer, ₹540 bill (10% = 54 + 50 welcome = 104)'
select process_order('aaaaaaaa-0000-0000-0000-000000000001','ORD1','+91 98765-43210','Ravi',540,'completed','Dine In','[]',now()-interval '2 days');
\echo '--- 2. same order again (duplicate) -> ignored'
select process_order('aaaaaaaa-0000-0000-0000-000000000001','ORD1','+91 98765-43210','Ravi',540,'completed','Dine In','[]',now());
\echo '--- 3. same customer, 0 prefix phone, ₹300 -> 30 pts, balance 134'
select process_order('aaaaaaaa-0000-0000-0000-000000000001','ORD2','09876543210',null,300,'completed','Zomato','[]',now());
\echo '--- 4. bill under ₹100 min -> 0 points'
select process_order('aaaaaaaa-0000-0000-0000-000000000001','ORD3','9876543210','Ravi',80,'completed','Takeaway','[]',now());
\echo '--- 5. cancel ORD2 -> balance back to 104'
select process_order('aaaaaaaa-0000-0000-0000-000000000001','ORD2',null,null,null,'cancelled',null,null,null);
\echo '--- 6. cancel again -> ignored'
select process_order('aaaaaaaa-0000-0000-0000-000000000001','ORD2',null,null,null,'cancelled',null,null,null);
\echo '--- 7. no phone -> stored without customer'
select process_order('aaaaaaaa-0000-0000-0000-000000000001','ORD4','',null,200,'completed','Dine In','[]',now());
\echo '--- 8. same phone at the OTHER restaurant -> separate customer (default 5%: 25 pts)'
select process_order('bbbbbbbb-0000-0000-0000-000000000001','X1','9876543210','Ravi K',500,'completed','Dine In','[]',now());

select r.name, c.phone, c.name, c.total_visits, c.total_spend, c.points_balance,
       (select sum(change) from points_ledger l where l.customer_id = c.id) as ledger_sum
from customers c join restaurants r on r.id = c.restaurant_id order by r.name;
select template, status, variables->>'points_balance' as bal from message_queue order by id;

\echo '--- RLS: owner of My Cafe sees only their own data'
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select (select count(*) from customers) as customers, (select count(*) from orders) as orders,
       (select count(*) from restaurants) as restaurants, (select count(*) from webhook_events) as events;
\echo '--- RLS: owner cannot call process_order directly (expect permission error)'
\set ON_ERROR_STOP off
select process_order('aaaaaaaa-0000-0000-0000-000000000001','HACK','9999999999','x',100000,'completed',null,'[]',now());
\set ON_ERROR_STOP on
set role anon; reset request.jwt.claim.sub;
\echo '--- RLS: anonymous sees nothing'
select count(*) as anon_customers from customers;
