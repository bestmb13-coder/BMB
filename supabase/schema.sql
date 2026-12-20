-- Best Marriage Bureau: complete database setup for Supabase.
-- Run this whole file once in the SQL Editor of a NEW Supabase project.
-- Before running: replace YOUR-PROJECT-REF below (3 places, in the cron jobs) with the new project's ref.

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- ===== Staff & auth helper =====
create table public.staff(
  email text primary key check (email = lower(email)),
  role text not null default 'staff' check (role in ('owner','staff')),
  added_at timestamptz not null default now()
);
insert into public.staff(email,role) values ('bestmb13@gmail.com','owner');

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(
    select 1 from auth.users u join public.staff s on s.email = lower(u.email)
    where u.id = auth.uid() and u.email_confirmed_at is not null)
$$;
create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(
    select 1 from auth.users u join public.staff s on s.email = lower(u.email)
    where u.id = auth.uid() and u.email_confirmed_at is not null and s.role='owner')
$$;

-- ===== Members =====
create sequence public.member_no_seq;
create table public.members(
  id uuid primary key default gen_random_uuid(),
  member_no text not null unique default 'BMB-' || lpad(nextval('public.member_no_seq')::text, 4, '0'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  status text not null default 'New' check (status in ('New','Active','On hold','Engaged','Married','Inactive')),
  first_name text not null check (length(first_name) between 1 and 100),
  last_name text check (length(last_name) <= 100),
  gender text check (gender in ('Male','Female')),
  dob date,
  phone text check (length(phone) <= 40),
  email text check (length(email) <= 200),
  profile jsonb not null default '{}'::jsonb,
  prefs jsonb not null default '{}'::jsonb,
  source text,
  id_type text,
  id_status text not null default 'Not submitted' check (id_status in ('Not submitted','Pending','Verified','Rejected')),
  share_consent boolean not null default false,
  consent jsonb not null default '{}'::jsonb,
  package text,
  agreed_fee numeric(10,2) check (agreed_fee >= 0),
  fee_paid numeric(10,2) not null default 0 check (fee_paid >= 0),
  payment_due date,
  plan_start date,
  plan_days int check (plan_days between 1 and 3650),
  plan_expiry date generated always as (plan_start + plan_days - 1) stored,
  target_date date,
  agreement_ref text,
  private_notes text,
  ai_biodata text,
  ai_biodata_at timestamptz,
  ai_check jsonb,
  ai_check_at timestamptz,
  balance numeric(10,2) generated always as (case when agreed_fee is null then null else agreed_fee - fee_paid end) stored,
  constraint paid_le_fee check (agreed_fee is null or fee_paid <= agreed_fee)
);
create index on public.members(status);

create table public.member_files(
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members(id) on delete cascade,
  kind text not null check (kind in ('id','photo')),
  position int not null default 0,
  path text not null unique,
  created_at timestamptz not null default now()
);
create index on public.member_files(member_id);

create table public.payments(
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members(id) on delete cascade,
  receipt_no text not null unique,
  amount numeric(10,2) not null check (amount > 0),
  method text, reference text,
  received_at timestamptz not null default now(),
  recorded_by text
);
create index on public.payments(member_id);

create table public.notes(
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members(id) on delete cascade,
  body text not null check (length(body) between 1 and 5000),
  created_at timestamptz not null default now(),
  created_by text
);
create index on public.notes(member_id);

create table public.invites(
  token text primary key default replace(replace(encode(extensions.gen_random_bytes(18),'base64'),'+','-'),'/','_'),
  for_name text, phone text, email text,
  created_by text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '14 days',
  used_at timestamptz,
  member_id uuid references public.members(id) on delete set null
);

create table public.match_suggestions(
  member_id uuid not null references public.members(id) on delete cascade,
  other_id uuid not null references public.members(id) on delete cascade,
  score int not null,
  a_met int not null, a_total int not null, b_met int not null, b_total int not null,
  reasons jsonb not null default '{}'::jsonb,
  status text not null default 'New' check (status in ('New','Introduced','Dismissed')),
  computed_at timestamptz not null default now(),
  ai_score int check (ai_score between 0 and 100),
  ai_summary text,
  ai_concerns text,
  ai_at timestamptz,
  primary key (member_id, other_id)
);

create table public.reminders(
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members(id) on delete cascade,
  kind text not null check (kind in ('payment_due','plan_expiring','plan_expired')),
  due_date date not null,
  subject text not null, message text not null,
  status text not null default 'Queued' check (status in ('Queued','Sent','Skipped','Failed')),
  channel text, error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (member_id, kind, due_date)
);

create table public.audit_log(
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor text, action text not null, member_id uuid, detail jsonb
);

-- Permanent, unchangeable proof of what each client agreed to
create table public.consent_records (
  id uuid primary key default gen_random_uuid(),
  signed_at timestamptz not null default now(),
  member_id uuid,            -- no foreign key: the record survives if the client file is deleted
  member_no text,
  full_name text not null,
  dob date,
  phone text,
  email text,
  method text not null default 'Online registration form',
  ip text,
  user_agent text,
  policy_version text not null,
  policy_url text,
  consents jsonb not null    -- exact wording of every box the client ticked
);

-- updated_at trigger
create or replace function public.touch_updated() returns trigger language plpgsql set search_path='' as $$
begin new.updated_at := now(); return new; end $$;
create trigger members_touch before update on public.members for each row execute function public.touch_updated();

-- consent records are append-only
create or replace function public.consent_records_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'Consent records are permanent and cannot be changed or deleted';
end $$;
create trigger consent_records_no_update before update or delete on public.consent_records
  for each row execute function public.consent_records_append_only();
create trigger consent_records_no_truncate before truncate on public.consent_records
  for each statement execute function public.consent_records_append_only();

-- ===== Row level security =====
alter table public.staff enable row level security;
alter table public.members enable row level security;
alter table public.member_files enable row level security;
alter table public.payments enable row level security;
alter table public.notes enable row level security;
alter table public.invites enable row level security;
alter table public.match_suggestions enable row level security;
alter table public.reminders enable row level security;
alter table public.audit_log enable row level security;
alter table public.consent_records enable row level security;

create policy staff_read on public.staff for select to authenticated using (public.is_staff());
create policy owner_manage on public.staff for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy staff_all on public.members for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy staff_read on public.member_files for select to authenticated using (public.is_staff());
create policy staff_delete on public.member_files for delete to authenticated using (public.is_staff());
create policy staff_read on public.payments for select to authenticated using (public.is_staff());
create policy staff_all on public.notes for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy staff_all on public.invites for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy staff_all on public.match_suggestions for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy staff_all on public.reminders for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy staff_read on public.audit_log for select to authenticated using (public.is_staff());
create policy "staff read consent records" on public.consent_records for select to authenticated using (public.is_staff());

-- ===== Private file bucket (photos and IDs) =====
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('client-files','client-files',false,3145728,array['image/jpeg'])
on conflict (id) do nothing;
create policy bmb_staff_read_files on storage.objects for select to authenticated using (bucket_id='client-files' and public.is_staff());
create policy bmb_staff_upload_files on storage.objects for insert to authenticated with check (bucket_id='client-files' and public.is_staff());
create policy bmb_staff_delete_files on storage.objects for delete to authenticated using (bucket_id='client-files' and public.is_staff());

-- ===== Staff actions =====
create or replace function public.actor() returns text language sql stable set search_path='' as $$ select coalesce(auth.jwt()->>'email','system') $$;

create or replace function public.require_staff() returns void language plpgsql stable security definer set search_path='' as $$
begin if not public.is_staff() then raise exception 'Staff only' using errcode='42501'; end if; end $$;

-- Payments: the only way to change fee_paid
create or replace function public.record_payment(p_member uuid, p_amount numeric, p_method text default '', p_reference text default '')
returns public.payments language plpgsql security definer set search_path='' as $$
declare m public.members; n int; r public.payments;
begin
  perform public.require_staff();
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount,2) then raise exception 'Enter a positive CAD amount with at most two decimals'; end if;
  select * into m from public.members where id=p_member for update;
  if not found then raise exception 'Client not found'; end if;
  if m.agreed_fee is null then raise exception 'Set the agreed fee first'; end if;
  if m.fee_paid + p_amount > m.agreed_fee then raise exception 'Payment exceeds the outstanding balance of %', m.agreed_fee - m.fee_paid; end if;
  select count(*)+1 into n from public.payments where member_id=p_member;
  insert into public.payments(member_id,receipt_no,amount,method,reference,recorded_by)
  values (p_member, m.member_no||'-R'||lpad(n::text,4,'0'), p_amount, left(coalesce(p_method,''),100), left(coalesce(p_reference,''),200), public.actor())
  returning * into r;
  update public.members set fee_paid = fee_paid + p_amount where id=p_member;
  insert into public.audit_log(actor,action,member_id,detail) values (public.actor(),'payment',p_member,jsonb_build_object('receipt',r.receipt_no,'amount',p_amount));
  return r;
