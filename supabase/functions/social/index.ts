// Best Marriage Bureau — "Post to all" server function.
// Upload a video once in the staff dashboard; this posts it to Facebook (Page Reel), Instagram (Reel),
// YouTube, TikTok and Threads through their official APIs, now or at a scheduled time.
//
// Deploy as an Edge Function named "social" with "Verify JWT" turned OFF (it does its own sign-in checks,
// and the platforms' sign-in pages must be able to return to /social/callback).
// Secrets it reads (Supabase → Edge Functions → Secrets). Each platform switches on when its pair is added:
//   META_APP_ID, META_APP_SECRET            Facebook Page + Instagram
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET  YouTube
//   TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET TikTok
//   THREADS_APP_ID, THREADS_APP_SECRET      Threads (the Threads app ID and secret from the Meta app's Threads use case)
//   optional: META_GRAPH_VERSION (default v26.0), TIKTOK_SCOPES
// Platform keys and sign-in tokens never leave the server: they live in table social_accounts, which staff cannot read.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
  JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
const db = createClient(SB_URL, SERVICE_KEY, { auth: { persistSession: false } });
const BUCKET = "social-videos";
const CALLBACK = `${SB_URL}/functions/v1/social/callback`;
const GRAPH = `https://graph.facebook.com/${Deno.env.get("META_GRAPH_VERSION") || "v26.0"}`;
const DASHBOARD_HOSTS = ["bestmarriagebureau.ca", "www.bestmarriagebureau.ca", "bestmb13-coder.github.io"];
const DEFAULT_DASHBOARD = "https://bestmarriagebureau.ca/admin.html";
const THREADS = "https://graph.threads.com";
const PLATFORMS = ["facebook", "instagram", "youtube", "tiktok", "threads"] as const;
type Platform = typeof PLATFORMS[number];
const MB = 1024 * 1024;
const TIME_BUDGET_MS = 100_000; // stay well inside the Edge Function time limit; unfinished work continues next minute

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
class UserError extends Error {}
const str = (v: unknown, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");
const env = (k: string) => Deno.env.get(k) ?? "";
const configured = () => ({
  meta: !!(env("META_APP_ID") && env("META_APP_SECRET")),
  google: !!(env("GOOGLE_CLIENT_ID") && env("GOOGLE_CLIENT_SECRET")),
  tiktok: !!(env("TIKTOK_CLIENT_KEY") && env("TIKTOK_CLIENT_SECRET")),
  threads: !!(env("THREADS_APP_ID") && env("THREADS_APP_SECRET")),
});
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");

// ---------- who is calling ----------
async function staffEmail(req: Request): Promise<string> {
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) throw new UserError("Sign in required");
  const { data, error } = await db.auth.getUser(jwt);
  if (error || !data.user?.email || !data.user.email_confirmed_at) throw new UserError("Sign in required");
  if (data.user.app_metadata?.role === "client") throw new UserError("Staff only");
  const email = data.user.email.toLowerCase();
  const { data: s } = await db.from("staff").select("email").eq("email", email).maybeSingle();
  if (!s) throw new UserError("Staff only");
  return email;
}
async function isCron(req: Request) {
  const given = req.headers.get("x-bmb-cron") ?? "";
  if (!given) return false;
  const { data: secret } = await db.rpc("bmb_cron_secret");
  return !!secret && given === secret;
}

// ---------- small HTTP helpers ----------
async function call(url: string, init: RequestInit = {}, what = "Request") {
  const r = await fetch(url, init);
  const t = await r.text();
  let j: any = null;
  try { j = t ? JSON.parse(t) : null; } catch { /* not JSON */ }
  if (!r.ok) {
    const msg = j?.error?.error_user_msg || j?.error?.message || j?.error_description || j?.error?.message || (typeof j?.error === "string" ? j.error : "") || t.slice(0, 300);
    throw new Error(`${what} failed (${r.status}): ${msg}`);
  }
  return j;
}
const form = (o: Record<string, string | number | boolean | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== "") p.set(k, String(v));
  return p;
};
const graphPost = (path: string, params: Record<string, string | number | boolean | undefined>, what: string) =>
  call(`${GRAPH}/${path}`, { method: "POST", body: form(params) }, what);
const graphGet = (path: string, params: Record<string, string>, what: string) =>
  call(`${GRAPH}/${path}?${form(params)}`, {}, what);

