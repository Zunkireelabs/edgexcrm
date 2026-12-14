import { inngest } from "@/lib/inngest/client";
import { processInboundEvents, processPendingStatuses } from "@/lib/inbox/process-inbound";
import { failStuckQueuedMessages } from "@/lib/inbox/stuck-queued";
import { logger } from "@/lib/logger";

// Durable replacement for the inbox-process GitHub-Actions cron. Drains pending
// inbox.inbound_received events → conversations/messages/notifications. No step wrapper: the
// `events` queue is the durability layer (status pending→completed, attempts, retry-to-failed),
// and message insert is ON CONFLICT idempotent, so parallel-baking with the GH cron is safe.
// Inngest is environment-agnostic, so deploying this also gives PROD its first inbox cron
// (the previously-missing prod variant).
//
// Cadence (2026-09-24): relaxed from */10 to */15 — this repo's own docs
// (docs/reference/03-INNGEST-BACKGROUND-JOBS.md §Free-tier budget, lever 1)
// already named this exact change as the standard first move when
// approaching the shared Hobby-tier execution budget; done now because the
// account had already run over budget (115,545/50,000), degrading every
// Inngest function across both staging and production.
export const inboxProcess = inngest.createFunction(
  { id: "ops-inbox-process", triggers: [{ cron: "*/15 * * * *" }] },
  async () => {
    const inbound = await processInboundEvents(50);
    // Then statuses that arrived before their message row had its provider id (EDGEX-264).
    const statuses = await processPendingStatuses(100);
    // EDGEX-267: outbound messages stuck on "queued" (server died mid-send) become "failed (uncertain)". Same run, no new
    // function or step, so no extra Inngest executions; an error here never fails the two jobs above.
    let stuck: { swept: number; error?: true } = { swept: 0 };
    try {
      stuck = await failStuckQueuedMessages();
    } catch (err) {
      logger.error({ err }, "ops-inbox-process: stuck-queued sweep failed");
      stuck = { swept: 0, error: true };
    }
    return { ...inbound, statuses, stuck };
  },
);