end $$;

create or replace function public.set_id_status(p_member uuid, p_status text) returns void language plpgsql security definer set search_path='' as $$
begin
  perform public.require_staff();
  if p_status not in ('Pending','Verified','Rejected') then raise exception 'Invalid status'; end if;
  if not exists(select 1 from public.member_files where member_id=p_member and kind='id') then raise exception 'No ID image on file'; end if;
  update public.members set id_status=p_status where id=p_member;
  insert into public.audit_log(actor,action,member_id,detail) values (public.actor(),'id_status',p_member,jsonb_build_object('status',p_status));
end $$;

create or replace function public.set_share_consent(p_member uuid, p_given boolean) returns void language plpgsql security definer set search_path='' as $$
begin
  perform public.require_staff();
  update public.members set share_consent=p_given,
    consent = consent || case when p_given then jsonb_build_object('share_at',now(),'share_method','Signed in person, recorded by '||public.actor(),'share_withdrawn_at',null)
                              else jsonb_build_object('share_withdrawn_at',now()) end
  where id=p_member;
  if p_given is false then update public.match_suggestions set status='Dismissed' where (member_id=p_member or other_id=p_member) and status='New'; end if;
  insert into public.audit_log(actor,action,member_id,detail) values (public.actor(), case when p_given then 'share_consent' else 'share_withdrawn' end, p_member, null);
