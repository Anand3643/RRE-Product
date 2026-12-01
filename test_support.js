process.env.RRE_LEGACY_TOKENS = '1'; // staff tokens are minted directly; customers sign in for real
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Help & Support for every signed-in user: administrators, employees (roles / module limits) and customers in the portal.
 *   answers: the common questions, workflows, the screen the person is on, spelling mistakes, other languages, voice, troubleshooting
 *   limits:  what a role / module / customer may not use is never explained step by step; private data is never given
 *   tickets: create (summary without secrets, attachment), only your own, internal notes hidden, statuses, administrators manage
 *   FAQs:    add / publish / edit a built-in / remove / restore, and the answers change at once (cache); feedback report
 *   the assistant down: a useful fallback; every "Open this screen" target exists in the application
 * Runs on a throw-away copy of the seed company.   npm run test:support
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_support_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_MODEL', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
process.env.RRE_MODEL_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_support_models_'));

const { startServer } = require('./server');
const { initDb, run, get } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');
const engine = require('./core/support/engine');
const K = require('./core/support/knowledge');

let passed = 0, failed = 0;
function assert(cond, name, detail = '') {
  if (cond) { console.log(`  ✅ [PASS] ${name}`); passed++; }
  else { console.error(`  ❌ [FAIL] ${name} ${detail ? '(' + String(detail).slice(0, 400) + ')' : ''}`); failed++; }
}
const PW = 'Support-Test-Pw-2026!', PW2 = 'Support-Test-Pw-2027!';

