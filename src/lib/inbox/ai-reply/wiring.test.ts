import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// process-inbound's own tests need a local database, and the Inngest function needs the Inngest runtime, so what they must
// do is pinned here by reading the source (same idea as process-inbound.claim-wiring.test.ts).
const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");

describe("process-inbound starts AI replies", () => {
  const src = read("../process-inbound.ts");

  it("schedules the reply only for website chats that have AI on and no human owner, after the message is saved", () => {
    // one dispatcher decides (dispatch.ts: provider chatwoot, no human owner, AI on and the server set up -> scheduleAiReply)
    expect(src).toContain("dispatchVisitorTurn({");
    expect(src).toMatch(/aiAutonomy: convAiAutonomy,\s+assigneeType: convAssigneeType/);
    const dispatch = read("dispatch.ts");
    expect(dispatch).toMatch(/t\.provider !== "chatwoot" \|\| t\.assigneeType === "human"\) return "none"/);
    expect(dispatch).toMatch(/t\.aiAutonomy === "autonomous" && serverEnabled\) return "ai"/);
    expect(dispatch).toContain("scheduleAi: scheduleAiReply");
    // after the duplicate check, so a redelivered webhook never schedules a second reply
    expect(src.indexOf("if (isDuplicate) return;")).toBeLessThan(src.indexOf("dispatchVisitorTurn({"));
  });

  it("does NOT go through Inngest: the Hobby plan limit once stopped every Inngest run and silently turned AI replies off", () => {
    expect(src).not.toMatch(/from "@\/lib\/inngest|inngest\.send/);
    expect(read("scheduler.ts")).not.toMatch(/from "@\/lib\/inngest/);
    expect(read("../../../app/api/inngest/route.ts")).not.toContain("inboxAiReply");
  });

  it("a new website chat starts with AI on only when its channel has AI replies on", () => {
    expect(src).toMatch(/ai_autonomy: newAiAutonomy/);
    expect(src).toMatch(/provider !== "chatwoot" \|\| !aiReplyServerEnabled\(\)\) return "off"/);
    expect(src).toMatch(/readAiReplyConfig\([\s\S]*?\)\.enabled \? "autonomous" : "off"/);
  });
});

describe("the real database side", () => {
  const deps = read("deps.ts");
  it("scopes every query to the tenant (the tenants table by its own id)", () => {
    const queries = deps.match(/\.from\("[a-z_]+"\)/g) ?? [];
    const scoped = (deps.match(/\.eq\("tenant_id", tenantId\)/g) ?? []).length;
    const tenantsById = (deps.match(/\.from\("tenants"\)[\s\S]*?\.eq\("id", tenantId\)/g) ?? []).length;
    expect(queries.length).toBe(10);
    expect(scoped + tenantsById).toBe(queries.length);
  });
  it("only flags a chat as needing a human while nobody owns it", () => {
    expect(deps).toMatch(/\.update\(\{ ai_autonomy: "off", meta:[\s\S]*?\.or\(OWNERLESS_FILTER\)/);
  });
  it("sends as the AI author through the normal send path", () => {
    expect(deps).toMatch(/author: \{ type: "ai_agent"/);
  });
});

describe("process-inbound starts the holding message", () => {
  const src = read("../process-inbound.ts");
  it("only for website chats with no human owner, and only when the AI branch did not take the message", () => {
    // dispatch.ts: not a website chat or a human owns it -> nothing; AI off -> the hand-off follow-up, which falls back to the holding message
    const dispatch = read("dispatch.ts");
    expect(dispatch).toMatch(/return "off_chat"/);
    expect(dispatch).toMatch(/holding: \(ev\) => scheduleHoldingMessage\(ev, realHoldingDeps\)/);
    expect(dispatch).toMatch(/if \(result\.done === "not_handed_over"\) deps\.holding\(ev\)/);
    expect(src.indexOf("if (isDuplicate) return;")).toBeLessThan(src.indexOf("dispatchVisitorTurn({"));
  });
  it("does not go through Inngest, and scopes every query to the tenant", () => {
    expect(read("holding.ts")).not.toMatch(/from "@\/lib\/inngest/);
    const deps = read("holding-deps.ts");
    const queries = deps.match(/\.from\("[a-z_]+"\)/g) ?? [];
    expect(queries.length).toBe(4); // claim: read + update, release: read + update
    expect((deps.match(/\.eq\("tenant_id", tenantId\)/g) ?? []).length).toBe(queries.length);
  });
});

describe("the new database sides are scoped to the tenant and stay out of Inngest", () => {
  for (const file of ["handoff-deps.ts", "attachment-deps.ts"]) {
    it(`${file}: every query carries the tenant filter`, () => {
      const src = read(file);
      const queries = src.match(/\.from\("[a-z_]+"\)/g) ?? [];
      expect(queries.length).toBeGreaterThan(0);
      expect((src.match(/\.eq\("tenant_id", tenantId\)/g) ?? []).length).toBe(queries.length);
    });
  }
  it("resuming the AI only touches a chat nobody owns and that is still off", () => {
    expect(read("handoff-deps.ts")).toMatch(/\.eq\("ai_autonomy", "off"\)[\s\S]*?\.or\(OWNERLESS_FILTER\)/);
  });
  it("the sweeper, dispatcher and follow-ups never go through Inngest", () => {
    for (const f of ["sweeper.ts", "dispatch.ts", "handoff.ts", "attachment.ts"]) expect(read(f)).not.toMatch(/from "@\/lib\/inngest|inngest\.send/);
  });
  it("the sweeper limits every cross-tenant query to the Admizz tenants, and is started once from instrumentation", () => {
    const sweeper = read("sweeper.ts");
    expect((sweeper.match(/\.in\("tenant_id", tenantIds\)/g) ?? []).length).toBe(4);
    expect(read("../../../instrumentation.ts")).toContain("startAiReplySweeper()");
  });
});
