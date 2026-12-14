-- Migration 303: messages.queued_at (EDGEX-267) — when an outbound message entered "queued", so a clean-up job can tell a
-- stuck send from one that is still in progress (created_at is wrong for approved drafts and retries, which keep an old one).
--
-- Additive only. Wrap in BEGIN/COMMIT.
--   Expected before/after row counts: messages: unchanged (0 rows touched; new column is NULL on existing rows —
--   the sweeper reads COALESCE(queued_at, created_at)).
--   Rollback: DROP INDEX IF EXISTS idx_messages_queued_at; ALTER TABLE messages DROP COLUMN IF EXISTS queued_at;
--   Applied: stage <pending: deploy-staging pipeline> / prod HELD (approval-gated pipeline).

BEGIN;

ALTER TABLE messages ADD COLUMN IF NOT EXISTS queued_at TIMESTAMPTZ;

-- Only queued rows are ever scanned by the sweeper, so a partial index keeps it tiny.
CREATE INDEX IF NOT EXISTS idx_messages_queued_at
  ON messages (queued_at)
  WHERE status = 'queued';

INSERT INTO public.schema_migrations (version) VALUES ('303_messages_queued_at.sql')
  ON CONFLICT (version) DO NOTHING;

COMMIT;
