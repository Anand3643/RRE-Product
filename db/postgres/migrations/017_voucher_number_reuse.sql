-- RRE Tally: same as SQLite migration 033. What happens to the number of a deleted voucher ('last', 'fill' or 'never'). Additive only.
SET search_path = rre;

ALTER TABLE voucher_numbering ADD COLUMN IF NOT EXISTS reuse text COLLATE "C" NOT NULL DEFAULT 'last';
