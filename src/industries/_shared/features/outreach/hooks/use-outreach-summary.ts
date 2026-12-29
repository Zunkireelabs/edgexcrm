"use client";

// The numbers on top of the Outreach page. A late answer (an older request, or the other channel) is dropped.
import { useCallback, useEffect, useRef, useState } from "react";
import type { OutreachChannel } from "../lib/channel";
import type { PeopleView } from "../lib/people";

export interface OutreachSummary {
  toSend: number;
  late: number;
  edgexDue: number;
  edgexLate: number;
  failed: number;
  replied: number;
  people: Record<PeopleView, number>;
}

export function useOutreachSummary(channel: OutreachChannel) {
  /** null = could not be read: the page then shows no numbers, never made-up zeros. */
  const [state, setState] = useState<{ channel: OutreachChannel; data: OutreachSummary | null } | null>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++latest.current;
    let data: OutreachSummary | null = null;
    try {
      const res = await fetch(`/api/v1/outreach/summary?channel=${channel}`);
      if (res.ok) data = (await res.json()).data ?? null;
    } catch {
      // shows as "no numbers"
    }
    if (mine === latest.current) setState({ channel, data });
  }, [channel]);

  useEffect(() => void Promise.resolve().then(reload), [reload]);

  return { summary: state?.channel === channel ? state.data : undefined, reload };
}