// ---------- connected accounts ----------
type Account = { platform: Platform; account_id: string; account_name: string | null; access_token: string; refresh_token: string | null; expires_at: string | null };
async function saveAccount(a: Omit<Account, "platform"> & { platform: Platform }, by: string) {
  const { error } = await db.from("social_accounts").upsert({ ...a, connected_by: by, connected_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
}
async function account(platform: Platform): Promise<Account> {
  const { data } = await db.from("social_accounts").select("*").eq("platform", platform).maybeSingle();
  if (!data) throw new UserError(`${label(platform)} is not connected. Connect it in the dashboard (Post videos → Connected channels).`);
  if (platform === "youtube" && expiresSoon(data)) return await refreshGoogle(data);
  if (platform === "tiktok" && expiresSoon(data)) return await refreshTikTok(data);
  if (platform === "threads" && expiresSoon(data)) throw new UserError("Threads sign-in expired. Press Reconnect next to Threads.");
  return data;
}
const expiresSoon = (a: Account, mins = 5) => !!a.expires_at && new Date(a.expires_at).getTime() - Date.now() < mins * 60_000;
const label = (p: string) => ({ facebook: "Facebook", instagram: "Instagram", youtube: "YouTube", tiktok: "TikTok", threads: "Threads" } as Record<string, string>)[p] ?? p;
const inSeconds = (s: unknown) => new Date(Date.now() + Number(s || 3600) * 1000).toISOString();

async function refreshGoogle(a: Account): Promise<Account> {
  if (!a.refresh_token) throw new UserError("YouTube sign-in expired. Press Reconnect next to YouTube.");
  const j = await call("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: form({ client_id: env("GOOGLE_CLIENT_ID"), client_secret: env("GOOGLE_CLIENT_SECRET"), refresh_token: a.refresh_token, grant_type: "refresh_token" }),
  }, "YouTube sign-in refresh").catch((e) => { throw new UserError("YouTube sign-in expired. Press Reconnect next to YouTube. (" + e.message + ")"); });
  const next = { ...a, access_token: j.access_token, expires_at: inSeconds(j.expires_in), refresh_token: j.refresh_token || a.refresh_token };
  await db.from("social_accounts").update({ access_token: next.access_token, expires_at: next.expires_at, refresh_token: next.refresh_token }).eq("platform", "youtube");
  return next;
}
async function refreshTikTok(a: Account): Promise<Account> {
  if (!a.refresh_token) throw new UserError("TikTok sign-in expired. Press Reconnect next to TikTok.");
  const j = await call("https://open.tiktokapis.com/v2/oauth/token/", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form({ client_key: env("TIKTOK_CLIENT_KEY"), client_secret: env("TIKTOK_CLIENT_SECRET"), grant_type: "refresh_token", refresh_token: a.refresh_token }),
  }, "TikTok sign-in refresh");
  if (!j?.access_token) throw new UserError("TikTok sign-in expired. Press Reconnect next to TikTok.");
  const next = { ...a, access_token: j.access_token, expires_at: inSeconds(j.expires_in), refresh_token: j.refresh_token || a.refresh_token };
  await db.from("social_accounts").update({ access_token: next.access_token, expires_at: next.expires_at, refresh_token: next.refresh_token }).eq("platform", "tiktok");
  return next;
}

// Threads long-lived sign-ins last 60 days and can be renewed once they are a day old.
async function refreshThreads(a: Account): Promise<Account> {
  const j = await call(`${THREADS}/refresh_access_token?` + form({ grant_type: "th_refresh_token", access_token: a.access_token }), {}, "Threads sign-in refresh");
  const next = { ...a, access_token: j.access_token, expires_at: inSeconds(j.expires_in || 60 * 86400) };
  await db.from("social_accounts").update({ access_token: next.access_token, expires_at: next.expires_at }).eq("platform", "threads");
  return next;
}

// ---------- "Connect" buttons (OAuth) ----------
function dashboardUrl(back: unknown) {
  try {
    const u = new URL(String(back));
    if (u.protocol === "https:" && DASHBOARD_HOSTS.includes(u.hostname) && u.pathname.endsWith("/admin.html")) return u.origin + u.pathname;
  } catch { /* fall through */ }
  return DEFAULT_DASHBOARD;
}
async function connectUrl(provider: string, back: unknown, by: string) {
  const c = configured();
  const state = randomId();
  let url: string;
  if (provider === "meta") {
    if (!c.meta) throw new UserError("Add META_APP_ID and META_APP_SECRET in Supabase first (see the setup guide).");
    url = `https://www.facebook.com/${GRAPH.split("/").pop()}/dialog/oauth?` + form({
      client_id: env("META_APP_ID"), redirect_uri: CALLBACK, state, response_type: "code",
      scope: "pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish,business_management",
    });
  } else if (provider === "google") {
    if (!c.google) throw new UserError("Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Supabase first (see the setup guide).");
    url = "https://accounts.google.com/o/oauth2/v2/auth?" + form({
      client_id: env("GOOGLE_CLIENT_ID"), redirect_uri: CALLBACK, state, response_type: "code", access_type: "offline", prompt: "consent",
      include_granted_scopes: "true",
      scope: "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
    });
  } else if (provider === "tiktok") {
    if (!c.tiktok) throw new UserError("Add TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET in Supabase first (see the setup guide).");
    url = "https://www.tiktok.com/v2/auth/authorize/?" + form({
      client_key: env("TIKTOK_CLIENT_KEY"), redirect_uri: CALLBACK, state, response_type: "code",
      scope: env("TIKTOK_SCOPES") || "user.info.basic,video.upload,video.publish",
    });
  } else if (provider === "threads") {
    if (!c.threads) throw new UserError("Add THREADS_APP_ID and THREADS_APP_SECRET in Supabase first (see the setup guide).");
    url = "https://threads.com/oauth/authorize?" + form({
      client_id: env("THREADS_APP_ID"), redirect_uri: CALLBACK, state, response_type: "code", scope: "threads_basic,threads_content_publish",
    });
  } else throw new UserError("Unknown channel");
  await db.from("social_oauth").delete().lt("created_at", new Date(Date.now() - 3600_000).toISOString());
  const { error } = await db.from("social_oauth").insert({ state, provider, created_by: by, data: { back: dashboardUrl(back) } });
  if (error) throw new Error(error.message);
  return { url };
}

