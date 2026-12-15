const express = require('express');
const router = express.Router();
const { all, get, run } = require('../../core/db');

// Account Groups
router.get('/groups', async (req, res) => {
  try {
    const groups = await all(`
      SELECT g.*, p.name as parent_name
      FROM account_groups g
      LEFT JOIN account_groups p ON g.parent_id = p.id
      ORDER BY g.nature, g.name
    `);
    res.json({ success: true, data: groups });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/groups', async (req, res) => {
  try {
    const { name, parent_id, nature, affects_gross_profit } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ success: false, error: 'Group name is required' });

    let finalNature = nature;
    let finalAffects = affects_gross_profit ? 1 : 0;
    const parentId = parent_id ? parseInt(parent_id, 10) : null;

    if (parentId) {
      const parent = await get('SELECT nature, affects_gross_profit FROM account_groups WHERE id = ?', [parentId]);
      if (parent) {
        if (!finalNature) finalNature = parent.nature;
        if (affects_gross_profit === undefined) finalAffects = parent.affects_gross_profit;
      }
    }

    if (!finalNature) finalNature = 'Expenses';

    const trimmedName = name.trim();
    const existing = await get('SELECT id FROM account_groups WHERE LOWER(name) = LOWER(?)', [trimmedName]);
    if (existing) {
      return res.status(400).json({ success: false, error: `Account group '${trimmedName}' already exists` });
    }

    const result = await run(
      'INSERT INTO account_groups (name, nature, parent_id, affects_gross_profit, is_primary) VALUES (?, ?, ?, ?, ?)',
      [trimmedName, finalNature, parentId, finalAffects, parentId ? 0 : 1]
    );
    res.json({ success: true, id: result.lastID, message: `Group '${trimmedName}' created successfully` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/** Alter a group of the person's own: name, the group it is under, nature, gross-profit flag. The standard groups cannot be changed. */
router.put('/groups/:id', async (req, res) => {
  const bad = (status, error) => res.status(status).json({ success: false, error });
  try {
    const id = parseInt(req.params.id, 10) || 0;
    const cur = await get('SELECT * FROM account_groups WHERE id = ?', [id]);
    if (!cur) return bad(404, 'Group not found');
    if (require('../../core/db').isStandardGroup(cur.name)) return bad(409, `"${cur.name}" is a standard group: it cannot be renamed, moved or changed. You can create your own sub-groups under it.`);
    const b = req.body || {};
    const name = b.name != null ? String(b.name).trim() : cur.name;
    if (!name) return bad(400, 'Group name is required');
    if (name.length > 80) return bad(400, 'Group name must be 80 characters or fewer.');
    if (await get('SELECT id FROM account_groups WHERE LOWER(name) = LOWER(?) AND id <> ?', [name, id])) return bad(409, `Account group '${name}' already exists`);
    let parentId = b.parent_id !== undefined ? (b.parent_id ? parseInt(b.parent_id, 10) : null) : cur.parent_id;
    let nature = b.nature || cur.nature, affects = b.affects_gross_profit !== undefined ? (b.affects_gross_profit ? 1 : 0) : cur.affects_gross_profit;
    if (parentId) {
      const all_ = await all('SELECT id, parent_id FROM account_groups');
      const parent = all_.find((g) => g.id === parentId);
      if (!parent) return bad(400, 'Choose a valid group (Under).');
      for (let g = parent, n = 0; g && n < 50; g = all_.find((x) => x.id === g.parent_id), n++) if (g.id === id) return bad(400, 'A group cannot be placed under itself or under one of its own sub-groups.');
      const p = await get('SELECT nature, affects_gross_profit FROM account_groups WHERE id = ?', [parentId]);
      nature = p.nature; if (b.affects_gross_profit === undefined) affects = p.affects_gross_profit; // a sub-group follows the group it is under
    }
    await run('UPDATE account_groups SET name = ?, parent_id = ?, nature = ?, affects_gross_profit = ?, is_primary = ? WHERE id = ?', [name, parentId, nature, affects, parentId ? 0 : 1, id]);
    // its own sub-groups follow a changed nature
    if (nature !== cur.nature) {
      const kids = async (pid) => { for (const k of await all('SELECT id FROM account_groups WHERE parent_id = ?', [pid])) { await run('UPDATE account_groups SET nature = ? WHERE id = ?', [nature, k.id]); await kids(k.id); } };
      await kids(id);
    }
    res.json({ success: true, message: `Group '${name}' altered successfully` });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

/** Delete a group of the person's own: only an empty one (no sub-groups, no ledgers). The standard groups cannot be deleted. */
router.delete('/groups/:id', async (req, res) => {
  const bad = (status, error) => res.status(status).json({ success: false, error });
  try {
    const id = parseInt(req.params.id, 10) || 0;
    const cur = await get('SELECT * FROM account_groups WHERE id = ?', [id]);
    if (!cur) return bad(404, 'Group not found');
    if (require('../../core/db').isStandardGroup(cur.name)) return bad(409, `"${cur.name}" is a standard group and cannot be deleted.`);
    const kids = await get('SELECT COUNT(*) AS n FROM account_groups WHERE parent_id = ?', [id]);
    if (Number(kids.n)) return bad(409, `"${cur.name}" has ${kids.n} sub-group(s). Move or delete them first.`);
    const leds = await get('SELECT COUNT(*) AS n FROM ledgers WHERE group_id = ?', [id]);
    if (Number(leds.n)) return bad(409, `"${cur.name}" has ${leds.n} ledger(s). Move them to another group first.`);
    await run('DELETE FROM account_groups WHERE id = ?', [id]);
    res.json({ success: true, message: `Group '${cur.name}' deleted` });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// Ledgers Master
router.get('/ledgers', async (req, res) => {
  try {
    const ledgers = await all(`
      SELECT l.*, g.name as group_name, g.nature as group_nature
      FROM ledgers l
      JOIN account_groups g ON l.group_id = g.id
      ORDER BY l.name ASC
    `);
    res.json({ success: true, data: ledgers });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---- Ledger Alteration: name, group ("Under"), opening balance, GSTIN, state, description
// The ledgers the application finds by NAME (invoice tax lines, cash, round off) keep their names; everything else may change.
// GST classification of a party. Some are registrations (Regular, Composition, ISD), some are categories of supply (SEZ, Overseas,
// Deemed Export) and some are the tax status of what is dealt in (Non-GST, Exempt); the voucher screen treats each differently.
const REG_TYPES = ['Regular', 'Composition', 'Unregistered', 'Consumer', 'SEZ', 'Overseas', 'Deemed Export', 'ISD', 'Non-GST', 'Exempt'];
const REG_ERROR = `GST registration type must be one of: ${REG_TYPES.join(', ')}.`;
const NEEDS_GSTIN = ['Regular', 'Composition', 'SEZ', 'Deemed Export', 'ISD'];
const TAX_RATES = [0, 0.1, 0.25, 3, 5, 12, 18, 28, 40];
const blank = (v) => v === undefined || v === null || String(v).trim() === '';
/** What is wrong with these GST details (checked when a type is chosen), or null. */
function gstProblem(l) {
  const type = l.gst_registration_type;
  if (!blank(l.default_tax_rate) && !TAX_RATES.includes(Number(l.default_tax_rate))) return `The default tax rate must be one of ${TAX_RATES.join(', ')}.`;
  if (blank(type)) return null;
  const gstin = String(l.gstin || '').trim().toUpperCase();
  if (NEEDS_GSTIN.includes(type)) {
    if (!gstin) return `A ${type} ledger needs its GSTIN.`;
    if (blank(l.state_code)) return `A ${type} ledger needs its state.`;
  }
  if (gstin && type !== 'Overseas') {
    if (!/^\d{2}[0-9A-Z]{13}$/.test(gstin)) return 'A GSTIN / UIN is 15 characters and starts with the two-digit state code.';
    if (!blank(l.state_code) && String(l.state_code).padStart(2, '0') !== gstin.slice(0, 2)) return `The GSTIN belongs to state code ${gstin.slice(0, 2)}, but the ledger's state code is ${l.state_code}.`;
  }
  if (type === 'Overseas' && (blank(l.country) || /^india$/i.test(String(l.country).trim()))) return 'An overseas ledger needs its country (outside India).';
  return null;
}
/** The GST treatment columns a request carries, ready to store. */
function gstColumns(b) {
  const out = {};
  if (b.place_of_supply !== undefined) out.place_of_supply = /^\d{2}$/.test(String(b.place_of_supply)) ? String(b.place_of_supply) : null;
  if (b.gst_applicable !== undefined) out.gst_applicable = ['Yes', 'No'].includes(b.gst_applicable) ? b.gst_applicable : null;
  if (b.default_tax_rate !== undefined) out.default_tax_rate = blank(b.default_tax_rate) ? null : Number(b.default_tax_rate);
  if (b.reverse_charge !== undefined) out.reverse_charge = b.reverse_charge && b.reverse_charge !== '0' ? 1 : 0;
  if (b.gst_supply_option !== undefined) out.gst_supply_option = ['LUT', 'PAY'].includes(b.gst_supply_option) ? b.gst_supply_option : null;
  if (b.sez_type !== undefined) out.sez_type = ['SEZ Unit', 'SEZ Developer'].includes(b.sez_type) ? b.sez_type : null;
  return out;
}
async function saveGstColumns(id, b) {
  const g = gstColumns(b), keys = Object.keys(g);
  if (keys.length) await run(`UPDATE ledgers SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => g[k]), id]);
}
const FIXED_NAME = /^(cash|round off a\/c|(input|output) (cgst|sgst|igst)\b.*)$/i;
const ledgerSelect = `SELECT l.*, g.name AS group_name, g.nature AS group_nature FROM ledgers l JOIN account_groups g ON l.group_id = g.id WHERE l.id = ?`;

router.get('/ledgers/:id', async (req, res) => {
  try {
    const l = await get(ledgerSelect, [parseInt(req.params.id, 10) || 0]);
    if (!l) return res.status(404).json({ success: false, error: 'Ledger not found' });
    res.json({ success: true, data: l });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/ledgers/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  const b = req.body || {};
  const bad = (status, error) => res.status(status).json({ success: false, error });
  try {
    const cur = await get(ledgerSelect, [id]);
    if (!cur) return bad(404, 'Ledger not found');
    const name = b.name != null ? String(b.name).trim() : cur.name;
    if (!name) return bad(400, 'Ledger name is required');
    const groupId = b.group_id != null ? parseInt(b.group_id, 10) : cur.group_id;
    const group = await get('SELECT id, name, nature FROM account_groups WHERE id = ?', [groupId]);
    if (!group) return bad(400, 'Choose a valid group (Under).');
    if (name.toLowerCase() !== String(cur.name).toLowerCase() && FIXED_NAME.test(cur.name)) {
      return bad(409, `"${cur.name}" is used by the invoice and tax calculations, so its name cannot change. Its group, opening balance and other details can.`);
    }
    if (await get('SELECT id FROM ledgers WHERE LOWER(name) = LOWER(?) AND id <> ?', [name, id])) return bad(409, `A ledger named "${name}" already exists.`);
    const ob = b.opening_balance != null && b.opening_balance !== '' ? parseFloat(b.opening_balance) : Number(cur.opening_balance) || 0;
    if (!Number.isFinite(ob) || ob < 0) return bad(400, 'Opening balance must be zero or more (choose Dr or Cr for its side).');
    const obType = b.opening_balance_type ? String(b.opening_balance_type) : cur.opening_balance_type || 'Dr';
    if (!['Dr', 'Cr'].includes(obType)) return bad(400, 'Opening balance side must be Dr or Cr.');
    const pick = (k) => (b[k] !== undefined ? (b[k] === '' || b[k] === null ? null : String(b[k]).trim()) : cur[k]);
    const email = pick('email');
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad(400, 'Enter a valid e-mail address.');
    const phone = pick('phone');
    if (phone && !/^[0-9+()\-\s]{6,20}$/.test(phone)) return bad(400, 'Enter a valid phone number.');
    const pan = pick('pan');
    if (pan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/i.test(pan)) return bad(400, 'PAN must look like ABCDE1234F.');
    const ifsc = pick('bank_ifsc');
    if (ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(ifsc)) return bad(400, 'IFSC must look like SBIN0001234.');
    const regType = pick('gst_registration_type');
    if (regType && !REG_TYPES.includes(regType)) return bad(400, REG_ERROR);
    // checked when the classification or what it depends on changes, so an older ledger can still have other details altered
    const after_ = { gst_registration_type: regType, gstin: pick('gstin'), state_code: pick('state_code'), country: pick('country'), default_tax_rate: b.default_tax_rate };
    if (['gst_registration_type', 'gstin', 'state_code', 'country'].some((k) => String(after_[k] || '') !== String(cur[k] || '')) || b.default_tax_rate !== undefined) {
      const problem = gstProblem(after_);
      if (problem) return bad(400, problem);
    }
    let cp = cur.credit_period;
    if (b.credit_period !== undefined && b.credit_period !== null && b.credit_period !== '') {
      cp = parseInt(b.credit_period, 10);
      if (!Number.isFinite(cp) || cp < 0 || cp > 3650) return bad(400, 'Credit period must be a number of days (0 to 3650).');
    }
    await require('../../core/tx').withTransaction(async () => {
      await run(`UPDATE ledgers SET name = ?, group_id = ?, opening_balance = ?, opening_balance_type = ?, gstin = ?, pan = ?, state = ?, state_code = ?, address = ?, description = ?, phone = ?, email = ?, country = ?, bank_name = ?, bank_account_no = ?, bank_ifsc = ?, credit_period = ?, gst_registration_type = ? WHERE id = ?`,
        [name, groupId, Math.round(ob * 100) / 100, obType, pick('gstin'), pan ? pan.toUpperCase() : pan, pick('state'), pick('state_code'), pick('address'), pick('description'), phone, email, pick('country'), pick('bank_name'), pick('bank_account_no'), ifsc ? ifsc.toUpperCase() : ifsc, cp, regType, id]);
      await saveGstColumns(id, b);
      const after = await get(ledgerSelect, [id]);
      const u = req.user || {};
      const keys = ['name', 'group_name', 'opening_balance', 'opening_balance_type', 'gstin', 'pan', 'state', 'state_code', 'address', 'description', 'phone', 'email', 'country', 'bank_name', 'bank_account_no', 'bank_ifsc', 'credit_period', 'gst_registration_type', 'place_of_supply', 'gst_applicable', 'default_tax_rate', 'reverse_charge', 'gst_supply_option', 'sez_type'];
      const changed = keys.filter((k) => String(cur[k] == null ? '' : cur[k]) !== String(after[k] == null ? '' : after[k]));
      await run('INSERT INTO activity_log (user_id, username, role, action, entity, entity_id, details, ip_address) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [u.userId || null, u.username || 'system', u.role || null, 'LEDGER_ALTER', 'ledger', String(id),
          JSON.stringify({ changed, before: Object.fromEntries(keys.map((k) => [k, cur[k]])), after: Object.fromEntries(keys.map((k) => [k, after[k]])) }), req.ip || null]);
    });
    const after = await get(ledgerSelect, [id]);
    res.json({ success: true, data: after, message: `Ledger '${after.name}' altered${cur.group_id !== after.group_id ? ` (moved from ${cur.group_name} to ${after.group_name})` : ''}` });
  } catch (err) {
    res.status(/UNIQUE/.test(String(err.message)) ? 409 : 500).json({ success: false, error: err.message });
  }
});

// Delete a ledger: only one that was never used (no transactions, bills, opening balance, quotations, orders, bank statements,
// budgets or recurring entries) and is not one the invoice / tax calculations rely on. A used ledger keeps its history: it is refused.
router.delete('/ledgers/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  try {
    const cur = await get(ledgerSelect, [id]);
    if (!cur) return res.status(404).json({ success: false, error: 'Ledger not found' });
    if (FIXED_NAME.test(cur.name)) return res.status(409).json({ success: false, error: `"${cur.name}" is used by the invoice and tax calculations and cannot be deleted.` });
    if (Number(cur.opening_balance) > 0) return res.status(409).json({ success: false, error: `"${cur.name}" has an opening balance of ₹${cur.opening_balance} ${cur.opening_balance_type}. Set it to zero first (deleting it would unbalance the opening trial balance).` });
    const uses = [['ledger_entries', 'ledger_id', 'transaction line'], ['bill_allocations', 'ledger_id', 'bill'], ['vouchers', 'party_ledger_id', 'voucher (as party)'], ['quotations', 'party_ledger_id', 'quotation'],
      ['inv_orders', 'party_ledger_id', 'order'], ['bank_statement_lines', 'bank_ledger_id', 'bank statement line'], ['budgets', 'ledger_id', 'budget'], ['recurring_templates', 'party_ledger_id', 'recurring entry']];
    const found = [];
    for (const [t, c, label] of uses) {
      const r = await get(`SELECT COUNT(*) AS n FROM ${t} WHERE ${c} = ?`, [id]).catch(() => ({ n: 0 })); // a table a company does not have yet
      if (Number(r.n)) found.push(`${r.n} ${label}(s)`);
    }
    if (found.length) return res.status(409).json({ success: false, code: 'LEDGER_IN_USE', error: `"${cur.name}" is used by ${found.join(', ')}. A ledger with history cannot be deleted (its entries must stay in the books); leave it unused instead.` });
    await require('../../core/tx').withTransaction(async () => {
      await run('DELETE FROM party_profiles WHERE ledger_id = ?', [id]).catch(() => {});
      await run('DELETE FROM ledgers WHERE id = ?', [id]);
      const u = req.user || {};
      await run('INSERT INTO activity_log (user_id, username, role, action, entity, entity_id, details, ip_address) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [u.userId || null, u.username || 'system', u.role || null, 'LEDGER_DELETE', 'ledger', String(id), JSON.stringify({ ledger: cur }), req.ip || null]);
    });
    res.json({ success: true, message: `Ledger '${cur.name}' deleted` });
  } catch (err) {
    res.status(/FOREIGN KEY|violates foreign key/i.test(String(err.message)) ? 409 : 500).json({ success: false, error: /FOREIGN KEY|violates foreign key/i.test(String(err.message)) ? 'This ledger is still referenced by other records and cannot be deleted.' : err.message });
  }
});

router.post('/ledgers', async (req, res) => {
  try {
    const { name, group_id, opening_balance, opening_balance_type, gstin, pan, state, state_code, address, bank_account_no, bank_ifsc, description, phone, email, country, bank_name, credit_period, gst_registration_type } = req.body;
    if (gst_registration_type && !REG_TYPES.includes(gst_registration_type)) return res.status(400).json({ success: false, error: REG_ERROR });
    const problem = gstProblem(req.body);
    if (problem) return res.status(400).json({ success: false, error: problem });
    if (!name || !String(name).trim() || !group_id) {
      return res.status(400).json({ success: false, error: 'Ledger name and group are required' });
    }
    if (!(await get('SELECT id FROM account_groups WHERE id = ?', [parseInt(group_id, 10) || 0]))) return res.status(400).json({ success: false, error: 'Choose a valid group (Under).' });
    if (await get('SELECT id FROM ledgers WHERE LOWER(name) = LOWER(?)', [String(name).trim()])) return res.status(409).json({ success: false, error: `A ledger named "${String(name).trim()}" already exists.` });
    const ob0 = opening_balance == null || opening_balance === '' ? 0 : parseFloat(opening_balance);
    if (!Number.isFinite(ob0) || ob0 < 0) return res.status(400).json({ success: false, error: 'Opening balance must be zero or more (choose Dr or Cr for its side).' });
    if (opening_balance_type && !['Dr', 'Cr'].includes(opening_balance_type)) return res.status(400).json({ success: false, error: 'Opening balance side must be Dr or Cr.' });

    const result = await run(
      `INSERT INTO ledgers (name, group_id, opening_balance, opening_balance_type, gstin, pan, state, state_code, address, bank_account_no, bank_ifsc, description, phone, email, country, bank_name, credit_period, gst_registration_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name.trim(), group_id,
        parseFloat(opening_balance) || 0,
        opening_balance_type || 'Dr',
        gstin || '', pan || '',
        state || 'Tamil Nadu', state_code || '33',
        address || '',
        bank_account_no || null,
        bank_ifsc || null,
        description ? description.trim() : null,
        phone || null, email || null, country || null, bank_name || null,
        Number.isFinite(parseInt(credit_period, 10)) ? parseInt(credit_period, 10) : 30,
        gst_registration_type || null
      ]
    );

    await saveGstColumns(result.lastID, req.body);
    res.json({ success: true, id: result.lastID, message: `Ledger '${name}' created successfully` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Godowns / Locations Master
router.get('/godowns', async (req, res) => {
  try {
    const godowns = await all('SELECT * FROM godowns ORDER BY name ASC');
    res.json({ success: true, data: godowns });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/godowns', async (req, res) => {
  try {
    const { name, location } = req.body;
    if (!name) return res.status(400).json({ success: false, error: 'Godown name is required' });
    const result = await run('INSERT INTO godowns (name, location) VALUES (?, ?)', [name, location || '']);
    res.json({ success: true, id: result.lastID, message: `Godown '${name}' created successfully` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Cost Centres
router.get('/cost-centres', async (req, res) => {
  try {
    const centres = await all('SELECT * FROM cost_centres ORDER BY name ASC');
    res.json({ success: true, data: centres });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/cost-centres', async (req, res) => {
  try {
    const { name, category } = req.body;
    if (!name) return res.status(400).json({ success: false, error: 'Cost centre name is required' });
    const result = await run('INSERT INTO cost_centres (name, category) VALUES (?, ?)', [name, category || 'Primary']);
    res.json({ success: true, id: result.lastID, message: `Cost Centre '${name}' created successfully` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Stock Groups
router.get('/stock-groups', async (req, res) => {
  try {
    const groups = await all('SELECT * FROM stock_groups ORDER BY name ASC');
    res.json({ success: true, data: groups });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Units of Measure
router.get('/uom', async (req, res) => {
  try {
    const uoms = await all('SELECT * FROM units_of_measure ORDER BY symbol ASC');
    res.json({ success: true, data: uoms });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Stock Items Master
router.get('/stock-items', async (req, res) => {
  try {
    const items = await all(`
      SELECT s.*, g.name as group_name, u.symbol as uom_symbol
      FROM stock_items s
      JOIN stock_groups g ON s.stock_group_id = g.id
      JOIN units_of_measure u ON s.uom_id = u.id
      ORDER BY s.name ASC
    `);
    res.json({ success: true, data: items });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/stock-items', async (req, res) => {
  try {
    const { name, stock_group_id, uom_id, hsn_code, gst_rate, standard_cost, standard_price, opening_qty, opening_rate } = req.body;
    if (!name) return res.status(400).json({ success: false, error: 'Item name is required' });

    const oQty = parseFloat(opening_qty) || 0;
    const oRate = parseFloat(opening_rate) || 0;
    const oVal = oQty * oRate;

    const result = await run(
      `INSERT INTO stock_items (name, stock_group_id, uom_id, hsn_code, gst_rate, standard_cost, standard_price, opening_qty, opening_rate, opening_val)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name, stock_group_id || 1, uom_id || 1, hsn_code || '84148011',
        Number.isFinite(parseFloat(gst_rate)) && parseFloat(gst_rate) >= 0 ? parseFloat(gst_rate) : 18, // 0% (exempt) is a real rate
        parseFloat(standard_cost) || 0,
        parseFloat(standard_price) || 0,
        oQty, oRate, oVal
      ]
    );

    res.json({ success: true, id: result.lastID, message: `Stock Item '${name}' created successfully` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
