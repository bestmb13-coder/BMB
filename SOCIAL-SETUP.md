# Post videos to all channels: one-time setup

The **Post videos** page in your staff dashboard lets you upload a video once, write one caption, and post it to **Facebook, Instagram, YouTube and TikTok** with one button, right now or at a time you choose. It's your own tool, so there's no monthly fee.

Each platform needs a free "developer app" once, so it trusts your dashboard. This takes about an hour in total. After that you press **Connect** once per channel and never think about it again.

Do the steps on a computer, signed in to the accounts that own your bureau's Page and channels.

---

## The address you'll paste in every platform

Every platform asks for a "redirect URL". Use this exact address each time:

```
https://hcthxebvafsrpebbsmvw.supabase.co/functions/v1/social/callback
```

You'll also be asked for your website and privacy policy:

- Website: `https://bestmarriagebureau.ca`
- Privacy policy: `https://bestmarriagebureau.ca/privacy.html`

## Where the keys go

Each platform gives you two keys. Put them in Supabase:

1. Open https://supabase.com/dashboard/project/hcthxebvafsrpebbsmvw/functions/secrets
2. Click **Add new secret**, type the name exactly as written below, paste the value, and save.

The keys stay inside Supabase. They never appear on your website.

---

## 1. Facebook Page and Instagram (one Meta app covers both)

**Before you start:** your Instagram must be a **Business** or **Creator** account and linked to your Facebook Page.
In the Instagram app: Profile → ☰ → **Account type and tools** → switch to professional. Then on Facebook: your Page → **Settings** → **Linked accounts** → Instagram → **Connect**.

1. Go to https://developers.facebook.com and log in with your Facebook account. If asked, register as a developer (free).
2. Click **My Apps** → **Create App**.
3. App name: `BMB Poster`. Contact email: your email.
4. When asked what the app should do (use cases), choose **Other**, then app type **Business**. If you see the newer screen instead, add these use cases: **Manage everything on your Page** and **Manage messaging & content on Instagram**.
5. Open **App settings → Basic**:
   - **Privacy Policy URL**: `https://bestmarriagebureau.ca/privacy.html`
   - **App domains**: `bestmarriagebureau.ca`
   - **Category**: Business and pages
   - Click **Save changes**.
6. On the left, click **Add product** → **Facebook Login** → **Set up** → **Web**. Then open **Facebook Login → Settings** and paste the redirect address above into **Valid OAuth Redirect URIs**. Save.
7. Still in **App settings → Basic**, copy the **App ID** and the **App Secret** (press **Show**).
8. In Supabase secrets, add:
   - `META_APP_ID` = the App ID
   - `META_APP_SECRET` = the App Secret
9. At the top of the Meta page, switch the app from **Development** to **Live**.
10. In your dashboard: **Post videos** → **Connected channels** → **Connect** next to Facebook Page. Log in, tick your bureau's Page **and** its Instagram account, and allow everything it asks.

Facebook and Instagram both show **Connected**.

**Will Meta need to review the app?** Usually not: you're the app's owner and the only person using it. If Meta shows a message that a permission needs "Advanced Access" or "App Review", open **App Review → Permissions and Features**, request `pages_manage_posts`, `instagram_content_publish`, `instagram_basic`, `pages_read_engagement` and `pages_show_list`, and follow the form. Meta may ask you to verify your business (upload a business document). This can take 1 to 4 weeks.

## 2. YouTube

1. Go to https://console.cloud.google.com and sign in with the Google account that owns your YouTube channel.
2. At the top, click the project picker → **New project** → name it `BMB Poster` → **Create**. Make sure it's selected.
3. Search the top bar for **YouTube Data API v3** → open it → **Enable**.
4. Go to **APIs & Services → OAuth consent screen** (it may be called **Google Auth Platform**):
   - User type: **External**. App name: `BMB Poster`. Support email and developer email: your email.
   - Under **Data access** (or Scopes), add `youtube.upload` and `youtube.readonly`.
   - Under **Audience**, click **Publish app** so it's **In production**. (If you leave it in "Testing", YouTube signs you out every 7 days.)
5. Go to **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**. Name: `BMB dashboard`.
   - **Authorized redirect URIs** → **Add URI** → paste the redirect address above.
   - Click **Create**, then copy the **Client ID** and **Client secret**.
6. In Supabase secrets, add:
   - `GOOGLE_CLIENT_ID` = the Client ID
   - `GOOGLE_CLIENT_SECRET` = the Client secret
7. In your dashboard: **Connect** next to YouTube. Google will warn that the app "isn't verified". That's expected for your own private app: click **Advanced → Go to BMB Poster (unsafe)**, then allow.

**One thing to know:** until Google checks your app, YouTube makes videos uploaded through it **Private**. The dashboard tells you when this happens, and you can switch a video to Public in YouTube Studio with two clicks. To stop it for good, fill in Google's free **YouTube API Services audit** form: https://support.google.com/youtube/contact/yt_api_form. Say the app is an internal tool that only posts your own business's videos to your own channel. It usually takes a few weeks.

YouTube allows about 6 uploads a day through your own app, which covers 3 posts a day.

## 3. TikTok