async function callback(req: Request): Promise<Response> {
  const q = new URL(req.url).searchParams;
  const state = q.get("state") ?? "";
  const { data: st } = state ? await db.from("social_oauth").select("*").eq("state", state).maybeSingle() : { data: null };
  const back = st?.data?.back ?? DEFAULT_DASHBOARD;
  const done = (params: Record<string, string>) => new Response(null, { status: 302, headers: { Location: `${back}?${form({ social: "1", ...params })}` } });
  if (!st || Date.now() - new Date(st.created_at).getTime() > 3600_000) return done({ err: "That sign-in link expired. Please press Connect again." });
  const code = q.get("code");
  if (!code) {
    await db.from("social_oauth").delete().eq("state", state);
    return done({ err: q.get("error_description") || q.get("error_message") || q.get("error") || "Sign-in was cancelled." });
  }
  try {
    if (st.provider === "meta") {
      const short = await call(`${GRAPH}/oauth/access_token?` + form({ client_id: env("META_APP_ID"), client_secret: env("META_APP_SECRET"), redirect_uri: CALLBACK, code }), {}, "Facebook sign-in");
      const long = await call(`${GRAPH}/oauth/access_token?` + form({ grant_type: "fb_exchange_token", client_id: env("META_APP_ID"), client_secret: env("META_APP_SECRET"), fb_exchange_token: short.access_token }), {}, "Facebook sign-in");
      const pages = await graphGet("me/accounts", { access_token: long.access_token, fields: "id,name,access_token,instagram_business_account{id,username}", limit: "100" }, "Reading your Facebook Pages");
      const list = (pages?.data ?? []).filter((p: any) => p.access_token);
      if (!list.length) throw new Error("No Facebook Page was shared. Press Connect again and tick your bureau's Page (and its Instagram account).");
      if (list.length === 1) {
        await saveMetaPage(list[0], st.created_by);
        await db.from("social_oauth").delete().eq("state", state);
        return done({ ok: list[0].instagram_business_account ? "meta" : "meta-noig" });
      }
      // Several Pages: keep the list (server-side only) and let staff pick one in the dashboard
      await db.from("social_oauth").update({ data: { ...st.data, pages: list } }).eq("state", state);
      return done({ pick: state });
    }
    if (st.provider === "google") {
      const t = await call("https://oauth2.googleapis.com/token", {
        method: "POST", body: form({ client_id: env("GOOGLE_CLIENT_ID"), client_secret: env("GOOGLE_CLIENT_SECRET"), redirect_uri: CALLBACK, grant_type: "authorization_code", code }),
      }, "YouTube sign-in");
      const ch = await call("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: { Authorization: "Bearer " + t.access_token } }, "Reading your YouTube channel");
      const c = ch?.items?.[0];
      if (!c) throw new Error("This Google account has no YouTube channel. Sign in with the account that owns your channel.");
      await saveAccount({ platform: "youtube", account_id: c.id, account_name: c.snippet?.title ?? "YouTube channel", access_token: t.access_token, refresh_token: t.refresh_token ?? null, expires_at: inSeconds(t.expires_in) }, st.created_by);
    }
    if (st.provider === "tiktok") {
      const t = await call("https://open.tiktokapis.com/v2/oauth/token/", {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form({ client_key: env("TIKTOK_CLIENT_KEY"), client_secret: env("TIKTOK_CLIENT_SECRET"), redirect_uri: CALLBACK, grant_type: "authorization_code", code }),
      }, "TikTok sign-in");
      if (!t?.access_token) throw new Error(t?.error_description || "TikTok did not return a sign-in");
      let name = "TikTok account";
      try {
        const ci = await creatorInfo(t.access_token);
        name = ci.creator_username ? "@" + ci.creator_username : ci.creator_nickname || name;
      } catch { /* name is optional */ }
      await saveAccount({ platform: "tiktok", account_id: t.open_id, account_name: name, access_token: t.access_token, refresh_token: t.refresh_token ?? null, expires_at: inSeconds(t.expires_in) }, st.created_by);
    }
    if (st.provider === "threads") {
      const short = await call(`${THREADS}/oauth/access_token`, {
        method: "POST", body: form({ client_id: env("THREADS_APP_ID"), client_secret: env("THREADS_APP_SECRET"), redirect_uri: CALLBACK, grant_type: "authorization_code", code }),
      }, "Threads sign-in");
      const long = await call(`${THREADS}/access_token?` + form({ grant_type: "th_exchange_token", client_secret: env("THREADS_APP_SECRET"), access_token: short.access_token }), {}, "Threads sign-in");
      const me = await call(`${THREADS}/v1.0/me?` + form({ fields: "id,username", access_token: long.access_token }), {}, "Reading your Threads profile");
      await saveAccount({ platform: "threads", account_id: String(me.id ?? short.user_id), account_name: me.username ? "@" + me.username : "Threads account", access_token: long.access_token, refresh_token: null, expires_at: inSeconds(long.expires_in || 60 * 86400) }, st.created_by);
    }
    await db.from("social_oauth").delete().eq("state", state);
    return done({ ok: st.provider });
  } catch (e) {
    console.error("callback", e);
    await db.from("social_oauth").delete().eq("state", state);
    return done({ err: (e as Error).message.slice(0, 300) });
  }
}
async function saveMetaPage(p: any, by: string) {
  await saveAccount({ platform: "facebook", account_id: p.id, account_name: p.name, access_token: p.access_token, refresh_token: null, expires_at: null }, by);
  const ig = p.instagram_business_account;
  if (ig?.id) await saveAccount({ platform: "instagram", account_id: ig.id, account_name: ig.username ? "@" + ig.username : p.name, access_token: p.access_token, refresh_token: null, expires_at: null }, by);
}
async function metaPending(k: string) {
  const { data: st } = await db.from("social_oauth").select("*").eq("state", k).eq("provider", "meta").maybeSingle();
  if (!st?.data?.pages) throw new UserError("That sign-in expired. Please press Connect again.");
  return st;
}

// ---------- TikTok creator info (who you're posting as, allowed privacy choices) ----------
async function creatorInfo(token: string) {
  const j = await call("https://open.tiktokapis.com/v2/post/publish/creator_info/query/", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json; charset=UTF-8" }, body: "{}",
  }, "TikTok account check");
  if (j?.error?.code && j.error.code !== "ok") throw new Error("TikTok: " + (j.error.message || j.error.code));
  return j.data ?? {};
}

