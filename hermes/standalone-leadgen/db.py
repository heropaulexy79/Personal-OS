"""
Persistent SQLite store for the Standalone Hermes Agency Lead-Generation Agent (v1.4.0).

Features:
  - Zero third-party dependencies (Python 3.12+ / 3.14 stdlib sqlite3).
  - WAL mode + busy_timeout + foreign keys + BEGIN IMMEDIATE atomic writes.
  - Deterministic, fail-closed personal-exclusion enforcement (`exclusions.py`)
    prior to any INSERT or UPDATE (including post-merge update projections),
    emitting strictly redacted rejection metadata.
  - Immutable run records (zero `ON CONFLICT(run_id) DO UPDATE` overwrites),
    atomic run claiming (`DuplicateRunIdError`), and sequential authorized retry
    allocation (`run_daily_YYYY-MM-DD_retry_01`, `_retry_02`, ...).
  - Independent tracking of `research_status`, atomic-batch `ingestion_status`,
    `markdown_report_status`, `digest_report_status`, `reporting_status`, and
    `overall_status` (`completed` vs `completed_with_warnings` vs `failed`).
  - Non-destructive prospect merges & append-only `research_history`.
  - Safe online backup (`sqlite3.Connection.backup`) + SHA-256 + integrity-checked restore.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from exclusions import (
    ExclusionConfigError,
    ExclusionPolicy,
    PersonalExclusionMatch,
)
from scoring import (
    VALID_SOURCE_TYPES,
    check_outreach_draft_safe,
    classify_prospect_status,
    detect_comment_or_hidden_evidence_warnings,
    is_shared_host,
    normalize_and_validate_prospect_payload,
    normalize_company_name,
    normalize_domain,
    normalize_location,
    normalize_unique_domain,
    normalize_url_list,
    sanitize_error_message,
    score_and_validate_prospect,
)

HERE = Path(__file__).resolve().parent
DEFAULT_EXCLUSIONS_PATH = HERE / "config" / "personal_exclusions.json"

DAILY_RUN_ID_RE = re.compile(r"^run_daily_(\d{4}-\d{2}-\d{2})$")
DAILY_RETRY_ID_RE = re.compile(r"^run_daily_(\d{4}-\d{2}-\d{2})_retry_(\d{2,})$")


class DuplicateRunIdError(ValueError):
    """Raised when attempting to claim, insert, or overwrite an existing run_id."""


class RetryNotAuthorizedError(ValueError):
    """Raised when retry allocation or a retry run ID is requested without explicit authorization."""


class RetryPreconditionError(ValueError):
    """Raised when retry allocation violates daily run state preconditions."""


class PersonalExclusionRejectedError(ValueError):
    """Raised when a candidate or update projection matches personal_exclusions.json."""

    def __init__(self, match: PersonalExclusionMatch):
        self.match = match
        super().__init__(match.redacted_reason())


SCHEMA_SQL = """
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS prospects (
    id TEXT PRIMARY KEY,
    company_name TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    website_url TEXT,
    normalized_domain TEXT,
    location TEXT NOT NULL DEFAULT '',
    normalized_location TEXT NOT NULL DEFAULT '',
    industry TEXT,
    source_type TEXT NOT NULL DEFAULT 'direct',
    source_platform TEXT,
    external_ref TEXT,
    contact_name TEXT,
    contact_email TEXT,
    contact_phone TEXT,
    contact_whatsapp TEXT,
    contact_channel TEXT,
    do_not_contact INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'new',
    opportunity_summary TEXT,
    suggested_service TEXT,
    outreach_draft TEXT,
    business_opportunity_score INTEGER NOT NULL DEFAULT 0,
    digital_presence_gap_score INTEGER NOT NULL DEFAULT 0,
    commercial_potential_score INTEGER NOT NULL DEFAULT 0,
    evidence_of_need_score INTEGER NOT NULL DEFAULT 0,
    accessibility_score INTEGER NOT NULL DEFAULT 0,
    total_score INTEGER NOT NULL DEFAULT 0,
    evidence_confidence TEXT NOT NULL DEFAULT 'low',
    verified_facts_json TEXT NOT NULL DEFAULT '[]',
    observations_json TEXT NOT NULL DEFAULT '[]',
    unverified_json TEXT NOT NULL DEFAULT '[]',
    missing_info_json TEXT NOT NULL DEFAULT '[]',
    primary_source_url TEXT,
    discovered_at TEXT NOT NULL,
    last_researched_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_run_id TEXT,
    version INTEGER NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_prospects_unique_domain
    ON prospects(normalized_domain)
    WHERE normalized_domain IS NOT NULL AND normalized_domain != '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_prospects_unique_external_ref
    ON prospects(external_ref)
    WHERE external_ref IS NOT NULL AND external_ref != '';

CREATE INDEX IF NOT EXISTS idx_prospects_name_loc
    ON prospects(normalized_name, normalized_location);

CREATE INDEX IF NOT EXISTS idx_prospects_status_score
    ON prospects(status, total_score DESC);

CREATE TABLE IF NOT EXISTS sources (
    id TEXT PRIMARY KEY,
    prospect_id TEXT NOT NULL,
    url TEXT NOT NULL,
    source_type TEXT NOT NULL DEFAULT 'web',
    observed_date TEXT NOT NULL,
    note TEXT,
    FOREIGN KEY(prospect_id) REFERENCES prospects(id) ON DELETE CASCADE,
    UNIQUE(prospect_id, url)
);

CREATE TABLE IF NOT EXISTS research_history (
    id TEXT PRIMARY KEY,
    prospect_id TEXT NOT NULL,
    run_id TEXT,
    researched_at TEXT NOT NULL,
    event_type TEXT NOT NULL,
    source_url TEXT,
    summary TEXT NOT NULL,
    score_snapshot INTEGER NOT NULL,
    confidence_snapshot TEXT NOT NULL,
    evidence_json TEXT NOT NULL DEFAULT '{}',
    FOREIGN KEY(prospect_id) REFERENCES prospects(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_history_prospect
    ON research_history(prospect_id, researched_at DESC);

CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY,
    research_date TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL,
    discovered_count INTEGER NOT NULL DEFAULT 0,
    verified_count INTEGER NOT NULL DEFAULT 0,
    new_count INTEGER NOT NULL DEFAULT 0,
    updated_count INTEGER NOT NULL DEFAULT 0,
    duplicate_count INTEGER NOT NULL DEFAULT 0,
    qualified_count INTEGER NOT NULL DEFAULT 0,
    rejected_count INTEGER NOT NULL DEFAULT 0,
    candidates_discovered INTEGER NOT NULL DEFAULT 0,
    candidates_inspected INTEGER NOT NULL DEFAULT 0,
    duplicates_excluded INTEGER NOT NULL DEFAULT 0,
    review_count INTEGER NOT NULL DEFAULT 0,
    pre_ingest_duplicates INTEGER NOT NULL DEFAULT 0,
    in_ingest_duplicates INTEGER NOT NULL DEFAULT 0,
    excluded_json TEXT NOT NULL DEFAULT '[]',
    rejected_json TEXT NOT NULL DEFAULT '[]',
    limitations_json TEXT NOT NULL DEFAULT '[]',
    report_path TEXT,
    error_message TEXT,
    research_status TEXT NOT NULL DEFAULT 'succeeded',
    ingestion_status TEXT NOT NULL DEFAULT 'not_started',
    markdown_report_status TEXT NOT NULL DEFAULT 'not_started',
    digest_report_status TEXT NOT NULL DEFAULT 'not_requested',
    reporting_status TEXT NOT NULL DEFAULT 'not_started',
    overall_status TEXT NOT NULL DEFAULT 'running',
    ingested_at TEXT,
    reported_at TEXT,
    ingestion_error TEXT,
    report_error TEXT,
    digest_path TEXT,
    trigger_mode TEXT NOT NULL DEFAULT 'manual',
    attempt_number INTEGER NOT NULL DEFAULT 0,
    parent_run_id TEXT
);
"""
# NOTE: idx_runs_date_attempt is created inside _migrate_schema() AFTER additive
# columns exist, so legacy (pre-v1.4.0) `runs` tables never fail on open.

# Backward-compatible additive columns for pre-3.1 and pre-3.5 (v1.3.0) `runs` tables.
# Never drops/rebuilds tables or indexes, never deletes historical rows.
RUNS_ADDITIVE_COLUMNS: Tuple[Tuple[str, str], ...] = (
    # Phase 3.1 additive columns
    ("candidates_discovered", "INTEGER NOT NULL DEFAULT 0"),
    ("candidates_inspected", "INTEGER NOT NULL DEFAULT 0"),
    ("duplicates_excluded", "INTEGER NOT NULL DEFAULT 0"),
    ("review_count", "INTEGER NOT NULL DEFAULT 0"),
    ("pre_ingest_duplicates", "INTEGER NOT NULL DEFAULT 0"),
    ("in_ingest_duplicates", "INTEGER NOT NULL DEFAULT 0"),
    ("excluded_json", "TEXT NOT NULL DEFAULT '[]'"),
    ("rejected_json", "TEXT NOT NULL DEFAULT '[]'"),
    # Phase 3.5 (v1.4.0) additive columns
    ("research_status", "TEXT NOT NULL DEFAULT 'succeeded'"),
    ("ingestion_status", "TEXT NOT NULL DEFAULT 'not_started'"),
    ("markdown_report_status", "TEXT NOT NULL DEFAULT 'not_started'"),
    ("digest_report_status", "TEXT NOT NULL DEFAULT 'not_requested'"),
    ("reporting_status", "TEXT NOT NULL DEFAULT 'not_started'"),
    ("overall_status", "TEXT NOT NULL DEFAULT 'running'"),
    ("ingested_at", "TEXT"),
    ("reported_at", "TEXT"),
    ("ingestion_error", "TEXT"),
    ("report_error", "TEXT"),
    ("digest_path", "TEXT"),
    ("trigger_mode", "TEXT NOT NULL DEFAULT 'manual'"),
    ("attempt_number", "INTEGER NOT NULL DEFAULT 0"),
    ("parent_run_id", "TEXT"),
)

CONFIDENCE_RANK = {"low": 1, "medium": 2, "high": 3}


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _stable_id(prefix: str, seed: str) -> str:
    digest = hashlib.sha256(seed.encode("utf-8")).hexdigest()[:20]
    return f"{prefix}_{digest}"


def _clean_str(val: Any) -> Optional[str]:
    if val is None:
        return None
    s = str(val).strip()
    return s if s else None


def _clean_str_list(val: Any) -> List[str]:
    if not val:
        return []
    if isinstance(val, str):
        return [val.strip()] if val.strip() else []
    out: List[str] = []
    seen = set()
    for item in val:
        s = str(item or "").strip()
        if s and s not in seen:
            seen.add(s)
            out.append(s)
    return out


def _merge_unique_list(old_json: str, new_items: List[str]) -> List[str]:
    try:
        old_items = json.loads(old_json) if old_json else []
    except json.JSONDecodeError:
        old_items = []
    merged: List[str] = []
    seen = set()
    for item in list(old_items) + list(new_items):
        s = str(item or "").strip()
        if s and s not in seen:
            seen.add(s)
            merged.append(s)
    return merged


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def compute_reporting_and_overall_status(
    *,
    research_status: str,
    ingestion_status: str,
    markdown_report_status: str,
    digest_report_status: str,
) -> Tuple[str, str]:
    """
    Deterministically computes `(reporting_status, overall_status)` without ever
    marking a committed ingestion as failed due to downstream report errors.
    """
    if research_status == "failed":
        return "skipped", "failed"
    if ingestion_status == "failed":
        return "skipped", "failed"
    if ingestion_status in ("not_started", "running"):
        return "not_started", "running"

    # ingestion_status == "succeeded"
    if digest_report_status == "not_requested":
        if markdown_report_status == "succeeded":
            rep_status = "succeeded"
        elif markdown_report_status == "failed":
            rep_status = "failed"
        else:
            rep_status = "not_started"
    else:
        if markdown_report_status == "succeeded" and digest_report_status == "succeeded":
            rep_status = "succeeded"
        elif markdown_report_status == "failed" and digest_report_status == "failed":
            rep_status = "failed"
        elif "failed" in (markdown_report_status, digest_report_status):
            rep_status = "partial_failed"
        else:
            rep_status = "not_started"

    if rep_status == "succeeded":
        return rep_status, "completed"
    if rep_status in ("partial_failed", "failed"):
        return rep_status, "completed_with_warnings"
    return rep_status, "running"


class LeadStore:
    def __init__(
        self,
        db_path: str | Path,
        *,
        exclusions_path: Optional[str | Path] = None,
    ):
        self.db_path = Path(db_path)
        self._explicit_exclusions_path = Path(exclusions_path) if exclusions_path is not None else None
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    @property
    def exclusions_path(self) -> Path:
        if self._explicit_exclusions_path is not None:
            return self._explicit_exclusions_path
        env_override = os.environ.get("LEADGEN_EXCLUSIONS_CONFIG")
        if env_override:
            return Path(env_override)
        return DEFAULT_EXCLUSIONS_PATH

    def load_exclusion_policy(self) -> ExclusionPolicy:
        """Loads and validates `personal_exclusions.json` fail-closed."""
        return ExclusionPolicy.load(self.exclusions_path)

    def check_exclusion(
        self,
        payload: Dict[str, Any],
        *,
        policy: Optional[ExclusionPolicy] = None,
    ) -> Optional[PersonalExclusionMatch]:
        pol = policy if policy is not None else self.load_exclusion_policy()
        return pol.check_candidate(payload)

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=15.0, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 10000")
        conn.execute("PRAGMA journal_mode = WAL")
        return conn

    def _init_schema(self) -> None:
        conn = self._connect()
        try:
            conn.executescript(SCHEMA_SQL)
            self._migrate_schema(conn)
        finally:
            conn.close()

    def _migrate_schema(self, conn: sqlite3.Connection) -> List[str]:
        """
        Applies strictly additive, backward-compatible column additions on `runs`
        and normalizes pre-v1.4.0 historical rows so existing completed/failed runs
        remain readable and accurately classified.
        """
        existing_cols = {
            row[1] for row in conn.execute("PRAGMA table_info(runs)").fetchall()
        }
        added: List[str] = []
        conn.execute("BEGIN IMMEDIATE")
        try:
            for col_name, col_def in RUNS_ADDITIVE_COLUMNS:
                if col_name not in existing_cols:
                    conn.execute(f"ALTER TABLE runs ADD COLUMN {col_name} {col_def}")
                    added.append(col_name)

            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_runs_date_attempt ON runs(research_date, attempt_number)"
            )

            if "overall_status" in added:
                conn.execute(
                    """
                    UPDATE runs SET
                        research_status = 'succeeded',
                        ingestion_status = 'succeeded',
                        markdown_report_status = CASE
                            WHEN report_path IS NOT NULL AND TRIM(report_path) != '' THEN 'succeeded'
                            ELSE 'not_started'
                        END,
                        digest_report_status = 'not_requested',
                        reporting_status = CASE
                            WHEN report_path IS NOT NULL AND TRIM(report_path) != '' THEN 'succeeded'
                            ELSE 'not_started'
                        END,
                        overall_status = 'completed',
                        ingested_at = COALESCE(finished_at, started_at),
                        reported_at = CASE
                            WHEN report_path IS NOT NULL AND TRIM(report_path) != '' THEN COALESCE(finished_at, started_at)
                            ELSE NULL
                        END
                    WHERE status = 'completed'
                    """
                )
                conn.execute(
                    """
                    UPDATE runs SET
                        research_status = 'failed',
                        ingestion_status = 'not_started',
                        markdown_report_status = 'skipped',
                        digest_report_status = 'skipped',
                        reporting_status = 'skipped',
                        overall_status = 'failed',
                        ingestion_error = error_message
                    WHERE status = 'failed'
                    """
                )
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise
        return added

    def find_duplicate(
        self,
        company_name: str,
        website_url: Optional[str] = None,
        location: Optional[str] = None,
        external_ref: Optional[str] = None,
        conn: Optional[sqlite3.Connection] = None,
    ) -> Optional[Tuple[sqlite3.Row, str]]:
        """
        Strict duplicate detection (never merges merely similar names):
          1. Exact `external_ref` match.
          2. Exact `normalized_domain` match (excluding shared hosts such as
             cal.com, calendly.com, linktr.ee, instagram.com, facebook.com).
          3. Exact `website_url` match (trailing-slash/case-insensitive) when the URL
             is on a shared booking/social host so distinct profiles stay separate.
          4. Exact `normalized_name` + exact `normalized_location` match
             (only when unique normalized_domain is absent on at least one side).
        """
        own = conn is None
        c = conn or self._connect()
        try:
            ext = _clean_str(external_ref)
            if ext:
                row = c.execute("SELECT * FROM prospects WHERE external_ref = ?", (ext,)).fetchone()
                if row:
                    return row, "external_ref"

            unique_dom = normalize_unique_domain(website_url)
            if unique_dom:
                row = c.execute("SELECT * FROM prospects WHERE normalized_domain = ?", (unique_dom,)).fetchone()
                if row:
                    return row, "normalized_domain"

            raw_url = _clean_str(website_url)
            if raw_url and is_shared_host(raw_url):
                norm_url = raw_url.lower().rstrip("/")
                shared_rows = c.execute(
                    "SELECT * FROM prospects WHERE website_url IS NOT NULL AND normalized_domain IS NULL"
                ).fetchall()
                for srow in shared_rows:
                    if (srow["website_url"] or "").strip().lower().rstrip("/") == norm_url:
                        return srow, "shared_host_exact_url"

            n_name = normalize_company_name(company_name)
            n_loc = normalize_location(location)
            if n_name:
                candidates = c.execute(
                    "SELECT * FROM prospects WHERE normalized_name = ? AND normalized_location = ?",
                    (n_name, n_loc),
                ).fetchall()
                for cand in candidates:
                    cand_dom = cand["normalized_domain"]
                    if unique_dom and cand_dom and unique_dom != cand_dom:
                        continue
                    if raw_url and is_shared_host(raw_url) and cand["website_url"] and is_shared_host(cand["website_url"]):
                        if raw_url.lower().rstrip("/") != cand["website_url"].strip().lower().rstrip("/"):
                            continue
                    return cand, "exact_name_and_location"
            return None
        finally:
            if own:
                c.close()

    def _upsert_prospect_in_tx(
        self,
        conn: sqlite3.Connection,
        payload: Dict[str, Any],
        *,
        run_id: str,
        research_date: str,
        min_qualified_score: int,
        policy: ExclusionPolicy,
    ) -> Dict[str, Any]:
        """
        Validates, checks personal exclusions (on raw payload, normalized payload,
        and post-merge update projection), and writes inside an active caller-owned
        `BEGIN IMMEDIATE` transaction without committing itself.
        """
        if isinstance(payload, dict):
            raw_hit = policy.check_candidate(payload)
            if raw_hit is not None:
                raise PersonalExclusionRejectedError(raw_hit)

        norm_payload, contract_warnings = normalize_and_validate_prospect_payload(payload)

        norm_hit = policy.check_candidate(norm_payload)
        if norm_hit is not None:
            raise PersonalExclusionRejectedError(norm_hit)

        company_name = norm_payload["company_name"]
        website_url = norm_payload["website_url"]
        raw_domain = normalize_domain(website_url)
        norm_domain = normalize_unique_domain(website_url)
        shared_host_flag = is_shared_host(website_url)
        norm_name = normalize_company_name(company_name)
        location = norm_payload["location"] or ""
        norm_loc = normalize_location(location)
        external_ref = norm_payload["external_ref"]
        source_type = (norm_payload["source_type"] or "direct").lower()
        if source_type not in VALID_SOURCE_TYPES:
            raise ValueError(f"source_type must be one of {VALID_SOURCE_TYPES}.")

        valid_urls, invalid_urls = normalize_url_list(norm_payload["source_urls"])
        primary_url_raw = norm_payload["primary_source_url"]
        if primary_url_raw:
            p_valid, p_invalid = normalize_url_list([primary_url_raw])
            valid_urls = p_valid + [u for u in valid_urls if u not in p_valid]
            invalid_urls.extend(p_invalid)
        if website_url:
            w_valid, w_invalid = normalize_url_list([website_url])
            if not w_valid:
                invalid_urls.extend(w_invalid)
                website_url = None
                norm_domain = None
                shared_host_flag = False
            elif w_valid[0] not in valid_urls:
                valid_urls.append(w_valid[0])

        verified_facts = list(norm_payload["verified_facts"])
        observations = list(norm_payload["observations"])
        unverified = list(norm_payload["unverified"])
        missing_info = list(norm_payload["missing_info"])
        unverified.extend(contract_warnings)
        if shared_host_flag and raw_domain:
            note = f"Shared platform host ({raw_domain}): normalized_domain intentionally left NULL to avoid cross-business collision; full URL preserved."
            if note not in observations:
                observations.append(note)
        if invalid_urls:
            missing_info.append(f"Dropped invalid source URL(s): {', '.join(invalid_urls)}")

        eval_res = score_and_validate_prospect(
            scores=norm_payload["scores"],
            requested_confidence=norm_payload["evidence_confidence"] or "low",
            valid_source_urls=valid_urls,
            verified_facts=verified_facts,
        )
        scores = eval_res["scores"]
        total_score = eval_res["total_score"]
        confidence = eval_res["evidence_confidence"]
        unverified.extend(eval_res["confidence_notes"])

        outreach_draft = norm_payload["outreach_draft"]
        draft_warnings = check_outreach_draft_safe(outreach_draft)
        if draft_warnings:
            unverified.extend(draft_warnings)

        evidence_warnings = detect_comment_or_hidden_evidence_warnings(verified_facts, observations)
        if evidence_warnings:
            unverified.extend(evidence_warnings)

        # Fail-closed do_not_contact default (1 = restricted)
        dnc_bool = norm_payload["do_not_contact"]
        dnc_val = 0 if dnc_bool is False else 1

        status, status_warnings = classify_prospect_status(
            requested_status=norm_payload["status"],
            total_score=total_score,
            evidence_confidence=confidence,
            valid_source_urls=valid_urls,
            verified_facts=verified_facts,
            min_qualified_score=min_qualified_score,
            do_not_contact=bool(dnc_val),
        )
        contract_warnings.extend(status_warnings)
        unverified.extend(status_warnings)
        if status == "do_not_contact":
            dnc_val = 1

        industry_val = norm_payload["industry"]
        source_platform = norm_payload["source_platform"]
        contact_name = norm_payload["contact_name"]
        contact_email = norm_payload["contact_email"]
        contact_phone = norm_payload["contact_phone"]
        contact_whatsapp = norm_payload["contact_whatsapp"]
        contact_channel = norm_payload["contact_channel"]
        opportunity_summary = norm_payload["opportunity_summary"]
        suggested_service = norm_payload["suggested_service"]

        now_iso = _utc_now_iso()
        primary_url = valid_urls[0] if valid_urls else None

        dup = self.find_duplicate(
            company_name=company_name,
            website_url=website_url,
            location=location,
            external_ref=external_ref,
            conn=conn,
        )

        if dup is None:
            shared_url_seed = (
                website_url.lower().rstrip("/")
                if (shared_host_flag and website_url)
                else None
            )
            seed = external_ref or norm_domain or shared_url_seed or f"{norm_name}:{norm_loc}:{uuid.uuid4().hex[:8]}"
            prospect_id = _stable_id("prs", seed)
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
                    ?, ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?,
                    ?, ?,
                    ?, ?,
                    ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, 1
                )
                """,
                (
                    prospect_id, company_name, norm_name, website_url, norm_domain,
                    location, norm_loc, industry_val,
                    source_type, source_platform, external_ref,
                    contact_name,
                    contact_email,
                    contact_phone,
                    contact_whatsapp,
                    contact_channel,
                    dnc_val, status,
                    opportunity_summary,
                    suggested_service,
                    outreach_draft,
                    scores["business_opportunity"], scores["digital_presence_gap"],
                    scores["commercial_potential"], scores["evidence_of_need"],
                    scores["accessibility"], total_score, confidence,
                    json.dumps(verified_facts, ensure_ascii=False),
                    json.dumps(observations, ensure_ascii=False),
                    json.dumps(unverified, ensure_ascii=False),
                    json.dumps(missing_info, ensure_ascii=False),
                    primary_url, research_date, research_date, now_iso, run_id,
                ),
            )
            for u in valid_urls:
                conn.execute(
                    "INSERT OR IGNORE INTO sources (id, prospect_id, url, source_type, observed_date, note) VALUES (?, ?, ?, ?, ?, ?)",
                    (_stable_id("src", f"{prospect_id}:{u}"), prospect_id, u, source_type, research_date, None),
                )
            conn.execute(
                """
                INSERT INTO research_history (
                    id, prospect_id, run_id, researched_at, event_type,
                    source_url, summary, score_snapshot, confidence_snapshot, evidence_json
                ) VALUES (?, ?, ?, ?, 'created', ?, ?, ?, ?, ?)
                """,
                (
                    _stable_id("hst", f"{prospect_id}:{run_id}:created"),
                    prospect_id, run_id, now_iso, primary_url,
                    opportunity_summary or f"Discovered {company_name}",
                    total_score, confidence,
                    json.dumps({"verified_facts": verified_facts, "observations": observations, "source_urls": valid_urls}, ensure_ascii=False),
                ),
            )
            return {
                "action": "created",
                "prospect_id": prospect_id,
                "status": status,
                "total_score": total_score,
                "evidence_confidence": confidence,
                "verified": bool(verified_facts),
                "draft_warnings": draft_warnings,
                "contract_warnings": contract_warnings,
                "invalid_urls": invalid_urls,
            }

        # Existing prospect found — verify post-merge projection BEFORE writing ANY row!
        existing, match_reason = dup
        prospect_id = existing["id"]

        def keep_best(col: str, incoming: Optional[str]) -> Optional[str]:
            cur = existing[col]
            if incoming and incoming.strip():
                return incoming.strip()
            return cur

        old_conf_rank = CONFIDENCE_RANK.get(existing["evidence_confidence"], 1)
        new_conf_rank = CONFIDENCE_RANK.get(confidence, 1)

        existing_facts = _merge_unique_list(existing["verified_facts_json"], [])
        new_facts = _merge_unique_list(existing["verified_facts_json"], verified_facts)
        new_obs = _merge_unique_list(existing["observations_json"], observations)
        new_unver = _merge_unique_list(existing["unverified_json"], unverified)
        new_missing = _merge_unique_list(existing["missing_info_json"], missing_info)

        existing_source_rows = [
            r[0] for r in conn.execute(
                "SELECT url FROM sources WHERE prospect_id = ?", (prospect_id,)
            ).fetchall()
            if r[0]
        ]
        projected_urls = list(dict.fromkeys(existing_source_rows + valid_urls))

        merged_projection: Dict[str, Any] = {
            "company_name": existing["company_name"] or company_name,
            "website_url": keep_best("website_url", website_url),
            "normalized_domain": existing["normalized_domain"] or norm_domain,
            "location": keep_best("location", location) or "",
            "industry": keep_best("industry", industry_val),
            "source_platform": keep_best("source_platform", source_platform),
            "external_ref": keep_best("external_ref", external_ref),
            "contact_name": keep_best("contact_name", contact_name),
            "contact_email": keep_best("contact_email", contact_email),
            "contact_phone": keep_best("contact_phone", contact_phone),
            "contact_whatsapp": keep_best("contact_whatsapp", contact_whatsapp),
            "contact_channel": keep_best("contact_channel", contact_channel),
            "opportunity_summary": keep_best("opportunity_summary", opportunity_summary),
            "suggested_service": keep_best("suggested_service", suggested_service),
            "outreach_draft": keep_best("outreach_draft", outreach_draft),
            "primary_source_url": keep_best("primary_source_url", primary_url),
            "source_urls": projected_urls,
            "verified_facts": new_facts,
            "observations": new_obs,
            "unverified": new_unver,
            "missing_info": new_missing,
        }
        merge_hit = policy.check_candidate(merged_projection, surface_prefix="merged_projection")
        if merge_hit is not None:
            raise PersonalExclusionRejectedError(merge_hit)

        existing_source_keys = {
            u.strip().lower().rstrip("/") for u in existing_source_rows
        }
        added_sources = 0
        for u in valid_urls:
            u_key = u.strip().lower().rstrip("/")
            if u_key in existing_source_keys:
                continue
            cur = conn.execute(
                "INSERT OR IGNORE INTO sources (id, prospect_id, url, source_type, observed_date, note) VALUES (?, ?, ?, ?, ?, ?)",
                (_stable_id("src", f"{prospect_id}:{u}"), prospect_id, u, source_type, research_date, None),
            )
            if cur.rowcount > 0:
                existing_source_keys.add(u_key)
                added_sources += cur.rowcount

        material_field_change = False
        for col, incoming in (
            ("website_url", website_url),
            ("industry", industry_val),
            ("contact_name", contact_name),
            ("contact_email", contact_email),
            ("contact_phone", contact_phone),
            ("contact_whatsapp", contact_whatsapp),
            ("opportunity_summary", opportunity_summary),
            ("suggested_service", suggested_service),
        ):
            if incoming and not existing[col]:
                material_field_change = True

        update_scores = new_conf_rank >= old_conf_rank and (
            total_score != existing["total_score"] or new_conf_rank > old_conf_rank
        )
        has_new_facts = len(new_facts) > len(existing_facts)
        is_material = material_field_change or added_sources > 0 or has_new_facts or update_scores

        if not is_material:
            conn.execute(
                """
                INSERT OR IGNORE INTO research_history (
                    id, prospect_id, run_id, researched_at, event_type,
                    source_url, summary, score_snapshot, confidence_snapshot, evidence_json
                ) VALUES (?, ?, ?, ?, 'duplicate_skipped', ?, ?, ?, ?, ?)
                """,
                (
                    _stable_id("hst", f"{prospect_id}:{run_id}:dup"),
                    prospect_id, run_id, now_iso, primary_url,
                    f"Duplicate matched by {match_reason}; no stronger evidence added.",
                    existing["total_score"], existing["evidence_confidence"],
                    json.dumps({"match_reason": match_reason}, ensure_ascii=False),
                ),
            )
            return {
                "action": "duplicate_skipped",
                "match_reason": match_reason,
                "prospect_id": prospect_id,
                "status": existing["status"],
                "total_score": existing["total_score"],
                "evidence_confidence": existing["evidence_confidence"],
                "verified": bool(verified_facts),
                "draft_warnings": draft_warnings,
                "contract_warnings": contract_warnings,
                "invalid_urls": invalid_urls,
            }

        final_scores = (
            (
                scores["business_opportunity"],
                scores["digital_presence_gap"],
                scores["commercial_potential"],
                scores["evidence_of_need"],
                scores["accessibility"],
                total_score,
                confidence,
            )
            if update_scores
            else (
                existing["business_opportunity_score"],
                existing["digital_presence_gap_score"],
                existing["commercial_potential_score"],
                existing["evidence_of_need_score"],
                existing["accessibility_score"],
                existing["total_score"],
                existing["evidence_confidence"],
            )
        )
        # Never silently clear do_not_contact (1 -> 0 requires explicit owner edit)
        final_dnc = existing["do_not_contact"]
        final_status = (
            status
            if (update_scores and existing["status"] in ("new", "review") and status == "qualified")
            else existing["status"]
        )

        conn.execute(
            """
            UPDATE prospects SET
                website_url = ?, normalized_domain = ?,
                location = ?, normalized_location = ?,
                industry = ?, source_platform = ?, external_ref = ?,
                contact_name = ?, contact_email = ?, contact_phone = ?,
                contact_whatsapp = ?, contact_channel = ?,
                do_not_contact = ?, status = ?,
                opportunity_summary = ?, suggested_service = ?, outreach_draft = ?,
                business_opportunity_score = ?, digital_presence_gap_score = ?,
                commercial_potential_score = ?, evidence_of_need_score = ?,
                accessibility_score = ?, total_score = ?, evidence_confidence = ?,
                verified_facts_json = ?, observations_json = ?, unverified_json = ?, missing_info_json = ?,
                primary_source_url = ?, last_researched_at = ?, updated_at = ?,
                last_run_id = ?, version = version + 1
            WHERE id = ?
            """,
            (
                keep_best("website_url", website_url),
                existing["normalized_domain"] or norm_domain,
                keep_best("location", location) or "",
                existing["normalized_location"] or norm_loc,
                keep_best("industry", industry_val),
                keep_best("source_platform", source_platform),
                keep_best("external_ref", external_ref),
                keep_best("contact_name", contact_name),
                keep_best("contact_email", contact_email),
                keep_best("contact_phone", contact_phone),
                keep_best("contact_whatsapp", contact_whatsapp),
                keep_best("contact_channel", contact_channel),
                final_dnc, final_status,
                keep_best("opportunity_summary", opportunity_summary),
                keep_best("suggested_service", suggested_service),
                keep_best("outreach_draft", outreach_draft),
                *final_scores,
                json.dumps(new_facts, ensure_ascii=False),
                json.dumps(new_obs, ensure_ascii=False),
                json.dumps(new_unver, ensure_ascii=False),
                json.dumps(new_missing, ensure_ascii=False),
                keep_best("primary_source_url", primary_url),
                research_date, now_iso, run_id, prospect_id,
            ),
        )
        conn.execute(
            """
            INSERT INTO research_history (
                id, prospect_id, run_id, researched_at, event_type,
                source_url, summary, score_snapshot, confidence_snapshot, evidence_json
            ) VALUES (?, ?, ?, ?, 'updated', ?, ?, ?, ?, ?)
            """,
            (
                _stable_id("hst", f"{prospect_id}:{run_id}:upd:{now_iso}:{uuid.uuid4().hex[:6]}"),
                prospect_id, run_id, now_iso, primary_url,
                f"Materially updated (matched by {match_reason}; new_sources={added_sources}, new_facts={len(new_facts) - len(existing_facts)}).",
                final_scores[5], final_scores[6],
                json.dumps({"verified_facts": verified_facts, "observations": observations, "source_urls": valid_urls}, ensure_ascii=False),
            ),
        )
        return {
            "action": "updated",
            "match_reason": match_reason,
            "prospect_id": prospect_id,
            "status": final_status,
            "total_score": final_scores[5],
            "evidence_confidence": final_scores[6],
            "verified": bool(verified_facts),
            "draft_warnings": draft_warnings,
            "contract_warnings": contract_warnings,
            "invalid_urls": invalid_urls,
        }

    def upsert_prospect(
        self,
        payload: Dict[str, Any],
        run_id: str,
        research_date: str,
        min_qualified_score: int = 60,
    ) -> Dict[str, Any]:
        """Single-prospect atomic upsert with fail-closed personal-exclusion enforcement."""
        policy = self.load_exclusion_policy()
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            res = self._upsert_prospect_in_tx(
                conn,
                payload,
                run_id=run_id,
                research_date=research_date,
                min_qualified_score=min_qualified_score,
                policy=policy,
            )
            conn.execute("COMMIT")
            res.pop("verified", None)
            return res
        except Exception:
            conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()

    # ------------------------------------------------------------------
    # Immutable Run Claiming, Authorized Sequential Retries & Split Status
    # ------------------------------------------------------------------

    def claim_run(
        self,
        run_id: str,
        research_date: str,
        *,
        started_at: Optional[str] = None,
        trigger_mode: str = "manual",
        request_digest: bool = False,
        research_status: str = "pending",
    ) -> Dict[str, Any]:
        """
        Atomically claims a brand-new `run_id` inside `BEGIN IMMEDIATE`.
        NEVER overwrites an existing running, completed, completed_with_warnings,
        or failed run (`DuplicateRunIdError`).
        """
        rid = _clean_str(run_id)
        if not rid:
            raise ValueError("run_id is required.")
        if DAILY_RETRY_ID_RE.match(rid):
            raise RetryNotAuthorizedError(
                "Sequential retry run IDs cannot be claimed via claim_run(); "
                "use claim_authorized_retry_run(authorize_retry=True)."
            )
        expected_daily = f"run_daily_{research_date}"
        if trigger_mode == "scheduled" and rid != expected_daily:
            raise ValueError(
                f"Scheduled daily execution must use canonical run_id '{expected_daily}', got '{rid}'."
            )

        s_at = started_at or _utc_now_iso()
        dg_status = "not_started" if request_digest else "not_requested"

        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute(
                "SELECT run_id, status, overall_status, ingestion_status FROM runs WHERE run_id = ?",
                (rid,),
            ).fetchone()
            if existing is not None:
                ov = existing["overall_status"] or existing["status"]
                raise DuplicateRunIdError(
                    f"Run ID '{rid}' already exists (overall_status={ov}) and cannot be overwritten."
                )

            if rid == expected_daily:
                family_row = conn.execute(
                    "SELECT run_id, overall_status, status FROM runs WHERE run_id LIKE ? LIMIT 1",
                    (f"{expected_daily}_retry_%",),
                ).fetchone()
                if family_row is not None:
                    raise DuplicateRunIdError(
                        f"Daily schedule '{expected_daily}' already has retry history ('{family_row['run_id']}') and cannot be re-claimed."
                    )

            conn.execute(
                """
                INSERT INTO runs (
                    run_id, research_date, started_at, finished_at, status,
                    research_status, ingestion_status, markdown_report_status,
                    digest_report_status, reporting_status, overall_status,
                    trigger_mode, attempt_number, parent_run_id
                ) VALUES (?, ?, ?, NULL, 'running', ?, 'not_started', 'not_started', ?, 'not_started', 'running', ?, 0, NULL)
                """,
                (rid, research_date, s_at, research_status, dg_status, trigger_mode),
            )
            row = conn.execute("SELECT * FROM runs WHERE run_id = ?", (rid,)).fetchone()
            conn.execute("COMMIT")
            return dict(row)
        except Exception:
            conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()

    def claim_authorized_retry_run(
        self,
        research_date: str,
        *,
        authorize_retry: bool = False,
        started_at: Optional[str] = None,
        request_digest: bool = False,
        parent_run_id: Optional[str] = None,
        research_status: str = "pending",
    ) -> Dict[str, Any]:
        """
        Atomically allocates the next sequential retry ID (`run_daily_YYYY-MM-DD_retry_01`,
        `_retry_02`, ...) inside `BEGIN IMMEDIATE` when and ONLY when:
          1. `authorize_retry is True`.
          2. Base `run_daily_YYYY-MM-DD` exists.
          3. Zero runs for that daily family are currently `running`.
          4. Zero runs for that daily family have `ingestion_status == 'succeeded'`
             (or `overall_status in ('completed', 'completed_with_warnings')`).
        Preserves every historical failed run untouched.
        """
        if authorize_retry is not True:
            raise RetryNotAuthorizedError(
                "Manual retry allocation requires explicit --authorize-retry authorization."
            )
        base_id = f"run_daily_{research_date}"
        like_pat = f"{base_id}_retry_%"
        s_at = started_at or _utc_now_iso()
        dg_status = "not_started" if request_digest else "not_requested"

        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            rows = conn.execute(
                """
                SELECT * FROM runs
                WHERE research_date = ? AND (run_id = ? OR run_id LIKE ?)
                ORDER BY attempt_number ASC, started_at ASC
                """,
                (research_date, base_id, like_pat),
            ).fetchall()

            if not rows or not any(r["run_id"] == base_id for r in rows):
                raise RetryPreconditionError(
                    f"Cannot allocate retry for {research_date}: initial run '{base_id}' does not exist."
                )

            max_attempt = 0
            for r in rows:
                ov = r["overall_status"] or r["status"]
                ing = r["ingestion_status"]
                if ov == "running" or r["status"] == "running" or ing == "running":
                    raise RetryPreconditionError(
                        f"Cannot allocate retry for {research_date}: attempt '{r['run_id']}' is still running."
                    )
                if ing == "succeeded" or ov in ("completed", "completed_with_warnings") or r["status"] == "completed":
                    raise RetryPreconditionError(
                        f"Cannot retry {research_date}: attempt '{r['run_id']}' already succeeded database ingestion "
                        f"(overall_status={ov}). Use 'report --run-id {r['run_id']}' if report recovery is needed."
                    )
                att = int(r["attempt_number"] or 0)
                m = DAILY_RETRY_ID_RE.match(r["run_id"])
                if m:
                    att = max(att, int(m.group(2)))
                max_attempt = max(max_attempt, att)

            latest_failed = rows[-1]
            if parent_run_id and parent_run_id != latest_failed["run_id"]:
                raise RetryPreconditionError(
                    f"Specified parent_run_id '{parent_run_id}' does not match latest failed attempt '{latest_failed['run_id']}'."
                )

            next_attempt = max_attempt + 1
            retry_id = f"{base_id}_retry_{next_attempt:02d}"
            effective_parent = latest_failed["run_id"]

            conn.execute(
                """
                INSERT INTO runs (
                    run_id, research_date, started_at, finished_at, status,
                    research_status, ingestion_status, markdown_report_status,
                    digest_report_status, reporting_status, overall_status,
                    trigger_mode, attempt_number, parent_run_id
                ) VALUES (?, ?, ?, NULL, 'running', ?, 'not_started', 'not_started', ?, 'not_started', 'running', 'manual_retry', ?, ?)
                """,
                (retry_id, research_date, s_at, research_status, dg_status, next_attempt, effective_parent),
            )
            created = conn.execute("SELECT * FROM runs WHERE run_id = ?", (retry_id,)).fetchone()
            conn.execute("COMMIT")
            return dict(created)
        except Exception:
            conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()

    def record_run(self, run: Dict[str, Any]) -> None:
        """
        Inserts a brand-new immutable run row (no `ON CONFLICT(run_id) DO UPDATE`).
        Raises `DuplicateRunIdError` if `run_id` already exists in `runs`.
        """
        rid = _clean_str(run.get("run_id"))
        if not rid:
            raise ValueError("run_id is required.")

        raw_status = str(run.get("status") or "completed")
        if "overall_status" in run and run["overall_status"]:
            ov_status = str(run["overall_status"])
        else:
            ov_status = raw_status

        if ov_status == "completed":
            res_st = run.get("research_status") or "succeeded"
            ing_st = run.get("ingestion_status") or "succeeded"
            md_st = run.get("markdown_report_status") or ("succeeded" if run.get("report_path") else "not_started")
            dg_st = run.get("digest_report_status") or "not_requested"
            rep_st = run.get("reporting_status") or ("succeeded" if md_st == "succeeded" else "not_started")
        elif ov_status == "completed_with_warnings":
            res_st = run.get("research_status") or "succeeded"
            ing_st = run.get("ingestion_status") or "succeeded"
            md_st = run.get("markdown_report_status") or "failed"
            dg_st = run.get("digest_report_status") or "not_requested"
            rep_st = run.get("reporting_status") or "failed"
        elif ov_status == "failed":
            res_st = run.get("research_status") or "failed"
            ing_st = run.get("ingestion_status") or "not_started"
            md_st = run.get("markdown_report_status") or "skipped"
            dg_st = run.get("digest_report_status") or "skipped"
            rep_st = run.get("reporting_status") or "skipped"
        else:
            res_st = run.get("research_status") or "pending"
            ing_st = run.get("ingestion_status") or "running"
            md_st = run.get("markdown_report_status") or "not_started"
            dg_st = run.get("digest_report_status") or "not_requested"
            rep_st = run.get("reporting_status") or "not_started"

        err_clean = sanitize_error_message(run["error_message"]) if run.get("error_message") else None
        ing_err = sanitize_error_message(run["ingestion_error"]) if run.get("ingestion_error") else (err_clean if ov_status == "failed" else None)
        rep_err = sanitize_error_message(run["report_error"]) if run.get("report_error") else None

        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute("SELECT run_id FROM runs WHERE run_id = ?", (rid,)).fetchone()
            if existing is not None:
                raise DuplicateRunIdError(
                    f"Run ID '{rid}' already exists in `runs` and cannot be overwritten."
                )

            conn.execute(
                """
                INSERT INTO runs (
                    run_id, research_date, started_at, finished_at, status,
                    discovered_count, verified_count, new_count, updated_count,
                    duplicate_count, qualified_count, rejected_count,
                    candidates_discovered, candidates_inspected, duplicates_excluded,
                    review_count, pre_ingest_duplicates, in_ingest_duplicates,
                    excluded_json, rejected_json, limitations_json, report_path, error_message,
                    research_status, ingestion_status, markdown_report_status,
                    digest_report_status, reporting_status, overall_status,
                    ingested_at, reported_at, ingestion_error, report_error, digest_path,
                    trigger_mode, attempt_number, parent_run_id
                ) VALUES (
                    ?, ?, ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?,
                    ?, ?, ?,
                    ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?, ?,
                    ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?, ?
                )
                """,
                (
                    rid,
                    run["research_date"],
                    run["started_at"],
                    run.get("finished_at"),
                    ov_status,
                    run.get("discovered_count", 0),
                    run.get("verified_count", 0),
                    run.get("new_count", 0),
                    run.get("updated_count", 0),
                    run.get("duplicate_count", 0),
                    run.get("qualified_count", 0),
                    run.get("rejected_count", 0),
                    run.get("candidates_discovered", run.get("discovered_count", 0)),
                    run.get("candidates_inspected", run.get("discovered_count", 0)),
                    run.get("duplicates_excluded", run.get("duplicate_count", 0)),
                    run.get("review_count", 0),
                    run.get("pre_ingest_duplicates", 0),
                    run.get("in_ingest_duplicates", run.get("duplicate_count", 0)),
                    json.dumps(run.get("excluded_duplicates", []), ensure_ascii=False),
                    json.dumps(run.get("rejected_candidates", []), ensure_ascii=False),
                    json.dumps(run.get("limitations", []), ensure_ascii=False),
                    run.get("report_path"),
                    err_clean,
                    res_st,
                    ing_st,
                    md_st,
                    dg_st,
                    rep_st,
                    ov_status,
                    run.get("ingested_at"),
                    run.get("reported_at"),
                    ing_err,
                    rep_err,
                    run.get("digest_path"),
                    run.get("trigger_mode", "manual"),
                    int(run.get("attempt_number", 0)),
                    run.get("parent_run_id"),
                ),
            )
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()

    def _transition_claimed_run_research_failed(
        self,
        run_id: str,
        error_message: str,
    ) -> Dict[str, Any]:
        err = sanitize_error_message(error_message)
        now_iso = _utc_now_iso()
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute("SELECT * FROM runs WHERE run_id = ?", (run_id,)).fetchone()
            if existing is None:
                raise ValueError(f"Claimed run '{run_id}' not found.")
            if existing["ingestion_status"] == "succeeded" or (existing["overall_status"] or existing["status"]) in ("completed", "completed_with_warnings"):
                raise DuplicateRunIdError(f"Cannot mark research failed on completed run '{run_id}'.")
            conn.execute(
                """
                UPDATE runs SET
                    finished_at = ?,
                    status = 'failed',
                    research_status = 'failed',
                    ingestion_status = 'not_started',
                    markdown_report_status = 'skipped',
                    digest_report_status = 'skipped',
                    reporting_status = 'skipped',
                    overall_status = 'failed',
                    error_message = ?
                WHERE run_id = ?
                """,
                (now_iso, err, run_id),
            )
            updated = conn.execute("SELECT * FROM runs WHERE run_id = ?", (run_id,)).fetchone()
            conn.execute("COMMIT")
            return dict(updated)
        except Exception:
            conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()

    def _transition_claimed_run_ingestion_failed(
        self,
        run_id: str,
        error_message: str,
    ) -> Dict[str, Any]:
        err = sanitize_error_message(error_message)
        now_iso = _utc_now_iso()
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute("SELECT * FROM runs WHERE run_id = ?", (run_id,)).fetchone()
            if existing is None:
                raise ValueError(f"Claimed run '{run_id}' not found.")
            if existing["ingestion_status"] == "succeeded" or (existing["overall_status"] or existing["status"]) in ("completed", "completed_with_warnings"):
                raise DuplicateRunIdError(f"Cannot mark ingestion failed on already-ingested run '{run_id}'.")
            conn.execute(
                """
                UPDATE runs SET
                    finished_at = ?,
                    status = 'failed',
                    research_status = 'succeeded',
                    ingestion_status = 'failed',
                    markdown_report_status = 'skipped',
                    digest_report_status = 'skipped',
                    reporting_status = 'skipped',
                    overall_status = 'failed',
                    ingestion_error = ?,
                    error_message = ?
                WHERE run_id = ?
                """,
                (now_iso, err, err, run_id),
            )
            updated = conn.execute("SELECT * FROM runs WHERE run_id = ?", (run_id,)).fetchone()
            conn.execute("COMMIT")
            return dict(updated)
        except Exception:
            conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()

    def ingest_batch(
        self,
        *,
        run_id: str,
        research_date: str,
        candidates: List[Dict[str, Any]],
        min_qualified_score: int = 60,
        candidates_discovered: Optional[int] = None,
        candidates_inspected: Optional[int] = None,
        excluded_duplicates: Optional[List[Dict[str, Any]]] = None,
        rejected_candidates: Optional[List[Dict[str, Any]]] = None,
        limitations: Optional[List[str]] = None,
        request_digest: bool = False,
        _inject_db_failure_after: Optional[int] = None,
    ) -> Dict[str, Any]:
        """
        Executes the ENTIRE candidate batch ingestion in ONE atomic `BEGIN IMMEDIATE`
        SQLite transaction, completely decoupled from downstream Markdown/digest generation.

        Guarantees:
          - Loads `personal_exclusions.json` fail-closed before opening the DB write.
          - Checks every new candidate and every post-merge update projection against
            the exclusion policy, emitting only redacted rejection records.
          - If any database/system exception occurs mid-batch, rolls back ALL prospect,
            source, and research_history writes (`0` rows persisted) and records
            `ingestion_status = 'failed'`, `overall_status = 'failed'`.
          - Once committed, `ingestion_status` is permanently `'succeeded'`.
        """
        try:
            policy = self.load_exclusion_policy()
        except ExclusionConfigError as exc:
            self._transition_claimed_run_ingestion_failed(run_id, f"{exc.code}: {exc.detail}")
            raise

        excl_dups = list(excluded_duplicates or [])
        rej_list = list(rejected_candidates or [])
        lims = list(limitations or [])
        pre_ingest_dups = len(excl_dups)
        pre_ingest_rejected = len(rej_list)

        insp_count = candidates_inspected if candidates_inspected is not None else len(candidates)
        disc_count = max(
            candidates_discovered or 0,
            insp_count + pre_ingest_dups + pre_ingest_rejected,
        )

        results: List[Dict[str, Any]] = []
        verified_count = 0
        new_count = 0
        updated_count = 0
        in_ingest_dups = 0
        qualified_count = 0
        review_count = 0
        rejected_count = pre_ingest_rejected

        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            run_row = conn.execute("SELECT * FROM runs WHERE run_id = ?", (run_id,)).fetchone()
            if run_row is None:
                raise ValueError(f"Run '{run_id}' must be claimed before calling ingest_batch().")
            cur_ov = run_row["overall_status"] or run_row["status"]
            if cur_ov != "running" or run_row["ingestion_status"] == "succeeded":
                raise DuplicateRunIdError(
                    f"Run '{run_id}' is not in an active claimable state (overall_status={cur_ov}, ingestion_status={run_row['ingestion_status']})."
                )

            for idx, item in enumerate(candidates, start=1):
                try:
                    res = self._upsert_prospect_in_tx(
                        conn,
                        item,
                        run_id=run_id,
                        research_date=research_date,
                        min_qualified_score=min_qualified_score,
                        policy=policy,
                    )
                    was_verified = bool(res.pop("verified", False))
                    results.append(res)
                    if was_verified:
                        verified_count += 1
                    if res["action"] == "created":
                        new_count += 1
                    elif res["action"] == "updated":
                        updated_count += 1
                    else:
                        in_ingest_dups += 1

                    # Only prospects created/updated IN THIS RUN count toward the funnel
                    # (in-ingest duplicate skips never inflate qualified/review counts).
                    if res["action"] in ("created", "updated"):
                        if res["status"] == "qualified":
                            qualified_count += 1
                        elif res["status"] == "review":
                            review_count += 1

                    if _inject_db_failure_after is not None and idx >= _inject_db_failure_after:
                        raise sqlite3.OperationalError(
                            "Injected mid-batch database failure for atomic rollback verification."
                        )
                except PersonalExclusionRejectedError as pex:
                    rejected_count += 1
                    rej_list.append(pex.match.to_redacted_rejection())
                    lims.append(f"Row {idx} rejected: {pex.match.redacted_reason()}")
                except ValueError as vexc:
                    rejected_count += 1
                    err_txt = sanitize_error_message(vexc)
                    rej_list.append({
                        "company_name": item.get("company_name") if isinstance(item, dict) else f"row_{idx}",
                        "website_url": item.get("website_url") if isinstance(item, dict) else None,
                        "reason": err_txt,
                    })
                    lims.append(f"Row {idx} rejected: {err_txt}")

            duplicates_excluded = pre_ingest_dups + in_ingest_dups
            ingested_at = _utc_now_iso()
            dg_status = "not_started" if request_digest else "not_requested"

            conn.execute(
                """
                UPDATE runs SET
                    research_status = 'succeeded',
                    ingestion_status = 'succeeded',
                    markdown_report_status = 'not_started',
                    digest_report_status = ?,
                    reporting_status = 'not_started',
                    overall_status = 'running',
                    status = 'running',
                    ingested_at = ?,
                    ingestion_error = NULL,
                    discovered_count = ?,
                    verified_count = ?,
                    new_count = ?,
                    updated_count = ?,
                    duplicate_count = ?,
                    qualified_count = ?,
                    rejected_count = ?,
                    candidates_discovered = ?,
                    candidates_inspected = ?,
                    duplicates_excluded = ?,
                    review_count = ?,
                    pre_ingest_duplicates = ?,
                    in_ingest_duplicates = ?,
                    excluded_json = ?,
                    rejected_json = ?,
                    limitations_json = ?
                WHERE run_id = ?
                """,
                (
                    dg_status,
                    ingested_at,
                    disc_count,
                    verified_count,
                    new_count,
                    updated_count,
                    in_ingest_dups,
                    qualified_count,
                    rejected_count,
                    disc_count,
                    insp_count,
                    duplicates_excluded,
                    review_count,
                    pre_ingest_dups,
                    in_ingest_dups,
                    json.dumps(excl_dups, ensure_ascii=False),
                    json.dumps(rej_list, ensure_ascii=False),
                    json.dumps(lims, ensure_ascii=False),
                    run_id,
                ),
            )
            committed_run = conn.execute("SELECT * FROM runs WHERE run_id = ?", (run_id,)).fetchone()
            conn.execute("COMMIT")
            return {
                "run": dict(committed_run),
                "results": results,
            }
        except Exception as exc:
            conn.execute("ROLLBACK")
            self._transition_claimed_run_ingestion_failed(run_id, sanitize_error_message(exc))
            raise
        finally:
            conn.close()

    def finalize_run_reporting(
        self,
        run_id: str,
        *,
        markdown_status: Optional[str] = None,
        report_path: Optional[str] = None,
        digest_status: Optional[str] = None,
        digest_path: Optional[str] = None,
        report_error: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Updates ONLY reporting & overall status columns on a run whose database
        ingestion has ALREADY committed (`ingestion_status == 'succeeded'`).
        NEVER alters `ingestion_status`, `ingested_at`, `prospects`, `sources`,
        or `research_history`.
        """
        now_iso = _utc_now_iso()
        clean_rep_err = sanitize_error_message(report_error) if report_error else None

        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute("SELECT * FROM runs WHERE run_id = ?", (run_id,)).fetchone()
            if existing is None:
                raise ValueError(f"Run not found: {run_id}")
            if existing["ingestion_status"] != "succeeded":
                raise ValueError(
                    f"Cannot finalize reporting for run '{run_id}' because ingestion_status is '{existing['ingestion_status']}'."
                )

            md_st = markdown_status if markdown_status is not None else existing["markdown_report_status"]
            dg_st = digest_status if digest_status is not None else existing["digest_report_status"]

            rep_st, ov_st = compute_reporting_and_overall_status(
                research_status=existing["research_status"],
                ingestion_status="succeeded",
                markdown_report_status=md_st,
                digest_report_status=dg_st,
            )

            new_report_path = report_path if report_path is not None else existing["report_path"]
            new_digest_path = digest_path if digest_path is not None else existing["digest_path"]
            new_reported_at = now_iso if rep_st == "succeeded" else existing["reported_at"]
            final_rep_err = None if rep_st == "succeeded" else clean_rep_err

            conn.execute(
                """
                UPDATE runs SET
                    markdown_report_status = ?,
                    digest_report_status = ?,
                    reporting_status = ?,
                    overall_status = ?,
                    status = ?,
                    report_path = ?,
                    digest_path = ?,
                    reported_at = ?,
                    report_error = ?,
                    error_message = ?,
                    finished_at = COALESCE(finished_at, ?)
                WHERE run_id = ?
                """,
                (
                    md_st,
                    dg_st,
                    rep_st,
                    ov_st,
                    ov_st,
                    new_report_path,
                    new_digest_path,
                    new_reported_at,
                    final_rep_err,
                    final_rep_err,
                    now_iso,
                    run_id,
                ),
            )
            updated = conn.execute("SELECT * FROM runs WHERE run_id = ?", (run_id,)).fetchone()
            conn.execute("COMMIT")
            return dict(updated)
        except Exception:
            conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()

    def mark_run_failed(
        self,
        run_id: str,
        research_date: str,
        started_at: str,
        error_message: str,
        partial_stats: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """
        Persists an explicit failed run state with redacted error details.
        Refuses to overwrite any run that has already completed, completed_with_warnings,
        or failed (`DuplicateRunIdError`).
        """
        rid = _clean_str(run_id)
        if not rid:
            raise ValueError("run_id is required.")
        now_iso = _utc_now_iso()
        err = sanitize_error_message(error_message)
        base = dict(partial_stats or {})

        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute("SELECT * FROM runs WHERE run_id = ?", (rid,)).fetchone()
            if existing is not None:
                ov = existing["overall_status"] or existing["status"]
                if existing["ingestion_status"] == "succeeded" or ov in ("completed", "completed_with_warnings", "failed"):
                    raise DuplicateRunIdError(
                        f"Refusing to overwrite terminal or already-ingested run '{rid}' (overall_status={ov})."
                    )
                conn.execute(
                    """
                    UPDATE runs SET
                        finished_at = ?,
                        status = 'failed',
                        ingestion_status = 'failed',
                        markdown_report_status = 'skipped',
                        digest_report_status = 'skipped',
                        reporting_status = 'skipped',
                        overall_status = 'failed',
                        ingestion_error = ?,
                        error_message = ?
                    WHERE run_id = ?
                    """,
                    (now_iso, err, err, rid),
                )
                updated = conn.execute("SELECT * FROM runs WHERE run_id = ?", (rid,)).fetchone()
                conn.execute("COMMIT")
                return dict(updated)
        except Exception:
            conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()

        base.update({
            "run_id": rid,
            "research_date": research_date,
            "started_at": started_at,
            "finished_at": now_iso,
            "status": "failed",
            "overall_status": "failed",
            "research_status": base.get("research_status", "failed"),
            "ingestion_status": base.get("ingestion_status", "not_started"),
            "markdown_report_status": "skipped",
            "digest_report_status": "skipped",
            "reporting_status": "skipped",
            "error_message": err,
        })
        self.record_run(base)
        return base

    def record_failed_run_once(
        self,
        run_id: str,
        error_message: str,
        *,
        research_date: Optional[str] = None,
        started_at: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Safely records a pre-ingestion failed run in `runs` ONLY (never touches prospects/sources/history).
          - If `run_id` already has `ingestion_status == 'succeeded'` or `overall_status` in
            `('completed', 'completed_with_warnings')`: REFUSES without modifying it.
          - If `run_id` is already `failed`: idempotent no-op (preserves original timestamp/error).
          - If `run_id` is `running` (pre-commit): transitions it to `failed` with sanitized error.
          - If `run_id` does not exist: inserts a new `failed` row.
        """
        rid = _clean_str(run_id)
        if not rid:
            raise ValueError("run_id is required.")
        err = sanitize_error_message(error_message)
        now_iso = _utc_now_iso()
        rdate = research_date or now_iso[:10]
        s_at = started_at or now_iso

        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute(
                "SELECT run_id, status, overall_status, ingestion_status, finished_at, error_message FROM runs WHERE run_id = ?",
                (rid,),
            ).fetchone()
            if existing is not None:
                cur_ov = existing["overall_status"] or existing["status"]
                if existing["ingestion_status"] == "succeeded" or cur_ov in ("completed", "completed_with_warnings") or existing["status"] == "completed":
                    conn.execute("COMMIT")
                    return {
                        "ok": False,
                        "outcome": "refused_completed_run",
                        "run_id": rid,
                        "status": cur_ov,
                        "overall_status": cur_ov,
                        "error": "Refusing to overwrite a completed or already-ingested run with failed status.",
                    }
                if cur_ov == "failed" or existing["status"] == "failed":
                    conn.execute("COMMIT")
                    return {
                        "ok": True,
                        "outcome": "already_recorded_failed",
                        "run_id": rid,
                        "status": "failed",
                        "overall_status": "failed",
                        "finished_at": existing["finished_at"],
                        "error_message": existing["error_message"],
                    }
                conn.execute(
                    """
                    UPDATE runs SET
                        status = 'failed',
                        research_status = 'failed',
                        ingestion_status = 'not_started',
                        markdown_report_status = 'skipped',
                        digest_report_status = 'skipped',
                        reporting_status = 'skipped',
                        overall_status = 'failed',
                        finished_at = ?,
                        error_message = ?
                    WHERE run_id = ?
                    """,
                    (now_iso, err, rid),
                )
                conn.execute("COMMIT")
                return {
                    "ok": True,
                    "outcome": "marked_failed",
                    "run_id": rid,
                    "status": "failed",
                    "overall_status": "failed",
                    "finished_at": now_iso,
                    "error_message": err,
                }

            conn.execute(
                """
                INSERT INTO runs (
                    run_id, research_date, started_at, finished_at, status,
                    discovered_count, verified_count, new_count, updated_count,
                    duplicate_count, qualified_count, rejected_count,
                    candidates_discovered, candidates_inspected, duplicates_excluded,
                    review_count, pre_ingest_duplicates, in_ingest_duplicates,
                    excluded_json, rejected_json, limitations_json, report_path, error_message,
                    research_status, ingestion_status, markdown_report_status,
                    digest_report_status, reporting_status, overall_status
                ) VALUES (
                    ?, ?, ?, ?, 'failed',
                    0, 0, 0, 0,
                    0, 0, 0,
                    0, 0, 0,
                    0, 0, 0,
                    '[]', '[]', '[]', NULL, ?,
                    'failed', 'not_started', 'skipped',
                    'skipped', 'skipped', 'failed'
                )
                """,
                (rid, rdate, s_at, now_iso, err),
            )
            conn.execute("COMMIT")
            return {
                "ok": True,
                "outcome": "recorded_new_failed",
                "run_id": rid,
                "status": "failed",
                "overall_status": "failed",
                "finished_at": now_iso,
                "error_message": err,
            }
        except Exception:
            conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()

    def get_prospect(self, prospect_id: str) -> Optional[Dict[str, Any]]:
        conn = self._connect()
        try:
            row = conn.execute("SELECT * FROM prospects WHERE id = ?", (prospect_id,)).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def get_history(self, prospect_id: str) -> List[Dict[str, Any]]:
        conn = self._connect()
        try:
            rows = conn.execute(
                "SELECT * FROM research_history WHERE prospect_id = ? ORDER BY researched_at DESC",
                (prospect_id,),
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def get_sources(self, prospect_id: str) -> List[Dict[str, Any]]:
        conn = self._connect()
        try:
            rows = conn.execute(
                "SELECT * FROM sources WHERE prospect_id = ? ORDER BY observed_date DESC",
                (prospect_id,),
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def list_prospects(
        self,
        status: Optional[str] = None,
        min_score: int = 0,
        limit: int = 50,
        researched_on: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        conn = self._connect()
        try:
            clauses = ["total_score >= ?"]
            params: List[Any] = [min_score]
            if status:
                clauses.append("status = ?")
                params.append(status)
            if researched_on:
                clauses.append("last_researched_at = ?")
                params.append(researched_on)
            sql = f"SELECT * FROM prospects WHERE {' AND '.join(clauses)} ORDER BY total_score DESC, updated_at DESC LIMIT ?"
            params.append(limit)
            rows = conn.execute(sql, params).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def get_run(self, run_id: str) -> Optional[Dict[str, Any]]:
        conn = self._connect()
        try:
            row = conn.execute("SELECT * FROM runs WHERE run_id = ?", (run_id,)).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def list_runs(self, *, research_date: Optional[str] = None) -> List[Dict[str, Any]]:
        conn = self._connect()
        try:
            if research_date:
                rows = conn.execute(
                    "SELECT * FROM runs WHERE research_date = ? ORDER BY attempt_number ASC, started_at ASC",
                    (research_date,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM runs ORDER BY started_at DESC"
                ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def get_run_report_data(self, run_id: str) -> Dict[str, Any]:
        """
        Builds strictly run-isolated report data from `runs` + `research_history`
        (NEVER relies on `last_researched_at` alone).

        Pre-existing prospects untouched in `run_id` are excluded from created/updated lists.
        """
        conn = self._connect()
        try:
            run_row = conn.execute("SELECT * FROM runs WHERE run_id = ?", (run_id,)).fetchone()
            if not run_row:
                raise ValueError(f"Run not found: {run_id}")
            run = dict(run_row)
            try:
                limitations = json.loads(run.get("limitations_json") or "[]")
            except json.JSONDecodeError:
                limitations = []

            history_rows = conn.execute(
                "SELECT * FROM research_history WHERE run_id = ? ORDER BY researched_at ASC",
                (run_id,),
            ).fetchall()

            created_prospects: List[Dict[str, Any]] = []
            updated_prospects: List[Dict[str, Any]] = []
            duplicate_events: List[Dict[str, Any]] = []
            sources_by_prospect: Dict[str, List[Dict[str, Any]]] = {}
            seen_created: set[str] = set()
            seen_updated: set[str] = set()

            for h in history_rows:
                ev = dict(h)
                pid = ev["prospect_id"]
                ev_type = ev["event_type"]
                p_row = conn.execute("SELECT * FROM prospects WHERE id = ?", (pid,)).fetchone()
                p_dict = dict(p_row) if p_row else None

                try:
                    ev_payload = json.loads(ev.get("evidence_json") or "{}")
                except json.JSONDecodeError:
                    ev_payload = {}

                if ev_type == "created" and p_dict and pid not in seen_created:
                    seen_created.add(pid)
                    created_prospects.append(p_dict)
                elif ev_type == "updated" and p_dict and pid not in seen_updated and pid not in seen_created:
                    seen_updated.add(pid)
                    updated_prospects.append(p_dict)
                elif ev_type == "duplicate_skipped":
                    duplicate_events.append({
                        "prospect_id": pid,
                        "company_name": p_dict["company_name"] if p_dict else pid,
                        "website_url": p_dict["website_url"] if p_dict else None,
                        "summary": ev["summary"],
                        "match_reason": ev_payload.get("match_reason"),
                    })

                if ev_type in ("created", "updated"):
                    ev_urls = ev_payload.get("source_urls") or []
                    bucket = sources_by_prospect.setdefault(pid, [])
                    existing_urls = {s["url"] for s in bucket}
                    for u in ev_urls:
                        if u and u not in existing_urls:
                            existing_urls.add(u)
                            bucket.append({"url": u, "observed_date": run["research_date"]})

            created_prospects.sort(key=lambda r: (-r["total_score"], r["company_name"]))
            updated_prospects.sort(key=lambda r: (-r["total_score"], r["company_name"]))

            run_active = created_prospects + updated_prospects
            qualified_count = sum(1 for p in run_active if p["status"] == "qualified")
            review_count = sum(1 for p in run_active if p["status"] == "review")

            try:
                pre_excluded = json.loads(run.get("excluded_json") or "[]")
            except json.JSONDecodeError:
                pre_excluded = []
            try:
                rejected_list = json.loads(run.get("rejected_json") or "[]")
            except json.JSONDecodeError:
                rejected_list = []

            in_ingest_dups = len(duplicate_events)
            pre_ingest_dups = max(int(run.get("pre_ingest_duplicates") or 0), len(pre_excluded))
            duplicates_excluded = pre_ingest_dups + in_ingest_dups

            all_excluded: List[Dict[str, Any]] = []
            for ex in pre_excluded:
                if isinstance(ex, dict):
                    all_excluded.append({
                        "stage": "pre_ingest",
                        "company_name": ex.get("company_name") or "Unknown",
                        "website_url": ex.get("website_url"),
                        "match_reason": ex.get("match_reason") or "pre_ingest_duplicate",
                        "summary": ex.get("summary") or "Excluded before ingestion.",
                    })
                else:
                    all_excluded.append({
                        "stage": "pre_ingest",
                        "company_name": str(ex),
                        "match_reason": "pre_ingest_duplicate",
                        "summary": "Excluded before ingestion.",
                    })
            for dup in duplicate_events:
                all_excluded.append({**dup, "stage": "in_ingest"})

            rejected_count = max(int(run.get("rejected_count") or 0), len(rejected_list))
            candidates_inspected = int(run.get("candidates_inspected") or 0) or int(run.get("discovered_count") or 0)
            candidates_discovered = int(run.get("candidates_discovered") or 0) or max(
                int(run.get("discovered_count") or 0),
                candidates_inspected + pre_ingest_dups,
            )

            ov_status = run.get("overall_status") or run.get("status") or "completed"
            run_stats = {
                "run_id": run["run_id"],
                "research_date": run["research_date"],
                "status": ov_status,
                "overall_status": ov_status,
                "research_status": run.get("research_status") or "succeeded",
                "ingestion_status": run.get("ingestion_status") or "succeeded",
                "markdown_report_status": run.get("markdown_report_status") or "not_started",
                "digest_report_status": run.get("digest_report_status") or "not_requested",
                "reporting_status": run.get("reporting_status") or "not_started",
                "error_message": run.get("error_message"),
                "ingestion_error": run.get("ingestion_error"),
                "report_error": run.get("report_error"),
                "trigger_mode": run.get("trigger_mode") or "manual",
                "attempt_number": int(run.get("attempt_number") or 0),
                "parent_run_id": run.get("parent_run_id"),
                "candidates_discovered": candidates_discovered,
                "candidates_inspected": candidates_inspected,
                "duplicates_excluded": duplicates_excluded,
                "pre_ingest_duplicates": pre_ingest_dups,
                "in_ingest_duplicates": in_ingest_dups,
                "discovered_count": run["discovered_count"],
                "verified_count": run["verified_count"],
                "new_count": len(created_prospects),
                "created_count": len(created_prospects),
                "updated_count": len(updated_prospects),
                "duplicate_count": in_ingest_dups,
                "qualified_count": qualified_count,
                "review_count": review_count,
                "rejected_count": rejected_count,
            }

            return {
                "run": run,
                "run_stats": run_stats,
                "created_prospects": created_prospects,
                "updated_prospects": updated_prospects,
                "duplicate_events": all_excluded,
                "rejected_candidates": rejected_list,
                "sources_by_prospect": sources_by_prospect,
                "limitations": limitations,
            }
        finally:
            conn.close()

    def get_stats(self) -> Dict[str, Any]:
        conn = self._connect()
        try:
            total = conn.execute("SELECT COUNT(*) FROM prospects").fetchone()[0]
            by_status = {
                r[0]: r[1]
                for r in conn.execute("SELECT status, COUNT(*) FROM prospects GROUP BY status").fetchall()
            }
            history_count = conn.execute("SELECT COUNT(*) FROM research_history").fetchone()[0]
            source_count = conn.execute("SELECT COUNT(*) FROM sources").fetchone()[0]
            runs_count = conn.execute("SELECT COUNT(*) FROM runs").fetchone()[0]
            last_run = conn.execute("SELECT * FROM runs ORDER BY started_at DESC LIMIT 1").fetchone()
            return {
                "db_path": str(self.db_path),
                "total_prospects": total,
                "by_status": by_status,
                "research_history_rows": history_count,
                "source_rows": source_count,
                "runs_count": runs_count,
                "last_run": dict(last_run) if last_run else None,
            }
        finally:
            conn.close()

    def backup(self, dest_dir: str | Path) -> Dict[str, Any]:
        """Consistent online SQLite backup using Connection.backup() + SHA-256 manifest."""
        dest = Path(dest_dir)
        dest.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%SZ")
        out_path = dest / f"{self.db_path.stem}-{stamp}.sqlite"
        src_conn = self._connect()
        dst_conn = sqlite3.connect(str(out_path))
        try:
            src_conn.backup(dst_conn)
            dst_conn.commit()
            check = dst_conn.execute("PRAGMA integrity_check").fetchone()[0]
            if check != "ok":
                raise RuntimeError(f"Backup integrity check failed: {check}")
        finally:
            dst_conn.close()
            src_conn.close()
        digest = _sha256_file(out_path)
        sha_path = Path(f"{out_path}.sha256")
        sha_path.write_text(f"{digest}  {out_path.name}\n", encoding="utf-8")
        return {"backup_path": str(out_path), "sha256": digest, "sha256_path": str(sha_path), "integrity": "ok"}

    def restore(self, backup_file: str | Path) -> Dict[str, Any]:
        """Verifies integrity of backup_file, snapshots current DB first, then restores cleanly."""
        src = Path(backup_file)
        if not src.exists():
            raise FileNotFoundError(f"Backup file not found: {src}")
        check_conn = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
        try:
            res = check_conn.execute("PRAGMA integrity_check").fetchone()[0]
            if res != "ok":
                raise RuntimeError(f"Backup integrity check failed: {res}")
        finally:
            check_conn.close()

        safety_copy = self.db_path.with_suffix(".pre-restore.bak")
        if self.db_path.exists():
            shutil.copy2(self.db_path, safety_copy)
        for suffix in ("-wal", "-shm"):
            side = Path(f"{self.db_path}{suffix}")
            if side.exists():
                side.unlink()
        shutil.copy2(src, self.db_path)
        return {"restored_from": str(src), "safety_copy": str(safety_copy) if safety_copy.exists() else None, "integrity": "ok"}
