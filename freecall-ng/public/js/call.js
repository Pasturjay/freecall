// Customer-facing call page: freecall.ng/<slug>
import { sb, cfg, configured, $, esc, fmtDur, clientKey, isInAppBrowser, pickAudioMime, extForMime, configMissingHTML, playRemote, primeAudio, retryPlay, levelMeter } from './lib.js';
import { CallPeer } from './rtc.js';

const main = $('#main');
const params = new URLSearchParams(location.search);
const slug = decodeURIComponent(location.pathname.replace(/^\/+|\/+$/g, '').split('/')[0] || '').toLowerCase();
const source = (params.get('src') || 'link').slice(0, 80);
if (params.get('embed')) document.body.classList.add('embed');

let biz = null, callId = null, peer = null, pollTimer = null, tickTimer = null, presenceCh = null, agentsOnline = 0;
let started = 0, ended = false, stopMeter = null;

const PHONE = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.6a1 1 0 0 1-.25 1z"/></svg>';

function render(html) { main.innerHTML = html; }
function say(t) { const e = $('#status'); if (e) e.textContent = t; }

function isOpenNow(b) {
  if (b.always_open) return true;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: b.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
    const get = (t) => parts.find((p) => p.type === t).value;
    const dayIdx = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
    const now = get('hour') + ':' + get('minute');
    return b.open_days.includes(dayIdx) && now >= b.open_time && now < b.close_time;
  } catch { return true; }
}

async function init() {
  if (!configured) return render(configMissingHTML());
  if (!slug) return render('<h1>freecall.ng</h1><p>Add a business link, for example freecall.ng/your-shop.</p>');
  const { data, error } = await sb.rpc('public_business', { p_slug: slug });
  if (error || !data) { return render('<h1>Line not found</h1><p>This call link does not exist. Check the spelling and try again.</p>'); }
  biz = data;
  if (biz.suspended) { return render('<h1>' + esc(biz.name) + '</h1><p>This call line is temporarily unavailable. Please try again later.</p>'); }
  document.title = 'Call ' + biz.name + ' free';
  // Listen for which agents are online (presence only, we do not announce ourselves).
  presenceCh = sb.channel('agents-' + biz.id, { config: { presence: { key: 'visitor-' + clientKey().slice(0, 8) } } });
  presenceCh.on('presence', { event: 'sync' }, () => {
    const st = presenceCh.presenceState();
    agentsOnline = Object.values(st).flat().filter((p) => p.role === 'agent' && p.status === 'available' && !p.busy).length;
    if ($('#avail')) showHome();
  }).subscribe();
  showHome();
}

function showHome() {
  const open = isOpenNow(biz);
  const avail = agentsOnline > 0;
  render(`
    <h1>${esc(biz.name)}</h1>
    <p>${esc(biz.greeting)}</p>
    <p id="avail">${open
      ? (avail ? '<span class="pill go">Agents online</span>' : '<span class="pill">All agents may be busy. You can wait in line.</span>')
      : '<span class="pill stop">Closed right now</span>'}</p>
    ${open ? `<button class="callbtn" id="callBtn" aria-label="Call ${esc(biz.name)} free">${PHONE}<span>Call free</span></button>
    <p class="muted" style="margin:0 auto 10px">Uses your internet data, not airtime. About 1 to 2 MB for a 5 minute call.</p>` : ''}
    <p><button class="btn ghost small" id="msgBtn">${open ? 'Prefer to leave a message?' : 'Leave a message'}</button></p>
    <p class="muted" style="font-size:.8rem;margin:14px auto 0">Not for emergencies. If someone is in danger, call your local emergency number.</p>`);
  const cb = $('#callBtn'); if (cb) cb.onclick = beforeCall;
  $('#msgBtn').onclick = showMessageForm;
}

