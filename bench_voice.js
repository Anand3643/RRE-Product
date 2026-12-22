process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Voice assistant benchmark: recognition accuracy, latency and answer correctness, on throw-away books.
 *   node bench_voice.js [--label before] [--model small|base|tiny] [--skip-audio] [--skip-answers]
 *
 * Audio: English commands spoken by the Windows voices (clean, slow, fast, with added noise), plus the recorded Hindi / Tamil
 * clips and mixed-language clips in test_fixtures/speech. Synthetic voices are NOT a substitute for real speakers: the numbers
 * compare one version of the program with another on the same audio; they are not the accuracy a person will get.
 * Results are written to the system temp folder (the path is printed).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; };
const flag = (n) => process.argv.includes('--' + n);
const LABEL = arg('label', 'run'), MODEL = arg('model', 'small');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_bench_'));
process.env.RRE_DATA_ROOT = path.join(tmp, 'data');
delete process.env.RRE_STT_ENDPOINT; delete process.env.OPENAI_API_KEY;
// only the model being measured is visible to the program
const modelRoot = path.join(os.tmpdir(), 'rre_bench_models_' + MODEL);
const modelLink = path.join(modelRoot, 'Xenova', 'whisper-' + MODEL);
if (!fs.existsSync(modelLink)) { fs.mkdirSync(path.dirname(modelLink), { recursive: true }); fs.symlinkSync(path.join(__dirname, 'models', 'Xenova', 'whisper-' + MODEL), modelLink, 'junction'); }
process.env.RRE_MODEL_DIR = modelRoot;

const { startServer } = require('./server');
const db = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');
const asr = require('./core/voice/asr');
const extract = require('./core/voice/extract');

// ------------------------------------------------------------------ test sentences
// [id, sentence spoken, accounting terms that must survive, numbers that must survive]
const ENGLISH = [
  ['today_sales', 'What are today\'s sales?', ['sales'], []],
  ['month_purchases', 'Show this month\'s purchases.', ['purchases'], []],
  ['cash', 'How much cash is available?', ['cash'], []],
  ['owes', 'Who owes money to this company?', ['owes'], []],
  ['profit', 'What is the current profit?', ['profit'], []],
  ['pending', 'Which customers have pending payments?', ['customers', 'pending', 'payments'], []],
  ['last5', 'Show the last five sales vouchers.', ['sales', 'vouchers'], [5]],
  ['bank_bal', 'What is the closing balance of Axis Bank?', ['closing balance', 'axis bank'], []],
  ['gst_calc', 'Calculate GST at 18 percent on 25000 rupees.', ['gst'], [18, 25000]],
  ['receipt', 'Received 45000 rupees from Kumar Traders in cash.', ['received', 'cash'], [45000]],
  ['payment', 'Paid 12500 rupees to Sri Murugan Stores by bank.', ['paid', 'bank'], [12500]],
  ['sales_entry', 'Create a sales invoice for Kumar Traders for 2 lakh 50 thousand plus 18 percent GST.', ['sales invoice', 'gst'], [250000, 18]],
  ['crore', 'Record purchase from Sri Murugan Stores for 1 crore 20 lakh.', ['purchase'], [12000000]],
  ['decimal', 'Paid 1234.50 rupees for electricity charges.', ['paid', 'electricity'], [1234.5]],
  ['journal', 'Journal debit rent credit cash 8000.', ['journal', 'debit', 'credit', 'rent', 'cash'], [8000]],
  ['ledger', 'Open the ledger of Kumar Traders.', ['ledger'], []],
  ['balance_sheet', 'Open the balance sheet.', ['balance sheet'], []],
  ['stock', 'How much stock is available?', ['stock'], []],
  ['igst', 'What is my IGST liability this month?', ['igst', 'liability'], []],
  ['long', 'Please show me the total sales for this financial year and also tell me which customers have not yet paid their bills.', ['sales', 'financial year', 'customers', 'bills'], []]
];
const VARIANTS = [
  { id: 'clean', voice: 'Zira', rate: 0, noise: null },
  { id: 'clean_gb', voice: 'Hazel', rate: 0, noise: null },
  { id: 'slow', voice: 'Zira', rate: -3, noise: null, only: ['receipt', 'sales_entry', 'crore', 'journal', 'bank_bal'] },
  { id: 'fast', voice: 'Zira', rate: 4, noise: null, only: ['receipt', 'sales_entry', 'crore', 'journal', 'bank_bal'] },
  { id: 'noise15dB', voice: 'Zira', rate: 0, noise: 15, only: ['today_sales', 'receipt', 'sales_entry', 'bank_bal', 'pending', 'gst_calc'] },
  { id: 'noise5dB', voice: 'Zira', rate: 0, noise: 5, only: ['today_sales', 'receipt', 'sales_entry', 'bank_bal', 'pending', 'gst_calc'] }
];

