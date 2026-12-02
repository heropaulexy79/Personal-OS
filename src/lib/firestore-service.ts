import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  runTransaction,
  setDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from "firebase/firestore";
import { db } from "./firebase";
import { createEmptyWorkspace } from "./demo-data";
import type { Task, WorkspaceData } from "@/types";

const USER_COLLECTIONS = [
  "visions",
  "goals",
  "milestones",
  "projects",
  "tasks",
  "habits",
  "habitEntries",
  "dailyPlans",
  "timeBlocks",
  "focusSessions",
  "journalEntries",
  "weeklyReviews",
  "aiConversations",
] as const;

export type UserCollectionName = (typeof USER_COLLECTIONS)[number];

export async function loadUserWorkspaceFromFirestore(
  userId: string,
  fallbackName: string,
  fallbackEmail: string
): Promise<WorkspaceData> {
  const empty = createEmptyWorkspace(userId, fallbackName, fallbackEmail);
  if (!db) return empty;

  const [profileSnap, prefSnap] = await Promise.all([
    getDoc(doc(db, "users", userId)),
    getDoc(doc(db, "userPreferences", userId)),
  ]);

  if (!profileSnap.exists()) {
    await setDoc(doc(db, "users", userId), empty.profile);
  }
  if (!prefSnap.exists()) {
    await setDoc(doc(db, "userPreferences", userId), empty.preferences);
  }

  const results = await Promise.all(
    USER_COLLECTIONS.map(async (colName) => {
      const q = query(collection(db!, colName), where("userId", "==", userId));
      const snap = await getDocs(q);
      return [colName, snap.docs.map((d) => d.data())] as const;
    })
  );

  const map = Object.fromEntries(results) as Record<UserCollectionName, unknown[]>;
  const visions = (map.visions as WorkspaceData["vision"][]) || [];
  let vision = visions[0];
  if (!vision) {
    vision = empty.vision;
    await setDoc(doc(db, "visions", vision.id), vision);
  }

  return {
    profile: profileSnap.exists()
      ? (profileSnap.data() as WorkspaceData["profile"])
      : empty.profile,
    preferences: prefSnap.exists()
      ? { ...empty.preferences, ...(prefSnap.data() as Partial<WorkspaceData["preferences"]>) }
      : empty.preferences,
    vision,
    goals: (map.goals as WorkspaceData["goals"]) || [],
    milestones: (map.milestones as WorkspaceData["milestones"]) || [],
    projects: (map.projects as WorkspaceData["projects"]) || [],
    tasks: (map.tasks as WorkspaceData["tasks"]) || [],
    habits: (map.habits as WorkspaceData["habits"]) || [],
    habitEntries: (map.habitEntries as WorkspaceData["habitEntries"]) || [],
    dailyPlans: (map.dailyPlans as WorkspaceData["dailyPlans"]) || [],
    timeBlocks: (map.timeBlocks as WorkspaceData["timeBlocks"]) || [],
    focusSessions: (map.focusSessions as WorkspaceData["focusSessions"]) || [],
    journalEntries: (map.journalEntries as WorkspaceData["journalEntries"]) || [],
    weeklyReviews: (map.weeklyReviews as WorkspaceData["weeklyReviews"]) || [],
    aiConversations: (map.aiConversations as WorkspaceData["aiConversations"]) || [],
  };
}

export async function upsertDocument<T extends { id: string }>(
  collectionName: string,
  data: T
): Promise<void> {
  if (!db) return;
  await setDoc(doc(db, collectionName, data.id), stripUndefined(data), { merge: true });
}

/**
 * Real-time Firestore listener for the authenticated user's tasks collection.
 * Keeps open browser sessions synchronized with server-side Ayo task changes.
 */
export function subscribeToUserTasks(
  userId: string,
  onTasks: (tasks: Task[]) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  if (!db) return () => {};
  const q = query(collection(db, "tasks"), where("userId", "==", userId));
  return onSnapshot(
    q,
    (snap) => {
      const tasks = snap.docs
        .map((d) => ({ ...(d.data() as Task), id: d.id }))
        .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
      onTasks(tasks);
    },
    (err) => {
      onError?.(err);
    }
  );
}

/**
 * Writes a task update inside a Firestore transaction with optimistic concurrency control.
 * Prevents stale client state from silently overwriting a newer server-side update (e.g. from Ayo).
 */
export async function upsertTaskWithConflictGuard(
  task: Task,
  expectedPreviousUpdatedAt?: string
): Promise<{ status: "saved"; task: Task } | { status: "conflict"; serverTask: Task }> {
  if (!db) return { status: "saved", task };
  const ref = doc(db, "tasks", task.id);

  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists() && expectedPreviousUpdatedAt) {
      const serverTask = { ...(snap.data() as Task), id: snap.id };
      if (
        serverTask.updatedAt &&
        serverTask.updatedAt > expectedPreviousUpdatedAt
      ) {
        return { status: "conflict" as const, serverTask };
      }
    }
    tx.set(ref, stripUndefined(task), { merge: true });
    return { status: "saved" as const, task };
  });
}

export async function upsertUserSingleton(
  collectionName: "users" | "userPreferences",
  userId: string,
  data: object
): Promise<void> {
  if (!db) return;
  await setDoc(doc(db, collectionName, userId), stripUndefined(data), { merge: true });
}

export async function removeDocument(collectionName: string, id: string): Promise<void> {
  if (!db) return;
  await deleteDoc(doc(db, collectionName, id));
}

export async function deleteAllUserData(userId: string): Promise<void> {
  if (!db) return;
  for (const colName of USER_COLLECTIONS) {
    const q = query(collection(db, colName), where("userId", "==", userId));
    const snap = await getDocs(q);
    if (!snap.empty) {
      const batch = writeBatch(db);
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  }
  await deleteDoc(doc(db, "userPreferences", userId));
  await deleteDoc(doc(db, "users", userId));
}

function stripUndefined<T>(obj: T): T {
  if (obj === null || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) {
    return obj.map(stripUndefined) as unknown as T;
  }
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (value !== undefined) {
      clean[key] = stripUndefined(value);
    }
  }
  return clean as T;
}

