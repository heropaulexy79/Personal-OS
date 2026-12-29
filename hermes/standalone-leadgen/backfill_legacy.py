#!/usr/bin/env python3
"""
Controlled, idempotent, zero-third-party-dep backfill of the 36 owner-approved
clean legacy direct prospects from `agency-prospects.jsonl` into the standalone
SQLite database as restricted deduplication seeds.

Safety guarantees:
  - Defaults to --dry-run (writes ZERO rows).
  - Refuses to proceed if source file SHA-256 differs from the audited Phase 3.0 hash.
  - Enforces an explicit allowlist of the 36 approved 1-based JSONL row numbers
    AND an explicit blocklist of the 14 manual-review / alias-exclusion records.
  - Imports EVERY eligible record with:
      status = 'new', do_not_contact = 1, evidence_confidence = 'low',
      source_platform = 'legacy_jsonl_backfill',
      external_ref = 'legacy_jsonl_row:<N>',
      all 5 rubric scores = 0, verified_facts = [], outreach_draft = None.
  - Executes all inserts in ONE atomic BEGIN IMMEDIATE transaction
    (rolls back completely on any error).
  - Never overwrites, modifies, or weakens any existing SQLite prospect.
  - Never modifies the source JSONL file, cron jobs, or sends outreach.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from db import LeadStore, _stable_id, _utc_now_iso  # noqa: E402
from scoring import (  # noqa: E402
    is_shared_host,
    is_valid_http_url,
    normalize_company_name,
    normalize_domain,
    normalize_unique_domain,
    sanitize_error_message,
)

AUDITED_SOURCE_SHA256 = "5fa7d4b7af5c6f9054b1ccf1c6cb0585a22393ab0b1449d9eaefd76634377c81"
PROVENANCE = "legacy_jsonl_backfill"

APPROVED_ROWS: Tuple[int, ...] = (
    2, 3, 5, 6, 7, 8, 9, 10, 11, 12,
    14, 15, 16, 17, 21, 22, 23, 24, 25, 26,
    27, 28, 29, 31, 32, 33, 34, 35, 36, 37,
    38, 41, 42, 43, 44, 45,
)

EXCLUDED_ROWS: Tuple[int, ...] = (
    1, 4, 13, 18, 19, 20, 30, 39, 40, 46, 47, 48, 49, 50,
)

EXCLUDED_NAME_NORMS: Set[str] = {
    normalize_company_name(name)
    for name in (
        "Rigga Lagos",
        "Ronniespecials",
        "Hans & René",
        "Jbloomify Nails & Beauty",
        "Koko's Luxury Spa",
        "Ade’s Luxury Massage & Spa",
        "Ade's Luxury Massage & Spa",
        "Swiss Waves",
        "Dough-Re-Mi Bakery",
        "Cakes by Tegz",
        "Tito Cakes & Events",
        "Paradis Lagos",
        "Dulles Lagos",
        "Salt Beach",
        "BeautyKrest Spa & Salon",
    )
}

PHONE_RE = re.compile(r"^\+?[0-9][0-9\s\-()]{6,20}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
BUILDER_HOST_SUFFIXES = (".lovable.app", ".netlify.app", ".vercel.app", ".wixsite.com")


def _today_wat() -> str:
    return (datetime.now(timezone.utc) + timedelta(hours=1)).strftime("%Y-%m-%d")


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _is_builder_host(domain: Optional[str]) -> bool:
    if not domain:
        return False
    low = domain.lower()
    return any(low.endswith(suf) for suf in BUILDER_HOST_SUFFIXES)


def _classify_contact(raw_contact: Optional[str], channel: Optional[str]) -> Tuple[Optional[str], Optional[str], Optional[str], Optional[str]]:
    """
    Returns (contact_email, contact_phone, contact_whatsapp, note_if_unstructured).
    Never invents or modifies contact details.
    """
    if not raw_contact or not isinstance(raw_contact, str):
        return None, None, None, None
    s = raw_contact.strip()
    if not s:
        return None, None, None, None
    if s.startswith("http://") or s.startswith("https://"):
        return None, None, None, f"Unstructured contact URL in legacy JSONL: {s}"
    if "@" in s and " " not in s and "." in s.split("@")[-1]:
        return s, None, None, None
    if PHONE_RE.match(s):
        is_wa = bool(channel and "whatsapp" in channel.lower())
        return None, s, (s if is_wa else None), None
    return None, None, None, f"Unstructured contact in legacy JSONL: {s}"


def reconcile_legacy_batch(
    source_path: Path,
    db_path: Path,
    *,
    expected_sha256: Optional[str] = AUDITED_SOURCE_SHA256,
    approved_rows: Tuple[int, ...] = APPROVED_ROWS,
    excluded_rows: Tuple[int, ...] = EXCLUDED_ROWS,
) -> Dict[str, Any]:
    """
    Reads the source JSONL file and reconciles ONLY `approved_rows` against the
    live SQLite database WITHOUT writing any rows.
    """
    if set(approved_rows) & set(excluded_rows):
        raise ValueError("APPROVED_ROWS and EXCLUDED_ROWS must be strictly disjoint.")

    actual_sha = _sha256_file(source_path)
    if expected_sha256 and actual_sha != expected_sha256:
        raise RuntimeError(
            f"Source file SHA-256 mismatch! Expected {expected_sha256}, got {actual_sha}. Stopping."
        )

    raw_lines = source_path.read_text(encoding="utf-8").splitlines()
    # Keep exact 1-based line numbers
    if len(raw_lines) < max(approved_rows):
        raise RuntimeError(
            f"Source file has {len(raw_lines)} lines, fewer than max approved row {max(approved_rows)}."
        )

    store = LeadStore(db_path)
    conn = store._connect()
    try:
        existing_rows = conn.execute("SELECT * FROM prospects").fetchall()
    finally:
        conn.close()

    existing_by_ext: Dict[str, sqlite3.Row] = {
        r["external_ref"]: r for r in existing_rows if r["external_ref"]
    }
    existing_by_dom: Dict[str, sqlite3.Row] = {
        r["normalized_domain"]: r for r in existing_rows if r["normalized_domain"]
    }
    existing_by_name: Dict[str, List[sqlite3.Row]] = {}
    for r in existing_rows:
        existing_by_name.setdefault(r["normalized_name"], []).append(r)

    seen_batch_domains: Dict[str, int] = {}
    seen_batch_names: Dict[str, int] = {}

    records: List[Dict[str, Any]] = []
    excluded_seen: List[Dict[str, Any]] = []

    for rnum in excluded_rows:
        if 1 <= rnum <= len(raw_lines) and raw_lines[rnum - 1].strip():
            try:
                obj = json.loads(raw_lines[rnum - 1])
                excluded_seen.append({
                    "row": rnum,
                    "business": obj.get("business"),
                    "domain": obj.get("domain"),
                    "status_note": obj.get("status"),
                })
            except Exception:
                excluded_seen.append({"row": rnum, "business": "<unparseable>"})

    summary = {
        "approved_source_rows": len(approved_rows),
        "valid_candidates": 0,
        "invalid_candidates": 0,
        "existing_db_matches": 0,
        "batch_duplicates": 0,
        "shared_or_unsafe_domains": 0,
        "ambiguous_matches": 0,
        "eligible_for_insert": 0,
    }

    for rnum in approved_rows:
        line = raw_lines[rnum - 1]
        rec: Dict[str, Any] = {
            "row": rnum,
            "external_ref": f"legacy_jsonl_row:{rnum}",
            "company_name": None,
            "legacy_date": None,
            "website_url": None,
            "source_url": None,
            "raw_domain": None,
            "proposed_normalized_domain": None,
            "existing_match": None,
            "match_reason": None,
            "proposed_status": "new",
            "do_not_contact": 1,
            "evidence_confidence": "low",
            "provenance": PROVENANCE,
            "outcome": None,
            "reason": None,
            "payload": None,
        }

        if not line.strip():
            rec["outcome"] = "invalid"
            rec["reason"] = "Blank line at approved row number"
            summary["invalid_candidates"] += 1
            records.append(rec)
            continue

        try:
            obj = json.loads(line)
        except json.JSONDecodeError as exc:
            rec["outcome"] = "invalid"
            rec["reason"] = f"JSON parse error: {exc}"
            summary["invalid_candidates"] += 1
            records.append(rec)
            continue

        if not isinstance(obj, dict):
            rec["outcome"] = "invalid"
            rec["reason"] = "JSON line is not an object"
            summary["invalid_candidates"] += 1
            records.append(rec)
            continue

        business = str(obj.get("business") or "").strip()
        legacy_date = str(obj.get("date") or "").strip()
        dom_raw = str(obj.get("domain") or "").strip()
        src_raw = str(obj.get("source") or "").strip()
        contact_raw = str(obj.get("contact") or "").strip() if obj.get("contact") is not None else ""
        alt_contact = str(obj.get("alternate_contact") or "").strip() if obj.get("alternate_contact") is not None else ""
        channel_raw = str(obj.get("channel") or "").strip() if obj.get("channel") is not None else ""
        need_raw = str(obj.get("need") or "").strip() if obj.get("need") is not None else ""
        contact_source = str(obj.get("contact_source") or "").strip() if obj.get("contact_source") is not None else ""

        rec["company_name"] = business or None
        rec["legacy_date"] = legacy_date or None
        rec["raw_domain"] = dom_raw or None
        rec["source_url"] = src_raw or None

        # Basic required-field validation
        if not business:
            rec["outcome"] = "invalid"
            rec["reason"] = "Missing business name"
            summary["invalid_candidates"] += 1
            records.append(rec)
            continue
        if not DATE_RE.match(legacy_date):
            rec["outcome"] = "invalid"
            rec["reason"] = f"Invalid or missing date: {legacy_date!r}"
            summary["invalid_candidates"] += 1
            records.append(rec)
            continue

        norm_name = normalize_company_name(business)
        if norm_name in EXCLUDED_NAME_NORMS:
            rec["outcome"] = "rejected_excluded"
            rec["reason"] = f"Matches manual-review/exclusion blocklist: {business}"
            summary["invalid_candidates"] += 1
            records.append(rec)
            continue

        if obj.get("status"):
            rec["outcome"] = "rejected_excluded"
            rec["reason"] = f"Unexpected legacy hold status field present: {obj.get('status')}"
            summary["invalid_candidates"] += 1
            records.append(rec)
            continue

        # Website URL and domain validation
        website_url: Optional[str] = None
        if dom_raw:
            candidate_site = dom_raw if "://" in dom_raw else f"https://{dom_raw.lstrip('/')}/"
            if is_valid_http_url(candidate_site):
                website_url = candidate_site
        if not website_url and src_raw and is_valid_http_url(src_raw):
            website_url = src_raw

        norm_dom = normalize_domain(dom_raw or website_url)
        unique_dom = normalize_unique_domain(dom_raw or website_url)
        shared_flag = is_shared_host(dom_raw or website_url)
        builder_flag = _is_builder_host(norm_dom)

        rec["website_url"] = website_url
        rec["proposed_normalized_domain"] = unique_dom

        if not src_raw or not is_valid_http_url(src_raw):
            rec["outcome"] = "invalid"
            rec["reason"] = f"Missing or invalid source URL: {src_raw!r}"
            summary["invalid_candidates"] += 1
            records.append(rec)
            continue

        if shared_flag or builder_flag:
            summary["shared_or_unsafe_domains"] += 1
            rec["outcome"] = "ambiguous_unsafe_domain"
            rec["reason"] = f"Shared/builder host detected ({norm_dom}); hold for manual review"
            summary["ambiguous_matches"] += 1
            records.append(rec)
            continue

        c_email, c_phone, c_wa, contact_note = _classify_contact(contact_raw, channel_raw)
        if contact_raw and contact_note:
            rec["outcome"] = "ambiguous_contact"
            rec["reason"] = contact_note
            summary["ambiguous_matches"] += 1
            records.append(rec)
            continue

        summary["valid_candidates"] += 1

        # 1. Existing DB match checks (never overwrite!)
        ext_ref = rec["external_ref"]
        if ext_ref in existing_by_ext:
            m = existing_by_ext[ext_ref]
            rec["outcome"] = "skipped_existing_db"
            rec["existing_match"] = f"{m['id']} ({m['company_name']})"
            rec["match_reason"] = "external_ref"
            rec["reason"] = "Already imported under identical legacy row reference."
            summary["existing_db_matches"] += 1
            records.append(rec)
            continue

        if unique_dom and unique_dom in existing_by_dom:
            m = existing_by_dom[unique_dom]
            rec["outcome"] = "skipped_existing_db"
            rec["existing_match"] = f"{m['id']} ({m['company_name']})"
            rec["match_reason"] = "normalized_domain"
            rec["reason"] = "Existing SQLite prospect already owns this normalized domain."
            summary["existing_db_matches"] += 1
            records.append(rec)
            continue

        name_hits = existing_by_name.get(norm_name) or []
        if name_hits:
            hit_desc = ", ".join(f"{h['id']} ({h['company_name']}, {h['normalized_domain']})" for h in name_hits)
            rec["outcome"] = "ambiguous_name_collision"
            rec["existing_match"] = hit_desc
            rec["match_reason"] = "normalized_name_only"
            rec["reason"] = "Normalized company name matches existing DB record with different/missing domain."
            summary["ambiguous_matches"] += 1
            records.append(rec)
            continue

        # 2. Within-batch duplicate checks
        if unique_dom and unique_dom in seen_batch_domains:
            rec["outcome"] = "skipped_batch_duplicate"
            rec["match_reason"] = f"batch_domain_row:{seen_batch_domains[unique_dom]}"
            rec["reason"] = f"Duplicate domain within approved batch (matches row #{seen_batch_domains[unique_dom]})."
            summary["batch_duplicates"] += 1
            records.append(rec)
            continue

        if norm_name in seen_batch_names:
            rec["outcome"] = "ambiguous_batch_name"
            rec["match_reason"] = f"batch_name_row:{seen_batch_names[norm_name]}"
            rec["reason"] = f"Duplicate normalized name within approved batch (matches row #{seen_batch_names[norm_name]})."
            summary["ambiguous_matches"] += 1
            records.append(rec)
            continue

        if unique_dom:
            seen_batch_domains[unique_dom] = rnum
        seen_batch_names[norm_name] = rnum

        # Build safe, non-fabricated, restricted seed payload
        source_urls: List[str] = [src_raw]
        if contact_source and is_valid_http_url(contact_source) and contact_source not in source_urls:
            source_urls.append(contact_source)
        if website_url and website_url not in source_urls:
            source_urls.append(website_url)

        observations: List[str] = [
            f"Legacy JSONL backfill: {source_path.name} row #{rnum} (date={legacy_date}, sha256={actual_sha[:12]}). Deduplication seed only; not re-verified."
        ]
        if need_raw:
            observations.append(f"Legacy JSONL note (unverified): {need_raw}")
        if alt_contact:
            observations.append(f"Legacy alternate_contact (unverified): {alt_contact}")
        if channel_raw:
            observations.append(f"Legacy channel label: {channel_raw}")

        missing_info: List[str] = [
            "Location missing in legacy JSONL record",
            "100-point rubric scores not yet evaluated (kept at 0)",
            "Primary HTTP/page verification pending",
            "Outreach NOT permitted (do_not_contact=1)",
        ]

        rec["outcome"] = "eligible"
        rec["reason"] = "Validated clean approved legacy record; ready as restricted dedupe seed."
        rec["payload"] = {
            "id": _stable_id("prs", ext_ref),
            "company_name": business,
            "normalized_name": norm_name,
            "website_url": website_url,
            "normalized_domain": unique_dom,
            "location": "",
            "normalized_location": "",
            "industry": None,
            "source_type": "direct",
            "source_platform": PROVENANCE,
            "external_ref": ext_ref,
            "contact_email": c_email,
            "contact_phone": c_phone,
            "contact_whatsapp": c_wa,
            "contact_channel": channel_raw or None,
            "do_not_contact": 1,
            "status": "new",
            "opportunity_summary": None,
            "suggested_service": None,
            "outreach_draft": None,
            "business_opportunity_score": 0,
            "digital_presence_gap_score": 0,
            "commercial_potential_score": 0,
            "evidence_of_need_score": 0,
            "accessibility_score": 0,
            "total_score": 0,
            "evidence_confidence": "low",
            "verified_facts_json": "[]",
            "observations_json": json.dumps(observations, ensure_ascii=False),
            "unverified_json": "[]",
            "missing_info_json": json.dumps(missing_info, ensure_ascii=False),
            "primary_source_url": src_raw,
            "discovered_at": legacy_date,
            "last_researched_at": legacy_date,
            "source_urls": source_urls,
        }
        summary["eligible_for_insert"] += 1
        records.append(rec)

    return {
        "source_path": str(source_path),
        "source_sha256": actual_sha,
        "db_path": str(db_path),
        "total_source_lines": len(raw_lines),
        "existing_db_prospects": len(existing_rows),
        "summary": summary,
        "excluded_rows_verified": excluded_seen,
        "records": records,
    }


def apply_backfill_transactionally(
    recon: Dict[str, Any],
    db_path: Path,
    *,
    run_id: Optional[str] = None,
    research_date: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Inserts ALL eligible records in a single atomic BEGIN IMMEDIATE transaction.
    If ANY insert fails, rolls back completely so the database remains consistent.
    """
    eligible = [r for r in recon["records"] if r["outcome"] == "eligible" and r.get("payload")]
    today = research_date or _today_wat()
    started_at = _utc_now_iso()
    rid = run_id or f"run_backfill_{today}_{recon['source_sha256'][:12]}"

    summary = recon["summary"]
    skipped_dups = [
        {
            "company_name": r["company_name"] or f"row_{r['row']}",
            "website_url": r["website_url"],
            "match_reason": r["match_reason"] or r["outcome"],
            "summary": r["reason"] or r["outcome"],
        }
        for r in recon["records"]
        if r["outcome"] in ("skipped_existing_db", "skipped_batch_duplicate")
    ]
    rejected_list = [
        {
            "company_name": r["company_name"] or f"row_{r['row']}",
            "website_url": r["website_url"],
            "reason": r["reason"] or r["outcome"],
        }
        for r in recon["records"]
        if r["outcome"] in ("invalid", "rejected_excluded", "ambiguous_unsafe_domain", "ambiguous_contact", "ambiguous_name_collision", "ambiguous_batch_name")
    ]

    store = LeadStore(db_path)
    if not eligible:
        return {
            "ok": True,
            "run_id": None,
            "inserted_count": 0,
            "inserted_ids": [],
            "skipped_count": len(skipped_dups),
            "rejected_count": len(rejected_list),
            "note": "Zero eligible records to insert (idempotent no-op).",
        }

    conn = store._connect()
    inserted_ids: List[str] = []
    now_iso = _utc_now_iso()
    try:
        conn.execute("BEGIN IMMEDIATE")

        conn.execute(
            """
            INSERT INTO runs (
                run_id, research_date, started_at, finished_at, status,
                discovered_count, verified_count, new_count, updated_count,
                duplicate_count, qualified_count, rejected_count,
                candidates_discovered, candidates_inspected, duplicates_excluded,
                review_count, pre_ingest_duplicates, in_ingest_duplicates,
                excluded_json, rejected_json, limitations_json, report_path, error_message
            ) VALUES (?, ?, ?, NULL, 'running', ?, 0, 0, 0, ?, 0, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?, NULL, NULL)
            ON CONFLICT(run_id) DO UPDATE SET
                status = 'running',
                error_message = NULL
            """,
            (
                rid, today, started_at,
                summary["approved_source_rows"],
                len(skipped_dups),
                len(rejected_list),
                summary["approved_source_rows"],
                summary["approved_source_rows"],
                len(skipped_dups),
                len(skipped_dups),
                json.dumps(skipped_dups, ensure_ascii=False),
                json.dumps(rejected_list, ensure_ascii=False),
                json.dumps([
                    f"Controlled Phase 3.2 legacy backfill from {recon['source_path']} (sha256={recon['source_sha256']}).",
                    "All imported records restricted: status='new', do_not_contact=1, evidence_confidence='low', source_platform='legacy_jsonl_backfill'.",
                    "Zero scores, verified facts, locations, or outreach drafts were fabricated.",
                    "14 manual-review / alias-exclusion records intentionally excluded.",
                ], ensure_ascii=False),
            ),
        )

        for r in eligible:
            p = r["payload"]
            conn.execute(
                """
                INSERT INTO prospects (
                    id, company_name, normalized_name, website_url, normalized_domain,
                    location, normalized_location, industry, source_type, source_platform,
                    external_ref, contact_name, contact_email, contact_phone,
                    contact_whatsapp, contact_channel, do_not_contact, status,
                    opportunity_summary, suggested_service, outreach_draft,
                    business_opportunity_score, digital_presence_gap_score,
                    commercial_potential_score, evidence_of_need_score,
                    accessibility_score, total_score, evidence_confidence,
                    verified_facts_json, observations_json, unverified_json, missing_info_json,
                    primary_source_url, discovered_at, last_researched_at, updated_at,
                    last_run_id, version
                ) VALUES (
                    ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, NULL, ?, ?,
                    ?, ?, 1, 'new',
                    NULL, NULL, NULL,
                    0, 0,
                    0, 0,
                    0, 0, 'low',
                    '[]', ?, '[]', ?,
                    ?, ?, ?, ?,
                    ?, 1
                )
                """,
                (
                    p["id"], p["company_name"], p["normalized_name"], p["website_url"], p["normalized_domain"],
                    p["location"], p["normalized_location"], p["industry"], p["source_type"], p["source_platform"],
                    p["external_ref"], p["contact_email"], p["contact_phone"],
                    p["contact_whatsapp"], p["contact_channel"],
                    p["observations_json"], p["missing_info_json"],
                    p["primary_source_url"], p["discovered_at"], p["last_researched_at"], now_iso,
                    rid,
                ),
            )
            inserted_ids.append(p["id"])

            for u in p["source_urls"]:
                conn.execute(
                    "INSERT OR IGNORE INTO sources (id, prospect_id, url, source_type, observed_date, note) VALUES (?, ?, ?, 'direct', ?, ?)",
                    (
                        _stable_id("src", f"{p['id']}:{u}"),
                        p["id"],
                        u,
                        p["discovered_at"],
                        f"legacy_jsonl_backfill row #{r['row']}",
                    ),
                )

            conn.execute(
                """
                INSERT INTO research_history (
                    id, prospect_id, run_id, researched_at, event_type,
                    source_url, summary, score_snapshot, confidence_snapshot, evidence_json
                ) VALUES (?, ?, ?, ?, 'created', ?, ?, 0, 'low', ?)
                """,
                (
                    _stable_id("hst", f"{p['id']}:{rid}:backfill"),
                    p["id"],
                    rid,
                    now_iso,
                    p["primary_source_url"],
                    f"Backfilled from agency-prospects.jsonl row #{r['row']} as restricted dedupe seed (DNC=1, status=new, confidence=low).",
                    json.dumps({
                        "provenance": PROVENANCE,
                        "legacy_row": r["row"],
                        "external_ref": p["external_ref"],
                        "legacy_date": p["discovered_at"],
                        "source_sha256": recon["source_sha256"],
                        "source_urls": p["source_urls"],
                    }, ensure_ascii=False),
                ),
            )

        finished_at = _utc_now_iso()
        conn.execute(
            """
            UPDATE runs SET
                finished_at = ?,
                status = 'completed',
                new_count = ?
            WHERE run_id = ?
            """,
            (finished_at, len(inserted_ids), rid),
        )
        conn.execute("COMMIT")
        return {
            "ok": True,
            "run_id": rid,
            "inserted_count": len(inserted_ids),
            "inserted_ids": inserted_ids,
            "skipped_count": len(skipped_dups),
            "rejected_count": len(rejected_list),
            "finished_at": finished_at,
        }
    except Exception as exc:
        conn.execute("ROLLBACK")
        store.mark_run_failed(rid, today, started_at, sanitize_error_message(f"Backfill rolled back: {exc}"))
        raise
    finally:
        conn.close()


