/** Collects releases/<version>/: installer, portable ZIP, release notes, version.json and SHA-256 sums. Run after the build and tests.
 *    DEMO_VERSION=1.0.0 node scripts/ci/package-release.js */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawnSync } = require('child_process');
const root = path.resolve(__dirname, '..', '..'), version = process.env.DEMO_VERSION || '1.0.0';
const out = path.join(root, 'releases', version), built = path.join(root, 'dist-trial');
fs.mkdirSync(out, { recursive: true });
const installer = path.join(out, `RRE-Tally-2-Day-Demo-Trial-${version}-Setup.exe`), zip = path.join(out, `RRE-Tally-2-Day-Demo-Trial-${version}-Portable.zip`);
fs.copyFileSync(path.join(built, 'RRE-Tally-Trial-Demo-Setup.exe'), installer);
const z = spawnSync('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path '${path.join(built, 'win-unpacked', '*').replace(/'/g, "''")}' -DestinationPath '${zip.replace(/'/g, "''")}' -Force`], { stdio: 'inherit' });
if (z.status !== 0) throw new Error('could not create the portable ZIP');
const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
fs.writeFileSync(path.join(out, 'version.json'), JSON.stringify({ product: 'RRE Tally 2-Day Demo Trial', version, commit, built: new Date().toISOString(), trialHours: 48 }, null, 2) + '\n');
fs.writeFileSync(path.join(out, 'RELEASE-NOTES.md'), `# RRE Tally Demo Trial v${version}\n\n- Installer: run the Setup .exe.\n- Portable: extract the ZIP completely, then run "RRE Tally Trial Demo.exe".\n- 48-hour free trial with all features; a license key unlocks it afterwards. Data is never deleted at expiry.\n- Data is stored in %APPDATA%\\RRETallyTrialDemo (not in the program folder).\n- Not code-signed: Windows may show a SmartScreen warning.\n\nCommit ${commit}\n`);
const sum = (f) => new Promise((rs, rj) => { const h = crypto.createHash('sha256'); fs.createReadStream(f).on('data', (d) => h.update(d)).on('end', () => rs(`${h.digest('hex')}  ${path.basename(f)}`)).on('error', rj); });
Promise.all([installer, zip].map(sum)).then((l) => { fs.writeFileSync(path.join(out, 'SHA256SUMS.txt'), l.join('\n') + '\n'); console.log('release ready in ' + out); });
