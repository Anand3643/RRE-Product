/**
 * RRE Tally — Support Centre: the built-in knowledge base. DATA ONLY.
 *
 * Every article describes a screen, menu, key or message that EXISTS in this application (the Gateway menu in public/index.html,
 * the Go To list GOTO_REGISTRY in public/app.js, the role permissions in core/db.js, the import / GST / voice / portal modules).
 * When a screen is renamed or a feature added, change it here (and test_support.js checks that every "open" target still exists).
 * Administrators add their own FAQs, or override one of these, in the Support Centre (stored in support_faqs).
 *
 * Fields
 *   id        stable key (an administrator's FAQ with the same id replaces it)
 *   category  one of CATEGORIES
 *   q         the question as a user asks it;  alt: other ways of asking (also typo-tolerant matching)
 *   a         the short answer;  steps: what to do, in order, with the real menu names
 *   module    the part of the app (also used for "where am I" context and the user's module access)
 *   who       'all' | 'staff' | 'admin' | 'customer';  perm: a permission the role must have (core/db.js getRolePermissions)
 *   open      where "Open this screen" goes: { goto: '<Go To title>' } | { fn: '<whitelisted function>', arg } | { portal: '<page>' }
 *   related   ids;  concepts: voice lexicon concepts (multilingual matching);  trouble: error messages / symptoms this explains
 *   causes    for troubleshooting: { confirmed_if: [...], possible: [...] }
 */
const UPDATED = '2026-12-01';

const CATEGORIES = ['Getting Started', 'Account and Login', 'Company Management', 'Ledger Management', 'Vouchers', 'Sales', 'Purchases', 'Inventory',
  'GST and Taxation', 'Day Book', 'Profit and Loss', 'Balance Sheet', 'Reports', 'PDF and Excel Import', 'Customer Portal', 'Employee Management',
  'AI Features', 'Troubleshooting', 'Settings'];

// the parts of the app, the screen ids that belong to them, and the user module that grants them (null = everyone)
const MODULES = {
  getting_started: { label: 'Getting started', views: ['view-gateway', 'view-dashboard'], grant: null },
  login: { label: 'Sign-in & password', views: ['view-login'], grant: null },
  company: { label: 'Company', views: [], grant: null },
  ledgers: { label: 'Ledgers & groups', views: ['view-chart-accounts'], grant: 'accounting' },
  vouchers: { label: 'Vouchers', views: ['view-voucher'], grant: 'accounting' },
  sales: { label: 'Sales', views: [], grant: 'accounting' },
  purchases: { label: 'Purchases', views: [], grant: 'accounting' },
  inventory: { label: 'Inventory', views: ['view-stock-summary'], grant: 'inventory' },
  gst: { label: 'GST', views: ['view-gst'], grant: 'banking' },
  daybook: { label: 'Day Book', views: ['view-daybook'], grant: 'reports' },
  pnl: { label: 'Profit & Loss', views: ['view-profit-loss'], grant: 'reports' },
  balance_sheet: { label: 'Balance Sheet', views: ['view-balance-sheet', 'view-trial-balance'], grant: 'reports' },
  reports: { label: 'Reports', views: ['view-ratio-analysis', 'view-outstandings', 'view-report-center', 'view-display-more'], grant: 'reports' },
  banking: { label: 'Banking', views: ['view-bank-recon'], grant: 'banking' },
  import: { label: 'Import Documents', views: ['view-doc-import'], grant: null },
  quotations: { label: 'Quotations', views: ['view-quotations', 'view-quotation-editor'], grant: 'quotations' },
  portal: { label: 'Customer portal', views: [], grant: null },
  users: { label: 'Users & employees', views: [], grant: null },
  ai: { label: 'AI features', views: ['view-ai-workspace'], grant: null },
  settings: { label: 'Settings', views: [], grant: null },
  data: { label: 'Data, backup & year end', views: [], grant: null }
};