def render_reconciliation_markdown(recon: Dict[str, Any], apply_result: Optional[Dict[str, Any]] = None) -> str:
    s = recon["summary"]
    mode = "APPLIED" if apply_result else "DRY-RUN (no DB writes)"
    lines = [
        f"# Phase 3.2 Legacy Prospect Backfill Reconciliation — {mode}",
        "",
        f"- **Source file:** `{recon['source_path']}` (`{recon['total_source_lines']}` lines)",
        f"- **Source SHA-256:** `{recon['source_sha256']}`",
        f"- **Target DB:** `{recon['db_path']}` (`{recon['existing_db_prospects']}` existing prospects before run)",
        f"- **Approved rows:** `36` (`#2-3, #5-12, #14-17, #21-29, #31-38, #41-45`)",
        f"- **Excluded manual-review rows verified:** `{len(recon['excluded_rows_verified'])}` (not imported)",
        "",
        "## Summary",
        "",
        "| Metric | Count |",
        "|---|---:|",
        f"| Approved source rows | {s['approved_source_rows']} |",
        f"| Valid candidates | {s['valid_candidates']} |",
        f"| Invalid candidates | {s['invalid_candidates']} |",
        f"| Exact matches vs existing SQLite | {s['existing_db_matches']} |",
        f"| Duplicates within approved batch | {s['batch_duplicates']} |",
        f"| Shared/unsafe domains | {s['shared_or_unsafe_domains']} |",
        f"| Ambiguous matches | {s['ambiguous_matches']} |",
        f"| Eligible for insertion | {s['eligible_for_insert']} |",
    ]
    if apply_result:
        lines.append(f"| Actually inserted in transaction | {apply_result['inserted_count']} |")
        lines.append(f"| Backfill Run ID | `{apply_result['run_id']}` |")
    lines.extend([
        "",
        "## Per-Record Reconciliation (36 Approved Rows)",
        "",
        "| Row | Business Name | Original Website URL | Proposed Normalized Domain | Existing Match | Outcome | Status / DNC / Conf / Provenance | Reason |",
        "|---:|---|---|---|---|---|---|---|",
    ])
    for r in recon["records"]:
        lines.append(
            f"| #{r['row']} | {r['company_name'] or '—'} | {r['website_url'] or '—'} | "
            f"`{r['proposed_normalized_domain'] or 'NULL'}` | {r['existing_match'] or 'None'} | "
            f"`{r['outcome']}` | `new` / `1` / `low` / `{r['provenance']}` | {r['reason']} |"
        )
    lines.extend([
        "",
        "## Excluded Rows Verified Untouched (14 Rows)",
        "",
        "| Row | Business Name | Legacy Domain | Note |",
        "|---:|---|---|---|",
    ])
    for ex in recon["excluded_rows_verified"]:
        lines.append(f"| #{ex['row']} | {ex.get('business') or '—'} | `{ex.get('domain') or '—'}` | {ex.get('status_note') or 'Manual review / exclusion'} |")
    lines.append("")
    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Controlled Phase 3.2 legacy prospect backfill")
    p.add_argument("--source", default="/root/.hermes/agency-prospects.jsonl")
    p.add_argument("--db", default="/root/.hermes/standalone-leadgen/data/agency_leads.sqlite")
    p.add_argument("--expected-sha256", default=AUDITED_SOURCE_SHA256)
    p.add_argument("--apply", action="store_true", help="Execute atomic import (omit for dry-run)")
    p.add_argument("--markdown-out", help="Optional path to write reconciliation Markdown")
    p.add_argument("--json-out", help="Optional path to write full JSON output")
    return p


