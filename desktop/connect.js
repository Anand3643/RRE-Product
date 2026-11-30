// The "Connect to a server" window (desktop app). Talks to the main process only through window.rreDesktop (desktop/preload.js).
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const msg = (text, cls) => { $('msg').textContent = text; $('msg').className = cls || ''; };
  let tested = null;

  window.rreDesktop.getConnection().then((c) => {
    $('current').textContent = c.server_url ? `Now connected to ${c.server_url}.` : 'Now using the books on this computer only.';
    if (c.server_url) $('url').value = c.server_url;
  });
  $('url').addEventListener('input', () => { tested = null; $('save').disabled = true; msg(''); });
  $('test').addEventListener('click', async () => {
    $('test').disabled = true; msg('Testing…');
    const r = await window.rreDesktop.testServer($('url').value);
    $('test').disabled = false;
    if (r.ok) { tested = r.url; $('url').value = r.url; $('save').disabled = false; msg(`Reached ${r.url} — company “${r.company || '?'}”. Click Connect & restart.`, 'ok'); }
    else { tested = null; $('save').disabled = true; msg(r.error, 'bad'); }
  });
  $('save').addEventListener('click', async () => { if (tested) await window.rreDesktop.saveServer(tested); });
  $('local').addEventListener('click', async () => { await window.rreDesktop.saveServer(''); });
  $('cancel').addEventListener('click', () => window.close());
  $('url').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('test').click(); });
})();
