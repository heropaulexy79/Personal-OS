import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCanonicalAyoPayload,
  computeAyoSignature,
  MemoryNonceStore,
  verifyAyoRequest,
} from "../src/server/auth/verify-ayo";
import {
  hashApiKeySha256,
  MemoryServiceIdentityStore,
  resolveSigningSecretRef,
} from "../src/server/auth/service-identity-store";
import { MemoryRateLimiter } from "../src/server/rate-limit";
import {
  buildIdempotencyRecord,
  canonicalizeEndpoint,
  computeRequestBodyHash,
  IdempotencyConflictError,
  MemoryIdempotencyStore,
} from "../src/server/services/idempotency";
import {
  buildAuditLogRecord,
  buildDeterministicAuditLogId,
} from "../src/server/services/audit-service";
import { isAllowedWorkflowKey } from "../src/server/services/workflow-service";
import type { ServiceIdentity } from "../src/types";

const TARGET_UID = "owner_uid_123";
const KEY_PRIMARY = "research_key_primary_0123456789abcdef";
const KEY_NEW = "research_key_rotated_fedcba9876543210";
const SECRET_PRIMARY = "research_hmac_secret_primary_0123456789";
const SECRET_NEW = "research_hmac_secret_rotated_9876543210";

function makeSignedRequest(params: {
  method?: string;
  url?: string;
  body?: string;
  keyId?: string;
  apiKey?: string;
  signingSecret?: string;
  nonce?: string;
  timestamp?: string;
  idempotencyKey?: string;
}): Request {
  const method = params.method || "POST";
  const url = params.url || "https://personal-os.example/api/ayo/v1/agency/opportunities";
  const body = params.body ?? JSON.stringify({ title: "Lead A" });
  const timestamp = params.timestamp || String(Math.floor(Date.now() / 1000));
  const nonce = params.nonce || `nonce_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
  const pathname = new URL(url).pathname;
  const canonical = buildCanonicalAyoPayload({
    method,
    pathname,
    timestamp,
    nonce,
    rawBody: body,
  });
  const sig = computeAyoSignature(canonical, params.signingSecret || SECRET_PRIMARY);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${params.apiKey || KEY_PRIMARY}`,
    "X-Ayo-Timestamp": timestamp,
    "X-Ayo-Nonce": nonce,
    "X-Ayo-Signature": sig,
    "Content-Type": "application/json",
  };
  if (params.keyId) headers["X-Ayo-Key-Id"] = params.keyId;
  if (params.idempotencyKey) headers["Idempotency-Key"] = params.idempotencyKey;

  return new Request(url, {
    method,
    headers,
    ...(method !== "GET" ? { body } : {}),
  });
}

function seedIdentity(overrides?: Partial<ServiceIdentity>): ServiceIdentity {
  return {
    keyId: "hermes_research_v1",
    actorName: "hermes_research",
    targetUserId: TARGET_UID,
    apiKeyHashSha256: hashApiKeySha256(KEY_PRIMARY),
    signingSecretRef: "HERMES_RESEARCH_SIGNING_SECRET",
    allowedScopes: [
      "agency:opportunities:read",
      "agency:opportunities:write",
      "agency:contacts:read",
      "agency:contacts:write",
      "agency:activities:write",
    ],
    rateLimitPerMinute: 10,
    enabled: true,
    createdAt: "2026-12-29T00:00:00.000Z",
    updatedAt: "2026-12-29T00:00:00.000Z",
    ...overrides,
  };
}

test("ServiceIdentity: authenticates valid X-Ayo-Key-Id and isolates scopes", async () => {
  const store = new MemoryServiceIdentityStore();
  store.set(seedIdentity());
  const nonces = new MemoryNonceStore();
  const limiter = new MemoryRateLimiter();
  const env = { HERMES_RESEARCH_SIGNING_SECRET: SECRET_PRIMARY };

  const okRes = await verifyAyoRequest(
    makeSignedRequest({ keyId: "hermes_research_v1" }),
    "agency:opportunities:write",
    { identityStore: store, nonceStore: nonces, rateLimiter: limiter, env }
  );
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.context.actorName, "hermes_research");
    assert.equal(okRes.context.keyId, "hermes_research_v1");
    assert.equal(okRes.context.userId, TARGET_UID);
  }

  // Research identity MUST be rejected from finance/proposals/executions scopes
  const deniedRes = await verifyAyoRequest(
    makeSignedRequest({ keyId: "hermes_research_v1" }),
    "agency:finance:read",
    { identityStore: store, nonceStore: nonces, rateLimiter: limiter, env }
  );
  assert.equal(deniedRes.ok, false);
  if (!deniedRes.ok) {
    assert.equal(deniedRes.status, 403);
    assert.equal(deniedRes.code, "insufficient_scope");
  }
});

