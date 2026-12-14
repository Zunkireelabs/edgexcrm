// EDGEX-238: ONE opener for the EdgeX email pop-up. Every "Email" button / email address calls composeOrMailto(); the
// EmailComposeHost (mounted once in the dashboard layout) decides whether the pop-up can be used. When it cannot (a tenant
// that is not education, no way to send in-app, host not mounted) the person gets exactly what they got before: mailto:.

export interface ComposeRequest {
  to: string;
  leadId?: string;
  firstName?: string | null;
  lastName?: string | null;
}

type Handler = (r: ComposeRequest) => Promise<boolean>;
let handler: Handler | null = null;

/** The host registers itself here (and unregisters on unmount). */
export function registerComposeHandler(h: Handler | null): void {
  handler = h;
}

/** Opens the pop-up when it can; otherwise opens the device mail app like before. Never throws. */
export async function composeOrMailto(r: ComposeRequest): Promise<void> {
  if (!r.to) return;
  let opened = false;
  try {
    opened = handler ? await handler(r) : false;
  } catch {
    opened = false;
  }
  if (!opened && typeof window !== "undefined") window.location.href = `mailto:${r.to}`;
}

// Can this person send from inside EdgeX? Yes with a verified company sender OR a connected mailbox (the same two sources the
// pop-up's From list uses). Cached briefly so a table full of clicks does not refetch.
let cache: { at: number; ok: boolean } | null = null;
const TTL_MS = 60_000;

export async function canSendInApp(fetcher: typeof fetch = fetch, now: () => number = Date.now): Promise<boolean> {
  if (cache && now() - cache.at < TTL_MS) return cache.ok;
  let ok = false;
  try {
    const [company, inboxes] = await Promise.all([
      fetcher("/api/v1/email/company-sender").then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetcher("/api/v1/email/inboxes").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    ok = !!company?.data || (Array.isArray(inboxes?.data) && inboxes.data.length > 0);
  } catch {
    ok = false;
  }
  cache = { at: now(), ok };
  return ok;
}

export function resetCanSendCache(): void {
  cache = null;
}
