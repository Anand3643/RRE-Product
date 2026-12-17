/**
 * Builds a SEPARATE installer "RRE Tally Trial Demo" (own app id, install folder, shortcuts, uninstaller and data folder %APPDATA%\RRETallyTrialDemo),
 * so it can be tried beside the regular RRE Tally without touching it. Output: dist-trial/RRE-Tally-Trial-Demo-Setup.exe
 *   node scripts/build-trial-demo.js
 */
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const b = JSON.parse(JSON.stringify(pkg.build));
b.appId = 'com.rre.tally.trialdemo'; b.productName = 'RRE Tally Trial Demo';
b.directories = { output: 'dist-trial' };
b.files = [...b.files, 'edition.json'];
b.win.artifactName = 'RRE-Tally-Trial-Demo-Setup.exe';
Object.assign(b.nsis, { shortcutName: 'RRE Tally Trial Demo', uninstallDisplayName: 'RRE Tally Trial Demo', artifactName: 'RRE-Tally-Trial-Demo-Setup.exe', deleteAppDataOnUninstall: false });
const cfg = path.join(root, 'electron-builder.trial.json'), ed = path.join(root, 'edition.json');
fs.writeFileSync(cfg, JSON.stringify(b, null, 2));
fs.writeFileSync(ed, JSON.stringify({ edition: 'trial-demo', dataFolder: 'RRETallyTrialDemo', demoTrial: true, trialMinutes: 2880, appUserModelId: 'com.rre.tally.trialdemo' }));
let code = 1;
try {
  spawnSync(process.execPath, [path.join(__dirname, 'prebuild-info.js')], { cwd: root, stdio: 'inherit' });
  const r = spawnSync(process.execPath, [path.join(root, 'node_modules', 'electron-builder', 'cli.js'), '--config', cfg, '--win', 'nsis', '--x64'], { cwd: root, stdio: 'inherit' });
  code = r.status;
} finally { for (const f of [cfg, ed]) try { fs.unlinkSync(f); } catch (e) { /* already gone */ } }
process.exit(code || 0);
