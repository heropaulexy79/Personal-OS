#!/usr/bin/env python3
"""
Comprehensive offline unit tests for Standalone Hermes Agency Lead-Generation.
Covers all 10 required test areas without touching VPS, Personal OS, or the network.
"""

from __future__ import annotations

import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from db import (  # noqa: E402
    DuplicateRunIdError,
    LeadStore,
    PersonalExclusionRejectedError,
    RetryNotAuthorizedError,
    RetryPreconditionError,
)
from exclusions import ExclusionConfigError, ExclusionPolicy  # noqa: E402
from reporting import render_daily_report, render_whatsapp_summary  # noqa: E402
from scoring import (  # noqa: E402
    check_outreach_draft_safe,
    classify_prospect_status,
    detect_comment_or_hidden_evidence_warnings,
    is_shared_host,
    normalize_and_validate_prospect_payload,
    normalize_company_name,
    normalize_domain,
    normalize_unique_domain,
    sanitize_error_message,
    score_and_validate_prospect,
    strip_html_comments_and_hidden_markup,
    validate_research_batch_ready,
)


def make_candidate(**overrides):
    base = {
        "company_name": "Lagos Rentals Ltd",
        "website_url": "https://www.lagosrentals.example/",
        "location": "Lagos, Nigeria",
        "industry": "Equipment Rental",
        "source_type": "direct",
        "contact_email": "info@lagosrentals.example",
        "contact_channel": "email",
        "opportunity_summary": "Manual PDF quote form with no online availability booking.",
        "suggested_service": "Booking portal rebuild + WhatsApp inquiry automation",
        "outreach_draft": "Hello team, I noticed your quote page asks customers to download a PDF before checking availability. Happy to share a quick idea if relevant.",
        "scores": {
            "business_opportunity": 20,
            "digital_presence_gap": 22,
            "commercial_potential": 15,
            "evidence_of_need": 10,
            "accessibility": 10,
        },
        "evidence_confidence": "high",
        "verified_facts": ["Quote page requires PDF download (checked 2026-12-29)."],
        "observations": ["Potential friction for mobile booking customers."],
        "unverified": ["Monthly booking volume unknown."],
        "missing_info": ["Decision-maker name", "Budget"],
        "source_urls": [
            "https://www.lagosrentals.example/quote",
            "https://www.lagosrentals.example/contact",
        ],
    }
    base.update(overrides)
    return base


def make_synthetic_exclusions_config(**overrides):
    """
    Synthetic-only exclusion config fixture for automated tests.
    Contains ZERO real private personal identities.
    """
    doc = {
        "schema_version": 1,
        "fail_closed": True,
        "rules": [
            {
                "rule_id": "EX-SYNTH-001",
                "category": "personal_contact",
                "enabled": True,
                "business_names": ["Synthetic Velvet Scents Studio"],
                "aliases": ["Adebayo Synthetic Scentworks", "Velvet Scents Atelier"],
                "domains": ["velvetscents-synth.example"],
                "urls": ["https://cal.com/velvetscents-synth"],
                "emails": ["founder.synth@private-mail.example"],
                "email_domains": ["retainer-holding-synth.example"],
                "phones": ["+2348099988877"],
                "handles": ["@velvetscents_synth"],
            },
            {
                "rule_id": "EX-SYNTH-002",
                "category": "retainer_client",
                "enabled": True,
                "business_names": ["Okafor & Sons Retainer Logistics Ltd"],
                "aliases": ["Okafor Retainer Freight"],
                "domains": ["okaforretainer-synth.com.ng"],
            },
        ],
    }
    doc.update(overrides)
    return doc


