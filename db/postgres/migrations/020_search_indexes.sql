-- RRE Tally: same as SQLite migration 036. Indexes for the universal search. Additive only.
SET search_path = rre;

CREATE INDEX IF NOT EXISTS idx_ledgers_group ON ledgers(group_id);
CREATE INDEX IF NOT EXISTS idx_vouchers_party ON vouchers(party_ledger_id);
CREATE INDEX IF NOT EXISTS idx_vouchers_ref ON vouchers(reference_no);
CREATE INDEX IF NOT EXISTS idx_stock_items_group ON stock_items(stock_group_id);
CREATE INDEX IF NOT EXISTS idx_account_groups_parent ON account_groups(parent_id);
CREATE INDEX IF NOT EXISTS idx_quotations_party ON quotations(party_ledger_id);
CREATE INDEX IF NOT EXISTS idx_quotations_customer ON quotations(customer_name);
CREATE INDEX IF NOT EXISTS idx_ledgers_gstin ON ledgers(gstin);