const A = [
  // ---------------------------------------------------------------- Getting Started
  { id: 'start-gateway', category: 'Getting Started', module: 'getting_started', who: 'staff', concepts: ['DASHBOARD'],
    q: 'How do I get around RRE Tally?', alt: ['where do i start', 'main menu', 'gateway', 'navigation', 'how to use this software', 'getting started', 'first steps'],
    a: 'Everything starts from the Gateway of RRE Entries. Each menu item has a highlighted hotkey letter, and Go To (Alt+G) jumps to any screen by name.',
    steps: ['Press Esc until you are on the Gateway of RRE Entries.', 'Use the sections: Masters (Create / Alter / Chart of Accounts), Transactions (Vouchers, Day Book, Quotations), Utilities (Banking, Import Documents) and Reports.', 'Press the highlighted letter of a menu item, or click it.', 'Press Alt+G (Go To) and type a screen name, e.g. "Day Book", to jump straight there.', 'Press F1 for the list of function keys (F4 Contra … F9 Purchase).'],
    open: { fn: 'openGoToModal' }, related: ['start-shortcuts', 'start-first-setup', 'ai-search'] },
  { id: 'start-shortcuts', category: 'Getting Started', module: 'getting_started', who: 'staff',
    q: 'What are the keyboard shortcuts?', alt: ['hotkeys', 'function keys', 'f keys', 'shortcut keys', 'keyboard', 'shortcut for payment', 'shortcut for sales', 'which key', 'what key opens'],
    a: 'F2 date, F3 company, F4 Contra, F5 Payment, F6 Receipt, F7 Journal, F8 Sales, F9 Purchase, Alt+F5 Debit Note, Alt+F6 Credit Note, F11 features, F12 configuration, Alt+G Go To, Alt+C create a master, Ctrl+A save, Esc back.',
    steps: ['Press F1 (or Help in the top bar) to see the full list of keys.', 'Inside a voucher, Ctrl+A or Enter accepts (saves) it.', 'Esc goes back one screen; on the Gateway it leaves the company.'],
    open: { fn: 'openHelpModal' }, related: ['start-gateway', 'vch-create'] },
  { id: 'start-first-setup', category: 'Getting Started', module: 'getting_started', who: 'admin', perm: 'canAlterCompany',
    q: 'What should I set up first?', alt: ['new company setup', 'first time setup', 'initial setup', 'what should i set up first'],
    a: 'Set your company details and GSTIN, check the financial year, create your ledgers (customers, suppliers, bank) and stock items, then enter vouchers.',
    steps: ['Company (Alt+K in the top bar, or F3): fill in the company name, address, GSTIN and state.', 'F2 / Alt+F2: check the current date and the financial period.', 'Masters > Create (Alt+C): create customer, supplier and bank ledgers with their opening balances.', 'Masters > Create > Stock Item for the goods you buy and sell.', 'Transactions > Vouchers (F8 Sales, F9 Purchase …) to start entering.', 'Or bring existing data in with Import Documents (Alt+O).'],
    related: ['co-details', 'led-create', 'inv-stock-item', 'imp-upload'] },

  // ---------------------------------------------------------------- Account and Login
  { id: 'login-reset', category: 'Account and Login', module: 'login', who: 'all', concepts: ['PROFILE'],
    q: 'How do I reset my password?', alt: ['forgot password', 'change password', 'password reset', 'cant remember password', 'new password', 'reset password link'],
    a: 'Use "Forgot password?" on the sign-in page: a reset link is e-mailed to the address on your account. An administrator can also send you a password link from Users & Passwords.',
    steps: ['On the sign-in page, click "Forgot password?".', 'Enter your username or e-mail and click "Request a new link".', 'Open the e-mail and follow the link to choose a new password.', 'If no e-mail arrives (or your account has no e-mail), ask your administrator to send a password link from Users & Passwords.', 'If you were given a temporary password, RRE asks you to choose your own at the first sign-in.'],
    related: ['login-trouble', 'users-manage'] },
  { id: 'login-trouble', category: 'Troubleshooting', module: 'login', who: 'all', concepts: ['PROFILE'],
    q: 'I cannot sign in', alt: ['login problem', 'login not working', 'cannot login', 'wrong password', 'account locked', 'invalid username or password', 'sign in failed', 'unable to log in'],
    trouble: ['invalid username or password', 'account is locked', 'locked', 'too many attempts', 'account is inactive', 'deactivated', 'session expired', 'signed out'],
    a: 'Sign-in fails when the username or password is wrong, the account is locked after repeated failures, or an administrator has deactivated it.',
    causes: { confirmed_if: ['The message says the account is locked: after several failed attempts an account is locked for 15 minutes.', '"Invalid username or password": the username or password does not match.', 'The message says the account is inactive / deactivated: an administrator switched it off.'],
      possible: ['Caps Lock is on, or the username has a typing mistake.', 'Your session expired (you were signed out after a period of inactivity, or the company was switched).', 'You are using a temporary password that has expired.'] },
    steps: ['Check Caps Lock and the username, then try again.', 'Use "Forgot password?" to get a reset link.', 'If the account is locked or inactive, ask your administrator: in Users & Passwords they can unlock or reactivate it.', 'Still failing? Create a support ticket from this assistant.'],
    related: ['login-reset', 'users-manage'] },

  // ---------------------------------------------------------------- Company Management
  { id: 'co-details', category: 'Company Management', module: 'company', who: 'admin', perm: 'canAlterCompany',
    q: 'How do I change my company details and GSTIN?', alt: ['company gstin', 'set gstin', 'alter company', 'company name', 'company address', 'company info', 'edit company'],
    a: 'Open Company in the top bar (Alt+K) or press F3 to alter the loaded company: name, address, GSTIN, state and books beginning date.',
    steps: ['Click Company (Alt+K) in the top bar, or press F3.', 'Edit the name, address, GSTIN and state.', 'Save. GST invoices, GST reports and document import (telling your sales from purchases) use this GSTIN.'],
    open: { fn: 'openAlterCompany' }, related: ['co-switch', 'gst-not-calculating'] },
  { id: 'co-switch', category: 'Company Management', module: 'company', who: 'staff',
    q: 'How do I switch to another company or create a new one?', alt: ['multiple companies', 'change company', 'another company', 'switch company'],
    a: 'Use the "⇄ Companies" button beside the company name to list, switch or create companies. Each company has its own books.',
    steps: ['Click "⇄ Companies" beside the company name at the top.', 'Pick a company to switch to, or create a new one (administrators).', 'Switching signs everyone out of the previous company; sign in again.', 'Ctrl+F3 also switches / shuts the company.'],
    related: ['co-details'] },
  { id: 'co-backup', category: 'Company Management', module: 'data', who: 'admin', perm: 'canAlterCompany',
    q: 'How do I back up my data?', alt: ['backup', 'restore', 'snapshot', 'export data', 'data safety'],
    a: 'Data (Alt+Y) has Create Point-in-Time Snapshot Backup, the list of snapshots to restore from, CSV export and backup verification.',
    steps: ['Click Data (Alt+Y) in the top bar.', 'Click Capture Snapshot under "Create Point-in-Time Snapshot Backup".', 'Snapshots appear under "Available Point-in-Time Recovery Snapshots"; Refresh List shows the latest.', 'Keep a copy of the snapshot outside this computer as well.'],
    open: { fn: 'openDataMenuModal' }, related: ['co-yearend'] },
  { id: 'co-yearend', category: 'Company Management', module: 'data', who: 'admin', perm: 'canViewFinancials',
    q: 'How do I close the financial year?', alt: ['year end', 'year closing', 'new financial year', 'carry forward balances', 'opening balances next year'],
    a: 'The Year-End Closing assistant in the Data menu (Alt+Y) checks the books, shows the closing figures and downloads the opening-balance file for the next year. It never posts or locks anything by itself.',
    steps: ['Click Data (Alt+Y) and open Year-End Closing.', 'Review the checks it lists (unbalanced or unusual items) and fix them first.', 'Download the opening balances for the new year.'],
    open: { fn: 'openDataMenuModal' }, related: ['co-backup', 'bs-view'] },

  // ---------------------------------------------------------------- Ledger Management
  { id: 'led-create', category: 'Ledger Management', module: 'ledgers', who: 'staff', perm: 'canCreateVouchers', concepts: ['LEDGER', 'CREATE', 'CUSTOMER', 'SUPPLIER'],
    q: 'How do I create a ledger?', alt: ['new ledger', 'add ledger', 'create account', 'add customer', 'new customer', 'add supplier', 'new supplier', 'create party', 'ledger creation', 'create a ledger account'],
    a: 'Masters > Create (Alt+C) opens Ledger Creation: give the ledger a name, choose the group it belongs to, and add its opening balance and GST details.',
    steps: ['On the Gateway choose Masters > Create, or press Alt+C.', 'Choose Ledger.', 'Ledger Name: e.g. the customer or supplier name.', 'Under (Group): Sundry Debtors for a customer, Sundry Creditors for a supplier, Bank Accounts for a bank, an expense / income group for others ("+ New Group" if you need one).', 'Opening Balance (₹) and Type (Dr / Cr) if it carries a balance from before.', 'GSTIN / UIN and State for a registered customer or supplier.', 'Save. The ledger appears in the Chart of Accounts and can be used in vouchers.'],
    open: { goto: 'Create Ledger Account' }, related: ['led-alter', 'led-groups', 'led-statement'] },
  { id: 'led-alter', category: 'Ledger Management', module: 'ledgers', who: 'staff', perm: 'canEditVouchers', concepts: ['LEDGER'],
    q: 'How do I edit or delete a ledger?', alt: ['alter ledger', 'modify ledger', 'rename ledger', 'delete ledger', 'change ledger group', 'edit customer'],
    a: 'Masters > Alter (or the Chart of Accounts) opens a ledger for changes; "Delete ledger" removes a ledger that has no entries.',
    steps: ['On the Gateway choose Masters > Alter, or open the Chart of Accounts.', 'Pick the ledger.', 'Change the name, group, opening balance or GST details and save.', 'To remove it, click "Delete ledger". A ledger with history (vouchers) cannot be deleted.'],
    open: { goto: 'Master Alteration Hub' }, related: ['led-create', 'led-groups'] },
  { id: 'led-groups', category: 'Ledger Management', module: 'ledgers', who: 'staff', concepts: ['GROUP', 'LEDGER'],
    q: 'Which group should a ledger go under?', alt: ['account groups', 'chart of accounts', 'ledger group', 'sundry debtors', 'sundry creditors', 'create group'],
    a: 'Customers: Sundry Debtors. Suppliers: Sundry Creditors. Banks: Bank Accounts (overdraft: Bank OD A/c). Cash: Cash-in-hand. Taxes: Duties & Taxes. Expenses: Direct / Indirect Expenses. Income: Sales Accounts / Indirect Incomes. Unsure: Suspense A/c until you decide.',
    steps: ['Open the Chart of Accounts to see every group and its ledgers.', 'Create Account Group (from Go To) if you need a group of your own under one of these.', 'An imported ledger parked in Suspense A/c should be moved: Masters > Alter, change Under (Group).'],
    open: { goto: 'Chart of Accounts' }, related: ['led-create'] },
  { id: 'led-statement', category: 'Ledger Management', module: 'reports', who: 'staff', perm: 'canViewFinancials', concepts: ['LEDGER', 'REPORT'],
    q: 'How do I see a ledger statement or a party balance?', alt: ['ledger report', 'account statement', 'party balance', 'ledger balance', 'customer statement', 'who owes us'],
    a: 'Open the Chart of Accounts and click a ledger to see its statement (every voucher and the running balance). Outstanding bills are in Statements of Accounts (Outstandings).',
    steps: ['Open the Chart of Accounts (Gateway > Chart of Accounts).', 'Click the ledger: its vouchers, debits, credits and closing balance are listed; click an amount to open the voucher.', 'For what each customer owes bill by bill, open Bills Outstandings (Ageing).'],
    open: { goto: 'Chart of Accounts' }, related: ['rep-outstanding'] },

  // ---------------------------------------------------------------- Vouchers
  { id: 'vch-create', category: 'Vouchers', module: 'vouchers', who: 'staff', perm: 'canCreateVouchers', concepts: ['VOUCHER', 'CREATE', 'JOURNAL', 'PAYMENT', 'RECEIPT', 'CONTRA'],
    q: 'How do I enter a voucher?', alt: ['create voucher', 'new entry', 'record a transaction', 'payment entry', 'receipt entry', 'journal entry', 'contra entry', 'make an entry', 'post a voucher'],
    a: 'Transactions > Vouchers opens Accounting Voucher Creation. Pick the type with its key: F4 Contra, F5 Payment, F6 Receipt, F7 Journal, F8 Sales, F9 Purchase, Alt+F5 Debit Note, Alt+F6 Credit Note.',
    steps: ['On the Gateway choose Transactions > Vouchers (or press the voucher key, e.g. F5 for Payment).', 'Check the Voucher Type, Voucher No and Voucher Date (F2 changes the date).', 'Choose the Party A/c Name (debtor, creditor, cash or bank).', 'Add the Dr / Cr ledger lines ("Add Dr/Cr Entry Line"); total debit must equal total credit.', 'Type the Narration.', 'For a party, fill Bill-wise Details (New Ref for a new bill, Agst Ref to settle one).', 'Accept with Ctrl+A or Enter.'],
    open: { goto: 'Create Payment Voucher' }, related: ['sales-invoice', 'pur-invoice', 'vch-not-saving', 'vch-edit'] },
  { id: 'vch-edit', category: 'Vouchers', module: 'vouchers', who: 'staff', perm: 'canEditVouchers', concepts: ['VOUCHER'],
    q: 'How do I edit or delete a voucher?', alt: ['alter voucher', 'modify entry', 'change voucher', 'delete entry', 'cancel voucher', 'correct a voucher'],
    a: 'Find the voucher in the Day Book (or a ledger statement), open it, change it and accept. Deleting needs a role that may delete vouchers (Owner / Administrator).',
    steps: ['Open the Day Book and set the From / To dates (or search) to find the voucher.', 'Click it to open, change what is needed and accept (Ctrl+A).', 'To delete, use the delete option on the voucher; if you do not see it, your role cannot delete vouchers.'],
    open: { goto: 'Day Book' }, related: ['db-view', 'vch-not-saving'] },
  { id: 'vch-not-saving', category: 'Troubleshooting', module: 'vouchers', who: 'staff', concepts: ['VOUCHER'],
    q: 'Why is my voucher not saving?', alt: ['voucher not saving', 'cannot save voucher', 'entry not saved', 'save failed', 'voucher error', 'unable to accept voucher'],
    trouble: ['not balanced', 'debits', 'not equal', 'dr = cr', 'may not post', 'not permitted to perform this action', 'not allowed to post', 'negative stock', 'not enough stock', 'duplicate', 'voucher number already', 'required', 'party is required', 'date is outside'],
    a: 'A voucher is refused when its debits and credits are not equal, a required field is empty, your role may not post that voucher type, it would take stock below zero (when that is blocked), or it looks like a duplicate.',
    causes: { confirmed_if: ['"Not balanced: debits ₹… vs credits ₹…": the Dr and Cr totals differ.', '"… may not post … vouchers" or "… is not permitted to perform this action": your role does not include it.', '"Not enough stock …": negative stock is blocked for this company.'],
      possible: ['A required field (party, date, ledger) is empty.', 'The same party and reference number were already posted (duplicate warning).', 'The date is outside the current financial period.'] },
    steps: ['Read the message shown when you accept: it names the problem.', 'Check the totals of the Dr / Cr lines are equal.', 'Fill every field marked * (Voucher No, Voucher Date, Party).', 'For a stock shortage, record the purchase first, or ask an administrator about the negative stock setting.', 'If your role cannot post the type, ask your administrator.'],
    open: { goto: 'Create Sales Voucher (Tax Invoice)' }, related: ['vch-create', 'db-missing'] },

  // ---------------------------------------------------------------- Sales
  { id: 'sales-invoice', category: 'Sales', module: 'sales', who: 'staff', perm: 'canCreateVouchers', concepts: ['SALES', 'INVOICE', 'CREATE'],
    q: 'How do I create a sales invoice?', alt: ['new invoice', 'make invoice', 'sales voucher', 'tax invoice', 'bill a customer', 'sell items', 'raise an invoice', 'create bill'],
    a: 'Press F8 (or Transactions > Vouchers > F8: Sales). In invoice mode you choose the customer, add the items, and RRE works out the taxable value, CGST / SGST or IGST and round off.',
    steps: ['Press F8 (Create Sales Voucher).', 'Check the Voucher No and Voucher Date.', 'Choose the Party A/c Name (the customer). The State and GSTIN fill in from the ledger; GST Type shows Intra-State (CGST + SGST) or Inter-State (IGST).', 'Under Item Invoicing & Allocation: pick the Stock Item Name, Godown, quantity, Rate (₹) and Disc %; "Add Stock Item Row" for more.', 'Check the Subtotal (Taxable), the Output CGST / SGST or IGST and the Total Invoice Value.', 'Add a Reference / Bill No and Narration if you like.', 'Accept with Ctrl+A or Enter. Print with Alt+P.'],
    open: { goto: 'Create Sales Voucher (Tax Invoice)' }, related: ['sales-return', 'gst-not-calculating', 'quo-create', 'inv-stock-item'] },
  { id: 'sales-return', category: 'Sales', module: 'sales', who: 'staff', perm: 'canCreateVouchers', concepts: ['SALES', 'RETURN', 'CREDIT', 'NOTE'],
    q: 'How do I record a sales return or credit note?', alt: ['credit note', 'customer returned goods', 'sales return', 'return inward'],
    a: 'Press Alt+F6 (Credit Note — Sales Return). It reverses the sale, the output GST and the stock, against the original bill.',
    steps: ['Press Alt+F6.', 'Choose the customer.', 'Add the returned items (or the amount) the same way as on the invoice.', 'In Bill-wise Details choose Agst Ref and the original invoice.', 'Accept (Ctrl+A).'],
    open: { goto: 'Create Credit Note (Sales Return)' }, related: ['sales-invoice'] },
  { id: 'sales-receipt', category: 'Sales', module: 'sales', who: 'staff', perm: 'canCreateVouchers', concepts: ['RECEIPT', 'CUSTOMER'],
    q: 'How do I record money received from a customer?', alt: ['customer payment', 'receipt', 'payment received', 'collection', 'received money'],
    a: 'Press F6 (Receipt): debit the bank or cash, credit the customer, and settle their bill with Agst Ref.',
    steps: ['Press F6.', 'Choose the bank or cash it came into, and the customer.', 'Enter the amount.', 'Bill-wise Details: Agst Ref and the invoice it pays (Advance if no invoice yet).', 'Accept (Ctrl+A).'],
    open: { goto: 'Create Receipt Voucher' }, related: ['rep-outstanding', 'bank-recon'] },

  // ---------------------------------------------------------------- Purchases
  { id: 'pur-invoice', category: 'Purchases', module: 'purchases', who: 'staff', perm: 'canCreateVouchers', concepts: ['PURCHASE', 'INVOICE', 'CREATE', 'SUPPLIER'],
    q: 'How do I enter a purchase bill?', alt: ['purchase voucher', 'supplier bill', 'vendor bill', 'purchase invoice', 'record a purchase', 'bought goods'],
    a: 'Press F9 (Purchase). Choose the supplier, add the items with rates, and the input GST is worked out. You can also upload the bill with Import Documents.',
    steps: ['Press F9 (Create Purchase Voucher).', 'Enter the supplier\'s bill number in Reference / Bill No and the bill date.', 'Choose the Party A/c Name (the supplier).', 'Add the items, quantities and rates (stock goes up).', 'Check the input GST and the total against the supplier\'s bill.', 'Accept (Ctrl+A).', 'Faster: upload the PDF / Excel bill with Import Documents (Alt+O) and check the preview.'],
    open: { goto: 'Create Purchase Voucher' }, related: ['pur-payment', 'pur-return', 'imp-upload'] },
  { id: 'pur-payment', category: 'Purchases', module: 'purchases', who: 'staff', perm: 'canCreateVouchers', concepts: ['PAYMENT', 'SUPPLIER', 'EXPENSE'],
    q: 'How do I pay a supplier or record an expense?', alt: ['payment voucher', 'pay supplier', 'pay rent', 'expense entry', 'paid money', 'vendor payment'],
    a: 'Press F5 (Payment): debit the supplier or expense ledger, credit the bank or cash.',
    steps: ['Press F5.', 'Choose the bank or cash you paid from.', 'Choose the supplier (or the expense ledger, e.g. Office Rent) and the amount.', 'For a supplier, Bill-wise Details: Agst Ref and the bill you are paying.', 'Accept (Ctrl+A).'],
    open: { goto: 'Create Payment Voucher' }, related: ['pur-invoice', 'rep-outstanding'] },
  { id: 'pur-return', category: 'Purchases', module: 'purchases', who: 'staff', perm: 'canCreateVouchers', concepts: ['PURCHASE', 'RETURN', 'DEBIT', 'NOTE'],
    q: 'How do I return goods to a supplier (debit note)?', alt: ['debit note', 'purchase return', 'return outward', 'return to supplier'],
    a: 'Press Alt+F5 (Debit Note — Purchase Return). It reverses the purchase, the input GST and the stock.',
    steps: ['Press Alt+F5.', 'Choose the supplier and the returned items.', 'Bill-wise Details: Agst Ref and the supplier\'s bill.', 'Accept (Ctrl+A).'],
    open: { goto: 'Create Debit Note (Purchase Return)' }, related: ['pur-invoice'] },

  // ---------------------------------------------------------------- Inventory
  { id: 'inv-check', category: 'Inventory', module: 'inventory', who: 'staff', concepts: ['STOCK', 'INVENTORY', 'AVAILABLE'],
    q: 'How do I check my stock?', alt: ['check inventory', 'stock summary', 'stock in hand', 'closing stock', 'stock levels', 'how much stock', 'inventory report', 'stock value'],
    a: 'Reports > Stock Summary shows every item\'s quantity and value. RRE Inventory (on the Gateway) has Stock levels by warehouse, transfers and orders.',
    steps: ['On the Gateway choose Reports > Stock Summary (or Go To "Stock Summary").', 'Each item shows its quantity in hand, rate and value; click an item for its movements.', 'For stock per warehouse, open RRE Inventory > Stock levels.'],
    open: { goto: 'Stock Summary' }, related: ['inv-stock-item', 'inv-not-updating', 'inv-orders'] },
  { id: 'inv-stock-item', category: 'Inventory', module: 'inventory', who: 'staff', perm: 'canCreateVouchers', concepts: ['STOCK_ITEM', 'CREATE', 'PRODUCTS'],
    q: 'How do I add a stock item or product?', alt: ['new item', 'create product', 'add product', 'create stock item', 'new stock item', 'add item'],
    a: 'Masters > Create > Stock Item (Alt+I from Go To): name, stock group, unit, HSN code, GST rate and opening quantity / rate.',
    steps: ['Go To (Alt+G) > Create Stock Item, or Masters > Create.', 'Enter the name, stock group and unit of measure.', 'HSN code and GST rate (used on invoices).', 'Opening quantity and rate if you already hold stock.', 'Save.'],
    open: { goto: 'Create Stock Item' }, related: ['inv-check', 'sales-invoice'] },
  { id: 'inv-orders', category: 'Inventory', module: 'inventory', who: 'staff', concepts: ['ORDER', 'WAREHOUSE', 'INVENTORY'],
    q: 'How do I create a purchase order or sales order?', alt: ['purchase order', 'sales order', 'warehouse', 'stock transfer', 'receive goods', 'rre inventory'],
    a: 'RRE Inventory (on the Gateway) has Items, Stock levels, Warehouses, Stock Transfers, Sales orders and Purchase orders. An order is a draft until goods are received or invoiced; then it becomes a voucher.',
    steps: ['On the Gateway open RRE Inventory.', 'Choose Purchase orders or Sales orders and create a new one: party, warehouse, items, quantities, rates.', 'Confirm the order, then receive goods / invoice it there: that posts the purchase or sale.'],
    open: { fn: 'RREInventoryGo', arg: '/admin' }, related: ['inv-check'] },
  { id: 'inv-not-updating', category: 'Troubleshooting', module: 'inventory', who: 'staff', concepts: ['STOCK', 'INVENTORY'],
    q: 'Why is my stock not updating?', alt: ['inventory not updating', 'stock not changing', 'stock wrong', 'quantity not reduced', 'stock not increasing'],
    trouble: ['posted without a stock movement', 'is not a stock item', 'stock not updating'],
    a: 'Stock moves only when a voucher has item lines for a stock item. A voucher posted with ledger lines only (or an item that is not a stock item, such as a service) changes the accounts but not the stock.',
    causes: { confirmed_if: ['An import said "… is not a stock item: posted without a stock movement".'],
      possible: ['The sale / purchase was entered in manual (ledger) mode without item lines.', 'The item name on the voucher is a different item (a near-duplicate).', 'The voucher is dated outside the period shown in the Stock Summary.'] },
    steps: ['Open the voucher from the Day Book and check it has item lines.', 'Create the item (Create Stock Item) and enter it on the voucher if it was missing.', 'Check the Stock Summary period.', 'Physical count differs? Record a stock adjustment in RRE Inventory.'],
    open: { goto: 'Stock Summary' }, related: ['inv-check', 'inv-stock-item'] },

  // ---------------------------------------------------------------- GST
  { id: 'gst-portal', category: 'GST and Taxation', module: 'gst', who: 'staff', perm: 'canViewFinancials', concepts: ['GST', 'REPORT'],
    q: 'How do I see GSTR-1 and GSTR-3B?', alt: ['gst report', 'gstr1', 'gstr 3b', 'gst return', 'tax report', 'output tax', 'input tax credit', 'itc'],
    a: 'Reports > Display More Reports > Statutory Reports (GST Portal), or Go To "GST Portal (GSTR-1 & 3B)": GSTR-1 lists your sales invoices (B2B by GSTIN), GSTR-3B shows output tax, input tax credit and the net payable.',
    steps: ['Go To (Alt+G) > GST Portal (GSTR-1 & 3B).', 'GSTR-1: your sales and credit notes; GSTR-3B: tax on sales, input tax credit on purchases and the tax payable.', 'Upload the GSTR-2B from the GST website (JSON or Excel) with Import Documents to reconcile it with your purchases.'],
    open: { goto: 'GST Portal (GSTR-1 & 3B)' }, related: ['gst-not-calculating', 'gst-2b'] },
  { id: 'gst-not-calculating', category: 'GST and Taxation', module: 'gst', who: 'staff', concepts: ['GST'],
    q: 'Why is GST not calculating?', alt: ['gst not calculating', 'gst wrong', 'no gst on invoice', 'igst instead of cgst', 'cgst sgst missing', 'tax not coming', 'wrong tax'],
    trouble: ['gst not calculating', 'gst rate', 'no output', 'no input', 'igst', 'not a standard rate', 'tax ledger'],
    a: 'GST on an invoice comes from the stock item\'s GST rate and the party\'s state. CGST + SGST is used when the party is in your state, IGST when it is in another state.',
    causes: { confirmed_if: ['The item\'s GST rate is 0 or empty in its stock item master.', 'The voucher was entered in manual (ledger) mode: no item lines, so no automatic tax.'],
      possible: ['The party ledger has the wrong State / GSTIN, so the wrong tax type (IGST vs CGST + SGST) is chosen.', 'Your company GSTIN / state is not set (Company, Alt+K).', 'There is no tax ledger for that rate yet (Output / Input CGST x%): create it, or import a document that creates it.'] },
    steps: ['Open the stock item (Masters > Alter) and check its GST rate and HSN.', 'Open the party ledger and check its State and GSTIN.', 'Check your company GSTIN and state (Company, Alt+K).', 'Use invoice mode on the voucher (item lines), not manual ledger lines.', 'Re-enter the item line so the tax is worked out again.'],
    open: { goto: 'Create Sales Voucher (Tax Invoice)' }, related: ['gst-portal', 'co-details', 'inv-stock-item'] },
  { id: 'gst-2b', category: 'GST and Taxation', module: 'gst', who: 'staff', perm: 'canViewFinancials', concepts: ['GST', 'PURCHASE'],
    q: 'How do I reconcile GSTR-2B with my purchases?', alt: ['gstr 2b', 'gstr2b reconciliation', 'match itc', '2b mismatch', 'gstr2a'],
    a: 'Upload the GSTR-2B file from the GST website (portal JSON, Excel or PDF) with Import Documents. RRE matches it with your purchase vouchers and saves the result in the GST Portal; nothing is posted.',
    steps: ['Download GSTR-2B from the GST website.', 'Import (Alt+O) and choose the file.', 'The preview shows matched, different amounts, in 2B but not in your books, and in your books but not in 2B.', 'Click "Save reconciliation to the GST Portal", then open it there.'],
    open: { fn: 'openDocImport' }, related: ['gst-portal', 'imp-upload'] },

  // ---------------------------------------------------------------- Day Book
  { id: 'db-view', category: 'Day Book', module: 'daybook', who: 'staff', perm: 'canViewFinancials', concepts: ['DAYBOOK'],
    q: 'How do I see all vouchers in the Day Book?', alt: ['day book', 'daybook', 'all entries', 'list of vouchers', 'transactions list', 'find a voucher'],
    a: 'Transactions > Day Book lists the vouchers between the From and To dates, with filters for voucher type, ledger and a search box. Export CSV and Print are on the same screen.',
    steps: ['On the Gateway choose Transactions > Day Book (or press K / Go To "Day Book").', 'Set From and To to the dates you need.', 'Filter by voucher type or ledger, or type in the search box (number, party, amount).', 'Click a voucher to open it; click an amount to see where it comes from.', 'Export CSV or Print from the top of the list.'],
    open: { goto: 'Day Book' }, related: ['db-missing', 'vch-edit'] },
  { id: 'db-missing', category: 'Day Book', module: 'daybook', who: 'staff', concepts: ['DAYBOOK', 'VOUCHER'],
    q: 'Why is my voucher not appearing in the Day Book?', alt: ['voucher not in day book', 'entry missing', 'cannot find voucher', 'voucher disappeared', 'daybook empty', 'not showing in day book'],
    trouble: ['not appearing in day book', 'missing from day book', 'day book empty'],
    a: 'The Day Book shows only the vouchers between its From and To dates that match its filters. A voucher dated outside those dates, filtered out by type / ledger / search, or never actually saved will not appear.',
    causes: { confirmed_if: ['The voucher date is outside the Day Book\'s From–To dates.', 'A voucher type, ledger or search filter is set.'],
      possible: ['The voucher was not saved (the accept showed an error).', 'It is waiting for approval (Data > Approvals) or is a recurring draft not yet confirmed.', 'It was entered in another company (⇄ Companies).', 'Another device is using a different server or company (see "data not showing on another device").'] },
    steps: ['Widen the From / To dates (e.g. the whole financial year).', 'Clear the voucher type, ledger and search filters.', 'Search for the voucher number or party.', 'Check Data (Alt+Y) > Approvals for vouchers waiting for a decision.', 'Check you are in the right company.'],
    open: { goto: 'Day Book' }, related: ['db-view', 'vch-not-saving', 'trouble-other-device'] },

  // ---------------------------------------------------------------- Profit and Loss / Balance Sheet / Reports
  { id: 'pl-view', category: 'Profit and Loss', module: 'pnl', who: 'staff', perm: 'canViewFinancials', concepts: ['PROFIT', 'LOSS', 'REPORT'],
    q: 'How do I check Profit and Loss?', alt: ['profit and loss', 'p&l', 'pnl', 'net profit', 'income statement', 'gross profit', 'how much profit'],
    a: 'Reports > Profit & Loss A/c shows the trading account (sales, purchases, stock, gross profit) and the net profit after expenses for the period.',
    steps: ['On the Gateway choose Reports > Profit & Loss A/c (or Go To "Profit & Loss A/c", key P).', 'Check the period at the top (Alt+F2 changes it).', 'Click any amount to drill down to the ledgers and vouchers behind it.', 'Print with Alt+P.'],
    open: { goto: 'Profit & Loss A/c' }, related: ['bs-view', 'rep-ratio', 'rep-wrong-figures'] },
  { id: 'bs-view', category: 'Balance Sheet', module: 'balance_sheet', who: 'staff', perm: 'canViewFinancials', concepts: ['BALANCE_SHEET', 'TRIAL_BALANCE'],
    q: 'How do I view the Balance Sheet?', alt: ['balance sheet', 'assets and liabilities', 'trial balance', 'financial position', 'capital account'],
    a: 'Reports > Balance Sheet shows assets and liabilities as on a date in Schedule III format; Trial Balance (Display More Reports) lists every ledger\'s Dr / Cr balance.',
    steps: ['On the Gateway choose Reports > Balance Sheet (key B).', 'Click a group or amount to see the ledgers in it.', 'For the Trial Balance: Reports > Display More Reports > Trial Balance (Dr = Cr).', 'Print with Alt+P.'],
    open: { goto: 'Balance Sheet' }, related: ['pl-view', 'rep-wrong-figures'] },
  { id: 'rep-outstanding', category: 'Reports', module: 'reports', who: 'staff', perm: 'canViewFinancials', concepts: ['OUTSTANDING', 'CUSTOMER', 'SUPPLIER'],
    q: 'How do I see who owes me money (outstandings)?', alt: ['outstanding', 'receivables', 'payables', 'ageing', 'pending bills', 'debtors', 'overdue bills', 'who owes'],
    a: 'Display More Reports > Statements of Accounts (Outstandings), or Go To "Bills Outstandings (Ageing)", lists unpaid bills per customer and supplier with their age.',
    steps: ['Go To (Alt+G) > Bills Outstandings (Ageing).', 'Receivables (customers) and payables (suppliers) are listed bill by bill with how long they are overdue.', 'Settle a bill with a Receipt / Payment using Agst Ref.'],
    open: { goto: 'Bills Outstandings (Ageing)' }, related: ['sales-receipt', 'pur-payment'] },
  { id: 'rep-ratio', category: 'Reports', module: 'reports', who: 'staff', perm: 'canViewFinancials', concepts: ['REPORT'],
    q: 'Which other reports are there and how do I print or export them?', alt: ['reports list', 'ratio analysis', 'report generator', 'which reports are there'],
    a: 'Reports: Balance Sheet, Profit & Loss A/c, Stock Summary, Ratio Analysis and Display More Reports (Trial Balance, Day Book, Cash/Bank Books, Account Books, Outstandings, GST Portal, BRS). Report Generator (Transactions) makes PDF / CSV reports; Alt+P prints, Data (Alt+Y) exports CSV.',
    steps: ['On the Gateway look at the Reports section, or Display More Reports.', 'Report Generator: choose the report and period, download PDF or CSV.', 'Alt+P prints the report on screen.'],
    open: { goto: 'Ratio Analysis' }, related: ['pl-view', 'bs-view', 'db-view'] },
  { id: 'rep-wrong-figures', category: 'Troubleshooting', module: 'reports', who: 'staff', concepts: ['REPORT', 'PROFIT'],
    q: 'Why are my report figures wrong?', alt: ['report not matching', 'balance sheet not tallying', 'wrong profit', 'difference in balance sheet', 'figures incorrect', 'trial balance difference'],
    trouble: ['difference in opening balance', 'not tallying', 'does not tally', 'difference'],
    a: 'Reports are built from the posted vouchers and the ledgers\' opening balances, for the period chosen. Wrong figures usually come from the period, an opening balance difference, or an entry posted to the wrong ledger.',
    causes: { confirmed_if: ['The Balance Sheet shows a "Difference in opening balances": the opening Dr and Cr balances you entered do not match.'],
      possible: ['The period (Alt+F2) is not the one you expect.', 'A voucher went to the wrong ledger or group (e.g. an expense under a liability group).', 'Imported ledgers are still in Suspense A/c.', 'A duplicate voucher was posted twice.'] },
    steps: ['Check the period at the top of the report.', 'Click the figure that looks wrong to drill down to its vouchers.', 'Compare opening balances in the Trial Balance.', 'Move ledgers out of Suspense A/c (Masters > Alter).', 'Use Day Book > Books Review to find duplicates and unusual entries.'],
    open: { goto: 'Trial Balance' }, related: ['pl-view', 'bs-view'] },

  // ---------------------------------------------------------------- Banking / Quotations
  { id: 'bank-recon', category: 'Reports', module: 'banking', who: 'staff', perm: 'canViewFinancials', concepts: ['BANK'],
    q: 'How do I reconcile my bank statement?', alt: ['bank reconciliation', 'brs', 'bank statement', 'match bank', 'cheque clearing'],
    a: 'Banking (Utilities) > Bank Reconciliation (BRS): import the bank statement (or upload it with Import Documents) and confirm the suggested matches. Nothing is cleared until you confirm.',
    steps: ['Go To (Alt+G) > Bank Reconciliation (BRS) and choose the bank.', 'Import the statement (CSV / Excel / PDF), or use Import Documents (Alt+O).', 'Review the suggested matches and confirm them.', 'Record statement lines that are not in your books as new vouchers.'],
    open: { goto: 'Bank Reconciliation (BRS)' }, related: ['imp-upload', 'sales-receipt'] },
  { id: 'quo-create', category: 'Sales', module: 'quotations', who: 'staff', concepts: ['QUOTATION', 'CREATE'],
    q: 'How do I create a quotation?', alt: ['quotation', 'estimate', 'quote', 'proforma', 'send quotation'],
    a: 'Transactions > Quotations / Estimates (Alt+N for a new one). A quotation is not a sale: nothing is posted until you convert it into an invoice.',
    steps: ['On the Gateway choose Transactions > Quotations / Estimates.', 'Press Alt+N for a new quotation.', 'Choose the customer, add items, quantities, rates and GST.', 'Save; set its status (Draft, Sent, Accepted …) and follow-up date.', 'When accepted, use Convert to Invoice to create the sales voucher.'],
    open: { fn: 'openQuotations' }, related: ['sales-invoice'] },

  // ---------------------------------------------------------------- Import
  { id: 'imp-upload', category: 'PDF and Excel Import', module: 'import', who: 'staff', perm: 'canCreateVouchers', concepts: ['INVOICE', 'PURCHASE', 'SALES'],
    q: 'How do I upload a PDF or Excel file?', alt: ['import pdf', 'import documents', 'upload invoice', 'import bill', 'scan bill', 'upload file', 'import data', 'zoho import', 'tally import'],
    a: 'Import (Alt+O) in the top bar, or Utilities > Import Documents on the Gateway. RRE reads the PDF / Excel / CSV / scan, works out what it is (invoice, register, journal, bank statement, GSTR-2B …), shows a preview, and posts only when you click Import.',
    steps: ['Click Import (Alt+O) in the top bar.', 'Choose or drop the file (PDF, Excel, CSV, scanned image, GSTR-2B JSON).', 'Check "This document is a …", the status (Draft / Needs review) and "Goes to" (the books it updates).', 'Check the new ledgers it will create and any rows marked "needs review"; click a value to correct it, then Re-check.', 'Click Import. Every voucher goes to the Day Book, ledgers, GST and reports.', 'Import History lists every upload with its result.'],
    open: { fn: 'openDocImport' }, related: ['imp-failed', 'imp-no-date', 'imp-no-ledger', 'gst-2b'] },
  { id: 'imp-failed', category: 'PDF and Excel Import', module: 'import', who: 'staff', concepts: ['INVOICE'],
    q: 'Why did my PDF import fail?', alt: ['pdf import failed', 'import not working', 'import error', 'file not read', 'nothing to import', 'cannot import', 'upload failed', 'wrong document type'],
    trouble: ['nothing to import', 'no valid record', 'could not be read', 'not supported', 'needs review', 'needs_ocr', 'scanned', 'unsupported file', 'damaged', 'type not recognised', 'choose what kind of document'],
    a: 'An import stops when no row is complete yet ("Nothing to import"), the file type was misread, or a scanned PDF is still being read by OCR. Rows marked "needs review" say exactly what is missing.',
    causes: { confirmed_if: ['"Nothing to import: no valid record is selected": every row still needs something (read its note).', '"Choose what kind of document this is": the type could not be recognised.'],
      possible: ['The type was misread: change "This document is a …".', 'A scanned PDF with a poor image: OCR confidence is low.', 'The file is password-protected or damaged.'] },
    steps: ['Read the note on each row marked "needs review".', 'Change "This document is a …" if the type is wrong, then Re-check.', 'Click a value to correct it (date, party, amount), then Re-check.', 'For an undated document, choose "Date for documents with no date printed".', 'If it still fails, create a support ticket and attach the file.'],
    open: { fn: 'openDocImport' }, related: ['imp-upload', 'imp-no-date', 'imp-no-ledger'] },
  { id: 'imp-no-date', category: 'Troubleshooting', module: 'import', who: 'staff',
    q: 'What does "Date is missing" mean when importing?', alt: ['no date found', 'date missing', 'date not found', 'invalid date', 'date could not be read'],
    trouble: ['date is missing', 'no date found', 'invalid date', 'date could not be read', 'no date on the document'],
    a: 'The document has no date RRE could read, and RRE never makes one up. The record waits as "needs review" until you type the date or choose a date for undated documents.',
    causes: { confirmed_if: ['"Date is missing": no date was printed (or it could not be read).', '"Invalid date …": the text in the date column is not a date.'], possible: ['The date is in an unusual format, or only in an image on a scanned page.'] },
    steps: ['Click the empty Date cell on that row and type the date (e.g. 05-11-2026).', 'Or set "Date for documents with no date printed" above the rows (used only for undated rows, and said in the preview).', 'Click Re-check, then Import.'],
    open: { fn: 'openDocImport' }, related: ['imp-failed', 'imp-upload'] },
  { id: 'imp-no-ledger', category: 'Troubleshooting', module: 'import', who: 'staff', concepts: ['LEDGER'],
    q: 'What does "ledger not found" mean when importing?', alt: ['no ledger found', 'ledger does not exist', 'ledger not found', 'not in your ledgers', 'missing ledger', 'party not found'],
    trouble: ['no ledger found', 'ledger does not exist', 'is not in your ledgers', 'not a ledger yet', 'choose an existing ledger', 'suspense a/c'],
    a: 'A name in the file is not one of your ledgers. RRE matches by GSTIN and by name in any spelling first; a new customer / supplier is created automatically, other accounts under the group their name says (or Suspense A/c when unclear).',
    causes: { confirmed_if: ['"… is not in your ledgers": creating missing customers / suppliers is switched off, or you chose "leave out".'], possible: ['The name is written very differently from your ledger (no GSTIN to match).'] },
    steps: ['In the preview, "New ledgers created when you import" lists what will be created.', 'Under the ledger list, pick the existing ledger the name means, or the group to create it under.', 'Re-check, then Import.', 'Later, move anything parked in Suspense A/c to its proper group (Masters > Alter).'],
    open: { fn: 'openDocImport' }, related: ['imp-upload', 'led-groups'] },

  // ---------------------------------------------------------------- Employees / users
  { id: 'users-manage', category: 'Employee Management', module: 'users', who: 'admin', perm: 'canManageUsers', concepts: ['PROFILE'],
    q: 'How do I add an employee or user?', alt: ['add employee', 'new user', 'create user', 'add staff', 'user management', 'give access', 'add accountant', 'user roles', 'permissions', 'deactivate user', 'unlock user'],
    a: 'Users & Passwords (Security) lists administrators, employees and customers. Create the account, choose its role (Accountant, Data Entry, Auditor, Viewer …) and the modules it may use. RRE sends a password link; you never see or choose their password.',
    steps: ['Open Users & Passwords (Go To "Users & Passwords (Security)", Alt+K) — administrators only.', 'Click to add a user: full name, username, e-mail.', 'Choose the role: Accountant (vouchers and reports), Data Entry (enter vouchers only), Auditor / Viewer (read-only).', 'Optionally limit the modules (Accounting, Reports, Inventory, Banking & GST, Quotations).', 'Save: a password link is e-mailed (or hand over a one-time temporary password they must change).', 'From the same list you can deactivate, unlock or send a new password link.'],
    open: { fn: 'openUserManagement' }, related: ['users-roles', 'login-reset'] },
  { id: 'users-roles', category: 'Employee Management', module: 'users', who: 'staff', concepts: ['PROFILE'],
    q: 'What can each role do?', alt: ['roles', 'my role', 'permissions', 'access rights', 'not allowed', 'access denied', 'your role may not'],
    trouble: ['may not post', 'is not permitted to perform this action', 'not permitted', 'access denied', 'not allowed', 'permission', '403', 'ask your administrator'],
    a: 'Owner / Administrator: everything, including users and company. Accountant: create and edit vouchers, reports. Data Entry: create Sales, Purchase, Payment, Receipt and Contra vouchers; no financial reports. Auditor and Viewer: read-only. A user can also be limited to certain modules.',
    steps: ['If a screen says your role may not use it, ask your administrator to change your role or modules in Users & Passwords.'],
    related: ['users-manage'] },

  // ---------------------------------------------------------------- AI
  { id: 'ai-copilot', category: 'AI Features', module: 'ai', who: 'staff', concepts: ['SEARCH'],
    q: 'How do I use the AI Copilot and AI Workspace?', alt: ['ai copilot', 'ai assistant', 'ask ai', 'ai workspace', 'draft voucher with ai', 'chat with books'],
    a: 'AI Copilot (Alt+A) answers questions about your books and drafts vouchers from a sentence ("Paid Office Rent 15000 via Bank"); you review and save. AI Workspace (W) is the full-screen version. Everything runs offline on your own data.',
    steps: ['Press Alt+A (AI Copilot) or W (AI Workspace) on the Gateway.', 'Ask a question ("What is our net profit?") or describe a transaction.', 'For a draft voucher, check every line and save it.'],
    open: { fn: 'toggleAiCopilot' }, related: ['ai-voice', 'ai-search'] },
  { id: 'ai-voice', category: 'AI Features', module: 'ai', who: 'all', concepts: ['SEARCH'],
    q: 'How do I use the voice assistant?', alt: ['voice assistant', 'speak', 'voice command', 'microphone', 'talk to rre', 'voice entry', 'listen'],
    a: 'The 🎙 button at the bottom left (Alt+Shift+V) opens the voice assistant. Speak or type in English, Tamil, Hindi and other languages: it opens screens, answers questions and prepares entries that you confirm before they are saved.',
    steps: ['Click 🎙 at the bottom left (or Alt+Shift+V).', 'Press the microphone and speak, or type the command.', 'For an entry it shows every line first: press Confirm to save.', 'In voice settings choose the reply language and whether replies are spoken.'],
    open: { fn: 'openVoice' }, related: ['ai-copilot'] },
  { id: 'ai-search', category: 'AI Features', module: 'ai', who: 'staff', concepts: ['SEARCH'],
    q: 'How do I search for anything?', alt: ['search', 'find', 'omni search', 'go to', 'find a customer', 'find an item', 'ctrl k'],
    a: 'Ctrl+K (AI / Omni-Search) finds commands, vouchers, parties and stock items as you type, even with spelling mistakes; Alt+G (Go To) jumps to a screen by name.',
    steps: ['Press Ctrl+K and type two or more letters (a name, voucher number or amount).', 'Pick a result to preview or open it.', 'Press Alt+G to jump to a screen by its name.'],
    open: { fn: 'openOmniSearchModal' }, related: ['start-gateway'] },

  // ---------------------------------------------------------------- Settings
  { id: 'set-features', category: 'Settings', module: 'settings', who: 'admin', perm: 'canAlterCompany',
    q: 'Where are the settings?', alt: ['settings', 'configuration', 'features', 'f11', 'f12', 'enable gst', 'voucher settings', 'preferences', 'theme', 'change date'],
    a: 'F11 Company Features (accounting and tax features), F12 System Configuration (voucher and display options), F2 current date, Alt+F2 period, Alt+T colour themes.',
    steps: ['Press F11 for Company Features, or F12 for System Configuration (also in Go To).', 'Change what you need and save.', 'F2 changes the current date used for new vouchers; Alt+F2 the period shown in reports.'],
    open: { goto: 'Company Features (F11)' }, related: ['co-details'] },

  // ---------------------------------------------------------------- Troubleshooting: devices / database
  { id: 'trouble-other-device', category: 'Troubleshooting', module: 'settings', who: 'staff',
    q: 'Why is my data not showing on another device?', alt: ['data not appearing on another device', 'not synced', 'different data on phone', 'not syncing', 'data missing on other computer'],
    trouble: ['another device', 'other device', 'not synced', 'not syncing'],
    a: 'RRE keeps the books in the database of the server you open. Another device sees the same data only when it opens THIS server\'s address and the same company.',
    causes: { confirmed_if: ['The other device opens a different address (e.g. its own copy of RRE), so it reads a different database.'],
      possible: ['It is in a different company (⇄ Companies).', 'The server computer is off, asleep, or blocked by a firewall.', 'The other device is showing an older page: reload it.'] },
    steps: ['On the server computer, note the address RRE shows when it starts (http://<server-ip>:4000).', 'On the other device open exactly that address (same network).', 'Sign in and choose the same company.', 'Reload the page.'],
    related: ['trouble-database'] },
  { id: 'trouble-database', category: 'Troubleshooting', module: 'settings', who: 'staff',
    q: 'What do I do about a database connection problem?', alt: ['database error', 'database connection', 'server not responding', 'cannot connect', 'network error', 'failed to fetch', 'server error', 'app not loading'],
    trouble: ['database', 'connection refused', 'failed to fetch', 'network error', 'econnrefused', 'server error', '500', 'timeout'],
    a: 'The page cannot reach the RRE server, or the server cannot reach its database. Your data is safe: a voucher is saved completely or not at all.',
    causes: { confirmed_if: ['"Failed to fetch" / network error: the browser cannot reach the server.'], possible: ['The RRE server is stopped or restarting.', 'The computer running RRE lost its network.', 'For a central (cloud) database, its address or password changed.'] },
    steps: ['Reload the page after a few seconds.', 'Check that RRE is running on the server computer (its window / service).', 'Check the network connection.', 'Check Data (Alt+Y) > System Health.', 'If it persists, create a support ticket with the exact message.'],
    open: { fn: 'openDataMenuModal' }, related: ['trouble-other-device'] },

  // ---------------------------------------------------------------- Customer portal
  { id: 'portal-invoices', category: 'Customer Portal', module: 'portal', who: 'customer', concepts: ['INVOICE', 'HISTORY'],
    q: 'Where can I see my invoices?', alt: ['my invoices', 'download invoice', 'invoice copy', 'bill copy', 'my bills', 'how much do i owe', 'balance due'],
    a: 'My Invoices lists every invoice issued to you with its amount and status; open one to view or download it. Your Dashboard shows the balance due.',
    steps: ['Open My Invoices from the portal menu.', 'Click an invoice to see its items and totals, and download it.', 'The Dashboard shows what you owe in total.'],
    open: { portal: 'invoices' }, related: ['portal-orders', 'portal-payments'] },
  { id: 'portal-orders', category: 'Customer Portal', module: 'portal', who: 'customer', concepts: ['ORDER', 'PRODUCTS'],
    q: 'How do I place an order?', alt: ['place order', 'buy', 'browse products', 'catalogue', 'order products', 'my orders', 'cancel order'],
    a: 'Browse Products shows the catalogue with prices and availability; add items and place the order. My Orders shows each order\'s status, and you can cancel one that is not yet confirmed.',
    steps: ['Open Browse Products.', 'Add the items and quantities you want.', 'Place the order.', 'Follow it in My Orders; cancel from there while it is still pending.'],
    open: { portal: 'catalogue' }, related: ['portal-track', 'portal-invoices'] },
  { id: 'portal-track', category: 'Customer Portal', module: 'portal', who: 'customer', concepts: ['TRACK', 'ORDER'],
    q: 'How do I track my package?', alt: ['track package', 'track order', 'delivery status', 'shipment', 'where is my order', 'courier tracking'],
    a: 'Track Packages lists your shipments with the carrier, tracking number, status and expected delivery date.',
    steps: ['Open Track Packages.', 'Find your order; the status and tracking number are shown.'],
    open: { portal: 'packages' }, related: ['portal-orders'] },
  { id: 'portal-payments', category: 'Customer Portal', module: 'portal', who: 'customer', concepts: ['HISTORY', 'PAYMENT'],
    q: 'Where can I see my payments and purchase history?', alt: ['purchase history', 'my payments', 'payment history', 'past purchases', 'statement'],
    a: 'Purchase History lists your past invoices and payments; the Dashboard shows the balance due.',
    steps: ['Open Purchase History.', 'Filter by date to find a purchase or payment.'],
    open: { portal: 'history' }, related: ['portal-invoices'] },
  { id: 'portal-profile', category: 'Customer Portal', module: 'portal', who: 'customer', concepts: ['PROFILE'],
    q: 'How do I update my profile or password?', alt: ['my profile', 'change my details', 'update address', 'change email', 'change phone'],
    a: 'My Profile shows your contact details; change your password with "Forgot password?" on the sign-in page.',
    steps: ['Open My Profile and update your details.', 'To change your password, sign out and use "Forgot password?".'],
    open: { portal: 'profile' }, related: ['login-reset'] },
  { id: 'portal-quotes', category: 'Customer Portal', module: 'portal', who: 'customer', concepts: ['QUOTATION'],
    q: 'Can I see my quotations?', alt: ['my quotation', 'quote status', 'estimate'],
    a: 'Quotations are sent to you by the company. Ask them for the quotation; once you accept it, it becomes an invoice in My Invoices.',
    steps: ['Contact the company about a quotation.', 'Accepted quotations appear as invoices in My Invoices.'],
    related: ['portal-invoices'] }
];

