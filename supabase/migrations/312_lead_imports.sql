-- Migration 312: import leads and contacts from a file (EDGEX-332).
--
-- lead_imports       one row per import
-- lead_import_rows   one row per file row: the mapped values, what the check found, what the import did
--
-- The rows hold personal data, so only a tenant admin may read them; every write goes through the service-role API.
-- check_lead_import() compares a whole import with the tenant's people at once (callable by the service role only).
--   Expected before/after row counts: 0 rows touched (new empty tables).
--   Rollback: DROP FUNCTION IF EXISTS public.check_lead_import(uuid, uuid); DROP FUNCTION IF EXISTS public.lead_import_matches(uuid, uuid, uuid[]);
--             DROP TABLE IF EXISTS public.lead_import_rows; DROP TABLE IF EXISTS public.lead_imports;
--   Applied: stage <PENDING> / prod HELD.

BEGIN;

CREATE TABLE IF NOT EXISTS public.lead_imports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('lead', 'contact')),
  file_name TEXT NOT NULL,
  -- stage, branch, counselor, source (step 3)
  choices JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'checking', 'ready', 'queued', 'running', 'completed', 'failed', 'undoing', 'undone')),
  total_count INT NOT NULL DEFAULT 0,
  new_count INT NOT NULL DEFAULT 0,
  have_count INT NOT NULL DEFAULT 0,
  maybe_count INT NOT NULL DEFAULT 0,
  twice_count INT NOT NULL DEFAULT 0,
  bad_count INT NOT NULL DEFAULT 0,
  added_count INT NOT NULL DEFAULT 0,
  skipped_count INT NOT NULL DEFAULT 0,
  failed_count INT NOT NULL DEFAULT 0,
  undone_count INT NOT NULL DEFAULT 0,
  kept_count INT NOT NULL DEFAULT 0,
  error TEXT,
  -- set when the rows are deleted 30 days after the import; Undo and the download end there
  rows_deleted_at TIMESTAMPTZ,
  checked_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lead_imports_tenant_status ON public.lead_imports (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.lead_import_rows (
  -- also the id of the lead this row becomes, so a restart cannot add it twice
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  import_id UUID NOT NULL REFERENCES public.lead_imports(id) ON DELETE CASCADE,
  row_number INT NOT NULL,
  mapped JSONB NOT NULL DEFAULT '{}'::jsonb,
  email_key TEXT,
  phone_key TEXT,
  name_key TEXT,
  check_result TEXT CHECK (check_result IN ('new', 'have', 'maybe', 'twice', 'bad')),
  problem TEXT,
  matched_lead_id UUID REFERENCES public.leads(id) ON DELETE SET NULL,
  twice_of_row INT,
  -- ticked "add anyway" on a "maybe the same person" row
  include BOOLEAN NOT NULL DEFAULT false,
  outcome TEXT NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'added', 'skipped', 'failed', 'removed', 'kept')),
  -- the lead's updated_at once the import had finished with it; Undo keeps a lead that has changed since
  lead_stamp TIMESTAMPTZ,
  reason TEXT,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- tenant_id is here because the tenant-scoped upsert names it in its conflict target
  UNIQUE (tenant_id, import_id, row_number)
);

CREATE INDEX IF NOT EXISTS idx_lead_import_rows_result ON public.lead_import_rows (import_id, check_result, row_number);
CREATE INDEX IF NOT EXISTS idx_lead_import_rows_outcome ON public.lead_import_rows (import_id, outcome);

DROP TRIGGER IF EXISTS set_lead_imports_updated_at ON public.lead_imports;
CREATE TRIGGER set_lead_imports_updated_at
  BEFORE UPDATE ON public.lead_imports
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

ALTER TABLE public.lead_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_import_rows ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Tenant admins can view lead imports" ON public.lead_imports;
CREATE POLICY "Tenant admins can view lead imports" ON public.lead_imports FOR SELECT USING (is_tenant_admin(tenant_id));
DROP POLICY IF EXISTS "Tenant admins can view lead import rows" ON public.lead_import_rows;
CREATE POLICY "Tenant admins can view lead import rows" ON public.lead_import_rows FOR SELECT USING (is_tenant_admin(tenant_id));

