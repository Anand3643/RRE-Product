/**
 * RRE Tally — first start of a new installation: ask for the business details (the company profile form), and show the installed version.
 */
(function () {
  'use strict';
  const ASKED = 'rre_first_company_asked';
  async function json(url) { try { return await (await fetch(url)).json(); } catch (e) { return null; } }

  async function start() {
    const v = await json('/api/system/update-status');
    const el = document.getElementById('update-current-ver');
    if (el && v && v.current_version) el.textContent = `Release 5.0 (v${v.current_version})`;

    if (localStorage.getItem(ASKED) || typeof openAlterCompany !== 'function') return;
    const info = await json('/api/gateway/info');
    const d = info && info.data;
    if (!d || !d.company || d.company.name !== 'My Company' || !d.is_clean_slate) return; // only an untouched new installation
    for (let i = 0; i < 40 && !(appState.currentUser && appState.company && appState.currentView !== 'view-login'); i++) await new Promise((r) => setTimeout(r, 250));
    if (!appState.currentUser || appState.currentView === 'view-login') return;
    localStorage.setItem(ASKED, '1');
    openAlterCompany();
    const form = document.getElementById('form-alter-company');
    if (!form) return;
    form.company_name.value = ''; form.formal_name.value = '';
    if (!document.getElementById('first-run-note')) {
      const note = document.createElement('div');
      note.id = 'first-run-note'; note.className = 'bg-emerald-50 border border-emerald-300 rounded p-2 text-slate-700';
      note.textContent = 'Welcome. Enter your business details to set up your company. You can change them later with F3.';
      form.insertBefore(note, form.firstChild);
    }
    form.company_name.focus();
  }
  if (document.readyState === 'complete') start(); else window.addEventListener('load', start);
})();
