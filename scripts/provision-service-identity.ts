import {
  hashApiKeySha256,
} from "../src/server/auth/service-identity-store";
import { getAdminDb, isFirebaseAdminConfigured } from "../src/server/firebase-admin";
import type { ServiceActorName, ServiceIdentity } from "../src/types";

/**
 * Phase 5B Service Identity Provisioning Helper (STRICTLY DRY-RUN BY DEFAULT).
 *
 * Security invariants:
 *   - Plaintext API keys and HMAC signing secrets are NEVER written to Firestore or printed.
 *   - Firestore stores ONLY `apiKeyHashSha256` and `signingSecretRef` (the Vercel env var NAME).
 *   - Writing to production requires BOTH `--commit` AND `--confirm-provision=YES_PROVISION_IDENTITY`.
 *
 * Example (dry-run):
 *   $env:API_KEY_TO_HASH = "<generated-key>"
 *   npx tsx scripts/provision-service-identity.ts \
 *     --profile hermes_research \
 *     --key-id hermes_research_v1 \
 *     --target-user-id <OWNER_FIREBASE_UID> \
 *     --api-key-env API_KEY_TO_HASH \
 *     --signing-secret-ref HERMES_RESEARCH_SIGNING_SECRET
 */

export const IDENTITY_SCOPE_PROFILES: Record<
  Exclude<ServiceActorName, "ayo_default">,
  string[]
> = {
  hermes_research: [
    "agency:opportunities:read",
    "agency:opportunities:write",
    "agency:contacts:read",
    "agency:contacts:write",
    "agency:activities:read",
    "agency:activities:write",
    "workflows:write",
  ],
  hermes_coordinator: [
    "agency:opportunities:read",
    "agency:contacts:read",
    "agency:activities:read",
    "agency:activities:write",
    "agency:proposals:read",
    "agency:proposals:write",
    "agency:finance:read",
    "agency:executions:read",
    "agency:executions:write",
    "approvals:read",
    "approvals:write",
    "workflows:write",
  ],
};

export function buildServiceIdentityDoc(params: {
  profile: Exclude<ServiceActorName, "ayo_default">;
  keyId: string;
  targetUserId: string;
  plaintextApiKey: string;
  signingSecretRef: string;
  rateLimitPerMinute?: number;
  nowIso?: string;
}): ServiceIdentity {
  if (!/^[a-zA-Z0-9_-]{3,80}$/.test(params.keyId)) {
    throw new Error("keyId must be 3–80 chars [a-zA-Z0-9_-].");
  }
  if (!/^[A-Z][A-Z0-9_]{2,80}$/.test(params.signingSecretRef)) {
    throw new Error("signingSecretRef must be an uppercase env var NAME (e.g. HERMES_RESEARCH_SIGNING_SECRET).");
  }
  if (!params.plaintextApiKey || params.plaintextApiKey.trim().length < 24) {
    throw new Error("API key must be at least 24 characters.");
  }
  if (!params.targetUserId.trim()) {
    throw new Error("targetUserId is required.");
  }

  const nowIso = params.nowIso || new Date().toISOString();
  return {
    keyId: params.keyId,
    actorName: params.profile,
    targetUserId: params.targetUserId.trim(),
    apiKeyHashSha256: hashApiKeySha256(params.plaintextApiKey.trim()),
    signingSecretRef: params.signingSecretRef,
    allowedScopes: [...IDENTITY_SCOPE_PROFILES[params.profile]],
    rateLimitPerMinute: params.rateLimitPerMinute ?? (params.profile === "hermes_research" ? 30 : 60),
    enabled: true,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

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

async function main() {
  const profile = parseArg("profile") as Exclude<ServiceActorName, "ayo_default"> | undefined;
  const keyId = parseArg("key-id");
  const targetUserId = parseArg("target-user-id");
  const apiKeyEnv = parseArg("api-key-env");
  const signingSecretRef = parseArg("signing-secret-ref");
  const rateLimitRaw = parseArg("rate-limit");
  const isCommit = process.argv.includes("--commit");
  const confirm = parseArg("confirm-provision");

  if (profile !== "hermes_research" && profile !== "hermes_coordinator") {
    console.error("--profile must be hermes_research or hermes_coordinator");
    process.exit(1);
  }
  if (!keyId || !targetUserId || !apiKeyEnv || !signingSecretRef) {
    console.error("Required flags: --profile, --key-id, --target-user-id, --api-key-env, --signing-secret-ref");
    process.exit(1);
  }
  const plaintextApiKey = process.env[apiKeyEnv] || "";
  if (!plaintextApiKey) {
    console.error(`Environment variable "${apiKeyEnv}" is empty or unset.`);
    process.exit(1);
  }

  const doc = buildServiceIdentityDoc({
    profile,
    keyId,
    targetUserId,
    plaintextApiKey,
    signingSecretRef,
    rateLimitPerMinute: rateLimitRaw ? Number(rateLimitRaw) : undefined,
  });

  // Safe preview: hash truncated; plaintext key and signing secret NEVER printed
  console.log("=== SERVICE IDENTITY METADATA PREVIEW ===");
  console.log(
    JSON.stringify(
      {
        ...doc,
        apiKeyHashSha256: `${doc.apiKeyHashSha256.slice(0, 12)}... (sha256 hex, 64 chars)`,
      },
      null,
      2
    )
  );

  if (!isCommit) {
    console.log("DRY-RUN COMPLETE: No Firestore document written.");
    return;
  }

  if (confirm !== "YES_PROVISION_IDENTITY") {
    console.error("Refusing --commit without --confirm-provision=YES_PROVISION_IDENTITY");
    process.exit(1);
  }
  if (!isFirebaseAdminConfigured()) {
    console.error("Firebase Admin SDK environment variables are not configured.");
    process.exit(1);
  }

  const db = getAdminDb();
  await db.collection("serviceIdentities").doc(doc.keyId).set(doc);
  console.log(`PROVISIONED serviceIdentities/${doc.keyId} (actor=${doc.actorName}).`);
}

// Run CLI only when executed directly (allows unit test imports safely)
if (require.main === module) {
  main().catch((err) => {
    console.error("Provisioning failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