end $$;

create or replace function public.attach_file(p_member uuid, p_kind text, p_path text, p_id_type text default null, p_consent boolean default false)
returns void language plpgsql security definer set search_path='' as $$
declare pos int;
begin
  perform public.require_staff();
  if p_kind not in ('id','photo') or p_path not like p_member::text||'/%' then raise exception 'Invalid file'; end if;
  if not exists(select 1 from storage.objects where bucket_id='client-files' and name=p_path) then raise exception 'File not uploaded'; end if;
  if p_kind='id' then
    if p_consent is not true then raise exception 'Record the client''s consent to ID verification first'; end if;
    if p_id_type not in ('Driver’s licence','Passport','Other government photo ID') then raise exception 'Choose the ID type'; end if;
    delete from public.member_files where member_id=p_member and kind='id';
    update public.members set id_type=p_id_type, id_status='Pending',
      consent = consent || jsonb_build_object('id_at',now(),'id_method','In person, recorded by '||public.actor()) where id=p_member;
  end if;
  select coalesce(max(position),0)+1 into pos from public.member_files where member_id=p_member and kind=p_kind;
  insert into public.member_files(member_id,kind,position,path) values (p_member,p_kind,pos,p_path);
  insert into public.audit_log(actor,action,member_id,detail) values (public.actor(),'attach_'||p_kind,p_member,null);
end $$;

create or replace function public.detach_file(p_file uuid) returns void language plpgsql security definer set search_path='' as $$
declare f public.member_files;
begin
  perform public.require_staff();
  delete from public.member_files where id=p_file returning * into f;
  if f.kind='id' then
    update public.members set id_status='Not submitted', consent = consent || jsonb_build_object('id_deleted_at',now()) where id=f.member_id;
  end if;
  insert into public.audit_log(actor,action,member_id,detail) values (public.actor(),'delete_'||f.kind,f.member_id,null);
end $$;

create or replace function public.create_invite(p_name text, p_phone text default null, p_email text default null)
returns public.invites language plpgsql security definer set search_path='' as $$
declare i public.invites;
begin
  perform public.require_staff();
  insert into public.invites(for_name,phone,email,created_by) values (left(p_name,100),left(p_phone,40),left(p_email,200),public.actor()) returning * into i;
  return i;
end $$;

-- ===== Matching engine (transparent preference scoring, both directions) =====
create or replace function public.member_age(d date) returns int language sql stable set search_path='' as $$ select extract(year from age(current_date, d))::int $$;

create or replace function public.pref_checks(a public.members, b public.members) returns jsonb language plpgsql stable set search_path='' as $$
declare r jsonb := '[]'; p jsonb := a.prefs; ab int := case when b.dob is null then null else public.member_age(b.dob) end;
  edu text[] := array['High school','Diploma / certificate','Bachelor','Master','Doctorate / professional'];
