"use client";

import { useState } from "react";
import { PlusIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { MyLeavePanel } from "./my-leave-panel";
import { TeamLeavePanel } from "./team-leave-panel";
import { PageTitle } from "@/components/ui/page-title";

interface LeaveWorkspaceProps {
  canManageHR: boolean;
  isManager: boolean;
  currentUserId: string;
}

export function LeaveWorkspace({ canManageHR, isManager }: LeaveWorkspaceProps) {
  const showTeamTab = canManageHR || isManager;
  const [tab, setTab] = useState("mine");
  const [sheetOpen, setSheetOpen] = useState(false);
  const requestButton = (
    <Button variant="create" size="create" onClick={() => setSheetOpen(true)}>
      <PlusIcon />
      Request leave
    </Button>
  );

  if (!showTeamTab) {
    return (
      <div>
        <PageTitle className="mb-4" actions={requestButton}>Leave</PageTitle>
        <MyLeavePanel sheetOpen={sheetOpen} setSheetOpen={setSheetOpen} />
      </div>
    );
  }

  return (
    <div>
      <PageTitle className="mb-4" actions={tab === "mine" ? requestButton : undefined}>Leave</PageTitle>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList variant="section" className="mb-4">
          <TabsTrigger value="mine">My leave</TabsTrigger>
          <TabsTrigger value="team">Team leave</TabsTrigger>
        </TabsList>
        <TabsContent value="mine">
          <MyLeavePanel sheetOpen={sheetOpen} setSheetOpen={setSheetOpen} />
        </TabsContent>
        <TabsContent value="team">
          <TeamLeavePanel canManageHR={canManageHR} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
