/**
 * RRE Tally — voice: amounts, tax and dates in a spoken command (pure text functions, no database), shared by command
 * understanding (nlu.js) and voice transactions (txn.js).
 */
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const norm = (s) => String(s == null ? '' : s).toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{M}\p{N}%.]+/gu, ' ').replace(/\s+/g, ' ').trim();

// ------------------------------------------------------------------ numbers in words (English, as spoken around Indian numbers)
const UNITS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, a: 1, an: 1 };
const SCALES = { hundred: 100, thousand: 1000, k: 1000, lakh: 100000, lakhs: 100000, lac: 100000, lacs: 100000, million: 1000000, crore: 10000000, crores: 10000000, cr: 10000000 };
// The same scale words in the languages the assistant understands (as speech services write them after digits: "15 हज़ार",
// "2 லட்சம்", "15 ألف"). Dravidian words take suffixes ("ஆயிரத்து", "లక్షల"), so non-Latin words match by their start.
const NATIVE_SCALES = [
  [100, 'सौ|நூறு|వంద|നൂറ്|ನೂರು|مئة|مائة|سو'],
  [1000, 'hazaar|hazar|hajar|हज़ार|हजार|ஆயிர|వేల|వేయ|వెయ్య|ആയിര|ಸಾವಿರ|ألف|الف|آلاف|ہزار|हज़ार'],
  [100000, 'लाख|லட்ச|లక్ష|ലക്ഷ|ಲಕ್ಷ|لاکھ'],
  [1000000, 'مليون|ملايين'],
  [10000000, 'karod|करोड़|करोड|கோடி|కోటి|കോടി|ಕೋಟಿ|کروڑ']
].flatMap(([v, words]) => words.split('|').map((w) => [w.normalize('NFKC'), v]));
function scaleOf(word) {
  if (!word) return null;
  const w = word.toLowerCase();
  if (SCALES[w] && w !== 'a' && w !== 'an') return SCALES[w];
  const latin = /^[a-z]+$/.test(w);
  for (const [k, v] of NATIVE_SCALES) if (latin ? w === k : w.startsWith(k)) return v;
  return null;
}

// "per cent" in every language the assistant understands, and the Arabic percent sign
const PERCENT = '%|percent|per cent|pc|प्रतिशत|फीसदी|फ़ीसदी|फीसद|pratishat|சதவீத|சதவிகித|శాతం|ശതമാന|ಶೇಕಡ|بالمئة|بالمائة|في المئة|في المائة|ہ فیصد|فیصد';
const PERCENT_AFTER = new RegExp(`^\\s*(?:${PERCENT})`, 'iu');
// a number followed by a unit is a quantity ("12 kg for 5000"), never the amount
const UNIT_AFTER = /^\s*(?:kgs?|kilos?|kilograms?|grams?|gms?|g|ltrs?|litres?|liters?|l|ml|mtrs?|meters?|metres?|m|pcs|pieces?|nos|numbers|units?|boxes|box|bags?|cartons?|dozens?|pairs?|sets?|items?|किलो|पीस|नग|கிலோ|எண்ணிக்கை|కిలో|കിലോ|ಕೆಜಿ|كيلو|قطعة|قطع|حبة)(?![\p{L}\p{M}])/iu;

// currencies people say; the books are in one currency, so another one is reported, never converted
// [code, words said anywhere, short codes that count only right next to a number ("SR Traders" is a name, "SR 500" is riyals)]
const CURRENCIES = [
  ['INR', /₹|\brupees?\b|\brupaye\b|रुपये|रुपए|रुपया|ரூபாய்|రూపాయ|രൂപ|ರೂಪಾಯಿ|روپے|روپیہ/iu, 'inr|rs\\.?'],
  ['AED', /\bdirhams?\b|درهم|دراهم/iu, 'aed|dhs?'],
  ['QAR', /\bqatari riyals?\b|ريال قطري/iu, 'qar|qr'],
  ['OMR', /\bomani riyals?\b|ريال عماني/iu, 'omr'],
  ['SAR', /\b(?<!qatari |omani )riyals?\b|ريال(?! قطري| عماني)|ريالات/iu, 'sar|sr'],
  ['KWD', /\bkuwaiti dinars?\b|دينار كويتي/iu, 'kwd|kd'],
  ['BHD', /\bbahraini dinars?\b|دينار بحريني/iu, 'bhd|bd'],
  ['USD', /\$|\bdollars?\b|دولار/iu, 'usd'],
  ['EUR', /€|\beuros?\b|يورو/iu, 'eur'],
  ['GBP', /£/u, 'gbp']
];
/** the currency (ISO code) said in a command, or null. More than one -> { ambiguous: [...] } */
function parseCurrency(text) {
  const s = asciiDigits(text || '');
  const found = [];
  for (const [code, words, codes] of CURRENCIES) {
    const adj = new RegExp(`(?<![\\p{L}])(?:${codes})\\s*\\d|\\d\\s*(?:${codes})(?![\\p{L}])`, 'iu');
    if (words.test(s) || adj.test(s)) found.push(code);
  }
  if (!found.length) return null;
  return found.length === 1 ? found[0] : { ambiguous: found };
}

