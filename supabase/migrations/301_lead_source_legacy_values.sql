-- Migration 301: map messy legacy Source category values to the clean options on education leads (EDGEX-204 part 2)
--
-- The Source category filter showed old free-text values ("Admizz CRM Export (No Source)", "Form", "Api", "Walk-In" …) next to
-- the real options. This maps them, once. New leads are normalised at write time by the same table
-- (src/lib/leads/source-mapping.ts LEGACY_SOURCE_RULES); a test compares that list with the VALUES list below.
--
-- DATA ONLY. Education tenants only (tenants.industry_id = 'education_consultancy'), live leads only (deleted_at IS NULL).
-- Matching is case-insensitive on the trimmed stored text. Anything not listed is left alone, including "Agentics Leads"
-- (a lead supplier, its own value), "Sms-Smoke" (test data) and migration 300's clean values.
--
-- Mapping (match -> category | also set, ONLY when that field is empty):
--   walk-in, walk in                 -> walk_in
--   manual                           -> manual_entry
--   form, website                    -> website
--   instagram                        -> social_media | intake_account = 'Instagram'
--   facebook                         -> social_media | intake_account = 'Facebook'
--   api                              -> other        | intake_medium = 'integration'
--   admizz crm export (no source)    -> NULL (the source was never known)
--   worldcup-predict-win             -> social_media | intake_campaign = the original text
--   rku alumni                       -> referral
-- A value already in intake_account / intake_campaign / intake_medium is NEVER replaced.
--
-- Order note: run after 300. A "Form"/"Website" lead that has a ref code was already made 'affiliate' by 300 (rule 3) if 300 ran
-- first; if this runs first it becomes 'website' and stays so.
--
-- updated_at is NOT touched (trigger_leads_updated_at is disabled around the updates, as in 196 and 300; this takes a short
-- lock on leads). Idempotent: once mapped, a row no longer matches. One transaction; aborts if the lead count changes.
--
-- Expected counts: run the DRY-RUN below on stage / prod first. Each mapping row prints its before-count again via RAISE NOTICE.
--
-- Rollback: values are not snapshotted. The old text survives only for worldcup-predict-win (copied into intake_campaign). To
-- undo conceptually, set intake_source back from the mapping above for the rows that carry the mapped value AND were touched; they
-- cannot be told apart afterwards because updated_at is left alone. Prefer rolling forward.
--
-- Applied: stage <pending> / prod <pending>.
--
-- ─── DRY-RUN (read-only; run by the reviewer, NOT by this migration) ───────────────────────────────────────────────
--   -- 1) Everything that is in intake_source for education leads today (the full list, so prod's extra variants are visible):
--   SELECT intake_source, count(*) AS leads
--   FROM public.leads
--   WHERE deleted_at IS NULL
--     AND tenant_id IN (SELECT id FROM public.tenants WHERE industry_id = 'education_consultancy')
--   GROUP BY intake_source
--   ORDER BY leads DESC, intake_source;
--   -- 2) What this migration would change, per mapping row:
--   SELECT m.match_value, m.category, count(l.id) AS leads_to_change
--   FROM (VALUES
--     ('walk-in','walk_in'), ('walk in','walk_in'), ('manual','manual_entry'), ('form','website'), ('website','website'),
--     ('instagram','social_media'), ('facebook','social_media'), ('api','other'),
--     ('admizz crm export (no source)',NULL), ('worldcup-predict-win','social_media'), ('rku alumni','referral')
--   ) AS m(match_value, category)
--   LEFT JOIN public.leads l
--     ON lower(btrim(l.intake_source)) = m.match_value
--    AND l.intake_source IS DISTINCT FROM m.category
--    AND l.deleted_at IS NULL
--    AND l.tenant_id IN (SELECT id FROM public.tenants WHERE industry_id = 'education_consultancy')
--   GROUP BY m.match_value, m.category
--   ORDER BY leads_to_change DESC;
-- ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

BEGIN;

ALTER TABLE public.leads DISABLE TRIGGER trigger_leads_updated_at;

DO $$
DECLARE
  r RECORD;
  v_total INT;
  v_before INT;
  v_changed INT;
  v_after INT;
