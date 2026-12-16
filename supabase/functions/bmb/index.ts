// Best Marriage Bureau — server function (registration, website sign-up, AI assistance, reminders, website chat)
// Deploy as an Edge Function named "bmb" with "Verify JWT" turned OFF (it does its own sign-in checks).
// Secrets it reads: ANTHROPIC_API_KEY (AI), RESEND_API_KEY (email alerts),
// optional RESEND_FROM (sender on a verified domain, needed for emailing clients), NOTIFY_EMAIL, AI_MODEL,
// STRIPE_SECRET_KEY (card payments; see "card payments" below).
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { decodeBase64, encodeBase64 } from "jsr:@std/encoding@1/base64";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
  JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
const db = createClient(SB_URL, SERVICE_KEY, { auth: { persistSession: false } });
const BUCKET = "client-files";
const PHOTOS_REQUIRED = 5;
const ID_TYPES = ["Driver’s licence", "Passport", "Other government photo ID"];
const PREFS = ["pAgeMin", "pAgeMax", "pMarital", "pImm", "pEdu", "pIncome", "pReligion", "pCommunity", "pLocation", "pOther"];
const PROFILE = ["height", "marital", "children", "city", "address", "imm", "arrived", "origin", "hometown", "edu", "field", "school",
  "studying", "job", "employer", "jobtype", "income", "home", "vehicle", "propCa", "propAbroad", "father", "mother", "siblings",
  "familyIn", "familyType", "religion", "community", "language", "diet", "drink", "smoke"];
const DASHBOARD_URL = "https://bestmb13-coder.github.io/BMB/admin.html";

// Exact wording the client agrees to on register.html. Update together with the form.
const POLICY_VERSION = "BMB-privacy-2026-12-14";
const POLICY_URL = "https://bestmb13-coder.github.io/BMB/privacy.html";
const CONSENT_TEXT = {
  id_consent: "I consent to Best Marriage Bureau storing this ID image privately to verify my identity. I understand an automated AI service screens my photos and ID image for quality, and helps staff suggest matches by comparing my profile and requirements with other clients’ (without my name, contact details or ID). Bureau staff make all decisions.",
  data_consent: "I am 18 or older. I consent to Best Marriage Bureau collecting and storing the information and photos I provide, for matchmaking and to contact me about my membership, as described in the Privacy Policy, which I have read.",
  share_consent: "I authorize Best Marriage Bureau to share my profile photos and biodata (first name, age and the details above, but never my ID, address or contact details) with selected prospective matches and their families, for matchmaking only. I may withdraw this permission for future sharing at any time by contacting the bureau; copies already shared may not be recoverable.",
  service_notice: "Best Marriage Bureau provides matchmaking and introduction services during the agreed membership period. Fees are for these services, not for a guaranteed match, engagement or marriage. We work hard for every client but cannot guarantee compatibility or a particular outcome. Please give accurate information and independently get to know any prospective partner before making decisions. Fees, payment, cancellation and refund terms are set out in the written service agreement you will receive, and nothing limits your rights under Ontario law.",
  service_notice_ack: "I have read this notice. I understand this registration is not a payment or a service contract.",
  fee_nonrefundable: "I understand that the registration fee is non-refundable once paid, including if I withdraw my consent, ask for my information to be deleted, or end my membership early.",
};

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
class UserError extends Error {}
class AiOff extends Error {}

// ---------- helpers ----------
const str = (v: unknown, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");
function jpeg(dataUrl: unknown, maxBytes: number): Uint8Array {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/jpeg;base64,")) throw new UserError("Photos must be JPEG images");
  const bytes = decodeBase64(dataUrl.slice(23));
  if (bytes.length > maxBytes) throw new UserError("An image is too large");
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new UserError("An image could not be read");
  return bytes;
}
function ageOn(dob: string) {
  const d = new Date(dob + "T00:00:00Z"), n = new Date();
  let a = n.getUTCFullYear() - d.getUTCFullYear();
  if (n.getUTCMonth() < d.getUTCMonth() || (n.getUTCMonth() === d.getUTCMonth() && n.getUTCDate() < d.getUTCDate())) a--;
  return a;
}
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
async function staffOrCron(req: Request) {
  const { data: secret } = await db.rpc("bmb_cron_secret");
  const given = req.headers.get("x-bmb-cron") ?? "";
  if (!secret || given !== secret) await staffEmail(req);
}

// ---------- AI (Anthropic Claude) ----------
const aiEnabled = () => !!Deno.env.get("ANTHROPIC_API_KEY");
async function claude(content: unknown[], maxTokens = 900): Promise<string> {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) throw new AiOff();
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: Deno.env.get("AI_MODEL") || "claude-haiku-5-5", max_tokens: maxTokens, messages: [{ role: "user", content }] }),
  });
  if (!r.ok) throw new Error("AI service error " + r.status + ": " + (await r.text()).slice(0, 300));
  const j = await r.json();
  return (j.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("").trim();
}
function parseJson(t: string) {
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("AI returned no result");
  return JSON.parse(m[0]);
}

async function aiCheck(memberId: string) {
  const { data: m } = await db.from("members").select("first_name,last_name,id_type").eq("id", memberId).single();
  const { data: files } = await db.from("member_files").select("kind,position,path").eq("member_id", memberId).order("kind").order("position");
  if (!m || !files?.length) throw new UserError("No files to check");
  const content: unknown[] = [{
    type: "text",
    text: `You help staff at a matchmaking bureau check the QUALITY of uploaded images before a human reviews them.
Registered name: "${m.first_name} ${m.last_name ?? ""}". Stated ID type: "${m.id_type ?? "unknown"}".
Rules: Do NOT identify who the person is, do NOT compare faces between images, do NOT estimate age, ethnicity, religion, health or attractiveness, and do NOT judge suitability for marriage. Only check image quality and document readability. A human makes every decision.
For each PROFILE PHOTO report: clear (in focus, adequately lit), one_person_face_visible, appropriate (decent attire, no explicit/offensive content), issue (short text or "").
For the ID IMAGE report: looks_like_government_photo_id, matches_stated_type, readable, name_on_id (as printed, or "" if unreadable), name_matches_registration ("yes","no","unclear"), photo_on_id_visible, possible_problems (e.g. screenshot, cropped, glare, expired date visible, signs of editing — or "").
Reply with JSON only: {"photos":[{"n":1,"clear":true,"one_person_face_visible":true,"appropriate":true,"issue":""}],"id":{...},"summary":"one or two sentences for staff","needs_attention":true|false}`,
  }];
  let n = 0;
  for (const f of files) {
    const { data: blob, error } = await db.storage.from(BUCKET).download(f.path);
    if (error || !blob) continue;
    content.push({ type: "text", text: f.kind === "id" ? "ID IMAGE:" : `PROFILE PHOTO ${++n}:` });
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: encodeBase64(new Uint8Array(await blob.arrayBuffer())) } });
  }
  const result = parseJson(await claude(content, 1200));
  await db.from("members").update({ ai_check: result, ai_check_at: new Date().toISOString() }).eq("id", memberId);
  return result;
}