// ------------------------------------------------------------------ audio
const audioDir = path.join(os.tmpdir(), 'rre_bench_audio_v1');
function synthesise() {
  fs.mkdirSync(audioDir, { recursive: true });
  const jobs = [];
  for (const v of VARIANTS) for (const [id, text] of ENGLISH) {
    if (v.only && !v.only.includes(id)) continue;
    const file = path.join(audioDir, `${v.id}__${id}.wav`);
    if (!fs.existsSync(file)) jobs.push({ file, text, voice: v.voice, rate: v.rate });
  }
  if (jobs.length) {
    const jf = path.join(audioDir, 'jobs.json'), ps = path.join(audioDir, 'say.ps1');
    fs.writeFileSync(jf, JSON.stringify(jobs));
    fs.writeFileSync(ps, `param($jobs)
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
foreach ($j in (Get-Content -Raw -Encoding UTF8 $jobs | ConvertFrom-Json)) {
  $v = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Name -like "*$($j.voice)*" } | Select-Object -First 1
  if ($v) { $s.SelectVoice($v.VoiceInfo.Name) }
  $s.Rate = [int]$j.rate
  $s.SetOutputToWaveFile($j.file, $fmt)
  $s.Speak($j.text)
  $s.SetOutputToNull()
}
`);
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps, jf], { stdio: 'inherit' });
  }
}
function wav16(samples) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return b;
}
/** white noise at the given signal-to-noise ratio, from a fixed seed so every run hears the same audio */
function addNoise(buf, snrDb) {
  const s = asr.decodeAudio(buf, 'audio/wav').samples;
  let p = 0, n = 0; for (const x of s) if (Math.abs(x) > 0.01) { p += x * x; n++; }
  const rms = Math.sqrt(p / Math.max(1, n)), sigma = rms / Math.pow(10, snrDb / 20);
  let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  return wav16(Float32Array.from(s, (x) => x + sigma * Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd())));
}

// ------------------------------------------------------------------ scoring
const normWords = (s) => String(s).toLowerCase().normalize('NFKC').replace(/(\d),(?=\d)/g, '$1').replace(/₹\s*([\d.]+)/g, '$1 rupees').replace(/%/g, ' percent').replace(/(\d)\.(?=\d)/g, '$1·').replace(/['’]/g, '').replace(/[^\p{L}\p{M}\p{N}·]+/gu, ' ').trim().split(' ').filter(Boolean);
function edits(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { let diag = prev[0]; prev[0] = i; for (let j = 1; j <= b.length; j++) { const t = prev[j]; prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1)); diag = t; } }
  return prev[b.length];
}
/** every number the program's own reader finds in the words (amounts, rates, counts, lakh / crore) */
function numbersIn(text) {
  const t = String(text).replace(/(\d),(?=\d)/g, '$1');
  const out = new Set((extract.parseMoney(t) || []).map((m) => m.value));
  for (const m of t.matchAll(/\d+(?:\.\d+)?/g)) out.add(Number(m[0]));
  if (/\bfive\b/i.test(t)) out.add(5);
  return out;
}

