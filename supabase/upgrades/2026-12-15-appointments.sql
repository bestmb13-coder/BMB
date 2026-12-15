-- Website appointment booking ("Book an appointment" on index.html, "Appointments" page in admin.html).
-- Visitors pick a free time and leave their name and phone. Staff set opening hours, confirm or cancel.
-- No server function needed: the website calls two safe database functions (booking_slots, book_appointment).
-- Safe to run more than once. Already included in schema.sql for fresh installs.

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
