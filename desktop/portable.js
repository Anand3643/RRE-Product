/**
 * RRE Tally — the extract-and-run (standalone ZIP) copy: which books does it use?
 *
 * The books are never kept in the program folder or a temporary folder, and the program never asks or lists company names at start:
 *   - each Windows account has its own books, in its own AppData: a new computer or a new account starts empty;
 *   - the same account keeps using the same books, from whichever folder the program (or a newer version) is opened:
 *     %APPDATA%TallyPrimeGolddata (also the books of the installed edition);
 *   - a copy made by an earlier version keeps the books it already had (data-id.txt in its folder), and where only such earlier
 *     books exist on this account, the most recently used ones are opened.
 */
const fs = require('fs');
const path = require('path');

const FLAG = 'portable.flag';
const ID_FILE = 'data-id.txt';
const INSTALLED = 'installed';

const isPortable = (appDir) => fs.existsSync(path.join(appDir, FLAG));
const portableRoot = (appData) => path.join(appData, 'RRE Tally Portable');
const homeFor = (appData, id) => (id === INSTALLED ? path.join(appData, 'TallyPrimeGold') : path.join(portableRoot(appData), id));

/** Run straight from inside the ZIP, Windows unpacks to a temporary folder: refuse, the copy must be extracted first. */
const inTempFolder = (appDir, tempDir) => /\.zip(\\|\/)/i.test(appDir + path.sep) || /(^|\\|\/)(Temp1_|Rar\$)/i.test(appDir) || (!!tempDir && path.resolve(appDir).toLowerCase().startsWith(path.resolve(tempDir).toLowerCase() + path.sep) && /\.zip/i.test(appDir));

/** The id this folder already uses, if its books are still on this computer. */
function currentId(appDir, appData) {
  let id = '';
  try { id = fs.readFileSync(path.join(appDir, ID_FILE), 'utf8').trim(); } catch (e) { return null; }
  if (id !== INSTALLED && !/^[a-f0-9]{12}$/.test(id)) return null;
  return fs.existsSync(homeFor(appData, id)) ? id : null;
}

/** Books already on this computer that this folder could open (not the empty, never-used ones), newest first: [{ id, companies: [names], used: Date }] */
function existingBooks(appData) {
  let ids = [];
  try { ids = fs.readdirSync(portableRoot(appData)).filter((n) => /^[a-f0-9]{12}$/.test(n)); } catch (e) { /* none yet */ }
  const out = [];
  for (const id of [...ids, INSTALLED]) {
    const data = path.join(homeFor(appData, id), 'data');
    const db = path.join(data, '100000', 'company.db');
    if (!fs.existsSync(db)) continue;
    let companies = [], known = false;
    try { companies = JSON.parse(fs.readFileSync(path.join(data, 'companies.json'), 'utf8')).companies.map((c) => c.name); known = true; } catch (e) { /* not written yet: assume it holds books */ }
    // books that were opened but never given a company (still the untouched "My Company") are not worth asking about
    if (known && companies.every((n) => !n || /^my company$/i.test(String(n).trim()))) continue;
    const used = [db, db + '-wal'].reduce((t, f) => { try { return Math.max(t, fs.statSync(f).mtimeMs); } catch (e) { return t; } }, 0);
    out.push({ id, companies, used: new Date(used) });
  }
  return out.sort((a, b) => b.used - a.used);
}

/** The books a folder that has not been used yet opens (no question is asked). */
function defaultId(appData) {
  const books = existingBooks(appData); // newest first, never the untouched empty ones
  if (books.some((b) => b.id === INSTALLED) || !books.length) return INSTALLED;
  return books[0].id;
}

/** The books of this folder, remembered in data-id.txt. A folder that cannot be written to works too: the same rule applies next time. */
function resolve(appDir, appData) {
  const known = currentId(appDir, appData);
  if (known) return known;
  const id = defaultId(appData);
  fs.mkdirSync(homeFor(appData, id), { recursive: true });
  try { fs.writeFileSync(path.join(appDir, ID_FILE), id, 'utf8'); } catch (e) { /* read-only folder */ }
  return id;
}

module.exports = { isPortable, portableRoot, homeFor, inTempFolder, currentId, existingBooks, defaultId, resolve, INSTALLED };
