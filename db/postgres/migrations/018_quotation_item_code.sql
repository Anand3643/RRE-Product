-- RRE Tally: same as SQLite migration 034. The item code / part number of a quotation line. Additive only.
SET search_path = rre;

ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS item_code text COLLATE "C";
