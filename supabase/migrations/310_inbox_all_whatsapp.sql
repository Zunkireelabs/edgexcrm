-- Migration 310: EDGEX-308, the tenant's "everyone with the Inbox sees every WhatsApp chat" switch.
--
-- Additive only, safe to run twice.
--   Expected before/after row counts: 0 rows touched (the new column is false).
--   Rollback: ALTER TABLE tenants DROP COLUMN IF EXISTS inbox_all_whatsapp;   (revert the code first)
--   Applied: stage HELD / prod HELD.

BEGIN;

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS inbox_all_whatsapp boolean NOT NULL DEFAULT false;

INSERT INTO public.schema_migrations (version) VALUES ('310_inbox_all_whatsapp.sql')
  ON CONFLICT (version) DO NOTHING;

COMMIT;