begin
  if coalesce(p->>'pAgeMin','')<>'' or coalesce(p->>'pAgeMax','')<>'' then
    r := r || jsonb_build_object('ok', ab is not null and (coalesce(p->>'pAgeMin','')='' or ab >= (p->>'pAgeMin')::numeric) and (coalesce(p->>'pAgeMax','')='' or ab <= (p->>'pAgeMax')::numeric), 'label','age '||coalesce(ab::text,'?'),'w',3);
  end if;
  if jsonb_typeof(p->'pMarital')='array' and jsonb_array_length(p->'pMarital')>0 then
    r := r || jsonb_build_object('ok', (p->'pMarital') ? coalesce(b.profile->>'marital',''), 'label', lower(coalesce(b.profile->>'marital','marital status ?')),'w',2);
  end if;
  if jsonb_typeof(p->'pImm')='array' and jsonb_array_length(p->'pImm')>0 then
    r := r || jsonb_build_object('ok', (p->'pImm') ? coalesce(b.profile->>'imm',''), 'label', lower(coalesce(b.profile->>'imm','status ?')),'w',2);
  end if;
  if coalesce(p->>'pReligion','') not in ('','Any') then
    r := r || jsonb_build_object('ok', p->>'pReligion' = b.profile->>'religion', 'label', coalesce(b.profile->>'religion','religion ?'),'w',2);
  end if;
  if coalesce(p->>'pEdu','')<>'' then
    r := r || jsonb_build_object('ok', coalesce(array_position(edu,b.profile->>'edu'),0) >= coalesce(array_position(edu,p->>'pEdu'),99), 'label', lower(coalesce(b.profile->>'edu','education ?')),'w',1);
  end if;
  if coalesce(p->>'pIncome','')<>'' and (p->>'pIncome') ~ '^[0-9.]+$' then
    r := r || jsonb_build_object('ok', coalesce(nullif(b.profile->>'income','')::numeric,0) >= (p->>'pIncome')::numeric, 'label','income '||coalesce(nullif(b.profile->>'income',''),'?'),'w',1);
  end if;
  return r;
exception when others then return r;
end $$;

create or replace function public.is_eligible(m public.members) returns boolean language sql stable set search_path='' as $$
  select m.status='Active' and m.id_status='Verified' and m.share_consent and m.gender is not null
     and m.plan_start is not null and m.plan_start <= current_date and m.plan_expiry >= current_date
$$;

create or replace function public.refresh_matches() returns int language plpgsql security definer set search_path='' as $$
declare a public.members; b public.members; x jsonb; y jsonb; wt int; got int; n int := 0;
begin
  if auth.uid() is not null then perform public.require_staff(); end if;
  delete from public.match_suggestions s where s.status='New' and not exists(
    select 1 from public.members m1, public.members m2 where m1.id=s.member_id and m2.id=s.other_id and public.is_eligible(m1) and public.is_eligible(m2));
  for a in select * from public.members m where public.is_eligible(m) loop
    for b in select * from public.members m where public.is_eligible(m) and m.id<>a.id and m.gender<>a.gender loop
      x := public.pref_checks(a,b); y := public.pref_checks(b,a);
      select coalesce(sum((e->>'w')::int),0), coalesce(sum(case when (e->>'ok')::boolean then (e->>'w')::int else 0 end),0)
        into wt, got from jsonb_array_elements(x||y) e;
      insert into public.match_suggestions(member_id,other_id,score,a_met,a_total,b_met,b_total,reasons,computed_at)
      values (a.id,b.id, case when wt=0 then 0 else round(got*100.0/wt) end,
        (select count(*) from jsonb_array_elements(x) e where (e->>'ok')::boolean), jsonb_array_length(x),
        (select count(*) from jsonb_array_elements(y) e where (e->>'ok')::boolean), jsonb_array_length(y),
        jsonb_build_object('fits_their_wishes',x,'their_fit',y), now())
      on conflict (member_id,other_id) do update set score=excluded.score,a_met=excluded.a_met,a_total=excluded.a_total,
        b_met=excluded.b_met,b_total=excluded.b_total,reasons=excluded.reasons,computed_at=excluded.computed_at;
      n := n+1;
    end loop;
  end loop;
  return n;
end $$;

create or replace function public.log_introduction(p_member uuid, p_other uuid) returns void language plpgsql security definer set search_path='' as $$
declare a text; b text;
begin
  perform public.require_staff();
  select first_name||' '||coalesce(last_name,'')||' ('||member_no||')' into a from public.members where id=p_member;
  select first_name||' '||coalesce(last_name,'')||' ('||member_no||')' into b from public.members where id=p_other;
  update public.match_suggestions set status='Introduced' where (member_id,other_id) in ((p_member,p_other),(p_other,p_member));
  insert into public.notes(member_id,body,created_by) values (p_member,'Introduced to '||b,public.actor()),(p_other,'Introduced to '||a,public.actor());
end $$;

