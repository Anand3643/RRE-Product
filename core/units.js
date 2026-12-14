/**
 * RRE Tally — units of measurement: the standard list, safe conversions, product-specific alternate units.
 *
 * Stock is ALWAYS held in the item's own (base) unit. A voucher line may be typed in another unit: it is converted here
 * (never by the browser) and the line also keeps what was typed (unit, quantity, rate), so old entries never change.
 * Automatic conversion exists only inside one measure (weight, volume, length, area, count, power). A box, drum, pack ...
 * holds a different amount for every product: those convert only through the factor configured on that product.
 */
const { all, get, run } = require('./db');

const bad = (m, s = 400) => { const e = new Error(m); e.status = s; e.statusCode = s; return e; };
const norm = (s) => String(s || '').toLowerCase().replace(/[\s.]/g, '').replace(/³/g, '3').replace(/²/g, '2');

// [symbol, formal name, decimals, category, family, size in the family's smallest unit, other spellings]
const STANDARD = [
  ['Kg', 'Kilogram', 3, 'Weight', 'weight', 1000000, ['kgs', 'kilograms', 'kilo']],
  ['g', 'Gram', 3, 'Weight', 'weight', 1000, ['gm', 'gms', 'grams']],
  ['mg', 'Milligram', 0, 'Weight', 'weight', 1, ['milligrams']],
  ['MT', 'Metric Ton', 3, 'Weight', 'weight', 1000000000, ['ton', 'tons', 'tonne', 'tonnes', 'metrictonne']],
  ['Qtl', 'Quintal', 3, 'Weight', 'weight', 100000000, ['quintals', 'qtls']],
  ['Ltr', 'Litre', 3, 'Volume', 'volume', 1000, ['l', 'lt', 'ltrs', 'liter', 'liters', 'litres']],
  ['ml', 'Millilitre', 0, 'Volume', 'volume', 1, ['milliliter', 'millilitres']],
  ['KL', 'Kilolitre', 3, 'Volume', 'volume', 1000000, ['kiloliter', 'kilolitres']],
  ['m³', 'Cubic Metre', 3, 'Volume', 'volume', 1000000, ['cum', 'cubicmeter', 'cbm']],
  ['cm³', 'Cubic Centimetre', 2, 'Volume', 'volume', 1, ['cc', 'cubiccentimeter']],
  ['m', 'Metre', 3, 'Length', 'length', 1000, ['mtr', 'mtrs', 'meter', 'meters', 'metres']],
  ['cm', 'Centimetre', 2, 'Length', 'length', 10, ['cms', 'centimeter']],
  ['mm', 'Millimetre', 0, 'Length', 'length', 1, ['millimeter']],
  ['km', 'Kilometre', 3, 'Length', 'length', 1000000, ['kms', 'kilometer']],
  ['ft', 'Feet', 3, 'Length', 'length', 304.8, ['foot']],
  ['in', 'Inch', 3, 'Length', 'length', 25.4, ['inches']],
  ['Nos', 'Pieces', 0, 'Quantity', 'count', 1, ['no', 'numbers', 'number', 'pcs', 'pc', 'piece']],
  ['Unit', 'Units', 0, 'Quantity', 'count', 1, []],
  ['Doz', 'Dozen', 3, 'Quantity', 'count', 12, ['dz', 'dozens', 'dzn']],
  ['Pair', 'Pair', 1, 'Quantity', 'count', 2, ['pairs', 'pr', 'prs']],
  ['Set', 'Set', 0, 'Quantity', null, 0, ['sets']],
  ['Pack', 'Pack', 0, 'Quantity', null, 0, ['packs']],
  ['Bdl', 'Bundle', 0, 'Quantity', null, 0, ['bundles', 'bndl']],
  ['Box', 'Box', 0, 'Packaging', null, 0, ['boxes', 'bx']],
  ['Ctn', 'Carton', 0, 'Packaging', null, 0, ['cartons']],
  ['Pkt', 'Packet', 0, 'Packaging', null, 0, ['packets']],
  ['Bag', 'Bag', 0, 'Packaging', null, 0, ['bags']],
  ['Btl', 'Bottle', 0, 'Packaging', null, 0, ['bottles']],
  ['Drum', 'Drum', 0, 'Packaging', null, 0, ['drums']],
  ['Roll', 'Roll', 0, 'Packaging', null, 0, ['rolls']],
  ['Coil', 'Coil', 0, 'Packaging', null, 0, ['coils']],
  ['Pallet', 'Pallet', 0, 'Packaging', null, 0, ['pallets']],
  ['Hr', 'Hour', 2, 'Time', null, 0, ['hrs', 'hours']],
  ['Day', 'Day', 2, 'Time', null, 0, ['days']],
  ['Month', 'Month', 2, 'Time', null, 0, ['months']],
  ['Sq.m', 'Square Metre', 3, 'Area', 'area', 1, ['sqm', 'sqmtr', 'squaremeter', 'm2']],
  ['Sq.ft', 'Square Feet', 3, 'Area', 'area', 0.09290304, ['sqft', 'sft', 'squarefoot']],
  ['Acre', 'Acre', 4, 'Area', 'area', 4046.8564224, ['acres']],
  ['Hectare', 'Hectare', 4, 'Area', 'area', 10000, ['hectares', 'ha']],
  ['W', 'Watt', 2, 'Electrical and Industrial', 'power', 1, ['watts']],
  ['kW', 'Kilowatt', 3, 'Electrical and Industrial', 'power', 1000, ['kilowatts']],
  ['kWh', 'Kilowatt-hour', 3, 'Electrical and Industrial', null, 0, ['kilowatthour']],
  ['V', 'Volt', 2, 'Electrical and Industrial', null, 0, ['volts']],
  ['A', 'Ampere', 2, 'Electrical and Industrial', null, 0, ['amp', 'amps']],
  ['Job', 'Job', 0, 'Other', null, 0, ['jobs']],
  ['Service', 'Service', 0, 'Other', null, 0, ['services']],
  ['Trip', 'Trip', 0, 'Other', null, 0, ['trips']],
  ['N/A', 'No Units (Not Applicable)', 3, 'Other', null, 0, ['na', 'nounits', 'none', 'notapplicable']]
].map(([symbol, formal, decimals, category, family, size, alias]) => ({ symbol, formal, decimals, category, family, size, names: [symbol, formal, ...alias].map(norm) }));

