import fs from "node:fs";
import path from "node:path";
import {
  buildAgencyMigrationPlan,
  type RawVpsEvent,
  type RawVpsFreelanceLead,
  type RawVpsProspect,
} from "../src/server/services/agency-migration";
import { getAdminDb, isFirebaseAdminConfigured } from "../src/server/firebase-admin";

/**
 * Phase 4 Historical Migration CLI (STRICTLY DRY-RUN BY DEFAULT).
 *
 * Usage (dry-run — ZERO Firestore writes):
 *   npx tsx scripts/migrate-agency-history.ts \
 *     --user-id <TARGET_UID> \
 *     --prospects ./tmp/agency-prospects.jsonl \
 *     --freelance ./tmp/agency-freelance.jsonl \
 *     [--events ./tmp/events.json]
 *
 * Commit mode (requires explicit confirmation token AND staging/prod Admin env):
 *   npx tsx scripts/migrate-agency-history.ts ... --commit --confirm-commit=I_HAVE_VERIFIED_DRY_RUN
 */

function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const eqHit = process.argv.find((a) => a.startsWith(prefix));
  if (eqHit) return eqHit.slice(prefix.length);
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith("--")) {
    return process.argv[idx + 1];
  }
  return undefined;
}

function readJsonl<T>(filePath: string): T[] {
  const abs = path.resolve(filePath);
  const lines = fs
    .readFileSync(abs, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.map((line, i) => {
    try {
      return JSON.parse(line) as T;
    } catch (err) {
      throw new Error(`Invalid JSON on line ${i + 1} of ${abs}: ${String(err)}`);
    }
  });
}

async function main() {
  const userId = parseArg("user-id");
  const prospectsPath = parseArg("prospects");
  const freelancePath = parseArg("freelance");
  const eventsPath = parseArg("events");
  const isCommit = process.argv.includes("--commit");
  const confirmToken = parseArg("confirm-commit");

  if (!userId || !prospectsPath || !freelancePath) {
    console.error("Missing required flags: --user-id, --prospects, --freelance");
    process.exit(1);
  }

  const prospects = readJsonl<RawVpsProspect>(prospectsPath);
  const freelanceLeads = readJsonl<RawVpsFreelanceLead>(freelancePath);
  const events = eventsPath
    ? (JSON.parse(fs.readFileSync(path.resolve(eventsPath), "utf8")) as RawVpsEvent[])
    : [];

  const plan = buildAgencyMigrationPlan({ userId, prospects, freelanceLeads, events });
  console.log("=== AGENCY CRM MIGRATION PLAN ===");
  console.log(JSON.stringify(plan.stats, null, 2));
  if (plan.skipped.length > 0) {
    console.log("Skipped rows:", JSON.stringify(plan.skipped, null, 2));
  }

  if (!isCommit) {
    console.log("DRY-RUN COMPLETE: Zero Firestore writes executed.");
    return;
  }

  if (confirmToken !== "I_HAVE_VERIFIED_DRY_RUN") {
    console.error(
      "Refusing --commit without --confirm-commit=I_HAVE_VERIFIED_DRY_RUN"
    );
    process.exit(1);
  }
  if (!isFirebaseAdminConfigured()) {
    console.error("Firebase Admin SDK environment variables are not configured.");
    process.exit(1);
  }

  const db = getAdminDb();
  const docs: Array<{ col: string; id: string; data: unknown }> = [
    ...plan.contacts.map((c) => ({ col: "agencyContacts", id: c.id, data: c })),
    ...plan.opportunities.map((o) => ({ col: "agencyOpportunities", id: o.id, data: o })),
    ...plan.activities.map((a) => ({ col: "agencyActivities", id: a.id, data: a })),
  ];

  // Chunked atomic batches <= 450 ops (v1.3 §8); use create() fallback / skip existing for idempotency
  let created = 0;
  let existing = 0;
  for (let i = 0; i < docs.length; i += 450) {
    const chunk = docs.slice(i, i + 450);
    const refs = chunk.map((d) => db.collection(d.col).doc(d.id));
    const snaps = await db.getAll(...refs);
    const batch = db.batch();
    let ops = 0;
    snaps.forEach((snap, idx) => {
      if (snap.exists) {
        existing++;
      } else {
        batch.create(refs[idx], chunk[idx].data as FirebaseFirestore.DocumentData);
        created++;
        ops++;
      }
    });
    if (ops > 0) {
      await batch.commit();
    }
  }

  console.log(`COMMIT COMPLETE: created=${created}, alreadyExisted=${existing}, planSha256=${plan.stats.planSha256}`);
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});