-- ===== Reminders =====
create or replace function public.queue_reminders() returns int language plpgsql security definer set search_path='' as $$
declare m public.members; n int := 0; bal numeric;
begin
  if auth.uid() is not null then perform public.require_staff(); end if;
  for m in select * from public.members where status in ('New','Active','On hold') loop
    bal := coalesce(m.agreed_fee,0) - m.fee_paid;
    if m.payment_due is not null and bal > 0 and m.payment_due <= current_date + 3 then
      insert into public.reminders(member_id,kind,due_date,subject,message) values (m.id,'payment_due',m.payment_due,
        'Best Marriage Bureau – payment reminder',
        'Dear '||m.first_name||', this is a friendly reminder from Best Marriage Bureau that a balance of CAD '||to_char(bal,'FM999,990.00')||
        ' on your membership ('||m.member_no||') is due on '||to_char(m.payment_due,'FMMonth DD, YYYY')||'. If you have already paid, please ignore this message. Questions: 705-805-8181.')
      on conflict do nothing; n := n + 1;
    end if;
    if m.plan_expiry is not null and m.plan_expiry between current_date and current_date + 7 then
      insert into public.reminders(member_id,kind,due_date,subject,message) values (m.id,'plan_expiring',m.plan_expiry,
        'Best Marriage Bureau – membership ending soon',
        'Dear '||m.first_name||', your Best Marriage Bureau membership ('||m.member_no||') ends on '||to_char(m.plan_expiry,'FMMonth DD, YYYY')||
        '. Please contact us at 705-805-8181 if you would like to discuss renewal.')
      on conflict do nothing; n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- Secret that lets only the daily job start a full AI matching run
select vault.create_secret(encode(extensions.gen_random_bytes(24),'hex'), 'bmb_cron_secret', 'Starts the daily AI matching run');
create or replace function public.bmb_cron_secret() returns text language sql stable security definer set search_path='' as $$
  select decrypted_secret from vault.decrypted_secrets where name='bmb_cron_secret' limit 1 $$;

-- ===== Permissions =====
revoke execute on all functions in schema public from anon, public;
grant execute on function public.is_staff(), public.is_owner(), public.record_payment(uuid,numeric,text,text), public.set_id_status(uuid,text),
  public.set_share_consent(uuid,boolean), public.attach_file(uuid,text,text,text,boolean), public.detach_file(uuid), public.create_invite(text,text,text),
  public.refresh_matches(), public.log_introduction(uuid,uuid), public.queue_reminders() to authenticated;
revoke execute on function public.bmb_cron_secret() from public, anon, authenticated;
alter default privileges in schema public revoke execute on functions from anon, public;

revoke all on public.staff, public.members, public.member_files, public.payments, public.notes, public.invites, public.match_suggestions, public.reminders, public.audit_log, public.consent_records from anon;
grant usage on schema public to authenticated, service_role;
grant all on public.staff, public.members, public.member_files, public.payments, public.notes, public.invites, public.match_suggestions, public.reminders, public.audit_log, public.consent_records to service_role;
grant usage, select on all sequences in schema public to service_role;
grant usage, select on sequence public.member_no_seq to authenticated;
grant execute on all functions in schema public to service_role;
grant select on public.members, public.member_files, public.payments, public.audit_log, public.staff, public.consent_records to authenticated;
revoke insert, update, delete on public.members from authenticated;
grant insert (first_name,last_name,gender,dob,phone,email,profile,prefs,source,status,package,agreed_fee,payment_due,plan_start,plan_days,target_date,agreement_ref,private_notes) on public.members to authenticated;
grant update (first_name,last_name,gender,dob,phone,email,profile,prefs,source,status,package,agreed_fee,payment_due,plan_start,plan_days,target_date,agreement_ref,private_notes) on public.members to authenticated;
grant delete on public.members, public.member_files to authenticated;
grant insert, update, delete on public.staff to authenticated;
grant select, insert, update, delete on public.notes, public.invites, public.reminders to authenticated;
grant select, delete on public.match_suggestions to authenticated;
grant update (status) on public.match_suggestions to authenticated;
revoke insert, update, delete on public.consent_records from anon, authenticated;

-- ===== Daily automation (10:00 UTC = 5–6 am Toronto) =====
-- Replace YOUR-PROJECT-REF with the new project's ref (Settings > General).
select cron.schedule('bmb-daily-matches', '7 10 * * *', $$select public.refresh_matches()$$);
select cron.schedule('bmb-daily-reminders', '12 10 * * *', $$select public.queue_reminders()$$);
select cron.schedule('bmb-daily-send-reminders', '20 10 * * *', $$select net.http_post(url:='https://YOUR-PROJECT-REF.supabase.co/functions/v1/bmb', body:='{"action":"send_reminders"}'::jsonb, headers:='{"Content-Type":"application/json"}'::jsonb)$$);
select cron.schedule('bmb-daily-ai-matching', '30 10 * * *', $$select net.http_post(
  url:='https://YOUR-PROJECT-REF.supabase.co/functions/v1/bmb',
  body:='{"action":"ai_match_all"}'::jsonb,
  headers:=jsonb_build_object('Content-Type','application/json','x-bmb-cron',public.bmb_cron_secret()))$$);

