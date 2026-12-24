/**
 * RRE Tally — server-side authorisation for the EXISTING /api routes.
 *
 * Until now roles were enforced only in the browser, so any local process could call
 * /api/* directly. This guard requires a valid signed session token and applies the same
 * role permissions the UI already applies (getRolePermissions). It changes no route logic.
 *
 * Emergency switch: set RRE_ENFORCE_AUTH=0 to disable (logged loudly at startup).
 * /api/platform/* routes carry their own requireAuth() and are skipped here.
 */
const { identify, DEFAULT_OWNER, isAuthEnforced, trialRefusal } = require('./auth');
const { getRolePermissions } = require('./db');
const { moduleOf } = require('./identity');


// Public: needed before login or harmless read-only status.
const PUBLIC = [
  ['GET', /^\/api\/auth\/mode\.js\/?$/],
  ['POST', /^\/api\/auth\/(login|register|google|forgot|reset|signup|verify-email|resend-verification)\/?$/],
  ['GET', /^\/api\/auth\/(config|reset\/validate|trial-contact|countries)\/?$/],
  ['GET', /^\/api\/auth\/country-profile\/[A-Za-z]{2}\/?$/], // company creation: what a country sets up (currency, tax)
  ['POST', /^\/api\/auth\/license\/activate\/?$/], // from the "trial expired" page: proves the account with its password
  ['GET', /^\/api\/auth\/permissions\/?$/],
  ['GET', /^\/api\/auth\/setup-status\/?$/],
  ['POST', /^\/api\/auth\/setup\/?$/],
  ['POST', /^\/api\/auth\/guest\/?$/],
  ['POST', /^\/api\/auth\/auto\/?$/], // answers only when RRE_SKIP_LOGIN=1 and the request comes from this computer
  ['GET', /^\/api\/health\/?$/],
  ['GET', /^\/api\/gateway\/info\/?$/],
  ['GET', /^\/api\/settings(\/storage)?\/?$/],
  ['GET', /^\/api\/system\/update-status\/?$/],
  ['GET', /^\/api\/company-admin\/companies\/?$/], // the sign-in page: leave for another company (this computer only)
  ['POST', /^\/api\/company-admin\/open\/?$/]
];