def main() -> int:
    args = build_parser().parse_args()
    try:
        recon = reconcile_legacy_batch(
            Path(args.source),
            Path(args.db),
            expected_sha256=args.expected_sha256 or None,
        )
    except Exception as exc:
        print(json.dumps({"ok": False, "error": sanitize_error_message(exc)}), file=sys.stderr)
        return 3

    apply_res: Optional[Dict[str, Any]] = None
    if args.apply:
        if recon["summary"]["ambiguous_matches"] > 0 or recon["summary"]["invalid_candidates"] > 0:
            print(json.dumps({
                "ok": False,
                "error": "Stopping before import: ambiguous or invalid candidates detected in approved batch.",
                "summary": recon["summary"],
            }, indent=2), file=sys.stderr)
            return 4
        apply_res = apply_backfill_transactionally(recon, Path(args.db))

    md = render_reconciliation_markdown(recon, apply_res)
    if args.markdown_out:
        out_p = Path(args.markdown_out)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(md, encoding="utf-8")

    # Strip large payload dicts from stdout summary
    compact_records = [{k: v for k, v in r.items() if k != "payload"} for r in recon["records"]]
    out_obj = {
        "ok": True,
        "mode": "apply" if args.apply else "dry_run",
        "source_sha256": recon["source_sha256"],
        "summary": recon["summary"],
        "excluded_count": len(recon["excluded_rows_verified"]),
        "apply_result": apply_res,
        "records": compact_records,
    }
    if args.json_out:
        jp = Path(args.json_out)
        jp.parent.mkdir(parents=True, exist_ok=True)
        jp.write_text(json.dumps(out_obj, indent=2, ensure_ascii=False), encoding="utf-8")

    print(json.dumps(out_obj, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