-- ===== Website sign-up (create-profile.html) =====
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

-- ===== Card payments (Stripe) =====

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
-- ===== Post videos to all channels (social.js + Edge Function "social") =====
-- Replace YOUR-PROJECT-REF in the cron job at the end of this section.
-- Connected accounts. Holds the platform keys, so only the server function can read it (no staff policies on purpose).
create table if not exists public.social_accounts(
  platform text primary key check (platform in ('facebook','instagram','youtube','tiktok','threads')),
  account_id text not null,
  account_name text,
  access_token text not null,
  refresh_token text,
  expires_at timestamptz,
  connected_by text,
  connected_at timestamptz not null default now()
);
alter table public.social_accounts enable row level security;

-- Short-lived sign-in attempts (protects the "Connect" buttons against forged callbacks)
create table if not exists public.social_oauth(
  state text primary key,
  provider text not null,
  created_by text not null,
  data jsonb,
  created_at timestamptz not null default now()
);
alter table public.social_oauth enable row level security;

-- One row per video. One target row per platform it goes to.
create table if not exists public.social_posts(
  id uuid primary key default gen_random_uuid(),
  title text,
  caption text not null default '',
  video_path text,
  video_name text,
  video_size bigint,
  run_at timestamptz not null default now(),
  options jsonb not null default '{}'::jsonb,
  created_by text,
  created_at timestamptz not null default now()
);
create table if not exists public.social_targets(
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.social_posts(id) on delete cascade,
  platform text not null check (platform in ('facebook','instagram','youtube','tiktok','threads')),
  status text not null default 'Waiting' check (status in ('Waiting','Posting','Posted','Failed','Cancelled')),
  step text,
  state jsonb not null default '{}'::jsonb,
  next_at timestamptz not null default now(),
  locked_until timestamptz,
  result_url text,
  error text,
  updated_at timestamptz not null default now(),
  unique(post_id, platform)
);
create index if not exists social_targets_due on public.social_targets(next_at) where status in ('Waiting','Posting');
alter table public.social_posts enable row level security;
alter table public.social_targets enable row level security;
drop policy if exists staff_read on public.social_posts;
drop policy if exists staff_read on public.social_targets;
create policy staff_read on public.social_posts for select to authenticated using (public.is_staff());
create policy staff_read on public.social_targets for select to authenticated using (public.is_staff());
revoke all on public.social_accounts, public.social_oauth, public.social_posts, public.social_targets from anon, authenticated;
grant select on public.social_posts, public.social_targets to authenticated;
grant all on public.social_accounts, public.social_oauth, public.social_posts, public.social_targets to service_role;

-- Hands due work to one server run at a time, so a video is never posted twice
create or replace function public.claim_social_targets(p_limit int default 4) returns setof public.social_targets
language sql security definer set search_path='' as $$
  update public.social_targets t set locked_until = now() + interval '4 minutes', status = 'Posting', updated_at = now()
  where t.id in (
    select id from public.social_targets
    where status in ('Waiting','Posting') and next_at <= now() and (locked_until is null or locked_until < now())
    order by next_at limit p_limit for update skip locked)
  returning t.*
$$;
revoke execute on function public.claim_social_targets(int) from public, anon, authenticated;
grant execute on function public.claim_social_targets(int) to service_role;

-- Private video storage. Staff upload here; the server reads it when posting and deletes it a few days later.
insert into storage.buckets(id,name,public,allowed_mime_types)
values ('social-videos','social-videos',false,array['video/mp4','video/quicktime'])
on conflict (id) do nothing;
drop policy if exists bmb_staff_read_videos on storage.objects;
drop policy if exists bmb_staff_upload_videos on storage.objects;
drop policy if exists bmb_staff_delete_videos on storage.objects;
create policy bmb_staff_read_videos on storage.objects for select to authenticated using (bucket_id='social-videos' and public.is_staff());
create policy bmb_staff_upload_videos on storage.objects for insert to authenticated with check (bucket_id='social-videos' and public.is_staff());
create policy bmb_staff_delete_videos on storage.objects for delete to authenticated using (bucket_id='social-videos' and public.is_staff());