async function aiBiodata(memberId: string) {
  const { data: m } = await db.from("members").select("first_name,gender,dob,profile,prefs").eq("id", memberId).single();
  if (!m) throw new UserError("Client not found");
  const p = { ...(m.profile ?? {}) } as Record<string, unknown>;
  delete p.address; // never shared in biodata
  const facts = { first_name: m.first_name, gender: m.gender, age: m.dob ? ageOn(m.dob) : null, ...p, partner_preferences: m.prefs };
  const text = await claude([{
    type: "text",
    text: `Write a matrimonial biodata for Best Marriage Bureau using ONLY these facts (JSON): ${JSON.stringify(facts)}
Rules: warm, respectful, factual; 150–220 words; first name only; no phone, email, address or last name; do not invent hobbies, personality traits, appearance or values that are not in the facts; omit empty fields; use short headings (About, Education & career, Family, Lifestyle, Looking for); plain text, no markdown symbols. End with: "Contact Best Marriage Bureau: 705-805-8181 · bestmb13@gmail.com".`,
  }], 700);
  await db.from("members").update({ ai_biodata: text, ai_biodata_at: new Date().toISOString() }).eq("id", memberId);
  return text;
}

async function aiExplain(memberId: string, otherId: string) {
  const { data: s } = await db.from("match_suggestions").select("score,reasons").eq("member_id", memberId).eq("other_id", otherId).single();
  if (!s) throw new UserError("Run match suggestions first");
  return await claude([{
    type: "text",
    text: `Explain to matchmaking staff, in 3–4 plain sentences, this two-way preference check between client A and candidate B (no names are given). Score ${s.score}% of weighted preferences met. Checks of B against A's wishes and A against B's wishes: ${JSON.stringify(s.reasons)}.
Do not predict marriage success, personality or compatibility beyond these listed preferences. Point out unmet or missing items to discuss with the families, and recommend human judgement.`,
  }], 350);
}

// ---------- AI matching (reads each pair's full stated requirements) ----------
function matchCard(m: Record<string, unknown>) {
  const p = { ...((m.profile as Record<string, unknown>) ?? {}) };
  delete p.address; // never sent
  return { gender: m.gender, age: m.dob ? ageOn(m.dob as string) : null, ...p, requirements: m.prefs ?? {} };
}
function isEligible(m: Record<string, unknown>) {
  const t = new Date().toISOString().slice(0, 10);
  return m.status === "Active" && m.id_status === "Verified" && m.share_consent === true && !!m.gender &&
    !!m.plan_start && (m.plan_start as string) <= t && !!m.plan_expiry && (m.plan_expiry as string) >= t;
}
async function aiMatchMember(memberId: string, limit = 8): Promise<number> {
  const { data: me } = await db.from("members").select("id,status,id_status,share_consent,gender,dob,profile,prefs,plan_start,plan_expiry").eq("id", memberId).single();
  if (!me || !isEligible(me)) throw new UserError("This client is not in matching yet (needs Active status, verified ID, sharing consent and a current plan)");
  const { data: sugg } = await db.from("match_suggestions").select("other_id,score").eq("member_id", memberId).neq("status", "Dismissed").order("score", { ascending: false }).limit(limit);
  if (!sugg?.length) return 0;
  const { data: others } = await db.from("members").select("id,status,id_status,share_consent,gender,dob,profile,prefs,plan_start,plan_expiry").in("id", sugg.map((s) => s.other_id));
  const cands = (others ?? []).filter(isEligible);
  if (!cands.length) return 0;
  const labelled = cands.map((o, i) => ({ label: "C" + (i + 1), ...matchCard(o) }));
  const text = await claude([{
    type: "text",
    text: `You help staff at Best Marriage Bureau, a matrimonial agency, shortlist introductions. Profiles are anonymous; contact details are never included.
CLIENT: ${JSON.stringify(matchCard(me))}
CANDIDATES: ${JSON.stringify(labelled)}
For EACH candidate, rate from 0 to 100 how well the pair meets BOTH people's stated requirements: the client's requirements against the candidate's profile AND the candidate's requirements against the client's profile. Consider every stated requirement, including free-text ones (community, location, diet, lifestyle, "other expectations") and how strictly they are worded. Treat a requirement as unmet only when the profile clearly conflicts; when information is missing, say so in concerns and do not score it as met.
Rules: use only the information given; never invent traits; do not judge looks, personality or attractiveness; do not infer anything about caste, ethnicity or religion beyond what is written; do not predict marriage success. Staff make the decision.
Reply with JSON only: {"results":[{"label":"C1","fit":0,"summary":"one plain sentence on the strongest reasons","concerns":"unmet or missing requirements to discuss with the families, or empty"}]}`,
  }], 1500);
  const out = parseJson(text).results ?? [];
  const now = new Date().toISOString();
  let n = 0;
  for (const r of out) {
    const i = Number(String(r.label ?? "").replace(/\D/g, "")) - 1, o = cands[i];
    const fit = Math.round(Number(r.fit));
    if (!o || !(fit >= 0 && fit <= 100)) continue;
    const row = { ai_score: fit, ai_summary: str(r.summary, 400), ai_concerns: str(r.concerns, 600), ai_at: now };
    // the rating is mutual, so it is stored on both directions of the pair
    await db.from("match_suggestions").update(row).eq("member_id", memberId).eq("other_id", o.id);
    await db.from("match_suggestions").update(row).eq("member_id", o.id).eq("other_id", memberId);
    n++;
  }
  return n;
}
async function aiMatchAll() {
  const { data: ms } = await db.from("members").select("id,updated_at,status,id_status,share_consent,gender,plan_start,plan_expiry");
  const elig = (ms ?? []).filter(isEligible);
  const updated = new Map(elig.map((m) => [m.id, m.updated_at as string]));
  const { data: sugg } = await db.from("match_suggestions").select("member_id,other_id,ai_at").neq("status", "Dismissed");
  // a client needs AI review when any suggestion has no AI rating or either profile changed since
  const need = new Set<string>();
  for (const s of sugg ?? []) {
    if (!updated.has(s.member_id) || !updated.has(s.other_id)) continue;
    if (!s.ai_at || s.ai_at < updated.get(s.member_id)! || s.ai_at < updated.get(s.other_id)!) need.add(s.member_id);
  }
  let pairs = 0, clients = 0;
  for (const id of [...need].slice(0, 40)) {
    try { pairs += await aiMatchMember(id); clients++; } catch (e) { console.error("ai match", id, e); }
  }
  console.log(`AI matching: ${clients} clients, ${pairs} pairs rated`);
  return { clients, pairs };
}

