// freecall.ng business app: sign in, take calls, history, messages, reports, team, settings.
import { sb, cfg, configured, $, $$, esc, fmtDur, fmtTime, toast, store, unlockAudio, primeAudio, retryPlay, initNav, playRemote, startRinger, stopRinger, pickAudioMime, extForMime, configMissingHTML, banner } from './lib.js';
import { createAssist, showResolution } from './assist.js';
import { CallPeer } from './rtc.js';
import { renderAuth, isRecoveryLink } from './auth.js';

const root = $('#root');
let session = null, me = null, biz = null, tab = 'live', status = store.get('fc_status') || 'away';
let pendingRec = null, waiting = [], active = null, presenceCh = null, wakeLock = null, newMsgCount = 0, ringNotified = new Set();
const isManager = () => me && ['owner', 'admin'].includes(me.role);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
addEventListener('pointerdown', unlockAudio, { once: true });

// ---------------- Auth ----------------
const authOpts = { redirectPath: '/app', onPasswordChanged: () => { toast('Password updated'); route(); } };
let recovering = false;

async function boot() {
  if (!configured) { root.innerHTML = '<div class="wrap panel">' + configMissingHTML() + '</div>'; return; }
  recovering = isRecoveryLink();
  // Listen first, so a password-reset link is never missed.
  sb.auth.onAuthStateChange((ev, s) => {
    const had = !!session; session = s;
    if (ev === 'PASSWORD_RECOVERY') { recovering = true; renderAuth(root, authOpts, 'reset'); }
    else if (ev === 'SIGNED_OUT') { me = null; biz = null; route(); }
    else if (ev === 'SIGNED_IN' && !had && !recovering) route();
  });
  const { data } = await sb.auth.getSession();
  session = data.session;
  if (recovering && session) return renderAuth(root, authOpts, 'reset');
  route();
}

async function route() {
  recovering = false; root.classList.remove('shell');
  if (!session) return renderAuth(root, authOpts, new URLSearchParams(location.search).get('mode') === 'signup' ? 'up' : 'in'); // ?mode=signup opens Create account
  const { data: m } = await sb.from('members').select('*').eq('user_id', session.user.id).maybeSingle();
  if (!m) return showOnboarding();
  me = m;
  const { data: b } = await sb.from('businesses').select('*').eq('id', m.business_id).single();
  biz = b;
  showApp();
}

function showOnboarding() {
  root.classList.remove('shell');
  root.innerHTML = `
  <div class="top"><div class="wrap"><a class="logo" href="/">freecall.ng</a><button class="btn small ghost" style="color:var(--danfo);border-color:var(--danfo)" id="out">Sign out</button></div></div><div class="stripe"></div>
  <div class="wrap panel">
    <h1 style="font-size:2rem">Set up your call line</h1>
    <div class="row" style="align-items:stretch">
      <form id="mk" class="card grow">
        <h2>Create a new business</h2>
        <label for="bn">Business name</label><input id="bn" type="text" maxlength="80" placeholder="Mama Ngozi's Kitchen">
        <label for="bs">Link name</label><input id="bs" type="text" maxlength="40" placeholder="mamangozi">
        <p class="muted" id="prev" style="margin:.3em 0 0">Your link: ${esc(location.host)}/…</p>
        <p class="err" id="e1" role="alert"></p><button class="btn dark" style="width:100%">Create call line</button>
      </form>
      <form id="jn" class="card grow">
        <h2>Join a team</h2>
        <label for="jc">Invite code</label><input id="jc" type="text" maxlength="20">
        <label for="jname">Your name</label><input id="jname" type="text" maxlength="60">
        <p class="err" id="e2" role="alert"></p><button class="btn" style="width:100%">Join</button>
      </form>
    </div>
  </div>`;
  $('#out').onclick = signOut;
  const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  $('#bn').oninput = () => { if (!$('#bs').dataset.edited) { $('#bs').value = slugify($('#bn').value); upd(); } };
  $('#bs').oninput = () => { $('#bs').dataset.edited = '1'; upd(); };
  const upd = () => { $('#prev').textContent = 'Your link: ' + location.host + '/' + ($('#bs').value || '…'); };
  $('#mk').onsubmit = async (e) => {
    e.preventDefault();
    const { error } = await sb.rpc('create_business', { p_name: $('#bn').value, p_slug: $('#bs').value });
    if (error) $('#e1').textContent = error.message; else route();
  };
  $('#jn').onsubmit = async (e) => {
    e.preventDefault();
    const { error } = await sb.rpc('join_business', { p_code: $('#jc').value, p_name: $('#jname').value });
    if (error) $('#e2').textContent = error.message; else route();
  };
}

async function signOut() { await sb.auth.signOut(); location.href = '/app'; }

// ---------------- Main app shell ----------------
const TABS = () => [
  ['live', 'Live'], ['history', 'History'], ['messages', 'Messages' + (newMsgCount ? ' (' + newMsgCount + ')' : '')],
  ...(isManager() ? [['reports', 'Reports'], ['team', 'Team'], ['share', 'Share and settings']] : []),
  ['account', 'Account'],
];

