/**
 * RRE Tally — bulk ledger creation from Excel / CSV.
 *
 *   parse     read the workbook, find the header row and map its columns to ledger fields (nothing is saved)
 *   validate  check every row against the company's real groups and ledgers (nothing is saved)
 *   commit    create the chosen ledgers (and fill in details of chosen existing ones) in ONE transaction: all or nothing
 *   template  an empty workbook with the right headers, plus the company's real group names
 *   report    the import result as a workbook
 *
 * Importing ledgers creates ledger MASTERS only. No voucher is created, so the Day Book is unchanged; an opening balance is stored on
 * the ledger (as when a ledger is created by hand) and flows into the Trial Balance, Balance Sheet and the other reports from there.
 */
const XLSX = require('xlsx');
const { all, get, run } = require('./db');
const { withTransaction } = require('./tx');
const { validateGstin, STATE_NAMES } = require('./gstTools');

const MAX_ROWS = 20000;
const MAX_BYTES = 9 * 1024 * 1024;

// the fields, in template order: [key, label, aliases]
const FIELDS = [
  ['name', 'Ledger Name', ['ledgername', 'name', 'accountname', 'ledger', 'account', 'partyname', 'party']],
  ['group', 'Under Group', ['undergroup', 'group', 'groupname', 'under', 'parentgroup', 'parent', 'accountgroup', 'ledgergroup']],
  ['opening_balance', 'Opening Balance', ['openingbalance', 'opening', 'openingbal', 'openingamount', 'balance', 'openingbalanceamount', 'obalance']],
  ['type', 'Debit/Credit', ['debitcredit', 'drcr', 'dr/cr', 'crdr', 'dc', 'balancetype', 'openingtype', 'openingbalancetype', 'type', 'drorcr', 'debitorcredit']],
  ['address', 'Address', ['address', 'addr', 'address1', 'billingaddress']],
  ['state', 'State', ['state', 'statename']],
  ['country', 'Country', ['country', 'countryname']],
  ['gstin', 'GSTIN', ['gstin', 'gstnumber', 'gstno', 'gstinuin', 'gstregistrationnumber', 'gst']],
  ['pan', 'PAN', ['pan', 'panno', 'pannumber', 'panid']],
  ['phone', 'Phone Number', ['phonenumber', 'phone', 'mobile', 'mobileno', 'mobilenumber', 'contactnumber', 'contact', 'telephone', 'phoneno']],
  ['email', 'Email', ['email', 'emailid', 'emailaddress', 'mail']],
  ['bank_account_no', 'Bank Account Number', ['bankaccountnumber', 'bankaccountno', 'accountnumber', 'accountno', 'bankacno', 'bankac', 'acno', 'bankaccount']],
  ['ifsc', 'IFSC Code', ['ifsccode', 'ifsc', 'ifscno']],
  ['bank_name', 'Bank Name', ['bankname', 'bank', 'nameofbank']],
  ['credit_period', 'Credit Period', ['creditperiod', 'creditdays', 'creditperioddays', 'crperiod', 'paymentterms', 'creditterm']],
  ['narration', 'Narration', ['narration', 'description', 'remarks', 'notes', 'remark', 'note']]
];
const FIELD_KEYS = FIELDS.map((f) => f[0]);
const norm = (h) => String(h == null ? '' : h).toLowerCase().replace(/[^a-z0-9]/g, '');
const ALIAS = new Map();
FIELDS.forEach(([k, label, al]) => { ALIAS.set(norm(label), k); al.forEach((a) => ALIAS.set(norm(a), k)); });

const bad = (status, message) => Object.assign(new Error(message), { status });

// ------------------------------------------------------------------ reading the file
function cellText(v) {
  if (v == null) return '';
  if (typeof v === 'number') return Number.isInteger(v) && Math.abs(v) < 1e21 ? v.toLocaleString('fullwide', { useGrouping: false }) : String(v);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).trim();
}