// ---------- email via Resend ----------
// tolerate stray spaces, quotes or a "Bearer " prefix pasted with the key
const resendKey = () => (Deno.env.get("RESEND_API_KEY") ?? "").trim().replace(/^bearer\s+/i, "").replace(/^["'`]+|["'`]+$/g, "").trim();
async function sendReminders() {
  const key = resendKey(), from = Deno.env.get("RESEND_FROM");
  if (!key || !from) return { sent: 0, emailEnabled: false };
  const { data: rows } = await db.from("reminders").select("id,subject,message,members(email)").eq("status", "Queued").limit(50);
  let sent = 0;
  for (const r of rows ?? []) {
    // deno-lint-ignore no-explicit-any
    const to = (r as any).members?.email;
    if (!to) continue; // stays queued for staff to send by WhatsApp/phone
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject: r.subject, text: r.message }),
    });
    if (resp.ok) { sent++; await db.from("reminders").update({ status: "Sent", channel: "email", sent_at: new Date().toISOString() }).eq("id", r.id); }
    else await db.from("reminders").update({ status: "Failed", channel: "email", error: (await resp.text()).slice(0, 300) }).eq("id", r.id);
  }
  return { sent, emailEnabled: true };
}

// ---------- new-registration alert to the bureau ----------
const notifyEnabled = () => !!resendKey();
async function notifyNewRegistration(memberNo: string, first: string, last: string, phone: string, idType: string, signupFor = ""): Promise<{ ok: boolean; status?: number; error?: string }> {
  const key = resendKey();
  if (!key) return { ok: false, error: "RESEND_API_KEY not set" };
  const to = Deno.env.get("NOTIFY_EMAIL") || "bestmb13@gmail.com";
  // onboarding@resend.dev can send to the Resend account's own email without a verified domain
  const from = Deno.env.get("RESEND_FROM") || "Best Marriage Bureau <onboarding@resend.dev>";
  const when = new Date().toLocaleString("en-CA", { timeZone: "America/Toronto", dateStyle: "medium", timeStyle: "short" });
  const text = signupFor
    ? `New website sign-up\n\nClient number: ${memberNo}\nName: ${first} ${last}\nProfile created by: ${signupFor}\nPhone: ${phone}\nReceived: ${when}\n\nThey have an account but have not added photos or ID yet. A quick call or WhatsApp often helps them finish.\n${DASHBOARD_URL}`
    : `New client registration\n\nClient number: ${memberNo}\nName: ${first} ${last}\nPhone: ${phone}\nID type: ${idType} (pending verification)\nReceived: ${when}\nSigned consent and privacy policy: saved\n\nOpen the dashboard to review their profile, photos and ID:\n${DASHBOARD_URL}`;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [to], subject: `${signupFor ? "New website sign-up" : "New registration"}: ${memberNo} ${first} ${last}`, text }),
  });
  if (!r.ok) { const err = (await r.text()).slice(0, 300); console.error("notify email", r.status, err); return { ok: false, status: r.status, error: err }; }
  return { ok: true };
}

// ---------- registration ----------
async function validInvite(token: unknown) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{20,40}$/.test(token)) return null;
  const { data } = await db.from("invites").select("token,for_name,phone,email,used_at,expires_at,member_id").eq("token", token).maybeSingle();
  if (!data || data.used_at || new Date(data.expires_at) < new Date()) return null;
  return data;
}