test("ServiceIdentity: immediate revocation (0s lag) and missing secret ref fails closed 503", async () => {
  const store = new MemoryServiceIdentityStore();
  store.set(seedIdentity());
  const nonces = new MemoryNonceStore();
  const limiter = new MemoryRateLimiter();
  const env = { HERMES_RESEARCH_SIGNING_SECRET: SECRET_PRIMARY };

  // Active first
  const r1 = await verifyAyoRequest(
    makeSignedRequest({ keyId: "hermes_research_v1" }),
    "agency:opportunities:read",
    { identityStore: store, nonceStore: nonces, rateLimiter: limiter, env }
  );
  assert.equal(r1.ok, true);

  // Immediately revoke -> next request MUST fail 403 identity_revoked
  store.set(seedIdentity({ enabled: false, revokedAt: "2026-12-29T00:01:00.000Z" }));
  const r2 = await verifyAyoRequest(
    makeSignedRequest({ keyId: "hermes_research_v1" }),
    "agency:opportunities:read",
    { identityStore: store, nonceStore: nonces, rateLimiter: limiter, env }
  );
  assert.equal(r2.ok, false);
  if (!r2.ok) {
    assert.equal(r2.status, 403);
    assert.equal(r2.code, "identity_revoked");
  }

  // Missing env var secret ref -> fail closed 503
  store.set(seedIdentity());
  const r3 = await verifyAyoRequest(
    makeSignedRequest({ keyId: "hermes_research_v1" }),
    "agency:opportunities:read",
    { identityStore: store, nonceStore: nonces, rateLimiter: limiter, env: {} }
  );
  assert.equal(r3.ok, false);
  if (!r3.ok) {
    assert.equal(r3.status, 503);
    assert.equal(r3.code, "secret_ref_missing");
  }

  assert.equal(resolveSigningSecretRef("bad-name", { "bad-name": "x" }).ok, false);
});

test("ServiceIdentity: supports dual-slot zero-downtime key rotation and cutoff", async () => {
  const store = new MemoryServiceIdentityStore();
  store.set(
    seedIdentity({
      apiKeyHashSha256: hashApiKeySha256(KEY_NEW),
      signingSecretRef: "HERMES_RESEARCH_SIGNING_SECRET_V2",
      previousApiKeyHashSha256: hashApiKeySha256(KEY_PRIMARY),
      previousSigningSecretRef: "HERMES_RESEARCH_SIGNING_SECRET",
    })
  );
  const nonces = new MemoryNonceStore();
  const limiter = new MemoryRateLimiter();
  const env = {
    HERMES_RESEARCH_SIGNING_SECRET: SECRET_PRIMARY,
    HERMES_RESEARCH_SIGNING_SECRET_V2: SECRET_NEW,
  };

  // Both old and new succeed during overlap
  const oldOk = await verifyAyoRequest(
    makeSignedRequest({
      keyId: "hermes_research_v1",
      apiKey: KEY_PRIMARY,
      signingSecret: SECRET_PRIMARY,
    }),
    "agency:opportunities:read",
    { identityStore: store, nonceStore: nonces, rateLimiter: limiter, env }
  );
  assert.equal(oldOk.ok, true);

  const newOk = await verifyAyoRequest(
    makeSignedRequest({
      keyId: "hermes_research_v1",
      apiKey: KEY_NEW,
      signingSecret: SECRET_NEW,
    }),
    "agency:opportunities:read",
    { identityStore: store, nonceStore: nonces, rateLimiter: limiter, env }
  );
  assert.equal(newOk.ok, true);

  // Clear previous slot -> old key immediately rejected 401
  store.set(
    seedIdentity({
      apiKeyHashSha256: hashApiKeySha256(KEY_NEW),
      signingSecretRef: "HERMES_RESEARCH_SIGNING_SECRET_V2",
    })
  );
  const oldRejected = await verifyAyoRequest(
    makeSignedRequest({
      keyId: "hermes_research_v1",
      apiKey: KEY_PRIMARY,
      signingSecret: SECRET_PRIMARY,
    }),
    "agency:opportunities:read",
    { identityStore: store, nonceStore: nonces, rateLimiter: limiter, env }
  );
  assert.equal(oldRejected.ok, false);
  if (!oldRejected.ok) {
    assert.equal(oldRejected.status, 401);
  }
});

