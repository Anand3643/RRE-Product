-- Company creation: contact details, registration number and address parts. Additive only (SQLite twin: 045_company_contact_address in core/migrations.js).
ALTER TABLE rre.company_info ADD COLUMN IF NOT EXISTS business_email TEXT;
ALTER TABLE rre.company_info ADD COLUMN IF NOT EXISTS business_phone TEXT;
ALTER TABLE rre.company_info ADD COLUMN IF NOT EXISTS website TEXT;
ALTER TABLE rre.company_info ADD COLUMN IF NOT EXISTS business_reg_no TEXT;
ALTER TABLE rre.company_info ADD COLUMN IF NOT EXISTS building_no TEXT;
ALTER TABLE rre.company_info ADD COLUMN IF NOT EXISTS street TEXT;
ALTER TABLE rre.company_info ADD COLUMN IF NOT EXISTS area TEXT;
ALTER TABLE rre.company_info ADD COLUMN IF NOT EXISTS registered_office TEXT;
