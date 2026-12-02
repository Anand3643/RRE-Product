-- RRE Tally: same as SQLite migration 031. Contra vouchers (transfers between the company's own cash and bank accounts) record the
-- instrument: its date, the bank and the branch. Additive only; older vouchers keep them empty.
SET search_path = rre;
ALTER TABLE rre.vouchers ADD COLUMN IF NOT EXISTS instrument_date text;
ALTER TABLE rre.vouchers ADD COLUMN IF NOT EXISTS bank_name text;
ALTER TABLE rre.vouchers ADD COLUMN IF NOT EXISTS bank_branch text;
