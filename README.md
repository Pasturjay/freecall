# freecall.ng

**Free internet calls for businesses.** A customer opens a link or scans a QR code, taps **Call**, and talks to the business over the internet. No app, no signup and no airtime for the caller. The business gets a queue, team pick-up, optional recording, voicemail, callback requests, reports and a website button.

Runs on **free platforms only** until you land your first paying customer.

## START HERE (connect everything in about 45 minutes)

Do these in order. Tick each box. Details for each step are further down; this list is the whole job.

**A. Database (Supabase)**
- [ ] New project, then SQL Editor, paste all of `supabase/freecall-supabase-setup.sql`, Run. (It already includes migrations 002 to 012.)
- [ ] Already have a database? Run only the files you have not run, each in its own query: `010_billing_push_retention.sql`, `011_reserved_slugs.sql`, `012_bachs_expiry_beta_cap.sql`.
- [ ] Authentication, URL Configuration: Site URL is your live address, add `https://YOUR-SITE/app` and `https://YOUR-SITE/admin` as redirect URLs.
- [ ] Make yourself admin (section 4): sign up in `/app`, then run the `platform_admins` SQL with your email.

**B. Website keys (GitHub, then Cloudflare Pages)**
- [ ] Copy `public/config.example.js` to `public/config.js`, paste your Supabase **Project URL** and **anon public** key. Never paste the service_role key here.
- [ ] Push to GitHub (section 6). Cloudflare Pages deploys by itself. Build command empty, output directory `public`.

**C. Cloudflare Pages, Settings, Variables and Secrets** (then Retry deployment)

| Name | Where it comes from | Needed for |
| --- | --- | --- |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | Supabase, Project Settings, API | everything server-side |
| `SUPABASE_SERVICE_ROLE_KEY` (secret) | same page | security log, push, billing, cleanup |
| `TURN_KEY_ID`, `TURN_KEY_API_TOKEN` (secret) | Cloudflare, Realtime, TURN | calls on mobile networks |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (secret) | run `node scripts/gen-vapid.mjs` | ringing a locked phone |
| `WHOP_WEBHOOK_SECRET` (secret) | Whop, Developer, Webhooks | Whop plans switch on |
| `BACHS_API_KEY` (secret), `BACHS_WEBHOOK_SECRET` (secret) | Bachs, Developer Portal | pay with Bachs |
| `CRON_SECRET` (secret) | any long random text | nightly cleanup |
| `ANTHROPIC_API_KEY` (optional) | Anthropic | AI helper for agents |

**D. Outside services**
- [ ] Whop: Developer, Webhooks, add `https://YOUR-SITE/api/whop-webhook`, events `membership.activated` and `membership.deactivated`.
- [ ] Bachs: Developer Portal, Webhook, add `https://YOUR-SITE/api/bachs-webhook`, event `collection.succeeded`. Start with a sandbox key.
- [ ] GitHub, Settings, Secrets and variables, Actions: add `SITE_URL` (your site) and `CRON_SECRET` (same as Cloudflare), plus `SUPABASE_URL` and `SUPABASE_ANON_KEY` for the keep-alive.
- [ ] Cloudflare dashboard protections from the Security section below (rate limit `/api/ice`, Bot Fight Mode).

**E. Test before inviting anyone** (section 7 has the full list)
- [ ] Two phones: call, answer, talk both ways, lock one phone for 10 seconds and come back. You should see a yellow notice on the other phone while it is away, and sound returns when it is back.
- [ ] Open `/app` on an older phone: the menu button (three lines, top left) must open the menu.
- [ ] Buy Starter on Whop (or a Bachs sandbox payment) with the owner's email. The plan switches within a minute.
- [ ] Admin: `/admin` opens, Businesses, Settings (Beta limit), Security all load.

**What changed in this version:** calls recover when someone leaves the screen (see "Leaving the screen" below), the menu works on older phones, and the caller screen is simpler. Nothing else was removed.