1. Go to https://developers.tiktok.com and log in (you can use your TikTok account). Register as a developer if asked.
2. Click **Manage apps** → **Connect an app** → create it under your own name or business. App name: `BMB Poster`.
3. Fill in:
   - **Category**: Business
   - **Description**: "Internal tool that posts Best Marriage Bureau's own videos to our own TikTok account."
   - **Terms of Service URL** and **Privacy Policy URL**: `https://bestmarriagebureau.ca/privacy.html`
   - **Platforms**: tick **Web**, website `https://bestmarriagebureau.ca`
4. Click **Add products** and add **Login Kit** and **Content Posting API**. In Content Posting API settings, turn on **Direct Post**.
5. In **Login Kit**, add the redirect address above under **Redirect URI**.
6. Under **Scopes**, make sure these are added: `user.info.basic`, `video.upload`, `video.publish`.
7. Click **Submit for review**. In the explanation, say it's an internal tool for posting your bureau's own videos. You can attach a short screen recording of the **Post videos** page. TikTok reviews in a few days to a few weeks.
8. Once approved, copy the **Client key** and **Client secret** from the app page and add them in Supabase:
   - `TIKTOK_CLIENT_KEY` = the Client key
   - `TIKTOK_CLIENT_SECRET` = the Client secret
9. In your dashboard: **Connect** next to TikTok and allow.

**Two ways to post to TikTok** (you choose on the Post videos page):

- **Send to my TikTok app, I press Post there.** Works as soon as the app is approved. TikTok sends you a notification; open it, and press Post. About 10 seconds of work.
- **Post directly.** Fully automatic, but TikTok keeps these posts **private (only you can see them)** until TikTok finishes a second check called the "audit". To request it, go to your app → **Content Posting API** → **Apply for audit**. When it's approved, "Post directly" posts publicly.

---

## 4. Threads (uses the same Meta app)

1. Your Instagram account must have a Threads profile (open the Threads app once with it).
2. In https://developers.facebook.com/apps open the **BMB Poster** app → **Add use cases** → **Access the Threads API**.
3. In that use case's **Settings**, paste the callback address above into **Redirect Callback URLs** (and also in the uninstall and delete callback boxes), then save.
4. Under **Permissions**, add **threads_basic** and **threads_content_publish**.
5. Under **App roles → Roles**, add your Threads account as a **Threads Tester**, then accept the invite in Threads (Settings → Account → Website permissions → Invites).
6. Copy the **Threads app ID** and **Threads app secret** (from the use case's Settings) into Supabase as `THREADS_APP_ID` and `THREADS_APP_SECRET`.
7. Run `supabase/upgrades/2026-12-16-threads.sql` once in the Supabase SQL editor.
8. In the dashboard press **Connect** next to Threads.

Threads shows up to 500 characters of text, so a longer caption is shortened there.

## Using it every day

1. Dashboard → **Post videos**.
2. Choose the video, write the caption (and hashtags) once.
3. Tick the channels. They're all ticked by default once connected.
4. **Post now**, or **Schedule** and press one of the **Next 9:00 am / 2:00 pm / 8:00 pm** buttons. You can change those usual times. You can schedule a whole week at once.
5. The list below shows each channel turning **Posted**, with an **Open** link. If one fails, the reason shows underneath, with a **Retry** button.

**Tips for videos that work everywhere:** vertical (9:16), MP4, 1080×1920, between 3 and 90 seconds. Longer videos still post, but Facebook posts them as a normal video instead of a Reel, and YouTube as a normal video instead of a Short.

**Video size:** on Supabase's free plan, each video can be up to **50 MB** (a 60-second 1080p phone video is usually 30 to 80 MB). If yours are bigger, export at 1080p, or upgrade Supabase to Pro, which this guide already recommends for backups. Videos are deleted from Supabase automatically 3 days after posting, so storage stays small.

## If something goes wrong

| Message | What to do |
|---|---|
| "Setup needed" next to a channel | Its keys aren't in Supabase yet. Do that platform's steps above. |
| "… is not connected" | Press **Connect** next to that channel. |
| "sign-in expired" | Press **Reconnect** next to that channel. |
| YouTube video is Private | See "One thing to know" in the YouTube section. |
| TikTok says "private accounts" or the video is only visible to you | TikTok hasn't finished its audit yet. Use "Send to my TikTok app" until it does. |
| "The video is too large" | Over 50 MB on the free plan. Export smaller or upgrade Supabase. |

## For a developer (technical details)

- Dashboard page: `social.js`, loaded by `admin.html` ("Post videos" in the top menu).
- Server function: `supabase/functions/social/index.ts`. Deploy as Edge Function `social` with **Verify JWT off**.
- Database: `supabase/upgrades/2026-12-15-social-posting.sql` (tables `social_accounts`, `social_oauth`, `social_posts`, `social_targets`; private bucket `social-videos`; cron job `bmb-social-posting`).
- Platform sign-in tokens are kept in `social_accounts`, which has no access policies, so only the server function can read it.
- A cron job checks every minute and wakes the function only when a post is due. Each channel moves through its own steps, so one failing channel never blocks the others. A database lock makes sure a video is never posted twice.