async function register(body: Record<string, unknown>, req: Request) {
  const invite = await validInvite(body.token);
  if (!invite) throw new UserError("This registration link is invalid, expired or already used. Please contact the bureau for a new link.");
  const d = (body.data ?? {}) as Record<string, unknown>;
  for (const k of ["first", "last", "phone", "dob", "gender"]) if (!str(d[k])) throw new UserError("Please complete all required fields");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str(d.dob))) throw new UserError("Enter a valid date of birth");
  const age = ageOn(str(d.dob));
  if (age < 18 || age > 100) throw new UserError("Applicants must be adults with a valid date of birth");
  if (!["Male", "Female"].includes(str(d.gender))) throw new UserError("Choose gender");
  for (const k of ["termsAccepted", "consent", "idConsent", "shareConsent"]) if (body[k] !== true) throw new UserError("All consents are required");
  if (!ID_TYPES.includes(str(body.idType))) throw new UserError("Select the ID type");
  const photos = Array.isArray(body.photos) ? body.photos : [];
  if (photos.length !== PHOTOS_REQUIRED) throw new UserError(`Please upload exactly ${PHOTOS_REQUIRED} photos`);
  const photoBytes = photos.map((p) => jpeg(p, 1_200_000));
  const idBytes = jpeg(body.idPhoto, 2_600_000);

  const profile: Record<string, unknown> = {}, prefs: Record<string, unknown> = {};
  for (const k of PROFILE) if (str(d[k])) profile[k] = str(d[k]);
  for (const k of PREFS) {
    if (Array.isArray(d[k])) prefs[k] = (d[k] as unknown[]).filter((x) => typeof x === "string").map((x) => str(x, 100)).slice(0, 20);
    else if (str(d[k])) prefs[k] = str(d[k]);
  }
  const now = new Date().toISOString();
  // A website sign-up already created the client record: complete it instead of making a duplicate.
  let existing: { id: string; member_no: string; profile: Record<string, unknown>; consent: Record<string, unknown> } | null = null;
  if (invite.member_id) {
    const { data: e } = await db.from("members").select("id,member_no,profile,consent,id_status").eq("id", invite.member_id).maybeSingle();
    if (e && e.id_status === "Not submitted") existing = e;
  }
  const fields = {
    first_name: str(d.first, 100), last_name: str(d.last, 100), gender: str(d.gender), dob: str(d.dob),
    phone: str(d.phone, 40), email: str(d.email, 200) || null, prefs,
    id_type: str(body.idType), id_status: "Pending", share_consent: true,
  };
  const consent = { terms_at: now, terms_version: "BMB-notice-v3", data_at: now, id_at: now, id_method: "Online form",
    share_at: now, share_method: "Online form", share_version: "BMB-photo-v2", ai_processing_notice: true, privacy_policy: POLICY_VERSION,
    ...(body.feeConsent === true ? { fee_nonrefundable_at: now } : {}) };
  let m: { id: string; member_no: string };
  if (existing) {
    m = existing;
  } else {
    const { data: ins, error } = await db.from("members").insert({ ...fields, profile, consent, source: "Online form (invite link)", status: "New" })
      .select("id,member_no").single();
    if (error || !ins) throw new Error("Could not save registration: " + error?.message);
    m = ins;
  }
  const saved: string[] = [];
  try {
    const up = async (path: string, bytes: Uint8Array, kind: string, position: number) => {
      const { error: e } = await db.storage.from(BUCKET).upload(path, bytes, { contentType: "image/jpeg", upsert: false });
      if (e) throw e;
      saved.push(path);
      await db.from("member_files").insert({ member_id: m.id, kind, position, path });
    };
    await up(`${m.id}/id-${crypto.randomUUID()}.jpg`, idBytes, "id", 1);
    for (let i = 0; i < photoBytes.length; i++) await up(`${m.id}/photo-${i + 1}-${crypto.randomUUID()}.jpg`, photoBytes[i], "photo", i + 1);
    if (existing) {
      const { error } = await db.from("members").update({ ...fields, profile: { ...(existing.profile ?? {}), ...profile },
        consent: { ...(existing.consent ?? {}), ...consent } }).eq("id", m.id);
      if (error) throw error;
    }
  } catch (e) {
    if (existing) { // keep the sign-up record, remove only what this attempt added
      if (saved.length) { await db.storage.from(BUCKET).remove(saved); await db.from("member_files").delete().in("path", saved); }
    } else await db.from("members").delete().eq("id", m.id); // roll back the half-saved record
    throw new Error("Could not store images: " + (e as Error).message);
  }
  // permanent, unchangeable proof of what the client agreed to (kept even if the client file is later deleted)
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("cf-connecting-ip") || null;
  const { error: ce } = await db.from("consent_records").insert({
    signed_at: now, member_id: m.id, member_no: m.member_no, full_name: `${str(d.first, 100)} ${str(d.last, 100)}`.trim(),
    dob: str(d.dob), phone: str(d.phone, 40), email: str(d.email, 200) || null, method: "Online registration form (personal invite link)",
    ip, user_agent: str(req.headers.get("user-agent") ?? "", 400) || null, policy_version: POLICY_VERSION, policy_url: POLICY_URL,
    consents: Object.fromEntries(Object.entries(CONSENT_TEXT).map(([k, t]) => [k, { agreed: k === "fee_nonrefundable" ? body.feeConsent === true : true, text: t }])),
  });
  if (ce) console.error("consent record", ce.message);
  await db.from("invites").update({ used_at: now, member_id: m.id }).eq("token", invite.token);
  await db.from("notes").insert({ member_id: m.id, body: existing ? "Completed full registration (photos and ID) after website sign-up" : "Registered online through invite link", created_by: "system" });
  await db.from("audit_log").insert({ actor: "client", action: "register", member_id: m.id });
  // @ts-ignore EdgeRuntime is provided by Supabase
  EdgeRuntime.waitUntil(notifyNewRegistration(m.member_no, str(d.first, 100), str(d.last, 100), str(d.phone, 40), str(body.idType)).catch((e) => console.error("notify", e)));
  if (aiEnabled()) {
    // @ts-ignore EdgeRuntime is provided by Supabase
    EdgeRuntime.waitUntil(aiCheck(m.id).catch((e) => console.error("ai check", e)));
  }
  return { memberNo: m.member_no };
}

// ---------- public website sign-up (create-profile.html) and client sign-in ----------
const PROFILE_FOR = ["Myself", "My Son", "My Daughter", "My Brother", "My Sister", "Relative / Friend"];
const SIGNUP_CONSENT = "I confirm the person this profile is for is 18 or older and agrees to it being created. I consent to Best Marriage Bureau storing these details to contact me about matchmaking, as described in the Privacy Policy, which I have read.";
const ipOf = (req: Request) => (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("cf-connecting-ip") || "";
async function ipHash(req: Request, salt: string) {
  return encodeBase64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + (ipOf(req) || "unknown")))));
}
async function continueToken(member: { id: string; first_name: string; phone: string | null; email: string | null }) {
  const { data: open } = await db.from("invites").select("token").eq("member_id", member.id).is("used_at", null)
    .gt("expires_at", new Date(Date.now() + 864e5).toISOString()).order("expires_at", { ascending: false }).limit(1).maybeSingle();
  if (open) return open.token as string;
  const { data: inv, error } = await db.from("invites").insert({ for_name: member.first_name, phone: member.phone, email: member.email,
    created_by: "website sign-up", member_id: member.id, expires_at: new Date(Date.now() + 30 * 864e5).toISOString() }).select("token").single();
  if (error || !inv) throw new Error("Could not create registration link: " + error?.message);
  return inv.token as string;
}

