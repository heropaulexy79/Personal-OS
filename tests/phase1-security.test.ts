import test from "node:test";
import assert from "node:assert/strict";
import type { DecodedIdToken } from "firebase-admin/auth";

import { getFirebaseAdminEnvStatus } from "@/server/firebase-admin";
import {
  authenticateAIRequest,
  verifyUserRequest,
} from "@/server/auth/verify-user";
import {
  buildCanonicalAyoPayload,
  computeAyoSignature,
  MemoryNonceStore,
  verifyAyoRequest,
} from "@/server/auth/verify-ayo";
import {
  recordActivityLog,
  sanitizeAuditSummary,
  type AuditLogRecord,
} from "@/server/services/audit-service";
import { resetRateLimitsForTest } from "@/server/rate-limit";

import { GET as statusGET } from "@/app/api/ai/status/route";
import { POST as quickCapturePOST } from "@/app/api/ai/quick-capture/route";
import { POST as dailyInsightPOST } from "@/app/api/ai/daily-insight/route";
import { POST as planDayPOST } from "@/app/api/ai/plan-day/route";
import { POST as chatPOST } from "@/app/api/ai/chat/route";
import { POST as goalBreakdownPOST } from "@/app/api/ai/goal-breakdown/route";
import { POST as weeklyReviewPOST } from "@/app/api/ai/weekly-review/route";

const TEST_AYO_ENV: Record<string, string> = {
  AYO_API_KEY: "test_ayo_api_key_primary_32chars_min",
  AYO_API_KEY_PREVIOUS: "test_ayo_api_key_previous_rotation",
  AYO_SIGNING_SECRET: "test_ayo_signing_secret_primary_32chars",
  AYO_SIGNING_SECRET_PREVIOUS: "test_ayo_signing_secret_previous_rot",
  AYO_TARGET_USER_ID: "uid_owner_999",
  AYO_ALLOWED_SCOPES: "tasks:read,tasks:write,goals:read",
  AYO_AUTH_DISABLED: "false",
};

function makeSignedAyoRequest(params: {
  method?: string;
  url?: string;
  body?: string;
  apiKey?: string;
  signingSecret?: string;
  timestamp?: string;
  nonce?: string;
  channel?: string;
  overrideSignature?: string;
}) {
  const method = params.method || "POST";
  const url = params.url || "https://personal-os.example/api/ayo/v1/tasks";
  const rawBody = params.body ?? JSON.stringify({ title: "Test", userId: "attacker_uid" });
  const timestamp = params.timestamp ?? String(Math.floor(Date.now() / 1000));
  const nonce = params.nonce ?? `nonce_${Math.random().toString(36).slice(2)}_${Date.now()}`;
  const pathname = new URL(url).pathname;
  const canonical = buildCanonicalAyoPayload({
    method,
    pathname,
    timestamp,
    nonce,
    rawBody,
  });
  const signature =
    params.overrideSignature ??
    computeAyoSignature(canonical, params.signingSecret || TEST_AYO_ENV.AYO_SIGNING_SECRET);

  const headers = new Headers({
    "Content-Type": "application/json",
    Authorization: `Bearer ${params.apiKey || TEST_AYO_ENV.AYO_API_KEY}`,
    "X-Ayo-Timestamp": timestamp,
    "X-Ayo-Nonce": nonce,
    "X-Ayo-Signature": signature,
  });
  if (params.channel) headers.set("X-Ayo-Channel", params.channel);

  const req = new Request(url, {
    method,
    headers,
    body: method === "GET" ? undefined : rawBody,
  });
  return { req, rawBody, nonce, timestamp };
}

/* ============================================================================
 * 1. Firebase User Authentication Tests
 * ============================================================================ */

test("Firebase Auth: accepts valid Firebase ID token and extracts UID", async () => {
  const req = new Request("https://personal-os.example/api/ai/chat", {
    method: "POST",
    headers: { Authorization: "Bearer valid_test_token" },
  });

  const result = await verifyUserRequest(req, {
    verifier: async (token) => {
      assert.equal(token, "valid_test_token");
      return {
        uid: "firebase_uid_123",
        email: "owner@example.com",
        email_verified: true,
        iat: 1000,
        exp: 2000,
      } as DecodedIdToken;
    },
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.user.uid, "firebase_uid_123");
    assert.equal(result.user.email, "owner@example.com");
  }
});

