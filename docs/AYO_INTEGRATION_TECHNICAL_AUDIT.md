# PERSONAL OS — Technical Audit Report for Ayo Integration

**Date:** December 2, 2026  
**Scope:** Read-only technical audit of the existing PERSONAL OS production codebase  
**Objective:** Determine how to safely integrate **Ayo** (Hermes Agent on a remote VPS accessible via Telegram & WhatsApp) so PERSONAL OS becomes the single source of truth for personal productivity, tasks, goals, commitments, and executive reviews.

---

## 1. Existing Application Architecture

### Framework & Runtime
- **Next.js:** `^15.3.1` (App Router, `src/` directory)
- **React / TypeScript:** React `^19.1.0`, TypeScript `^5.8.3`, Tailwind CSS `^4.1.4`
- **Validation & Visualization:** `zod ^3.24.3`, `recharts ^2.15.3`, `date-fns ^4.1.0`, `lucide-react ^0.503.0`
- **PWA / Mobile Support:** Configured via `src/app/manifest.ts`, `public/sw.js`, `src/components/pwa/PWARegister.tsx`, and `next.config.ts`.
- **Deployment Configuration:** Hosted on Vercel using Next.js defaults. No `vercel.json`, `firebase.json`, `firestore.indexes.json`, or `src/middleware.ts` currently exists.

### Frontend Architecture
- **Global State & Data Layer:** All workspace state and CRUD mutations live in a single client-side React Context provider (`src/context/OSContext.tsx`) mounted inside `src/app/layout.tsx` and wrapped by `src/components/layout/AppShell.tsx`.
- **Direct Browser-to-Firestore Access:** Authenticated users read and write directly from the browser using the **Firebase Client SDK** (`firebase ^11.6.0`) via `src/lib/firebase.ts` and `src/lib/firestore-service.ts`.
- **Client-Side Hydration Pattern:** On sign-in, `loadUserWorkspaceFromFirestore()` performs one-time `getDocs` queries across all 15 collections scoped by `where("userId", "==", userId)` and stores the workspace in React state. Mutations update React state optimistically and call `upsertDocument` / `removeDocument`.
- **Important Sync Limitation for Ayo:** Because the browser uses one-time `getDocs` on login (not real-time `onSnapshot` listeners), any task or briefing written server-side by Ayo will **not** appear in an open browser tab until the user refreshes, and concurrent edits could overwrite server-side changes.

### Backend / API Architecture
- **Existing API Routes (7 total, all under `src/app/api/ai/`):**
  - `GET /api/ai/status` (`src/app/api/ai/status/route.ts`)
  - `POST /api/ai/chat` (`src/app/api/ai/chat/route.ts`)
  - `POST /api/ai/plan-day` (`src/app/api/ai/plan-day/route.ts`)
  - `POST /api/ai/goal-breakdown` (`src/app/api/ai/goal-breakdown/route.ts`)
  - `POST /api/ai/quick-capture` (`src/app/api/ai/quick-capture/route.ts`)
  - `POST /api/ai/weekly-review` (`src/app/api/ai/weekly-review/route.ts`)
  - `POST /api/ai/daily-insight` (`src/app/api/ai/daily-insight/route.ts`)
- **Existing Reusable Functionality:**
  - Server-side Zod validation (`zod`) across all AI routes.
  - Server-side Groq LLM client (`src/lib/groq.ts`).
  - Pure calculation helpers in `src/lib/utils.ts` (`calculateDailyExecutionScore`, `timeToMinutes`, `minutesToTime`).
- **Missing Backend Functionality:**
  - No `firebase-admin` SDK installation or initialization.
  - No server-side Firestore repository or domain service layer.
  - No REST or MCP endpoints for CRUD operations on tasks, goals, notes, commitments, or briefings.
  - No server-side authentication middleware protecting API endpoints.

---

## 2. Existing Firestore Collection Map

