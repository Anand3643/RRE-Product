-- RRE Tally: same as SQLite migration 027. Voice assistant settings per user (spoken language, speech speed, noise suppression)
-- and an opt-in command history (kept 30 days, last 50 per user). Per company, with row level security like every table.
SET search_path = rre;

ALTER TABLE voice_prefs ADD COLUMN IF NOT EXISTS speak_language text COLLATE "C" DEFAULT '';
ALTER TABLE voice_prefs ADD COLUMN IF NOT EXISTS speech_rate double precision DEFAULT 1;
ALTER TABLE voice_prefs ADD COLUMN IF NOT EXISTS noise_suppression bigint DEFAULT 1;
ALTER TABLE voice_prefs ADD COLUMN IF NOT EXISTS keep_history bigint DEFAULT 0;

CREATE SEQUENCE IF NOT EXISTS rre.voice_history_id_seq;
CREATE TABLE IF NOT EXISTS voice_history (
  company_no text NOT NULL DEFAULT current_setting('rre.company_id'),
  id bigint NOT NULL,
  username text COLLATE "C" NOT NULL,
  text text COLLATE "C" NOT NULL,
  status text COLLATE "C",
  intent text COLLATE "C",
  language text COLLATE "C",
  created_at text COLLATE "C" DEFAULT to_char(timezone('utc', now()), 'YYYY-MM-DD HH24:MI:SS'),
  _created_at timestamptz NOT NULL DEFAULT now(),
  _updated_at timestamptz NOT NULL DEFAULT now(),
  _created_by text DEFAULT nullif(current_setting('rre.user_id', true), ''),
  PRIMARY KEY (company_no, id)
);
CREATE INDEX IF NOT EXISTS idx_voice_history_user ON voice_history (company_no, username, id);

DROP TRIGGER IF EXISTS trg_voice_history_id ON voice_history;
CREATE TRIGGER trg_voice_history_id BEFORE INSERT ON voice_history FOR EACH ROW EXECUTE FUNCTION rre_assign_id();
DROP TRIGGER IF EXISTS trg_voice_history_touch ON voice_history;
CREATE TRIGGER trg_voice_history_touch BEFORE UPDATE ON voice_history FOR EACH ROW EXECUTE FUNCTION rre_touch();

GRANT SELECT, INSERT, UPDATE, DELETE ON voice_history TO rre_app;
GRANT USAGE, SELECT, UPDATE ON rre.voice_history_id_seq TO rre_app;
ALTER TABLE voice_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE voice_history FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_isolation ON voice_history;
CREATE POLICY company_isolation ON voice_history TO rre_app USING (company_no = rre.current_company()) WITH CHECK (company_no = rre.current_company());
