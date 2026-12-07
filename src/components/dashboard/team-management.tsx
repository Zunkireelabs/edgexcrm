"use client";

import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  UserPlusIcon,
  TrashIcon,
  ClockIcon,
  UsersIcon,
  CopyIcon,
  PencilSimpleIcon,
  CheckIcon,
  XIcon,
  ProhibitIcon,
  ArrowCounterClockwiseIcon,
} from "@/components/icons";
import { toast } from "sonner";
import { MemberAvatar } from "@/components/ui/member-avatar";
import type { Branch } from "@/types/database";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { formatDate } from "@/lib/date";

interface TeamMember {
  id: string;
  user_id: string;
  role: string;
  position_id: string | null;
  branch_id: string | null;
  name?: string | null;
  email: string;
  default_hourly_rate: number | null;
  cost_rate: number | null;
  created_at: string;
  // Migration 220 — set = blocked from logging in, tenant_users row stays in
  // place so their name keeps resolving on assigned leads/activity/notes,
  // unlike "Remove from Team" (a hard delete).
  suspended_at: string | null;
}

interface Invite {
  id: string;
  email: string;
  role: string;
  position_id: string | null;
  token: string;
  expires_at: string;
  created_at: string;
}

interface Position {
  id: string;
  name: string;
  base_tier: "owner" | "admin" | "member";
  is_system: boolean;
}

interface TeamManagementProps {
  role: string;
  tenantId: string;
  userId: string;
  industryId?: string;
  maxBranches?: number;
}

const roleColors: Record<string, string> = {
  owner: "bg-amber-100 text-amber-800",
  admin: "bg-blue-100 text-blue-800",
  counselor: "bg-purple-100 text-purple-800",
  viewer: "bg-gray-100 text-gray-800",
};

