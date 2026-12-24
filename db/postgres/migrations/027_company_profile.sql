-- Company creation details. Additive only (SQLite twin: 044_company_profile in core/migrations.js).
ALTER TABLE rre.company_info ADD COLUMN IF NOT EXISTS business_type TEXT;
ALTER TABLE rre.company_info ADD COLUMN IF NOT EXISTS city TEXT;
ALTER TABLE rre.company_info ADD COLUMN IF NOT EXISTS tax_system TEXT;
ALTER TABLE rre.company_info ADD COLUMN IF NOT EXISTS date_format TEXT;