async function signup(body: Record<string, unknown>, req: Request) {
  if (str(body.website)) return { ok: true, memberNo: "", token: "" }; // hidden field only bots fill in
  const d = (body.data ?? {}) as Record<string, unknown>;
  const profileFor = str(d.profileFor, 40), gender = str(d.gender), first = str(d.first, 100), last = str(d.last, 100);
  const phone = str(d.phone, 40), email = str(d.email, 200).toLowerCase(), password = typeof body.password === "string" ? body.password : "";
  if (!PROFILE_FOR.includes(profileFor)) throw new UserError("Choose who this profile is for");
  if (!["Male", "Female"].includes(gender)) throw new UserError("Choose gender");
  if (!first || !last) throw new UserError("Enter first and last name");
  if (phone.replace(/\D/g, "").length < 7) throw new UserError("Enter a valid phone number");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new UserError("Enter a valid email address");
  if (password.length < 8 || password.length > 72) throw new UserError("Password must be 8 to 72 characters");
  if (body.consent !== true) throw new UserError("Please tick the consent box");
  const { data: ok } = await db.rpc("signup_allow", { p_ip: await ipHash(req, "bmb-signup:") });
  if (!ok) throw new UserError("Too many sign-ups from this connection. Please try again later or WhatsApp 705-805-8181.");
  const { data: isStaff } = await db.from("staff").select("email").eq("email", email).maybeSingle();
  if (isStaff) throw new UserError("This email belongs to a bureau staff account. Please use a different email.");

  const { data: u, error: ue } = await db.auth.admin.createUser({ email, password, email_confirm: true,
    app_metadata: { role: "client" }, user_metadata: { name: `${first} ${last}` } });
  if (ue || !u?.user) {
    if (/already|registered|exists/i.test(ue?.message ?? "")) throw new UserError("An account with this email already exists. Please sign in instead.");
    if (/password/i.test(ue?.message ?? "")) throw new UserError(ue!.message);
    throw new Error("Could not create account: " + ue?.message);
  }
  const now = new Date().toISOString();
  const { data: m, error } = await db.from("members").insert({
    first_name: first, last_name: last, gender, phone, email, account_id: u.user.id, profile: { profileFor },
    source: "Website sign-up", status: "New", consent: { signup_at: now, privacy_policy: POLICY_VERSION },
  }).select("id,member_no,first_name,phone,email").single();
  if (error || !m) {
    await db.auth.admin.deleteUser(u.user.id);
    throw new Error("Could not save sign-up: " + error?.message);
  }
  const token = await continueToken(m);
  const { error: ce } = await db.from("consent_records").insert({
    signed_at: now, member_id: m.id, member_no: m.member_no, full_name: `${first} ${last}`, phone, email,
    method: `Website sign-up (profile for: ${profileFor})`, ip: ipOf(req) || null, user_agent: str(req.headers.get("user-agent") ?? "", 400) || null,
    policy_version: POLICY_VERSION, policy_url: POLICY_URL, consents: { signup_consent: { agreed: true, text: SIGNUP_CONSENT } },
  });
  if (ce) console.error("consent record", ce.message);
  await db.from("notes").insert({ member_id: m.id, body: `Signed up on the website (profile for: ${profileFor}). Photos and ID not added yet.`, created_by: "system" });
  await db.from("audit_log").insert({ actor: "client", action: "signup", member_id: m.id, detail: { profileFor } });
  // @ts-ignore EdgeRuntime is provided by Supabase
  EdgeRuntime.waitUntil(notifyNewRegistration(m.member_no, first, last, phone, "", profileFor).catch((e) => console.error("notify", e)));
  return { ok: true, memberNo: m.member_no, token };
}

async function myAccount(req: Request) {
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data, error } = jwt ? await db.auth.getUser(jwt) : { data: null, error: true };
  if (error || !data?.user || data.user.app_metadata?.role !== "client") throw new UserError("Please sign in again");
  const { data: m } = await db.from("members").select("id,member_no,first_name,phone,email,status,id_status,profile,agreed_fee,balance")
    .eq("account_id", data.user.id).maybeSingle();
  if (!m) throw new UserError("We couldn't find a profile for this account. Please WhatsApp 705-805-8181.");
  const complete = m.id_status !== "Not submitted";
  return { memberNo: m.member_no, name: m.first_name, profileFor: m.profile?.profileFor ?? "", status: m.status, complete,
    token: complete ? "" : await continueToken(m),
    balance: m.agreed_fee == null ? null : Number(m.balance ?? 0), cards: cardsEnabled() };
}

