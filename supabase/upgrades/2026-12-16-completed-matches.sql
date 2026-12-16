-- Completed matches: staff mark a successful match as completed once both clients
-- have paid in full. Both profiles are closed (status 'Matched'), which takes them out
-- of matching and reminders, and the pair is listed on the dashboard's
-- "Completed matches" page. Nothing is deleted; a completed match can be reopened.

alter table public.members drop constraint if exists members_status_check;
alter table public.members add constraint members_status_check
  check (status in ('New','Active','On hold','Engaged','Married','Matched','Inactive'));

create table if not exists public.completed_matches(
  id uuid primary key default gen_random_uuid(),
  member_a uuid not null references public.members(id) on delete restrict,
  member_b uuid not null references public.members(id) on delete restrict,
  completed_at timestamptz not null default now(),
  completed_by text,
  note text check (length(note) <= 1000),
  prev_status_a text,
  prev_status_b text,
  paid_a numeric(10,2),
  paid_b numeric(10,2),
  reopened_at timestamptz,
  reopened_by text,
  check (member_a <> member_b)
);
create index if not exists completed_matches_a on public.completed_matches(member_a);
create index if not exists completed_matches_b on public.completed_matches(member_b);

alter table public.completed_matches enable row level security;
drop policy if exists staff_read on public.completed_matches;
create policy staff_read on public.completed_matches for select to authenticated using (public.is_staff());
revoke all on public.completed_matches from anon;
grant select on public.completed_matches to authenticated;
grant all on public.completed_matches to service_role;

create or replace function public.complete_match(p_member uuid, p_other uuid, p_note text default '')
returns public.completed_matches language plpgsql security definer set search_path='' as $$
declare a public.members; b public.members; r public.completed_matches;
begin
  perform public.require_staff();
  if p_member = p_other then raise exception 'Choose two different clients'; end if;
  select * into a from public.members where id=p_member for update;
  if not found then raise exception 'Client not found'; end if;
  select * into b from public.members where id=p_other for update;
  if not found then raise exception 'Client not found'; end if;
  if exists(select 1 from public.completed_matches where reopened_at is null and p_member in (member_a,member_b)) then
    raise exception '% is already in a completed match', a.first_name; end if;
  if exists(select 1 from public.completed_matches where reopened_at is null and p_other in (member_a,member_b)) then
    raise exception '% is already in a completed match', b.first_name; end if;
  if a.agreed_fee is null or a.fee_paid < a.agreed_fee then
    raise exception '% has not paid in full yet (balance %)', a.first_name, coalesce(to_char(a.agreed_fee - a.fee_paid,'FM999,990.00'),'no fee set'); end if;
  if b.agreed_fee is null or b.fee_paid < b.agreed_fee then
    raise exception '% has not paid in full yet (balance %)', b.first_name, coalesce(to_char(b.agreed_fee - b.fee_paid,'FM999,990.00'),'no fee set'); end if;
  insert into public.completed_matches(member_a,member_b,completed_by,note,prev_status_a,prev_status_b,paid_a,paid_b)
  values (p_member,p_other,public.actor(),nullif(left(coalesce(p_note,''),1000),''),a.status,b.status,a.fee_paid,b.fee_paid)
  returning * into r;
  update public.members set status='Matched' where id in (p_member,p_other);
  update public.match_suggestions set status='Introduced' where (member_id,other_id) in ((p_member,p_other),(p_other,p_member)) and status<>'Introduced';
  update public.match_suggestions set status='Dismissed' where status='New' and (member_id in (p_member,p_other) or other_id in (p_member,p_other));
  update public.reminders set status='Skipped' where status='Queued' and member_id in (p_member,p_other);
  insert into public.notes(member_id,body,created_by) values
    (p_member,'Match completed with '||b.first_name||' '||coalesce(b.last_name,'')||' ('||b.member_no||'). Profile closed.',public.actor()),
    (p_other,'Match completed with '||a.first_name||' '||coalesce(a.last_name,'')||' ('||a.member_no||'). Profile closed.',public.actor());
  insert into public.audit_log(actor,action,member_id,detail) values
    (public.actor(),'match_completed',p_member,jsonb_build_object('with',p_other,'match',r.id)),
    (public.actor(),'match_completed',p_other,jsonb_build_object('with',p_member,'match',r.id));
  return r;
end $$;

create or replace function public.reopen_match(p_match uuid) returns void language plpgsql security definer set search_path='' as $$
declare r public.completed_matches;
begin
  perform public.require_staff();
  select * into r from public.completed_matches where id=p_match for update;
  if not found or r.reopened_at is not null then raise exception 'This completed match was not found or is already reopened'; end if;
  update public.completed_matches set reopened_at=now(), reopened_by=public.actor() where id=p_match;
  update public.members set status=coalesce(nullif(r.prev_status_a,'Matched'),'Active') where id=r.member_a and status='Matched';
  update public.members set status=coalesce(nullif(r.prev_status_b,'Matched'),'Active') where id=r.member_b and status='Matched';
  insert into public.notes(member_id,body,created_by) values
    (r.member_a,'Completed match reopened. Profile is open again.',public.actor()),
    (r.member_b,'Completed match reopened. Profile is open again.',public.actor());
  insert into public.audit_log(actor,action,member_id,detail) values
    (public.actor(),'match_reopened',r.member_a,jsonb_build_object('match',p_match)),
    (public.actor(),'match_reopened',r.member_b,jsonb_build_object('match',p_match));
end $$;

revoke execute on function public.complete_match(uuid,uuid,text), public.reopen_match(uuid) from public, anon;
grant execute on function public.complete_match(uuid,uuid,text), public.reopen_match(uuid) to authenticated, service_role;
