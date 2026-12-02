import {
  cert,
  getApp,
  getApps,
  initializeApp,
  type App,
} from "firebase-admin/app";
import type { Auth } from "firebase-admin/auth";
import { getFirestore, type Firestore } from "firebase-admin/firestore";

if (typeof window !== "undefined") {
  throw new Error("src/server/firebase-admin.ts must never be imported in browser code.");
}

const ADMIN_APP_NAME = "personal-os-admin";

function cleanEnv(value?: string): string {
  if (!value) return "";
  return value.trim().replace(/^["']|["']$/g, "");
}

function normalizePrivateKey(raw?: string): string {
  const cleaned = cleanEnv(raw);
  if (!cleaned) return "";
  // Handle Vercel / dotenv escaped newlines (\n or \\n) as well as literal multiline PEM keys
  return cleaned
    .replace(/\\\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\r\n/g, "\n");
}

export function getFirebaseAdminEnvStatus(): {
  configured: boolean;
  missing: string[];
} {
  const missing: string[] = [];
  if (!cleanEnv(process.env.FIREBASE_PROJECT_ID)) missing.push("FIREBASE_PROJECT_ID");
  if (!cleanEnv(process.env.FIREBASE_CLIENT_EMAIL)) missing.push("FIREBASE_CLIENT_EMAIL");
  if (!normalizePrivateKey(process.env.FIREBASE_PRIVATE_KEY)) missing.push("FIREBASE_PRIVATE_KEY");
  return { configured: missing.length === 0, missing };
}

export function isFirebaseAdminConfigured(): boolean {
  return getFirebaseAdminEnvStatus().configured;
}

const globalForFirebaseAdmin = globalThis as unknown as {
  __personalOsAdminApp?: App;
  __personalOsAdminAuth?: Auth;
  __personalOsAdminDb?: Firestore;
};

function getOrInitAdminApp(): App {
  if (globalForFirebaseAdmin.__personalOsAdminApp) {
    return globalForFirebaseAdmin.__personalOsAdminApp;
  }

  const existing = getApps().find((a) => a.name === ADMIN_APP_NAME);
  if (existing) {
    globalForFirebaseAdmin.__personalOsAdminApp = existing;
    return existing;
  }

  const { configured, missing } = getFirebaseAdminEnvStatus();
  if (!configured) {
    throw new Error(
      `Firebase Admin SDK is not configured. Missing environment variables: ${missing.join(", ")}`
    );
  }

  const projectId = cleanEnv(process.env.FIREBASE_PROJECT_ID);
  const clientEmail = cleanEnv(process.env.FIREBASE_CLIENT_EMAIL);
  const privateKey = normalizePrivateKey(process.env.FIREBASE_PRIVATE_KEY);

  const app = initializeApp(
    {
      credential: cert({
        projectId,
        clientEmail,
        privateKey,
      }),
      projectId,
    },
    ADMIN_APP_NAME
  );

  globalForFirebaseAdmin.__personalOsAdminApp = app;
  return app;
}

export function getAdminAuth(): Auth {
  if (!globalForFirebaseAdmin.__personalOsAdminAuth) {
    const app = getOrInitAdminApp();
    // Lazy-load firebase-admin/auth so Firestore-only routes (/api/ayo/v1/*) never load jwks-rsa/jose
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getAuth } = require("firebase-admin/auth") as typeof import("firebase-admin/auth");
    globalForFirebaseAdmin.__personalOsAdminAuth = getAuth(app);
  }
  return globalForFirebaseAdmin.__personalOsAdminAuth;
}

export function getAdminDb(): Firestore {
  if (!globalForFirebaseAdmin.__personalOsAdminDb) {
    const app = getOrInitAdminApp();
    globalForFirebaseAdmin.__personalOsAdminDb = getFirestore(app);
  }
  return globalForFirebaseAdmin.__personalOsAdminDb;
}

export function getAdminAppInstance(): App | null {
  try {
    return getApp(ADMIN_APP_NAME);
  } catch {
    return null;
  }
}