All collections are **top-level collections** (no subcollections exist). Verified in `src/lib/firestore-service.ts` and `firestore.rules`:

| Collection Path | Document ID Pattern | Ownership Key | Type (`src/types/index.ts`) | Domain |
|---|---|---|---|---|
| `users/{userId}` | Firebase Auth UID | Doc ID == `uid` | `UserProfile` | User Management |
| `userPreferences/{userId}` | Firebase Auth UID | Doc ID == `uid` | `UserPreferences` | User Settings & Guardrails |
| `visions/{visionId}` | `vision_{userId}` | `userId` field | `Vision` (embeds `LifeArea[]`) | Vision & Life Areas |
| `goals/{goalId}` | `goal_*` | `userId` field | `Goal` | Goals & Objectives |
| `milestones/{milestoneId}` | `ms_*` | `userId` field | `Milestone` (`goalId` FK) | Goal Milestones |
| `projects/{projectId}` | `proj_*` | `userId` field | `Project` (`goalId?` FK) | Projects |
| `tasks/{taskId}` | `task_*` | `userId` field | `Task` (`goalId?`, `projectId?`, embeds `Subtask[]`) | Task Management |
| `habits/{habitId}` | `hab_*` | `userId` field | `Habit` | Habits & Routines |
| `habitEntries/{entryId}` | `he_{habitId}_{YYYY-MM-DD}` | `userId` field | `HabitEntry` (`habitId` FK) | Habit Logs |
| `dailyPlans/{planId}` | `plan_{userId}_{YYYY-MM-DD}` | `userId` field | `DailyPlan` (`focusTaskId?`) | Daily Planning |
| `timeBlocks/{blockId}` | `tb_*` | `userId` field | `TimeBlock` (`taskId?`) | Daily Schedule |
| `focusSessions/{sessionId}` | `fs_*` | `userId` field | `FocusSession` (`taskId?`, `goalId?`) | Deep Work Tracking |
| `journalEntries/{entryId}` | `jr_*` | `userId` field | `JournalEntry` (embeds `DailyReflectionPrompts?`) | Notes, Journal & Reflections |
| `weeklyReviews/{reviewId}` | `wr_*` | `userId` field | `WeeklyReview` | Weekly Executive Reviews |
| `aiConversations/{conversationId}` | `conv_*` | `userId` field | `AIConversation` (embeds `AIMessage[]`, `AIProposedAction[]`) | In-App AI Assistant |

> **Notes & Documents Finding:** There is currently no standalone `notes` or `documents` collection. Free-form notes, daily reflections, lessons learned, and ideas are stored in `journalEntries`, while task-specific notes are stored in `Task.notes`. `firebase/storage` is initialized in `src/lib/firebase.ts` but not yet wired to document uploads.

---

## 3. Existing Schemas & Business Logic

### A. Task Management (`tasks/{taskId}`)
Defined in `src/types/index.ts`:
- **Ownership:** `userId: string`
- **Core Fields:** `id`, `title`, `description?`, `notes?`, `whyItMatters?`, `isTopPriority?: boolean`
- **Status (`TaskStatus`):** `"todo" | "in_progress" | "done" | "deferred"`
- **Priority (`Priority`):** `"low" | "medium" | "high" | "urgent"`
- **Dates & Timestamps:**
  - `dueDate?: string` (`YYYY-MM-DD`, stored as plain string, not Firestore `Timestamp`)
  - `scheduledDate?: string` (`YYYY-MM-DD`)
  - `completedAt?: string`, `createdAt: string`, `updatedAt: string` (ISO-8601 strings)
