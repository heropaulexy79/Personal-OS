export type Priority = "low" | "medium" | "high" | "urgent";
export type GoalStatus = "active" | "completed" | "paused" | "archived";
export type TaskStatus = "todo" | "in_progress" | "done" | "deferred";
export type Recurrence = "none" | "daily" | "weekdays" | "weekly" | "monthly";
export type HabitFrequency = "daily" | "weekdays" | "3x_week" | "5x_week" | "weekly";
export type HabitStatus = "active" | "paused" | "archived";
export type JournalType = "daily_reflection" | "weekly_review" | "freeform" | "lesson" | "idea";
export type CommitmentStatus = "open" | "kept" | "renegotiated" | "missed" | "cancelled";
export type CommitmentChannel = "telegram" | "whatsapp" | "meeting" | "email" | "web";

export interface Commitment {
  id: string;
  userId: string;
  title: string;
  description?: string;
  promisedTo: string;
  channel?: CommitmentChannel;
  dueDate?: string; // YYYY-MM-DD
  status: CommitmentStatus;
  linkedTaskId?: string;
  linkedGoalId?: string;
  opportunityId?: string;
  source: "web" | "ayo";
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string;
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string;
  role?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LifeArea {
  id: string;
  name: string;
  color: string;
  description?: string;
}

export interface Vision {
  id: string;
  userId: string;
  statement: string;
  northStar: string;
  coreValues: string[];
  horizonYears: number;
  lifeAreas: LifeArea[];
  updatedAt: string;
}

export interface Milestone {
  id: string;
  userId: string;
  goalId: string;
  title: string;
  description?: string;
  targetDate?: string;
  completed: boolean;
  order: number;
  createdAt: string;
}

export interface Goal {
  id: string;
  userId: string;
  title: string;
  description: string;
  whyItMatters?: string;
  category: string; // LifeArea name
  targetDate: string;
  priority: Priority;
  status: GoalStatus;
  progress: number; // 0-100
  createdAt: string;
  updatedAt: string;
}

export interface Project {
  id: string;
  userId: string;
  title: string;
  description?: string;
  goalId?: string;
  category: string;
  status: "active" | "completed" | "archived";
  createdAt: string;
}

export interface Subtask {
  id: string;
  title: string;
  completed: boolean;
}

export interface Task {
  id: string;
  userId: string;
  title: string;
  description?: string;
  status: TaskStatus;
  priority: Priority;
  dueDate?: string; // YYYY-MM-DD
  scheduledDate?: string; // YYYY-MM-DD
  estimatedMinutes: number;
  actualMinutes: number;
  goalId?: string;
  projectId?: string;
  opportunityId?: string;
  contactId?: string;
  category: string;
  notes?: string;
  recurrence: Recurrence;
  subtasks: Subtask[];
  isTopPriority?: boolean;
  whyItMatters?: string;
  completedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Habit {
  id: string;
  userId: string;
  title: string;
  description?: string;
  category: string;
  frequency: HabitFrequency;
  reminderTime?: string; // HH:mm
  status: HabitStatus;
  targetPerWeek: number;
  createdAt: string;
  pausedAt?: string;
}

export interface HabitEntry {
  id: string;
  userId: string;
  habitId: string;
  date: string; // YYYY-MM-DD
  completed: boolean;
  note?: string;
}

export interface TimeBlock {
  id: string;
  userId: string;
  date: string; // YYYY-MM-DD
  title: string;
  taskId?: string;
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  type: "focus" | "routine" | "meeting" | "break" | "admin";
  completed: boolean;
  rationale?: string;
  isFixed?: boolean;
}

export interface DailyBriefingItem {
  id?: string;
  title: string;
  detail?: string;
  dueDate?: string;
  priority?: Priority;
  type?: "task" | "goal" | "commitment" | "milestone";
}

export interface DailyBriefing {
  date: string; // YYYY-MM-DD in user timezone
  timezone: string;
  generatedAt: string;
  generatedBy: "ayo" | "web";
  idempotencyKey?: string;
  executiveSummary: string;
  topPriorities: DailyBriefingItem[];
  todayTasks: DailyBriefingItem[];
  overdueAlerts: DailyBriefingItem[];
  commitmentReminders: DailyBriefingItem[];
  importantDeadlines: DailyBriefingItem[];
  recommendedFocus: string;
  estimatedWorkloadMinutes: number;
  availableWorkMinutes: number;
  warnings: string[];
  deliveredVia?: Array<"telegram" | "whatsapp" | "web">;
}

export interface DailyPlan {
  id: string;
  userId: string;
  date: string; // YYYY-MM-DD
  focusTaskId?: string;
  intention?: string;
  aiSummary?: string;
  briefing?: DailyBriefing;
  updatedAt: string;
}

export interface FocusSession {
  id: string;
  userId: string;
  taskId?: string;
  taskTitle: string;
  goalId?: string;
  category?: string;
  plannedMinutes: number;
  actualMinutes: number;
  breakMinutes: number;
  completed: boolean;
  startedAt: string;
  endedAt: string;
  date: string; // YYYY-MM-DD
  notes?: string;
}

export interface DailyReflectionPrompts {
  accomplished: string;
  matteredMost: string;
  avoided: string;
  consumedAttention: string;
  learned: string;
  doDifferentlyTomorrow: string;
}

export interface JournalEntry {
  id: string;
  userId: string;
  type: JournalType;
  title: string;
  content: string;
  date: string; // YYYY-MM-DD
  prompts?: DailyReflectionPrompts;
  tags: string[];
  mood?: "grounded" | "energized" | "stretched" | "reflective" | "tired";
  /** Explicit opt-in permission allowing Ayo to read this entry. Defaults to false (private). */
  ayoReadable?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WeeklyReview {
  id: string;
  userId: string;
  weekStart: string; // YYYY-MM-DD
  weekEnd: string; // YYYY-MM-DD
  summary: string;
  goalsProgressed: string[];
  tasksCompletedCount: number;
  tasksDeferredCount: number;
  habitConsistencyPct: number;
  focusHours: number;
  accomplishments: string[];
  areasNeedingAttention: string[];
  nextWeekAdjustments: string[];
  aiGenerated: boolean;
  generatedBy?: "ayo" | "web";
  manuallyEdited?: boolean;
  commitmentsKeptCount?: number;
  commitmentsMissedCount?: number;
  commitmentsRenegotiatedCount?: number;
  commitmentsOpenCount?: number;
  accountabilityNotes?: string;
  createdAt: string;
  updatedAt: string;
}

export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired";

export interface ApprovalRequest {
  id: string;
  userId: string;
  requestedBy: "ayo";
  actionType: string;
  summary: string;
  rationale: string;
  payload: Record<string, unknown>;
  /** SHA-256 binding of actionType + canonical payload so approval cannot be reused for a different action. */
  payloadHash: string;
  status: ApprovalStatus;
  expiresAt: string;
  decidedAt?: string;
  decidedBy?: string;
  decidedVia?: "web" | "telegram" | "whatsapp";
  consumedAt?: string;
  resourceType?:
    | "agencyOpportunity"
    | "agencyContact"
    | "agencyProposal"
    | "agencyInvoice"
    | "agencyPayment"
    | "externalAction";
  resourceId?: string;
  executionId?: string;
  createdAt: string;
}

export type WorkflowKey =
  | "daily_briefing"
  | "evening_checkin"
  | "weekly_executive_review"
  | "overdue_commitment_watchdog"
  | "agency_lead_generation";

export interface ScheduledWorkflow {
  id: string;
  userId: string;
  workflowKey: WorkflowKey;
  label: string;
  enabled: boolean;
  timezone: string;
  deliveryChannel?: "telegram" | "whatsapp" | "web";
  lastRunId?: string;
  lastRunAt?: string;
  lastRunStatus?: "success" | "failed" | "skipped";
  lastRunSummary?: string;
  runCount: number;
  updatedAt: string;
}

export interface AgentActivityLog {
  id: string;
  userId: string;
  actor: "ayo" | "user" | "system";
  action: string;
  resourceType: string;
  resourceId?: string;
  requestId: string;
  channel: "telegram" | "whatsapp" | "cron" | "api" | "web";
  status: "success" | "denied" | "error";
  summary: string;
  timestamp: string;
}

export interface AIProposedAction {
  id: string;
  type: "create_task" | "reschedule_task" | "create_milestone" | "defer_task";
  label: string;
  description: string;
  payload: Record<string, unknown>;
  status: "pending" | "approved" | "rejected";
}

export interface AIMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  mode?: "groq" | "mock";
  proposedActions?: AIProposedAction[];
}

export interface AIConversation {
  id: string;
  userId: string;
  title: string;
  messages: AIMessage[];
  updatedAt: string;
}

export interface ExecutionScoreWeights {
  priorities: number; // default 35
  habits: number; // default 25
  focus: number; // default 25
  goals: number; // default 15
}

export interface UserPreferences {
  userId: string;
  displayName: string;
  timezone: string;
  workStartHour: string; // e.g. "08:30"
  workEndHour: string; // e.g. "17:30"
  maxDailyWorkloadHours: number; // default 6
  preferredFocusMinutes: number; // default 50
  preferredBreakMinutes: number; // default 10
  dailyFocusTargetMinutes: number; // default 180
  weeklyReviewDay: "Friday" | "Saturday" | "Sunday";
  theme: "light" | "dark" | "system";
  groqModel: string;
  notificationsEnabled: boolean;
  habitRemindersEnabled: boolean;
  scoreWeights: ExecutionScoreWeights;
}

export interface WorkspaceData {
  profile: UserProfile;
  vision: Vision;
  goals: Goal[];
  milestones: Milestone[];
  projects: Project[];
  tasks: Task[];
  habits: Habit[];
  habitEntries: HabitEntry[];
  dailyPlans: DailyPlan[];
  timeBlocks: TimeBlock[];
  focusSessions: FocusSession[];
  journalEntries: JournalEntry[];
  weeklyReviews: WeeklyReview[];
  aiConversations: AIConversation[];
  commitments: Commitment[];
  approvalRequests: ApprovalRequest[];
  scheduledWorkflows: ScheduledWorkflow[];
  agentActivityLogs: AgentActivityLog[];
  preferences: UserPreferences;
}

/* ============================================================================
 * Agency CRM v1.3 Contracts (Authoritative: docs/AGENCY_CRM_V1_3_IMPLEMENTATION_SPEC.md)
 * All monetary fields are integer minor units (exponent 2: NGN kobo, USD/GBP cents).
 * ============================================================================ */

export type CurrencyCode = "NGN" | "USD" | "GBP";
export type AgencySourceType = "direct" | "freelance" | "referral";
export type EvidenceConfidence = "low" | "medium" | "high";

export type AgencyOpportunityStage =
  | "lead"
  | "qualified"
  | "outreach_pending_approval"
  | "outreach_approved_queued"
  | "contacted"
  | "discovery"
  | "proposal"
  | "negotiation"
  | "won"
  | "lost"
  | "disqualified"
  | "paused";

export interface QualificationRubric {
  observableNeed: number; // 0..25
  buyingIntent: number; // 0..25
  budgetAbility: number; // 0..20
  decisionMakerAccess: number; // 0..15
  technicalCommercialFit: number; // 0..15
  totalScore: number; // server-computed sum: 0..100
  rationale?: string;
}

export interface EvidenceAssessment {
  confidence: EvidenceConfidence;
  evidenceSummary: string;
  evidenceUrls: string[];
  buyingSignals: string[];
  verifiedSourceCount: number;
  lastVerifiedAt: string;
}

export interface FxSnapshot {
  currency: CurrencyCode;
  fxRateToNgn: number; // finite > 0; 1 for NGN
  fxRateMicros: number; // integer Math.round(fxRateToNgn * 1_000_000); 1_000_000 for NGN
  fxRateSource: "manual_owner" | "cbn" | "bank_settlement" | "provider_quote";
  fxRateAsOfDate: string; // YYYY-MM-DD (Africa/Lagos)
}

export interface AgencySettings {
  id: string; // == userId
  userId: string;
  monthlyRevenueTargetNgnKobo: number; // default 200_000_000 (₦2,000,000)
  defaultCurrency: CurrencyCode;
  invoicePrefix: string; // "INV"
  defaultTaxRateBps: number; // default 0 (750 = 7.5% VAT)
  defaultTaxLabel: string; // default "VAT"
  defaultPaymentTermsDays: number; // default 14
  defaultFxRatesToNgn: Partial<
    Record<CurrencyCode, { rate: number; fxRateMicros: number; asOfDate: string }>
  >;
  updatedAt: string;
  updatedBy: string;
}

export type AgencyContactRole =
  | "decision_maker"
  | "champion"
  | "influencer"
  | "billing"
  | "technical"
  | "other";

export interface AgencyOpportunity {
  id: string;
  userId: string;
  sourceType: AgencySourceType;
  sourcePlatform?: string;
  externalRef?: string;
  companyName: string;
  title: string;
  stage: AgencyOpportunityStage;
  previousStage?: AgencyOpportunityStage;
  qualification: QualificationRubric;
  evidence: EvidenceAssessment;
  estimatedValueMinor?: number;
  fxSnapshot?: FxSnapshot;
  estimatedValueNgnKobo?: number;
  probabilityPct: number;
  expectedCloseDate?: string;
  nextFollowUpDate?: string;
  primaryContactId?: string;
  contactRoles: Record<string, AgencyContactRole>;
  linkedGoalId?: string;
  linkedProjectId?: string;
  lossReason?: string;
  disqualificationReason?: string;
  activeApprovalId?: string;
  activeExecutionId?: string;
  createdBy: "user" | "hermes_research" | "hermes_coordinator" | "migration";
  archived: boolean;
  version: number;
  stageChangedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgencyContact {
  id: string;
  userId: string;
  fullName: string;
  companyName?: string;
  roleTitle?: string;
  isDecisionMaker: boolean;
  email?: string;
  emailLower?: string;
  phoneE164?: string;
  whatsappJid?: string;
  linkedinUrl?: string;
  preferredChannel?: "whatsapp" | "email" | "phone" | "linkedin" | "meeting";
  /** Required explicit boolean; missing/malformed values on existing records fail closed as restricted. */
  doNotContact: boolean;
  doNotContactReason?: string;
  opportunityIds: string[];
  notes?: string;
  createdBy: "user" | "hermes_research" | "hermes_coordinator" | "migration";
  version: number;
  createdAt: string;
  updatedAt: string;
}

export type AgencyActivityType =
  | "research_signal"
  | "qualification_update"
  | "stage_change"
  | "execution_queued"
  | "execution_attempted"
  | "execution_succeeded"
  | "execution_failed"
  | "execution_late_receipt"
  | "whatsapp_in"
  | "whatsapp_out"
  | "email_in"
  | "email_out"
  | "marketplace_application_submitted"
  | "call"
  | "meeting"
  | "proposal_drafted"
  | "proposal_sent"
  | "proposal_status_change"
  | "invoice_issued"
  | "invoice_voided"
  | "credit_note_issued"
  | "debit_note_issued"
  | "adjustment_voided"
  | "payment_recorded"
  | "payment_reversed"
  | "refund_recorded"
  | "note";

export interface AgencyActivity {
  id: string;
  userId: string;
  opportunityId?: string;
  contactId?: string;
  type: AgencyActivityType;
  direction: "inbound" | "outbound" | "internal";
  channel:
    | "whatsapp"
    | "email"
    | "marketplace"
    | "phone"
    | "linkedin"
    | "meeting"
    | "web"
    | "system";
  summary: string;
  metadata?: Record<string, string | number | boolean | null>;
  externalMessageId?: string;
  approvalRequestId?: string;
  executionId?: string;
  occurredAt: string;
  actor: "user" | "hermes_research" | "hermes_coordinator" | "system" | "migration";
  requestId: string;
  createdAt: string;
}

export type AgencyProposalStatus =
  | "draft"
  | "pending_approval"
  | "approved_internal"
  | "sending"
  | "sent"
  | "send_failed"
  | "viewed"
  | "negotiating"
  | "accepted"
  | "rejected"
  | "expired"
  | "superseded"
  | "withdrawn";

export interface AgencyProposal {
  id: string;
  userId: string;
  opportunityId: string;
  version: number;
  parentProposalId?: string;
  docType: "proposal" | "contract" | "sow";
  title: string;
  scopeSummary: string;
  amountMinor: number;
  fxSnapshot: FxSnapshot;
  amountNgnKobo: number;
  status: AgencyProposalStatus;
  approvalRequestId?: string;
  executionId?: string;
  storagePath?: string;
  validUntil?: string;
  sentAt?: string;
  respondedAt?: string;
  negotiationNotes?: string;
  createdBy: "user" | "hermes_coordinator" | "migration";
  createdAt: string;
  updatedAt: string;
}

export type AgencyInvoiceDocKind = "invoice" | "credit_note" | "debit_note";

/** Persisted status only — `overdue` is always computed at read time in Africa/Lagos. */
export type AgencyInvoiceStatus =
  | "draft"
  | "issued"
  | "partially_paid"
  | "paid"
  | "settled_by_credit"
  | "void";

export interface AgencyInvoiceLineItem {
  id: string;
  description: string;
  /** Positive integer = quantity * 1000 (e.g. 1.5 -> 1500). */
  quantityMilli: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
}

export interface AgencyInvoice {
  id: string;
  userId: string;
  opportunityId: string;
  proposalId?: string;
  docKind: AgencyInvoiceDocKind;
  adjustsInvoiceId?: string;
  /** "" for drafts; INV-YYYY-NNNN allocated strictly at issuance and burned on void. */
  invoiceNumber: string;
  status: AgencyInvoiceStatus;
  issueDate: string; // YYYY-MM-DD (Africa/Lagos)
  dueDate: string; // YYYY-MM-DD (Africa/Lagos)
  lineItems: AgencyInvoiceLineItem[];
  subtotalMinor: number;
  discountMinor: number;
  taxRateBps: number; // 0..5000 (default 0)
  taxLabel: string; // default "VAT" when taxRateBps > 0
  taxMinor: number;
  totalMinor: number;
  fxSnapshot: FxSnapshot;
  bookingTotalNgnKobo: number;
  // Running reconciliation totals (updated strictly inside transactions):
  netPaidInvoiceMinor: number;
  creditAppliedMinor: number;
  debitAppliedMinor: number;
  balanceMinor: number;
  bookingValueCoveredNgnKobo: number;
  netSettledNgnKobo: number; // signed only if refunds exceed gross payments
  realizedFxGainLossNgnKobo: number; // signed: netSettledNgnKobo - bookingValueCoveredNgnKobo
  voidReason?: string;
  voidedAt?: string;
  voidedBy?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type AgencyPaymentType = "payment" | "refund" | "reversal";

export interface AgencyPayment {
  id: string;
  userId: string;
  invoiceId: string;
  opportunityId: string;
  type: AgencyPaymentType;
  reversesPaymentId?: string;
  status: "confirmed";
  invoiceCurrency: CurrencyCode;
  invoiceAppliedMinor: number;
  settlementCurrency: CurrencyCode;
  settlementAmountMinor: number;
  actualNgnKobo: number;
  bookingValueCoveredNgnKobo: number;
  effectiveFxRateToNgn: number; // informational only
  fxVarianceNgnKobo: number; // signed
  originalNgnShareKobo?: number; // refunds only
  refundFxGainLossNgnKobo?: number; // signed, refunds only
  // Tracking counters stored on original type === "payment" docs:
  reversedAppliedMinor: number;
  reversedNgnKobo: number;
  reversedBookingNgnKobo: number;
  refundedAppliedMinor: number;
  refundedOriginalNgnShareKobo: number;
  refundedBookingNgnKobo: number;
  refundedActualNgnKobo: number;
  /** Authoritative cash/close posting date (YYYY-MM-DD, Africa/Lagos). */
  paymentDate: string;
  /** Historical event date when late-recording into a newer open month. */
  effectiveDate?: string;
  method: "bank_transfer" | "card" | "paystack" | "flutterwave" | "crypto" | "cash" | "other";
  reference: string;
  notes?: string;
  recordedBy: string;
  recordedAt: string;
}

export type AgencyExecutionActionType =
  | "agency.outreach.whatsapp"
  | "agency.outreach.email"
  | "agency.proposal.send"
  | "agency.application.submit"
  | "agency.spend.commit";

export type AgencyExecutionStatus =
  | "pending_execution"
  | "executing"
  | "succeeded"
  | "failed_retryable"
  | "failed_terminal"
  | "unknown_outcome"
  | "cancelled";

export interface AgencyExecution {
  id: string;
  userId: string;
  approvalRequestId: string;
  actionType: AgencyExecutionActionType;
  payloadHash: string;
  opportunityId?: string;
  contactId?: string;
  proposalId?: string;
  status: AgencyExecutionStatus;
  executorMode: "manual_owner" | "automated_adapter";
  adapterKey: "whatsapp" | "email" | "marketplace_manual";
  attemptCount: number;
  maxAttempts: number;
  fencingToken: number; // monotonic; 0 initially, incremented on every claim
  leaseId?: string;
  lastLeaseId?: string;
  leaseOwner?: string;
  leaseExpiresAt?: string;
  nextRetryAt?: string;
  providerReceiptId?: string;
  manualConfirmationNote?: string;
  lateProviderReceiptId?: string;
  lateReceiptReceivedAt?: string;
  lateReceiptFencingToken?: number;
  lastErrorCode?: string;
  lastErrorMessage?: string;
  confirmedBy?: string;
  reconciledBy?: string;
  reconciledAt?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface AgencyMonthlyCloseSnapshot {
  grossCollectedNgnKobo: number;
  refundsNgnKobo: number;
  reversalsNgnKobo: number;
  netCollectedNgnKobo: number; // signed if refunds+reversals exceed gross
  targetNgnKobo: number;
  targetAttainmentPct: number | null;
  paymentCount: number;
  refundCount: number;
  reversalCount: number;
  realizedFxGainLossNgnKobo: number; // signed
  sha256Checksum: string;
}

export interface AgencyMonthlyClose {
  id: string; // `${userId}_${YYYY-MM}`
  userId: string;
  month: string; // YYYY-MM (Africa/Lagos)
  status: "open" | "closing" | "closed";
  closingRunId?: string;
  closingStartedAt?: string;
  closingLeaseExpiresAt?: string;
  closedAt?: string;
  closedBy?: string;
  snapshot?: AgencyMonthlyCloseSnapshot;
  updatedAt: string;
}

export interface AgencyCounter {
  id: string; // `${userId}_${year}`
  userId: string;
  year: number;
  lastInvoiceSeq: number;
  updatedAt: string;
}

export type ServiceActorName =
  | "ayo_default"
  | "hermes_research"
  | "hermes_coordinator";

export interface ServiceIdentity {
  keyId: string;
  actorName: ServiceActorName;
  targetUserId: string;
  apiKeyHashSha256: string;
  signingSecretRef: string; // Vercel env var NAME only (never plaintext secret)
  previousApiKeyHashSha256?: string;
  previousSigningSecretRef?: string;
  allowedScopes: string[];
  rateLimitPerMinute: number;
  enabled: boolean;
  revokedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface IdempotencyRecord {
  id: string;
  actor: string;
  userId: string;
  key: string;
  httpMethod: string;
  canonicalEndpoint: string;
  requestBodyHash: string;
  resourceId: string;
  responseStatus: number;
  responseSnapshot?: Record<string, unknown>;
  createdAt: string;
  expiresAt: Date;
}

export interface PaymentRefRecord {
  id: string;
  userId: string;
  paymentId: string;
  createdAt: string;
}

