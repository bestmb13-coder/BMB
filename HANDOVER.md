# Best Marriage Bureau software: complete handover

Everything needed to run, move or rebuild the BMB software. Last updated December 14, 2026.

No passwords or secret keys are included. Those stay in your own accounts.

## What the software is

| Part | What it does | Where it lives |
|---|---|---|
| Staff dashboard | Clients, payments, receipts, ID checks, AI biodata, matching, reminders, consent records | `admin.html` → https://bestmb13-coder.github.io/BMB/admin.html |
| Client registration form | Personal invite link; 5 photos, ID, 4 required consents | `register.html` (opened from the link you send) |
| Appointment booking | Visitors pick a free time on the website and leave their name and phone; staff confirm, cancel or add bookings and set opening hours on the dashboard's **Appointments** page | `book.js` (website section `#book`) + `bookings.js` (dashboard) |
| Completed matches | When a couple is matched and both have paid in full, staff press **Mark match completed** on a profile. Both profiles close (status *Matched*) and move to the **Completed matches** page; they can be reopened | `admin.html` + `supabase/upgrades/2026-12-16-completed-matches.sql` |
| Pay by card page | Clients pay their membership balance by Visa, Mastercard, debit card, Apple Pay or Google Pay (Stripe); payment and receipt are recorded in the dashboard automatically | `pay.html` → https://bestmarriagebureau.ca/pay.html |
| Privacy policy | Public page linked from the form | `privacy.html` → https://bestmb13-coder.github.io/BMB/privacy.html |
| Post videos | Upload a video once and post it to Facebook, Instagram, YouTube and TikTok, now or scheduled. Setup: `SOCIAL-SETUP.md` | `social.js` + Edge Function "social" (`supabase/functions/social/index.ts`) |
| Server function | Saves registrations, consent records, AI checks, AI matching, email alerts | `supabase/functions/bmb/index.ts` (Supabase Edge Function "bmb") |
| Database | All tables, security rules, staff actions, daily jobs | `supabase/schema.sql` (Supabase project in region ca-central-1, Canada) |

## Your accounts (all in your name: bestmb13@gmail.com / bestmb13-coder)

| Service | What it holds | Link |
|---|---|---|
| GitHub | This code and the website | https://github.com/bestmb13-coder/BMB |
| Supabase | Database, photos, IDs, server function, secrets | https://supabase.com/dashboard/project/hcthxebvafsrpebbsmvw |
| Anthropic | AI key (biodata, image checks, matching) | https://console.anthropic.com |
| Resend | Email alerts for new registrations | https://resend.com |
| Stripe | Card payments; money is paid out to your bank account | https://dashboard.stripe.com |

Supabase project ref: `hcthxebvafsrpebbsmvw`

Secrets saved in Supabase (Edge Functions → Secrets): `ANTHROPIC_API_KEY`, `RESEND_API_KEY`, `STRIPE_SECRET_KEY` (card payments). For Post videos: `META_APP_ID`, `META_APP_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` (see `SOCIAL-SETUP.md`). The values exist only there.

## Daily automation (Toronto time, about 5–6 am)

| Job | What it does |
|---|---|
| bmb-daily-matches | Recalculates match suggestions |
| bmb-daily-reminders | Queues payment and membership reminders |
| bmb-daily-send-reminders | Emails queued reminders (needs a verified email domain, otherwise they wait on the dashboard for WhatsApp) |
| bmb-daily-ai-matching | AI rates new or changed match suggestions |

## How to rebuild everything from this package

Use this only if you ever need to move to a new Supabase project or GitHub account.

