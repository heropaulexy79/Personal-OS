import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCanonicalAyoPayload,
  computeAyoSignature,
} from "../src/server/auth/verify-ayo";
import {
  AgencyServiceError,
  isContactRestricted,
  normalizeEmail,
  normalizePhoneE164,
  requireOwnerAgencyRequest,
} from "../src/server/services/agency-errors";
import {
  assertStageTransitionAllowed,
  computeAndValidateQualification,
} from "../src/server/services/agency-opportunity-service";
import {
  AGENT_FORBIDDEN_ACTIVITY_TYPES,
  validateActivityCreateRules,
} from "../src/server/services/agency-activity-service";
import {
  AGENT_PATCH_CONTACT_BODY_SCHEMA,
  CREATE_ACTIVITY_BODY_SCHEMA,
  CREATE_CONTACT_BODY_SCHEMA,
  CREATE_OPPORTUNITY_BODY_SCHEMA,
  UPDATE_OPPORTUNITY_BODY_SCHEMA,
  UPDATE_SETTINGS_BODY_SCHEMA,
} from "../src/server/services/agency-schemas";
import { GET as agentOpportunitiesGet, POST as agentOpportunitiesPost } from "../src/app/api/ayo/v1/agency/opportunities/route";
import { GET as agentOpportunityByIdGet, PATCH as agentOpportunityByIdPatch } from "../src/app/api/ayo/v1/agency/opportunities/[id]/route";
import { GET as agentContactsGet, POST as agentContactsPost, PATCH as agentContactsPatch } from "../src/app/api/ayo/v1/agency/contacts/route";
import { GET as agentActivitiesGet, POST as agentActivitiesPost } from "../src/app/api/ayo/v1/agency/activities/route";
import { GET as ownerSettingsGet, PATCH as ownerSettingsPatch } from "../src/app/api/agency/settings/route";
import { GET as ownerOpportunitiesGet, POST as ownerOpportunitiesPost } from "../src/app/api/agency/opportunities/route";
import { GET as ownerContactsGet, POST as ownerContactsPost } from "../src/app/api/agency/contacts/route";
import { GET as ownerActivitiesGet, POST as ownerActivitiesPost } from "../src/app/api/agency/activities/route";

function expectAgencyError(fn: () => unknown, status: number, code: string) {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof AgencyServiceError, `Expected AgencyServiceError, got ${String(err)}`);
    assert.equal(err.status, status);
    assert.equal(err.code, code);
    return true;
  });
}

// ============================================================================
// Qualification Rubric (100-point weighted: 25/25/20/15/15 + separate confidence)
// ============================================================================

test("computeAndValidateQualification: computes exact weighted sum", () => {
  const result = computeAndValidateQualification({
    observableNeed: 25,
    buyingIntent: 20,
    budgetAbility: 18,
    decisionMakerAccess: 12,
    technicalCommercialFit: 15,
    rationale: "  Strong fit and verified hiring trigger.  ",
  });
  assert.equal(result.totalScore, 90);
  assert.equal(result.rationale, "Strong fit and verified hiring trigger.");
});

test("computeAndValidateQualification: accepts matching totalScore and rejects mismatch", () => {
  const ok = computeAndValidateQualification({
    observableNeed: 10,
    buyingIntent: 15,
    budgetAbility: 10,
    decisionMakerAccess: 5,
    technicalCommercialFit: 10,
    totalScore: 50,
  });
  assert.equal(ok.totalScore, 50);

  expectAgencyError(
    () =>
      computeAndValidateQualification({
        observableNeed: 10,
        buyingIntent: 15,
        budgetAbility: 10,
        decisionMakerAccess: 5,
        technicalCommercialFit: 10,
        totalScore: 75,
      }),
    400,
    "qualification_total_mismatch"
  );
});

