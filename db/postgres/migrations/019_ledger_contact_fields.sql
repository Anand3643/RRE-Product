-- RRE Tally: same as SQLite migration 035. Ledger phone, email, country, bank name and how the ledger was created. Additive only.
SET search_path = rre;

ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS phone text COLLATE "C";
ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS email text COLLATE "C";
ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS country text COLLATE "C";
ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS bank_name text COLLATE "C";
ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS source text COLLATE "C";
