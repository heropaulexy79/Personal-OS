"""
Qualification scoring, URL/domain normalization, and validation helpers
for the Standalone Hermes Agency Lead-Generation Agent (zero third-party deps).
"""

from __future__ import annotations

import re
import urllib.parse
from typing import Any, Dict, List, Optional, Tuple

RUBRIC_MAX: Dict[str, int] = {
    "business_opportunity": 25,
    "digital_presence_gap": 25,
    "commercial_potential": 20,
    "evidence_of_need": 15,
    "accessibility": 15,
}

VALID_CONFIDENCE = ("low", "medium", "high")
VALID_STATUSES = ("new", "qualified", "review", "disqualified", "paused", "do_not_contact")
VALID_SOURCE_TYPES = ("direct", "freelance", "referral")

# Authoritative prospect JSON contract fields (1:1 with SQLite schema + metadata)
CANONICAL_STRING_FIELDS: Tuple[str, ...] = (
    "company_name",
    "industry",
    "website_url",
    "location",
    "source_type",
    "source_platform",
    "external_ref",
    "contact_name",
    "contact_email",
    "contact_phone",
    "contact_whatsapp",
    "contact_channel",
    "status",
    "opportunity_summary",
    "suggested_service",
    "outreach_draft",
    "evidence_confidence",
    "primary_source_url",
)
CANONICAL_LIST_FIELDS: Tuple[str, ...] = (
    "verified_facts",
    "observations",
    "unverified",
    "missing_info",
    "source_urls",
)
CANONICAL_PROSPECT_FIELDS = frozenset(
    CANONICAL_STRING_FIELDS
    + CANONICAL_LIST_FIELDS
    + ("scores", "do_not_contact")
)
COMPAT_ALIAS_FIELDS = frozenset(("sector", "http_inspections"))


def _clean_opt_str(val: Any, field: str) -> Optional[str]:
    if val is None:
        return None
    if not isinstance(val, str):
        raise ValueError(f"Field '{field}' must be a string or null, got {type(val).__name__}.")
    s = val.strip()
    return s if s else None


def normalize_and_validate_prospect_payload(payload: Any) -> Tuple[Dict[str, Any], List[str]]:
    """
    Validates and normalizes a raw prospect dict against the authoritative JSON contract.

    Rules:
      - Required: `company_name` (non-empty str) and `scores` (dict).
      - Empty/whitespace optional strings normalize deterministically to None.
      - Legacy alias `sector`: mapped to canonical `industry` with a warning when
        `industry` is absent; rejected with ValueError if both are non-empty and differ.
      - Unknown / misspelled keys are NEVER silently discarded — explicit warnings
        are returned in `contract_warnings`.
      - Wrong types on canonical fields raise ValueError.
    """
    if not isinstance(payload, dict):
        raise ValueError("Prospect payload must be a JSON object.")

    warnings: List[str] = []
    normalized: Dict[str, Any] = {}

    for key in payload:
        if key not in CANONICAL_PROSPECT_FIELDS and key not in COMPAT_ALIAS_FIELDS:
            warnings.append(f"Unknown input field '{key}' is not part of the canonical prospect contract and was ignored.")

    company_name = _clean_opt_str(payload.get("company_name"), "company_name")
    if not company_name:
        raise ValueError("company_name is required.")
    normalized["company_name"] = company_name

    scores = payload.get("scores")
    if not isinstance(scores, dict):
        raise ValueError("scores must be a dict with the 5 qualification fields.")
    normalized["scores"] = scores

    for field in CANONICAL_STRING_FIELDS:
        if field == "company_name":
            continue
        normalized[field] = _clean_opt_str(payload.get(field), field)

    # Explicit deterministic handling for legacy alias `sector` -> canonical `industry`
    sector_val = _clean_opt_str(payload.get("sector"), "sector") if "sector" in payload else None
    industry_val = normalized["industry"]
    if sector_val is not None:
        if industry_val is None:
            normalized["industry"] = sector_val
            warnings.append("Deprecated alias 'sector' mapped to canonical 'industry'.")
        elif industry_val.lower() != sector_val.lower():
            raise ValueError(
                f"Conflicting 'industry' ({industry_val!r}) and legacy alias 'sector' ({sector_val!r}); provide one canonical 'industry' value."
            )
        else:
            warnings.append("Redundant alias 'sector' matched canonical 'industry' and was ignored.")

    for field in CANONICAL_LIST_FIELDS:
        raw_list = payload.get(field)
        if raw_list is None:
            normalized[field] = []
        elif isinstance(raw_list, list):
            cleaned_items: List[str] = []
            seen = set()
            for item in raw_list:
                if not isinstance(item, str):
                    raise ValueError(f"Field '{field}' items must be strings, got {type(item).__name__}.")
                s = item.strip()
                if s and s not in seen:
                    seen.add(s)
                    cleaned_items.append(s)
            normalized[field] = cleaned_items
        else:
            raise ValueError(f"Field '{field}' must be a list of strings, got {type(raw_list).__name__}.")

    dnc_raw = payload.get("do_not_contact")
    if dnc_raw is None:
        normalized["do_not_contact"] = True  # Fail-closed default
    elif isinstance(dnc_raw, bool):
        normalized["do_not_contact"] = dnc_raw
    else:
        raise ValueError(f"Field 'do_not_contact' must be a boolean or null, got {type(dnc_raw).__name__}.")

    return normalized, warnings


