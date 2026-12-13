/**
 * EDGEX-270: the message the server gave for a refused stage move ("Still needed before Applied: Application fee paid"), so every
 * move path can show it instead of a generic "couldn't move". Only a 4xx counts (a 5xx keeps the caller's own wording); null when
 * there is no readable message.
 */
export async function refusedMoveMessage(res: { ok: boolean; status: number; json: () => Promise<unknown> }): Promise<string | null> {
  try {
    if (res.ok || res.status < 400 || res.status >= 500) return null;
    const body = (await res.json()) as { error?: { message?: unknown } } | null;
    const msg = body?.error?.message;
    return typeof msg === "string" && msg.trim() ? msg : null;
  } catch {
    return null; // never let reading the reason break the move's own failure handling
  }
}
