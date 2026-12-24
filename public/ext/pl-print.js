/**
 * RRE Tally — printing the Profit & Loss Account: every Print first asks for the preferences (with / without narration, period,
 * orientation), shows a preview, then prints or saves it as a PDF. The document comes from /api/reports/profit-loss/print.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const api = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');

  function query() {
    return new URLSearchParams({ from: $('plp-from').value, date: $('plp-to').value, narration: document.querySelector('input[name="plp-narration"]:checked').value, orientation: $('plp-orientation').value }).toString();
  }
  const say = (text) => { $('plp-msg').textContent = text || ''; };
  const ready = (on) => { $('plp-print').disabled = $('plp-pdf').disabled = !on; };

  let latest = 0;
  async function preview() {
    const mine = ++latest;
    ready(false); say('Preparing the preview…');
    try {
      const r = await fetch(`${api()}/reports/profit-loss/print?${query()}`);
      const text = await r.text();
      if (!r.ok) { let m = text; try { m = JSON.parse(text).error; } catch (e) { /* not JSON */ } throw new Error(m); }
      if (mine !== latest) return;
      $('plp-frame').onload = () => { if (mine === latest) { ready(true); say(''); } };
      $('plp-frame').srcdoc = text;
    } catch (e) { say(`The preview could not be made: ${e.message}`); }
  }
  function print() {
    try { const w = $('plp-frame').contentWindow; w.focus(); w.print(); } catch (e) { say('Could not open the print dialog.'); }
  }
  async function pdf() {
    say('Making the PDF…');
    try {
      const r = await fetch(`${api()}/reports/profit-loss/pdf?${query()}`);
      if (!r.ok) throw new Error(`Request failed (${r.status})`);
      if (!String(r.headers.get('Content-Type')).includes('application/pdf')) { say('In the print window choose "Save as PDF".'); return print(); } // running in a plain browser
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement('a'); a.href = url; a.download = `Profit-and-Loss_${$('plp-from').value}_${$('plp-to').value}.pdf`;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
      say('PDF saved.');
    } catch (e) { say(`The PDF could not be made: ${e.message}`); }
  }

  function open() {
    let m = $('plPrintModal');
    if (!m) {
      m = document.createElement('div');
      m.id = 'plPrintModal'; m.className = 'modal-backdrop hidden'; m.setAttribute('data-rre-nodirty', '');
      m.innerHTML = `
        <div class="bg-white rounded-xl shadow-2xl max-w-4xl w-full border border-slate-300 overflow-hidden text-xs">
          <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center"><span>Print Profit &amp; Loss — preferences</span><button type="button" id="plp-close" class="text-slate-300 hover:text-white">✕</button></div>
          <div class="p-4 space-y-2">
            <div class="flex flex-wrap items-end gap-4">
              <fieldset class="flex gap-3 items-center"><label class="font-bold"><input type="radio" name="plp-narration" value="1"> With narration</label><label class="font-bold"><input type="radio" name="plp-narration" value="0" checked> Without narration</label></fieldset>
              <label>From<input type="date" id="plp-from" class="block border border-slate-300 rounded p-1 bg-white"></label>
              <label>To<input type="date" id="plp-to" class="block border border-slate-300 rounded p-1 bg-white"></label>
              <label>Paper<select id="plp-orientation" class="block border border-slate-300 rounded p-1 bg-white"><option value="portrait">A4 portrait</option><option value="landscape">A4 landscape</option></select></label>
            </div>
            <iframe id="plp-frame" title="Print preview" class="w-full border border-slate-300 bg-white" style="height:55vh"></iframe>
            <div class="flex items-center gap-2">
              <button type="button" id="plp-print" class="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold">Print</button>
              <button type="button" id="plp-pdf" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold">Export as PDF</button>
              <button type="button" id="plp-design" class="px-3 py-1.5 bg-slate-200 hover:bg-slate-300 rounded font-bold">Print design (header, footer, logo)</button>
              <span id="plp-msg" class="text-slate-600"></span>
            </div>
          </div>
        </div>`;
      document.body.appendChild(m);
      m.addEventListener('click', (e) => { if (e.target === m) m.classList.add('hidden'); });
      $('plp-close').addEventListener('click', () => m.classList.add('hidden'));
      $('plp-design').addEventListener('click', () => window.RREPrintDesign.open({ docType: 'profit_loss', title: 'Profit and Loss', onSave: preview, getHtml: () => window.RREPrintDesign.raw(`${api()}/reports/profit-loss/print?${query()}`) }));
      m.addEventListener('change', preview);
      $('plp-print').addEventListener('click', print);
      $('plp-pdf').addEventListener('click', pdf);
    }
    const per = reportPeriod();
    $('plp-from').value = per.from; $('plp-to').value = per.to;
    document.querySelector('input[name="plp-narration"][value="0"]').checked = true;
    m.classList.remove('hidden');
    preview();
  }
  window.openProfitLossPrint = open;

  const onProfitLoss = () => { const v = $('view-profit-loss'); return !!v && !v.classList.contains('hidden'); };
  // the toolbar's Print button, Alt+P and Ctrl+P ask the same preferences while the Profit & Loss is on screen
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[onclick="window.print()"]');
    if (b && onProfitLoss()) { e.preventDefault(); e.stopImmediatePropagation(); open(); }
  }, true);
  window.addEventListener('keydown', (e) => {
    if ((e.altKey || e.ctrlKey || e.metaKey) && e.code === 'KeyP' && onProfitLoss()) { e.preventDefault(); e.stopImmediatePropagation(); open(); }
  }, true);
})();
