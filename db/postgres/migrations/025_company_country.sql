-- ISO country code of the company. Additive only (SQLite twin: 042_company_country in core/migrations.js).
ALTER TABLE rre.company_info ADD COLUMN IF NOT EXISTS country_code TEXT;
