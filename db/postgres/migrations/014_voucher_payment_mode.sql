-- RRE Tally: same as SQLite migration 030. Payment and Receipt vouchers record how the money moved
-- (Cash, Bank Transfer, UPI, Cheque, Card, Other). Additive only; older vouchers keep it empty.
SET search_path = rre;
ALTER TABLE rre.vouchers ADD COLUMN IF NOT EXISTS payment_mode text;
