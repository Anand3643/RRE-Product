// A damaged books file is recognised and set aside (renamed, never deleted); good and new files are left alone.
const fs = require('fs'), os = require('os'), path = require('path');
const damaged = require('./desktop/damaged');
let failed = 0;
const assert = (ok, name) => { console.log((ok ? '  [PASS] ' : '  [FAIL] ') + name); if (!ok) failed++; };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rre-damaged-'));
const put = (company, content) => { fs.mkdirSync(path.join(root, company), { recursive: true }); const f = path.join(root, company, 'company.db'); fs.writeFileSync(f, content); return f; };
const good = put('100000', Buffer.concat([Buffer.from('SQLite format 3\0', 'latin1'), Buffer.alloc(100)]));
const empty = put('100001', '');
const bad = put('100002', 'this is not a database at all');
const short = put('100003', 'abc');
fs.writeFileSync(bad + '-wal', 'journal');

assert(!damaged.isDamaged(good), 'a SQLite file is not damaged');
assert(!damaged.isDamaged(empty), 'an empty file is a new database, not damaged');
assert(damaged.isDamaged(bad) && damaged.isDamaged(short), 'other content is damaged');
assert(!damaged.isDamaged(path.join(root, 'none', 'company.db')), 'a missing file is not damaged');
assert(damaged.find(root).sort().join() === [bad, short].sort().join(), 'only the damaged files are found');
assert(damaged.find(path.join(root, 'no-such-folder')).length === 0, 'no books folder: nothing found');
const moved = damaged.setAside(damaged.find(root));
assert(!fs.existsSync(bad) && moved.every((f) => fs.existsSync(f) && /\.damaged-\d{4}-/.test(f)), 'damaged files are renamed');
assert(moved.some((f) => fs.readFileSync(f, 'utf8') === 'this is not a database at all'), 'their content is kept');
assert(moved.some((f) => fs.existsSync(f + '-wal')) && !fs.existsSync(bad + '-wal'), 'the journal goes with its file');
assert(fs.existsSync(good) && fs.existsSync(empty) && damaged.find(root).length === 0, 'the other books are untouched');

fs.rmSync(root, { recursive: true, force: true });
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