test("Firebase Auth: rejects missing Authorization token with 401", async () => {
  const req = new Request("https://personal-os.example/api/ai/chat", { method: "POST" });
  const result = await verifyUserRequest(req);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 401);
    assert.equal(result.code, "missing_token");
  }
});

test("Firebase Auth: rejects invalid Firebase token with 401", async () => {
  const req = new Request("https://personal-os.example/api/ai/chat", {
    method: "POST",
    headers: { Authorization: "Bearer malformed_invalid_token" },
  });
  const result = await verifyUserRequest(req, {
    verifier: async () => {
      const err = new Error("Decoding Firebase ID token failed") as Error & { code?: string };
      err.code = "auth/argument-error";
      throw err;
    },
  });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 401);
    assert.equal(result.code, "invalid_token");
  }
});

test("Firebase Auth: rejects expired Firebase token with 401 expired_token", async () => {
  const req = new Request("https://personal-os.example/api/ai/chat", {
    method: "POST",
    headers: { Authorization: "Bearer expired_test_token" },
  });
  const result = await verifyUserRequest(req, {
    verifier: async () => {
      const err = new Error("Firebase ID token has expired") as Error & { code?: string };
      err.code = "auth/id-token-expired";
      throw err;
    },
  });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 401);
    assert.equal(result.code, "expired_token");
  }
});

test("Firebase Admin Env Check: reports missing env vars cleanly when unset", () => {
  const prevId = process.env.FIREBASE_PROJECT_ID;
  const prevEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const prevKey = process.env.FIREBASE_PRIVATE_KEY;
  delete process.env.FIREBASE_PROJECT_ID;
  delete process.env.FIREBASE_CLIENT_EMAIL;
  delete process.env.FIREBASE_PRIVATE_KEY;

  const status = getFirebaseAdminEnvStatus();
  assert.equal(status.configured, false);
  assert.deepEqual(status.missing, [
    "FIREBASE_PROJECT_ID",
    "FIREBASE_CLIENT_EMAIL",
    "FIREBASE_PRIVATE_KEY",
  ]);

  if (prevId !== undefined) process.env.FIREBASE_PROJECT_ID = prevId;
  if (prevEmail !== undefined) process.env.FIREBASE_CLIENT_EMAIL = prevEmail;
  if (prevKey !== undefined) process.env.FIREBASE_PRIVATE_KEY = prevKey;
});

/* ============================================================================
 * 2. Ayo Server-to-Server Authentication Tests
 * ============================================================================ */

test("Ayo Auth: accepts valid signature, resolves server-pinned userId, and supports rotation", async () => {
  const nonceStore = new MemoryNonceStore();
  const { req, rawBody } = makeSignedAyoRequest({
    channel: "telegram",
    body: JSON.stringify({ title: "Create task", userId: "spoofed_uid" }),
  });

  const result = await verifyAyoRequest(req, "tasks:write", {
    rawBody,
    nonceStore,
    env: TEST_AYO_ENV,
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.context.actor, "ayo");
    // Must ALWAYS resolve authoritative server-side userId, never spoofed body userId
    assert.equal(result.context.userId, "uid_owner_999");
    assert.equal(result.context.channel, "telegram");
  }

  // Rotation key & previous signing secret should also be accepted seamlessly
  const rot = makeSignedAyoRequest({
    apiKey: TEST_AYO_ENV.AYO_API_KEY_PREVIOUS,
    signingSecret: TEST_AYO_ENV.AYO_SIGNING_SECRET_PREVIOUS,
  });
  const rotResult = await verifyAyoRequest(rot.req, "tasks:read", {
    rawBody: rot.rawBody,
    nonceStore,
    env: TEST_AYO_ENV,
  });
  assert.equal(rotResult.ok, true);
});

