/**
 * RRE Tally — Support Centre: understanding a help question and answering it from the knowledge base.
 *
 * Offline and deterministic, like the voice assistant (it reuses the voice language identification and accounting concepts):
 *   1. what language, and is it a follow-up ("simpler", "open it", "what next"), small talk, or a request for private data
 *   2. which article answers it: words (spelling mistakes tolerated), other languages (support terms + voice concepts), the screen the
 *      person is on ("how do I create one?" on the Chart of Accounts = a ledger), and error messages (troubleshooting)
 *   3. may THIS person use it: role permissions, module access, staff vs customer - otherwise they are told who can, never the steps
 * It never looks at accounting data, other users or other companies: answers come only from the knowledge base and the FAQs
 * administrators publish. Replies are in English with a sentence in the person's language (step-by-step text is not machine-translated).
 */
const { ARTICLES, MODULES, CATEGORIES, OPEN_FUNCTIONS } = require('./knowledge');
const nlu = require('../voice/nlu');
const { getRolePermissions } = require('../db');

// ---------------------------------------------------------------- words in other languages -> the English words the articles use
const TERMS = {
  ledger: 'லெட்ஜர்|லெஜர்|கணக்கு|ledger|லெட்ஜரை|लेजर|लेज़र|खाता|బ్యాలెన్స్ ఖాతా|లెడ్జర్|ఖాతా|ലെഡ്ജർ|അക്കൗണ്ട്|ಲೆಡ್ಜರ್|ಖಾತೆ|লেজার|খাতা|लेजर|ખાતાવહી|ਲੈਜਰ|لیجر|حساب|grand livre|compte|konto|sachkonto|cuenta|libro mayor|分类账|账户|元帳|勘定|원장|계정',
  invoice: 'விலைப்பட்டியல்|இன்வாய்ஸ்|பில்|बिल|इनवॉइस|चालान|బిల్లు|ఇన్వాయిస్|ബിൽ|ഇൻവോയ്സ്|ಬಿಲ್|ಇನ್‌ವಾಯ್ಸ್|বিল|চালান|બિલ|ਬਿੱਲ|بل|فاتورة|facture|rechnung|factura|发票|請求書|インボイス|송장|인보이스',
  sales: 'விற்பனை|बिक्री|सेल्स|అమ్మకం|అమ్మకాలు|വിൽപ്പന|ಮಾರಾಟ|বিক্রয়|विक्री|વેચાણ|ਵਿਕਰੀ|فروخت|مبيعات|vente|ventes|verkauf|venta|ventas|销售|販売|売上|판매|매출',
  purchase: 'கொள்முதல்|வாங்குதல்|खरीद|परचेज|కొనుగోలు|വാങ്ങൽ|ಖರೀದಿ|ক্রয়|खरेदी|ખરીદી|ਖਰੀਦ|خرید|مشتريات|achat|achats|einkauf|compra|compras|采购|購入|仕入|구매',
  password: 'கடவுச்சொல்|பாஸ்வேர்ட்|पासवर्ड|पारणशब्द|పాస్‌వర్డ్|പാസ്‌വേഡ്|ಪಾಸ್‌ವರ್ಡ್|পাসওয়ার্ড|पासवर्ड|પાસવર્ડ|ਪਾਸਵਰਡ|پاس ورڈ|كلمة المرور|mot de passe|passwort|kennwort|contraseña|密码|パスワード|비밀번호',
  login: 'உள்நுழை|லாகின்|लॉगिन|लॉग इन|లాగిన్|ലോഗിൻ|ಲಾಗಿನ್|লগইন|लॉगिन|લોગિન|ਲੌਗਇਨ|لاگ ان|تسجيل الدخول|connexion|anmelden|anmeldung|iniciar sesión|登录|ログイン|로그인',
  employee: 'ஊழியர்|பணியாளர்|கர்மசாரி|कर्मचारी|यूजर|ఉద్యోగి|ജീവനക്കാരൻ|ಉದ್ಯೋಗಿ|কর্মচারী|कर्मचारी|કર્મચારી|ਕਰਮਚਾਰੀ|ملازم|موظف|employé|utilisateur|mitarbeiter|benutzer|empleado|usuario|员工|用户|従業員|ユーザー|직원|사용자',
  stock: 'சரக்கு|ஸ்டாக்|इन्वेंटरी|स्टॉक|माल|స్టాక్|సరుకు|സ്റ്റോക്ക്|ಸ್ಟಾಕ್|স্টক|स्टॉक|સ્ટોક|ਸਟਾਕ|اسٹاک|مخزون|stock|inventaire|lager|bestand|inventario|existencias|库存|在庫|재고',
  import: 'பதிவேற்று|அப்லோட்|இறக்குமதி|अपलोड|आयात|అప్‌లోడ్|അപ്‌ലോഡ്|ಅಪ್‌ಲೋಡ್|আপলোড|अपलोड|અપલોડ|ਅਪਲੋਡ|اپ لوڈ|رفع|استيراد|importer|téléverser|importieren|hochladen|importar|subir|导入|上传|インポート|アップロード|가져오기|업로드',
  pdf: 'பிடிஎஃப்|पीडीएफ|పీడీఎఫ్|പിഡിഎഫ്|ಪಿಡಿಎಫ್|পিডিএফ|પીડીએફ|ਪੀਡੀਐਫ',
  gst: 'ஜிஎஸ்டி|जीएसटी|జీఎస్టీ|ജിഎസ്ടി|ಜಿಎಸ್‌ಟಿ|জিএসটি|જીએસટી|ਜੀਐਸਟੀ|جی ایس ٹی|tva|mwst|iva',
  profit: 'லாபம்|இலாபம்|मुनाफा|लाभ|प्रॉफिट|లాభం|ലാഭം|ಲಾಭ|লাভ|नफा|નફો|ਮੁਨਾਫਾ|منافع|ربح|bénéfice|gewinn|beneficio|ganancia|利润|利益|이익',
  quotation: 'மேற்கோள்|கொட்டேஷன்|कोटेशन|अनुमान|కొటేషన్|ക്വട്ടേഷൻ|ಕೊಟೇಶನ್|কোটেশন|कोटेशन|ક્વોટેશન|ਕੋਟੇਸ਼ਨ|کوٹیشن|عرض سعر|devis|angebot|cotización|presupuesto|报价|見積|견적',
  voucher: 'வவுச்சர்|பதிவு|वाउचर|प्रविष्टि|ఓచర్|വൗച്ചർ|ವೋಚರ್|ভাউচার|व्हाउचर|વાઉચર|ਵਾਊਚਰ|واؤچر|قيد|pièce|écriture|beleg|buchung|comprobante|asiento|凭证|伝票|전표',
  create: 'உருவாக்க|உருவாக்குவது|உருவாக்கு|சேர்ப்பது|बनाएं|बनाऊं|बनाना|बनाये|జోడించడం|సృష్టించడం|ಸೃಷ್ಟಿಸುವುದು|সৃষ্টি|तयार|બનાવવું|ਬਣਾਉਣਾ|بنانا|إنشاء|créer|erstellen|anlegen|crear|创建|作成|만들기',
  check: 'देखें|देखना|देखूं|चेक|பார்ப்பது|பார்க்க|சரிபார்|చూడాలి|చూడటం|കാണാൻ|പരിശോധിക്കാൻ|ನೋಡುವುದು|দেখব|पाहू|જોવું|ਦੇਖਣਾ|دیکھیں|عرض|voir|afficher|vérifier|anzeigen|ansehen|prüfen|ver|mostrar|consultar|查看|確認|확인',
  export: 'निर्यात|एक्सपोर्ट|ஏற்றுமதி|எக்ஸ்போர்ட்|ఎగుమతి|എക്സ്പോർട്ട്|ರಫ್ತು|রপ্তানি|निर्यात|નિકાસ|ਨਿਰਯਾਤ|برآمد|تصدير|exporter|exportieren|exportar|导出|エクスポート|내보내기',
  report: 'रिपोर्ट|அறிக்கை|ரிப்போர்ட்|నివేదిక|റിപ്പോർട്ട്|ವರದಿ|রিপোর্ট|अहवाल|અહેવાલ|ਰਿਪੋਰਟ|رپورٹ|تقرير|rapport|bericht|informe|reporte|报告|レポート|보고서',
  error: 'பிழை|தவறு|त्रुटि|एरर|गलती|లోపం|പിശക്|ದೋಷ|ত্রুটি|त्रुटी|ભૂલ|ਗਲਤੀ|خرابی|خطأ|erreur|fehler|error|错误|エラー|오류'
};
// question words ("how", "why", "help") per language: this is a help question, not a command
const ASKING = /\b(how|why|what|where|when|which|help|guide|explain|steps?|can i|cannot|can't|cant|unable|not working|doesn'?t work|error|problem|issue|failed|failing|wrong|missing|trouble|comment|pourquoi|aide|wie|warum|hilfe|cómo|como|por qué|ayuda|eppadi|kaise|kyon|kyun|madad)\b|எப்படி|ஏன்|உதவி|कैसे|क्यों|मदद|सहायता|ఎలా|ఎందుకు|సహాయం|എങ്ങനെ|എന്തുകൊണ്ട്|സഹായം|ಹೇಗೆ|ಏಕೆ|ಸಹಾಯ|কিভাবে|কেন|সাহায্য|कसे|मदत|કેવી રીતે|કેમ|મદદ|ਕਿਵੇਂ|ਕਿਉਂ|ਮਦਦ|کیسے|کیوں|مدد|كيف|لماذا|مساعدة|怎么|如何|为什么|帮助|どうやって|方法|なぜ|ヘルプ|어떻게|왜|도움/i;