function beforeCall() {
  if (isInAppBrowser() && !navigator.mediaDevices) {
    return render(`<h1>Open in your browser</h1><p>This app blocks the microphone. Tap the menu (…) and choose “Open in browser”, or copy the link below into Chrome or Safari.</p><div class="codebox">${esc(location.origin + '/' + slug)}</div><p style="margin-top:14px"><button class="btn ghost" id="msgBtn">Leave a message instead</button></p>`),
      ($('#msgBtn').onclick = showMessageForm);
  }
  if (!biz.recording_enabled) return startCall(false);
  render(`
    <h1>Before you call</h1>
    <div class="card"><p>This business may record calls to check service quality and train staff. The recording is kept private by the business.</p>
    <p class="muted" style="margin:0">See our <a href="/privacy" target="_blank" rel="noopener">privacy notice</a>.</p></div>
    <p style="margin-top:16px"><button class="btn dark" id="yes" style="width:100%">Call and allow recording</button></p>
    <p><button class="btn" id="no" style="width:100%">Call without recording</button></p>
    <p><button class="btn ghost small" id="back">Back</button></p>`);
  $('#yes').onclick = () => startCall(true);
  $('#no').onclick = () => startCall(false);
  $('#back').onclick = showHome;
}

async function startCall(consent) {
  primeAudio(); // inside the tap, so the agent's voice is allowed to play
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
  } catch (e) {
    const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    return render(`<h1>${denied ? 'Microphone is blocked' : 'No microphone found'}</h1>
      <p>${denied ? (isInAppBrowser() ? 'This app may block the microphone. Tap the menu (…) and choose “Open in browser”, then try again.' : 'Allow the microphone in your browser settings for this site, then try again.') : 'Connect or enable a microphone, then try again.'}</p>
      <p><button class="btn" id="retry">Try again</button></p>
      <p><button class="btn ghost small" id="msgBtn">Leave a message instead</button></p>`),
      ($('#retry').onclick = showHome), ($('#msgBtn').onclick = showMessageForm);
  }
  render('<h1>Connecting…</h1><p id="status">Setting up your call</p>');
  try {
    const { data, error } = await sb.rpc('start_call', { p_slug: slug, p_source: source, p_referrer: (document.referrer || '').slice(0, 200), p_consent: consent, p_client_key: clientKey() });
    if (error) throw error;
    callId = data; ended = false;
    peer = new CallPeer({
      callId, role: 'customer', localStream: stream,
      onRemoteStream: (s) => playRemote(s),
      onState: (st) => { if (st === 'connected') onConnected(); else if (st === 'failed' || st === 'lost') finish('The connection dropped. You can call again.', false); },
      onHangup: () => finish('The agent ended the call.', true),
      onStats: (st) => callStats(st),
    });
    await peer.start();
    showWaiting();
    poll(); pollTimer = setInterval(poll, 3000);
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    render(`<h1>Could not connect</h1><p>${esc(e.message || 'Something went wrong.')}</p><p><button class="btn" id="back">Back</button></p>`);
    $('#back').onclick = showHome;
  }
}

function showWaiting() {
  started = Date.now();
  render(`<h1>Please hold</h1>
    <div class="card" style="text-align:center"><div class="big" id="pos">…</div><p id="status" style="margin:0">Finding an agent</p></div>
    <p class="muted" id="waited" style="margin-top:12px"></p>
    <p><button class="btn stop" id="cancel">Cancel</button></p>
    <p id="vmOffer" class="hidden"><button class="btn ghost small" id="msgBtn">Taking long? Leave a message instead</button></p>`);
  $('#cancel').onclick = () => finish('Call cancelled.', false);
  tickTimer = setInterval(() => {
    const w = Math.round((Date.now() - started) / 1000);
    if ($('#waited')) $('#waited').textContent = 'Waiting ' + fmtDur(w);
    if (w > 90 && $('#vmOffer')) $('#vmOffer').classList.remove('hidden');
  }, 1000);
  setTimeout(() => { const b = $('#msgBtn'); if (b) b.onclick = async () => { await leave(); showMessageForm(); }; }, 0);
}

async function poll() {
  if (!callId || ended) return;
  const { data } = await sb.rpc('call_info', { p_call_id: callId });
  if (!data || ended) return;
  if (data.status === 'waiting') {
    const pos = data.position || 1;
    if ($('#pos')) { $('#pos').textContent = pos === 1 ? 'You are next' : 'No. ' + pos; say(pos === 1 ? 'An agent will pick up shortly' : 'People ahead of you: ' + (pos - 1)); }
  } else if (data.status === 'active') {
    if ($('#pos') && !$('#talk')) { $('#pos').textContent = 'Connecting…'; say((data.agent || 'An agent') + ' answered'); }
  } else if (data.status === 'ended' || data.status === 'abandoned') {
    finish('The call has ended.', data.status === 'ended');
  }
}