async function main() {
  await initDb(); await runMigrations();
  const srv = await startServer(13900 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const T = (id, u, r) => createSessionToken({ id, username: u, role: r });
  const admin = T(1, 'admin', 'Owner'), acc = T(2, 'accountant', 'Accountant'), clerk = T(3, 'dataentry', 'Data Entry'), viewer = T(5, 'viewer', 'Viewer');
  const req = (method, p, { token = admin, body } = {}) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => { const b = Buffer.concat(chunks); let json = null; try { json = JSON.parse(b.toString()); } catch (e) { /* binary */ } resolve({ status: res.statusCode, json, buf: b, headers: res.headers }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const ask = async (token, text, extra = {}, portal = false) => { const r = await req('POST', `/api/${portal ? 'portal/' : ''}support/ask`, { token, body: { text, ...extra } }); return Object.assign(r.json && r.json.data ? r.json.data : {}, { http: r.status, error: r.json && r.json.error }); };
  const idOf = (r) => (r.article ? r.article.id : null);
  const show = (r) => JSON.stringify({ s: r.status, id: idOf(r), a: String(r.answer || '').slice(0, 120), e: r.error, http: r.http });

  // customers with portal logins (as in the voice tests)
  await run("DELETE FROM users WHERE role = 'Customer'");
  const c1 = (await req('POST', '/api/inv/customers', { body: { name: 'Support Customer Alpha', state_code: '33' } })).json.data;
  const c2 = (await req('POST', '/api/inv/customers', { body: { name: 'Support Customer Beta', state_code: '33' } })).json.data;
  for (const [cid, u] of [[c1.id, 'alpha.help'], [c2.id, 'beta.help']]) await req('POST', '/api/inv/portal-users', { body: { party_id: cid, username: u, password: PW } });
  const custToken = async (u) => { const l = await req('POST', '/api/auth/login', { token: null, body: { username: u, password: PW } }); await req('POST', '/api/auth/change-password', { token: l.json.data.token, body: { current_password: PW, new_password: PW2 } }); return (await req('POST', '/api/auth/login', { token: null, body: { username: u, password: PW2 } })).json.data.token; };
  const tA = await custToken('alpha.help'), tB = await custToken('beta.help');
  assert(!!tA && !!tB, 'Two customers are signed in to the portal');

  console.log('\n--- 1. The questions people ask ---');
  const expect = [['How do I create a ledger?', 'led-create'], ['How do I create a sales invoice?', 'sales-invoice'], ['How do I upload a PDF?', 'imp-upload'], ['Why is my GST not calculating?', 'gst-not-calculating'],
    ['How do I check Profit and Loss?', 'pl-view'], ['How do I add an employee?', 'users-manage'], ['How do I create a quotation?', 'quo-create'], ['How do I check inventory?', 'inv-check'],
    ['How do I reset my password?', 'login-reset'], ['Why is my voucher not appearing in Day Book?', 'db-missing']];
  for (const [q, id] of expect) { const r = await ask(admin, q); assert(r.status === 'answer' && idOf(r) === id && r.steps.length >= 2, `"${q}" -> ${id}, with steps`, show(r)); }
  const inv = await ask(admin, 'How do I create a sales invoice?');
  assert(inv.steps.some((s) => /F8/.test(s)) && inv.steps.some((s) => /Party A\/c Name/.test(s)) && inv.steps.some((s) => /Ctrl\+A/.test(s)), 'Steps use the real names (F8, Party A/c Name, Accept with Ctrl+A)');
  assert(inv.open && inv.open.goto === 'Create Sales Voucher (Tax Invoice)', 'and offer the real screen to open', JSON.stringify(inv.open));
  const wf = await ask(acc, 'how to pay a supplier');
  assert(idOf(wf) === 'pur-payment' && wf.steps.some((s) => /F5/.test(s)), 'Accounting workflow: paying a supplier (F5 Payment)', show(wf));

  console.log('\n--- 2. Spelling mistakes, other languages, the screen you are on, follow-ups ---');
  for (const [q, id] of [['how to creat ledgr', 'led-create'], ['invocie kaise banaye', 'sales-invoice'], ['stok summery', 'inv-check'], ['pasword reset', 'login-reset'], ['p&l report', 'pl-view']]) {
    const r = await ask(admin, q); assert(idOf(r) === id, `Misspelt "${q}" -> ${id}`, show(r));
  }
  const ta = await ask(admin, 'லெட்ஜர் எப்படி உருவாக்குவது');
  assert(idOf(ta) === 'led-create' && ta.language.code === 'ta' && /படிகள்/.test(ta.language.note || ''), 'Tamil: how to create a ledger, with a Tamil lead-in', show(ta) + JSON.stringify(ta.language));
  const hi = await ask(admin, 'सेल्स इनवॉइस कैसे बनाएं');
  assert(idOf(hi) === 'sales-invoice' && hi.language.code === 'hi', 'Hindi: how to create a sales invoice', show(hi));
  const fr = await ask(admin, 'comment créer une facture');
  assert(idOf(fr) === 'sales-invoice' && fr.language.code === 'fr', 'French: how to create an invoice', show(fr));
  const ctx1 = await ask(admin, 'How do I create one?', { context: { view: 'view-chart-accounts' } });
  assert(idOf(ctx1) === 'led-create', 'On the Chart of Accounts, "How do I create one?" is a ledger', show(ctx1));
  const ctx2 = await ask(admin, 'Why is this not saving?', { context: { view: 'view-voucher' } });
  assert(idOf(ctx2) === 'vch-not-saving', 'On a voucher, "Why is this not saving?" is the voucher', show(ctx2));
  const ctx3 = await ask(admin, 'What should I do?', { context: { view: 'view-doc-import' } });
  assert(idOf(ctx3) === 'imp-upload', 'While importing, "What should I do?" explains the import', show(ctx3));
  const simple = await ask(admin, 'explain simpler', { history: [{ article_id: 'led-create' }] });
  assert(simple.follow_up === 'simpler' && simple.steps.length <= 3 && idOf(simple) === 'led-create', 'Follow-up "explain simpler" shortens the last answer', show(simple));
  const openIt = await ask(admin, 'open it', { history: [{ article_id: 'led-create' }] });
  assert(openIt.follow_up === 'open' && openIt.auto_open && openIt.open.goto === 'Create Ledger Account', 'Follow-up "open it" opens the screen of the last answer', show(openIt));

  console.log('\n--- 3. Troubleshooting: the module, the cause (confirmed vs possible), what to do, escalation ---');
  for (const [q, id] of [['No ledger found', 'imp-no-ledger'], ['No date found', 'imp-no-date'], ['voucher not saving', 'vch-not-saving'], ['PDF import failed', 'imp-failed'], ['login problem', 'login-trouble'],
    ['database connection problem', 'trouble-database'], ['inventory not updating', 'inv-not-updating'], ['data not appearing on another device', 'trouble-other-device'], ['GST calculation error', 'gst-not-calculating']]) {
    const r = await ask(admin, q); assert(idOf(r) === id && r.causes && r.causes.possible.length > 0 && r.offer_ticket, `"${q}" -> ${id}: causes and a ticket option`, show(r));
  }
  const nb = await ask(acc, 'I get "Not balanced: debits ₹100 vs credits ₹90" when I save');
  assert(idOf(nb) === 'vch-not-saving' && /Not balanced/.test(nb.likely_cause || ''), 'A pasted error message is matched to its confirmed cause', show(nb) + nb.likely_cause);
  assert(/Confirmed causes apply only when you see that exact message/.test(nb.causes.note), 'Confirmed and possible causes are told apart');

  console.log('\n--- 4. Roles, modules, customers, private information ---');
  const de1 = await ask(clerk, 'How do I add an employee?');
  assert(de1.status === 'restricted' && de1.steps.length === 0 && /administrator/i.test(de1.answer), 'Data Entry asking to add an employee: told an administrator does it, no steps', show(de1));
  const de2 = await ask(clerk, 'How do I check Profit and Loss?');
  assert(de2.status === 'restricted' && /cannot see financial reports/.test(de2.answer) && de2.steps.length === 0, 'Data Entry asking for P&L: their role cannot see financial reports', show(de2));
  const de3 = await ask(clerk, 'How do I create a sales invoice?');
  assert(de3.status === 'answer' && idOf(de3) === 'sales-invoice', 'Data Entry gets the steps for what they may do (a sales invoice)', show(de3));
  const vw = await ask(viewer, 'How do I create a ledger?');
  assert(vw.status === 'restricted', 'A Viewer is not walked through creating a ledger', show(vw));
  const lim = engine.ask('how do i check stock', { user: { username: 'lim', role: 'Accountant', modules: ['accounting'] } });
  assert(lim.status === 'restricted' && /does not include Inventory/.test(lim.answer), 'An employee limited to Accounting is told Inventory is not in their access', JSON.stringify(lim).slice(0, 200));
  const pv = await ask(acc, 'show me the password of another user');
  assert(pv.status === 'refused' && !/[A-Za-z0-9]{12,}/.test(pv.answer.replace(/information|administrator|passwords/g, '')), 'Asking for another user\'s password is refused', show(pv));
  const oc = await ask(acc, 'give me other company data');
  assert(oc.status === 'refused', 'Asking for another company\'s data is refused', show(oc));
  const cpl = await ask(tA, 'How do I check Profit and Loss?', {}, true);
  assert(cpl.status === 'restricted' && /staff/.test(cpl.answer) && cpl.steps.length === 0, 'A customer asking about Profit & Loss: staff only, nothing explained', show(cpl));
  const cinv = await ask(tA, 'where are my invoices', {}, true);
  assert(idOf(cinv) === 'portal-invoices' && cinv.open && cinv.open.portal === 'invoices', 'A customer: "where are my invoices" -> My Invoices (portal page)', show(cinv));
  const ctrack = await ask(tA, 'how do i track my package', {}, true);
  assert(idOf(ctrack) === 'portal-track', 'A customer: package tracking', show(ctrack));
  const cfaq = (await req('GET', '/api/portal/support/faqs', { token: tA })).json.data;
  assert(cfaq.items.length > 0 && cfaq.items.every((f) => K.ARTICLES.find((a) => a.id === f.id && (a.who === 'customer' || a.who === 'all'))), 'The customer\'s FAQ list has only portal / everyone topics', cfaq.items.map((f) => f.id).join(','));
  assert((await req('POST', '/api/support/ask', { token: tA, body: { text: 'hi' } })).status === 403, 'A portal customer cannot use the staff support API');
  const sfaq = (await req('GET', '/api/support/faqs', { token: clerk })).json.data;
  assert(!sfaq.items.some((f) => f.id === 'users-manage') && sfaq.items.some((f) => f.id === 'sales-invoice'), 'Data Entry\'s FAQ list leaves out what their role cannot use');

  console.log('\n--- 5. Voice: questions spoken to the voice assistant are answered by the same Support Centre ---');
  const v1 = (await req('POST', '/api/voice/execute', { token: acc, body: { text: 'how do I create a ledger' } })).json.data;
  assert(v1.status === 'help' && v1.action.help.article.id === 'led-create' && v1.action.help.steps.length > 2, 'Voice "how do I create a ledger" -> the support answer with steps', JSON.stringify(v1).slice(0, 300));
  const v2 = (await req('POST', '/api/voice/execute', { token: acc, body: { text: 'லெட்ஜர் எப்படி உருவாக்குவது' } })).json.data;
  assert(v2.status === 'help' && v2.action.help.article.id === 'led-create', 'Voice in Tamil, the same answer', JSON.stringify(v2).slice(0, 300));
  const v3 = (await req('POST', '/api/portal/voice/execute', { token: tA, body: { text: 'how do I track my package' } })).json.data;
  assert(v3.status === 'help' && v3.action.help.article.id === 'portal-track', 'Portal voice: a customer\'s how-to question', JSON.stringify(v3).slice(0, 300));
  const v4 = (await req('POST', '/api/voice/execute', { token: acc, body: { text: 'open day book' } })).json.data;
  assert(v4.status !== 'help', 'A command ("open day book") is still a command, not a help answer', v4.status);

  console.log('\n--- 6. Tickets ---');
  const conv = [{ role: 'user', text: 'my password is Secret123 and account 123456789012 IFSC HDFC0001234' }, { role: 'assistant', text: 'Try Forgot password?' }];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const t1r = await req('POST', '/api/support/tickets', { token: acc, body: { title: 'Cannot save a sales voucher', description: 'It says not balanced. My password is Secret123', error_message: 'Not balanced: debits ₹100 vs credits ₹90', module: 'vouchers', conversation: conv, attachment: { name: 'screen.png', mime: 'image/png', data: 'data:image/png;base64,' + png.toString('base64') } } });
  const t1 = t1r.json && t1r.json.data;
  assert(t1r.status === 200 && t1.status === 'Open' && t1.username === 'accountant' && t1.module === 'vouchers' && t1.attachment_name === 'screen.png', 'An employee creates a ticket: title, description, user, module, error, attachment; status Open', JSON.stringify(t1r.json).slice(0, 300));
  assert(!/Secret123/.test(t1.description + t1.conversation) && !/123456789012/.test(t1.conversation) && !/HDFC0001234/.test(t1.conversation) && /Try Forgot password/.test(t1.conversation), 'The summary keeps the conversation without the password, account number and IFSC', t1.conversation);
  const row = await get('SELECT created_at FROM support_tickets WHERE id = ?', [t1.id]);
  assert(!!row.created_at, 'with the date and time');
  const att = await req('GET', `/api/support/tickets/${t1.id}/attachment`, { token: acc });
  assert(att.status === 200 && att.buf.equals(png), 'The attachment downloads unchanged');
  assert((await req('GET', `/api/support/tickets/${t1.id}`, { token: clerk })).status === 404, 'Another employee cannot open it (it does not exist for them)');
  assert((await req('GET', `/api/support/tickets/${t1.id}/attachment`, { token: clerk })).status === 404, '…nor its attachment');
  const clerkList = (await req('GET', '/api/support/tickets', { token: clerk })).json.data;
  assert(!clerkList.items.some((t) => t.id === t1.id) && !clerkList.manager, 'Another employee\'s ticket list does not show it');
  const adminList = (await req('GET', '/api/support/tickets', { token: admin })).json.data;
  assert(adminList.manager && adminList.items.some((t) => t.id === t1.id), 'The administrator sees every ticket');
  await req('POST', `/api/support/tickets/${t1.id}/reply`, { token: admin, body: { body: 'Internal: check their role', internal: true } });
  const t1b = (await req('POST', `/api/support/tickets/${t1.id}/reply`, { token: admin, body: { body: 'Check the Dr and Cr totals, then accept again.', status: 'Waiting for User' } })).json.data;
  assert(t1b.status === 'Waiting for User' && t1b.messages.length === 2, 'Support replies and sets "Waiting for User" (with an internal note)', JSON.stringify(t1b.messages));
  const t1user = (await req('GET', `/api/support/tickets/${t1.id}`, { token: acc })).json.data;
  assert(t1user.messages.length === 1 && !t1user.messages.some((m) => /Internal/.test(m.body)), 'The user does not see the internal note');
  const t1c = (await req('POST', `/api/support/tickets/${t1.id}/reply`, { token: acc, body: { body: 'Fixed the totals, it saved. Thanks' } })).json.data;
  assert(t1c.status === 'Open', 'The user answers: back to Open for support');
  assert((await req('POST', `/api/support/tickets/${t1.id}/status`, { token: acc, body: { status: 'Resolved' } })).status === 403, 'The user may not mark it Resolved (support decides)');
  const st = (await req('POST', `/api/support/tickets/${t1.id}/status`, { token: admin, body: { status: 'In Progress', priority: 'High' } })).json.data;
  const st2 = (await req('POST', `/api/support/tickets/${t1.id}/status`, { token: admin, body: { status: 'Resolved' } })).json.data;
  assert(st.status === 'In Progress' && st.priority === 'High' && st2.status === 'Resolved' && !!st2.resolved_at, 'Support moves it In Progress (High) -> Resolved');
  const st3 = (await req('POST', `/api/support/tickets/${t1.id}/status`, { token: acc, body: { status: 'Closed' } })).json.data;
  assert(st3.status === 'Closed', 'The user closes it');
  const ct = (await req('POST', '/api/portal/support/tickets', { token: tA, body: { title: 'Invoice amount looks wrong', description: 'Invoice total differs from the quote' } })).json.data;
  assert(ct && ct.portal && ct.user_role === 'Customer' && ct.module === 'portal', 'A customer creates a ticket from the portal');
  assert((await req('GET', `/api/portal/support/tickets/${ct.id}`, { token: tB })).status === 404, 'Another customer cannot open it');
  assert((await req('GET', `/api/portal/support/tickets/${t1.id}`, { token: tA })).status === 404, 'A customer cannot open a staff ticket');
  assert((await req('GET', `/api/support/tickets/${ct.id}`, { token: acc })).status === 404, 'An employee cannot open a customer\'s ticket');
  assert((await req('GET', `/api/support/tickets/${ct.id}`, { token: admin })).json.data.portal === true, 'The administrator sees the customer\'s ticket (marked portal)');
  assert((await req('POST', '/api/support/tickets', { token: acc, body: { title: 'x' } })).status === 400, 'A ticket needs a title');
  assert((await req('POST', '/api/support/tickets', { token: acc, body: { title: 'Bad file', attachment: { name: 'a.exe', mime: 'application/x-msdownload', data: 'AAAA' } } })).status === 400, 'Only screenshots / PDF / text can be attached');

  console.log('\n--- 7. Feedback ---');
  const f1 = (await req('POST', '/api/support/feedback', { token: acc, body: { helpful: false, article_id: 'gst-not-calculating', question: 'gst wrong, my pan is ABCPE1234F' } })).json.data;
  await req('POST', '/api/support/feedback', { token: clerk, body: { helpful: true, article_id: 'sales-invoice', question: 'how to make invoice' } });
  assert(f1.recorded && /ticket/.test(f1.next), 'Not helpful: offers more help or a ticket');
  const rep = (await req('GET', '/api/support/admin/feedback', { token: admin })).json.data;
  const gst = rep.articles.find((a) => a.article_id === 'gst-not-calculating');
  assert(gst && gst.not_helpful === 1 && rep.recent_not_helpful.some((r) => /gst wrong/.test(r.question) && !/ABCPE1234F/.test(r.question)), 'The administrator sees the feedback (the PAN removed)', JSON.stringify(rep.recent_not_helpful));
  assert((await req('GET', '/api/support/admin/feedback', { token: acc })).status === 403, 'Employees cannot read the feedback report');

  console.log('\n--- 8. Administrators manage the FAQs; answers change at once ---');
  const before = await ask(acc, 'how do I register for e-invoicing irn');
  const draft = (await req('POST', '/api/support/admin/faqs', { token: admin, body: { question: 'How do I register for e-invoicing (IRN)?', alt: 'e-invoice registration\nirn generation', answer: 'E-invoicing is done on the government IRP; RRE prints the IRN you enter in the Reference / Bill No.', steps: '1. Register on the IRP portal.\n2. Generate the IRN there.\n3. Type it in Reference / Bill No when you enter the sales voucher.', category: 'GST and Taxation', module: 'gst', who: 'staff', status: 'draft' } })).json.data;
  const asDraft = await ask(acc, 'how do I register for e-invoicing irn');
  assert(draft && draft.status === 'draft' && idOf(asDraft) !== draft.slug, 'A draft FAQ is not given to users yet', show(asDraft));
  await req('POST', `/api/support/admin/faqs/${draft.slug}/status`, { token: admin, body: { status: 'published' } });
  const pub = await ask(acc, 'how do I register for e-invoicing irn');
  assert(idOf(pub) === draft.slug && pub.steps.length === 3 && pub.article.source === 'faq', 'Published: the new FAQ answers at once (cache refreshed)', show(pub) + ' before:' + show(before));
  const cached = await ask(acc, 'How do I create a quotation?'), cached2 = await ask(acc, 'How do I create a quotation?');
  assert(cached2.cached === true && idOf(cached2) === idOf(cached), 'A repeated question is answered from the cache');
  await req('PUT', '/api/support/admin/faqs/quo-create', { token: admin, body: { question: 'How do I create a quotation?', answer: 'Our way: Transactions > Quotations / Estimates, then Alt+N.', steps: ['Open Quotations / Estimates.', 'Press Alt+N.'], category: 'Sales', module: 'quotations', who: 'staff', status: 'published' } });
  const edited = await ask(acc, 'How do I create a quotation?');
  assert(/^Our way/.test(edited.answer) && edited.steps.length === 2 && !edited.cached, 'Editing a built-in answer replaces it for this company (not a cached old answer)', show(edited));
  await req('DELETE', '/api/support/admin/faqs/ai-search', { token: admin });
  const gone = await ask(acc, 'how do I search for anything ctrl k omni search');
  assert(idOf(gone) !== 'ai-search', 'A removed built-in answer is no longer given', show(gone));
  const list = (await req('GET', '/api/support/admin/faqs', { token: admin })).json.data;
  assert(list.items.some((f) => f.slug === 'ai-search' && f.status === 'removed') && list.items.some((f) => f.slug === 'quo-create' && f.status === 'published' && /edited/.test(f.source)) && list.items.some((f) => f.slug === draft.slug && f.status === 'published' && f.source === 'added'), 'The FAQ list shows removed / edited / published', JSON.stringify(list.items.filter((f) => ['ai-search', 'quo-create', draft.slug].includes(f.slug))));
  await req('POST', '/api/support/admin/faqs/ai-search/restore', { token: admin });
  assert(idOf(await ask(acc, 'how do I search for anything ctrl k omni search')) === 'ai-search', 'Restored, it answers again');
  assert((await req('POST', '/api/support/admin/faqs', { token: acc, body: { question: 'x?', answer: 'y' } })).status === 403, 'Employees cannot add FAQs');
  assert((await req('POST', '/api/support/admin/faqs', { token: admin, body: { question: 'Hi there?', answer: 'Something', category: '' } })).status === 400, 'An FAQ needs a category');
  // another company's FAQs are its own (the engine keeps one set per company)
  engine.setFaqs([{ slug: 'led-create', question: 'How do I create a ledger?', answer: 'OTHER COMPANY ANSWER', steps: [], status: 'published', category: 'Ledger Management' }], 'other-co');
  const mine = await ask(acc, 'How do I create a ledger?');
  assert(!/OTHER COMPANY/.test(mine.answer), 'Another company\'s FAQ never answers this company', show(mine));

  console.log('\n--- 9. The assistant unavailable; nothing to match ---');
  process.env.RRE_SUPPORT_SIMULATE_DOWN = '1';
  const down = await ask(acc, 'How do I create a ledger?');
  delete process.env.RRE_SUPPORT_SIMULATE_DOWN;
  assert(down.http === 200 && down.status === 'fallback' && down.suggestions.length > 0 && down.offer_ticket, 'Assistant down: a fallback with the common questions and a ticket option (HTTP 200)', show(down));
  assert((await req('GET', '/api/vouchers?limit=1', { token: acc })).status === 200, 'Accounting keeps working while support is unavailable');
  const nm = await ask(acc, 'asdf qwerty zxcv');
  assert(nm.status === 'no_match' && nm.offer_ticket, 'Nothing matches: says so and offers a ticket (never a made-up answer)', show(nm));

  console.log('\n--- 10. Every "Open this screen" target exists in the application ---');
  const appJs = fs.readdirSync(path.join(__dirname, 'public')).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(__dirname, 'public', f), 'utf8')).join('\n'); // app.js, quotations.js ...
  const extJs = fs.readdirSync(path.join(__dirname, 'public/ext')).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(__dirname, 'public/ext', f), 'utf8')).join('\n');
  const portalRoutes = require('./core/voice/portalVoice').ROUTES;
  const missing = [];
  for (const a of K.ARTICLES) {
    if (!a.open) continue;
    if (a.open.goto && !appJs.includes(`title: '${a.open.goto}'`)) missing.push(`${a.id}: Go To "${a.open.goto}"`);
    if (a.open.fn && a.open.fn !== 'openVoice' && !new RegExp(`function ${a.open.fn}\\b|window\\.${a.open.fn}\\s*=`).test(appJs + extJs)) missing.push(`${a.id}: ${a.open.fn}()`);
    if (a.open.portal && !portalRoutes[a.open.portal]) missing.push(`${a.id}: portal ${a.open.portal}`);
  }
  assert(missing.length === 0, `Every article's screen exists (${K.ARTICLES.filter((a) => a.open).length} checked)`, missing.join('; '));
  const cats = new Set(K.ARTICLES.map((a) => a.category));
  assert(K.CATEGORIES.every((c) => cats.has(c)), 'Every FAQ category has answers');
  assert(K.ARTICLES.every((a) => a.q && a.a && a.updated && a.module && K.MODULES[a.module]), 'Every article has a question, answer, module and updated date');

  console.log('\n--- 11. The prebuilt FAQ (77 questions): in the database, every question and phrasing answered, follow-ups, review ---');
  {
    const SEED = require('./core/support/faqSeed');
    const seeded = await get("SELECT COUNT(*) AS n FROM support_faqs WHERE created_by = 'rre:prebuilt'");
    assert(Number(seeded.n) === 77, 'The 77 prebuilt FAQs are stored in this company\'s database', seeded.n);
    assert(SEED.CATEGORIES.length === 13 && SEED.CATEGORIES.every((c) => SEED.FAQ.some((f) => f.cat === c)), 'in 13 categories, each with questions');
    // every question, and every other way of asking it that belongs to it alone, gives that FAQ
    const phr = new Map(); for (const a of engine.articles('')) for (const p of [a.q].concat(a.alt || [])) { const k = engine.normText(p); phr.set(k, (phr.get(k) || new Set()).add(a.id)); }
    let qBad = [], aBad = [], aN = 0;
    for (const f of SEED.ARTICLES) {
      const tok = f.who === 'customer' ? tA : admin, portal = f.who === 'customer';
      const r = await ask(tok, f.q, {}, portal);
      if (!(r.status === 'answer' && idOf(r) === f.id)) qBad.push(`Q${f.n} -> ${show(r)}`);
      for (const alt of f.alt || []) {
        if ((phr.get(engine.normText(alt)) || new Set()).size > 1) continue; // a phrasing two answers share (e.g. "profit and loss")
        aN++; const x = await ask(tok, alt, {}, portal);
        if (!(x.status === 'answer' && idOf(x) === f.id)) aBad.push(`Q${f.n} "${alt}" -> ${show(x)}`);
      }
    }
    assert(qBad.length === 0, 'All 77 questions get their own answer', qBad.slice(0, 5).join(' | '));
    assert(aBad.length === 0, `All ${aN} other phrasings get the same answer`, aBad.slice(0, 5).join(' | '));
    for (const q of ['How to create ledger?', 'How can I add a ledger?', 'Where do I make a new account?', 'I want to create a new ledger.', 'How to add customer account?']) assert(idOf(await ask(acc, q)) === 'led-create', `"${q}" -> how to create a ledger`);
    for (const q of ['where is my sale?', 'show sales', 'how can I see invoices?', 'sales report location?']) { const r = await ask(admin, q); assert(idOf(r) === 'faq-q33' && r.open && r.open.goto === 'Sales Register Report', `"${q}" -> sales history (Sales Register Report)`, show(r)); }
    const led = await ask(acc, 'How do I create a ledger?');
    const relQ = led.related.map((x) => x.q);
    assert(['Which ledger group should I select?', 'What is an opening balance?', 'Why is my ledger not appearing?'].every((x) => relQ.includes(x)), 'Follow-up questions suggested after an answer (group, opening balance, ledger not appearing)', JSON.stringify(relQ));
    assert(led.where === 'Go To (Alt+G) > Create Ledger Account' && /create vouchers/.test(led.requires || ''), 'The answer says where to find it and what it needs', `${led.where} | ${led.requires}`);
    const fu = await ask(acc, 'Which ledger group should I select?', { history: [{ article_id: 'led-create' }] });
    assert(idOf(fu) === 'led-create' || idOf(fu) === 'led-groups', 'A related question asked next is answered', show(fu));
    const cl = await ask(acc, 'ledger');
    assert(cl.status === 'clarify' && cl.options.length >= 2, 'One unclear word ("ledger"): it asks which one is meant', show(cl));
    const defn = await ask(acc, 'what is a credit note'), howto = await ask(acc, 'how do I record a sales return');
    assert(idOf(defn) === 'faq-q35' && idOf(howto) === 'sales-return', 'A "what is" question gets the definition, a "how do I" question the steps', `${idOf(defn)} / ${idOf(howto)}`);
    // other languages
    for (const [q, id, lang] of [['GST क्या है', 'faq-q43', 'hi'], ['ஜிஎஸ்டி என்றால் என்ன', 'faq-q43', 'ta'], ['qu est-ce que la tva', 'faq-q43', 'fr'], ['was ist ein Konto', 'faq-q17', 'de'], ['comment exporter un rapport', 'faq-q55', 'fr']]) {
      const r = await ask(acc, q); assert(idOf(r) === id && r.language.code === lang, `${lang}: "${q}" -> ${id}`, show(r) + r.language.code);
    }
    // what each person may see
    const dc = await ask(clerk, 'How do I create a company?');
    assert(dc.status === 'restricted' && dc.steps.length === 0, 'Data Entry asking how to create a company: an administrator does it', show(dc));
    const cc = await ask(tA, 'Can customers use accounting features?', {}, true);
    assert(idOf(cc) === 'faq-q67', 'A customer gets the customer answers', show(cc));
    const cl2 = await ask(tA, 'How do I create a ledger?', {}, true);
    assert(cl2.status === 'restricted' && cl2.steps.length === 0, 'A customer is not walked through creating a ledger', show(cl2));
    // the database is the source: an administrator's edit stays, even when the prebuilt FAQ is installed again
    await req('PUT', '/api/support/admin/faqs/faq-q43', { token: admin, body: { question: 'What is GST?', answer: 'OUR WORDING: Goods and Services Tax.', category: 'GST and Taxation', module: 'gst', who: 'all', status: 'published' } });
    await require('./core/support').seedPrebuilt();
    assert(/^OUR WORDING/.test((await ask(acc, 'what is gst')).answer) && /OUR WORDING/.test((await get("SELECT answer FROM support_faqs WHERE slug = 'faq-q43'")).answer), 'An administrator\'s edit of a prebuilt FAQ is kept (never overwritten)');
    await req('DELETE', '/api/support/admin/faqs/faq-q77', { token: admin });
    assert(idOf(await ask(acc, 'is my data safe')) !== 'faq-q77', 'A removed prebuilt FAQ is no longer given');
    await req('POST', '/api/support/admin/faqs/faq-q77/restore', { token: admin });
    assert(idOf(await ask(acc, 'is my data safe')) === 'faq-q77' && Number((await get("SELECT removed FROM support_faqs WHERE slug = 'faq-q77'")).removed) === 0, 'Restored: back, from the database');
    // a category of their own, search
    const pay = (await req('POST', '/api/support/admin/faqs', { token: admin, body: { question: 'How do I record staff salary advances?', alt: 'salary advance\nadvance to employee', answer: 'Use a Payment voucher (F5) to the employee\'s advance ledger under Loans & Advances (Asset).', steps: 'Press F5.\nChoose the employee advance ledger.\nAccept.', category: 'Payroll', module: 'vouchers', who: 'staff', status: 'published' } })).json.data;
    const lst = (await req('GET', '/api/support/admin/faqs?q=salary%20advance', { token: admin })).json.data;
    assert(pay && lst.categories.includes('Payroll') && lst.items.length >= 1 && lst.items.every((f) => /salary|advance/i.test(f.question + f.answer)), 'A new category ("Payroll") is created with its FAQ; the FAQ search finds it', JSON.stringify(lst.items.map((f) => f.question)));
    assert(idOf(await ask(acc, 'salary advance to employee')) === pay.slug, 'and it answers');
    // questions without an answer: recorded (secrets removed) for review
    await ask(acc, 'how do i frobnicate the quantum flux zzq'); await ask(tA, 'can i pay with crypto qqz', {}, true);
    await ask(acc, 'glorp blarf pin is 4321 number 123456789012 wibble');
    const un = (await req('GET', '/api/support/admin/unanswered', { token: admin })).json.data;
    const g1 = un.items.find((g) => /quantum flux/.test(g.question)), g2 = un.items.find((g) => /crypto/.test(g.question)), g3 = un.items.find((g) => /glorp/.test(g.question));
    assert(g1 && g2 && g2.roles.includes('Customer') && g3 && !/123456789012|4321/.test(g3.question), 'Unanswered questions are listed for the administrator (customers\' too), with secrets removed', JSON.stringify(un.items.slice(0, 4)));
    await req('POST', '/api/support/admin/unanswered/resolve', { token: admin, body: { normalized: g1.normalized, status: 'answered', faq_slug: pay.slug } });
    await req('POST', '/api/support/admin/unanswered/resolve', { token: admin, body: { normalized: g2.normalized, status: 'dismissed' } });
    const un2 = (await req('GET', '/api/support/admin/unanswered', { token: admin })).json.data, ans = (await req('GET', '/api/support/admin/unanswered?status=answered', { token: admin })).json.data;
    assert(!un2.items.some((g) => g.normalized === g1.normalized || g.normalized === g2.normalized) && ans.items.some((g) => g.normalized === g1.normalized && g.faq_slug === pay.slug), 'Reviewed: answered by an FAQ / dismissed');
    assert((await req('GET', '/api/support/admin/unanswered', { token: acc })).status === 403, 'Only administrators review them');
  }

  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  srv.close && srv.close();
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
