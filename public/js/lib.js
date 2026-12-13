// Shared helpers for freecall.ng pages.
export const cfg = window.FREECALL_CONFIG || {};
export const configured = !!(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY &&
  !cfg.SUPABASE_URL.includes('YOUR-PROJECT') && !cfg.SUPABASE_ANON_KEY.includes('YOUR-ANON'));
export const sb = configured && window.supabase
  ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY)
  : null;

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = (s) => String((s == null ? '' : s)).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(sec / 60), s = sec % 60;
  return m + ':' + String(s).padStart(2, '0');
}
export const fmtTime = (iso) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function toast(msg, ms = 3500) {
  const t = document.createElement('div');
  t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

// localStorage can throw inside some in-app browsers, so wrap it.
export const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};
// Low-data mode: on when the phone asks to save data, the network looks slow, or the person turned it on.
export function lowData() {
  const v = store.get('fc_lowdata');
  if (v === '1') return true; if (v === '0') return false;
  const c = navigator.connection || {};
  return !!c.saveData || ['slow-2g', '2g', '3g'].includes(c.effectiveType);
}
export function setLowData(on) { store.set('fc_lowdata', on ? '1' : '0'); document.body.classList.toggle('lowdata', on); }
export function clientKey() {
  let k = store.get('fc_key');
  if (!k) { k = crypto.randomUUID(); store.set('fc_key', k); }
  return k;
}

const FALLBACK_ICE = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
export async function getIceServers() {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 4000);
    const r = await fetch('/api/ice', { signal: ctl.signal, cache: 'no-store' });
    clearTimeout(t);
    if (!r.ok) throw new Error('ice ' + r.status);
    const d = await r.json();
    return d.iceServers && d.iceServers.length ? d.iceServers : FALLBACK_ICE;
  } catch { return FALLBACK_ICE; }
}

export function isInAppBrowser() {
  return /FBAN|FBAV|Instagram|Line\/|MicroMessenger|TikTok|Snapchat|; wv\)/i.test(navigator.userAgent);
}

// ---- Ringer (no audio files needed) ----
let ac = null, ringTimer = null;
export function unlockAudio() {
  try {
    ac = ac || new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
  } catch { /* ignore */ }
}
function beep(freq, start, dur) {
  if (!ac) return;
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = 'sine'; o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, ac.currentTime + start);
  g.gain.exponentialRampToValueAtTime(0.35, ac.currentTime + start + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + start + dur);
  o.connect(g); g.connect(ac.destination);
  o.start(ac.currentTime + start); o.stop(ac.currentTime + start + dur + 0.05);
}
export function startRinger() {
  if (ringTimer) return;
  const ring = () => { beep(880, 0, 0.25); beep(660, 0.3, 0.25); beep(880, 0.9, 0.25); beep(660, 1.2, 0.25); };
  ring(); ringTimer = setInterval(ring, 2500);
}
export function stopRinger() { if (ringTimer) { clearInterval(ringTimer); ringTimer = null; } }

// A small message pinned to the top of the screen (used when the other person leaves the screen, or our mic stops).
export function banner(id, text, onTap) {
  let b = document.getElementById(id);
  if (!text) { if (b) b.remove(); return; }
  if (!b) { b = document.createElement('div'); b.id = id; b.className = 'peerbanner'; b.setAttribute('role', 'status'); document.body.appendChild(b); }
  b.textContent = text; b.onclick = onTap || null; b.style.cursor = onTap ? 'pointer' : 'default';
}

export function pickAudioMime() {
  const opts = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  if (!window.MediaRecorder) return '';
  return opts.find((m) => MediaRecorder.isTypeSupported(m)) || '';
}
export const extForMime = (m) => (m.includes('mp4') ? 'm4a' : m.includes('ogg') ? 'ogg' : 'webm');

export function configMissingHTML() {
  return '<div class="card"><h2>Setup needed</h2><p>Open <code>public/config.js</code> and paste your Supabase project URL and anon key, then deploy again. The README explains each step.</p></div>';
}