// ---------- posting ----------
type Target = { id: string; post_id: string; platform: Platform; status: string; step: string | null; state: Record<string, any>; next_at: string };
type Post = { id: string; title: string | null; caption: string; video_path: string | null; video_size: number; options: Record<string, any>; run_at: string };
type StepResult = { state?: Record<string, any>; step?: string | null; wait?: number; done?: { url?: string | null; note?: string } };

async function videoUrl(post: Post, hours = 6) {
  if (!post.video_path) throw new UserError("The video file is no longer stored. Upload it again as a new post.");
  const { data, error } = await db.storage.from(BUCKET).createSignedUrl(post.video_path, hours * 3600);
  if (error || !data?.signedUrl) throw new Error("Could not read the video file: " + (error?.message ?? "unknown"));
  return data.signedUrl;
}
async function videoBytes(url: string, start: number, end: number) {
  const r = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
  if (!r.ok) throw new Error("Could not read the video file (" + r.status + ")");
  const b = new Uint8Array(await r.arrayBuffer());
  if (b.length !== end - start + 1) throw new Error("The video file could not be read in full. Please try again.");
  return b;
}
const contentType = (path: string | null) => (path ?? "").toLowerCase().endsWith(".mov") ? "video/quicktime" : "video/mp4";
const plain = (s: string) => s.replace(/[<>]/g, "");
const ytTitle = (p: Post) => plain(str(p.title, 400) || p.caption.split("\n")[0] || "Best Marriage Bureau").slice(0, 100);
const tooLong = (startedAt: string | undefined, mins: number) => !!startedAt && Date.now() - new Date(startedAt).getTime() > mins * 60_000;

// Facebook Page: published as a Reel; if Facebook refuses it as a Reel (for example longer than 90 seconds) it is posted as a regular Page video.
async function stepFacebook(t: Target, post: Post, a: Account): Promise<StepResult> {
  const s = t.state;
  if (!t.step) {
    const start = await graphPost(`${a.account_id}/video_reels`, { upload_phase: "start", access_token: a.access_token }, "Facebook Reel start");
    const vid = start.video_id;
    await call(`https://rupload.facebook.com/video-upload/${GRAPH.split("/").pop()}/${vid}`, {
      method: "POST", headers: { Authorization: "OAuth " + a.access_token, file_url: await videoUrl(post) },
    }, "Facebook Reel upload");
    await graphPost(`${a.account_id}/video_reels`, { upload_phase: "finish", video_state: "PUBLISHED", video_id: vid, description: post.caption, access_token: a.access_token }, "Facebook Reel publish");
    return { step: "fb_reel_wait", state: { ...s, video_id: vid, since: new Date().toISOString() }, wait: 30 };
  }
  if (t.step === "fb_reel_wait") {
    const v = await graphGet(String(s.video_id), { fields: "status,permalink_url", access_token: a.access_token }, "Facebook Reel status");
    const st = v.status ?? {};
    const err = [st.uploading_phase, st.processing_phase, st.publishing_phase].find((x: any) => x?.status === "error") || (st.video_status === "error" ? st : null);
    if (err) return { step: "fb_video", state: { ...s, reel_error: err?.errors?.[0]?.message ?? "not accepted as a Reel" }, wait: 0 };
    if (st.publishing_phase?.status === "complete" || st.video_status === "published") {
      return { done: { url: v.permalink_url ? (String(v.permalink_url).startsWith("http") ? v.permalink_url : "https://www.facebook.com" + v.permalink_url) : `https://www.facebook.com/reel/${s.video_id}` } };
    }
    if (tooLong(s.since, 90)) return { done: { url: `https://www.facebook.com/reel/${s.video_id}`, note: "Facebook is still processing it. Check your Page." } };
    return { wait: 30 };
  }
  if (t.step === "fb_video") {
    const r = await graphPost(`${a.account_id}/videos`, { file_url: await videoUrl(post), description: post.caption, access_token: a.access_token }, "Facebook video post");
    return { done: { url: `https://www.facebook.com/${a.account_id}/videos/${r.id}`, note: "Posted as a Page video (Facebook would not take it as a Reel: " + str(s.reel_error, 150) + ")" } };
  }
  throw new Error("Unknown step " + t.step);
}

