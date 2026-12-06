# freecall.ng

Free internet calls for businesses. A customer opens a link or scans a QR code, taps Call, and talks to the business over the internet. No app, no signup and no airtime for the caller. The business gets a queue, team pick-up, optional recording, voicemail, callback requests, reports and a website button.

This repo runs on **free platforms only** until you land your first paying customer:

| Piece | Free platform | What it does |
| --- | --- | --- |
| Website and app | Cloudflare Pages | Hosts the pages and the small `/api/ice` function |
| Database, login, realtime, storage | Supabase (free plan) | Accounts, calls, queue, recordings, voice notes |
| Call relay (TURN) | Cloudflare Realtime TURN | Connects calls that cannot connect directly |
| Code and keep-alive | GitHub | Stores the code, pings Supabase so it does not pause |

Voice goes directly between the customer's browser and the agent's browser (WebRTC), so there is no call server to pay for.

## What works now

- Business sign-up, call link, QR code and tagged links (Instagram, WhatsApp, flyers)
- Customer call page with consent, mic checks, queue position and rating
- Agent app: Available or Away status, ringing, Answer, mute, notes
- Queue: callers wait first come, first served. Every available agent rings and the first to answer wins
- Recording (agent's browser records both sides, only when the caller agrees), playback and delete for owners and admins
- Voice notes, text messages and callback requests when closed or busy
- History, reports (last 30 days) and CSV export
- Team invites (agent or admin), business hours, time zone, greeting
- Website button: one line of code (`public/widget.js`)
- Draft privacy and terms pages
- **Sign-in:** email and password, create account (with terms tick), show-password, forgot password by email, set new password, resend confirmation email, change password and name inside the app, optional Google sign-in
- **Early access list:** a form on the home page saves business name, contact, business type, team size, calls per week, budget and source into Supabase. Visitors can add themselves but cannot read the list. You read it in `/admin` under **Waitlist** (with WhatsApp, call and email links and CSV export). If you pause new sign-ups in the admin panel, the home page switches to the waitlist automatically
- **Admin panel at `/admin`** (platform owner only): overview and 14-day chart, search and manage every business (plan, suspend, private notes, remove team members, delete), search users (block, unblock, delete), edit plan definitions, post an announcement banner, pause new sign-ups, add or remove other admins, activity log, CSV exports

## Not built yet (be honest with customers)

- **Ringing needs the app open.** Agents must keep the freecall app open (installed to the home screen) with the screen on. Phone push notifications for a locked phone are the next feature.
- No payments or plan limits yet. Everything is free. (Plans are editable in the admin panel but not enforced yet.) Add Paystack when you get your first paying customer.
- No calls to normal phone numbers, no IVR menu, no transcription.
- Spam protection is basic (per-device limit and queue cap). Add CAPTCHA before heavy promotion.
- Recording retention is manual (owners delete recordings in History).
- This code was written without a live test run. Follow the checklist at the bottom on real phones before you invite customers.

## Set up (about 40 minutes)

### 1. Supabase (database and login)

1. Create a free account at supabase.com and a **New project**. Choose the region closest to your users. Save the database password.
2. Open **SQL Editor > New query**, paste all of `supabase/schema.sql`, and click **Run**. It should finish without errors. Then open a **new query**, paste all of `supabase/002_admin_and_auth.sql` and **Run** it too. Then run `supabase/003_waitlist.sql` the same way. (If you already ran `schema.sql` before, run only the files you have not run yet. `freecall-supabase-setup.sql` contains all three in order.)
3. Open **Authentication > Sign In / Providers > Email**. For the first test you can turn **off** "Confirm email". (The free plan only sends a few confirmation emails per hour, which would block sign-ups. You can turn it back on later with your own email provider.)
4. Open **Project Settings > API**. Copy the **Project URL** and the **anon public** key.
5. Edit `public/config.js` and paste both values. The anon key is meant to be public. Never paste the `service_role` key anywhere.

### 2. Cloudflare TURN key (helps calls connect on mobile networks)

1. Create a free Cloudflare account. Open **Realtime > TURN Server** and **Create** a TURN key.
2. Copy the **Key ID** and the **API token**. You will paste them into Pages in step 4.

Without these two values calls still work on many networks using free STUN, but some phone networks will fail to connect. Do this step before inviting customers.

### 3. Push the code to GitHub

```bash
git init
git add .
git commit -m "freecall.ng MVP"
git branch -M main
git remote add origin https://github.com/YOUR-USER/freecall-ng.git
git push -u origin main
```

### 4. Cloudflare Pages (goes live)

1. In Cloudflare open **Workers and Pages > Create > Pages > Connect to Git** and choose the repo.
2. Build settings: **Framework preset: None. Build command: leave empty. Build output directory: `public`.**
3. After the first deploy, open the project **Settings > Variables and Secrets** and add:
   - `TURN_KEY_ID` = your TURN Key ID
   - `TURN_KEY_API_TOKEN` = your TURN API token (mark it as a secret)
4. Redeploy (Deployments > Retry). Your site is live at `https://YOUR-PROJECT.pages.dev`.
5. When you buy the domain, add `freecall.ng` under **Custom domains**. No code change is needed.

### 5. Keep Supabase awake (free plan pauses after about a week idle)

In GitHub open **Settings > Secrets and variables > Actions** and add `SUPABASE_URL` and `SUPABASE_ANON_KEY`. The workflow in `.github/workflows/keepalive.yml` pings your project every 3 days.

## Sign-in and password reset

Sign-in, account creation and password reset all work from `/app`. For the emails to work properly:

1. In Supabase open **Authentication > URL Configuration**. Set **Site URL** to your live address (for example `https://freecall.pages.dev`, later `https://freecall.ng`). Under **Redirect URLs** add `https://YOUR-SITE/app` and `https://YOUR-SITE/admin`. Without this, reset and confirmation links will not bring people back to the right page.
2. Supabase's built-in email sender is for testing only and is heavily limited. Before real customers, connect your own email service (see the launch guide, "Set up an email service"). The free Resend plan works once your domain is verified.
3. With your own email service connected, turn **Confirm email** back on if you want new users to verify their address. The app already handles "check your email" and "resend email".

### Optional: Google sign-in

1. In Google Cloud Console create an OAuth client (type: Web application). Add the redirect address shown in Supabase under **Authentication > Sign In / Providers > Google** (it ends in `/auth/v1/callback`).
2. Paste the Google Client ID and Client Secret into that Supabase Google page and switch it on.
3. In `public/config.js` set `GOOGLE_LOGIN: true`, then commit and push.

## Admin panel (`/admin`)

Only people listed in the `platform_admins` table can use it.

1. Sign up in the app at `/app` with your own email address (you can skip creating a business).
2. In Supabase open **SQL Editor > New query** and run this with YOUR email:

```sql
insert into public.platform_admins(user_id)
select id from auth.users where email = 'you@example.com';
```

3. Open `/admin` and sign in. You can add more admins from the **Admins** tab.

What you can do there: see platform totals, search and manage any business (change plan, suspend or unsuspend, add a private note, remove a team member, delete), block or delete users, edit plan definitions, post an announcement banner that every business sees, pause new sign-ups, and read the log of every admin action.

Notes: blocking a user stops new sign-ins, and an already signed-in session can last up to an hour. Deleting a business does not delete its recording and voice files, so remove those in Supabase Storage if needed. The admin panel only works through database functions that check admin rights, so a normal user cannot call them.

## First test (do this on two real phones)

1. Phone A: open `/app`, create an account, create your business (for example `testshop`), set status to **Available**.
2. Phone B on mobile data (not Wi-Fi): open `/testshop`, tap **Call free**, allow the microphone.
3. Phone A should ring. Tap **Answer**. Talk both ways. End the call from either side.
4. Repeat with recording allowed. Check **History** and play the recording.
5. Close the customer page while waiting. The waiting caller should disappear from Phone A within about 30 seconds.
6. Make Phone A **Away** and call again. Leave a voice note. Check **Messages**.
7. Open **Share and settings**, copy the website snippet into a test HTML page and try the button.

## Free limits to watch (check each provider for current numbers)

- Supabase free plan at the time of writing: 500 MB database, 1 GB file storage (about 4,000 minutes of recordings), 5 GB bandwidth a month and **200 concurrent realtime connections**. Each live call uses a few connections, so plan on roughly 30 to 60 calls at the same moment.
- Cloudflare Realtime TURN: first 1,000 GB a month free.
- Cloudflare Pages and Functions have their own free request limits. Check the Cloudflare pricing page.
- When you get paying customers, upgrade Supabase to Pro first. It removes pausing and raises every limit.

## Project layout

```
public/            the website (Cloudflare Pages serves this folder)
  index.html       home page
  app.html         business and agent app (/app)
  call.html        customer call page (served at /<link-name>)
  widget.js        website call button
  admin.html       platform admin panel (/admin)
  js/              app.js, admin.js, auth.js, call.js, home.js, rtc.js, lib.js
functions/         Cloudflare Pages functions
  api/ice.js       gives the browser TURN credentials
  [slug].js        serves the call page at freecall.ng/<link-name>
supabase/schema.sql   database, security rules, storage
supabase/002_admin_and_auth.sql   admin, settings, plans, suspend, profile
supabase/003_waitlist.sql         early access list and admin access to it
.github/workflows/keepalive.yml
```

## Next steps (in this order)

1. Real-phone test and fixes from the checklist above.
2. Phone push notifications so locked phones ring (Supabase Edge Function plus Web Push).
3. CAPTCHA on the call page (Cloudflare Turnstile is free).
4. Fill in `privacy.html` and `terms.html` and have a Nigerian data-protection lawyer review them.
5. Paystack subscriptions and plan limits when the first customer is ready to pay.
6. Upgrade Supabase to Pro once you have paying customers.
