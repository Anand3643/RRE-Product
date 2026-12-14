/**
 * RRE Tally — GSTIN verification through an AUTHORISED GST verification service, when one is configured. Nothing about a
 * business can be read from the GSTIN characters alone beyond its state and PAN; the registered name, address and status come
 * only from that service. Not configured (the default) = "unavailable", and nothing leaves this computer.
 *
 *   RRE_GSTIN_API_URL         the service's address, with {gstin} where the number goes, e.g. https://provider.example/gstin/{gstin}
 *   RRE_GSTIN_API_KEY         the key, when the service needs one
 *   RRE_GSTIN_API_KEY_HEADER  the header that carries it (default: Authorization, sent as "Bearer <key>")
 */
const { validateGstin } = require('./gstTools');

const pick = (o, ...keys) => { for (const k of keys) if (o && o[k] != null && o[k] !== '') return o[k]; return ''; };
const addressOf = (a) => {
  if (!a) return '';
  if (typeof a === 'string') return a;
  const d = a.addr || a;
  return ['bno', 'flno', 'bnm', 'st', 'loc', 'city', 'dst', 'stcd', 'pncd'].map((k) => d[k]).filter(Boolean).join(', ');
};

async function verifyGstin(input, fetcher = fetch) {
  const v = validateGstin(input);
  if (!v.valid) { const e = new Error('Invalid GSTIN: ' + v.checks.filter((c) => !c.ok).map((c) => c.detail).join('; ')); e.status = 400; throw e; }
  const url = String(process.env.RRE_GSTIN_API_URL || '').trim();
  if (!url) return { available: false, verified: false, reason: 'No GST verification service is configured.' };
  if (!/^https:\/\//i.test(url) || !url.includes('{gstin}')) return { available: false, verified: false, reason: 'The verification service address must start with https:// and contain {gstin}.' };
  const headers = { Accept: 'application/json' };
  const key = process.env.RRE_GSTIN_API_KEY;
  if (key) { const h = process.env.RRE_GSTIN_API_KEY_HEADER || 'Authorization'; headers[h] = h.toLowerCase() === 'authorization' ? `Bearer ${key}` : key; }
  let body;
  try {
    const res = await fetcher(url.replace('{gstin}', encodeURIComponent(v.gstin)), { headers, signal: AbortSignal.timeout(10000) });
    if (res.status === 404) return { available: true, verified: false, reason: 'No registration was found for this GSTIN.' };
    if (!res.ok) return { available: false, verified: false, reason: `The service answered ${res.status}.` };
    body = await res.json();
  } catch (e) { return { available: false, verified: false, reason: 'The service could not be reached (is the internet connected?).' }; }
  const d = body.data || body.result || body;
  const legal = pick(d, 'lgnm', 'legal_name', 'legalName'), trade = pick(d, 'tradeNam', 'trade_name', 'tradeName');
  if (!legal && !trade) return { available: true, verified: false, reason: 'The service returned no registered business for this GSTIN.' };
  return {
    available: true, verified: true, gstin: v.gstin, state: v.state, legal_name: legal, trade_name: trade,
    address: addressOf(pick(d, 'pradr', 'address', 'principal_address')), status: pick(d, 'sts', 'status'), registration_type: pick(d, 'dty', 'taxpayer_type', 'registration_type')
  };
}

module.exports = { verifyGstin };