class TestStandaloneLeadGen(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self.tmp.name)
        self.db_path = self.tmp_path / "test_leads.sqlite"
        self.exclusions_path = self.tmp_path / "synthetic_personal_exclusions.json"
        self.exclusions_path.write_text(
            json.dumps(make_synthetic_exclusions_config(), indent=2),
            encoding="utf-8",
        )
        self._prev_excl_env = os.environ.get("LEADGEN_EXCLUSIONS_CONFIG")
        os.environ["LEADGEN_EXCLUSIONS_CONFIG"] = str(self.exclusions_path)
        self.store = LeadStore(self.db_path, exclusions_path=self.exclusions_path)

    def tearDown(self) -> None:
        if self._prev_excl_env is None:
            os.environ.pop("LEADGEN_EXCLUSIONS_CONFIG", None)
        else:
            os.environ["LEADGEN_EXCLUSIONS_CONFIG"] = self._prev_excl_env
        self.tmp.cleanup()

    def test_01_database_creation_and_persistence(self) -> None:
        stats = self.store.get_stats()
        self.assertEqual(stats["total_prospects"], 0)
        res = self.store.upsert_prospect(make_candidate(), run_id="run_1", research_date="2026-12-29")
        self.assertEqual(res["action"], "created")
        self.assertEqual(res["status"], "qualified")
        self.assertEqual(res["total_score"], 77)
        self.assertEqual(res["evidence_confidence"], "high")

        # Re-open from disk to prove persistence
        reopened = LeadStore(self.db_path)
        self.assertEqual(reopened.get_stats()["total_prospects"], 1)
        stored = reopened.get_prospect(res["prospect_id"])
        assert stored is not None
        self.assertEqual(stored["do_not_contact"], 1)  # fail-closed default!
        self.assertEqual(stored["normalized_domain"], "lagosrentals.example")

    def test_02_non_destructive_update_and_research_history(self) -> None:
        r1 = self.store.upsert_prospect(make_candidate(), run_id="run_1", research_date="2026-12-29")
        pid = r1["prospect_id"]

        # Weaker/empty repeat MUST NOT overwrite useful contact info or downgrade confidence/score
        weaker = make_candidate(
            contact_email="",
            contact_phone=None,
            opportunity_summary="",
            scores={
                "business_opportunity": 5,
                "digital_presence_gap": 5,
                "commercial_potential": 5,
                "evidence_of_need": 2,
                "accessibility": 2,
            },
            evidence_confidence="low",
            verified_facts=[],
            source_urls=[],
        )
        r2 = self.store.upsert_prospect(weaker, run_id="run_2", research_date="2026-12-30")
        self.assertEqual(r2["action"], "duplicate_skipped")
        self.assertEqual(r2["match_reason"], "normalized_domain")

        after = self.store.get_prospect(pid)
        assert after is not None
        self.assertEqual(after["contact_email"], "info@lagosrentals.example")
        self.assertEqual(after["total_score"], 77)
        self.assertEqual(after["evidence_confidence"], "high")

        # Material new evidence updates record AND preserves history
        stronger = make_candidate(
            contact_name="Ada Obi",
            verified_facts=["Added second verified finding: broken mobile nav on iOS."],
            source_urls=["https://www.lagosrentals.example/about"],
        )
        r3 = self.store.upsert_prospect(stronger, run_id="run_3", research_date="2026-12-31")
        self.assertEqual(r3["action"], "updated")
        after3 = self.store.get_prospect(pid)
        assert after3 is not None
        self.assertEqual(after3["contact_name"], "Ada Obi")
        self.assertEqual(after3["contact_email"], "info@lagosrentals.example")
        self.assertEqual(after3["version"], 2)

        history = self.store.get_history(pid)
        self.assertEqual(len(history), 3)
        self.assertEqual({h["event_type"] for h in history}, {"created", "duplicate_skipped", "updated"})

    def test_03_duplicate_detection_does_not_merge_merely_similar_names(self) -> None:
        self.assertEqual(normalize_domain("https://www.Example.COM/path?a=1"), "example.com")
        self.assertEqual(normalize_company_name("Acme Solutions Limited"), "acme solutions")

        r1 = self.store.upsert_prospect(
            make_candidate(
                company_name="Prime Bakery Ltd",
                website_url="https://primebakery-lagos.example",
                location="Lagos",
            ),
            run_id="run_1", research_date="2026-12-29",
        )
        # Similar name, DIFFERENT domain -> MUST be treated as distinct!
        r2 = self.store.upsert_prospect(
            make_candidate(
                company_name="Prime Bakery Nigeria Ltd",
                website_url="https://primebakery-abuja.example",
                location="Abuja",
            ),
            run_id="run_1", research_date="2026-12-29",
        )
        # Same name, DIFFERENT location & no domain -> MUST be distinct!
        r3 = self.store.upsert_prospect(
            make_candidate(
                company_name="Prime Bakery Ltd",
                website_url=None,
                location="Port Harcourt",
            ),
            run_id="run_1", research_date="2026-12-29",
        )
        # Similar name ("Prime Bakery Express") -> MUST be distinct!
        r4 = self.store.upsert_prospect(
            make_candidate(
                company_name="Prime Bakery Express",
                website_url=None,
                location="Lagos",
            ),
            run_id="run_1", research_date="2026-12-29",
        )
        self.assertEqual(len({r1["prospect_id"], r2["prospect_id"], r3["prospect_id"], r4["prospect_id"]}), 4)

    def test_04_qualification_scoring_and_confidence_capping(self) -> None:
        # Invalid sub-score rejected
        with self.assertRaises(ValueError):
            score_and_validate_prospect(
                {"business_opportunity": 26, "digital_presence_gap": 0, "commercial_potential": 0, "evidence_of_need": 0, "accessibility": 0},
                "low", [], [],
            )
        # Mismatched total_score rejected
        with self.assertRaises(ValueError):
            score_and_validate_prospect(
                {"business_opportunity": 10, "digital_presence_gap": 10, "commercial_potential": 10, "evidence_of_need": 5, "accessibility": 5, "total_score": 99},
                "medium", ["https://a.example", "https://b.example"], ["fact"],
            )
        # Zero valid URLs caps confidence to low!
        low = score_and_validate_prospect(
            {"business_opportunity": 15, "digital_presence_gap": 15, "commercial_potential": 10, "evidence_of_need": 10, "accessibility": 10},
            "high", [], ["unbacked claim"],
        )
        self.assertEqual(low["evidence_confidence"], "low")
        self.assertEqual(low["total_score"], 60)

        # Single URL caps high -> medium!
        med = score_and_validate_prospect(
            {"business_opportunity": 15, "digital_presence_gap": 15, "commercial_potential": 10, "evidence_of_need": 10, "accessibility": 10},
            "high", ["https://onlyone.example"], ["verified fact"],
        )
        self.assertEqual(med["evidence_confidence"], "medium")

    def test_05_invalid_source_urls_dropped_and_recorded(self) -> None:
        res = self.store.upsert_prospect(
            make_candidate(
                website_url="not-a-real-url",
                source_urls=["ftp://invalid.example", "javascript:alert(1)"],
                evidence_confidence="high",
            ),
            run_id="run_bad_url", research_date="2026-12-29",
        )
        self.assertEqual(res["evidence_confidence"], "low")
        self.assertTrue(len(res["invalid_urls"]) >= 2)
        stored = self.store.get_prospect(res["prospect_id"])
        assert stored is not None
        self.assertIsNone(stored["website_url"])
        self.assertIn("Dropped invalid source URL", stored["missing_info_json"])

    def test_06_outreach_draft_price_and_timeline_warning(self) -> None:
        warnings = check_outreach_draft_safe("We can deliver in 5 days for $1,200 with guaranteed sales!")
        self.assertTrue(len(warnings) > 0)
        clean = check_outreach_draft_safe("Would you be open to a brief conversation about your booking flow?")
        self.assertEqual(clean, [])

    def test_07_backup_and_restore_integrity(self) -> None:
        r1 = self.store.upsert_prospect(make_candidate(), run_id="run_1", research_date="2026-12-29")
        bkp = self.store.backup(self.tmp_path / "backups")
        self.assertEqual(bkp["integrity"], "ok")
        self.assertTrue(Path(bkp["backup_path"]).exists())
        self.assertTrue(Path(bkp["sha256_path"]).exists())

        # Mutate DB after backup, then restore
        self.store.upsert_prospect(
            make_candidate(company_name="Another Co", website_url="https://another.example"),
            run_id="run_2", research_date="2026-12-30",
        )
        self.assertEqual(self.store.get_stats()["total_prospects"], 2)

        rst = self.store.restore(bkp["backup_path"])
        self.assertEqual(rst["integrity"], "ok")
        self.assertEqual(self.store.get_stats()["total_prospects"], 1)
        self.assertIsNotNone(self.store.get_prospect(r1["prospect_id"]))

    def test_08_repeated_cli_ingest_idempotency_and_zero_lead_report(self) -> None:
        cli = HERE / "leadgen_cli.py"
        candidates_file = self.tmp_path / "candidates.json"
        candidates_file.write_text(json.dumps({"prospects": [make_candidate()], "limitations": ["Sample run"]}), encoding="utf-8")
        report_dir = self.tmp_path / "reports"

        # First ingest
        p1 = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(candidates_file), "--date", "2026-12-29", "--report-dir", str(report_dir)],
            capture_output=True, text=True, check=True,
        )
        d1 = json.loads(p1.stdout)
        self.assertEqual(d1["run"]["new_count"], 1)
        self.assertEqual(d1["run"]["duplicate_count"], 0)

        # Repeated identical ingest (simulating retry after crash) -> 0 new, 1 duplicate skipped
        p2 = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(candidates_file), "--date", "2026-12-29", "--report-dir", str(report_dir)],
            capture_output=True, text=True, check=True,
        )
        d2 = json.loads(p2.stdout)
        self.assertEqual(d2["run"]["new_count"], 0)
        self.assertEqual(d2["run"]["duplicate_count"], 1)

        report_file = Path(d1["run"]["report_path"])
        self.assertTrue(report_file.exists())
        md = report_file.read_text(encoding="utf-8")
        self.assertIn("Lagos Rentals Ltd", md)
        self.assertIn("OWNER APPROVAL REQUIRED", md)
        self.assertIn("Verified Facts:", md)
        self.assertIn("Sources Collected in This Run:", md)

        # Zero-lead report stays clean and useful
        empty_md = render_daily_report("2026-12-30", {"discovered_count": 3, "qualified_count": 0}, [], {}, ["No verified business gaps met threshold today."])
        self.assertIn("No new prospects were created in this run", empty_md)
        self.assertIn("Zero fabricated fallback prospects", empty_md)

    def test_10_html_comment_and_hidden_markup_exclusion(self) -> None:
        raw_html = """
        <html>
          <head><style>.hide{display:none}</style></head>
          <body>
            <!-- 2019 legacy news headline commented out -->
            <h1>Active Service Page</h1>
            <script>var old = "2018 hidden string";</script>
            <noscript>Enable JS</noscript>
            <p>Real visible paragraph.</p>
          </body>
        </html>
        """
        visible = strip_html_comments_and_hidden_markup(raw_html)
        self.assertNotIn("2019 legacy news", visible)
        self.assertNotIn("2018 hidden string", visible)
        self.assertNotIn("display:none", visible)
        self.assertIn("Active Service Page", visible)
        self.assertIn("Real visible paragraph.", visible)

        warnings = detect_comment_or_hidden_evidence_warnings(
            ["Found <!-- 2019 headline --> in HTML comment"],
            ["Looks commented-out"],
        )
        self.assertEqual(len(warnings), 2)

        # Warning is recorded inside unverified_json without failing insert
        res = self.store.upsert_prospect(
            make_candidate(observations=["Old 2019 headline appears in HTML comment"]),
            run_id="run_comment_check",
            research_date="2026-12-29",
        )
        stored = self.store.get_prospect(res["prospect_id"])
        assert stored is not None
        self.assertIn("HTML comment or hidden markup", stored["unverified_json"])

    def test_11_research_completion_gate_blocks_premature_ingest(self) -> None:
        # Direct helper checks
        with self.assertRaises(ValueError):
            validate_research_batch_ready({"research_completed": False, "prospects": [make_candidate()]})
        with self.assertRaises(ValueError):
            validate_research_batch_ready({"prospects": [make_candidate()]}, require_flag=True)
        with self.assertRaises(ValueError):
            validate_research_batch_ready([make_candidate()], require_flag=True)

        cands, _ = validate_research_batch_ready(
            {"research_completed": True, "prospects": [make_candidate()]},
            require_flag=True,
        )
        self.assertEqual(len(cands), 1)

        # CLI gate exits non-zero and writes ZERO rows
        cli = HERE / "leadgen_cli.py"
        bad_file = self.tmp_path / "incomplete.json"
        bad_file.write_text(json.dumps({"research_completed": False, "prospects": [make_candidate()]}), encoding="utf-8")
        proc = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(bad_file), "--date", "2026-12-29", "--require-research-complete"],
            capture_output=True, text=True,
        )
        self.assertEqual(proc.returncode, 2)
        self.assertEqual(self.store.get_stats()["total_prospects"], 0)

    def test_12_run_specific_report_isolation_same_date(self) -> None:
        cli = HERE / "leadgen_cli.py"
        report_dir = self.tmp_path / "reports"

        f1 = self.tmp_path / "run1.json"
        f1.write_text(json.dumps({"research_completed": True, "prospects": [make_candidate(company_name="Alpha Logistics", website_url="https://alpha.example", source_urls=["https://alpha.example/", "https://alpha.example/contact"])]}), encoding="utf-8")
        p1 = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(f1), "--date", "2026-12-29", "--run-id", "run_2026-12-29_first", "--report-dir", str(report_dir), "--require-research-complete"],
            capture_output=True, text=True, check=True,
        )
        d1 = json.loads(p1.stdout)
        rep1 = Path(d1["run"]["report_path"])
        rep1_before = rep1.read_text(encoding="utf-8")

        f2 = self.tmp_path / "run2.json"
        f2.write_text(json.dumps({"research_completed": True, "prospects": [make_candidate(company_name="Beta Realty", website_url="https://beta.example", source_urls=["https://beta.example/", "https://beta.example/about"])]}), encoding="utf-8")
        p2 = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(f2), "--date", "2026-12-29", "--run-id", "run_2026-12-29_second", "--report-dir", str(report_dir), "--require-research-complete"],
            capture_output=True, text=True, check=True,
        )
        d2 = json.loads(p2.stdout)
        rep2 = Path(d2["run"]["report_path"])

        # Distinct filenames, historical report completely untouched
        self.assertNotEqual(rep1, rep2)
        self.assertEqual(rep1.read_text(encoding="utf-8"), rep1_before)

        # Run 2 report MUST include Beta Realty and MUST NOT include Alpha Logistics
        md2 = rep2.read_text(encoding="utf-8")
        self.assertIn("Beta Realty", md2)
        self.assertNotIn("Alpha Logistics", md2)
        self.assertIn("https://beta.example/about", md2)
        self.assertNotIn("https://alpha.example/contact", md2)

    def test_13_existing_prospect_included_only_when_legitimately_updated(self) -> None:
        # Run 1 creates Alpha and Gamma
        self.store.record_run({"run_id": "r1", "research_date": "2026-12-29", "started_at": "2026-12-29T08:00:00Z", "status": "completed", "discovered_count": 2})
        self.store.upsert_prospect(make_candidate(company_name="Alpha Co", website_url="https://alpha.example"), run_id="r1", research_date="2026-12-29")
        self.store.upsert_prospect(make_candidate(company_name="Gamma Co", website_url="https://gamma.example"), run_id="r1", research_date="2026-12-29")

        # Run 2 legitimately updates Alpha (new fact + contact), skips Gamma (untouched)
        self.store.record_run({"run_id": "r2", "research_date": "2026-12-29", "started_at": "2026-12-29T09:00:00Z", "status": "completed", "discovered_count": 1})
        self.store.upsert_prospect(
            make_candidate(company_name="Alpha Co", website_url="https://alpha.example", contact_name="Chidi", verified_facts=["New verified page found."], source_urls=["https://alpha.example/pricing"]),
            run_id="r2", research_date="2026-12-29",
        )
        data = self.store.get_run_report_data("r2")
        self.assertEqual(len(data["created_prospects"]), 0)
        self.assertEqual([p["company_name"] for p in data["updated_prospects"]], ["Alpha Co"])
        self.assertEqual(data["run_stats"]["updated_count"], 1)

    def test_14_duplicate_excluded_without_downgrading_existing_record(self) -> None:
        self.store.record_run({"run_id": "r1", "research_date": "2026-12-29", "started_at": "2026-12-29T08:00:00Z", "status": "completed", "discovered_count": 1})
        r1 = self.store.upsert_prospect(make_candidate(company_name="Strong Co", website_url="https://strong.example"), run_id="r1", research_date="2026-12-29")

        # Run 2 submits weaker duplicate -> skipped, zero downgrade, recorded in duplicate_events
        self.store.record_run({"run_id": "r2", "research_date": "2026-12-29", "started_at": "2026-12-29T09:00:00Z", "status": "completed", "discovered_count": 1})
        self.store.upsert_prospect(
            make_candidate(company_name="Strong Co", website_url="https://strong.example", contact_email="", scores={"business_opportunity": 1, "digital_presence_gap": 1, "commercial_potential": 1, "evidence_of_need": 1, "accessibility": 1}, evidence_confidence="low", verified_facts=[], source_urls=[]),
            run_id="r2", research_date="2026-12-29",
        )

        stored = self.store.get_prospect(r1["prospect_id"])
        assert stored is not None
        self.assertEqual(stored["total_score"], 77)
        self.assertEqual(stored["evidence_confidence"], "high")
        self.assertEqual(stored["contact_email"], "info@lagosrentals.example")

        data = self.store.get_run_report_data("r2")
        self.assertEqual(data["run_stats"]["duplicate_count"], 1)
        self.assertEqual(len(data["created_prospects"]), 0)
        self.assertEqual(len(data["updated_prospects"]), 0)

    def test_15_report_cli_by_run_id_preserves_history(self) -> None:
        cli = HERE / "leadgen_cli.py"
        report_dir = self.tmp_path / "reports"
        f = self.tmp_path / "b.json"
        f.write_text(json.dumps({"research_completed": True, "prospects": [make_candidate(company_name="Delta Co", website_url="https://delta.example")]}), encoding="utf-8")
        p1 = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(f), "--date", "2026-12-29", "--run-id", "run_2026-12-29_delta", "--report-dir", str(report_dir), "--require-research-complete"],
            capture_output=True, text=True, check=True,
        )
        orig_path = Path(json.loads(p1.stdout)["run"]["report_path"])
        p2 = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "report", "--run-id", "run_2026-12-29_delta", "--report-dir", str(report_dir)],
            capture_output=True, text=True, check=True,
        )
        regen_path = Path(json.loads(p2.stdout)["report_path"])
        self.assertNotEqual(orig_path, regen_path)
        self.assertTrue(orig_path.exists())
        self.assertTrue(regen_path.exists())
        self.assertIn("Delta Co", regen_path.read_text(encoding="utf-8"))

    def test_16_shared_host_protection_and_independent_records(self) -> None:
        # All required shared hosts + subdomains return True for is_shared_host and None for normalize_unique_domain
        for url in (
            "https://cal.com/kokos-spa",
            "https://calendly.com/acme-booking",
            "https://linktr.ee/lagosbrand",
            "https://www.instagram.com/somebiz",
            "https://m.facebook.com/somepage",
            "https://facebook.com/otherpage",
        ):
            self.assertTrue(is_shared_host(url), url)
            self.assertIsNone(normalize_unique_domain(url), url)

        self.assertFalse(is_shared_host("https://metropml.com/"))
        self.assertEqual(normalize_unique_domain("https://www.metropml.com/contact"), "metropml.com")

        # Two DISTINCT businesses on cal.com MUST store independently with NULL normalized_domain & full URLs preserved
        r1 = self.store.upsert_prospect(
            make_candidate(
                company_name="Koko's Luxury Spa",
                website_url="https://cal.com/kokos-spa",
                source_urls=["https://cal.com/kokos-spa", "https://cal.com/kokos-spa/info"],
            ),
            run_id="run_shared", research_date="2026-12-29",
        )
        r2 = self.store.upsert_prospect(
            make_candidate(
                company_name="Zen Spa Lagos",
                website_url="https://cal.com/zen-spa",
                source_urls=["https://cal.com/zen-spa", "https://cal.com/zen-spa/about"],
            ),
            run_id="run_shared", research_date="2026-12-29",
        )
        self.assertEqual(r1["action"], "created")
        self.assertEqual(r2["action"], "created")
        self.assertNotEqual(r1["prospect_id"], r2["prospect_id"])

        p1 = self.store.get_prospect(r1["prospect_id"])
        p2 = self.store.get_prospect(r2["prospect_id"])
        assert p1 is not None and p2 is not None
        self.assertIsNone(p1["normalized_domain"])
        self.assertIsNone(p2["normalized_domain"])
        self.assertEqual(p1["website_url"], "https://cal.com/kokos-spa")
        self.assertEqual(p2["website_url"], "https://cal.com/zen-spa")

        # Exact same shared-host URL submitted again MUST deduplicate via shared_host_exact_url
        dup = self.store.upsert_prospect(
            make_candidate(
                company_name="Koko Luxury Spa",
                website_url="https://cal.com/kokos-spa/",
                verified_facts=[],
                source_urls=[],
                evidence_confidence="low",
                scores={"business_opportunity": 1, "digital_presence_gap": 1, "commercial_potential": 1, "evidence_of_need": 1, "accessibility": 1},
            ),
            run_id="run_shared_2", research_date="2026-12-29",
        )
        self.assertEqual(dup["action"], "duplicate_skipped")
        self.assertEqual(dup["match_reason"], "shared_host_exact_url")

    def test_17_canonical_eight_stage_funnel_and_reconciliation(self) -> None:
        cli = HERE / "leadgen_cli.py"
        report_dir = self.tmp_path / "reports"

        # Seed existing prospect so Run 2 can trigger an in-ingest duplicate AND a legitimate update
        self.store.upsert_prospect(
            make_candidate(company_name="Existing Co", website_url="https://existing.example"),
            run_id="r_seed", research_date="2026-12-28",
        )

        batch = {
            "research_completed": True,
            "candidates_discovered": 7,
            "candidates_inspected": 5,
            "excluded_duplicates": [
                {"company_name": "Pre Excluded Co", "website_url": "https://pre.example", "match_reason": "normalized_domain", "summary": "Matched pre-ingest."}
            ],
            "rejected_candidates": [
                {"company_name": "Under Upgrade Co", "website_url": "https://upgrade.example", "reason": "Site under maintenance"}
            ],
            "prospects": [
                # Created qualified (score 77)
                make_candidate(company_name="Fresh Qualified Co", website_url="https://freshq.example"),
                # Created review (score 50)
                make_candidate(
                    company_name="Fresh Review Co",
                    website_url="https://freshr.example",
                    scores={"business_opportunity": 15, "digital_presence_gap": 10, "commercial_potential": 12, "evidence_of_need": 3, "accessibility": 10},
                    evidence_confidence="medium",
                ),
                # In-ingest duplicate skip (weaker repeat of Existing Co)
                make_candidate(
                    company_name="Existing Co",
                    website_url="https://existing.example",
                    contact_email="",
                    scores={"business_opportunity": 1, "digital_presence_gap": 1, "commercial_potential": 1, "evidence_of_need": 1, "accessibility": 1},
                    evidence_confidence="low",
                    verified_facts=[],
                    source_urls=[],
                ),
                # Invalid row rejected during ingest (bad total_score)
                make_candidate(
                    company_name="Bad Score Co",
                    website_url="https://badscore.example",
                    scores={"business_opportunity": 10, "digital_presence_gap": 10, "commercial_potential": 10, "evidence_of_need": 5, "accessibility": 5, "total_score": 999},
                ),
            ],
            "limitations": ["Funnel reconciliation test."],
        }
        bf = self.tmp_path / "funnel.json"
        bf.write_text(json.dumps(batch), encoding="utf-8")
        proc = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(bf), "--date", "2026-12-29", "--run-id", "run_2026-12-29_funnel", "--report-dir", str(report_dir), "--require-research-complete"],
            capture_output=True, text=True, check=True,
        )
        out = json.loads(proc.stdout)["run"]
        self.assertEqual(out["candidates_discovered"], 7)
        self.assertEqual(out["candidates_inspected"], 5)
        self.assertEqual(out["pre_ingest_duplicates"], 1)
        self.assertEqual(out["in_ingest_duplicates"], 1)
        self.assertEqual(out["duplicates_excluded"], 2)
        self.assertEqual(out["new_count"], 2)
        self.assertEqual(out["updated_count"], 0)
        self.assertEqual(out["qualified_count"], 1)
        self.assertEqual(out["review_count"], 1)
        self.assertEqual(out["rejected_count"], 2)

        rdata = self.store.get_run_report_data("run_2026-12-29_funnel")
        rs = rdata["run_stats"]
        self.assertEqual(rs["duplicates_excluded"], 2)
        self.assertEqual(rs["created_count"], 2)
        self.assertEqual(rs["qualified_count"], 1)
        self.assertEqual(rs["review_count"], 1)
        self.assertEqual(rs["rejected_count"], 2)

        md = Path(out["report_path"]).read_text(encoding="utf-8")
        self.assertIn("8-Stage Funnel", md)
        self.assertIn("pre-ingest: 1, in-ingest: 1", md)
        self.assertIn("Under Upgrade Co", md)
        self.assertIn("Bad Score Co", md)

    def test_18_failed_run_handling_and_secret_redaction(self) -> None:
        cli = HERE / "leadgen_cli.py"
        # 1. Redaction helper removes secret-like tokens
        red = sanitize_error_message("API failed with Bearer supersecret123 and sk-abcdefghijklmno12345")
        self.assertNotIn("supersecret123", red)
        self.assertNotIn("sk-abcdefghijklmno12345", red)
        self.assertIn("[REDACTED]", red)

        # 2. Invalid JSON creates an explicit failed run row and writes 0 prospects
        bad_json = self.tmp_path / "broken.json"
        bad_json.write_text("{not valid json", encoding="utf-8")
        p_bad = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(bad_json), "--date", "2026-12-29", "--run-id", "run_bad_json"],
            capture_output=True, text=True,
        )
        self.assertEqual(p_bad.returncode, 2)
        r_bad = self.store.get_run("run_bad_json")
        assert r_bad is not None
        self.assertEqual(r_bad["status"], "failed")
        self.assertIn("Invalid input JSON", r_bad["error_message"])
        self.assertEqual(self.store.get_stats()["total_prospects"], 0)

        # 3. Direct mark_run_failed never marks completed and preserves partial stats
        self.store.mark_run_failed(
            "run_mid_fail", "2026-12-29", "2026-12-29T10:00:00Z",
            "Report write error api_key=MYSECRETKEY99",
            partial_stats={"candidates_discovered": 2, "new_count": 1},
        )
        rf = self.store.get_run("run_mid_fail")
        assert rf is not None
        self.assertEqual(rf["status"], "failed")
        self.assertNotIn("MYSECRETKEY99", rf["error_message"])
        self.assertEqual(rf["candidates_discovered"], 2)

        # 4. Failed-run report renders cleanly without crashing
        rdata = self.store.get_run_report_data("run_mid_fail")
        md = render_daily_report("2026-12-29", rdata["run_stats"], [], {}, [], run_id="run_mid_fail")
        self.assertIn("FAILED", md)
        self.assertIn("Run Failure Details", md)

    def test_19_backward_compatible_migration_from_pre_3_1_schema(self) -> None:
        import sqlite3
        legacy_db = self.tmp_path / "legacy_v1.sqlite"
        conn = sqlite3.connect(str(legacy_db))
        conn.executescript(
            """
            CREATE TABLE prospects (
                id TEXT PRIMARY KEY, company_name TEXT NOT NULL, normalized_name TEXT NOT NULL,
                website_url TEXT, normalized_domain TEXT, location TEXT NOT NULL DEFAULT '',
                normalized_location TEXT NOT NULL DEFAULT '', industry TEXT, source_type TEXT NOT NULL DEFAULT 'direct',
                source_platform TEXT, external_ref TEXT, contact_name TEXT, contact_email TEXT,
                contact_phone TEXT, contact_whatsapp TEXT, contact_channel TEXT,
                do_not_contact INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'new',
                opportunity_summary TEXT, suggested_service TEXT, outreach_draft TEXT,
                business_opportunity_score INTEGER NOT NULL DEFAULT 0,
                digital_presence_gap_score INTEGER NOT NULL DEFAULT 0,
                commercial_potential_score INTEGER NOT NULL DEFAULT 0,
                evidence_of_need_score INTEGER NOT NULL DEFAULT 0,
                accessibility_score INTEGER NOT NULL DEFAULT 0, total_score INTEGER NOT NULL DEFAULT 0,
                evidence_confidence TEXT NOT NULL DEFAULT 'low', verified_facts_json TEXT NOT NULL DEFAULT '[]',
                observations_json TEXT NOT NULL DEFAULT '[]', unverified_json TEXT NOT NULL DEFAULT '[]',
                missing_info_json TEXT NOT NULL DEFAULT '[]', primary_source_url TEXT,
                discovered_at TEXT NOT NULL, last_researched_at TEXT NOT NULL,
                updated_at TEXT NOT NULL, last_run_id TEXT, version INTEGER NOT NULL DEFAULT 1
            );
            CREATE UNIQUE INDEX idx_prospects_unique_domain ON prospects(normalized_domain)
                WHERE normalized_domain IS NOT NULL AND normalized_domain != '';
            CREATE TABLE sources (
                id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL, url TEXT NOT NULL,
                source_type TEXT NOT NULL DEFAULT 'web', observed_date TEXT NOT NULL, note TEXT,
                UNIQUE(prospect_id, url)
            );
            CREATE TABLE research_history (
                id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL, run_id TEXT, researched_at TEXT NOT NULL,
                event_type TEXT NOT NULL, source_url TEXT, summary TEXT NOT NULL,
                score_snapshot INTEGER NOT NULL, confidence_snapshot TEXT NOT NULL,
                evidence_json TEXT NOT NULL DEFAULT '{}'
            );
            CREATE TABLE runs (
                run_id TEXT PRIMARY KEY, research_date TEXT NOT NULL, started_at TEXT NOT NULL,
                finished_at TEXT, status TEXT NOT NULL, discovered_count INTEGER NOT NULL DEFAULT 0,
                verified_count INTEGER NOT NULL DEFAULT 0, new_count INTEGER NOT NULL DEFAULT 0,
                updated_count INTEGER NOT NULL DEFAULT 0, duplicate_count INTEGER NOT NULL DEFAULT 0,
                qualified_count INTEGER NOT NULL DEFAULT 0, rejected_count INTEGER NOT NULL DEFAULT 0,
                limitations_json TEXT NOT NULL DEFAULT '[]', report_path TEXT, error_message TEXT
            );
            INSERT INTO prospects (id, company_name, normalized_name, website_url, normalized_domain, status, total_score, evidence_confidence, discovered_at, last_researched_at, updated_at, last_run_id)
            VALUES ('prs_old', 'Old Co', 'old', 'https://old.example', 'old.example', 'review', 50, 'medium', '2026-12-28', '2026-12-28', '2026-12-28T00:00:00Z', 'run_old');
            INSERT INTO research_history VALUES ('hst_old', 'prs_old', 'run_old', '2026-12-28T00:00:00Z', 'created', 'https://old.example', 'Legacy seed', 50, 'medium', '{"source_urls":["https://old.example"]}');
            INSERT INTO runs VALUES ('run_old', '2026-12-28', '2026-12-28T00:00:00Z', '2026-12-28T00:01:00Z', 'completed', 1, 1, 1, 0, 0, 0, 0, '[]', '/tmp/old.md', NULL);
            """
        )
        conn.commit()
        conn.close()

        # Opening via LeadStore migrates additively without losing old rows or indexes
        migrated = LeadStore(legacy_db)
        old_p = migrated.get_prospect("prs_old")
        assert old_p is not None
        self.assertEqual(old_p["company_name"], "Old Co")
        self.assertEqual(old_p["do_not_contact"], 1)
        self.assertEqual(old_p["total_score"], 50)

        rdata = migrated.get_run_report_data("run_old")
        self.assertEqual(rdata["run_stats"]["candidates_discovered"], 1)
        self.assertEqual(rdata["run_stats"]["created_count"], 1)
        self.assertEqual(rdata["run_stats"]["review_count"], 1)
        self.assertEqual(rdata["run_stats"]["duplicates_excluded"], 0)

    def test_20_whatsapp_summary_format_zero_leads_and_failed_run(self) -> None:
        cli = HERE / "leadgen_cli.py"
        report_dir = self.tmp_path / "reports"
        f = self.tmp_path / "wa.json"
        f.write_text(json.dumps({
            "research_completed": True,
            "candidates_discovered": 3,
            "candidates_inspected": 2,
            "excluded_duplicates": [{"company_name": "Skip Co", "website_url": "https://skip.example", "match_reason": "normalized_domain"}],
            "prospects": [make_candidate(company_name="WA Test Co", website_url="https://watest.example")],
            "limitations": ["No browser check."],
        }), encoding="utf-8")
        subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(f), "--date", "2026-12-29", "--run-id", "run_2026-12-29_wa", "--report-dir", str(report_dir), "--require-research-complete"],
            capture_output=True, text=True, check=True,
        )
        p_wa = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "report", "--run-id", "run_2026-12-29_wa", "--format", "whatsapp"],
            capture_output=True, text=True, check=True,
        )
        msg = p_wa.stdout
        self.assertLessEqual(len(msg), 3500)
        self.assertIn("run_2026-12-29_wa", msg)
        self.assertIn("2026-12-29", msg)
        self.assertIn("WA Test Co", msg)
        self.assertIn("Equipment Rental", msg)
        self.assertIn("77/100", msg)
        self.assertIn("high", msg)
        self.assertIn("qualified", msg)
        self.assertIn("DNC=RESTRICTED", msg)
        self.assertIn("DRAFT ONLY — NO OUTREACH SENT", msg)
        self.assertIn("DupEx 1", msg)

        # Zero prospects & failed run render cleanly
        zero_msg = render_whatsapp_summary("2026-12-29", {"status": "completed"}, [], [], run_id="r_zero")
        self.assertIn("none recorded in this run", zero_msg)
        fail_msg = render_whatsapp_summary("2026-12-29", {"status": "failed", "error_message": "Timeout"}, [], [], run_id="r_fail")
        self.assertIn("FAILED", fail_msg)
        self.assertIn("FAILURE: Timeout", fail_msg)

    def test_21_mark_failed_cli_idempotent_and_protects_completed(self) -> None:
        cli = HERE / "leadgen_cli.py"
        # 1. Record a brand-new pre-ingestion failure with secret redaction
        p1 = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "mark-failed", "--run-id", "run_pre_fail", "--error", "Crash with Bearer TOPSECRET999", "--date", "2026-12-29"],
            capture_output=True, text=True, check=True,
        )
        d1 = json.loads(p1.stdout)
        self.assertEqual(d1["outcome"], "recorded_new_failed")
        self.assertNotIn("TOPSECRET999", d1["error_message"])
        self.assertIn("[REDACTED]", d1["error_message"])

        # 2. Repeated failure recording is idempotent & preserves original error
        p2 = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "mark-failed", "--run-id", "run_pre_fail", "--error", "Different second error"],
            capture_output=True, text=True, check=True,
        )
        d2 = json.loads(p2.stdout)
        self.assertEqual(d2["outcome"], "already_recorded_failed")
        self.assertEqual(d2["error_message"], d1["error_message"])
        self.assertEqual(d2["finished_at"], d1["finished_at"])

        # 3. Completed run MUST NEVER be overwritten
        self.store.record_run({
            "run_id": "run_done", "research_date": "2026-12-29",
            "started_at": "2026-12-29T09:00:00Z", "finished_at": "2026-12-29T09:01:00Z",
            "status": "completed", "new_count": 2,
        })
        p3 = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "mark-failed", "--run-id", "run_done", "--error", "Late error"],
            capture_output=True, text=True,
        )
        self.assertEqual(p3.returncode, 3)
        self.assertIn("refused_completed_run", p3.stderr)
        still_done = self.store.get_run("run_done")
        assert still_done is not None
        self.assertEqual(still_done["status"], "completed")
        self.assertIsNone(still_done["error_message"])

        # 4. Zero prospect/source/history mutations occurred
        stats = self.store.get_stats()
        self.assertEqual(stats["total_prospects"], 0)
        self.assertEqual(stats["source_rows"], 0)
        self.assertEqual(stats["research_history_rows"], 0)

    def test_22_prospect_json_contract_and_sector_alias(self) -> None:
        # 1. Legacy `sector` maps deterministically to canonical `industry` with warning
        r_alias = self.store.upsert_prospect(
            make_candidate(
                company_name="Alias Co",
                website_url="https://alias.example/",
                industry="   ",
                sector="Architecture & Design",
                source_platform="standalone_test",
                external_ref="ext:alias1",
                contact_emial="typo@example.com",  # unknown misspelled field!
            ),
            run_id="r_contract", research_date="2026-12-29",
        )
        self.assertTrue(any("sector" in w and "industry" in w for w in r_alias["contract_warnings"]))
        self.assertTrue(any("contact_emial" in w for w in r_alias["contract_warnings"]))
        stored = self.store.get_prospect(r_alias["prospect_id"])
        assert stored is not None
        self.assertEqual(stored["industry"], "Architecture & Design")
        self.assertEqual(stored["source_platform"], "standalone_test")
        self.assertEqual(stored["external_ref"], "ext:alias1")
        self.assertIn("contact_emial", stored["unverified_json"])

        # 2. Redundant matching `sector` + `industry` keeps `industry` with warning
        norm_ok, warns_ok = normalize_and_validate_prospect_payload({
            "company_name": "Match Co",
            "scores": {"business_opportunity": 5, "digital_presence_gap": 0, "commercial_potential": 5, "evidence_of_need": 0, "accessibility": 5},
            "industry": "Logistics",
            "sector": "logistics",
            "contact_email": "   ",
        })
        self.assertEqual(norm_ok["industry"], "Logistics")
        self.assertIsNone(norm_ok["contact_email"])
        self.assertTrue(any("Redundant alias 'sector'" in w for w in warns_ok))

        # 3. Conflicting `sector` + `industry` raises ValueError
        with self.assertRaises(ValueError):
            normalize_and_validate_prospect_payload({
                "company_name": "Conflict Co",
                "scores": {"business_opportunity": 5, "digital_presence_gap": 0, "commercial_potential": 5, "evidence_of_need": 0, "accessibility": 5},
                "industry": "Logistics",
                "sector": "Healthcare",
            })

        # 4. Invalid types & missing required fields raise ValueError
        for bad in (
            {"scores": {}},  # missing company_name
            {"company_name": "No Scores"},  # missing scores
            {"company_name": "Bad Ind", "scores": {}, "industry": 123},
            {"company_name": "Bad DNC", "scores": {}, "do_not_contact": "yes"},
            {"company_name": "Bad Facts", "scores": {}, "verified_facts": [42]},
        ):
            with self.assertRaises(ValueError, msg=str(bad)):
                normalize_and_validate_prospect_payload(bad)

    def test_23_status_classification_policy_and_bypass_prevention(self) -> None:
        low_scores = {"business_opportunity": 10, "digital_presence_gap": 0, "commercial_potential": 10, "evidence_of_need": 0, "accessibility": 8}  # 28
        mid_scores = {"business_opportunity": 15, "digital_presence_gap": 10, "commercial_potential": 12, "evidence_of_need": 3, "accessibility": 10}  # 50
        high_scores = {"business_opportunity": 20, "digital_presence_gap": 15, "commercial_potential": 15, "evidence_of_need": 10, "accessibility": 5}  # 65

        # Derived defaults
        r_low = self.store.upsert_prospect(make_candidate(company_name="Low Co", website_url="https://low.example", scores=low_scores), run_id="rs", research_date="2026-12-29")
        r_mid = self.store.upsert_prospect(make_candidate(company_name="Mid Co", website_url="https://mid.example", scores=mid_scores), run_id="rs", research_date="2026-12-29")
        r_hi = self.store.upsert_prospect(make_candidate(company_name="High Co", website_url="https://high.example", scores=high_scores), run_id="rs", research_date="2026-12-29")
        self.assertEqual(r_low["status"], "new")
        self.assertEqual(r_mid["status"], "review")
        self.assertEqual(r_hi["status"], "qualified")

        # Explicit review on low score is allowed WITH warning
        r_rev = self.store.upsert_prospect(
            make_candidate(company_name="Rev Low Co", website_url="https://revlow.example", scores=low_scores, status="review"),
            run_id="rs", research_date="2026-12-29",
        )
        self.assertEqual(r_rev["status"], "review")
        self.assertTrue(any("NOT qualified" in w for w in r_rev["contract_warnings"]))

        # Bypass attempt: explicit status="qualified" on low score -> refused & downgraded to 'new'!
        r_byp1 = self.store.upsert_prospect(
            make_candidate(company_name="Bypass Low", website_url="https://byp1.example", scores=low_scores, status="qualified"),
            run_id="rs", research_date="2026-12-29",
        )
        self.assertEqual(r_byp1["status"], "new")
        self.assertTrue(any("refused" in w for w in r_byp1["contract_warnings"]))

        # Bypass attempt: score 65 but ZERO verified facts -> refused & downgraded to 'review'!
        r_byp2 = self.store.upsert_prospect(
            make_candidate(company_name="Bypass NoFacts", website_url="https://byp2.example", scores=high_scores, verified_facts=[], status="qualified"),
            run_id="rs", research_date="2026-12-29",
        )
        self.assertEqual(r_byp2["status"], "review")
        self.assertTrue(any("verified_facts=0" in w for w in r_byp2["contract_warnings"]))

        # status="do_not_contact" forces do_not_contact=1 even if caller passes false
        r_dnc = self.store.upsert_prospect(
            make_candidate(company_name="Force DNC", website_url="https://fdnc.example", do_not_contact=False, status="do_not_contact"),
            run_id="rs", research_date="2026-12-29",
        )
        self.assertEqual(self.store.get_prospect(r_dnc["prospect_id"])["do_not_contact"], 1)

        # Invalid status raises ValueError
        with self.assertRaises(ValueError):
            classify_prospect_status(requested_status="hot_lead", total_score=70, evidence_confidence="high", valid_source_urls=["https://a.example"], verified_facts=["f"])

        # Existing NULL-industry row gets updated materially when industry arrives, without weakening DNC or status
        r_null = self.store.upsert_prospect(
            make_candidate(company_name="Null Ind Co", website_url="https://nullind.example", industry=None),
            run_id="rs1", research_date="2026-12-29",
        )
        r_fill = self.store.upsert_prospect(
            make_candidate(company_name="Null Ind Co", website_url="https://nullind.example", industry="Manufacturing"),
            run_id="rs2", research_date="2026-12-29",
        )
        self.assertEqual(r_fill["action"], "updated")
        p_fill = self.store.get_prospect(r_null["prospect_id"])
        assert p_fill is not None
        self.assertEqual(p_fill["industry"], "Manufacturing")
        self.assertEqual(p_fill["do_not_contact"], 1)

    def test_24_reporting_industry_missing_fields_and_consistency(self) -> None:
        r_full = self.store.upsert_prospect(
            make_candidate(company_name="Full Data Co", website_url="https://fulldata.example", industry="Logistics"),
            run_id="r_rep", research_date="2026-12-29",
        )
        r_sparse = self.store.upsert_prospect(
            {
                "company_name": "Sparse Review Co",
                "website_url": "https://sparse.example",
                "scores": {"business_opportunity": 10, "digital_presence_gap": 0, "commercial_potential": 10, "evidence_of_need": 0, "accessibility": 8},
                "status": "review",
                "evidence_confidence": "medium",
                "source_urls": ["https://sparse.example"],
                "verified_facts": ["Website returned HTTP 200."],
            },
            run_id="r_rep", research_date="2026-12-29",
        )
        p_full = self.store.get_prospect(r_full["prospect_id"])
        p_sparse = self.store.get_prospect(r_sparse["prospect_id"])
        assert p_full is not None and p_sparse is not None
        self.assertIsNone(p_sparse["outreach_draft"])  # never auto-generated!

        md = render_daily_report("2026-12-29", {"status": "completed", "qualified_count": 1, "review_count": 1}, [p_full, p_sparse], {}, [], run_id="r_rep")
        self.assertIn("- **Industry:** Logistics", md)
        self.assertIn("- **Industry:** Unavailable", md)
        self.assertIn("- **Identified Opportunity:** None recorded", md)
        self.assertIn("- **Contact Info (public only):** None verified", md)
        self.assertIn("`review (not qualified)`", md)

        wa = render_whatsapp_summary("2026-12-29", {"status": "completed", "qualified_count": 1, "review_count": 1}, [p_full, p_sparse], [], run_id="r_rep")
        self.assertIn("Full Data Co (Logistics)", wa)
        self.assertIn("Sparse Review Co (industry unavailable)", wa)
        self.assertIn("review · not qualified", wa)
        self.assertIn("No opportunity summary recorded.", wa)
        self.assertIn("DNC=RESTRICTED", wa)
        self.assertIn("DRAFT ONLY — NO OUTREACH SENT.", wa)

    def test_09_no_network_or_outreach_code_in_standalone_modules(self) -> None:
        for fname in ("db.py", "scoring.py", "reporting.py", "leadgen_cli.py"):
            src = (HERE / fname).read_text(encoding="utf-8")
            for forbidden in (
                "import smtplib", "urllib.request", "import requests", "import httpx",
                "import aiohttp", "import twilio", "import firebase", "firestore_v1",
                "send_whatsapp", "send_email",
            ):
                self.assertNotIn(forbidden, src.lower(), f"Unexpected '{forbidden}' in {fname}")

    # ==================================================================
    # PHASE 3.5 (v1.4.0) — 10 MANDATORY PERSONAL-EXCLUSION TESTS (A.1–A.10)
    # ==================================================================

    def test_25_exclusion_01_exact_business_name_match(self) -> None:
        with self.assertRaises(PersonalExclusionRejectedError) as ctx:
            self.store.upsert_prospect(
                make_candidate(
                    company_name="Synthetic Velvet Scents Studio",
                    website_url="https://unrelated-domain.example",
                    contact_email="hello@unrelated-domain.example",
                    source_urls=["https://unrelated-domain.example"],
                ),
                run_id="r_ex_01",
                research_date="2026-12-30",
            )
        self.assertEqual(ctx.exception.match.rule_id, "EX-SYNTH-001")
        self.assertEqual(ctx.exception.match.matched_field, "company_name")
        self.assertEqual(self.store.get_stats()["total_prospects"], 0)

    def test_26_exclusion_02_case_insensitive_match(self) -> None:
        for variant in (
            "SYNTHETIC VELVET SCENTS STUDIO",
            "synthetic velvet scents studio",
            "sYnThEtIc VeLvEt ScEnTs StUdIo",
        ):
            with self.assertRaises(PersonalExclusionRejectedError):
                self.store.upsert_prospect(
                    make_candidate(
                        company_name=variant,
                        website_url="https://clean-other.example",
                        contact_email="hi@clean-other.example",
                        source_urls=["https://clean-other.example"],
                    ),
                    run_id="r_ex_02",
                    research_date="2026-12-30",
                )
        self.assertEqual(self.store.get_stats()["total_prospects"], 0)

    def test_27_exclusion_03_whitespace_and_punctuation_normalization(self) -> None:
        # Tests Unicode NFKC/curly quotes, `&` vs `and`, hyphens, extra whitespace, and corporate suffixes
        for variant in (
            "  Okafor  and  Son’s -- Retainer   Logistics   Nigeria   Limited. ",
            "Okafor + Sons Retainer-Logistics PLC",
            "Synthetic   Velvet-Scents'   Studio   Ltd.",
        ):
            with self.assertRaises(PersonalExclusionRejectedError, msg=variant):
                self.store.upsert_prospect(
                    make_candidate(
                        company_name=variant,
                        website_url="https://clean-punct.example",
                        contact_email="info@clean-punct.example",
                        source_urls=["https://clean-punct.example"],
                    ),
                    run_id="r_ex_03",
                    research_date="2026-12-30",
                )
        self.assertEqual(self.store.get_stats()["total_prospects"], 0)

    def test_28_exclusion_04_domain_and_url_normalization(self) -> None:
        # Matches bare domain, www, subdomain, port/query, and path-scoped shared-host URL
        for url in (
            "https://WWW.VELVETSCENTS-SYNTH.EXAMPLE:443/shop/order?utm=1",
            "http://booking.okaforretainer-synth.com.ng/quote",
            "https://www.cal.com/VELVETSCENTS-SYNTH/30min?month=2026-12",
        ):
            with self.assertRaises(PersonalExclusionRejectedError, msg=url):
                self.store.upsert_prospect(
                    make_candidate(
                        company_name="Unrelated Safe Name Ltd",
                        website_url=url,
                        contact_email="hello@safe.example",
                        source_urls=[url],
                    ),
                    run_id="r_ex_04",
                    research_date="2026-12-30",
                )
        # Distinct slug on same shared host cal.com MUST NOT be falsely blocked!
        ok_res = self.store.upsert_prospect(
            make_candidate(
                company_name="Completely Clean Spa",
                website_url="https://cal.com/completely-clean-spa",
                contact_email="hello@cleanspa.example",
                source_urls=["https://cal.com/completely-clean-spa"],
            ),
            run_id="r_ex_04_ok",
            research_date="2026-12-30",
        )
        self.assertEqual(ok_res["action"], "created")
        self.assertEqual(self.store.get_stats()["total_prospects"], 1)

    def test_29_exclusion_05_known_alias_match(self) -> None:
        for alias_name in ("Adebayo Synthetic Scentworks Nigeria Ltd", "Velvet Scents Atelier"):
            with self.assertRaises(PersonalExclusionRejectedError, msg=alias_name):
                self.store.upsert_prospect(
                    make_candidate(
                        company_name=alias_name,
                        website_url="https://newbrand-alias.example",
                        contact_email="hello@newbrand-alias.example",
                        source_urls=["https://newbrand-alias.example"],
                    ),
                    run_id="r_ex_05",
                    research_date="2026-12-30",
                )
        self.assertEqual(self.store.get_stats()["total_prospects"], 0)

    def test_30_exclusion_06_alternative_candidate_field_and_embedded_text(self) -> None:
        # 1. Excluded email address
        # 2. Excluded email domain (`@sub.retainer-holding-synth.example`)
        # 3. Nigerian local phone `0809 998 8877` matching `+2348099988877`
        # 4. WhatsApp `wa.me/2348099988877` link inside `source_urls`
        # 5. Social handle `https://instagram.com/velvetscents_synth/`
        # 6. Unknown raw payload key `founder` carrying excluded alias
        # 7. Free-text `observations` mentioning excluded alias/domain
        cases = [
            {"contact_email": "FOUNDER.SYNTH@Private-Mail.example"},
            {"contact_email": "ops@west.retainer-holding-synth.example"},
            {"contact_email": "safe@safe.example", "contact_whatsapp": "0809-998-8877"},
            {"contact_email": "safe@safe.example", "source_urls": ["https://safe.example", "https://wa.me/2348099988877?text=hi"]},
            {"contact_email": "safe@safe.example", "contact_channel": "https://www.instagram.com/velvetscents_synth/"},
            {"contact_email": "safe@safe.example", "founder": "Adebayo Synthetic Scentworks"},
            {"contact_email": "safe@safe.example", "observations": ["Footer states operated by Velvet Scents Atelier Lagos."]},
        ]
        for idx, overrides in enumerate(cases):
            cand = make_candidate(
                company_name=f"Neutral Shell Co {idx}",
                website_url=f"https://neutralshell{idx}.example",
                source_urls=[f"https://neutralshell{idx}.example"],
            )
            cand.update(overrides)
            with self.assertRaises(PersonalExclusionRejectedError, msg=f"Case {idx}: {overrides}"):
                self.store.upsert_prospect(cand, run_id="r_ex_06", research_date="2026-12-30")
        self.assertEqual(self.store.get_stats()["total_prospects"], 0)

    def test_31_exclusion_07_attempted_update_of_existing_record_into_excluded_identity(self) -> None:
        # Step 1: Create a clean prospect without a website (matched later by exact name + location or external_ref)
        clean = self.store.upsert_prospect(
            make_candidate(
                company_name="Harbor Front Hospitality",
                website_url=None,
                external_ref="ext:harbor_1",
                location="Victoria Island, Lagos",
                contact_email="frontdesk@harborfront-clean.example",
                source_urls=["https://directory.example/harborfront"],
            ),
            run_id="r_seed_clean",
            research_date="2026-12-29",
        )
        pid = clean["prospect_id"]
        before_row = self.store.get_prospect(pid)
        before_sources = self.store.get_sources(pid)
        before_history = self.store.get_history(pid)

        # Step 2: Attempt to update that existing prospect with an excluded domain / contact / source URL
        for bad_update in (
            {"website_url": "https://velvetscents-synth.example/reservations"},
            {"contact_email": "billing@retainer-holding-synth.example"},
            {"source_urls": ["https://directory.example/harborfront", "https://okaforretainer-synth.com.ng/about"]},
        ):
            upd_payload = make_candidate(
                company_name="Harbor Front Hospitality",
                website_url=None,
                external_ref="ext:harbor_1",
                location="Victoria Island, Lagos",
                contact_email="frontdesk@harborfront-clean.example",
                source_urls=["https://directory.example/harborfront"],
            )
            upd_payload.update(bad_update)
            with self.assertRaises(PersonalExclusionRejectedError, msg=str(bad_update)):
                self.store.upsert_prospect(upd_payload, run_id="r_bad_upd", research_date="2026-12-30")

        # Existing prospect, sources, and research_history MUST remain byte-for-byte unchanged!
        self.assertEqual(self.store.get_prospect(pid), before_row)
        self.assertEqual(self.store.get_sources(pid), before_sources)
        self.assertEqual(self.store.get_history(pid), before_history)

    def test_32_exclusion_08_missing_configuration_fails_closed(self) -> None:
        missing_path = self.tmp_path / "does_not_exist_exclusions.json"
        guarded_store = LeadStore(self.db_path, exclusions_path=missing_path)
        with self.assertRaises(ExclusionConfigError) as ctx:
            guarded_store.upsert_prospect(make_candidate(), run_id="r_miss", research_date="2026-12-30")
        self.assertEqual(ctx.exception.code, "EXCLUSION_CONFIG_MISSING")
        self.assertEqual(guarded_store.get_stats()["total_prospects"], 0)

        # Unreadable path (directory instead of regular file) also fails closed
        dir_as_cfg = self.tmp_path / "cfg_dir"
        dir_as_cfg.mkdir()
        dir_store = LeadStore(self.db_path, exclusions_path=dir_as_cfg)
        with self.assertRaises(ExclusionConfigError) as ctx_dir:
            dir_store.upsert_prospect(make_candidate(), run_id="r_dir", research_date="2026-12-30")
        self.assertEqual(ctx_dir.exception.code, "EXCLUSION_CONFIG_UNREADABLE")

        # CLI `ingest` and `check-duplicate` also fail closed with exit code 2 and 0 prospect writes
        cli = HERE / "leadgen_cli.py"
        batch_f = self.tmp_path / "valid_batch.json"
        batch_f.write_text(json.dumps({"research_completed": True, "prospects": [make_candidate()]}), encoding="utf-8")
        p_ing = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "--exclusions-config", str(missing_path), "ingest", "--input", str(batch_f), "--date", "2026-12-30", "--run-id", "run_miss_cfg", "--require-research-complete"],
            capture_output=True, text=True,
        )
        self.assertEqual(p_ing.returncode, 2)
        self.assertEqual(self.store.get_stats()["total_prospects"], 0)
        r_miss = self.store.get_run("run_miss_cfg")
        assert r_miss is not None
        self.assertEqual(r_miss["ingestion_status"], "failed")
        self.assertEqual(r_miss["overall_status"], "failed")

    def test_33_exclusion_09_malformed_and_disabled_configuration_fails_closed(self) -> None:
        bad_payloads = [
            "",  # empty file
            "{not valid json",
            json.dumps(["not_an_object"]),
            json.dumps({"schema_version": 2, "fail_closed": True, "rules": []}),
            json.dumps({"schema_version": 1, "fail_closed": False, "rules": [{"rule_id": "EX-1", "category": "c", "enabled": True, "domains": ["a.example"]}]}),
            json.dumps({"schema_version": 1, "fail_closed": True, "rules": []}),
            # Disabled rule forbidden!
            json.dumps({"schema_version": 1, "fail_closed": True, "rules": [{"rule_id": "EX-1", "category": "c", "enabled": False, "domains": ["a.example"]}]}),
            # Empty rule with zero identifiers forbidden!
            json.dumps({"schema_version": 1, "fail_closed": True, "rules": [{"rule_id": "EX-1", "category": "c", "enabled": True}]}),
            # Shared host in `domains` forbidden (must use path-scoped `urls` or `handles`)!
            json.dumps({"schema_version": 1, "fail_closed": True, "rules": [{"rule_id": "EX-1", "category": "c", "enabled": True, "domains": ["cal.com"]}]}),
        ]
        for idx, raw_txt in enumerate(bad_payloads):
            cfg_file = self.tmp_path / f"bad_excl_{idx}.json"
            cfg_file.write_text(raw_txt, encoding="utf-8")
            with self.assertRaises(ExclusionConfigError, msg=f"Payload #{idx} did not fail closed"):
                ExclusionPolicy.load(cfg_file)
            bad_store = LeadStore(self.db_path, exclusions_path=cfg_file)
            with self.assertRaises(ExclusionConfigError):
                bad_store.upsert_prospect(make_candidate(), run_id=f"r_bad_{idx}", research_date="2026-12-30")
        self.assertEqual(self.store.get_stats()["total_prospects"], 0)

    def test_34_exclusion_10_zero_db_writes_and_strict_redaction_across_outputs(self) -> None:
        # Also verify exclusions.py itself has zero network/outreach imports
        excl_src = (HERE / "exclusions.py").read_text(encoding="utf-8").lower()
        for forbidden in ("import smtplib", "urllib.request", "import requests", "import httpx", "send_whatsapp", "send_email"):
            self.assertNotIn(forbidden, excl_src)

        cli = HERE / "leadgen_cli.py"
        report_dir = self.tmp_path / "reports_redacted"
        batch_file = self.tmp_path / "excl_batch.json"
        batch_file.write_text(
            json.dumps({
                "research_completed": True,
                "prospects": [
                    make_candidate(
                        company_name="Synthetic Velvet Scents Studio",
                        website_url="https://velvetscents-synth.example/order",
                        contact_name="Adebayo Synthetic Scentworks",
                        contact_email="founder.synth@private-mail.example",
                        contact_phone="08099988877",
                        source_urls=["https://velvetscents-synth.example/order"],
                    ),
                ],
            }),
            encoding="utf-8",
        )
        proc = subprocess.run(
            [
                sys.executable, str(cli),
                "--db", str(self.db_path),
                "--exclusions-config", str(self.exclusions_path),
                "ingest",
                "--input", str(batch_file),
                "--date", "2026-12-30",
                "--run-id", "run_excl_redact_test",
                "--report-dir", str(report_dir),
                "--write-local-digest",
                "--require-research-complete",
            ],
            capture_output=True, text=True, check=True,
        )

        # 1. ZERO database writes to prospects, sources, or research_history
        stats = self.store.get_stats()
        self.assertEqual(stats["total_prospects"], 0)
        self.assertEqual(stats["source_rows"], 0)
        self.assertEqual(stats["research_history_rows"], 0)

        # 2. Check CLI check-duplicate redaction too
        p_chk = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "--exclusions-config", str(self.exclusions_path), "check-duplicate", "--company", "Adebayo Synthetic Scentworks"],
            capture_output=True, text=True, check=True,
        )
        chk_json = json.loads(p_chk.stdout)
        self.assertTrue(chk_json["excluded"])
        self.assertEqual(chk_json["exclusion"]["rule_id"], "EX-SYNTH-001")

        # 3. Verify ZERO private identifiers appear anywhere in stdout, stderr, SQLite `runs`, Markdown, or digest
        run_row = self.store.get_run("run_excl_redact_test")
        assert run_row is not None
        self.assertEqual(run_row["rejected_count"], 1)
        md_text = Path(run_row["report_path"]).read_text(encoding="utf-8")
        dg_text = Path(run_row["digest_path"]).read_text(encoding="utf-8")
        combined_surfaces = "\n".join([
            proc.stdout,
            proc.stderr,
            p_chk.stdout,
            json.dumps(run_row),
            md_text,
            dg_text,
        ]).lower()

        for secret_token in (
            "velvet scents",
            "velvetscents",
            "adebayo synthetic",
            "founder.synth",
            "private-mail.example",
            "retainer-holding-synth",
            "8099988877",
            "okafor",
        ):
            self.assertNotIn(secret_token, combined_surfaces, f"Leaked private token: {secret_token}")
        self.assertIn("ex-synth-001", combined_surfaces)

    # ==================================================================
    # PHASE 3.5 (v1.4.0) — 6 MANDATORY RUN-ID & RETRY TESTS (B.1–B.6)
    # ==================================================================

    def test_35_run_retry_01_first_daily_scheduled_execution(self) -> None:
        cli = HERE / "leadgen_cli.py"
        report_dir = self.tmp_path / "reports_b1"
        bf = self.tmp_path / "b1.json"
        bf.write_text(json.dumps({"research_completed": True, "prospects": [make_candidate()]}), encoding="utf-8")

        # Scheduled mode CANNOT invoke --authorize-retry
        p_forbid = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(bf), "--date", "2026-12-30", "--scheduled-daily", "--authorize-retry", "--require-research-complete"],
            capture_output=True, text=True,
        )
        self.assertEqual(p_forbid.returncode, 4)

        # Normal first scheduled daily execution claims `run_daily_2026-12-30`
        p1 = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(bf), "--date", "2026-12-30", "--scheduled-daily", "--report-dir", str(report_dir), "--require-research-complete"],
            capture_output=True, text=True, check=True,
        )
        out = json.loads(p1.stdout)["run"]
        self.assertEqual(out["run_id"], "run_daily_2026-12-30")
        self.assertEqual(out["trigger_mode"], "scheduled")
        self.assertEqual(out["attempt_number"], 0)
        self.assertIsNone(out["parent_run_id"])
        self.assertEqual(out["overall_status"], "completed")

    def test_36_run_retry_02_duplicate_attempt_same_run_id_and_concurrent_claiming(self) -> None:
        # 1. Concurrent multi-thread race to claim the same scheduled run_id:
        #    EXACTLY ONE thread wins; all others raise DuplicateRunIdError!
        barrier = threading.Barrier(5)
        successes: list[str] = []
        dups: list[str] = []
        lock = threading.Lock()

        def worker() -> None:
            local_store = LeadStore(self.db_path, exclusions_path=self.exclusions_path)
            barrier.wait()
            try:
                claimed = local_store.claim_run(
                    "run_daily_2026-12-30",
                    "2026-12-30",
                    trigger_mode="scheduled",
                )
                with lock:
                    successes.append(claimed["run_id"])
            except DuplicateRunIdError as exc:
                with lock:
                    dups.append(str(exc))

        threads = [threading.Thread(target=worker) for _ in range(5)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        self.assertEqual(len(successes), 1)
        self.assertEqual(len(dups), 4)

        # 2. Duplicate CLI ingest attempt while run is `running` -> refused (exit 4, 0 writes)
        cli = HERE / "leadgen_cli.py"
        bf = self.tmp_path / "dup.json"
        bf.write_text(json.dumps({"research_completed": True, "prospects": [make_candidate()]}), encoding="utf-8")
        p_dup_running = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(bf), "--date", "2026-12-30", "--scheduled-daily", "--require-research-complete"],
            capture_output=True, text=True,
        )
        self.assertEqual(p_dup_running.returncode, 4)

        # 3. Transition to failed, verify duplicate attempt on failed run_id ALSO refused without overwriting
        self.store._transition_claimed_run_research_failed("run_daily_2026-12-30", "Initial failure")
        before_failed = self.store.get_run("run_daily_2026-12-30")
        p_dup_failed = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(bf), "--run-id", "run_daily_2026-12-30", "--date", "2026-12-30", "--require-research-complete"],
            capture_output=True, text=True,
        )
        self.assertEqual(p_dup_failed.returncode, 4)
        self.assertEqual(self.store.get_run("run_daily_2026-12-30"), before_failed)
        self.assertEqual(self.store.get_stats()["total_prospects"], 0)

    def test_37_run_retry_03_authorized_retry_after_failed_run(self) -> None:
        cli = HERE / "leadgen_cli.py"
        report_dir = self.tmp_path / "reports_b3"

        # Fail the base daily run first
        bad_f = self.tmp_path / "bad_b3.json"
        bad_f.write_text(json.dumps({"research_completed": False, "prospects": []}), encoding="utf-8")
        p_fail = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(bad_f), "--date", "2026-12-30", "--scheduled-daily", "--require-research-complete"],
            capture_output=True, text=True,
        )
        self.assertEqual(p_fail.returncode, 2)
        orig_failed = self.store.get_run("run_daily_2026-12-30")
        assert orig_failed is not None
        self.assertEqual(orig_failed["overall_status"], "failed")

        # Spoofing `--run-id run_daily_2026-12-30_retry_01` WITHOUT `--authorize-retry` MUST fail (exit 4)
        good_f = self.tmp_path / "good_b3.json"
        good_f.write_text(json.dumps({"research_completed": True, "prospects": [make_candidate()]}), encoding="utf-8")
        p_spoof = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(good_f), "--date", "2026-12-30", "--run-id", "run_daily_2026-12-30_retry_01", "--require-research-complete"],
            capture_output=True, text=True,
        )
        self.assertEqual(p_spoof.returncode, 4)

        # Direct API call without authorize_retry=True raises RetryNotAuthorizedError
        with self.assertRaises(RetryNotAuthorizedError):
            self.store.claim_authorized_retry_run("2026-12-30", authorize_retry=False)

        # Authorized manual retry allocates `run_daily_2026-12-30_retry_01` and succeeds
        p_retry = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(good_f), "--date", "2026-12-30", "--authorize-retry", "--parent-run-id", "run_daily_2026-12-30", "--report-dir", str(report_dir), "--require-research-complete"],
            capture_output=True, text=True, check=True,
        )
        r_out = json.loads(p_retry.stdout)["run"]
        self.assertEqual(r_out["run_id"], "run_daily_2026-12-30_retry_01")
        self.assertEqual(r_out["trigger_mode"], "manual_retry")
        self.assertEqual(r_out["attempt_number"], 1)
        self.assertEqual(r_out["parent_run_id"], "run_daily_2026-12-30")
        self.assertEqual(r_out["overall_status"], "completed")

        # Original failed run remains completely untouched!
        self.assertEqual(self.store.get_run("run_daily_2026-12-30"), orig_failed)

    def test_38_run_retry_04_attempted_retry_after_completed_or_warnings_run_refused(self) -> None:
        cli = HERE / "leadgen_cli.py"
        report_dir = self.tmp_path / "reports_b4"
        good_f = self.tmp_path / "good_b4.json"
        good_f.write_text(json.dumps({"research_completed": True, "prospects": [make_candidate()]}), encoding="utf-8")

        # 1. Retry before any base daily run exists -> refused (exit 4)
        p_no_base = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(good_f), "--date", "2026-12-30", "--authorize-retry", "--require-research-complete"],
            capture_output=True, text=True,
        )
        self.assertEqual(p_no_base.returncode, 4)

        # 2. Retry while an attempt is actively `running` -> refused
        self.store.claim_run("run_daily_2026-12-31", "2026-12-31", trigger_mode="scheduled")
        with self.assertRaises(RetryPreconditionError):
            self.store.claim_authorized_retry_run("2026-12-31", authorize_retry=True)

        # 3. Complete `run_daily_2026-12-30`, then attempt `--authorize-retry` -> refused (exit 4, 0 writes)
        subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(good_f), "--date", "2026-12-30", "--scheduled-daily", "--report-dir", str(report_dir), "--require-research-complete"],
            capture_output=True, text=True, check=True,
        )
        p_after_done = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(good_f), "--date", "2026-12-30", "--authorize-retry", "--require-research-complete"],
            capture_output=True, text=True,
        )
        self.assertEqual(p_after_done.returncode, 4)
        self.assertIn("already succeeded database ingestion", p_after_done.stderr)

        # 4. Also refused when a date has `completed_with_warnings` (`ingestion_status == 'succeeded'`)!
        blocked_file_as_dir = self.tmp_path / "blocked_report_dir"
        blocked_file_as_dir.write_text("not a dir", encoding="utf-8")
        good_f2 = self.tmp_path / "good_b4_2.json"
        good_f2.write_text(json.dumps({"research_completed": True, "prospects": [make_candidate(company_name="Warn Co", website_url="https://warnco.example")]}), encoding="utf-8")
        p_warn = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(good_f2), "--date", "2027-01-01", "--scheduled-daily", "--report-dir", str(blocked_file_as_dir), "--require-research-complete"],
            capture_output=True, text=True,
        )
        self.assertEqual(p_warn.returncode, 5)
        p_retry_warn = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(good_f2), "--date", "2027-01-01", "--authorize-retry", "--require-research-complete"],
            capture_output=True, text=True,
        )
        self.assertEqual(p_retry_warn.returncode, 4)
        self.assertIn("report --run-id run_daily_2027-01-01", p_retry_warn.stderr)

    def test_39_run_retry_05_multiple_sequential_retries(self) -> None:
        # Base run fails -> retry_01 fails -> retry_02 fails -> retry_03 succeeds
        self.store.claim_run("run_daily_2026-12-30", "2026-12-30", trigger_mode="scheduled")
        self.store._transition_claimed_run_research_failed("run_daily_2026-12-30", "Failure 0")

        r1 = self.store.claim_authorized_retry_run("2026-12-30", authorize_retry=True)
        self.assertEqual(r1["run_id"], "run_daily_2026-12-30_retry_01")
        self.assertEqual(r1["attempt_number"], 1)
        self.assertEqual(r1["parent_run_id"], "run_daily_2026-12-30")
        self.store._transition_claimed_run_ingestion_failed(r1["run_id"], "Failure 1")

        r2 = self.store.claim_authorized_retry_run("2026-12-30", authorize_retry=True)
        self.assertEqual(r2["run_id"], "run_daily_2026-12-30_retry_02")
        self.assertEqual(r2["attempt_number"], 2)
        self.assertEqual(r2["parent_run_id"], "run_daily_2026-12-30_retry_01")
        self.store._transition_claimed_run_research_failed(r2["run_id"], "Failure 2")

        r3 = self.store.claim_authorized_retry_run("2026-12-30", authorize_retry=True)
        self.assertEqual(r3["run_id"], "run_daily_2026-12-30_retry_03")
        self.assertEqual(r3["attempt_number"], 3)
        self.assertEqual(r3["parent_run_id"], "run_daily_2026-12-30_retry_02")
        self.store.ingest_batch(
            run_id=r3["run_id"],
            research_date="2026-12-30",
            candidates=[make_candidate()],
        )
        self.store.finalize_run_reporting(r3["run_id"], markdown_status="succeeded", report_path="/tmp/ok.md")

        # Now that retry_03 succeeded, any further retry is blocked!
        with self.assertRaises(RetryPreconditionError):
            self.store.claim_authorized_retry_run("2026-12-30", authorize_retry=True)

    def test_40_run_retry_06_preservation_of_all_historical_run_records(self) -> None:
        self.store.claim_run("run_daily_2026-12-30", "2026-12-30", started_at="2026-12-30T08:15:00Z", trigger_mode="scheduled")
        f0 = self.store._transition_claimed_run_research_failed("run_daily_2026-12-30", "HTTP timeout")

        self.store.claim_authorized_retry_run("2026-12-30", authorize_retry=True, started_at="2026-12-30T09:00:00Z")
        f1 = self.store._transition_claimed_run_ingestion_failed("run_daily_2026-12-30_retry_01", "Temporary lock")

        self.store.claim_authorized_retry_run("2026-12-30", authorize_retry=True, started_at="2026-12-30T09:30:00Z")
        self.store.ingest_batch(run_id="run_daily_2026-12-30_retry_02", research_date="2026-12-30", candidates=[make_candidate()])
        s2 = self.store.finalize_run_reporting("run_daily_2026-12-30_retry_02", markdown_status="succeeded", report_path="/tmp/r2.md")

        history = self.store.list_runs(research_date="2026-12-30")
        self.assertEqual([h["run_id"] for h in history], [
            "run_daily_2026-12-30",
            "run_daily_2026-12-30_retry_01",
            "run_daily_2026-12-30_retry_02",
        ])
        self.assertEqual([h["overall_status"] for h in history], ["failed", "failed", "completed"])
        self.assertEqual([h["attempt_number"] for h in history], [0, 1, 2])
        self.assertEqual(history[0]["error_message"], f0["error_message"])
        self.assertEqual(history[0]["finished_at"], f0["finished_at"])
        self.assertEqual(history[1]["ingestion_error"], f1["ingestion_error"])
        self.assertEqual(history[2]["report_path"], s2["report_path"])

        # Attempting record_run with an existing ID raises DuplicateRunIdError instead of overwriting
        with self.assertRaises(DuplicateRunIdError):
            self.store.record_run({"run_id": "run_daily_2026-12-30", "research_date": "2026-12-30", "started_at": "2026-12-30T10:00:00Z", "status": "completed"})

    # ==================================================================
    # PHASE 3.5 (v1.4.0) — 7 MANDATORY SPLIT INGESTION/REPORTING TESTS (D.1–D.7)
    # ==================================================================

    def test_41_split_status_01_research_failure_before_ingestion(self) -> None:
        cli = HERE / "leadgen_cli.py"
        bad_f = self.tmp_path / "incomplete_d1.json"
        bad_f.write_text(json.dumps({"research_completed": False, "prospects": [make_candidate()]}), encoding="utf-8")

        p = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "ingest", "--input", str(bad_f), "--date", "2026-12-30", "--scheduled-daily", "--require-research-complete"],
            capture_output=True, text=True,
        )
        self.assertEqual(p.returncode, 2)
        run = self.store.get_run("run_daily_2026-12-30")
        assert run is not None
        self.assertEqual(run["research_status"], "failed")
        self.assertEqual(run["ingestion_status"], "not_started")
        self.assertEqual(run["markdown_report_status"], "skipped")
        self.assertEqual(run["digest_report_status"], "skipped")
        self.assertEqual(run["reporting_status"], "skipped")
        self.assertEqual(run["overall_status"], "failed")
        self.assertEqual(self.store.get_stats()["total_prospects"], 0)

    def test_42_split_status_02_ingestion_failure_and_atomic_batch_rollback(self) -> None:
        # Claim run, then inject a mid-transaction DB failure AFTER candidate #1 is inserted
        self.store.claim_run("run_daily_2026-12-30", "2026-12-30", trigger_mode="scheduled")
        cands = [
            make_candidate(company_name="First Valid Co", website_url="https://firstvalid.example"),
            make_candidate(company_name="Second Valid Co", website_url="https://secondvalid.example"),
        ]
        with self.assertRaises(sqlite3.OperationalError):
            self.store.ingest_batch(
                run_id="run_daily_2026-12-30",
                research_date="2026-12-30",
                candidates=cands,
                _inject_db_failure_after=1,
            )

        # Atomic rollback MUST leave ZERO rows in prospects, sources, and research_history!
        stats = self.store.get_stats()
        self.assertEqual(stats["total_prospects"], 0)
        self.assertEqual(stats["source_rows"], 0)
        self.assertEqual(stats["research_history_rows"], 0)

        run = self.store.get_run("run_daily_2026-12-30")
        assert run is not None
        self.assertEqual(run["research_status"], "succeeded")
        self.assertEqual(run["ingestion_status"], "failed")
        self.assertEqual(run["reporting_status"], "skipped")
        self.assertEqual(run["overall_status"], "failed")
        self.assertIsNotNone(run["ingestion_error"])
        self.assertIsNone(run["ingested_at"])

    def test_43_split_status_03_successful_ingestion_and_successful_reporting(self) -> None:
        cli = HERE / "leadgen_cli.py"
        report_dir = self.tmp_path / "reports_d3"
        bf = self.tmp_path / "d3.json"
        bf.write_text(json.dumps({"research_completed": True, "prospects": [make_candidate()]}), encoding="utf-8")

        p = subprocess.run(
            [
                sys.executable, str(cli), "--db", str(self.db_path),
                "ingest", "--input", str(bf), "--date", "2026-12-30",
                "--scheduled-daily", "--report-dir", str(report_dir),
                "--write-local-digest", "--require-research-complete",
            ],
            capture_output=True, text=True, check=True,
        )
        self.assertEqual(p.returncode, 0)
        run = self.store.get_run("run_daily_2026-12-30")
        assert run is not None
        self.assertEqual(run["research_status"], "succeeded")
        self.assertEqual(run["ingestion_status"], "succeeded")
        self.assertEqual(run["markdown_report_status"], "succeeded")
        self.assertEqual(run["digest_report_status"], "succeeded")
        self.assertEqual(run["reporting_status"], "succeeded")
        self.assertEqual(run["overall_status"], "completed")
        self.assertEqual(run["status"], "completed")
        self.assertIsNotNone(run["ingested_at"])
        self.assertIsNotNone(run["reported_at"])
        self.assertTrue(Path(run["report_path"]).exists())
        self.assertTrue(Path(run["digest_path"]).exists())

    def test_44_split_status_04_successful_ingestion_but_failed_markdown_report(self) -> None:
        cli = HERE / "leadgen_cli.py"
        # Point --report-dir to a regular file so mkdir raises OSError AFTER DB commit
        blocker_file = self.tmp_path / "not_a_directory"
        blocker_file.write_text("file blocking mkdir", encoding="utf-8")
        bf = self.tmp_path / "d4.json"
        bf.write_text(json.dumps({"research_completed": True, "prospects": [make_candidate()]}), encoding="utf-8")

        p = subprocess.run(
            [
                sys.executable, str(cli), "--db", str(self.db_path),
                "ingest", "--input", str(bf), "--date", "2026-12-30",
                "--scheduled-daily", "--report-dir", str(blocker_file),
                "--require-research-complete",
            ],
            capture_output=True, text=True,
        )
        self.assertEqual(p.returncode, 5)
        payload = json.loads(p.stdout)
        self.assertTrue(payload["ingestion_ok"])
        self.assertFalse(payload["reporting_ok"])

        # Prospect MUST remain committed in SQLite, and ingestion MUST NOT be marked failed!
        self.assertEqual(self.store.get_stats()["total_prospects"], 1)
        run = self.store.get_run("run_daily_2026-12-30")
        assert run is not None
        self.assertEqual(run["research_status"], "succeeded")
        self.assertEqual(run["ingestion_status"], "succeeded")
        self.assertEqual(run["markdown_report_status"], "failed")
        self.assertEqual(run["digest_report_status"], "not_requested")
        self.assertEqual(run["reporting_status"], "failed")
        self.assertEqual(run["overall_status"], "completed_with_warnings")
        self.assertIsNone(run["ingestion_error"])
        self.assertIn("markdown_report_failed", run["report_error"])

    def test_45_split_status_05_successful_ingestion_and_markdown_but_failed_digest(self) -> None:
        cli = HERE / "leadgen_cli.py"
        valid_md_dir = self.tmp_path / "md_ok"
        bad_digest_dir = self.tmp_path / "digest_blocker_file"
        bad_digest_dir.write_text("file blocking digest mkdir", encoding="utf-8")

        bf = self.tmp_path / "d5.json"
        bf.write_text(json.dumps({"research_completed": True, "prospects": [make_candidate()]}), encoding="utf-8")

        p = subprocess.run(
            [
                sys.executable, str(cli), "--db", str(self.db_path),
                "ingest", "--input", str(bf), "--date", "2026-12-30",
                "--scheduled-daily", "--report-dir", str(valid_md_dir),
                "--digest-dir", str(bad_digest_dir), "--write-local-digest",
                "--require-research-complete",
            ],
            capture_output=True, text=True,
        )
        self.assertEqual(p.returncode, 5)
        run = self.store.get_run("run_daily_2026-12-30")
        assert run is not None
        self.assertEqual(run["ingestion_status"], "succeeded")
        self.assertEqual(run["markdown_report_status"], "succeeded")
        self.assertTrue(Path(run["report_path"]).exists())
        self.assertEqual(run["digest_report_status"], "failed")
        self.assertIsNone(run["digest_path"])
        self.assertEqual(run["reporting_status"], "partial_failed")
        self.assertEqual(run["overall_status"], "completed_with_warnings")
        self.assertIn("digest_report_failed", run["report_error"])

    def test_46_split_status_06_report_retry_without_database_re_ingestion(self) -> None:
        cli = HERE / "leadgen_cli.py"
        blocker_file = self.tmp_path / "report_blocker"
        blocker_file.write_text("blocks initial report", encoding="utf-8")
        recovery_dir = self.tmp_path / "recovered_reports"

        bf = self.tmp_path / "d6.json"
        bf.write_text(json.dumps({"research_completed": True, "prospects": [make_candidate()]}), encoding="utf-8")

        # Initial ingest commits DB (`ingestion_status=succeeded`) but fails both Markdown & digest (`exit 5`)
        p_init = subprocess.run(
            [
                sys.executable, str(cli), "--db", str(self.db_path),
                "ingest", "--input", str(bf), "--date", "2026-12-30",
                "--scheduled-daily", "--report-dir", str(blocker_file),
                "--write-local-digest", "--require-research-complete",
            ],
            capture_output=True, text=True,
        )
        self.assertEqual(p_init.returncode, 5)

        # Snapshot exact database rows BEFORE running `report --run-id`
        prospects_before = self.store.list_prospects(limit=50)
        self.assertEqual(len(prospects_before), 1)
        pid = prospects_before[0]["id"]
        sources_before = self.store.get_sources(pid)
        history_before = self.store.get_history(pid)
        ingested_at_before = self.store.get_run("run_daily_2026-12-30")["ingested_at"]

        # Delete the input batch file to prove `report --run-id` reconstructs purely from SQLite!
        bf.unlink()

        p_rec = subprocess.run(
            [
                sys.executable, str(cli), "--db", str(self.db_path),
                "report", "--run-id", "run_daily_2026-12-30",
                "--report-dir", str(recovery_dir),
            ],
            capture_output=True, text=True, check=True,
        )
        self.assertEqual(p_rec.returncode, 0)
        rec_out = json.loads(p_rec.stdout)
        self.assertTrue(rec_out["ok"])
        self.assertEqual(rec_out["overall_status"], "completed")
        self.assertEqual(rec_out["reporting_status"], "succeeded")
        self.assertTrue(Path(rec_out["report_path"]).exists())
        self.assertTrue(Path(rec_out["digest_path"]).exists())

        # Confirm ZERO mutations occurred on prospects, sources, research_history, or ingested_at!
        self.assertEqual(self.store.list_prospects(limit=50), prospects_before)
        self.assertEqual(self.store.get_sources(pid), sources_before)
        self.assertEqual(self.store.get_history(pid), history_before)
        run_after = self.store.get_run("run_daily_2026-12-30")
        assert run_after is not None
        self.assertEqual(run_after["ingested_at"], ingested_at_before)
        self.assertIsNone(run_after["report_error"])
        self.assertEqual(run_after["overall_status"], "completed")

        # Also verify `report --run-id` refuses runs where ingestion never succeeded
        self.store.record_failed_run_once("run_never_ingested", "Pre-ingest abort", research_date="2026-12-30")
        p_refuse = subprocess.run(
            [sys.executable, str(cli), "--db", str(self.db_path), "report", "--run-id", "run_never_ingested", "--report-dir", str(recovery_dir)],
            capture_output=True, text=True,
        )
        self.assertEqual(p_refuse.returncode, 3)

    def test_47_split_status_07_funnel_reconciliation_and_v1_3_0_migration_compatibility(self) -> None:
        # Part A: Verify additive migration from deployed v1.3.0 schema preserves historical runs & DNC=1
        v13_db = self.tmp_path / "v1_3_0_compat.sqlite"
        conn = sqlite3.connect(str(v13_db))
        conn.executescript(
            """
            CREATE TABLE prospects (
                id TEXT PRIMARY KEY, company_name TEXT NOT NULL, normalized_name TEXT NOT NULL,
                website_url TEXT, normalized_domain TEXT, location TEXT NOT NULL DEFAULT '',
                normalized_location TEXT NOT NULL DEFAULT '', industry TEXT, source_type TEXT NOT NULL DEFAULT 'direct',
                source_platform TEXT, external_ref TEXT, contact_name TEXT, contact_email TEXT,
                contact_phone TEXT, contact_whatsapp TEXT, contact_channel TEXT,
                do_not_contact INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'new',
                opportunity_summary TEXT, suggested_service TEXT, outreach_draft TEXT,
                business_opportunity_score INTEGER NOT NULL DEFAULT 0,
                digital_presence_gap_score INTEGER NOT NULL DEFAULT 0,
                commercial_potential_score INTEGER NOT NULL DEFAULT 0,
                evidence_of_need_score INTEGER NOT NULL DEFAULT 0,
                accessibility_score INTEGER NOT NULL DEFAULT 0, total_score INTEGER NOT NULL DEFAULT 0,
                evidence_confidence TEXT NOT NULL DEFAULT 'low', verified_facts_json TEXT NOT NULL DEFAULT '[]',
                observations_json TEXT NOT NULL DEFAULT '[]', unverified_json TEXT NOT NULL DEFAULT '[]',
                missing_info_json TEXT NOT NULL DEFAULT '[]', primary_source_url TEXT,
                discovered_at TEXT NOT NULL, last_researched_at TEXT NOT NULL,
                updated_at TEXT NOT NULL, last_run_id TEXT, version INTEGER NOT NULL DEFAULT 1
            );
            CREATE TABLE sources (
                id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL, url TEXT NOT NULL,
                source_type TEXT NOT NULL DEFAULT 'web', observed_date TEXT NOT NULL, note TEXT,
                UNIQUE(prospect_id, url)
            );
            CREATE TABLE research_history (
                id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL, run_id TEXT, researched_at TEXT NOT NULL,
                event_type TEXT NOT NULL, source_url TEXT, summary TEXT NOT NULL,
                score_snapshot INTEGER NOT NULL, confidence_snapshot TEXT NOT NULL,
                evidence_json TEXT NOT NULL DEFAULT '{}'
            );
            CREATE TABLE runs (
                run_id TEXT PRIMARY KEY, research_date TEXT NOT NULL, started_at TEXT NOT NULL,
                finished_at TEXT, status TEXT NOT NULL, discovered_count INTEGER NOT NULL DEFAULT 0,
                verified_count INTEGER NOT NULL DEFAULT 0, new_count INTEGER NOT NULL DEFAULT 0,
                updated_count INTEGER NOT NULL DEFAULT 0, duplicate_count INTEGER NOT NULL DEFAULT 0,
                qualified_count INTEGER NOT NULL DEFAULT 0, rejected_count INTEGER NOT NULL DEFAULT 0,
                candidates_discovered INTEGER NOT NULL DEFAULT 0, candidates_inspected INTEGER NOT NULL DEFAULT 0,
                duplicates_excluded INTEGER NOT NULL DEFAULT 0, review_count INTEGER NOT NULL DEFAULT 0,
                pre_ingest_duplicates INTEGER NOT NULL DEFAULT 0, in_ingest_duplicates INTEGER NOT NULL DEFAULT 0,
                excluded_json TEXT NOT NULL DEFAULT '[]', rejected_json TEXT NOT NULL DEFAULT '[]',
                limitations_json TEXT NOT NULL DEFAULT '[]', report_path TEXT, error_message TEXT
            );
            INSERT INTO prospects (id, company_name, normalized_name, website_url, normalized_domain, do_not_contact, status, total_score, evidence_confidence, discovered_at, last_researched_at, updated_at, last_run_id)
            VALUES ('prs_v13', 'Historical Seed Ltd', 'historical seed', 'https://histseed.example', 'histseed.example', 1, 'review', 48, 'medium', '2026-12-29', '2026-12-29', '2026-12-29T17:00:00Z', 'run_v13_ok');
            INSERT INTO runs (run_id, research_date, started_at, finished_at, status, new_count, candidates_discovered, candidates_inspected, review_count, report_path)
            VALUES ('run_v13_ok', '2026-12-29', '2026-12-29T17:00:00Z', '2026-12-29T17:03:00Z', 'completed', 1, 1, 1, 1, '/tmp/v13.md');
            INSERT INTO runs (run_id, research_date, started_at, finished_at, status, error_message)
            VALUES ('run_v13_fail', '2026-12-29', '2026-12-29T16:00:00Z', '2026-12-29T16:01:00Z', 'failed', 'bs4 missing');
            """
        )
        conn.commit()
        conn.close()

        migrated = LeadStore(v13_db, exclusions_path=self.exclusions_path)
        hist_p = migrated.get_prospect("prs_v13")
        assert hist_p is not None
        self.assertEqual(hist_p["do_not_contact"], 1)
        r_ok = migrated.get_run("run_v13_ok")
        r_fl = migrated.get_run("run_v13_fail")
        assert r_ok is not None and r_fl is not None
        self.assertEqual(r_ok["overall_status"], "completed")
        self.assertEqual(r_ok["ingestion_status"], "succeeded")
        self.assertEqual(r_ok["reporting_status"], "succeeded")
        self.assertEqual(r_fl["overall_status"], "failed")
        self.assertEqual(r_fl["ingestion_status"], "not_started")
        self.assertEqual(r_fl["reporting_status"], "skipped")

        # Part B: Full 8-stage funnel reconciliation across SQLite, recovered Markdown, and local digest
        cli = HERE / "leadgen_cli.py"
        report_dir = self.tmp_path / "funnel_d7"
        batch = {
            "research_completed": True,
            "candidates_discovered": 6,
            "candidates_inspected": 4,
            "excluded_duplicates": [
                {"company_name": "PreDup Co", "website_url": "https://predup.example", "match_reason": "normalized_domain"}
            ],
            "rejected_candidates": [
                {"company_name": "Offline Co", "website_url": "https://offline.example", "reason": "HTTP 503"}
            ],
            "prospects": [
                # 1. Created qualified (77)
                make_candidate(company_name="Qual New Co", website_url="https://qualnew.example"),
                # 2. Legitimately updates prs_v13 -> qualified (77, high)
                make_candidate(company_name="Historical Seed Ltd", website_url="https://histseed.example", contact_email="new@histseed.example"),
                # 3. Created review (50)
                make_candidate(
                    company_name="Rev New Co",
                    website_url="https://revnew.example",
                    scores={"business_opportunity": 15, "digital_presence_gap": 10, "commercial_potential": 12, "evidence_of_need": 3, "accessibility": 10},
                    evidence_confidence="medium",
                ),
                # 4. Rejected by deterministic personal exclusion in-ingest!
                make_candidate(company_name="Synthetic Velvet Scents Studio", website_url="https://velvetscents-synth.example"),
            ],
        }
        bf = self.tmp_path / "d7_batch.json"
        bf.write_text(json.dumps(batch), encoding="utf-8")
        p_ing = subprocess.run(
            [
                sys.executable, str(cli), "--db", str(v13_db),
                "ingest", "--input", str(bf), "--date", "2026-12-30",
                "--scheduled-daily", "--report-dir", str(report_dir),
                "--write-local-digest", "--require-research-complete",
            ],
            capture_output=True, text=True, check=True,
        )
        run_d7 = json.loads(p_ing.stdout)["run"]
        self.assertEqual(run_d7["candidates_discovered"], 6)
        self.assertEqual(run_d7["candidates_inspected"], 4)
        self.assertEqual(run_d7["duplicates_excluded"], 1)
        self.assertEqual(run_d7["new_count"], 2)
        self.assertEqual(run_d7["updated_count"], 1)
        self.assertEqual(run_d7["qualified_count"], 2)
        self.assertEqual(run_d7["review_count"], 1)
        self.assertEqual(run_d7["rejected_count"], 2)  # 1 pre-ingest + 1 exclusion hit

        md_txt = Path(run_d7["report_path"]).read_text(encoding="utf-8")
        dg_txt = Path(run_d7["digest_path"]).read_text(encoding="utf-8")
        self.assertIn("| 1. Candidates discovered (`candidates_discovered`) | 6 |", md_txt)
        self.assertIn("| 2. Candidates inspected (`candidates_inspected`) | 4 |", md_txt)
        self.assertIn("| 4. New prospects created (`created_count`) | 2 |", md_txt)
        self.assertIn("| 5. Existing prospects updated (`updated_count`) | 1 |", md_txt)
        self.assertIn("| 6. Qualified prospects (`qualified_count`) | 2 |", md_txt)
        self.assertIn("| 7. Review prospects (`review_count`) | 1 |", md_txt)
        self.assertIn("| 8. Rejected candidates (`rejected_count`) | 2 |", md_txt)
        self.assertIn("Funnel: Disc 6 | Insp 4 | DupEx 1 | New 2 | Upd 1 | Qual 2 | Rev 1 | Rej 2", dg_txt)
        self.assertNotIn("velvet scents", md_txt.lower())
        self.assertNotIn("velvet scents", dg_txt.lower())

    # ==================================================================
    # PHASE 3.10 (v1.4.1) — SCOPED `company_only_names` & INDUSTRY GATING TESTS
    # ==================================================================

    def test_48_v141_owner_approved_exclusion_matrix_synthetic(self) -> None:
        """
        Tests all 10 required Phase 3.10 scenarios using synthetic policy rules
        matching the v1.4.1 schema (company_only_names + required_industry_keywords,
        business_names, and aliases).
        """
        v141_cfg = {
            "schema_version": 1,
            "fail_closed": True,
            "rules": [
                {
                    "rule_id": "EX-SYNTH-CO-01",
                    "category": "business_exclusion",
                    "enabled": True,
                    "company_only_names": ["Synthetic Aroma Studio"],
                    "required_industry_keywords": ["perfume", "fragrance"],
                },
                {
                    "rule_id": "EX-SYNTH-RET-02",
                    "category": "retainer_client",
                    "enabled": True,
                    "business_names": ["Synthetic Civic Women Foundation"],
                },
                {
                    "rule_id": "EX-SYNTH-FAM-03",
                    "category": "family_community",
                    "enabled": True,
                    "aliases": ["Mrs Synthetic Rel Contact"],
                },
            ],
        }
        cfg_p = self.tmp_path / "v141_matrix.json"
        cfg_p.write_text(json.dumps(v141_cfg), encoding="utf-8")
        pol = ExclusionPolicy.load(cfg_p)

        # TEST 1: company_name matches + structured industry confirms perfume/fragrance -> EXCLUDED
        h1 = pol.check_candidate({"company_name": "Synthetic Aroma Studio", "industry": "Perfume & Fragrance"})
        self.assertIsNotNone(h1)
        assert h1 is not None
        self.assertEqual(h1.rule_id, "EX-SYNTH-CO-01")
        self.assertEqual(h1.matched_field, "company_name")

        # TEST 2: unrelated company + contact_name matches company_only_names + Technology -> NOT EXCLUDED
        self.assertIsNone(pol.check_candidate({
            "company_name": "Unrelated Tech Logistics Ltd",
            "contact_name": "Synthetic Aroma Studio",
            "industry": "Technology",
        }))

        # TEST 3: company_name matches + Software Consulting -> NOT EXCLUDED
        self.assertIsNone(pol.check_candidate({
            "company_name": "Synthetic Aroma Studio",
            "industry": "Software Consulting",
        }))

        # TEST 4: company_name matches + Software Consulting + observations mention perfume -> NOT EXCLUDED!
        # (Unstructured free-text observations MUST NOT substitute for structured industry evidence)
        self.assertIsNone(pol.check_candidate({
            "company_name": "Synthetic Aroma Studio",
            "industry": "Software Consulting",
            "observations": ["Observations mention Synthetic Aroma Studio's perfume and fragrance business."],
        }))

        # TEST 5: company_name matches + industry missing -> NOT EXCLUDED
        self.assertIsNone(pol.check_candidate({"company_name": "Synthetic Aroma Studio"}))
        self.assertIsNone(pol.check_candidate({"company_name": "Synthetic Aroma Studio", "industry": None}))

        # TEST 6: Retainer client business_names -> EXCLUDED
        h6 = pol.check_candidate({"company_name": "Synthetic Civic Women Foundation"})
        self.assertIsNotNone(h6)
        assert h6 is not None
        self.assertEqual(h6.rule_id, "EX-SYNTH-RET-02")

        # TEST 7: Family/community contact_name -> EXCLUDED
        h7 = pol.check_candidate({"company_name": "Unrelated Wellness Hub", "contact_name": "Mrs Synthetic Rel Contact"})
        self.assertIsNotNone(h7)
        assert h7 is not None
        self.assertEqual(h7.rule_id, "EX-SYNTH-FAM-03")
        # Exact identifier only: omitting "Mrs" does NOT match without an explicit alias
        self.assertIsNone(pol.check_candidate({"company_name": "Unrelated Wellness Hub", "contact_name": "Synthetic Rel Contact"}))

        # TEST 8: Homonymous contact_name at unrelated consulting firm -> NOT EXCLUDED
        self.assertIsNone(pol.check_candidate({
            "company_name": "Unrelated Consulting Ltd",
            "contact_name": "Synthetic Aroma Studio",
            "founder": "Synthetic Aroma Studio",
            "owner": "Synthetic Aroma Studio",
        }))

        # TEST 9: Non-excluded individual -> NOT EXCLUDED
        self.assertIsNone(pol.check_candidate({
            "company_name": "Other Unlisted Advisory Ltd",
            "contact_name": "Other Unlisted Person",
        }))

        # TEST 10: Unrelated business and unrelated contact -> NOT EXCLUDED
        self.assertIsNone(pol.check_candidate({
            "company_name": "Clean Maritime Services Ltd",
            "contact_name": "Chinedu Eze",
            "industry": "Logistics",
        }))

    def test_49_v141_company_only_case_punctuation_normalization_and_ingest(self) -> None:
        v141_cfg = {
            "schema_version": 1,
            "fail_closed": True,
            "rules": [
                {
                    "rule_id": "EX-SYNTH-NORM",
                    "category": "business_exclusion",
                    "enabled": True,
                    "company_only_names": ["Synthetic Aroma Studio"],
                    "required_industry_keywords": ["perfume", "fragrance"],
                },
            ],
        }
        cfg_p = self.tmp_path / "v141_norm.json"
        cfg_p.write_text(json.dumps(v141_cfg), encoding="utf-8")
        scoped_store = LeadStore(self.db_path, exclusions_path=cfg_p)

        # Case + punctuation + corporate suffix normalization on structured fields
        with self.assertRaises(PersonalExclusionRejectedError):
            scoped_store.upsert_prospect(
                make_candidate(
                    company_name="  SYNTHETIC-AROMA  STUDIO,  NIGERIA  LIMITED. ",
                    industry="Luxury   FRAGRANCE & Cosmetics",
                    website_url="https://clean-aroma.example",
                    contact_email="info@clean-aroma.example",
                    source_urls=["https://clean-aroma.example"],
                ),
                run_id="r_v141_excl",
                research_date="2026-12-30",
            )
        self.assertEqual(scoped_store.get_stats()["total_prospects"], 0)

        # Individual in Software Consulting with same name IS ingested cleanly
        ok_res = scoped_store.upsert_prospect(
            make_candidate(
                company_name="Synthetic Aroma Studio",
                industry="Software Consulting",
                contact_name="Synthetic Aroma Studio",
                website_url="https://aroma-software.example",
                contact_email="hello@aroma-software.example",
                source_urls=["https://aroma-software.example"],
            ),
            run_id="r_v141_ok",
            research_date="2026-12-30",
        )
        self.assertEqual(ok_res["action"], "created")
        self.assertEqual(scoped_store.get_stats()["total_prospects"], 1)

    def test_50_v141_invalid_new_config_fields_fail_closed(self) -> None:
        bad_v141_configs = [
            # required_industry_keywords without company_only_names
            {
                "schema_version": 1,
                "fail_closed": True,
                "rules": [{
                    "rule_id": "EX-BAD-1",
                    "category": "business_exclusion",
                    "enabled": True,
                    "business_names": ["Some Co"],
                    "required_industry_keywords": ["perfume"],
                }],
            },
            # non-list company_only_names
            {
                "schema_version": 1,
                "fail_closed": True,
                "rules": [{
                    "rule_id": "EX-BAD-2",
                    "category": "business_exclusion",
                    "enabled": True,
                    "company_only_names": "Some Co",
                }],
            },
            # empty string in required_industry_keywords
            {
                "schema_version": 1,
                "fail_closed": True,
                "rules": [{
                    "rule_id": "EX-BAD-3",
                    "category": "business_exclusion",
                    "enabled": True,
                    "company_only_names": ["Some Co"],
                    "required_industry_keywords": ["   "],
                }],
            },
            # single-char keyword rejected
            {
                "schema_version": 1,
                "fail_closed": True,
                "rules": [{
                    "rule_id": "EX-BAD-4",
                    "category": "business_exclusion",
                    "enabled": True,
                    "company_only_names": ["Some Co"],
                    "required_industry_keywords": ["a"],
                }],
            },
        ]
        for idx, doc in enumerate(bad_v141_configs):
            p = self.tmp_path / f"bad_v141_{idx}.json"
            p.write_text(json.dumps(doc), encoding="utf-8")
            with self.assertRaises(ExclusionConfigError, msg=f"Bad v141 config #{idx} did not fail closed"):
                ExclusionPolicy.load(p)

        # Missing required_industry_keywords (optional) is valid ONLY when explicitly omitted,
        # and matches structured company fields ONLY (never contact_name or observations)
        co_only_no_ind = {
            "schema_version": 1,
            "fail_closed": True,
            "rules": [{
                "rule_id": "EX-CO-NOIND",
                "category": "business_exclusion",
                "enabled": True,
                "company_only_names": ["Synthetic Brand Only"],
            }],
        }
        p_ok = self.tmp_path / "co_noind.json"
        p_ok.write_text(json.dumps(co_only_no_ind), encoding="utf-8")
        pol_ok = ExclusionPolicy.load(p_ok)
        self.assertIsNotNone(pol_ok.check_candidate({"company_name": "Synthetic Brand Only"}))
        self.assertIsNone(pol_ok.check_candidate({"company_name": "Other Co", "contact_name": "Synthetic Brand Only"}))
        self.assertIsNone(pol_ok.check_candidate({"company_name": "Other Co", "observations": ["Mentioned Synthetic Brand Only."]}))


if __name__ == "__main__":
    unittest.main(verbosity=2)