let started = false;
function showApp() {
  root.innerHTML = `
  <div class="bar"><div class="wrap">
    <span class="logo" style="color:var(--danfo)">${esc(biz.name)}</span>
    <span class="row"><label for="st" class="sr">Your status</label>
      <select id="st"><option value="available">Available</option><option value="away">Away</option></select>
      <a class="btn small ghost hidden" style="color:var(--danfo);border-color:var(--danfo)" id="adminLink" href="/admin">Admin</a>
      <button class="btn small ghost" style="color:var(--danfo);border-color:var(--danfo)" id="out">Sign out</button></span>
  </div></div>
  <nav class="tabs" role="tablist" id="tabs"></nav>
  <main class="main"><div id="banners"></div><div id="activeBox"></div><div class="panel" id="panel"></div></main>`;
  initNav(root);
  $('#st').value = status;
  $('#st').onchange = () => setStatus($('#st').value);
  $('#out').onclick = signOut;
  drawTabs(); openTab(tab); loadBanners();
  if (!started) {
    started = true;
    startRealtime();
    setInterval(refreshWaiting, 4000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { refreshWaiting(); keepAwake(); } });
  }
  refreshWaiting(); countNewMessages(); keepAwake();
}

function drawTabs() {
  $('#tabs').innerHTML = TABS().map(([k, l]) => `<button role="tab" data-k="${k}" aria-selected="${k === tab}">${esc(l)}</button>`).join('');
  $$('#tabs button').forEach((b) => (b.onclick = () => openTab(b.dataset.k)));
}
function openTab(k) {
  tab = k; drawTabs();
  ({ live: renderLive, history: renderHistory, messages: renderMessages, reports: renderReports, team: renderTeam, share: renderShare, account: renderAccount }[k] || renderLive)();
}

async function keepAwake() {
  try { if (status === 'available' && 'wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch { /* ignore */ }
}

function setStatus(s) {
  status = s; store.set('fc_status', s);
  if (s === 'available') enablePush(true);
  trackPresence(); updateRing(); keepAwake();
  if (tab === 'live') renderLive();
}

// ---------------- Locked-phone alerts (Web Push) ----------------
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const urlB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
// Asks permission (when allowed to), subscribes this phone and saves it so a waiting caller can wake it.
async function enablePush(ask) {
  if (!pushSupported() || !session) return false;
  try {
    if (Notification.permission === 'default' && ask) await Notification.requestPermission();
    if (Notification.permission !== 'granted') return false;
    const info = await (await fetch('/api/push', { cache: 'no-store' })).json();
    if (!info.enabled || !info.key) return false;
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64(info.key) });
    const { error } = await sb.rpc('save_push_sub', { p_endpoint: sub.endpoint });
    if (error) throw error;
    return true;
  } catch (e) { console.warn('push', e); return false; }
}
async function renderPushBox() {
  const box = $('#pushBox'); if (!box) return;
  if (!pushSupported()) { box.innerHTML = '<div class="card" style="margin-bottom:14px">This browser cannot ring a locked phone. On iPhone, add freecall to your Home Screen first (Share, then Add to Home Screen), then open it from there.</div>'; return; }
  const info = await fetch('/api/push', { cache: 'no-store' }).then((r) => r.json()).catch(() => ({}));
  if (!info.enabled || !$('#pushBox')) return; // not set up on the server yet: stay quiet
  const reg = await navigator.serviceWorker.ready.catch(() => null);
  const sub = reg && (await reg.pushManager.getSubscription());
  if (!$('#pushBox')) return;
  if (Notification.permission === 'granted' && sub) { enablePush(false); box.innerHTML = '<p class="muted" style="margin:0 0 14px">Locked-phone alerts are on for this device.</p>'; return; }
  if (Notification.permission === 'denied') { box.innerHTML = '<div class="card" style="margin-bottom:14px">Alerts are blocked for this site. Allow notifications in your browser settings to ring a locked phone.</div>'; return; }
  box.innerHTML = '<div class="card" style="margin-bottom:14px"><b>Get alerted when your phone is locked.</b><p style="margin:.4em 0 .8em">Turn this on so a waiting caller can wake this phone.</p><button class="btn dark" id="pushOn">Turn on alerts</button></div>';
  $('#pushOn').onclick = async () => { const ok = await enablePush(true); toast(ok ? 'Alerts are on' : 'Could not turn on alerts'); renderPushBox(); };
}

// ---------------- Realtime and presence ----------------
function trackPresence() {
  if (presenceCh) presenceCh.track({ role: 'agent', name: me.display_name, status, busy: !!active });
}
function startRealtime() {
  presenceCh = sb.channel('agents-' + biz.id, { config: { presence: { key: session.user.id } } });
  presenceCh.subscribe((st) => { if (st === 'SUBSCRIBED') trackPresence(); });
  sb.channel('calls-' + biz.id)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'calls', filter: 'business_id=eq.' + biz.id }, () => refreshWaiting())
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: 'business_id=eq.' + biz.id }, () => { toast('New message from a customer'); countNewMessages(); if (tab === 'messages') renderMessages(); })
    .subscribe();
}

async function countNewMessages() {
  const { count } = await sb.from('messages').select('id', { count: 'exact', head: true }).eq('status', 'new');
  newMsgCount = count || 0; drawTabs();
}

// ---------------- Live: queue, ringing, answering ----------------
async function refreshWaiting() {
  const { data } = await sb.rpc('waiting_calls');
  waiting = data || [];
  if (window.fcRoute) { try { waiting = await window.fcRoute(waiting); } catch { /* keep the full queue */ } }
  if (tab === 'live') renderWaitBox();
  updateRing();
}

