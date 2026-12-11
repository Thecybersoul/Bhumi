-- 034 — Inventory truth (Phase 2): one record per fact about a listing.
-- kind: survey (Sy./hissa/khata/extents), chain (title deed links), mandate, opinion (lawyer), price (history)
CREATE TABLE IF NOT EXISTS property_facts (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id  UUID NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('survey', 'chain', 'mandate', 'opinion', 'price')),
  data         JSONB NOT NULL DEFAULT '{}',
  created_by   TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_property_facts ON property_facts(property_id, kind, created_at);
ALTER TABLE property_facts ENABLE ROW LEVEL SECURITY;
NOTIFY pgrst, 'reload schema';