test("ServiceIdentity: enforces per-identity rate limiting (429)", async () => {
  const store = new MemoryServiceIdentityStore();
  store.set(seedIdentity({ rateLimitPerMinute: 2 }));
  const nonces = new MemoryNonceStore();
  const limiter = new MemoryRateLimiter();
  const env = { HERMES_RESEARCH_SIGNING_SECRET: SECRET_PRIMARY };
  const nowMs = Date.now();

  const r1 = await verifyAyoRequest(
    makeSignedRequest({ keyId: "hermes_research_v1" }),
    "agency:opportunities:read",
    { identityStore: store, nonceStore: nonces, rateLimiter: limiter, env, nowMs }
  );
  const r2 = await verifyAyoRequest(
    makeSignedRequest({ keyId: "hermes_research_v1" }),
    "agency:opportunities:read",
    { identityStore: store, nonceStore: nonces, rateLimiter: limiter, env, nowMs }
  );
  const r3 = await verifyAyoRequest(
    makeSignedRequest({ keyId: "hermes_research_v1" }),
    "agency:opportunities:read",
    { identityStore: store, nonceStore: nonces, rateLimiter: limiter, env, nowMs }
  );

  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r3.ok, false);
  if (!r3.ok) {
    assert.equal(r3.status, 429);
    assert.equal(r3.code, "rate_limited");
    assert.ok((r3.retryAfterSeconds ?? 0) >= 1);
  }
});

test("Idempotency: enforces exact 5-dimension matching and canonical query ordering", () => {
  const store = new MemoryIdempotencyStore();
  const endpointA = canonicalizeEndpoint(
    "https://personal-os.example/api/ayo/v1/agency/opportunities/?b=2&a=1"
  );
  const endpointB = canonicalizeEndpoint(
    "https://personal-os.example/api/ayo/v1/agency/opportunities?a=1&b=2"
  );
  assert.equal(endpointA, endpointB);

  const bodyHash = computeRequestBodyHash('{"b":2,"a":1}');
  assert.equal(bodyHash, computeRequestBodyHash({ a: 1, b: 2 }));

  const baseInput = {
    actor: "hermes_research",
    userId: TARGET_UID,
    key: "idem_key_001",
    httpMethod: "POST",
    canonicalEndpoint: endpointA,
    requestBodyHash: bodyHash,
  };

  assert.equal(store.check(baseInput).hit, false);
  store.save(
    buildIdempotencyRecord({
      ...baseInput,
      resourceId: "opp_1",
      responseStatus: 201,
      responseSnapshot: { id: "opp_1" },
    })
  );

  // Exact match replays
  const replay = store.check({ ...baseInput, canonicalEndpoint: endpointB });
  assert.equal(replay.hit, true);
  if (replay.hit) {
    assert.equal(replay.record.resourceId, "opp_1");
  }

  // Mismatch on httpMethod -> 409
  assert.throws(
    () => store.check({ ...baseInput, httpMethod: "PATCH" }),
    (err: unknown) => err instanceof IdempotencyConflictError && err.status === 409
  );

  // Mismatch on canonicalEndpoint -> 409
  assert.throws(
    () => store.check({ ...baseInput, canonicalEndpoint: "/api/ayo/v1/agency/contacts" }),
    (err: unknown) => err instanceof IdempotencyConflictError && err.status === 409
  );

  // Mismatch on requestBodyHash -> 409
  assert.throws(
    () =>
      store.check({
        ...baseInput,
        requestBodyHash: computeRequestBodyHash({ a: 1, b: 999 }),
      }),
    (err: unknown) => err instanceof IdempotencyConflictError && err.status === 409
  );
});

test("Audit & Workflow: deterministic log IDs prevent tx-retry duplicates and workflow key allowed", () => {
  const id1 = buildDeterministicAuditLogId("req_abc", "agency.invoice.issue");
  const id2 = buildDeterministicAuditLogId("req_abc", "agency.invoice.issue");
  const id3 = buildDeterministicAuditLogId("req_abc", "agency.payment.record");
  assert.equal(id1, id2);
  assert.notEqual(id1, id3);

  const rec = buildAuditLogRecord(
    {
      userId: TARGET_UID,
      actor: "ayo",
      action: "agency.opportunity.create",
      resourceType: "agencyOpportunity",
      requestId: "req_xyz",
      channel: "api",
      status: "success",
      summary: "Created lead with token=secret_should_be_redacted",
    },
    { deterministic: true }
  );
  assert.equal(rec.id, buildDeterministicAuditLogId("req_xyz", "agency.opportunity.create"));
  assert.equal(rec.summary.includes("secret_should_be_redacted"), false);
  assert.equal(rec.summary.includes("[REDACTED]"), true);

  assert.equal(isAllowedWorkflowKey("agency_lead_generation"), true);
  assert.equal(isAllowedWorkflowKey("unknown_workflow"), false);
});

