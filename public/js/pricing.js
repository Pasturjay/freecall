// Shows plan prices in naira as well as dollars. Billing stays in the currency your checkout uses; this is for reading only.
// Set the rate in config.js:  NGN_PER_USD: 1500
(function () {
  var rate = Number((window.FREECALL_CONFIG || {}).NGN_PER_USD) || 0, bar = document.getElementById('cur');
  if (!bar || !rate) return;
  bar.hidden = false;
  function set(c) {
    document.querySelectorAll('[data-usd]').forEach(function (b) { var u = Number(b.dataset.usd); b.textContent = c === 'NGN' && u ? '\u2248 \u20A6' + (Math.round(u * rate / 100) * 100).toLocaleString() : '$' + u; });
    bar.querySelectorAll('[data-cur]').forEach(function (a) { a.style.background = a.dataset.cur === c ? 'rgba(245,184,0,.25)' : ''; });
    try { localStorage.setItem('fc_cur', c); } catch (e) { /* ignore */ }
  }
  bar.addEventListener('click', function (e) { var a = e.target.closest('[data-cur]'); if (a) { e.preventDefault(); set(a.dataset.cur); } });
  var saved = 'USD'; try { saved = localStorage.getItem('fc_cur') || 'USD'; } catch (e) { /* ignore */ }
  set(saved);
})();