function updateRing() {
  const ringing = status === 'available' && !active && waiting.length > 0;
  if (ringing) {
    startRinger(); document.title = '(' + waiting.length + ') Incoming call';
    const c = waiting[0];
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted' && !ringNotified.has(c.id)) {
      ringNotified.add(c.id);
      try { new Notification('Incoming call', { body: 'A customer is waiting (' + (c.source || 'link') + ')', tag: 'fc-call', requireInteraction: true }); } catch { /* ignore */ }
    }
  } else { stopRinger(); document.title = 'freecall.ng agent app'; }
}

function renderLive() {
  $('#panel').innerHTML = `
    ${status === 'away' ? '<div class="card" style="margin-bottom:14px"><b>You are set to Away.</b> Switch to Available (top right) to get calls ringing. Turn on alerts below so your phone can ring while it is locked.</div>' : ''}
    <div id="pushBox"></div>
    <h2>Waiting callers</h2><div id="waitBox" class="list"></div>
    <p class="muted" style="margin-top:18px">Callers are answered first come, first served. When a call rings, every available agent sees it and the first to tap Answer takes it.</p>`;
  renderWaitBox(); renderPushBox();
}
function renderWaitBox() {
  const box = $('#waitBox'); if (!box) return;
  if (!waiting.length) { box.innerHTML = '<div class="item muted">No one is waiting. New callers show up here and ring.</div>'; return; }
  box.innerHTML = waiting.map((c, i) => `<div class="item ${i === 0 && status === 'available' && !active ? 'ring' : ''}">
    <span><b>${i === 0 ? 'Next caller' : 'No. ' + (i + 1)}</b> from ${esc(c.source || 'link')} · waiting <span data-since="${esc(c.created_at)}">${fmtDur((Date.now() - new Date(c.created_at)) / 1000)}</span>${c.consent_recording ? ' · recording allowed' : ''}</span>
    <button class="btn go" data-id="${esc(c.id)}">Answer</button></div>`).join('');
  $$('#waitBox button').forEach((b) => (b.onclick = () => answer(waiting.find((w) => w.id === b.dataset.id))));
}
setInterval(() => $$('[data-since]').forEach((e) => { e.textContent = fmtDur((Date.now() - new Date(e.dataset.since)) / 1000); }), 1000);

async function answer(c) {
  if (!c) return;
  if (active) return toast('Finish your current call first.');
  if (pendingRec) { try { await pendingRec.saveSilently(); } catch { /* ignore */ } pendingRec = null; $('#activeBox').innerHTML = ''; }
  primeAudio(); // inside the tap, so the caller's voice is allowed to play
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false }); }
  catch { return toast('Allow the microphone to take calls.'); }
  const { data: ok, error } = await sb.rpc('claim_call', { p_call_id: c.id });
  if (error || !ok) { stream.getTracks().forEach((t) => t.stop()); toast('Another agent already took this call.'); return refreshWaiting(); }
  stopRinger();
  active = { assist: null, id: c.id, source: c.source, consent: !!c.consent_recording && !!biz.recording_enabled, stream, peer: null, rec: null, remote: null, timer: null, t0: null, muted: false };
  active.assist = createAssist(active, biz, { onMicSwap: rewireRecording });
  trackPresence(); drawActive(); refreshWaiting();
  if (window.fcActive) window.fcActive(c.id);
  active.peer = new CallPeer({
    callId: c.id, role: 'agent', localStream: stream,
    onRemoteStream: (s) => { active.remote = s; playRemote(s); if (active.t0) startRecording(); },
    onState: (st) => { if (st === 'connected') onConnected(); else if (st === 'failed' || st === 'lost') endActive('Connection lost.'); },
    onHangup: () => endActive('The caller hung up.', false),
    onStats: (st) => active && active.assist && active.assist.onStats(st),
    onVideo: (v) => active && active.assist && active.assist.onVideo(v),
    onPeerAway: (on) => banner('fc-away', on ? 'The caller left their screen, so you cannot hear them right now. The sound comes back when they return.' : ''),
    onCtl: (m) => active && active.assist && active.assist.onCtl(m),
  });
  try { await active.peer.start(); } catch (e) { toast(e.message || 'Could not start the call.'); endActive('Call could not start.'); }
}

function onConnected() {
  if (!active || active.t0) return;
  active.t0 = Date.now();
  $('#aStatus').textContent = 'Connected';
  active.timer = setInterval(() => { const e = $('#aTime'); if (e) e.textContent = fmtDur((Date.now() - active.t0) / 1000); }, 1000);
  startRecording();
}

function drawActive() {
  $('#activeBox').innerHTML = `<div class="active" style="margin-top:14px">
    <div class="row" style="justify-content:space-between"><b>On a call · <span id="aStatus">Connecting…</span></b><span class="big" style="font-size:1.6rem" id="aTime">0:00</span></div>
    <p class="muted" style="margin:.3em 0 0">Caller from ${esc(active.source || 'link')}${active.consent ? ' · this call is being recorded with the caller’s consent' : ' · not recorded'}</p>
    <div class="meters"><div><small>Caller</small><div class="lv" id="lvR"><i></i></div></div><div><small>You</small><div class="lv" id="lvL"><i></i></div></div></div>
    <div class="row" style="margin-top:10px"><button class="btn" id="mute">Mute</button><button class="btn stop" id="end">End call</button></div>
    ${active.assist.html()}
    <label for="notes">Notes (saved when the call ends)</label><textarea id="notes" maxlength="2000"></textarea></div>`;
  $('#mute').onclick = () => { active.muted = !active.muted; active.peer.setMuted(active.muted); $('#mute').textContent = active.muted ? 'Unmute' : 'Mute'; };
  $('#end').onclick = () => endActive('Call ended.');
  active.assist.mount();
}