def classify_prospect_status(
    *,
    requested_status: Optional[str],
    total_score: int,
    evidence_confidence: str,
    valid_source_urls: List[str],
    verified_facts: List[str],
    min_qualified_score: int = 60,
    do_not_contact: bool = True,
) -> Tuple[str, List[str]]:
    """
    Authoritative deterministic status-classification policy.

    Qualification gate (cannot be bypassed by agent-requested status="qualified"):
      - total_score >= min_qualified_score (default 60)
      - evidence_confidence in ("medium", "high")
      - >= 1 valid http(s) source URL
      - >= 1 verified fact

    Derived default:
      - Meets qualification gate -> "qualified"
      - Else total_score >= 45 -> "review"
      - Else -> "new"

    Explicit status rules:
      - "qualified": accepted ONLY if the qualification gate passes; otherwise
        downgraded to derived status with an explicit warning.
      - "review": allowed for legitimate manual-review escalation (noted if score < 45).
      - "disqualified", "paused", "do_not_contact", "new": allowed explicitly.
    """
    warnings: List[str] = []
    meets_qualified = (
        total_score >= min_qualified_score
        and evidence_confidence in ("medium", "high")
        and len(valid_source_urls) >= 1
        and len(verified_facts) >= 1
    )

    if meets_qualified:
        derived = "qualified"
    elif total_score >= 45:
        derived = "review"
    else:
        derived = "new"

    if requested_status is None:
        return derived, warnings

    if requested_status not in VALID_STATUSES:
        raise ValueError(f"status must be one of {VALID_STATUSES}.")

    if requested_status == "qualified" and not meets_qualified:
        warnings.append(
            f"Requested status 'qualified' refused: qualification gate not met "
            f"(score={total_score}/{min_qualified_score}, confidence={evidence_confidence}, "
            f"sources={len(valid_source_urls)}, verified_facts={len(verified_facts)}). "
            f"Assigned '{derived}' instead."
        )
        return derived, warnings

    if requested_status == "review" and total_score < 45:
        warnings.append(
            f"Explicit status 'review' applied despite score {total_score}/100 (<45); "
            f"prospect is NOT qualified."
        )
        return "review", warnings

    if requested_status == "do_not_contact":
        return "do_not_contact", warnings

    return requested_status, warnings

