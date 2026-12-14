-- RRE Tally: same as SQLite migration 037. Unit categories, product conversions, line units, GST registration type. Additive only.
-- The new table is per company with row level security like every other table; quantities and factors are numeric, never floating point.
SET search_path = rre;

ALTER TABLE units_of_measure ADD COLUMN IF NOT EXISTS category text COLLATE "C";
ALTER TABLE inventory_entries ADD COLUMN IF NOT EXISTS entry_uom text COLLATE "C";
ALTER TABLE inventory_entries ADD COLUMN IF NOT EXISTS entry_qty numeric(18,4);
ALTER TABLE inventory_entries ADD COLUMN IF NOT EXISTS entry_rate numeric(18,4);
ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS gst_registration_type text COLLATE "C";

CREATE SEQUENCE IF NOT EXISTS rre.stock_item_units_id_seq;
CREATE TABLE IF NOT EXISTS stock_item_units (
  company_no text NOT NULL DEFAULT current_setting('rre.company_id'),
  id bigint NOT NULL,
  stock_item_id bigint NOT NULL,
  uom_id bigint NOT NULL,
  factor numeric(24,10) NOT NULL,
  _created_at timestamptz NOT NULL DEFAULT now(),
  _updated_at timestamptz NOT NULL DEFAULT now(),
  _created_by text DEFAULT nullif(current_setting('rre.user_id', true), ''),
  PRIMARY KEY (company_no, id),
  UNIQUE (company_no, stock_item_id, uom_id)
);
DROP TRIGGER IF EXISTS trg_stock_item_units_id ON stock_item_units;
CREATE TRIGGER trg_stock_item_units_id BEFORE INSERT ON stock_item_units FOR EACH ROW EXECUTE FUNCTION rre_assign_id();
DROP TRIGGER IF EXISTS trg_stock_item_units_touch ON stock_item_units;
CREATE TRIGGER trg_stock_item_units_touch BEFORE UPDATE ON stock_item_units FOR EACH ROW EXECUTE FUNCTION rre_touch();

GRANT SELECT, INSERT, UPDATE, DELETE ON stock_item_units TO rre_app;
GRANT USAGE, SELECT, UPDATE ON rre.stock_item_units_id_seq TO rre_app;
ALTER TABLE stock_item_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_item_units FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_isolation ON stock_item_units;
CREATE POLICY company_isolation ON stock_item_units TO rre_app USING (company_no = rre.current_company()) WITH CHECK (company_no = rre.current_company());