-- Every minute: if a post is due, wake the "social" server function (does nothing otherwise)
select cron.unschedule('bmb-social-posting') where exists (select 1 from cron.job where jobname='bmb-social-posting');
select cron.schedule('bmb-social-posting', '* * * * *', $$select net.http_post(
  url:='https://YOUR-PROJECT-REF.supabase.co/functions/v1/social',
  body:='{"action":"tick"}'::jsonb,
  headers:=jsonb_build_object('Content-Type','application/json','x-bmb-cron',public.bmb_cron_secret()))
  where exists (select 1 from public.social_targets where status in ('Waiting','Posting') and next_at <= now() and (locked_until is null or locked_until < now()))
     or (extract(minute from now())::int = 17 and extract(hour from now())::int = 9)$$);

-- ---------- Appointment booking (website "Book an appointment", dashboard "Appointments") ----------
-- One row of settings. hours: weekday (0 = Sunday … 6 = Saturday) -> ["HH:MM","HH:MM"], or null when closed.
create table if not exists public.booking_settings(
  id int primary key default 1 check (id = 1),
  open boolean not null default true,
  slot_minutes int not null default 30 check (slot_minutes between 10 and 240),
  days_ahead int not null default 30 check (days_ahead between 1 and 180),
  min_notice_hours int not null default 12 check (min_notice_hours between 0 and 336),
  hours jsonb not null default '{"0":null,"1":["10:00","18:00"],"2":["10:00","18:00"],"3":["10:00","18:00"],"4":["10:00","18:00"],"5":["10:00","18:00"],"6":["10:00","18:00"]}',
  types text[] not null default array['In person at our Mississauga office','Phone call','Video call (WhatsApp)'],
  updated_at timestamptz not null default now()
);
insert into public.booking_settings(id) values (1) on conflict (id) do nothing;

-- Whole days the office takes no bookings (holidays, time off)
create table if not exists public.booking_blocks(
  day date primary key,
  note text check (char_length(note) <= 200),
  created_at timestamptz not null default now()
);

create table if not exists public.bookings(
  id uuid primary key default gen_random_uuid(),
  ref text not null unique default upper(substr(md5(gen_random_uuid()::text), 1, 6)),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  name text not null check (char_length(name) between 2 and 100),
  phone text not null check (char_length(phone) between 7 and 30),
  email text check (char_length(email) <= 200),
  meeting_type text not null check (char_length(meeting_type) <= 100),
  notes text check (char_length(notes) <= 1000),
  status text not null default 'Requested' check (status in ('Requested','Confirmed','Cancelled','Done','No-show')),
  source text not null default 'Website' check (source in ('Website','Staff')),
  staff_notes text check (char_length(staff_notes) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at)
);
create index if not exists bookings_starts on public.bookings(starts_at);
-- No double booking: two open bookings can never overlap, whoever creates them
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'bookings_no_overlap') then
    alter table public.bookings add constraint bookings_no_overlap
      exclude using gist (tstzrange(starts_at, ends_at) with &&) where (status in ('Requested','Confirmed'));
  end if;
end $$;

-- Rate limit for website bookings (per connection and overall)
create table if not exists public.booking_hits(ip_hash text not null, at timestamptz not null default now());
create index if not exists booking_hits_at on public.booking_hits(at);

alter table public.booking_settings enable row level security;
alter table public.booking_blocks enable row level security;
alter table public.bookings enable row level security;
alter table public.booking_hits enable row level security;

drop policy if exists staff_all on public.booking_settings;
drop policy if exists staff_all on public.booking_blocks;
drop policy if exists staff_all on public.bookings;
create policy staff_all on public.booking_settings for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy staff_all on public.booking_blocks for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy staff_all on public.bookings for all to authenticated using (public.is_staff()) with check (public.is_staff());
grant select, insert, update, delete on public.booking_settings, public.booking_blocks, public.bookings to authenticated;
grant all on public.booking_settings, public.booking_blocks, public.bookings, public.booking_hits to service_role;