/** The standard unit a symbol or name stands for ("KGS", "Kilograms" -> Kg). Null for a custom unit. */
function standardOf(text) {
  const n = norm(text);
  return n ? STANDARD.find((s) => s.names.includes(n)) || null : null;
}

/** The id of the saved unit meant by a typed text (an Excel cell, an imported document). Null when there is none. */
async function findUnit(text) {
  const n = norm(text);
  if (!n) return null;
  const rows = await all('SELECT id, symbol, formal_name FROM units_of_measure');
  const exact = rows.find((u) => norm(u.symbol) === n) || rows.find((u) => norm(u.formal_name) === n);
  if (exact) return exact.id;
  const s = standardOf(text);
  const same = s && rows.find((u) => standardOf(u.symbol) === s || standardOf(u.formal_name) === s);
  return same ? same.id : null;
}

/** Adds the standard units that are not there yet (an existing "KGS" or "MTR" counts as Kilogram / Metre) and names each one's category. */
async function ensureStandardUnits() {
  for (const s of STANDARD) {
    const rows = await all('SELECT id, symbol, formal_name, category FROM units_of_measure');
    const have = rows.filter((u) => standardOf(u.symbol) === s || standardOf(u.formal_name) === s);
    if (!have.length) await run('INSERT INTO units_of_measure (symbol, formal_name, decimal_places, category) VALUES (?, ?, ?, ?)', [s.symbol, s.formal, s.decimals, s.category]);
    else for (const u of have) if (!u.category) await run('UPDATE units_of_measure SET category = ? WHERE id = ?', [s.category, u.id]);
  }
}

