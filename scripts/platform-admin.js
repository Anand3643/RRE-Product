#!/usr/bin/env node
/**
 * Creates a platform administrator (the person who approves companies) on THIS server's registry.
 *   RRE_PA_PASSWORD='a strong password' node scripts/platform-admin.js create <username> [email]
 * The password is read from the environment so it is not left in your shell history. Run it on the server, in the folder of the program
 * (set RRE_DATA_ROOT the same way the server has it). Once one exists, every new company waits for approval; existing companies are not affected.
 * Without a server at hand, set RRE_PLATFORM_ADMIN_USER and RRE_PLATFORM_ADMIN_PASSWORD instead: the first start creates the account.
 */
const reg = require('../core/platformRegistry');
(async () => {
  const [cmd, username, email] = process.argv.slice(2);
  if (cmd !== 'create' || !username || !process.env.RRE_PA_PASSWORD) {
    console.error("Usage: RRE_PA_PASSWORD='...' node scripts/platform-admin.js create <username> [email]");
    process.exit(2);
  }
  try {
    const r = await reg.createAdmin({ username, password: process.env.RRE_PA_PASSWORD, email });
    console.log(`Platform administrator "${r.username}" created. Sign in at /platform-admin.html`);
    process.exit(0);
  } catch (e) { console.error(e.message); process.exit(1); }
})();