- **Duration:** `estimatedMinutes: number`, `actualMinutes: number` (auto-incremented when focus sessions are logged)
- **Categories & Labels:** `category: string` (maps to `LifeArea.name` in `Vision.lifeAreas`). **No `labels`/`tags` array currently exists on `Task`.**
- **Relationships:** `goalId?: string` → `goals`, `projectId?: string` → `projects`, embedded `subtasks: Subtask[]`.
- **Recurring Task Support:** `recurrence: "none" | "daily" | "weekdays" | "weekly" | "monthly"`.
  - **Existing Business Logic (`src/context/OSContext.tsx`):** Implemented strictly on the client inside `toggleTaskComplete()`. When a recurring task is marked `"done"`, the client creates a new task document with reset subtasks and the next scheduled/due date.
  - **Critical Gap:** If Ayo completes a recurring task via a server API, recurrence spawning will **not** run unless extracted into a shared server/domain service.
- **CRUD Logic:** Client-only (`createTask`, `updateTask`, `toggleTaskComplete`, `deleteTask`, `bulkUpdateTasks`, `bulkDeleteTasks`) using `setDoc(..., { merge: true })` with `stripUndefined()`.

### B. Goals & Objectives (`goals`, `milestones`, `projects`, `visions`)
- **`Goal`:** `id`, `userId`, `title`, `description`, `whyItMatters?`, `category`, `targetDate` (`YYYY-MM-DD`), `priority`, `status` (`"active" | "completed" | "paused" | "archived"`), `progress` (`0–100`), `createdAt`, `updatedAt`.
- **Relationships:** `milestones` reference `goalId`; `projects` reference `goalId?`; `tasks` reference `goalId?` and `projectId?`.
- **Delete Cascade:** `deleteGoal` cascades deletion to associated `milestones` in Firestore; `tasks.goalId` and `projects.goalId` remain soft references.

### C. Notes, Reflections & Reviews (`journalEntries`, `weeklyReviews`)
- **`JournalEntry`:** `id`, `userId`, `type` (`"daily_reflection" | "weekly_review" | "freeform" | "lesson" | "idea"`), `title`, `content`, `date`, `prompts?: DailyReflectionPrompts`, `tags: string[]`, `mood?`, `createdAt`, `updatedAt`.
- **Authorization Gap:** No visibility or opt-in flag (such as `ayoReadable?: boolean`) exists on `JournalEntry`. This is required before exposing personal notes to Ayo.
- **`WeeklyReview`:** Already tracks `weekStart`, `weekEnd`, `summary`, `goalsProgressed[]`, `tasksCompletedCount`, `tasksDeferredCount`, `habitConsistencyPct`, `focusHours`, `accomplishments[]`, `areasNeedingAttention[]`, `nextWeekAdjustments[]`, `aiGenerated`.

### D. User Management (`users`, `userPreferences`)
- **Authentication:** Firebase Auth (Email/Password + Google Sign-In) via `src/context/OSContext.tsx` and `src/components/layout/AuthGate.tsx`.
- **Demo Mode:** Isolated in browser `localStorage` (`personal_os_demo_workspace_v1`); never writes to Firestore.
- **Preferences:** Stores `timezone`, `workStartHour`, `workEndHour`, `maxDailyWorkloadHours`, `preferredFocusMinutes`, `dailyFocusTargetMinutes`, `weeklyReviewDay`, `groqModel`, `scoreWeights` — directly reusable by Ayo.

---

## 4. Authentication & Security Assessment

### Current Security Posture
1. **Firestore Security Rules (`firestore.rules`):**
   - **Existing functionality:** Strong baseline. Requires `request.auth != null` on all 15 collections and enforces `userId == request.auth.uid` (or doc ID match on `users` / `userPreferences`). Cross-user access is blocked.
   - **Limitation:** No field-level schema or payload-size validation in rules.
2. **Secrets & Client Exposure:**
   - **Existing functionality:** `GROQ_API_KEY` is server-only; only public `NEXT_PUBLIC_FIREBASE_*` web config values are exposed to the browser (standard for Firebase Client SDK). `.env*` is gitignored.
