// Admin: two-step sign-in (authenticator app) and the Security tab (threat dashboard, blocklist, tamper check).
import { sb, $, $$, esc, toast } from './lib.js';

const flag = (cc) => (/^[A-Z]{2}$/.test(cc || '') ? String.fromCodePoint(...[...cc].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : '🏳️');
let names; try { names = new Intl.DisplayNames(['en'], { type: 'region' }); } catch { names = null; }
const cname = (cc) => { try { return (names && /^[A-Z]{2}$/.test(cc || '') && names.of(cc)) || (cc && cc !== '??' ? cc : 'Unknown'); } catch { return cc || 'Unknown'; } };
const KIND = {
  'rate.call': ['Call flooding', 'Too many call attempts from one network'],
  'rate.message': ['Message flooding', 'Too many voicemails or callback requests from one network'],
  'rate.waitlist': ['Waitlist spam', 'Too many sign-up form entries from one network'],
  'auth.fail': ['Failed sign-in', 'Wrong password or unknown account'],
  'admin.denied': ['Admin access attempt', 'A signed-in user without admin rights opened the admin page'],
  'admin.newgeo': ['Admin sign-in from a new country', 'An admin signed in from a country not seen before'],
  'admin.login': ['Admin sign-in', 'Successful admin sign-in'],
  'admin.action': ['Admin action', 'A change made in the admin panel'],
  'csp.violation': ['Blocked script or content', 'The browser refused something the site policy forbids. Could be an injected script'],
  'blocked.request': ['Blocked source tried to connect', 'A source you blocked, or a country outside your admin list'],
  'api.abuse': ['API abuse', 'Unusual use of an internal endpoint'],
};
const kname = (k) => (KIND[k] || [k])[0];
const sevPill = (s) => `<span class="pill ${s === 'high' || s === 'critical' ? 'stop' : s === 'medium' ? 'warn' : s === 'low' ? '' : 'go'}">${esc(s)}</span>`;
const ago = (iso) => { const s = Math.max(0, (Date.now() - new Date(iso)) / 1000); return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + 'm ago' : s < 86400 ? Math.floor(s / 3600) + 'h ago' : Math.floor(s / 86400) + 'd ago'; };
const brief = (d) => Object.entries(d || {}).filter(([k]) => k !== 'target').map(([k, v]) => `${esc(k)}: ${esc(String(v).slice(0, 60))}`).join(' · ');
const rpc = async (n, a) => { const { data, error } = await sb.rpc(n, a); if (error) { toast(error.message, 6000); throw error; } return data; };

// ---------------- Two-step sign-in ----------------
const shellHTML = (inner) => `<div class="top"><div class="wrap"><a class="logo" href="/">freecall.ng admin</a></div></div><div class="stripe"></div><div class="wrap panel" style="max-width:520px">${inner}</div>`;

export function renderChallenge(root, factorId, done) {
  root.innerHTML = shellHTML(`<h1 style="font-size:2rem">Two-step check</h1><p>Open your authenticator app and enter the 6-digit code for freecall.ng.</p>
    <label for="mc">6-digit code</label><input id="mc" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]*" style="font-size:1.6rem;letter-spacing:.3em;text-align:center">
    <p class="err" id="me" role="alert"></p><p><button class="btn dark" id="mg">Verify</button> <button class="btn ghost" id="mo">Sign out</button></p>`);
  const go = async () => {
    const code = $('#mc').value.replace(/\D/g, ''); if (code.length !== 6) { $('#me').textContent = 'Enter the 6 digits.'; return; }
    $('#mg').disabled = true;
    const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code });
    if (error) { $('#me').textContent = 'That code did not work. Try the newest one.'; $('#mg').disabled = false; $('#mc').select(); return; }
    done();
  };
  $('#mg').onclick = go; $('#mc').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  $('#mo').onclick = async () => { await sb.auth.signOut(); location.href = '/admin'; };
  $('#mc').focus();
}

