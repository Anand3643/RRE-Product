/** RRE Tally — currency settings: base currency, additional currencies, exchange rates with effective dates, history and a conversion check. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const base = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  async function call(path, method, body) {
    const res = await fetch(`${base()}/currency${path}`, { method: method || 'GET', cache: 'no-store', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) throw new Error(j.error || `Request failed (${res.status})`);
    return j.data;
  }
  const msg = (t, bad) => { const el = $('cur-msg'); el.textContent = t || ''; el.className = 'text-[11px] ' + (bad ? 'text-red-700' : 'text-emerald-700'); };
  const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  let all = [];
  const options = (rows, chosen) => rows.map((c) => `<option value="${esc(c.code)}"${c.code === chosen ? ' selected' : ''}>${esc(c.code)} — ${esc(c.name)}</option>`).join('');
  const box = 'border border-slate-200 rounded-lg p-3 bg-slate-50 space-y-2';
  const field = 'border border-slate-300 rounded p-1.5 bg-white';
  const button = 'px-3 py-1.5 bg-[#1f3a52] text-white rounded font-bold';

  async function render(chosen) {
    const s = await call('/settings');
    $('cur-base').innerHTML = options(all, s.base.code);
    $('cur-base').disabled = !s.can_change_base;
    $('cur-base-note').textContent = s.can_change_base ? 'Can be changed only until the first voucher, opening balance or exchange rate is entered.' : 'Fixed: figures have already been entered in this currency.';
    $('cur-on').checked = s.enabled;
    $('cur-more').classList.toggle('hidden', !s.enabled);
    $('cur-add-code').innerHTML = '<option value="">Choose a currency…</option>' + options(all.filter((c) => c.code !== s.base.code && !s.currencies.some((x) => x.code === c.code)));
    const sel = chosen || $('cur-code').value || (s.currencies[0] && s.currencies[0].code) || '';
    $('cur-code').innerHTML = options(s.currencies, sel);
    $('cur-rates').classList.toggle('hidden', !s.currencies.length);
    $('cur-base-code').textContent = s.base.code;
    await history();
  }
  async function history() {
    const code = $('cur-code').value;
    const rows = code ? await call(`/rates/${encodeURIComponent(code)}`) : [];
    $('cur-history').innerHTML = rows.length
      ? '<table class="w-full"><thead><tr class="text-left text-slate-500"><th>Effective from</th><th class="text-right">Rate</th><th class="pl-3">Entered by</th></tr></thead><tbody>'
        + rows.map((r) => `<tr class="border-t border-slate-200"><td>${esc(r.effective_date)}</td><td class="text-right font-mono">${esc(r.rate)}</td><td class="pl-3">${esc(r.created_by || '')}</td></tr>`).join('') + '</tbody></table>'
      : '<div class="text-slate-500">No rate entered yet.</div>';
    $('cur-code-label').textContent = code;
  }
  const act = (fn, done) => async () => { try { msg(''); const chosen = await fn(); await render(chosen); if (done) msg(done); } catch (e) { msg(e.message, true); render().catch(() => {}); } };

  function build() {
    const m = document.createElement('div');
    m.id = 'currencyModal'; m.className = 'modal-backdrop hidden';
    m.innerHTML = `
      <div class="bg-white rounded-xl shadow-2xl max-w-xl w-full border border-slate-300 overflow-hidden text-xs">
        <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center"><span>Currency settings</span><button type="button" id="cur-close" class="text-slate-300 hover:text-white">✕</button></div>
        <div class="p-5 space-y-3 max-h-[75vh] overflow-y-auto">
          <div class="text-amber-800 bg-amber-50 border border-amber-300 rounded p-2">Vouchers cannot yet be entered in a foreign currency. These settings and rates do not change any voucher or report.</div>
          <div class="${box}"><label class="block font-bold text-slate-800">Base currency (your books)<select id="cur-base" class="w-full ${field} font-normal"></select></label><div id="cur-base-note" class="text-[10px] text-slate-500"></div></div>
          <label class="flex items-center gap-2 font-bold text-slate-800"><input type="checkbox" id="cur-on"> Use more than one currency</label>
          <div id="cur-more" class="space-y-3 hidden">
            <div class="${box}"><div class="font-bold text-slate-800">Add a foreign currency</div><div class="flex gap-2"><select id="cur-add-code" class="flex-1 ${field}"></select><button type="button" id="cur-add" class="${button}">Add</button></div></div>
            <div id="cur-rates" class="${box}">
              <div class="font-bold text-slate-800">Exchange rates</div>
              <select id="cur-code" class="w-full ${field}"></select>
              <div class="flex gap-2 items-end"><label class="flex-1">1 <span id="cur-code-label"></span> = how many <span id="cur-base-code"></span><input id="cur-rate" inputmode="decimal" class="w-full ${field} font-mono"></label>
                <label>Effective from<input id="cur-date" type="date" class="w-full ${field}"></label><button type="button" id="cur-save" class="${button}">Save rate</button></div>
              <div id="cur-history" class="max-h-40 overflow-y-auto"></div>
              <div class="flex gap-2 items-end border-t border-slate-200 pt-2"><label class="flex-1">Check a conversion: amount<input id="cur-amount" inputmode="decimal" class="w-full ${field} font-mono"></label><button type="button" id="cur-convert" class="${button}">Convert</button></div>
              <div id="cur-result" class="font-bold"></div>
            </div>
          </div>
          <div id="cur-msg" class="text-[11px]" role="status"></div>
        </div>
      </div>`;
    document.body.appendChild(m);
    m.addEventListener('click', (e) => { if (e.target === m) m.classList.add('hidden'); });
    $('cur-close').addEventListener('click', () => m.classList.add('hidden'));
    $('cur-date').value = today();
    $('cur-base').addEventListener('change', act(async () => { await call('/base', 'PUT', { code: $('cur-base').value }); }, 'Base currency saved.'));
    $('cur-on').addEventListener('change', act(async () => { await call('/settings', 'PUT', { enabled: $('cur-on').checked }); }, 'Saved.'));
    $('cur-add').addEventListener('click', act(async () => { const code = $('cur-add-code').value; if (!code) throw new Error('Choose a currency.'); await call('/currencies', 'POST', { code }); return code; }, 'Currency added.'));
    $('cur-code').addEventListener('change', () => { $('cur-result').textContent = ''; history().catch((e) => msg(e.message, true)); });
    $('cur-save').addEventListener('click', act(async () => { await call('/rates', 'POST', { currency: $('cur-code').value, rate: $('cur-rate').value.trim(), date: $('cur-date').value }); $('cur-rate').value = ''; }, 'Rate saved.'));
    $('cur-convert').addEventListener('click', async () => {
      try { msg(''); const r = await call('/convert', 'POST', { currency: $('cur-code').value, amount: $('cur-amount').value.trim(), date: $('cur-date').value });
        $('cur-result').textContent = `${r.currency} ${r.amount} × ${r.rate} = ${r.base_currency} ${r.base_amount}`; } catch (e) { $('cur-result').textContent = ''; msg(e.message, true); }
    });
    return m;
  }
  async function open() {
    const m = $('currencyModal') || build();
    m.classList.remove('hidden'); msg('');
    try {
      if (!all.length) all = Object.values(Object.fromEntries((await call('/countries')).map((k) => [k.currency.code, k.currency]))).sort((a, b) => a.code.localeCompare(b.code));
      await render();
    } catch (e) { msg(e.message, true); }
  }
  function inject() {
    const after = $('top-company-number');
    if (!after || $('btn-currency')) return;
    const b = document.createElement('button');
    b.id = 'btn-currency'; b.type = 'button'; b.title = 'Currency settings and exchange rates'; b.textContent = '¤ Currencies';
    b.className = 'ml-2 px-2 py-0.5 bg-slate-700 hover:bg-slate-600 text-slate-200 border border-slate-500 rounded text-[10px] font-bold';
    b.addEventListener('click', open);
    after.insertAdjacentElement('afterend', b);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', inject); else inject();
  window.RRECurrency = { open };
})();
