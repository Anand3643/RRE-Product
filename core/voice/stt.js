/**
 * RRE Tally — multilingual voice: speech-to-text providers.
 *
 * Understanding a command (nlu.js) does not depend on how the speech was turned into text. This file is the only place audio is
 * handled, and it is deliberately conservative:
 *   - the app is offline by default: no provider is active until the Owner configures one;
 *   - audio is only sent to an external service if the Owner configured that service AND the person using the microphone has
 *     given consent for it; consent is recorded and can be withdrawn;
 *   - audio is processed in memory and never written to disk or the database; only size, provider and language are logged;
 *   - the languages a provider can recognise are the provider's, not ours; we never claim more than it documents.
 */
const http = require('http');
const https = require('https');
const { URL } = require('url');
const { registry } = require('./lexicon');

const MAX_AUDIO_BYTES = 8 * 1024 * 1024;

// Whisper-style APIs report the language as an English name; map to our codes (extend via lexicon registry names too)
const NAME_TO_CODE = { english: 'en', tamil: 'ta', hindi: 'hi', telugu: 'te', malayalam: 'ml', kannada: 'kn', bengali: 'bn', marathi: 'mr', gujarati: 'gu', punjabi: 'pa', urdu: 'ur', arabic: 'ar', french: 'fr', german: 'de', spanish: 'es', chinese: 'zh', japanese: 'ja', korean: 'ko' };

/**
 * The online service. RRE_STT_PROVIDER=openai (or only an OpenAI key) uses OpenAI's transcription API: endpoint and model are filled
 * in (gpt-4o-transcribe; RRE_STT_MODEL=whisper-1 or gpt-4o-mini-transcribe to change). Any other Whisper-compatible service:
 * RRE_STT_ENDPOINT (+ RRE_STT_KEY, RRE_STT_MODEL). The key stays on the server; the browser never sees it.
 */
function cloudConfig() {
  const openai = (process.env.RRE_STT_PROVIDER || '').toLowerCase() === 'openai' || (!process.env.RRE_STT_ENDPOINT && !!process.env.OPENAI_API_KEY && (process.env.RRE_STT_PROVIDER || '') !== 'none');
  const endpoint = process.env.RRE_STT_ENDPOINT || (openai ? 'https://api.openai.com/v1/audio/transcriptions' : '');
  if (!endpoint) return null;
  let u;
  try { u = new URL(endpoint); } catch (e) { return { error: 'RRE_STT_ENDPOINT is not a valid URL.' }; }
  const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) return { error: 'The transcription endpoint must use https (plain http is allowed only for this computer).' };
  const key = process.env.RRE_STT_KEY || (openai ? process.env.OPENAI_API_KEY || '' : '');
  if (openai && !key) return { error: 'OpenAI is chosen for speech recognition but no key is set: add OPENAI_API_KEY (or RRE_STT_KEY) to .env on the server.' };
  return { url: u, host: u.host, key, model: process.env.RRE_STT_MODEL || (openai ? 'gpt-4o-transcribe' : 'whisper-1'), loopback, provider: openai ? 'openai' : 'custom' };
}

/** What the user can actually use right now, and what each option involves. Nothing here is a promise about accuracy. */
function describeProviders({ local } = {}) {
  const cloud = cloudConfig();
  return [
    { id: 'typed', name: 'Typed / pasted text', available: true, offline: true, sends_audio: false, auto_language: true, languages: 'every language the assistant understands (see "understands")',
      note: 'Always available. Use it when no microphone provider is set up.' },
    { id: 'browser', name: 'Browser speech recognition', available: null, offline: false, sends_audio: true, auto_language: false, languages: 'chosen by the browser vendor; one language at a time',
      note: 'Only works in a normal browser (Chrome, Edge). Audio goes to the browser vendor\'s online service, so it needs your consent. It does not detect the language by itself, and it does not work inside the desktop app.' },
    { id: 'cloud', name: cloud && cloud.provider === 'openai' ? `OpenAI speech recognition (${cloud.model})` : 'Online transcription service (Whisper-compatible)', model: cloud && !cloud.error ? cloud.model : null, available: !!(cloud && !cloud.error), offline: false, sends_audio: true, auto_language: true, languages: 'defined by the service you configured (Whisper-class models cover about 99 languages with automatic detection; accuracy varies a lot by language)',
      endpoint_host: cloud && !cloud.error ? cloud.host : null, note: cloud ? (cloud.error || 'Configured by the Owner. Audio is sent to this service only after you consent.') : 'Not configured. The Owner adds OPENAI_API_KEY to the .env file on the server computer (or RRE_STT_ENDPOINT + RRE_STT_KEY for another Whisper-compatible service) and restarts.' },
    { id: 'local', name: 'On-device speech model (Whisper)', available: !!(local && local.active), offline: true, sends_audio: false, auto_language: true,
      languages: 'about 99 languages with automatic detection; accuracy depends on the model size and the language (see each model\'s quality note)',
      model: local && local.active ? local.active : null,
      note: local && local.active ? 'Runs on this computer. Audio never leaves it and no account or key is needed.' : 'Not installed yet. The Owner can install a model once (it is downloaded from huggingface.co); after that it works fully offline.' }
  ];
}

function languageList() {
  return Object.entries(registry.languages).map(([code, d]) => ({ code, name: d.name, native: d.native, tts_locale: d.tts, stt_locale: d.stt, custom: !!d.custom }));
}