LEGAL_SUFFIX_RE = re.compile(
    r"\b(ltd|limited|plc|inc|incorporated|llc|llp|corp|corporation|co|company|nigeria|ng)\b\.?",
    re.IGNORECASE,
)
NON_ALNUM_RE = re.compile(r"[^a-z0-9\s]+")
SPACE_RE = re.compile(r"\s+")

# Basic guard against price/timeline commitments inside draft outreach text
COMMITMENT_RE = re.compile(
    r"(\$\s?\d+|₦\s?\d+|£\s?\d+|ngn\s?\d+|usd\s?\d+|guaranteed?\s+(roi|sales|results)|deliver\s+in\s+\d+\s+(day|week|hour))",
    re.IGNORECASE,
)

HTML_COMMENT_RE = re.compile(r"<!--.*?-->", re.DOTALL)
HIDDEN_TAG_BLOCK_RE = re.compile(
    r"<(script|style|noscript|template)\b[^>]*>.*?</\1>",
    re.DOTALL | re.IGNORECASE,
)
COMMENT_EVIDENCE_CLAIM_RE = re.compile(
    r"(<!--|-->|\bhtml\s+comment|\bcommented[\s-]out\b|\bhidden\s+markup\b|\bdisplay\s*:\s*none\b|\baria-hidden\b)",
    re.IGNORECASE,
)


def strip_html_comments_and_hidden_markup(html: str) -> str:
    """
    Removes HTML comments (`<!-- ... -->`) and non-visible container blocks
    (`<script>`, `<style>`, `<noscript>`, `<template>`) before extracting
    visible website text evidence.
    """
    if not html:
        return ""
    cleaned = HTML_COMMENT_RE.sub(" ", html)
    cleaned = HIDDEN_TAG_BLOCK_RE.sub(" ", cleaned)
    return cleaned


def detect_comment_or_hidden_evidence_warnings(
    verified_facts: List[str],
    observations: List[str],
) -> List[str]:
    """
    Flags claims that cite HTML comments or hidden markup so they cannot be
    mistaken for confirmed customer-facing website defects.
    """
    warnings: List[str] = []
    for label, items in (("verified_facts", verified_facts), ("observations", observations)):
        for text in items:
            if COMMENT_EVIDENCE_CLAIM_RE.search(text):
                warnings.append(
                    f"Caution ({label}): claim references HTML comment or hidden markup and must NOT be treated as a visible website defect."
                )
    return warnings


# Shared booking/social hosts that MUST NEVER be used as a unique business domain
SHARED_HOSTS: Tuple[str, ...] = (
    "cal.com",
    "calendly.com",
    "linktr.ee",
    "instagram.com",
    "facebook.com",
    "fb.com",
    "wa.me",
)

# Secret-like patterns redacted from persisted run error messages
SECRET_REDACT_RE = re.compile(
    r"(bearer\s+[A-Za-z0-9._\-]+|sk-[A-Za-z0-9_\-]{12,}|AIza[0-9A-Za-z_\-]{16,}|(api[_\-]?key|token|secret|password)\s*[=:]\s*[^\s,;]+)",
    re.IGNORECASE,
)


def sanitize_error_message(msg: Any, max_len: int = 500) -> str:
    """Redacts secret-like patterns and bounds length before persisting run failures."""
    text = str(msg or "Unknown error").strip()
    if not text:
        return "Unknown error"
    text = SECRET_REDACT_RE.sub("[REDACTED]", text)
    if len(text) > max_len:
        text = text[: max_len - 3] + "..."
    return text


def is_shared_host(url_or_domain: Optional[str]) -> bool:
    """Returns True if the hostname matches a shared booking/social host (or subdomain)."""
    dom = normalize_domain(url_or_domain)
    if not dom:
        return False
    for shared in SHARED_HOSTS:
        if dom == shared or dom.endswith("." + shared):
            return True
    return False