function startRecording() {
  if (!active || !active.consent || active.rec || !active.remote || !window.MediaRecorder) return;
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const dest = ac.createMediaStreamDestination();
    const micSrc = ac.createMediaStreamSource(active.stream); micSrc.connect(dest);
    ac.createMediaStreamSource(active.remote).connect(dest);
    const mime = pickAudioMime(), chunks = [];
    const rec = new MediaRecorder(dest.stream, mime ? { mimeType: mime } : undefined);
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.start(10000);
    active.rec = { rec, chunks, mime: mime || 'audio/webm', ac, dest, micSrc };
  } catch (e) { console.warn('recording unavailable', e); }
}
// If the agent switches microphone mid-call, keep recording the new one.
function rewireRecording(stream) {
  const r = active && active.rec; if (!r) return;
  try { r.micSrc.disconnect(); r.micSrc = r.ac.createMediaStreamSource(stream); r.micSrc.connect(r.dest); } catch { /* ignore */ }
}

async function endActive(msg, notify = true) {
  const a = active; if (!a || a.ending) return; a.ending = true;
  if (window.fcActive) window.fcActive(null);
  clearInterval(a.timer);
  const notes = ($('#notes') && $('#notes').value.trim()) || '';
  const snap = a.assist.snapshot();
  let blob = null;
  if (a.rec) {
    await new Promise((res) => { a.rec.rec.onstop = res; try { a.rec.rec.stop(); } catch { res(); } });
    try { a.rec.ac.close(); } catch { /* ignore */ }
    if (a.rec.chunks.length) blob = new Blob(a.rec.chunks, { type: a.rec.mime });
  }
  try { a.peer && a.peer.close(notify); } catch { /* ignore */ }
  await sb.rpc('end_call', { p_call_id: a.id });
  active = null; trackPresence();
  toast(msg); refreshWaiting(); if (tab === 'history') renderHistory();
  if (a.t0) pendingRec = showResolution($('#activeBox'), a.id, snap, notes, biz, () => { pendingRec = null; if (tab === 'history') renderHistory(); });
  else $('#activeBox').innerHTML = '';
  const patch = {}; if (notes) patch.notes = notes;
  if (blob && a.t0) {
    toast('Saving recording…');
    const path = biz.id + '/' + a.id + '.' + extForMime(a.rec.mime);
    const up = await sb.storage.from('recordings').upload(path, blob, { contentType: a.rec.mime });
    if (!up.error) patch.recording_path = path; else toast('Recording could not be saved: ' + up.error.message);
  }
  if (Object.keys(patch).length) await sb.from('calls').update(patch).eq('id', a.id);
}