// Instagram: always a Reel (Instagram only accepts videos as Reels), also shown on the profile grid.
async function stepInstagram(t: Target, post: Post, a: Account): Promise<StepResult> {
  const s = t.state;
  if (!t.step) {
    const c = await graphPost(`${a.account_id}/media`, { media_type: "REELS", video_url: await videoUrl(post), caption: post.caption.slice(0, 2200), share_to_feed: true, access_token: a.access_token }, "Instagram upload");
    return { step: "ig_wait", state: { ...s, container: c.id, since: new Date().toISOString() }, wait: 30 };
  }
  if (t.step === "ig_wait") {
    const c = await graphGet(String(s.container), { fields: "status_code,status", access_token: a.access_token }, "Instagram processing");
    if (c.status_code === "ERROR" || c.status_code === "EXPIRED") throw new Error("Instagram could not process the video: " + (c.status || c.status_code));
    if (c.status_code !== "FINISHED" && c.status_code !== "PUBLISHED") {
      if (tooLong(s.since, 60)) throw new Error("Instagram took more than an hour to process the video");
      return { wait: 30 };
    }
    const m = await graphPost(`${a.account_id}/media_publish`, { creation_id: s.container, access_token: a.access_token }, "Instagram publish");
    let url: string | null = null;
    try { url = (await graphGet(String(m.id), { fields: "permalink", access_token: a.access_token }, "Instagram link")).permalink ?? null; } catch { /* link is optional */ }
    return { done: { url } };
  }
  throw new Error("Unknown step " + t.step);
}

// YouTube: resumable upload in 32 MB pieces, so large files continue across runs. Vertical videos up to 3 minutes show as Shorts.
async function stepYouTube(t: Target, post: Post, a: Account, deadline: number): Promise<StepResult> {
  const s = t.state;
  const size = Number(post.video_size);
  if (!t.step) {
    const privacy = ["public", "unlisted", "private"].includes(post.options?.youtube_privacy) ? post.options.youtube_privacy : "public";
    const r = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
      method: "POST",
      headers: { Authorization: "Bearer " + a.access_token, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Length": String(size), "X-Upload-Content-Type": contentType(post.video_path) },
      body: JSON.stringify({
        snippet: { title: ytTitle(post), description: plain(post.caption).slice(0, 4900), categoryId: "22" },
        status: { privacyStatus: privacy, selfDeclaredMadeForKids: false },
      }),
    });
    if (!r.ok) throw new Error(`YouTube upload start failed (${r.status}): ${(await r.text()).slice(0, 300)}`);
    const uri = r.headers.get("Location");
    if (!uri) throw new Error("YouTube did not start the upload");
    return { step: "yt_upload", state: { ...s, uri, offset: 0 }, wait: 0 };
  }
  if (t.step === "yt_upload") {
    const src = await videoUrl(post);
    let offset = Number(s.offset || 0);
    const CHUNK = 32 * MB; // multiple of 256 KB, as YouTube requires
    while (offset < size) {
      if (Date.now() > deadline) return { state: { ...s, offset }, wait: 0 };
      const end = Math.min(offset + CHUNK, size) - 1;
      const bytes = await videoBytes(src, offset, end);
      const r = await fetch(s.uri, { method: "PUT", headers: { Authorization: "Bearer " + a.access_token, "Content-Range": `bytes ${offset}-${end}/${size}`, "Content-Type": contentType(post.video_path) }, body: bytes });
      if (r.status === 308) {
        const range = r.headers.get("Range"); // bytes=0-N
        offset = range ? Number(range.split("-")[1]) + 1 : end + 1;
        await r.body?.cancel();
        await db.from("social_targets").update({ state: { ...s, offset } }).eq("id", t.id);
        continue;
      }
      const txt = await r.text();
      if (r.ok) {
        const v = JSON.parse(txt);
        const note = v.status?.privacyStatus === "private" && post.options?.youtube_privacy !== "private"
          ? "YouTube made it Private. This happens until Google approves your app (see the setup guide). You can switch it to Public in YouTube Studio."
          : undefined;
        return { done: { url: `https://www.youtube.com/watch?v=${v.id}`, note } };
      }
      throw new Error(`YouTube upload failed (${r.status}): ${txt.slice(0, 300)}`);
    }
    throw new Error("YouTube upload did not finish");
  }
  throw new Error("Unknown step " + t.step);
}