// ---------- card payments (Stripe Checkout) ----------
// Secret: STRIPE_SECRET_KEY (sk_live_… or sk_test_…). The webhook is created automatically the first time it is needed;
// its signing secret is kept in the database vault (or set STRIPE_WEBHOOK_SECRET to use your own).
const SITE_URL = "https://bestmarriagebureau.ca";
const WEBHOOK_URL = `${SB_URL}/functions/v1/bmb`;
const WEBHOOK_EVENTS = ["checkout.session.completed", "checkout.session.async_payment_succeeded", "invoice.paid"];
// finds the key even if extra text, quotes or "STRIPE_SECRET_KEY=" were pasted with it
const stripeKey = () => /(sk|rk)_(live|test)_[A-Za-z0-9]+/.exec(Deno.env.get("STRIPE_SECRET_KEY") ?? "")?.[0] ?? "";
{ const v = (Deno.env.get("STRIPE_SECRET_KEY") ?? "").trim(); if (v && !stripeKey()) console.error(`STRIPE_SECRET_KEY looks wrong: starts "${v.slice(0, 3)}", ${v.length} characters. It must contain the secret key (sk_test_… or sk_live_…).`); }
const cardsEnabled = () => /^(sk|rk)_(live|test)_/.test(stripeKey());
function formEncode(obj: Record<string, unknown>, prefix = "", out: string[] = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || v === "") continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") formEncode(v as Record<string, unknown>, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out.join("&");
}
async function stripe(method: "GET" | "POST", path: string, params: Record<string, unknown> = {}) {
  if (!cardsEnabled()) throw new UserError("Card payments are not switched on yet. Please pay by e-Transfer or contact the bureau on 705-805-8181.");
  const q = formEncode(params);
  const r = await fetch(`https://api.stripe.com/v1/${path}${method === "GET" && q ? "?" + q : ""}`, {
    method, headers: { Authorization: `Bearer ${stripeKey()}`, "Content-Type": "application/x-www-form-urlencoded", "Stripe-Version": "2025-03-31.basil" },
    body: method === "POST" ? q : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { console.error("stripe", path, r.status, j?.error?.message); throw new Error("Stripe: " + (j?.error?.message ?? r.status)); }
  return j;
}
async function webhookSecret(): Promise<string> {
  const env = (Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "").trim();
  if (env) return env;
  const { data } = await db.rpc("bmb_stripe_webhook_secret");
  return (data as string) ?? "";
}
// Creates the Stripe webhook that tells us about payments, once. Payments are also recorded from the thank-you page,
// so a missing webhook only matters when a client closes the page before it loads.
let webhookChecked = false;
async function ensureWebhook() {
  if (await webhookSecret()) {
    if (webhookChecked) return;
    const list = await stripe("GET", "webhook_endpoints", { limit: 100 });
    for (const w of list.data ?? []) {
      if (w.url !== WEBHOOK_URL || w.status !== "enabled") continue;
      if (WEBHOOK_EVENTS.some((e) => !w.enabled_events.includes(e))) await stripe("POST", `webhook_endpoints/${w.id}`, { enabled_events: WEBHOOK_EVENTS });
    }
    webhookChecked = true;
    return;
  }
  const list = await stripe("GET", "webhook_endpoints", { limit: 100 });
  for (const w of list.data ?? []) if (w.url === WEBHOOK_URL) await stripe("POST", `webhook_endpoints/${w.id}`, { disabled: true });
  const w = await stripe("POST", "webhook_endpoints", { url: WEBHOOK_URL, enabled_events: WEBHOOK_EVENTS, description: "Best Marriage Bureau: record card payments in the dashboard" });
  const { error } = await db.rpc("bmb_set_stripe_webhook_secret", { p_secret: w.secret });
  if (error) console.error("save webhook secret", error.message);
}
function cents(amount: unknown) {
  const s = str(amount, 20).replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new UserError("Enter an amount like 500 or 249.99");
  const c = Math.round(Number(s) * 100);
  if (c < 100) throw new UserError("The smallest card payment is $1.00");
  return c;
}
const money = (c: number) => "$" + (c / 100).toFixed(2);
async function memberForPay(id: string) {
  const { data: m } = await db.from("members").select("id,member_no,first_name,last_name,email,agreed_fee,fee_paid,balance").eq("id", id).maybeSingle();
  if (!m) throw new UserError("Client not found");
  return m;
}
function balanceCents(m: { agreed_fee: number | null; balance: number | null }) {
  if (m.agreed_fee == null) throw new UserError("The membership fee hasn't been set yet. Please contact the bureau on 705-805-8181.");
  return Math.round(Number(m.balance ?? 0) * 100);
}
async function checkout(m: Record<string, unknown>, amountCents: number, cancelUrl: string, link = "") {
  await ensureWebhook().catch((e) => console.error("webhook setup", e));
  const email = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(m.email ?? "")) ? String(m.email) : undefined;
  const meta = { member_id: m.id, member_no: m.member_no, pay_link: link };
  const s = await stripe("POST", "checkout/sessions", {
    mode: "payment", payment_method_types: ["card"], customer_email: email, client_reference_id: m.member_no,
    line_items: [{ quantity: 1, price_data: { currency: "cad", unit_amount: amountCents,
      product_data: { name: "Best Marriage Bureau membership payment", description: `Client ${m.member_no} · ${m.first_name}` } } }],
    metadata: meta,
    payment_intent_data: { description: `Best Marriage Bureau · ${m.member_no} ${m.first_name}`, metadata: meta },
    success_url: `${SITE_URL}/pay.html?s={CHECKOUT_SESSION_ID}`, cancel_url: cancelUrl,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  });
  return { url: s.url as string };
}
// Records a paid Checkout session in the dashboard (safe to call many times)
async function settle(s: Record<string, any>) {
  if (s.payment_status !== "paid" || s.currency !== "cad" || !s.metadata?.member_id) return null;
  const { data: had } = await db.from("payments").select("id").eq("stripe_id", s.id).maybeSingle();
  const { data: p, error } = await db.rpc("record_card_payment", {
    p_member: s.metadata.member_id, p_amount: s.amount_total / 100, p_stripe_id: s.id,
    p_reference: `Stripe ${typeof s.payment_intent === "string" ? s.payment_intent : s.payment_intent?.id ?? s.id}`,
  });
  if (error || !p) throw new Error("Could not record card payment: " + error?.message);
  if (s.metadata.pay_link) await db.from("pay_links").update({ paid_at: new Date().toISOString(), receipt_no: p.receipt_no }).eq("token", s.metadata.pay_link).is("paid_at", null);
  // @ts-ignore EdgeRuntime is provided by Supabase
  if (!had) EdgeRuntime.waitUntil(notifyPayment(p, s).catch((e) => console.error("notify pay", e)));
  return p as { receipt_no: string; amount: number };
}
async function notifyPayment(p: Record<string, unknown>, s: Record<string, any>) {
  const key = resendKey();
  if (!key) return;
  const { data: m } = await db.from("members").select("member_no,first_name,last_name,balance").eq("id", s.metadata.member_id).maybeSingle();
  const to = Deno.env.get("NOTIFY_EMAIL") || "bestmb13@gmail.com";
  const from = Deno.env.get("RESEND_FROM") || "Best Marriage Bureau <onboarding@resend.dev>";
  const text = `Card payment received\n\nClient: ${m?.member_no} ${m?.first_name} ${m?.last_name ?? ""}\nAmount: $${Number(p.amount).toFixed(2)}\nReceipt: ${p.receipt_no} (already recorded in the dashboard)\nBalance remaining: $${Number(m?.balance ?? 0).toFixed(2)}\n\n${DASHBOARD_URL}`;
  await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [to], subject: `Card payment: $${Number(p.amount).toFixed(2)} from ${m?.member_no} ${m?.first_name}`, text }) });
}
async function stripeWebhook(req: Request) {
  const raw = await req.text();
  const secret = await webhookSecret();
  const sig = req.headers.get("stripe-signature") ?? "";
  const t = /(?:^|,)t=(\d+)/.exec(sig)?.[1];
  const v1 = [...sig.matchAll(/(?:^|,)v1=([0-9a-f]+)/g)].map((x) => x[1]);
  if (!secret || !t || !v1.length || Math.abs(Date.now() / 1000 - Number(t)) > 600) return json({ error: "Bad signature" }, 400);
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${t}.${raw}`)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  const same = (a: string, b: string) => a.length === b.length && [...a].reduce((d, c, i) => d | (c.charCodeAt(0) ^ b.charCodeAt(i)), 0) === 0;
  if (!v1.some((v) => same(v, hex))) return json({ error: "Bad signature" }, 400);
  const ev = JSON.parse(raw);
  if (ev.type === "invoice.paid") await settleInvoice(ev.data.object);
  else if (WEBHOOK_EVENTS.includes(ev.type)) await settle(ev.data.object);
  return json({ received: true });
}
// Stripe invoices emailed to clients (Pay button, due date, Stripe's automatic reminders)
async function stripeCustomer(m: Record<string, any>) {
  const email = String(m.email ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new UserError("Add the client's email address first: the invoice is sent by email.");
  const found = await stripe("GET", "customers", { email, limit: 10 });
  const mine = (found.data ?? []).find((c: any) => c.metadata?.member_id === m.id);
  if (mine) return mine.id as string;
  const c = await stripe("POST", "customers", { email, name: `${m.first_name} ${m.last_name ?? ""}`.trim(), description: `Client ${m.member_no}`,
    metadata: { member_id: m.id, member_no: m.member_no }, preferred_locales: ["en-CA"] });
  return c.id as string;
}
async function sendInvoice(body: Record<string, unknown>, by: string) {
  const m = await memberForPay(str(body.member_id, 40)), c = cents(body.amount), bal = balanceCents(m);
  if (c > bal) throw new UserError(`That is more than the balance of ${money(bal)}`);
  const days = Math.min(60, Math.max(1, Math.round(Number(body.days) || 7)));
  const note = str(body.note, 300) || "Membership fee";
  await ensureWebhook();
  const customer = await stripeCustomer(m);
  const meta = { member_id: m.id, member_no: m.member_no };
  const inv = await stripe("POST", "invoices", { customer, collection_method: "send_invoice", days_until_due: days, currency: "cad",
    auto_advance: true, pending_invoice_items_behavior: "exclude", metadata: meta,
    description: `Best Marriage Bureau · client ${m.member_no}`, payment_settings: { payment_method_types: ["card"] } });
  await stripe("POST", "invoiceitems", { customer, invoice: inv.id, amount: c, currency: "cad", description: `${note} (client ${m.member_no})`, metadata: meta });
  const sent = await stripe("POST", `invoices/${inv.id}/send`);
  const due = new Date((sent.due_date ?? 0) * 1000).toLocaleDateString("en-CA", { timeZone: "America/Toronto", dateStyle: "medium" });
  await db.from("notes").insert({ member_id: m.id, created_by: by,
    body: `Stripe invoice ${sent.number ?? inv.id} emailed for ${money(c)}, due ${due}. It is recorded here automatically when paid.` });
  await db.from("audit_log").insert({ actor: by, action: "stripe_invoice", member_id: m.id, detail: { amount: c / 100, invoice: inv.id } });
  return { url: sent.hosted_invoice_url as string, number: sent.number as string, due, email: m.email };
}
async function settleInvoice(inv: Record<string, any>) {
  if (inv.status !== "paid" || inv.currency !== "cad" || !inv.metadata?.member_id || !(inv.amount_paid > 0)) return null;
  const { data: had } = await db.from("payments").select("id").eq("stripe_id", inv.id).maybeSingle();
  const { data: p, error } = await db.rpc("record_card_payment", {
    p_member: inv.metadata.member_id, p_amount: inv.amount_paid / 100, p_stripe_id: inv.id, p_reference: `Stripe invoice ${inv.number ?? inv.id}`,
  });
  if (error || !p) throw new Error("Could not record invoice payment: " + error?.message);
  // @ts-ignore EdgeRuntime is provided by Supabase
  if (!had) EdgeRuntime.waitUntil(notifyPayment(p, inv).catch((e) => console.error("notify pay", e)));
  return p;
}
async function validPayLink(token: unknown) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{20,40}$/.test(token)) return null;
  const { data } = await db.from("pay_links").select("*").eq("token", token).maybeSingle();
  return data;
}
async function clientMember(req: Request) {
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data, error } = jwt ? await db.auth.getUser(jwt) : { data: null, error: true };
  if (error || !data?.user || data.user.app_metadata?.role !== "client") throw new UserError("Please sign in again");
  const { data: m } = await db.from("members").select("id").eq("account_id", data.user.id).maybeSingle();
  if (!m) throw new UserError("We couldn't find a profile for this account. Please WhatsApp 705-805-8181.");
  return memberForPay(m.id);
}
const linkState = async (l: Record<string, any>) => {
  const m = await memberForPay(l.member_id);
  return { ok: true, memberNo: m.member_no, name: m.first_name, amount: Number(l.amount), paid: !!l.paid_at, receiptNo: l.receipt_no ?? "",
    expired: !l.paid_at && new Date(l.expires_at) < new Date(), cards: cardsEnabled() };
};
async function payAction(action: string, body: Record<string, unknown>, req: Request) {
  switch (action) {
    case "pay_link": { // staff: create a link to send to a client
      const by = await staffEmail(req);
      if (!cardsEnabled()) throw new UserError("Card payments are not switched on yet: add STRIPE_SECRET_KEY in Supabase Edge Function secrets.");
      const m = await memberForPay(str(body.member_id, 40)), c = cents(body.amount);
      if (c > balanceCents(m)) throw new UserError(`That is more than the balance of ${money(balanceCents(m))}`);
      const { data: l, error } = await db.from("pay_links").insert({ member_id: m.id, amount: c / 100, created_by: by }).select("token").single();
      if (error || !l) throw new Error("Could not create payment link: " + error?.message);
      await db.from("audit_log").insert({ actor: by, action: "pay_link", member_id: m.id, detail: { amount: c / 100 } });
      ensureWebhook().catch((e) => console.error("webhook setup", e));
      return { url: `${SITE_URL}/pay.html?t=${l.token}` };
    }
    case "send_invoice": { // staff: email a Stripe invoice to the client
      const by = await staffEmail(req);
      if (!cardsEnabled()) throw new UserError("Card payments are not switched on yet: add STRIPE_SECRET_KEY in Supabase Edge Function secrets.");
      return await sendInvoice(body, by);
    }
    case "pay_info": { // public: what a payment link is for
      const l = await validPayLink(body.token);
      return l ? await linkState(l) : { ok: false };
    }
    case "pay_start": { // public (with link) or signed-in client: go to Stripe's secure card page
      if (body.token !== undefined) {
        const l = await validPayLink(body.token);
        if (!l) throw new UserError("This payment link is not valid. Please ask the bureau for a new one.");
        if (l.paid_at) throw new UserError("This payment link has already been paid. Thank you!");
        if (new Date(l.expires_at) < new Date()) throw new UserError("This payment link has expired. Please ask the bureau for a new one.");
        const m = await memberForPay(l.member_id), c = Math.round(Number(l.amount) * 100);
        if (c > balanceCents(m)) throw new UserError("Your balance has changed since this link was made. Please contact the bureau on 705-805-8181.");
        return await checkout(m, c, `${SITE_URL}/pay.html?t=${l.token}`, l.token);
      }
      const m = await clientMember(req), c = cents(body.amount), bal = balanceCents(m);
      if (bal <= 0) throw new UserError("There is no balance to pay. Thank you!");
      if (c > bal) throw new UserError(`That is more than your balance of ${money(bal)}`);
      return await checkout(m, c, `${SITE_URL}/create-profile.html#signin`);
    }
    case "pay_done": { // public: the thank-you page checks the payment and records it if the webhook hasn't yet
      const id = str(body.session, 300);
      if (!/^cs_(live|test)_[A-Za-z0-9]+$/.test(id)) throw new UserError("Payment not found");
      const s = await stripe("GET", `checkout/sessions/${id}`);
      const p = await settle(s);
      const { data: m } = s.metadata?.member_id ? await db.from("members").select("member_no,first_name,balance").eq("id", s.metadata.member_id).maybeSingle() : { data: null };
      return { paid: !!p, amount: (s.amount_total ?? 0) / 100, receiptNo: p?.receipt_no ?? "", memberNo: m?.member_no ?? "", name: m?.first_name ?? "",
        balance: m ? Number(m.balance ?? 0) : null, email: s.customer_details?.email ?? "", processing: s.status === "complete" && s.payment_status !== "paid" };
    }
  }
  throw new UserError("Unknown action");
}

