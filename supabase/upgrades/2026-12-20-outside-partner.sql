-- Completed matches: allow a partner from outside the bureau (not a client in the system),
-- and allow completing a match while a balance is still owed (shown on the page).
-- Adds columns and replaces complete_match. Deletes nothing.

alter table public.completed_matches alter column member_b drop not null;
alter table public.completed_matches add column if not exists partner_name text check (length(partner_name) <= 200);
alter table public.completed_matches add column if not exists partner_contact text check (length(partner_contact) <= 200);
alter table public.completed_matches add column if not exists balance_owed numeric(10,2) not null default 0;
alter table public.completed_matches drop constraint if exists completed_matches_partner_check;
alter table public.completed_matches add constraint completed_matches_partner_check
  check (member_b is not null or length(trim(coalesce(partner_name,''))) > 0);

drop function if exists public.complete_match(uuid,uuid,text);
create or replace function public.complete_match(p_member uuid, p_other uuid default null, p_note text default '',
  p_partner_name text default null, p_partner_contact text default null, p_allow_balance boolean default false)
returns public.completed_matches language plpgsql security definer set search_path='' as $$
declare a public.members; b public.members; r public.completed_matches; owed numeric := 0; who text;
begin
  perform public.require_staff();
  if p_other is null and length(trim(coalesce(p_partner_name,''))) = 0 then raise exception 'Choose the partner or type the outside partner''s name'; end if;
  if p_member = p_other then raise exception 'Choose two different clients'; end if;
  select * into a from public.members where id=p_member for update;
  if not found then raise exception 'Client not found'; end if;
  if exists(select 1 from public.completed_matches where reopened_at is null and p_member in (member_a,member_b)) then
    raise exception '% is already in a completed match', a.first_name; end if;
  if a.agreed_fee is not null then owed := owed + greatest(a.agreed_fee - a.fee_paid,0); end if;
  if not p_allow_balance and (a.agreed_fee is null or a.fee_paid < a.agreed_fee) then
    raise exception '% has not paid in full yet (balance %)', a.first_name, coalesce(to_char(a.agreed_fee - a.fee_paid,'FM999,990.00'),'no fee set'); end if;
  if p_other is not null then
    select * into b from public.members where id=p_other for update;
    if not found then raise exception 'Client not found'; end if;
    if exists(select 1 from public.completed_matches where reopened_at is null and p_other in (member_a,member_b)) then
      raise exception '% is already in a completed match', b.first_name; end if;
    if b.agreed_fee is not null then owed := owed + greatest(b.agreed_fee - b.fee_paid,0); end if;
    if not p_allow_balance and (b.agreed_fee is null or b.fee_paid < b.agreed_fee) then
      raise exception '% has not paid in full yet (balance %)', b.first_name, coalesce(to_char(b.agreed_fee - b.fee_paid,'FM999,990.00'),'no fee set'); end if;
  end if;
  insert into public.completed_matches(member_a,member_b,partner_name,partner_contact,completed_by,note,prev_status_a,prev_status_b,paid_a,paid_b,balance_owed)
  values (p_member,p_other,nullif(left(trim(coalesce(p_partner_name,'')),200),''),nullif(left(trim(coalesce(p_partner_contact,'')),200),''),
    public.actor(),nullif(left(coalesce(p_note,''),1000),''),a.status,b.status,a.fee_paid,b.fee_paid,owed)
  returning * into r;
  update public.members set status='Matched' where id=p_member or id=p_other;
  update public.match_suggestions set status='Dismissed' where status='New' and (member_id in (p_member,p_other) or other_id in (p_member,p_other));
  if p_other is not null then
    update public.match_suggestions set status='Introduced' where (member_id,other_id) in ((p_member,p_other),(p_other,p_member));
    who := b.first_name||' '||coalesce(b.last_name,'')||' ('||b.member_no||')';
    insert into public.notes(member_id,body,created_by) values (p_other,'Match completed with '||a.first_name||' '||coalesce(a.last_name,'')||' ('||a.member_no||'). Profile closed.',public.actor());
    insert into public.audit_log(actor,action,member_id,detail) values (public.actor(),'match_completed',p_other,jsonb_build_object('with',p_member,'match',r.id));
  else
    who := r.partner_name||' (outside partner)';
  end if;
  if owed = 0 then update public.reminders set status='Skipped' where status='Queued' and (member_id=p_member or member_id=p_other); end if;
  insert into public.notes(member_id,body,created_by) values (p_member,'Match completed with '||who||'. Profile closed.'||case when owed>0 then ' Balance still owed: '||to_char(owed,'FM999,990.00') else '' end,public.actor());
  insert into public.audit_log(actor,action,member_id,detail) values (public.actor(),'match_completed',p_member,jsonb_build_object('with',coalesce(p_other::text,r.partner_name),'match',r.id,'balance_owed',owed));
  return r;
end $$;

revoke execute on function public.complete_match(uuid,uuid,text,text,text,boolean) from public, anon;
grant execute on function public.complete_match(uuid,uuid,text,text,text,boolean) to authenticated, service_role;

create or replace function public.reopen_match(p_match uuid) returns void language plpgsql security definer set search_path='' as $$
declare r public.completed_matches;
begin
  perform public.require_staff();
  select * into r from public.completed_matches where id=p_match for update;
  if not found or r.reopened_at is not null then raise exception 'This completed match was not found or is already reopened'; end if;
  update public.completed_matches set reopened_at=now(), reopened_by=public.actor() where id=p_match;
  update public.members set status=coalesce(nullif(r.prev_status_a,'Matched'),'Active') where id=r.member_a and status='Matched';
  insert into public.notes(member_id,body,created_by) values (r.member_a,'Completed match reopened. Profile is open again.',public.actor());
  insert into public.audit_log(actor,action,member_id,detail) values (public.actor(),'match_reopened',r.member_a,jsonb_build_object('match',p_match));
  if r.member_b is not null then
    update public.members set status=coalesce(nullif(r.prev_status_b,'Matched'),'Active') where id=r.member_b and status='Matched';
    insert into public.notes(member_id,body,created_by) values (r.member_b,'Completed match reopened. Profile is open again.',public.actor());
    insert into public.audit_log(actor,action,member_id,detail) values (public.actor(),'match_reopened',r.member_b,jsonb_build_object('match',p_match));
  end if;
end $$;
