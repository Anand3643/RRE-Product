-- UAE VAT. Additive only (SQLite twin: 043_uae_vat in core/migrations.js).
ALTER TABLE rre.company_info ADD COLUMN IF NOT EXISTS tax_reg_no TEXT;
CREATE TABLE IF NOT EXISTS rre.tax_rates (id SERIAL PRIMARY KEY, country_code TEXT NOT NULL, category TEXT NOT NULL, rate TEXT NOT NULL, effective_from TEXT NOT NULL);
INSERT INTO rre.tax_rates (country_code, category, rate, effective_from) SELECT 'AE', 'standard', '5', '2018-01-01' WHERE NOT EXISTS (SELECT 1 FROM rre.tax_rates WHERE country_code = 'AE');
CREATE TABLE IF NOT EXISTS rre.voucher_vat (voucher_id INTEGER PRIMARY KEY, party_name TEXT, party_trn TEXT, party_address TEXT, emirate TEXT, supply_type TEXT, inclusive INTEGER, company_trn TEXT, net TEXT, vat TEXT, total TEXT, reverse_vat TEXT, recoverable_vat TEXT);
CREATE TABLE IF NOT EXISTS rre.voucher_vat_lines (voucher_id INTEGER NOT NULL, line_no INTEGER NOT NULL, description TEXT, stock_item_id INTEGER, quantity TEXT, price TEXT, discount_pct TEXT, category TEXT, rate TEXT, net TEXT, vat TEXT, reverse_vat TEXT, recoverable INTEGER, PRIMARY KEY (voucher_id, line_no));
