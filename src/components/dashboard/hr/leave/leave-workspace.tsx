"use client";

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

  if (!showTeamTab) {
    return (
      <div>
        <PageTitle className="mb-4">Leave</PageTitle>
        <MyLeavePanel />
      </div>
    );
  }

  return (
    <div>
      <PageTitle className="mb-4">Leave</PageTitle>
      <Tabs defaultValue="mine">
        <TabsList className="mb-4">
          <TabsTrigger value="mine">My leave</TabsTrigger>
          <TabsTrigger value="team">Team leave</TabsTrigger>
        </TabsList>
        <TabsContent value="mine">
          <MyLeavePanel />
        </TabsContent>
        <TabsContent value="team">
          <TeamLeavePanel canManageHR={canManageHR} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
