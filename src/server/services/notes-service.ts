import { getAdminDb } from "@/server/firebase-admin";
import type { DailyReflectionPrompts, JournalEntry, JournalType } from "@/types";

if (typeof window !== "undefined") {
  throw new Error("src/server/services/notes-service.ts must never be imported in browser code.");
}

export interface AuthorizedNoteDTO {
  id: string;
  type: JournalType;
  title: string;
  content: string;
  date: string;
  tags: string[];
  mood?: JournalEntry["mood"];
  prompts?: DailyReflectionPrompts;
  updatedAt: string;
}

export interface ListAuthorizedNotesFilter {
  type?: JournalType;
  tag?: string;
  from?: string; // YYYY-MM-DD
  to?: string; // YYYY-MM-DD
  limit?: number;
  offset?: number;
}

export interface NotesRepository {
  /**
   * Must query Firestore with BOTH `userId == userId` AND `ayoReadable == true`
   * so private journal entries are never fetched for Ayo.
   */
  listAuthorizedJournalEntries(userId: string): Promise<JournalEntry[]>;
}

export class FirestoreNotesRepository implements NotesRepository {
  async listAuthorizedJournalEntries(userId: string): Promise<JournalEntry[]> {
    const db = getAdminDb();
    // Enforce ayoReadable === true directly in the Firestore query
    const snap = await db
      .collection("journalEntries")
      .where("userId", "==", userId)
      .where("ayoReadable", "==", true)
      .get();
    return snap.docs.map((d) => ({ ...(d.data() as JournalEntry), id: d.id }));
  }
}

export async function listAuthorizedNotesForUser(
  userId: string,
  filters: ListAuthorizedNotesFilter = {},
  options?: { repo?: NotesRepository }
): Promise<{
  notes: AuthorizedNoteDTO[];
  totalMatched: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}> {
  const repo = options?.repo || new FirestoreNotesRepository();
  const entries = await repo.listAuthorizedJournalEntries(userId);

  // Defense-in-depth: re-verify ownership and explicit opt-in flag in memory
  let filtered = entries.filter(
    (e) => e.userId === userId && e.ayoReadable === true
  );

  if (filters.type) {
    filtered = filtered.filter((e) => e.type === filters.type);
  }
  if (filters.tag) {
    const tagLower = filters.tag.trim().toLowerCase();
    filtered = filtered.filter((e) =>
      (e.tags || []).some((t) => t.toLowerCase() === tagLower)
    );
  }
  if (filters.from) {
    filtered = filtered.filter((e) => e.date >= filters.from!);
  }
  if (filters.to) {
    filtered = filtered.filter((e) => e.date <= filters.to!);
  }

  filtered.sort((a, b) => {
    if (b.date !== a.date) return b.date.localeCompare(a.date);
    return (b.updatedAt || "").localeCompare(a.updatedAt || "");
  });

  const totalMatched = filtered.length;
  const limit = Math.min(Math.max(filters.limit ?? 20, 1), 50);
  const offset = Math.max(filters.offset ?? 0, 0);
  const page = filtered.slice(offset, offset + limit);

  const notes: AuthorizedNoteDTO[] = page.map((e) => ({
    id: e.id,
    type: e.type,
    title: e.title,
    content: e.content,
    date: e.date,
    tags: e.tags || [],
    mood: e.mood,
    prompts: e.prompts,
    updatedAt: e.updatedAt,
  }));

  return {
    notes,
    totalMatched,
    limit,
    offset,
    hasMore: offset + notes.length < totalMatched,
  };
}

