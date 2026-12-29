"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Plus, Search, ShieldOff, Users } from "lucide-react";
import { useOS } from "@/context/OSContext";
import { agencyApiFetch, newIdempotencyKey } from "@/lib/agency-client";
import { AGENCY_DEMO_STATE } from "@/lib/agency-demo-data";
import { isAgencyCrmEnabled } from "@/lib/agency-feature";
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
import type { AgencyContact } from "@/types";

export default function AgencyContactsPage() {
  const { isDemo, showToast } = useOS();
  const [contacts, setContacts] = useState<AgencyContact[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [modalOpen, setModalOpen] = useState(false);

  const [fullName, setFullName] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [roleTitle, setRoleTitle] = useState("");
  const [email, setEmail] = useState("");
  const [phoneE164, setPhoneE164] = useState("");
  const [preferredChannel, setPreferredChannel] = useState<NonNullable<AgencyContact["preferredChannel"]>>("whatsapp");
  const [isDecisionMaker, setIsDecisionMaker] = useState(false);
  const [doNotContact, setDoNotContact] = useState(false);
  const [notes, setNotes] = useState("");

  const load = useCallback(async () => {
    if (!isAgencyCrmEnabled()) {
      setLoading(false);
      return;
    }
    if (isDemo) {
      setContacts(AGENCY_DEMO_STATE.contacts);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: "100" });
      if (search.trim()) qs.set("search", search.trim());
      const res = await agencyApiFetch<{ contacts: AgencyContact[] }>(
        `/api/agency/contacts?${qs.toString()}`
      );
      setContacts(res.contacts);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to load contacts", "error");
    } finally {
      setLoading(false);
    }
  }, [isDemo, search, showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim()) return;
    if (isDemo) {
      setContacts((prev) => [
        {
          id: `demo_cnt_${Date.now()}`,
          userId: "demo",
          fullName: fullName.trim(),
          companyName: companyName.trim() || undefined,
          roleTitle: roleTitle.trim() || undefined,
          isDecisionMaker,
          email: email.trim() || undefined,
          emailLower: email.trim().toLowerCase() || undefined,
          phoneE164: phoneE164.trim() || undefined,
          preferredChannel,
          doNotContact,
          opportunityIds: [],
          notes: notes.trim() || undefined,
          createdBy: "user",
          version: 1,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        ...prev,
      ]);
      setModalOpen(false);
      setFullName("");
      showToast("Contact added (Demo Mode)", "success");
      return;
    }

    try {
      await agencyApiFetch("/api/agency/contacts", {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey("cnt") },
        body: JSON.stringify({
          fullName: fullName.trim(),
          companyName: companyName.trim() || undefined,
          roleTitle: roleTitle.trim() || undefined,
          email: email.trim() || undefined,
          phoneE164: phoneE164.trim() || undefined,
          preferredChannel,
          isDecisionMaker,
          doNotContact,
          notes: notes.trim() || undefined,
        }),
      });
      setModalOpen(false);
      setFullName("");
      setCompanyName("");
      setRoleTitle("");
      setEmail("");
      setPhoneE164("");
      setNotes("");
      setDoNotContact(false);
      showToast("Contact created", "success");
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to create contact", "error");
    }
  };

  const toggleDnc = async (c: AgencyContact) => {
    const nextDnc = c.doNotContact !== false ? false : true;
    if (isDemo) {
      setContacts((prev) =>
        prev.map((row) => (row.id === c.id ? { ...row, doNotContact: nextDnc } : row))
      );
      return;
    }
    try {
      await agencyApiFetch(`/api/agency/contacts/${c.id}`, {
        method: "PATCH",
        headers: { "Idempotency-Key": newIdempotencyKey("dnc") },
        body: JSON.stringify({
          expectedVersion: c.version,
          doNotContact: nextDnc,
          ...(nextDnc ? { doNotContactReason: "Marked DNC by owner" } : { doNotContactReason: null }),
        }),
      });
      showToast(nextDnc ? "Contact marked Do Not Contact" : "Outreach allowed for contact", "success");
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to update DNC flag", "error");
    }
  };

  const filtered = isDemo
    ? contacts.filter(
        (c) =>
          !search.trim() ||
          `${c.fullName} ${c.companyName || ""} ${c.email || ""}`
            .toLowerCase()
            .includes(search.toLowerCase())
      )
    : contacts;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-[var(--accent)]">
            <Link href="/agency" className="hover:underline">Agency Hub</Link> / Contacts
          </p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-semibold tracking-tight">Contacts</h1>
          <p className="text-sm text-[var(--text-secondary)] mt-0.5">
            Decision-makers and stakeholders. Missing consent fails closed as Do Not Contact.
          </p>
        </div>
        <Button size="sm" onClick={() => setModalOpen(true)}>
          <Plus className="h-4 w-4" /> New Contact
        </Button>
      </div>

      <div className="relative max-w-md">
        <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search name, company, email, phone..."
          className="pl-8 h-9 text-xs"
        />
      </div>

      {loading ? (
        <p className="text-xs text-[var(--text-muted)]">Loading contacts...</p>
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<Users className="h-5 w-5" />}
          title="No contacts yet"
          description="Add decision-makers to link outreach approvals safely."
        />
      ) : (
        <Card className="divide-y divide-[var(--border)] overflow-hidden">
          {filtered.map((c) => {
            const restricted = c.doNotContact !== false;
            return (
              <div
                key={c.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold">{c.fullName}</span>
                    {c.isDecisionMaker && <Badge tone="accent">Decision Maker</Badge>}
                    <Badge tone={restricted ? "danger" : "success"}>
                      {restricted ? (
                        <span className="inline-flex items-center gap-1">
                          <ShieldOff className="h-3 w-3" /> Do Not Contact
                        </span>
                      ) : (
                        "OK to contact"
                      )}
                    </Badge>
                  </div>
                  <p className="text-[var(--text-secondary)] mt-0.5">
                    {[c.roleTitle, c.companyName, c.email, c.phoneE164].filter(Boolean).join(" · ") || "No contact details"}
                  </p>
                </div>
                <Button
                  size="xs"
                  variant={restricted ? "outline" : "danger"}
                  onClick={() => void toggleDnc(c)}
                >
                  {restricted ? "Allow Outreach" : "Mark DNC"}
                </Button>
              </div>
            );
          })}
        </Card>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="New Contact">
        <form onSubmit={handleCreate} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1">Full Name *</label>
              <Input value={fullName} onChange={(e) => setFullName(e.target.value)} required />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Company</label>
              <Input value={companyName} onChange={(e) => setCompanyName(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Role / Title</label>
              <Input value={roleTitle} onChange={(e) => setRoleTitle(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Preferred Channel</label>
              <Select
                value={preferredChannel}
                onChange={(e) => setPreferredChannel(e.target.value as typeof preferredChannel)}
              >
                <option value="whatsapp">WhatsApp</option>
                <option value="email">Email</option>
                <option value="phone">Phone</option>
                <option value="linkedin">LinkedIn</option>
                <option value="meeting">Meeting</option>
              </Select>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Email</label>
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Phone (E.164)</label>
              <Input value={phoneE164} onChange={(e) => setPhoneE164(e.target.value)} placeholder="+234803..." />
            </div>
          </div>
          <div className="flex flex-wrap gap-4 text-xs pt-1">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={isDecisionMaker}
                onChange={(e) => setIsDecisionMaker(e.target.checked)}
              />
              Decision Maker
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={doNotContact}
                onChange={(e) => setDoNotContact(e.target.checked)}
              />
              Do Not Contact (block outreach)
            </label>
          </div>
          <Textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional notes..."
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm">Create Contact</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

