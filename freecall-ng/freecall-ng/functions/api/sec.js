// POST /api/sec  Records security events reported by the website itself: failed sign-ins, admin sign-ins and denied admin attempts.
// GET  /api/sec  Says whether threat logging is switched on (used by Admin, Settings).
import { secEnabled, logEvent, userFromToken, sameOrigin } from '../_lib/sec.js';
const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
const out = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers });
const OPEN = new Set(['auth.fail']);
const SIGNED = new Set(['admin.login', 'admin.denied']);

export async function onRequestGet({ env }) { return out({ enabled: secEnabled(env), tokens: !!env.SUPABASE_ANON_KEY }); }

export async function onRequestPost({ request, env }) {
  if (!sameOrigin(request)) return out({ error: 'forbidden' }, 403);
  if (!secEnabled(env)) return new Response(null, { status: 204 });
  let b; try { const t = await request.text(); if (t.length > 2000) return out({ error: 'too large' }, 413); b = JSON.parse(t); } catch { return out({ error: 'bad request' }, 400); }
  const kind = String(b.kind || '');
  const detail = { where: String(b.where || '').slice(0, 30) };
  if (OPEN.has(kind)) {
    await logEvent(env, request, kind, detail, { target: String(b.target || '').slice(0, 160) });
  } else if (SIGNED.has(kind)) {
    const u = await userFromToken(env, request.headers.get('authorization'));
    if (!u) return out({ error: 'sign in again' }, 401);
    await logEvent(env, request, kind, detail, { actor: u.id });
  } else return out({ error: 'unknown event' }, 400);
  return new Response(null, { status: 204 });
}