function parse(buffer, filename) {
  if (!buffer || !buffer.length) throw bad(400, 'The file is empty.');
  if (buffer.length > MAX_BYTES) throw bad(413, 'The file is larger than 9 MB. Split it into smaller files.');
  let wb;
  try { wb = XLSX.read(buffer, { type: 'buffer', cellDates: true, codepage: 65001 }); }
  catch (e) { throw bad(400, 'This file could not be read as an Excel or CSV file.'); }
  if (!wb.SheetNames.length) throw bad(400, 'The workbook has no sheets.');
  // the first sheet that has data (the template's Instructions / Groups sheets come after "Ledgers")
  let sheet = null, grid = null, startRow = 0;
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name]; if (!ws || !ws['!ref']) continue;
    const g = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '', blankrows: true });
    if (g.some((r) => r.some((c) => cellText(c) !== ''))) { sheet = name; grid = g; startRow = XLSX.utils.decode_range(ws['!ref']).s.r; break; }
  }
  if (!grid) throw bad(400, 'The file has no data.');
  // the header row: the one of the first 15 non-empty rows that matches the most ledger columns
  let headerIdx = -1, best = 0;
  for (let i = 0; i < Math.min(grid.length, 40); i++) {
    const cells = grid[i].map(cellText);
    if (!cells.some((c) => c)) continue;
    const hits = new Set(cells.map((c) => ALIAS.get(norm(c))).filter(Boolean)).size;
    if (hits > best) { best = hits; headerIdx = i; }
    if (i > 15 && best) break;
  }
  if (headerIdx < 0 || !best) {
    const first = grid.findIndex((r) => r.some((c) => cellText(c) !== ''));
    headerIdx = first; // no recognisable headers: the first row is taken as the header and every column is mapped by hand
  }
  const headerCells = grid[headerIdx].map(cellText);
  const used = new Set();
  const headers = headerCells.map((h, index) => {
    const f = ALIAS.get(norm(h)) || null;
    const field = f && !used.has(f) ? f : null; if (field) used.add(field);
    return { index, header: h, field };
  }).filter((h) => h.header !== '' || grid.slice(headerIdx + 1).some((r) => cellText(r[h.index]) !== ''));
  const table = [];
  for (let i = headerIdx + 1; i < grid.length; i++) {
    const cells = headers.map((h) => grid[i][h.index]);
    if (!cells.some((c) => cellText(c) !== '')) continue; // a blank row
    table.push({ row: startRow + i + 1, cells: cells.map((c) => (typeof c === 'number' ? c : cellText(c))) });
    if (table.length > MAX_ROWS) throw bad(413, `The file has more than ${MAX_ROWS} ledgers. Split it into smaller files.`);
  }
  if (!table.length) throw bad(400, 'The file has a header row but no ledgers under it.');
  return { filename: filename || null, sheet, sheets: wb.SheetNames, headers, rows: table, fields: FIELDS.map(([key, label]) => ({ key, label })) };
}

// ------------------------------------------------------------------ validation
const nameKey = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
const groupKey = (s) => nameKey(s).replace(/\s*&\s*/g, ' and ');
const STATE_BY_NAME = new Map(Object.entries(STATE_NAMES).map(([code, name]) => [nameKey(name), code]));

function lev(a, b) {
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
  return prev[n];
}

function parseAmount(v) {
  if (v == null || v === '') return { value: 0, type: null };
  if (typeof v === 'number') return Number.isFinite(v) ? { value: v, type: null } : { error: 'Opening balance is not a number.' };
  let t = String(v).trim(), type = null;
  const m = t.match(/\b(dr|cr|debit|credit)\.?\s*$/i) || t.match(/^(dr|cr|debit|credit)\.?\s+/i);
  if (m) { type = /^d/i.test(m[1]) ? 'Dr' : 'Cr'; t = t.replace(m[0], '').trim(); }
  const paren = /^\(.*\)$/.test(t);
  t = t.replace(/[₹$,\s]|rs\.?|inr/gi, '').replace(/^\((.*)\)$/, '$1');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return { error: `Opening balance "${String(v).trim()}" is not a valid amount.` };
  return { value: (paren ? -1 : 1) * Number(t), type };
}
function parseType(v) {
  const t = String(v == null ? '' : v).trim().toLowerCase().replace(/[.\s]/g, '');
  if (!t) return { type: null };
  if (['dr', 'debit', 'd', 'debtor', 'debitbalance'].includes(t)) return { type: 'Dr' };
  if (['cr', 'credit', 'c', 'creditor', 'creditbalance'].includes(t)) return { type: 'Cr' };
  return { error: `Debit/Credit "${String(v).trim()}" must be Dr or Cr.` };
}
const text = (v, max) => { const t = cellText(v).replace(/\s+/g, ' ').trim(); return max ? t.slice(0, max) : t; };

