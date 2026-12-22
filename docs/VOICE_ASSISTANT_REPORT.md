# Voice Assistant: accuracy, speed and answer correctness

Measured with `npm run bench:voice` (script: `bench_voice.js`) on this computer (Intel i5-10300H, 7.8 GB RAM, about 1.4 GB free, no GPU used), on throw-away books, with the on-device **small** speech model. "Before" is the program as it was at commit bee4316; "after" is this change. Same audio, same questions, same machine.

## What the numbers are, and are not

* English audio was spoken by the two **Windows synthetic voices** (clean, slow, fast, and with added noise). It is not real people, not Indian accents, and not a microphone. Treat it as a like-for-like comparison between two versions, not as the accuracy a person will get.
* Hindi and Tamil use two **real human recordings** each (Google FLEURS). Four clips is far too few to quote an accuracy; they show the direction only.
* **The 95% target is not claimed.** English word accuracy on this synthetic set is about 94% (word error rate 6.0%). It has not been tested on real speakers, accents, or real microphones.
* Not measured: microphone start-up time (needs a person and a microphone), Tamil or Tanglish *audio* (only the typed words were tested), several companies and financial years in one run.

## Recognition (62 English clips, 4 real Hindi/Tamil clips)

| Measure | Before | After |
|---|---|---|
| English word error rate (all 62 clips) | 12.2% | **6.0%** |
| Clean voice | 6.6% | 2.6% |
| Slow speech / fast speech | 20.4% / 16.3% | 6.1% / 8.2% |
| Added noise, 15 dB / 5 dB | 18.4% / 20.4% | 6.1% / 6.1% |
| Accounting terms heard correctly | 94.9% | 98.3% |
| Spoken numbers and amounts kept | 70.0% | **97.5%** |
| Language detected correctly | 62/62 | 62/62 |
| Hindi, real recordings (word error) | 66.7% | 70.0% (no change; the model's limit) |
| Tamil, real recordings (word error) | 87.5% | 81.3% (still poor; the model's limit) |

**Why amounts were being lost:** a setting that forbids repeated words cut sentences off before the amount ("Create a sales invoice for Kumar Traders ..." with the "2 lakh 50 thousand plus 18% GST" missing) and garbled Indian scripts. It is now used only as a second attempt when the first one visibly loops.

**Amount safety (new):** "2 lock 50,000" is rewritten to "2 lakh 50,000" and the change is shown ("Lock read as lakh, check the amount"). A figure that cannot be read one way ("2,0050,000", "to lakh") is not run: the box is left for the person to check. One case is still not caught: the British voice said "2 lakh 50 thousand" and it was heard as "2,050,000", which is a valid-looking figure. A voucher is still only saved after the person sees every line and confirms.

## Speed (this computer, small model)

| Measure | Before | After |
|---|---|---|
| Recognition time per command, median | 10.4 s | 9.9 s |
| Slowest command in the run | 52.2 s | 14.7 s |
| Memory the speech engine takes | about 2.3 GB | about 0.6 GB |
| First command after start (model loading included) | 21.0 s | 16.5 s; the model now also loads when the panel opens |
| Wait for silence before a command is sent | 1.5 s | 1.1 s |
| Audio processed per command | twice (language, then text) | once |

The target of 0.5 to 1.5 s after the end of speech is **not met**: the small model needs about 10 s on this processor (about 3.5 s to encode the audio and 5 to 7 s to write the text). The big saving is that it no longer swaps memory, which caused the 50-second commands.

The trade-off, measured once with the smaller **base** model: median 3.8 s, but English word error 12.0% and amounts kept 82.5%. It is faster and clearly less accurate, so the small model stays (accuracy first). The installed program ships only the small model.

What would be needed for the 1.5 s target: a graphics-card path (DirectML) with a different model format, or an online recogniser (cloud, only with the person's consent). Neither was done here.

Live partial transcripts while speaking are **not** provided on the on-device path: re-running a 10 s recogniser while the person speaks would only slow the final result. They need the online recogniser.

## Answers from the books (typed words; known figures)

Books used: today's sales 45,000 (2 vouchers); purchases 18,000; cash 248,000; Axis Bank 105,000; Kumar Traders owes 15,000; profit this month 20,000.

| Question set | Before | After |
|---|---|---|
| The spec's examples, English, Tamil, Tanglish, Hindi, Hinglish (22) | 11 / 22 | **22 / 22** |
| Different phrasings (18) | 5 / 18 | 11 / 18 on first try; 17 / 18 after fixing the gaps it showed |
| Median time to answer | 33 ms | 20 ms |

The one remaining miss: a bank name said in Tamil script (the account is named in English letters). It now says it cannot find that account and asks, rather than guessing or opening a screen. A question about an account that does not exist ("Zenith Bank") answers that there is no such account.

Added: cash and bank balances, the balance of a named ledger ("how much do we owe ...", "... evlo irukku"), the last N vouchers (optionally by type), GST on an amount, and "pending payments" now lists every unpaid bill (overdue shown separately). **A wrong figure was fixed:** profit counted only goods bought as stock items, so a company that books purchases without stock items was told ₹38,000 instead of ₹20,000.

## Screen

Microphone starts with immediate feedback; a ring follows the voice; Cancel while listening or recognising; the seconds counter while recognising; closing the panel or switching person throws a recording away instead of running it; someone who starts speaking at once is no longer missed; a manual stop always sends what was recorded; replies have Play again and Stop; amounts are spoken as plain numbers ("45000 rupees") so they are read exactly as shown.

## Tests after the change

`test_asr` 48/0 (it previously ran out of memory and timed out), `test_voice` 136/0, `test_voice_txn` 84/0, `test_voice_upgrade` 45/0, `test_voice_users` 73/0, `test_voice_browser` 35/0, `test_insights` 108/0, `test_accounting_audit` 144/0.

## Try Asking: suggested questions (added later)

- **109 suggested questions in 11 categories** (Business Overview, Sales & Revenue, Purchase & Expenses, Profit & Loss, Cash & Bank, Customers & Outstanding, Suppliers & Creditors, GST & Tax, Inventory & Stock, Vouchers & Accounting, Smart Business Insights), built per company: customer, supplier, bank, item and voucher names come from that company's books; a question is hidden if the company has no such name. Roles that cannot see financial figures do not get the financial questions. A non-India company sees VAT wording and no CGST/SGST/IGST questions.
- **"Give me today's summary"** (and week, month, quarter, financial year): sales, purchases, receipts, payments, expenses, voucher count, cash, bank, customer collections pending, supplier payments due; a short spoken first line, then the figures.
- **Panel:** a few questions first with "View all", category tabs, search, "Recently asked" (this browser session only, not stored on the server) and "Suggested" for the screen that is open. Tapping asks at once; the same wording typed or spoken gives the same answer.
- **Honest limits:** RRE has no cancelled/pending/modified status on vouchers, so those questions answer with what the books do record (reversals, drafts). Cash-flow forecasts are labelled estimates and refuse without enough history. Question labels are English; other languages work only for phrasings the language understanding already knows.
- **Checked:** `npm run test:voice-library` (64 checks: every suggestion is answered, figures hand-calculated against seeded vouchers, role limits, VAT company, books unchanged) and the browser test (40 checks incl. Try Asking). Existing voice/insight/audit suites unchanged and passing.
