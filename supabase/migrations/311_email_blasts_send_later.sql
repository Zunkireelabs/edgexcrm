-- Migration 311: email campaigns can be sent later and use a ready-made design (EDGEX-312).
--
-- Additive only: three nullable columns on email_blasts. No new table, so no new RLS.
--   Expected before/after row counts: 0 rows touched.
--   Rollback: ALTER TABLE public.email_blasts DROP COLUMN IF EXISTS scheduled_by,
--             DROP COLUMN IF EXISTS design, DROP COLUMN IF EXISTS failure_reason;
--   Applied: stage <pending> / prod <pending>.

BEGIN;

ALTER TABLE public.email_blasts
  ADD COLUMN IF NOT EXISTS scheduled_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS design JSONB,            -- words for a ready-made design; NULL = own HTML
  ADD COLUMN IF NOT EXISTS failure_reason TEXT;     -- plain sentence shown when a campaign was not sent

INSERT INTO public.schema_migrations (version) VALUES ('311_email_blasts_send_later.sql')
  ON CONFLICT (version) DO NOTHING;

COMMIT;