/** the company's groups and ledger names, read once for a whole validation run */
async function context() {
  const groups = await all('SELECT id, name, nature, parent_id FROM account_groups');
  const byKey = new Map(groups.map((g) => [groupKey(g.name), g]));
  const ledgers = await all('SELECT l.id, l.name, l.group_id, l.opening_balance, l.opening_balance_type, g.name AS group_name FROM ledgers l JOIN account_groups g ON g.id = l.group_id');
  const existing = new Map(ledgers.map((l) => [nameKey(l.name), l]));
  return { groups, byKey, existing };
}

function resolveGroup(raw, ctx) {
  let t = String(raw || '').trim(); if (!t) return { error: 'Under Group is missing.' };
  const parts = t.split(/\s*(?:>|\/|\\|›|→)\s*/).filter(Boolean); // "Current Assets > Bank Accounts": the last name is the group; its parent is checked
  const last = parts[parts.length - 1] || t;
  const g = ctx.byKey.get(groupKey(last)) || ctx.byKey.get(groupKey(t));
  if (g) {
    if (parts.length > 1 && !ctx.byKey.get(groupKey(last))) return { error: `Group "${t}" does not exist.` };
    if (parts.length > 1) { const parent = ctx.groups.find((x) => x.id === g.parent_id); if (!parent || groupKey(parent.name) !== groupKey(parts[parts.length - 2])) return { error: `"${last}" is not a sub-group of "${parts[parts.length - 2]}".` }; }
    return { group: g };
  }
  const k = groupKey(last);
  const sug = ctx.groups.map((x) => ({ name: x.name, d: lev(groupKey(x.name), k) + (groupKey(x.name).includes(k) || k.includes(groupKey(x.name)) ? -3 : 0) })).sort((a, b) => a.d - b.d).slice(0, 3).filter((x) => x.d <= Math.max(3, Math.floor(k.length / 3))).map((x) => x.name);
  return { error: `Group "${t}" does not exist${sug.length ? ' (did you mean ' + sug.map((s) => `"${s}"`).join(' or ') + '?)' : ''}.`, suggestions: sug };
}