// one sentence in the person's language before the English steps
const LEAD = {
  ta: 'இதோ படிகள் (ஆங்கிலத்தில்):', hi: 'ये रहे चरण (अंग्रेज़ी में):', te: 'ఇవిగో దశలు (ఆంగ్లంలో):', ml: 'ഇതാ ഘട്ടങ്ങൾ (ഇംഗ്ലീഷിൽ):', kn: 'ಇಲ್ಲಿವೆ ಹಂತಗಳು (ಇಂಗ್ಲಿಷ್‌ನಲ್ಲಿ):',
  bn: 'এই যে ধাপগুলো (ইংরেজিতে):', mr: 'या पायऱ्या आहेत (इंग्रजीत):', gu: 'આ રહ્યા પગલાં (અંગ્રેજીમાં):', pa: 'ਇਹ ਰਹੇ ਕਦਮ (ਅੰਗਰੇਜ਼ੀ ਵਿੱਚ):', ur: 'یہ رہے مراحل (انگریزی میں):',
  ar: 'إليك الخطوات (بالإنجليزية):', fr: 'Voici les étapes (en anglais) :', de: 'Hier sind die Schritte (auf Englisch):', es: 'Estos son los pasos (en inglés):',
  zh: '以下是步骤（英文）：', ja: '手順はこちらです（英語）：', ko: '단계는 다음과 같습니다 (영어):'
};
const NOT_FOUND_LEAD = { ta: 'மன்னிக்கவும், இதற்கான பதில் கிடைக்கவில்லை.', hi: 'माफ़ कीजिए, इसका उत्तर नहीं मिला।', fr: 'Désolé, je n’ai pas trouvé de réponse.', es: 'Lo siento, no encontré una respuesta.', de: 'Leider habe ich keine Antwort gefunden.' };

