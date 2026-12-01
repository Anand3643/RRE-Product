-- RRE Tally: same as SQLite migration 028. Support Centre: administrators' FAQs, support tickets (+ messages, optional attachment)
-- and Helpful / Not helpful feedback. Per company, with row level security like every table.
SET search_path = rre;

CREATE SEQUENCE IF NOT EXISTS rre.support_faqs_id_seq;
CREATE TABLE IF NOT EXISTS support_faqs (
  company_no text NOT NULL DEFAULT current_setting('rre.company_id'),
  id bigint NOT NULL,
  slug text COLLATE "C" NOT NULL,
  category text COLLATE "C", question text COLLATE "C" NOT NULL, alt text COLLATE "C", answer text COLLATE "C" NOT NULL, steps text COLLATE "C", module text COLLATE "C",
  who text COLLATE "C" DEFAULT 'all', related text COLLATE "C", status text COLLATE "C" NOT NULL DEFAULT 'draft', removed bigint DEFAULT 0,
  created_by text COLLATE "C", updated_by text COLLATE "C",
  created_at text COLLATE "C" DEFAULT to_char(timezone('utc', now()), 'YYYY-MM-DD HH24:MI:SS'),
  updated_at text COLLATE "C" DEFAULT to_char(timezone('utc', now()), 'YYYY-MM-DD HH24:MI:SS'),
  _created_at timestamptz NOT NULL DEFAULT now(), _updated_at timestamptz NOT NULL DEFAULT now(), _created_by text DEFAULT nullif(current_setting('rre.user_id', true), ''),
  PRIMARY KEY (company_no, id), UNIQUE (company_no, slug)
);

CREATE SEQUENCE IF NOT EXISTS rre.support_tickets_id_seq;
CREATE TABLE IF NOT EXISTS support_tickets (
  company_no text NOT NULL DEFAULT current_setting('rre.company_id'),
  id bigint NOT NULL,
  title text COLLATE "C" NOT NULL, description text COLLATE "C", username text COLLATE "C" NOT NULL, user_role text COLLATE "C", user_id text COLLATE "C", portal bigint DEFAULT 0,
  module text COLLATE "C", error_message text COLLATE "C", conversation text COLLATE "C", status text COLLATE "C" NOT NULL DEFAULT 'Open', priority text COLLATE "C" DEFAULT 'Normal', assigned_to text COLLATE "C",
  attachment_name text COLLATE "C", attachment_mime text COLLATE "C", attachment bytea,
  created_at text COLLATE "C" DEFAULT to_char(timezone('utc', now()), 'YYYY-MM-DD HH24:MI:SS'),
  updated_at text COLLATE "C" DEFAULT to_char(timezone('utc', now()), 'YYYY-MM-DD HH24:MI:SS'),
  resolved_at text COLLATE "C",
  _created_at timestamptz NOT NULL DEFAULT now(), _updated_at timestamptz NOT NULL DEFAULT now(), _created_by text DEFAULT nullif(current_setting('rre.user_id', true), ''),
  PRIMARY KEY (company_no, id)
);
CREATE INDEX IF NOT EXISTS idx_support_tickets_user ON support_tickets (company_no, username, id);
CREATE INDEX IF NOT EXISTS idx_support_tickets_status ON support_tickets (company_no, status, id);

CREATE SEQUENCE IF NOT EXISTS rre.support_ticket_messages_id_seq;
CREATE TABLE IF NOT EXISTS support_ticket_messages (
  company_no text NOT NULL DEFAULT current_setting('rre.company_id'),
  id bigint NOT NULL,
  ticket_id bigint NOT NULL,
  author text COLLATE "C" NOT NULL, author_role text COLLATE "C", body text COLLATE "C" NOT NULL, internal bigint DEFAULT 0,
  created_at text COLLATE "C" DEFAULT to_char(timezone('utc', now()), 'YYYY-MM-DD HH24:MI:SS'),
  _created_at timestamptz NOT NULL DEFAULT now(), _updated_at timestamptz NOT NULL DEFAULT now(), _created_by text DEFAULT nullif(current_setting('rre.user_id', true), ''),
  PRIMARY KEY (company_no, id),
  FOREIGN KEY (company_no, ticket_id) REFERENCES support_tickets (company_no, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_support_ticket_messages ON support_ticket_messages (company_no, ticket_id, id);

CREATE SEQUENCE IF NOT EXISTS rre.support_feedback_id_seq;
CREATE TABLE IF NOT EXISTS support_feedback (
  company_no text NOT NULL DEFAULT current_setting('rre.company_id'),
  id bigint NOT NULL,
  username text COLLATE "C", user_role text COLLATE "C", question text COLLATE "C", article_id text COLLATE "C", helpful bigint NOT NULL, comment text COLLATE "C",
  created_at text COLLATE "C" DEFAULT to_char(timezone('utc', now()), 'YYYY-MM-DD HH24:MI:SS'),
  _created_at timestamptz NOT NULL DEFAULT now(), _updated_at timestamptz NOT NULL DEFAULT now(), _created_by text DEFAULT nullif(current_setting('rre.user_id', true), ''),
  PRIMARY KEY (company_no, id)
);
CREATE INDEX IF NOT EXISTS idx_support_feedback_article ON support_feedback (company_no, article_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['support_faqs', 'support_tickets', 'support_ticket_messages', 'support_feedback'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_id ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_id BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION rre_assign_id()', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_touch ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION rre_touch()', t, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO rre_app', t);
    EXECUTE format('GRANT USAGE, SELECT, UPDATE ON rre.%I TO rre_app', t || '_id_seq');
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS company_isolation ON %I', t);
    EXECUTE format('CREATE POLICY company_isolation ON %I TO rre_app USING (company_no = rre.current_company()) WITH CHECK (company_no = rre.current_company())', t);
  END LOOP;
END $$;