// TikTok: "direct" posts to the profile; "draft" sends it to the TikTok app inbox to finish with one tap (works before TikTok's audit).
async function stepTikTok(t: Target, post: Post, a: Account, deadline: number): Promise<StepResult> {
  const s = t.state;
  const size = Number(post.video_size);
  const o = post.options?.tiktok ?? {};
  const headers = { Authorization: "Bearer " + a.access_token, "Content-Type": "application/json; charset=UTF-8" };
  if (!t.step) {
    // One piece up to 64 MB; bigger files go in 32 MB pieces, with the remainder added to the last piece (TikTok's rule).
    const chunk = size <= 64 * MB ? size : 32 * MB;
    const count = size <= 64 * MB ? 1 : Math.floor(size / chunk);
    const source_info = { source: "FILE_UPLOAD", video_size: size, chunk_size: chunk, total_chunk_count: count };
    let body: Record<string, unknown>, endpoint: string;
    if (o.mode === "draft") {
      endpoint = "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/";
      body = { source_info };
    } else {
      const info = await creatorInfo(a.access_token);
      const options: string[] = info.privacy_level_options ?? [];
      if (!o.privacy || !options.includes(o.privacy)) {
        throw new UserError(`TikTok does not allow "${o.privacy || "no choice"}" for this account right now. Allowed: ${options.join(", ") || "none"}. Until TikTok approves your app, choose "Send to TikTok app" instead.`);
      }
      endpoint = "https://open.tiktokapis.com/v2/post/publish/video/init/";
      body = {
        post_info: {
          title: post.caption.slice(0, 2200), privacy_level: o.privacy,
          disable_comment: !o.comment || !!info.comment_disabled, disable_duet: !o.duet || !!info.duet_disabled, disable_stitch: !o.stitch || !!info.stitch_disabled,
          brand_content_toggle: !!o.branded, brand_organic_toggle: !!o.yourBrand,
        },
        source_info,
      };
    }
    const j = await call(endpoint, { method: "POST", headers, body: JSON.stringify(body) }, "TikTok upload start");
    if (j?.error?.code && j.error.code !== "ok") throw new Error("TikTok: " + (j.error.message || j.error.code));
    return { step: "tt_upload", state: { ...s, publish_id: j.data.publish_id, upload_url: j.data.upload_url, chunk, count, i: 0, mode: o.mode === "draft" ? "draft" : "direct" }, wait: 0 };
  }
  if (t.step === "tt_upload") {
    const src = await videoUrl(post);
    let i = Number(s.i || 0);
    while (i < s.count) {
      if (Date.now() > deadline) return { state: { ...s, i }, wait: 0 };
      const start = i * s.chunk;
      const end = i === s.count - 1 ? size - 1 : start + s.chunk - 1;
      const bytes = await videoBytes(src, start, end);
      const r = await fetch(s.upload_url, { method: "PUT", headers: { "Content-Type": contentType(post.video_path), "Content-Range": `bytes ${start}-${end}/${size}` }, body: bytes });
      const txt = await r.text();
      if (r.status !== 206 && r.status !== 201 && !r.ok) throw new Error(`TikTok upload failed (${r.status}): ${txt.slice(0, 300)}`);
      i++;
      await db.from("social_targets").update({ state: { ...s, i } }).eq("id", t.id);
    }
    return { step: "tt_status", state: { ...s, i, since: new Date().toISOString() }, wait: 15 };
  }
  if (t.step === "tt_status") {
    const j = await call("https://open.tiktokapis.com/v2/post/publish/status/fetch/", { method: "POST", headers, body: JSON.stringify({ publish_id: s.publish_id }) }, "TikTok status");
    const d = j?.data ?? {};
    if (d.status === "FAILED") throw new Error("TikTok could not post it: " + (d.fail_reason || "unknown reason"));
    if (d.status === "SEND_TO_USER_INBOX" || (s.mode === "draft" && d.status === "PUBLISH_COMPLETE")) {
      return { done: { note: "Sent to your TikTok app. Open TikTok, tap the notification (or Inbox), and press Post." } };
    }
    if (d.status === "PUBLISH_COMPLETE") {
      const id = d.publicaly_available_post_id?.[0];
      const user = String(a.account_name ?? "").startsWith("@") ? a.account_name : "";
      return { done: { url: id && user ? `https://www.tiktok.com/${user}/video/${id}` : null, note: id ? undefined : "Posted. TikTok keeps posts private until it approves your app (see the setup guide)." } };
    }
    if (tooLong(s.since, 60)) throw new Error("TikTok took more than an hour to process the video");
    return { wait: 20 };
  }
  throw new Error("Unknown step " + t.step);
}

// Threads: a video post (up to 5 minutes). Threads allows 500 characters of text, so longer captions are shortened.
const threadsText = (s: string) => {
  const enc = new TextEncoder();
  if (enc.encode(s).length <= 500) return s;
  let out = "";
  for (const ch of s) { if (enc.encode(out + ch + "…").length > 500) break; out += ch; }
  return out.trimEnd() + "…";
};
async function stepThreads(t: Target, post: Post, a: Account): Promise<StepResult> {
  const s = t.state;
  const api = (path: string, params: Record<string, string>, what: string, method = "GET") =>
    method === "POST" ? call(`${THREADS}/v1.0/${path}`, { method, body: form({ ...params, access_token: a.access_token }) }, what)
      : call(`${THREADS}/v1.0/${path}?` + form({ ...params, access_token: a.access_token }), {}, what);
  if (!t.step) {
    const c = await api(`${a.account_id}/threads`, { media_type: "VIDEO", video_url: await videoUrl(post), text: threadsText(post.caption) }, "Threads upload", "POST");
    return { step: "th_wait", state: { ...s, container: c.id, since: new Date().toISOString() }, wait: 30 };
  }
  if (t.step === "th_wait") {
    const c = await api(String(s.container), { fields: "status,error_message" }, "Threads processing");
    if (c.status === "ERROR" || c.status === "EXPIRED") throw new Error("Threads could not process the video: " + (c.error_message || c.status));
    if (c.status !== "FINISHED" && c.status !== "PUBLISHED") {
      if (tooLong(s.since, 60)) throw new Error("Threads took more than an hour to process the video");
      return { wait: 30 };
    }
    const m = await api(`${a.account_id}/threads_publish`, { creation_id: String(s.container) }, "Threads publish", "POST");
    let url: string | null = null;
    try { url = (await api(String(m.id), { fields: "permalink" }, "Threads link")).permalink ?? null; } catch { /* link is optional */ }
    return { done: { url } };
  }
  throw new Error("Unknown step " + t.step);
}

