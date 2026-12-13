// Runs in front of every page and API on the site.
//  1. Blocks sources you blocked in Admin, Security, and (optionally) limits /admin to chosen countries.
//  2. Adds strict security headers to every response, including the call page that the widget embeds.
import { secEnabled, clientInfo, getConfig, ipHash, logEvent } from './_lib/sec.js';

const RESERVED = new Set(['app', 'admin', 'index', 'api', 'privacy', 'terms', 'widget', 'config', 'sw', 'manifest', 'favicon', 'robots', '404', 'help', 'status', 'static', 'assets', 'about', 'contact', 'security', 'acceptable-use', 'sitemap', 'vendor', 'pricing', 'how-to-use', 'for-teams', 'integrations', 'workspace', 'billing', 'blog', 'docs', 'support', 'login', 'www', 'call']);
// The call page is meant to be embedded on other people's websites by widget.js. Everything else must never be framed.
const isEmbeddable = (path) => {
  if (path === '/call' || path === '/call.html') return true;
  const m = /^\/([a-z0-9][a-z0-9-]{2,39})\/?$/i.exec(path);
  return !!m && !RESERVED.has(m[1].toLowerCase());
};

function csp(env, embeddable) {
  const sb = env.SUPABASE_URL ? new URL(env.SUPABASE_URL).origin : '';
  const ws = sb ? sb.replace('https://', 'wss://') : '';
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    `img-src 'self' data: blob: https://*.supabase.co ${sb}`.trim(),
    `media-src 'self' blob: data: https://*.supabase.co ${sb}`.trim(),
    `connect-src 'self' https://*.supabase.co wss://*.supabase.co ${sb} ${ws}`.trim(),
    "worker-src 'self'", "manifest-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'",
    embeddable ? 'frame-ancestors https:' : "frame-ancestors 'none'",
    'upgrade-insecure-requests',
    'report-uri /api/csp',
  ].join('; ');
}

function withHeaders(res, env, embeddable) {
  const h = new Headers(res.headers);
  const type = h.get('content-type') || '';
  h.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  h.set('Permissions-Policy', 'microphone=(self), display-capture=(self), camera=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()');
  h.set('Cross-Origin-Resource-Policy', 'cross-origin'); // widget.js must stay loadable from customers' sites
  if (/text\/html/i.test(type)) {
    h.set(env.CSP_MODE === 'report' ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy', csp(env, embeddable));
    if (!embeddable) { h.set('X-Frame-Options', 'DENY'); h.set('Cross-Origin-Opener-Policy', 'same-origin'); }
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

const blockedPage = () => new Response('<!doctype html><meta charset="utf-8"><title>Blocked</title><p style="font:16px system-ui;padding:2rem">This request was blocked.</p>', {
  status: 403, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});

export async function onRequest(ctx) {
  const { request, env } = ctx;
  const path = new URL(request.url).pathname;
  if (secEnabled(env)) {
    const cfg = await getConfig(env), c = clientInfo(request);
    if (cfg && c.ip) {
      const h = await ipHash(cfg.salt, c.ip);
      if (cfg.blocked.has(h)) { ctx.waitUntil(logEvent(env, request, 'blocked.request', { reason: 'blocklist', path: path.slice(0, 80) })); return blockedPage(); }
    }
    // Optional: only let chosen countries open the admin page. Set it in Admin, Security.
    if (cfg && cfg.adminCountries.length && /^\/admin(\/|\.html|$)/.test(path) && !cfg.adminCountries.includes(c.country || '')) {
      ctx.waitUntil(logEvent(env, request, 'blocked.request', { reason: 'country', path: path.slice(0, 80) }));
      return blockedPage();
    }
  }
  const res = await ctx.next();
  return withHeaders(res, env, isEmbeddable(path));
}
