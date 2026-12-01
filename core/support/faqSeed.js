/**
 * RRE Tally — the prebuilt FAQ (77 questions in 13 categories). Installed into each company's support_faqs table the first time the
 * Support Centre is used there (status published, created_by 'rre:prebuilt'); administrators can then edit, unpublish or remove any of
 * them in Help & Support > Manage > FAQs, and their changes are never overwritten.
 *
 * Wording follows the agreed FAQ; the steps name the REAL screens of this application (Gateway menu, Go To titles, keys), so nothing
 * here describes a menu that does not exist. "base" = the built-in answer (knowledge.js) this question replaces: one answer per question,
 * keeping that answer's "Open this screen" target, permissions and troubleshooting causes.
 */
const CATEGORIES = ['Getting Started', 'Login and Account Management', 'Company Management', 'Ledger Management', 'Vouchers and Day Book', 'Sales, Purchases and Quotations',
  'Inventory', 'GST and Taxation', 'Financial Reports', 'PDF and Excel Import', 'Customer Support and Customer Portal', 'AI Assistant and Support', 'Technical Troubleshooting'];

const C = { A: CATEGORIES[0], B: CATEGORIES[1], C: CATEGORIES[2], D: CATEGORIES[3], E: CATEGORIES[4], F: CATEGORIES[5], G: CATEGORIES[6], H: CATEGORIES[7], I: CATEGORIES[8], J: CATEGORIES[9], K: CATEGORIES[10], L: CATEGORIES[11], M: CATEGORIES[12] };

