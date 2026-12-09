// Shared sign-in screens: sign in, create account, forgot password, set new password, check email.
import { report } from './sec.js';
import { sb, cfg, $, esc } from './lib.js';

const GOOGLE = !!cfg.GOOGLE_LOGIN;
const nice = (e) => {
  const m = (e && e.message) || 'Something went wrong. Please try again.';
  if (/invalid login credentials/i.test(m)) return 'Wrong email or password.';
  if (/email not confirmed/i.test(m)) return 'Please confirm your email first. Check your inbox, or resend the email below.';
  if (/rate limit|too many|429/i.test(m) || (e && e.status === 429)) return 'Too many tries. Please wait a few minutes and try again.';
  if (/password should be at least|weak/i.test(m)) return 'Choose a stronger password of at least 8 characters.';
  if (/user already registered/i.test(m)) return 'That email already has an account. Try signing in.';
  if (/banned|user is banned/i.test(m)) return 'This account has been blocked. Contact support.';
  return m;
};

function shell(opts, inner) {
  return `<div class="top"><div class="wrap"><a class="logo" href="/">${esc(opts.brand || 'freecall.ng')}</a></div></div><div class="stripe"></div>
  <div class="wrap panel" style="max-width:430px">${opts.note ? `<div class="card" style="margin-bottom:14px">${esc(opts.note)}</div>` : ''}${inner}</div>`;
}
const pwField = (id, label, auto) => `<label for="${id}">${label}</label><input id="${id}" type="password" autocomplete="${auto}" minlength="8" required>`;
const showPw = (ids) => `<label class="check"><input type="checkbox" id="showpw"> Show password</label>`;
function wireShow(ids) { const c = $('#showpw'); if (c) c.onchange = () => ids.forEach((i) => { $('#' + i).type = c.checked ? 'text' : 'password'; }); }

