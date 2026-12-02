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
  createdAt: string;
}

export type WorkflowKey =
  | "daily_briefing"
  | "evening_checkin"
  | "weekly_executive_review"
  | "overdue_commitment_watchdog";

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

