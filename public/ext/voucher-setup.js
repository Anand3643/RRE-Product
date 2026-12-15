/**
 * RRE Tally — voucher screen helpers:
 *   1. Voucher numbering settings (company setting; also reachable from Company Alteration, F3)
 *   2. A search box over long ledger / item lists
 *   3. "+ New Ledger" on the Dr / Cr grid and the Contra panel
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const api = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');

  // ------------------------------------------------------------------ 1. numbering settings
  async function openNumbering() {
    let m = $('numberingModal');
    if (!m) {
      m = document.createElement('div');
      m.id = 'numberingModal'; m.className = 'modal-backdrop hidden'; m.setAttribute('data-rre-nodirty', '');
      m.innerHTML = `
        <div class="bg-white rounded-xl shadow-2xl max-w-4xl w-full border border-slate-300 overflow-hidden text-xs">
          <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center"><span>Voucher Numbering (this company)</span><button type="button" id="num-close" class="text-slate-300 hover:text-white">✕</button></div>
          <div class="p-4 space-y-2 max-h-[75vh] overflow-auto">
            <div class="text-slate-600">Automatic: the next number is given when the voucher is saved. Manual: you type it; a number already used is refused. Put <b>{FY}</b> in a prefix or suffix (e.g. PAY/{FY}/) for a separate series each financial year. Vouchers already saved keep their numbers. <b>Deleted numbers</b> (automatic numbering): <b>Reuse the last</b> gives the number after the highest one still saved; <b>Fill gaps</b> gives the lowest free number; <b>Never reuse</b> always counts on.</div>
            <table class="w-full"><thead><tr class="text-left text-slate-500"><th class="p-1">Voucher type</th><th class="p-1">Numbering</th><th class="p-1">Prefix</th><th class="p-1">Suffix</th><th class="p-1">Starts at</th><th class="p-1">Digits</th><th class="p-1">Deleted numbers</th><th class="p-1">Next number</th></tr></thead><tbody id="num-rows"></tbody></table>
            <div class="flex items-center gap-3"><button type="button" id="num-save" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold">Save numbering</button><span id="num-msg"></span></div>
          </div>
        </div>`;
      document.body.appendChild(m);
      m.addEventListener('click', (e) => { if (e.target === m) m.classList.add('hidden'); });
      $('num-close').addEventListener('click', () => m.classList.add('hidden'));
      $('num-save').addEventListener('click', saveNumbering);
    }
    m.classList.remove('hidden'); say('');
    try {
      const j = await (await fetch(`${api()}/vouchers/settings/numbering`)).json();
      if (!j.success) throw new Error(j.error);
      draw(j.data);
    } catch (e) { say(e.message, true); }
  }
  const say = (text, bad) => { const el = $('num-msg'); if (el) { el.textContent = text; el.className = bad ? 'text-red-700' : 'text-emerald-700'; } };
  function draw(rows) {
    const input = (cls, value, extra) => `<input class="${cls} border border-slate-300 rounded p-1 bg-white font-mono" value="${esc(value)}" ${extra}>`;
    $('num-rows').innerHTML = rows.map((r) => `<tr data-type="${esc(r.voucher_type)}">
      <td class="p-1 font-bold">${esc(r.voucher_type)}</td>
      <td class="p-1"><select class="n-method border border-slate-300 rounded p-1 bg-white"><option value="auto"${r.method === 'auto' ? ' selected' : ''}>Automatic</option><option value="manual"${r.method === 'manual' ? ' selected' : ''}>Manual</option></select></td>
      <td class="p-1">${input('n-prefix w-28', r.prefix, 'maxlength="20"')}</td><td class="p-1">${input('n-suffix w-20', r.suffix, 'maxlength="20"')}</td>
      <td class="p-1">${input('n-start w-20', r.start_number, 'type="number" min="1"')}</td><td class="p-1">${input('n-padding w-14', r.padding, 'type="number" min="1" max="10"')}</td>
      <td class="p-1"><select class="n-reuse border border-slate-300 rounded p-1 bg-white">${[['last', 'Reuse the last'], ['fill', 'Fill gaps'], ['never', 'Never reuse']].map(([v, t]) => `<option value="${v}"${r.reuse === v ? ' selected' : ''}>${t}</option>`).join('')}</select></td>
      <td class="p-1 font-mono n-next">${esc(r.next)}</td></tr>`).join('');
  }
  async function saveNumbering() {
    const series = [...$('num-rows').querySelectorAll('tr')].map((tr) => ({ voucher_type: tr.dataset.type, method: tr.querySelector('.n-method').value, prefix: tr.querySelector('.n-prefix').value,
      suffix: tr.querySelector('.n-suffix').value, start_number: Number(tr.querySelector('.n-start').value), padding: Number(tr.querySelector('.n-padding').value), reuse: tr.querySelector('.n-reuse').value }));
    say('Saving…');
    try {
      const j = await (await fetch(`${api()}/vouchers/settings/numbering`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ series }) })).json();
      if (!j.success) throw new Error(j.error);
      draw(j.data); say('Saved.');
      const view = $('view-voucher');
      if (view && !view.classList.contains('hidden') && typeof appState !== 'undefined' && !appState.editingVoucher) {
        $('v-no').value = ''; $('bill-ref-name').value = ''; loadVoucherNumber($('v-select-type').value);
      }
    } catch (e) { say(e.message, true); }
  }
  window.openNumberingSettings = openNumbering;

  const linkButton = (text, onClick, cls) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = cls || 'text-blue-600 hover:underline font-normal text-[11px]'; b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
  };

  // ------------------------------------------------------------------ 2. search over long lists
  const SEARCHABLE = '#v-party-ledger, #view-voucher .entry-ledger, #view-voucher .item-select, #c-from, #c-to';
  const MIN_OPTIONS = 9; // short lists are quicker to pick from directly
  function attachSearch(select) {
    if (select._search) return;
    const box = document.createElement('input');
    box.type = 'search'; box.placeholder = 'Search…'; box.setAttribute('aria-label', 'Search this list'); box.setAttribute('data-rre-nodirty', ''); box.autocomplete = 'off';
    box.className = 'rre-list-search w-full border border-slate-200 rounded px-1.5 py-0.5 mb-0.5 bg-white text-[11px] font-normal';
    select._search = box; select._all = null;
    select.parentNode.insertBefore(box, select);
    const filter = () => {
      // the full list is whatever the app last put there; remember it while a filter is on
      if (!select._all || !select._filtered) select._all = [...select.options];
      const words = box.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const keep = select.value;
      const hits = select._all.filter((o) => words.every((w) => o.textContent.toLowerCase().includes(w)));
      select._filtered = words.length > 0;
      select.replaceChildren(...(words.length ? hits : select._all));
      const next = hits.some((o) => o.value === keep) || !words.length ? keep : hits[0] && hits[0].value;
      if (next) select.value = next;
      box.title = words.length && !hits.length ? 'Nothing matches' : '';
      if (select.value !== keep) select.dispatchEvent(new Event('change', { bubbles: true }));
    };
    box.addEventListener('input', (e) => { e.stopPropagation(); filter(); });
    box.addEventListener('change', (e) => e.stopPropagation());
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); select.focus(); } });
  }
  function scan() {
    document.querySelectorAll(SEARCHABLE).forEach((s) => {
      // the app refilled the list while a filter was typed: start again from the new list
      if (s._filtered && s._all && [...s.options].some((o) => !s._all.includes(o))) { s._filtered = false; s._search.value = ''; }
      const total = s._filtered ? s._all.length : s.options.length;
      if (total >= MIN_OPTIONS) attachSearch(s);
      if (s._search) s._search.style.display = total >= MIN_OPTIONS ? '' : 'none';
    });
  }

  // ------------------------------------------------------------------ 3. buttons
  function inject() {
    const vNo = $('v-no');
    if (vNo && !$('btn-numbering')) {
      const b = linkButton('⚙ Numbering', openNumbering); b.id = 'btn-numbering';
      vNo.insertAdjacentElement('afterend', b);
    }
    for (const id of ['section-accounting-voucher', 'section-contra']) {
      const sec = $(id);
      if (sec && !sec.querySelector('.rre-new-ledger')) {
        const row = document.createElement('div'); row.className = 'rre-new-ledger text-right';
        row.appendChild(linkButton('Alt+C: Alter Ledger', () => window.RREQuickAlter.alter()));
        row.appendChild(linkButton('+ New Ledger', () => openModal('createLedgerModal'), 'text-blue-600 hover:underline font-normal text-[11px] ml-3'));
        sec.insertBefore(row, sec.firstChild);
      }
    }
    const form = $('form-alter-company');
    if (form && !$('btn-numbering-company')) {
      const b = linkButton('Voucher numbering settings…', openNumbering); b.id = 'btn-numbering-company';
      form.appendChild(b);
    }
  }
  function start() {
    inject(); scan();
    const view = $('view-voucher');
    if (view) {
      let queued = false;
      new MutationObserver(() => { if (queued) return; queued = true; setTimeout(() => { queued = false; scan(); }, 50); }).observe(view, { childList: true, subtree: true });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
