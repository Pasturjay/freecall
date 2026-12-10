// POST /api/bachs-checkout {plan}  Creates a Bachs hosted checkout for the signed-in business owner and returns its URL.
// Needs in Cloudflare Pages: BACHS_API_KEY (secret, sk_sandbox_... to test, sk_live_... for real money),
// SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY. Optional BACHS_API_BASE.
// The price is read from the plans table on the server. The browser never sends an amount.
import { userFromToken } from '../_lib/sec.js';
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const sbh = (env) => ({ apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY, 'content-type': 'application/json' });

export async function onRequestGet({ env }) { return json({ enabled: !!(env.BACHS_API_KEY && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && env.SUPABASE_ANON_KEY) }); }

export async function onRequestPost({ request, env }) {
  if (!env.BACHS_API_KEY || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: 'Pay with Bachs is not switched on yet.' }, 503);
  if (request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'forbidden' }, 403);
  const user = await userFromToken(env, request.headers.get('authorization'));
  if (!user) return json({ error: 'Please sign in again.' }, 401);
  let b; try { b = JSON.parse(await request.text()); } catch { return json({ error: 'bad request' }, 400); }
  const plan = String((b && b.plan) || '');
  if (!/^[a-z]{3,20}$/.test(plan)) return json({ error: 'bad plan' }, 400);

  const biz = await (await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/owner_business`, { method: 'POST', headers: sbh(env), body: JSON.stringify({ p_user: user.id }) })).json().catch(() => null);
  if (!biz || typeof biz !== 'string') return json({ error: 'Only the business owner can buy a plan.' }, 403);
  const rows = await (await fetch(`${env.SUPABASE_URL}/rest/v1/plans?code=eq.${plan}&select=code,name,price_usd`, { headers: sbh(env) })).json().catch(() => []);
  const p = Array.isArray(rows) && rows[0];
  if (!p || !(Number(p.price_usd) > 0)) return json({ error: 'That plan cannot be bought.' }, 400);

  const base = env.BACHS_API_BASE || (String(env.BACHS_API_KEY).startsWith('sk_sandbox_') ? 'https://sandbox-api.bachs.io' : 'https://api.bachs.io');
  const origin = new URL(request.url).origin;
  const reference = `fc-${biz.replace(/-/g, '').slice(0, 12)}-${plan}-${Date.now().toString(36)}`;
  const r = await fetch(base + '/v1/checkout-sessions', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + env.BACHS_API_KEY, 'content-type': 'application/json', 'idempotency-key': reference },
    body: JSON.stringify({
      pricing: { currency: 'USD', amount: Number(p.price_usd).toFixed(2) },
      customer: { email: user.email },
      reference,
      metadata: { business_id: biz, plan, days: '30', product: 'freecall' },
      success_url: origin + '/app?paid=1',
      cancel_url: origin + '/app',
    }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.checkout_url) return json({ error: 'Bachs could not start the payment. Try again in a moment.' }, 502);
  return json({ url: d.checkout_url });
}