// ---------------------------------------------------------------- text
const STOP = new Set(['i', 'a', 'an', 'the', 'do', 'does', 'did', 'to', 'my', 'me', 'is', 'are', 'am', 'in', 'on', 'of', 'for', 'and', 'or', 'it', 'this', 'that', 'can', 'you', 'we', 'our', 'your', 'how', 'what', 'why', 'where', 'when', 'which', 'please', 'pls', 'plz', 'with', 'be', 'from', 'at', 'there', 'here', 'should', 'would', 'could', 'will', 'shall', 'get', 'go', 'see', 'any', 'some', 'one', 'into', 'by', 'about', 'tell', 'show', 'need', 'want', 'way', 'help', 'rre', 'tally', 'entries', 'software', 'app', 'application', 'not', 'no', 'i\'m', 'im', 'yes', 'ok']);
const SYN = [[/\bp\s*&\s*l\b|\bpnl\b|\bp and l\b/g, 'profit loss'], [/\bgstr[-\s]?1\b/g, 'gstr1'], [/\bgstr[-\s]?3b\b/g, 'gstr 3b'], [/\bgstr[-\s]?2[ab]\b/g, 'gstr 2b'], [/\bday\s*book\b|\bdaybook\b/g, 'daybook'],
  [/\blog\s*in\b|\bsign\s*in\b|\bsignin\b|\blogin\b/g, 'login'], [/\bpwd\b|\bpasscode\b|\bpass word\b/g, 'password'], [/\be-?mail\b/g, 'email'], [/\bxlsx?\b|\bspreadsheet\b/g, 'excel'],
  [/\bemployees?\b|\bstaff\b|\bworkers?\b/g, 'employee user'], [/\bvendors?\b/g, 'supplier'], [/\bclients?\b|\bbuyers?\b/g, 'customer'], [/\bproducts?\b|\bgoods\b/g, 'item'], [/\bentry\b|\bentries\b/g, 'voucher'],
  [/\bbill\b/g, 'bill invoice'], [/\bestimates?\b|\bquotes?\b/g, 'quotation'], [/\binventory\b/g, 'stock inventory'], [/\bb\/s\b/g, 'balance sheet'], [/\bbrs\b/g, 'bank reconciliation']];
