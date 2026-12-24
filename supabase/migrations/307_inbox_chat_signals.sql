-- Migration 307: a per-chat "something changed" signal for the Inbox live feed (EDGEX-307).
-- The browser listens to this table instead of `messages`, so message text no longer arrives in live events.
--
-- Additive only.
--   Expected before/after row counts: 0 rows touched (no backfill; a chat gets its row with its next message).
--   Rollback: revert the code; table and triggers can stay. To remove: DROP TRIGGER IF EXISTS
--   inbox_chat_signal_insert, inbox_chat_signal_update ON messages; DROP FUNCTION IF EXISTS inbox_chat_signal();
--   DROP TABLE IF EXISTS inbox_chat_signals;
--   Applied: stage <pending> / prod <HELD>.

BEGIN;

CREATE TABLE IF NOT EXISTS public.inbox_chat_signals (
  conversation_id          UUID PRIMARY KEY REFERENCES public.conversations(id) ON DELETE CASCADE,
  tenant_id                UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  changed_at               TIMESTAMPTZ NOT NULL,
  last_message_added_at    TIMESTAMPTZ,
  last_customer_message_at TIMESTAMPTZ
);

ALTER TABLE public.inbox_chat_signals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Tenant members can view inbox chat signals" ON public.inbox_chat_signals;
CREATE POLICY "Tenant members can view inbox chat signals"
  ON public.inbox_chat_signals FOR SELECT
  USING (tenant_id IN (SELECT get_user_tenant_ids()));

REVOKE ALL ON public.inbox_chat_signals FROM anon, authenticated;
GRANT SELECT ON public.inbox_chat_signals TO authenticated;
GRANT SELECT ON public.inbox_chat_signals TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'inbox_chat_signals'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.inbox_chat_signals;
  END IF;
END $$;

-- Must never block saving a message: errors are caught, and lock_timeout turns a long wait into a catchable error
-- (a statement timeout would not be caught by OTHERS).
CREATE OR REPLACE FUNCTION public.inbox_chat_signal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
SET lock_timeout = '1s'
AS $$
DECLARE
  v_now      timestamptz;
  v_added    timestamptz;
  v_customer timestamptz;
BEGIN
  v_now := clock_timestamp();
  IF TG_OP = 'INSERT' THEN
    v_added := v_now;
    IF NEW.author_type = 'customer' THEN
      v_customer := COALESCE(NEW.provider_timestamp, NEW.created_at);
    END IF;
  END IF;

  INSERT INTO public.inbox_chat_signals AS s
    (conversation_id, tenant_id, changed_at, last_message_added_at, last_customer_message_at)
  VALUES (NEW.conversation_id, NEW.tenant_id, v_now, v_added, v_customer)
  ON CONFLICT (conversation_id) DO UPDATE SET
    changed_at               = EXCLUDED.changed_at,
    last_message_added_at    = COALESCE(EXCLUDED.last_message_added_at, s.last_message_added_at),
    last_customer_message_at = GREATEST(EXCLUDED.last_customer_message_at, s.last_customer_message_at);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'inbox_chat_signal failed: %', SQLSTATE;
  RETURN NULL;
END $$;

REVOKE EXECUTE ON FUNCTION public.inbox_chat_signal() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS inbox_chat_signal_insert ON public.messages;
CREATE TRIGGER inbox_chat_signal_insert
  AFTER INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.inbox_chat_signal();

DROP TRIGGER IF EXISTS inbox_chat_signal_update ON public.messages;
CREATE TRIGGER inbox_chat_signal_update
  AFTER UPDATE ON public.messages
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status
     OR OLD.error IS DISTINCT FROM NEW.error
     OR OLD.content_text IS DISTINCT FROM NEW.content_text
     OR OLD.attachments IS DISTINCT FROM NEW.attachments)
  EXECUTE FUNCTION public.inbox_chat_signal();

INSERT INTO public.schema_migrations (version) VALUES ('307_inbox_chat_signals.sql')
  ON CONFLICT (version) DO NOTHING;

COMMIT;