-- Free start times (Toronto time) for the next days. Returns times only, never anyone's details.
create or replace function public.booking_slots(p_from date default null, p_days int default null)
returns table(starts_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare
  s public.booking_settings;
  tz constant text := 'America/Toronto';
  today date := (now() at time zone tz)::date;
  d date; last_d date; r jsonb; t timestamp; t_end timestamp; st timestamptz;
begin
  select * into s from public.booking_settings where id = 1;
  if not found or not s.open then return; end if;
  d := greatest(coalesce(p_from, today), today);
  last_d := least(d + greatest(coalesce(p_days, s.days_ahead), 1) - 1, today + s.days_ahead);
  while d <= last_d loop
    r := s.hours -> extract(dow from d)::int::text;
    if r is not null and jsonb_typeof(r) = 'array' and jsonb_array_length(r) = 2
       and not exists (select 1 from public.booking_blocks b where b.day = d) then
      t := d + (r->>0)::time;
      t_end := d + (r->>1)::time;
      while t + make_interval(mins => s.slot_minutes) <= t_end loop
        st := t at time zone tz;
        if st >= now() + make_interval(hours => s.min_notice_hours)
           and not exists (select 1 from public.bookings b
                           where b.status in ('Requested','Confirmed')
                             and tstzrange(b.starts_at, b.ends_at) && tstzrange(st, st + make_interval(mins => s.slot_minutes))) then
          starts_at := st; return next;
        end if;
        t := t + make_interval(mins => s.slot_minutes);
      end loop;
    end if;
    d := d + 1;
  end loop;
end $$;

-- Website booking. Checks the time is still free, then saves it as "Requested" for staff to confirm.
create or replace function public.book_appointment(p_start timestamptz, p_name text, p_phone text, p_email text default null,
  p_type text default null, p_notes text default null)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  s public.booking_settings;
  ip text; h text; n_ip int; n_all int; n_phone int;
  nm text := btrim(coalesce(p_name, ''));
  ph text := btrim(coalesce(p_phone, ''));
  em text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  ty text := btrim(coalesce(p_type, ''));
  nt text := nullif(btrim(coalesce(p_notes, '')), '');
  b public.bookings;
begin
  select * into s from public.booking_settings where id = 1;
  if not found or not s.open then raise exception 'Online booking is closed right now. Please call or WhatsApp 705-805-8181.'; end if;
  if char_length(nm) < 2 or char_length(nm) > 100 then raise exception 'Please enter your name.'; end if;
  if char_length(regexp_replace(ph, '\D', '', 'g')) not between 7 and 15 or char_length(ph) > 30 then raise exception 'Please enter a phone number we can call or WhatsApp.'; end if;
  if em is not null and (char_length(em) > 200 or em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then raise exception 'Please check your email address.'; end if;
  if ty = '' then ty := s.types[1]; end if;
  if not (ty = any(s.types)) then raise exception 'Please choose how you would like to meet.'; end if;
  if char_length(coalesce(nt, '')) > 1000 then raise exception 'Your message is too long (1000 characters at most).'; end if;

  -- rate limit: 4 an hour per connection, 150 a day overall, 2 open future bookings per phone number
  ip := coalesce(split_part(coalesce(current_setting('request.headers', true), '{}')::json->>'x-forwarded-for', ',', 1), '');
  h := encode(sha256(convert_to('bmb-book:' || ip, 'UTF8')), 'hex');
  delete from public.booking_hits where at < now() - interval '2 days';
  select count(*) into n_ip from public.booking_hits where ip_hash = h and at > now() - interval '1 hour';
  select count(*) into n_all from public.booking_hits where at > now() - interval '1 day';
  if n_ip >= 4 or n_all >= 150 then raise exception 'Too many bookings from this connection. Please call or WhatsApp 705-805-8181.'; end if;
  select count(*) into n_phone from public.bookings
   where regexp_replace(phone, '\D', '', 'g') = regexp_replace(ph, '\D', '', 'g')
     and status in ('Requested','Confirmed') and starts_at > now();
  if n_phone >= 2 then raise exception 'You already have appointments booked. Please call or WhatsApp 705-805-8181 to change them.'; end if;
  insert into public.booking_hits(ip_hash) values (h);

  if not exists (select 1 from public.booking_slots((p_start at time zone 'America/Toronto')::date, 1) x where x.starts_at = p_start) then
    raise exception 'Sorry, that time was just taken. Please pick another time.';
  end if;
  begin
    insert into public.bookings(starts_at, ends_at, name, phone, email, meeting_type, notes)
    values (p_start, p_start + make_interval(mins => s.slot_minutes), nm, ph, em, ty, nt)
    returning * into b;
  exception when exclusion_violation then
    raise exception 'Sorry, that time was just taken. Please pick another time.';
  end;
  insert into public.audit_log(actor, action, detail) values ('website', 'booking', jsonb_build_object('booking', b.id, 'ref', b.ref));
  return jsonb_build_object('ref', b.ref, 'starts_at', b.starts_at, 'ends_at', b.ends_at, 'meeting_type', b.meeting_type);
end $$;

-- Public booking options for the website (no personal data)
create or replace function public.booking_options() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('open', s.open, 'types', to_jsonb(s.types), 'slot_minutes', s.slot_minutes, 'days_ahead', s.days_ahead)
  from public.booking_settings s where s.id = 1
$$;

revoke execute on function public.booking_slots(date, int), public.book_appointment(timestamptz, text, text, text, text, text), public.booking_options() from public;
grant execute on function public.booking_slots(date, int), public.book_appointment(timestamptz, text, text, text, text, text), public.booking_options() to anon, authenticated, service_role;