def normalize_unique_domain(url_or_domain: Optional[str]) -> Optional[str]:
    """
    Returns normalized hostname ONLY when suitable for global uniqueness checks.
    Shared hosts (cal.com, calendly.com, linktr.ee, instagram.com, facebook.com, etc.)
    return None so multiple distinct businesses on the same platform never collide.
    """
    dom = normalize_domain(url_or_domain)
    if not dom or is_shared_host(dom):
        return None
    return dom


def validate_research_batch_ready(
    raw_batch: Any,
    *,
    require_flag: bool = False,
) -> Tuple[List[Dict[str, Any]], List[str]]:
    """
    Enforces research-before-ingestion gate:
      - If top-level JSON explicitly sets `"research_completed": false`, always reject.
      - If `require_flag=True`, `"research_completed": true` is mandatory.
    Returns `(candidates, limitations)`.
    """
    if isinstance(raw_batch, dict):
        if raw_batch.get("research_completed") is False:
            raise ValueError(
                "research_not_complete: Cannot ingest batch while research_completed is false. Finish all HTTP inspections first."
            )
        if require_flag and raw_batch.get("research_completed") is not True:
            raise ValueError(
                "research_not_complete: Batch must set research_completed=true when --require-research-complete is enforced."
            )
        candidates = raw_batch.get("prospects", [])
        limitations = list(raw_batch.get("limitations", []))
    elif isinstance(raw_batch, list):
        if require_flag:
            raise ValueError(
                "research_not_complete: Array input cannot satisfy --require-research-complete; use {research_completed: true, prospects: [...]}."
            )
        candidates = raw_batch
        limitations = []
    else:
        raise ValueError(
            "Input JSON must be a list of prospects or {research_completed: true, prospects: [...], limitations: [...]}."
        )

    if not isinstance(candidates, list):
        raise ValueError("Batch field 'prospects' must be a list.")
    return candidates, limitations


def extract_batch_metadata(raw_batch: Any) -> Dict[str, Any]:
    """
    Extracts optional Phase 3.1 funnel metadata from a batch dict without altering
    backward compatibility for legacy list/dict inputs.
    """
    if not isinstance(raw_batch, dict):
        return {
            "candidates_discovered": None,
            "candidates_inspected": None,
            "excluded_duplicates": [],
            "rejected_candidates": [],
        }

    def _opt_nonneg_int(key: str) -> Optional[int]:
        val = raw_batch.get(key)
        if val is None:
            return None
        if isinstance(val, bool) or not isinstance(val, int) or val < 0:
            raise ValueError(f"Batch field '{key}' must be a non-negative integer.")
        return val

    excl = raw_batch.get("excluded_duplicates") or []
    rej = raw_batch.get("rejected_candidates") or []
    if not isinstance(excl, list):
        raise ValueError("Batch field 'excluded_duplicates' must be a list.")
    if not isinstance(rej, list):
        raise ValueError("Batch field 'rejected_candidates' must be a list.")

    return {
        "candidates_discovered": _opt_nonneg_int("candidates_discovered"),
        "candidates_inspected": _opt_nonneg_int("candidates_inspected"),
        "excluded_duplicates": list(excl),
        "rejected_candidates": list(rej),
    }


def is_valid_http_url(url: Any) -> bool:
    if not isinstance(url, str):
        return False
    s = url.strip()
    if not s or len(s) > 2048:
        return False
    try:
        parsed = urllib.parse.urlparse(s)
    except ValueError:
        return False
    return parsed.scheme in ("http", "https") and bool(parsed.netloc) and "." in parsed.netloc


def normalize_domain(url_or_domain: Optional[str]) -> Optional[str]:
    if not url_or_domain or not isinstance(url_or_domain, str):
        return None
    raw = url_or_domain.strip().lower()
    if not raw:
        return None
    if "://" not in raw:
        raw = "https://" + raw
    try:
        parsed = urllib.parse.urlparse(raw)
    except ValueError:
        return None
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if host.startswith("www."):
        host = host[4:]
    if not host or "." not in host:
        return None
    return host


