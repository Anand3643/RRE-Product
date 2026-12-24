# Company approval and the platform administrator (Phase 1)

## What it does
- One **central registry** on the server (`<data root>/platform.db`, a file of its own, apart from every company's books) holds the platform administrators, company requests, the status of each company and the approval history.
- The **website and the desktop application connected to that server** use the same API, so a request made on one appears on the other and one decision applies to both.
- When a **platform admin exists**, every new company is a *request*: the company is built but stays **PENDING APPROVAL** and the server refuses normal accounting work for it (`core/companyGate.js`). Statuses: `PENDING_APPROVAL`, `MORE_INFO`, `APPROVED`, `REJECTED`, `SUSPENDED`.
- Without a platform admin nothing changes: companies are created and usable at once. Every company that existed before counts as APPROVED. No company data is touched.
- Decisions (approve, reject, ask for more information, suspend, reactivate, reopen) are made only by a platform admin, run in one transaction from an allowed status only (a second click cannot decide twice), and are written to the history with who and when. Approving applies the approved **user limit** inside that company; the user-creation check already enforces it.
- Company administrators and every other company user are refused on `/api/platform-admin/*`; a platform-admin token does not work as a company session.
- The open screens follow a decision by themselves: a banner explains the state, the server is asked every 15 seconds (and when the window returns or the connection comes back), and the page reloads when the company becomes approved. The requester is e-mailed when e-mail is set up.

## Setting it up on the website server
1. On the server, in the program folder, create the first platform admin (the password comes from the environment, not the command line):
   `RRE_PA_PASSWORD='a strong password' node scripts/platform-admin.js create rre.root you@example.com`
   or set `RRE_PLATFORM_ADMIN_USER` and `RRE_PLATFORM_ADMIN_PASSWORD` before the first start.
2. Open `https://<your address>/platform-admin.html` and sign in. Dashboard, **Company approval requests**, **Companies** (suspend / reactivate / details) and **Approval history** are there.
3. **Turn on sign-in for the website** (company administrator passwords) before putting real books on it. A server with sign-in off is open to anyone who has its address.

## Files
`core/platformRegistry.js`, `core/companyGate.js`, `modules/platformadmin/platformAdminApi.js`, `public/platform-admin.html`, `public/ext/company-status.js`, `scripts/platform-admin.js`; changed: `server.js`, `core/routeGuard.js`, `core/companies.js`, `modules/companies/companiesApi.js`, `public/ext/companies.js`, `public/index.html`.
Tests: `node test_platform_approval.js` (48 checks, real HTTP and sign-ins), `node test_platform_browser.js` (13 checks in Edge).

## Not done yet (Phase 2)
- **One account for every company.** Users still live inside each company's own books (each company has its own users and roles). A person who belongs to two companies has two accounts. Global accounts, memberships, a password change that applies everywhere, and platform-wide user management need a redesign of sign-in and are not built.
- **Platform-wide user lists and "active users" counts** (they need those global accounts).
- **Instant push** of status changes: today it is a 15-second check, not a pushed event.
- **Supabase**: not used; this server's own registry is the single source of truth. Company approval requests are not copied to a cloud database.
- A company is created (its books and its administrator) when it is *requested*; a rejected company keeps its closed books on disk. Nothing is deleted.
- The registry is a SQLite file on the server: back up `platform.db` with the data folder.

## Create new account (sign-in page, website and desktop)

The sign-in page shows **Create new account**. It opens one screen with two choices:

* **Request a new company** – company name, country, state, address, tax ID, users needed and the owner's name, e-mail, mobile and password. The company's books are created but stay closed (status *Waiting for approval*) until the RRE administrator approves it on `/platform-admin.html`. If no platform administrator exists yet, approval is not switched on and the company opens at once.
* **Customer login** – the existing customer registration (works without e-mail set up; the account is active at once).

Limits: the owner of a request signs in as a *Customer* of that private company; full company-administrator rights after approval are part of Phase 2.

### The website asks for sign-in by default
`node server.js` (the website / EC2 copy) now sets `RRE_WEB_SERVER=1`, so every visitor must sign in. The desktop application and the tests are unaffected.
Emergency override on the server (e.g. locked out): start with `RRE_WEB_OPEN=1` (the older `RRE_SKIP_LOGIN=1` / `RRE_ENFORCE_AUTH=0` no longer open the website); to set or reset the administrator password run `node scripts/set-admin-password.js`. First-time setup of the administrator password is only possible on the server computer itself (not through the tunnel).

## Create company is the mandatory first step
A newly registered account must create its company before anything else opens: the server refuses every API call with `403 COMPANY_SETUP_REQUIRED`
(sign-in, company status and the setup call itself stay open) and the application sends the person to *Create your company*.
Required: company name, country, state, **Address Line 1** and **Address Line 2** (tax ID optional). There is no skip. After saving, the company opens.
The mark (`company_setup_pending` in that company's `app_settings`) is only set for new accounts, so existing companies open as before.
The in-app *Create a new company* form also requires both address lines. Addresses are stored as two lines and printed that way on invoices.

## Company creation: country, currency and tax
Every company-creation screen (after registering, "Request a new company", and Companies > Create) uses one form (`public/ext/company-form.js`, rules in `core/countryProfile.js`).
Required: company name, business type, Address Line 1 and 2, city, country, state (a drop-down of all 28 states and 8 union territories for India, the 7 emirates for the UAE), PIN code (India, 6 digits).
Choosing the country fills in, and lets the person review and edit before saving: currency and symbol, the tax system with its parts, rates and how it is worked out, the tax registration field (GSTIN or TRN, format-checked, the GSTIN must match the state), the financial year start (today) and the date format.
* **India** – GST with CGST, SGST, IGST. **UAE** – VAT (5%, zero-rated, exempt), TRN.
* **Kuwait, Qatar, Hong Kong and others without a general business tax** – "No applicable tax"; no tax field.
* **Every other country** – its tax is shown as *not available in RRE Tally yet*; the company is created without tax calculation (tax is never switched on for an unsupported system).
Saved per company (`company_info`: country, currency, tax system, registration, business type, city, PIN, date format). Outside India the unused GST ledgers are removed. The server checks everything again.
Limit: only India GST and UAE VAT calculations exist; tax-off hides the GST/VAT screens but vouchers keep working as plain accounting entries.

## Global country support (central configuration)
`core/countryConfig.js` holds, for every country (197 on the list), the tax system on file, the registration field, postal-code format, state list (where one exists), number format (lakh grouping, German, French, Swiss, ...), date format and financial-year default. `core/countryProfile.js` turns it into what the company-creation form shows and saves.

**What is and is not built — please read:**
* Tax *calculation* exists for **India (GST: CGST, SGST, IGST)** and the **UAE (VAT)** only.
* **Kuwait, Qatar, Hong Kong, Macau, Brunei, Bermuda, Cayman, BVI, Turks & Caicos** are listed explicitly as *No applicable tax*, each with a note to confirm locally.
* **Every other country is "Tax Configuration Pending".** A country without an entry is pending too, never "no tax". For pending countries the screen says so, tax calculation stays off, nothing claims compliance, and the rates on file (e.g. Saudi Arabia 15%, UK 20/5/0, Germany 19/7, Japan 10/8, Singapore 9%, South Africa 15%, Australia 10%) are shown as *reference only, not verified*. Items such as ZATCA e-invoicing, Making Tax Digital, BAS, SST scope and US/Canada local rates are named as not implemented.
* The reference rates were entered from general knowledge as of 2026 and **must be checked by a local tax adviser** before anyone relies on them.

**Versioned rules, updated without changing the program:** the platform administrator adds a *version* of a country's tax data with an effective date (`PUT /api/platform-admin/country-config/:code`, history in `GET .../:code`). Versions are only ever added; the version in force on a date applies on that date, so earlier documents keep their rules. An administrator can set a country to *pending* or *none* and record rates; nobody can mark a country *implemented* (that needs program code), and India/UAE are managed inside each company.

**Per company:** country, currency, symbol, tax system (`GST`/`VAT`/`NONE`/`PENDING`), registration, business type, city, PIN/postal code, date format are saved in that company's own database, so the desktop app and the website show the same settings.

**Not done yet (stated plainly):** the number format is stored and shown at creation but not yet applied to every screen and printout; invoices, purchases and reports have no tax calculation outside India and the UAE; per-jurisdiction sales tax (US, Canada), ZATCA e-invoicing and the other national filings are future work.

## The Create Company form (one screen, desktop and web)
All company details are entered on the Create Company screen itself, not in Settings:
* **Company information** – name*, business/industry type*, business registration number, business e-mail, contact number, website.
* **Registered address** – searchable country list; Address Line 1*; Address Line 2 (optional); building/house number; street/road; area/district; city/town*; state/province (a drop-down where the country has a list: India's 28 states and 8 union territories, UAE emirates, US, Canada, Australia, Malaysia, Germany); PIN/ZIP/postal code on its own line, checked in the country's format (India: 6 digits); registered office address if different.
* **Country set-up** – currency, symbol and code; tax system with its parts, rates and how it is worked out (or "No applicable tax", or "Tax Configuration Pending"); tax registration field; financial year; date and number formats. Supported settings can be edited before saving.
* **Summary** – everything is shown for confirmation ("Go back and edit" / "Confirm and create company") before anything is saved.
(* = required). Applies to registering a new account, "Request a new company" and Companies > Create; the server re-checks every field. A new account cannot reach the Gateway until its company is saved.
