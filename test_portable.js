/** Which books the extract-and-run copy opens (desktop/portable.js): never a question, never another account's books.   node test_portable.js */
const fs = require('fs');
const os = require('os');
const path = require('path');
const portable = require('./desktop/portable');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d}`); failed++; } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_portable_test_'));
const dir = (...p) => { const d = path.join(tmp, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
const books = (appData, id, company) => {
  const data = path.join(portable.homeFor(appData, id), 'data'); fs.mkdirSync(path.join(data, '100000'), { recursive: true });
  fs.writeFileSync(path.join(data, '100000', 'company.db'), 'SQLite format 3\0');
  fs.writeFileSync(path.join(data, 'companies.json'), JSON.stringify({ companies: [{ name: company }] }));
};

let user = dir('new-user'), app = dir('copy1');
assert(portable.resolve(app, user) === portable.INSTALLED && !fs.existsSync(path.join(user, 'TallyPrimeGold', 'data')), 'a new computer or Windows account: its own folder, with no books in it yet');
books(user, portable.INSTALLED, 'My Own Traders');
assert(portable.resolve(app, user) === portable.INSTALLED, 'the same copy again: the same books');
assert(portable.resolve(dir('copy2-newer-version'), user) === portable.INSTALLED, 'a newer version extracted elsewhere: the same books, without asking');
assert(portable.resolve(dir('copy3'), dir('other-windows-user')) === portable.INSTALLED && !fs.existsSync(path.join(tmp, 'other-windows-user', 'TallyPrimeGold', 'data', '100000')), 'another Windows account sees none of them');

user = dir('older-portable-user');
books(user, 'aaaaaaaaaaaa', 'Earlier Books');
const old = dir('old-copy'); fs.writeFileSync(path.join(old, 'data-id.txt'), 'aaaaaaaaaaaa');
assert(portable.resolve(old, user) === 'aaaaaaaaaaaa', 'a copy of an earlier version keeps the books it already had');
assert(portable.resolve(dir('fresh-copy'), user) === 'aaaaaaaaaaaa', 'only earlier portable books on this account: they are opened, not hidden behind new empty ones');
books(user, 'bbbbbbbbbbbb', 'My Company');
assert(portable.resolve(dir('fresh-copy2'), user) === 'aaaaaaaaaaaa', 'never-used empty books are passed over');

const ro = path.join(tmp, 'not-a-folder'); fs.writeFileSync(ro, 'x');
assert(portable.resolve(ro, dir('ro-user')) === portable.INSTALLED, 'a program folder that cannot be written to still starts');
assert(!/showMessageBox[^;]*already has books/.test(fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8')), 'the "This computer already has books" popup is gone');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