-- Marks every row of one import: 'have' (same email, or same phone and name, as a live person), 'twice' (same as an
-- earlier row), 'maybe' (a live person has this phone under another name), else 'new'. 'bad' rows are left alone.
-- A row already imported is never touched, so it is also safe to run again when the import starts.
CREATE OR REPLACE FUNCTION public.check_lead_import(p_tenant UUID, p_import UUID)
RETURNS public.lead_imports
LANGUAGE plpgsql SET search_path = public, pg_temp
-- The rows were inserted seconds ago and are not in the planner's statistics yet: it expects one row, picks nested
-- loops, and 15,000 rows against themselves then run past the statement timeout (40 s+ against 0.8 s with this).
SET enable_nestloop = off
AS $$
DECLARE
  result public.lead_imports;
BEGIN
  -- The lock makes this wait for rows still being saved (their foreign key holds the parent row).
  PERFORM 1 FROM lead_imports WHERE id = p_import AND tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'import not found';
  END IF;

  UPDATE lead_import_rows SET check_result = NULL, matched_lead_id = NULL, twice_of_row = NULL
   WHERE tenant_id = p_tenant AND import_id = p_import AND outcome = 'pending' AND check_result IS DISTINCT FROM 'bad';

  -- Compared as the app does (lib/leads/dedup.ts): live, final leads and contacts of this tenant only.
  DROP TABLE IF EXISTS _import_people;
  CREATE TEMP TABLE _import_people ON COMMIT DROP AS
    SELECT l.id, l.created_at, l.normalized_email AS email_key,
           NULLIF(right(regexp_replace(coalesce(l.phone, ''), '\D', '', 'g'), 10), '') AS phone_key,
           btrim(regexp_replace(lower(concat_ws(' ', l.first_name, l.last_name)), '\s+', ' ', 'g')) AS name_key
      FROM leads l
     WHERE l.tenant_id = p_tenant AND l.deleted_at IS NULL AND l.is_final
       -- not the people this import has already added (a lead's id is its row's id)
       AND NOT EXISTS (SELECT 1 FROM lead_import_rows mine WHERE mine.id = l.id AND mine.import_id = p_import);
  ANALYZE _import_people;

  -- Already in EdgeX. Two joins instead of one OR, so each can be hashed.
  UPDATE lead_import_rows r SET check_result = 'have', matched_lead_id = m.lead_id
    FROM (
      SELECT DISTINCT ON (row_id) row_id, lead_id FROM (
        SELECT x.id AS row_id, p.id AS lead_id, 1 AS rank, p.created_at
          FROM lead_import_rows x JOIN _import_people p ON p.email_key = x.email_key
         WHERE x.import_id = p_import AND x.check_result IS NULL AND x.outcome = 'pending'
        UNION ALL
        SELECT x.id, p.id, 2, p.created_at
          FROM lead_import_rows x JOIN _import_people p ON p.phone_key = x.phone_key AND p.name_key = x.name_key
         WHERE x.import_id = p_import AND x.check_result IS NULL AND x.outcome = 'pending'
      ) both_ways ORDER BY row_id, rank, created_at
    ) m
   WHERE r.id = m.row_id AND r.tenant_id = p_tenant;

  -- Twice in the file: the first row is added, later ones are not.
  UPDATE lead_import_rows r SET check_result = 'twice', twice_of_row = m.first_row
    FROM (
      SELECT row_id, min(first_row) AS first_row FROM (
        SELECT x.id AS row_id, e.row_number AS first_row
          FROM lead_import_rows x JOIN lead_import_rows e
            ON e.import_id = x.import_id AND e.email_key = x.email_key AND e.row_number < x.row_number
         WHERE x.import_id = p_import AND x.check_result IS NULL AND e.check_result IS DISTINCT FROM 'bad'
        UNION ALL
        SELECT x.id, e.row_number
          FROM lead_import_rows x JOIN lead_import_rows e
            ON e.import_id = x.import_id AND e.phone_key = x.phone_key AND e.name_key = x.name_key AND e.row_number < x.row_number
         WHERE x.import_id = p_import AND x.check_result IS NULL AND e.check_result IS DISTINCT FROM 'bad'
      ) both_ways GROUP BY row_id
    ) m
   WHERE r.id = m.row_id AND r.tenant_id = p_tenant AND r.outcome = 'pending';

  -- Same phone, another name: families share phones, so this is never treated as certain.
  UPDATE lead_import_rows r SET check_result = 'maybe', matched_lead_id = m.lead_id
    FROM (
      SELECT DISTINCT ON (x.id) x.id AS row_id, p.id AS lead_id
        FROM lead_import_rows x JOIN _import_people p ON p.phone_key = x.phone_key
       WHERE x.import_id = p_import AND x.check_result IS NULL AND x.outcome = 'pending'
       ORDER BY x.id, p.created_at
    ) m
   WHERE r.id = m.row_id AND r.tenant_id = p_tenant;

  UPDATE lead_import_rows SET check_result = 'new'
   WHERE tenant_id = p_tenant AND import_id = p_import AND check_result IS NULL AND outcome = 'pending';

  UPDATE lead_imports i SET
    status = CASE WHEN i.status IN ('draft', 'checking') THEN 'ready' ELSE i.status END,
    checked_at = now(),
    total_count = c.total, new_count = c.new, have_count = c.have, maybe_count = c.maybe, twice_count = c.twice, bad_count = c.bad
  FROM (
    SELECT count(*) AS total,
           count(*) FILTER (WHERE check_result = 'new') AS new,
           count(*) FILTER (WHERE check_result = 'have') AS have,
           count(*) FILTER (WHERE check_result = 'maybe') AS maybe,
           count(*) FILTER (WHERE check_result = 'twice') AS twice,
           count(*) FILTER (WHERE check_result = 'bad') AS bad
      FROM lead_import_rows WHERE tenant_id = p_tenant AND import_id = p_import
  ) c
  WHERE i.id = p_import AND i.tenant_id = p_tenant
  RETURNING i.* INTO result;

  RETURN result;
