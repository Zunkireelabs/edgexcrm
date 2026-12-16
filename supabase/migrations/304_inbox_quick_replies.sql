-- Migration 304: Inbox quick replies (EDGEX-287) — saved answers staff insert into the message box.
--
-- Additive only: one new table. Shared per tenant; any tenant member can read, only owner/admin can write.
-- Nothing here sends a message.
--
-- Expected before/after row counts: inbox_quick_replies: new table, 0 rows.
-- Rollback: DROP TABLE IF EXISTS inbox_quick_replies;
-- Applied: stage HELD / prod HELD (the stage pipeline applies it).

BEGIN;

CREATE TABLE IF NOT EXISTS inbox_quick_replies (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_inbox_quick_replies_tenant ON inbox_quick_replies (tenant_id);

DROP TRIGGER IF EXISTS set_inbox_quick_replies_updated_at ON inbox_quick_replies;
CREATE TRIGGER set_inbox_quick_replies_updated_at
  BEFORE UPDATE ON inbox_quick_replies
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

ALTER TABLE inbox_quick_replies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Tenant members can read quick replies" ON inbox_quick_replies;
CREATE POLICY "Tenant members can read quick replies"
  ON inbox_quick_replies FOR SELECT
  USING (tenant_id IN (SELECT get_user_tenant_ids()));

DROP POLICY IF EXISTS "Tenant admins can write quick replies" ON inbox_quick_replies;
CREATE POLICY "Tenant admins can write quick replies"
  ON inbox_quick_replies FOR ALL
  USING (is_tenant_admin(tenant_id))
  WITH CHECK (is_tenant_admin(tenant_id));

DROP POLICY IF EXISTS "Service role full access to quick replies" ON inbox_quick_replies;
CREATE POLICY "Service role full access to quick replies"
  ON inbox_quick_replies FOR ALL
  USING (auth.role() = 'service_role');

INSERT INTO public.schema_migrations (version) VALUES ('304_inbox_quick_replies.sql')
  ON CONFLICT (version) DO NOTHING;

COMMIT;