export function renderAuth(root, opts = {}, mode = 'in', prefillEmail = '') {
  const redirect = location.origin + (opts.redirectPath || '/app');
  const go = (m, e) => renderAuth(root, opts, m, e);

  if (mode === 'in' || mode === 'up') {
    const up = mode === 'up';
    root.innerHTML = shell(opts, `
      <h1 style="font-size:2rem">${up ? 'Create your account' : (opts.signInTitle || 'Sign in')}</h1>
      ${GOOGLE ? `<button class="btn" style="width:100%" id="goog" type="button">Continue with Google</button><p class="muted" style="text-align:center;margin:10px 0">or use email</p>` : ''}
      <form id="f" class="card" novalidate>
        ${up ? '<label for="nm">Your name</label><input id="nm" type="text" autocomplete="name" maxlength="60">' : ''}
        <label for="em">Email</label><input id="em" type="email" autocomplete="email" inputmode="email" value="${esc(prefillEmail)}" required>
        ${pwField('pw', up ? 'Password (at least 8 characters)' : 'Password', up ? 'new-password' : 'current-password')}
        ${up ? pwField('pw2', 'Repeat password', 'new-password') : ''}
        ${showPw()}
        ${up ? '<label class="check"><input type="checkbox" id="agree"> <span>I agree to the <a href="/terms" target="_blank" rel="noopener">terms</a> and <a href="/privacy" target="_blank" rel="noopener">privacy notice</a></span></label>' : ''}
        <p class="err" id="err" role="alert"></p>
        <button class="btn dark" style="width:100%" id="go">${up ? 'Create account' : 'Sign in'}</button>
      </form>
      ${up ? '' : '<p style="margin-top:12px"><button class="btn ghost small" id="fg" type="button">Forgot your password?</button></p>'}
      ${opts.allowSignup === false ? '' : `<p><button class="btn ghost small" id="sw" type="button">${up ? 'Have an account? Sign in' : 'New here? Create an account'}</button></p>`}`);
    wireShow(up ? ['pw', 'pw2'] : ['pw']);
    if ($('#sw')) $('#sw').onclick = () => go(up ? 'in' : 'up', $('#em').value);
    if ($('#fg')) $('#fg').onclick = () => go('forgot', $('#em').value);
    if ($('#goog')) $('#goog').onclick = () => sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: redirect } });
    $('#f').onsubmit = async (e) => {
      e.preventDefault();
      const email = $('#em').value.trim(), password = $('#pw').value, err = $('#err');
      err.textContent = '';
      if (!/^\S+@\S+\.\S+$/.test(email)) { err.textContent = 'Enter a valid email address.'; return; }
      if (password.length < 8) { err.textContent = 'Password must be at least 8 characters.'; return; }
      if (up) {
        if (password !== $('#pw2').value) { err.textContent = 'The two passwords do not match.'; return; }
        if (!$('#agree').checked) { err.textContent = 'Please accept the terms to continue.'; return; }
      }
      $('#go').disabled = true;
      const res = up
        ? await sb.auth.signUp({ email, password, options: { emailRedirectTo: redirect, data: { name: ($('#nm').value || '').trim() } } })
        : await sb.auth.signInWithPassword({ email, password });
      if (res.error) {
        if (!up) report('auth.fail', { target: email, where: location.pathname.slice(0, 20) });
        err.textContent = nice(res.error); $('#go').disabled = false;
        if (/not confirmed/i.test(res.error.message)) setTimeout(() => go('check', email), 1500);
        return;
      }
      if (up && !res.data.session) go('check', email); // email confirmation is switched on
      // otherwise onAuthStateChange takes the person into the app
    };
    return;
  }

  if (mode === 'check') {
    root.innerHTML = shell(opts, `
      <h1 style="font-size:2rem">Check your email</h1>
      <div class="card"><p>We sent a confirmation link to <b>${esc(prefillEmail)}</b>. Click it, then come back and sign in.</p>
      <p class="muted">Not there? Look in spam. If the address already has an account, we may not send a new email. Try signing in or resetting your password.</p>
      <p class="err" id="err" role="alert"></p><p class="muted" id="ok"></p>
      <button class="btn" id="re" type="button">Resend email</button></div>
      <p style="margin-top:12px"><button class="btn ghost small" id="back" type="button">Back to sign in</button></p>`);
    $('#back').onclick = () => go('in', prefillEmail);
    $('#re').onclick = async () => {
      $('#re').disabled = true; $('#err').textContent = '';
      const { error } = await sb.auth.resend({ type: 'signup', email: prefillEmail, options: { emailRedirectTo: redirect } });
      if (error) { $('#err').textContent = nice(error); $('#re').disabled = false; } else { $('#ok').textContent = 'Sent again. It can take a minute.'; setTimeout(() => { if ($('#re')) $('#re').disabled = false; }, 30000); }
    };
    return;
  }

  if (mode === 'forgot') {
    root.innerHTML = shell(opts, `
      <h1 style="font-size:2rem">Reset your password</h1>
      <form id="f" class="card" novalidate><p>Enter your email and we will send you a link to choose a new password.</p>
        <label for="em">Email</label><input id="em" type="email" autocomplete="email" inputmode="email" value="${esc(prefillEmail)}" required>
        <p class="err" id="err" role="alert"></p><p id="ok"></p>
        <button class="btn dark" style="width:100%" id="go">Send reset link</button></form>
      <p style="margin-top:12px"><button class="btn ghost small" id="back" type="button">Back to sign in</button></p>`);
    $('#back').onclick = () => go('in', $('#em').value);
    $('#f').onsubmit = async (e) => {
      e.preventDefault();
      const email = $('#em').value.trim();
      if (!/^\S+@\S+\.\S+$/.test(email)) { $('#err').textContent = 'Enter a valid email address.'; return; }
      $('#go').disabled = true; $('#err').textContent = '';
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: redirect });
      if (error && (error.status === 429 || /rate|too many/i.test(error.message))) { $('#err').textContent = nice(error); $('#go').disabled = false; return; }
      // Same message whether or not the email exists, so nobody can probe for accounts.
      $('#ok').textContent = 'If that email has an account, a reset link is on its way. It can take a minute. Check spam too.';
    };
    return;
  }

  if (mode === 'reset') {
    root.innerHTML = shell(opts, `
      <h1 style="font-size:2rem">Choose a new password</h1>
      <form id="f" class="card" novalidate>
        ${pwField('pw', 'New password (at least 8 characters)', 'new-password')}${pwField('pw2', 'Repeat new password', 'new-password')}${showPw()}
        <p class="err" id="err" role="alert"></p><button class="btn dark" style="width:100%" id="go">Save new password</button></form>`);
    wireShow(['pw', 'pw2']);
    $('#f').onsubmit = async (e) => {
      e.preventDefault();
      const p = $('#pw').value;
      if (p.length < 8) { $('#err').textContent = 'Password must be at least 8 characters.'; return; }
      if (p !== $('#pw2').value) { $('#err').textContent = 'The two passwords do not match.'; return; }
      $('#go').disabled = true;
      const { error } = await sb.auth.updateUser({ password: p });
      if (error) { $('#err').textContent = nice(error); $('#go').disabled = false; return; }
      history.replaceState(null, '', location.pathname);
      if (opts.onPasswordChanged) opts.onPasswordChanged();
    };
  }
}

export const isRecoveryLink = () => /type=recovery/.test(location.hash);
