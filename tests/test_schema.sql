\set ON_ERROR_STOP on
\i db/migrations/001_init.sql

-- Two restaurants, one outlet each, one owner each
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