test("computeAndValidateQualification: rejects out-of-range and non-integer scores", () => {
  expectAgencyError(
    () =>
      computeAndValidateQualification({
        observableNeed: 26, // max 25
        buyingIntent: 10,
        budgetAbility: 10,
        decisionMakerAccess: 5,
        technicalCommercialFit: 5,
      }),
    400,
    "invalid_qualification_score"
  );

  expectAgencyError(
    () =>
      computeAndValidateQualification({
        observableNeed: 10,
        buyingIntent: 10,
        budgetAbility: 21, // max 20
        decisionMakerAccess: 5,
        technicalCommercialFit: 5,
      }),
    400,
    "invalid_qualification_score"
  );

  expectAgencyError(
    () =>
      computeAndValidateQualification({
        observableNeed: 10.5, // must be integer
        buyingIntent: 10,
        budgetAbility: 10,
        decisionMakerAccess: 5,
        technicalCommercialFit: 5,
      }),
    400,
    "invalid_qualification_score"
  );

  expectAgencyError(
    () =>
      computeAndValidateQualification({
        observableNeed: 10,
        buyingIntent: 10,
        budgetAbility: 10,
        decisionMakerAccess: 16, // max 15
        technicalCommercialFit: 5,
      }),
    400,
    "invalid_qualification_score"
  );

  expectAgencyError(
    () =>
      computeAndValidateQualification({
        observableNeed: 10,
        buyingIntent: 10,
        budgetAbility: 10,
        decisionMakerAccess: 5,
        technicalCommercialFit: -1,
      }),
    400,
    "invalid_qualification_score"
  );
});

// ============================================================================
// Opportunity Stage Transition State Machine & Actor Boundaries
// ============================================================================

test("assertStageTransitionAllowed: enforces valid transitions and blocks invalid jumps", () => {
  // Valid owner progression
  assert.doesNotThrow(() =>
    assertStageTransitionAllowed({ from: "lead", to: "qualified", actor: "user" })
  );
  assert.doesNotThrow(() =>
    assertStageTransitionAllowed({ from: "proposal", to: "won", actor: "user" })
  );
  // Same-stage no-op
  assert.doesNotThrow(() =>
    assertStageTransitionAllowed({ from: "qualified", to: "qualified", actor: "hermes_research" })
  );
  // Invalid jump (lead -> won)
  expectAgencyError(
    () => assertStageTransitionAllowed({ from: "lead", to: "won", actor: "user" }),
    400,
    "invalid_stage_transition"
  );
  // Invalid jump (disqualified -> negotiation)
  expectAgencyError(
    () => assertStageTransitionAllowed({ from: "disqualified", to: "negotiation", actor: "user" }),
    400,
    "invalid_stage_transition"
  );
});

test("assertStageTransitionAllowed: restricts agent actors from privileged stages", () => {
  // Neither agent can mark won
  for (const actor of ["hermes_research", "hermes_coordinator"] as const) {
    expectAgencyError(
      () => assertStageTransitionAllowed({ from: "proposal", to: "won", actor }),
      403,
      "owner_only_stage"
    );
    // Neither agent can jump to contacted without execution receipt hook
    expectAgencyError(
      () => assertStageTransitionAllowed({ from: "qualified", to: "contacted", actor }),
      403,
      "execution_receipt_required"
    );
    // Neither agent can self-queue outreach approval
    expectAgencyError(
      () =>
        assertStageTransitionAllowed({
          from: "outreach_pending_approval",
          to: "outreach_approved_queued",
          actor,
        }),
      403,
      "approval_required"
    );
    // Neither agent can reopen closed deals
    expectAgencyError(
      () => assertStageTransitionAllowed({ from: "lost", to: "qualified", actor }),
      403,
      "owner_only_reopen"
    );
    expectAgencyError(
      () => assertStageTransitionAllowed({ from: "disqualified", to: "qualified", actor }),
      403,
      "owner_only_reopen"
    );
    expectAgencyError(
      () => assertStageTransitionAllowed({ from: "won", to: "negotiation", actor }),
      403,
      "owner_only_reopen"
    );
  }

  // hermes_research restricted strictly to lead/qualified/disqualified/paused
  assert.doesNotThrow(() =>
    assertStageTransitionAllowed({ from: "lead", to: "qualified", actor: "hermes_research" })
  );
  assert.doesNotThrow(() =>
    assertStageTransitionAllowed({ from: "lead", to: "disqualified", actor: "hermes_research" })
  );
  expectAgencyError(
    () =>
      assertStageTransitionAllowed({
        from: "qualified",
        to: "outreach_pending_approval",
        actor: "hermes_research",
      }),
    403,
    "research_stage_restricted"
  );

  // hermes_coordinator MAY move qualified -> outreach_pending_approval
  assert.doesNotThrow(() =>
    assertStageTransitionAllowed({
      from: "qualified",
      to: "outreach_pending_approval",
      actor: "hermes_coordinator",
    })
  );

  // Execution hook explicitly permits contacted transition
  assert.doesNotThrow(() =>
    assertStageTransitionAllowed({
      from: "outreach_approved_queued",
      to: "contacted",
      actor: "hermes_coordinator",
      allowExecutionHook: true,
    })
  );
});

