/**
 * RRE Tally — multilingual Voice Assistant panel (button at the bottom-left, or Alt+Shift+V).
 * Shows what was heard (editable), what was understood, and the reply in the person's language. Sensitive commands wait for
 * the person to check and confirm. A voucher or ledger said by voice is PREPARED and shown line by line; it is saved only when the
 * person presses Confirm & save (and a possible duplicate needs a second tick). Nothing is guessed: missing details are asked.
 * Audio is sent anywhere only after the person agrees below, and the panel says exactly where.
 */
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const base = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  const $ = (id) => document.getElementById(id);
  let caps = null, prefs = null, context = null, recorder = null, recog = null, pending = null, localRec = null, installTimer = null;

  // Every signed-in person gets the assistant. A customer in the customer portal talks to /api/portal/voice (answers only from their
  // own account); everyone else to /api/voice (their role and modules decide what runs). The server decides; this only picks the door.
  let portalMode = false, sessionUser = null;
  const currentUser = () => { try { return typeof appState !== 'undefined' && appState.currentUser ? appState.currentUser : null; } catch (e) { return null; } };
  const isPortalCustomer = () => { const u = currentUser(); return !!(u && u.role === 'Customer' && !u.own_company); };
  const vpath = () => (portalMode ? '/portal/voice' : '/voice');

  async function call(path, opts = {}) {
    const res = await fetch(`${base()}${vpath()}${path}`, { ...opts, headers: { ...(opts.headers || {}), ...(opts.body && typeof opts.body === 'string' ? { 'Content-Type': 'application/json' } : {}) } });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) { const e = new Error(j.error || `Request failed (${res.status})`); e.status = res.status; e.code = j.code; throw e; }
    return j.data;
  }
  const say = (h, cls) => { const el = $('vx-msg'); if (el) { el.className = 'text-[10px] ' + (cls || 'text-slate-500'); el.innerHTML = h; } };

  // ------------------------------------------------------------------ speaking (text-to-speech)
  /** amounts as a voice reads them correctly: "₹1,23,456.50" -> "123456 rupees and 50 paise" (the screen keeps the usual form) */
  const speakable = (text, prefix) => (prefix !== 'en' ? String(text) : String(text).replace(/(-)?(?:₹|Rs\.?)\s?(-)?([\d,]+)(?:\.(\d+))?/g, (m, a, b, whole, frac) => {
    const p = Number(String(frac || '').padEnd(2, '0').slice(0, 2));
    return `${a || b ? 'minus ' : ''}${whole.replace(/,/g, '')} rupees${p ? ` and ${p} paise` : ''}`;
  }));
  const stopSpeaking = () => { try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) { /* ignore */ } };

  function speak(text, locale) {
    if (!prefs || !prefs.speak_replies || !text) return false;
    if (!('speechSynthesis' in window)) { say('Spoken replies are not available in this window; the reply is shown as text.'); return false; }
    const voices = window.speechSynthesis.getVoices();
    const prefix = String(locale || 'en').split('-')[0].toLowerCase();
    const v = voices.find((x) => x.lang && x.lang.toLowerCase() === String(locale).toLowerCase()) || voices.find((x) => x.lang && x.lang.toLowerCase().startsWith(prefix));
    if (!v) { say(`No voice for this language is installed on this computer (${esc(locale)}), so the reply is shown as text only. You can add a voice in Windows Settings → Time & language → Speech.`); return false; }
    const u = new SpeechSynthesisUtterance(speakable(text, prefix)); u.voice = v; u.lang = v.lang; u.rate = Number(prefs.speech_rate) || 1;
    window.speechSynthesis.cancel(); window.speechSynthesis.speak(u);
    return true;
  }
  /** "Play again" and "Stop" under a reply that was read out */
  function playback(bubble, text, locale) {
    if (!bubble) return;
    const d = document.createElement('div');
    d.className = 'aic-bubble-actions';
    d.innerHTML = '<button type="button" class="vx-play aic-linkbtn">🔊 Play again</button> <button type="button" class="vx-stop aic-linkbtn">■ Stop</button>';
    bubble.appendChild(d);
    d.querySelector('.vx-play').addEventListener('click', () => speak(text, locale));
    d.querySelector('.vx-stop').addEventListener('click', stopSpeaking);
  }

  // ------------------------------------------------------------------ doing what was asked
  /** a screen of the customer portal (public/inv/portal.js) */
  function portalGo(route) {
    try { if (window.RREPortal && typeof window.RREPortal.go === 'function') { window.RREPortal.go(route); return true; } } catch (e) { /* the portal is not open */ }
    return false;
  }
  function openScreen(title) {
    const reg = typeof GOTO_REGISTRY !== 'undefined' ? GOTO_REGISTRY : null;
    const item = reg && reg.find((x) => x.title.toLowerCase().includes(title.toLowerCase()));
    if (!item) return false;
    try { item.action(); return true; } catch (e) { return false; }
  }

  function log(kind, html) {
    const box = $('vx-log'); if (!box) return;
    const d = document.createElement('div');
    d.className = kind === 'you' ? 'aic-msg me' : 'aic-msg';
    d.innerHTML = kind === 'you' ? `<div class="aic-bubble">${html}</div>` : `<div class="aic-avatar sm" aria-hidden="true">🎙</div><div class="aic-bubble">${html}</div>`;
    box.appendChild(d);
    const w = $('vx-welcome'); if (w && kind === 'you') w.classList.add('hidden'); // the conversation has started
    const t = $('vx-thread'); if (t) t.scrollTop = t.scrollHeight;
  }
  /** a short typing indicator while the server works */
  function thinking(on) {
    const old = $('vx-thinking'); if (old) old.remove();
    if (!on) return;
    log('bot', '<div class="aic-typing"><span></span><span></span><span></span><em>Working…</em></div>');
    const box = $('vx-log'); if (box && box.lastElementChild) box.lastElementChild.id = 'vx-thinking';
  }

  let lastText = '', asrConfidence = null, busy = false;
  async function run(text, confirmed, extra = {}) {
    text = String(text || '').trim();
    if (!text && !extra.confirm_token) { say('Type or say something first.'); return; }
    if (busy) return; noteRecent(text); // one command at a time: a double click never runs it twice
    const who = currentUser();
    if (who && sessionUser && (who.username !== sessionUser.username || who.role !== sessionUser.role)) { const p = $('vx-panel'); p.classList.add('hidden'); resetSession(null); open(); return; } // someone else signed in
    if (!extra.overrides && !extra.confirm_token) pendingOverrides = {}; // a new command starts with no earlier answers
    if (text && !confirmed && !extra.overrides) log('you', esc(text));
    if (text) lastText = text;
    say(''); thinking(true); busy = true;
    try {
      const body = { text, context, confirmed: !!confirmed, ...(extra.overrides ? { overrides: extra.overrides } : {}), ...(extra.confirm_token ? { confirm_token: extra.confirm_token, allow_duplicate: !!extra.allow_duplicate } : {}), ...(asrConfidence != null && !extra.confirm_token ? { asr_confidence: asrConfidence } : {}) };
      const r = await call('/execute', { method: 'POST', body: JSON.stringify(body) });
      thinking(false);
      context = r.context || context;
      const lang = r.language || {};
      if (lang.detected) $('vx-lang').innerHTML = `Heard ${esc(lang.detected_name)}${lang.mixed ? ' (mixed)' : ''} · replying in ${esc((caps.understands.find((l) => l.code === lang.reply) || {}).name || lang.reply)}`;
      pending = null; $('vx-confirm').classList.add('hidden');
      const corr = (r.interpretation && r.interpretation.corrections) || [];
      if (corr.length) log('bot', `<span class="aic-muted" style="font-size:12px">I took ${corr.map((c) => `“${esc(c.heard)}” as <b>${esc(c.meant)}</b>`).join(', ')}. If that is wrong, correct the text and run it again.</span>`);
      if (r.status === 'help' && r.action && r.action.help) {
        // a how-to / why question: the Support Centre's answer (the same as the Help & Support panel), with the steps
        const h = r.action.help;
        log('bot', `${esc(r.reply)}${h.steps && h.steps.length ? `<ol style="margin:6px 0 0 18px;font-size:12px">${h.steps.slice(0, 8).map((s) => `<li style="list-style:decimal">${esc(s)}</li>`).join('')}</ol>` : ''}${window.RRESupport ? '<div class="aic-bubble-actions"><button type="button" class="vx-help aic-linkbtn">Open in Help &amp; Support</button></div>' : ''}`);
        const hb = $('vx-log').lastElementChild && $('vx-log').lastElementChild.querySelector('.vx-help');
        if (hb) hb.addEventListener('click', () => window.RRESupport.showAnswer(h, lastText));
      } else if (r.status === 'needs_confirmation') {
        pending = text; $('vx-confirm').classList.remove('hidden');
        log('bot', `${esc(r.reply)}<div class="text-[10px] text-slate-500 mt-0.5">Understood as: ${esc(r.interpretation.intent.title || r.interpretation.intent.query || r.interpretation.intent.kind)}. Correct the text above if it is wrong, then press Confirm.</div>`);
      } else if (r.status === 'ok' && r.action && r.action.type === 'navigate') {
        const ok = openScreen(r.action.title);
        log('bot', esc(r.reply) + (r.action.amount_heard ? `<div class="text-[10px] text-slate-500">Amount heard: ${esc(r.action.amount_heard)} — enter it on the form yourself.</div>` : '') + (ok ? '' : '<div class="text-[10px] text-amber-700">That screen is not available here.</div>'));
      } else if (r.status === 'prepared' && r.action) {
        log('bot', esc(r.reply) + previewHtml(r.action));
        bindPreview(r.action);
      } else if (r.status === 'needs_details' && r.action && r.action.questions) {
        const q = r.action.questions[0];
        log('bot', esc(r.reply) + (q.options && q.options.length ? `<div class="aic-chips" style="margin-top:8px">${q.options.map((o, i) => `<button type="button" class="vx-opt aic-chip" data-i="${i}">${esc(o.label)}</button>`).join('')}</div>` : '<div class="text-[10px] text-slate-500 mt-0.5">Add it to the command and run it again.</div>'));
        const box = $('vx-log').lastElementChild, keepOverrides = { ...((r.action.overrides) || {}) };
        box.querySelectorAll('.vx-opt').forEach((b) => b.addEventListener('click', () => { const o = q.options[+b.dataset.i]; pendingOverrides = { ...pendingOverrides, ...keepOverrides, ...o.set }; run(lastText, false, { overrides: pendingOverrides }); }));
      } else if (r.status === 'low_confidence') {
        log('bot', `${esc(r.reply)}<div class="text-[10px] text-slate-500 mt-0.5">Recognition confidence ${Math.round((r.asr_confidence || 0) * 100)}%. Correct the words above and press Run.</div>`);
        asrConfidence = null; // the person checked / corrected the text: their Run is what counts
      } else if (r.status === 'saved' && r.action) {
        const v = r.action.voucher;
        log('bot', `<span class="aic-badge ok">✓ ${esc(r.reply)}</span>` + (v ? `<div class="aic-bubble-actions"><button type="button" class="vx-open-v aic-linkbtn" data-id="${v.id}">Open the voucher</button></div>` : ''));
        const ob = $('vx-log').lastElementChild.querySelector('.vx-open-v'); if (ob) ob.addEventListener('click', () => { if (typeof viewVoucherDetail === 'function') viewVoucherDetail(+ob.dataset.id); });
        pendingOverrides = {};
        if (typeof loadMasters === 'function') loadMasters();
      } else if (r.status === 'ok' && r.action && r.action.type === 'ledger') {
        if (typeof window.openLedgerStatement === 'function') { const per = typeof reportPeriod === 'function' ? reportPeriod() : {}; window.openLedgerStatement(r.action.id, { from: per.from, to: per.to }); }
        log('bot', esc(r.reply));
      } else if (r.status === 'ok' && r.action && r.action.type === 'answer') {
        log('bot', `${esc(r.reply)}<div class="mt-1 whitespace-pre-wrap text-[11px]">${esc(r.action.answer).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')}</div>`); // escaped first, then **bold**
        if (r.action.portal_route) portalGo(r.action.portal_route);
      } else if (r.status === 'ok' && r.action && r.action.type === 'portal_go') {
        log('bot', esc(r.reply) + (portalGo(r.action.route) ? '' : '<div class="text-[10px] text-amber-700">That screen is not available here.</div>'));
      } else if (r.status === 'ok' && r.action && r.action.type === 'parties') {
        // the people found: a click opens their account statement (staff screens only)
        log('bot', esc(r.reply) + `<ul class="mt-1 space-y-0.5">${r.action.items.map((x) => `<li><button type="button" class="vx-party underline text-indigo-700 text-left" data-id="${x.id}">${esc(x.name)}</button> <span class="text-slate-500">${esc(x.group === 'Sundry Creditors' ? 'supplier' : 'customer')}</span>${x.balance !== undefined ? ` · <span class="font-mono">${money(Math.abs(x.balance))} ${x.balance >= 0 ? 'Dr' : 'Cr'}</span>` : ''}</li>`).join('')}</ul>`);
        $('vx-log').lastElementChild.querySelectorAll('.vx-party').forEach((b) => b.addEventListener('click', () => { if (typeof window.openLedgerStatement === 'function') { const per = typeof reportPeriod === 'function' ? reportPeriod() : {}; window.openLedgerStatement(+b.dataset.id, { from: per.from, to: per.to }); } }));
      } else if (r.status === 'denied') {
        log('bot', `<span class="text-amber-800">${esc(r.reply)}</span>`);
      } else {
        log('bot', esc(r.reply));
      }
      say('');
      if (r.status !== 'needs_details') asrConfidence = null;
      const locale = (caps.understands.find((l) => l.code === lang.reply) || {}).tts_locale || 'en-IN';
      const last = $('vx-log') && $('vx-log').lastElementChild;
      if (speak(r.reply, locale)) playback(last && last.querySelector('.aic-bubble'), r.reply, locale);
    } catch (e) { thinking(false); say(''); log('bot', `<span class="aic-err">${esc(e.message)}</span>`); }
    finally { busy = false; thinking(false); }
  }
  let pendingOverrides = {};

  // the prepared entry: every line, the tax, the total and the warnings; saved only by "Confirm & save"
  const money = (n) => '₹' + (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function previewHtml(a) {
    const p = a.preview;
    const warn = (a.warnings || []).map((w) => `<div class="aic-badge warn" style="display:flex;margin-top:6px;white-space:normal">${esc(w)}</div>`).join('');
    const buttons = (label) => `<div class="aic-row" style="margin-top:10px"><span class="aic-muted" style="font-size:12px">Nothing is saved until you confirm.</span><span style="display:flex;gap:6px"><button type="button" class="vx-cancel aic-btn aic-btn-ghost">Cancel</button><button type="button" class="vx-save aic-btn aic-btn-success" ${p.duplicate_of ? 'disabled' : ''}>${label}</button></span></div>`;
    if (p.kind === 'ledger') return `<div class="aic-card"><div class="aic-row"><span><b>New ledger:</b> ${esc(p.name)}</span><span class="aic-badge">${esc(p.group)}</span></div>${warn}${buttons('Confirm &amp; create')}</div>`;
    return `<div class="aic-card">
      <div class="aic-row"><span class="aic-badge info">${esc(p.type)}</span><span class="aic-muted" style="font-size:12px">${esc(p.date)}${p.date_said ? '' : ' (today)'}</span></div>
      ${p.party ? `<div style="margin-top:6px;font-size:13px">Party <b>${esc(p.party)}</b>${p.new_ledger ? ` <span class="aic-badge info">new ${esc(p.new_ledger.group === 'Sundry Creditors' ? 'supplier' : 'customer')}</span>` : ''}</div>` : ''}
      <table class="aic-table" style="margin-top:6px"><thead><tr><th>Ledger</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead><tbody>
      ${p.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="num">${l.debit ? money(l.debit) : ''}</td><td class="num">${l.credit ? money(l.credit) : ''}</td></tr>`).join('')}
      </tbody><tfoot><tr><td>Total</td><td class="num">${money(p.total)}</td><td class="num">${money(p.total)}</td></tr></tfoot></table>
      ${p.tax ? `<div class="aic-muted" style="font-size:12px;margin-top:4px">Tax: ${esc(p.tax.kind)} ${esc(p.tax.rate)}% ${p.tax.inclusive ? 'included in' : 'added to'} the amount = ${money(p.tax.amount)}</div>` : ''}
      ${p.against ? `<div class="aic-muted" style="font-size:12px">Against bill ${esc(p.against)}</div>` : ''}
      ${warn}
      ${p.duplicate_of ? `<label class="aic-toggle aic-err" style="margin-top:6px;font-weight:600">This is a separate transaction (not ${esc(p.duplicate_of)}) <input type="checkbox" class="vx-dup"></label>` : ''}
      ${buttons('Confirm &amp; save')}</div>`;
  }
  function bindPreview(a) {
    const box = $('vx-log').lastElementChild;
    const save = box.querySelector('.vx-save'), dup = box.querySelector('.vx-dup');
    if (dup) dup.addEventListener('change', () => { save.disabled = !dup.checked; });
    save.addEventListener('click', () => { save.disabled = true; box.querySelector('.vx-cancel').disabled = true; run('', false, { confirm_token: a.token, allow_duplicate: !!(dup && dup.checked) }); });
    box.querySelector('.vx-cancel').addEventListener('click', () => { box.querySelector('.vx-save').disabled = true; box.querySelector('.vx-cancel').disabled = true; pendingOverrides = {}; log('bot', 'Cancelled. Nothing was saved.'); });
  }

  // ------------------------------------------------------------------ listening
  let recognising = false; // a recording is being turned into text: the mic waits, so one command is never sent twice
  let cancelled = false, stoppedByHand = false;
  /** stop and throw the recording away: nothing is recognised or run */
  function cancelListening() { cancelled = true; stopListening(); }
  function stopListening() { try { if (localRec) localRec.stop(); } catch (e) { /* ignore */ } try { if (recorder && recorder.state === 'recording') recorder.stop(); } catch (e) { /* ignore */ } try { if (recog) recog.stop(); } catch (e) { /* ignore */ } }
  const micState = (s) => { const b = $('vx-mic'); if (!b) return; b.classList.toggle('is-listening', s === 'listening'); b.classList.toggle('is-working', s === 'working'); b.title = s === 'listening' ? 'Listening — tap to stop' : s === 'working' ? 'Recognising…' : 'Tap and speak'; b.setAttribute('aria-label', b.title); b.setAttribute('aria-pressed', s === 'listening' ? 'true' : 'false'); const h = $('vx-mic-hint'); if (h) h.textContent = s === 'listening' ? 'Listening… pause when you finish' : s === 'working' ? 'Recognising…' : 'Tap the mic and speak, or type'; };

  /** the language the person said they will speak ('' = detect automatically); remembered on this device */
  const speakLang = () => { const el = $('vx-speak-lang'); return el ? el.value : ''; };
  const langName = (code) => ((caps.understands.find((l) => l.code === code) || {}).name) || code;

  // this person's microphone on THIS device (device ids belong to one browser, so they are remembered here, per user)
  const micKey = () => 'rre.voice.mic.' + ((sessionUser && sessionUser.username) || 'user');
  const chosenMic = () => { try { return localStorage.getItem(micKey()) || ''; } catch (e) { return ''; } };
  function micConstraints() {
    const ns = !prefs || prefs.noise_suppression !== false;
    const c = { channelCount: 1, echoCancellation: true, noiseSuppression: ns, autoGainControl: true };
    if (chosenMic()) c.deviceId = { ideal: chosenMic() }; // "ideal": an unplugged headset falls back to the default microphone
    return c;
  }
  async function listMics() {
    const el = $('vx-mic-dev'); if (!el || !navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
      el.innerHTML = '<option value="">System default</option>' + devs.filter((d) => d.deviceId && d.deviceId !== 'default').map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || 'Microphone ' + (i + 1))}</option>`).join('');
      el.value = devs.some((d) => d.deviceId === chosenMic()) ? chosenMic() : '';
    } catch (e) { /* the list is a convenience */ }
  }

  /** plain-language reasons the microphone could not be used */
  function micError(e) {
    const n = e && e.name;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return 'This window cannot use a microphone. Open RRE over https (or on this computer at localhost), or type the command.';
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'Microphone permission was refused. Allow the microphone for this site (the lock or camera icon in the address bar, or Windows Settings → Privacy → Microphone) and try again.';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No microphone was found. Connect one (or check it is enabled) and try again.';
    if (n === 'NotReadableError' || n === 'AbortError') return 'The microphone is in use by another program or stopped working. Close the other program or reconnect the microphone, then try again.';
    return 'The microphone could not be used: ' + esc((e && e.message) || n || 'unknown error');
  }

  /**
   * End-of-sentence detection: listens to the level of the microphone and stops on its own once the person has spoken and then
   * stayed quiet for a moment, so a long command is not cut off and nobody has to press stop. The quiet level is measured from
   * the room first (background noise), so a fan or traffic does not count as speech.
   */
  function watchSilence(stream, onEnd, { quietMs = 1100, waitMs = 8000 } = {}) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return { stop() {} };
    const ctx = new Ctx(), an = ctx.createAnalyser(); an.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize), t0 = Date.now();
    let floor = null, heard = false, lastLoud = Date.now(), stopped = false;
    const timer = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
      const rms = Math.sqrt(s / buf.length);
      // the room is the quietest moment heard so far; the limit is capped so that someone who starts speaking at once is still heard
      floor = floor == null ? rms : Math.min(floor, rms);
      level(rms);
      const loud = rms > Math.max(0.012, Math.min(floor * 3, 0.04));
      if (loud) { heard = true; lastLoud = Date.now(); }
      if (heard && Date.now() - lastLoud > quietMs) end('done');
      else if (!heard && Date.now() - t0 > waitMs) end('nothing');
    }, 100);
    function end(why) { if (stopped) return; stopped = true; clearInterval(timer); level(0); ctx.close().catch(() => {}); onEnd(why); }
    return { stop() { if (!stopped) { stopped = true; clearInterval(timer); level(0); ctx.close().catch(() => {}); } }, heard: () => heard };
  }
  /** a ring around the microphone that follows the voice, so the person can see they are being heard */
  function level(rms) { const b = $('vx-mic'); if (b) b.style.boxShadow = rms > 0.004 ? `0 0 0 ${Math.min(12, Math.round(rms * 90))}px rgba(99,102,241,.28)` : ''; }
  const cancelButton = () => ' <button type="button" id="vx-cancel-rec" class="underline font-bold">Cancel</button>';
  const bindCancel = () => { const b = $('vx-cancel-rec'); if (b) b.addEventListener('click', cancelListening); };

  /** after any recogniser: show what was heard, then run it (sensitive steps still wait for confirmation) */
  function heardText(d, provider) {
    if (d.no_speech || !d.text) { say('I did not catch any speech. Please try again, a little closer to the microphone.', 'text-amber-700'); return; }
    $('vx-text').value = d.text;
    const lang = d.language ? ` in ${esc(langName(d.language))}` : '';
    const conf = typeof d.confidence === 'number' ? ` · confidence ${Math.round(d.confidence * 100)}%` : '';
    if (d.unreliable) { asrConfidence = 0.4; say(`That recognition looks unreliable — check or correct the text above, then press Run.`, 'text-amber-700'); return; }
    if (d.check_amount) { asrConfidence = 0.4; say('I am not sure of the amount. Check the figure in the box, correct it if needed, then press Run.', 'text-amber-700'); $('vx-text').focus(); return; }
    asrConfidence = typeof d.confidence === 'number' ? d.confidence : null;
    const fixed = (d.amounts_corrected || []).map((c) => `“${esc(c.heard)}” read as <b>${esc(c.meant)}</b>`).join(', ');
    say(`Heard${lang} (${esc(provider)}${conf}).${fixed ? ' ' + fixed + ' — check the amount.' : ''}`);
    run(d.text, false);
  }

  /** record from the microphone with end-of-sentence detection; resolves with the audio, or null when nothing usable was recorded */
  async function record(stream, { maxMs, onLevel }) {
    return new Promise((resolve) => {
      let lost = false, done = false;
      const finish = () => {
        if (done) return; done = true;
        clearTimeout(cap); vad.stop(); stream.getTracks().forEach((t) => t.stop()); micState(lost ? 'idle' : 'working');
        if (lost) { say('The microphone was disconnected while you were speaking, so nothing was sent (part of the command could be missing). Reconnect it and try again.', 'text-red-700'); return resolve(null); }
        resolve(cancelled ? null : stoppedByHand || (vad.heard ? vad.heard() : true)); // stopped by hand: the person decides there was speech
      };
      const vad = watchSilence(stream, (why) => { if (why === 'nothing') { say('I did not hear anything. Check the microphone is not muted, then try again.', 'text-amber-700'); } stopListening(); });
      const cap = setTimeout(stopListening, maxMs);
      stream.getAudioTracks().forEach((t) => { t.onended = () => { lost = true; stopListening(); finish(); }; });
      onLevel({ finish });
    });
  }

  // On-device recognition: record 16 kHz mono audio in the page, send it to this computer's own server, nothing leaves the PC.
  async function listenLocal() {
    let stream;
    cancelled = false; stoppedByHand = false;
    say('Starting the microphone…');
    if (!portalMode) call('/model/warm', { method: 'POST' }).catch(() => {}); // the model loads while the person is speaking
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints() }); }
    catch (e) { say(micError(e), 'text-red-700'); return; }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    let ctx; try { ctx = new Ctx({ sampleRate: 16000 }); } catch (e) { ctx = new Ctx(); } // some browsers (older Safari) record only at the device rate; the server resamples
    const src = ctx.createMediaStreamSource(stream), proc = ctx.createScriptProcessor(4096, 1, 1), chunks = [];
    proc.onaudioprocess = (e) => chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    src.connect(proc); proc.connect(ctx.destination);
    micState('listening'); say(`Listening (on-device${speakLang() ? ', ' + esc(langName(speakLang())) : ', language detected automatically'})… speak, then pause — it stops by itself.` + cancelButton()); bindCancel();
    const got = await record(stream, { maxMs: 25000, onLevel: (h) => { localRec = { stop: () => { localRec = null; h.finish(); } }; } });
    try { proc.disconnect(); src.disconnect(); } catch (e) { /* ignore */ }
    const rate = ctx.sampleRate; await ctx.close().catch(() => {});
    if (!got) { micState('idle'); if (cancelled) say('Cancelled. Nothing was recognised or run.'); return; }
    const n = chunks.reduce((t, c) => t + c.length, 0), pcm = new Int16Array(n); let o = 0;
    for (const c of chunks) for (let i = 0; i < c.length; i++) pcm[o++] = Math.max(-32768, Math.min(32767, Math.round(c[i] * 32767)));
    recognising = true;
    const started = Date.now(), tick = () => say(`Recognising on this computer… ${Math.round((Date.now() - started) / 1000)} s` + cancelButton()) || bindCancel();
    tick(); const ticker = setInterval(() => { if (!cancelled) tick(); }, 1000);
    try {
      const res = await fetch(`${base()}${vpath()}/transcribe?provider=local${speakLang() ? '&language=' + speakLang() : ''}`, { method: 'POST', headers: { 'Content-Type': `audio/pcm;rate=${rate}` }, body: pcm.buffer });
      const j = await res.json().catch(() => ({})); if (!res.ok || !j.success) throw new Error(j.error || 'Recognition failed');
      clearInterval(ticker);
      if (cancelled) say('Cancelled. Nothing was run.'); else heardText(j.data, 'on-device');
    } catch (e) { say(esc(e.message) + ' Nothing was run. Try again, or type the command.', 'text-red-700'); }
    finally { clearInterval(ticker); recognising = false; micState('idle'); }
  }

  async function listenCloud() {
    if (!prefs.cloud_consent) { say('Tick the consent box for the online service first. Nothing is recorded until you do.', 'text-amber-700'); return; }
    let stream;
    cancelled = false; stoppedByHand = false;
    say('Starting the microphone…');
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints() }); }
    catch (e) { say(micError(e), 'text-red-700'); return; }
    const chunks = [];
    try { recorder = new MediaRecorder(stream); } catch (e) { stream.getTracks().forEach((t) => t.stop()); say('This window cannot record audio: ' + esc(e.message), 'text-red-700'); return; }
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const stopped = new Promise((r) => { recorder.onstop = r; });
    const cloud = caps.providers.find((p) => p.id === 'cloud') || {};
    recorder.start(250); micState('listening');
    say(`Listening (${esc(cloud.model || cloud.endpoint_host || 'online service')}${speakLang() ? ', ' + esc(langName(speakLang())) : ', language detected automatically'})… speak, then pause — it stops by itself.`);
    const got = await record(stream, { maxMs: 55000, onLevel: (h) => { const stop = recorder.stop.bind(recorder); recorder.stop = () => { if (recorder.state === 'recording') stop(); h.finish(); }; } });
    await stopped;
    if (!got) { micState('idle'); return; }
    recognising = true; say('Recognising…');
    try {
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      const res = await fetch(`${base()}${vpath()}/transcribe?provider=cloud${speakLang() ? '&language=' + speakLang() : ''}`, { method: 'POST', headers: { 'Content-Type': blob.type }, body: blob });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) {
        // reported, never silently retried with another recogniser: the person decides
        const local = caps.providers.find((p) => p.id === 'local');
        say(esc(j.error || 'Recognition failed') + ' Nothing was run.' + (local && local.available ? ' <button type="button" id="vx-use-local" class="underline font-bold">Use on-device recognition instead</button>' : ''), 'text-red-700');
        const ul = $('vx-use-local'); if (ul) ul.addEventListener('click', () => listenLocal());
        return;
      }
      heardText(j.data, cloud.model || 'online');
    } catch (e) { say(esc(e.message) + ' Nothing was run.', 'text-red-700'); }
    finally { recognising = false; micState('idle'); }
  }

  function listenBrowser() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { say('No speech recognition is set up. Type the command instead, or ask the Owner to set up OpenAI (or another Whisper-compatible service) or install the on-device model from this panel.', 'text-amber-700'); return; }
    if (!prefs.browser_consent) { say('No accurate speech recogniser is set up on this server. The browser\'s own recognition is less accurate and does not detect the language; to use it anyway, tick its consent box below. Or type the command.', 'text-amber-700'); return; }
    const code = speakLang();
    if (!code) { say('Browser recognition cannot detect the language: choose the language you will speak first.', 'text-amber-700'); $('vx-speak-lang').focus(); return; }
    recog = new SR(); recog.lang = (caps.understands.find((l) => l.code === code) || {}).stt_locale || code; recog.interimResults = false; recog.maxAlternatives = 1; recog.continuous = false;
    recog.onresult = (e) => { const r = e.results[0][0]; heardText({ text: r.transcript, language: code, confidence: typeof r.confidence === 'number' && r.confidence > 0 ? r.confidence : null }, 'browser'); };
    recog.onerror = (e) => say(e.error === 'not-allowed' ? micError({ name: 'NotAllowedError' }) : e.error === 'audio-capture' ? micError({ name: 'NotFoundError' }) : e.error === 'no-speech' ? 'I did not hear anything. Try again.' : e.error === 'network' || e.error === 'service-not-allowed' ? 'Browser recognition is not available in this app window (it needs the browser vendor\'s online service). Type the command instead.' : 'Could not recognise: ' + esc(e.error), 'text-red-700');
    recog.onend = () => micState('idle');
    try { recog.start(); micState('listening'); say(`Listening in ${esc(langName(code))} (browser recognition)…`); } catch (e) { say(esc(e.message), 'text-red-700'); }
  }

  function toggleMic() {
    if (localRec || (recorder && recorder.state === 'recording') || (recog && $('vx-mic').classList.contains('is-listening'))) { stoppedByHand = true; stopListening(); return; }
    stopSpeaking(); // do not record the assistant's own voice
    if (recognising || busy) { say('Still working on the last command…'); return; }
    const local = caps.providers.find((p) => p.id === 'local'), cloud = caps.providers.find((p) => p.id === 'cloud');
    // the accurate recognisers first; the browser's own recognition only when neither is set up AND the person opted in to it
    if (cloud && cloud.available && prefs.cloud_consent) listenCloud(); else if (local && local.available) listenLocal(); else if (cloud && cloud.available) listenCloud(); else listenBrowser();
  }

  // ------------------------------------------------------------------ settings
  async function savePrefs(patch, note) {
    try { prefs = await call('/prefs', { method: 'POST', body: JSON.stringify(patch) }); say(note || 'Saved for your account.', 'text-emerald-700'); } catch (e) { say(esc(e.message), 'text-red-700'); }
    renderProviders();
  }

  /** "Try Asking": suggested questions by category, for this company and this role; a tap asks at once. Recent questions are kept for this sign-in only (not stored). */
  const TRY = { cat: 'Suggested', all: false, q: '' };
  const SCREEN_NAMES = { 'view-dashboard': 'this dashboard', 'view-daybook': 'the Day Book', 'view-gst': 'GST', 'view-outstandings': 'Outstandings', 'view-profit-loss': 'Profit & Loss', 'view-balance-sheet': 'the Balance Sheet', 'view-trial-balance': 'the Trial Balance', 'view-stock-summary': 'Stock', 'view-bank-recon': 'Bank', 'view-voucher': 'Vouchers', 'view-quotations': 'Sales', 'view-ratio-analysis': 'Ratios', 'view-report-center': 'Reports' };
  const recentKey = () => 'vx-recent:' + ((sessionUser && sessionUser.username) || (currentUser() || {}).username || '');
  const recents = () => { try { return JSON.parse(sessionStorage.getItem(recentKey()) || '[]'); } catch (e) { return []; } };
  function noteRecent(text) {
    const t = String(text || '').trim(); if (!t || !caps || !caps.library || !caps.library.questions.some((q) => q.text === t)) return;
    try { sessionStorage.setItem(recentKey(), JSON.stringify([t, ...recents().filter((x) => x !== t)].slice(0, 6))); } catch (e) { /* storage may be off */ }
  }
  function renderTry() {
    const el = $('vx-try'); if (!el) return;
    const lib = caps && caps.library;
    if (!lib || !lib.questions.length) { el.classList.add('hidden'); return; }
    el.classList.remove('hidden');
    let view = ''; try { view = typeof appState !== 'undefined' ? appState.currentView : ''; } catch (e) { /* none */ }
    const here = lib.questions.filter((q) => (q.screens || []).includes(view));
    const rec = recents().map((t) => lib.questions.find((q) => q.text === t)).filter(Boolean);
    const tabs = [...(here.length ? [['Suggested', `For ${SCREEN_NAMES[view] || 'this screen'}`]] : []), ...(rec.length ? [['Recent', 'Recently asked']] : []), ...lib.categories.map((c) => [c, c])];
    if (!tabs.some((t) => t[0] === TRY.cat)) TRY.cat = tabs[0][0];
    const term = TRY.q.trim().toLowerCase();
    let list = term ? lib.questions.filter((q) => (q.text + ' ' + q.cat).toLowerCase().includes(term)) : TRY.cat === 'Suggested' ? here : TRY.cat === 'Recent' ? rec : lib.questions.filter((q) => q.cat === TRY.cat);
    const LIMIT = 4, more = !term && !TRY.all && list.length > LIMIT, shown = more ? list.slice(0, LIMIT) : list;
    el.innerHTML = `<div class="aic-row" style="margin-bottom:6px"><b style="font-size:13px">Try Asking</b><span class="aic-muted" style="font-size:11.5px">${lib.questions.length} questions from your books</span></div>
      <input type="search" id="vx-try-q" class="aic-input" style="width:100%;margin-bottom:8px" maxlength="80" placeholder="Search questions…" aria-label="Search suggested questions" value="${esc(TRY.q)}">
      ${term ? '' : `<div class="aic-chips scroll" role="tablist" style="padding:2px 0 8px;background:none;border:0">${tabs.map(([k, label]) => `<button type="button" role="tab" aria-selected="${k === TRY.cat}" data-cat="${esc(k)}" class="vx-tab aic-chip${k === TRY.cat ? ' on' : ' alt'}" style="${k === TRY.cat ? 'border-color:var(--aic-accent);color:var(--aic-accent);background:var(--aic-accent-soft)' : ''}">${esc(label)}</button>`).join('')}</div>`}
      <div class="vx-try-list" style="display:flex;flex-direction:column;gap:6px;text-align:left">${shown.length ? shown.map((q) => `<button type="button" class="vx-q aic-chip" style="white-space:normal;border-radius:12px;width:100%;justify-content:flex-start" data-t="${esc(q.text)}">${esc(q.text)}</button>`).join('') : `<div class="aic-muted" style="font-size:12.5px">${term ? 'No suggested question matches. You can still type it in your own words below.' : 'Nothing here yet.'}</div>`}</div>
      ${more ? `<button type="button" id="vx-try-more" class="aic-linkbtn" style="margin-top:6px">View all ${list.length} ›</button>` : (!term && TRY.all && list.length > LIMIT ? '<button type="button" id="vx-try-less" class="aic-linkbtn" style="margin-top:6px">Show fewer</button>' : '')}`;
    el.querySelectorAll('.vx-q').forEach((b) => b.addEventListener('click', () => { const t = b.dataset.t; $('vx-text').value = t; run(t, false); }));
    el.querySelectorAll('.vx-tab').forEach((b) => b.addEventListener('click', () => { TRY.cat = b.dataset.cat; TRY.all = false; renderTry(); }));
    const m = $('vx-try-more'); if (m) m.addEventListener('click', () => { TRY.all = true; renderTry(); });
    const l = $('vx-try-less'); if (l) l.addEventListener('click', () => { TRY.all = false; renderTry(); });
    const q = $('vx-try-q'); if (q) q.addEventListener('input', () => { TRY.q = q.value; const pos = q.selectionStart; renderTry(); const n = $('vx-try-q'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } });
  }

  /** what THIS person can ask (from the server: their role, modules, or customer account); a tap puts it in the box */
  function renderCommands() {
    const el = $('vx-cmds'); if (!el || !caps.commands) return;
    el.innerHTML = caps.commands.map((g) => `<div style="margin-top:10px;width:100%"><div class="aic-chip-label" style="text-align:left;margin-bottom:6px">${esc(g.group)}</div><div class="aic-chips">${g.examples.map((x) => `<button type="button" class="vx-ex aic-chip">${esc(x)}</button>`).join('')}</div></div>`).join('');
    el.querySelectorAll('.vx-ex').forEach((b) => b.addEventListener('click', () => {
      const t = b.textContent; $('vx-text').value = t; const i = t.indexOf('<'); $('vx-text').focus();
      if (i >= 0) $('vx-text').setSelectionRange(i, t.indexOf('>', i) + 1); else run(t, false); // a complete command runs at once; one with <blanks> waits for them
    }));
  }

  /** this person's own recent commands (only when they switched history on) */
  async function loadHistory() {
    const el = $('vx-hist'); if (!el) return;
    try {
      const h = await call('/history');
      $('vx-hist-clear').classList.toggle('hidden', !h.enabled || !h.items.length);
      el.innerHTML = !h.enabled ? `<div class="aic-muted" style="font-size:12px">Off. When on, your last ${h.max} commands are kept for ${h.retention_days} days, only for you.</div>`
        : !h.items.length ? '<div class="aic-muted" style="font-size:12px">No commands yet.</div>'
        : `<div class="aic-chips">${h.items.slice(0, 15).map((x) => `<button type="button" class="vx-h aic-chip alt" title="${esc(x.created_at)}">${esc(x.text)}</button>`).join('')}</div>`;
      el.querySelectorAll('.vx-h').forEach((b) => b.addEventListener('click', () => { $('vx-text').value = b.textContent; $('vx-text').focus(); }));
    } catch (e) { el.innerHTML = ''; }
  }

  function renderLocal() {
    const el = $('vx-local'); if (!el) return;
    const m = caps.speech_models, active = m.active;
    const owner = typeof appState !== 'undefined' && appState.permissions && appState.permissions.canAlterCompany;
    const ins = m.installing && !m.installing.done ? m.installing : null;
    el.innerHTML = `<div class="font-bold">On-device speech recognition ${active ? '<span class="text-emerald-700">— ready (' + esc(active) + ')</span>' : '<span class="text-slate-500">— not installed</span>'}</div>
      <div class="text-[10px] text-slate-600">Runs on this computer: your voice never leaves it, no account or key. Detects the language you speak automatically.</div>
      ${active ? `<div class="text-[10px] text-slate-500">${esc((m.catalog.find((x) => x.key === active) || {}).quality || '')}</div>` : ''}
      ${ins ? `<div class="text-[10px] mt-1">Downloading ${esc(ins.model)}… ${esc(ins.progress)}% <span class="text-slate-500">${esc(ins.file || '')}</span></div>` :
        (m.installing && m.installing.error ? `<div class="text-[10px] text-red-700 mt-1">${esc(m.installing.error)}</div>` : '')}
      ${owner && !ins ? `<div class="flex flex-wrap items-center gap-1 mt-1"><select id="vx-model" class="border border-slate-300 rounded p-1 bg-white">${m.catalog.filter((x) => !x.installed).map((x) => `<option value="${x.key}" ${x.key === 'small' ? 'selected' : ''}>${esc(x.key)} — about ${x.size_mb} MB, ${esc(x.speed)}</option>`).join('')}</select>
        <button type="button" id="vx-install" class="px-2 py-1 rounded bg-indigo-700 hover:bg-indigo-800 text-white font-bold">Download &amp; install</button></div>
        <div class="text-[10px] text-slate-500">A one-time download from huggingface.co (no account). Afterwards it works offline. Larger models are more accurate but slower.</div>` : ''}
      ${!owner && !active ? '<div class="text-[10px] text-slate-500 mt-1">Ask the Owner to install a model from this panel.</div>' : ''}`;
    const b = $('vx-install');
    if (b) b.addEventListener('click', async () => {
      try { await call('/model/install', { method: 'POST', body: JSON.stringify({ model: $('vx-model').value }) }); pollModel(); } catch (e) { say(esc(e.message), 'text-red-700'); }
    });
    if (ins) pollModel();
  }

  function pollModel() {
    clearTimeout(installTimer);
    installTimer = setTimeout(async () => {
      try {
        caps.speech_models = await call('/model');
        const lp = caps.providers.find((p) => p.id === 'local'); if (lp) lp.available = !!caps.speech_models.active;
        renderLocal();
        if (caps.speech_models.installing && caps.speech_models.installing.done && !caps.speech_models.installing.error) say('The speech model is installed. You can now use the microphone.', 'text-emerald-700');
      } catch (e) { /* try again next time the panel opens */ }
    }, 2000);
  }

  function renderProviders() {
    const cloud = caps.providers.find((p) => p.id === 'cloud'), br = caps.providers.find((p) => p.id === 'browser');
    $('vx-providers').innerHTML = `
      <div class="font-bold">How your voice is turned into text</div>
      <div class="text-[10px] text-slate-600">Typing always works and sends nothing anywhere. ${esc(br.note)}</div>
      <label class="block mt-1"><input type="checkbox" id="vx-c-browser" ${prefs.browser_consent ? 'checked' : ''}> I agree my voice is sent to my browser's speech service (browser only).</label>
      ${cloud.available ? `<label class="block"><input type="checkbox" id="vx-c-cloud" ${prefs.cloud_consent ? 'checked' : ''}> I agree my recordings are sent to <b>${esc(cloud.endpoint_host)}</b> for transcription. They are not stored by RRE.</label>`
        : `<div class="text-[10px] text-slate-500 mt-1">Online transcription: ${esc(cloud.note)}</div>`}
      <div id="vx-local" class="mt-1 border border-slate-200 rounded p-1.5 bg-slate-50"></div>`;
    renderLocal();
    const cb = $('vx-c-browser'); if (cb) cb.addEventListener('change', () => savePrefs({ browser_consent: cb.checked }));
    const cc = $('vx-c-cloud'); if (cc) cc.addEventListener('change', () => savePrefs({ cloud_consent: cc.checked }));
  }

  /** a different person signed in on this browser: nothing of the previous person's conversation is kept or shown */
  function resetSession(u) {
    cancelListening(); stopSpeaking();
    sessionUser = u; caps = null; prefs = null; context = null; pending = null; pendingOverrides = {}; lastText = ''; asrConfidence = null;
    if ($('vx-log')) $('vx-log').innerHTML = '';
    if ($('vx-text')) $('vx-text').value = '';
    if ($('vx-lang')) $('vx-lang').textContent = 'Speak or type in your language';
    if ($('vx-welcome')) $('vx-welcome').classList.remove('hidden'); try { renderTry(); } catch (e) { /* not loaded yet */ }
    if ($('vx-confirm')) $('vx-confirm').classList.add('hidden');
  }

  async function open() {
    const panel = $('vx-panel'); if (!panel) return;
    panel.classList.toggle('hidden'); panel.classList.toggle('flex', !panel.classList.contains('hidden'));
    $('vx-btn').setAttribute('aria-expanded', String(!panel.classList.contains('hidden')));
    if (panel.classList.contains('hidden')) { cancelListening(); stopSpeaking(); $('vx-btn').focus(); return; }
    const u = currentUser();
    if (!sessionUser || !u || sessionUser.username !== u.username || sessionUser.role !== u.role) resetSession(u ? { username: u.username, role: u.role } : null);
    portalMode = isPortalCustomer();
    try {
      try { caps = await call('/capabilities'); }
      catch (e) { if (e.code === 'PORTAL_ONLY' && !portalMode) { portalMode = true; caps = await call('/capabilities'); } else throw e; } // the server knows best
      prefs = caps.prefs;
      if (!sessionUser && caps.user) sessionUser = { username: caps.user.username, role: caps.user.role };
      $('vx-title').textContent = portalMode ? 'Voice Assistant — your account' : 'Voice Assistant';
      $('vx-reply-lang').innerHTML = '<option value="auto">The language I speak</option>' + caps.reply_languages.map((c) => `<option value="${c}">${esc((caps.understands.find((l) => l.code === c) || {}).name || c)} — ${esc((caps.understands.find((l) => l.code === c) || {}).native || '')}</option>`).join('');
      $('vx-speak-lang').innerHTML = '<option value="">Detect automatically</option>' + caps.understands.map((l) => `<option value="${esc(l.code)}">${esc(l.name)} — ${esc(l.native)}</option>`).join('');
      $('vx-speak-lang').value = caps.understands.some((l) => l.code === prefs.speak_language) ? prefs.speak_language : '';
      $('vx-rate').value = String(prefs.speech_rate || 1); $('vx-ns').checked = prefs.noise_suppression !== false; $('vx-hist-on').checked = !!prefs.keep_history;
      $('vx-reply-lang').value = prefs.reply_language; $('vx-speak').checked = prefs.speak_replies; $('vx-confirm-all').checked = prefs.confirm_all;
      $('vx-confirm-all-row').classList.toggle('hidden', portalMode);
      $('vx-langs').textContent = `Understands ${caps.understands.length} languages: ${caps.understands.map((l) => l.name).join(', ')}.`;
      $('vx-foot').textContent = portalMode
        ? 'Ask about your own orders, packages, invoices, quotations, payments and products. The assistant only sees your account.'
        : 'Voice opens screens, answers from your books, and prepares entries, as far as your role allows. An entry is saved only after it shows you every line and you press Confirm & save; missing details are asked, never guessed.';
      // no microphone here (an old browser, or a page that is not secure): typing always works
      const canRecord = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) || !!(window.SpeechRecognition || window.webkitSpeechRecognition);
      $('vx-mic').disabled = !canRecord; $('vx-mic').classList.toggle('opacity-40', !canRecord);
      if (!canRecord) say('This browser cannot use a microphone here. Type your command instead — everything works the same.', 'text-amber-700');
      if (!('speechSynthesis' in window)) $('vx-speak-row').classList.add('opacity-50');
      TRY.q = ''; TRY.all = false; renderTry(); renderCommands(); loadHistory(); listMics(); renderProviders();
      // load the on-device model now, so that the first command does not wait for it
      if (!portalMode && canRecord && (caps.providers.find((p) => p.id === 'local') || {}).available) call('/model/warm', { method: 'POST' }).catch(() => {});
      $('vx-text').focus();
    } catch (e) { say(esc(e.message), 'text-red-700'); }
  }

  function build() {
    if ($('vx-btn')) return;
    const btn = document.createElement('button');
    btn.id = 'vx-btn'; btn.type = 'button'; btn.title = 'Voice Assistant (Alt+Shift+V)';
    btn.setAttribute('aria-label', 'Open the voice assistant'); btn.setAttribute('aria-haspopup', 'dialog'); btn.setAttribute('aria-expanded', 'false'); btn.setAttribute('aria-controls', 'vx-panel');
    // z-[120]: above the customer portal and the Inventory workspace (z 90-100), so the assistant is reachable on every screen
    btn.className = 'fixed left-3 bottom-3 z-[120] w-11 h-11 rounded-full aic-orb flex items-center justify-center text-lg print:hidden';
    btn.textContent = '🎙';
    btn.addEventListener('click', open);
    const panel = document.createElement('div');
    panel.id = 'vx-panel';
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Voice assistant');
    panel.className = 'aic aic-panel hidden fixed left-2 right-2 sm:left-3 sm:right-auto bottom-16 z-[120] sm:w-[26rem] max-h-[80vh] flex-col overflow-hidden print:hidden';
    panel.innerHTML = `
      <div class="aic-head">
        <div class="aic-id">
          <div class="aic-avatar" aria-hidden="true">🎙</div>
          <div class="min-w-0"><div class="aic-title" id="vx-title">Voice Assistant</div><div class="aic-sub"><span class="aic-dot"></span><span id="vx-lang">Speak or type in your language</span></div></div>
        </div>
        <div class="aic-actions">
          <button type="button" id="vx-gear" class="aic-iconbtn" aria-label="My settings" aria-expanded="false" aria-controls="vx-settings" title="My settings">⚙</button>
          <button type="button" id="vx-close" class="aic-iconbtn" aria-label="Close the voice assistant" title="Close (Esc)">✕</button>
        </div>
      </div>
      <div id="vx-main" class="flex flex-col min-h-0 flex-1">
        <div id="vx-thread" class="aic-thread flex-1 min-h-[180px]">
          <div id="vx-welcome" class="aic-welcome">
            <div class="aic-avatar lg" aria-hidden="true">🎙</div>
            <h3>What would you like to do?</h3>
            <p>Tap the mic and speak, or type. Try one of these:</p>
            <div id="vx-try" class="vx-try hidden"></div>
            <div id="vx-cmds" style="width:100%"></div>
          </div>
          <div id="vx-log" role="log" aria-live="polite" class="flex flex-col gap-3"></div>
        </div>
        <div id="vx-confirm" class="hidden aic-row" style="padding:8px 12px;background:var(--aic-warn-soft)"><span style="font-size:13px">Check the words above, then:</span><button type="button" id="vx-confirm-btn" class="aic-btn aic-btn-primary">Confirm &amp; run</button></div>
        <div class="aic-composer">
          <div style="display:flex;align-items:center;gap:10px">
            <div class="aic-inputwrap" style="flex:1">
              <label for="vx-text" class="sr-only">Command</label>
              <input id="vx-text" maxlength="400" autocomplete="off" enterkeyhint="send" placeholder="Type a command…" class="aic-input">
              <button type="button" id="vx-run" class="aic-send" aria-label="Run the command" title="Run (Enter)">➤</button>
            </div>
            <button type="button" id="vx-mic" title="Tap and speak" aria-label="Tap and speak" aria-pressed="false" class="aic-mic">🎙</button>
          </div>
          <div id="vx-mic-hint" class="aic-hint">Tap the mic and speak, or type</div>
          <div id="vx-msg" role="status" aria-live="polite" class="aic-status" style="text-align:center"></div>
        </div>
      </div>
      <div id="vx-settings" class="hidden aic-sheet overflow-y-auto">
        <div class="aic-row"><span class="aic-title">My settings</span><span class="aic-muted" style="font-size:12px">Saved for your account</span></div>
        <div class="aic-sheet-title">Language</div>
        <label class="aic-field">I will speak<select id="vx-speak-lang" class="aic-select"></select></label>
        <label class="aic-field">Replies<select id="vx-reply-lang" class="aic-select"></select></label>
        <div class="aic-sheet-title">Voice</div>
        <label id="vx-speak-row" class="aic-toggle">Speak replies aloud<input type="checkbox" id="vx-speak"></label>
        <label class="aic-field">Voice speed<input type="range" id="vx-rate" min="0.6" max="1.6" step="0.1"></label>
        <div class="aic-sheet-title">Microphone</div>
        <label class="aic-field">Microphone<select id="vx-mic-dev" class="aic-select"><option value="">System default</option></select></label>
        <label class="aic-toggle">Reduce background noise<input type="checkbox" id="vx-ns"></label>
        <div class="aic-sheet-title">Privacy</div>
        <label id="vx-confirm-all-row" class="aic-toggle">Always ask me before running<input type="checkbox" id="vx-confirm-all"></label>
        <label class="aic-toggle">Keep my recent commands<input type="checkbox" id="vx-hist-on"></label>
        <div class="aic-row"><span class="aic-muted" style="font-size:12px">My recent commands</span><button type="button" id="vx-hist-clear" class="hidden aic-linkbtn aic-err">Delete my history</button></div>
        <div id="vx-hist"></div>
        <details class="aic-group"><summary>Speech recognition</summary><div id="vx-providers"></div></details>
        <div id="vx-langs" class="aic-muted" style="font-size:12px"></div>
        <div id="vx-foot" class="aic-muted" style="font-size:12px"></div>
        <button type="button" id="vx-back" class="aic-btn aic-btn-primary">Done</button>
      </div>`;
    document.body.appendChild(btn); document.body.appendChild(panel);
    $('vx-close').addEventListener('click', open);
    const showSettings = (on) => { $('vx-settings').classList.toggle('hidden', !on); $('vx-main').classList.toggle('hidden', on); $('vx-gear').setAttribute('aria-expanded', String(on)); $('vx-gear').setAttribute('aria-pressed', String(on)); (on ? $('vx-speak-lang') : $('vx-text')).focus(); };
    $('vx-gear').addEventListener('click', () => showSettings($('vx-settings').classList.contains('hidden')));
    $('vx-back').addEventListener('click', () => showSettings(false));
    $('vx-run').addEventListener('click', () => run($('vx-text').value, false));
    $('vx-text').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run($('vx-text').value, false); } });
    // Esc is handled centrally (ext/nav.js): one level per press - the settings page first, then the panel
    window.RREVoice = { isOpen: () => !panel.classList.contains('hidden'), escape: () => { if (!$('vx-settings').classList.contains('hidden')) showSettings(false); else if (!panel.classList.contains('hidden')) open(); } };
    $('vx-confirm-btn').addEventListener('click', () => run($('vx-text').value, true));
    $('vx-mic').addEventListener('click', toggleMic);
    $('vx-reply-lang').addEventListener('change', (e) => savePrefs({ reply_language: e.target.value }));
    $('vx-speak-lang').addEventListener('change', (e) => savePrefs({ speak_language: e.target.value }, e.target.value ? 'Recognition will expect ' + esc(langName(e.target.value)) + ' (mixed with English accounting words is fine).' : 'The spoken language is detected automatically.'));
    $('vx-rate').addEventListener('change', (e) => savePrefs({ speech_rate: Number(e.target.value) }));
    $('vx-ns').addEventListener('change', (e) => savePrefs({ noise_suppression: e.target.checked }));
    $('vx-hist-on').addEventListener('change', (e) => savePrefs({ keep_history: e.target.checked }).then(loadHistory));
    $('vx-mic-dev').addEventListener('change', (e) => { try { localStorage.setItem(micKey(), e.target.value); } catch (err) { /* storage blocked */ } });
    $('vx-hist-clear').addEventListener('click', async () => { try { await call('/history', { method: 'DELETE' }); loadHistory(); say('Your command history was deleted.', 'text-emerald-700'); } catch (e) { say(esc(e.message), 'text-red-700'); } });
    $('vx-speak').addEventListener('change', (e) => savePrefs({ speak_replies: e.target.checked }));
    $('vx-confirm-all').addEventListener('change', (e) => savePrefs({ confirm_all: e.target.checked }));
    document.addEventListener('keydown', (e) => { if (e.altKey && e.shiftKey && (e.key === 'V' || e.key === 'v')) { e.preventDefault(); open(); } });
    // a new microphone or headset plugged in: refresh the list
    try { if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', listMics); } catch (e) { /* optional */ }
  }

  function boot() { try { build(); } catch (e) { /* never break the application */ } }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
