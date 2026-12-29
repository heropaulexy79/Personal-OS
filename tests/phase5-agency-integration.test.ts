import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildServiceIdentityDoc,
  IDENTITY_SCOPE_PROFILES,
} from "../scripts/provision-service-identity";
import {
  buildCanonicalAyoPayload,
  computeAyoSignature,
  MemoryNonceStore,
  verifyAyoRequest,
} from "../src/server/auth/verify-ayo";
import { MemoryServiceIdentityStore } from "../src/server/auth/service-identity-store";
import { MemoryRateLimiter } from "../src/server/rate-limit";
import { isContactRestricted } from "../src/server/services/agency-errors";
import { computeAndValidateQualification } from "../src/server/services/agency-opportunity-service";
import { isAllowedWorkflowKey } from "../src/server/services/workflow-service";

const OWNER_UID = "owner_uid_p5_synthetic";
const RES_KEY = "res_synth_api_key_0123456789abcdef";
const RES_SECRET = "res_synth_hmac_secret_0123456789ab";
const CRD_KEY = "crd_synth_api_key_fedcba9876543210";
const CRD_SECRET = "crd_synth_hmac_secret_9876543210fe";

function signReq(params: {
  method: string;
  url: string;
  keyId: string;
  apiKey: string;
  secret: string;
  body?: string;
  nonce?: string;
  timestamp?: string;
}): Request {
  const body = params.body ?? "";
  const timestamp = params.timestamp ?? String(Math.floor(Date.now() / 1000));
  const nonce = params.nonce ?? `p5_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
  const pathname = new URL(params.url).pathname;
  const canonical = buildCanonicalAyoPayload({
    method: params.method,
    pathname,
    timestamp,
    nonce,
    rawBody: body,
  });
  const sig = computeAyoSignature(canonical, params.secret);
  return new Request(params.url, {
    method: params.method,
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "X-Ayo-Key-Id": params.keyId,
      "X-Ayo-Timestamp": timestamp,
      "X-Ayo-Nonce": nonce,
      "X-Ayo-Signature": sig,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(params.method !== "GET" && body ? { body } : {}),
  });
}

test("Phase 5B: Service identity profiles enforce strict least privilege and hash keys", () => {
  const research = buildServiceIdentityDoc({
    profile: "hermes_research",
    keyId: "hermes_research_v1",
    targetUserId: OWNER_UID,
    plaintextApiKey: RES_KEY,
    signingSecretRef: "HERMES_RESEARCH_SIGNING_SECRET",
  });
  assert.notEqual(research.apiKeyHashSha256, RES_KEY);
  assert.equal(research.apiKeyHashSha256.length, 64);
  assert.equal(research.signingSecretRef, "HERMES_RESEARCH_SIGNING_SECRET");
  assert.ok(!IDENTITY_SCOPE_PROFILES.hermes_research.includes("agency:finance:read"));
  assert.ok(!IDENTITY_SCOPE_PROFILES.hermes_research.includes("agency:proposals:write"));
  assert.ok(!IDENTITY_SCOPE_PROFILES.hermes_research.includes("agency:executions:write"));
  assert.ok(!IDENTITY_SCOPE_PROFILES.hermes_research.includes("approvals:write"));

  const coord = buildServiceIdentityDoc({
    profile: "hermes_coordinator",
    keyId: "hermes_coordinator_v1",
    targetUserId: OWNER_UID,
    plaintextApiKey: CRD_KEY,
    signingSecretRef: "HERMES_COORDINATOR_SIGNING_SECRET",
  });
  assert.ok(coord.allowedScopes.includes("agency:executions:write"));
  assert.ok(coord.allowedScopes.includes("agency:finance:read"));
  assert.ok(!coord.allowedScopes.includes("agency:opportunities:write"));
  assert.ok(!coord.allowedScopes.includes("agency:contacts:write"));

  // Reject plaintext secret passed as signingSecretRef
  assert.throws(() =>
    buildServiceIdentityDoc({
      profile: "hermes_research",
      keyId: "bad_ref_v1",
      targetUserId: OWNER_UID,
      plaintextApiKey: RES_KEY,
      signingSecretRef: "lowercase-or-secret-value",
    })
  );
  // Reject short API key
  assert.throws(() =>
    buildServiceIdentityDoc({
      profile: "hermes_research",
      keyId: "short_v1",
      targetUserId: OWNER_UID,
      plaintextApiKey: "too-short",
      signingSecretRef: "HERMES_RESEARCH_SIGNING_SECRET",
    })
  );
});

test("Phase 5B: Identity boundary, HMAC, timestamp, replay nonce, and instant revocation", async () => {
  const store = new MemoryServiceIdentityStore();
  const resId = buildServiceIdentityDoc({
    profile: "hermes_research",
    keyId: "hermes_research_v1",
    targetUserId: OWNER_UID,
    plaintextApiKey: RES_KEY,
    signingSecretRef: "HERMES_RESEARCH_SIGNING_SECRET",
  });
  const crdId = buildServiceIdentityDoc({
    profile: "hermes_coordinator",
    keyId: "hermes_coordinator_v1",
    targetUserId: OWNER_UID,
    plaintextApiKey: CRD_KEY,
    signingSecretRef: "HERMES_COORDINATOR_SIGNING_SECRET",
  });
  store.set(resId);
  store.set(crdId);
  const nonces = new MemoryNonceStore();
  const limiter = new MemoryRateLimiter();
  const env = {
    HERMES_RESEARCH_SIGNING_SECRET: RES_SECRET,
    HERMES_COORDINATOR_SIGNING_SECRET: CRD_SECRET,
  };

  // Valid research call
  const ok = await verifyAyoRequest(
    signReq({
      method: "POST",
      url: "https://personal-os.example/api/ayo/v1/agency/opportunities",
      keyId: "hermes_research_v1",
      apiKey: RES_KEY,
      secret: RES_SECRET,
      body: '{"title":"Synthetic"}',
      nonce: "fixed_nonce_replay_test_01",
    }),
    "agency:opportunities:write",
    { identityStore: store, nonceStore: nonces, rateLimiter: limiter, env }
  );
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.context.actorName, "hermes_research");
    assert.equal(ok.context.userId, OWNER_UID);
  }

  // Replayed nonce -> 401
  const replay = await verifyAyoRequest(
    signReq({
      method: "POST",
      url: "https://personal-os.example/api/ayo/v1/agency/opportunities",
      keyId: "hermes_research_v1",
      apiKey: RES_KEY,
      secret: RES_SECRET,
      body: '{"title":"Synthetic"}',
      nonce: "fixed_nonce_replay_test_01",
    }),
    "agency:opportunities:write",
    { identityStore: store, nonceStore: nonces, rateLimiter: limiter, env }
  );
  assert.equal(replay.ok, false);
  if (!replay.ok) assert.equal(replay.status, 401);

  // Expired timestamp -> 401
  const expired = await verifyAyoRequest(
    signReq({
      method: "GET",
      url: "https://personal-os.example/api/ayo/v1/agency/opportunities",
      keyId: "hermes_research_v1",
      apiKey: RES_KEY,
      secret: RES_SECRET,
      timestamp: String(Math.floor(Date.now() / 1000) - 600),
    }),
    "agency:opportunities:read",
    { identityStore: store, nonceStore: nonces, rateLimiter: limiter, env }
  );
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.status, 401);

  // Cross-identity scope denial: research cannot sweep executions -> 403
  const cross = await verifyAyoRequest(
    signReq({
      method: "POST",
      url: "https://personal-os.example/api/ayo/v1/agency/executions/sweep-expired",
      keyId: "hermes_research_v1",
      apiKey: RES_KEY,
      secret: RES_SECRET,
      body: "{}",
    }),
    "agency:executions:write",
    { identityStore: store, nonceStore: nonces, rateLimiter: limiter, env }
  );
  assert.equal(cross.ok, false);
  if (!cross.ok) assert.equal(cross.status, 403);

  // Revoke coordinator -> instant 403 (0s lag)
  store.set({ ...crdId, enabled: false, revokedAt: "2026-12-29T09:00:00.000Z" });
  const revoked = await verifyAyoRequest(
    signReq({
      method: "GET",
      url: "https://personal-os.example/api/ayo/v1/agency/revenue/summary",
      keyId: "hermes_coordinator_v1",
      apiKey: CRD_KEY,
      secret: CRD_SECRET,
    }),
    "agency:finance:read",
    { identityStore: store, nonceStore: nonces, rateLimiter: limiter, env }
  );
  assert.equal(revoked.ok, false);
  if (!revoked.ok) assert.equal(revoked.status, 403);
});

test("Phase 5C/5D: Staged workflow config stays DISABLED and satisfies safety gates", () => {
  const wfPath = path.resolve(__dirname, "../hermes/workflows/agency-crm-workflows.json");
  const wf = JSON.parse(fs.readFileSync(wfPath, "utf8")) as {
    timezone: string;
    activated: boolean;
    workflows: Array<{
      workflowKey: string;
      schedule: string;
      timezone: string;
      enabled: boolean;
      safetyGates: Record<string, boolean>;
    }>;
  };

  assert.equal(wf.activated, false);
  assert.equal(wf.timezone, "Africa/Lagos");
  assert.equal(isAllowedWorkflowKey("agency_lead_generation"), true);

  const leadgen = wf.workflows.find((w) => w.workflowKey === "agency_lead_generation");
  assert.ok(leadgen);
  assert.equal(leadgen.enabled, false);
  assert.equal(leadgen.schedule, "0 9 * * *");
  assert.equal(leadgen.timezone, "Africa/Lagos");
  assert.equal(leadgen.safetyGates.autoOutreach, false);
  assert.equal(leadgen.safetyGates.allowFakeFallbackLeads, false);

  const watchdog = wf.workflows.find((w) => w.workflowKey === "agency_execution_watchdog");
  assert.ok(watchdog);
  assert.equal(watchdog.enabled, false);
  assert.equal(watchdog.safetyGates.neverAutoRetryUnknownOutcome, true);
  assert.equal(watchdog.safetyGates.noExternalCommunications, true);

  // Synthetic lead-gen fixture qualification + fail-closed DNC check
  const rubric = computeAndValidateQualification({
    observableNeed: 20,
    buyingIntent: 18,
    budgetAbility: 14,
    decisionMakerAccess: 10,
    technicalCommercialFit: 12,
  });
  assert.equal(rubric.totalScore, 74);
  assert.equal(isContactRestricted({}), true);
  assert.equal(isContactRestricted({ doNotContact: true }), true);
  assert.equal(isContactRestricted({ doNotContact: false }), false);
});

