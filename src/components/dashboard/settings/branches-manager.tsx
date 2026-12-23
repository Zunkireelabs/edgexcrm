"use client";

import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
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
  GitBranchIcon,
  PlusIcon,
  TrashIcon,
  PencilSimpleIcon,
  CheckIcon,
  XIcon,
} from "@/components/icons";
import { toast } from "sonner";
import type { Branch } from "@/types/database";
import { useConfirm } from "@/components/ui/confirm-dialog";

interface TeamMemberLite {
  user_id: string;
  email: string;
  name?: string | null;
}

interface BranchesManagerProps {
  maxBranches: number;
}

export function BranchesManager({ maxBranches }: BranchesManagerProps) {
  const { confirm, confirmDialog } = useConfirm();
  const [branches, setBranches] = useState<Branch[]>([]);
  const [members, setMembers] = useState<TeamMemberLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [createName, setCreateName] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    try {
      const [branchRes, teamRes] = await Promise.all([
        fetch("/api/v1/branches"),
        fetch("/api/v1/team"),
      ]);
      if (branchRes.ok) {
        const d = await branchRes.json();
        setBranches(d.data ?? []);
      }
      if (teamRes.ok) {
        const d = await teamRes.json();
        setMembers(
          (d.data ?? []).map((m: { user_id: string; email: string; name?: string | null }) => ({
            user_id: m.user_id,
            email: m.email,
            name: m.name ?? null,
          })),
        );
      }
    } catch {
      toast.error("Couldn't load branches. Try again.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (maxBranches <= 1) return;
    fetchData();
  }, [fetchData, maxBranches]);

  if (maxBranches <= 1) return null;

  async function createBranch() {
    const name = createName.trim();
    if (!name) return;
    setCreating(true);
    try {
      const res = await fetch("/api/v1/branches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error?.message ?? "Couldn't create branch. Try again.");
      setBranches((prev) => [...prev, d.data]);
      setCreateName("");
      toast.success(
        (d.data as Branch).inbox_enabled
          ? `Branch "${name}" created`
          : `Branch "${name}" created with Inbox access off. Switch it on if this branch should use the Inbox.`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't create branch. Try again.");
    } finally {
      setCreating(false);
    }
  }

  async function renameBranch(id: string) {
    const name = editingName.trim();
    if (!name) return;
    setSavingEdit(true);
    try {
      const res = await fetch(`/api/v1/branches/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error?.message ?? "Couldn't rename branch. Try again.");
      setBranches((prev) =>
        prev.map((b) => (b.id === id ? { ...b, name: (d.data as Branch).name } : b)),
      );
      toast.success("Branch renamed");
      setEditingId(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't rename branch. Try again.");
    } finally {
      setSavingEdit(false);
    }
  }

  async function setManager(id: string, managerUserId: string | null) {
    try {
      const res = await fetch(`/api/v1/branches/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manager_user_id: managerUserId }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error?.message ?? "Couldn't set manager. Try again.");
      setBranches((prev) =>
        prev.map((b) => (b.id === id ? { ...b, manager_user_id: (d.data as Branch).manager_user_id } : b)),
      );
      toast.success("Manager updated");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't set manager. Try again.");
    }
  }

  async function setInboxEnabled(id: string, inboxEnabled: boolean) {
    try {
      const res = await fetch(`/api/v1/branches/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inbox_enabled: inboxEnabled }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error?.message ?? "Couldn't change Inbox access. Try again.");
      setBranches((prev) => prev.map((b) => (b.id === id ? { ...b, inbox_enabled: (d.data as Branch).inbox_enabled } : b)));
      toast.success(inboxEnabled ? "Inbox access on" : "Inbox access off");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't change Inbox access. Try again.");
    }
  }

  async function deleteBranch(id: string, name: string) {
    if (!(await confirm({ title: `Delete branch "${name}"?`, description: "Leads and users will become unrouted.", confirmLabel: "Delete" }))) return;
    setDeletingId(id);
    try {
      const res = await fetch(`/api/v1/branches/${id}`, { method: "DELETE" });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error?.message ?? "Couldn't delete branch. Try again.");
      setBranches((prev) => prev.filter((b) => b.id !== id));
      toast.success(`Branch "${name}" deleted`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't delete branch. Try again.");
    } finally {
      setDeletingId(null);
    }
  }

  if (loading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <GitBranchIcon className="h-5 w-5" />
            Branches
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">Loading…</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2">
          <GitBranchIcon className="h-5 w-5" />
          Branches
        </CardTitle>
        <CardDescription>
          Manage office branches and their managers. When Inbox access is off, only owners and admins from this branch can use the Inbox.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {branches.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No branches yet. Create your first branch below.
          </p>
        ) : (
          <div className="space-y-1">
            {branches.map((branch) => (
              <div
                key={branch.id}
                className="flex items-center gap-2 py-2 border-b last:border-0"
              >
                {editingId === branch.id ? (
                  <div className="flex items-center gap-1 flex-1">
                    <Input
                      className="h-7 text-sm flex-1"
                      value={editingName}
                      onChange={(e) => setEditingName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") renameBranch(branch.id);
                        if (e.key === "Escape") setEditingId(null);
                      }}
                      autoFocus
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      onClick={() => renameBranch(branch.id)}
                      disabled={savingEdit}
                    >
                      <CheckIcon className="h-3.5 w-3.5 text-green-600" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      onClick={() => setEditingId(null)}
                    >
                      <XIcon className="h-3.5 w-3.5 text-muted-foreground" />
                    </Button>
                  </div>
                ) : (
                  <>
                    <span className="text-sm font-medium flex-1">{branch.name}</span>
                    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      Inbox access
                      <Switch
                        checked={branch.inbox_enabled}
                        onCheckedChange={(v) => setInboxEnabled(branch.id, v)}
                        aria-label={`Inbox access for ${branch.name}`}
                      />
                    </label>
                    <Select
                      value={branch.manager_user_id ?? "__none__"}
                      onValueChange={(v) =>
                        setManager(branch.id, v === "__none__" ? null : v)
                      }
                    >
                      <SelectTrigger className="h-7 w-40 text-xs">
                        <SelectValue placeholder="No manager" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">No manager</SelectItem>
                        {members.map((m) => (
                          <SelectItem key={m.user_id} value={m.user_id}>
                            {m.name || m.email.split("@")[0]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      onClick={() => {
                        setEditingId(branch.id);
                        setEditingName(branch.name);
                      }}
                      title="Rename"
                    >
                      <PencilSimpleIcon className="h-3 w-3 text-muted-foreground" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-destructive"
                      onClick={() => deleteBranch(branch.id, branch.name)}
                      disabled={deletingId === branch.id}
                      title="Delete branch"
                    >
                      <TrashIcon className="h-3 w-3" />
                    </Button>
                  </>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center gap-2 pt-2 border-t">
          <Input
            placeholder="Branch name (e.g. KTM)"
            value={createName}
            onChange={(e) => setCreateName(e.target.value)}
            className="flex-1"
            onKeyDown={(e) => {
              if (e.key === "Enter") createBranch();
            }}
          />
          <Button
            onClick={createBranch}
            disabled={creating || !createName.trim()}
            size="sm"
          >
            <PlusIcon className="h-4 w-4 mr-1" />
            {creating ? "Creating…" : "Add Branch"}
          </Button>
        </div>
      </CardContent>
      {confirmDialog}
    </Card>
  );
}
