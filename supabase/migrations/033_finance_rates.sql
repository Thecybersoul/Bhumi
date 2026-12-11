-- 033 — Statutory rates the team can change (GST, TDS, stamp duty, registration).
-- A row overrides the default in lib/finance.ts (and any RATE_* env var).
CREATE TABLE IF NOT EXISTS finance_rates (
  key         TEXT PRIMARY KEY,
  value       NUMERIC NOT NULL CHECK (value >= 0),
  updated_by  TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE finance_rates ENABLE ROW LEVEL SECURITY;
NOTIFY pgrst, 'reload schema';