test("assertStageTransitionAllowed: owner reopen of won opportunity requires reopenReason", () => {
  expectAgencyError(
    () => assertStageTransitionAllowed({ from: "won", to: "negotiation", actor: "user" }),
    400,
    "reopen_reason_required"
  );
  expectAgencyError(
    () =>
      assertStageTransitionAllowed({
        from: "won",
        to: "negotiation",
        actor: "user",
        reopenReason: "   ",
      }),
    400,
    "reopen_reason_required"
  );
  assert.doesNotThrow(() =>
    assertStageTransitionAllowed({
      from: "won",
      to: "negotiation",
      actor: "user",
      reopenReason: "Client requested scope amendment",
    })
  );
});

// ============================================================================
// Contact Fail-Closed `doNotContact` & Normalization
// ============================================================================

test("isContactRestricted: fails closed on missing, null, undefined, true, or malformed values", () => {
  assert.equal(isContactRestricted({ doNotContact: false }), false);
  assert.equal(isContactRestricted({ doNotContact: true }), true);
  assert.equal(isContactRestricted({}), true);
  assert.equal(isContactRestricted({ doNotContact: undefined }), true);
  assert.equal(isContactRestricted({ doNotContact: null }), true);
  assert.equal(isContactRestricted({ doNotContact: "false" }), true);
  assert.equal(isContactRestricted({ doNotContact: 0 }), true);
});

test("normalizeEmail and normalizePhoneE164 normalize cleanly", () => {
  assert.equal(normalizeEmail("  Jane.Doe@Example.COM  "), "jane.doe@example.com");
  assert.equal(normalizeEmail("   "), undefined);
  assert.equal(normalizePhoneE164("+234 (803) 123-4567"), "+2348031234567");
  assert.equal(normalizePhoneE164("  "), undefined);
});

// ============================================================================
// Activity Validation Rules
// ============================================================================

test("validateActivityCreateRules: requires at least one of opportunityId or contactId", () => {
  assert.doesNotThrow(() =>
    validateActivityCreateRules({
      contactId: "cnt_1",
      type: "note",
      actor: "user",
    })
  );
  assert.doesNotThrow(() =>
    validateActivityCreateRules({
      opportunityId: "opp_1",
      type: "research_signal",
      actor: "hermes_research",
    })
  );
  assert.doesNotThrow(() =>
    validateActivityCreateRules({
      opportunityId: "opp_1",
      contactId: "cnt_1",
      type: "whatsapp_in",
      actor: "hermes_coordinator",
    })
  );
  expectAgencyError(
    () =>
      validateActivityCreateRules({
        type: "note",
        actor: "user",
      }),
    400,
    "missing_activity_target"
  );
});

test("validateActivityCreateRules: blocks agents from forging outbound/financial/stage events", () => {
  const forbiddenSample = [
    "whatsapp_out",
    "email_out",
    "proposal_sent",
    "marketplace_application_submitted",
    "execution_succeeded",
    "invoice_issued",
    "payment_recorded",
    "payment_reversed",
    "refund_recorded",
    "stage_change",
  ] as const;

  for (const type of forbiddenSample) {
    assert.ok(AGENT_FORBIDDEN_ACTIVITY_TYPES.has(type));
    expectAgencyError(
      () =>
        validateActivityCreateRules({
          opportunityId: "opp_1",
          type,
          actor: "hermes_coordinator",
        }),
      403,
      "activity_type_forbidden"
    );
    // Owner MAY record these internally
    assert.doesNotThrow(() =>
      validateActivityCreateRules({
        opportunityId: "opp_1",
        type,
        actor: "user",
      })
    );
  }
});

// ============================================================================
// Zod Schema Strictness & Patch Contact Regression Check
// ============================================================================

