-- Migration 300: one-time cleanup of the four lead Source fields on OLD education leads (EDGEX-204)
--
-- The four profile Source fields are: intake_source (Source category), intake_medium (Source channel),
-- intake_account (Source page / account), intake_campaign (Campaign). New leads now fill them at write time
-- (src/lib/leads/source-mapping.ts); this migration brings the leads that already exist in line.
--
-- DATA ONLY: no schema change, no new column/table/index. Education tenants only (tenants.industry_id =
-- 'education_consultancy'), live leads only (deleted_at IS NULL).
--
-- IT ONLY FILLS EMPTY VALUES. It never overwrites a value a person set. "Empty" = NULL or blank text. The single
-- exception is the generic fallback the system itself used to write ("Website", any case): that is normalised to the real
-- option value "website" (rule 2) and may then be replaced by a more specific category (rules 3 and 4), because nobody
-- ever chose it.
--
-- Rules, in order (the same mapping as src/lib/leads/source-mapping.ts; a test compares the two):
--   1. intake_medium empty AND form_config_id IS NOT NULL            -> 'website_form'
--   2. intake_source = 'Website' (any case/whitespace)               -> 'website'
--   3. intake_source empty OR 'website', and a non-blank ref code     -> 'affiliate'
--        (ref code = leads.ref_code, else custom_fields->>'ref_code': the public form keeps the website's code only in custom_fields)
--   4. intake_source empty OR 'website', and a clear hear_about       -> the mapped category (table below)
--        ("Promoter" / "Branch" / "Employee" and anything unclear stay as they are)
--   5. intake_account empty AND form_source non-blank                -> copy of form_source
--
-- updated_at is NOT touched (trigger_leads_updated_at is disabled around the updates, the same way migration 196 does it),
-- so the "Updated" sort and "recently updated" views do not move for ~all leads.
--
-- Expected before/after row counts: run the DRY-RUN SELECT below (read-only) on stage/prod before applying. Each rule's
-- count is printed again by RAISE NOTICE when this runs. Idempotent: a second run matches nothing.
--
-- Rollback: values are not snapshotted (a pure "fill the empty" backfill). To undo, NULL the filled fields for the
-- rows this migration changed; they cannot be told apart afterwards because updated_at is deliberately left alone.
-- Rule 1/5 rows are recognisable by the pairs (intake_medium='website_form', form_config_id set) and
-- (intake_account = form_source). Prefer rolling forward.
--
-- Applied: stage <pending> / prod <pending>.
--
-- ─── DRY-RUN (read-only; run by the reviewer, NOT by this migration) ───────────────────────────────────────────────
--   WITH edu AS (
--     SELECT l.* FROM public.leads l
--     WHERE l.deleted_at IS NULL
--       AND l.tenant_id IN (SELECT id FROM public.tenants WHERE industry_id = 'education_consultancy')
--   ), x AS (
--     SELECT
--       (btrim(coalesce(intake_source,'')) = '')                              AS src_empty,
--       (lower(btrim(coalesce(intake_source,''))) = 'website')                AS src_website,
--       (intake_source IS NOT NULL AND intake_source <> 'website'
--          AND lower(btrim(intake_source)) = 'website')                       AS src_website_cased,
--       (btrim(coalesce(intake_medium,'')) = '')                              AS med_empty,
--       (btrim(coalesce(intake_account,'')) = '')                             AS acc_empty,
--       (btrim(coalesce(form_source,'')) <> '')                               AS has_form_source,
--       (form_config_id IS NOT NULL)                                          AS has_form,
--       (coalesce(nullif(btrim(ref_code),''), nullif(btrim(custom_fields->>'ref_code'),'')) IS NOT NULL) AS has_ref,
--       lower(btrim(custom_fields->>'hear_about'))                            AS hear
--     FROM edu
--   )
--   SELECT
--     count(*)                                                                                   AS education_leads,
--     count(*) FILTER (WHERE med_empty AND has_form)                                             AS rule1_medium_website_form,
--     count(*) FILTER (WHERE src_website_cased)                                                  AS rule2_website_lowercase,
--     count(*) FILTER (WHERE (src_empty OR src_website) AND has_ref)                             AS rule3_affiliate_by_ref_code,
--     count(*) FILTER (WHERE (src_empty OR src_website) AND NOT has_ref AND EXISTS (
--        SELECT 1 FROM (VALUES ('student referral'),('social media'),('seminar / event'),('direct / google')) m(k)
--        WHERE x.hear = m.k OR x.hear LIKE m.k || ':%'))                                         AS rule4_category_by_hear_about,
--     count(*) FILTER (WHERE acc_empty AND has_form_source)                                      AS rule5_account_from_form_source
--   FROM x;
--   -- And confirm the category value 'affiliate' is what this tenant's lists already use (no code reads the DB for it):
--   --   SELECT intake_source, count(*) FROM public.leads
--   --   WHERE tenant_id IN (SELECT id FROM public.tenants WHERE industry_id = 'education_consultancy') AND deleted_at IS NULL
--   --   GROUP BY 1 ORDER BY 2 DESC;
--   --   SELECT kind, value, label FROM public.lead_source_options WHERE kind = 'category';
-- ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

BEGIN;

ALTER TABLE public.leads DISABLE TRIGGER trigger_leads_updated_at;

DO $$
DECLARE
  v_total INT;
  v_n INT;
BEGIN
  SELECT COUNT(*) INTO v_total
  FROM public.leads l
  WHERE l.deleted_at IS NULL
    AND l.tenant_id IN (SELECT id FROM public.tenants WHERE industry_id = 'education_consultancy');
  RAISE NOTICE '300 BEFORE: % live education leads in scope', v_total;

  -- Rule 1: website-form leads get the "Website form" channel.
  UPDATE public.leads l
  SET intake_medium = 'website_form'
  WHERE l.deleted_at IS NULL
    AND l.tenant_id IN (SELECT id FROM public.tenants WHERE industry_id = 'education_consultancy')
    AND btrim(coalesce(l.intake_medium, '')) = ''
    AND l.form_config_id IS NOT NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '300 rule 1 (intake_medium -> website_form): % rows', v_n;

  -- Rule 2: the old generic "Website" fallback becomes the real option value.
  UPDATE public.leads l
  SET intake_source = 'website'
  WHERE l.deleted_at IS NULL
    AND l.tenant_id IN (SELECT id FROM public.tenants WHERE industry_id = 'education_consultancy')
    AND lower(btrim(l.intake_source)) = 'website'
    AND l.intake_source <> 'website';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '300 rule 2 (intake_source Website -> website): % rows', v_n;

  -- Rule 3: a ref code means the lead came through an affiliate link.
  UPDATE public.leads l
  SET intake_source = 'affiliate'
  WHERE l.deleted_at IS NULL
    AND l.tenant_id IN (SELECT id FROM public.tenants WHERE industry_id = 'education_consultancy')
    AND (btrim(coalesce(l.intake_source, '')) = '' OR l.intake_source = 'website')
    AND coalesce(nullif(btrim(l.ref_code), ''), nullif(btrim(l.custom_fields->>'ref_code'), '')) IS NOT NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '300 rule 3 (intake_source -> affiliate by ref code): % rows', v_n;

  -- Rule 4: a clear "How did you hear about us?" answer maps to its category. The answer matches when it equals the key or
  -- starts with "<key>:" (the website writes "Student referral: <name>"). Keep this list identical to HEAR_ABOUT_CATEGORY_MAP in
  -- src/lib/leads/source-mapping.ts (a test compares them).
  UPDATE public.leads l
  SET intake_source = m.category
  FROM (VALUES
    -- HEAR_ABOUT_CATEGORY_MAP:BEGIN
    ('student referral', 'referral'),
    ('social media', 'social_media'),
    ('seminar / event', 'trade_show'),
    ('direct / google', 'google')
    -- HEAR_ABOUT_CATEGORY_MAP:END
  ) AS m(hear, category)
  WHERE l.deleted_at IS NULL
    AND l.tenant_id IN (SELECT id FROM public.tenants WHERE industry_id = 'education_consultancy')
    AND (btrim(coalesce(l.intake_source, '')) = '' OR l.intake_source = 'website')
    AND (
      lower(btrim(l.custom_fields->>'hear_about')) = m.hear
      OR lower(btrim(l.custom_fields->>'hear_about')) LIKE m.hear || ':%'
    );
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '300 rule 4 (intake_source by hear_about): % rows', v_n;

  -- Rule 5: the page/account falls back to the form source the lead arrived from.
  UPDATE public.leads l
  SET intake_account = l.form_source
  WHERE l.deleted_at IS NULL
    AND l.tenant_id IN (SELECT id FROM public.tenants WHERE industry_id = 'education_consultancy')
    AND btrim(coalesce(l.intake_account, '')) = ''
    AND btrim(coalesce(l.form_source, '')) <> '';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '300 rule 5 (intake_account <- form_source): % rows', v_n;

  SELECT COUNT(*) INTO v_n
  FROM public.leads l
  WHERE l.deleted_at IS NULL
    AND l.tenant_id IN (SELECT id FROM public.tenants WHERE industry_id = 'education_consultancy');
  RAISE NOTICE '300 AFTER: % live education leads in scope (must equal BEFORE: %)', v_n, v_total;
  IF v_n <> v_total THEN
    RAISE EXCEPTION '300: lead count changed (% -> %), aborting', v_total, v_n;
  END IF;
END $$;

ALTER TABLE public.leads ENABLE TRIGGER trigger_leads_updated_at;

INSERT INTO public.schema_migrations (version) VALUES ('300_lead_source_four_fields_backfill.sql')
  ON CONFLICT (version) DO NOTHING;

COMMIT;
