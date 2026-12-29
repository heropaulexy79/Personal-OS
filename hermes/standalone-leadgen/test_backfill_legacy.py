#!/usr/bin/env python3
"""
Offline unit tests for Phase 3.2 controlled legacy prospect backfill.
"""

from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import backfill_legacy as bf  # noqa: E402
from db import LeadStore  # noqa: E402


def make_jsonl(lines: list[dict | str]) -> str:
    return "\n".join(ln if isinstance(ln, str) else json.dumps(ln, ensure_ascii=False) for ln in lines) + "\n"


class TestLegacyBackfill(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self.tmp.name)
        self.db_path = self.tmp_path / "leads.sqlite"
        self.store = LeadStore(self.db_path)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_01_row_sets_exact_partition_of_50(self) -> None:
        self.assertEqual(len(bf.APPROVED_ROWS), 36)
        self.assertEqual(len(bf.EXCLUDED_ROWS), 14)
        self.assertEqual(set(bf.APPROVED_ROWS) & set(bf.EXCLUDED_ROWS), set())
        self.assertEqual(set(bf.APPROVED_ROWS) | set(bf.EXCLUDED_ROWS), set(range(1, 51)))

    def test_02_source_hash_mismatch_fails_closed(self) -> None:
        src = self.tmp_path / "prospects.jsonl"
        src.write_text(make_jsonl([{"date": "2026-12-16", "business": "A", "domain": "a.example", "source": "https://a.example/"}] * 5), encoding="utf-8")
        with self.assertRaises(RuntimeError):
            bf.reconcile_legacy_batch(
                src, self.db_path,
                expected_sha256="0" * 64,
                approved_rows=(1,),
                excluded_rows=(),
            )

    def test_03_dry_run_apply_restrictions_and_idempotency(self) -> None:
        # Seed one existing prospect to ensure it is NEVER overwritten or downgraded
        conn = self.store._connect()
        conn.execute(
            """
            INSERT INTO prospects (
                id, company_name, normalized_name, website_url, normalized_domain,
                location, normalized_location, status, total_score, evidence_confidence,
                do_not_contact, discovered_at, last_researched_at, updated_at, version
            ) VALUES (
                'prs_existing', 'Existing Clinic', 'existing clinic', 'https://existing.example/', 'existing.example',
                'Lagos', 'lagos', 'qualified', 70, 'high',
                1, '2026-12-20', '2026-12-20', '2026-12-20T00:00:00Z', 1
            )
            """
        )
        conn.close()

        src = self.tmp_path / "prospects.jsonl"
        src.write_text(make_jsonl([
            {"date": "2026-12-16", "business": "Rigga Lagos", "domain": "riggalagos.com", "source": "https://riggalagos.com/", "contact": "09032506496", "channel": "WhatsApp"},
            {"date": "2026-12-16", "business": "Clean Biz One", "domain": "cleanone.example", "source": "https://cleanone.example/", "contact": "info@cleanone.example", "need": "Manual WhatsApp orders"},
            {"date": "2026-12-17", "business": "Existing Clinic Copy", "domain": "existing.example", "source": "https://existing.example/", "contact": "08012345678", "channel": "WhatsApp"},
        ]), encoding="utf-8")

        recon = bf.reconcile_legacy_batch(
            src, self.db_path, expected_sha256=None, approved_rows=(2, 3), excluded_rows=(1,)
        )
        self.assertEqual(recon["summary"]["eligible_for_insert"], 1)
        self.assertEqual(recon["summary"]["existing_db_matches"], 1)
        self.assertEqual(self.store.get_stats()["total_prospects"], 1)  # dry run wrote nothing!

        res = bf.apply_backfill_transactionally(recon, self.db_path, run_id="run_test_bf", research_date="2026-12-29")
        self.assertEqual(res["inserted_count"], 1)

        # Verify imported record restrictions
        imported = self.store.get_prospect(res["inserted_ids"][0])
        assert imported is not None
        self.assertEqual(imported["status"], "new")
        self.assertEqual(imported["do_not_contact"], 1)
        self.assertEqual(imported["evidence_confidence"], "low")
        self.assertEqual(imported["source_platform"], "legacy_jsonl_backfill")
        self.assertEqual(imported["external_ref"], "legacy_jsonl_row:2")
        self.assertEqual(imported["total_score"], 0)
        self.assertEqual(imported["verified_facts_json"], "[]")
        self.assertIsNone(imported["outreach_draft"])
        self.assertEqual(imported["location"], "")
        self.assertIn("row #2", imported["observations_json"])

        # Existing record untouched
        ex = self.store.get_prospect("prs_existing")
        assert ex is not None
        self.assertEqual(ex["status"], "qualified")
        self.assertEqual(ex["total_score"], 70)
        self.assertEqual(ex["evidence_confidence"], "high")
        self.assertEqual(ex["version"], 1)

        # Re-running dry run shows 0 eligible inserts (idempotent!)
        recon2 = bf.reconcile_legacy_batch(
            src, self.db_path, expected_sha256=None, approved_rows=(2, 3), excluded_rows=(1,)
        )
        self.assertEqual(recon2["summary"]["eligible_for_insert"], 0)
        self.assertEqual(recon2["summary"]["existing_db_matches"], 2)

    def test_04_blocks_excluded_names_and_shared_hosts(self) -> None:
        src = self.tmp_path / "prospects.jsonl"
        src.write_text(make_jsonl([
            {"date": "2026-12-29", "business": "Tito Cakes & Events", "domain": "titocakesandevents.com", "source": "https://titocakesandevents.com/", "contact": "tito@example.com"},
            {"date": "2026-12-19", "business": "Shared Host Biz", "domain": "cal.com", "source": "https://cal.com/biz", "contact": "08011112222"},
            {"date": "2026-12-19", "business": "URL Contact Biz", "domain": "urlbiz.example", "source": "https://urlbiz.example/", "contact": "https://urlbiz.example/contact"},
        ]), encoding="utf-8")
        recon = bf.reconcile_legacy_batch(
            src, self.db_path, expected_sha256=None, approved_rows=(1, 2, 3), excluded_rows=()
        )
        self.assertEqual(recon["summary"]["eligible_for_insert"], 0)
        outcomes = [r["outcome"] for r in recon["records"]]
        self.assertEqual(outcomes, ["rejected_excluded", "ambiguous_unsafe_domain", "ambiguous_contact"])

    def test_05_partial_transaction_failure_rolls_back_atomically(self) -> None:
        src = self.tmp_path / "prospects.jsonl"
        src.write_text(make_jsonl([
            {"date": "2026-12-16", "business": "Good One", "domain": "goodone.example", "source": "https://goodone.example/", "contact": "a@goodone.example"},
            {"date": "2026-12-16", "business": "Good Two", "domain": "goodtwo.example", "source": "https://goodtwo.example/", "contact": "b@goodtwo.example"},
        ]), encoding="utf-8")
        recon = bf.reconcile_legacy_batch(
            src, self.db_path, expected_sha256=None, approved_rows=(1, 2), excluded_rows=()
        )
        # Corrupt second payload's ID to duplicate first ID -> triggers PRIMARY KEY violation mid-transaction
        recon["records"][1]["payload"]["id"] = recon["records"][0]["payload"]["id"]
        with self.assertRaises(sqlite3.IntegrityError):
            bf.apply_backfill_transactionally(recon, self.db_path, run_id="run_fail_tx", research_date="2026-12-29")

        # BOTH rows must have been rolled back!
        self.assertEqual(self.store.get_stats()["total_prospects"], 0)
        run = self.store.get_run("run_fail_tx")
        assert run is not None
        self.assertEqual(run["status"], "failed")


if __name__ == "__main__":
    unittest.main(verbosity=2)

