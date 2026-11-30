-- ═══════════════════════════════════════════════════════════
-- 030 — Indexes for follow-ups
--
-- Every prospect and deal save looks up its open "Follow up: …" task
-- by entity (lib/followups.ts), and "Do today", reminders and the
-- prospect/deal lists filter or sort on next_date. None of these had
-- an index. Index-only: safe to re-run, changes no data.
-- ═══════════════════════════════════════════════════════════

CREATE INDEX IF NOT EXISTS idx_tasks_open_entity
  ON tasks (entity_type, entity_id) WHERE status = 'Open';

CREATE INDEX IF NOT EXISTS idx_prospects_next_date
  ON prospects (next_date) WHERE next_date IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_transactions_next_date
  ON transactions (next_date) WHERE next_date IS NOT NULL;
