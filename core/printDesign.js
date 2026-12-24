/**
 * RRE Tally — print customisation, company by company. The company default and each document's own design are kept in this company's
 * app_settings ('print_design'); every printed or PDF document is dressed with its header, footer and margins on the way out.
 * Nothing is added to a document until a header, a footer or a layout is switched on, so existing prints are unchanged.
 */
const core = require('../public/ext/print-design-core.js');
const db = require('./db');

const KEY = 'print_design';
const cache = new Map(); // company number -> { at, all, company }
const TTL = 3000;
const bad = (m, status = 400) => Object.assign(new Error(m), { status });

function emptyAll() { return { global: core.defaults(), docs: {} }; }

async function readAll() {
  await db.run('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT)');
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [KEY]);
  let raw = {}; try { raw = r ? JSON.parse(r.value) : {}; } catch (e) { console.warn(`[Print design] The saved print design could not be read: ${e.message}`); }
  const images = core.pictures(raw); // older saves kept the pictures inside the company default
  const bare = (s) => { const c = core.sanitize(s); c.header.image = ''; c.header.logo = ''; c.footer.image = ''; return c; };
  const docs = {};
  for (const [t] of core.DOC_TYPES) if (raw.docs && raw.docs[t]) docs[t] = bare(raw.docs[t]);
  return { global: bare(raw.global), docs, images };
}

async function companyContext() {
  let co = {}; try { co = (await db.get('SELECT * FROM company_info ORDER BY id LIMIT 1')) || {}; } catch (e) { co = {}; }
  let extra = {}; try { const r = await db.get("SELECT value FROM app_settings WHERE key = 'company_contact'"); extra = r ? JSON.parse(r.value) : {}; } catch (e) { extra = {}; }
  const contact = [extra.phone || co.business_phone ? `Phone: ${extra.phone || co.business_phone}` : '', extra.email || co.business_email ? `Email: ${extra.email || co.business_email}` : '', extra.website || co.website].filter(Boolean).join(' · ');
  let addressHtml = '';
  try { addressHtml = require('./addressFormat').addressHtml(co, extra); } catch (e) { addressHtml = ''; }
  return { name: co.formal_name || co.name || '', addressHtml, contact };
}

async function load() {
  const key = db.getCompanyNumber();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit;
  const entry = { at: Date.now(), all: await readAll(), company: await companyContext() };
  cache.set(key, entry);
  return entry;
}
const forget = () => cache.delete(db.getCompanyNumber());

const today = () => { const d = new Date(); return `${String(d.getDate()).padStart(2, '0')}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]}-${d.getFullYear()}`; };

/** The document with this company's print design applied (unchanged when nothing is switched on). */
async function apply(html, urlPath, docType) {
  if (typeof html !== 'string' || html.indexOf(core.MARK) >= 0 || html.indexOf('rre-pd-off') >= 0) return html;
  try {
    const { all, company } = await load();
    const type = docType || core.detectType(html, urlPath);
    const settings = core.effective(all, type);
    return core.decorate(html, settings, { company, today: today() });
  } catch (e) {
    console.warn(`[Print design] Not applied: ${e.message}`);
    return html;
  }
}

async function state() {
  const { all, company } = await load();
  return { global: all.global, docs: all.docs, images: all.images, company, types: core.DOC_TYPES, today: today() };
}

async function save(body) {
  body = body || {};
  const cur = await readAll();
  // the pictures belong to the company, not to one design: uploaded (or removed) once, the same on every document
  const given = body.images || (body.settings ? { header: body.settings.header && body.settings.header.image, logo: body.settings.header && body.settings.header.logo, footer: body.settings.footer && body.settings.footer.image } : null);
  if (given) for (const k of ['header', 'logo', 'footer']) if (given[k] !== undefined) cur.images[k] = core.pictures({ images: { [k]: given[k] || '' } })[k];
  const strip = (s) => { const c = core.sanitize(s); c.header.image = ''; c.header.logo = ''; c.footer.image = ''; return c; };
  if (body.scope === 'global') cur.global = strip(body.settings);
  else if (core.DOC_TYPES.some((t) => t[0] === body.scope)) {
    if (body.settings === null) delete cur.docs[body.scope]; else cur.docs[body.scope] = strip(body.settings);
  } else throw bad('Choose the company default or one of the documents.');
  const text = JSON.stringify(cur);
  if (text.length > 9000000) throw bad('The pictures are too large. Use smaller images.');
  await db.run('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT)');
  await db.run('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)', [KEY, text]);
  forget();
  return state();
}

/** Wraps res.send so every printable HTML page of the API is dressed before it leaves (API responses only). */
function middleware(req, res, next) {
  if (req.path.startsWith('/print-design') || req.get('x-rre-print-raw')) return next(); // the designer asks for the plain page and applies the design itself
  const send = res.send;
  res.send = function patched(body) {
    const type = String(res.getHeader('Content-Type') || '');
    if (typeof body !== 'string' || !/text\/html/i.test(type) || !/<\/body>/i.test(body) || !/@page/.test(body)) return send.call(this, body);
    apply(body, req.originalUrl || req.path).then((out) => send.call(this, out), () => send.call(this, body));
    return this;
  };
  next();
}

module.exports = { apply, state, save, middleware, forget, core };