function validateRows(input, ctx) {
  const seen = new Map(); // name -> first row in this file
  const out = input.map((r, index) => {
    const errors = [], warnings = [];
    const d = {};
    d.name = text(r.name, 150);
    d.group = text(r.group, 150);
    d.address = text(r.address, 300); d.state = text(r.state, 60); d.country = text(r.country, 60);
    d.gstin = text(r.gstin, 20).toUpperCase(); d.pan = text(r.pan, 15).toUpperCase();
    d.phone = text(r.phone, 30); d.email = text(r.email, 120);
    d.bank_account_no = text(r.bank_account_no, 40).replace(/[\s-]/g, ''); d.ifsc = text(r.ifsc, 15).toUpperCase(); d.bank_name = text(r.bank_name, 80);
    d.narration = text(r.narration, 500);
    const cp = text(r.credit_period, 12); d.credit_period = cp === '' ? '' : cp;

    if (!d.name) errors.push('Ledger Name is missing.');
    const g = resolveGroup(d.group, ctx); let group = null;
    if (g.error) errors.push(g.error); else group = g.group;
    if (group && ctx.byKey.has(groupKey(d.name))) errors.push('A ledger cannot have the same name as a group.');

    // opening balance and its side
    const amt = parseAmount(r.opening_balance), ty = parseType(r.type);
    let ob = 0, type = null;
    if (amt.error) errors.push(amt.error); else {
      ob = amt.value;
      if (ob < 0) errors.push('Opening balance must be zero or more; use Cr in the Debit/Credit column for a credit balance.');
      else if (ob > 9999999999999) errors.push('Opening balance is too large.');
    }
    if (ty.error) errors.push(ty.error);
    type = ty.type || amt.type || null;
    if (ty.type && amt.type && ty.type !== amt.type) errors.push(`Opening balance says ${amt.type} but the Debit/Credit column says ${ty.type}.`);
    if (!errors.length && ob > 0 && !type) { type = group && /Liabilities|Income/.test(group.nature) ? 'Cr' : 'Dr'; warnings.push(`Debit/Credit was blank: ${type} taken from the group (${group ? group.nature : ''}).`); }
    if (ob === 0) type = type || 'Dr';
    d.opening_balance = Math.round(ob * 100) / 100; d.type = type;

    if (d.gstin) {
      const v = validateGstin(d.gstin);
      if (!v.valid) errors.push('GSTIN ' + d.gstin + ' is not valid: ' + v.checks.filter((c) => !c.ok).map((c) => c.detail).join('; ') + '.');
      else if (d.pan && d.pan !== v.pan) errors.push(`PAN ${d.pan} does not match the PAN inside the GSTIN (${v.pan}).`);
      else { if (!d.pan) d.pan = v.pan; d.state_code = d.gstin.slice(0, 2); if (!d.state) d.state = v.state; }
    }
    if (d.pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(d.pan)) errors.push(`PAN ${d.pan} is not valid (expected like ABCDE1234F).`);
    if (d.phone) { const digits = d.phone.replace(/[\s().-]/g, ''); if (!/^\+?\d{7,15}$/.test(digits)) errors.push(`Phone number "${d.phone}" is not valid.`); else d.phone = digits; }
    if (d.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(d.email)) errors.push(`Email "${d.email}" is not valid.`);
    if (d.ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(d.ifsc)) errors.push(`IFSC "${d.ifsc}" is not valid (expected like HDFC0001234).`);
    if (d.bank_account_no && !/^\d{6,24}$/.test(d.bank_account_no)) errors.push(`Bank account number "${d.bank_account_no}" must be 6 to 24 digits.`);
    if (d.credit_period !== '') { const n = Number(String(d.credit_period).replace(/[^\d.-]/g, '')); if (!/^\d+(\.0+)?\s*(days?)?$/i.test(String(d.credit_period).trim()) || n > 3650) errors.push(`Credit period "${d.credit_period}" must be a number of days (0 to 3650).`); else d.credit_period = Math.round(n); }
    if (d.state && !d.state_code) { const code = STATE_BY_NAME.get(nameKey(d.state)); if (code) { d.state = STATE_NAMES[code]; d.state_code = code; } else warnings.push(`State "${d.state}" is not a known GST state; kept as typed.`); }

    // duplicates: an existing ledger, or an earlier row of this file
    let duplicate = null;
    const key = nameKey(d.name);
    if (key) {
      const ex = ctx.existing.get(key);
      if (ex) duplicate = { kind: 'existing', ledger_id: ex.id, group_name: ex.group_name, opening_balance: ex.opening_balance, opening_balance_type: ex.opening_balance_type };
      else if (seen.has(key)) duplicate = { kind: 'file', of_row: seen.get(key) };
      if (!seen.has(key)) seen.set(key, r.row || index + 1);
    }
    let status = errors.length ? 'invalid' : duplicate ? 'duplicate' : 'valid';
    if (duplicate && !errors.length) warnings.push(duplicate.kind === 'existing' ? `A ledger named "${d.name}" already exists (under ${duplicate.group_name}).` : `Same ledger name as row ${duplicate.of_row} of this file.`);
    return { index, row: r.row || index + 1, data: d, group_id: group ? group.id : null, group_name: group ? group.name : null, status, errors, warnings, duplicate };
  });
  return out;
}

const summarize = (rows) => ({
  total: rows.length,
  valid: rows.filter((r) => r.status === 'valid').length,
  invalid: rows.filter((r) => r.status === 'invalid').length,
  duplicate: rows.filter((r) => r.status === 'duplicate').length
});

async function validate(input) {
  if (!Array.isArray(input) || !input.length) throw bad(400, 'There are no ledgers to check.');
  if (input.length > MAX_ROWS) throw bad(413, `More than ${MAX_ROWS} ledgers at once. Split the file.`);
  const ctx = await context();
  const rows = validateRows(input, ctx);
  return { rows, summary: summarize(rows), groups: ctx.groups.map((g) => ({ id: g.id, name: g.name, nature: g.nature, parent_id: g.parent_id })) };
}

