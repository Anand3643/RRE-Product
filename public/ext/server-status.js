/**
 * RRE Tally — says plainly when the application's server is not answering (the screens would otherwise just stay empty:
 * no company name, no groups, imports "losing the connection").
 */
(function () {
  'use strict';
  let misses = 0;
  function banner(text) {
    let el = document.getElementById('rre-server-banner');
    if (!text) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('div'); el.id = 'rre-server-banner'; el.setAttribute('role', 'alert');
      el.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:100000;background:#b91c1c;color:#fff;font:bold 13px Arial,sans-serif;padding:10px 16px;text-align:center';
      document.body.appendChild(el);
    }
    el.textContent = text;
  }
  async function check() {
    let problem = null;
    try {
      const r = await fetch((typeof API_BASE !== 'undefined' ? API_BASE : '/api') + '/masters/groups', { cache: 'no-store' });
      if (r.status >= 500) { const j = await r.json().catch(() => ({})); problem = 'The books cannot be read: ' + (j.error || 'server error ' + r.status); }
    } catch (e) { problem = 'The application\'s server is not answering, so nothing can be shown or saved.'; }
    misses = problem ? misses + 1 : 0;
    if (!problem) banner(null);
    else if (misses >= 2) banner(problem + ' Close the program completely and open it again. If this stays, send the file "desktop_runtime.log" (Help menu).');
    setTimeout(check, problem ? 4000 : 30000);
  }
  window.addEventListener('load', check);
})();