## Leaving the screen during a call
Phones switch the microphone off while a page is hidden or the screen is locked. A website cannot stop that, so freecall now does three things. It keeps the screen awake during a call. It tells the other person with a yellow notice ("they switched away, you cannot hear them, sound returns when they come back"). And when the person returns it gets a fresh microphone and restarts the sound by itself. For the most reliable calls, agents should keep freecall open on screen. A locked phone can still ring (push alerts), but to talk the agent should open the app and stay on it.

## Contents

1. [How it is built](#1-how-it-is-built)
2. [Features](#2-features)
3. [Set up from scratch](#3-set-up-from-scratch)
4. [Admin panel and multi-tenant management](#4-admin-panel-and-multi-tenant-management)
5. [Sign-in and password reset](#5-sign-in-and-password-reset)
6. [Update the live site (PowerShell and Git)](#6-update-the-live-site-powershell-and-git)
7. [First test on two real phones](#7-first-test-on-two-real-phones)
8. [Free limits and known gaps](#8-free-limits-and-known-gaps)
9. [Project layout](#9-project-layout)
10. [Roadmap](#10-roadmap)
11. [Plans, billing, alerts and cleanup](#11-plans-billing-whop-locked-phone-alerts-and-recording-cleanup-migration-010)

---

## 1. How it is built

| Piece | Free platform | What it does |
| --- | --- | --- |
| Website and app | Cloudflare Pages | Hosts the pages and the small `/api/ice` function |
| Database, login, realtime, storage | Supabase (free plan) | Accounts, calls, queue, recordings, voice notes |
| Call relay (TURN) | Cloudflare Realtime TURN | Connects calls that cannot connect directly |
| Code and keep-alive | GitHub | Stores the code and pings Supabase so it does not pause |

Voice goes directly between the customer's browser and the agent's browser (WebRTC), so there is no call server to pay for.

## 2. Features

**For callers**
- Call page at `freecall.ng/<link-name>` with consent, microphone check, queue position and rating
- Voice note, text message or callback request when the business is closed or busy

**For businesses (`/app`)**
- Business sign-up, call link, QR code and tagged links (Instagram, WhatsApp, flyers)
- Agent status (Available or Away), ringing, Answer, mute, notes
- Queue: first come, first served. Every available agent rings and the first to answer wins
- Recording of both sides, only when the caller agrees. Playback and delete for owners and admins
- History, 30-day reports and CSV export
- Team invites (agent or admin), business hours, time zone, greeting
- Website button: one line of code (`public/widget.js`)

**For you, the platform owner (`/admin`)**
- Overview, role summary and 14-day chart
- **Onboard new businesses** with an owner or a one-time owner code
- **Assign, move and change roles** (owner, admin, agent) for any user
- Invite codes for any business, rename, plan, suspend, private notes, delete
- Search users, filter by role, block, unblock, delete
- Edit plan definitions, post an announcement banner, pause new sign-ups
- Early access list (waitlist) with WhatsApp, call and email links and CSV export
- Add or remove other platform admins, full activity log, CSV exports

**Sign-in:** email and password, create account (with terms tick), show password, forgot password, set new password, resend confirmation email, change password and name in the app, optional Google sign-in.

**Early access list:** a form on the home page saves business details into Supabase. Visitors cannot read the list; you read it in `/admin` under **Waitlist**. If you pause new sign-ups, the home page switches to the waitlist automatically.

## 3. Set up from scratch

About 40 minutes.

### Step 1. Supabase (database and login)

1. Create a free account at supabase.com and a **New project**. Choose the region closest to your users and save the database password.
2. Open **SQL Editor > New query**, paste the whole of `supabase/freecall-supabase-setup.sql` and click **Run**. That one file contains every migration (`schema.sql` through `010`) in order. It is safe to run again.
   - Already have an older database? Run only the numbered files you have not run yet, each in its own new query.
3. Open **Authentication > Sign In / Providers > Email**. For the first test, turn **off** "Confirm email" (the free plan sends only a few confirmation emails per hour, which would block sign-ups).
4. Open **Project Settings > API** and copy the **Project URL** and the **anon public** key.
5. Edit `public/config.js` and paste both values. The anon key is meant to be public. **Never paste the `service_role` key anywhere.**

### Step 2. Cloudflare TURN key (helps calls connect on mobile networks)

1. In Cloudflare open **Realtime > TURN Server** and **Create** a TURN key.
2. Copy the **Key ID** and the **API token**. You will paste them into Pages in Step 4.

Without them, calls still work on many networks using free STUN, but some phone networks will fail. Do this before inviting customers.

### Step 3. Push the code to GitHub

```powershell
git init
git add .
git commit -m "freecall.ng"
git branch -M main
git remote add origin https://github.com/YOUR-USER/freecall-ng.git
git push -u origin main
```

Already have a repo and want to replace what is on it? See [section 6](#6-update-the-live-site-powershell-and-git).

### Step 4. Cloudflare Pages (goes live)

1. In Cloudflare open **Workers and Pages > Create > Pages > Connect to Git** and choose the repo.
2. Build settings: **Framework preset: None. Build command: empty. Build output directory: `public`.**
3. After the first deploy open **Settings > Variables and Secrets** and add:
   - `TURN_KEY_ID` = your TURN Key ID
   - `TURN_KEY_API_TOKEN` = your TURN API token (mark it as a secret)
4. Redeploy (**Deployments > Retry**). Your site is live at `https://YOUR-PROJECT.pages.dev`.
5. When you buy the domain, add `freecall.ng` under **Custom domains**. No code change is needed.

### Step 5. Keep Supabase awake

A free Supabase project pauses after about a week idle. In GitHub open **Settings > Secrets and variables > Actions** and add `SUPABASE_URL` and `SUPABASE_ANON_KEY`. The workflow in `.github/workflows/keepalive.yml` pings your project every 3 days.

## 4. Admin panel and multi-tenant management

Only people listed in the `platform_admins` table can open `/admin`.

### Become the first admin

1. Sign up in the app at `/app` with your own email (you can skip creating a business).
2. In Supabase **SQL Editor > New query**, run this with YOUR email:

```sql
insert into public.platform_admins(user_id)
select id from auth.users where email = 'you@example.com';
```

3. Open `/admin` and sign in. Add more admins later from the **Admins** tab.

### Onboard a client business

1. `/admin` > **Businesses** > **+ Onboard a business**.
2. Enter the business name, link name, plan and (optionally) the owner's email.
3. **Owner already has an account** and is not in a business: they become the owner immediately.
4. **Owner has no account:** you get a one-time **owner code** and a ready-made message (copy it or share on WhatsApp). The client opens `/app`, creates an account, chooses **Join a team**, enters the code and becomes the owner.

### Assign people and roles

| Task | Where |
| --- | --- |
| Change someone's role | Businesses > **Manage** > Team and roles > role drop-down |
| Add an existing user to a business | Businesses > Manage > **Add someone who already has an account** |
| Add someone with no account yet | Businesses > Manage > **Create invite code** (pick the role), then send the code |
| Move a user to another business | Users > **Assign** or **Move / role** |
| Make someone the owner | Pick **Owner** in the role drop-down (the old owner becomes an admin) |

Rules the database enforces:
- A person belongs to one business at a time. Tick "Move them" to change it.
- Every business keeps exactly one owner.
- The owner cannot be removed until someone else is made owner.

### Other admin notes

- Blocking a user stops new sign-ins. An already signed-in session can last up to an hour.
- Deleting a business does not delete its recording and voice files. Remove those in Supabase Storage if needed.
- The admin panel only works through database functions that check admin rights, so a normal user cannot call them.

## 5. Sign-in and password reset

Sign-in, account creation and password reset all work from `/app`. For the emails to work:

1. In Supabase open **Authentication > URL Configuration**. Set **Site URL** to your live address (for example `https://freecall.pages.dev`, later `https://freecall.ng`). Under **Redirect URLs** add `https://YOUR-SITE/app` and `https://YOUR-SITE/admin`. Without this, reset and confirmation links will not bring people back to the right page.
2. Supabase's built-in email sender is for testing only and is heavily limited. Before real customers, connect your own email service (the free Resend plan works once your domain is verified).
3. With your own email service connected, turn **Confirm email** back on if you want new users to verify their address.

**Optional: Google sign-in**

1. In Google Cloud Console create an OAuth client (type: Web application). Add the redirect address shown in Supabase under **Authentication > Sign In / Providers > Google** (it ends in `/auth/v1/callback`).
2. Paste the Google Client ID and Client Secret into that Supabase page and switch it on.
3. In `public/config.js` set `GOOGLE_LOGIN: true`, then commit and push.

## 6. Update the live site (PowerShell and Git)

Cloudflare Pages redeploys by itself on every push to `main`. Database changes in `supabase/` are **not** deployed by Git. Paste the new `.sql` file into the Supabase SQL Editor and click **Run**.

### Normal update

```powershell
cd C:\path\to\freecall-ng
git status
git add .
git commit -m "describe the change"
git push
```

### Git says "behind" or "rejected" (for example you edited a file on github.com)

Bring GitHub's changes in first, then push:

```powershell
git pull --no-rebase origin main
git push
```

### Overwrite GitHub with this version (your local copy wins)

Use this when you want GitHub to match this folder exactly, including the README, and you do not need what is on GitHub now. The old commits stay in Git history, so nothing is permanently lost.

1. Unzip the new version and **keep your real `public/config.js`** (the one with your Supabase URL and anon key). Copy the new files into your existing project folder, skipping `config.js`:

```powershell
robocopy "$HOME\Downloads\freecall-ng-updated\freecall-ng" "C:\path\to\freecall-ng" /E /XF config.js /XD .git
```

2. Check the keys are still there. This should print nothing:

```powershell
cd C:\path\to\freecall-ng
Select-String -Path .\public\config.js -Pattern "YOUR-PROJECT|YOUR-ANON"
```

3. Commit and force the push:

```powershell
git add -A
git commit -m "Admin: onboard businesses, assign users and roles"
git push --force-with-lease origin main
```

If `--force-with-lease` is refused because your computer has not seen GitHub's latest commit, run `git fetch origin` and repeat the push, or use `git push --force origin main`.

The branch might be called `master` instead of `main`. Check with `git branch --show-current` and use that name.

### Folder is not a Git repo yet

```powershell
cd C:\path\to\freecall-ng
git init
git add -A
git commit -m "freecall.ng"
git branch -M main
git remote add origin https://github.com/YOUR-USER/freecall-ng.git
git push --force-with-lease -u origin main
```

If you get "remote origin already exists", skip the `git remote add` line.

### Copy a SQL file to the clipboard

```powershell
Get-Content .\supabase\004_admin_tenants.sql | Set-Clipboard
```

## 7. First test on two real phones

1. **Phone A:** open `/app`, create an account, create your business (for example `testshop`), set status to **Available**.
2. **Phone B** on mobile data (not Wi-Fi): open `/testshop`, tap **Call free**, allow the microphone.
3. Phone A should ring. Tap **Answer**. Talk both ways. End the call from either side.
4. Repeat with recording allowed. Check **History** and play the recording.
5. Close the customer page while waiting. The waiting caller should disappear from Phone A within about 30 seconds.
6. Make Phone A **Away** and call again. Leave a voice note. Check **Messages**.
7. Open **Share and settings**, copy the website snippet into a test HTML page and try the button.
8. In `/admin`, onboard a business, then join it with a second email using the owner code.
9. Locked phone: on Phone A tap **Turn on alerts**, lock the screen, call from Phone B. Phone A should show "Incoming call". Tap it and answer.
10. On a Free business try to add a second team member. It should refuse and say to upgrade.
11. Buy Starter on Whop with the owner's email (use a test checkout). Within a minute Account should show Starter, and a second member can join.

## 8. Free limits and known gaps

**Free limits** (check each provider for current numbers)
- Supabase free plan: 500 MB database, 1 GB file storage (about 4,000 minutes of recordings), 5 GB bandwidth a month and 200 concurrent realtime connections. Plan on roughly 30 to 60 calls at the same moment.
- Cloudflare Realtime TURN: first 1,000 GB a month free.
- Cloudflare Pages and Functions have their own free request limits.
- When you get paying customers, upgrade Supabase to Pro first. It removes pausing and raises every limit.

**Not built yet (be honest with customers)**
- **Locked-phone ringing needs setup and a phone that allows it.** The agent turns on alerts once in the app (Live tab). On iPhone the app must be added to the Home Screen first. Phones can still delay a push in battery-saver mode, so the open app stays the most reliable way to ring.
- **Call minutes are shown but not blocked.** The Account tab shows minutes used against the plan. Calls are never cut off. Team size limits and recording retention are enforced.
- No calls to normal phone numbers, no IVR menu, no transcription.
- Spam protection is basic (per-device limit and queue cap). Add CAPTCHA before heavy promotion.
- Payments are monthly plans on Whop. A buyer must pay with the same email as their freecall.ng account (see section 11).
- The call flow still needs a live test on real phones. The code was checked for syntax and the push and billing functions were tested with simulated requests, but nobody has made a real call through this version. Do section 7 before inviting customers.

## 9. Project layout

```
public/                          the website (Cloudflare Pages serves this folder)
  index.html                     home page and early access form
  app.html                       business and agent app (/app)
  admin.html                     platform admin panel (/admin)
  call.html                      customer call page (served at /<link-name>)
  widget.js                      website call button
  config.js                      your Supabase URL and anon key
  sw.js                          service worker: installable app and locked-phone alerts
  js/                            app.js, admin.js, auth.js, call.js, home.js, rtc.js, lib.js
  css/styles.css                 shared design (danfo yellow and road black)
functions/                       Cloudflare Pages functions
  api/ice.js                     gives the browser TURN credentials
  api/push.js                    wakes agents' phones for a waiting caller
  api/whop-webhook.js            sets the plan when a Whop plan is bought or ends
  api/purge.js                   deletes recordings past their plan's retention
  [slug].js                      serves the call page at freecall.ng/<link-name>
supabase/
  schema.sql                     database, security rules, storage
  002_admin_and_auth.sql         admin, settings, plans, suspend, profile
  003_waitlist.sql               early access list and admin access to it
  004_admin_tenants.sql          onboard businesses, assign users, roles, invites
  010_billing_push_retention.sql plan limits, billing, push, retention, column permissions
  freecall-supabase-setup.sql    every migration in one file, for a new project
scripts/gen-vapid.mjs            makes the push keys
.github/workflows/keepalive.yml  keeps the free Supabase project awake
```

## 10. Roadmap

1. Real-phone test and fixes from section 7.
2. CAPTCHA on the call page (Cloudflare Turnstile is free).
3. Fill in `privacy.html` and `terms.html` and have a Nigerian data-protection lawyer review them.
4. Enforce call minutes (soft warning, then a pause) once real usage numbers exist.
5. Upgrade Supabase to Pro once you have paying customers.

## 11. Plans, billing (Whop), locked-phone alerts and recording cleanup (migration 010)

Also run `supabase/011_reserved_slugs.sql` and `supabase/012_bachs_expiry_beta_cap.sql` (blocks page names such as `pricing` from being used as call links). See `ONBOARDING.md` for how to onboard each kind of customer.

Run `supabase/010_billing_push_retention.sql` in the Supabase SQL Editor (it is already inside `freecall-supabase-setup.sql` for new projects).

**Plans** (enforced by the database)

| Plan | Price | Team members | Minutes a month (shown, not blocked) | Recordings kept |
| --- | --- | --- | --- | --- |
| Free | $0 | 1 | 500 | 7 days |
| Starter | $5 | 3 | 3,000 | 30 days |
| Growth | $15 | 10 | 15,000 | 90 days |
| Business | $39 | 30 | 60,000 | 365 days |

Edit the numbers in Admin, Plans. The owner sees usage and upgrade buttons in the app under Account.

**Whop billing**
1. The three plans are already created on Whop (product "freecall.ng Business Line"). The checkout links are built into `public/js/app.js` and can be overridden with `PLAN_LINKS` in `config.js`.
2. In the Whop dashboard open Developer, Webhooks, create a webhook to `https://YOUR-SITE/api/whop-webhook` with the events `membership.activated` and `membership.deactivated`. Copy its signing secret.
3. In Cloudflare Pages add `WHOP_WEBHOOK_SECRET` (secret), plus `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` if not added already. Optional: `WHOP_API_KEY` so the function can look up the buyer's email when an event does not include it.
4. A buyer who pays with the same email as their freecall.ng account gets the plan on their business within seconds. When the Whop membership ends, the business returns to Free. If no account matches the email, nothing changes and the webhook log shows the reason. Fix it in Admin, Businesses by setting the plan by hand.
5. If you later add another product to the same Whop business, its events are ignored.
6. Test with a Whop test or 100%-off checkout before announcing prices.

**Pay with Bachs (second payment method, migration 012)**
Customers can also pay 30 days at a time with Bachs (bank transfer, card, mobile money). Whop stays the monthly subscription option.
1. In the Bachs dashboard open Developer Portal, API keys, and create a secret key. Start with a **sandbox** key (`sk_sandbox_...`). Give it the Create and charge payments, and Read payments scopes. Production keys only work after Bachs verifies your account.
2. In Developer Portal, Webhook, Add destination: URL `https://YOUR-SITE/api/bachs-webhook`, subscribe to `collection.succeeded`. Copy its signing secret.
3. In Cloudflare Pages add `BACHS_API_KEY` (secret), `BACHS_WEBHOOK_SECRET` (secret) and, if not set already, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`. Redeploy.
4. Run `supabase/012_bachs_expiry_beta_cap.sql` in Supabase.
5. Test in the sandbox: Account, tap a plan under "pay with Bachs", complete the sandbox payment, and the plan switches on within a minute. When it works, swap in the live key.
6. Each payment adds 30 days. Paying again extends it. The nightly job (`/api/purge`) returns plans that ran out to Free. Admins can set an end date by hand under Businesses, Manage, "Set plan end date".
7. Amounts are set on the server from the plans table. If a USD payment is lower than the plan price it is ignored.

**Beta limit.** Admin, Settings, Beta limit caps the number of businesses. See `SCALING.md` for real limits and what it takes to grow.

**Locked-phone alerts (Web Push)**
1. Run `node scripts/gen-vapid.mjs`. Add `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (secret) to Cloudflare Pages. Optional `VAPID_SUBJECT` (for example `mailto:you@yourdomain`).
2. Redeploy. Agents open the app, go to Live and tap **Turn on alerts** (or set status to Available).
3. When a caller starts waiting, the page calls `/api/push`, which wakes every subscribed phone of that business once per call. The notice only says "Incoming call". Tapping it opens the app, where the call rings and can be answered.

**Automatic recording cleanup**
1. Add `CRON_SECRET` (any long random text) to Cloudflare Pages.
2. Add `SITE_URL` and the same `CRON_SECRET` to GitHub repository secrets. The workflow `.github/workflows/purge-recordings.yml` runs every night and deletes recordings older than the plan allows, files and links both.

**Security fix included in 010.** Before this migration a business owner could change their own plan or suspension straight through the database API. Updates are now limited to the settings the app screen edits.

---

## Website pages and company details

The public site is operated by **Fecund Integrated Technology Limited**. Pages: `index` (home), `pricing`, `how-to-use`, `about`, `contact`, `security`, `privacy`, `terms`, `acceptable-use`, `404`. Shared styles are in `public/css/site.css` (home and inner pages) and `public/css/pages.css` (inner pages only). The agent app, caller page and admin still use `public/css/styles.css`.

Before launch, search the `public` folder for `[` square brackets and fill in: `[CAC RC NUMBER]`, `[REGISTERED OFFICE ADDRESS]` and the default retention period in the privacy notice. Have a Nigerian lawyer review `privacy.html`, `terms.html` and `acceptable-use.html`.

New page names are reserved so businesses cannot take them as link names. After pulling this update, run `supabase/freecall-supabase-setup.sql` again in the Supabase SQL Editor (it is safe to re-run) so the database reserves them too.

## Guided support, screen view and AI (migration 008)

Run `supabase/008_assist_records.sql` after 007. Then, in Cloudflare Pages (Settings, Variables and Secrets):

- **TURN relay (recommended).** Add `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` from Cloudflare (Realtime, TURN). Without them, callers on some mobile networks cannot connect or may have no sound. Admin, Settings shows a live check.
- **AI helper (optional).** Add `ANTHROPIC_API_KEY` (optionally `AI_MODEL`), or add a Workers AI binding named `AI`. Also add `SUPABASE_URL` and `SUPABASE_ANON_KEY` so only signed-in team members can use it. Without these the AI buttons are simply hidden.
- Test the relay: add `?relay=1` to the caller link and the agent app link. If sound works both ways, TURN is working.

Screen view is view only. The caller sends video; the agent can only watch. Phone browsers cannot share a screen, so phone callers send a screenshot or photo instead. Nothing from the screen is recorded.

## Security (migration 009)

Run `supabase/009_security.sql` after 008. It adds a tamper-evident, hash-chained security log, rate limits tied to the caller's network address, a blocklist, optional two-step sign-in for admins, and size limits on public inputs. Open **Admin, Security** to watch where attacks come from.

**Cloudflare Pages variables** (Settings, Variables and Secrets). The site works without them, but threat logging and blocking stay off:
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (a secret. It must live only here. Never in `config.js`, never in git.)
- Optional `CSP_MODE=report` switches the content policy to report-only if you ever need to debug a blocked resource.

**Cloudflare dashboard** (these protect the whole site and cost nothing on the free plan):
1. Security, WAF, Rate limiting rule: path `/api/ice`, 20 requests per 10 seconds per IP, action Block for 10 minutes. (Protects your TURN credits.)
2. Security, WAF, Custom rule: `(http.request.uri.path contains "/admin" and ip.geoip.country ne "NG")` then Managed Challenge. Add your other countries.
3. Security, Settings: Bot Fight Mode on, Security Level Medium or higher, Browser Integrity Check on.
4. SSL/TLS: Full (strict), Always Use HTTPS, Minimum TLS 1.2, enable DNSSEC.
5. Turn on Cloudflare Turnstile if you see sign-up spam, and enable it in Supabase (Authentication, Attack Protection).

**Supabase dashboard**:
1. Authentication, Multi-Factor: TOTP enabled. Then in Admin, Security, set up your authenticator and press "Require two-step for admins".
2. Authentication, Providers, Email: confirm email on, minimum password length 12 or more, leaked-password protection on (Pro plan).
3. Authentication, URL Configuration: set Site URL to your domain and list only your real redirect URLs.
4. Authentication, Attack Protection: CAPTCHA on, and keep the default rate limits.
5. Project Settings, API: if the service_role key was ever shown anywhere public, rotate it. Turn on backups (point-in-time recovery on a paid plan).
6. Database, Network Restrictions (paid plans): allow only the addresses you need for direct database access.

**Change the admin passwords now.** An old password may have been shared in chat or email. In the Supabase SQL Editor, using your own long password:

```sql
update auth.users set encrypted_password = extensions.crypt('PUT-A-LONG-NEW-PASSWORD-HERE', extensions.gen_salt('bf'))
where email in ('fecundintegrated@gmail.com', 'fecundcollection@gmail.com');
delete from auth.sessions where user_id in (select id from auth.users where email in ('fecundintegrated@gmail.com', 'fecundcollection@gmail.com'));
```

Do not save that statement with the password in it.

**What the log proves.** Each security entry stores a SHA-256 hash of the one before it. Rows cannot be changed or deleted through the app. Someone with full database owner access could still edit rows, but the chain would then fail the "Verify now" check, and the saved fingerprint from Admin, Security would no longer match. This is tamper evidence, not a blockchain.
