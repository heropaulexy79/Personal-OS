"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { addDays, format } from "date-fns";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  Handshake,
  Link2,
  Plus,
  RefreshCw,
  Search,
  Target,
  Trash2,
  User,
  XCircle,
} from "lucide-react";
import { useOS } from "@/context/OSContext";
import { daysFromNowISO, formatFriendlyDate, todayISO } from "@/lib/utils";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Modal,
  Select,
  Textarea,
} from "@/components/ui/primitives";
import type { Commitment, CommitmentChannel, CommitmentStatus } from "@/types";

type StatusTab = "all" | "open" | "due_soon" | "kept" | "renegotiated" | "missed" | "cancelled";

export default function CommitmentsPage() {
  const { data, createCommitment, updateCommitment, deleteCommitment, showToast } = useOS();
  const commitments = useMemo(() => data.commitments || [], [data.commitments]);

  const tz = data.preferences.timezone;
  const today = todayISO(tz);
  const dueSoonLimit = daysFromNowISO(3, tz);

  const [tab, setTab] = useState<StatusTab>("open");
  const [searchPerson, setSearchPerson] = useState("");
  const [dateFilter, setDateFilter] = useState("");

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Commitment | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [promisedTo, setPromisedTo] = useState("");
  const [channel, setChannel] = useState<CommitmentChannel>("web");
  const [dueDate, setDueDate] = useState(today);
  const [status, setStatus] = useState<CommitmentStatus>("open");
  const [linkedTaskId, setLinkedTaskId] = useState("");
  const [linkedGoalId, setLinkedGoalId] = useState("");

  const openCreateModal = () => {
    setEditing(null);
    setTitle("");
    setDescription("");
    setPromisedTo("");
    setChannel("web");
    setDueDate(today);
    setStatus("open");
    setLinkedTaskId("");
    setLinkedGoalId("");
    setModalOpen(true);
  };

  const openEditModal = (c: Commitment) => {
    setEditing(c);
    setTitle(c.title);
    setDescription(c.description || "");
    setPromisedTo(c.promisedTo);
    setChannel(c.channel || "web");
    setDueDate(c.dueDate || "");
    setStatus(c.status);
    setLinkedTaskId(c.linkedTaskId || "");
    setLinkedGoalId(c.linkedGoalId || "");
    setModalOpen(true);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !promisedTo.trim()) return;

    const payload = {
      title: title.trim(),
      description: description.trim() || undefined,
      promisedTo: promisedTo.trim(),
      channel,
      dueDate: dueDate || undefined,
      status,
      linkedTaskId: linkedTaskId || undefined,
      linkedGoalId: linkedGoalId || undefined,
    };

    if (editing) {
      updateCommitment(editing.id, payload);
      showToast("Commitment updated", "success");
    } else {
      createCommitment(payload);
    }
    setModalOpen(false);
  };

  const stats = useMemo(() => {
    const open = commitments.filter((c) => c.status === "open").length;
    const dueSoon = commitments.filter(
      (c) =>
        (c.status === "open" || c.status === "renegotiated") &&
        Boolean(c.dueDate) &&
        (c.dueDate as string) >= today &&
        (c.dueDate as string) <= dueSoonLimit
    ).length;
    const kept = commitments.filter((c) => c.status === "kept").length;
    const missed = commitments.filter((c) => c.status === "missed").length;
    return { open, dueSoon, kept, missed };
  }, [commitments, today, dueSoonLimit]);

  const filtered = useMemo(() => {
    return commitments
      .filter((c) => {
        if (tab === "due_soon") {
          if (
            (c.status !== "open" && c.status !== "renegotiated") ||
            !c.dueDate ||
            c.dueDate < today ||
            c.dueDate > dueSoonLimit
          ) {
            return false;
          }
        } else if (tab !== "all" && c.status !== tab) {
          return false;
        }

        if (dateFilter && c.dueDate !== dateFilter) return false;
        if (searchPerson.trim()) {
          const q = searchPerson.toLowerCase();
          const hay = `${c.promisedTo} ${c.title} ${c.description || ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (a.dueDate || "9999-12-31").localeCompare(b.dueDate || "9999-12-31"));
  }, [commitments, tab, dateFilter, searchPerson, today, dueSoonLimit]);

  const statusTone = (st: CommitmentStatus) => {
    if (st === "kept") return "success" as const;
    if (st === "missed") return "danger" as const;
    if (st === "renegotiated") return "warning" as const;
    if (st === "open") return "accent" as const;
    return "neutral" as const;
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-[var(--accent)]">
            Promises & Accountability
          </p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-semibold tracking-tight">
            Commitments
          </h1>
          <p className="text-sm text-[var(--text-secondary)] mt-0.5">
            Track responsibilities and promises made to people, organisations, and yourself.
          </p>
        </div>
        <Button onClick={openCreateModal}>
          <Plus className="h-4 w-4" />
          New Commitment
        </Button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Open</span>
            <Handshake className="h-4 w-4 text-[var(--accent)]" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums">{stats.open}</p>
        </Card>
        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Due Soon (3d)</span>
            <Clock className="h-4 w-4 text-[var(--warning)]" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums">{stats.dueSoon}</p>
        </Card>
        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Kept</span>
            <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums">{stats.kept}</p>
        </Card>
        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Missed</span>
            <AlertCircle className="h-4 w-4 text-[var(--danger)]" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums">{stats.missed}</p>
        </Card>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1 overflow-x-auto">
          {(
            [
              ["open", "Open"],
              ["due_soon", "Due Soon"],
              ["renegotiated", "Renegotiated"],
              ["kept", "Kept"],
              ["missed", "Missed"],
              ["cancelled", "Cancelled"],
              ["all", "All"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setTab(key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer ${
                tab === key
                  ? "bg-[var(--accent)] text-white"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 flex-1 sm:flex-initial">
          <div className="relative flex-1 sm:w-56">
            <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              value={searchPerson}
              onChange={(e) => setSearchPerson(e.target.value)}
              placeholder="Filter by person, org, or title..."
              className="h-9 pl-8 text-xs"
            />
          </div>
          <Input
            type="date"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            className="h-9 w-36 text-xs"
            title="Filter by due date"
          />
          {dateFilter && (
            <Button size="xs" variant="ghost" onClick={() => setDateFilter("")}>
              Clear
            </Button>
          )}
        </div>
      </div>

      {/* Commitments List */}
      {filtered.length === 0 ? (
        <EmptyState
          icon={<Handshake className="h-5 w-5" />}
          title="No commitments match this filter"
          description="Record promises made to clients, colleagues, or yourself—optionally linking them to existing tasks or goals."
          action={<Button onClick={openCreateModal}>Record Commitment</Button>}
        />
      ) : (
        <div className="space-y-3">
          {filtered.map((c) => {
            const linkedTask = c.linkedTaskId
              ? data.tasks.find((t) => t.id === c.linkedTaskId)
              : undefined;
            const linkedGoal = c.linkedGoalId
              ? data.goals.find((g) => g.id === c.linkedGoalId)
              : undefined;
            const isOverdue =
              (c.status === "open" || c.status === "renegotiated") &&
              Boolean(c.dueDate) &&
              (c.dueDate as string) < today;

            return (
              <Card key={c.id} className="p-4 sm:p-5">
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={statusTone(c.status)}>{c.status}</Badge>
                      <Badge tone="neutral">
                        <User className="h-3 w-3" />
                        {c.promisedTo}
                      </Badge>
                      {c.channel && <Badge tone="neutral">{c.channel}</Badge>}
                      {c.source === "ayo" && <Badge tone="accent">Recorded by Ayo</Badge>}
                      {isOverdue && <Badge tone="danger">Past Due</Badge>}
                    </div>

                    <h3 className="text-base font-semibold tracking-tight">{c.title}</h3>
                    {c.description && (
                      <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                        {c.description}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-muted)] pt-1">
                      <span>Committed {formatFriendlyDate(c.createdAt.slice(0, 10))}</span>
                      {c.dueDate && (
                        <>
                          <span>·</span>
                          <span className={isOverdue ? "text-[var(--danger)] font-medium" : ""}>
                            Due {formatFriendlyDate(c.dueDate)}
                          </span>
                        </>
                      )}
                      {c.resolvedAt && (
                        <>
                          <span>·</span>
                          <span className="text-[var(--success)]">
                            Resolved {formatFriendlyDate(c.resolvedAt.slice(0, 10))}
                          </span>
                        </>
                      )}
                    </div>

                    {(linkedTask || linkedGoal) && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {linkedTask && (
                          <Link
                            href="/tasks"
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          >
                            <Link2 className="h-3 w-3 text-[var(--accent)]" />
                            Task: {linkedTask.title}
                          </Link>
                        )}
                        {linkedGoal && (
                          <Link
                            href={`/goals/${linkedGoal.id}`}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          >
                            <Target className="h-3 w-3 text-[var(--accent)]" />
                            Goal: {linkedGoal.title}
                          </Link>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Quick Actions */}
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {c.status !== "kept" && (
                      <Button
                        size="xs"
                        variant="primary"
                        onClick={() => {
                          updateCommitment(c.id, { status: "kept" });
                          showToast("Commitment marked as kept", "success");
                        }}
                      >
                        <Check className="h-3 w-3" />
                        Kept
                      </Button>
                    )}
                    {c.status === "open" && (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          updateCommitment(c.id, { status: "renegotiated" });
                          showToast("Commitment marked as renegotiated");
                        }}
                      >
                        <RefreshCw className="h-3 w-3" />
                        Renegotiate
                      </Button>
                    )}
                    {(c.status === "open" || c.status === "renegotiated") && (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          updateCommitment(c.id, { status: "missed" });
                          showToast("Commitment marked as missed");
                        }}
                      >
                        Missed
                      </Button>
                    )}
                    {c.status !== "cancelled" && c.status !== "kept" && (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          updateCommitment(c.id, { status: "cancelled" });
                          showToast("Commitment cancelled");
                        }}
                      >
                        <XCircle className="h-3 w-3" />
                        Cancel
                      </Button>
                    )}
                    {(c.status === "kept" || c.status === "cancelled" || c.status === "missed") && (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          updateCommitment(c.id, { status: "open" });
                          showToast("Commitment reopened");
                        }}
                      >
                        Reopen
                      </Button>
                    )}
                    <button
                      onClick={() => openEditModal(c)}
                      className="p-1.5 rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
                      title="Edit commitment"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => deleteCommitment(c.id)}
                      className="p-1.5 rounded-lg text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] cursor-pointer"
                      title="Delete commitment"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Create / Edit Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? "Edit Commitment" : "Record New Commitment"}
        description="Track a promise made to someone, an organisation, or yourself."
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Commitment
            </label>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Send Q4 proposal to Acme leadership"
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Promised To (Person / Organisation / Self)
              </label>
              <Input
                value={promisedTo}
                onChange={(e) => setPromisedTo(e.target.value)}
                placeholder="e.g. Sarah, Board, Self"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Due Date
              </label>
              <Input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Context / Notes (Optional)
            </label>
            <Textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Details, deliverables, or terms..."
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Channel
              </label>
              <Select
                value={channel}
                onChange={(e) => setChannel(e.target.value as CommitmentChannel)}
              >
                <option value="web">Web</option>
                <option value="meeting">Meeting</option>
                <option value="email">Email</option>
                <option value="telegram">Telegram</option>
                <option value="whatsapp">WhatsApp</option>
              </Select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Status
              </label>
              <Select
                value={status}
                onChange={(e) => setStatus(e.target.value as CommitmentStatus)}
              >
                <option value="open">Open</option>
                <option value="renegotiated">Renegotiated</option>
                <option value="kept">Kept</option>
                <option value="missed">Missed</option>
                <option value="cancelled">Cancelled</option>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Link to Existing Task (Optional)
              </label>
              <Select
                value={linkedTaskId}
                onChange={(e) => setLinkedTaskId(e.target.value)}
              >
                <option value="">None</option>
                {data.tasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Link to Existing Goal (Optional)
              </label>
              <Select
                value={linkedGoalId}
                onChange={(e) => setLinkedGoalId(e.target.value)}
              >
                <option value="">None</option>
                {data.goals.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
            <Button type="button" variant="ghost" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">{editing ? "Save Changes" : "Record Commitment"}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