// ------------------------------------------------------------------ saving
/** rows: [{ row, ...fields, action: 'create' | 'update' | 'skip' }] — every row is checked again here; nothing the screen says is trusted. */
async function commit(input, user, ip, opts = {}) {
  if (!Array.isArray(input) || !input.length) throw bad(400, 'No ledgers were selected.');
  if (input.length > MAX_ROWS) throw bad(413, `More than ${MAX_ROWS} ledgers at once. Split the file.`);
  const ctx = await context();
  const checked = validateRows(input, ctx);
  const results = [];
  const todo = [];
  checked.forEach((c, i) => {
    const action = ['create', 'update', 'skip'].includes(input[i].action) ? input[i].action : 'create';
    const res = { row: c.row, name: c.data.name, group: c.group_name || c.data.group, opening_balance: c.data.opening_balance, type: c.data.type, status: '', message: '', ledger_id: null };
    results.push(res);
    if (action === 'skip') { res.status = 'Skipped'; res.message = c.duplicate ? 'Duplicate skipped.' : 'Skipped by choice.'; return; }
    if (c.status === 'invalid') { res.status = 'Failed'; res.message = c.errors.join(' '); return; }
    if (action === 'update') {
      if (!c.duplicate || c.duplicate.kind !== 'existing') { res.status = 'Failed'; res.message = 'There is no existing ledger of this name to update.'; return; }
      if (!opts.canUpdate) { res.status = 'Failed'; res.message = 'Your role may not alter existing ledgers.'; return; }
      todo.push({ c, res, action: 'update' }); return;
    }
    if (c.duplicate) { res.status = 'Failed'; res.message = c.duplicate.kind === 'existing' ? `A ledger named "${c.data.name}" already exists. Choose Skip or Update.` : `Duplicate of row ${c.duplicate.of_row} in this file.`; return; }
    todo.push({ c, res, action: 'create' });
  });

  const u = user || {};
  const importId = 'LI' + Date.now().toString(36).toUpperCase();
  await withTransaction(async () => {
    for (const t of todo) {
      const d = t.c.data;
      if (t.action === 'create') {
        const r = await run(
          `INSERT INTO ledgers (name, group_id, opening_balance, opening_balance_type, gstin, pan, state, state_code, address, credit_period, bank_account_no, bank_ifsc, description, phone, email, country, bank_name, source)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'import')`,
          [d.name, t.c.group_id, d.opening_balance, d.type || 'Dr', d.gstin || '', d.pan || '', d.state || 'Tamil Nadu', d.state_code || (d.state ? '' : '33'), d.address || '',
            d.credit_period === '' ? 30 : d.credit_period, d.bank_account_no || null, d.ifsc || null, d.narration || null, d.phone || null, d.email || null, d.country || 'India', d.bank_name || null]);
        t.res.ledger_id = r.lastID; t.res.status = 'Created'; t.res.message = 'Ledger created.';
      } else {
        const id = t.c.duplicate.ledger_id;
        const sets = [], vals = [], changed = [];
        const put = (col, v, key) => { if (v !== '' && v != null) { sets.push(`${col} = ?`); vals.push(v); changed.push(key || col); } };
        put('address', d.address, 'address'); put('state', d.state, 'state'); if (d.state) put('state_code', d.state_code || STATE_BY_NAME.get(nameKey(d.state)) || '', 'state_code');
        put('country', d.country, 'country'); put('gstin', d.gstin, 'gstin'); put('pan', d.pan, 'pan'); put('phone', d.phone, 'phone'); put('email', d.email, 'email');
        put('bank_account_no', d.bank_account_no, 'bank_account_no'); put('bank_ifsc', d.ifsc, 'ifsc'); put('bank_name', d.bank_name, 'bank_name');
        put('credit_period', d.credit_period, 'credit_period'); put('description', d.narration, 'narration');
        if (sets.length) await run(`UPDATE ledgers SET ${sets.join(', ')}, row_version = COALESCE(row_version, 1) + 1 WHERE id = ?`, [...vals, id]);
        t.res.ledger_id = id; t.res.status = 'Updated'; t.res.message = sets.length ? `Details filled in: ${changed.join(', ')}. Group and opening balance were left as they are.` : 'Nothing new to fill in.';
      }
    }
    const created = results.filter((r) => r.status === 'Created').length, updated = results.filter((r) => r.status === 'Updated').length;
    await run('INSERT INTO activity_log (user_id, username, role, action, entity, entity_id, details, ip_address) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [u.userId || null, u.username || 'system', u.role || null, 'LEDGER_IMPORT', 'ledger', importId, JSON.stringify({ created, updated, skipped: results.filter((r) => r.status === 'Skipped').length, failed: results.filter((r) => r.status === 'Failed').length }), ip || null]);
  });
  const count = (s) => results.filter((r) => r.status === s).length;
  return { import_id: importId, summary: { total: results.length, created: count('Created'), updated: count('Updated'), skipped: count('Skipped'), failed: count('Failed') }, rows: results };
}

// ------------------------------------------------------------------ workbooks
const safeCell = (v) => (typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v); // a text starting with = + - @ must not run as a formula

async function templateBuffer() {
  const groups = await all('SELECT g.name, g.nature, p.name AS parent FROM account_groups g LEFT JOIN account_groups p ON p.id = g.parent_id ORDER BY g.nature, p.name, g.name');
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([FIELDS.map((f) => f[1])]);
  ws['!cols'] = FIELDS.map((f) => ({ wch: Math.max(14, f[1].length + 4) }));
  XLSX.utils.book_append_sheet(wb, ws, 'Ledgers');
  const notes = [
    ['RRE Tally - Import Ledgers from Excel'],
    [''],
    ['1. Fill the Ledgers sheet: one ledger per row, under the headers. Keep the headers as they are.'],
    ['2. Ledger Name and Under Group are required. Everything else is optional.'],
    ['3. Under Group must be a group that exists in your company: see the Groups sheet (a sub-group name works as it is).'],
    ['4. Opening Balance is a positive number; Debit/Credit says Dr or Cr. If you leave Debit/Credit blank, the group decides it.'],
    ['5. GSTIN, PAN, IFSC, email and phone are checked when you give them.'],
    ['6. Nothing is saved when you upload: you see a preview first and confirm the import.'],
    ['7. A ledger that already exists is never overwritten silently: you choose Skip or Update (Update fills in details only).']
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(notes), 'Instructions');
  const gs = XLSX.utils.aoa_to_sheet([['Group', 'Under (parent)', 'Nature'], ...groups.map((g) => [g.name, g.parent || '', g.nature])]);
  gs['!cols'] = [{ wch: 34 }, { wch: 28 }, { wch: 14 }];
  XLSX.utils.book_append_sheet(wb, gs, 'Groups');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

/** The customers and suppliers that have no GSTIN yet, in the import layout: fill the GSTIN column, upload, choose "Update existing". */
async function gstinSheetBuffer() {
  const rows = await all(`WITH RECURSIVE party(id) AS (
      SELECT id FROM account_groups WHERE name IN ('Sundry Debtors','Sundry Creditors')
      UNION ALL SELECT c.id FROM account_groups c JOIN party p ON c.parent_id = p.id)
    SELECT l.name, g.name AS group_name FROM ledgers l JOIN account_groups g ON g.id = l.group_id
    WHERE l.group_id IN (SELECT id FROM party) AND (l.gstin IS NULL OR TRIM(l.gstin) = '') ORDER BY g.name, l.name`);
  const col = (key) => FIELDS.findIndex((f) => f[0] === key);
  const body = rows.map((r) => { const line = FIELDS.map(() => ''); line[col('name')] = safeCell(r.name); line[col('group')] = safeCell(r.group_name); return line; });
  const ws = XLSX.utils.aoa_to_sheet([FIELDS.map((f) => f[1]), ...body]);
  ws['!cols'] = FIELDS.map((f) => ({ wch: f[0] === 'name' ? 40 : f[0] === 'gstin' ? 20 : Math.max(14, f[1].length + 4) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Ledgers');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function reportBuffer(report) {
  const rows = Array.isArray(report && report.rows) ? report.rows : [];
  const s = (report && report.summary) || {};
  const wb = XLSX.utils.book_new();
  const sum = [['Ledger import report'], [''], ['Import ID', safeCell(String((report && report.import_id) || ''))], ['Rows in the file', s.total_rows == null ? s.total || rows.length : s.total_rows],
    ['Ledgers created', s.created || 0], ['Existing ledgers updated', s.updated || 0], ['Skipped', s.skipped || 0], ['Failed', s.failed || 0]];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sum), 'Summary');
  const body = [['Excel row', 'Ledger Name', 'Under Group', 'Opening Balance', 'Dr/Cr', 'Result', 'Details'],
    ...rows.map((r) => [r.row, safeCell(String(r.name || '')), safeCell(String(r.group || '')), r.opening_balance, r.type || '', r.status, safeCell(String(r.message || ''))])];
  const ws = XLSX.utils.aoa_to_sheet(body); ws['!cols'] = [{ wch: 10 }, { wch: 34 }, { wch: 26 }, { wch: 16 }, { wch: 7 }, { wch: 10 }, { wch: 70 }];
  XLSX.utils.book_append_sheet(wb, ws, 'Ledgers');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = { parse, validate, commit, templateBuffer, gstinSheetBuffer, reportBuffer, FIELDS, FIELD_KEYS, MAX_ROWS };
