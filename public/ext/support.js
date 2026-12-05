/**
 * RRE Tally — Help & Support panel (the "?" button at the bottom left, Shift+F1, the dashboard's "Help & Support", and the F1 help sheet).
 *   Ask        a question in any words or language (typed or spoken); the answer is the steps with the real menu names, an
 *              "Open this screen" button that only appears when that screen exists here, related questions, Helpful / Not helpful,
 *              Listen, Simpler, and "Create a support ticket" when it is not solved
 *   FAQs       searchable, by category
 *   Tickets    the person's own tickets (thread, reply, close / reopen)
 *   Manage     administrators: every ticket (status, internal notes), the FAQs (add / edit / publish / remove / restore), feedback
 * Staff talk to /api/support; a customer in the customer portal to /api/portal/support (portal topics, own tickets only).
 * The server decides what each person may see; this panel only shows it.
 */
(function () {
  'use strict';
  if (window.RRESupport) return;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const base = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  const $ = (id) => document.getElementById(id);
  const currentUser = () => { try { return typeof appState !== 'undefined' && appState.currentUser ? appState.currentUser : null; } catch (e) { return null; } };
  const portalOpen = () => !!(window.RREPortal && document.getElementById('pt-app')); // the customer portal is on screen
  const isPortal = () => { const u = currentUser(); return (!!(u && u.role === 'Customer' && !u.own_company)) || portalOpen(); };
  const path = () => (isPortal() ? '/portal/support' : '/support');
  const S = { tab: 'ask', history: [], conversation: [], ticket: null, manage: 'tickets', manager: false, lastQuestion: '' };

  async function call(p, opts = {}) {
    const res = await fetch(`${base()}${path()}${p}`, { ...opts, headers: { ...(opts.headers || {}), ...(opts.body && typeof opts.body === 'string' ? { 'Content-Type': 'application/json' } : {}) } });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) { const e = new Error(j.error || `Request failed (${res.status})`); e.status = res.status; throw e; }
    return j.data;
  }
  const post = (p, body) => call(p, { method: 'POST', body: JSON.stringify(body || {}) });

  // ------------------------------------------------------------------ where am I (context) and opening a screen
  const currentView = () => { try { if (isPortal()) return 'portal'; if (typeof appState !== 'undefined' && appState.currentView) return appState.currentView; } catch (e) { /* ignore */ } const v = [...document.querySelectorAll('section[id^=view-]')].find((s) => !s.classList.contains('hidden')); return v ? v.id : ''; };
  const ALLOWED_FN = ['openGoToModal', 'openHelpModal', 'openAlterCompany', 'openDataMenuModal', 'openDocImport', 'openQuotations', 'openUserManagement', 'toggleAiCopilot', 'openOmniSearchModal', 'openVoice', 'RREInventoryGo'];
  /** a function that opens the target, or null when that screen does not exist here (then no button is shown) */
  function opener(o) {
    if (!o) return null;
    if (o.portal) return window.RREPortal && typeof window.RREPortal.go === 'function' ? () => window.RREPortal.go(o.portal) : null;
    if (o.goto) {
      const reg = typeof GOTO_REGISTRY !== 'undefined' ? GOTO_REGISTRY : null;
      const e = reg && reg.find((x) => x.title === o.goto);
      return e && typeof e.action === 'function' ? () => e.action() : null;
    }
    if (o.fn && ALLOWED_FN.includes(o.fn)) {
      if (o.fn === 'openVoice') return $('vx-btn') ? () => $('vx-btn').click() : null;
      const f = window[o.fn]; return typeof f === 'function' ? () => f(o.arg) : null;
    }
    return null;
  }
  const openTarget = (o) => { const f = opener(o); if (!f) return false; close(); try { f(); } catch (e) { return false; } return true; };

  // ------------------------------------------------------------------ speaking and listening
  function speak(text) {
    if (!('speechSynthesis' in window)) return;
    const u = new SpeechSynthesisUtterance(String(text).slice(0, 1500)); u.lang = 'en-IN';
    window.speechSynthesis.cancel(); window.speechSynthesis.speak(u);
  }
  let recog = null;
  function listen() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { note('Speaking is not available in this browser: type the question, or use the 🎙 voice assistant.'); return; }
    if (recog) { recog.stop(); return; }
    recog = new SR(); recog.lang = (navigator.language || 'en-IN'); recog.interimResults = false; recog.maxAlternatives = 1;
    const mic = $('sp-mic'); if (mic) mic.setAttribute('aria-pressed', 'true');
    recog.onresult = (e) => { const t = e.results[0][0].transcript; $('sp-q').value = t; ask(t); };
    recog.onend = () => { recog = null; if (mic) mic.setAttribute('aria-pressed', 'false'); };
    recog.onerror = () => { note('I could not hear that. Try again, or type the question.'); };
    recog.start();
  }
  const note = (t) => { const n = $('sp-note'); if (n) { n.textContent = t; n.hidden = !t; } };

  // ------------------------------------------------------------------ the panel
  function build() {
    if ($('sp-panel')) return;
    const css = document.createElement('style');
    css.textContent = `#sp-panel{position:fixed;top:0;right:0;height:100%;width:min(440px,100vw);z-index:130;display:flex;flex-direction:column}
      #sp-panel[hidden]{display:none}#sp-tabs{display:flex;gap:4px;padding:8px 12px;border-bottom:1px solid var(--aic-line);background:var(--aic-bg);flex-wrap:wrap}
      #sp-tabs button{font-size:12px;font-weight:600;padding:6px 10px;border-radius:999px;border:1px solid var(--aic-line);background:transparent;color:var(--aic-ink-2);cursor:pointer}
      #sp-tabs button[aria-selected=true]{background:var(--aic-accent-soft);color:var(--aic-accent);border-color:var(--aic-accent)}
      #sp-body{flex:1;overflow-y:auto;background:var(--aic-surface)}.sp-pad{padding:12px 14px}.sp-steps{margin:6px 0 0 18px;padding:0}.sp-steps li{list-style:decimal;margin:3px 0}
      .sp-small{font-size:11px;color:var(--aic-ink-2)}.sp-h{font-weight:700;font-size:13px;margin-bottom:2px}.sp-row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
      .sp-card{border:1px solid var(--aic-line);border-radius:12px;padding:10px 12px;background:var(--aic-bg);margin-bottom:8px}.sp-card summary{cursor:pointer;font-weight:600;font-size:13px}
      .sp-pill{display:inline-block;font-size:10px;font-weight:700;padding:2px 7px;border-radius:999px;background:var(--aic-accent-soft);color:var(--aic-accent)}
      .sp-pill.warn{background:var(--aic-warn-soft);color:inherit}.sp-pill.ok{background:var(--aic-pos-soft);color:inherit}.sp-pill.bad{background:var(--aic-neg-soft);color:var(--aic-neg)}
      .sp-in{width:100%;border:1px solid var(--aic-line);border-radius:10px;padding:7px 9px;background:var(--aic-bg);color:var(--aic-ink);font-size:13px}
      .sp-lbl{display:block;font-size:11px;font-weight:700;color:var(--aic-ink-2);margin:8px 0 3px}.sp-msg{border-left:3px solid var(--aic-line);padding:4px 8px;margin:6px 0}
      .sp-msg.staff{border-color:var(--aic-accent)}.sp-msg.internal{border-color:#d97706;background:var(--aic-warn-soft)}#sp-fab{position:fixed;left:4.25rem;bottom:.75rem;z-index:120;width:2.75rem;height:2.75rem;border-radius:999px;font-size:1.15rem;font-weight:800;display:flex;align-items:center;justify-content:center}
      #sp-panel{background:var(--aic-bg)!important;color:var(--aic-ink)!important;border-left:1px solid var(--aic-line-strong)!important;box-shadow:-18px 0 48px -12px rgba(15,23,42,.45)!important;opacity:1!important;backdrop-filter:none!important}
      #sp-fab[hidden]{display:none!important}
      @media print{#sp-fab,#sp-panel{display:none!important}}`;
    document.head.appendChild(css);
    const fab = document.createElement('button');
    fab.id = 'sp-fab'; fab.type = 'button'; fab.className = 'aic-orb'; fab.textContent = '?';
    fab.title = 'Help & Support (Shift+F1)'; fab.setAttribute('aria-label', 'Open Help & Support'); fab.setAttribute('aria-haspopup', 'dialog'); fab.setAttribute('aria-controls', 'sp-panel');
    fab.addEventListener('click', () => toggle());
    const panel = document.createElement('div');
    panel.id = 'sp-panel'; panel.className = 'aic aic-drawer'; panel.hidden = true; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Help & Support');
    panel.innerHTML = `<div class="aic-head"><div><div class="aic-title">Help &amp; Support</div><div class="aic-sub">Ask how to do anything, or what an error means</div></div>
        <button type="button" class="aic-iconbtn" id="sp-close" aria-label="Close Help & Support">✕</button></div>
      <div id="sp-tabs" role="tablist"></div><div id="sp-body"></div>`;
    document.body.appendChild(fab); document.body.appendChild(panel);
    $('sp-close').addEventListener('click', close);
    // Esc closes the panel through ext/nav.js (the one Esc handler)
  }
  function tabs() {
    const list = [['ask', 'Ask'], ['faqs', 'FAQs'], ['tickets', 'My tickets']].concat(S.manager ? [['manage', 'Manage']] : []);
    $('sp-tabs').innerHTML = list.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}" aria-selected="${S.tab === k}">${l}</button>`).join('');
    $('sp-tabs').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { S.tab = b.dataset.tab; S.ticket = null; render(); }));
  }
  async function open(tab) {
    build();
    // another person signed in on this browser: nothing of the previous conversation is kept
    const u = currentUser(), who = u ? `${u.username}|${u.role}|${isPortal() ? 'portal' : 'staff'}` : '';
    if (S.who !== who) { S.who = who; S.history = []; S.conversation = []; S.askEl = null; S.ticket = null; S.tab = 'ask'; const b = $('sp-body'); if (b) b.innerHTML = ''; }
    $('sp-panel').hidden = false; $('sp-fab').setAttribute('aria-expanded', 'true');
    // administrators get "Manage" (the server checks every call again)
    if (!isPortal()) { try { await call('/admin/feedback'); S.manager = true; } catch (e) { S.manager = false; } } else S.manager = false;
    if (tab) S.tab = tab;
    render();
  }
  function close() { const p = $('sp-panel'); if (p) p.hidden = true; const f = $('sp-fab'); if (f) { f.setAttribute('aria-expanded', 'false'); } if (window.speechSynthesis) window.speechSynthesis.cancel(); }
  const toggle = () => ($('sp-panel') && !$('sp-panel').hidden ? close() : open());
  function render() { const a = $('sp-ask'); if (a && S.tab !== 'ask') a.remove(); tabs(); ({ ask: renderAsk, faqs: renderFaqs, tickets: renderTickets, manage: renderManage }[S.tab] || renderAsk)(); }

  // ------------------------------------------------------------------ Ask
  function renderAsk() {
    const body = $('sp-body');
    // coming back to Ask: the same conversation (kept while another tab was shown)
    if (!$('sp-thread') && S.askEl) { body.innerHTML = ''; body.appendChild(S.askEl); }
    if (!$('sp-thread')) {
      body.innerHTML = `<div id="sp-ask"><div id="sp-thread" class="aic-thread" aria-live="polite"></div>
        <div class="sp-pad" style="border-top:1px solid var(--aic-line);background:var(--aic-bg)">
          <div id="sp-note" class="sp-small" hidden></div>
          <form id="sp-form" class="sp-row" style="flex-wrap:nowrap"><input id="sp-q" class="sp-in" autocomplete="off" placeholder="e.g. How do I create a ledger?" aria-label="Your question" maxlength="1000">
            <button type="button" id="sp-mic" class="aic-iconbtn" title="Speak the question" aria-label="Speak the question" aria-pressed="false">🎙</button>
            <button type="submit" class="aic-btn aic-btn-primary" style="padding:7px 12px">Ask</button></form></div></div>`;
      S.askEl = $('sp-ask');
      $('sp-form').addEventListener('submit', (e) => { e.preventDefault(); const q = $('sp-q').value.trim(); if (q) ask(q); });
      $('sp-mic').addEventListener('click', listen);
      welcome();
    }
    setTimeout(() => { const q = $('sp-q'); if (q) q.focus(); }, 30);
  }
  async function welcome() {
    let sug = [];
    try { sug = await call(`/suggest?view=${encodeURIComponent(currentView())}`); } catch (e) { /* offline: the box still works */ }
    if (!$('sp-thread') || S.conversation.length) return;
    bot(`<div>Hello${currentUser() && currentUser().full_name ? ', ' + esc(String(currentUser().full_name).split(' ')[0]) : ''}! Ask me how to do anything in RRE Tally, or paste the error you see. You can type in English, Tamil, Hindi and other languages.</div>${chips(sug)}`);
  }
  const chips = (list) => (list && list.length ? `<div class="aic-chips" style="margin-top:8px;flex-wrap:wrap">${list.map((s) => `<button type="button" class="aic-chip sp-sug" data-q="${esc(s.q)}" data-id="${esc(s.id || '')}">${esc(s.q)}</button>`).join('')}</div>` : '');
  function add(html, me) {
    const t = $('sp-thread'); if (!t) return null;
    const m = document.createElement('div'); m.className = 'aic-msg' + (me ? ' me' : '');
    m.innerHTML = `<div class="aic-bubble${me ? '' : ' wide'}">${html}</div>`;
    t.appendChild(m); t.scrollTop = t.scrollHeight;
    m.querySelectorAll('.sp-sug').forEach((b) => b.addEventListener('click', () => ask(b.dataset.q)));
    return m;
  }
  const bot = (h) => add(h, false);
  async function ask(q) {
    $('sp-q').value = ''; note('');
    add(esc(q), true);
    S.conversation.push({ role: 'user', text: q }); S.lastQuestion = q;
    const wait = bot('<span class="sp-small">Looking that up…</span>');
    let r;
    try { r = await post('/ask', { text: q, context: { view: currentView() }, history: S.history.slice(-6) }); }
    catch (e) { r = { status: 'fallback', answer: 'The support assistant could not be reached. Check your connection, or create a support ticket.', offer_ticket: true }; }
    if (wait) wait.remove();
    showAnswer(r, q);
  }
  function showAnswer(r, q) {
    const a = r.article;
    S.conversation.push({ role: 'assistant', text: `${a ? a.title + ': ' : ''}${r.answer}` });
    if (a && r.status === 'answer') S.history.push({ article_id: a.id });
    const go = r.open && opener(r.open);
    let h = '';
    if (r.language && r.language.note && r.status === 'answer') h += `<div class="sp-small" lang="${esc(r.language.code)}">${esc(r.language.note)}</div>`;
    if (a && r.status === 'answer') h += `<div class="sp-h">${esc(a.title)}</div><div class="sp-row" style="margin-bottom:4px"><span class="sp-pill">${esc(a.category)}</span>${a.module_label ? `<span class="sp-small">${esc(a.module_label)}</span>` : ''}${r.follow_up === 'simpler' ? '<span class="sp-pill ok">simpler</span>' : ''}</div>`;
    if (r.status === 'restricted') h += `<span class="sp-pill warn">Not available to you</span> `;
    if (r.status === 'refused') h += `<span class="sp-pill bad">Private information</span> `;
    if (r.status === 'clarify') h += `<span class="sp-pill warn">Not sure what you mean</span> `;
    h += `<div>${esc(r.answer)}</div>`;
    if (r.where) h += `<div class="sp-small" style="margin-top:4px"><b>Where:</b> ${esc(r.where)}</div>`;
    if (r.requires) h += `<div class="sp-small"><b>Needs:</b> ${esc(r.requires)}</div>`;
    if (r.likely_cause) h += `<div class="aic-bubble ok" style="margin-top:6px;max-width:100%"><b>Your message matches:</b> ${esc(r.likely_cause)}</div>`;
    if (r.causes) h += `<div style="margin-top:6px">${r.causes.confirmed_if.length ? `<div class="sp-small"><b>It is this when you see:</b></div><ul>${r.causes.confirmed_if.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}${r.causes.possible.length ? `<div class="sp-small" style="margin-top:4px"><b>Possible causes to check:</b></div><ul>${r.causes.possible.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}</div>`;
    if (r.steps && r.steps.length) h += `<div class="sp-small" style="margin-top:6px"><b>${r.causes ? 'What to do' : 'Steps'}</b></div><ol class="sp-steps">${r.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`;
    if (r.suggestions && r.suggestions.length) h += chips(r.suggestions);
    if (r.status === 'clarify') h += '<div class="sp-small" style="margin-top:4px">Or ask again in other words.</div>';
    if (r.also && r.also.length) h += `<div class="sp-small" style="margin-top:6px">Did you mean:</div>${chips(r.also)}`;
    if (r.related && r.related.length) h += `<div class="sp-small" style="margin-top:6px">Related:</div>${chips(r.related)}`;
    const acts = [];
    if (go) acts.push('<button type="button" class="aic-btn aic-btn-primary sp-open" style="padding:5px 10px">Open this screen</button>');
    if (r.status === 'answer') acts.push('<button type="button" class="aic-linkbtn sp-simpler">Simpler</button>', '<button type="button" class="aic-linkbtn sp-listen">🔊 Listen</button>');
    if (['answer', 'no_match', 'fallback'].includes(r.status)) acts.push('<span class="sp-small" style="margin-left:auto">Helpful?</span><button type="button" class="aic-iconbtn sp-yes" aria-label="Helpful" title="Helpful">👍</button><button type="button" class="aic-iconbtn sp-no" aria-label="Not helpful" title="Not helpful">👎</button>');
    if (r.offer_ticket || r.status === 'no_match' || r.status === 'fallback') acts.push('<button type="button" class="aic-linkbtn sp-ticket">Create a support ticket</button>');
    if (acts.length) h += `<div class="aic-bubble-actions">${acts.join('')}</div>`;
    const m = bot(h);
    if (!m) return;
    const on = (sel, fn) => { const b = m.querySelector(sel); if (b) b.addEventListener('click', fn); };
    on('.sp-open', () => { if (!openTarget(r.open)) note('That screen is not available here.'); });
    on('.sp-simpler', () => ask('explain simpler'));
    on('.sp-listen', () => speak(r.spoken || r.answer));
    on('.sp-ticket', () => ticketForm({ title: q, module: a && a.module }));
    const fb = async (helpful) => {
      m.querySelectorAll('.sp-yes,.sp-no').forEach((b) => { b.disabled = true; });
      try {
        const x = await post('/feedback', { helpful, article_id: a ? a.id : null, question: q });
        if (helpful) note('Thanks for the feedback.');
        else bot(`<div>${esc(x.next || 'Sorry that did not help.')}</div><div class="aic-bubble-actions"><button type="button" class="aic-linkbtn sp-t2">Create a support ticket</button></div>`).querySelector('.sp-t2').addEventListener('click', () => ticketForm({ title: q, module: a && a.module }));
      } catch (e) { note(e.message); }
    };
    on('.sp-yes', () => fb(true)); on('.sp-no', () => fb(false));
    if (r.auto_open && go) { if (!openTarget(r.open)) note('That screen is not available here.'); }
  }

  // ------------------------------------------------------------------ a new ticket
  function ticketForm(pre = {}) {
    S.tab = 'tickets'; tabs();
    const body = $('sp-body');
    body.innerHTML = `<form id="sp-tform" class="sp-pad"><div class="sp-h">Create a support ticket</div>
      <div class="sp-small">A person from support will reply here. Your recent questions and answers are attached as a summary; passwords, tokens and bank or card numbers are removed.</div>
      <label class="sp-lbl" for="sp-tt">What is the problem? *</label><input id="sp-tt" class="sp-in" maxlength="150" required value="${esc(pre.title || '')}">
      <label class="sp-lbl" for="sp-td">Describe it (what you did, what happened)</label><textarea id="sp-td" class="sp-in" rows="4" maxlength="5000"></textarea>
      <label class="sp-lbl" for="sp-te">Error message, if any</label><input id="sp-te" class="sp-in" maxlength="1000" placeholder="Copy the exact message">
      <label class="sp-lbl" for="sp-tf">Screenshot or file (PNG / JPG / PDF / text, up to 3 MB)</label><input id="sp-tf" type="file" accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,text/plain" class="sp-in">
      <div class="sp-row" style="margin-top:10px"><button type="submit" class="aic-btn aic-btn-primary">Send ticket</button><button type="button" id="sp-tcancel" class="aic-btn aic-btn-ghost">Cancel</button><span id="sp-tbusy" class="sp-small"></span></div></form>`;
    $('sp-tcancel').addEventListener('click', () => { S.tab = 'ask'; render(); });
    $('sp-tform').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = $('sp-tf').files[0];
      let attachment = null;
      if (f) {
        if (f.size > 3 * 1024 * 1024) { $('sp-tbusy').textContent = 'The file is larger than 3 MB.'; return; }
        attachment = await new Promise((res) => { const rd = new FileReader(); rd.onload = () => res({ name: f.name, mime: f.type, data: String(rd.result) }); rd.onerror = () => res(null); rd.readAsDataURL(f); });
      }
      $('sp-tbusy').textContent = 'Sending…';
      try {
        const t = await post('/tickets', { title: $('sp-tt').value, description: $('sp-td').value, error_message: $('sp-te').value, module: pre.module || null, conversation: S.conversation.slice(-12), attachment });
        S.ticket = t.id; renderTicket(t, true);
      } catch (err) { $('sp-tbusy').textContent = err.message; }
    });
  }

  // ------------------------------------------------------------------ tickets (own, or all for administrators)
  const statusPill = (s) => `<span class="sp-pill ${s === 'Resolved' || s === 'Closed' ? 'ok' : s === 'Waiting for User' ? 'warn' : ''}">${esc(s)}</span>`;
  async function renderTickets(scope) {
    const body = scope === 'all' && $('sp-mbody') ? $('sp-mbody') : $('sp-body');
    body.innerHTML = '<div class="sp-pad sp-small">Loading…</div>';
    try {
      const d = await call(`/tickets${scope === 'all' ? '' : '?scope=mine'}`);
      if (!body.isConnected) return; // another tab was opened meanwhile
      body.innerHTML = `<div class="${scope === 'all' ? '' : 'sp-pad'}"><div class="sp-row" style="justify-content:space-between"><div class="sp-h">${scope === 'all' ? 'All tickets' : 'My tickets'}</div><button type="button" id="sp-new" class="aic-btn aic-btn-primary" style="padding:5px 10px">New ticket</button></div>
        ${scope === 'all' && d.counts ? `<div class="sp-row sp-small" style="margin:4px 0 8px">${d.statuses.map((s) => `${esc(s)}: <b>${d.counts[s] || 0}</b>`).join(' · ')}</div>` : ''}
        ${d.items.length ? d.items.map((t) => `<button type="button" class="sp-card sp-topen" data-id="${t.id}" style="display:block;width:100%;text-align:left;cursor:pointer"><div class="sp-row" style="justify-content:space-between"><b>#${t.id} ${esc(t.title)}</b>${statusPill(t.status)}</div>
          <div class="sp-small">${scope === 'all' ? `${esc(t.username)} (${esc(t.user_role || '')}${t.portal ? ', portal' : ''}) · ` : ''}${esc(t.module || '')} · ${esc(t.updated_at || t.created_at || '')}${t.priority && t.priority !== 'Normal' ? ' · ' + esc(t.priority) : ''}</div></button>`).join('') : '<div class="sp-small">No tickets yet. If the assistant cannot solve something, create a ticket and a person will help.</div>'}</div>`;
      $('sp-new').addEventListener('click', () => ticketForm({}));
      body.querySelectorAll('.sp-topen').forEach((b) => b.addEventListener('click', async () => { try { renderTicket(await call(`/tickets/${b.dataset.id}`), false, scope); } catch (e) { note(e.message); if (body.isConnected && !$('sp-note')?.isConnected) body.insertAdjacentHTML('afterbegin', `<div class="sp-card" style="border-color:#e11d48;color:#e11d48">${esc(e.message)}</div>`); } }));
    } catch (e) { if (body.isConnected) body.innerHTML = `<div class="sp-pad sp-small">${esc(e.message)}</div>`; }
  }
  function renderTicket(t, justCreated, scope) {
    const body = scope === 'all' && $('sp-mbody') ? $('sp-mbody') : $('sp-body');
    const mgr = t.can_manage;
    body.innerHTML = `<div class="${scope === 'all' ? '' : 'sp-pad'}">
      <button type="button" id="sp-back" class="aic-linkbtn">← ${scope === 'all' ? 'All tickets' : 'My tickets'}</button>
      ${justCreated ? `<div class="aic-bubble ok" style="max-width:100%;margin:6px 0">Ticket #${t.id} is created. You will see support's replies here (My tickets).</div>` : ''}
      <div class="sp-row" style="justify-content:space-between;margin-top:6px"><div class="sp-h">#${t.id} ${esc(t.title)}</div>${statusPill(t.status)}</div>
      <div class="sp-small">${esc(t.username)} · ${esc(t.module_label || t.module || '')} · opened ${esc(t.created_at || '')}${t.priority ? ' · priority ' + esc(t.priority) : ''}</div>
      ${t.description ? `<div class="sp-card" style="margin-top:6px;white-space:pre-wrap">${esc(t.description)}</div>` : ''}
      ${t.error_message ? `<div class="sp-small"><b>Error message:</b> ${esc(t.error_message)}</div>` : ''}
      ${t.attachment_name ? `<div class="sp-small"><a href="${base()}${path()}/tickets/${t.id}/attachment" target="_blank" rel="noopener">📎 ${esc(t.attachment_name)}</a></div>` : ''}
      ${t.conversation ? `<details class="sp-card" style="margin-top:6px"><summary>Conversation with the assistant</summary><div class="sp-small" style="white-space:pre-wrap;margin-top:4px">${esc(t.conversation)}</div></details>` : ''}
      <div class="sp-h" style="margin-top:8px">Messages</div>
      ${t.messages.length ? t.messages.map((m) => `<div class="sp-msg ${m.internal ? 'internal' : m.author === t.username ? '' : 'staff'}"><div class="sp-small"><b>${esc(m.author)}</b> ${esc(m.created_at || '')}${m.internal ? ' · internal note (not shown to the user)' : ''}</div><div style="white-space:pre-wrap">${esc(m.body)}</div></div>`).join('') : '<div class="sp-small">No messages yet.</div>'}
      ${t.status !== 'Closed' ? `<label class="sp-lbl" for="sp-reply">Reply</label><textarea id="sp-reply" class="sp-in" rows="3" maxlength="5000"></textarea>` : ''}
      <div class="sp-row" style="margin-top:8px">
        ${t.status !== 'Closed' ? '<button type="button" id="sp-send" class="aic-btn aic-btn-primary">Send</button>' : ''}
        ${mgr ? `<label class="sp-small"><input type="checkbox" id="sp-internal"> internal note</label><select id="sp-status" class="sp-in" style="width:auto">${t.statuses.map((s) => `<option ${s === t.status ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select><button type="button" id="sp-setst" class="aic-btn aic-btn-ghost">Set status</button>`
    : t.status === 'Closed' || t.status === 'Resolved' ? '<button type="button" id="sp-reopen" class="aic-btn aic-btn-ghost">Reopen</button>' : '<button type="button" id="sp-closet" class="aic-btn aic-btn-ghost">Close ticket</button>'}
        <span id="sp-tmsg" class="sp-small"></span></div></div>`;
    const err = (e) => { $('sp-tmsg').textContent = e.message; };
    $('sp-back').addEventListener('click', () => (scope === 'all' ? renderManage() : renderTickets()));
    const send = $('sp-send'); if (send) send.addEventListener('click', async () => { try { renderTicket(await post(`/tickets/${t.id}/reply`, { body: $('sp-reply').value, internal: mgr && $('sp-internal') && $('sp-internal').checked }), false, scope); } catch (e) { err(e); } });
    const st = $('sp-setst'); if (st) st.addEventListener('click', async () => { try { renderTicket(await post(`/tickets/${t.id}/status`, { status: $('sp-status').value }), false, scope); } catch (e) { err(e); } });
    const cl = $('sp-closet'); if (cl) cl.addEventListener('click', async () => { try { renderTicket(await post(`/tickets/${t.id}/status`, { status: 'Closed' }), false, scope); } catch (e) { err(e); } });
    const ro = $('sp-reopen'); if (ro) ro.addEventListener('click', async () => { try { renderTicket(await post(`/tickets/${t.id}/status`, { status: 'Open' }), false, scope); } catch (e) { err(e); } });
  }

  // ------------------------------------------------------------------ FAQs
  async function renderFaqs() {
    const body = $('sp-body');
    body.innerHTML = `<div class="sp-pad"><div class="sp-row" style="flex-wrap:nowrap"><input id="sp-fq" class="sp-in" placeholder="Search the FAQs" aria-label="Search the FAQs"><select id="sp-fc" class="sp-in" style="width:auto" aria-label="Category"><option value="">All categories</option></select></div><div id="sp-flist" style="margin-top:8px"></div></div>`;
    let timer = null;
    const load = async () => {
      try {
        const d = await call(`/faqs?q=${encodeURIComponent($('sp-fq').value)}&category=${encodeURIComponent($('sp-fc').value)}`);
        const sel = $('sp-fc'); if (!sel || !$('sp-flist')) return; // another tab was opened meanwhile
        if (sel.options.length <= 1) sel.innerHTML = '<option value="">All categories</option>' + d.categories.map((c) => `<option>${esc(c)}</option>`).join('');
        $('sp-flist').innerHTML = d.items.length ? d.items.map((f) => `<details class="sp-card" data-id="${esc(f.id)}"><summary>${esc(f.q)}</summary><div class="sp-small" style="margin:4px 0">${esc(f.category)} · ${esc(f.module)} · updated ${esc(f.updated || '')}</div>
          <div>${esc(f.a)}</div>${f.steps.length ? `<ol class="sp-steps">${f.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>` : ''}
          <div class="sp-row" style="margin-top:6px"><button type="button" class="aic-linkbtn sp-fask" data-q="${esc(f.q)}">Ask about this</button>${f.related.map((r) => `<button type="button" class="aic-linkbtn sp-fask" data-q="${esc(r.q)}">${esc(r.q)}</button>`).join('')}</div></details>`).join('') : '<div class="sp-small">No FAQ matches. Try the Ask tab.</div>';
        $('sp-flist').querySelectorAll('.sp-fask').forEach((b) => b.addEventListener('click', () => { S.tab = 'ask'; render(); ask(b.dataset.q); }));
      } catch (e) { if ($('sp-flist')) $('sp-flist').innerHTML = `<div class="sp-small">${esc(e.message)}</div>`; }
    };
    $('sp-fq').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 250); });
    $('sp-fc').addEventListener('change', load);
    load();
  }

  // ------------------------------------------------------------------ Manage (administrators)
  async function renderManage() {
    const body = $('sp-body');
    body.innerHTML = `<div class="sp-pad"><div class="sp-row">${[['tickets', 'Tickets'], ['faqs', 'FAQs'], ['unanswered', 'Unanswered'], ['feedback', 'Feedback']].map(([k, l]) => `<button type="button" class="aic-chip sp-m" data-m="${k}" aria-pressed="${S.manage === k}">${l}</button>`).join('')}</div><div id="sp-mbody" style="margin-top:8px"></div></div>`;
    body.querySelectorAll('.sp-m').forEach((b) => b.addEventListener('click', () => { S.manage = b.dataset.m; renderManage(); }));
    if (S.manage === 'tickets') { await renderTickets('all'); return; }
    const mb = $('sp-mbody');
    if (S.manage === 'unanswered') { renderUnanswered(mb); return; }
    if (S.manage === 'feedback') {
      try {
        const d = await call('/admin/feedback');
        if (!mb.isConnected) return;
        mb.innerHTML = `<div class="sp-h">Answers and their feedback</div>${d.articles.length ? `<table class="aic-table" style="width:100%;font-size:12px"><thead><tr><th style="text-align:left">Answer</th><th>👍</th><th>👎</th></tr></thead><tbody>${d.articles.map((a) => `<tr><td>${esc(a.question)}</td><td style="text-align:center">${a.helpful}</td><td style="text-align:center">${a.not_helpful}</td></tr>`).join('')}</tbody></table>` : '<div class="sp-small">No feedback yet.</div>'}
          <div class="sp-h" style="margin-top:10px">Recent "not helpful"</div>${d.recent_not_helpful.map((r) => `<div class="sp-card"><div>${esc(r.question || '(no question)')}</div><div class="sp-small">answer: ${esc(r.article)} · ${esc(r.created_at || '')}${r.comment ? ' · ' + esc(r.comment) : ''}</div></div>`).join('') || '<div class="sp-small">None.</div>'}`;
      } catch (e) { if (mb.isConnected) mb.innerHTML = `<div class="sp-small">${esc(e.message)}</div>`; }
      return;
    }
    try {
      const F = S.faqFilter || (S.faqFilter = { q: '', category: '', status: '' });
      const d = await call(`/admin/faqs?q=${encodeURIComponent(F.q)}&category=${encodeURIComponent(F.category)}&status=${encodeURIComponent(F.status)}`);
      if (!mb.isConnected) return;
      mb.innerHTML = `<div class="sp-row" style="justify-content:space-between"><div class="sp-h">FAQs <span class="sp-small">(${d.items.length} of ${d.total})</span></div><button type="button" id="sp-fnew" class="aic-btn aic-btn-primary" style="padding:5px 10px">Add FAQ</button></div>
        <div class="sp-row" style="margin:6px 0;flex-wrap:nowrap"><input id="sp-ffq" class="sp-in" placeholder="Search questions and answers" value="${esc(F.q)}" aria-label="Search FAQs">
          <select id="sp-ffc" class="sp-in" style="width:auto" aria-label="Category"><option value="">All categories</option>${d.categories.map((c) => `<option ${c === F.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
          <select id="sp-ffs" class="sp-in" style="width:auto" aria-label="Status"><option value="">Any status</option>${['published', 'draft', 'removed'].map((x) => `<option ${x === F.status ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
        ${d.unanswered_open ? `<div class="aic-bubble warn" style="max-width:100%;margin-bottom:6px"><b>${d.unanswered_open}</b> question(s) people asked are not answered yet. <button type="button" class="aic-linkbtn" id="sp-goun">Review them</button></div>` : ''}
        <div class="sp-small" style="margin-bottom:6px">Prebuilt and built-in answers come with RRE Tally; editing one publishes your version for this company. Removed ones can be restored.</div>
        ${d.items.map((f) => `<div class="sp-card"><div class="sp-row" style="justify-content:space-between"><b>${esc(f.question)}</b><span class="sp-pill ${f.status === 'published' || f.status === 'edited' ? 'ok' : f.status === 'removed' ? 'bad' : f.status === 'draft' ? 'warn' : ''}">${esc(f.status)}</span></div>
          <div class="sp-small">${esc(f.category)} · ${esc(f.source)}${f.phrasings ? ` · ${f.phrasings} other phrasing(s)` : ''} · ${esc(f.updated || '')}</div>
          <div class="sp-row" style="margin-top:4px"><button type="button" class="aic-linkbtn sp-fedit" data-s="${esc(f.slug)}">Edit</button>
            ${f.status === 'removed' ? `<button type="button" class="aic-linkbtn sp-frestore" data-s="${esc(f.slug)}">Restore</button>` : `${f.status === 'draft' ? `<button type="button" class="aic-linkbtn sp-fpub" data-s="${esc(f.slug)}" data-st="published">Publish</button>` : f.status === 'published' || f.status === 'edited' ? `<button type="button" class="aic-linkbtn sp-fpub" data-s="${esc(f.slug)}" data-st="draft">Unpublish</button>` : ''}<button type="button" class="aic-linkbtn sp-fdel" data-s="${esc(f.slug)}">Remove</button>`}</div></div>`).join('')}`;
      $('sp-fnew').addEventListener('click', () => faqEditor(null, d));
      let ft = null;
      $('sp-ffq').addEventListener('input', () => { clearTimeout(ft); ft = setTimeout(() => { F.q = $('sp-ffq').value; renderManage().then(() => { const i = $('sp-ffq'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }); }, 300); });
      $('sp-ffc').addEventListener('change', () => { F.category = $('sp-ffc').value; renderManage(); });
      $('sp-ffs').addEventListener('change', () => { F.status = $('sp-ffs').value; renderManage(); });
      const gu = $('sp-goun'); if (gu) gu.addEventListener('click', () => { S.manage = 'unanswered'; renderManage(); });
      const act = async (fn) => { try { await fn(); renderManage(); } catch (e) { note(e.message); alert(e.message); } };
      mb.querySelectorAll('.sp-fedit').forEach((b) => b.addEventListener('click', async () => { try { faqEditor(await call(`/admin/faqs/${b.dataset.s}`), d); } catch (e) { note(e.message); alert(e.message); } }));
      mb.querySelectorAll('.sp-fpub').forEach((b) => b.addEventListener('click', () => act(() => post(`/admin/faqs/${b.dataset.s}/status`, { status: b.dataset.st }))));
      mb.querySelectorAll('.sp-fdel').forEach((b) => b.addEventListener('click', () => { if (confirm('Remove this FAQ? Users will no longer get this answer (a built-in one can be restored).')) act(() => call(`/admin/faqs/${b.dataset.s}`, { method: 'DELETE' })); }));
      mb.querySelectorAll('.sp-frestore').forEach((b) => b.addEventListener('click', () => act(() => post(`/admin/faqs/${b.dataset.s}/restore`))));
    } catch (e) { if (mb.isConnected) mb.innerHTML = `<div class="sp-small">${esc(e.message)}</div>`; }
  }
  async function renderUnanswered(mb) {
    const st = S.unStatus || 'open';
    mb.innerHTML = '<div class="sp-small">Loading…</div>';
    try {
      const [d, meta] = await Promise.all([call(`/admin/unanswered?status=${st}`), call('/admin/faqs')]);
      if (!mb.isConnected) return;
      mb.innerHTML = `<div class="sp-row" style="justify-content:space-between"><div class="sp-h">Questions without an answer</div>
          <select id="sp-unst" class="sp-in" style="width:auto">${[['open', 'To review'], ['answered', 'Answered'], ['dismissed', 'Dismissed']].map(([k, l]) => `<option value="${k}" ${k === st ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="sp-small" style="margin:4px 0 8px">What people asked that the assistant could not answer, or had to ask "which do you mean". Most asked first; passwords and account numbers are removed.</div>
        ${d.items.length ? d.items.map((g, i) => `<div class="sp-card"><div><b>${esc(g.question)}</b></div>
          <div class="sp-small">asked ${g.count}× · ${esc(g.roles.join(', '))} · ${esc(g.outcomes.join(', '))} · last ${esc(g.last || '')}${g.faq_slug ? ' · answered by ' + esc(g.faq_slug) : ''}</div>
          <div class="sp-row" style="margin-top:4px">${st === 'open' ? `<button type="button" class="aic-linkbtn sp-unfaq" data-i="${i}">Create an FAQ for it</button>
            <select class="sp-in sp-unpick" data-i="${i}" style="width:auto;max-width:14rem" aria-label="Answered by"><option value="">Answered by an existing FAQ…</option>${meta.items.filter((f) => f.status === 'published').map((f) => `<option value="${esc(f.slug)}">${esc(f.question)}</option>`).join('')}</select>
            <button type="button" class="aic-linkbtn sp-undis" data-i="${i}">Dismiss</button>` : `<button type="button" class="aic-linkbtn sp-unre" data-i="${i}">Back to review</button>`}</div></div>`).join('') : '<div class="sp-small">Nothing here.</div>'}`;
      const g = (b) => d.items[+b.dataset.i];
      const resolve = async (x, status, slug) => { try { await post('/admin/unanswered/resolve', { normalized: x.normalized, status, faq_slug: slug || null }); renderUnanswered(mb); } catch (e) { alert(e.message); } };
      $('sp-unst').addEventListener('change', () => { S.unStatus = $('sp-unst').value; renderUnanswered(mb); });
      mb.querySelectorAll('.sp-unfaq').forEach((b) => b.addEventListener('click', () => { const x = g(b); faqEditor({ question: x.question, alt: [], answer: '', steps: [], category: '', module: 'getting_started', who: 'all', related: [], fromUnanswered: x.normalized }, meta); }));
      mb.querySelectorAll('.sp-unpick').forEach((b) => b.addEventListener('change', () => { if (b.value) resolve(g(b), 'answered', b.value); }));
      mb.querySelectorAll('.sp-undis').forEach((b) => b.addEventListener('click', () => resolve(g(b), 'dismissed')));
      mb.querySelectorAll('.sp-unre').forEach((b) => b.addEventListener('click', () => resolve(g(b), 'open')));
    } catch (e) { if (mb.isConnected) mb.innerHTML = `<div class="sp-small">${esc(e.message)}</div>`; }
  }
  function faqEditor(f, meta) {
    const mb = $('sp-mbody'); const v = f || { category: meta.categories[0], who: 'all', module: 'getting_started', steps: [], alt: [], related: [] };
    mb.innerHTML = `<form id="sp-fform"><div class="sp-h">${f && f.slug ? 'Edit FAQ' : 'Add FAQ'}</div>
      <label class="sp-lbl" for="sp-fqq">Question *</label><input id="sp-fqq" class="sp-in" maxlength="300" required value="${esc(v.question || '')}">
      <label class="sp-lbl" for="sp-falt">Other ways people ask it (one per line)</label><textarea id="sp-falt" class="sp-in" rows="2">${esc((v.alt || []).join('\n'))}</textarea>
      <label class="sp-lbl" for="sp-fa">Answer *</label><textarea id="sp-fa" class="sp-in" rows="3" maxlength="4000" required>${esc(v.answer || '')}</textarea>
      <label class="sp-lbl" for="sp-fs">Steps (one per line, use the real menu names)</label><textarea id="sp-fs" class="sp-in" rows="5">${esc((v.steps || []).join('\n'))}</textarea>
      <div class="sp-row"><div style="flex:1"><label class="sp-lbl" for="sp-fcat">Category (pick one, or type a new one)</label><input id="sp-fcat" class="sp-in" list="sp-fcats" maxlength="60" value="${esc(v.category || '')}"><datalist id="sp-fcats">${meta.categories.map((c) => `<option value="${esc(c)}"></option>`).join('')}</datalist></div>
        <div style="flex:1"><label class="sp-lbl" for="sp-fmod">Module</label><select id="sp-fmod" class="sp-in">${meta.modules.map((m) => `<option value="${esc(m.id)}" ${m.id === v.module ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}</select></div></div>
      <div class="sp-row"><div style="flex:1"><label class="sp-lbl" for="sp-fwho">Who sees it</label><select id="sp-fwho" class="sp-in">${[['all', 'Everyone'], ['staff', 'Staff'], ['admin', 'Administrators'], ['customer', 'Customers (portal)']].map(([k, l]) => `<option value="${k}" ${k === v.who ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div style="flex:1"><label class="sp-lbl" for="sp-frel">Related FAQ ids</label><input id="sp-frel" class="sp-in" value="${esc((v.related || []).join(', '))}"></div></div>
      <div class="sp-row" style="margin-top:10px"><button type="submit" class="aic-btn aic-btn-primary" data-st="published">Save &amp; publish</button><button type="submit" class="aic-btn aic-btn-ghost" data-st="draft">Save as draft</button><button type="button" id="sp-fcancel" class="aic-btn aic-btn-ghost">Cancel</button><span id="sp-fmsg" class="sp-small"></span></div></form>`;
    let st = 'published';
    mb.querySelectorAll('button[type=submit]').forEach((b) => b.addEventListener('click', () => { st = b.dataset.st; }));
    $('sp-fcancel').addEventListener('click', renderManage);
    $('sp-fform').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = { question: $('sp-fqq').value, alt: $('sp-falt').value, answer: $('sp-fa').value, steps: $('sp-fs').value, category: $('sp-fcat').value, module: $('sp-fmod').value, who: $('sp-fwho').value, related: $('sp-frel').value, status: st };
      try {
        const saved = f && f.slug ? await call(`/admin/faqs/${f.slug}`, { method: 'PUT', body: JSON.stringify(body) }) : await post('/admin/faqs', body);
        if (f && f.fromUnanswered) await post('/admin/unanswered/resolve', { normalized: f.fromUnanswered, status: 'answered', faq_slug: saved.slug }).catch(() => null);
        renderManage();
      }
      catch (err) { $('sp-fmsg').textContent = err.message; }
    });
  }

  // ------------------------------------------------------------------ entry points
  function hookEntryPoints() {
    // the dashboard: a "Help & Support" button in its header
    const dash = document.getElementById('view-dashboard');
    if (dash && !document.getElementById('sp-dash')) {
      const b = document.createElement('button');
      b.id = 'sp-dash'; b.type = 'button'; b.className = 'aic-btn aic-btn-ghost'; b.style.cssText = 'float:right;margin:0 0 6px 6px;padding:5px 10px;font-size:12px';
      b.textContent = '? Help & Support'; b.addEventListener('click', () => open('ask'));
      dash.insertBefore(b, dash.firstChild);
    }
    // the F1 help sheet: a way into the assistant
    const wrapHelp = () => {
      if (typeof window.openHelpModal === 'function' && !window.openHelpModal.__spHooked) {
        const orig = window.openHelpModal;
        const w = function () { const r = orig.apply(this, arguments); setTimeout(() => { const m = document.getElementById('helpMenuModal'); if (m && !document.getElementById('sp-f1')) { const box = m.querySelector('h4') && m.querySelector('h4').parentElement; const b = document.createElement('button'); b.id = 'sp-f1'; b.type = 'button'; b.className = 'aic-btn aic-btn-primary'; b.style.cssText = 'margin:0 0 10px'; b.textContent = 'Ask the Help & Support assistant'; b.addEventListener('click', () => { if (typeof closeModal === 'function') closeModal('helpMenuModal'); open('ask'); }); if (box && box.parentElement) box.parentElement.insertBefore(b, box); } }, 60); return r; };
        w.__spHooked = true; window.openHelpModal = w;
      }
    };
    wrapHelp();
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'F1' && e.shiftKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); e.stopPropagation(); toggle(); } });
  // with the sidebar on screen, Help & Support is its bottom item; the floating "?" stays for screens without it (phones, other themes)
  function placeFab() {
    const fab = $('sp-fab'); if (!fab) return;
    const rail = document.getElementById('au-rail');
    const railShown = !!(rail && rail.offsetWidth > 0 && getComputedStyle(rail).display !== 'none' && getComputedStyle(rail).visibility !== 'hidden');
    // the customer portal (or the full-screen inventory) covers the sidebar: the floating ? stays
    const covered = !!document.getElementById('pt-app') || !!(document.getElementById('sp-app') && document.getElementById('sp-app').classList.contains('open'));
    fab.hidden = railShown && !covered;
    const item = document.getElementById('au-help'); if (item) item.setAttribute('aria-expanded', String(!!($('sp-panel') && !$('sp-panel').hidden)));
  }
  function boot() { build(); hookEntryPoints(); placeFab(); new MutationObserver(placeFab).observe(document.body, { childList: true, attributes: true, attributeFilter: ['class', 'data-theme'] }); new MutationObserver(placeFab).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-au'] }); window.addEventListener('resize', placeFab); document.addEventListener('rre-inventory', () => setTimeout(placeFab, 50)); setInterval(placeFab, 1500); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
  window.addEventListener('load', () => setTimeout(hookEntryPoints, 300));

  window.RRESupport = { open, close, ask: (q) => { open('ask').then(() => ask(q)); }, showAnswer: (r, q) => { open('ask').then(() => showAnswer(r, q || '')); } };
})();