test("Ayo Auth: rejects invalid signature and body tampering with 401", async () => {
  const nonceStore = new MemoryNonceStore();
  const { req, rawBody } = makeSignedAyoRequest({
    overrideSignature: "a".repeat(64),
  });
  const res1 = await verifyAyoRequest(req, "tasks:write", {
    rawBody,
    nonceStore,
    env: TEST_AYO_ENV,
  });
  assert.equal(res1.ok, false);
  if (!res1.ok) {
    assert.equal(res1.status, 401);
    assert.equal(res1.code, "invalid_signature");
  }

  // Tampered body after signing
  const signed = makeSignedAyoRequest({ body: JSON.stringify({ title: "Original" }) });
  const res2 = await verifyAyoRequest(signed.req, "tasks:write", {
    rawBody: JSON.stringify({ title: "Tampered" }),
    nonceStore,
    env: TEST_AYO_ENV,
  });
  assert.equal(res2.ok, false);
  if (!res2.ok) {
    assert.equal(res2.status, 401);
    assert.equal(res2.code, "invalid_signature");
  }
});

test("Ayo Auth: rejects expired timestamp (>5 minutes old) with 401", async () => {
  const nonceStore = new MemoryNonceStore();
  const sixMinutesAgo = String(Math.floor(Date.now() / 1000) - 361);
  const { req, rawBody } = makeSignedAyoRequest({ timestamp: sixMinutesAgo });

  const result = await verifyAyoRequest(req, "tasks:read", {
    rawBody,
    nonceStore,
    env: TEST_AYO_ENV,
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 401);
    assert.equal(result.code, "expired_timestamp");
  }
});

test("Ayo Auth: rejects reused nonce (replay attack) with 401", async () => {
  const nonceStore = new MemoryNonceStore();
  const fixedNonce = "fixed_replay_nonce_1234567890";
  const first = makeSignedAyoRequest({ nonce: fixedNonce });
  const second = makeSignedAyoRequest({ nonce: fixedNonce });

  const r1 = await verifyAyoRequest(first.req, "tasks:read", {
    rawBody: first.rawBody,
    nonceStore,
    env: TEST_AYO_ENV,
  });
  assert.equal(r1.ok, true);

  const r2 = await verifyAyoRequest(second.req, "tasks:read", {
    rawBody: second.rawBody,
    nonceStore,
    env: TEST_AYO_ENV,
  });
  assert.equal(r2.ok, false);
  if (!r2.ok) {
    assert.equal(r2.status, 401);
    assert.equal(r2.code, "reused_nonce");
  }
});

test("Ayo Auth: rejects incorrect permission scope with 403", async () => {
  const nonceStore = new MemoryNonceStore();
  const { req, rawBody } = makeSignedAyoRequest({});

  const result = await verifyAyoRequest(req, "notes:read_authorized", {
    rawBody,
    nonceStore,
    env: TEST_AYO_ENV,
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 403);
    assert.equal(result.code, "insufficient_scope");
  }
});

test("Ayo Auth: rejects missing environment variables with 503 and revoked key with 403", async () => {
  const nonceStore = new MemoryNonceStore();
  const { req, rawBody } = makeSignedAyoRequest({});

  const missingRes = await verifyAyoRequest(req, "tasks:read", {
    rawBody,
    nonceStore,
    env: {},
  });
  assert.equal(missingRes.ok, false);
  if (!missingRes.ok) {
    assert.equal(missingRes.status, 503);
    assert.equal(missingRes.code, "ayo_not_configured");
  }

  const revokedRes = await verifyAyoRequest(req, "tasks:read", {
    rawBody,
    nonceStore,
    env: { ...TEST_AYO_ENV, AYO_AUTH_DISABLED: "true" },
  });
  assert.equal(revokedRes.ok, false);
  if (!revokedRes.ok) {
    assert.equal(revokedRes.status, 403);
    assert.equal(revokedRes.code, "ayo_revoked");
  }
});

/* ============================================================================
 * 3. Audit Service Tests
 * ============================================================================ */

test("Audit Service: records structured log and redacts sensitive secrets", async () => {
  const captured: AuditLogRecord[] = [];
  const rec = await recordActivityLog(
    {
      userId: "uid_owner_999",
      actor: "ayo",
      action: "tasks.create",
      resourceType: "task",
      resourceId: "task_abc",
      requestId: "req_123",
      channel: "telegram",
      status: "success",
      summary: "Created task using Bearer secret_jwt_token and api_key=gsk_supersecret123456",
    },
    {
      writer: {
        async write(record) {
          captured.push(record);
        },
      },
    }
  );

  assert.equal(captured.length, 1);
  assert.equal(rec.userId, "uid_owner_999");
  assert.equal(rec.actor, "ayo");
  assert.equal(rec.summary.includes("secret_jwt_token"), false);
  assert.equal(rec.summary.includes("gsk_supersecret123456"), false);
  assert.equal(rec.summary.includes("[REDACTED]"), true);
  assert.equal(sanitizeAuditSummary("password=mysecret").includes("mysecret"), false);
});