3. **CRITICAL FINDING — Unauthenticated `/api/ai/*` Endpoints:**
   - **Missing functionality:** None of the 7 `/api/ai/*` routes verify a Firebase ID Token or session. Any external caller with the deployment URL can POST to `/api/ai/chat` or `/api/ai/plan-day` and consume `GROQ_API_KEY` quota.
   - **Proposed modification:** Verify Firebase ID Tokens (`Authorization: Bearer <idToken>`) via Firebase Admin SDK on `/api/ai/*` (with rate-limiting or mock-only fallback for Demo Mode).
4. **Missing Server-to-Server Auth for Ayo:**
   - **Missing functionality:** No Firebase Admin SDK, no service account handling, no scoped machine-to-machine authentication, no replay protection, no rate limiting, and no agent audit log.

### Required Security Controls for Ayo (VPS → Vercel)
- **Keep Firebase Admin Service Account strictly on Vercel** (`FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`). Never place Firebase Admin credentials on the remote VPS.
- **Scoped Bearer Token + HMAC-SHA256 Request Signing:**
  - Issue a dedicated, revocable API key (`AYO_API_KEY`) paired with a signing secret (`AYO_SIGNING_SECRET`) and explicit permission scopes (`tasks:read`, `tasks:write`, `goals:read`, `notes:read_authorized`, `commitments:write`, `briefings:write`, `approvals:create`).
  - Require `X-Ayo-Timestamp` + `X-Ayo-Signature` with a 5-minute replay window (and optional VPS IP allowlist).
- **Hard Server-Side User Scoping:** Resolve the single authorized `userId` (`AYO_TARGET_USER_ID`) server-side; never accept `userId` from Ayo's request payload.
- **No Destructive Hard Deletes:** Do not expose hard-delete endpoints to Ayo; require soft-archive or an `approvalRequest` for destructive or high-impact actions.

---

## 5. Recommended Ayo Integration Architecture

### Recommendation: Versioned Scoped REST API on Vercel (`/api/ayo/v1/*`) + Thin MCP/Tool Client on the VPS (Hermes Agent)

**Why this fits the existing stack:**
1. **Vercel Serverless Fit:** Next.js App Router Route Handlers are stateless HTTP functions; hosting a stateful MCP server directly inside Vercel serverless is fragile due to cold starts and connection timeouts.
2. **Single Source of Truth:** Backing `/api/ayo/v1/*` with **Firebase Admin SDK**, shared **Zod schemas**, and a shared **Domain Service Layer** (`src/server/services/*`) guarantees consistent business rules (recurrence, execution score, audit logging) across both the web/PWA app and Ayo.
3. **Clean VPS Integration:** Hermes Agent on your remote VPS calls `/api/ayo/v1/*` via HTTP tools or a lightweight local MCP proxy that signs requests over HTTPS. All database credentials remain inside Vercel.

```text
[Telegram / WhatsApp]
        │
        ▼
[Remote VPS: Hermes Agent (Ayo)]
  └── Thin MCP / HTTP Tool Client (holds ONLY scoped AYO_API_KEY + HMAC secret)
        │  HTTPS + Bearer Token + HMAC Signature + Idempotency-Key
        ▼
[Vercel: Personal OS — /api/ayo/v1/*]
  ├── Auth & Scope Middleware (timing-safe token + HMAC + replay check)
  ├── Zod Input Validation
  ├── Domain Services (TaskService, GoalService, ExecutiveService, AuditService)
  └── Firebase Admin SDK (Service Account; strictly scoped to single userId)
        │
        ▼
[Cloud Firestore — Single Source of Truth]
        ▲
        │ (Client SDK + real-time listeners / refresh)
[Personal OS Web / Mobile PWA]
```

---

## 6. Required Database Additions & Modifications

### A. Proposed Modifications to Existing Collections (Backwards-Compatible Optional Fields)

1. **`tasks`** *(Existing — extend)*
   - `labels?: string[]` (tags/labels alongside `category`)
   - `source?: "web" | "ayo" | "recurring"` (provenance)
   - `externalRef?: string` (idempotency/deduplication key from Telegram/WhatsApp)
   - `strategicPriorityRank?: number | null` (strategic priority indicator)