test("AGENCY_SCHEMAS: AGENT_PATCH_CONTACT_BODY_SCHEMA accepts contactId + patch and rejects empty/unknown", () => {
  const valid = AGENT_PATCH_CONTACT_BODY_SCHEMA.safeParse({
    contactId: "cnt_123",
    roleTitle: "CTO",
  });
  assert.equal(valid.success, true);

  const missingPatch = AGENT_PATCH_CONTACT_BODY_SCHEMA.safeParse({
    contactId: "cnt_123",
  });
  assert.equal(missingPatch.success, false);

  const unknownField = AGENT_PATCH_CONTACT_BODY_SCHEMA.safeParse({
    contactId: "cnt_123",
    roleTitle: "CTO",
    userId: "attacker_uid",
  });
  assert.equal(unknownField.success, false);
});

test("AGENCY_SCHEMAS: reject unexpected userId injection and invalid payloads", () => {
  const oppBad = CREATE_OPPORTUNITY_BODY_SCHEMA.safeParse({
    userId: "spoofed_uid",
    sourceType: "direct",
    companyName: "Acme Ltd",
    title: "Website rebuild",
    qualification: {
      observableNeed: 20,
      buyingIntent: 20,
      budgetAbility: 15,
      decisionMakerAccess: 10,
      technicalCommercialFit: 10,
    },
    evidence: {
      confidence: "high",
      evidenceSummary: "Job post + founder comment",
    },
  });
  assert.equal(oppBad.success, false);

  assert.equal(UPDATE_OPPORTUNITY_BODY_SCHEMA.safeParse({}).success, false);
  assert.equal(
    CREATE_CONTACT_BODY_SCHEMA.safeParse({ fullName: "Ada Lovelace", userId: "x" }).success,
    false
  );
  assert.equal(
    CREATE_ACTIVITY_BODY_SCHEMA.safeParse({
      type: "note",
      channel: "web",
      summary: "No linked record",
    }).success,
    false
  );
  assert.equal(
    UPDATE_SETTINGS_BODY_SCHEMA.safeParse({ invoicePrefix: "HACK" }).success,
    false
  );
});

// ============================================================================
// Owner Auth Guard (`/api/agency/*`)
// ============================================================================

test("requireOwnerAgencyRequest: blocks X-Ayo-Key-Id, X-Demo-Mode, and missing auth", async () => {
  const keyIdReq = new Request("https://personal-os.example/api/agency/opportunities", {
    headers: { "X-Ayo-Key-Id": "hermes_research_v1" },
  });
  const keyIdRes = await requireOwnerAgencyRequest(keyIdReq);
  assert.equal(keyIdRes.ok, false);
  if (!keyIdRes.ok) {
    assert.equal(keyIdRes.response.status, 403);
    const body = (await keyIdRes.response.json()) as { code: string };
    assert.equal(body.code, "owner_auth_required");
  }

  const demoReq = new Request("https://personal-os.example/api/agency/opportunities", {
    headers: { "X-Demo-Mode": "true" },
  });
  const demoRes = await requireOwnerAgencyRequest(demoReq);
  assert.equal(demoRes.ok, false);
  if (!demoRes.ok) {
    assert.equal(demoRes.response.status, 401);
    const body = (await demoRes.response.json()) as { code: string };
    assert.equal(body.code, "demo_mode_blocked");
  }

  const unauthReq = new Request("https://personal-os.example/api/agency/opportunities");
  const unauthRes = await requireOwnerAgencyRequest(unauthReq);
  assert.equal(unauthRes.ok, false);
  if (!unauthRes.ok) {
    assert.equal(unauthRes.response.status, 401);
  }
});

// ============================================================================
// Route Handlers Reject Unauthenticated (401) & Unscoped (403) Requests
// ============================================================================