// ------------------------------------------------------------------ server, books, requests
let base, token;
function req(method, p, body, type) {
  return new Promise((resolve, reject) => {
    const data = body ? (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))) : null;
    const r = http.request(base + p, { method, headers: { Authorization: 'Bearer ' + token, 'X-RRE-Client': 'bench', ...(data ? { 'Content-Type': type || 'application/json', 'Content-Length': data.length } : {}) } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json: j }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const D = async (m, p, b) => { const r = await req(m, p, b); if (!r.json || r.json.success === false) throw new Error(`${m} ${p}: ${r.status} ${r.json && r.json.error}`); return r.json.data !== undefined ? r.json.data : r.json; };

const pad = (n) => String(n).padStart(2, '0');
const NOW = new Date();
const TODAY = `${NOW.getFullYear()}-${pad(NOW.getMonth() + 1)}-${pad(NOW.getDate())}`;
const FY0 = NOW.getMonth() >= 3 ? NOW.getFullYear() : NOW.getFullYear() - 1;
const dayOfMonth = (d) => `${NOW.getFullYear()}-${pad(NOW.getMonth() + 1)}-${pad(Math.min(d, NOW.getDate()))}`;
const prevMonth = (() => { const d = new Date(NOW.getFullYear(), NOW.getMonth() - 1, 10); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-10`; })();

async function seed() {
  await db.resetCleanCompany({ backup: false, fresh: true });
  await db.run("UPDATE company_info SET state = 'Tamil Nadu', state_code = '33', financial_year_from = ?, books_beginning_from = ?, country_code = 'IN'", [`${FY0}-04-01`, `${FY0}-04-01`]);
  await db.run("INSERT INTO godowns (name, location) VALUES ('Main Location', 'Primary Godown')").catch(() => {});
  let groups = await D('GET', '/api/masters/groups'), ledgers = await D('GET', '/api/masters/ledgers');
  const L = async (name, group, opening = 0, type = 'Dr') => {
    let l = ledgers.find((x) => x.name === name);
    if (!l) { await D('POST', '/api/masters/ledgers', { name, group_id: groups.find((g) => g.name === group).id, opening_balance: opening, opening_balance_type: type }); ledgers = await D('GET', '/api/masters/ledgers'); l = ledgers.find((x) => x.name === name); }
    return l;
  };
  const cash = ledgers.find((l) => l.group_name === 'Cash-in-hand') || await L('Cash', 'Cash-in-hand');
  const axis = await L('Axis Bank', 'Bank Accounts', 100000, 'Dr');
  const sales = await L('Sales Account', 'Sales Accounts', 0, 'Cr'), purch = await L('Purchase Account', 'Purchase Accounts');
  const kumar = await L('Kumar Traders', 'Sundry Debtors'), murugan = await L('Sri Murugan Stores', 'Sundry Creditors', 0, 'Cr');
  const rent = await L('Office Rent', 'Indirect Expenses'), capital = await L('Capital', 'Capital Account', 0, 'Cr');
  const V = (type, date, lines, extra = {}) => D('POST', '/api/vouchers', { voucher_type: type, date, ...extra, entries: lines.map(([l, dr, cr]) => ({ ledger_id: l.id, debit_amount: dr || 0, credit_amount: cr || 0, particulars: l.name })) });
  await V('Receipt', prevMonth, [[cash, 200000, 0], [capital, 0, 200000]]);
  await V('Sales', prevMonth, [[cash, 30000, 0], [sales, 0, 30000]]);
  await V('Sales', TODAY, [[cash, 25000, 0], [sales, 0, 25000]]);
  await V('Sales', TODAY, [[kumar, 20000, 0], [sales, 0, 20000]], { party_ledger_id: kumar.id, bill_allocations: [{ ledger_id: kumar.id, bill_type: 'New Ref', bill_ref: 'K1', amount: 20000, due_date: dayOfMonth(1) }] });
  await V('Purchase', TODAY, [[purch, 18000, 0], [murugan, 0, 18000]], { party_ledger_id: murugan.id, bill_allocations: [{ ledger_id: murugan.id, bill_type: 'New Ref', bill_ref: 'M1', amount: 18000 }] });
  await V('Payment', TODAY, [[rent, 7000, 0], [cash, 0, 7000]]);
  await V('Receipt', TODAY, [[axis, 5000, 0], [kumar, 0, 5000]], { party_ledger_id: kumar.id, bill_allocations: [{ ledger_id: kumar.id, bill_type: 'Agst Ref', bill_ref: 'K1', amount: 5000 }] });
}
/** by hand from the vouchers above: today's sales 45,000 (2); purchases 18,000; cash 248,000; Axis Bank 105,000; Kumar owes 15,000; profit this month = 45,000 - 18,000 - 7,000 = 20,000 */
const money = (n) => new RegExp(n.toLocaleString('en-IN').replace(/,/g, ',?'));
const QUESTIONS = [
  ['en', 'What are today\'s sales?', money(45000)],
  ['en', 'Show this month\'s purchases.', money(18000)],
  ['en', 'How much cash is available?', money(248000)],
  ['en', 'Who owes money to this company?', /Kumar[\s\S]*15,000|15,000[\s\S]*Kumar/],
  ['en', 'What is the current profit?', money(20000)],
  ['en', 'Which customers have pending payments?', /Kumar[\s\S]*15,000|15,000[\s\S]*Kumar/],
  ['en', 'Show the last five sales vouchers.', /25,000[\s\S]*30,000|30,000[\s\S]*25,000/],
  ['en', 'What is the closing balance of Axis Bank?', money(105000)],
  ['en', 'Calculate GST at 18 percent on 25000 rupees.', /4,500/],
  ['en', 'What is the balance of Kumar Traders?', money(15000)],
  ['en', 'How much do we owe Sri Murugan Stores?', money(18000)],
  ['ta', 'இந்த மாதம் எவ்வளவு sales வந்திருக்கு?', money(45000)],
  ['ta', 'இன்றைய விற்பனை எவ்வளவு?', money(45000)],
  ['ta', 'கையில் எவ்வளவு பணம் இருக்கு?', money(248000)],
  ['tanglish', 'Indha month sales evlo?', money(45000)],
  ['tanglish', 'Axis bank balance evlo irukku?', money(105000)],
  ['tanglish', 'Yaar yaar payment pending vechirukanga?', /Kumar/],
  ['hi', 'आज की बिक्री कितनी है?', money(45000)],
  ['hi', 'इस महीने की खरीद कितनी है?', money(18000)],
  ['hinglish', 'Cash kitna hai?', money(248000)],
  ['hinglish', 'Is mahine ka profit kitna hai?', money(20000)],
  // must NOT answer with a figure: there is no such account
  ['en', 'What is the closing balance of Zenith Bank?', null]
];

/** phrasings the code was not written against: reported separately, to show how far the above carries over */
const UNSEEN = [
  ['en', 'Cash in hand right now?', money(248000)],
  ['en', 'Tell me the Axis Bank balance', money(105000)],
  ['en', 'What does Kumar Traders owe us?', money(15000)],
  ['en', 'Total bank balance', money(105000)],
  ['en', 'Give me the latest three purchase vouchers', /18,000/],
  ['en', 'Work out 5 percent GST on 8400', /420/],
  ['en', 'How much did we sell today?', money(45000)],
  ['en', 'Do any customers still have to pay us?', /Kumar/],
  ['en', 'Are we making a profit this month?', money(20000)],
  ['en', 'How much money is in the bank?', money(105000)],
  ['ta', 'ஆக்சிஸ் வங்கி இருப்பு என்ன?', money(105000)],
  ['ta', 'யார் நமக்கு பணம் தர வேண்டும்?', /Kumar/],
  ['tanglish', 'Kumar Traders evlo tharanum?', money(15000)],
  ['tanglish', 'Innaiku sales evlo aachu?', money(45000)],
  ['hinglish', 'Bank mein kitna paisa hai?', money(105000)],
  ['hinglish', 'Kumar Traders ka balance batao', money(15000)],
  ['en', 'What is the balance of Ravi Enterprises?', null],
  ['en', 'How much cash did Zenith Stores pay?', null]
];

async function main() {
  await db.initDb(); await runMigrations();
  const srv = await startServer(12900 + Math.floor(Math.random() * 90), '127.0.0.1');
  base = `http://${srv.host}:${srv.port}`;
  token = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  const result = { label: LABEL, model: MODEL, when: new Date().toISOString() };
  await seed();

  if (!flag('skip-answers')) {
    console.log('\n=== Answers from the books (typed words, no audio) ===');
    result.answers = [];
    for (const [lang, q, want, set] of [...QUESTIONS, ...UNSEEN.map((u) => [...u, 'unseen'])]) {
      const t0 = Date.now();
      const r = await req('POST', '/api/voice/execute', { text: q });
      const ms = Date.now() - t0, d = (r.json && r.json.data) || {};
      const all = `${d.reply || ''}\n${(d.action && d.action.answer) || ''}`;
      const ok = want ? d.status === 'ok' && want.test(all) : !(d.action && d.action.type === 'answer' && /₹/.test(all));
      result.answers.push({ set: set || 'spec', lang, q, ok, ms, status: d.status, reply: d.reply, answer: d.action && d.action.answer });
      console.log(`${ok ? 'PASS' : 'FAIL'} ${String(ms).padStart(4)} ms [${lang}] ${q}${ok ? '' : `  -> ${d.status}: ${String(all).replace(/\s+/g, ' ').slice(0, 110)}`}`);
    }
    for (const s of ['spec', 'unseen']) { const l = result.answers.filter((a) => a.set === s); console.log(`Correct (${s}): ${l.filter((a) => a.ok).length}/${l.length}, median ${l.map((a) => a.ms).sort((a, b) => a - b)[Math.floor(l.length / 2)]} ms`); }
  }

  if (!flag('skip-audio')) {
    synthesise();
    console.log(`\n=== Recognition, on-device model "${MODEL}" (free memory ${Math.round(os.freemem() / 1048576)} MB) ===`);
    const clips = [];
    for (const v of VARIANTS) for (const [id, text, terms, nums] of ENGLISH) {
      if (v.only && !v.only.includes(id)) continue;
      let buf = fs.readFileSync(path.join(audioDir, `${v.id}__${id}.wav`));
      if (v.noise != null) buf = addNoise(buf, v.noise);
      clips.push({ set: v.id, id, lang: 'en', ref: text, terms, nums, buf });
    }
    const FX = path.join(__dirname, 'test_fixtures', 'speech');
    for (const m of JSON.parse(fs.readFileSync(path.join(FX, 'manifest.json'), 'utf8'))) if (['hi', 'ta'].includes(m.lang)) clips.push({ set: 'human_' + m.lang, id: m.file, lang: m.lang, ref: m.reference, terms: [], nums: [], buf: fs.readFileSync(path.join(FX, m.file)) });

    const silence = wav16(new Float32Array(16000));
    let t0 = Date.now();
    const first = await req('POST', '/api/voice/transcribe?provider=local', clips[0].buf, 'audio/wav');
    result.cold_start_ms = Date.now() - t0;
    if (!first.json || !first.json.success) throw new Error('Recognition failed: ' + (first.json && first.json.error));
    console.log(`First request (engine and model loading included): ${result.cold_start_ms} ms`);
    void silence;

    result.clips = [];
    for (const c of clips) {
      t0 = Date.now();
      const r = await req('POST', '/api/voice/transcribe?provider=local', c.buf, 'audio/wav');
      const ms = Date.now() - t0;
      if (!r.json || !r.json.success) { console.log(`ERR  ${c.set}/${c.id}: ${r.json && r.json.error}`); result.clips.push({ set: c.set, id: c.id, error: true, ms }); continue; }
      const heard = r.json.data.text || '';
      const flagged = !!r.json.data.check_amount;
      const rw = normWords(c.ref), hw = normWords(heard);
      const low = ' ' + hw.join(' ') + ' ';
      const termHit = c.terms.filter((t) => low.includes(' ' + normWords(t).join(' ')));
      const got = numbersIn(heard), numHit = c.nums.filter((n) => got.has(n));
      const row = { set: c.set, id: c.id, ms, seconds: r.json.data.seconds, lang: r.json.data.language, lang_ok: r.json.data.language === c.lang, words: rw.length, errors: edits(rw, hw), terms: c.terms.length, terms_ok: termHit.length, nums: c.nums.length, nums_ok: numHit.length, confidence: r.json.data.confidence != null ? r.json.data.confidence : null, flagged, heard, ref: c.ref };
      result.clips.push(row);
      console.log(`${String(ms).padStart(6)} ms  ${c.set}/${c.id}  errors ${row.errors}/${row.words}  "${heard}"`);
    }
    const summarise = (rows) => {
      const ok = rows.filter((r) => !r.error), sum = (k) => ok.reduce((t, r) => t + r[k], 0);
      const times = ok.map((r) => r.ms).sort((a, b) => a - b);
      return { clips: rows.length, failed: rows.length - ok.length, wer_pct: +(100 * sum('errors') / Math.max(1, sum('words'))).toFixed(1), terms_pct: sum('terms') ? +(100 * sum('terms_ok') / sum('terms')).toFixed(1) : null, numbers_pct: sum('nums') ? +(100 * sum('nums_ok') / sum('nums')).toFixed(1) : null, language_ok: `${ok.filter((r) => r.lang_ok).length}/${ok.length}`, median_ms: times[Math.floor(times.length / 2)] || null, max_ms: times[times.length - 1] || null };
    };
    result.summary = {};
    for (const s of [...new Set(result.clips.map((r) => r.set))]) result.summary[s] = summarise(result.clips.filter((r) => r.set === s));
    result.summary.english_all = summarise(result.clips.filter((r) => !/^human_/.test(r.set)));
    console.table(result.summary);
  }

  asr.stopWorker();
  const out = path.join(os.tmpdir(), `rre_bench_${LABEL}_${MODEL}.json`);
  fs.writeFileSync(out, JSON.stringify(result, null, 1));
  console.log('Written', out);
  process.exit(0);
}
main().catch((e) => { console.error('FATAL', e); asr.stopWorker(); process.exit(1); });
