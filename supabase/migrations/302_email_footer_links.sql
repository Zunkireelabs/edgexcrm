-- Migration 302: footer links (social profiles, website, Privacy, Terms) for the designed company emails.
--
-- Admizz asked for "at least social media icons and a web link, Privacy and Terms below". Each tenant can now set these once in
-- Settings > Email sender; the designed email footer shows only the ones that are filled in.
--   footer_links  JSONB, NULL = no links (today's footer). Shape (all values https URLs, validated by the API):
--                 { "website"?, "facebook"?, "instagram"?, "linkedin"?, "youtube"?, "tiktok"?, "x"?, "privacy"?, "terms"? }
--
-- Additive only: one nullable column, no row changes. Existing RLS (migration 045) already covers new columns.
-- Expected before/after row counts: tenant_email_settings: 0 rows touched (count unchanged before and after).
-- Rollback: ALTER TABLE public.tenant_email_settings DROP COLUMN IF EXISTS footer_links;
-- Applied: stage HELD / prod HELD.

BEGIN;

DO $$
DECLARE n_before BIGINT;
BEGIN
  SELECT count(*) INTO n_before FROM public.tenant_email_settings;
  RAISE NOTICE 'tenant_email_settings rows before: %', n_before;
END $$;

ALTER TABLE public.tenant_email_settings ADD COLUMN IF NOT EXISTS footer_links JSONB;

COMMENT ON COLUMN public.tenant_email_settings.footer_links IS
  'Footer links of designed emails: {website, facebook, instagram, linkedin, youtube, tiktok, x, privacy, terms}, all https URLs. NULL = none.';

ALTER TABLE public.tenant_email_settings DROP CONSTRAINT IF EXISTS tenant_email_settings_footer_links_check;
ALTER TABLE public.tenant_email_settings
  ADD CONSTRAINT tenant_email_settings_footer_links_check
  CHECK (footer_links IS NULL OR jsonb_typeof(footer_links) = 'object');

DO $$
DECLARE n_after BIGINT;
BEGIN
  SELECT count(*) INTO n_after FROM public.tenant_email_settings;
  RAISE NOTICE 'tenant_email_settings rows after: %', n_after;
END $$;

INSERT INTO public.schema_migrations (version) VALUES ('302_email_footer_links.sql')
  ON CONFLICT (version) DO NOTHING;

COMMIT;