async function withTempEnv(
  vars: Record<string, string | undefined>,
  fn: () => Promise<void>
) {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const TEST_KEY = "p1_test_api_key_32chars_abcdef12";
const TEST_SECRET = "p1_test_signing_secret_32chars_xyz";

function makeLegacySignedReq(method: string, url: string, body?: unknown): Request {
  const rawBody = body === undefined ? "" : JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = `p1_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
  const pathname = new URL(url).pathname;
  const canonical = buildCanonicalAyoPayload({ method, pathname, timestamp, nonce, rawBody });
  const signature = computeAyoSignature(canonical, TEST_SECRET);
  return new Request(url, {
    method,
    headers: {
      Authorization: `Bearer ${TEST_KEY}`,
      "X-Ayo-Timestamp": timestamp,
      "X-Ayo-Nonce": nonce,
      "X-Ayo-Signature": signature,
      ...(rawBody ? { "Content-Type": "application/json" } : {}),
    },
    ...(method !== "GET" && rawBody ? { body: rawBody } : {}),
  });
}

test("Owner Phase 1 routes reject unauthenticated requests with 401", async () => {
  const ownerCalls = [
    ownerSettingsGet(new Request("https://personal-os.example/api/agency/settings")),
    ownerSettingsPatch(new Request("https://personal-os.example/api/agency/settings", { method: "PATCH", body: "{}" })),
    ownerOpportunitiesGet(new Request("https://personal-os.example/api/agency/opportunities")),
    ownerOpportunitiesPost(new Request("https://personal-os.example/api/agency/opportunities", { method: "POST", body: "{}" })),
    ownerContactsGet(new Request("https://personal-os.example/api/agency/contacts")),
    ownerContactsPost(new Request("https://personal-os.example/api/agency/contacts", { method: "POST", body: "{}" })),
    ownerActivitiesGet(new Request("https://personal-os.example/api/agency/activities")),
    ownerActivitiesPost(new Request("https://personal-os.example/api/agency/activities", { method: "POST", body: "{}" })),
  ];
  for (const res of await Promise.all(ownerCalls)) {
    assert.equal(res.status, 401);
  }
});

test("Agent Phase 1 routes fail closed (503) when unconfigured, reject missing auth (401), and enforce scopes (403)", async () => {
  await withTempEnv(
    {
      AYO_API_KEY: undefined,
      AYO_API_KEY_PREVIOUS: undefined,
      AYO_SIGNING_SECRET: undefined,
      AYO_TARGET_USER_ID: undefined,
      AYO_ALLOWED_SCOPES: undefined,
      AYO_AUTH_DISABLED: "false",
    },
    async () => {
      assert.equal(
        (await agentOpportunitiesGet(new Request("https://personal-os.example/api/ayo/v1/agency/opportunities"))).status,
        503
      );
    }
  );

  await withTempEnv(
    {
      AYO_API_KEY: TEST_KEY,
      AYO_SIGNING_SECRET: TEST_SECRET,
      AYO_TARGET_USER_ID: "owner_uid_p1",
      AYO_ALLOWED_SCOPES: "tasks:read", // missing agency:* scopes
      AYO_AUTH_DISABLED: "false",
    },
    async () => {
      const missingAuthCalls = [
        agentOpportunitiesGet(new Request("https://personal-os.example/api/ayo/v1/agency/opportunities")),
        agentOpportunitiesPost(new Request("https://personal-os.example/api/ayo/v1/agency/opportunities", { method: "POST", body: "{}" })),
        agentOpportunityByIdGet(
          new Request("https://personal-os.example/api/ayo/v1/agency/opportunities/opp_1"),
          { params: Promise.resolve({ id: "opp_1" }) }
        ),
        agentOpportunityByIdPatch(
          new Request("https://personal-os.example/api/ayo/v1/agency/opportunities/opp_1", { method: "PATCH", body: "{}" }),
          { params: Promise.resolve({ id: "opp_1" }) }
        ),
        agentContactsGet(new Request("https://personal-os.example/api/ayo/v1/agency/contacts")),
        agentContactsPost(new Request("https://personal-os.example/api/ayo/v1/agency/contacts", { method: "POST", body: "{}" })),
        agentContactsPatch(new Request("https://personal-os.example/api/ayo/v1/agency/contacts", { method: "PATCH", body: "{}" })),
        agentActivitiesGet(new Request("https://personal-os.example/api/ayo/v1/agency/activities")),
        agentActivitiesPost(new Request("https://personal-os.example/api/ayo/v1/agency/activities", { method: "POST", body: "{}" })),
      ];
      for (const res of await Promise.all(missingAuthCalls)) {
        assert.equal(res.status, 401);
      }

      // Signed request missing agency:* scopes -> 403 (before Firestore nonce write; wait — nonce check runs before or after scope?)
      // Note: without Firebase Admin in unit tests, FirestoreNonceStore would throw/503 if checked before scope.
      // Let's assert scope rejection happens with 403 (or 503 if nonce store runs first without Admin).
      const scopeRes = await agentOpportunitiesGet(
        makeLegacySignedReq("GET", "https://personal-os.example/api/ayo/v1/agency/opportunities")
      );
      assert.ok(scopeRes.status === 403, `Expected 403 for missing agency scope, got ${scopeRes.status}`);
    }
  );
});