async function runTarget(t: Target, deadline: number) {
  const { data: post } = await db.from("social_posts").select("*").eq("id", t.post_id).maybeSingle();
  if (!post) return;
  try {
    let cur = t;
    for (let guard = 0; guard < 6; guard++) {
      const a = await account(t.platform);
      const r = t.platform === "facebook" ? await stepFacebook(cur, post, a)
        : t.platform === "instagram" ? await stepInstagram(cur, post, a)
        : t.platform === "youtube" ? await stepYouTube(cur, post, a, deadline)
        : t.platform === "threads" ? await stepThreads(cur, post, a)
        : await stepTikTok(cur, post, a, deadline);
      if (r.done) {
        await db.from("social_targets").update({
          status: "Posted", step: "done", result_url: r.done.url ?? null, error: null, locked_until: null, updated_at: new Date().toISOString(),
          state: { ...(r.state ?? cur.state), note: r.done.note ?? null, posted_at: new Date().toISOString() },
        }).eq("id", t.id);
        return;
      }
      cur = { ...cur, step: r.step === undefined ? cur.step : r.step, state: r.state ?? cur.state };
      const wait = r.wait ?? 30;
      if (wait > 0 || Date.now() > deadline) {
        await db.from("social_targets").update({
          step: cur.step, state: cur.state, locked_until: null, next_at: new Date(Date.now() + wait * 1000).toISOString(), updated_at: new Date().toISOString(),
        }).eq("id", t.id);
        return;
      }
      await db.from("social_targets").update({ step: cur.step, state: cur.state, updated_at: new Date().toISOString() }).eq("id", t.id);
    }
    await db.from("social_targets").update({ locked_until: null, next_at: new Date(Date.now() + 30_000).toISOString() }).eq("id", t.id);
  } catch (e) {
    console.error("post", t.platform, e);
    await db.from("social_targets").update({
      status: "Failed", error: (e as Error).message.slice(0, 600), locked_until: null, updated_at: new Date().toISOString(),
    }).eq("id", t.id);
  }
}

async function tick() {
  const deadline = Date.now() + TIME_BUDGET_MS;
  while (Date.now() < deadline - 15_000) {
    const { data, error } = await db.rpc("claim_social_targets", { p_limit: 4 });
    if (error) throw new Error(error.message);
    if (!data?.length) break;
    await Promise.all((data as Target[]).map((t) => runTarget(t, deadline)));
  }
  await housekeeping().catch((e) => console.error("housekeeping", e));
}

// Delete stored videos 3 days after every channel has finished (keeps storage small), and keep TikTok signed in.
async function housekeeping() {
  const cutoff = new Date(Date.now() - 3 * 86400_000).toISOString();
  const { data: old } = await db.from("social_posts").select("id,video_path,social_targets(status,updated_at)").not("video_path", "is", null).lt("run_at", cutoff).limit(50);
  for (const p of old ?? []) {
    const ts = (p as any).social_targets ?? [];
    if (ts.some((x: any) => x.status === "Waiting" || x.status === "Posting" || x.updated_at > cutoff)) continue;
    await db.storage.from(BUCKET).remove([p.video_path]);
    await db.from("social_posts").update({ video_path: null }).eq("id", p.id);
  }
  const { data: tt } = await db.from("social_accounts").select("*").eq("platform", "tiktok").maybeSingle();
  if (tt && configured().tiktok && expiresSoon(tt, 6 * 60)) await refreshTikTok(tt).catch((e) => console.error("tiktok refresh", e));
  const { data: th } = await db.from("social_accounts").select("*").eq("platform", "threads").maybeSingle();
  if (th && configured().threads && expiresSoon(th, 7 * 24 * 60)) await refreshThreads(th).catch((e) => console.error("threads refresh", e));
}

// ---------- staff actions ----------
async function createPost(body: Record<string, any>, by: string) {
  const path = str(body.video_path, 300);
  if (!/^[0-9]{4}-[0-9]{2}\/[0-9a-f-]{36}\.(mp4|mov)$/.test(path)) throw new UserError("Upload the video first");
  const { data: info, error: ie } = await db.storage.from(BUCKET).list(path.split("/")[0], { search: path.split("/")[1] });
  const file = !ie && info?.find((f) => f.name === path.split("/")[1]);
  if (!file) throw new UserError("The video upload did not finish. Please upload it again.");
  const size = Number((file as any).metadata?.size ?? body.video_size);
  const platforms = [...new Set((Array.isArray(body.platforms) ? body.platforms : []).filter((p: string) => (PLATFORMS as readonly string[]).includes(p)))] as Platform[];
  if (!platforms.length) throw new UserError("Pick at least one channel");
  const { data: accts } = await db.from("social_accounts").select("platform");
  const missing = platforms.filter((p) => !(accts ?? []).some((a) => a.platform === p));
  if (missing.length) throw new UserError(`Not connected yet: ${missing.map(label).join(", ")}`);
  const caption = str(body.caption, 2200);
  const runAt = body.run_at ? new Date(String(body.run_at)) : new Date();
  if (isNaN(runAt.getTime())) throw new UserError("Pick a valid date and time");
  if (runAt.getTime() > Date.now() + 60 * 86400_000) throw new UserError("Schedule within the next 60 days");
  const tk = body.options?.tiktok ?? {};
  const options = {
    youtube_privacy: ["public", "unlisted", "private"].includes(body.options?.youtube_privacy) ? body.options.youtube_privacy : "public",
    tiktok: { mode: tk.mode === "draft" ? "draft" : "direct", privacy: str(tk.privacy, 40), comment: !!tk.comment, duet: !!tk.duet, stitch: !!tk.stitch, yourBrand: !!tk.yourBrand, branded: !!tk.branded },
  };
  if (platforms.includes("tiktok") && options.tiktok.mode === "direct" && !options.tiktok.privacy) throw new UserError("Choose who can see the TikTok video");
  if (options.tiktok.branded && options.tiktok.privacy === "SELF_ONLY") throw new UserError("TikTok branded content can't be private (Only me)");
  const { data: post, error } = await db.from("social_posts").insert({
    title: str(body.title, 100) || null, caption, video_path: path, video_name: str(body.video_name, 200), video_size: size,
    run_at: runAt.toISOString(), options, created_by: by,
  }).select().single();
  if (error) throw new Error(error.message);
  const { error: te } = await db.from("social_targets").insert(platforms.map((p) => ({ post_id: post.id, platform: p, next_at: runAt.toISOString() })));
  if (te) { await db.from("social_posts").delete().eq("id", post.id); throw new Error(te.message); }
  if (runAt.getTime() <= Date.now() + 30_000) {
    // @ts-ignore EdgeRuntime is provided by Supabase
    EdgeRuntime.waitUntil(tick().catch((e) => console.error("tick", e)));
  }
  return { id: post.id };
}

