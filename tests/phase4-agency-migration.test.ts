import test from "node:test";
import assert from "node:assert/strict";
import { buildAgencyMigrationPlan } from "../src/server/services/agency-migration";

test("Agency Migration: maps prospects, freelance leads, and events deterministically with DNC fail-closed", () => {
  const input = {
    userId: "owner_uid_123",
    nowIso: "2026-12-29T09:00:00.000Z",
    prospects: [
      {
        date: "2026-12-18",
        business: "Acme Rentals",
        domain: "AcmeRentals.ng",
        source: "https://acmerentals.ng/book",
        contact: "hello@acmerentals.ng",
        channel: "WhatsApp",
        need: "Manual booking form causing drop-offs",
      },
      {
        date: "2026-12-19",
        business: "Duplicate Rentals",
        domain: "acmerentals.ng", // duplicate normalized domain
        source: "https://acmerentals.ng/dup",
        contact: "ops@acmerentals.ng",
      },
      {
        // malformed row missing domain
        date: "2026-12-20",
        business: "Incomplete Co",
      },
    ],
    freelanceLeads: [
      {
        date: "2026-12-22",
        platform: "PeoplePerHour",
        id: "4535274",
        source: "https://www.peopleperhour.com/freelance-jobs/4535274",
        title: "CRM automation build",
        status: "shortlisted",
        budget: "$1,500",
        proposals: 4,
      },
      {
        date: "2026-12-23",
        platform: "Freelancer",
        id: "fl_99",
        source: "https://www.freelancer.com/projects/99",
        title: "Old landing page fix",
        status: "low priority",
      },
    ],
    events: [
      {
        id: "ev_1",
        name: "Acme reply",
        kind: "reply",
        body: "Asked for timeline",
        ts: 1766500000,
        seen: 1,
      },
    ],
  };

  const plan1 = buildAgencyMigrationPlan(input);
  const plan2 = buildAgencyMigrationPlan(input);

  // Deterministic plan checksum and entity IDs
  assert.equal(plan1.stats.planSha256, plan2.stats.planSha256);
  assert.equal(plan1.stats.opportunitiesToCreate, 3); // 1 direct + 2 freelance
  assert.equal(plan1.stats.contactsToCreate, 1);
  assert.equal(plan1.stats.contactsLockedDnc, 1); // ALL migrated contacts locked DNC!
  assert.equal(plan1.stats.activitiesToCreate, 1);
  assert.equal(plan1.stats.duplicateExternalRefs, 1);
  assert.equal(plan1.stats.skippedCount, 2); // 1 dup + 1 malformed

  // Every migrated contact MUST fail closed to doNotContact: true
  for (const c of plan1.contacts) {
    assert.equal(c.doNotContact, true);
    assert.equal(c.createdBy, "migration");
    assert.equal(c.userId, "owner_uid_123");
  }
  assert.equal(plan1.contacts[0].emailLower, "hello@acmerentals.ng");
  assert.equal(plan1.contacts[0].preferredChannel, "whatsapp");

  // Every opportunity has exact rubric sum & conservative score
  for (const opp of plan1.opportunities) {
    const q = opp.qualification;
    assert.equal(
      q.observableNeed + q.buyingIntent + q.budgetAbility + q.decisionMakerAccess + q.technicalCommercialFit,
      q.totalScore
    );
    assert.ok(q.totalScore <= 50, "Migrated leads should use conservative baseline score");
    assert.equal(opp.createdBy, "migration");
    assert.equal(opp.userId, "owner_uid_123");
  }

  // Freelance status mapping
  const pph = plan1.opportunities.find((o) => o.externalRef === "vps_freelance:peopleperhour:4535274");
  assert.equal(pph?.stage, "qualified");
  const fl = plan1.opportunities.find((o) => o.externalRef === "vps_freelance:freelancer:fl_99");
  assert.equal(fl?.stage, "paused");

  // Event mapping
  assert.equal(plan1.activities[0].externalMessageId, "vps_event:ev_1");
  assert.equal(plan1.activities[0].actor, "migration");
  assert.equal(plan1.activities[0].type, "research_signal");
});

