"use client";

import { useState } from "react";
import { PlusIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { PageTitle } from "@/components/ui/page-title";
import { StatTile, StatTileRow } from "@/components/ui/stat-tile";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ViewSwitch } from "@/components/ui/view-switch";
import { useOutreachSummary } from "../hooks/use-outreach-summary";
import { OUTREACH_CHANNELS, CHANNEL_LABEL, type OutreachChannel } from "../lib/channel";
import type { PeopleView } from "../lib/people";
import { TodayWorklist } from "./today-worklist";
import { SequencesManager } from "./sequences-manager";
import { EnrollmentsTable } from "./enrollments-table";
import type { UserRole } from "@/types/database";

interface OutreachCockpitProps {
  role: UserRole;
  currentUserId: string;
  industryId: string | null;
  /** The company's time zone: every date on this page is read in it. */
  timeZone: string;
}

export function OutreachCockpit({ role, currentUserId, industryId, timeZone }: OutreachCockpitProps) {
  const isAdmin = role === "owner" || role === "admin";
  // Email and SMS are separate channels (different content, limits, cost and compliance): everything below follows the pick.
  const [channel, setChannel] = useState<OutreachChannel>("email");
  const [tab, setTab] = useState("today");
  const [peopleView, setPeopleView] = useState<PeopleView>("active");
  const [creating, setCreating] = useState(false);
  const { summary, reload } = useOutreachSummary(channel);
  const newPlan = isAdmin
    ? () => {
        setTab("sequences");
        setCreating(true);
      }
    : undefined;

  return (
    <div className="flex flex-col gap-4">
      <PageTitle
        description="Follow up with leads over several days, so nobody is forgotten."
        actions={
          <>
            <ViewSwitch
              aria-label="Channel"
              value={channel}
              onValueChange={(v) => setChannel(v as OutreachChannel)}
              items={OUTREACH_CHANNELS.map((c) => ({ value: c, label: CHANNEL_LABEL[c] }))}
            />
            {newPlan && (
              <Button type="button" variant="create" size="create" onClick={newPlan}>
                <PlusIcon /> New message plan
              </Button>
            )}
          </>
        }
      >
        Outreach
      </PageTitle>

      {summary !== null && (
        <StatTileRow raised columns={2}>
          <StatTile
            label="To send now"
            value={summary ? summary.toSend.toLocaleString("en-US") : "…"}
            note={summary ? (summary.late > 0 ? `${summary.late.toLocaleString("en-US")} ${summary.late === 1 ? "is" : "are"} late` : summary.toSend > 0 ? "None are late" : "Nothing is waiting") : " "}
            onClick={() => setTab("today")}
          />
          <StatTile
            label="Replied"
            value={summary ? summary.replied.toLocaleString("en-US") : "…"}
            note={summary ? (summary.replied > 0 ? "See who replied" : "No replies yet") : " "}
            onClick={() => {
              setPeopleView("replied");
              setTab("enrollments");
            }}
          />
        </StatTileRow>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList variant="section">
          <TabsTrigger value="today">To send{summary && summary.toSend > 0 ? ` ${summary.toSend.toLocaleString("en-US")}` : ""}</TabsTrigger>
          <TabsTrigger value="sequences">Message plans</TabsTrigger>
          <TabsTrigger value="enrollments">People</TabsTrigger>
        </TabsList>

        {/* keyed by channel: ticks, search and pages start again, and a late answer for the other channel has nowhere to land */}
        <TabsContent value="today">
          <TodayWorklist key={channel} isAdmin={isAdmin} channel={channel} timeZone={timeZone} summary={summary} onChanged={reload} onNewPlan={newPlan} />
        </TabsContent>

        <TabsContent value="sequences">
          <SequencesManager
            key={channel}
            isAdmin={isAdmin}
            industryId={industryId}
            channel={channel}
            creating={creating}
            onCreatingChange={setCreating}
            onChanged={reload}
          />
        </TabsContent>

        <TabsContent value="enrollments">
          <EnrollmentsTable
            key={channel}
            isAdmin={isAdmin}
            currentUserId={currentUserId}
            channel={channel}
            view={peopleView}
            onViewChange={setPeopleView}
            counts={summary?.people}
            onChanged={reload}
            onNewPlan={newPlan}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
