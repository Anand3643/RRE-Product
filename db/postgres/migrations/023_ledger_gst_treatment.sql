-- GST treatment of a ledger and of an invoice. Additive only (SQLite twin: 039_ledger_gst_treatment in core/migrations.js).
ALTER TABLE rre.ledgers ADD COLUMN IF NOT EXISTS place_of_supply TEXT;
ALTER TABLE rre.ledgers ADD COLUMN IF NOT EXISTS gst_applicable TEXT;
ALTER TABLE rre.ledgers ADD COLUMN IF NOT EXISTS default_tax_rate DOUBLE PRECISION;
ALTER TABLE rre.ledgers ADD COLUMN IF NOT EXISTS reverse_charge INTEGER DEFAULT 0;
ALTER TABLE rre.ledgers ADD COLUMN IF NOT EXISTS gst_supply_option TEXT;
ALTER TABLE rre.ledgers ADD COLUMN IF NOT EXISTS sez_type TEXT;
ALTER TABLE rre.voucher_gst ADD COLUMN IF NOT EXISTS supply_option TEXT;
ALTER TABLE rre.voucher_gst ADD COLUMN IF NOT EXISTS reverse_charge INTEGER DEFAULT 0;
