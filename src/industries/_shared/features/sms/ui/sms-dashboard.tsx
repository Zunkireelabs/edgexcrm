"use client";

// /sms — credit balance card + recent blasts + New blast button, plus tabs
// for Credits / Suppressions / Settings (SMS-PHASE3B-BRIEF.md §3). Owns the
// only "New blast" entry point: POST /blasts creates the draft, then routes
// to /sms/[id] where blast-composer takes over.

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
import type { SmsBlastRow, SmsBlastStatus, SmsCreditAccount, SmsSettings } from "../lib/types";
import { PageTitle } from "@/components/ui/page-title";
import { StatusDot, type StatusDotTone } from "@/components/ui/status-dot";
import { formatDate } from "@/lib/date";
import { goesOutLabel } from "../../email-campaigns/lib/company-time";
import { realSendTime } from "../lib/schedule";
import { EmptyState } from "@/components/ui/empty-state";
import { StatTile, StatTileRow } from "@/components/ui/stat-tile";
import { ListBox, ListRow } from "@/components/ui/list-row";

interface SmsDashboardProps {
  canSendSms: boolean;
  isAdmin: boolean;
}

const STATUS_TONE: Record<SmsBlastStatus, StatusDotTone> = {
  draft: "neutral",
  scheduled: "info",
  queued: "info",
  sending: "warning",
  sent: "success",
  partially_failed: "danger",
  failed: "danger",
  cancelled: "danger",
};

export function SmsDashboard({ canSendSms, isAdmin }: SmsDashboardProps) {
  const router = useRouter();
  const [account, setAccount] = useState<SmsCreditAccount | null>(null);
  const [settings, setSettings] = useState<SmsSettings | null>(null);
  const [blasts, setBlasts] = useState<SmsBlastRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creatingDraft, setCreatingDraft] = useState(false);

  useEffect(() => {
    Promise.all([
      smsGet<{ account: SmsCreditAccount }>("/api/v1/sms/credits"),
      smsGet<SmsSettings>("/api/v1/sms/settings"),
      smsGet<SmsBlastRow[]>("/api/v1/sms/blasts?page=1&pageSize=20"),
    ])
      .then(([credits, settingsRes, blastsRes]) => {
        setAccount(credits.data.account);
        setSettings(settingsRes.data);
        setBlasts(blastsRes.data);
      })
      .catch((e: SmsApiError) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  async function handleNewBlast() {
    setCreatingDraft(true);
    try {
      // body:"" fails the create route's required("body") validator (§4 of
      // SMS-PHASE3A-BRIEF.md) — a lone space satisfies it without leaving
      // visible placeholder text in the composer textarea; blast-composer's
      // autosave overwrites it with the real body within AUTOSAVE_DEBOUNCE_MS
      // of the first keystroke.
      const draft = await smsSend<SmsBlastRow>("/api/v1/sms/blasts", "POST", { name: "Untitled campaign", body: " " });
      router.push(`/sms/${draft.id}`);
    } catch (e) {
      toast.error(e instanceof SmsApiError ? e.message : "Couldn't create draft campaign. Try again.");
    } finally {
      setCreatingDraft(false);
    }
  }

  const lowBalance = account && settings && account.balance <= settings.low_credit_threshold;

  function whenLine(b: SmsBlastRow) {
    const timeZone = settings?.resolved_timezone;
    if (b.status !== "scheduled" || !b.scheduled_for || !settings || !timeZone) return `Updated ${formatDate(b.updated_at)}`;
    return `Goes out ${goesOutLabel(realSendTime(new Date(b.scheduled_for), settings, timeZone).toISOString(), timeZone)}`;
  }

  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        description="Send one text message to many leads at once."
        count={loading ? undefined : blasts.length}
        actions={canSendSms && (
          <Button variant="create" size="create" onClick={handleNewBlast} disabled={creatingDraft}>
            <PlusIcon />
            New campaign
          </Button>
        )}
      >
        SMS
      </PageTitle>

      {error && <div className="text-sm text-destructive">{error}</div>}

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading balance…</div>
      ) : (
        <>
          <StatTileRow columns={2}>
            <StatTile label="Balance" value={account?.balance ?? 0} />
            <StatTile label="Reserved" value={account?.reserved ?? 0} />
          </StatTileRow>
          {lowBalance && (
            <div className="flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-sm text-amber-800">
              <WarningIcon className="h-4 w-4 shrink-0" />
              Balance is at or below the low-credit threshold ({settings?.low_credit_threshold}).
            </div>
          )}
        </>
      )}

      <Tabs defaultValue="blasts">
        <TabsList variant="section" className="mb-4">
          <TabsTrigger value="blasts">Campaigns</TabsTrigger>
          <TabsTrigger value="credits">Credits</TabsTrigger>
          <TabsTrigger value="suppressions">Suppressions</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>

        <TabsContent value="blasts" className="pt-4">
          {loading ? (
            <div className="py-8 text-center text-sm text-muted-foreground">Loading campaigns…</div>
          ) : blasts.length === 0 ? (
            <EmptyState icon={<ChatTextIcon />} title="No campaigns yet." />
          ) : (
            <ListBox>
              {blasts.map((b) => (
                <ListRow
                  key={b.id}
                  href={`/sms/${b.id}`}
                  icon={<ChatTextIcon className="h-4 w-4" />}
                  title={b.name}
                  status={<StatusDot tone={STATUS_TONE[b.status]}>{b.status.replace(/_/g, " ")}</StatusDot>}
                  details={<>{b.recipients_total > 0 ? `${b.recipients_total} recipients` : "No recipients yet"} · {whenLine(b)}</>}
                />
              ))}
            </ListBox>
          )}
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
    </div>
  );
}