/** digits in any script -> ASCII; Arabic decimal and thousands separators -> '.' and ',' */
function asciiDigits(s) {
  return String(s).normalize('NFKC').replace(/٫/g, '.').replace(/٬/g, ',').replace(/٪/g, '%')
    .replace(/\p{Nd}/gu, (c) => { let cp = c.codePointAt(0), k = 0; while (k < 9 && /^\p{Nd}$/u.test(String.fromCodePoint(cp - 1))) { cp--; k++; } return String(k); });
}

/** "15,000", "15000.50", "15k", "1.5 lakh", "fifteen thousand", "two lakh fifty thousand", "₹ 2,50,000", "15 हज़ार", "١٥ ألف" -> numbers, with where they are */
function parseMoney(text) {
  const out = [];
  const ascii = asciiDigits(text || '');
  const re = /(?:₹|rs\.?|inr|rupees?)?\s*(\d[\d,]*(?:\.\d+)?)(\s*([\p{L}\p{M}]+))?/giu;
  let m;
  while ((m = re.exec(ascii))) {
    const n = Number(m[1].replace(/,/g, '')); if (!Number.isFinite(n)) continue;
    const numEnd = m.index + m[0].indexOf(m[1]) + m[1].length;
    const sc = scaleOf(m[3]);
    if (m[3] && !sc) re.lastIndex = numEnd; // the next word is not a scale: it is read again as ordinary text
    const end = sc ? m.index + m[0].length : numEnd;
    const rest = ascii.slice(end);
    if (PERCENT_AFTER.test(rest) || UNIT_AFTER.test(rest)) continue; // a rate ("18 प्रतिशत") or a quantity ("12 kg")
    const scaled = !!sc;
    // a 4-digit year or a day of a date is not money
    const before = ascii.slice(Math.max(0, m.index - 12), m.index).toLowerCase(), after = ascii.slice(end, end + 10).toLowerCase();
    if (/[-/]\s*$/.test(before) || /^\s*[-/]\s*\d/.test(after) || /^(st|nd|rd|th)\b/.test(after.trim()) || /\b(dated|date)\s*$/.test(before)) continue;
    if (n >= 1 && n <= 31 && !scaled && (/^\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/.test(after) || /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*$/.test(before))) continue; // "5 June" is a day; "2500 June 5" is still an amount
    if (/^(19|20)\d\d$/.test(m[1]) && !scaled && /(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*$|\b(year|fy|in)\s*$/.test(before)) continue; // "5 June 2026": a year
    const item = { value: r2(n * (sc || 1)), raw: ascii.slice(m.index, end).trim(), index: m.index, end, scale: sc || 1 };
    // "2 lakh 50 thousand", "2 लाख 50 हज़ार", "15 ألف و 500": one amount said in parts (each part smaller than the one before)
    const prev = out[out.length - 1];
    if (prev && prev.scale > 1 && item.scale < prev.scale && item.value < prev.scale && /^\s*(?:and|aur|और|و|மற்றும்)?\s*$/u.test(ascii.slice(prev.end, m.index))) {
      prev.value = r2(prev.value + item.value); prev.raw = ascii.slice(prev.index, end).trim(); prev.end = end; prev.scale = item.scale; continue;
    }
    out.push(item);
  }
  for (const o of out) { delete o.end; delete o.scale; }
  // number words
  const words = ascii.toLowerCase().replace(/[,]/g, ' ').split(/\s+/);
  let i = 0;
  while (i < words.length) {
    if (!(words[i] in UNITS) || ['a', 'an'].includes(words[i]) && !(SCALES[words[i + 1]])) { i++; continue; }
    let total = 0, current = 0, used = 0, j = i;
    for (; j < words.length; j++) {
      const w = words[j];
      if (w === 'and' && used) continue;
      if (w in UNITS) { current += UNITS[w]; used++; }
      else if (w in SCALES) { const sc = SCALES[w]; if (sc === 100) current = (current || 1) * 100; else { total += (current || 1) * sc; current = 0; } used++; }
      else break;
    }
    const value = total + current;
    const nextWord = words[j] || '';
    if (used && value > 0 && !/^(percent|per|%)/.test(nextWord) && !(used === 1 && ['a', 'an', 'one'].includes(words[i]))) out.push({ value, raw: words.slice(i, j).join(' '), index: -1 });
    i = j + 1;
  }
  // "sold five pumps for 15000": a number said in words next to an amount in digits is a quantity, not a second amount
  return out.some((o) => o.index >= 0) ? out.filter((o) => o.index >= 0) : out;
}

/** "5 percent VAT", "18% GST", "IGST 12%", "including 5% tax" -> { rate, kind, inclusive } or null */
// tax names in the languages the assistant understands (Arabic "ضريبة القيمة المضافة" is VAT)
const TAX_WORDS = {
  VAT: ['vat', 'value added tax', 'वैट', 'வாட்', 'వ్యాట్', 'വാറ്റ്', 'ವ್ಯಾಟ್', 'القيمة المضافة', 'ضريبة القيمة'],
  IGST: ['igst', 'आईजीएसटी', 'ஐஜிஎஸ்டி'],
  GST: ['gst', 'जीएसटी', 'ஜிஎஸ்டி', 'జీఎస్టీ', 'ജിഎസ്ടി', 'ಜಿಎಸ್ಟಿ', 'جی ایس ٹی']
};
const NO_TAX = /\b(no gst|no tax|no vat|without tax|without gst|without vat|tax free|exempt|zero rated)\b|बिना (टैक्स|जीएसटी|कर)|வரி இல்லாமல்|بدون ضريبة|معفى|معفاة/u;
const INCLUSIVE = /\b(including|inclusive|incl|with tax included|tax included|gst included|vat included)\b|सहित|शामिल|समेत|உட்பட|சேர்த்து|కలిపి|ഉൾപ്പെടെ|ಸೇರಿ|شامل|شاملة|متضمن/u;
function hasWord(t, w) {
  if (/^[a-z ]+$/.test(w)) return new RegExp(`(?<![\\p{L}\\p{M}])${w}(?![\\p{L}\\p{M}])`, 'u').test(t);
  return t.includes(w.normalize('NFKC'));
}
/** "5 percent VAT", "18% GST", "IGST 12%", "including 5% tax", "18 प्रतिशत जीएसटी", "5٪ ضريبة القيمة المضافة" -> { rate, kind, inclusive } or null */
function parseTax(text) {
  const t = norm(asciiDigits(text).replace(/٪/g, '%'));
  const m = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:${PERCENT})`, 'iu').exec(t);
  const wordRate = /\b(five|twelve|eighteen|twenty eight|three|zero)\s*(?:percent|per cent)/.exec(t);
  let rate = null;
  if (m) rate = Number(m[1]);
  else if (wordRate) rate = { five: 5, twelve: 12, eighteen: 18, 'twenty eight': 28, three: 3, zero: 0 }[wordRate[1]];
  if (rate == null) {
    if (NO_TAX.test(t)) return { rate: 0, kind: null, inclusive: false, none: true };
    return null;
  }
  // the tax named right after the rate wins ("18% GST"), then any tax named in the command; a bare "tax" names none
  const near = t.slice(m ? m.index : wordRate.index, (m ? m.index : wordRate.index) + 40);
  const pick = (s) => ['VAT', 'IGST', 'GST'].find((k) => TAX_WORDS[k].some((w) => hasWord(s, w))) || null;
  const kind = pick(near) || pick(t);
  return { rate, kind, inclusive: INCLUSIVE.test(t) };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** "today", "yesterday", "on 5th June", "5 June 2026", "05/06/2026" (day first) -> YYYY-MM-DD (local), or null when no date was said */
function parseDate(text, now = new Date()) {
  const t = norm(text);
  if (/(?<![\p{L}\p{M}])(yesterday|kal|நேற்று|أمس|कल|నిన్న|ഇന്നലെ|ನಿನ್ನೆ)(?![\p{L}\p{M}])/u.test(t)) { const d = new Date(now); d.setDate(d.getDate() - 1); return iso(d); }
  if (/\btoday\b|\baaj\b|\bஇன்று\b|\bاليوم\b/.test(t)) return iso(now);
  let m = /\b(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?\b/.exec(String(text));
  if (m) { const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : now.getFullYear(); const d = new Date(y, +m[2] - 1, +m[1]); if (d.getDate() === +m[1]) return iso(d); }
  m = /\b(\d{1,2})(?:st|nd|rd|th)?\s*(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+(\d{4}))?\b/.exec(t) || /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(\d{4}))?\b/.exec(t);
  if (m) {
    const [day, mon] = /^\d/.test(m[1]) ? [+m[1], m[2]] : [+m[2], m[1]];
    const d = new Date(m[3] ? +m[3] : now.getFullYear(), MONTHS.indexOf(mon.slice(0, 3)), day);
    if (d.getDate() === day) return iso(d);
  }
  return null;
}


module.exports = { parseMoney, parseTax, parseDate, parseCurrency, asciiDigits, iso, norm, r2 };
