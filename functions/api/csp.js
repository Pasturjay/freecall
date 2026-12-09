// POST /api/csp  Browsers send a report here when the page tries to load something the security policy forbids.
// That can be an injected script (an attack) or a harmless browser extension, so extension noise is dropped.
import { secEnabled, logEvent } from '../_lib/sec.js';

export async function onRequestPost({ request, env }) {
  if (!secEnabled(env)) return new Response(null, { status: 204 });
  try {
    const t = await request.text(); if (t.length > 8000) return new Response(null, { status: 204 });
    const j = JSON.parse(t);
    const r = (j['csp-report'] || (Array.isArray(j) && j[0] && j[0].body) || j.body || {});
    const blocked = String(r['blocked-uri'] || r.blockedURL || r.blockedUri || '').slice(0, 120);
    if (/^(chrome|moz|safari|edge)-extension|^webkit-masked-url|^about:|^resource:/i.test(blocked)) return new Response(null, { status: 204 });
    await logEvent(env, request, 'csp.violation', {
      blocked: blocked || 'inline', directive: String(r['effective-directive'] || r['violated-directive'] || r.effectiveDirective || '').slice(0, 40),
      page: String(r['document-uri'] || r.documentURL || '').replace(/[?#].*$/, '').slice(0, 100),
    });
  } catch { /* ignore */ }
  return new Response(null, { status: 204 });
}
