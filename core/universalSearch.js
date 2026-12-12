/**
 * RRE Tally — universal search. One engine behind the header search bar, Ctrl+K and every screen's own search box.
 *
 * It searches the REAL records of the company that is open (every company has its own database file), returns each hit as a typed
 * record that says exactly what to open (ledger, group, stock item, voucher, quotation ...), and never loads a whole table into
 * memory: every type is a LIMITed query. Only a misspelling fallback reads names (id + name, no other columns) of ledgers / groups / items.
 * Money amounts follow the financial-report roles (hidden from roles that may not view financials). Read-only.
 */
const { all, get } = require('./db');
const { getRolePermissions } = require('./db');
const { scoreName, within } = require('./searchTools');

const bad = (m, s = 400) => { const e = new Error(m); e.status = s; return e; };
const MAX_CHARS = 80, MAX_TOKENS = 5, MAX_PAGE = 50, FUZZY_CAP = 20000;
const fold = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const words = (s) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const esc = (s) => s.replace(/[\\%_]/g, (c) => '\\' + c);
const like = (t) => `%${esc(t)}%`;

const ALL_TYPES = ['ledger', 'customer', 'supplier', 'bank', 'group', 'item', 'stockgroup', 'voucher', 'quotation', 'company'];
const LABEL = { ledger: 'Ledger', customer: 'Customer', supplier: 'Supplier', bank: 'Bank Account', group: 'Group', item: 'Stock Item', stockgroup: 'Stock Group', voucher: 'Voucher', quotation: 'Quotation', company: 'Company' };

