/**
 * RRE Tally — voucher numbering, one series per voucher type, kept in each company's own database.
 *
 * method  'auto'   the server gives the next number while posting (inside the posting transaction, so no two vouchers get the same one)
 *         'manual' the person types the number on the voucher screen; a number already used is refused
 * prefix / suffix may contain {FY} (e.g. "PAY/{FY}/" -> "PAY/26-27/"): each financial year then has a series of its own.
 *
 * reuse   what happens to the number of a deleted voucher (automatic numbering):
 *         'last'  the next number follows the highest one still in the books, so deleting the latest voucher frees its number (default)
 *         'fill'  the lowest free number is given, so gaps left anywhere in the series are filled
 *         'never' a number once issued is not given out again
 * A freed number is still skipped while another record names it (a reversal of it, or a settlement of its bill).
 * A company that already has vouchers numbered RRE/<TYP>/... keeps that series until it chooses another; existing numbers are never
 * changed.
 */
const { run, get, all } = require('./db');

const REUSE = ['last', 'fill', 'never'];
const TYPES = ['Contra', 'Payment', 'Receipt', 'Journal', 'Sales', 'Purchase', 'Credit Note', 'Debit Note'];
const DEFAULT_PREFIX = { Contra: 'CON-', Payment: 'PAY-', Receipt: 'REC-', Journal: 'JRN-', Sales: 'INV-', Purchase: 'PUR-', 'Credit Note': 'CRN-', 'Debit Note': 'DBN-' };
const legacyPrefix = (type) => `RRE/${String(type).toUpperCase().slice(0, 3)}/`;
const bad = (m) => { const e = new Error(m); e.status = 400; return e; };

const range = (prefix) => [prefix, prefix + '￿']; // every number starting with the prefix, found through the voucher_no index

async function settingFor(type) {
  const row = await get('SELECT method, prefix, suffix, start_number, padding, reuse FROM voucher_numbering WHERE voucher_type = ?', [type]);
  if (row) return { voucher_type: type, method: row.method, prefix: row.prefix, suffix: row.suffix, start_number: Number(row.start_number), padding: Number(row.padding), reuse: REUSE.includes(row.reuse) ? row.reuse : 'last' };
  const old = legacyPrefix(type);
  const used = await get('SELECT 1 AS x FROM vouchers WHERE voucher_no >= ? AND voucher_no < ? LIMIT 1', range(old));
  const own = DEFAULT_PREFIX[type] || `${String(type).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3)}-`;
  return { voucher_type: type, method: 'auto', prefix: used ? old : own, suffix: '', start_number: 1, padding: used ? 5 : 4, reuse: 'last' };
}

/** "26-27" for a date inside the financial year that starts on the company's financial-year month and day. */
async function financialYear(date) {
  const co = await get('SELECT financial_year_from FROM company_info LIMIT 1');
  const startMd = String((co && co.financial_year_from) || '2026-04-01').slice(5);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : new Date().toISOString().slice(0, 10);
  const y = Number(d.slice(0, 4)) - (d.slice(5) < startMd ? 1 : 0);
  return `${String(y).slice(2)}-${String(y + 1).slice(2)}`;
}

async function seriesFor(type, date) {
  const s = await settingFor(type);
  const fy = await financialYear(date);
  const prefix = s.prefix.split('{FY}').join(fy), suffix = s.suffix.split('{FY}').join(fy);
  return { ...s, prefix, suffix, key: `${type}|${prefix}|${suffix}` };
}

/** The sequence number inside a voucher number of this series, or null when it does not belong to it. */
function sequenceOf(series, voucherNo) {
  const no = String(voucherNo);
  if (!no.startsWith(series.prefix) || !no.endsWith(series.suffix)) return null;
  const mid = no.slice(series.prefix.length, no.length - series.suffix.length);
  return /^\d{1,12}$/.test(mid) ? parseInt(mid, 10) : null;
}

async function nextFor(series) {
  const rows = series.prefix
    ? await all('SELECT voucher_no FROM vouchers WHERE voucher_no >= ? AND voucher_no < ?', range(series.prefix))
    : await all('SELECT voucher_no FROM vouchers WHERE voucher_type = ?', [series.voucher_type]);
  const kept = await get('SELECT last_number FROM voucher_number_counters WHERE series = ?', [series.key]);
  const issued = kept ? Number(kept.last_number) : 0;
  const inBooks = new Set();
  let max = series.start_number - 1;
  for (const r of rows) { const n = sequenceOf(series, r.voucher_no); if (n !== null) { inBooks.add(n); if (n > max) max = n; } }
  let n = series.reuse === 'fill' ? series.start_number : series.reuse === 'never' ? Math.max(max, issued) + 1 : max + 1;
  const format = (x) => series.prefix + String(x).padStart(series.padding, '0') + series.suffix;
  // taken: in this series, or used as text by another voucher type (two series given the same prefix), or a freed number still named elsewhere
  while (inBooks.has(n)
    || await get('SELECT 1 AS x FROM vouchers WHERE voucher_no = ?', [format(n)])
    || (n <= issued && await stillNamed(format(n)))) n++;
  return format(n);
}

