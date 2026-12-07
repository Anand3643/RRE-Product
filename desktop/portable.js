/**
 * RRE Tally — the extract-and-run (portable ZIP) copy: which books does THIS folder use?
 *
 * The books are never kept in the program folder or a temporary folder. They live in
 *   %APPDATA%\RRE Tally Portable\<id>\data
 * and the program folder only remembers its <id> (data-id.txt, written at first start and never part of the ZIP). So:
 *   - every extracted copy has books of its own;
 *   - copying a newer version over the folder keeps the same books;
 *   - a copy extracted somewhere new asks before it opens books that already exist on this computer.
 * "installed" as the id means the books of the installed edition (%APPDATA%\TallyPrimeGold\data).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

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

/** Remembers the choice in the program folder (and makes the folder of the books). Throws when the program folder is read-only. */
function choose(appDir, appData, id) {
  const chosen = id || crypto.randomBytes(6).toString('hex');
  fs.mkdirSync(homeFor(appData, chosen), { recursive: true });
  fs.writeFileSync(path.join(appDir, ID_FILE), chosen, 'utf8');
  return chosen;
}

module.exports = { isPortable, portableRoot, homeFor, inTempFolder, currentId, existingBooks, choose, INSTALLED };
