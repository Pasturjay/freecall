// freecall.ng JavaScript SDK. Use on a server (Node 18+, Deno, Cloudflare Workers). Keep your API key secret.
//   import { Freecall } from './freecall-sdk.js';
//   const fc = new Freecall('fck_...');  const calls = await fc.calls({ limit: 20 });
export class Freecall {
  constructor(key, base = 'https://freecall-3ci.pages.dev') { this.key = key; this.base = base.replace(/\/$/, ''); }
  async _(path, init = {}) {
    const r = await fetch(this.base + '/api/v1/' + path, { ...init, headers: { authorization: 'Bearer ' + this.key, 'content-type': 'application/json' } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Request failed (' + r.status + ')');
    return j.data;
  }
  _q(o = {}) { const p = new URLSearchParams(); Object.entries(o).forEach(([k, v]) => v != null && p.set(k, v)); const s = p.toString(); return s ? '?' + s : ''; }
  calls(o) { return this._('calls' + this._q(o)); }
  messages(o) { return this._('messages' + this._q(o)); }
  customers(o) { return this._('customers' + this._q(o)); }
  usage() { return this._('usage'); }
  addFollowUp({ customer_id, text, due_at }) { return this._('followups', { method: 'POST', body: JSON.stringify({ customer_id, text, due_at }) }); }
}
