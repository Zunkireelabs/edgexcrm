-- Migration 309: browser logins can no longer read `messages` directly or get its live events (EDGEX-307).
--
-- NOT additive: this REMOVES access, for every tenant. Needs its own approval on stage and on prod.
--   Expected before/after row counts: 0 rows touched.
--   Rollback (run this undo before reverting PR 2 (#784)):
--     GRANT SELECT ON public.messages TO authenticated;
--     DO $$
--     BEGIN
--       IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
--          AND NOT EXISTS (
--            SELECT 1 FROM pg_publication_tables
--            WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'messages'
--          ) THEN
--         ALTER PUBLICATION supabase_realtime ADD TABLE public.messages;
--       END IF;
--     END $$;
--   Applied: stage <pending> / prod <HELD>.

BEGIN;

REVOKE ALL ON public.messages FROM anon, authenticated;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'messages'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.messages;
  END IF;
END $$;

INSERT INTO public.schema_migrations (version) VALUES ('309_close_messages_direct_access.sql')
  ON CONFLICT (version) DO NOTHING;

COMMIT;
