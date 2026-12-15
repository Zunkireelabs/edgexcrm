"use client";

import { useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TodayWorklist } from "./today-worklist";
import { SequencesManager } from "./sequences-manager";
import { EnrollmentsTable } from "./enrollments-table";
import { ViewSwitch } from "@/components/ui/view-switch";
import { OUTREACH_CHANNELS, CHANNEL_LABEL, type OutreachChannel } from "../lib/channel";
import type { UserRole } from "@/types/database";
import { PageTitle } from "@/components/ui/page-title";

interface OutreachCockpitProps {
  role: UserRole;
  currentUserId: string;
  industryId: string | null;
}

export function OutreachCockpit({ role, currentUserId, industryId }: OutreachCockpitProps) {
  const isAdmin = role === "owner" || role === "admin";
  // Email and SMS are separate channels (different content, limits, cost and compliance): everything below follows the pick.
  const [channel, setChannel] = useState<OutreachChannel>("email");

  return (
    <div className="flex flex-col h-[calc(100vh_-_90px_-_var(--notification-stack-h,0px))] gap-4">
      <PageTitle
        description="Sequenced follow-ups — reviewed and sent by your team, or sent automatically via EdgeX."
        actions={
          <ViewSwitch
            aria-label="Channel"
            value={channel}
            onValueChange={(v) => setChannel(v as OutreachChannel)}
            items={OUTREACH_CHANNELS.map((c) => ({ value: c, label: CHANNEL_LABEL[c] }))}
          />
        }
      >
        Outreach
      </PageTitle>

      <Tabs defaultValue="today" className="flex-1 min-h-0">
        <TabsList variant="section">
          <TabsTrigger value="today">Today</TabsTrigger>
          <TabsTrigger value="sequences">Sequences</TabsTrigger>
          <TabsTrigger value="enrollments">Enrollments</TabsTrigger>
        </TabsList>

        <TabsContent value="today" className="min-h-0">
          <TodayWorklist isAdmin={isAdmin} channel={channel} />
        </TabsContent>

        <TabsContent value="sequences" className="min-h-0">
          <SequencesManager isAdmin={isAdmin} industryId={industryId} channel={channel} />
        </TabsContent>

        <TabsContent value="enrollments" className="min-h-0">
          <EnrollmentsTable isAdmin={isAdmin} currentUserId={currentUserId} channel={channel} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
