// Home page: early access list, and a notice when new sign-ups are paused.
import { sb, configured, $, store } from './lib.js';

if (!configured || !sb) {
  // Without Supabase settings the form cannot save anything, so hide it.
  ['early', 'joinBtn'].forEach((id) => { const e = $('#' + id); if (e) e.classList.add('hidden'); });
} else {
  init();
}

async function init() {
  if (store.get('fc_waitlisted')) showDone();
  try {
    const { data } = await sb.rpc('public_settings');
    if (data && data.signups_open === false) {
      $('#paused').classList.remove('hidden');
      $('#create').classList.add('hidden');
    }
  } catch { /* ignore: settings are optional */ }

  $('#wl').onsubmit = async (e) => {
    e.preventDefault();
    const err = $('#werr'); err.textContent = '';
    if ($('#wh').value) return showDone(); // a bot filled the hidden box; pretend it worked
    const business = $('#wb').value.trim(), contact = $('#wc').value.trim();
    if (business.length < 2) { err.textContent = 'Enter your business name.'; return; }
    if (contact.length < 5) { err.textContent = 'Enter a phone number, WhatsApp number or email so we can reach you.'; return; }
    const src = (new URLSearchParams(location.search).get('src') || 'home').slice(0, 60);
    const row = { business, contact, src, business_type: $('#wt').value || null, team_size: $('#wz').value || null, calls_per_week: $('#wk').value || null, budget: $('#wm').value || null };
    $('#wgo').disabled = true; $('#wgo').textContent = 'Sending…';
    const { error } = await sb.from('waitlist').insert(row); // no .select(): visitors cannot read the list
    if (error) { err.textContent = 'Could not save right now. Please try again in a moment.'; $('#wgo').disabled = false; $('#wgo').textContent = 'Join the list'; return; }
    store.set('fc_waitlisted', '1');
    showDone();
  };
}

function showDone() {
  $('#wl').classList.add('hidden'); $('#wdone').classList.remove('hidden');
}
