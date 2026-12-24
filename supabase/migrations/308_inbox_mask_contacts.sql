-- Migration 308: EDGEX-307, the tenant's "mask contact details in the Inbox" switch, and the chat a call-back task came from.
--
-- Additive only, safe to run twice.
--   Expected before/after row counts: 0 rows touched (new columns are false / NULL).
--   Rollback: DROP INDEX IF EXISTS idx_tasks_source_conversation; ALTER TABLE tasks DROP COLUMN IF EXISTS source_conversation_id;
--             ALTER TABLE tenants DROP COLUMN IF EXISTS inbox_mask_contacts;   (revert the code first)
--   Applied: stage HELD / prod HELD.

BEGIN;

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS inbox_mask_contacts boolean NOT NULL DEFAULT false;

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source_conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_source_conversation
  ON tasks (tenant_id, source_conversation_id) WHERE source_conversation_id IS NOT NULL;

INSERT INTO public.schema_migrations (version) VALUES ('308_inbox_mask_contacts.sql')
  ON CONFLICT (version) DO NOTHING;

COMMIT;