2. **`goals`** *(Existing — extend)*
   - `isStrategicPriority?: boolean`
   - `strategicRank?: number` (1–5)
   - `horizon?: "quarterly" | "annual" | "multi_year"`
   - `lastReviewedAt?: string`
3. **`journalEntries`** *(Existing — extend)*
   - `ayoReadable?: boolean` (defaults to `false` — explicit opt-in authorization for Ayo)
   - Allow `type: "document"` to support reference documents without creating a duplicate collection.
4. **`dailyPlans`** *(Existing — extend for Daily Briefings)*
   - Add optional `briefing?: { generatedAt, generatedBy: "ayo" | "web", topPriorities: string[], overdueAlerts: string[], commitmentReminders: string[], summary: string, deliveredVia?: ("telegram" | "whatsapp" | "web")[] }`.
5. **`weeklyReviews`** *(Existing — extend for Accountability & Executive Reviews)*
   - Add optional `generatedBy?: "ayo" | "web"`, `commitmentsKeptCount?: number`, `commitmentsMissedCount?: number`, `accountabilityNotes?: string`.

### B. New Collections Required

1. **`commitments`** *(New — Executive Commitments)*
   - Tracks promises made to others or yourself (distinct from tasks).
   - Fields: `id`, `userId`, `title`, `description?`, `promisedTo`, `channel?` (`"telegram" | "whatsapp" | "meeting" | "email" | "web"`), `dueDate?`, `status` (`"open" | "kept" | "renegotiated" | "missed" | "cancelled"`), `linkedTaskId?`, `linkedGoalId?`, `source` (`"web" | "ayo"`), `createdAt`, `updatedAt`, `resolvedAt?`.
2. **`approvalRequests`** *(New — Human-in-the-Loop Governance)*
   - Queues high-impact actions proposed by Ayo for explicit approval via web UI or Telegram/WhatsApp.
   - Fields: `id`, `userId`, `requestedBy: "ayo"`, `actionType`, `summary`, `rationale`, `payload`, `status` (`"pending" | "approved" | "rejected" | "expired"`), `expiresAt`, `decidedAt?`, `decidedVia?`, `createdAt`.
3. **`agentActivityLogs`** *(New — Ayo Activity & Audit Trail)*
   - Append-only log of every read/write action performed by Ayo.
   - Fields: `id`, `userId`, `actor: "ayo"`, `action`, `resourceType`, `resourceId?`, `channel?`, `requestId`, `status` (`"success" | "denied" | "error"`), `summary`, `diff?`, `timestamp`.
4. **`scheduledWorkflows`** *(New — Scheduled Workflow Records)*
   - Tracks recurring Ayo executive workflows (Daily Briefing, Evening Check-In, Weekly Review, Overdue Watchdog) with run history and idempotency lock.
   - Fields: `id`, `userId`, `workflowKey`, `scheduleCron`, `timezone`, `enabled`, `deliveryChannel`, `lastRunAt?`, `lastRunStatus?`, `lastRunSummary?`, `nextRunAt?`.

> **Indexes Required:** Add `firestore.indexes.json` with composite indexes for server-side filtered queries (e.g., `tasks`: `(userId, status, dueDate)` and `(userId, dueDate)`; `journalEntries`: `(userId, ayoReadable, date)`).

---

## 7. Required API Endpoints & Server Services

### New Server Layer (`src/server/`)
- `src/server/firebase-admin.ts` — Singleton Firebase Admin SDK (`getAdminDb()`, `getAdminAuth()`).
- `src/server/auth/verify-ayo.ts` — Timing-safe Bearer token + HMAC-SHA256 + timestamp replay check + scope enforcement + server-pinned `userId`.
- `src/server/auth/verify-user.ts` — Firebase ID Token verification for browser calls to `/api/ai/*`.
- `src/server/services/task-service.ts` — Server-side task queries (today, overdue, status, priority), CRUD, and recurring task spawning.
- `src/server/services/executive-service.ts` — Real-time performance aggregation (reusing `calculateDailyExecutionScore` from `src/lib/utils.ts`).
- `src/server/services/audit-service.ts` — Persists `agentActivityLogs` records.

