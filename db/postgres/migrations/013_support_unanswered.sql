-- RRE Tally: same as SQLite migration 029. Questions the Support Centre could not answer (or had to ask about), for administrators to
-- review and turn into FAQs. Per company, with row level security like every table.
SET search_path = rre;

CREATE SEQUENCE IF NOT EXISTS rre.support_unanswered_id_seq;
CREATE TABLE IF NOT EXISTS support_unanswered (
  company_no text NOT NULL DEFAULT current_setting('rre.company_id'),
  id bigint NOT NULL,
  question text COLLATE "C" NOT NULL, normalized text COLLATE "C" NOT NULL, username text COLLATE "C", user_role text COLLATE "C", portal bigint DEFAULT 0, outcome text COLLATE "C",
  status text COLLATE "C" NOT NULL DEFAULT 'open', faq_slug text COLLATE "C",
  created_at text COLLATE "C" DEFAULT to_char(timezone('utc', now()), 'YYYY-MM-DD HH24:MI:SS'),
  updated_at text COLLATE "C" DEFAULT to_char(timezone('utc', now()), 'YYYY-MM-DD HH24:MI:SS'),
  _created_at timestamptz NOT NULL DEFAULT now(), _updated_at timestamptz NOT NULL DEFAULT now(), _created_by text DEFAULT nullif(current_setting('rre.user_id', true), ''),
  PRIMARY KEY (company_no, id)
);
CREATE INDEX IF NOT EXISTS idx_support_unanswered ON support_unanswered (company_no, status, normalized);

DROP TRIGGER IF EXISTS trg_support_unanswered_id ON support_unanswered;
CREATE TRIGGER trg_support_unanswered_id BEFORE INSERT ON support_unanswered FOR EACH ROW EXECUTE FUNCTION rre_assign_id();
DROP TRIGGER IF EXISTS trg_support_unanswered_touch ON support_unanswered;
CREATE TRIGGER trg_support_unanswered_touch BEFORE UPDATE ON support_unanswered FOR EACH ROW EXECUTE FUNCTION rre_touch();
GRANT SELECT, INSERT, UPDATE, DELETE ON support_unanswered TO rre_app;
GRANT USAGE, SELECT, UPDATE ON rre.support_unanswered_id_seq TO rre_app;
ALTER TABLE support_unanswered ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_unanswered FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_isolation ON support_unanswered;
CREATE POLICY company_isolation ON support_unanswered TO rre_app USING (company_no = rre.current_company()) WITH CHECK (company_no = rre.current_company());