let deaf = 0, mute2 = 0;
function callStats(st) {
  const w = $('#aWarn'); if (!w) return;
  deaf = st.receiving ? 0 : deaf + 1; mute2 = st.sending ? 0 : mute2 + 1;
  if (deaf >= 3) { retryPlay(); w.dataset.s = '1'; w.textContent = 'You cannot hear the agent? Tap the yellow button to turn on sound, or raise your volume.'; w.classList.remove('hidden'); }
  else if (mute2 >= 3) { w.dataset.s = '1'; w.textContent = 'Your voice is not being sent. Check your microphone is on.'; w.classList.remove('hidden'); }
  else if (w.dataset.s) { delete w.dataset.s; w.classList.add('hidden'); }
}
function onConnected() {
  if ($('#talk')) return;
  clearInterval(tickTimer);
  const t0 = Date.now();
  render(`<h1>You're connected</h1><div class="card" style="text-align:center"><div class="big" id="talk">0:00</div><p style="margin:0">Speak normally. The agent can hear you.</p></div>
    <div class="meters"><div><small>Agent</small><div class="lv" id="lvR"><i></i></div></div><div><small>You</small><div class="lv" id="lvL"><i></i></div></div></div><p class="warn2 hidden" id="aWarn"></p>
    <p style="margin-top:16px"><button class="btn" id="mute">Mute</button> <button class="btn stop" id="hang">End call</button></p>`);
  tickTimer = setInterval(() => { if ($('#talk')) $('#talk').textContent = fmtDur((Date.now() - t0) / 1000); }, 1000);
  let muted = false, loud = 0; const mt0 = Date.now();
  if (stopMeter) stopMeter();
  const lm = levelMeter(peer.localStream, (v) => { loud = Math.max(loud, v); const e = $('#lvL i'); if (e) e.style.transform = 'scaleX(' + v + ')'; });
  const rm = peer.remoteStream ? levelMeter(peer.remoteStream, (v) => { const e = $('#lvR i'); if (e) e.style.transform = 'scaleX(' + v + ')'; }) : () => {};
  const ck = setInterval(() => { const w = $('#aWarn'); if (!w || w.dataset.s) return; const quiet = Date.now() - mt0 > 6000 && loud < 0.03; w.classList.toggle('hidden', !quiet); if (quiet) w.textContent = 'We cannot hear your microphone. Check it is not muted, then speak.'; }, 2000);
  stopMeter = () => { lm(); rm(); clearInterval(ck); stopMeter = null; };
  $('#mute').onclick = () => { muted = !muted; peer.setMuted(muted); $('#mute').textContent = muted ? 'Unmute' : 'Mute'; };
  $('#hang').onclick = () => finish('Call ended.', true);
}

async function leave() {
  clearInterval(pollTimer); clearInterval(tickTimer); if (stopMeter) stopMeter();
  if (callId && !ended) { ended = true; await sb.rpc('end_call', { p_call_id: callId }); }
  if (peer) { peer.close(true); peer = null; }
}

async function finish(msg, offerRating) {
  if (ended && !peer) return;
  const id = callId;
  await leave();
  if (offerRating && id) {
    render(`<h1>${esc(msg)}</h1><p>How was the call?</p><div class="stars" role="group" aria-label="Rate the call">${[1, 2, 3, 4, 5].map((n) => `<button data-n="${n}" aria-label="${n} out of 5">☆</button>`).join('')}</div><p><button class="btn ghost small" id="skip">Skip</button></p>`);
    $('.stars').onclick = async (e) => {
      const n = e.target.dataset && e.target.dataset.n; if (!n) return;
      await sb.rpc('rate_call', { p_call_id: id, p_rating: Number(n) });
      render('<h1>Thank you</h1><p>Your feedback helps this business improve.</p><p><button class="btn" id="again">Call again</button></p>'); $('#again').onclick = showHome;
    };
    $('#skip').onclick = showHome;
  } else {
    render(`<h1>${esc(msg)}</h1><p><button class="btn" id="again">Back</button></p><p><button class="btn ghost small" id="msgBtn">Leave a message</button></p>`);
    $('#again').onclick = showHome; $('#msgBtn').onclick = showMessageForm;
  }
}