1. **Database:** create a new Supabase project (Canada region). Open **SQL Editor**, paste all of `supabase/schema.sql`, replace `YOUR-PROJECT-REF` (2 places near the end) with the new project's ref, and click **Run**.
2. **Server function:** in Supabase go to **Edge Functions → Deploy a new function → Via editor**. Name it `bmb`, paste `supabase/functions/bmb/index.ts`, and turn **Verify JWT off**. Deploy. Do the same for a second function named `social` with `supabase/functions/social/index.ts`.
3. **Secrets:** in **Edge Functions → Secrets**, add `ANTHROPIC_API_KEY`, `RESEND_API_KEY` and `STRIPE_SECRET_KEY`. The Stripe webhook is created automatically the first time a card payment link is made.
4. **Website:** in `admin.html` (line 120) and `register.html` (line 63), replace the Supabase address and the `sb_publishable_…` key with the new project's (Settings → API Keys). Upload the files to a GitHub repository and turn on **Settings → Pages → Deploy from branch: main**.
5. **Sign-in settings:** in Supabase **Authentication → URL Configuration**, set the Site URL and add the dashboard address as a Redirect URL. In **Authentication → Sign In / Providers**, turn off "Allow new users to sign up". Then **Authentication → Users → Invite user** with bestmb13@gmail.com.

## Keeping your data safe

- Upgrade Supabase to **Pro** for daily backups (the free plan has none and pauses after 7 days without use): https://supabase.com/dashboard/org/kxvtjqelwuzlwkmmucga/billing
- Client data is **not** in this package on purpose. It contains private information and lives only in your Supabase database.
- Consent records (table `consent_records`) are permanent and cannot be edited or deleted.

## Files in this package

```
admin.html                      staff dashboard
register.html                   client registration form
privacy.html                    privacy policy
index.html                      redirects to the dashboard
supabase/schema.sql             full database setup
supabase/functions/bmb/index.ts server function
HANDOVER.md                     this guide
```

## Card payments (Stripe)

- **Payment link:** on a client's page in the dashboard, press **Send card payment link**, check the amount and send it on WhatsApp. The link works for 14 days and can be paid once.
- **Emailed invoice:** on a client's page press **Email Stripe invoice** (the client needs an email address). Stripe emails an invoice with a Pay button and due date; turn on reminders in Stripe → Settings → Billing → Invoices → Reminders. When paid it is recorded here automatically. Stripe charges 0.4% per paid invoice on top of card fees.
- **Client account:** clients who signed up on the website see **Pay by card** after they sign in, whenever they have a balance.
- When a payment goes through, it appears in the client's payments as **Card (online)** with a receipt number, the balance updates, and you get an email alert. Stripe emails the client a card receipt if **Settings → Customer emails → Successful payments** is on in Stripe.
- Refunds are made in Stripe (Payments → the payment → Refund). Then correct the client's agreed rate or record in the dashboard as needed.
- Fees: 2.9% + 30¢ per Canadian card payment, no monthly fee (https://stripe.com/en-ca/pricing). Payouts go to your bank account automatically.
- Debit: Visa Debit and Mastercard Debit cards work like credit cards. Interac debit online works only through Apple Pay or Google Pay and must be requested from Stripe.

## Appointment booking

- **Website:** the **Book an appointment** section (https://bestmarriagebureau.ca/#book) shows free times in Toronto time. Visitors choose in person, phone or video call, pick a day and time, and enter their name and phone (email optional). Two people can never book the same time.
- **Dashboard → Appointments:** new bookings show as **Needs confirming**, and the menu shows how many are waiting. Press **Confirm + WhatsApp** to confirm and send the client a ready-written WhatsApp message, or **Cancel** to free the time. After the appointment mark it **Done** or **No-show**. **+ Add appointment** saves bookings taken by phone.
- **Opening hours & days off:** set the hours for each weekday, appointment length (30 minutes to start), how far ahead people can book, the earliest booking (12 hours' notice to start), the meeting choices, and days off such as holidays. You can pause online booking there too.
- Database setup: `supabase/upgrades/2026-12-15-appointments.sql` (already in `schema.sql`). No server function or secret is needed.
- Limits against spam: 4 bookings an hour per connection, 150 a day in total, and at most 2 open bookings per phone number.
