import { inngest } from "@/lib/inngest/client";
import { stopWhatsappAiWhereNotCovered } from "@/lib/inbox/whatsapp-ai";

// EDGEX-292 (G1): the durable twin of the once-a-minute pass inside the server process (ai-reply/sweeper.ts). If a switch is off
// (the server switch, the company's AI, a channel that is inactive or no longer covers a number), WhatsApp chats must not keep saying
// "AI replying" with nobody answering. Chats are set to AI off; a waiting student is flagged for a person. Nothing is ever sent to
// a student from here. It does its work with INBOX_WHATSAPP_AI_ENABLED off, which is exactly when the stop matters.
// Every 5 minutes, not every minute: the in-process pass covers the first minute; this one covers a restart or a dead process, and
// keeps to the free-tier budget (docs/reference/03-INNGEST-BACKGROUND-JOBS.md).
export const whatsappAiStopSweep = inngest.createFunction(
  { id: "whatsapp-ai-stop-sweep", triggers: [{ cron: "*/5 * * * *" }] },
  async () => stopWhatsappAiWhereNotCovered(),
);