def normalize_company_name(name: Optional[str]) -> str:
    if not name or not isinstance(name, str):
        return ""
    cleaned = name.strip().lower()
    cleaned = cleaned.replace("&", " and ")
    cleaned = LEGAL_SUFFIX_RE.sub(" ", cleaned)
    cleaned = NON_ALNUM_RE.sub(" ", cleaned)
    cleaned = SPACE_RE.sub(" ", cleaned).strip()
    return cleaned


def normalize_location(loc: Optional[str]) -> str:
    if not loc or not isinstance(loc, str):
        return ""
    cleaned = NON_ALNUM_RE.sub(" ", loc.strip().lower())
    return SPACE_RE.sub(" ", cleaned).strip()


def normalize_url_list(raw_urls: Any) -> Tuple[List[str], List[str]]:
    """Returns (valid_urls, invalid_urls) preserving order and deduplicating."""
    if not raw_urls:
        return [], []
    if isinstance(raw_urls, str):
        raw_urls = [raw_urls]
    valid: List[str] = []
    invalid: List[str] = []
    seen = set()
    for item in raw_urls:
        s = str(item or "").strip()
        if not s:
            continue
        if is_valid_http_url(s):
            if s not in seen:
                seen.add(s)
                valid.append(s)
        else:
            invalid.append(s)
    return valid, invalid


def score_and_validate_prospect(
    scores: Dict[str, Any],
    requested_confidence: str,
    valid_source_urls: List[str],
    verified_facts: List[str],
) -> Dict[str, Any]:
    """
    Validates the 100-point rubric strictly and computes evidence confidence separately.

    Safety rule:
      - If zero valid http(s) source URLs are present, confidence is ALWAYS capped at "low".
      - If only 1 valid source URL or zero verified facts exist, confidence cannot be "high".
    """
    if not isinstance(scores, dict):
        raise ValueError("scores must be a dict with the 5 qualification fields.")

    validated: Dict[str, int] = {}
    total = 0
    for field, mx in RUBRIC_MAX.items():
        val = scores.get(field)
        if not isinstance(val, int) or isinstance(val, bool) or val < 0 or val > mx:
            raise ValueError(f"scores.{field} must be an integer between 0 and {mx}.")
        validated[field] = val
        total += val

    if "total_score" in scores and scores["total_score"] is not None:
        if scores["total_score"] != total:
            raise ValueError(
                f"scores.total_score ({scores['total_score']}) does not match computed sum ({total})."
            )

    conf = (requested_confidence or "low").strip().lower()
    if conf not in VALID_CONFIDENCE:
        raise ValueError(f"evidence_confidence must be one of {VALID_CONFIDENCE}.")

    confidence_notes: List[str] = []
    if len(valid_source_urls) == 0:
        if conf != "low":
            confidence_notes.append("Confidence capped to 'low' (no valid http(s) source URL).")
        conf = "low"
    elif (len(valid_source_urls) < 2 or len(verified_facts) == 0) and conf == "high":
        conf = "medium"
        confidence_notes.append(
            "Confidence capped to 'medium' (high confidence requires >=2 valid source URLs and >=1 verified fact)."
        )

    return {
        "scores": validated,
        "total_score": total,
        "evidence_confidence": conf,
        "confidence_notes": confidence_notes,
    }


def check_outreach_draft_safe(draft: Optional[str]) -> List[str]:
    """Returns warnings if a draft outreach message mentions pricing or delivery commitments."""
    if not draft or not draft.strip():
        return []
    warnings: List[str] = []
    if COMMITMENT_RE.search(draft):
        warnings.append(
            "Outreach draft appears to mention pricing, guarantees, or delivery timelines; owner must edit before sending."
        )
    return warnings

