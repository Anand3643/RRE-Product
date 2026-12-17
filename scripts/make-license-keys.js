/** Makes license keys for the RRE Tally Trial Demo (offline; each key unlocks one installation).  node scripts/make-license-keys.js [count]
 *  Use the same RRE_LICENSE_SECRET here as the one the program is run with (default: the built-in demo secret). */
const d = require('../core/demoTrial');
const n = Math.max(1, Math.min(500, parseInt(process.argv[2], 10) || 1));
for (let i = 0; i < n; i++) console.log(d.makeKey());