const stem = (w) => w.replace(/(ings|ing|ed|es|s)$/, (m) => (w.length - m.length >= 4 ? '' : m));
function normText(text) {
  let t = String(text || '').normalize('NFKC').toLowerCase().replace(/[’']/g, '\'');
  for (const [re, to] of SYN) t = t.replace(re, ' ' + to + ' ');
  return t.replace(/[^\p{L}\p{N}%&/'\s-]+/gu, ' ').replace(/\s+/g, ' ').trim();
}
const LOOSE_STOP = new Set(['i', 'a', 'an', 'the', 'is', 'are', 'do', 'does', 'what', 'how', 'this', 'it', 'to', 'of', 'about', 'me', 'tell']);
const tokensLoose = (t) => [...new Set(normText(t).split(/[\s/-]+/).filter((w) => w && !LOOSE_STOP.has(w)).map(stem))].filter((w) => w.length > 1);
const strictTokens = (t) => [...new Set(normText(t).split(/[\s/-]+/).filter((w) => w && !STOP.has(w)).map(stem))].filter((w) => w.length > 1 || /\d/.test(w));
const tokens = (t) => { const s0 = strictTokens(t); return s0.length ? s0 : tokensLoose(t); };
// definition questions ("What is GST?") and how-to questions ("How do I view GST?") prefer answers of their own kind
const DEFINE = /^\s*(what\s+(is|are)\s+(a|an|the)?\s*(?!my\b|our\b|the status|the shortcut)|what'?s\s+(a|an)\s|meaning\s+of|define\b|definition\b)|\bmeaning\b\s*\??$|\bdifference between\b|क्या है|क्या होता है|என்றால் என்ன|ఏమిటి|എന്താണ്|ಎಂದರೇನು|কী\s*$|म्हणजे काय|શું છે|ਕੀ ਹੈ|کیا ہے|ما هو|ما هي|qu.est-ce que|was ist|qué es|que es/i;
const isDefinition = (a) => /^(What (is|are)|What is the difference)/i.test(a.q);
function lev(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1), i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? d[i - 2][j - 2] + 1 : 99);
  return d[a.length][b.length];
}
/** the same word, also with a spelling mistake ("ledgr", "invocie", "summery") */
function sameWord(a, b) {
  if (a === b) return 1;
  if (a.length >= 4 && b.length >= 4) {
    const d = lev(a, b);
    if (d === 1) return 0.85;
    if (d === 2 && Math.min(a.length, b.length) >= 7) return 0.7;
    if ((a.length >= 6 && b.length >= 6 && a.slice(0, 6) === b.slice(0, 6)) || (Math.min(a.length, b.length) >= 5 && (a.startsWith(b) || b.startsWith(a)))) return 0.75; // "invoic" = "invoice"; never "quantum" = "quantity"
  }
  return 0;
}

// ---------------------------------------------------------------- the articles in force: built-in + administrators' published FAQs
// per company: each company's administrators publish their own FAQs (never seen by another company)
const BASE = ARTICLES.map(prep);
const sets = new Map(); // company -> { list, version }
const setOf = (company) => sets.get(String(company == null ? '' : company)) || { list: BASE, version: 0 };
const listFor = (company) => setOf(company).list;
function prep(a) {
  const phrases = [a.q].concat(a.alt || []).map((p) => ({ text: normText(p), toks: tokens(p) })).filter((p) => p.toks.length);
  const trouble = (a.trouble || []).map((x) => normText(x)).filter(Boolean);
  const body = tokens(`${a.a} ${(a.steps || []).join(' ')} ${a.category}`);
  return { ...a, _phrases: phrases, _trouble: trouble, _body: new Set(body) };
}
/** administrators' FAQs: a published one is added (or replaces the built-in with the same id); a removed one hides the built-in */
function setFaqs(rows, company) {
  const by = new Map(ARTICLES.map((a) => [a.id, a]));
  for (const f of rows || []) {
    if (f.removed) { by.delete(f.slug); continue; }
    if (f.status !== 'published') continue;
    const base = by.get(f.slug) || {};
    by.set(f.slug, { ...base, id: f.slug, category: f.category || base.category || 'Getting Started', q: f.question, alt: [...new Set([...(f.alt || []), ...(base.alt || []), ...(base.q && base.q !== f.question ? [base.q] : [])])], a: f.answer, steps: f.steps && f.steps.length ? f.steps : (base.steps || []), module: f.module || base.module || 'getting_started',
      who: f.who || base.who || 'all', perm: base.perm, open: base.open, concepts: base.concepts, trouble: base.trouble, causes: base.causes, related: f.related && f.related.length ? f.related : (base.related || []), updated: String(f.updated_at || '').slice(0, 10) || base.updated, source: 'faq' });
  }
  const key = String(company == null ? '' : company), old = sets.get(key);
  sets.set(key, { list: [...by.values()].map(prep), version: (old ? old.version : 0) + 1 });
  for (const k of [...cache.keys()]) if (k.startsWith(key + '|')) cache.delete(k);
}

// ---------------------------------------------------------------- who may see what
const isCustomer = (user, mode) => mode === 'portal'; // a customer in the portal; a self-registered customer in their own company uses the main app as its owner
function access(a, user, mode) {
  const customer = isCustomer(user, mode);
  if (customer) return a.who === 'customer' || a.who === 'all' ? { ok: true } : { ok: false, why: 'staff' };
  if (a.who === 'customer') return { ok: true, other: true }; // staff may read how the portal works for their customers
  const perms = getRolePermissions((user && user.role) || 'Viewer') || {};
  if (a.who === 'admin' && !(perms.canManageUsers || perms.canAlterCompany)) return { ok: false, why: 'admin', role: perms.role };
  if (a.perm && !perms[a.perm]) return { ok: false, why: 'perm', perm: a.perm, role: perms.role };
  const grant = MODULES[a.module] && MODULES[a.module].grant;
  const mods = user && Array.isArray(user.modules) && user.modules.length ? user.modules : null;
  if (grant && mods && !mods.includes(grant)) return { ok: false, why: 'module', module: grant, role: perms.role };
  return { ok: true };
}
const PORTAL_PAGE = { home: 'Dashboard', catalogue: 'Browse Products', orders: 'My Orders', packages: 'Track Packages', history: 'Purchase History', invoices: 'My Invoices', profile: 'My Profile' };
const FN_WHERE = { openGoToModal: 'Go To (Alt+G)', openHelpModal: 'Help (F1) in the top bar', openAlterCompany: 'Company (Alt+K) in the top bar', openDataMenuModal: 'Data (Alt+Y) in the top bar', openDocImport: 'Import (Alt+O) in the top bar', openQuotations: 'Transactions > Quotations / Estimates', openUserManagement: 'Users & Passwords (Alt+K)', toggleAiCopilot: 'AI Copilot (Alt+A)', openOmniSearchModal: 'Search (Ctrl+K)', openVoice: 'the 🎙 button, bottom left', RREInventoryGo: 'RRE Inventory on the Gateway' };
const PERM_WORDS = { canCreateVouchers: 'create vouchers', canEditVouchers: 'edit vouchers', canViewFinancials: 'see financial reports', canManageUsers: 'manage users', canAlterCompany: 'change company settings', canDeleteVouchers: 'delete vouchers' };
const MODULE_WORDS = { accounting: 'Accounting & vouchers', reports: 'Reports & financial statements', inventory: 'Inventory', banking: 'Banking & GST', quotations: 'Quotations & documents' };

// ---------------------------------------------------------------- understanding
const PRIVATE = /\b(password|passwords|pin|otp|token|api key|secret)\b.{0,40}\b(of|for)\b.{0,30}\b(user|admin|someone|another|other|everyone|all|him|her|them|staff|employee|customer)|\b(other|another|someone else'?s?|all)\b.{0,20}\b(user'?s?|users|company'?s?|companies|customer'?s?|customers)\b.{0,30}\b(password|data|records?|accounts?|invoices?|balances?|bank|details|ledgers?|books)|\bshow\b.{0,20}\b(all )?(users'?|passwords|tokens)\b|\b(bank|card|account) (details|number|numbers)\b.{0,30}\b(of|for)\b.{0,20}\b(customer|supplier|someone|other|everyone|all)/i;
const SMALL = [
  [/^(hi|hello|hey|hai|vanakkam|namaste|namaskar|வணக்கம்|नमस्ते|bonjour|hola|hallo)\b[!. ]*$/i, 'Hello! Ask me how to do anything in RRE Tally, or describe the problem you see.'],
  [/^(thanks|thank you|thx|ty|nandri|dhanyavad|நன்றி|धन्यवाद|merci|gracias|danke)\b[!. ]*$/i, 'You are welcome. Ask again any time.']
];
const FOLLOW = {
  simpler: /\b(simpl(e|er|y)|easier|easy|short(er)?|in brief|briefly|explain again|didn'?t (get|understand)|don'?t understand|confus(ed|ing)|layman)\b|எளிமை|आसान|सरल/i,
  more: /\b(more detail|in detail|details|what next|then what|next step|after that|and then|full steps)\b/i,
  open: /^\s*(please )?(open|take me|go|show me|launch)( it| that| there| this| the screen| that screen)?\s*[.!]?\s*$/i
};
const PRONOUN = /\b(it|one|this|that|these|those|here)\b/i;
const ERRORISH = /\b(error|fail(ed|s|ing|ure)?|not (working|saving|showing|appearing|calculating|updating|loading|coming)|can'?t|cannot|unable|won'?t|doesn'?t|problem|issue|wrong|missing|invalid|denied|locked|refused|why)\b|["“].{6,}["”]/i;

function languageOf(text) {
  let n = null; try { n = nlu.interpret(text); } catch (e) { /* language is a nicety */ }
  let code = n && n.primary ? n.primary.code : 'en';
  // a Latin-script language is taken only on its own words; anything else in Latin letters (a misspelt English question) is English
  if (code !== 'en' && /^[\u0000-ɏ\s]*$/.test(text) && !/\b(comment|pourquoi|aide|créer|facture|mot de passe|wie|warum|hilfe|erstellen|rechnung|cómo|como|por qué|ayuda|crear|factura|contraseña|kaise|kyon|kyun|banaye|banaen|eppadi|est-ce|qu|exporter|rapport|voir|ist|konto|bericht|qué|informe|es la)\b/i.test(text)) code = 'en';
  // the nlu sees too few words in a short French / German / Spanish question: these words decide it
  if (code === 'en' && /\b(qu'?\s?est-ce|exporter|rapport|voir)\b/i.test(text)) code = 'fr';
  if (code === 'en' && /\b(was ist|konto|bericht|anzeigen)\b/i.test(text)) code = 'de';
  if (code === 'en' && /\b(qué es|informe|cuenta)\b/i.test(text)) code = 'es';
  if (/^[\u0000-ɏ\s]*$/.test(text) && /\b(kaise|kyon|kyun|banaye|banaen)\b/i.test(text)) code = 'hi';
  if (/^[\u0000-ɏ\s]*$/.test(text) && /\beppadi\b/i.test(text)) code = 'ta';
  return { code, name: code === 'en' ? 'English' : (n && n.primary && n.primary.code === code ? n.primary.name : ({ hi: 'Hindi', ta: 'Tamil', fr: 'French', de: 'German', es: 'Spanish' }[code] || code)), concepts: (n && n.concepts) || [] };
}
/** other-language words -> the English words the articles are written with */
function translatedTokens(text) {
  const t = String(text || '').toLowerCase(), out = [];
  for (const [en, list] of Object.entries(TERMS)) if (list.split('|').some((w) => w && t.includes(w.toLowerCase()))) out.push(en);
  return out;
}
const CONCEPT_WORDS = { LEDGER: 'ledger', CREATE: 'create', SALES: 'sales', PURCHASE: 'purchase', INVOICE: 'invoice', GST: 'gst', STOCK: 'stock', INVENTORY: 'stock', DAYBOOK: 'daybook', PROFIT: 'profit', LOSS: 'loss', BALANCE_SHEET: 'balance sheet', TRIAL_BALANCE: 'trial balance', QUOTATION: 'quotation', VOUCHER: 'voucher', REPORT: 'report', BANK: 'bank', PAYMENT: 'payment', RECEIPT: 'receipt', CUSTOMER: 'customer', SUPPLIER: 'supplier', OUTSTANDING: 'outstanding', ORDER: 'order', TRACK: 'track', STOCK_ITEM: 'stock item', RETURN: 'return', JOURNAL: 'journal', CONTRA: 'contra', GROUP: 'group', PROFILE: 'profile', HISTORY: 'history', WAREHOUSE: 'warehouse' };
// what "it / one / this" means on each screen
const CONTEXT_WORDS = { ledgers: 'ledger', vouchers: 'voucher', sales: 'sales invoice', purchases: 'purchase bill', inventory: 'stock item', gst: 'gst', daybook: 'daybook voucher', pnl: 'profit loss', balance_sheet: 'balance sheet', reports: 'report', banking: 'bank reconciliation', import: 'import pdf excel', quotations: 'quotation', users: 'employee user', company: 'company', login: 'password login', portal: 'order invoice' };
function moduleOfView(view) {
  if (!view) return null;
  for (const [k, m] of Object.entries(MODULES)) if (m.views.includes(String(view))) return k;
  return null;
}

function score(a, q) {
  const kindBonus = q.define == null ? 0 : (q.define === isDefinition(a) ? 0.12 : -0.08);
  let best = 0;
  for (const p of a._phrases) {
    let hit = 0;
    for (const w of p.toks) { let m = 0; for (const x of q.toks) { const s = x === w ? 1 : (q.known && q.known.has(x) ? 0 : sameWord(w, x)); if (s > m) m = s; if (m === 1) break; } hit += m; }
    if (!hit) continue;
    const cover = hit / p.toks.length, recall = hit / Math.max(1, q.toks.length);
    let s = cover * 0.65 + recall * 0.35;
    if (p.text.length >= 8 && q.text.includes(p.text)) s += 0.25; // the phrase as written
    if (s > best) best = s;
  }
  // words of the answer itself (weak), the voice concepts, the screen the person is on, an error message the article explains
  const bodyHits = q.toks.filter((x) => a._body.has(x)).length;
  best += Math.min(0.1, bodyHits * 0.02);
  if (a.concepts && q.concepts.length) best += 0.06 * a.concepts.filter((c) => q.concepts.includes(c)).length;
  if (q.module && a.module === q.module) best += q.vague ? 0.3 : 0.08;
  if (best > 0.3) best += kindBonus;
  if (q.errorish && a._trouble.length) {
    const t = a._trouble.find((x) => x.length >= 4 && q.text.includes(x));
    if (t) best += 0.45 + Math.min(0.15, t.length / 100);
    else if (a.category === 'Troubleshooting' || a.causes) best += 0.04;
  }
  if (!q.errorish && a.causes && !(a.alt || []).some((x) => q.text.includes(normText(x)))) best -= 0.05; // a how-to question prefers a how-to answer
  return best;
}

const cache = new Map();
const CACHE_TTL = 10 * 60 * 1000, CACHE_MAX = 500;
function cached(key, version, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL && hit.v === version) return { ...hit.out, cached: true };
  const out = fn();
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), v: version, out });
  return out;
}

/** a short spoken version (voice) */
const spokenOf = (o) => (o.article ? `${o.article.title}. ${o.answer}${o.steps && o.steps.length ? ' First: ' + o.steps[0] : ''}` : o.answer);
const brief = (s) => String(s || '').split(/(?<=[.!?])\s/)[0];

/**
 * ask(text, { user, mode: 'staff' | 'portal', context: { view }, history: [{ article_id }] })
 * -> { status: 'answer' | 'restricted' | 'no_match' | 'refused' | 'smalltalk', answer, steps, causes, article, open, related, suggestions, language, spoken }
 */
function ask(text, { user = null, mode = 'staff', context = {}, history = [], company = '' } = {}) {
  const articles = listFor(company);
  if (process.env.RRE_SUPPORT_SIMULATE_DOWN === '1') throw Object.assign(new Error('The support assistant is not available right now.'), { status: 503 });
  const raw = String(text || '').trim().slice(0, 1000);
  if (!raw) return { status: 'no_match', answer: 'Type or say your question.', steps: [], suggestions: suggestions(user, mode, context, company), language: { code: 'en' } };
  const lang = languageOf(raw);
  const out = (o) => ({ language: { code: lang.code, name: lang.name, note: lang.code !== 'en' && LEAD[lang.code] ? LEAD[lang.code] : null }, ...o, spoken: o.spoken || spokenOf(o) });

  for (const [re, reply] of SMALL) if (re.test(raw)) return out({ status: 'smalltalk', answer: reply, steps: [], suggestions: suggestions(user, mode, context, company) });
  if (PRIVATE.test(raw)) return out({ status: 'refused', answer: 'I cannot share another person\'s or another company\'s private information (passwords, tokens, bank details, records). I can explain how to do things in RRE Tally. If you need access, ask your administrator.', steps: [] });

  // a follow-up about the previous answer
  const last = [...(history || [])].reverse().find((h) => h && h.article_id);
  const prev = last && articles.find((a) => a.id === last.article_id);
  if (prev && access(prev, user, mode).ok) {
    if (FOLLOW.open.test(raw)) return out({ ...render(prev, user, mode, context, null, articles), status: 'answer', answer: prev.open ? 'Opening it now.' : 'This one has no screen to open: follow the steps.', follow_up: 'open', auto_open: !!prev.open });
    if (FOLLOW.simpler.test(raw)) { const r = render(prev, user, mode, context, null, articles); return out({ ...r, answer: brief(prev.a), steps: (prev.steps || []).slice(0, 3).map(brief), causes: undefined, follow_up: 'simpler' }); }
    if (FOLLOW.more.test(raw)) return out({ ...render(prev, user, mode, context, null, articles), follow_up: 'more' });
  }

  const key = [String(company == null ? '' : company), mode, user && user.role, (user && user.modules || []).join(','), context && context.view, normText(raw)].join('|');
  return cached(key, setOf(company).version, () => {
    const module = moduleOfView(context && context.view) || (mode === 'portal' ? 'portal' : null);
    // another language: its words become the English words of the articles (an English question is matched on its own words)
    const extra = lang.code === 'en' ? [] : translatedTokens(raw).concat(lang.concepts.map((c) => CONCEPT_WORDS[c]).filter(Boolean));
    let toks = [...new Set(tokens(raw).concat(tokens(extra.join(' '))))];
    // "how do I create one?" on a screen: "one" is what that screen is about
    const vague = toks.filter((w) => !['create', 'add', 'new', 'make', 'delete', 'edit', 'saving', 'save', 'work', 'do', 'next', 'next'].includes(w)).length <= 1 && PRONOUN.test(raw);
    if ((vague || toks.length <= 1) && module && CONTEXT_WORDS[module]) toks = [...new Set(toks.concat(tokens(CONTEXT_WORDS[module])))];
    if (!articles.vocab) { articles.vocab = new Set(); for (const a of articles) for (const p of a._phrases) for (const w of p.toks) articles.vocab.add(w); }
    const q = { text: normText(raw + ' ' + extra.join(' ')), toks, concepts: lang.code === 'en' ? [] : lang.concepts, module, vague: vague || toks.length <= 2, errorish: ERRORISH.test(raw),
      define: DEFINE.test(raw) ? true : /^\s*(how|where|can i|could i|i want|why)\b/i.test(raw) ? false : null, known: articles.vocab };
    const ranked = articles.map((a) => ({ a, s: score(a, q), acc: access(a, user, mode) }))
      .map((x) => ({ ...x, s: x.acc.other && !/\b(portal|customer'?s?)\b/i.test(raw) ? x.s * 0.5 : x.s })) // staff: portal help only when they ask about the portal
      .filter((x) => !(isCustomer(user, mode) && x.acc.why === 'staff' && x.s < 0.9)) // a customer is never shown staff topics as suggestions
      .sort((x, y) => y.s - x.s);
    const top = ranked[0];
    if (!top || top.s < 0.42) {
      return out({ status: 'no_match', answer: `${NOT_FOUND_LEAD[lang.code] ? NOT_FOUND_LEAD[lang.code] + ' ' : ''}I could not find an answer to that. Try other words, pick one of these, or create a support ticket and a person will help.`, steps: [],
        suggestions: ranked.filter((x) => x.acc.ok && x.s > 0.15).slice(0, 4).map((x) => ({ id: x.a.id, q: x.a.q })).concat(ranked.length ? [] : []), offer_ticket: true });
    }
    // two (or more) answers fit about as well, or one word that fits several: ask which one is meant (a guess would be wrong half the time)
    const close = ranked.filter((x) => x.acc.ok && x.a.id !== top.a.id && x.s >= Math.max(0.42, top.s - 0.05));
    const oneWord = q.toks.length === 1 && !q.module;
    if (top.acc.ok && close.length && (top.s < 0.62 || oneWord) && !(last && prev)) {
      const opts = [top].concat(close).slice(0, 4).map((x) => ({ id: x.a.id, q: x.a.q }));
      return out({ status: 'clarify', answer: 'Which of these do you mean?', steps: [], suggestions: opts, options: opts, offer_ticket: false, spoken: 'Which of these do you mean? ' + opts.map((o) => o.q).join(' Or: ') });
    }
    if (!top.acc.ok) return out(restricted(top.a, top.acc, user));
    const r = render(top.a, user, mode, context, q, articles);
    const alts = ranked.slice(1).filter((x) => x.acc.ok && x.s >= Math.max(0.42, top.s - 0.12)).slice(0, 3).map((x) => ({ id: x.a.id, q: x.a.q }));
    return out({ ...r, confidence: Math.min(1, Math.round(top.s * 100) / 100), also: alts });
  });
}

function restricted(a, acc, user) {
  const who = acc.why === 'staff' ? 'That part of RRE Tally is used by the company\'s staff, not in the customer portal. Contact the company if you need it.'
    : acc.why === 'module' ? `Your account does not include ${MODULE_WORDS[acc.module] || acc.module}. Ask your administrator to give you access.`
      : acc.why === 'admin' ? 'This is done by an administrator (Owner). Ask your administrator to do it, or to change your role.'
        : `Your role (${acc.role || (user && user.role) || 'your role'}) cannot ${PERM_WORDS[acc.perm] || 'do this'}. Ask your administrator.`;
  return { status: 'restricted', article: { id: a.id, title: a.q, category: a.category }, answer: who, steps: [], related: [], open: null, offer_ticket: false };
}

function render(a, user, mode, context, q, articles = BASE) {
  const customer = isCustomer(user, mode);
  // the screen to open: only one this person may open (a customer: portal pages; staff: staff screens)
  let open = null;
  if (a.open && access(a, user, mode).ok) {
    if (a.open.portal && customer) open = { portal: a.open.portal };
    else if (!customer && a.open.goto) open = { goto: a.open.goto };
    else if (!customer && a.open.fn && OPEN_FUNCTIONS.includes(a.open.fn)) open = { fn: a.open.fn, arg: a.open.arg };
  }
  const causes = a.causes ? { confirmed_if: a.causes.confirmed_if || [], possible: a.causes.possible || [], note: 'Confirmed causes apply only when you see that exact message; the others are possible causes to check.' } : undefined;
  // a quoted message that matches a confirmed cause
  let matched = null;
  if (a.causes && q && q.errorish) matched = (a.causes.confirmed_if || []).find((c) => { const m = /"([^"]{6,})"/.exec(c); return m && q.text.includes(normText(m[1]).split(' ').slice(0, 3).join(' ')); }) || null;
  const related = (a.related || []).map((id) => articles.find((x) => x.id === id)).filter((x) => x && access(x, user, mode).ok && !(customer && x.who !== 'customer' && x.who !== 'all')).map((x) => ({ id: x.id, q: x.q }));
  const where = open ? (open.goto ? `Go To (Alt+G) > ${open.goto}` : open.portal ? `Customer portal > ${PORTAL_PAGE[open.portal] || open.portal}` : FN_WHERE[open.fn] || null) : null;
  const requires = a.who === 'admin' ? 'Administrators only.' : a.perm ? `Needs a role that may ${PERM_WORDS[a.perm] || a.perm}.` : null;
  return { status: 'answer', article: { id: a.id, title: a.q, category: a.category, module: a.module, module_label: (MODULES[a.module] || {}).label || a.module, updated: a.updated, source: a.source || (a.prebuilt ? 'prebuilt' : 'built-in'), n: a.n || null },
    answer: a.a, steps: a.steps || [], where, requires, causes, likely_cause: matched, open, related, offer_ticket: /Troubleshooting/.test(a.category) || !!a.causes };
}

/** questions to offer: about the screen the person is on first, then the common ones they may use */
function suggestions(user, mode, context = {}, company = '') {
  const articles = listFor(company);
  const module = moduleOfView(context && context.view) || (isCustomer(user, mode) ? 'portal' : null);
  const ok = articles.filter((a) => access(a, user, mode).ok && !(access(a, user, mode).other));
  const here = module ? ok.filter((a) => a.module === module) : [];
  const common = ['sales-invoice', 'led-create', 'imp-upload', 'db-missing', 'pl-view', 'gst-not-calculating', 'login-reset', 'users-manage', 'portal-invoices', 'portal-track', 'portal-orders'];
  const pick = here.concat(common.map((id) => ok.find((a) => a.id === id)).filter(Boolean), ok);
  return [...new Map(pick.map((a) => [a.id, { id: a.id, q: a.q }])).values()].slice(0, 6);
}

/** the FAQ list for this person: categories in order, articles they may use */
function faqList(user, mode, { q = '', category = '' } = {}, company = '') {
  const articles = listFor(company);
  const ok = articles.filter((a) => access(a, user, mode).ok && !(isCustomer(user, mode) && a.who !== 'customer' && a.who !== 'all'));
  let list = ok;
  if (category) list = list.filter((a) => a.category === category);
  if (q && q.trim()) { const qq = { text: normText(q), toks: tokens(q), concepts: [], module: null, vague: false, errorish: ERRORISH.test(q) }; list = list.map((a) => ({ a, s: score(a, qq) })).filter((x) => x.s >= 0.3).sort((x, y) => y.s - x.s).map((x) => x.a); }
  const cats = CATEGORIES.filter((c) => ok.some((a) => a.category === c));
  return { categories: cats, items: list.map((a) => ({ id: a.id, category: a.category, q: a.q, a: a.a, steps: a.steps || [], module: (MODULES[a.module] || {}).label || a.module, related: (a.related || []).map((id) => ok.find((x) => x.id === id)).filter(Boolean).map((x) => ({ id: x.id, q: x.q })), updated: a.updated, source: a.source || 'built-in' })) };
}
const article = (id, user, mode, company = '') => { const articles = listFor(company); const a = articles.find((x) => x.id === id); if (!a) return null; const acc = access(a, user, mode); return acc.ok ? render(a, user, mode, {}, null, articles) : restricted(a, acc, user); };
/**
 * Is this text a HOW-TO / WHY / ERROR question (for the voice assistant to hand it over)? "What is my balance", "where is my order",
 * "how much do I owe" are questions about data: the voice assistant answers those itself.
 */
const HOW_WHY = /\b(how (do|can|to|should|would|could) (i|we|you|one)?|how to|why (is|are|does|do|did|can'?t|won'?t|isn'?t|doesn'?t|am)|help me|explain|guide me|steps? (to|for)|not working|doesn'?t work|error|problem with|issue with|failed|failing|unable to|i can'?t|i cannot|comment (faire|créer|puis)|pourquoi|wie (kann|erstelle|mache)|warum|cómo (puedo|creo|hago)|por qué|kaise|kyon|kyun|eppadi)\b|எப்படி|ஏன்|कैसे|क्यों|ఎలా|ఎందుకు|എങ്ങനെ|എന്തുകൊണ്ട്|ಹೇಗೆ|ಏಕೆ|কিভাবে|কেন|कसे|કેવી રીતે|ਕਿਵੇਂ|کیسے|کیوں|كيف|لماذا|怎么|如何|为什么|どうやって|なぜ|어떻게|왜/i;
const isHelpQuestion = (text) => HOW_WHY.test(String(text || '')) && !/\b(how much|how many)\b/i.test(String(text || ''));

module.exports = { ask, suggestions, faqList, article, setFaqs, isHelpQuestion, access, normText, tokens, sameWord, languageOf, articles: (company) => listFor(company), loaded: (company) => sets.has(String(company == null ? '' : company)), _cache: cache };
