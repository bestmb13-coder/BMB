-- Website "Create a profile" sign-up with client accounts (create-profile.html).
-- Safe to run more than once. Already included in schema.sql for fresh installs.

-- Link a client record to its website sign-in account
alter table public.members add column if not exists account_id uuid unique references auth.users(id) on delete set null;

-- Client accounts (app_metadata.role = 'client') must never count as staff, even if their email is later added to the staff list
create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(
    select 1 from auth.users u join public.staff s on s.email = lower(u.email)
    where u.id = auth.uid() and u.email_confirmed_at is not null
      and coalesce(u.raw_app_meta_data->>'role','') <> 'client')
$$;
create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(
    select 1 from auth.users u join public.staff s on s.email = lower(u.email)
    where u.id = auth.uid() and u.email_confirmed_at is not null and s.role='owner'
      and coalesce(u.raw_app_meta_data->>'role','') <> 'client')
$$;

-- Rate limit for website sign-ups (per connection and overall)
create table if not exists public.signup_hits(ip_hash text not null, at timestamptz not null default now());
create index if not exists signup_hits_at on public.signup_hits(at);
alter table public.signup_hits enable row level security;
create or replace function public.signup_allow(p_ip text) returns boolean
language plpgsql security definer set search_path='' as $$
declare n_ip int; n_all int;
begin
  delete from public.signup_hits where at < now() - interval '2 days';
  select count(*) into n_ip from public.signup_hits where ip_hash = p_ip and at > now() - interval '1 hour';
  select count(*) into n_all from public.signup_hits where at > now() - interval '1 day';
  if n_ip >= 5 or n_all >= 200 then return false; end if;
  insert into public.signup_hits(ip_hash) values (p_ip);
  return true;
end $$;
revoke execute on function public.signup_allow(text) from public, anon, authenticated;