BEGIN
  SELECT COUNT(*) INTO v_total
  FROM public.leads l
  WHERE l.deleted_at IS NULL
    AND l.tenant_id IN (SELECT id FROM public.tenants WHERE industry_id = 'education_consultancy');
  RAISE NOTICE '301 BEFORE: % live education leads in scope', v_total;

  FOR r IN
    SELECT * FROM (VALUES
      -- LEGACY_SOURCE_RULES:BEGIN  (match_value, category, account, campaign_from_original, medium_if_empty)
      ('walk-in', 'walk_in', NULL, false, NULL),
      ('walk in', 'walk_in', NULL, false, NULL),
      ('manual', 'manual_entry', NULL, false, NULL),
      ('form', 'website', NULL, false, NULL),
      ('website', 'website', NULL, false, NULL),
      ('instagram', 'social_media', 'Instagram', false, NULL),
      ('facebook', 'social_media', 'Facebook', false, NULL),
      ('api', 'other', NULL, false, 'integration'),
      ('admizz crm export (no source)', NULL, NULL, false, NULL),
      ('worldcup-predict-win', 'social_media', NULL, true, NULL),
      ('rku alumni', 'referral', NULL, false, NULL)
      -- LEGACY_SOURCE_RULES:END
    ) AS m(match_value, category, account, campaign_from_original, medium_if_empty)
  LOOP
    SELECT COUNT(*) INTO v_before
    FROM public.leads l
    WHERE l.deleted_at IS NULL
      AND l.tenant_id IN (SELECT id FROM public.tenants WHERE industry_id = 'education_consultancy')
      AND lower(btrim(l.intake_source)) = r.match_value
      AND l.intake_source IS DISTINCT FROM r.category;

    UPDATE public.leads l
    SET intake_source   = r.category,
        intake_account  = CASE WHEN r.account IS NOT NULL AND btrim(coalesce(l.intake_account, '')) = ''
                               THEN r.account ELSE l.intake_account END,
        intake_campaign = CASE WHEN r.campaign_from_original AND btrim(coalesce(l.intake_campaign, '')) = ''
                               THEN btrim(l.intake_source) ELSE l.intake_campaign END,
        intake_medium   = CASE WHEN r.medium_if_empty IS NOT NULL AND btrim(coalesce(l.intake_medium, '')) = ''
                               THEN r.medium_if_empty ELSE l.intake_medium END
    WHERE l.deleted_at IS NULL
      AND l.tenant_id IN (SELECT id FROM public.tenants WHERE industry_id = 'education_consultancy')
      AND lower(btrim(l.intake_source)) = r.match_value
      AND l.intake_source IS DISTINCT FROM r.category;
    GET DIAGNOSTICS v_changed = ROW_COUNT;

    SELECT COUNT(*) INTO v_after
    FROM public.leads l
    WHERE l.deleted_at IS NULL
      AND l.tenant_id IN (SELECT id FROM public.tenants WHERE industry_id = 'education_consultancy')
      AND lower(btrim(l.intake_source)) = r.match_value
      AND l.intake_source IS DISTINCT FROM r.category;
    RAISE NOTICE '301 % -> %: % matched, % updated, % still to map', r.match_value, coalesce(r.category, 'NULL'), v_before, v_changed, v_after;
  END LOOP;

  SELECT COUNT(*) INTO v_after
  FROM public.leads l
  WHERE l.deleted_at IS NULL
    AND l.tenant_id IN (SELECT id FROM public.tenants WHERE industry_id = 'education_consultancy');
  RAISE NOTICE '301 AFTER: % live education leads in scope (must equal BEFORE: %)', v_after, v_total;
  IF v_after <> v_total THEN
    RAISE EXCEPTION '301: lead count changed (% -> %), aborting', v_total, v_after;
  END IF;
END $$;

ALTER TABLE public.leads ENABLE TRIGGER trigger_leads_updated_at;

INSERT INTO public.schema_migrations (version) VALUES ('301_lead_source_legacy_values.sql')
  ON CONFLICT (version) DO NOTHING;

COMMIT;
