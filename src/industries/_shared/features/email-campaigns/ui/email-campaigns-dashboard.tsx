"use client";

// /email-campaigns: the numbers, the campaign list and "New campaign" (EDGEX-321). The write page is /email-campaigns/[id].

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PageTitle } from "@/components/ui/page-title";
import { StatTile, StatTileRow } from "@/components/ui/stat-tile";
import { Skeleton } from "@/components/ui/skeleton";
import { EnvelopeSimpleIcon, PlusIcon, WarningIcon } from "@/components/icons";
import { useTemplateValues } from "@/industries/education-consultancy/features/email-templates/hooks/use-template-values";
import { renderTemplateEmail, type TemplateBrand } from "@/industries/education-consultancy/features/email-templates/lib/render";
import { renderInputOf } from "@/industries/education-consultancy/features/email-templates/lib/state";
import { EMPTY_TREE } from "@/lib/filters/types";
import { emailBlastGet, emailBlastSend } from "../lib/api-client";
import { goesOutLabel, timeZoneLabel } from "../lib/company-time";
import { brandOf, wordsFrom } from "../lib/design-words";
import type { EmailBlastAudienceCountResponse, EmailBlastRow } from "../lib/types";
import { useCampaignList } from "../lib/use-campaign-list";
import { CampaignList, NewCampaignDialog, WeekBars } from "./campaign-list";
import { CampaignPicture } from "./campaign-picture";

interface EmailCampaignsDashboardProps {
  canSendEmail: boolean;
  timeZone: string;
  /** Education companies only: the ready-made designs. */
  designs: boolean;
}

function pictureHtml(b: EmailBlastRow, brand: TemplateBrand | null): string {
  if (!b.design) return b.body_template.trim();
  if (!brand) return "";
  return renderTemplateEmail(renderInputOf(wordsFrom(b.design), { brand, facts: {}, values: { first_name: "there", company: brand.name }, senderName: null })).html;
}

export function EmailCampaignsDashboard({ canSendEmail, timeZone, designs }: EmailCampaignsDashboardProps) {
  const router = useRouter();
  const list = useCampaignList<EmailBlastRow>("/api/v1/email-blasts", emailBlastGet);
  const { summary, items } = list;
  const templateData = useTemplateValues(undefined, designs);
  const brand = useMemo(() => brandOf(templateData), [templateData]);
  const [creating, setCreating] = useState(false);
  const [audiences, setAudiences] = useState<Record<string, number>>({});

  // Scheduled rows say about how many people will get them; asked once per campaign.
  const [asked] = useState(() => new Set<string>());
  useEffect(() => {
    for (const b of items.filter((x) => x.status === "scheduled" && !asked.has(x.id))) {
      asked.add(b.id);
      emailBlastSend<EmailBlastAudienceCountResponse>(`/api/v1/email-blasts/${b.id}/audience-count`, "POST", { audience_filter: b.audience_filter ?? EMPTY_TREE })
        .then((r) => setAudiences((prev) => ({ ...prev, [b.id]: r.sendable })))
        .catch(() => void 0);
    }
  }, [items, asked]);

  const create = useCallback(
    async (name: string) => {
      try {
        const draft = await emailBlastSend<EmailBlastRow>("/api/v1/email-blasts", "POST", { name, subject_template: " ", body_template: " " });
        router.push(`/email-campaigns/${draft.id}`);
        return true;
      } catch (e) {
        toast.error((e as Error).message || "Couldn't create the campaign. Try again.");
        return false;
      }
    },
    [router],
  );

  const fixProblem = async (id: string) => {
    try {
      await emailBlastSend(`/api/v1/email-blasts/${id}/reopen`, "POST");
    } catch (e) {
      // Still opens the campaign, where the reason is shown.
      toast.error((e as Error).message);
    }
    router.push(`/email-campaigns/${id}`);
  };

  const firstTime = list.loaded && !list.loading && !list.filtered && list.total === 0;
  const zoneName = timeZoneLabel(timeZone);

  return (
    <div className="flex flex-col gap-4">
      <PageTitle
        className="max-sm:[&_p]:hidden"
        description="Send one email to many leads at once."
        count={summary?.counts.all}
        actions={canSendEmail && (
          <Button variant="create" size="create" onClick={() => setCreating(true)}>
            <PlusIcon />
            New campaign
          </Button>
        )}
      >
        Email campaigns
      </PageTitle>

      {!firstTime && summary?.problem && (
        <div className="flex flex-wrap items-center gap-2.5 rounded-xl bg-[#fdf6f5] px-3.5 py-2.5 text-[13px]">
          <WarningIcon aria-hidden className="h-4 w-4 shrink-0 text-red-700" />
          <span className="min-w-0 flex-[1_1_220px] [overflow-wrap:anywhere]">
            <b className="font-semibold">&quot;{summary.problem.name}&quot; was not sent.</b> {summary.problem.failure_reason}
          </span>
          {canSendEmail && (
            <button type="button" onClick={() => fixProblem(summary.problem!.id)} className="font-semibold underline underline-offset-4">
              Fix it
            </button>
          )}
        </div>
      )}

      {summary === undefined ? (
        <Skeleton className="h-[100px] w-full rounded-[16px]" />
      ) : summary && !firstTime ? (
        <StatTileRow raised columns={3}>
          <StatTile
            label="Next to go out"
            value={summary.next ? goesOutLabel(summary.next.scheduled_for, timeZone) : "Nothing scheduled"}
            note={summary.next?.name}
          />
          <StatTile
            label="Emails sent, last 30 days"
            value={summary.last30.sent.toLocaleString("en-US")}
            note={`${summary.last30.campaigns} ${summary.last30.campaigns === 1 ? "campaign" : "campaigns"}`}
            aside={<WeekBars weeks={summary.weeks} />}
          />
          <StatTile label="Failed, last 30 days" value={summary.last30.failed.toLocaleString("en-US")} note="See why inside the campaign" />
        </StatTileRow>
      ) : null}

      <CampaignList
        list={list}
        path="/email-campaigns"
        send={emailBlastSend}
        emptyIcon={<EnvelopeSimpleIcon />}
        emptyTitle="No email campaigns yet"
        emptyLine="Write your message and choose who gets it."
        onNew={canSendEmail ? () => setCreating(true) : undefined}
        row={(b) => ({
          picture: <CampaignPicture html={() => pictureHtml(b, brand)} />,
          words: b.subject_template,
          facts: {
            timeZone,
            zoneName,
            goesOut: b.scheduled_for ? goesOutLabel(b.scheduled_for, timeZone) : undefined,
            people: audiences[b.id] !== undefined ? `About ${audiences[b.id].toLocaleString("en-US")} people` : undefined,
            reason: b.failure_reason,
          },
        })}
      />

      <NewCampaignDialog open={creating} onClose={() => setCreating(false)} onCreate={create} />
    </div>
  );
}
