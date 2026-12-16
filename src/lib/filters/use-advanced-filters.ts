"use client";

// URL-backed advanced-filter state — the only URL-backed filter state in the
// app today is use-workspace-filters.ts (industries/it-agency/features/
// project-board/hooks/); this hook follows its shape (useSearchParams +
// router.replace(..., { scroll: false })), but adds the Phase 1 wire format
// (base64url `?f=`) instead of one param per filter axis.
//
// A malformed or stale `?f=` must degrade with a toast, never crash — drop
// unknown field keys (a renamed/removed registry field) and keep the rest.
// MAX_ENCODED_LEN is enforced here too (client-side), not just server-side in
// decodeFilterTree, so a caller gets a real message ("save this as a view")
// instead of a silent write that the next page load then rejects.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams, usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";
import { decodeFilterTree, encodeFilterTree, FILTER_PARAM, isEmptyTree, MAX_ENCODED_LEN } from "./serialize";
import { EMPTY_TREE, type FieldRegistry, type FilterCondition, type FilterTree } from "./types";

const STORAGE_PREFIX = "edgex:advanced-filters:";

/** EDGEX-239: how long the URL write waits after the LAST change (one write for a burst of ticks). */
export const FILTER_URL_DEBOUNCE_MS = 500;

// Every mounted hook registers its flush here so a popover that closes (or any caller) can write the pending URL at once
// without threading a callback through the toolbar. Nothing pending = a no-op.
const flushers = new Set<() => void>();
/** Writes any pending advanced-filter change to the URL right now. */
export function flushPendingFilters(): void {
  for (const f of [...flushers]) f();
}

export interface UseAdvancedFiltersResult {
  /** The tree in the URL. Data code (fetches, counts, saved views) reads this: it changes once per burst of edits. */
  tree: FilterTree;
  /** What the UI shows: the URL tree plus any edit not written to the URL yet. Ticks appear at once through this. */
  displayTree: FilterTree;
  /** Writes a pending edit to the URL now (popover closed, Clear, chip remove). */
  flush: () => void;
  /**
   * `navigate`: write the URL with a real router navigation instead of replaceState, so server props re-render. Use it
   * when a deleted param is route SCOPE the page reads on the server (leaving a locked `?list=` tab, EDGEX-259).
   * Implies `immediate`.
   */
  setTree: (next: FilterTree, opts?: { deleteParams?: string[]; immediate?: boolean; navigate?: boolean }) => void;
  clear: () => void;
  /** Raw `?f=` value currently on the URL, or null if absent. */
  encoded: string | null;
}

type Degrade = "invalid" | "unknown_field" | null;

function decodeAndDegrade(raw: string | null, registry: FieldRegistry): { tree: FilterTree; degrade: Degrade } {
  if (!raw) return { tree: EMPTY_TREE, degrade: null };

  const decoded = decodeFilterTree(raw);
  if (!decoded.ok) return { tree: EMPTY_TREE, degrade: "invalid" };

  const isKnown = (c: FilterCondition) => registry[c.field] !== undefined;
  const hasUnknown =
    decoded.tree.conditions.some((c) => !isKnown(c)) || (decoded.tree.groups ?? []).some((g) => g.conditions.some((c) => !isKnown(c)));
  if (!hasUnknown) return { tree: decoded.tree, degrade: null };

  return {
    degrade: "unknown_field",
    tree: {
      conjunction: decoded.tree.conjunction,
      conditions: decoded.tree.conditions.filter(isKnown),
      groups: (decoded.tree.groups ?? [])
        .map((g) => ({ ...g, conditions: g.conditions.filter(isKnown) }))
        .filter((g) => g.conditions.length > 0),
    },
  };
}

// sessionStorage, not localStorage — deliberately: this should survive
// clicking around the app in one visit (Dashboard -> back to Leads), NOT
// persist indefinitely across browser restarts days later, which would
// silently pre-filter a list the user has long since forgotten setting.
// Wrapped — private browsing / storage-disabled must degrade to
// "no persistence", never throw and break the filter bar.
function readPersisted(key: string): string | null {
  try {
    return sessionStorage.getItem(STORAGE_PREFIX + key);
  } catch {
    return null;
  }
}

