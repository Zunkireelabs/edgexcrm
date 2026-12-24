-- Migration 306: per-branch "Inbox access" switch (EDGEX-306).
--
-- Additive only. No data changes: every branch starts on; admins switch branches off in Settings.
--   Expected before/after row counts: 0 rows touched.
--   Rollback: ALTER TABLE public.branches DROP COLUMN IF EXISTS inbox_enabled;
--   Applied: stage HELD / prod HELD.

BEGIN;

ALTER TABLE public.branches ADD COLUMN IF NOT EXISTS inbox_enabled BOOLEAN NOT NULL DEFAULT true;

INSERT INTO public.schema_migrations (version) VALUES ('306_branches_inbox_enabled.sql')
  ON CONFLICT (version) DO NOTHING;

COMMIT;