// ---- Call audio ----
// Phones (iPhones especially) only allow sound that a tap started. primeAudio() runs inside the tap that starts or
// answers a call. It deliberately does NOT create a WebAudio AudioContext: on some phones that silences or ducks
// the call audio, which is one way a caller ends up unable to hear the agent.
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
let lastStream = null;
export function primeAudio() {
  try {
    const a = document.getElementById('remote'); if (!a) return;
    a.muted = false; a.volume = 1; a.setAttribute('playsinline', '');
    a.src = SILENT_WAV;
    const p = a.play(); if (p && p.catch) p.catch(() => {});
  } catch { /* ignore */ }
}
function hideSnd() { const b = document.getElementById('snd'); if (b) b.remove(); }
function showSnd() {
  if (document.getElementById('snd')) return;
  const b = document.createElement('button');
  b.id = 'snd'; b.className = 'btn snd'; b.textContent = 'Tap to turn on call sound';
  b.onclick = () => retryPlay(); document.body.appendChild(b);
}
export function retryPlay() {
  const a = document.getElementById('remote'); if (!a || !lastStream) return;
  a.muted = false; a.volume = 1;
  if (a.srcObject !== lastStream) a.srcObject = lastStream;
  const p = a.play();
  if (p && p.then) p.then(hideSnd).catch(showSnd);
}
let audioHooked = false;
// Phones pause the audio element when the screen locks or the app is hidden. Start it again by itself when we are back.
function hookAudio(a) {
  if (audioHooked) return; audioHooked = true;
  a.addEventListener('pause', () => { if (lastStream && lastStream.active && !document.hidden) setTimeout(retryPlay, 150); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && lastStream && lastStream.active) retryPlay(); });
  window.addEventListener('pageshow', () => { if (lastStream && lastStream.active) retryPlay(); });
}
export async function playRemote(stream) {
  const a = document.getElementById('remote'); if (!a) return false;
  hookAudio(a);
  lastStream = stream;
  try { a.pause(); a.removeAttribute('src'); } catch { /* ignore */ }
  a.srcObject = stream; a.muted = false; a.volume = 1;
  try { await a.play(); hideSnd(); return true; } catch { /* blocked: ask for one tap */ }
  showSnd();
  document.addEventListener('pointerdown', retryPlay, { once: true });
  return false;
}
// Put the voice through the loudspeaker on browsers that let you choose (not iPhones).
export async function useSpeaker() {
  const a = document.getElementById('remote');
  try { if (a && a.setSinkId) await a.setSinkId('default'); } catch { /* ignore */ }
}

// ---- Microphones, screenshots, screen sharing ----
export async function listMics() {
  try { return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch { return []; }
}
export async function micStream(deviceId) {
  const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  if (deviceId) audio.deviceId = { exact: deviceId };
  return navigator.mediaDevices.getUserMedia({ audio, video: false });
}
export const canShareScreen = () => !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
// Shrinks a photo or screenshot so it travels fast over a weak connection.
export async function shrinkImage(file, max = 1280, q = 0.72) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not read that picture.'))), 'image/jpeg', q));
}

// ---- AI helper (agent side). Only text the agent typed is sent; never audio, screens or recordings. ----
const redact = (t) => String(t || '').replace(/\b\d{8,}\b/g, '[number]').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]');
let aiOn = null;
export async function aiEnabled() {
  if (aiOn !== null) return aiOn;
  try { const r = await fetch('/api/ai', { cache: 'no-store' }); aiOn = r.ok ? !!(await r.json()).enabled : false; } catch { aiOn = false; }
  return aiOn;
}
export async function aiCall(mode, payload) {
  const { data } = await sb.auth.getSession();
  const clean = {}; for (const [k, v] of Object.entries(payload)) clean[k] = typeof v === 'string' ? redact(v) : Array.isArray(v) ? v.map(redact) : v;
  const r = await fetch('/api/ai', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (data.session ? data.session.access_token : '') }, body: JSON.stringify({ mode, ...clean }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'The AI helper is not available right now.');
  return j;
}

export function levelMeter(stream, onLevel) {
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
    const an = ac.createAnalyser(); an.fftSize = 256;
    ac.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.frequencyBinCount); let raf = 0;
    const tick = () => { an.getByteTimeDomainData(buf); let m = 0; for (const v of buf) m = Math.max(m, Math.abs(v - 128)); onLevel(Math.min(1, m / 50)); raf = requestAnimationFrame(tick); };
    tick();
    return () => { cancelAnimationFrame(raf); try { ac.close(); } catch { /* ignore */ } };
  } catch { return () => {}; }
}

// ---- Dashboard menu: left sidebar on wide screens, header button + slide-in drawer on phones ----
export function initNav(root) {
  const bar = root.querySelector('.bar .wrap'); if (!bar) return;
  root.classList.add('shell'); // old phones cannot use CSS :has(), so the layout hangs off this class
  if (root.querySelector('.bar .burger')) return; // a re-render replaced the page, so add the menu button only when it is missing
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'burger'; b.setAttribute('aria-label', 'Open menu'); b.setAttribute('aria-expanded', 'false');
  b.innerHTML = '<i></i><i></i><i></i>';
  bar.insertBefore(b, bar.firstChild);
  const scrim = document.createElement('div'); scrim.className = 'scrim'; root.appendChild(scrim);
  const set = (open) => { root.classList.toggle('nav-open', open); b.setAttribute('aria-expanded', String(open)); b.setAttribute('aria-label', open ? 'Close menu' : 'Open menu'); };
  b.onclick = () => set(!root.classList.contains('nav-open'));
  scrim.onclick = () => set(false);
  root.addEventListener('click', (e) => { if (e.target.closest('.tabs button')) set(false); }, true);
  addEventListener('keydown', (e) => { if (e.key === 'Escape') set(false); });
  matchMedia('(min-width:900px)').addEventListener('change', (m) => { if (m.matches) set(false); });
}