END;
$$;

-- The re-check right before a group is inserted: which of these rows are a live person by now (the 'have' rules).
CREATE OR REPLACE FUNCTION public.lead_import_matches(p_tenant UUID, p_import UUID, p_rows UUID[])
RETURNS TABLE (row_id UUID, lead_id UUID)
LANGUAGE sql STABLE SET search_path = public, pg_temp
-- Same reason: 2.7 s per group of 100 against 15,000 people with nested loops, 0.3 s without.
SET enable_nestloop = off
AS $$
  WITH grp AS (
    SELECT id, email_key, phone_key, name_key FROM lead_import_rows
     WHERE tenant_id = p_tenant AND import_id = p_import AND id = ANY (p_rows)
  ), people AS (
    SELECT l.id, l.created_at, l.normalized_email AS email_key,
           right(regexp_replace(coalesce(l.phone, ''), '\D', '', 'g'), 10) AS phone_key,
           btrim(regexp_replace(lower(concat_ws(' ', l.first_name, l.last_name)), '\s+', ' ', 'g')) AS name_key
      FROM leads l
     WHERE l.tenant_id = p_tenant AND l.deleted_at IS NULL AND l.is_final
       AND (l.normalized_email IN (SELECT email_key FROM grp)
            OR right(regexp_replace(coalesce(l.phone, ''), '\D', '', 'g'), 10) IN (SELECT phone_key FROM grp))
       AND NOT EXISTS (SELECT 1 FROM lead_import_rows mine WHERE mine.id = l.id AND mine.import_id = p_import)
  )
  SELECT DISTINCT ON (g.id) g.id, p.id
    FROM grp g JOIN people p ON p.email_key = g.email_key OR (p.phone_key = g.phone_key AND p.name_key = g.name_key)
   ORDER BY g.id, (p.email_key = g.email_key) DESC NULLS LAST, p.created_at;
$$;

REVOKE ALL ON FUNCTION public.lead_import_matches(UUID, UUID, UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lead_import_matches(UUID, UUID, UUID[]) TO service_role;

REVOKE ALL ON FUNCTION public.check_lead_import(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_lead_import(UUID, UUID) TO service_role;

INSERT INTO public.schema_migrations (version) VALUES ('312_lead_imports.sql')
  ON CONFLICT (version) DO NOTHING;

COMMIT;
