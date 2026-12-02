import crypto from "node:crypto";
import { getAdminDb, isFirebaseAdminConfigured } from "@/server/firebase-admin";

if (typeof window !== "undefined") {
  throw new Error("src/server/services/audit-service.ts must never be imported in browser code.");
}

export type AuditActor = "ayo" | "user" | "system";
export type AuditChannel = "telegram" | "whatsapp" | "cron" | "api" | "web";
export type AuditStatus = "success" | "denied" | "error";

export interface AuditLogInput {
  userId: string;
  actor: AuditActor;
  action: string;
  resourceType: string;
  resourceId?: string;
  requestId: string;
  channel: AuditChannel;
  status: AuditStatus;
  summary: string;
  timestamp?: string;
}

export interface AuditLogRecord {
  id: string;
  userId: string;
  actor: AuditActor;
  action: string;
  resourceType: string;
  resourceId?: string;
  requestId: string;
  channel: AuditChannel;
  status: AuditStatus;
  summary: string;
  timestamp: string;
}

const SENSITIVE_PATTERNS: RegExp[] = [
  /bearer\s+[a-z0-9._~+/=-]+/gi,
  /(?:api[_-]?key|signing[_-]?secret|password|private[_-]?key|token|authorization)\s*[:=]\s*\S+/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /gsk_[a-zA-Z0-9_-]{10,}/g,
];

const MAX_SUMMARY_LENGTH = 280;

export function sanitizeAuditSummary(raw: string): string {
  let clean = raw.replace(/\r?\n/g, " ").trim();
  for (const pattern of SENSITIVE_PATTERNS) {
    clean = clean.replace(pattern, "[REDACTED]");
  }
  if (clean.length > MAX_SUMMARY_LENGTH) {
    return `${clean.slice(0, MAX_SUMMARY_LENGTH - 1)}…`;
  }
  return clean;
}

export interface AuditWriter {
  write(record: AuditLogRecord): Promise<void>;
}

const defaultFirestoreAuditWriter: AuditWriter = {
  async write(record: AuditLogRecord): Promise<void> {
    if (!isFirebaseAdminConfigured()) return;
    const db = getAdminDb();
    const payload: Record<string, unknown> = {
      id: record.id,
      userId: record.userId,
      actor: record.actor,
      action: record.action,
      resourceType: record.resourceType,
      requestId: record.requestId,
      channel: record.channel,
      status: record.status,
      summary: record.summary,
      timestamp: record.timestamp,
    };
    if (record.resourceId) {
      payload.resourceId = record.resourceId;
    }
    await db.collection("agentActivityLogs").doc(record.id).set(payload);
  },
};

export async function recordActivityLog(
  input: AuditLogInput,
  options?: { writer?: AuditWriter }
): Promise<AuditLogRecord> {
  const timestamp = input.timestamp || new Date().toISOString();
  const id = `log_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;

  const record: AuditLogRecord = {
    id,
    userId: input.userId,
    actor: input.actor,
    action: input.action.trim().slice(0, 80),
    resourceType: input.resourceType.trim().slice(0, 60),
    resourceId: input.resourceId ? input.resourceId.trim().slice(0, 128) : undefined,
    requestId: input.requestId.trim().slice(0, 128),
    channel: input.channel,
    status: input.status,
    summary: sanitizeAuditSummary(input.summary),
    timestamp,
  };

  const writer = options?.writer || defaultFirestoreAuditWriter;
  await writer.write(record);
  return record;
}

