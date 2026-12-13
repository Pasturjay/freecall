import { sb, esc, toast, configured, fmtTime } from '/js/lib.js';
const $ = (s) => document.querySelector(s);
let ctx = null;
const TABS = [['dept', 'Departments'], ['cust', 'Customers'], ['sec', 'Security'], ['data', 'Data and usage'], ['api', 'API'], ['audit', 'Audit log']];
const gate = (m) => { const g = $('#gate'); g.innerHTML = m; g.hidden = false; $('#app').hidden = true; };
const fail = (e) => toast((e && e.message ? e.message : String(e)).slice(0, 140));

async function init() {
  if (!configured || !sb) return gate('Sign-in is not configured on this site yet.');
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return gate('Please <a class="mail" href="/app">sign in</a> as the business owner or an admin, then come back.');
  const { data: m } = await sb.from('members').select('business_id,role').eq('user_id', session.user.id).maybeSingle();
  if (!m || m.role === 'agent') return gate('The workspace is for the business owner and admins.');
  const { data: biz } = await sb.from('businesses').select('id,name,slug').eq('id', m.business_id).maybeSingle();
  ctx = { biz, uid: session.user.id };
  const { data: aal } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal && aal.nextLevel === 'aal2' && aal.currentLevel !== 'aal2') return askCode();
  show();
}
async function askCode() {
  const { data } = await sb.auth.mfa.listFactors(); const f = data && data.totp && data.totp[0];
  gate('<b>Enter the 6-digit code from your authenticator app.</b><p><input class="fi" id="mfaCode" inputmode="numeric" maxlength="6" style="max-width:200px"> <button class="btn main" id="mfaGo">Continue</button></p>');
  $('#mfaGo').onclick = async () => { const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: f.id, code: $('#mfaCode').value.trim() }); if (error) return fail(error); init(); };
}
function show() {
  $('#gate').hidden = true; $('#app').hidden = false;
  $('#tabs').innerHTML = TABS.map(([k, l], i) => `<button class="btn sm${i ? '' : ' main'}" data-tab="${k}">${l}</button>`).join(' ');
  open('dept');
}
const R = { dept, cust, sec, data, api, audit };
function open(t) { document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('main', b.dataset.tab === t)); $('#pane').innerHTML = '<p class="sm">Loading…</p>'; R[t]().catch(fail); }

