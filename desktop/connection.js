/**
 * RRE desktop app — which server it works with.
 *   - none set (default): it starts its own server on this computer (local books, as before);
 *   - a server address (saved in <settings folder>/desktop.json, or RRE_SERVER_URL): it opens that RRE server instead, so every
 *     computer connected to the same server works on the same books (the hosted server keeps them in its central database).
 * Internet addresses must be https://. Plain http:// is accepted only for this computer or a computer on the local network.
 * No Node / Electron dependency except the file location, so it can be tested with plain node (test_desktop_connection.js).
 */
const fs = require('fs');
const path = require('path');

const FILE = 'desktop.json';

/** true for this computer and private network addresses (where plain http is acceptable) */
function isPrivateHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return /^(fc|fd)[0-9a-f]{2}:/.test(h) || /^fe80:/.test(h); // IPv6 unique-local / link-local
  const [a, b] = [+m[1], +m[2]];
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/** a typed address -> "https://host[:port]" (origin only), or an error message */
function normalizeServerUrl(input) {
  let s = String(input || '').trim();
  if (!s) return { ok: false, error: 'Type the server address.' };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = (isPrivateHost(s.split(/[/:]/)[0]) ? 'http://' : 'https://') + s;
  let u;
  try { u = new URL(s); } catch (e) { return { ok: false, error: 'That is not a valid address.' }; }
  if (!['http:', 'https:'].includes(u.protocol)) return { ok: false, error: 'The address must start with https:// (or http:// on your own network).' };
  if (u.username || u.password) return { ok: false, error: 'Do not put a user name or password in the address.' };
  if (u.protocol === 'http:' && !isPrivateHost(u.hostname)) return { ok: false, error: 'An internet server must use https:// (plain http:// would send your books unencrypted). http:// is only for a computer on your own network.' };
  return { ok: true, url: u.origin };
}

function configPath(dir) { return path.join(dir, FILE); }
function readServerUrl(dir, env = process.env) {
  if (env.RRE_SERVER_URL) { const n = normalizeServerUrl(env.RRE_SERVER_URL); return n.ok ? n.url : null; }
  try {
    const j = JSON.parse(fs.readFileSync(configPath(dir), 'utf8'));
    const n = j && j.server_url ? normalizeServerUrl(j.server_url) : null;
    return n && n.ok ? n.url : null;
  } catch (e) { return null; }
}
function saveServerUrl(dir, url) {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = configPath(dir) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ server_url: url || null, saved_at: new Date().toISOString() }, null, 2), 'utf8');
  fs.renameSync(tmp, configPath(dir));
}

/** is there an RRE server at this address? (GET /api/gateway/info) -> { ok, url, company } | { ok:false, error } */
async function probeServer(input, { timeoutMs = 8000, fetchImpl = globalThis.fetch } = {}) {
  const n = normalizeServerUrl(input);
  if (!n.ok) return n;
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(n.url + '/api/gateway/info', { signal: ctl.signal, headers: { Accept: 'application/json' } });
    const j = await res.json().catch(() => null);
    if (res.status === 401 || res.status === 403) return { ok: true, url: n.url, company: null, note: 'sign-in required' };
    if (!res.ok || !j || !j.success || !j.data) return { ok: false, error: `${n.url} answered, but it is not an RRE server (status ${res.status}).` };
    return { ok: true, url: n.url, company: (j.data.company && j.data.company.name) || null };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? `No answer from ${n.url} within ${Math.round(timeoutMs / 1000)} s. Check the address and the internet connection.` : `Could not reach ${n.url} (${e.cause && e.cause.code ? e.cause.code : e.message}).` };
  } finally { clearTimeout(t); }
}

module.exports = { isPrivateHost, normalizeServerUrl, readServerUrl, saveServerUrl, probeServer, configPath };