/** Every unit a line of this item may be typed in, with the factor: 1 of that unit = factor × the item's base unit. */
async function unitsForItem(itemId) {
  const base = await get('SELECT u.id, u.symbol, u.formal_name, u.decimal_places FROM stock_items s JOIN units_of_measure u ON u.id = s.uom_id WHERE s.id = ?', [itemId]);
  if (!base) throw bad('Stock item not found.', 404);
  const out = new Map([[base.id, { uom_id: base.id, symbol: base.symbol, formal_name: base.formal_name, decimals: base.decimal_places, factor: 1, base: true, configured: false }]]);
  const bs = standardOf(base.symbol) || standardOf(base.formal_name);
  if (bs && bs.family) {
    for (const u of await all('SELECT id, symbol, formal_name, decimal_places FROM units_of_measure')) {
      const s = standardOf(u.symbol) || standardOf(u.formal_name);
      if (!s || s.family !== bs.family || out.has(u.id)) continue;
      out.set(u.id, { uom_id: u.id, symbol: u.symbol, formal_name: u.formal_name, decimals: u.decimal_places, factor: s.size / bs.size, base: false, configured: false });
    }
  }
  const alt = await all('SELECT a.uom_id, a.factor, u.symbol, u.formal_name, u.decimal_places FROM stock_item_units a JOIN units_of_measure u ON u.id = a.uom_id WHERE a.stock_item_id = ?', [itemId]);
  for (const a of alt) if (a.uom_id !== base.id) out.set(a.uom_id, { uom_id: a.uom_id, symbol: a.symbol, formal_name: a.formal_name, decimals: a.decimal_places, factor: a.factor, base: false, configured: true });
  return [...out.values()];
}

/** Replaces the product-specific conversions of an item: [{ uom_id, factor }] (1 of that unit = factor × base). */
async function saveItemUnits(itemId, list) {
  const item = await get('SELECT id, uom_id FROM stock_items WHERE id = ?', [itemId]);
  if (!item) throw bad('Stock item not found.', 404);
  const clean = [], seen = new Set();
  for (const r of Array.isArray(list) ? list : []) {
    const uom = parseInt(r.uom_id, 10), factor = Number(r.factor);
    if (!uom) continue;
    if (uom === item.uom_id) throw bad('An alternate unit must differ from the item\'s own unit.');
    if (seen.has(uom)) throw bad('Each alternate unit can be listed once.');
    if (!Number.isFinite(factor) || factor <= 0 || factor > 1e9) throw bad('The conversion factor must be a number above zero.');
    if (!(await get('SELECT id FROM units_of_measure WHERE id = ?', [uom]))) throw bad('That unit does not exist.');
    seen.add(uom); clean.push([itemId, uom, factor]);
  }
  await run('DELETE FROM stock_item_units WHERE stock_item_id = ?', [itemId]);
  for (const c of clean) await run('INSERT INTO stock_item_units (stock_item_id, uom_id, factor) VALUES (?, ?, ?)', c);
  return unitsForItem(itemId);
}

const r6 = (n) => Math.round(n * 1e6) / 1e6;

/**
 * Voucher stock lines that name a unit (entry_uom_id) are converted to the item's base unit: `quantity` and `rate` become base
 * values (the amount is unchanged) and what was typed is kept in entry_uom / entry_qty / entry_rate. Other lines pass through.
 */
async function normalizeLines(lines) {
  if (!Array.isArray(lines)) return lines;
  const out = [];
  for (const l of lines) {
    if (!l || !l.entry_uom_id || !l.stock_item_id) { out.push(l); continue; }
    const unit = (await unitsForItem(l.stock_item_id)).find((u) => u.uom_id === parseInt(l.entry_uom_id, 10));
    if (!unit) throw bad('That unit cannot be converted for this item. Set its conversion factor on the item first.');
    const qty = parseFloat(l.entry_qty !== undefined ? l.entry_qty : l.quantity) || 0;
    const rate = parseFloat(l.entry_rate !== undefined ? l.entry_rate : l.rate) || 0;
    const amount = l.amount !== undefined ? l.amount : qty * rate * (1 - (parseFloat(l.discount_pct) || 0) / 100);
    out.push({ ...l, entry_uom_id: undefined, entry_uom: unit.symbol, entry_qty: qty, entry_rate: rate, quantity: r6(qty * unit.factor), rate: r6(rate / unit.factor), amount });
  }
  return out;
}

module.exports = { STANDARD, standardOf, findUnit, ensureStandardUnits, unitsForItem, saveItemUnits, normalizeLines, norm };