export async function renderEnroll(root, done, forced) {
  const { data: f } = await sb.auth.mfa.listFactors();
  for (const x of (f && f.all) || []) if (x.status === 'unverified') await sb.auth.mfa.unenroll({ factorId: x.id }); // tidy abandoned set-ups
  const { data, error } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Admin ' + new Date().toISOString().slice(0, 16) });
  const inner = error
    ? `<h1 style="font-size:2rem">Could not start set-up</h1><p class="err">${esc(error.message)}</p><p class="muted">In Supabase, open Authentication, then Multi-Factor, and make sure TOTP is enabled.</p>`
    : `<h1 style="font-size:2rem">${forced ? 'Set up two-step sign-in' : 'Add an authenticator'}</h1>
      <p>${forced ? 'Admin access now needs a second step. ' : ''}Scan this code with Google Authenticator, Microsoft Authenticator, 1Password or Authy.</p>
      <div style="background:#fff;padding:12px;border-radius:14px;display:inline-block"><img alt="QR code to scan" src="${esc(data.totp.qr_code)}" width="200" height="200"></div>
      <p class="muted" style="margin:.6em 0">Cannot scan? Type this key into your app: <b style="word-break:break-all;user-select:all">${esc(data.totp.secret)}</b></p>
      <label for="ec">Then enter the 6-digit code it shows</label><input id="ec" inputmode="numeric" autocomplete="one-time-code" maxlength="6" style="font-size:1.4rem;letter-spacing:.3em;text-align:center">
      <p class="err" id="ee" role="alert"></p><p><button class="btn dark" id="eg">Turn on</button> ${forced ? '<button class="btn ghost" id="eo">Sign out</button>' : '<button class="btn ghost" id="ec2">Cancel</button>'}</p>`;
  root.innerHTML = forced || root.id === 'root' ? shellHTML(inner) : inner;
  if (error) return;
  $('#eg').onclick = async () => {
    const code = $('#ec').value.replace(/\D/g, ''); if (code.length !== 6) { $('#ee').textContent = 'Enter the 6 digits.'; return; }
    $('#eg').disabled = true;
    const { error: e2 } = await sb.auth.mfa.challengeAndVerify({ factorId: data.id, code });
    if (e2) { $('#ee').textContent = 'That code did not work. Check the time on your phone and try again.'; $('#eg').disabled = false; return; }
    toast('Two-step sign-in is on.'); done();
  };
  if ($('#eo')) $('#eo').onclick = async () => { await sb.auth.signOut(); location.href = '/admin'; };
  if ($('#ec2')) $('#ec2').onclick = () => done();
}

// Decides what happens right after an admin signs in. Returns true when it is fine to show the dashboard.
export async function mfaGate(root, done) {
  const [{ data: a }, st] = await Promise.all([sb.auth.mfa.getAuthenticatorAssuranceLevel(), sb.rpc('admin_mfa_state').then((r) => r.data)]);
  if (a && a.currentLevel === 'aal1' && a.nextLevel === 'aal2') {
    const { data: f } = await sb.auth.mfa.listFactors(); const fac = f && f.totp && f.totp.find((x) => x.status === 'verified');
    if (fac) { renderChallenge(root, fac.id, done); return false; }
  }
  if (st && st.required && !(a && a.currentLevel === 'aal2')) { await renderEnroll(root, done, true); return false; }
  return true;
}

// ---------------- The Security tab ----------------
let timer = null, hours = 24, sevFilter = '', verify = null;
export const stopSecurity = () => clearInterval(timer);