### New Ayo API Endpoints (`src/app/api/ayo/v1/`)

| Endpoint | Method | Required Scope | Purpose |
|---|---|---|---|
| `/api/ayo/v1/tasks` | `GET` | `tasks:read` | Filter by `view=today\|overdue\|upcoming\|all`, `status`, `priority`, `goalId`, `category`, `limit` |
| `/api/ayo/v1/tasks` | `POST` | `tasks:write` | Create task (Zod-validated, supports `Idempotency-Key` / `externalRef`) |
| `/api/ayo/v1/tasks/[id]` | `PATCH` | `tasks:write` | Update task fields (title, priority, dueDate, scheduledDate, status, notes, labels) |
| `/api/ayo/v1/tasks/[id]/complete` | `POST` | `tasks:write` | Mark task completed + spawn next recurring occurrence |
| `/api/ayo/v1/goals` | `GET` | `goals:read` | Retrieve goals, milestones, projects, and strategic priorities |
| `/api/ayo/v1/notes` | `GET` | `notes:read_authorized` | Retrieve **only** `journalEntries` where `ayoReadable === true` |
| `/api/ayo/v1/commitments` | `GET`, `POST` | `commitments:read/write` | Retrieve or record executive commitments |
| `/api/ayo/v1/commitments/[id]` | `PATCH` | `commitments:write` | Update commitment status (`kept`, `renegotiated`, `missed`) |
| `/api/ayo/v1/executive/summary` | `GET` | `analytics:read` | Real performance metrics (execution score, focus hours, habit rates, overdue count, goal velocity, open commitments) |
| `/api/ayo/v1/briefings/daily` | `GET`, `POST` | `briefings:read/write` | Fetch today's briefing inputs or store generated daily briefing on `dailyPlans` |
| `/api/ayo/v1/reviews/weekly` | `GET`, `POST` | `reviews:read/write` | Fetch 7-day metrics or store weekly executive/accountability review on `weeklyReviews` |
| `/api/ayo/v1/approvals` | `GET`, `POST` | `approvals:read/write` | Create or poll approval requests |
| `/api/ayo/v1/workflows/[key]/runs` | `POST` | `workflows:write` | Record scheduled workflow execution & prevent duplicate notifications |

### Proposed Modifications to Existing Routes
- `src/app/api/ai/*` — Add Firebase ID Token verification via `verify-user.ts` and rate limiting.

---

## 8. Recommended Implementation Sequence

1. **Phase 1 — Security & Server Foundation**
   - Install `firebase-admin` and add `src/server/firebase-admin.ts`.
   - Protect existing `/api/ai/*` routes with Firebase ID Token verification.
   - Implement `verify-ayo.ts` and `audit-service.ts`.
   - Update `firestore.rules` for the 4 new collections and add `firestore.indexes.json`.
2. **Phase 2 — Core Task & Goal Single-Source-of-Truth API**
   - Extract shared recurring-task helper (`src/lib/recurrence.ts`) and build `task-service.ts`.
   - Ship `/api/ayo/v1/tasks`, `/api/ayo/v1/tasks/[id]`, `/api/ayo/v1/tasks/[id]/complete`, and `/api/ayo/v1/goals`.
   - Add real-time `onSnapshot` listeners (or focus-revalidation) in `src/context/OSContext.tsx` so Ayo's updates appear immediately in the web/mobile PWA.
3. **Phase 3 — Commitments, Authorized Notes & Executive Analytics**
   - Add `ayoReadable` toggle in `src/app/journal/page.tsx` and ship `/api/ayo/v1/notes`.
   - Ship `commitments` UI + `/api/ayo/v1/commitments` + `/api/ayo/v1/executive/summary`.
