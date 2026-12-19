-- Multi-currency stage 1: additional currencies and exchange rate history. Additive only (SQLite twin: 041_multi_currency in core/migrations.js).
ALTER TABLE rre.company_info ADD COLUMN IF NOT EXISTS multi_currency INTEGER DEFAULT 0;
CREATE TABLE IF NOT EXISTS rre.company_currencies (code TEXT PRIMARY KEY, added_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS rre.exchange_rates (id SERIAL PRIMARY KEY, currency TEXT NOT NULL, rate TEXT NOT NULL, effective_date TEXT NOT NULL, source TEXT NOT NULL, created_by TEXT, created_at TIMESTAMPTZ DEFAULT now());
CREATE INDEX IF NOT EXISTS idx_exchange_rates ON rre.exchange_rates (currency, effective_date);
