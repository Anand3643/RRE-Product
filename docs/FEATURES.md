# RRE Entries (RRE Tally) — Complete Folder Analysis & Feature Catalog (`v1.5.0`)

**Project Root:** `RRE PRoduct` (`rre-entries@1.5.0`, updated to `2dc295d` combining `origin/main` + `origin/trial-edition`)  
**Runtime Modes:** Windows Desktop (`main.js` / Electron), Web Server (`server.js` / Node 24 + Express 5 + Headless Chromium PDF), Trial Demo Mode (`RRE_DEMO_TRIAL=1`), and Cloud Database (`RRE_DB=postgres` with PostgreSQL 17 RLS).  
**UI & Module Audit:** `62` feature scripts in `public/ext/*.js`, `2` inventory/portal scripts in `public/inv/*.js`, `34` API routers under `modules/`, and `26` PostgreSQL migrations (`001`–`026`) under `db/postgres/migrations/`. Only intentional trademark placeholders in `public/ext/topmenu.js` (`TallyVault`, `TallyDrive`, `TallyShop`, `TDLs & AddOns`, `Profile`, `My Subscriptions`) remain disabled (`na`).

---

## 0. Nested Folder Analysis (`RRE Tally\RRE Tally\RRE-Product`)
* Inside `RRE PRoduct`, the copied folder `RRE Tally\RRE Tally\RRE-Product` is at `origin/main` (`4206b81`, which already includes `d3d38ac` Web Conversion + `d6eb67f` Ask-Password-on-Reopen).
* **Differences found:** `RRE Tally\RRE Tally\RRE-Product` contains active multi-company local data (`data/100000`, `U46`, `U47`, `U49`, `companies.json`) and a local `.env` (`RRE_SKIP_LOGIN=0`), whereas it did **not** yet have the `origin/trial-edition` (`2dc295d`) features (Multi-Currency, Country Picker, UAE VAT, Trial/License Keys, CI/CD) now merged into the root workspace. Keep `RRE Tally\RRE Tally\RRE-Product\data\` until migrated or archived.

---

## 1. Folder Structure Overview

| Path | Role |
| :--- | :--- |
| `server.js` | Express 5 web server (`PORT=4000`), Tally XML gateway (`TALLY_PORT=9000`), `/api/health`, SSE live sync (`/api/events`), route mounts |
| `main.js` & `desktop/` | Electron desktop wrapper (`RRE Entries`), server connection switcher (`desktop/connection.js`), native file dialogs |
| `core/` | Business engines (`accountingEngine.js`, `gstEngine.js`, `invCore.js`, `docImport.js`, `pdfEngine.js`, `companyBackup.js`, `pgAdapter.js`, `security.js`, etc.) |
| `modules/` | Express REST routers (`34` files across vouchers, masters, reports, gst, vat, currency, invapp, quotations, bank, backup, docimport, ocr, voice, portal, companies, support, etc.) |
| `public/` | Web SPA (`index.html`, `login.html`, `trial-expired.html`, `app.js`, `quotations.js`, `62` `ext/*.js` feature modules, `inv/inv.js`, `inv/portal.js`) |
| `db/postgres/migrations/` | PostgreSQL schema migrations (`001`–`026`) with forced Row-Level Security (`rre` + `rre_meta` schemas) |
| `ocr/` & `models/` | Offline Tesseract data (`ocr/eng.traineddata`) and local ONNX Whisper ASR weights (`models/Xenova/whisper-small`) |
| `scripts/` | PostgreSQL tooling (`pg-migrate.js`, `pg-copy.js`, `pg-verify.js`, `pg-backup.js`), `setup-windows-server.ps1`, `build-python.ps1` |
| `docs/` | `BACKUP_AND_RESTORE.md`, `CLOUD_DATABASE.md`, `HOSTING.md`, and this `FEATURES.md` |
| `Dockerfile`, `docker-compose.yml`, `Caddyfile`, `render.yaml` | Linux Docker + PostgreSQL 17 + Headless Chromium + Caddy HTTPS deployment |

---

## 2. Complete Feature Inventory

### A. Core Double-Entry Accounting & Vouchers
* **Voucher Types & Keyboard Shortcuts:** Contra (`F4`), Payment (`F5`), Receipt (`F6`), Journal (`F7`), Sales (`F8`), Purchase (`F9`), Debit Note (`Alt+F5`), Credit Note (`Alt+F6`), Stock Journal (`Alt+F7`).
* **Strict Accounting Invariants:** Server-side `postVoucher` (`core/voucherPoster.js`, `core/voucherService.js`) validates `Σ Debit = Σ Credit` (`< 0.05`), prevents missing ledgers, and records everything inside a transaction (`core/tx.js`).
* **Payment Modes & Contra Transaction Types:** Payment/Receipt modes (`Cash`, `Bank Transfer`, `UPI`, `Cheque`, `Card`, `Other`); Contra transaction types (`Cash`, `Cheque`, `Demand Draft`, `NEFT`, `RTGS`, `IMPS`, `UPI`, `Electronic Fund Transfer`, `Bank Transfer`, `Other`) with cheque/UTR/reference validation (`core/voucherService.js`).
* **Bill-by-Bill Settlements & Auto-Numbering:** Receivable/payable `bill_allocations`, payment bill settlement assistant (`public/ext/payment-assist.js`), configurable voucher numbering (`public/ext/voucher-setup.js`, `core/numbering.js`), and idempotency protection.
* **Quick Master Creation & Alteration:** 28 statutory groups (`modules/masters/mastersApi.js`), quick group creation/alter (`public/ext/group-alter.js`), and `Alt+C` inline ledger creation/alteration (`public/ext/quick-alter.js`).
* **F11 Features & F12 Configure:** TallyPrime-style top menu bar (`public/ext/topmenu.js`), `Go To` launcher (`public/ext/goto.js`), `F11`/`F12` toggles (`public/ext/company-features.js`, `public/ext/fkeys.js`), Day Book option panel (`public/ext/daybook-panel.js`), and global keyboard shortcuts (`public/ext/shortcuts.js`).

### B. Financial Reports & Direct PDF / Excel Export
* **Grouped Expand/Collapse Statements (`core/finReports.js`, `public/ext/fin-reports.js`):**
  * **Trial Balance (`T`)** and **Balance Sheet (`B`)** with hierarchical sub-group expand/collapse (`Alt+F1`), period selectors, group summary windows, ledger voucher drill-down (`public/ext/ledgervouchers.js`), and voucher inspection.
  * **Profit & Loss (`P`):** Trading Account (COGS & Gross Profit) + Operating P&L + custom print preferences (`core/plPrint.js`, `public/ext/pl-print.js`).
  * **Additional Books & Reports:** Day Book (`D`), Cash/Bank Books, Ledger Account Books (`public/ext/account-books.js`, `public/ext/ledger-books.js`), Outstandings Ageing (`O`), Ratio Analysis (`R`), and Report Center (`modules/documents/documentsApi.js`, `core/reportEngine.js`).
* **Server-Side PDF & Spreadsheet Exports:**
  * `core/pdfEngine.js` generates real A4 `.pdf` files via Electron `BrowserWindow.printToPDF` on desktop OR **Headless Chromium / Chrome / Edge via CDP** on Web/Docker servers (`.xlsx` via SheetJS and `.csv` via `core/csv.js`).
  * Customizable sales invoice & voucher print templates with logo, Bill To / Ship To overrides, and colour/margin editor (`core/voucherPrint.js`, `public/ext/voucher-print.js`).

### C. Statutory Indian GST & UAE 5% VAT (Multi-Country / Multi-Currency)
* **Automated GST Split (`core/gstEngine.js`, `core/voucherGst.js`, `public/ext/invoice-gst.js`):** Intra-state (`CGST + SGST`) vs Inter-state (`IGST`), SEZ / zero-rated supplies, reverse charge, and party registration types (`public/ext/ledger-gst.js`).
* **GST Portal & Reconciliation (`modules/gst/gstApi.js`, `core/gstTools.js`, `core/gstVerify.js`, `public/ext/gst.js`):**
  * **GSTR-1** (Table 4 B2B, Table 7 B2C) and **GSTR-3B** (Output Tax vs Eligible ITC).
  * Structural **GSTIN** checksum/state validation (`public/ext/gstin.js`), **HSN** checks, and **GSTR-2B CSV reconciliation** with `₹1` rounding tolerance.
* **UAE 5% VAT & Country Support (`core/countries.js`, `core/tax/uaeVat.js`, `core/tax/vatService.js`, `core/tax/vatPrint.js`, `modules/vat/vatApi.js`, `public/ext/country-picker.js`, `public/ext/vat.js`):**
  * Country selection per company, TRN / Emirate tax invoicing & print layouts, and UAE VAT 201 return calculation (`025_company_country.sql`, `026_uae_vat.sql`).
* **Multi-Currency Engine (`core/currency.js`, `core/money.js`, `modules/currency/currencyApi.js`, `public/ext/currency.js`):**
  * Foreign currencies (`AED`, `USD`, `INR`, etc.), exchange rate tables, and formatted base/transaction currency handling (`024_multi_currency.sql`).

### D. Inventory Suite (`RRE Inventory`), Orders & Batch/Serial Tracking
* **Native Web Inventory (`core/invCore.js`, `public/inv/inv.js`, `modules/invapp/invApi.js`):** Runs directly on RRE's live tables (`stock_items`, `stock_groups`, `units_of_measure`, `godowns`, `inventory_entries`) with weighted average valuation, multi-warehouse stock, stock transfers, and adjustments (`Stock count correction`, `Damaged goods`, `Lost / stolen`, `Expired`, `Found stock`, etc.).
* **Multi-Unit Conversions & Sales/Purchase Orders:** Item entry unit conversions (`core/units.js`, `public/ext/units.js`) and order-to-voucher conversion (`core/invOrders.js`, `core/invReports.js`).
* **Batch, Expiry & Serial Tracking (`core/trackingTools.js`, `modules/tracking/trackingApi.js`, `public/ext/tracking.js`):** Batch/serial allocation against posted IN/OUT vouchers plus barcode lookup.

### E. Quotations & Sales Pipeline
* **Quotation Lifecycle (`modules/quotations/quotationsApi.js`, `public/quotations.js`, `public/ext/quote-items.js`):** Create/edit estimates with item GST + discount calculations, follow-up due tracking, pipeline status (`Draft`, `Sent`, `Accepted`, `Declined`, `Expired`, `Revised`, `Invoiced`), 1-click conversion into Sales Invoices, and PDF/HTML document preview (`core/documentTemplates.js`).

### F. Banking, Approvals, Year-End, Recurring & Org Controls
* **Bank Reconciliation (`core/bankTools.js`, `modules/bank/bankApi.js`, `public/ext/bank.js`):** Statement CSV import and human-confirmed smart matching against `bank_reconciliation`.
* **Approval Workflows (`core/approvals.js`, `modules/approvals/approvalsApi.js`, `public/ext/approvals.js`):** Threshold rules for purchases, sales discounts, and expense payments; vouchers above threshold are held until approved by another user.
* **Recurring Drafts & Automation (`core/recurring.js`, `core/automationTools.js`, `core/scheduler.js`):** Scheduled weekly/monthly/quarterly/yearly voucher drafts (human-confirmed), duplicate transaction warnings, payment reminders, and WhatsApp share links.
* **Organisation & Year-End Tools (`core/orgTools.js`, `core/yearEnd.js`):** Branches, departments, budgets, customer credit limits, supplier performance, and read-only financial year closing readiness/opening-balance packs.

### G. Offline OCR, Document Import, Voice AI & Universal Search
* **Smart Document Import (`core/docImport.js`, `core/docRead.js`, `core/ocr.js`, `public/ext/docimport.js`):** Uploads PDFs, Excel, CSV, or scanned images; runs offline Tesseract OCR (`core/ocrWorker.js`); classifies invoices, journals, bank statements, party lists, stock sheets, or audit reports; previews all checks; and commits valid batches in one transaction. Excel/CSV ledger master import via `core/ledgerImport.js`.
* **Multilingual Voice & AI Insights (`core/voice/asr.js`, `core/insightsEngine.js`, `core/assistant.js`, `public/ext/voice.js`, `public/ext/insights.js`):** On-device ONNX Whisper (`models/Xenova/whisper-small`) speech recognition worker + optional OpenAI STT (`OPENAI_API_KEY`), rule-based business Q&A, anomaly detection, cash-flow/sales trends, and universal command/record search (`core/universalSearch.js`, `public/ext/universal-search.js`).

### H. Security, Multi-User RBAC, Customer Portal & Multi-Company
* **Unified Authentication (`core/security.js`, `core/auth.js`, `core/identity.js`, `public/login.html`, `public/login.js`, `public/ext/auth-bridge.js`, `public/ext/session-guard.js`):**
  * Salted **Argon2id** (with PBKDF2/scrypt fallback) password hashing, HMAC-SHA256 `rre_` session tokens, login rate limiting (IP lockout after 10 failures), strict security headers, ask-password-on-reopen desktop guard (`session-guard.js`), SMTP password reset/invitations (`core/mailer.js`), and activity audit log.
  * **Roles & Custom Permissions (`core/companyLogin.js`, `public/ext/company-admin.js`, `public/ext/users.js`):** Built-in roles (`Owner`, `Administrator`, `Accountant`, `Data Entry`, `Auditor`, `Viewer`, `Customer`, `Guest`) plus custom company-level roles, voucher-type restrictions, and optional per-company login isolation.
* **Free Trial & Offline License Key Activation (`core/trial.js`, `core/demoTrial.js`, `public/ext/trial.js`, `public/trial-expired.html`, `scripts/make-license-keys.js`, `scripts/build-trial-demo.js`):**
  * 48-hour customer trial tracking (`trial_accounts` with monotonic server clock; Owners/Employees unaffected) and offline-verified license activation (`TRIAL_EXPIRED` gate when expired; dedicated `RRE_DEMO_TRIAL=1` demo edition installer support).
* **Customer Self-Service Portal (`core/portal.js`, `modules/portal/portalApi.js`, `public/inv/portal.js`, `public/ext/portal.js`):** Customers log in to browse available items (never seeing cost/margin), submit/cancel order requests, and view their own orders/invoices enforced server-side from `users.party_id`.
* **Multi-Company & Concurrent Sync:** Multiple companies (`core/companies.js`, `public/ext/companies.js`), optimistic locking via `row_version` (`core/rowVersion.js`), and live multi-device refresh via Server-Sent Events (`/api/events`, `core/liveEvents.js`, `public/ext/live-sync.js`).

### I. Backup, Recovery, Data Tools & Cloud Hosting
* **Company Backup & Restore (`core/companyBackup.js`, `modules/backup/companyBackupApi.js`, `public/ext/company-backup.js`):**
  * SQLite company `.zip` backups with optional AES-256 encryption, automatic retention (`7 daily / 4 weekly / 3 monthly`), pre-restore safety backups, crash-recovery checks, and **remote browser `.zip` upload/download**.
  * Cloud PostgreSQL `.json.gz` snapshot download (`/api/backup/company/cloud-download` using `scripts/pg-backup.js` with SHA-256 verification).
* **Data Troubleshooting (`core/dataTools.js`):** `All Exceptions` (unbalanced vouchers, duplicate numbers, orphan rows), `Repair` (pre-repair backup + `REINDEX` + integrity check), and `Migrate` (safe import from older `company.db` files).
* **Cloud & Website Deployment:** Windows Server 1-click installer (`scripts/setup-windows-server.ps1`), Linux Docker stack (`Dockerfile`, `docker-compose.yml`, `Caddyfile`), Render blueprint (`render.yaml`), PostgreSQL migration/copy/verify tools (`scripts/pg-*.js`), CI/CD security & release workflows (`.github/workflows/demo-ci.yml`, `demo-release.yml`, `CI-CD-GUIDE.md`, `scripts/ci/*`), and Tally XML Gateway on port `9000` (`modules/gateway/tallyXmlGateway.js`).
