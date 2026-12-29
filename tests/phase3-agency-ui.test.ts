import test from "node:test";
import assert from "node:assert/strict";
import {
  formatMinorCurrency,
  isAgencyCrmEnabled,
  parseMajorToMinor,
} from "../src/lib/agency-feature";
import {
  AGENCY_DEMO_REVENUE_SUMMARY,
  AGENCY_DEMO_STATE,
} from "../src/lib/agency-demo-data";

test("Agency UI Helpers: feature flag toggles cleanly via NEXT_PUBLIC_AGENCY_CRM_ENABLED", () => {
  const prev = process.env.NEXT_PUBLIC_AGENCY_CRM_ENABLED;
  try {
    delete process.env.NEXT_PUBLIC_AGENCY_CRM_ENABLED;
    assert.equal(isAgencyCrmEnabled(), true);

    process.env.NEXT_PUBLIC_AGENCY_CRM_ENABLED = "true";
    assert.equal(isAgencyCrmEnabled(), true);

    process.env.NEXT_PUBLIC_AGENCY_CRM_ENABLED = "false";
    assert.equal(isAgencyCrmEnabled(), false);
  } finally {
    if (prev === undefined) delete process.env.NEXT_PUBLIC_AGENCY_CRM_ENABLED;
    else process.env.NEXT_PUBLIC_AGENCY_CRM_ENABLED = prev;
  }
});

test("Agency UI Helpers: formatMinorCurrency and parseMajorToMinor handle NGN/USD/GBP and negatives", () => {
  assert.equal(formatMinorCurrency(200_000_000, "NGN"), "₦2,000,000.00");
  assert.equal(formatMinorCurrency(-5_000_000, "NGN"), "-₦50,000.00");
  assert.equal(formatMinorCurrency(123_45, "USD"), "$123.45");
  assert.equal(formatMinorCurrency(99_99, "GBP"), "£99.99");

  assert.equal(parseMajorToMinor("1500000"), 150_000_000);
  assert.equal(parseMajorToMinor("1,500.50"), 150_050);
  assert.equal(parseMajorToMinor("25.5"), 2_550);
  assert.equal(parseMajorToMinor(""), 0);
});

test("Agency Demo Seed: satisfies rubric sums, explicit doNotContact booleans, and target invariants", () => {
  assert.equal(AGENCY_DEMO_STATE.settings.monthlyRevenueTargetNgnKobo, 200_000_000);
  assert.equal(AGENCY_DEMO_STATE.settings.invoicePrefix, "INV");

  for (const opp of AGENCY_DEMO_STATE.opportunities) {
    const q = opp.qualification;
    assert.equal(
      q.observableNeed +
        q.buyingIntent +
        q.budgetAbility +
        q.decisionMakerAccess +
        q.technicalCommercialFit,
      q.totalScore
    );
    assert.ok(["low", "medium", "high"].includes(opp.evidence.confidence));
  }

  for (const c of AGENCY_DEMO_STATE.contacts) {
    assert.equal(typeof c.doNotContact, "boolean");
  }

  assert.equal(
    AGENCY_DEMO_REVENUE_SUMMARY.cashBasis.grossCollectedNgnKobo -
      AGENCY_DEMO_REVENUE_SUMMARY.cashBasis.refundsNgnKobo -
      AGENCY_DEMO_REVENUE_SUMMARY.cashBasis.reversalsNgnKobo,
    AGENCY_DEMO_REVENUE_SUMMARY.cashBasis.netCollectedNgnKobo
  );
});

