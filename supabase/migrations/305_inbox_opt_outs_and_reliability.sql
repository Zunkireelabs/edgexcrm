-- Migration 305: WhatsApp reliability + STOP/START (EDGEX-274)
--
-- Additive only: one new table, three new nullable columns on messages.
--   inbox_opt_outs                 who typed STOP. AI/automatic messages and marketing are separate: START clears only the first.
--                                  Keyed by contact (not by chat), so a second chat of the same person is covered too.
--   messages.inbound_processing_at set while an inbound message is being processed, NULL once it is finished. A row still set after
--                                  a crash is picked up again. NULL on every existing row, which reads as "finished".
--   messages.interactive_reply     what a button or list reply chose: { kind, id, title, description }.
--   messages.template_category     Meta's category when an outbound message was a template, NULL otherwise. A failed template is
--                                  retried as plain text, so this is how STOP still recognises an offer.
--
-- Expected before/after row counts: inbox_opt_outs: new table, 0 rows. messages: unchanged (0 rows touched).
-- Rollback: DROP TABLE IF EXISTS inbox_opt_outs;
--           ALTER TABLE messages DROP COLUMN IF EXISTS inbound_processing_at, DROP COLUMN IF EXISTS interactive_reply,
--             DROP COLUMN IF EXISTS template_category;
-- Applied: stage HELD (the stage pipeline applies it on merge) / prod HELD (approval-gated pipeline).

BEGIN;

CREATE TABLE IF NOT EXISTS inbox_opt_outs (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider             TEXT NOT NULL,
  contact_key          TEXT NOT NULL,          -- phone digits, or the WhatsApp business-scoped user id
  automated_stopped_at TIMESTAMPTZ,            -- NULL = automatic messages allowed
  marketing_stopped_at TIMESTAMPTZ,            -- NULL = not opted out (this is NOT proof of consent)
  last_command         TEXT NOT NULL CHECK (last_command IN ('stop', 'start')),
  last_command_at      TIMESTAMPTZ NOT NULL,   -- when the person sent it
  last_command_text    TEXT,                   -- their own words, as proof
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_inbox_opt_outs_contact
  ON inbox_opt_outs (tenant_id, provider, contact_key);

DROP TRIGGER IF EXISTS set_inbox_opt_outs_updated_at ON inbox_opt_outs;
CREATE TRIGGER set_inbox_opt_outs_updated_at
  BEFORE UPDATE ON inbox_opt_outs
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Read-only for the team. Only the server writes it, so nobody can quietly undo a student's STOP.
ALTER TABLE inbox_opt_outs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Tenant members can read inbox opt-outs" ON inbox_opt_outs;
CREATE POLICY "Tenant members can read inbox opt-outs"
  ON inbox_opt_outs FOR SELECT
  USING (tenant_id IN (SELECT get_user_tenant_ids()));

DROP POLICY IF EXISTS "Service role full access to inbox opt-outs" ON inbox_opt_outs;
CREATE POLICY "Service role full access to inbox opt-outs"
  ON inbox_opt_outs FOR ALL
  USING (auth.role() = 'service_role');

ALTER TABLE messages ADD COLUMN IF NOT EXISTS inbound_processing_at TIMESTAMPTZ;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS interactive_reply JSONB;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS template_category TEXT;

INSERT INTO public.schema_migrations (version) VALUES ('305_inbox_opt_outs_and_reliability.sql')
  ON CONFLICT (version) DO NOTHING;

COMMIT;
