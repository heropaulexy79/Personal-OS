import crypto from "node:crypto";
import { getAdminDb } from "@/server/firebase-admin";
import type { ServiceIdentity } from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/auth/service-identity-store.ts must never be imported in browser code."
  );
}

/**
 * Store abstraction for multi-agent service identities (`serviceIdentities/{keyId}`).
 * Default Firestore implementation performs an UNCACHED, strongly consistent point read
 * on every request so revocation and scope downgrades take effect immediately (0s lag).
 */
export interface ServiceIdentityStore {
  getByKeyId(keyId: string): Promise<ServiceIdentity | null>;
}

export class FirestoreServiceIdentityStore implements ServiceIdentityStore {
  async getByKeyId(keyId: string): Promise<ServiceIdentity | null> {
    const db = getAdminDb();
    const snap = await db.collection("serviceIdentities").doc(keyId).get();
    if (!snap.exists) return null;
    return { ...(snap.data() as ServiceIdentity), keyId: snap.id };
  }
}

export class MemoryServiceIdentityStore implements ServiceIdentityStore {
  private identities = new Map<string, ServiceIdentity>();

  set(identity: ServiceIdentity): void {
    this.identities.set(identity.keyId, { ...identity });
  }

  delete(keyId: string): void {
    this.identities.delete(keyId);
  }

  clear(): void {
    this.identities.clear();
  }

  async getByKeyId(keyId: string): Promise<ServiceIdentity | null> {
    const found = this.identities.get(keyId);
    return found ? { ...found, allowedScopes: [...found.allowedScopes] } : null;
  }
}

export function hashApiKeySha256(apiKey: string): string {
  return crypto.createHash("sha256").update(apiKey, "utf8").digest("hex");
}

function cleanEnv(val?: string): string {
  if (!val) return "";
  return val.trim().replace(/^["']|["']$/g, "");
}

/**
 * Resolves a signing secret strictly from server environment variables by reference NAME.
 * Never reads or returns plaintext secrets from Firestore.
 */
export function resolveSigningSecretRef(
  envVarName: string | undefined,
  env: Record<string, string | undefined> = process.env
): { ok: true; secret: string } | { ok: false; missingRef: string } {
  const ref = (envVarName || "").trim();
  if (!ref || !/^[A-Z0-9_]+$/.test(ref)) {
    return { ok: false, missingRef: ref || "<empty>" };
  }
  const secret = cleanEnv(env[ref]);
  if (!secret) {
    return { ok: false, missingRef: ref };
  }
  return { ok: true, secret };
}