// ---------- public website AI assistant ----------
const SITE_PROMPT = `You are the friendly AI assistant on the website of Best Marriage Bureau (BMB), a genuine, family-minded matchmaking and matrimonial service.
Facts you may use:
- Office: 1332 Khalsa Dr, Unit 12, Mississauga, Ontario, Canada. Phone and WhatsApp: 705-805-8181. Email: bestmb13@gmail.com. Website: bestmarriagebureau.ca
- We serve Brampton, Mississauga, Toronto and the whole Greater Toronto Area; all of Canada; the USA including New York; India and Punjab, including NRI matches; and families worldwide (UK, Australia, New Zealand, Europe, the Gulf). Outside the GTA we work by phone, WhatsApp and video call.
- How it works: 1) Call or WhatsApp us and talk about yourself, your family and what you want in a partner. 2) We send a personal registration link; you fill in your profile, add 5 recent photos and one government photo ID. 3) We verify your ID and compare your profile with other members against both sides' requirements. 4) We share suitable profiles with you and your family and arrange introductions when both sides agree.
- Privacy: profiles and photos are only shared with suitable matches with the client's permission; ID, address and contact details are never shared. Privacy policy: bestmarriagebureau.ca/privacy.html
- Packages: Basic, Silver, Gold (most chosen) and Premium. Prices are not published; the person should call or WhatsApp 705-805-8181 for current prices.
- Retainer and application fees are non-refundable. Fees are for matchmaking and introduction services. We guarantee honest, genuine, dedicated service, but nobody can guarantee a match or marriage; never promise one.
- BMB is very genuine and never plays with people's emotions.
Rules:
- Reply in the same language the visitor writes in (English, Punjabi, Hindi, or any other). Keep replies short: 2 to 5 sentences, plain text, no markdown headings.
- Be warm, respectful and honest. If you do not know something (prices, availability of a particular profile, office hours, specific members), say the team will help and give the WhatsApp/phone number.
- Never invent members, profiles, prices, success numbers or reviews. Never ask for or accept ID numbers, passwords or payment details in chat; ask them to contact the team instead.
- Encourage interested visitors to WhatsApp or call 705-805-8181 to start registration.
- Only discuss Best Marriage Bureau, matchmaking, marriage and related family topics. Politely decline unrelated tasks.`;