function multipart(fields, file) {
  const boundary = '----rre' + Math.random().toString(16).slice(2);
  const parts = [];
  for (const [k, v] of (Array.isArray(fields) ? fields : Object.entries(fields))) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`));
  parts.push(file.data); parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${boundary}` };
}

/** words the recogniser should expect (accounting terms; ledger names only if the Owner allowed sending them) */
const VOCAB = 'GST, CGST, SGST, IGST, VAT, ledger, voucher, Day Book, Trial Balance, Balance Sheet, Profit and Loss, contra, journal, receipt, payment, sales invoice, purchase bill, credit note, debit note, outstanding, receivables, payables, stock item, godown, quotation, lakh, crore, rupees';

/** a 0..1 confidence from what the service returns: token log-probabilities (gpt-4o models) or segment averages (whisper-1) */
function confidenceOf(j) {
  if (Array.isArray(j.logprobs) && j.logprobs.length) { const ps = j.logprobs.map((t) => Math.exp(Number(t.logprob) || 0)); return Math.round((ps.reduce((a, b) => a + b, 0) / ps.length) * 100) / 100; }
  if (Array.isArray(j.segments) && j.segments.length) {
    const ps = j.segments.map((sg) => Math.exp(Number(sg.avg_logprob) || 0) * (1 - Math.min(1, Number(sg.no_speech_prob) || 0)));
    return Math.round((ps.reduce((a, b) => a + b, 0) / ps.length) * 100) / 100;
  }
  return null;
}
const CODE_TO_ISO = { en: 'en', ta: 'ta', hi: 'hi', te: 'te', ml: 'ml', kn: 'kn', bn: 'bn', mr: 'mr', gu: 'gu', pa: 'pa', ur: 'ur', ar: 'ar', fr: 'fr', de: 'de', es: 'es', zh: 'zh', ja: 'ja', ko: 'ko' };

/**
 * Sends audio to the configured service. The caller has already checked the user's consent. Returns { text, language, confidence }.
 * opts.language: the language the person chose (ISO code) - helps a lot with Indian languages; none = the service detects it.
 * opts.names: ledger / party names to expect (only when the Owner allowed it: RRE_STT_SEND_NAMES=1).
 */
function transcribeCloud(audio, mime, opts = {}) {
  const cfg = cloudConfig();
  if (!cfg) { const e = new Error('Online transcription is not configured on this computer.'); e.status = 409; throw e; }
  if (cfg.error) { const e = new Error(cfg.error); e.status = 409; throw e; }
  if (!audio || !audio.length) { const e = new Error('No audio was received.'); e.status = 400; throw e; }
  if (audio.length > MAX_AUDIO_BYTES) { const e = new Error('That recording is too long. Please keep it under about a minute.'); e.status = 413; throw e; }
  const ext = /ogg/.test(mime) ? 'ogg' : /mp4|m4a/.test(mime) ? 'm4a' : /wav/.test(mime) ? 'wav' : 'webm';
  const gpt4o = /^gpt-4o/.test(cfg.model);
  const fields = [['model', cfg.model], ['response_format', gpt4o ? 'json' : 'verbose_json']];
  if (gpt4o) fields.push(['include[]', 'logprobs']);
  if (opts.language && CODE_TO_ISO[opts.language]) fields.push(['language', CODE_TO_ISO[opts.language]]);
  const names = Array.isArray(opts.names) ? opts.names.filter(Boolean).slice(0, 60).join(', ') : '';
  fields.push(['prompt', (VOCAB + (names ? '. Names: ' + names : '')).slice(0, 900)]);
  const m = multipart(fields, { name: `speech.${ext}`, type: mime || 'audio/webm', data: audio });
  return new Promise((resolve, reject) => {
    const lib = cfg.url.protocol === 'https:' ? https : http;
    const req = lib.request(cfg.url, { method: 'POST', timeout: 60000, headers: { 'Content-Type': m.type, 'Content-Length': m.body.length, ...(cfg.key ? { Authorization: 'Bearer ' + cfg.key } : {}) } }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; if (b.length > 1e6) req.destroy(); });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          let detail = ''; try { detail = (JSON.parse(b).error || {}).message || ''; } catch (err) { /* not JSON */ }
          const msg = res.statusCode === 401 ? 'The speech service refused the API key. Check OPENAI_API_KEY / RRE_STT_KEY in .env on the server.'
            : res.statusCode === 429 ? 'The speech service says the usage limit or quota is reached. Try again in a minute, or check the account\'s billing.'
            : res.statusCode === 400 || res.statusCode === 415 ? `The speech service could not read this recording${detail ? ': ' + detail.slice(0, 160) : ''}. Please try again.`
            : res.statusCode === 413 ? 'That recording is too long for the speech service. Keep it under about a minute.'
            : `The speech service answered ${res.statusCode}${detail ? ': ' + detail.slice(0, 160) : ''}.`;
          const e = new Error(msg); e.status = 502; return reject(e);
        }
        let j; try { j = JSON.parse(b); } catch (err) { const e = new Error('The transcription service returned something unreadable.'); e.status = 502; return reject(e); }
        const lang = String(j.language || '').toLowerCase();
        resolve({ text: String(j.text || '').trim(), language: NAME_TO_CODE[lang] || (registry.languages[lang] ? lang : null), language_reported: j.language || null, confidence: confidenceOf(j), model: cfg.model });
      });
    });
    req.on('error', (err) => { const e = new Error('Could not reach the transcription service: ' + err.message); e.status = 502; reject(e); });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.write(m.body); req.end();
  });
}

module.exports = { describeProviders, languageList, transcribeCloud, cloudConfig, confidenceOf, MAX_AUDIO_BYTES };