async function dept() {
  const [{ data: ds }, { data: ms }, { data: md }] = await Promise.all([
    sb.from('departments').select('id,name').order('name'), sb.from('members').select('user_id,display_name,role').eq('business_id', ctx.biz.id), sb.from('member_departments').select('user_id,department_id')]);
  const has = new Set((md || []).map((r) => r.user_id + '|' + r.department_id));
  $('#pane').innerHTML = `<div class="cd wide"><h3>Departments</h3><p class="sm">Callers pick a department before calling. Agents in a department only ring for its callers. Agents with no department ring for every call.</p>
    <form id="df" class="row"><input class="fi" id="dn" maxlength="40" placeholder="e.g. Sales, Support, Billing" required style="max-width:320px"><button class="btn main">Add department</button></form></div>
    ${ds && ds.length ? `<div class="cd wide" style="overflow:auto"><table class="tb"><tr><th>Team member</th>${ds.map((d) => `<th>${esc(d.name)} <button class="btn sm" data-deld="${esc(d.id)}">×</button></th>`).join('')}</tr>
    ${(ms || []).map((m) => `<tr><td>${esc(m.display_name)} <span class="sm">(${esc(m.role)})</span></td>${ds.map((d) => `<td><input type="checkbox" data-md="${esc(m.user_id)}|${esc(d.id)}" ${has.has(m.user_id + '|' + d.id) ? 'checked' : ''}></td>`).join('')}</tr>`).join('')}</table></div>` : ''}`;
  $('#df').onsubmit = async (e) => { e.preventDefault(); const { error } = await sb.from('departments').insert({ business_id: ctx.biz.id, name: $('#dn').value.trim() }); if (error) return fail(error); dept(); };
}
async function cust() {
  const [{ data: cs }, { data: fu }] = await Promise.all([
    sb.from('customers').select('id,client_key,name,phone,notes,call_count,last_seen').order('last_seen', { ascending: false }).limit(100),
    sb.from('follow_ups').select('id,text,due_at,customers(name,phone)').eq('done', false).order('due_at', { ascending: true, nullsFirst: false }).limit(50)]);
  $('#pane').innerHTML = `<div class="cd wide"><h3>Open follow-ups</h3>${fu && fu.length ? fu.map((f) => `<div class="irow"><div>${esc(f.text)}<br><span class="sm">${esc((f.customers && (f.customers.name || f.customers.phone)) || 'Caller')}${f.due_at ? ' · due ' + esc(fmtTime(f.due_at)) : ''}</span></div><button class="btn sm" data-fdone="${esc(f.id)}">Done</button></div>`).join('') : '<p class="sm">No open follow-ups.</p>'}</div>
    <div class="cd wide"><h3>Customers</h3><p class="sm">Callers are recognised by their browser, so a name and phone appear only after they leave a message.</p>
    ${cs && cs.length ? cs.map((c) => `<details class="irow" style="display:block"><summary><b>${esc(c.name || 'Caller')}</b> ${esc(c.phone || '')} <span class="sm">· ${c.call_count} call${c.call_count === 1 ? '' : 's'} · last ${esc(fmtTime(c.last_seen))}</span></summary>
      <textarea class="fi" rows="2" data-notes="${esc(c.id)}" placeholder="Notes">${esc(c.notes || '')}</textarea>
      <p><button class="btn sm" data-savenotes="${esc(c.id)}">Save notes</button> <button class="btn sm" data-delcust="${esc(c.client_key)}">Delete all data for this caller</button></p></details>`).join('') : '<p class="sm">No customers yet.</p>'}</div>`;
}
async function sec() {
  const { data } = await sb.auth.mfa.listFactors(); const f = (data && data.totp || []).filter((x) => x.status === 'verified');
  $('#pane').innerHTML = `<div class="cd wide"><h3>Two-step sign-in (authenticator app)</h3>${f.length
    ? `<p>Two-step sign-in is <b>on</b>. This workspace, integrations, API keys, the audit log, and data export and deletion now need your code.</p><button class="btn sm" data-unenroll="${esc(f[0].id)}">Turn off</button>`
    : '<p>Add a second step for admins and owners. Use Google Authenticator, Microsoft Authenticator or Authy.</p><button class="btn main" id="enroll">Set up</button><div id="enrollBox"></div>'}
    <p class="sm">Agents can still sign in to the call app with a password. Sensitive admin actions are what the second step protects.</p></div>`;
  const en = $('#enroll'); if (en) en.onclick = async () => {
    const { data: d, error } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'freecall ' + Date.now() }); if (error) return fail(error);
    $('#enrollBox').innerHTML = `<p>Scan this code with your authenticator app, then enter the 6 digits.</p><img src="${esc(d.totp.qr_code)}" alt="QR code" width="180" height="180" style="background:#fff;padding:8px;border-radius:12px"><p class="sm mono">Or type this key: ${esc(d.totp.secret)}</p>
      <input class="fi" id="vc" inputmode="numeric" maxlength="6" style="max-width:200px"> <button class="btn main" id="vgo">Turn on</button>`;
    $('#vgo').onclick = async () => { const { error: e2 } = await sb.auth.mfa.challengeAndVerify({ factorId: d.id, code: $('#vc').value.trim() }); if (e2) return fail(e2); toast('Two-step sign-in is on'); sec(); };
  };
}
async function data() {
  const { data: u } = await sb.rpc('usage_summary');
  $('#pane').innerHTML = `<div class="cd wide"><h3>Usage ledger</h3><p class="sm">Connected time per month, measured by the server when an agent answers and the call ends. Each call is rounded up to a whole minute.</p>
    ${u && u.length ? `<table class="tb"><tr><th>Month</th><th>Calls</th><th>Connected minutes</th><th>Billable minutes</th></tr>${u.map((r) => `<tr><td>${esc(r.month)}</td><td>${r.calls}</td><td>${Math.round(r.seconds / 60)}</td><td>${r.billable_minutes}</td></tr>`).join('')}</table>` : '<p class="sm">No completed calls yet.</p>'}</div>
    <div class="cd wide"><h3>Export your data</h3><p class="sm">Downloads your business, team, customers, calls, messages and follow-ups as one JSON file. Recording files are not included.</p><button class="btn main" id="exp">Download export</button></div>
    <div class="cd wide"><h3>Deletion requests</h3><p class="sm">When a caller asks to be deleted, open the Customers tab, find them and choose "Delete all data for this caller". It removes their calls, messages, recordings, voicemails and customer record. Usage totals are kept without personal details.</p></div>`;
  $('#exp').onclick = async () => { const { data: d, error } = await sb.rpc('export_business_data'); if (error) return fail(error);
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })); a.download = 'freecall-export-' + new Date().toISOString().slice(0, 10) + '.json'; a.click(); };
}
async function api() {
  const { data: ks } = await sb.from('api_keys').select('id,name,prefix,revoked,last_used_at,created_at').order('created_at', { ascending: false });
  $('#pane').innerHTML = `<div class="cd wide"><h3>API keys</h3><form id="kf" class="row"><input class="fi" id="kn" maxlength="60" placeholder="Key name, e.g. Zoho sync" required style="max-width:320px"><button class="btn main">Create key</button></form><div id="newkey"></div>
    ${(ks || []).map((k) => `<div class="irow"><div><b>${esc(k.name)}</b> <span class="sm mono">${esc(k.prefix)}…</span><br><span class="sm">${k.revoked ? 'Revoked' : k.last_used_at ? 'Last used ' + esc(fmtTime(k.last_used_at)) : 'Never used'}</span></div>${k.revoked ? '' : `<button class="btn sm" data-revoke="${esc(k.id)}">Revoke</button>`}</div>`).join('')}</div>
    <div class="cd wide"><h3>Using the API</h3><p class="sm">Read calls, messages, customers and usage, and add follow-ups. Limit: 60 requests a minute per key. Keep keys on your server, never in a web page.</p>
    <pre class="mono" style="white-space:pre-wrap;overflow:auto">curl -H "Authorization: Bearer fck_YOUR_KEY" \\
  "${esc(location.origin)}/api/v1/calls?limit=20"

GET  /api/v1/calls | /messages | /customers | /usage
POST /api/v1/followups  {"customer_id":"...","text":"Call back","due_at":"2026-12-20"}</pre>
    <p class="sm">JavaScript: <a class="mail" href="/js/freecall-sdk.js">freecall-sdk.js</a></p></div>`;
  $('#kf').onsubmit = async (e) => { e.preventDefault(); const { data: k, error } = await sb.rpc('create_api_key', { p_name: $('#kn').value.trim() }); if (error) return fail(error);
    $('#newkey').innerHTML = `<p><b>Copy your key now. It is shown only once.</b></p><p class="mono">${esc(k)}</p>`; setTimeout(() => {}, 0); };
}
async function audit() {
  const { data } = await sb.from('audit_log').select('at,actor,action,entity,detail').order('at', { ascending: false }).limit(200);
  $('#pane').innerHTML = `<div class="cd wide" style="overflow:auto"><h3>Audit log</h3><p class="sm">Changes to team members, departments, invites, integrations, API keys, customers and settings, plus data exports and deletions.</p>
    <table class="tb"><tr><th>When</th><th>Who</th><th>What</th></tr>${(data || []).map((r) => `<tr><td>${esc(fmtTime(r.at))}</td><td class="mono">${esc((r.actor || 'system').slice(0, 8))}</td><td>${esc(r.action)} ${esc(r.entity || '')}</td></tr>`).join('') || '<tr><td colspan="3">Nothing recorded yet.</td></tr>'}</table></div>`;
}

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-tab]'); if (t) return open(t.dataset.tab);
  const d = (k) => e.target.closest(`[data-${k}]`);
  let x;
  if ((x = d('deld'))) { if (!x.dataset.sure) { x.dataset.sure = 1; x.textContent = 'Sure?'; return; } const { error } = await sb.from('departments').delete().eq('id', x.dataset.deld); if (error) fail(error); return dept(); }
  if ((x = d('fdone'))) { await sb.from('follow_ups').update({ done: true, done_at: new Date().toISOString() }).eq('id', x.dataset.fdone); return cust(); }
  if ((x = d('savenotes'))) { const ta = document.querySelector(`[data-notes="${x.dataset.savenotes}"]`); const { error } = await sb.from('customers').update({ notes: ta.value.slice(0, 2000) }).eq('id', x.dataset.savenotes); return error ? fail(error) : toast('Saved'); }
  if ((x = d('delcust'))) { if (!x.dataset.sure) { x.dataset.sure = 1; x.textContent = 'Tap again to permanently delete'; return; }
    const { data: r, error } = await sb.rpc('delete_caller_data', { p_client_key: x.dataset.delcust }); if (error) return fail(error);
    for (const f of r.files || []) { try { await sb.storage.from(f.bucket).remove([f.path]); } catch { /* ignore */ } }
    toast('Deleted ' + r.calls + ' calls, ' + r.messages + ' messages'); return cust(); }
  if ((x = d('unenroll'))) { const { error } = await sb.auth.mfa.unenroll({ factorId: x.dataset.unenroll }); if (error) fail(error); return sec(); }
  if ((x = d('revoke'))) { await sb.from('api_keys').update({ revoked: true }).eq('id', x.dataset.revoke); return api(); }
});
document.addEventListener('change', async (e) => {
  const c = e.target.closest('[data-md]'); if (!c) return; const [u, dp] = c.dataset.md.split('|');
  const { error } = c.checked ? await sb.from('member_departments').insert({ user_id: u, department_id: dp }) : await sb.from('member_departments').delete().eq('user_id', u).eq('department_id', dp);
  if (error) { fail(error); c.checked = !c.checked; }
});
init();
