/** Checks what is actually inside the built demo: no customer data, databases, environment files or private keys; 48-hour edition.
 *    node scripts/ci/verify-package.js <win-unpacked folder> */
const fs = require('fs'), path = require('path'), asar = require('@electron/asar');
const dir = path.resolve(process.argv[2] || 'dist-trial/win-unpacked'), archive = path.join(dir, 'resources', 'app.asar');
const problems = [];
const inside = asar.listPackage(archive).map((p) => p.replace(/\\/g, '/').replace(/^\//, ''));
const own = inside.filter((p) => !p.startsWith('node_modules/'));
for (const p of own) if (/^data\/|(^|\/)\.env(\.(?!example)[^/]*)?$|\.(db|sqlite3?|db-wal|db-shm)$|(^|\/)companies\.json$|private\.pem$/i.test(p)) problems.push('must not ship: ' + p);
for (const need of ['edition.json', 'core/license-public.pem', 'core/demoTrial.js', 'public/trial-expired.html', 'server.js']) if (!inside.includes(need)) problems.push('missing from the package: ' + need);
for (const p of own.filter((x) => /\.(js|json|pem|html)$/.test(x))) if (/-----BEGIN (RSA |EC )?PRIVATE KEY-----[\s\S]{40,}?-----END/.test(asar.extractFile(archive, path.normalize(p)).toString('utf8'))) problems.push('private key inside ' + p);
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
for (const f of walk(path.join(dir, 'resources'))) if (/(^|\\)(\.env|company\.db|companies\.json|private\.pem|portable\.flag)$/i.test(f)) problems.push('must not ship: ' + f);
if (inside.includes('edition.json')) { const e = JSON.parse(asar.extractFile(archive, 'edition.json')); if (e.demoTrial !== true || e.trialMinutes !== 2880) problems.push('edition.json is not the 48-hour demo: ' + JSON.stringify(e)); }
if (!fs.existsSync(path.join(dir, 'resources', 'python', 'python.exe'))) problems.push('the bundled Python (inventory module) is missing');
if (problems.length) { console.error(problems.slice(0, 30).join('\n')); process.exit(1); }
console.log(`package OK (${inside.length} files in app.asar)`);