4. **Phase 4 — Briefings, Reviews, Approvals & Activity Log UI**
   - Ship `/api/ayo/v1/briefings/daily`, `/api/ayo/v1/reviews/weekly`, `/api/ayo/v1/approvals`, and `/api/ayo/v1/workflows/[key]/runs`.
   - Add an in-app **Ayo Control Center** to review pending approvals and inspect `agentActivityLogs`.
5. **Phase 5 — Hermes Agent VPS Connector**
   - Connect Hermes Agent on the remote VPS to `/api/ayo/v1/*`, validate Telegram & WhatsApp end-to-end flows, and retire Microsoft To Do.

---

## 9. Potential Risks & Compatibility Issues

| Risk | Impact | Mitigation |
|---|---|---|
| **Stale Web UI after Ayo writes** | Client uses one-time `getDocs()` on login; browser won't show tasks Ayo creates until reload, and stale edits could clobber Ayo's updates. | Use Firestore `onSnapshot` listeners on high-churn collections (`tasks`, `dailyPlans`, `commitments`, `approvalRequests`) + `updatedAt` conflict guard. |
| **UTC vs. User Timezone Drift** | `dueDate` is a local `YYYY-MM-DD` string, while Vercel runs in UTC. Near midnight, "due today" and "overdue" can misclassify. | Always compute "today" server-side using `userPreferences.timezone` (`Intl.DateTimeFormat("en-CA", { timeZone })`). |
| **Duplicate Tasks from Bot Retries** | Telegram/WhatsApp webhook retries can trigger duplicate task creation. | Enforce `Idempotency-Key` / `externalRef` deduplication on `POST /api/ayo/v1/tasks` and `commitments`. |
| **Recurring Task Divergence** | Recurrence logic currently exists only in client `OSContext.tsx`. | Extract to shared `src/lib/recurrence.ts` called by both web client and `task-service.ts`. |
| **Missing Composite Indexes** | Server-side filtered Firestore queries fail at runtime without composite indexes. | Define and deploy `firestore.indexes.json` prior to enabling production Ayo traffic. |
| **Unintended Journal Privacy Exposure** | Personal reflections may contain private thoughts not intended for external bots. | Default `ayoReadable` to `false`; strictly enforce `where("ayoReadable", "==", true)` server-side. |
| **Demo Mode Isolation** | Demo Mode users do not have a Firebase ID Token when calling `/api/ai/*`. | Require Firebase ID Token for authenticated Groq calls; restrict unauthenticated Demo Mode to rate-limited or mock-only responses. |

---

## Summary Classification

- **Existing functionality:** Next.js 15 App Router PWA, Firebase Auth + Client Firestore across 15 collections, strict per-user `firestore.rules`, Groq server-side AI routes with Zod validation, Tasks/Goals/Milestones/Projects/Habits/Planner/Focus/Journal/WeeklyReview/Analytics UIs.
- **Missing functionality:** Firebase Admin SDK, server-to-server Ayo auth (token + HMAC + scopes), auth protection on `/api/ai/*`, REST/MCP CRUD APIs for Ayo, real-time client sync (`onSnapshot`), `commitments`, `approvalRequests`, `agentActivityLogs`, `scheduledWorkflows`, note read-authorization (`ayoReadable`), and Firestore composite indexes.
- **Proposed modifications:** Extend `tasks`, `goals`, `journalEntries`, `dailyPlans`, and `weeklyReviews` with backwards-compatible optional fields; extract recurring-task logic to a shared module; secure `/api/ai/*`; upgrade client sync for live updates.
- **New functionality:** `src/server/*` domain/auth/audit layer, `/api/ayo/v1/*` scoped API surface, 4 new governance/executive collections + rules, and an in-app Ayo Approvals & Activity Log view.