/* ============================================================================
 * 4. Existing AI Routes Security, Demo Mode & Rate Limiting Tests
 * ============================================================================ */

test("AI Routes: unauthenticated requests without Demo header are rejected with 401", async () => {
  resetRateLimitsForTest();
  const routes: Array<() => Promise<Response>> = [
    () => statusGET(new Request("https://personal-os.example/api/ai/status")),
    () =>
      quickCapturePOST(
        new Request("https://personal-os.example/api/ai/quick-capture", {
          method: "POST",
          body: JSON.stringify({ input: "test" }),
        })
      ),
    () =>
      dailyInsightPOST(
        new Request("https://personal-os.example/api/ai/daily-insight", {
          method: "POST",
          body: JSON.stringify({}),
        })
      ),
    () =>
      planDayPOST(
        new Request("https://personal-os.example/api/ai/plan-day", {
          method: "POST",
          body: JSON.stringify({}),
        })
      ),
    () =>
      chatPOST(
        new Request("https://personal-os.example/api/ai/chat", {
          method: "POST",
          body: JSON.stringify({ message: "hi" }),
        })
      ),
    () =>
      goalBreakdownPOST(
        new Request("https://personal-os.example/api/ai/goal-breakdown", {
          method: "POST",
          body: JSON.stringify({}),
        })
      ),
    () =>
      weeklyReviewPOST(
        new Request("https://personal-os.example/api/ai/weekly-review", {
          method: "POST",
          body: JSON.stringify({}),
        })
      ),
  ];

  for (const call of routes) {
    const res = await call();
    assert.equal(res.status, 401);
  }
});

test("AI Routes: Demo Mode works in strict mock-only mode (never uses live Groq) and rate-limits", async () => {
  resetRateLimitsForTest();
  const prevGroq = process.env.GROQ_API_KEY;
  // Even if GROQ_API_KEY is present, Demo Mode MUST remain mock-only
  process.env.GROQ_API_KEY = "gsk_fake_key_must_not_be_called_in_demo";

  const statusRes = await statusGET(
    new Request("https://personal-os.example/api/ai/status", {
      headers: { "X-Demo-Mode": "true", "x-forwarded-for": "198.51.100.10" },
    })
  );
  assert.equal(statusRes.status, 200);
  const statusJson = await statusRes.json();
  assert.equal(statusJson.configured, false);
  assert.equal(statusJson.demoMode, true);

  const qcRes = await quickCapturePOST(
    new Request("https://personal-os.example/api/ai/quick-capture", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Demo-Mode": "true",
        "x-forwarded-for": "198.51.100.10",
      },
      body: JSON.stringify({
        input: "Finish report by tomorrow high priority",
        today: "2026-12-02",
        projects: [],
        goals: [],
        categories: ["Career"],
      }),
    })
  );
  assert.equal(qcRes.status, 200);
  const qcJson = await qcRes.json();
  assert.equal(qcJson.mode, "mock");
  assert.equal(qcJson.parsed.priority, "high");

  // Rate limit check via authenticateAIRequest
  const rlReq = () =>
    new Request("https://personal-os.example/api/ai/chat", {
      method: "POST",
      headers: { "X-Demo-Mode": "true", "x-forwarded-for": "198.51.100.77" },
    });
  const a1 = await authenticateAIRequest(rlReq(), "test-rl", {
    demoRateLimit: { maxRequests: 2, windowMs: 60_000 },
  });
  const a2 = await authenticateAIRequest(rlReq(), "test-rl", {
    demoRateLimit: { maxRequests: 2, windowMs: 60_000 },
  });
  const a3 = await authenticateAIRequest(rlReq(), "test-rl", {
    demoRateLimit: { maxRequests: 2, windowMs: 60_000 },
  });
  assert.equal(a1.ok, true);
  assert.equal(a2.ok, true);
  assert.equal(a3.ok, false);
  if (!a3.ok) {
    assert.equal(a3.response.status, 429);
  }

  if (prevGroq !== undefined) process.env.GROQ_API_KEY = prevGroq;
  else delete process.env.GROQ_API_KEY;
});