// ---- Leave a message (voice note, text, or callback request) ----
let rec = null, recChunks = [], recBlob = null, recMime = '', recTimer = null;
function showMessageForm() {
  recBlob = null;
  render(`<h1>Leave a message</h1>
    <div class="card" style="text-align:left">
      <label for="nm">Your name</label><input id="nm" type="text" autocomplete="name" maxlength="80">
      <label for="ph">Phone or WhatsApp number (so they can call you back)</label><input id="ph" type="tel" autocomplete="tel" maxlength="30">
      <label for="tx">Message</label><textarea id="tx" maxlength="1000"></textarea>
      <div class="row" style="margin-top:10px"><button class="btn small" id="recBtn" type="button">Record a voice note</button><span id="recInfo" class="muted"></span></div>
      <p class="err" id="err"></p>
      <button class="btn dark" id="send" style="width:100%">Send message</button>
    </div>
    <p><button class="btn ghost small" id="back">Back</button></p>`);
  $('#back').onclick = showHome;
  $('#recBtn').onclick = toggleRecord;
  $('#send').onclick = sendMessage;
}

async function toggleRecord() {
  const btn = $('#recBtn'), info = $('#recInfo');
  if (rec && rec.state === 'recording') { rec.stop(); return; }
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    recMime = pickAudioMime(); recChunks = [];
    rec = new MediaRecorder(s, recMime ? { mimeType: recMime } : undefined);
    rec.ondataavailable = (e) => e.data.size && recChunks.push(e.data);
    rec.onstop = () => {
      s.getTracks().forEach((t) => t.stop()); clearInterval(recTimer);
      recBlob = new Blob(recChunks, { type: recMime || 'audio/webm' });
      if ($('#recBtn')) { $('#recBtn').textContent = 'Record again'; $('#recInfo').textContent = 'Voice note ready (' + Math.round(recBlob.size / 1024) + ' KB)'; }
    };
    rec.start(); btn.textContent = 'Stop recording';
    let sec = 0; recTimer = setInterval(() => { sec++; info.textContent = fmtDur(sec) + ' (max 1:30)'; if (sec >= 90) rec.stop(); }, 1000);
  } catch { $('#err').textContent = 'Microphone is blocked. You can still type a message.'; }
}

async function sendMessage() {
  const name = $('#nm').value.trim(), phone = $('#ph').value.trim(), body = $('#tx').value.trim();
  if (!recBlob && !body) { $('#err').textContent = 'Type a message or record a voice note.'; return; }
  if (!phone && !body.includes('@')) { $('#err').textContent = 'Add a phone number so the business can reach you.'; return; }
  const btn = $('#send'); btn.disabled = true; btn.textContent = 'Sending…';
  try {
    let path = null;
    if (recBlob) {
      path = biz.id + '/' + crypto.randomUUID() + '.' + extForMime(recMime || 'audio/webm');
      const up = await sb.storage.from('voicemails').upload(path, recBlob, { contentType: recMime || 'audio/webm' });
      if (up.error) throw up.error;
    }
    const { error } = await sb.rpc('leave_message', { p_slug: slug, p_call_id: callId, p_kind: recBlob ? 'voicemail' : 'callback', p_name: name, p_phone: phone, p_body: body, p_voice_path: path });
    if (error) throw error;
    render('<h1>Message sent</h1><p>The business will get back to you.</p><p><button class="btn" id="home">Done</button></p>'); $('#home').onclick = showHome;
  } catch (e) {
    $('#err').textContent = e.message || 'Could not send. Please try again.'; btn.disabled = false; btn.textContent = 'Send message';
  }
}

// If the customer closes the page mid-call, tell the server so agents are not left ringing.
addEventListener('pagehide', () => {
  if (callId && !ended && configured) {
    try { fetch(cfg.SUPABASE_URL + '/rest/v1/rpc/end_call', { method: 'POST', keepalive: true, headers: { apikey: cfg.SUPABASE_ANON_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_call_id: callId }) }); } catch { /* ignore */ }
    try { peer && peer.close(true); } catch { /* ignore */ }
  }
});

init();
