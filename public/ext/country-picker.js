/** RRE Tally — searchable country box for company creation. It shows the currency that goes with the country and what is not yet supported. */
(function () {
  'use strict';
  let cache = null, seq = 0;
  const load = () => cache || (cache = fetch('/api/currency/countries', { cache: 'no-store' }).then((r) => r.json()).then((j) => j.data).catch(() => { cache = null; return []; }));
  const pick = new WeakMap();

  async function mount(box, onChange) {
    if (!box) return;
    const list = await load(), id = 'rre-countries-' + (++seq);
    box.innerHTML = `<label class="block font-bold text-slate-700">Country *<input type="search" list="${id}" data-country placeholder="Click to see all countries, or type to search" autocomplete="off" class="w-full border border-slate-300 rounded p-1.5 bg-white font-normal"></label>
      <datalist id="${id}"></datalist><div class="text-[10px] text-slate-500" data-info></div><div class="hidden mt-1 text-[11px] text-amber-800 bg-amber-50 border border-amber-300 rounded p-1.5" data-warn></div>`;
    const input = box.querySelector('[data-country]'), dl = box.querySelector('datalist');
    list.forEach((k) => { const o = document.createElement('option'); o.value = k.name; dl.appendChild(o); });
    const apply = () => {
      const k = list.find((c) => c.name.toLowerCase() === input.value.trim().toLowerCase()) || null;
      const changed = pick.get(box) !== k; pick.set(box, k);
      box.querySelector('[data-info]').textContent = k ? `Currency: ${k.currency.name} (${k.currency.code}, ${k.currency.symbol})${k.tax_supported ? ' · Tax: ' + k.tax_regime : ''}` : '';
      const warn = box.querySelector('[data-warn]');
      warn.classList.toggle('hidden', !k || k.tax_supported);
      if (k && !k.tax_supported) warn.textContent = `Not yet ready for ${k.name}: tax calculation is not supported yet (only India GST and UAE VAT are). Do not use the GST features for this company.`;
      if (k && changed && onChange) onChange(k);
    };
    input.addEventListener('input', apply);
    // The browser lists only names matching the text in the box: empty it on entry so that every country is offered.
    input.addEventListener('focus', () => { input.value = ''; });
    // left without choosing: put the current choice back
    input.addEventListener('blur', () => { const k = pick.get(box); if (!input.value.trim() && k) input.value = k.name; });
    const india = list.find((c) => c.code === 'IN');
    if (india) { input.value = india.name; apply(); }
  }
  const selected = (box) => (box && pick.get(box)) || null;
  /** First day of the current financial year for that country. */
  const fyStart = (k) => { const n = new Date(), y = n.getFullYear() - (n.getMonth() + 1 < k.fy_month ? 1 : 0); return `${y}-${String(k.fy_month).padStart(2, '0')}-01`; };
  window.RRECountry = { mount, selected, fyStart };
})();