// ---------------- History ----------------
async function renderHistory() {
  $('#panel').innerHTML = '<h2>Call history</h2><p class="muted">Loading…</p>';
  const [{ data: calls }, { data: mem }, { data: recs }] = await Promise.all([
    sb.from('calls').select('*').order('created_at', { ascending: false }).limit(100),
    sb.from('members').select('user_id, display_name'),
    sb.from('call_resolutions').select('*').order('created_at', { ascending: false }).limit(200),
  ]);
  const R = Object.fromEntries((recs || []).map((r) => [r.call_id, r]));
  const OUT = { resolved: 'Resolved', follow_up: 'Follow-up', escalated: 'Escalated', unresolved: 'Not resolved', pending: 'Not recorded' };
  const names = Object.fromEntries((mem || []).map((m) => [m.user_id, m.display_name]));
  const result = (c) => (c.answered_at ? 'Answered' : c.status === 'waiting' ? 'Waiting' : 'Missed');
  $('#panel').innerHTML = `<div class="row" style="justify-content:space-between"><h2>Call history</h2>${isManager() ? '<button class="btn small" id="csv">Export CSV</button>' : ''}</div>
    <div class="scroll"><table class="tbl"><thead><tr><th>When</th><th>From</th><th>Result</th><th>Wait</th><th>Length</th><th>Rating</th><th>Agent</th><th>Outcome</th><th>Notes and recording</th></tr></thead><tbody>
    ${(calls || []).map((c) => `<tr><td>${esc(fmtTime(c.created_at))}</td><td>${esc(c.source || '')}</td><td>${result(c)}</td><td>${c.wait_seconds != null ? fmtDur(c.wait_seconds) : ''}</td><td>${c.duration_seconds != null ? fmtDur(c.duration_seconds) : ''}</td><td>${c.rating ? '★'.repeat(c.rating) : ''}</td><td>${esc(names[c.agent_id] || '')}</td>
      <td>${R[c.id] ? `<button class="chip ${R[c.id].outcome === 'resolved' ? 'on' : ''}" data-rec="${esc(c.id)}">${esc(OUT[R[c.id].outcome] || '')}</button>` : ''}</td>
      <td>${esc(c.notes || '')}${c.recording_path && isManager() ? `<div class="row" style="margin-top:4px"><button class="btn small" data-play="${esc(c.recording_path)}">Play</button><button class="btn small ghost" data-del="${esc(c.id)}" data-path="${esc(c.recording_path)}">Delete recording</button></div>` : ''}</td></tr>`).join('') || '<tr><td colspan="9">No calls yet.</td></tr>'}
    </tbody></table></div><div id="player"></div>`;
  $$('[data-rec]').forEach((b) => (b.onclick = () => showRecord(R[b.dataset.rec], OUT)));
  $$('[data-play]').forEach((b) => (b.onclick = () => play('recordings', b.dataset.play)));
  $$('[data-del]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Delete this recording permanently?')) return;
    await sb.storage.from('recordings').remove([b.dataset.path]);
    await sb.from('calls').update({ recording_path: null }).eq('id', b.dataset.del);
    renderHistory();
  }));
  if ($('#csv')) $('#csv').onclick = () => download('calls.csv', 'text/csv', toCsv(calls || [], names));
}
function showRecord(r, OUT) {
  const m = r.media || {}, flags = [m.theyCannotHear && 'the caller could not hear the agent', m.weCannotHear && 'the agent could not hear the caller', m.theyBlocked && 'the caller’s phone blocked sound', m.micSilent && 'a microphone was silent'].filter(Boolean);
  $('#player').innerHTML = `<div class="detail" style="margin-top:12px"><div class="row" style="justify-content:space-between"><b>${esc(r.category || 'Call record')} · ${esc(OUT[r.outcome] || '')}</b><button class="btn small ghost" id="rcClose">Close</button></div>
    ${r.summary ? `<p style="white-space:pre-wrap">${esc(r.summary)}</p>` : '<p class="muted">No summary written.</p>'}
    ${(r.steps || []).length ? `<p class="muted" style="margin-bottom:4px">Steps given</p><ol class="steps ro">${r.steps.map((x) => `<li class="${x.done ? 'done' : ''}">${esc(x.t)} ${x.done ? '✓' : ''}</li>`).join('')}</ol>` : ''}
    <p class="muted">${r.screen_shared ? 'Screen viewed (view only)' : 'Screen not shared'}${r.screenshots ? ' · ' + r.screenshots + ' screenshot' + (r.screenshots === 1 ? '' : 's') : ''}${r.ai_used ? ' · AI helped draft this' : ''}${(r.tags || []).length ? ' · ' + esc(r.tags.join(', ')) : ''}</p>
    <p class="muted">Connection: ${esc({ relay: 'relayed', direct: 'direct', local: 'same network' }[m.conn] || 'unknown')}${flags.length ? ' · Sound trouble: ' + esc(flags.join('; ')) : ' · No sound trouble detected'}</p></div>`;
  $('#rcClose').onclick = () => { $('#player').innerHTML = ''; };
  $('#player').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
async function play(bucket, path) {
  const { data, error } = await sb.storage.from(bucket).createSignedUrl(path, 120);
  if (error) return toast('Could not open audio: ' + error.message);
  $('#player').innerHTML = `<audio controls autoplay src="${esc(data.signedUrl)}" style="width:100%;margin-top:12px"></audio>`;
}
function toCsv(calls, names) {
  const q = (v) => '"' + String((v == null ? '' : v)).replace(/"/g, '""') + '"';
  const head = ['when', 'source', 'result', 'wait_seconds', 'duration_seconds', 'rating', 'agent', 'notes'];
  return [head.join(','), ...calls.map((c) => [c.created_at, c.source, c.answered_at ? 'answered' : 'missed', c.wait_seconds, c.duration_seconds, c.rating, names[c.agent_id], c.notes].map(q).join(','))].join('\n');
}
function download(name, type, text) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------------- Messages (voicemail and callback requests) ----------------
async function renderMessages() {
  $('#panel').innerHTML = '<h2>Messages</h2><p class="muted">Loading…</p>';
  const { data } = await sb.from('messages').select('*').order('created_at', { ascending: false }).limit(100);
  $('#panel').innerHTML = `<h2>Messages</h2><div class="list">${(data || []).map((m) => `<div class="item"><span><b>${esc(m.name || 'No name')}</b> ${m.phone ? '· ' + esc(m.phone) : ''} · ${esc(fmtTime(m.created_at))}${m.status === 'new' ? ' <span class="pill go">New</span>' : ''}<br>${esc(m.body || '')}</span>
    <span class="row">${m.voice_path ? `<button class="btn small" data-play="${esc(m.voice_path)}">Play voice note</button>` : ''}${m.phone ? `<a class="btn small ghost" href="tel:${esc(m.phone)}">Call</a><a class="btn small ghost" target="_blank" rel="noopener" href="https://wa.me/${esc(m.phone.replace(/[^0-9]/g, ''))}">WhatsApp</a>` : ''}${m.status === 'new' ? `<button class="btn small dark" data-done="${esc(m.id)}">Mark done</button>` : ''}</span></div>`).join('') || '<div class="item muted">No messages yet.</div>'}</div><div id="player"></div>`;
  $$('[data-play]').forEach((b) => (b.onclick = () => play('voicemails', b.dataset.play)));
  $$('[data-done]').forEach((b) => (b.onclick = async () => { await sb.from('messages').update({ status: 'done' }).eq('id', b.dataset.done); countNewMessages(); renderMessages(); }));
}

// ---------------- Reports ----------------
async function renderReports() {
  $('#panel').innerHTML = '<h2>Reports</h2><p class="muted">Loading…</p>';
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const { data } = await sb.from('calls').select('*').gte('created_at', since).neq('status', 'waiting').limit(5000);
  const rows = data || [], answered = rows.filter((r) => r.answered_at), missed = rows.length - answered.length;
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const rated = answered.filter((r) => r.rating);
  const bySource = {}, byHour = Array(24).fill(0);
  rows.forEach((r) => { const s = r.source || 'link'; bySource[s] = (bySource[s] || 0) + 1; byHour[new Date(r.created_at).getHours()]++; });
  const maxH = Math.max(1, ...byHour), srcList = Object.entries(bySource).sort((a, b) => b[1] - a[1]).slice(0, 8), maxS = Math.max(1, ...srcList.map((x) => x[1]));
  $('#panel').innerHTML = `<h2>Last 30 days</h2>
    <div class="kpis">
      <div class="kpi"><b>${rows.length}</b>calls</div>
      <div class="kpi"><b>${rows.length ? Math.round((answered.length / rows.length) * 100) : 0}%</b>answered</div>
      <div class="kpi"><b>${missed}</b>missed</div>
      <div class="kpi"><b>${fmtDur(avg(answered.map((r) => r.wait_seconds || 0)))}</b>average wait</div>
      <div class="kpi"><b>${fmtDur(avg(answered.map((r) => r.duration_seconds || 0)))}</b>average call</div>
      <div class="kpi"><b>${rated.length ? avg(rated.map((r) => r.rating)).toFixed(1) : '–'}</b>average rating</div>
    </div>
    <h3>Where calls come from</h3>${srcList.map(([s, n]) => `<div class="barrow"><span style="width:110px">${esc(s)}</span><i style="width:${(n / maxS) * 60}%"></i>${n}</div>`).join('') || '<p class="muted">No calls yet.</p>'}
    <h3 style="margin-top:20px">Calls by hour of day</h3>${byHour.map((n, h) => `<div class="barrow"><span style="width:50px">${String(h).padStart(2, '0')}:00</span><i style="width:${(n / maxH) * 60}%"></i>${n || ''}</div>`).join('')}`;
}

// ---------------- Team ----------------
async function renderTeam() {
  const [{ data: mem }, { data: inv }] = await Promise.all([sb.from('members').select('*').order('created_at'), sb.from('invites').select('*').is('used_by', null)]);
  $('#panel').innerHTML = `<h2>Your team</h2><div class="list">${(mem || []).map((m) => `<div class="item"><span><b>${esc(m.display_name)}</b> · ${esc(m.role)}</span>${m.role !== 'owner' && m.user_id !== session.user.id ? `<button class="btn small ghost" data-rm="${esc(m.user_id)}">Remove</button>` : ''}</div>`).join('')}</div>
    <h2 style="margin-top:24px">Invite someone</h2>
    <div class="row"><select id="irole" style="width:auto"><option value="agent">Agent</option><option value="admin">Admin</option></select><button class="btn dark" id="inv">Create invite code</button></div>
    <p class="muted">Send them the code. They sign up at <b>${esc(location.host)}/app</b>, choose “Join a team” and enter it. Each code works once.</p>
    <div class="list">${(inv || []).map((i) => `<div class="item"><span><b>${esc(i.code)}</b> · ${esc(i.role)}</span><button class="btn small" data-copy="${esc(i.code)}">Copy</button></div>`).join('')}</div>`;
  $('#inv').onclick = async () => { const { error } = await sb.rpc('create_invite', { p_role: $('#irole').value }); if (error) toast(error.message); renderTeam(); };
  $$('[data-rm]').forEach((b) => (b.onclick = async () => { if (confirm('Remove this person from the team?')) { await sb.rpc('remove_member', { p_user: b.dataset.rm }); renderTeam(); } }));
  $$('[data-copy]').forEach((b) => (b.onclick = () => copy(b.dataset.copy)));
}
async function copy(t) { try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { prompt('Copy this:', t); } }

// ---------------- Share and settings ----------------
const ZONES = ['Africa/Lagos', 'Africa/Accra', 'Africa/Nairobi', 'Africa/Johannesburg', 'Africa/Cairo', 'Africa/Casablanca', 'Africa/Dakar', 'Africa/Addis_Ababa', 'Europe/London', 'UTC'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
async function loadQR() {
  if (window.qrcode) return;
  await new Promise((res, rej) => { const s = document.createElement('script'); s.src = '/vendor/qrcode-1.4.4.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}
async function renderShare() {
  const url = location.origin + '/' + biz.slug;
  const links = [['Instagram bio', url + '?src=instagram'], ['WhatsApp Business', url + '?src=whatsapp'], ['Facebook page', url + '?src=facebook'], ['Google Business Profile', url + '?src=google'], ['Flyers and QR code', url + '?src=qr'], ['Email signature', url + '?src=email']];
  const snippet = `<script src="${location.origin}/widget.js" data-business="${biz.slug}" async></script>`;
  $('#panel').innerHTML = `
    <h2>Your call link</h2>
    <div class="row"><div class="codebox grow">${esc(url)}</div><button class="btn" id="cp">Copy link</button></div>
    <div class="row" style="margin-top:14px;align-items:flex-start"><div class="qr" id="qr">Making QR code…</div><div class="grow"><p>Print the QR code for your shop door, flyers, receipts and delivery bags. Customers scan it and call you free.</p><button class="btn" id="dlqr">Download QR code</button></div></div>
    <h3 style="margin-top:22px">Tagged links (see which channel brings calls)</h3>
    <div class="list">${links.map(([n, u]) => `<div class="item"><span><b>${esc(n)}</b><br><small class="muted">${esc(u)}</small></span><button class="btn small" data-copy="${esc(u)}">Copy</button></div>`).join('')}</div>
    <h3 style="margin-top:22px">Add a call button to your website</h3>
    <p>Paste this line just before <code>&lt;/body&gt;</code> on any page. It adds a floating “Call us free” button.</p>
    <div class="codebox">${esc(snippet)}</div><p><button class="btn small" id="cps">Copy code</button></p>
    <h2 style="margin-top:28px">Settings</h2>
    <form id="set" class="card">
      <label for="sn">Business name</label><input id="sn" type="text" maxlength="80" value="${esc(biz.name)}">
      <label for="sg">Greeting shown to callers</label><input id="sg" type="text" maxlength="160" value="${esc(biz.greeting)}">
      <label for="sz">Time zone</label><select id="sz">${ZONES.map((z) => `<option ${z === biz.timezone ? 'selected' : ''}>${z}</option>`).join('')}</select>
      <label class="check"><input type="checkbox" id="ao" ${biz.always_open ? 'checked' : ''}> Open all day, every day</label>
      <div id="hrs" class="${biz.always_open ? 'hidden' : ''}">
        <div class="row"><div><label for="ot">Opens</label><input id="ot" type="time" value="${esc(biz.open_time)}"></div><div><label for="ct">Closes</label><input id="ct" type="time" value="${esc(biz.close_time)}"></div></div>
        <div class="row" style="margin-top:8px">${DAYS.map((d, i) => `<label class="check"><input type="checkbox" class="day" value="${i}" ${biz.open_days.includes(i) ? 'checked' : ''}> ${d}</label>`).join('')}</div>
      </div>
      <label class="check"><input type="checkbox" id="rc" ${biz.recording_enabled ? 'checked' : ''}> Ask callers for permission to record calls</label>
      <p class="err" id="serr" role="alert"></p>
      <button class="btn dark">Save settings</button>
    </form>`;
  $('#cp').onclick = () => copy(url); $('#cps').onclick = () => copy(snippet);
  $$('[data-copy]').forEach((b) => (b.onclick = () => copy(b.dataset.copy)));
  $('#ao').onchange = () => $('#hrs').classList.toggle('hidden', $('#ao').checked);
  try {
    await loadQR(); const qr = window.qrcode(0, 'M'); qr.addData(url + '?src=qr'); qr.make();
    const svg = qr.createSvgTag(6, 2); $('#qr').innerHTML = svg; $('#dlqr').onclick = () => download('freecall-qr-' + biz.slug + '.svg', 'image/svg+xml', svg);
  } catch { $('#qr').textContent = 'QR code could not load. Check your connection.'; $('#dlqr').disabled = true; }
  $('#set').onsubmit = async (e) => {
    e.preventDefault();
    const patch = { name: $('#sn').value.trim(), greeting: $('#sg').value.trim(), timezone: $('#sz').value, always_open: $('#ao').checked, open_time: $('#ot').value || '08:00', close_time: $('#ct').value || '20:00', open_days: $$('.day').filter((c) => c.checked).map((c) => Number(c.value)), recording_enabled: $('#rc').checked };
    if (patch.name.length < 2) { $('#serr').textContent = 'Enter a business name.'; return; }
    const { data, error } = await sb.from('businesses').update(patch).eq('id', biz.id).select().single();
    if (error) { $('#serr').textContent = error.message; return; }
    biz = data; toast('Settings saved');
  };
}

// ---------------- Banners (platform announcement, suspension, admin link) ----------------
async function loadBanners() {
  const out = [];
  if (biz.suspended) out.push('<div class="card" style="margin-top:12px;border-color:var(--stop)"><b>This call line is suspended.</b> Customers cannot call you right now. Please contact freecall.ng support.</div>');
  const [{ data: st }, { data: isAdmin }] = await Promise.all([sb.rpc('public_settings'), sb.rpc('is_platform_admin')]);
  if (st && st.announcement) out.push('<div class="card" style="margin-top:12px;background:var(--danfo)">' + esc(st.announcement) + '</div>');
  const b = $('#banners'); if (b) b.innerHTML = out.join('');
  if (isAdmin && $('#adminLink')) $('#adminLink').classList.remove('hidden');
}

// ---------------- Account ----------------
function renderAccount() {
  $('#panel').innerHTML = `
    <h2>Your account</h2>
    <form id="pf" class="card">
      <label for="an">Your name (shown to callers and teammates)</label><input id="an" type="text" maxlength="60" value="${esc(me.display_name)}">
      <label for="ae">Email</label><input id="ae" type="email" value="${esc(session.user.email || '')}" disabled>
      <p class="muted" style="margin:.5em 0 0">Role: ${esc(me.role)} · Business: ${esc(biz.name)}</p>
      <p class="err" id="pe" role="alert"></p><button class="btn dark">Save name</button></form>
    <h2 style="margin-top:24px">Your plan</h2>
    <div class="card" id="planBox"><p class="muted" style="margin:0">Loading…</p></div>
    <h2 style="margin-top:24px">Change password</h2>
    <form id="pw" class="card">
      <label for="np">New password (at least 8 characters)</label><input id="np" type="password" autocomplete="new-password" minlength="8">
      <label for="np2">Repeat new password</label><input id="np2" type="password" autocomplete="new-password" minlength="8">
      <p class="err" id="we" role="alert"></p><button class="btn dark">Update password</button></form>
    <p style="margin-top:24px"><button class="btn stop" id="so">Sign out on this device</button></p>`;
  loadPlan();
  $('#pf').onsubmit = async (e) => {
    e.preventDefault();
    const { error } = await sb.rpc('update_profile', { p_name: $('#an').value });
    if (error) { $('#pe').textContent = error.message; return; }
    me.display_name = $('#an').value.trim(); trackPresence(); toast('Name saved');
  };
  $('#pw').onsubmit = async (e) => {
    e.preventDefault();
    const a = $('#np').value;
    if (a.length < 8) { $('#we').textContent = 'Password must be at least 8 characters.'; return; }
    if (a !== $('#np2').value) { $('#we').textContent = 'The two passwords do not match.'; return; }
    const { error } = await sb.auth.updateUser({ password: a });
    if (error) { $('#we').textContent = error.message; return; }
    $('#np').value = ''; $('#np2').value = ''; $('#we').textContent = ''; toast('Password updated');
  };
  $('#so').onclick = signOut;
}

const PLAN_LINKS = Object.assign({
  starter: 'https://whop.com/checkout/plan_wSDYMMEXbb1Uk',
  growth: 'https://whop.com/checkout/plan_PX23nfDToJeMN',
  business: 'https://whop.com/checkout/plan_CSenutPwIWXV8',
}, cfg.PLAN_LINKS || {});
const PLAN_ORDER = ['free', 'starter', 'growth', 'business'];
async function loadPlan() {
  const box = $('#planBox'); if (!box) return;
  const { data: p, error } = await sb.rpc('my_plan');
  if (error || !p) { box.innerHTML = '<p class="muted" style="margin:0">Plan details are not available yet.</p>'; return; }
  const lim = (v, unit) => (v == null ? 'Unlimited ' + unit : Number(v).toLocaleString() + ' ' + unit);
  const rank = PLAN_ORDER.indexOf(p.code);
  const owner = me.role === 'owner';
  const ups = PLAN_ORDER.slice(rank + 1).filter((c) => PLAN_LINKS[c]);
  const names = { starter: 'Starter $5/mo', growth: 'Growth $15/mo', business: 'Business $39/mo' };
  box.innerHTML = `<p style="margin:0 0 6px"><b>${esc(p.name)}</b>${p.price_usd > 0 ? ' · $' + p.price_usd + '/month' : ' · free'}</p>
    <p class="muted" style="margin:0">Team members: ${p.members} of ${p.max_agents == null ? 'unlimited' : p.max_agents} · Call minutes this month: ${Number(p.minutes_used).toLocaleString()} of ${p.included_minutes == null ? 'unlimited' : Number(p.included_minutes).toLocaleString()} · Recordings kept ${p.retention_days == null ? 'without limit' : p.retention_days + ' days'}, then deleted automatically.</p>
    ${p.included_minutes != null && p.minutes_used > p.included_minutes ? '<p class="err" style="margin:8px 0 0">You are over your included minutes. Calls keep working. Please upgrade.</p>' : ''}
    ${owner && ups.length ? `<p style="margin:12px 0 4px">Upgrade (pay with the email <b>${esc(session.user.email || '')}</b> so your plan switches on by itself):</p><div class="row">${ups.map((c) => `<a class="btn small dark" target="_blank" rel="noopener" href="${esc(PLAN_LINKS[c])}">${esc(names[c] || c)}</a>`).join(' ')}</div>` : ''}
    ${owner && p.expires_at ? `<p class="muted" style="margin:8px 0 0">Plan ends ${esc(fmtTime(p.expires_at))}. Pay again to extend it by 30 days.</p>` : ''}
    ${owner ? '<div id="bachsBox"></div>' : ''}
    ${!owner ? '<p class="muted" style="margin:10px 0 0">Only the business owner can change the plan.</p>' : ''}`;
  if (owner) bachsButtons(PLAN_ORDER.slice(Math.max(rank, 1)), names);
}

// Pay with Bachs (cards, bank transfer, mobile money). One 30-day payment per tap. Extends the plan if you pay again.
async function bachsButtons(codes, names) {
  const box = $('#bachsBox'); if (!box || !codes.length) return;
  const on = await fetch('/api/bachs-checkout', { cache: 'no-store' }).then((r) => r.json()).catch(() => ({}));
  if (!on.enabled || !$('#bachsBox')) return;
  box.innerHTML = `<p style="margin:12px 0 4px">Or pay 30 days at a time with <b>Bachs</b> (bank transfer, card, mobile money):</p><div class="row">${codes.map((c) => `<button class="btn small" data-bachs="${esc(c)}">${esc(names[c] || c)}</button>`).join(' ')}</div><p class="err" id="bachsErr" role="alert"></p>`;
  $$('[data-bachs]').forEach((b) => (b.onclick = async () => {
    b.disabled = true; $('#bachsErr').textContent = '';
    try {
      const { data } = await sb.auth.getSession();
      const r = await fetch('/api/bachs-checkout', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (data.session ? data.session.access_token : '') }, body: JSON.stringify({ plan: b.dataset.bachs }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.url) throw new Error(j.error || 'Could not start the payment.');
      location.href = j.url;
    } catch (e) { $('#bachsErr').textContent = e.message; b.disabled = false; }
  }));
}
if (new URLSearchParams(location.search).get('paid') === '1') setTimeout(() => toast('Payment received. Your plan updates within a minute.', 6000), 1500);

boot();