/** Does a record left in the books still speak of this number? Giving it to a new voucher would attach that record to the wrong one. */
async function stillNamed(voucherNo) {
  if (await get('SELECT 1 AS x FROM vouchers WHERE reference_no = ? OR reference_no = ? LIMIT 1', [voucherNo, `Reversal of ${voucherNo}`])) return true;
  // a settlement of a bill by this name whose bill is gone
  return !!await get(`SELECT 1 AS x FROM bill_allocations a WHERE a.bill_ref = ? AND a.bill_type = 'Agst Ref'
    AND NOT EXISTS (SELECT 1 FROM bill_allocations b WHERE b.ledger_id = a.ledger_id AND b.bill_ref = a.bill_ref AND b.bill_type <> 'Agst Ref') LIMIT 1`, [voucherNo]);
}

/** The number the next voucher of this type would get (a preview: the number is only taken when the voucher is posted). */
async function nextVoucherNo(type, date) { return nextFor(await seriesFor(type, date)); }

/** Called inside the posting transaction: remember the highest number issued in the series. */
async function remember(type, date, voucherNo) {
  const series = await seriesFor(type, date);
  const n = sequenceOf(series, voucherNo);
  if (n === null) return;
  const kept = await get('SELECT last_number FROM voucher_number_counters WHERE series = ?', [series.key]);
  if (!kept) await run('INSERT INTO voucher_number_counters (series, last_number) VALUES (?, ?)', [series.key, n]);
  else if (n > Number(kept.last_number)) await run('UPDATE voucher_number_counters SET last_number = ? WHERE series = ?', [n, series.key]);
}

async function list(date) {
  const out = [];
  for (const t of TYPES) {
    const s = await settingFor(t);
    out.push({ ...s, next: await nextVoucherNo(t, date) });
  }
  return out;
}

function clean(row) {
  const type = String(row.voucher_type || '');
  if (!TYPES.includes(type)) throw bad(`Unknown voucher type "${type}".`);
  const method = row.method === 'manual' ? 'manual' : row.method === 'auto' ? 'auto' : null;
  if (!method) throw bad(`${type}: choose Automatic or Manual numbering.`);
  const text = (v, what) => {
    const s = String(v == null ? '' : v).trim();
    if (s.length > 20 || !/^(?:[A-Za-z0-9 _./#-]|\{FY\})*$/.test(s)) throw bad(`${type}: the ${what} may hold up to 20 letters, digits, space, - _ . / # and {FY}.`);
    return s;
  };
  const start = Number(row.start_number), padding = Number(row.padding);
  if (!Number.isInteger(start) || start < 1 || start > 999999999) throw bad(`${type}: the starting number must be a whole number from 1.`);
  if (!Number.isInteger(padding) || padding < 1 || padding > 10) throw bad(`${type}: the number of digits must be from 1 to 10.`);
  if (row.reuse !== undefined && !REUSE.includes(row.reuse)) throw bad(`${type}: choose what happens to deleted numbers.`);
  return [type, method, text(row.prefix, 'prefix'), text(row.suffix, 'suffix'), start, padding, row.reuse];
}

/** Saves the settings of the given voucher types, all or nothing. Vouchers already posted keep their numbers. */
async function save(rows) {
  if (!Array.isArray(rows) || !rows.length) throw bad('Nothing to save.');
  const values = rows.map(clean);
  await require('./tx').withTransaction(async () => {
    for (const v of values) {
      if (v[6] === undefined) v[6] = (await settingFor(v[0])).reuse; // not sent: keep the current choice
      await run('DELETE FROM voucher_numbering WHERE voucher_type = ?', [v[0]]);
      await run('INSERT INTO voucher_numbering (voucher_type, method, prefix, suffix, start_number, padding, reuse) VALUES (?, ?, ?, ?, ?, ?, ?)', v);
    }
  });
}

module.exports = { TYPES, settingFor, nextVoucherNo, seriesFor, remember, list, save };
