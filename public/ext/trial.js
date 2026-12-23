/**
 * RRE Tally — free-trial watcher (customers on the 48-hour trial only; everyone else: nothing happens).
 * The server owns the clock. This script asks it for the remaining time (never the computer's clock), shows a small countdown,
 * and the moment the server says the trial is over (or refuses a request with TRIAL_EXPIRED) it signs the person out and opens the
 * "Trial expired" page. Nothing is deleted: the company data stays on the server for when a license is activated.
 */
(function () {
  'use strict';
  var DEMO = window.__RRE_DEMO_TRIAL === true; // Trial Demo edition: 48 hours without sign-in, the device itself is the trial
  if (!DEMO && window.__RRE_AUTH_ENABLED !== true) return;
  var KEY = 'tally_user_session', done = false, timer = null, pill = null, left = 0, at = 0, first = true;

  function token() { try { var s = JSON.parse(localStorage.getItem(KEY) || 'null'); return s && s.token; } catch (e) { return null; } }

  // Trial Demo: the moment the time is over, a popup tells the person on the screen they are working on (nothing is closed behind their back)
  function demoPopup() {
    var d = document.createElement('div'); d.id = 'rre-trial-over'; d.setAttribute('role', 'alertdialog'); d.setAttribute('aria-modal', 'true');
    d.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(5,9,22,.82);font-family:Inter,"Segoe UI",system-ui,sans-serif';
    d.innerHTML = '<div style="width:min(460px,100%);background:#fff;color:#0f1a30;border-radius:20px;padding:30px 28px;text-align:center;box-shadow:0 40px 90px -20px rgba(0,0,0,.7)">'
      + '<div style="width:60px;height:60px;border-radius:50%;margin:0 auto 14px;display:grid;place-items:center;background:#fef3c7;font-size:30px">&#9203;</div>'
      + '<h2 style="margin:0 0 8px;font-size:24px">YOUR FREE TRIAL HAS EXPIRED</h2>'
      + '<p style="margin:0 0 20px;color:#475675;font-size:15px;line-height:1.5">SUBSCRIBE FOR ACCESS. Your company, ledgers and vouchers are safe and will be waiting for you.</p>'
      + '<button id="rre-to-buy" style="width:100%;padding:13px;border:0;border-radius:12px;background:linear-gradient(135deg,#f59e0b,#fbbf24);color:#1a1305;font:700 15px inherit;font-family:inherit;cursor:pointer">Subscribe Now</button>'
      + '<button id="rre-to-key" style="width:100%;margin-top:10px;padding:12px;border:1px solid #cbd5e1;border-radius:12px;background:#fff;color:#0f1a30;font:600 14px inherit;font-family:inherit;cursor:pointer">Enter License Key</button></div>';
    document.body.appendChild(d);
    document.getElementById('rre-to-buy').onclick = function () { location.replace('trial-expired.html'); };
    document.getElementById('rre-to-key').onclick = function () { location.replace('trial-expired.html?key=1'); };
    document.getElementById('rre-to-buy').focus();
  }

  function expired() {
    if (done) return; done = true;
    // already over when the program is opened: ask for the license key straight away (mid-work, the popup below does)
    if (DEMO && first) { window.__RRE_REDIRECTING = true; return location.replace('trial-expired.html?key=1'); }
    if (DEMO && document.body) { window.__RRE_TRIAL_EXPIRED = true; if (pill) pill.remove(); return demoPopup(); }
    window.__RRE_TRIAL_EXPIRED = true; window.__RRE_REDIRECTING = true;
    var t = token();
    try { if (t && !DEMO) fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + t }, keepalive: true }); } catch (e) { /* the server ends the session anyway */ }
    try { localStorage.removeItem(KEY); sessionStorage.removeItem('rre_alive'); } catch (e) { /* ignore */ }
    location.replace('trial-expired.html');
  }

  function fmt(ms) {
    var m = Math.max(0, Math.floor(ms / 60000)), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mi = m % 60;
    return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + mi + 'm' : mi + 'm';
  }
  function draw() {
    if (!pill) return;
    var remain = left - (performance.now() - at); // counted from the server's answer with the browser's own stopwatch, not the date
    pill.textContent = '\u23F1 Free trial · ' + fmt(remain) + ' left';
    pill.style.background = remain < 3600e3 ? '#e11d48' : remain < 6 * 3600e3 ? '#f59e0b' : '#2563eb';
    pill.style.color = remain >= 3600e3 && remain < 6 * 3600e3 ? '#1a1305' : '#fff';
    pill.style.animation = remain < 6 * 3600e3 ? 'rreTrialPulse 1.6s ease-in-out infinite' : 'none';
  }
  function show() {
    if (pill) return;
    pill = document.createElement('div'); pill.id = 'rre-trial-pill'; pill.setAttribute('role', 'status');
    pill.style.cssText = 'position:fixed;left:calc(var(--au-rail-w,68px) + 16px);transition:left .35s;bottom:12px;z-index:70;padding:9px 18px;border-radius:999px;color:#fff;border:2px solid #fff;font:800 15px Inter,system-ui,sans-serif;letter-spacing:.01em;box-shadow:0 0 0 3px rgba(37,99,235,.35),0 8px 22px rgba(0,0,0,.4);pointer-events:none;opacity:1';
    if (!document.getElementById('rre-trial-css')) { var st = document.createElement('style'); st.id = 'rre-trial-css'; st.textContent = '@keyframes rreTrialPulse{0%,100%{transform:scale(1)}50%{transform:scale(1.07)}}'; document.head.appendChild(st); }
    document.body.appendChild(pill); setInterval(draw, 30000);
  }

  async function check() {
    clearTimeout(timer); if (done) return;
    var t = token(); if (!t && !DEMO) return;
    var next = 120000;
    try {
      var res = await fetch(DEMO ? '/api/demo/status' : '/api/auth/trial', { cache: 'no-store' });
      if (res.status === 403) { var j = await res.clone().json().catch(function () { return {}; }); if (j.code === 'TRIAL_EXPIRED' || j.code === 'TRIAL_REVOKED') return expired(); }
      else if (res.ok) {
        var d = (await res.json()).data;
        if (d.state === 'expired' || d.state === 'revoked') return expired();
        if (d.state === 'active') { left = d.remaining_ms; at = performance.now(); show(); draw(); next = Math.max(1000, Math.min(30000, d.remaining_ms + 500)); }
        else if (pill) { pill.remove(); pill = null; }
      }
      first = false;
    } catch (e) { next = 30000; /* server not reachable: try again soon; the server refuses everything once the time is over */ }
    timer = setTimeout(check, next);
  }

  if (DEMO) { // any screen's request refused with TRIAL_EXPIRED sends the person to the "Trial expired" page at once
    var nativeFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      return nativeFetch(input, init).then(function (res) {
        if (res.status === 403) res.clone().json().then(function (j) { if (j && j.code === 'TRIAL_EXPIRED') expired(); }).catch(function () {});
        return res;
      });
    };
  }
  window.RRETrial = { expired: expired, check: check };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', check); else check();
})();
