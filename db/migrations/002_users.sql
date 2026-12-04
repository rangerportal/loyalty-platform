-- Dashboard logins. Passwords are stored only as scrypt hashes.

create table public.users (
  id             uuid primary key default gen_random_uuid(),
  email          text not null unique,          -- stored lower-case
  name           text,
  password_hash  text not null,                 -- scrypt$N$r$p$salt$hash
  created_at     timestamptz not null default now(),
  last_login_at  timestamptz
);

-- restaurant_members now points at our own users table
alter table public.restaurant_members
  alter column user_id type uuid using user_id::uuid;
alter table public.restaurant_members
  add constraint restaurant_members_user_fk foreign key (user_id) references public.users(id) on delete cascade;
create index restaurant_members_user_idx on public.restaurant_members (user_id);