export async function securityTab(panel, isActive) {
  hours = hours || 24;
  const draw = async (first) => {
    if (!isActive()) return;
    const [o, ev, src, aal, fac, edge] = await Promise.all([
      rpc('admin_security_overview', { p_hours: hours }), rpc('admin_security_events', { p_hours: hours, p_kind: '', p_severity: sevFilter, p_limit: 80 }), rpc('admin_security_sources', { p_hours: hours }),
      sb.auth.mfa.getAuthenticatorAssuranceLevel().then((r) => r.data), sb.auth.mfa.listFactors().then((r) => r.data),
      fetch('/api/sec', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    if (!isActive()) return;
    const verified = ((fac && fac.totp) || []).filter((x) => x.status === 'verified'), isAal2 = aal && aal.currentLevel === 'aal2';
    const cmax = Math.max(1, ...o.by_country.map((c) => c.n)), hmax = Math.max(1, ...o.hourly.map((h) => h.n));
    panel.innerHTML = `
      <div class="livehead"><div><h2>Security</h2><span class="muted">Where attacks and abuse come from, and proof the log has not been tampered with.</span></div>
        <div class="row"><select id="sh" aria-label="Period" style="width:auto"><option value="24" ${hours === 24 ? 'selected' : ''}>Last 24 hours</option><option value="168" ${hours === 168 ? 'selected' : ''}>Last 7 days</option><option value="720" ${hours === 720 ? 'selected' : ''}>Last 30 days</option></select><span class="livepill"><i></i>Live</span></div></div>

      <div class="hero4"><div class="big4 ${o.high ? 'hot' : 'on'}"><small>High-severity events</small><b>${o.high}</b></div><div class="big4"><small>Threat events</small><b>${o.events}</b></div>
        <div class="big4"><small>Different sources</small><b>${o.sources}</b></div><div class="big4"><small>Countries</small><b>${o.countries}</b></div><div class="big4"><small>Blocked sources</small><b>${o.blocked_now}</b></div></div>

      <div class="grid2">
        <div class="glass"><h3>Where threats come from</h3><div class="lb">${o.by_country.map((c) => `<div><span>${flag(c.country)} <b>${esc(cname(c.country))}</b></span><em>${c.n} event${c.n === 1 ? '' : 's'} · ${c.sources} source${c.sources === 1 ? '' : 's'}${c.high ? ' · <b class="stat-bad">' + c.high + ' high</b>' : ''}</em><u><i style="width:${(c.n / cmax) * 100}%${c.high ? ';background:linear-gradient(90deg,#ff6b6b,#f5b800)' : ''}"></i></u></div>`).join('') || '<span class="muted">No threat events in this period. Good.</span>'}</div></div>
        <div class="glass"><h3>Types of attack</h3><div class="lb">${o.by_kind.map((k) => `<div><span><b>${esc(kname(k.kind))}</b></span><em>${k.n}${k.high ? ' · ' + k.high + ' high' : ''}</em><small class="muted" style="grid-column:1/-1">${esc((KIND[k.kind] || [0, ''])[1])}</small></div>`).join('') || '<span class="muted">Nothing detected.</span>'}</div>
          <h3 style="margin-top:16px">Networks</h3><div class="lb">${o.by_asn.map((a) => `<div><span>${esc(a.asn)}</span><em>${a.n}</em></div>`).join('') || '<span class="muted">None.</span>'}</div></div>
      </div>

      <div class="glass" style="margin-bottom:16px"><h3>Timeline</h3><div class="chart" role="img" aria-label="Threat events per hour">${o.hourly.map((h) => `<div class="col" title="${esc(new Date(h.t).toLocaleString())}: ${h.n} events, ${h.high} high"><i style="height:${(h.n / hmax) * 100}%${h.high ? ';background:#ff6b6b' : ''}"></i></div>`).join('')}</div></div>

      <div class="grid2">
        <div class="glass"><h3>Log integrity</h3>
          <p class="muted" style="margin:0 0 10px">Every entry is locked to the one before it with a SHA-256 hash, like links in a chain. If anyone alters or removes an old entry, the check below fails and shows where.</p>
          <div class="as-line ${verify ? (verify.ok ? 'ok' : 'bad') : ''}" id="vr">${verify ? (verify.ok ? `${verify.checked} entries verified. The log is intact.` : `Chain broken at entry #${verify.broken_at}. The log was altered.`) : `${o.log_size} entries. Not checked yet.`}</div>
          <div class="row" style="margin-top:10px"><button class="btn dark small" id="vb">Verify now</button></div>
          <p class="muted" style="margin:12px 0 4px;font-size:.85rem">Latest fingerprint. Save it somewhere outside this system (email it to yourself). If it ever stops matching your saved copy for the same entry count, history was changed.</p>
          <div class="codebox" style="word-break:break-all;font-size:.8rem" id="hd">${esc(o.head || 'No entries yet')}</div><div class="row" style="margin-top:6px"><button class="btn small ghost" id="hc">Copy fingerprint</button><small class="muted">${o.log_size} entries</small></div></div>
        <div class="glass"><h3>Protect admin access</h3>
          <div class="as-line ${verified.length ? 'ok' : 'bad'}">Authenticator app: ${verified.length ? verified.length + ' set up' : 'not set up'}</div>
          <div class="as-line ${o.mfa_required ? 'ok' : ''}">Require it for all admin access: ${o.mfa_required ? 'on' : 'off'}</div>
          <div class="row" style="margin-top:10px"><button class="btn small" id="mfa1">${verified.length ? 'Add another authenticator' : 'Set up authenticator'}</button>
            <button class="btn small dark" id="mfa2" ${isAal2 ? '' : 'disabled'}>${o.mfa_required ? 'Stop requiring' : 'Require two-step for admins'}</button></div>
          ${isAal2 ? '' : '<p class="muted" style="margin:8px 0 0;font-size:.85rem">To change these, first sign in with your authenticator code. This stops anyone with only a password from weakening your security.</p>'}
          <label for="cty" style="margin-top:12px">Only allow the admin page from these countries (optional)</label>
          <div class="row"><input id="cty" type="text" placeholder="NG, GB" value="${esc((o.admin_countries || []).join(', '))}" style="flex:1" ${isAal2 ? '' : 'disabled'}><button class="btn small" id="ctys" ${isAal2 ? '' : 'disabled'}>Save</button></div>
          <small class="muted">Two-letter codes, comma separated. Leave empty for no limit. If you travel, add that country first.</small>
          <div id="enrollbox"></div>
          <h4 style="margin:14px 0 6px">Recent admin sign-ins</h4><div class="lb">${o.admin_logins.map((l) => `<div><span>${flag(l.country)} ${esc(l.email || 'unknown')}</span><em>${esc(cname(l.country))} · ${esc(l.ip_mask || '')} · ${ago(l.at)}</em></div>`).join('') || '<span class="muted">None recorded yet.</span>'}</div></div>
      </div>

      <div class="glass" style="margin-bottom:16px"><h3>Sources</h3><div class="scroll"><table class="tbl"><thead><tr><th>Source</th><th>Country</th><th>Network</th><th>Events</th><th>Last seen</th><th>What it did</th><th></th></tr></thead><tbody>
        ${src.map((s) => `<tr><td><b>${esc(s.ip_mask || 'unknown')}</b><br><small class="muted">${esc(s.ip_hash.slice(0, 8))}</small></td><td>${flag(s.country)} ${esc(cname(s.country))}</td><td>${esc(s.asn || '')}</td><td>${s.n}${s.high ? ' <span class="pill stop">' + s.high + ' high</span>' : ''}</td><td>${ago(s.last_seen)}</td><td>${(s.kinds || []).map((k) => esc(kname(k))).join(', ')}</td>
          <td>${s.blocked ? `<button class="btn small ghost" data-un="${esc(s.ip_hash)}">Unblock</button>` : `<select data-bd="${esc(s.ip_hash)}" aria-label="Block for" style="width:auto"><option value="24">24 hours</option><option value="168">7 days</option><option value="0">Permanently</option></select> <button class="btn small stop" data-bl="${esc(s.ip_hash)}">Block</button>`}</td></tr>`).join('') || '<tr><td colspan="7">No suspicious sources in this period.</td></tr>'}</tbody></table></div>
        <small class="muted">Blocking stops that source from loading your site and its API. Only a masked address is stored. A blocked source that talks to the database directly is still rate limited there.</small></div>

      <div class="glass"><div class="row" style="justify-content:space-between"><h3 style="margin:0">Live feed</h3><select id="sf" aria-label="Severity" style="width:auto"><option value="">All severities</option><option value="high" ${sevFilter === 'high' ? 'selected' : ''}>High</option><option value="medium" ${sevFilter === 'medium' ? 'selected' : ''}>Medium</option><option value="low" ${sevFilter === 'low' ? 'selected' : ''}>Low</option><option value="info" ${sevFilter === 'info' ? 'selected' : ''}>Info (admin activity)</option></select></div>
        <div class="feed" style="margin-top:8px;max-height:460px">${ev.map((e) => `<div><span class="ic">${flag(e.country)}</span><span style="min-width:0"><b>${esc(kname(e.kind))}</b> ${sevPill(e.severity)}${e.blocked ? ' <span class="pill stop">blocked</span>' : ''}<br><small class="muted">${esc(e.ip_mask || '')} ${esc(e.asn || '')}${e.business ? ' · ' + esc(e.business) : ''} ${brief(e.detail) ? '· ' + brief(e.detail) : ''}</small></span><span class="t">${ago(e.at)}</span></div>`).join('') || '<span class="muted">Nothing to show.</span>'}</div></div>

      <div class="glass" style="margin-top:16px"><h3>Protection status</h3>
        <div class="as-line ${edge && edge.enabled ? 'ok' : 'bad'}">Website threat logging: ${edge && edge.enabled ? 'on (sign-in failures, blocked scripts, blocklist)' : 'off. Add SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY in Cloudflare Pages, then redeploy.'}</div>
        <div class="as-line ok">Database rate limits, size limits and the hash-chained log: on</div>
        <p class="muted" style="margin:10px 0 0;font-size:.85rem">Attacks sent straight to the database, not through your website, are still counted by their country and network from the database side. Add Cloudflare WAF rules for extra protection. The README lists the exact rules.</p></div>`;

    $('#sh').onchange = () => { hours = Number($('#sh').value); draw(); };
    $('#sf').onchange = () => { sevFilter = $('#sf').value; draw(); };
    $('#vb').onclick = async () => { $('#vb').disabled = true; try { verify = await rpc('admin_verify_chain'); } catch { /* shown */ } draw(); };
    $('#hc').onclick = async () => { try { await navigator.clipboard.writeText(o.head || ''); toast('Copied'); } catch { prompt('Copy this:', o.head || ''); } };
    $('#mfa1').onclick = () => { clearInterval(timer); renderEnroll($('#enrollbox'), () => { timer = setInterval(() => draw(), 15000); draw(); }, false); };
    $('#mfa2').onclick = async () => { await rpc('admin_set_security_setting', { p_key: 'admin_mfa_required', p_value: !o.mfa_required }); toast(o.mfa_required ? 'No longer required.' : 'Two-step is now required for admins.'); draw(); };
    $('#ctys').onclick = async () => {
      const list = $('#cty').value.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean);
      if (list.length && !confirm('Only ' + list.join(', ') + ' will be able to open the admin page. Continue?')) return;
      await rpc('admin_set_security_setting', { p_key: 'admin_allowed_countries', p_value: list }); toast('Saved. It applies within a minute.'); draw();
    };
    $$('[data-bl]').forEach((b) => (b.onclick = async () => { const sel = $(`[data-bd="${b.dataset.bl}"]`); await rpc('admin_block_source', { p_ip_hash: b.dataset.bl, p_reason: 'Blocked from the Security tab', p_hours: Number(sel.value) }); toast('Blocked. It applies within a minute.'); draw(); }));
    $$('[data-un]').forEach((b) => (b.onclick = async () => { await rpc('admin_unblock_source', { p_ip_hash: b.dataset.un }); toast('Unblocked.'); draw(); }));
  };
  panel.innerHTML = '<p class="muted">Loading…</p>';
  await draw(true);
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden && !$('#enrollbox .err, #enrollbox input')) draw(); }, 15000);
}