/** "12/03/2026", "12-3-2026" -> "2026-03-12" so that dates typed the way people write them are found. */
function isoDate(t) {
  const m = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/.exec(t);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
}
function amountOf(t) {
  const m = /^(?:₹|rs\.?|inr)?(\d[\d,]*(?:\.\d{1,2})?)$/i.exec(t);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Group ids under (and including) each named top group: customers = Sundry Debtors ..., bank = Bank Accounts ... */
async function groupSets() {
  const gs = await all('SELECT id, name, parent_id FROM account_groups');
  const kids = new Map();
  gs.forEach((g) => { if (g.parent_id) { if (!kids.has(g.parent_id)) kids.set(g.parent_id, []); kids.get(g.parent_id).push(g.id); } });
  const under = (re) => {
    const out = new Set();
    const walk = (id) => { if (out.has(id)) return; out.add(id); (kids.get(id) || []).forEach(walk); };
    gs.filter((g) => re.test(g.name)).forEach((g) => walk(g.id));
    return out;
  };
  return { customer: under(/^sundry debtors$/i), supplier: under(/^sundry creditors$/i), bank: under(/^bank accounts$/i), names: new Map(gs.map((g) => [g.id, g.name])) };
}
const kindOfGroup = (sets, gid) => (sets.bank.has(gid) ? 'bank' : sets.customer.has(gid) ? 'customer' : sets.supplier.has(gid) ? 'supplier' : 'ledger');
const inList = (set) => (set.size ? [...set].join(',') : '-1'); // ids are integers from our own table

function tokenWhere(tokens, cols) {
  const per = `(${cols.map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR ')})`;
  return { sql: tokens.map(() => per).join(' AND '), params: tokens.flatMap((t) => cols.map(() => like(t))) };
}

async function universal(opts, user) {
  const q = String(opts.q == null ? '' : opts.q).replace(/\s+/g, ' ').trim();
  if (!q) return { query: '', results: [], more: {}, counts: {}, hint: 'Type to search.' };
  if (q.length > MAX_CHARS) throw bad(`Please keep the search under ${MAX_CHARS} characters.`);
  const t0 = Date.now();
  const perms = getRolePermissions(user && user.role);
  const money = !!perms.canViewFinancials;
  const types = (opts.types ? String(opts.types).split(',') : ALL_TYPES).map((t) => t.trim()).filter((t) => ALL_TYPES.includes(t));
  if (!types.length) return { query: q, results: [], more: {}, counts: {}, took_ms: 0 };
  const limit = Math.min(MAX_PAGE, Math.max(1, parseInt(opts.limit, 10) || 6));
  const offset = Math.max(0, parseInt(opts.offset, 10) || 0);
  const tokens = q.split(' ').slice(0, MAX_TOKENS);
  const out = [], more = {}, counts = {};
  const push = (type, rows) => { counts[type] = rows.length > limit ? limit : rows.length; more[type] = rows.length > limit; rows.slice(0, limit).forEach((r) => out.push({ type, label: LABEL[type], ...r })); };
  const sets = await groupSets();

  // ---- ledgers, customers, suppliers, bank accounts (and their account statements)
  const wantLed = ['ledger', 'customer', 'supplier', 'bank'].filter((t) => types.includes(t));
  if (wantLed.length) {
    const cols = ['l.name', 'g.name', 'l.gstin', 'l.pan', 'l.phone', 'l.email', 'l.address', 'l.bank_account_no', 'l.bank_name'];
    const w = tokenWhere(tokens, cols);
    const kindOnly = !types.includes('ledger'); // only customers / suppliers / banks asked for
    const ids = kindOnly ? wantLed.flatMap((t) => [...sets[t]]) : null;
    const rows = await all(`SELECT l.id, l.name, l.group_id, g.name AS grp, l.gstin, l.pan, l.phone, l.email, l.address FROM ledgers l JOIN account_groups g ON g.id = l.group_id
                            WHERE l.is_active = 1 AND ${w.sql}${kindOnly ? ` AND l.group_id IN (${ids.length ? ids.join(',') : '-1'})` : ''}
                            ORDER BY CASE WHEN LOWER(l.name) LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END, l.name LIMIT ? OFFSET ?`, [...w.params, `${esc(fold(tokens[0]))}%`, limit * 3 + 1, offset]);
    let list = rows;
    if (list.length < 3 && offset === 0 && q.length >= 4) { // misspelling: compare names only
      const names = await all('SELECT l.id, l.name, l.group_id, g.name AS grp, l.gstin, l.pan, l.phone, l.email, l.address FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.is_active = 1 LIMIT ?', [FUZZY_CAP]);
      const have = new Set(list.map((r) => r.id)), qw = words(q), qf = fold(q);
      names.filter((r) => !have.has(r.id) && (!kindOnly || wantLed.includes(kindOfGroup(sets, r.group_id)))).map((r) => ({ r, s: scoreName(r.name, qw, qf) })).filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s).slice(0, 6).forEach((x) => list.push({ ...x.r, fuzzy: true }));
    }
    const mapped = list.map((r) => ({ r, kind: kindOfGroup(sets, r.group_id) })).filter((x) => types.includes('ledger') || types.includes(x.kind));
    const byKind = {};
    mapped.forEach((x) => { const t = types.includes('ledger') && !kindOnly ? 'ledger' : x.kind; (byKind[t] = byKind[t] || []).push(x); });
    for (const [t, xs] of Object.entries(byKind)) {
      const lim = xs.slice(0, limit + 1);
      push(t, lim.map(({ r, kind }) => ({
        id: r.id, title: r.name, sub: [kind === 'ledger' ? r.grp : r.grp, r.gstin && `GSTIN ${r.gstin}`, r.phone, r.email].filter(Boolean).join(' · '), group: r.grp, kind, label: LABEL[kind], fuzzy: !!r.fuzzy,
        open: { kind: 'ledger', id: r.id }
      })));
    }
    // a bank account also has an account statement
    out.filter((x) => x.kind === 'bank').slice(0, 6).forEach((b) => out.push({ type: 'bank', label: 'Account Statement', id: b.id, title: b.title, sub: `${b.group} · account statement`, group: b.group, kind: 'statement', open: { kind: 'statement', id: b.id } }));
  }

  // ---- account groups and sub-groups
  if (types.includes('group')) {
    const w = tokenWhere(tokens, ['g.name', 'p.name']);
    let rows = await all(`SELECT g.id, g.name, g.nature, p.name AS parent FROM account_groups g LEFT JOIN account_groups p ON p.id = g.parent_id WHERE ${w.sql} ORDER BY g.name LIMIT ? OFFSET ?`, [...w.params, limit + 1, offset]);
    if (!rows.length && offset === 0 && q.length >= 4) {
      const qw = words(q), qf = fold(q);
      rows = (await all('SELECT g.id, g.name, g.nature, p.name AS parent FROM account_groups g LEFT JOIN account_groups p ON p.id = g.parent_id')).map((r) => ({ r, s: scoreName(r.name, qw, qf) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 5).map((x) => ({ ...x.r, fuzzy: true }));
    }
    push('group', rows.map((r) => ({ id: r.id, title: r.name, sub: r.parent ? `Sub-group of ${r.parent}` : `Primary group · ${r.nature}`, group: r.parent || r.nature, fuzzy: !!r.fuzzy, open: { kind: 'group', id: r.id } })));
  }

  // ---- stock items and stock groups
  if (types.includes('item')) {
    const w = tokenWhere(tokens, ['s.name', 's.sku', 's.brand', 's.barcode', 's.hsn_code', 's.description', 'sg.name']);
    const sel = 'SELECT s.id, s.name, s.sku, s.brand, s.hsn_code, sg.name AS grp, u.symbol AS uom FROM stock_items s JOIN stock_groups sg ON sg.id = s.stock_group_id JOIN units_of_measure u ON u.id = s.uom_id';
    let rows = await all(`${sel} WHERE s.is_active = 1 AND ${w.sql} ORDER BY s.name LIMIT ? OFFSET ?`, [...w.params, limit + 1, offset]);
    if (rows.length < 3 && offset === 0 && q.length >= 4) {
      const have = new Set(rows.map((r) => r.id)), qw = words(q), qf = fold(q);
      (await all(`${sel} WHERE s.is_active = 1 LIMIT ?`, [FUZZY_CAP])).filter((r) => !have.has(r.id)).map((r) => ({ r, s: scoreName(r.name, qw, qf) })).filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s).slice(0, 5).forEach((x) => rows.push({ ...x.r, fuzzy: true }));
    }
    const shown = rows.slice(0, limit);
    const stock = new Map();
    if (shown.length) {
      const idl = shown.map((r) => r.id).join(',');
      (await all(`SELECT s.id, s.opening_qty + COALESCE(SUM(CASE WHEN i.direction='IN' THEN i.quantity WHEN i.direction='OUT' THEN -i.quantity ELSE 0 END),0) AS qty
                  FROM stock_items s LEFT JOIN inventory_entries i ON i.stock_item_id = s.id WHERE s.id IN (${idl}) GROUP BY s.id`)).forEach((r) => stock.set(r.id, Math.round(r.qty * 100) / 100));
    }
    push('item', rows.map((r) => ({
      id: r.id, title: r.name, group: r.grp, ref: r.sku || '', fuzzy: !!r.fuzzy,
      sub: [r.grp, r.brand, r.sku && `Code ${r.sku}`, r.hsn_code && `HSN ${r.hsn_code}`, stock.has(r.id) ? `In stock ${stock.get(r.id)} ${r.uom}` : ''].filter(Boolean).join(' · '), open: { kind: 'item', id: r.id }
    })));
  }
  if (types.includes('stockgroup')) {
    const w = tokenWhere(tokens, ['sg.name']);
    const rows = await all(`SELECT sg.id, sg.name, (SELECT COUNT(*) FROM stock_items x WHERE x.stock_group_id = sg.id AND x.is_active = 1) AS n FROM stock_groups sg WHERE ${w.sql} ORDER BY sg.name LIMIT ? OFFSET ?`, [...w.params, limit + 1, offset]);
    push('stockgroup', rows.map((r) => ({ id: r.id, title: r.name, sub: `${r.n} stock item${r.n === 1 ? '' : 's'}`, group: 'Stock Group', open: { kind: 'report', id: 'stock-summary' } })));
  }

  // ---- vouchers (number, type, party or any ledger of the voucher, date, amount, narration, reference)
  if (types.includes('voucher')) {
    const conds = [], params = [];
    for (const t of tokens) {
      const iso = isoDate(t), amt = amountOf(t);
      const parts = [`v.voucher_no LIKE ? ESCAPE '\\'`, `v.reference_no LIKE ? ESCAPE '\\'`, `v.narration LIKE ? ESCAPE '\\'`, `p.name LIKE ? ESCAPE '\\'`, `v.voucher_type LIKE ? ESCAPE '\\'`, `v.date LIKE ? ESCAPE '\\'`,
        `EXISTS (SELECT 1 FROM ledger_entries e JOIN ledgers el ON el.id = e.ledger_id WHERE e.voucher_id = v.id AND el.name LIKE ? ESCAPE '\\')`];
      params.push(...Array(5).fill(like(t)), like(iso || t), like(t));
      if (amt !== null && money) { parts.push('ABS(v.total_amount - ?) < 0.005'); params.push(amt); }
      conds.push(`(${parts.join(' OR ')})`);
    }
    if (opts.from) { conds.push('v.date >= ?'); params.push(String(opts.from)); }
    if (opts.to) { conds.push('v.date <= ?'); params.push(String(opts.to)); }
    if (opts.vtype) { conds.push('LOWER(v.voucher_type) = LOWER(?)'); params.push(String(opts.vtype)); }
    const rows = await all(`SELECT v.id, v.voucher_type, v.voucher_no, v.date, v.total_amount, v.narration, v.reference_no, p.name AS party
                            FROM vouchers v LEFT JOIN ledgers p ON p.id = v.party_ledger_id WHERE ${conds.join(' AND ')} ORDER BY v.date DESC, v.id DESC LIMIT ? OFFSET ?`, [...params, limit + 1, offset]);
    push('voucher', rows.map((r) => ({
      id: r.id, title: `${r.voucher_type} ${r.voucher_no}`, group: r.voucher_type, ref: r.reference_no || r.voucher_no, date: r.date, amount: money ? r.total_amount : null, party: r.party || '',
      sub: [r.party, r.narration && String(r.narration).slice(0, 60)].filter(Boolean).join(' · '), open: { kind: 'voucher', id: r.id }
    })));
  }

  // ---- quotations
  if (types.includes('quotation')) {
    const w = tokenWhere(tokens, ['q.quote_no', 'q.customer_name', 'q.customer_phone', 'q.customer_email', 'q.customer_gstin', 'q.reference_no', 'q.subject']);
    const conds = [w.sql], params = [...w.params];
    if (opts.from) { conds.push('q.date >= ?'); params.push(String(opts.from)); }
    if (opts.to) { conds.push('q.date <= ?'); params.push(String(opts.to)); }
    const rows = await all(`SELECT q.id, q.quote_no, q.date, q.customer_name, q.status, q.total, q.reference_no, q.subject FROM quotations q WHERE ${conds.join(' AND ')} ORDER BY q.date DESC, q.id DESC LIMIT ? OFFSET ?`, [...params, limit + 1, offset]);
    push('quotation', rows.map((r) => ({ id: r.id, title: `Quotation ${r.quote_no}`, group: r.status || 'Quotation', ref: r.reference_no || r.quote_no, date: r.date, amount: money ? r.total : null, party: r.customer_name || '', sub: [r.customer_name, r.subject].filter(Boolean).join(' · '), open: { kind: 'quote', id: r.id } })));
  }

  // ---- company records
  if (types.includes('company')) {
    const w = tokenWhere(tokens, ['name', 'formal_name', 'gstin', 'pan', 'address', 'state']);
    const rows = await all(`SELECT id, name, gstin, pan, address, state FROM company_info WHERE ${w.sql} LIMIT 3`, w.params);
    push('company', rows.map((r) => ({ id: r.id, title: r.name, group: 'Company', sub: [r.gstin && `GSTIN ${r.gstin}`, r.pan && `PAN ${r.pan}`, r.state].filter(Boolean).join(' · '), open: { kind: 'company', id: r.id } })));
  }

  return { query: q, results: out, more, counts, money_visible: money, took_ms: Date.now() - t0 };
}

module.exports = { universal, ALL_TYPES, within };