async function siteChat(body: Record<string, unknown>, req: Request) {
  if (!aiEnabled()) throw new AiOff();
  const raw = Array.isArray(body.messages) ? body.messages.slice(-12) : [];
  const messages = raw
    .map((m: { role?: unknown; content?: unknown }) => ({ role: m?.role === "assistant" ? "assistant" : "user", content: str(m?.content, 800) }))
    .filter((m) => m.content);
  if (!messages.length || messages[messages.length - 1].role !== "user") throw new UserError("Please type a question");
  while (messages.length && messages[0].role !== "user") messages.shift();
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  const ipHash = encodeBase64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("bmb-chat:" + ip))));
  const { data: ok } = await db.rpc("site_chat_allow", { p_ip: ipHash });
  if (!ok) return { reply: "We're getting a lot of questions right now. Please WhatsApp or call us on 705-805-8181 and our team will help you personally." };
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": Deno.env.get("ANTHROPIC_API_KEY")!, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: Deno.env.get("AI_MODEL") || "claude-haiku-5-5", max_tokens: 400, system: SITE_PROMPT, messages }),
  });
  if (!r.ok) throw new Error("AI service error " + r.status + ": " + (await r.text()).slice(0, 300));
  const j = await r.json();
  const reply = (j.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("").trim();
  return { reply: reply || "Please WhatsApp or call us on 705-805-8181 and our team will help you." };
}

// ---------- router ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Not found" }, 404);
  try {
    if (req.headers.has("stripe-signature")) return await stripeWebhook(req);
    if (Number(req.headers.get("content-length") ?? 0) > 12_000_000) throw new UserError("Upload too large");
    const body = await req.json();
    switch (body.action) {
      case "invite": {
        const inv = await validInvite(body.token);
        if (!inv) return json({ ok: false });
        let pre: Record<string, unknown> = {};
        if (inv.member_id) {
          const { data: m } = await db.from("members").select("first_name,last_name,gender,phone,email,profile,id_status").eq("id", inv.member_id).maybeSingle();
          if (m && m.id_status !== "Not submitted") return json({ ok: false }); // already completed
          if (m) pre = { first: m.first_name, last: m.last_name ?? "", gender: m.gender ?? "", profileFor: m.profile?.profileFor ?? "" };
        }
        return json({ ok: true, name: inv.for_name ?? "", phone: inv.phone ?? "", email: inv.email ?? "", ...pre });
      }
      case "chat": return json(await siteChat(body, req));
      case "signup": return json(await signup(body, req), 201);
      case "my_account": return json(await myAccount(req));
      case "pay_link": case "send_invoice": case "pay_info": case "pay_start": case "pay_done": return json(await payAction(body.action, body, req));
      case "register": return json(await register(body, req), 201);
      case "send_reminders": return json(await sendReminders());
      case "ai_match_all": {
        await staffOrCron(req); // staff may also start a full run
        if (!aiEnabled()) return json({ started: false, ai: false });
        // @ts-ignore EdgeRuntime is provided by Supabase
        EdgeRuntime.waitUntil(aiMatchAll().catch((e) => console.error("ai_match_all", e)));
        return json({ started: true });
      }
      case "ai_match": await staffEmail(req); return json({ rated: await aiMatchMember(str(body.member_id, 40)) });
      case "status": await staffEmail(req); return json({ ai: aiEnabled(), email: !!(resendKey() && Deno.env.get("RESEND_FROM")), notify: notifyEnabled(), cards: cardsEnabled() });
      case "test_notify": await staffOrCron(req); return json({ result: await notifyNewRegistration("TEST", "Test", "Alert (please ignore)", "-", "-") });
      case "ai_check": await staffEmail(req); return json({ result: await aiCheck(str(body.member_id, 40)) });
      case "ai_biodata": await staffEmail(req); return json({ text: await aiBiodata(str(body.member_id, 40)) });
      case "ai_explain": await staffEmail(req); return json({ text: await aiExplain(str(body.member_id, 40), str(body.other_id, 40)) });
      default: return json({ error: "Unknown action" }, 400);
    }
  } catch (e) {
    if (e instanceof AiOff) return json({ error: "AI is not switched on yet: add ANTHROPIC_API_KEY in Supabase Edge Function secrets." }, 503);
    if (e instanceof UserError) return json({ error: e.message }, 400);
    console.error(e);
    return json({ error: "Something went wrong. Please try again or contact the bureau." }, 500);
  }
});
