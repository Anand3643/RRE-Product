/**
 * Countries (ISO 3166-1 alpha-2) with their currency (ISO 4217). Names and symbols come from the runtime's Unicode data.
 * TAX SUPPORT: India (GST) and the United Arab Emirates (VAT) are implemented. For every other country the regime name is information only.
 */
const PAIRS = 'AD:EUR AE:AED AF:AFN AG:XCD AL:ALL AM:AMD AO:AOA AR:ARS AT:EUR AU:AUD AZ:AZN BA:BAM BB:BBD BD:BDT BE:EUR BF:XOF BG:EUR BH:BHD BI:BIF BJ:XOF BN:BND BO:BOB BR:BRL BS:BSD BT:BTN BW:BWP BY:BYN BZ:BZD CA:CAD CD:CDF CF:XAF CG:XAF CH:CHF CI:XOF CL:CLP CM:XAF CN:CNY CO:COP CR:CRC CU:CUP CV:CVE CY:EUR CZ:CZK DE:EUR DJ:DJF DK:DKK DM:XCD DO:DOP DZ:DZD EC:USD EE:EUR EG:EGP ER:ERN ES:EUR ET:ETB FI:EUR FJ:FJD FM:USD FR:EUR GA:XAF GB:GBP GD:XCD GE:GEL GH:GHS GM:GMD GN:GNF GQ:XAF GR:EUR GT:GTQ GW:XOF GY:GYD HK:HKD HN:HNL HR:EUR HT:HTG HU:HUF ID:IDR IE:EUR IL:ILS IN:INR IQ:IQD IR:IRR IS:ISK IT:EUR JM:JMD JO:JOD JP:JPY KE:KES KG:KGS KH:KHR KI:AUD KM:KMF KN:XCD KP:KPW KR:KRW KW:KWD KZ:KZT LA:LAK LB:LBP LC:XCD LI:CHF LK:LKR LR:LRD LS:LSL LT:EUR LU:EUR LV:EUR LY:LYD MA:MAD MC:EUR MD:MDL ME:EUR MG:MGA MH:USD MK:MKD ML:XOF MM:MMK MN:MNT MR:MRU MT:EUR MU:MUR MV:MVR MW:MWK MX:MXN MY:MYR MZ:MZN NA:NAD NE:XOF NG:NGN NI:NIO NL:EUR NO:NOK NP:NPR NR:AUD NZ:NZD OM:OMR PA:PAB PE:PEN PG:PGK PH:PHP PK:PKR PL:PLN PS:ILS PT:EUR PW:USD PY:PYG QA:QAR RO:RON RS:RSD RU:RUB RW:RWF SA:SAR SB:SBD SC:SCR SD:SDG SE:SEK SG:SGD SI:EUR SK:EUR SL:SLE SM:EUR SN:XOF SO:SOS SR:SRD SS:SSP ST:STN SV:USD SY:SYP SZ:SZL TD:XAF TG:XOF TH:THB TJ:TJS TL:USD TM:TMT TN:TND TO:TOP TR:TRY TT:TTD TV:AUD TW:TWD TZ:TZS UA:UAH UG:UGX US:USD UY:UYU UZ:UZS VA:EUR VC:XCD VE:VES VN:VND VU:VUV WS:WST YE:YER ZA:ZAR ZM:ZMW ZW:ZWG';
const DECIMALS = { BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3, BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0, RWF: 0, UGX: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0 };
const BY_COUNTRY = Object.fromEntries(PAIRS.split(' ').map((p) => p.split(':')));
const CURRENCIES = new Set(Object.values(BY_COUNTRY));
const REGIME = { IN: 'GST', US: 'Sales tax', AU: 'GST', NZ: 'GST', SG: 'GST', CA: 'GST/HST', GB: 'VAT', AE: 'VAT', SA: 'VAT' };
// Usual first month of the financial year, where it is not January. A suggestion only: the person can change the date.
const FY_MONTH = { IN: 4, GB: 4, JP: 4, NZ: 4, ZA: 3, AU: 7, PK: 7, BD: 7, EG: 7 };
// The symbols people expect to see; other currencies use the Unicode data.
const SYMBOLS = { INR: '₹', USD: '$', GBP: '£', AED: 'د.إ', SAR: '﷼', SGD: 'S$', CAD: 'C$', AUD: 'A$', JPY: '¥', EUR: '€' };
// Offered first in the country list.
const COMMON = ['IN', 'US', 'GB', 'AE', 'SA', 'SG', 'CA', 'AU', 'JP', 'DE'];
const region = new Intl.DisplayNames(['en'], { type: 'region' }), money = new Intl.DisplayNames(['en'], { type: 'currency' });

const decimals = (code) => (code in DECIMALS ? DECIMALS[code] : 2);
function currency(code) {
  if (!CURRENCIES.has(code)) return null;
  const sym = new Intl.NumberFormat('en', { style: 'currency', currency: code }).formatToParts(0).find((p) => p.type === 'currency').value;
  return { code, name: money.of(code), symbol: SYMBOLS[code] || sym, decimals: decimals(code) };
}
function country(code) {
  if (!BY_COUNTRY[code]) return null;
  return { code, name: region.of(code), currency: currency(BY_COUNTRY[code]), tax_regime: REGIME[code] || null, tax_supported: code === 'IN' || code === 'AE', fy_month: FY_MONTH[code] || 1 };
}
const rank = (c) => (COMMON.includes(c.code) ? COMMON.indexOf(c.code) : COMMON.length);
const list = () => Object.keys(BY_COUNTRY).map(country).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));

module.exports = { list, country, currency, decimals };
