-- RRE Tally: same as SQLite migration 032. Voucher numbering settings and the highest number issued in each series, per company,
-- with row level security like every table. Additive only.
SET search_path = rre;

CREATE TABLE IF NOT EXISTS voucher_numbering (
  company_no text NOT NULL DEFAULT current_setting('rre.company_id'),
  voucher_type text COLLATE "C" NOT NULL,
  method text COLLATE "C" NOT NULL DEFAULT 'auto',
  prefix text NOT NULL DEFAULT '',
  suffix text NOT NULL DEFAULT '',
  start_number bigint NOT NULL DEFAULT 1,
  padding bigint NOT NULL DEFAULT 4,
  _created_at timestamptz NOT NULL DEFAULT now(), _updated_at timestamptz NOT NULL DEFAULT now(), _created_by text DEFAULT nullif(current_setting('rre.user_id', true), ''),
  PRIMARY KEY (company_no, voucher_type)
);
DROP TRIGGER IF EXISTS trg_voucher_numbering_touch ON voucher_numbering;
CREATE TRIGGER trg_voucher_numbering_touch BEFORE UPDATE ON voucher_numbering FOR EACH ROW EXECUTE FUNCTION rre_touch();
GRANT SELECT, INSERT, UPDATE, DELETE ON voucher_numbering TO rre_app;
ALTER TABLE voucher_numbering ENABLE ROW LEVEL SECURITY;
ALTER TABLE voucher_numbering FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_isolation ON voucher_numbering;
CREATE POLICY company_isolation ON voucher_numbering TO rre_app USING (company_no = rre.current_company()) WITH CHECK (company_no = rre.current_company());

CREATE TABLE IF NOT EXISTS voucher_number_counters (
  company_no text NOT NULL DEFAULT current_setting('rre.company_id'),
  series text COLLATE "C" NOT NULL,
  last_number bigint NOT NULL,
  _created_at timestamptz NOT NULL DEFAULT now(), _updated_at timestamptz NOT NULL DEFAULT now(), _created_by text DEFAULT nullif(current_setting('rre.user_id', true), ''),
  PRIMARY KEY (company_no, series)
);
DROP TRIGGER IF EXISTS trg_voucher_number_counters_touch ON voucher_number_counters;
CREATE TRIGGER trg_voucher_number_counters_touch BEFORE UPDATE ON voucher_number_counters FOR EACH ROW EXECUTE FUNCTION rre_touch();
GRANT SELECT, INSERT, UPDATE, DELETE ON voucher_number_counters TO rre_app;
ALTER TABLE voucher_number_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE voucher_number_counters FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_isolation ON voucher_number_counters;
CREATE POLICY company_isolation ON voucher_number_counters TO rre_app USING (company_no = rre.current_company()) WITH CHECK (company_no = rre.current_company());
