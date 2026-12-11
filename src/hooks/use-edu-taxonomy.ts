"use client";

import { useState, useEffect } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  DESTINATIONS,
  FIELDS_OF_STUDY,
  DEGREE_LEVELS,
} from "@/industries/_shared/features/lead-lists/taxonomies";

// EDGEX-256: ~20 components use this hook and every mounted one used to fire its own 5 fetches. The 5 lists are now
// fetched once per browser tab (shared promise, kept 5 minutes) and every instance reads the same result. A failed
// fetch is never kept, so the next mount retries. invalidateEduTaxonomy() (Settings edits) refetches and repaints all.
type RawLists = { data?: { name: string }[] }[];
const TAXONOMY_TTL_MS = 5 * 60 * 1000;
let cache: { raw: RawLists; at: number } | null = null;
let inflight: Promise<RawLists> | null = null;
let generation = 0; // bumped by invalidate so an older fetch finishing late cannot overwrite the fresh result
const subscribers = new Set<(raw: RawLists) => void>();

// The lists are tenant data and logout/login are client navigations (no page reload), so the module state outlives the
// session. Watch the browser auth state once and drop the shared lists whenever the signed-in user changes or signs out;
// if the watch cannot be set up, nothing is cached at all (fail closed).
let watching = false;
let ownerId: string | null | undefined; // undefined until the first auth event gives the baseline
function dropShared() {
  generation++;
  cache = null;
  inflight = null;
}
function watchAuth() {
  if (watching || typeof window === "undefined") return;
  try {
    createClient().auth.onAuthStateChange((event, session) => {
      const uid = session?.user?.id ?? null;
      if (ownerId !== undefined && (event === "SIGNED_OUT" || uid !== ownerId)) dropShared();
      ownerId = uid;
    });
    watching = true;
  } catch {
    // no auth client (e.g. missing env): stay uncached
  }
}

function loadTaxonomy(): Promise<RawLists> {
  watchAuth();
  if (cache && Date.now() - cache.at < TAXONOMY_TTL_MS) return Promise.resolve(cache.raw);
  if (inflight) return inflight;
  const myGeneration = generation;
  let allOk = true;
  const get = async (url: string) => {
    const r = await fetch(url);
    if (r.ok) return r.json();
    allOk = false;
    return { data: [] };
  };
  const p: Promise<RawLists> = Promise.all([
    get("/api/v1/countries"),
    get("/api/v1/courses"),
    get("/api/v1/study-levels"),
    get("/api/v1/intake-months"),
    get("/api/v1/intake-years"),
  ])
    .then((raw) => {
      if (allOk && watching && myGeneration === generation) cache = { raw, at: Date.now() }; // a non-OK answer is not kept either
      return raw;
    })
    .finally(() => {
      if (inflight === p) inflight = null;
    });
  inflight = p;
  return p;
}

/** Drop the shared lists, refetch once, and repaint every mounted instance. Call after Settings edits these lists. */
export function invalidateEduTaxonomy(): Promise<void> {
  generation++;
  cache = null;
  inflight = null;
  return loadTaxonomy()
    .then((raw) => subscribers.forEach((fn) => fn(raw)))
    .catch(() => {}); // keep what is on screen; the next mount retries
}

/** Test-only: forget all shared state between tests. */
export function __resetEduTaxonomyForTests(): void {
  dropShared();
  subscribers.clear();
  watching = false;
  ownerId = undefined;
}

interface EduTaxonomy {
  destinations: string[];
  fieldsOfStudy: string[];
  /** "Interested Degree Level" options — sourced from the study_levels catalog,
   *  falling back to the DEGREE_LEVELS labels until the catalog loads/if empty. */
  studyLevels: string[];
  /** Same intake_months/intake_years catalogs Applications already uses
   *  (migration 139) — no lead-specific catalog, shared list. */
  intakeMonths: string[];
  intakeYears: string[];
  loading: boolean;
}

export function useEduTaxonomy(options?: { enabled?: boolean }): EduTaxonomy {
  // `enabled` (default true, so every pre-existing caller is unaffected) lets a
  // universal/shared consumer — e.g. leads-table.tsx, used by every industry, not
  // just education_consultancy — skip firing these fetches entirely instead
  // of hitting routes that are gated to APPLICATION_TRACKING (education_
  // consultancy only, see courses/study-levels/countries routes) and 403 for
  // every other tenant on every leads-table mount.
  const enabled = options?.enabled ?? true;
  const [destinations, setDestinations] = useState<string[]>([...DESTINATIONS]);
  const [fieldsOfStudy, setFieldsOfStudy] = useState<string[]>([...FIELDS_OF_STUDY]);
  const [studyLevels, setStudyLevels] = useState<string[]>(DEGREE_LEVELS.map((d) => d.label));
  const [intakeMonths, setIntakeMonths] = useState<string[]>([]);
  const [intakeYears, setIntakeYears] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // No setState here for the disabled branch — react-hooks/set-state-in-effect
    // flags a synchronous setState in an effect body. `loading` below is derived
    // as `enabled && loading` at the return statement instead, so a
    // disabled/never-fetching caller reports not-loading without this effect
    // ever needing to touch state for that case.
    if (!enabled) return;
    let cancelled = false;
    const apply = ([countriesRes, coursesRes, studyLevelsRes, intakeMonthsRes, intakeYearsRes]: RawLists) => {
      if (cancelled) return;
      const countries = countriesRes.data ?? [];
      const courses = coursesRes.data ?? [];
      const levels = studyLevelsRes.data ?? [];
      const months = intakeMonthsRes.data ?? [];
      const years = intakeYearsRes.data ?? [];
      if (countries.length > 0) setDestinations(countries.map((c) => c.name));
      if (courses.length > 0) setFieldsOfStudy(courses.map((c) => c.name));
      if (levels.length > 0) setStudyLevels(levels.map((l) => l.name));
      if (months.length > 0) setIntakeMonths(months.map((m) => m.name));
      if (years.length > 0) setIntakeYears(years.map((y) => y.name));
    };
    subscribers.add(apply);
    loadTaxonomy()
      .then(apply)
      .catch(() => {
        // keep hardcoded fallback values
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      subscribers.delete(apply);
    };
  }, [enabled]);

  return { destinations, fieldsOfStudy, studyLevels, intakeMonths, intakeYears, loading: enabled && loading };
}
