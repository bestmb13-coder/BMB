-- Card payments through Stripe (pay.html, client accounts, dashboard "Card payment link").
-- Safe to run more than once. Already included in schema.sql for fresh installs.

-- A Stripe payment is recorded once, however many times Stripe or the thank-you page reports it
alter table public.payments add column if not exists stripe_id text unique;

-- Payment links staff send to clients (WhatsApp / email). The token is the secret in the link.
create table if not exists public.pay_links(
  token text primary key default replace(replace(encode(extensions.gen_random_bytes(18),'base64'),'+','-'),'/','_'),
  member_id uuid not null references public.members(id) on delete cascade,
  amount numeric(10,2) not null check (amount > 0),
  created_by text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '14 days',
  paid_at timestamptz,
  receipt_no text
);
create index if not exists pay_links_member on public.pay_links(member_id);
alter table public.pay_links enable row level security;
drop policy if exists staff_read on public.pay_links;
create policy staff_read on public.pay_links for select to authenticated using (public.is_staff());
revoke all on public.pay_links from anon, authenticated;
grant select on public.pay_links to authenticated;
grant all on public.pay_links to service_role;

-- Records a completed Stripe payment. Only the server function (service role) can call it.
-- If the card payment is more than the balance (for example, cash was also recorded meanwhile),
-- the money is still recorded, the agreed rate is raised to match and a staff note explains it.
create or replace function public.record_card_payment(p_member uuid, p_amount numeric, p_stripe_id text, p_reference text default '')
returns public.payments language plpgsql security definer set search_path='' as $$
declare m public.members; n int; r public.payments; over numeric;
begin
  select * into r from public.payments where stripe_id = p_stripe_id;
  if found then return r; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Invalid amount'; end if;
  select * into m from public.members where id=p_member for update;
  if not found then raise exception 'Client not found'; end if;
  select * into r from public.payments where stripe_id = p_stripe_id; -- re-check after the lock
  if found then return r; end if;
  over := m.fee_paid + p_amount - coalesce(m.agreed_fee, 0);
  if over > 0 then
    update public.members set agreed_fee = m.fee_paid + p_amount where id=p_member;
    insert into public.notes(member_id,body,created_by) values (p_member,
      'Card payment of $'||to_char(p_amount,'FM999999990.00')||' was $'||to_char(over,'FM999999990.00')||
      ' more than the balance, so the agreed rate was raised from '||coalesce('$'||to_char(m.agreed_fee,'FM999999990.00'),'(not set)')||
      ' to $'||to_char(m.fee_paid + p_amount,'FM999999990.00')||'. If this was a mistake, refund the extra in Stripe and correct the rate.','system');
  end if;
  select count(*)+1 into n from public.payments where member_id=p_member;
  insert into public.payments(member_id,receipt_no,amount,method,reference,recorded_by,stripe_id)
  values (p_member, m.member_no||'-R'||lpad(n::text,4,'0'), p_amount, 'Card (online)', left(coalesce(p_reference,''),200), 'Stripe (automatic)', p_stripe_id)
  returning * into r;
  update public.members set fee_paid = fee_paid + p_amount where id=p_member;
  insert into public.audit_log(actor,action,member_id,detail) values ('stripe','payment',p_member,jsonb_build_object('receipt',r.receipt_no,'amount',p_amount,'stripe',p_stripe_id));
  return r;
end $$;
revoke execute on function public.record_card_payment(uuid,numeric,text,text) from public, anon, authenticated;
grant execute on function public.record_card_payment(uuid,numeric,text,text) to service_role;

-- Stripe webhook signing secret, saved by the server function when it sets up the webhook itself
create or replace function public.bmb_stripe_webhook_secret() returns text language sql stable security definer set search_path='' as $$
  select decrypted_secret from vault.decrypted_secrets where name='bmb_stripe_webhook' limit 1 $$;
create or replace function public.bmb_set_stripe_webhook_secret(p_secret text) returns void language plpgsql security definer set search_path='' as $$
declare sid uuid;
begin
  select id into sid from vault.secrets where name='bmb_stripe_webhook';
  if sid is null then perform vault.create_secret(p_secret, 'bmb_stripe_webhook', 'Checks that card payment messages really come from Stripe');
  else perform vault.update_secret(sid, p_secret); end if;
end $$;
revoke execute on function public.bmb_stripe_webhook_secret(), public.bmb_set_stripe_webhook_secret(text) from public, anon, authenticated;
grant execute on function public.bmb_stripe_webhook_secret(), public.bmb_set_stripe_webhook_secret(text) to service_role;