// Ordered: first match wins. perm = key in getRolePermissions(role).
const RULES = [
  { m: 'POST', re: /^\/api\/auth\/guest-access\/?$/, perm: 'canManageUsers' },
  { re: /^\/api\/auth\/users/, perm: 'canManageUsers' },
  { re: /^\/api\/auth\/audit-log/, perm: 'canViewAuditTrail' },
  { re: /^\/api\/system\/logs/, perm: 'canViewAuditTrail' },
  { m: 'POST', re: /^\/api\/system\/perform-update/, perm: 'canAlterCompany' },
  { re: /^\/api\/company\/(clean-slate|load-demo)/, perm: 'canCleanSlate' },
  { re: /^\/api\/company\/update/, perm: 'canAlterCompany' },
  { m: 'PUT', re: /^\/api\/currency\//, perm: 'canAlterCompany' },
  { m: 'POST', re: /^\/api\/currency\/(currencies|rates)/, perm: 'canAlterCompany' },
  { m: 'POST', re: /^\/api\/backup\/restore/, perm: 'canAlterCompany' },
  { m: 'POST', re: /^\/api\/backup\/company\//, perm: 'canAlterCompany' },
  { m: 'PUT', re: /^\/api\/backup\/company\//, perm: 'canAlterCompany' },
  { re: /^\/api\/backup\//, perm: 'canViewAuditTrail' },
  { re: /^\/api\/export\/tally-xml/, perm: 'canViewFinancials' },
  { re: /^\/api\/reports\/(trial-balance|profit-loss|balance-sheet|ratio-analysis)/, perm: 'canViewFinancials' },
  { m: 'DELETE', re: /^\/api\/vouchers\/\d+/, perm: 'canDeleteVouchers' },
  { m: 'POST', re: /^\/api\/vouchers\/\d+\/reverse\/?$/, perm: 'canEditVouchers' }, // correcting posted books
  { m: 'PUT', re: /^\/api\/vouchers\/\d+\/?$/, perm: 'canEditVouchers', checkVoucherType: true }, // altering a posted voucher
  { m: 'PUT', re: /^\/api\/vouchers\/settings\//, perm: 'canManageUsers' },          // company accounting settings: administrators
  { m: 'POST', re: /^\/api\/vouchers\/?$/, perm: 'canCreateVouchers', checkVoucherType: true },
  { m: 'POST', re: /^\/api\/masters\//, perm: 'canCreateVouchers' },
  { m: 'POST', re: /^\/api\/ledger-import\/(parse|validate|commit)\/?$/, perm: 'canCreateVouchers' },
  { m: 'PUT', re: /^\/api\/masters\/ledgers\/\d+\/?$/, perm: 'canEditVouchers' }, // ledger alteration (group, opening balance ...) changes the books
  { m: 'DELETE', re: /^\/api\/masters\/ledgers\/\d+\/?$/, perm: 'canDeleteVouchers' }, // only an unused ledger (mastersApi refuses one with history)
  // Quotations can be converted into Sales invoices (a posting), so changing them needs the same permission as posting
  { re: /^\/api\/quotations(\/|$)/, m: 'POST', perm: 'canCreateVouchers' },
  { re: /^\/api\/quotations(\/|$)/, m: 'PUT', perm: 'canCreateVouchers' },
  { re: /^\/api\/quotations(\/|$)/, m: 'DELETE', perm: 'canCreateVouchers' },
  // The report centre holds sales analytics and receivable ageing
  { re: /^\/api\/report-center(\/|$)/, perm: 'canViewFinancials' },
  { m: 'POST', re: /^\/api\/reports\/bank-reconciliation\/clear/, perm: 'canCreateVouchers' }
  // anything else under /api: authenticated user is enough (reads, AI drafts, dashboard)
];

// Administration of the application as a whole (people, companies, updates, backups, the sidecar inventory): never for a customer
const ADMIN_ONLY = [/^\/api\/auth\/(users|login-activity|migration|guest-access|modules|audit-log)/, /^\/api\/companies/, /^\/api\/system\//, /^\/api\/backup\//, /^\/api\/portal(\/|$)/];

const KNOWN_VOUCHER_TYPES = ['Contra', 'Payment', 'Receipt', 'Journal', 'Sales', 'Purchase', 'Debit Note', 'Credit Note'];

function routeGuard(req, res, next) {
  const enforce = isAuthEnforced();
  const user = identify(req);
  if (user) req.user = user;
  else if (!enforce) req.user = DEFAULT_OWNER;
  if (!enforce) return next();
  const url = req.originalUrl.split('?')[0];
  // the Tally XML gateway reads the books too: a company that asks for sign-in gives it nothing without one
  if (req.method === 'POST' && /^\/(tally-xml\/?)?$/i.test(url) && !(user && !user.pwc && getRolePermissions(user.role).canViewFinancials)) {
    return res.status(401).json({ success: false, error: 'Sign in to use the XML gateway of this company.', code: 'AUTH_REQUIRED' });
  }
  if (!url.startsWith('/api/') || url.startsWith('/api/platform/') || url.startsWith('/api/platform-admin/')) return next();
  if (req.method === 'OPTIONS') return next();
  if (PUBLIC.some(([m, re]) => m === req.method && re.test(url))) return next();

  if (!user) {
    return res.status(401).json({ success: false, error: 'Authentication required. Please log in again.', code: 'AUTH_REQUIRED' });
  }

  // Free trial over (or revoked): the whole application is closed for this account, every route and API. Only learning the state and signing out stay open.
  if (user.trialBlock && !(req.method === 'POST' && /^\/api\/auth\/logout\/?$/.test(url)) && !(req.method === 'GET' && /^\/api\/auth\/trial\/?$/.test(url))) {
    return res.status(403).json(trialRefusal(user.trialBlock));
  }

  const OWN = (req.method === 'POST' && /^\/api\/auth\/(change-password|logout)\/?$/.test(url)) || (req.method === 'GET' && /^\/api\/auth\/me\/?$/.test(url));
  if (user.pwc && !OWN) {
    return res.status(403).json({ success: false, error: 'You must choose a new password before continuing.', code: 'PASSWORD_CHANGE_REQUIRED', must_change_password: true });
  }

  // A customer with books of their own (everyone who signs up) uses the whole application, but only in THEIR company and never the administration of the
  // application itself. A customer who is only linked to one of the owner's customer accounts stays confined to /api/portal.
  if (user.role === 'Customer' && user.companyId && ADMIN_ONLY.some((re) => re.test(url)) && !OWN) {
    return res.status(403).json({ success: false, error: 'This is part of the administration of the application.', code: 'FORBIDDEN' });
  }
  if (user.role === 'Customer' && !user.companyId && !/^\/api\/portal(\/|$)/.test(url) && !OWN && !(req.method === 'PUT' && /^\/api\/auth\/me\/?$/.test(url))) {
    return res.status(403).json({ success: false, error: 'Customer portal accounts can only use the customer portal.', code: 'PORTAL_ONLY' });
  }

  // An employee whose administrator limited them to certain modules cannot use the others (administrators are never limited).
  if (Array.isArray(user.modules) && user.role !== 'Owner' && user.role !== 'Administrator') {
    const mod = moduleOf(url);
    if (mod && !user.modules.includes(mod)) return res.status(403).json({ success: false, error: 'Your account does not have access to this module. Ask your administrator.', code: 'MODULE_FORBIDDEN' });
  }

  // the list of companies: administrators, and employees the administrator has allowed (a customer never; see ADMIN_ONLY)
  if (/^\/api\/companies/.test(url) && !getRolePermissions(user.role).canManageUsers && !(user.role !== 'Customer' && (user.extras || []).includes('companies'))) {
    return res.status(403).json({ success: false, error: 'The list of companies is available to administrators, or to employees an administrator has allowed.', code: 'FORBIDDEN' });
  }

  // a role that can neither enter, alter nor delete anything is read-only everywhere, not only on the screens that have a rule
  const mine = getRolePermissions(user.role);
  if (!['GET', 'HEAD'].includes(req.method) && !OWN && user.role !== 'Customer' && !mine.canCreateVouchers && !mine.canEditVouchers && !mine.canDeleteVouchers && !mine.canManageUsers
    && !/^\/api\/(search|insights|auth|voice|support|print|ai\/query|company-admin\/(companies|open))(\/|$)/.test(url)) {
    return res.status(403).json({ success: false, error: `Your role "${user.role}" can only view.`, code: 'FORBIDDEN' });
  }
  // the company's own configuration belongs to its administrator
  if (req.method === 'PUT' && url === '/api/settings' && req.body && Object.keys(req.body).includes('fk:company') && !mine.canAlterCompany) {
    return res.status(403).json({ success: false, error: 'Only a company administrator can change the company features.', code: 'FORBIDDEN' });
  }

  const rule = RULES.find((r) => (!r.m || r.m === req.method) && r.re.test(url));
  if (rule) {
    const perms = getRolePermissions(user.role);
    if (!perms[rule.perm]) {
      return res.status(403).json({ success: false, error: `Your role "${user.role}" is not permitted to perform this action.`, code: 'FORBIDDEN' });
    }
    if (rule.checkVoucherType) {
      const t = req.body && req.body.voucher_type;
      if (KNOWN_VOUCHER_TYPES.includes(t) && !(perms.allowedVoucherTypes || []).includes(t)) {
        return res.status(403).json({ success: false, error: `Your role "${user.role}" may not post ${t} vouchers.`, code: 'FORBIDDEN' });
      }
    }
  }
  req.user = user;
  next();
}


module.exports = { routeGuard, RULES, PUBLIC };
