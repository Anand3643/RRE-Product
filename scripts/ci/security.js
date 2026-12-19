/** Security gate: secret scan of the tracked files, dependency audit of what ships, and a few configuration checks. */
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const root = path.resolve(__dirname, '..', '..');
const problems = [];
const tracked = spawnSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
const PATTERNS = {
  'private key': /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]{40,}?-----END/, 'AWS access key': /\bAKIA[0-9A-Z]{16}\b/,
  'GitHub token': /\bgh[pousr]_[A-Za-z0-9]{36}\b/, 'Google API key': /\bAIza[0-9A-Za-z_-]{35}\b/, 'live API secret': /\bsk[-_](live|ant|proj)[-_][A-Za-z0-9_-]{20,}/
};
for (const f of tracked) {
  if (/(^|\/)\.env(\.(?!example)[^/]*)?$/.test(f)) problems.push(`an environment file is committed: ${f}`);
  let text; try { text = fs.readFileSync(path.join(root, f), 'utf8'); } catch (e) { continue; }
  for (const [name, re] of Object.entries(PATTERNS)) if (re.test(text)) problems.push(`possible ${name} in ${f}`); // the value is never printed
}
const allow = JSON.parse(fs.readFileSync(path.join(__dirname, 'audit-allow.json'), 'utf8'));
const audit = spawnSync('npm audit --omit=dev --json', { cwd: root, shell: true, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
let report; try { report = JSON.parse(audit.stdout); } catch (e) { report = null; }
if (!report || !report.vulnerabilities) problems.push('npm audit did not run (no network?)');
else for (const v of Object.values(report.vulnerabilities)) {
  if (v.severity !== 'high' && v.severity !== 'critical') continue;
  if (v.severity === 'high' && allow[v.name]) console.log(`ACCEPTED (still open) high: ${v.name}: ${allow[v.name]}`);
  else problems.push(`${v.severity} vulnerability in shipped dependency ${v.name}`);
}
const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
if (/nodeIntegration\s*:\s*true/.test(main)) problems.push('main.js enables nodeIntegration');
if (/contextIsolation\s*:\s*false/.test(main)) problems.push('main.js disables contextIsolation');
if (!fs.existsSync(path.join(root, 'core', 'license-public.pem'))) problems.push('core/license-public.pem is missing');
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`security checks OK (${tracked.length} tracked files scanned)`);
