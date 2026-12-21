# RRE Tally: accounting and tax audit (21 December 2026)

## Summary

- The core double-entry figures tested are correct: posting, trial balance, profit and loss, balance sheet, weighted average stock, returns, India GST and UAE VAT.
- Four faults were found and fixed.
- RRE Tally is **not yet a full international accounting system**. UAE corporate tax, foreign currency vouchers, FIFO valuation and tax for countries other than India and the UAE do not exist.
- This audit does not certify tax compliance. Have an accountant check returns before filing.

## How it was tested

`node test_accounting_audit.js` (`npm run test:audit`) posts vouchers into empty temporary books and compares the reports with figures worked out by hand: 144 checks, all passing after the fixes. All 95 test files in the project were also run. No real company data was used.

## A. Accounting workflows tested

Ledger and group creation, voucher posting, alteration, deletion and reversal, then Day Book, Cash Book, trial balance, profit and loss, balance sheet, GST, VAT, outstandings and stock summary. Company creation and isolation. Reading the books again from a new process.

## B. Voucher types tested

Payment, Receipt, Contra, Journal, Sales, Purchase, Credit Note, Debit Note, including part receipts against a bill and advances. Contra to an expense ledger, unbalanced vouchers, impossible dates and reused numbers are refused.

## C. Ledger and group mapping

Capital, loans, current liabilities, creditors, fixed assets, current assets, bank, cash, debtors, sales, purchases, direct and indirect expenses and incomes. Moving a ledger to another group, including a new sub-group, moves it in the reports.

## D. Profit and loss

Test A (cash sale 10,000 + GST), B (credit sale 20,000 + GST), C (expense), D (capital), E (bank transfer) and F (inventory sale, gross profit 4,000) match the expected figures. Capital, loans, loan principal repaid, drawings, transfers, customer receipts and supplier payments do not affect profit. Depreciation, outstanding, prepaid and accrued entries do. Monthly profit uses the correct opening stock.

## E. and F. Balance sheet and trial balance

Debits equal credits and assets equal liabilities in the scenarios checked. Opening balances that do not agree, including opening stock with no matching capital, show as "Difference in opening balances".

## G. Inventory

Opening stock, purchases, sales, both kinds of return, weighted average cost, and stock after alteration, deletion and reversal. Batch tracking and unit conversion are covered by the existing tests, not by the new audit.

## H. India GST

CGST and SGST, IGST, reverse charge, refusal of CGST and SGST on a SEZ supply, input credit after returns, and limiting the report to a period. GSTIN validation is covered by the existing GST tests.

## I. UAE VAT

Test G (1,000 + 5% = 1,050), VAT-inclusive prices, input VAT, credit note, zero rated, exempt, reverse charge on imported services, VAT return boxes and net VAT. The UAE VAT screen test passes 18 of 18.

**UAE corporate tax is not implemented.** There is no taxable income calculation, adjustment or provision.

## J. Other countries

Only currency is set up (and a suggested financial year start). There is no tax calculation, tax report, registration field or invoice format for them. Do not present them as supported.

## K. Multi-currency

Additional currencies, dated exchange rates and history work, and a new rate does not change an earlier one. **Vouchers cannot be entered in a foreign currency**, so there is no realised or unrealised exchange gain or loss and no foreign currency balances.

## L. Data integrity and company isolation

A repeated or simultaneous save with the same request key posts once (the screens send this key). Saving an older copy of a voucher is refused. Refused vouchers leave nothing behind. A new company starts empty and a voucher posted in one company is only there. With 20,000 vouchers, the trial balance, profit and loss and balance sheet together took under 0.2 seconds on this computer.

## M. Missing features

- UAE corporate tax.
- Foreign currency vouchers and exchange differences.
- FIFO stock valuation.
- Tax for countries other than India and the UAE.

## N and O. Errors found and fixed

| Screen or feature | Actual | Expected and reason | Fix | Retest |
|---|---|---|---|---|
| Stock entry in a company created in the app (for example a VAT invoice with stock items) | Save failed with a database error | Should save. It assumed warehouse number 1, which these companies do not have | Uses the company's first warehouse | Passes |
| GSTR-1 | A sale saved without a party was left out | Every sale is an outward supply. The report required a party | Such sales are included | Passes |
| GST report | Always covered every voucher ever entered | Returns are for a period. There was no date filter | "Return period" From and To added. Blank still means all | Passes |
| Companies outside India | Indian GST entry points still shown | Should not appear | Hidden. For the UAE the GST key opens the VAT return | Passes |

## P. and Q. Existing tests

85 of the 95 test files pass, counting the UAE VAT screen test after it was updated for the username and password that company creation now requires.

These fail. Where marked, they fail the same way on the code from before this audit.

| Test | Result | Same before this audit | Note |
|---|---|---|---|
| test_fixes, test_platform | 2 and 1 checks | Yes | The XML gateway now needs sign-in; the tests expect it not to |
| test_company_backup | 151 passed, then exit error | Not compared | Windows would not delete the temporary folder |
| test_currency_browser | 1 check (Esc on the currency window) | Yes (with the old VAT script) | Esc did not close the window on the first press after a rejected rate |
| test_import_browser | 1 check | Yes | Alt+O did not open Import Documents. Needs a look |
| test_portal | 5 checks | Yes | Customer portal logins. Needs a look |
| test_localserver | Fails | Yes | Needs a look |
| test_pg_cloud | 3 checks | Yes | PostgreSQL mode only: some tables and columns are missing or floating point |
| test_asr | Timed out | Not compared | The speech engine stopped, possibly out of memory |

## R. Tests not completed

- The all-buttons screen test finished on a longer time limit. It reported 3 controls where nothing visibly happened: the read-aloud button, "Expand All" on the Balance Sheet and "As Voucher (Dr/Cr)" on Payment. They were not investigated; they may simply have been in that state already. None is in code changed by this audit.
- The inventory application tests that need Python were skipped.
- Printing and PDF layout were not inspected by eye.
- The installed desktop app was not clicked through.
- Two different people editing through the screens at once was tested only through the API.

## S. Remaining risks and recommendations

1. Negative stock is allowed by default and valued at zero, which can overstate profit. Consider blocking it.
2. From reading the code, not tested: item line amounts are not checked against the sales or purchase ledger amount.
3. From reading the code: GST input credit is taken from ledgers named "Input ..." placed directly in Duties & Taxes. Journal adjustments are not in the GST returns.
4. From reading the code: exported trial balance and balance sheet use Indian digit grouping for every currency.
5. Next work, in order: the failing portal, import and local server checks; then foreign currency vouchers; then UAE corporate tax with advice from a tax professional.