function writePersisted(key: string, encoded: string | null): void {
  try {
    if (encoded === null) sessionStorage.removeItem(STORAGE_PREFIX + key);
    else sessionStorage.setItem(STORAGE_PREFIX + key, encoded);
  } catch {
    // storage full / disabled — filters still work for this session via the URL
  }
}

/**
 * @param persistKey Scopes cross-navigation persistence (e.g.
 *   `${tenantId}:${userId}:${listSlug}`) — omit/null to opt out entirely
 *   (e.g. the SMS blast composer, which manages its own tree via useState,
 *   never calls this hook at all). When set: every setTree call is saved to
 *   sessionStorage under this key (survives in-app navigation, clears when
 *   the tab closes — deliberately not indefinite), and if the page ever
 *   loads with NO `?f=` in
 *   the URL at all, the last saved filter is restored automatically — once
 *   per mount only (see restoredRef below), so an explicit "Clear all"
 *   doesn't get silently un-done by the very save it just triggered. An
 *   explicit filter link (bookmarked/shared `?f=...`) always wins over a
 *   saved one — restore only ever fires when the URL is completely bare.
 */
export function useAdvancedFilters(
  registry: FieldRegistry,
  persistKey?: string | null,
  /**
   * `serverProps` (EDGEX-283): for a page whose data comes from SERVER props (Applications' board, title count and filter-error chip).
   * Its debounced URL write is a `replaceState` (the live URL is right at once) followed by a real `router.replace` of the same URL, so
   * the server page runs again; a replaceState alone would leave those props stale.
   * Same 500ms debounce, instant ticks and immediate removals. Nothing is written on unmount (a late navigation would pull the person
   * back to this page), the pending edit is dropped.
   */
  opts?: { serverProps?: boolean },
): UseAdvancedFiltersResult {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
  const serverPropsRef = useRef(!!opts?.serverProps);
  serverPropsRef.current = !!opts?.serverProps;

  const raw = searchParams.get(FILTER_PARAM);

  // Pure — no side effects during render (the "cannot access/update refs
  // during render" rule applies to any mutable state, not just useRef; a
  // dedup-per-raw-value ref belongs in the effect below, not here).
  const { tree, degrade } = useMemo(() => decodeAndDegrade(raw, registry), [raw, registry]);

  useEffect(() => {
    if (degrade === "invalid") toast.error("Couldn't read that filter link — it was reset.");
    else if (degrade === "unknown_field") toast.error("Some filters referenced fields that no longer exist and were removed.");
    // Re-fires only when `raw` (or the degrade outcome) actually changes —
    // effects don't re-run on unrelated re-renders, so no manual dedup needed.
  }, [raw, degrade]);

  // EDGEX-239: an edit shows at once (`pending`) and is written to the URL ~500ms after the LAST edit, with
  // history.replaceState (Next syncs useSearchParams from it): no server round-trip per tick. The fetch effects still read
  // the URL tree, so they refetch once per burst. The state arg MUST be null: Next's patched replaceState ignores a call that
  // carries its own history.state (`__NA`), so passing window.history.state left useSearchParams stale (EDGEX-244).
  const [pending, setPending] = useState<FilterTree | null>(null);
  const pendingRef = useRef<{ tree: FilterTree; deleteParams: Set<string>; navigate: boolean } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushedRef = useRef(false);
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  const flush = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    const p = pendingRef.current;
    if (!p) return;
    pendingRef.current = null;
    const params = new URLSearchParams(window.location.search);
    if (isEmptyTree(p.tree)) params.delete(FILTER_PARAM);
    else params.set(FILTER_PARAM, encodeFilterTree(p.tree));
    // A scope param (e.g. `list`) moves in lockstep with `f` in the SAME write.
    for (const key of p.deleteParams) params.delete(key);
    const qs = params.toString();
    const same = qs === window.location.search.replace(/^\?/, "");
    if (same) {
      setPending(null); // nothing changed in the URL (ticked then unticked): the URL tree is already right
      return;
    }
    flushedRef.current = true;
    const url = qs ? `${pathnameRef.current}?${qs}` : pathnameRef.current;
    // Leaving server-read scope (EDGEX-259): replaceState alone would leave the server props (e.g. activeListSlug) stale.
    if (serverPropsRef.current && !p.navigate) {
      // The router.replace only moves window.location / useSearchParams when its server load commits. Writing the URL first keeps the
      // filter in it for anything that reads the live URL meanwhile (a sort click during the load must not lose it).
      window.history.replaceState(null, "", url);
      routerRef.current.replace(url, { scroll: false });
    } else if (p.navigate) routerRef.current.replace(url, { scroll: false });
    else window.history.replaceState(null, "", url);
  }, []);

  // The URL caught up: the pending copy has done its job.
  useEffect(() => {
    if (flushedRef.current && !pendingRef.current) {
      flushedRef.current = false;
      setPending(null);
    }
  }, [raw]);

  useEffect(() => {
    flushers.add(flush);
    return () => {
      flushers.delete(flush);
      if (serverPropsRef.current) {
        // A router.replace now would navigate back to this page from wherever the person went: drop the pending write.
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = null;
        pendingRef.current = null;
        return;
      }
      flush(); // never lose a pick on unmount
    };
  }, [flush]);

  const setTree = useCallback(
    (next: FilterTree, opts?: { deleteParams?: string[]; immediate?: boolean; navigate?: boolean }) => {
      if (isEmptyTree(next)) {
        if (persistKey) writePersisted(persistKey, null);
      } else {
        const encoded = encodeFilterTree(next);
        if (encoded.length > MAX_ENCODED_LEN) {
          // Checked at tick time: the pick does not tick.
          toast.error("This filter has too many values to fit in a link — save it as a view instead.");
          return;
        }
        // Saved with every real change so storage is never stale relative to what the person set.
        if (persistKey) writePersisted(persistKey, encoded);
      }
      const prev = pendingRef.current;
      const deleteParams = new Set([...(prev?.deleteParams ?? []), ...(opts?.deleteParams ?? [])]);
      // A removal (fewer conditions) or an empty tree is a deliberate action: write it now. Ticks are debounced.
      const urlCount = tree.conditions.length + (tree.groups ?? []).length;
      const nextCount = next.conditions.length + (next.groups ?? []).length;
      const removal = isEmptyTree(next) || nextCount < (pending ? pending.conditions.length + (pending.groups ?? []).length : urlCount);
      const navigate = !!(prev?.navigate || opts?.navigate);
      pendingRef.current = { tree: next, deleteParams, navigate };
      setPending(next);
      if (opts?.immediate || navigate || removal) {
        flush();
        return;
      }
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(flush, FILTER_URL_DEBOUNCE_MS);
    },
    [persistKey, flush, tree, pending]
  );

  // Restore-from-storage: fires at most ONCE, the first time persistKey is
  // actually truthy — not just once at mount. Depending on persistKey (not
  // []) matters because restoredRef is only ever set INSIDE the truthy
  // branch below: if persistKey were still null on the very first render
  // (e.g. tenantId/currentUserId not resolved yet), a mount-only effect
  // would return early without ever setting the ref, then never get another
  // chance to try again once persistKey arrived — permanently, silently
  // disabling restoration for that page visit. Not reachable today (the
  // one real call site, leads/page.tsx, resolves tenantId/currentUserId
  // before this component ever mounts), kept as a guard against that
  // becoming true under a future loading-state refactor. A ref (not state)
  // still ensures this can never re-arm mid-session and re-fire after a
  // later explicit clear, once it HAS successfully run once.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current || !persistKey) return;
    restoredRef.current = true;
    if (raw) return; // an explicit URL filter always wins over a saved one

    const saved = readPersisted(persistKey);
    if (!saved) return;

    const { tree: savedTree, degrade: savedDegrade } = decodeAndDegrade(saved, registry);
    if (savedDegrade === "invalid" || isEmptyTree(savedTree)) {
      writePersisted(persistKey, null); // stale/corrupt — don't keep re-checking it
      return;
    }
    setTree(savedTree, { immediate: true });
    // Deliberately keyed on persistKey ONLY, not raw/registry/setTree too —
    // restoredRef is what actually enforces "only once"; re-running this
    // effect on every raw/registry/setTree identity change (which happens on
    // nearly every render) would fight that guard for no benefit, since a
    // fresh closure over their current values is captured either way.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persistKey]);

  const clear = useCallback(() => setTree(EMPTY_TREE), [setTree]);

  return { tree, displayTree: pending ?? tree, flush, setTree, clear, encoded: raw };
}
