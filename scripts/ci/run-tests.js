/** Runs the test_*.js suites one by one and writes test-report.md.  node scripts/ci/run-tests.js [unit|browser|all]
 *  Nothing is skipped silently: a suite listed in scripts/ci/known-failures.json still runs and is reported; it only does not block. */
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const root = path.resolve(__dirname, '..', '..'), group = process.argv[2] || 'all';
const known = JSON.parse(fs.readFileSync(path.join(__dirname, 'known-failures.json'), 'utf8'));
const isBrowser = (f) => /_browser\.js$/.test(f);
const suites = fs.readdirSync(root).filter((f) => /^test_.*\.js$/.test(f) && (group === 'all' || isBrowser(f) === (group === 'browser'))).sort();
const rows = [];
for (const f of suites) {
  const t = Date.now();
  const r = spawnSync(process.execPath, [f], { cwd: root, encoding: 'utf8', timeout: 300000, maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const failed = r.status !== 0 || /\b[1-9]\d* failed\b/.test(out); // some suites report failures but exit 0
  const result = !failed ? 'PASS' : known[f] ? 'KNOWN FAILURE' : 'FAIL';
  const summary = (out.match(/\d+ (passed|failed)[^\n]*/g) || []).pop() || (r.error ? r.error.code : `exit ${r.status}`);
  rows.push({ f, result, summary, seconds: Math.round((Date.now() - t) / 1000) });
  console.log(`${result.padEnd(13)} ${f}  ${summary}`);
  if (result === 'FAIL') console.log(out.split('\n').slice(-25).join('\n'));
}
const count = (x) => rows.filter((r) => r.result === x).length;
const head = `${rows.length} suites: ${count('PASS')} passed, ${count('FAIL')} failed, ${count('KNOWN FAILURE')} known failures`;
fs.writeFileSync(path.join(root, `test-report-${group}.md`), `# Test report (${group})\n\n${new Date().toISOString()}\n\n${head}\n\n| Suite | Result | Detail | s |\n|---|---|---|---|\n` + rows.map((r) => `| ${r.f} | ${r.result} | ${r.summary.replace(/\|/g, '/')} | ${r.seconds} |`).join('\n') + '\n');
console.log(head);
process.exit(count('FAIL') ? 1 : 0);
