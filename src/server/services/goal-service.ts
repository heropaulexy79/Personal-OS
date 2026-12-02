import { getAdminDb } from "@/server/firebase-admin";
import type { Goal, GoalStatus, Milestone, Project, Task } from "@/types";

if (typeof window !== "undefined") {
  throw new Error("src/server/services/goal-service.ts must never be imported in browser code.");
}

export interface GoalWithRelations extends Goal {
  milestones: Milestone[];
  projects: Project[];
  tasks: Task[];
  stats: {
    milestonesTotal: number;
    milestonesCompleted: number;
    tasksTotal: number;
    tasksCompleted: number;
    tasksOpen: number;
  };
}

export interface ListGoalsFilter {
  status?: GoalStatus;
  category?: string;
  includeTasks?: boolean;
}

export interface GoalRepository {
  listUserGoals(userId: string): Promise<Goal[]>;
  listUserMilestones(userId: string): Promise<Milestone[]>;
  listUserProjects(userId: string): Promise<Project[]>;
  listUserTasks(userId: string): Promise<Task[]>;
}

export class FirestoreGoalRepository implements GoalRepository {
  async listUserGoals(userId: string): Promise<Goal[]> {
    const db = getAdminDb();
    const snap = await db.collection("goals").where("userId", "==", userId).get();
    return snap.docs.map((d) => ({ ...(d.data() as Goal), id: d.id }));
  }

  async listUserMilestones(userId: string): Promise<Milestone[]> {
    const db = getAdminDb();
    const snap = await db.collection("milestones").where("userId", "==", userId).get();
    return snap.docs.map((d) => ({ ...(d.data() as Milestone), id: d.id }));
  }

  async listUserProjects(userId: string): Promise<Project[]> {
    const db = getAdminDb();
    const snap = await db.collection("projects").where("userId", "==", userId).get();
    return snap.docs.map((d) => ({ ...(d.data() as Project), id: d.id }));
  }

  async listUserTasks(userId: string): Promise<Task[]> {
    const db = getAdminDb();
    const snap = await db.collection("tasks").where("userId", "==", userId).get();
    return snap.docs.map((d) => ({ ...(d.data() as Task), id: d.id }));
  }
}

export async function listGoalsForUser(
  userId: string,
  filters: ListGoalsFilter = {},
  options?: { repo?: GoalRepository }
): Promise<{
  goals: GoalWithRelations[];
  unlinkedProjects: Project[];
}> {
  const repo = options?.repo || new FirestoreGoalRepository();
  const includeTasks = filters.includeTasks !== false;

  const [allGoals, allMilestones, allProjects, allTasks] = await Promise.all([
    repo.listUserGoals(userId),
    repo.listUserMilestones(userId),
    repo.listUserProjects(userId),
    includeTasks ? repo.listUserTasks(userId) : Promise.resolve([] as Task[]),
  ]);

  let goals = allGoals.filter((g) => g.userId === userId);
  if (filters.status) {
    goals = goals.filter((g) => g.status === filters.status);
  }
  if (filters.category) {
    const catLower = filters.category.trim().toLowerCase();
    goals = goals.filter((g) => g.category.toLowerCase() === catLower);
  }

  const milestones = allMilestones.filter((m) => m.userId === userId);
  const projects = allProjects.filter((p) => p.userId === userId);
  const tasks = allTasks.filter((t) => t.userId === userId);

  const enriched: GoalWithRelations[] = goals
    .sort((a, b) => a.targetDate.localeCompare(b.targetDate))
    .map((g) => {
      const gMilestones = milestones
        .filter((m) => m.goalId === g.id)
        .sort((a, b) => a.order - b.order);
      const gProjects = projects.filter((p) => p.goalId === g.id);
      const gTasks = includeTasks ? tasks.filter((t) => t.goalId === g.id) : [];

      const tasksCompleted = gTasks.filter((t) => t.status === "done").length;
      return {
        ...g,
        milestones: gMilestones,
        projects: gProjects,
        tasks: gTasks,
        stats: {
          milestonesTotal: gMilestones.length,
          milestonesCompleted: gMilestones.filter((m) => m.completed).length,
          tasksTotal: gTasks.length,
          tasksCompleted,
          tasksOpen: gTasks.length - tasksCompleted,
        },
      };
    });

  const unlinkedProjects = projects.filter((p) => !p.goalId);

  return { goals: enriched, unlinkedProjects };
}

