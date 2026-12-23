/**
 * RRE Tally — shows when the open company is not approved (waiting, needs information, rejected, suspended) and follows the decision
 * of the RRE administrator without the person closing or reopening anything.
 * The server is the source of truth (it refuses the work, see core/companyGate.js); this only explains it and refreshes the screen.
 * It asks the server every 15 seconds (and when the window comes back or the connection returns), so a missed notification is harmless.
 */
(function () {
  'use strict';
  let last = null, timer = null, busy = false;
  const COLORS = { PENDING_APPROVAL: '#b45309', MORE_INFO: '#b45309', REJECTED: '#b91c1c', SUSPENDED: '#b91c1c' };
  const TITLES = { PENDING_APPROVAL: 'Waiting for approval', MORE_INFO: 'More information needed', REJECTED: 'Company request rejected', SUSPENDED: 'Company suspended' };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function banner(d) {
    let b = document.getElementById('co-status-banner');
    if (d.status === 'APPROVED') { if (b) b.remove(); return; }
    if (!b) {
      b = document.createElement('div'); b.id = 'co-status-banner'; b.setAttribute('role', 'status');
      b.style.cssText = 'position:sticky;top:0;z-index:45;color:#fff;padding:8px 14px;font-size:13px;display:flex;gap:10px;align-items:center;flex-wrap:wrap';
      const h = document.getElementById('header-ribbon'); if (h && h.parentNode) h.parentNode.insertBefore(b, h.nextSibling); else document.body.prepend(b);
    }
    b.style.background = COLORS[d.status] || '#b45309';
    b.innerHTML = `<strong>${esc(TITLES[d.status] || d.status)}.</strong><span>${esc(d.message || '')}${d.reason ? ' <em>' + esc(d.reason) + '</em>' : ''}</span>${d.request ? `<span style="opacity:.85">Request ${esc(d.request.request_no)}</span>` : ''}`;
  }

  async function check() {
    if (busy) return; busy = true;
    try {
      const r = await fetch('/api/company-status', { cache: 'no-store' });
      if (!r.ok) return;
      const d = (await r.json()).data; if (!d) return;
      if (d.setup_required) { location.replace('login.html#mycompany'); return; } // a new account creates its company before anything else opens
      banner(d);
      if (last && last !== d.status) { // the administrator decided: refresh what is on screen from the server
        const was = last; last = d.status;
        if (d.status === 'APPROVED' && window.showToast) try { window.showToast('The company is approved. You can work now.'); } catch (e) { /* cosmetic */ }
        if (d.status === 'APPROVED' || was === 'APPROVED') setTimeout(() => location.reload(), 600);
      }
      last = d.status;
    } catch (e) { /* offline: the next check (or the connection coming back) tries again */ }
    finally { busy = false; }
  }
  function start() { if (timer) return; check(); timer = setInterval(check, 15000); }
  window.addEventListener('online', check);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(start, 1500)); else setTimeout(start, 1500);
  window.RRECompanyStatus = { check };
})();
