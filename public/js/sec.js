// Tells the server about security-relevant things the browser sees (failed sign-ins, admin sign-ins).
// Never sends passwords. Fails silently: reporting must never get in the way of the person using the site.
import { sb } from './lib.js';
export async function report(kind, extra = {}) {
  try {
    const headers = { 'content-type': 'application/json' };
    if (kind.startsWith('admin.')) { const { data } = await sb.auth.getSession(); if (data.session) headers.authorization = 'Bearer ' + data.session.access_token; }
    fetch('/api/sec', { method: 'POST', keepalive: true, headers, body: JSON.stringify({ kind, ...extra }) }).catch(() => {});
  } catch { /* ignore */ }
}
