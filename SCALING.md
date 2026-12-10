# Beta limits and scaling

Be honest with yourself and your customers: this build is ready for a **beta of hundreds of businesses and a few hundred calls at once**. It is not ready for "millions of users at the same time" until the steps below are done. Nothing in code can promise that.

## What already scales well
- **Voice and screen view travel directly between the two phones** (WebRTC). Your servers do not carry the audio, so cost and load do not grow with call minutes.
- Cloudflare Pages serves the pages and small functions from the edge worldwide.
- Calls, queue and reports are indexed (migration 012) and the nightly job keeps storage down.

## What limits you (the real numbers to watch)
| Limit | Free | What to do |
| --- | --- | --- |
| Supabase Realtime connections (every open caller page, agent app and waiting caller holds one) | about 200 | Upgrade Supabase to Pro first. Higher tiers raise it into the thousands. Raise it further by contacting Supabase. |
| Supabase database size and CPU | 500 MB, small shared CPU | Upgrade to Pro, then a bigger compute size when CPU stays above 70 percent. |
| Recording storage | 1 GB | Pro gives 100 GB. Retention is automatic per plan. |
| Cloudflare Pages Functions | 100,000 requests a day on the free plan | Workers Paid is $5 a month for 10 million requests. |
| TURN relay (Cloudflare Realtime) | 1,000 GB a month free | Watch usage. Relay is only used when two phones cannot connect directly. |
| Calls waiting per business | 25 (set in the database) | Raise it only if the business has agents to answer. |

## Beta controls already in the product
- **Beta limit** (Admin, Settings): the maximum number of businesses. Default 1,000. New sign-ups are refused with a friendly message when it is full. Raise it as your plan allows.
- **Pause sign-ups** (Admin, Settings).
- Per-person and per-network call rate limits (migration 009) and a blocklist (Admin, Security).
- Plan limits: team size is enforced; recordings are deleted by plan; minutes are shown, not cut off.

## Path to "multi-million" (in order)
1. Supabase Pro, then Team, then a larger compute. Add read replicas for reports.
2. Move caller waiting-room presence off Realtime for very busy lines (a small queue service on Cloudflare Durable Objects).
3. Put the call page and widget behind a CDN with a long cache (already on Cloudflare).
4. Load-test with 500, then 2,000 simultaneous callers before each step up. Do not announce a size you have not tested.
5. Add Cloudflare Turnstile on the call page before heavy promotion.

## Phone screen sharing and screenshot blocking (not possible in a website)
- **Phone browsers cannot share their screen** (iPhone and Android Chrome do not offer it). Callers on phones send a screenshot or photo instead, which already works. Real phone screen sharing needs a native app.
- **A website cannot block screenshots or screen recording.** Only a native app can (Android FLAG_SECURE, iOS capture detection). What this product does instead: screen view is view-only, nothing from the screen is recorded by freecall, and the caller is told before it starts.
