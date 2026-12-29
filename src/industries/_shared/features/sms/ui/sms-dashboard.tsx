"use client";

// /sms: credits and numbers, the campaign list and "New campaign" (EDGEX-321), with tabs for Credit history, Do not text
// and Settings. The write page is /sms/[id].

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ChatTextIcon, PlusIcon, WarningIcon } from "@/components/icons";
import { smsGet, smsSend, SmsApiError } from "../lib/api-client";
import { CreditLedgerTable } from "./credit-ledger-table";
import { SuppressionList } from "./suppression-list";
import { SmsSettingsForm } from "./sms-settings-form";
import type { SmsBlastRow, SmsCreditAccount, SmsSettings } from "../lib/types";
import { PageTitle } from "@/components/ui/page-title";
import { goesOutLabel, timeZoneLabel } from "../../email-campaigns/lib/company-time";
import { useCampaignList } from "../../email-campaigns/lib/use-campaign-list";
import { CampaignList, NewCampaignDialog, WeekBars } from "../../email-campaigns/ui/campaign-list";
import { realSendTime } from "../lib/schedule";
import { StatTile, StatTileRow } from "@/components/ui/stat-tile";
import { Skeleton } from "@/components/ui/skeleton";

interface SmsDashboardProps {
  canSendSms: boolean;
  isAdmin: boolean;
  timeZone: string;
}

export function SmsDashboard({ canSendSms, isAdmin, timeZone }: SmsDashboardProps) {
  const router = useRouter();
  const list = useCampaignList<SmsBlastRow>("/api/v1/sms/blasts", smsGet);
  const { summary } = list;
  const [account, setAccount] = useState<SmsCreditAccount | null>(null);
  const [settings, setSettings] = useState<SmsSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const failed = (e: SmsApiError) => setError(e.message);
    smsGet<{ account: SmsCreditAccount }>("/api/v1/sms/credits").then(({ data }) => setAccount(data.account)).catch(failed);
    smsGet<SmsSettings>("/api/v1/sms/settings").then(({ data }) => setSettings(data)).catch(failed);
  }, []);

  async function create(name: string) {
    try {
      // The create route refuses an empty body; one space passes and the list reads it as "Nothing written yet".
      const draft = await smsSend<SmsBlastRow>("/api/v1/sms/blasts", "POST", { name, body: " " });
      router.push(`/sms/${draft.id}`);
      return true;
    } catch (e) {
      toast.error((e as Error).message || "Couldn't create the campaign. Try again.");
      return false;
    }
  }

  const lowBalance = account && settings && account.balance <= settings.low_credit_threshold;
  const zone = settings?.resolved_timezone;
  const number = (n: number) => n.toLocaleString("en-US");

  function factsOf(b: SmsBlastRow) {
    const goesOut = b.scheduled_for && settings && zone ? goesOutLabel(realSendTime(new Date(b.scheduled_for), settings, zone).toISOString(), zone) : undefined;
    return {
      timeZone,
      goesOut,
      zoneName: zone ? timeZoneLabel(zone) : undefined,
      people: `${number(b.recipients_total)} people`,
      peopleNote: b.reserved_credits != null ? `${number(b.reserved_credits)} credits held` : undefined,
    };
  }

  return (
    <div className="flex flex-col gap-4">
      <PageTitle
        className="max-sm:[&_p]:hidden"
        description="Send one text message to many leads at once."
        count={summary?.counts.all}
        actions={canSendSms && (
          <Button variant="create" size="create" onClick={() => setCreating(true)}>
            <PlusIcon />
            New campaign
          </Button>
        )}
      >
        SMS
      </PageTitle>

      {error && <div role="alert" className="text-sm text-destructive">{error}</div>}

      {!account && !error ? (
        <Skeleton className="h-[100px] w-full rounded-[16px]" />
      ) : account ? (
        <StatTileRow raised columns={summary ? 4 : 2}>
          <StatTile label="Credits left" value={number(account.balance)} note="Ready to use" />
          <StatTile label="Credits held" value={number(account.reserved)} note="For campaigns not finished yet" />
          {summary ? (
            <StatTile label="Texts sent, last 30 days" value={number(summary.last30.sent)} aside={<WeekBars weeks={summary.weeks} />} />
          ) : null}
          {summary ? <StatTile label="Failed, last 30 days" value={number(summary.last30.failed)} note="See why inside the campaign" /> : null}
        </StatTileRow>
      ) : null}
      {lowBalance && (
        <div className="flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-sm text-amber-800">
          <WarningIcon className="h-4 w-4 shrink-0" />
          You have {number(account.balance)} credits left. The warning is set at {number(settings.low_credit_threshold)}.
        </div>
      )}

      <Tabs defaultValue="blasts">
        <div className="mb-3 overflow-x-auto">
          <TabsList variant="section">
            <TabsTrigger value="blasts">Campaigns</TabsTrigger>
            <TabsTrigger value="credits">Credit history</TabsTrigger>
            <TabsTrigger value="suppressions">Do not text</TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="blasts">
          <CampaignList
            list={list}
            path="/sms"
            send={smsSend}
            emptyIcon={<ChatTextIcon />}
            emptyTitle="No SMS campaigns yet"
            emptyLine="Write a short text, choose who gets it, and send it now or later."
            onNew={canSendSms ? () => setCreating(true) : undefined}
            row={(b) => ({
              picture: (
                <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[#f3f4f6] text-[#4b4f55]">
                  <ChatTextIcon className="h-4 w-4" />
                </span>
              ),
              words: b.body,
              facts: factsOf(b),
            })}
          />
        </TabsContent>

        <TabsContent value="credits" className="pt-4">
          <CreditLedgerTable />
        </TabsContent>

        <TabsContent value="suppressions" className="pt-4">
          <SuppressionList canManage={canSendSms} />
        </TabsContent>

        <TabsContent value="settings" className="pt-4">
          <SmsSettingsForm isAdmin={isAdmin} />
        </TabsContent>
      </Tabs>

      <NewCampaignDialog open={creating} onClose={() => setCreating(false)} onCreate={create} />
    </div>
  );
}