// the functions "Open this screen" may call in the browser (nothing else is ever called)
const OPEN_FUNCTIONS = ['openGoToModal', 'openHelpModal', 'openAlterCompany', 'openDataMenuModal', 'openDocImport', 'openQuotations', 'openUserManagement', 'toggleAiCopilot', 'openOmniSearchModal', 'openVoice', 'RREInventoryGo'];

// ---------------------------------------------------------------- the prebuilt FAQ (faqSeed.js) merged in: one answer per question
const SEED = require('./faqSeed');
function merged() {
  const out = new Map();
  for (const x of A) out.set(x.id, { updated: UPDATED, related: [], ...x, category: SEED.CATEGORY_OF[x.category] || x.category });
  for (const f of SEED.ARTICLES) {
    const base = f.base ? out.get(f.base) : null;
    if (base) {
      // the agreed FAQ wording; the built-in answer's question stays as another way of asking it, its screen / permission / causes stay
      out.set(base.id, { ...base, n: f.n, category: f.category, q: f.q, alt: [...new Set([...(f.alt || []), base.q, ...(base.alt || [])])], a: f.a, steps: f.steps || base.steps,
        who: base.who || f.who, perm: base.perm || f.perm, open: base.open || f.open, related: [...new Set([...(f.related || []), ...(base.related || [])])].filter((r) => r !== base.id), prebuilt: true });
    } else out.set(f.id, { id: f.id, updated: UPDATED, n: f.n, category: f.category, q: f.q, alt: f.alt || [], a: f.a, steps: f.steps || [], module: f.module, who: f.who, perm: f.perm, open: f.open, related: f.related || [], prebuilt: true });
  }
  return [...out.values()];
}
const ALL_CATEGORIES = [...SEED.CATEGORIES, 'Employee Management', 'Settings'];

module.exports = { ARTICLES: merged(), CATEGORIES: ALL_CATEGORIES, MODULES, OPEN_FUNCTIONS, UPDATED, BUILT_IN_CATEGORIES: CATEGORIES };