// n: FAQ number; base: built-in article it replaces (or null = a new FAQ with its own id faq-q<n>)
const FAQ = [
  // A. Getting started
  { n: 1, cat: C.A, module: 'getting_started', who: 'all', q: 'What is RRE Tally?', alt: ['what is this software', 'what does rre tally do', 'about rre tally', 'what is rre entries'],
    a: 'RRE Tally is an accounting and business management application that helps manage ledgers, sales, purchases, vouchers, inventory, GST, financial reports and business transactions in one place.', related: [2, 3] },
  { n: 2, cat: C.A, module: 'getting_started', who: 'staff', base: 'start-gateway', q: 'How do I start using RRE Tally?', alt: ['how to start', 'how do i begin', 'first steps', 'getting started', 'how to use rre tally', 'where do i start'],
    a: 'Sign in, choose your company, and work from the Gateway of RRE Entries: every module is one menu item (or one key) away.',
    steps: ['Sign in with your username and password.', 'Choose your company with "⇄ Companies" beside the company name (creating one needs an administrator).', 'Look at the Live Business Dashboard (Alt+D) for an overview, or stay on the Gateway of RRE Entries.', 'Pick the module from the Gateway: Masters (ledgers, stock items), Transactions (vouchers, Day Book, quotations), Utilities (banking, import) or Reports.', 'Start entering transactions, e.g. F8 for a sales invoice.'],
    open: { goto: 'Live Business Dashboard' }, related: [3, 18, 24] },
  { n: 3, cat: C.A, module: 'getting_started', who: 'all', q: 'What features are available in RRE Tally?', alt: ['what can rre tally do', 'list of features', 'modules available', 'what modules are there'],
    a: 'Depending on your role and permissions: the dashboard, ledgers, vouchers, sales, purchases, inventory (RRE Inventory), GST (GST Portal), quotations, Day Book, Profit and Loss, Balance Sheet, reports, Import Documents (PDF / Excel), the AI Copilot, the voice assistant and Help & Support.', related: [2, 70] },
  { n: 4, cat: C.A, module: 'settings', who: 'staff', q: 'Can I use RRE Tally on another computer?', alt: ['use on another computer', 'other pc', 'second computer', 'use from home', 'use on laptop', 'access from another device'],
    a: 'Yes. On the other device open this RRE server\'s address (http://<server address>:4000) and sign in with the same account. The books live in the server\'s database (a central / cloud database when one is set up), so every device that opens the same server sees the same data. Choose the same company.', base: null, related: [10, 74] },
  { n: 5, cat: C.A, module: 'users', who: 'staff', q: 'Can multiple users use RRE Tally simultaneously?', alt: ['many users at the same time', 'multi user', 'two people working together', 'concurrent users'],
    a: 'Yes. Several authorised users can work at the same time; each one\'s access depends on the role and company they are given. A change one person saves appears on the others\' screens automatically, and a record changed by someone else in the meantime is never silently overwritten.', related: [12, 74] },
  { n: 6, cat: C.A, module: 'getting_started', who: 'all', q: 'Do I need accounting knowledge to use RRE Tally?', alt: ['do i need to know accounting', 'i am not an accountant', 'beginner', 'no accounting knowledge'],
    a: 'Basic accounting knowledge helps, but RRE Tally guides you: vouchers check that debits equal credits, GST is worked out from the items, the AI Copilot can draft an entry from a sentence, and Help & Support explains every step.', related: [2, 23, 70] },

  // B. Login and account management
  { n: 7, cat: C.B, module: 'login', who: 'all', q: 'How do I create an account?', alt: ['sign up', 'register', 'new account', 'create login', 'open an account'],
    a: 'On the sign-in page choose "Create account", enter your details and complete the e-mail verification if you are asked to. In a company, an administrator can also create your account in Users & Passwords and send you a password link.',
    steps: ['Open the RRE Tally sign-in page.', 'Click "Create account".', 'Enter your name, e-mail, username and a password.', 'If a verification e-mail is sent, open it and confirm.', 'Sign in.'], related: [8, 12] },
  { n: 8, cat: C.B, module: 'login', who: 'all', base: 'login-reset', q: 'I forgot my password. What should I do?', alt: ['forgot password', 'reset password', 'lost my password', 'cant remember password', 'how do i reset my password'],
    a: 'Choose "Forgot password?" on the sign-in screen, enter your username or registered e-mail, and follow the password-reset link sent to your e-mail.', related: [9] },
  { n: 9, cat: C.B, module: 'login', who: 'all', base: 'login-trouble', q: 'Why am I unable to log in?', alt: ['cannot login', 'login not working', 'login failed', 'cant sign in', 'unable to sign in'],
    a: 'Check your username / e-mail and password, your connection and your account status (an account is locked for 15 minutes after several failed attempts, or may have been deactivated). If it continues, use "Forgot password?" or contact support.', related: [8, 72] },
  { n: 10, cat: C.B, module: 'login', who: 'all', q: 'Can I log in on two devices with the same account?', alt: ['same account two devices', 'login on phone and computer', 'two logins', 'mobile and laptop same login'],
    a: 'Yes, as long as your account and company permissions allow it. Both devices use the same server, so the data is the same on both, and changes saved on one appear on the other.', related: [4, 74] },
  { n: 11, cat: C.B, module: 'login', who: 'all', q: 'How do I log out?', alt: ['logout', 'sign out', 'log off', 'exit my account'],
    a: 'Click "Sign out" next to your name in the top bar. In the customer portal use its Sign out button.', steps: ['Look at the top bar, next to your name and role.', 'Click "Sign out".'], related: [8] },
  { n: 12, cat: C.B, module: 'users', who: 'staff', base: 'users-roles', q: 'Why am I seeing a permission denied message?', alt: ['permission denied', 'access denied', 'not allowed', 'not permitted', 'why cant i open this'],
    a: 'Your role may not have permission for that feature (for example a Data Entry user cannot see financial reports), or your administrator limited your modules. Ask your administrator to change your role or modules in Users & Passwords.', related: [5, 72] },

  // C. Company management
  { n: 13, cat: C.C, module: 'company', who: 'admin', perm: 'canAlterCompany', q: 'How do I create a company?', alt: ['new company', 'add company', 'create new company', 'set up a company'],
    a: 'Click "⇄ Companies" beside the company name and create the company there. Only administrators can create companies.',
    steps: ['Click "⇄ Companies" beside the company name at the top.', 'Choose to create a new company.', 'Enter the company name and details, and save.', 'Open it, then set its GSTIN and address with Company (Alt+K).'], related: [14, 16] },
  { n: 14, cat: C.C, module: 'company', who: 'staff', base: 'co-switch', q: 'Can I manage multiple companies?', alt: ['multiple companies', 'switch company', 'change company', 'more than one company'],
    a: 'Yes. If your account has access to several companies, switch between them with "⇄ Companies" beside the company name (switching signs you in again to that company).', related: [13, 15, 16] },
  { n: 15, cat: C.C, module: 'company', who: 'staff', q: 'Why can\'t I see my company?', alt: ['company missing', 'company not showing', 'cant find my company', 'my company disappeared'],
    a: 'Check that you signed in with the right account, and open "⇄ Companies" to see the companies your account can use. If it is not listed, your account has not been given access to it: ask your administrator.', related: [14, 74] },
  { n: 16, cat: C.C, module: 'company', who: 'all', q: 'Will different companies share the same accounting data?', alt: ['companies share data', 'separate books', 'is data shared between companies', 'company data separate'],
    a: 'No. Each company keeps its own separate ledgers, vouchers, stock and reports; nothing of one company appears in another.', related: [14] },

  // D. Ledger management
  { n: 17, cat: C.D, module: 'ledgers', who: 'staff', q: 'What is a ledger?', alt: ['meaning of ledger', 'define ledger', 'ledger meaning', 'what are ledgers'],
    a: 'A ledger is an account used to record transactions for a customer, supplier, bank, cash, an expense, an income or any other financial item. Every voucher debits and credits ledgers.', related: [18, 19, 22] },
  { n: 18, cat: C.D, module: 'ledgers', who: 'staff', base: 'led-create', q: 'How do I create a ledger?', alt: ['how to create ledger', 'how can i add a ledger', 'where do i make a new account', 'i want to create a new ledger', 'how to add customer account', 'add supplier account', 'new ledger', 'create account head', 'new customer'],
    a: 'Masters > Create (Alt+C) opens Ledger Creation: enter the ledger name, choose its group, add the opening balance and GST details, and save.', related: [19, 22, 20, 26] },
  { n: 19, cat: C.D, module: 'ledgers', who: 'staff', base: 'led-groups', q: 'Which ledger group should I select?', alt: ['which group for ledger', 'ledger group', 'under which group', 'what group for customer', 'group for supplier'],
    a: 'Choose the group by the account\'s purpose: Sundry Debtors for customers, Sundry Creditors for suppliers, Bank Accounts for banks, Cash-in-hand for cash, Sales Accounts for sales, Purchase Accounts for purchases, Direct / Indirect Expenses for expenses. If unsure, Suspense A/c until you decide.', related: [18] },
  { n: 20, cat: C.D, module: 'ledgers', who: 'staff', q: 'Why is my ledger not appearing?', alt: ['ledger not showing', 'cant find ledger', 'ledger missing', 'ledger disappeared'],
    a: 'Check that the ledger was saved (Ledger Creation shows an error if it was not), that you are in the right company (⇄ Companies), and look for it in the Chart of Accounts or with Ctrl+K search (spelling mistakes are tolerated).',
    steps: ['Open the Chart of Accounts and look under the group you chose.', 'Or press Ctrl+K and type part of the name.', 'Check the company name at the top.', 'If it is not there, create it again (Alt+C) and look for an error message when saving.'], open: { goto: 'Chart of Accounts' }, related: [18, 15] },
  { n: 21, cat: C.D, module: 'ledgers', who: 'staff', base: 'led-alter', q: 'Can I edit a ledger?', alt: ['edit ledger', 'change ledger', 'modify ledger', 'rename ledger', 'update ledger'],
    a: 'Yes, if your role may: Masters > Alter (or the Chart of Accounts), pick the ledger, change it and save. Be careful changing an opening balance of an earlier period: it changes the balances in your reports.', related: [18, 22] },
  { n: 22, cat: C.D, module: 'ledgers', who: 'staff', q: 'What is an opening balance?', alt: ['opening balance meaning', 'how do i enter an opening balance', 'opening balance of ledger', 'balance brought forward'],
    a: 'An opening balance is the amount an account carries forward from an earlier period. Enter it in the ledger\'s "Opening Balance (₹)" with Dr or Cr when you create or alter the ledger. Total opening debits should equal total opening credits; a difference shows on the Balance Sheet.', related: [18, 21, 52] },

  // E. Vouchers and Day Book
  { n: 23, cat: C.E, module: 'vouchers', who: 'staff', q: 'What is a voucher?', alt: ['voucher meaning', 'define voucher', 'types of voucher', 'what are vouchers'],
    a: 'A voucher records one business transaction: Sales (F8), Purchase (F9), Payment (F5), Receipt (F6), Contra (F4), Journal (F7), Debit Note (Alt+F5) or Credit Note (Alt+F6). Its debits must equal its credits.', related: [24, 25, 29] },
  { n: 24, cat: C.E, module: 'sales', who: 'staff', base: 'sales-invoice', q: 'How do I create a sales voucher?', alt: ['create sales invoice', 'new invoice', 'sales entry', 'make a bill', 'sell items', 'sales voucher'],
    a: 'Press F8 (Sales). Choose the customer, add the items with quantities and rates; RRE works out GST and the total. Check it and accept with Ctrl+A.', related: [25, 30, 31, 47] },
  { n: 25, cat: C.E, module: 'purchases', who: 'staff', base: 'pur-invoice', q: 'How do I create a purchase voucher?', alt: ['purchase entry', 'purchase bill', 'supplier bill', 'record a purchase', 'purchase voucher'],
    a: 'Press F9 (Purchase). Choose the supplier, add the purchased items with quantities, rates and taxes, check the total and accept with Ctrl+A. Or upload the bill with Import Documents.', related: [24, 56] },
  { n: 26, cat: C.E, module: 'daybook', who: 'staff', base: 'db-view', q: 'What is Day Book?', alt: ['day book meaning', 'what does day book show', 'daybook', 'how does a ledger appear in day book'],
    a: 'The Day Book lists the vouchers recorded between the From and To dates you choose, with filters for voucher type, ledger and a search box. Transactions > Day Book.', related: [27, 23] },
  { n: 27, cat: C.E, module: 'daybook', who: 'staff', base: 'db-missing', q: 'Why is my voucher not appearing in Day Book?', alt: ['voucher not in day book', 'entry missing in day book', 'cannot find voucher', 'day book empty'],
    a: 'Check the voucher date against the Day Book\'s From / To dates, the company, and the type / ledger / search filters. A voucher waiting for approval or a recurring draft is not posted yet, so it does not appear.', related: [26, 28] },
  { n: 28, cat: C.E, module: 'vouchers', who: 'staff', base: 'vch-edit', q: 'Can I edit a saved voucher?', alt: ['edit voucher', 'change voucher', 'modify entry', 'correct a voucher', 'alter voucher'],
    a: 'If your role permits it and the voucher is not locked (closed period, approval, reconciled), open it from the Day Book, change it and accept. The change flows into every report.', related: [27, 23] },
  { n: 29, cat: C.E, module: 'vouchers', who: 'staff', q: 'What is a narration?', alt: ['narration meaning', 'what to write in narration', 'narration field'],
    a: 'A narration is a short explanation of a transaction ("Being rent for November paid by NEFT"). Type it in "Narration (Being...)" on the voucher; RRE also suggests ledgers from it.', related: [23] },

  // F. Sales, purchases and quotations
  { n: 30, cat: C.F, module: 'quotations', who: 'staff', base: 'quo-create', q: 'How do I create a quotation?', alt: ['new quotation', 'make estimate', 'create quote', 'proforma', 'send quotation'],
    a: 'Go To "Create Quotation / Estimate" (Alt+N in Quotations): choose the customer, add products or services with rates, quantities and GST, then save.', related: [31, 32] },
  { n: 31, cat: C.F, module: 'quotations', who: 'staff', q: 'What is the difference between a quotation and a sales invoice?', alt: ['quotation vs invoice', 'difference quotation invoice', 'is a quotation a sale'],
    a: 'A quotation is an offer at stated prices: nothing is posted to your books. A sales invoice records the actual sale: it posts to the customer, sales, GST and stock.', related: [30, 32, 24] },
  { n: 32, cat: C.F, module: 'quotations', who: 'staff', perm: 'canCreateVouchers', q: 'Can I convert a quotation into a sales invoice?', alt: ['convert quotation', 'quotation to invoice', 'turn quote into bill', 'convert quotation to invoice', 'convert to invoice'],
    a: 'Yes. Open the quotation in Quotations & Follow-ups and use Convert to Invoice. Check the customer, items, quantities and prices before saving the invoice.', open: { goto: 'Quotations & Follow-ups' }, related: [30, 31] },
  { n: 33, cat: C.F, module: 'sales', who: 'staff', perm: 'canViewFinancials', q: 'How do I check my sales history?', alt: ['where is my sale', 'show sales', 'sales report location', 'sales history', 'list of sales', 'sales register', 'how can i see invoices', 'see my invoices'],
    a: 'Open the Sales Register Report (Report Center) for every sales invoice of a period, or the Day Book filtered to the Sales type; a customer\'s own sales are in their ledger in the Chart of Accounts.',
    steps: ['Go To (Alt+G) > Sales Register Report.', 'Choose the period (and customer if you like).', 'Download it as PDF / CSV if needed.', 'Or Day Book > voucher type: Sales.'], open: { goto: 'Sales Register Report' }, related: [34, 24] },
  { n: 34, cat: C.F, module: 'purchases', who: 'staff', perm: 'canViewFinancials', q: 'How do I check purchase history?', alt: ['purchase history', 'show purchases', 'purchase register', 'list of purchases', 'where are my purchase bills'],
    a: 'Open the Purchase Register Report (Report Center), or the Day Book filtered to the Purchase type; a supplier\'s own bills are in their ledger.',
    steps: ['Go To (Alt+G) > Purchase Register Report.', 'Choose the period (and supplier if you like).', 'Or Day Book > voucher type: Purchase.'], open: { goto: 'Purchase Register Report' }, related: [33, 25] },
  { n: 35, cat: C.F, module: 'sales', who: 'staff', q: 'What is a credit note?', alt: ['credit note meaning', 'sales return meaning', 'what is a sales return'],
    a: 'A credit note reduces what a customer owes, usually for returned goods, a discount or a correction. In RRE it is the Credit Note voucher (Alt+F6): it reverses the sale, the output GST and the stock.', open: { goto: 'Create Credit Note (Sales Return)' }, related: [36, 24] },
  { n: 36, cat: C.F, module: 'purchases', who: 'staff', q: 'What is a debit note?', alt: ['debit note meaning', 'purchase return meaning', 'what is a purchase return'],
    a: 'A debit note adjusts what you owe a supplier, usually for goods returned to them (a purchase return). In RRE it is the Debit Note voucher (Alt+F5): it reverses the purchase, the input GST and the stock.', open: { goto: 'Create Debit Note (Purchase Return)' }, related: [35, 25] },

  // G. Inventory
  { n: 37, cat: C.G, module: 'inventory', who: 'staff', q: 'What is inventory management?', alt: ['inventory meaning', 'stock management', 'what is stock control'],
    a: 'Inventory management tracks your products, their quantities, purchases, sales, transfers between warehouses and the stock available. In RRE: stock items, the Stock Summary and RRE Inventory.', related: [38, 40, 42] },
  { n: 38, cat: C.G, module: 'inventory', who: 'staff', base: 'inv-stock-item', q: 'How do I add a new product?', alt: ['add product', 'create stock item', 'new item', 'add item', 'create product'],
    a: 'Go To "Create Stock Item" (Masters > Create): enter the name, stock group, unit, HSN code, GST rate and the opening quantity / rate, then save.', related: [40, 41] },
  { n: 39, cat: C.G, module: 'inventory', who: 'staff', base: 'inv-not-updating', q: 'Why is my stock quantity not updating?', alt: ['stock not updating', 'quantity not changing', 'stock wrong', 'inventory not updating'],
    a: 'Stock moves only when a posted voucher has item lines for that stock item. Check the voucher was saved, the right item was chosen, and that it had item lines (a voucher with ledger lines only does not move stock).', related: [40, 41] },
  { n: 40, cat: C.G, module: 'inventory', who: 'staff', base: 'inv-check', q: 'How do I check available stock?', alt: ['check stock', 'stock summary', 'stock in hand', 'how much stock', 'available quantity'],
    a: 'Reports > Stock Summary shows every item\'s quantity and value; RRE Inventory > Stock levels shows it per warehouse.', related: [42, 39] },
  { n: 41, cat: C.G, module: 'inventory', who: 'staff', q: 'What happens when I sell an inventory item?', alt: ['selling reduces stock', 'stock after sale', 'does sale reduce stock', 'what happens when i sell an item', 'what happens to stock when i sell'],
    a: 'A posted sales invoice with item lines reduces that item\'s stock by the quantity sold, and its cost goes into cost of goods sold. If the company blocks negative stock, a sale of more than you have is refused.', related: [39, 40, 24] },
  { n: 42, cat: C.G, module: 'inventory', who: 'staff', q: 'Can I track low-stock products?', alt: ['low stock', 'reorder level', 'stock alert', 'minimum stock', 'out of stock items'],
    a: 'Yes. Give the item a reorder level; RRE Inventory > Low stock alerts lists the items at or below it, and the voice assistant answers "low stock".', open: { fn: 'RREInventoryGo', arg: '/alerts' }, related: [40, 38] },

  // H. GST and taxation
  { n: 43, cat: C.H, module: 'gst', who: 'all', q: 'What is GST?', alt: ['gst meaning', 'goods and services tax', 'what does gst mean'],
    a: 'GST is the Goods and Services Tax, an indirect tax charged on supplies of goods and services under Indian GST law.', related: [44, 45, 46] },
  { n: 44, cat: C.H, module: 'gst', who: 'all', q: 'What is CGST?', alt: ['cgst meaning', 'central gst'],
    a: 'CGST (Central GST) is charged, together with SGST, on a supply within the same state. RRE posts it to Output CGST on sales and Input CGST on purchases, at half the GST rate.', related: [45, 46] },
  { n: 45, cat: C.H, module: 'gst', who: 'all', q: 'What is SGST?', alt: ['sgst meaning', 'state gst', 'utgst'],
    a: 'SGST (State GST, UTGST in union territories) is charged, together with CGST, on a supply within the same state, at half the GST rate.', related: [44, 46] },
  { n: 46, cat: C.H, module: 'gst', who: 'all', q: 'What is IGST?', alt: ['igst meaning', 'integrated gst', 'interstate gst'],
    a: 'IGST (Integrated GST) is charged on a supply from one state to another (and on imports), at the full GST rate. RRE uses IGST when the party\'s state differs from yours.', related: [44, 47] },
  { n: 47, cat: C.H, module: 'gst', who: 'staff', base: 'gst-not-calculating', q: 'Why is GST not calculating?', alt: ['gst not calculating', 'gst wrong', 'no gst on invoice', 'tax not coming', 'gst calculation error'],
    a: 'GST comes from the stock item\'s GST rate and the party\'s state (place of supply). Check the item\'s GST rate, the party\'s State and GSTIN, your company GSTIN (Alt+K), and enter the items in invoice mode. If it continues, request support.', related: [49, 46] },
  { n: 48, cat: C.H, module: 'gst', who: 'staff', base: 'gst-portal', q: 'How do I view GST reports?', alt: ['gst report', 'gstr1', 'gstr 3b', 'gst return', 'view gst'],
    a: 'Go To "GST Portal (GSTR-1 & 3B)" (Reports > Display More Reports > Statutory Reports) and choose the period.', related: [47, 43] },
  { n: 49, cat: C.H, module: 'gst', who: 'staff', perm: 'canEditVouchers', q: 'Can I change the GST rate?', alt: ['change gst rate', 'update tax rate', 'set gst rate for an item', 'edit gst percentage'],
    a: 'Yes, for authorised users: the rate is set on each stock item (Masters > Alter > Stock Items & RRE Inventory, open the item, change its GST rate). Use the rate that the law sets for that supply; a changed rate applies to new invoices, not to ones already posted.', related: [47, 38] },

  // I. Financial reports
  { n: 50, cat: C.I, module: 'pnl', who: 'staff', q: 'What is Profit and Loss?', alt: ['profit and loss meaning', 'p&l meaning', 'what is p and l', 'income statement', 'profit and loss'],
    a: 'Profit and Loss summarises income and expenses over a period to show the business\'s profit or loss (gross profit from trading, then net profit after other expenses).', related: [51, 52, 53] },
  { n: 51, cat: C.I, module: 'pnl', who: 'staff', base: 'pl-view', q: 'How do I view Profit and Loss?', alt: ['view profit and loss', 'open p&l', 'check profit', 'net profit', 'how do i check profit and loss'],
    a: 'Reports > Profit & Loss A/c (key P), then choose the accounting period (Alt+F2).', related: [50, 53, 54] },
  { n: 52, cat: C.I, module: 'balance_sheet', who: 'staff', base: 'bs-view', q: 'What is a Balance Sheet?', alt: ['balance sheet meaning', 'what is balance sheet', 'assets and liabilities', 'view balance sheet'],
    a: 'A Balance Sheet shows the company\'s assets, liabilities and capital (equity) as on a date. In RRE: Reports > Balance Sheet (key B).', related: [50, 54] },
  { n: 53, cat: C.I, module: 'reports', who: 'staff', base: 'rep-wrong-figures', q: 'Why is my Profit and Loss amount incorrect?', alt: ['profit wrong', 'p&l incorrect', 'report figures wrong', 'balance sheet not tallying'],
    a: 'Check the period (Alt+F2), the ledger groups (an expense under a wrong group changes the result), vouchers not posted yet, and the entries themselves. Click the figure to see the vouchers behind it.', related: [51, 54] },
  { n: 54, cat: C.I, module: 'reports', who: 'staff', perm: 'canViewFinancials', q: 'Can I click an amount in a financial report to see its details?', alt: ['drill down', 'click amount details', 'see details of amount', 'where does this figure come from'],
    a: 'Yes. Click any amount in a report (Balance Sheet, Profit & Loss, Trial Balance, Day Book, dashboard): it opens the ledgers and vouchers behind it, down to the voucher itself.', open: { goto: 'Profit & Loss A/c' }, related: [51, 52] },
  { n: 55, cat: C.I, module: 'reports', who: 'staff', perm: 'canViewFinancials', q: 'How do I export reports?', alt: ['export report', 'download report', 'report to excel', 'csv export', 'pdf of report', 'print report'],
    a: 'Use the Report Center (Go To "Report Center (PDF / CSV)") to download a report as PDF or CSV; the Day Book has Export CSV; Alt+P prints the report on screen; Data (Alt+Y) exports your data as CSV.', open: { goto: 'Report Center (PDF / CSV)' }, related: [51, 33] },

  // J. PDF and Excel import
  { n: 56, cat: C.J, module: 'import', who: 'staff', base: 'imp-upload', q: 'How do I upload a PDF invoice?', alt: ['upload pdf', 'import invoice', 'upload bill', 'import pdf', 'scan invoice', 'upload document'],
    a: 'Import (Alt+O) in the top bar: choose the PDF, RRE reads it and shows a preview (type, figures, the ledgers it will create, anything missing); correct what needs review and click Import.', related: [57, 58, 59, 63] },
  { n: 57, cat: C.J, module: 'import', who: 'staff', q: 'Can RRE Tally automatically read an invoice?', alt: ['read invoice automatically', 'auto read pdf', 'extract invoice data', 'ocr invoice'],
    a: 'Yes. Import Documents reads the invoice number, date, seller and buyer with GSTINs, items, quantities, prices, taxes and totals (scanned pages through OCR). Everything is shown for you to check; nothing is posted until you click Import.', related: [56, 61] },
  { n: 58, cat: C.J, module: 'import', who: 'staff', base: 'imp-no-ledger', q: 'Why am I getting a No Ledger Found error?', alt: ['no ledger found', 'ledger not found', 'ledger does not exist', 'party not found'],
    a: 'A name in the file is not one of your ledgers. RRE matches by GSTIN and by name (any spelling) and creates new customers / suppliers itself; for anything else, pick the ledger or its group under "New ledgers" in the preview, then Re-check.', related: [56, 19] },
  { n: 59, cat: C.J, module: 'import', who: 'staff', base: 'imp-no-date', q: 'Why is my invoice date missing?', alt: ['no date found', 'date missing', 'invoice date not read', 'date not found'],
    a: 'The document has no date RRE could read (or the scan is unclear). RRE never makes one up: type the date in that row, or choose a date for undated documents, then Re-check and Import.', related: [56, 62] },
  { n: 60, cat: C.J, module: 'import', who: 'staff', q: 'Can I upload Excel files?', alt: ['upload excel', 'import excel', 'import xlsx', 'import csv', 'upload spreadsheet'],
    a: 'Yes. Import (Alt+O) accepts Excel (.xlsx / .xls) and CSV: registers, day books (Tally, Zoho), bank statements, party and stock lists. Check the detected type and columns in the preview, then Import.', open: { fn: 'openDocImport' }, related: [56, 61] },
  { n: 61, cat: C.J, module: 'import', who: 'staff', q: 'Will uploaded invoices automatically update Sales and Purchases?', alt: ['does import update sales', 'imported invoice in reports', 'will dashboard update after import', 'import updates books'],
    a: 'Yes, once you click Import: the vouchers are posted through the normal posting, so Sales / Purchases, the party ledgers, Day Book, stock, GST reports, Profit & Loss and the dashboard all include them. "Goes to" in the preview lists where.', related: [56, 63] },
  { n: 62, cat: C.J, module: 'import', who: 'staff', base: 'imp-failed', q: 'Why did my PDF upload fail?', alt: ['pdf upload failed', 'import failed', 'file not read', 'upload error'],
    a: 'Check the file type (PDF, Excel, CSV, image), that it is not password-protected or damaged, and that a scan is readable. Rows marked "needs review" say exactly what is missing. If it continues, contact support with the message.', related: [56, 72] },
  { n: 63, cat: C.J, module: 'import', who: 'staff', q: 'Can I upload the same invoice twice?', alt: ['duplicate upload', 'upload twice', 'same file again', 'duplicate invoice'],
    a: 'Avoid it: RRE warns that the file was already imported and marks invoices already in your books as duplicates, which are not posted again.', related: [56, 61] },

  // K. Customer support and customer portal
  { n: 64, cat: C.K, module: 'portal', who: 'customer', base: 'portal-payments', q: 'How can I check my purchase history?', alt: ['my purchase history', 'past orders', 'what did i buy', 'my payments'],
    a: 'In your customer portal open Purchase History.', related: [66, 65] },
  { n: 65, cat: C.K, module: 'portal', who: 'customer', base: 'portal-track', q: 'How do I track my package?', alt: ['track package', 'track order', 'where is my order', 'delivery status'],
    a: 'Open Track Packages in the customer portal and pick the order to see its delivery status and tracking number.', related: [64] },
  { n: 66, cat: C.K, module: 'portal', who: 'customer', base: 'portal-invoices', q: 'Can I view my invoices?', alt: ['my invoices', 'view invoices', 'download invoice', 'invoice copy', 'how can i see invoices'],
    a: 'Yes: open My Invoices in the customer portal (also listed in Purchase History).', related: [64] },
  { n: 67, cat: C.K, module: 'portal', who: 'customer', q: 'Can customers use accounting features?', alt: ['can i see accounts', 'customer access', 'what can customers see'],
    a: 'Customers use the features of their portal: products, orders, packages, invoices, purchase history and their profile. The company\'s books, administration and other customers\' records are not available to them.', related: [64, 66] },

  // L. AI assistant and support
  { n: 68, cat: C.L, module: 'ai', who: 'all', base: 'ai-voice', q: 'How do I use the AI Voice Assistant?', alt: ['voice assistant', 'speak to rre', 'voice command', 'microphone'],
    a: 'Click the 🎙 button at the bottom left (Alt+Shift+V), allow the microphone and speak; you can also type when voice is unavailable.', related: [69, 70] },
  { n: 69, cat: C.L, module: 'ai', who: 'all', q: 'Can I ask questions in my own language?', alt: ['other languages', 'tamil', 'hindi', 'my language', 'multilingual', 'change language'],
    a: 'Yes. The voice assistant and Help & Support understand English, Tamil, Hindi, Telugu, Malayalam, Kannada, Bengali, Marathi, Gujarati, Punjabi, Urdu, Arabic, French, German, Spanish, Chinese, Japanese and Korean. Choose the reply language in the voice assistant\'s settings; detailed steps are shown in English.', related: [68] },
  { n: 70, cat: C.L, module: 'ai', who: 'staff', perm: 'canCreateVouchers', q: 'Can the AI create a voucher for me?', alt: ['ai voucher', 'create entry with ai', 'draft voucher', 'ai make entry'],
    a: 'Yes. Describe the transaction to the AI Copilot (Alt+A), e.g. "Paid Office Rent 15000 via Bank", or say it to the voice assistant. It prepares the voucher and asks for anything missing; nothing is saved until you check it and confirm.', open: { fn: 'toggleAiCopilot' }, related: [68, 71] },
  { n: 71, cat: C.L, module: 'ai', who: 'staff', q: 'Can the AI explain an accounting report?', alt: ['explain report', 'ai explain profit', 'what does this figure mean', 'explain balance sheet'],
    a: 'Yes. Ask the AI Copilot (Alt+A) about a report or a figure ("What is our net profit?"); it answers from your own books, within your permissions. Clicking a figure in a report shows the entries behind it.', open: { fn: 'toggleAiCopilot' }, related: [54, 70] },
  { n: 72, cat: C.L, module: 'getting_started', who: 'all', q: 'How do I contact support?', alt: ['contact support', 'help desk', 'raise a ticket', 'create support ticket', 'talk to a person', 'customer care'],
    a: 'Open Help & Support (the ? button, Shift+F1), go to My tickets and click New ticket (or "Create a support ticket" under an answer). Describe the problem and attach a screenshot if needed; replies appear in My tickets.', related: [9, 62] },

  // M. Technical troubleshooting
  { n: 73, cat: C.M, module: 'settings', who: 'all', q: 'Why is RRE Tally loading slowly?', alt: ['slow', 'loading slowly', 'app is slow', 'takes long to load'],
    a: 'Check the network connection to the RRE server, the browser (close unused tabs) and the computer running RRE (Data > System Health). If it continues, report the screen and the action where it is slow in a support ticket.', related: [76, 75] },
  { n: 74, cat: C.M, module: 'settings', who: 'staff', base: 'trouble-other-device', q: 'Why is my data not appearing on another device?', alt: ['data not on other device', 'not synced', 'other computer different data', 'not syncing'],
    a: 'Both devices must open the same RRE server address, with the same account and company. Check the connection; a screen updates itself when another device saves.', related: [4, 10] },
  { n: 75, cat: C.M, module: 'settings', who: 'staff', base: 'trouble-database', q: 'Why am I getting a database error?', alt: ['database error', 'database connection', 'server error', 'failed to fetch'],
    a: 'The page could not reach the server, or the server its database. Do not keep submitting the same transaction (a voucher is saved completely or not at all). Note the message and contact support.', related: [76, 72] },
  { n: 76, cat: C.M, module: 'settings', who: 'all', q: 'What should I do if the application freezes?', alt: ['app frozen', 'not responding', 'hangs', 'stuck', 'screen frozen'],
    a: 'Wait a moment and check the connection. Before reloading, note any entry you have not saved (a voucher is saved only when it says so). Reload the page; if it keeps happening, create a support ticket.', related: [73, 75] },
  { n: 77, cat: C.M, module: 'settings', who: 'all', q: 'Is my data safe?', alt: ['data security', 'is it secure', 'safe data', 'privacy', 'who can see my data'],
    a: 'RRE protects your data with sign-in, roles and module limits, separate books per company, passwords stored only as secure hashes (nobody, administrators included, can read them) and backups (Data > Capture Snapshot). Never share your password or verification codes.', related: [9, 16] }
];

