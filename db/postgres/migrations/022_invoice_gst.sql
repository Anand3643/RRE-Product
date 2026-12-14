-- RRE Tally: same as SQLite migration 038. The GST details of an invoice and the GST / cess rate of each stock line. Additive only.
-- The new table is per company with row level security like every other table.
SET search_path = rre;

ALTER TABLE inventory_entries ADD COLUMN IF NOT EXISTS line_gst_rate numeric(18,4);
ALTER TABLE inventory_entries ADD COLUMN IF NOT EXISTS line_cess_rate numeric(18,4);

CREATE TABLE IF NOT EXISTS voucher_gst (
  company_no text NOT NULL DEFAULT current_setting('rre.company_id'),
  voucher_id bigint NOT NULL,
  party_name text COLLATE "C",
  gstin text COLLATE "C",
  state text COLLATE "C",
  state_code text COLLATE "C",
  billing_address text COLLATE "C",
  shipping_address text COLLATE "C",
  pos_code text COLLATE "C",
  reg_type text COLLATE "C",
  treatment text COLLATE "C",
  manual_tax bigint DEFAULT 0,
  _created_at timestamptz NOT NULL DEFAULT now(),
  _updated_at timestamptz NOT NULL DEFAULT now(),
  _created_by text DEFAULT nullif(current_setting('rre.user_id', true), ''),
  PRIMARY KEY (company_no, voucher_id),
  FOREIGN KEY (company_no, voucher_id) REFERENCES vouchers (company_no, id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
);
DROP TRIGGER IF EXISTS trg_voucher_gst_touch ON voucher_gst;
CREATE TRIGGER trg_voucher_gst_touch BEFORE UPDATE ON voucher_gst FOR EACH ROW EXECUTE FUNCTION rre_touch();

GRANT SELECT, INSERT, UPDATE, DELETE ON voucher_gst TO rre_app;
ALTER TABLE voucher_gst ENABLE ROW LEVEL SECURITY;
ALTER TABLE voucher_gst FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_isolation ON voucher_gst;
CREATE POLICY company_isolation ON voucher_gst TO rre_app USING (company_no = rre.current_company()) WITH CHECK (company_no = rre.current_company());
