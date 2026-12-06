"use client";

import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { MyAttendancePanel } from "./my-attendance-panel";
import { TeamAttendancePanel } from "./team-attendance-panel";
import { PageTitle } from "@/components/ui/page-title";

interface AttendanceWorkspaceProps {
  canManageHR: boolean;
  isManager: boolean;
}

export function AttendanceWorkspace({ canManageHR, isManager }: AttendanceWorkspaceProps) {
  const showTeamTab = canManageHR || isManager;

  if (!showTeamTab) {
    return (
      <div>
        <PageTitle className="mb-4">Attendance</PageTitle>
        <MyAttendancePanel />
      </div>
    );
  }

  return (
    <div>
      <PageTitle className="mb-4">Attendance</PageTitle>
      <Tabs defaultValue="mine">
        <TabsList variant="section" className="mb-4">
          <TabsTrigger value="mine">My attendance</TabsTrigger>
          <TabsTrigger value="team">Team attendance</TabsTrigger>
        </TabsList>
        <TabsContent value="mine">
          <MyAttendancePanel />
        </TabsContent>
        <TabsContent value="team">
          <TeamAttendancePanel canManageHR={canManageHR} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