export function TeamManagement({ role, userId, industryId, maxBranches = 1 }: TeamManagementProps) {
  const { confirm, confirmDialog } = useConfirm();
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [loading, setLoading] = useState(true);

  const [inviteEmail, setInviteEmail] = useState("");
  const [invitePositionId, setInvitePositionId] = useState("");
  const [inviting, setInviting] = useState(false);

  // Rate editing state (IT agency only)
  const [editingRateFor, setEditingRateFor] = useState<string | null>(null);
  const [rateInput, setRateInput] = useState("");
  const [savingRate, setSavingRate] = useState(false);

  // Cost rate editing state (IT agency, admin-only — staff-cost info, not just billing)
  const [editingCostRateFor, setEditingCostRateFor] = useState<string | null>(null);
  const [costRateInput, setCostRateInput] = useState("");
  const [savingCostRate, setSavingCostRate] = useState(false);

  // Position editing state
  const [editingPositionFor, setEditingPositionFor] = useState<string | null>(null);
  const [savingPosition, setSavingPosition] = useState(false);

  // Branch editing state
  const [editingBranchFor, setEditingBranchFor] = useState<string | null>(null);
  const [savingBranch, setSavingBranch] = useState(false);

  const showBranches = maxBranches > 1;

  const isAdmin = role === "owner" || role === "admin";
  const showRates = industryId === "it_agency";

  // Build position map for lookups
  const positionMap = new Map(positions.map((p) => [p.id, p]));
  const assignablePositions = positions.filter((p) => p.base_tier !== "owner");

  // Build branch map for lookups
  const branchMap = new Map(branches.map((b) => [b.id, b.name]));

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const [membersRes, invitesRes, positionsRes, branchesRes] = await Promise.all([
        fetch("/api/v1/team"),
        isAdmin ? fetch("/api/v1/invites") : Promise.resolve(null),
        fetch("/api/v1/positions"),
        showBranches ? fetch("/api/v1/branches") : Promise.resolve(null),
      ]);

      if (membersRes.ok) {
        const membersJson = await membersRes.json();
        setMembers(membersJson.data || []);
      }

      if (invitesRes?.ok) {
        const invitesJson = await invitesRes.json();
        setInvites(invitesJson.data || []);
      }

      if (positionsRes.ok) {
        const posJson = await positionsRes.json();
        setPositions(posJson.data || []);
      }

      if (branchesRes?.ok) {
        const branchJson = await branchesRes.json();
        setBranches(branchJson.data || []);
      }
    } catch {
      toast.error("Couldn't load team data. Try again.");
    } finally {
      setLoading(false);
    }
  }, [isAdmin, showBranches]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  async function handleInvite() {
    if (!inviteEmail.trim() || !invitePositionId) return;
    setInviting(true);
    try {
      const res = await fetch("/api/v1/invites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: inviteEmail.trim(), position_id: invitePositionId }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error?.message || "Couldn't send invite. Try again.");
      }

      toast.success(`Invite sent to ${inviteEmail.trim()}`);
      setInviteEmail("");
      fetchData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't send invite. Try again.");
    } finally {
      setInviting(false);
    }
  }

  async function savePosition(memberUserId: string, positionId: string) {
    setSavingPosition(true);
    try {
      const res = await fetch("/api/v1/team", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: memberUserId, position_id: positionId }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error?.message || "Couldn't update position. Try again.");
      }
      const json = await res.json();
      setMembers((prev) =>
        prev.map((m) =>
          m.user_id === memberUserId
            ? { ...m, position_id: positionId, role: json.data?.role ?? m.role }
            : m
        )
      );
      toast.success("Role updated");
      setEditingPositionFor(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't update position. Try again.");
    } finally {
      setSavingPosition(false);
    }
  }

  async function saveBranch(memberUserId: string, branchId: string | null) {
    setSavingBranch(true);
    try {
      const res = await fetch("/api/v1/team", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: memberUserId, branch_id: branchId }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error?.message || "Couldn't update branch. Try again.");
      }
      setMembers((prev) =>
        prev.map((m) => (m.user_id === memberUserId ? { ...m, branch_id: branchId } : m)),
      );
      toast.success("Branch updated");
      setEditingBranchFor(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't update branch. Try again.");
    } finally {
      setSavingBranch(false);
    }
  }

  async function revokeInvite(inviteId: string) {
    try {
      const res = await fetch(`/api/v1/invites/${inviteId}`, { method: "DELETE" });
      if (!res.ok) throw new Error();
      toast.success("Invite revoked");
      setInvites((prev) => prev.filter((i) => i.id !== inviteId));
    } catch {
      toast.error("Couldn't revoke invite. Try again.");
    }
  }

  async function removeMember(memberUserId: string) {
    if (!(await confirm({ title: "Remove this member from the team?", confirmLabel: "Remove" }))) return;
    try {
      const res = await fetch("/api/v1/team", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: memberUserId }),
      });
      if (!res.ok) throw new Error();
      toast.success("Member removed");
      setMembers((prev) => prev.filter((m) => m.user_id !== memberUserId));
    } catch {
      toast.error("Couldn't remove member. Try again.");
    }
  }

  // Unlike removeMember, this NEVER filters the member out of `members` — the
  // whole point is to keep their tenant_users row (and therefore their name,
  // resolved live off this same roster everywhere else in the app) intact.
  async function suspendMember(memberUserId: string) {
    if (!(await confirm({ title: "Suspend this member?", description: "They will be blocked from logging in, but their name stays visible on leads assigned to them.", confirmLabel: "Suspend" }))) return;
    try {
      const res = await fetch("/api/v1/team", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: memberUserId, suspend: true }),
      });
      if (!res.ok) throw new Error();
      const { data } = await res.json();
      toast.success("Member suspended");
      setMembers((prev) =>
        prev.map((m) => (m.user_id === memberUserId ? { ...m, suspended_at: data.suspended_at } : m))
      );
    } catch {
      toast.error("Couldn't suspend member. Try again.");
    }
  }

  async function unsuspendMember(memberUserId: string) {
    try {
      const res = await fetch("/api/v1/team", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: memberUserId, suspend: false }),
      });
      if (!res.ok) throw new Error();
      toast.success("Member unsuspended");
      setMembers((prev) =>
        prev.map((m) => (m.user_id === memberUserId ? { ...m, suspended_at: null } : m))
      );
    } catch {
      toast.error("Couldn't unsuspend member. Try again.");
    }
  }

  function startEditingRate(member: TeamMember) {
    setEditingRateFor(member.user_id);
    setRateInput(member.default_hourly_rate != null ? String(member.default_hourly_rate) : "");
  }

  async function saveRate(memberUserId: string) {
    setSavingRate(true);
    try {
      const rate = rateInput.trim() === "" ? null : parseFloat(rateInput);
      const res = await fetch("/api/v1/team", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: memberUserId, default_hourly_rate: rate }),
      });
      if (!res.ok) throw new Error("Couldn't update rate. Try again.");
      setMembers((prev) =>
        prev.map((m) =>
          m.user_id === memberUserId ? { ...m, default_hourly_rate: rate } : m
        )
      );
      toast.success("Rate updated");
      setEditingRateFor(null);
    } catch {
      toast.error("Couldn't update rate. Try again.");
    } finally {
      setSavingRate(false);
    }
  }

  function startEditingCostRate(member: TeamMember) {
    setEditingCostRateFor(member.user_id);
    setCostRateInput(member.cost_rate != null ? String(member.cost_rate) : "");
  }

  async function saveCostRate(memberUserId: string) {
    setSavingCostRate(true);
    try {
      const rate = costRateInput.trim() === "" ? null : parseFloat(costRateInput);
      const res = await fetch("/api/v1/team", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: memberUserId, cost_rate: rate }),
      });
      if (!res.ok) throw new Error("Couldn't update cost rate. Try again.");
      setMembers((prev) =>
        prev.map((m) =>
          m.user_id === memberUserId ? { ...m, cost_rate: rate } : m
        )
      );
      toast.success("Cost rate updated");
      setEditingCostRateFor(null);
    } catch {
      toast.error("Couldn't update cost rate. Try again.");
    } finally {
      setSavingCostRate(false);
    }
  }

  function copyInviteLink(token: string) {
    const link = `${window.location.origin}/register?token=${token}`;
    navigator.clipboard.writeText(link);
    toast.success("Invite link copied");
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <p className="text-sm text-muted-foreground">Loading team...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Team Members */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <UsersIcon className="h-5 w-5" />
            Team Members
          </CardTitle>
          <CardDescription>
            {members.length} member{members.length !== 1 ? "s" : ""}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            {members.map((member) => (
              <div
                key={member.id}
                className={`flex items-center justify-between py-2 border-b last:border-0 ${member.suspended_at ? "opacity-60" : ""}`}
              >
                <div className="flex items-center gap-3">
                  <MemberAvatar userId={member.user_id} name={member.name || member.email} size={32} />
                  <div>
                    <p className="text-sm font-medium flex items-center gap-2">
                      {member.name || member.email}
                      {member.suspended_at && (
                        <Badge variant="destructive" className="text-[10px] px-1.5 py-0">
                          Suspended
                        </Badge>
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Joined {formatDate(member.created_at)}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap justify-end">
                  {/* Hourly rate — IT agency only */}
                  {showRates && (
                    editingRateFor === member.user_id ? (
                      <div className="flex items-center gap-1">
                        <div className="relative">
                          <span className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground text-xs pointer-events-none">$</span>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={rateInput}
                            onChange={(e) => setRateInput(e.target.value)}
                            placeholder="0.00"
                            className="h-7 w-24 rounded border px-2 pl-5 text-xs"
                            autoFocus
                            onKeyDown={(e) => {
                              if (e.key === "Enter") saveRate(member.user_id);
                              if (e.key === "Escape") setEditingRateFor(null);
                            }}
                          />
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          onClick={() => saveRate(member.user_id)}
                          disabled={savingRate}
                        >
                          <CheckIcon className="h-3.5 w-3.5 text-green-600" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          onClick={() => setEditingRateFor(null)}
                          disabled={savingRate}
                        >
                          <XIcon className="h-3.5 w-3.5 text-muted-foreground" />
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1">
                        <span className="text-xs text-muted-foreground">
                          {member.default_hourly_rate != null
                            ? `$${member.default_hourly_rate}/hr`
                            : "No rate"}
                        </span>
                        {isAdmin && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6"
                            onClick={() => startEditingRate(member)}
                            title="Edit hourly rate"
                          >
                            <PencilSimpleIcon className="h-3 w-3 text-muted-foreground" />
                          </Button>
                        )}
                      </div>
                    )
                  )}
                  {/* Cost rate — IT agency, admin-only (staff-cost info, unlike the billing rate above) */}
                  {showRates && isAdmin && (
                    editingCostRateFor === member.user_id ? (
                      <div className="flex items-center gap-1">
                        <div className="relative">
                          <span className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground text-xs pointer-events-none">$</span>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={costRateInput}
                            onChange={(e) => setCostRateInput(e.target.value)}
                            placeholder="0.00"
                            className="h-7 w-24 rounded border px-2 pl-5 text-xs"
                            autoFocus
                            onKeyDown={(e) => {
                              if (e.key === "Enter") saveCostRate(member.user_id);
                              if (e.key === "Escape") setEditingCostRateFor(null);
                            }}
                          />
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          onClick={() => saveCostRate(member.user_id)}
                          disabled={savingCostRate}
                        >
                          <CheckIcon className="h-3.5 w-3.5 text-green-600" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          onClick={() => setEditingCostRateFor(null)}
                          disabled={savingCostRate}
                        >
                          <XIcon className="h-3.5 w-3.5 text-muted-foreground" />
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1">
                        <span className="text-xs text-muted-foreground" title="Cost rate">
                          {member.cost_rate != null
                            ? `$${member.cost_rate}/hr cost`
                            : "No cost rate"}
                        </span>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() => startEditingCostRate(member)}
                          title="Edit cost rate"
                        >
                          <PencilSimpleIcon className="h-3 w-3 text-muted-foreground" />
                        </Button>
                      </div>
                    )
                  )}
                  {/* Position badge + inline editor */}
                  {isAdmin && member.role !== "owner" && editingPositionFor === member.user_id ? (
                    <div className="flex items-center gap-1">
                      <Select
                        defaultValue={member.position_id ?? ""}
                        onValueChange={(v) => {
                          savePosition(member.user_id, v);
                        }}
                        disabled={savingPosition}
                      >
                        <SelectTrigger className="h-7 w-36 text-xs">
                          <SelectValue placeholder="Pick role" />
                        </SelectTrigger>
                        <SelectContent>
                          {assignablePositions.map((p) => (
                            <SelectItem key={p.id} value={p.id}>
                              {p.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        onClick={() => setEditingPositionFor(null)}
                      >
                        <XIcon className="h-3.5 w-3.5 text-muted-foreground" />
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1">
                      <Badge variant="secondary" className={roleColors[member.role] || ""}>
                        {member.position_id
                          ? (positionMap.get(member.position_id)?.name ?? member.role)
                          : member.role}
                      </Badge>
                      {isAdmin && member.role !== "owner" && assignablePositions.length > 0 && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() => setEditingPositionFor(member.user_id)}
                          title="Change role"
                        >
                          <PencilSimpleIcon className="h-3 w-3 text-muted-foreground" />
                        </Button>
                      )}
                    </div>
                  )}
                  {/* Branch picker — Enterprise only */}
                  {showBranches && isAdmin && member.role !== "owner" && (
                    editingBranchFor === member.user_id ? (
                      <div className="flex items-center gap-1">
                        <Select
                          defaultValue={member.branch_id ?? "__none__"}
                          onValueChange={(v) => {
                            saveBranch(member.user_id, v === "__none__" ? null : v);
                          }}
                          disabled={savingBranch}
                        >
                          <SelectTrigger className="h-7 w-36 text-xs">
                            <SelectValue placeholder="No branch" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__none__">No branch</SelectItem>
                            {branches.map((b) => (
                              <SelectItem key={b.id} value={b.id}>
                                {b.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          onClick={() => setEditingBranchFor(null)}
                        >
                          <XIcon className="h-3.5 w-3.5 text-muted-foreground" />
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1">
                        <span className="text-xs text-muted-foreground">
                          {member.branch_id ? (branchMap.get(member.branch_id) ?? "—") : "No branch"}
                        </span>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() => setEditingBranchFor(member.user_id)}
                          title="Change branch"
                        >
                          <PencilSimpleIcon className="h-3 w-3 text-muted-foreground" />
                        </Button>
                      </div>
                    )
                  )}
                  {isAdmin && member.user_id !== userId && member.role !== "owner" && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-muted-foreground hover:text-foreground"
                      onClick={() =>
                        member.suspended_at ? unsuspendMember(member.user_id) : suspendMember(member.user_id)
                      }
                      title={member.suspended_at ? "Unsuspend — restore login access" : "Suspend — block login, keep their name on leads"}
                    >
                      {member.suspended_at ? <ArrowCounterClockwiseIcon className="h-4 w-4" /> : <ProhibitIcon className="h-4 w-4" />}
                    </Button>
                  )}
                  {isAdmin && member.user_id !== userId && member.role !== "owner" && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-muted-foreground hover:text-destructive"
                      onClick={() => removeMember(member.user_id)}
                    >
                      <TrashIcon className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Invite Section — Admin Only */}
      {isAdmin && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <UserPlusIcon className="h-5 w-5" />
              Invite New Member
            </CardTitle>
            <CardDescription>
              Send an invitation to join your team
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-col sm:flex-row gap-3">
              <Input
                type="email"
                placeholder="Email address"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                className="flex-1"
              />
              <Select value={invitePositionId} onValueChange={setInvitePositionId}>
                <SelectTrigger className="w-full sm:w-[160px]">
                  <SelectValue placeholder="Role" />
                </SelectTrigger>
                <SelectContent>
                  {assignablePositions.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button onClick={handleInvite} disabled={inviting || !inviteEmail.trim() || !invitePositionId}>
                <UserPlusIcon className="h-4 w-4 mr-2" />
                {inviting ? "Sending..." : "Invite"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Pending Invites — Admin Only */}
      {isAdmin && invites.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <ClockIcon className="h-5 w-5" />
              Pending Invites
            </CardTitle>
            <CardDescription>
              {invites.length} pending invitation{invites.length !== 1 ? "s" : ""}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {invites.map((invite) => (
                <div
                  key={invite.id}
                  className="flex items-center justify-between py-2 border-b last:border-0"
                >
                  <div>
                    <p className="text-sm font-medium">{invite.email}</p>
                    <p className="text-xs text-muted-foreground">
                      Expires {formatDate(invite.expires_at)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="secondary" className={roleColors[invite.role] || ""}>
                      {invite.position_id
                        ? (positionMap.get(invite.position_id)?.name ?? invite.role)
                        : invite.role}
                    </Badge>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      onClick={() => copyInviteLink(invite.token)}
                      title="Copy invite link"
                    >
                      <CopyIcon className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-muted-foreground hover:text-destructive"
                      onClick={() => revokeInvite(invite.id)}
                    >
                      <TrashIcon className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
      {confirmDialog}
    </div>
  );
}
