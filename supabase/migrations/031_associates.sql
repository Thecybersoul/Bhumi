-- ═══════════════════════════════════════════════════════════
-- 031 — Bhumi Associates: outside co-brokers with a login
--
-- An associate is an agent contact (016) who also has a portal
-- login. What they can see is exactly the listings and deals the
-- team has attached them to, as the buyer's side or the seller's
-- side, through contact_links (015):
--
--   contact_links.portal   the team granted this associate access to
--                          the record
--   contact_links.side     which side of the deal they work for:
--                          'Buyer side' or 'Seller side'
--
-- associate_accounts holds the login itself: an email, a password
-- hash (scrypt, like admin_users), and an invite that is a one-time
-- link (only its SHA-256 is stored).
--
-- Notes and documents an associate adds go into the ordinary notes
-- and documents tables, marked with their contact, so the team sees
-- them where it already looks, and the associate sees only their own.
-- ═══════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS associate_accounts (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id         UUID NOT NULL UNIQUE REFERENCES contacts(id) ON DELETE CASCADE,
  email              TEXT NOT NULL UNIQUE,
  password_hash      TEXT,
  status             TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'suspended')),
  invite_hash        TEXT,
  invite_expires_at  TIMESTAMPTZ,
  last_login_at      TIMESTAMPTZ,
  created_by         TEXT DEFAULT '',
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE associate_accounts ENABLE ROW LEVEL SECURITY;

ALTER TABLE contact_links ADD COLUMN IF NOT EXISTS portal BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE contact_links ADD COLUMN IF NOT EXISTS side   TEXT    NOT NULL DEFAULT '';
ALTER TABLE contact_links DROP CONSTRAINT IF EXISTS contact_links_side_check;
ALTER TABLE contact_links ADD CONSTRAINT contact_links_side_check CHECK (side IN ('', 'Buyer side', 'Seller side'));
CREATE INDEX IF NOT EXISTS idx_contact_links_portal ON contact_links(contact_id) WHERE portal;

ALTER TABLE notes     ADD COLUMN IF NOT EXISTS associate_contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS associate_contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_notes_associate     ON notes(associate_contact_id)     WHERE associate_contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_documents_associate ON documents(associate_contact_id) WHERE associate_contact_id IS NOT NULL;

NOTIFY pgrst, 'reload schema';
