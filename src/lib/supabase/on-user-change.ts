"use client";

import { createClient } from "@/lib/supabase/client";

/**
 * Calls `onChange` whenever the signed-in user of this browser tab signs out or becomes a different user (a same-user
 * token refresh does not count). Logout/login are client navigations, so module-level caches of tenant data outlive the
 * session unless they drop themselves here. The first auth event only sets the baseline.
 * Returns false if the watch could not be set up: the caller must then NOT cache (fail closed).
 */
export function watchUserChange(onChange: () => void): boolean {
  if (typeof window === "undefined") return false;
  try {
    let owner: string | null | undefined; // undefined until the first event
    createClient().auth.onAuthStateChange((event, session) => {
      const uid = session?.user?.id ?? null;
      if (owner !== undefined && (event === "SIGNED_OUT" || uid !== owner)) onChange();
      owner = uid;
    });
    return true;
  } catch {
    return false; // no auth client (e.g. missing env)
  }
}
