/** Vendor only. Makes license keys for the RRE Tally Demo Trial.
 *    node scripts/make-license-keys.js --init   once: creates your private key and core/license-public.pem (then rebuild the installer)
 *    node scripts/make-license-keys.js [count]  prints keys
 *  The private key is kept OUTSIDE the project (default %USERPROFILE%\.rre-license\private.pem, or RRE_LICENSE_PRIVATE_KEY_FILE).
 *  Back it up and never commit or share it. */
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const file = process.env.RRE_LICENSE_PRIVATE_KEY_FILE || path.join(os.homedir(), '.rre-license', 'private.pem');
const pub = path.join(__dirname, '..', 'core', 'license-public.pem');
if (process.argv[2] === '--init') {
  if (!fs.existsSync(file)) {
    const k = crypto.generateKeyPairSync('ed25519');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, k.privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
  }
  fs.writeFileSync(pub, crypto.createPublicKey(fs.readFileSync(file)).export({ type: 'spki', format: 'pem' }));
  console.log('Private key: ' + file + '\nPublic key:  ' + pub);
} else {
  if (!fs.existsSync(file)) { console.error('No private key at ' + file + '. Run with --init first.'); process.exit(1); }
  const demo = require('../core/demoTrial'), key = crypto.createPrivateKey(fs.readFileSync(file));
  const n = Math.max(1, Math.min(500, parseInt(process.argv[2], 10) || 1));
  for (let i = 0; i < n; i++) console.log(demo.makeKey(key));
}
