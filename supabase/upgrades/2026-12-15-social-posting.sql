-- "Post to all": upload a video once, post it to Facebook, Instagram, YouTube and TikTok (now or scheduled).
-- Safe to run more than once. Already included in schema.sql for fresh installs.
-- Works with the Edge Function "social" (supabase/functions/social/index.ts).

-- Connected accounts. Holds the platform keys, so only the server function can read it (no staff policies on purpose).
create table if not exists public.social_accounts(
  platform text primary key check (platform in ('facebook','instagram','youtube','tiktok')),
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
  platform text not null check (platform in ('facebook','instagram','youtube','tiktok')),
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
  url:='https://hcthxebvafsrpebbsmvw.supabase.co/functions/v1/social',
  body:='{"action":"tick"}'::jsonb,
  headers:=jsonb_build_object('Content-Type','application/json','x-bmb-cron',public.bmb_cron_secret()))
  where exists (select 1 from public.social_targets where status in ('Waiting','Posting') and next_at <= now() and (locked_until is null or locked_until < now()))
     or (extract(minute from now())::int = 17 and extract(hour from now())::int = 9)$$);