async function accounts() {
  const { data } = await db.from("social_accounts").select("platform,account_name,connected_at,connected_by,expires_at,refresh_token");
  return {
    configured: configured(), callback: CALLBACK,
    accounts: (data ?? []).map((a) => ({ platform: a.platform, name: a.account_name, connected_at: a.connected_at, connected_by: a.connected_by })),
  };
}

// ---------- router ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method === "GET" && new URL(req.url).pathname.endsWith("/callback")) return await callback(req);
  if (req.method !== "POST") return json({ error: "Not found" }, 404);
  try {
    const body = await req.json();
    if (body.action === "tick") {
      if (!(await isCron(req))) await staffEmail(req);
      // @ts-ignore EdgeRuntime is provided by Supabase
      EdgeRuntime.waitUntil(tick().catch((e) => console.error("tick", e)));
      return json({ started: true });
    }
    const by = await staffEmail(req);
    switch (body.action) {
      case "accounts": return json(await accounts());
      case "connect": return json(await connectUrl(str(body.provider, 20), body.back, by));
      case "disconnect": {
        const p = str(body.platform, 20);
        const both = p === "facebook" || p === "instagram" ? ["facebook", "instagram"] : [p];
        await db.from("social_accounts").delete().in("platform", both);
        return json({ ok: true });
      }
      case "meta_pages": {
        const st = await metaPending(str(body.k, 64));
        return json({ pages: st.data.pages.map((p: any) => ({ id: p.id, name: p.name, instagram: p.instagram_business_account?.username ?? null })) });
      }
      case "meta_pick": {
        const st = await metaPending(str(body.k, 64));
        const p = st.data.pages.find((x: any) => x.id === str(body.page_id, 40));
        if (!p) throw new UserError("Pick one of the listed Pages");
        await saveMetaPage(p, by);
        await db.from("social_oauth").delete().eq("state", st.state);
        return json({ ok: true, instagram: !!p.instagram_business_account });
      }
      case "tiktok_creator": {
        const a = await account("tiktok");
        const i = await creatorInfo(a.access_token);
        return json({
          nickname: i.creator_nickname ?? "", username: i.creator_username ?? "", privacy: i.privacy_level_options ?? [],
          comment_disabled: !!i.comment_disabled, duet_disabled: !!i.duet_disabled, stitch_disabled: !!i.stitch_disabled,
          max_seconds: i.max_video_post_duration_sec ?? null,
        });
      }
      case "create": return json(await createPost(body, by), 201);
      case "cancel": {
        const { data } = await db.from("social_targets").update({ status: "Cancelled", updated_at: new Date().toISOString() })
          .eq("post_id", str(body.post_id, 40)).eq("status", "Waiting").is("step", null).select("id");
        return json({ cancelled: data?.length ?? 0 });
      }
      case "retry": {
        const { data } = await db.from("social_targets").update({ status: "Waiting", step: null, state: {}, error: null, next_at: new Date().toISOString(), locked_until: null, updated_at: new Date().toISOString() })
          .eq("id", str(body.target_id, 40)).in("status", ["Failed", "Cancelled"]).select("id");
        if (!data?.length) throw new UserError("Only failed or cancelled channels can be retried");
        // @ts-ignore EdgeRuntime is provided by Supabase
        EdgeRuntime.waitUntil(tick().catch((e) => console.error("tick", e)));
        return json({ ok: true });
      }
      case "delete": {
        const id = str(body.post_id, 40);
        const { data: busy } = await db.from("social_targets").select("id").eq("post_id", id).eq("status", "Posting");
        if (busy?.length) throw new UserError("This video is being posted right now. Try again in a few minutes.");
        const { data: p } = await db.from("social_posts").select("video_path").eq("id", id).maybeSingle();
        if (p?.video_path) await db.storage.from(BUCKET).remove([p.video_path]);
        await db.from("social_posts").delete().eq("id", id);
        return json({ ok: true });
      }
      default: return json({ error: "Unknown action" }, 400);
    }
  } catch (e) {
    if (e instanceof UserError) return json({ error: e.message }, 400);
    console.error(e);
    return json({ error: (e as Error).message?.slice(0, 300) || "Something went wrong. Please try again." }, 500);
  }
});
