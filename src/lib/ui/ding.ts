/** localStorage flag ("1" = this person muted the new-chat chime); shared by the chat pop-up and the notification cards. */
export const CHAT_SOUND_MUTE_KEY = "edgex:chat-sound-muted";

// One website chat is announced by TWO things (the new-chat pop-up and the bell's notification), up to ~15s apart in either order:
// a keyed ding is skipped when that key rang from ANOTHER source in the last 30s. A source never silences itself, so the pop-up
// still rings for a returning chat as before. No key = always rings.
export type DingSource = "chat-popup" | "bell";
const RING_WINDOW_MS = 30_000;
const rang = new Map<string, { at: number; by: DingSource }>();
const asList = (key?: string | string[]) => (key === undefined ? [] : Array.isArray(key) ? key : [key]);

/** True when EVERY key rang from a source other than `by` in the last 30s (a new chat in the same batch still rings). */
export function recentlyRang(key: string | string[], by: DingSource): boolean {
  const now = Date.now();
  const keys = asList(key);
  return (
    keys.length > 0 &&
    keys.every((k) => {
      const r = rang.get(k);
      return !!r && r.by !== by && now - r.at < RING_WINDOW_MS;
    })
  );
}

/** Records keys as rung (when another sound already covers them) without playing anything. */
export function noteRang(key: string | string[], by: DingSource): void {
  const now = Date.now();
  for (const k of asList(key)) rang.set(k, { at: now, by });
  for (const [k, r] of rang) if (now - r.at >= RING_WINDOW_MS) rang.delete(k); // keeps the map tiny
}

/**
 * A short, soft two-note chime. Never throws: browsers only allow sound after the person has clicked on the page once.
 * With a `key` (e.g. a conversation id) and its `source`: skipped when another source rang every key in the last 30s, otherwise rings and remembers it.
 */
export function playDing(key?: string | string[], by?: DingSource) {
  if (key !== undefined && by) {
    if (recentlyRang(key, by)) return;
    noteRang(key, by);
  }
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    void ctx.resume?.();
    [880, 1175].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const t0 = ctx.currentTime + i * 0.14;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(0.12, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.3);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.32);
    });
    setTimeout(() => void ctx.close?.(), 900);
  } catch {
    // no audio available: stay silent
  }
}
