# Print customisation

Every printed page and PDF can carry the company's own header, footer, logo, margins, page numbers and print date.

* **Where:** Print menu > *Print customisation*, the *Print design* button in the voucher and Profit & Loss print windows, and the designer that opens whenever a report, Day Book, ledger or VAT invoice is printed.
* **Three separate pictures:** Header image, Company logo and Footer image are three upload options. Nothing combines them. Each is uploaded once for the company and used on every document (company default and every own design) until it is changed or removed; a design only chooses whether to show it.
* **Header:** company name, header text, address and contact details, with size, alignment and a line under it. **Footer:** text, address and contact, picture. **Layout:** paper size (A3, A4, A5, Letter, Legal), orientation, the four margins, space below the header / above the footer, page number ("Page 1 of 2", left / centre / right), print date.
* **Company default and own designs:** the *Company default* applies to every document. Any document type (sales invoice, purchase, payment, receipt, contra, journal, credit and debit notes, quotations, Day Book, ledgers, Trial Balance, Balance Sheet, Profit & Loss, GST / VAT reports, other) can have its own design, which replaces the default for that document. *Use the company default for this document* removes it again.
* **Per company:** saved in each company's own data (`app_settings`, key `print_design`), so different companies keep different designs. Saving needs the permission to alter the company.
* **Nothing changes until it is switched on:** a document with no header, footer or layout set prints exactly as before.
* **How it fits:** the header is the first row and the footer is fixed at the foot of every page; the document sits between them, so it can never overlap. Pictures are stored inside the page (PNG / JPG / GIF / WebP, scaled down in the browser to under about 1 MB each; SVG is refused), so they appear the same in the preview, the PDF and the printed page.
* **Code:** `public/ext/print-design-core.js` (shared by server and browser), `core/printDesign.js` (storage, the hook on every HTML response and every PDF), `modules/documents/printDesignApi.js`, `public/ext/print-design.js` (the designer). Test: `node test_print_design.js`.