const slugOf = (f) => f.base || `faq-q${f.n}`;
const bySlugN = new Map(FAQ.map((f) => [f.n, slugOf(f)]));
// the knowledge-base form (engine.js) of each prebuilt FAQ
const ARTICLES = FAQ.map((f) => ({ id: slugOf(f), n: f.n, category: f.cat, q: f.q, alt: f.alt || [], a: f.a, steps: f.steps || null, module: f.module, who: f.who, perm: f.perm, open: f.open, base: f.base || null, related: (f.related || []).map((n) => bySlugN.get(n)).filter(Boolean) }));
// the old built-in categories -> these
const CATEGORY_OF = { 'Getting Started': C.A, 'Account and Login': C.B, 'Company Management': C.C, 'Ledger Management': C.D, Vouchers: C.E, 'Day Book': C.E, Sales: C.F, Purchases: C.F, Inventory: C.G,
  'GST and Taxation': C.H, 'Profit and Loss': C.I, 'Balance Sheet': C.I, Reports: C.I, 'PDF and Excel Import': C.J, 'Customer Portal': C.K, 'Employee Management': 'Employee Management', 'AI Features': C.L, Troubleshooting: C.M, Settings: 'Settings' };

module.exports = { FAQ, ARTICLES, CATEGORIES, CATEGORY_OF, VERSION: 1 };
