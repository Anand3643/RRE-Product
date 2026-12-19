/** Code quality gate. The project has no lint or TypeScript setup, so this checks: every JavaScript file parses, every local
 *  require() points to a real file, every package.json script points to a real file, and the installed dependencies are consistent. */
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const root = path.resolve(__dirname, '..', '..');
const git = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' });
const files = git.stdout.split('\n').filter((f) => /\.(js|cjs|mjs)$/.test(f) && !/(^|\/)(vendor|dist|node_modules)\//.test(f));
const problems = [];
for (const f of files) {
  const full = path.join(root, f);
  const r = spawnSync(process.execPath, ['--check', full], { encoding: 'utf8' });
  if (r.status !== 0) problems.push(`syntax: ${f}: ${(r.stderr.match(/SyntaxError.*/) || [''])[0]}`);
  if (f.startsWith('public/')) continue;
  for (const m of fs.readFileSync(full, 'utf8').matchAll(/^\s*(?:const|let|var)[^\n]*?require\(['"](\.{1,2}\/[^'"]+)['"]\)/gm)) {
    try { require.resolve(path.resolve(path.dirname(full), m[1])); } catch (e) { problems.push(`import: ${f}: ${m[1]} not found`); }
  }
}
const pkg = require(path.join(root, 'package.json'));
for (const [name, cmd] of Object.entries(pkg.scripts)) {
  const m = /^node (\S+\.js)/.exec(cmd);
  if (m && !fs.existsSync(path.join(root, m[1]))) problems.push(`package.json script "${name}": ${m[1]} is missing`);
}
const ls = spawnSync('npm ls --omit=dev --depth=0', { cwd: root, shell: true, encoding: 'utf8' });
if (ls.status !== 0) problems.push('dependencies: ' + ls.stderr.trim().slice(0, 500));
console.log(`checked ${files.length} JavaScript files`);
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log('OK');
