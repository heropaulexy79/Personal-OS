#!/usr/bin/env python3
"""
PERSONAL OS MCP Server v2.0.0 (stdio JSON-RPC 2.0) for Ayo (Hermes Agent).

Zero third-party dependencies — runs on Python 3.12+ / 3.14 stdlib.
Supports:
  - All 18 existing Personal OS tools (backward-compatible legacy env vars).
  - 18 scoped Agency CRM tools routed strictly through dedicated service identities:
      * hermes_research    -> opportunities, contacts, activities
      * hermes_coordinator -> proposals, finance read, executions/watchdog
  - Canonical HMAC-SHA256 signing, replay-safe nonces, X-Ayo-Key-Id,
    and Idempotency-Key headers on every mutating request.

PRODUCTION SAFETY:
  - Agency CRM tools FAIL CLOSED if their dedicated identity env vars are missing.
    They never silently fall back to the legacy Personal OS key.
  - Zero credentials or secrets are logged or returned in error payloads.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any, Dict, List, Optional, Tuple

SERVER_NAME = "personal-os-mcp"
SERVER_VERSION = "2.0.0"
DEFAULT_TIMEOUT_SECONDS = 25

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


def _clean_env(name: str) -> str:
    val = os.environ.get(name, "").strip()
    if len(val) >= 2 and ((val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")):
        val = val[1:-1].strip()
    return val


def _load_config(identity_profile: str = "legacy") -> Tuple[str, str, str, Optional[str]]:
    """
    Returns (base_url, api_key, signing_secret, key_id).
    `identity_profile` is one of: "legacy", "hermes_research", "hermes_coordinator".
    Agency profiles FAIL CLOSED if their dedicated credentials are unset.
    """
    base_url = _clean_env("PERSONAL_OS_BASE_URL").rstrip("/")
    missing: List[str] = []
    if not base_url:
        missing.append("PERSONAL_OS_BASE_URL")

    if identity_profile == "hermes_research":
        key_id = _clean_env("HERMES_RESEARCH_KEY_ID")
        api_key = _clean_env("HERMES_RESEARCH_API_KEY")
        signing_secret = _clean_env("HERMES_RESEARCH_SIGNING_SECRET")
        if not key_id:
            missing.append("HERMES_RESEARCH_KEY_ID")
        if not api_key:
            missing.append("HERMES_RESEARCH_API_KEY")
        if not signing_secret:
            missing.append("HERMES_RESEARCH_SIGNING_SECRET")
        if missing:
            raise RuntimeError(
                f"missing_identity_config: missing {', '.join(missing)} for hermes_research"
            )
        return base_url, api_key, signing_secret, key_id

    if identity_profile == "hermes_coordinator":
        key_id = _clean_env("HERMES_COORDINATOR_KEY_ID")
        api_key = _clean_env("HERMES_COORDINATOR_API_KEY")
        signing_secret = _clean_env("HERMES_COORDINATOR_SIGNING_SECRET")
        if not key_id:
            missing.append("HERMES_COORDINATOR_KEY_ID")
        if not api_key:
            missing.append("HERMES_COORDINATOR_API_KEY")
        if not signing_secret:
            missing.append("HERMES_COORDINATOR_SIGNING_SECRET")
        if missing:
            raise RuntimeError(
                f"missing_identity_config: missing {', '.join(missing)} for hermes_coordinator"
            )
        return base_url, api_key, signing_secret, key_id

    # Legacy Personal OS tools (backward compatible)
    api_key = _clean_env("AYO_API_KEY")
    signing_secret = _clean_env("AYO_SIGNING_SECRET")
    key_id = _clean_env("AYO_KEY_ID") or None
    if not api_key:
        missing.append("AYO_API_KEY")
    if not signing_secret:
        missing.append("AYO_SIGNING_SECRET")
    if missing:
        raise RuntimeError(f"Missing required environment variable(s): {', '.join(missing)}")
    return base_url, api_key, signing_secret, key_id


def _sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _sign_request(
    method: str,
    pathname: str,
    raw_body: str,
    signing_secret: str,
    timestamp: Optional[str] = None,
    nonce: Optional[str] = None,
) -> Tuple[str, str, str]:
    ts = timestamp or str(int(time.time()))
    nc = nonce or uuid.uuid4().hex  # 32 hex chars (16-128 allowed)
    canonical = f"{method.upper()}\n{pathname}\n{ts}\n{nc}\n{_sha256_hex(raw_body)}"
    sig = hmac.new(
        signing_secret.encode("utf-8"),
        canonical.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return ts, nc, sig


def _api_request(
    method: str,
    pathname: str,
    query: Optional[Dict[str, Any]] = None,
    body: Optional[Dict[str, Any]] = None,
    idempotency_key: Optional[str] = None,
    channel: str = "hermes",
    identity_profile: str = "legacy",
) -> Dict[str, Any]:
    try:
        base_url, api_key, signing_secret, key_id = _load_config(identity_profile)
    except RuntimeError as exc:
        code = "missing_identity_config" if str(exc).startswith("missing_identity_config") else "config_error"
        return {"ok": False, "status": 0, "error": {"code": code, "message": str(exc)}}

    method_upper = method.upper()

    # Build query string (excluded from canonical pathname per verify-ayo.ts)
    qs = ""
    if query:
        filtered = {k: str(v) for k, v in query.items() if v is not None and str(v).strip() != ""}
        if filtered:
            qs = "?" + urllib.parse.urlencode(filtered)

    url = f"{base_url}{pathname}{qs}"
    raw_body = json.dumps(body, separators=(",", ":"), ensure_ascii=False) if body is not None else ""

    ts, nonce, sig = _sign_request(method_upper, pathname, raw_body, signing_secret)

    headers = {
        "Authorization": f"Bearer {api_key}",
        "X-Ayo-Timestamp": ts,
        "X-Ayo-Nonce": nonce,
        "X-Ayo-Signature": sig,
        "X-Ayo-Channel": channel or "hermes",
        "Accept": "application/json",
        "User-Agent": f"{SERVER_NAME}/{SERVER_VERSION}",
    }
    if key_id:
        headers["X-Ayo-Key-Id"] = key_id
    if body is not None:
        headers["Content-Type"] = "application/json"
    if method_upper in ("POST", "PATCH"):
        headers["Idempotency-Key"] = (idempotency_key or f"ayo-{uuid.uuid4().hex}")[:128]

    data_bytes = raw_body.encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data_bytes, headers=headers, method=method_upper)

    try:
        with urllib.request.urlopen(req, timeout=DEFAULT_TIMEOUT_SECONDS) as resp:
            status = resp.status
            text = resp.read().decode("utf-8", errors="replace")
            try:
                parsed = json.loads(text) if text else {}
            except json.JSONDecodeError:
                parsed = {"raw": text[:2000]}
            return {"ok": True, "status": status, "data": parsed}
    except urllib.error.HTTPError as e:
        err_text = ""
        try:
            err_text = e.read().decode("utf-8", errors="replace")
            err_parsed = json.loads(err_text) if err_text else {}
        except Exception:
            err_parsed = {"message": err_text[:500]}
        return {"ok": False, "status": e.code, "error": err_parsed}
    except urllib.error.URLError as e:
        return {"ok": False, "status": 0, "error": {"code": "network_error", "message": str(e.reason)}}
    except Exception as e:
        return {"ok": False, "status": 0, "error": {"code": "client_error", "message": str(e)}}


def _clean_dict(d: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in d.items() if v is not None}


def _val_err(message: str, code: str = "validation_error") -> Dict[str, Any]:
    return {"ok": False, "status": 400, "error": {"code": code, "message": message}}


def _require_non_empty_id(value: Any, field: str) -> Tuple[Optional[str], Optional[Dict[str, Any]]]:
    s = str(value or "").strip()
    if not s or len(s) > 128 or "/" in s:
        return None, _val_err(f"{field} must be a non-empty identifier (<= 128 chars, no slashes).")
    return urllib.parse.quote(s, safe=""), None


def _validate_rubric(q: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(q, dict):
        return _val_err("qualification must be an object with the 5 rubric fields.")
    bounds = {
        "observableNeed": 25,
        "buyingIntent": 25,
        "budgetAbility": 20,
        "decisionMakerAccess": 15,
        "technicalCommercialFit": 15,
    }
    total = 0
    for field, mx in bounds.items():
        v = q.get(field)
        if not isinstance(v, int) or isinstance(v, bool) or v < 0 or v > mx:
            return _val_err(f"qualification.{field} must be an integer between 0 and {mx}.")
        total += v
    if "totalScore" in q and q["totalScore"] is not None and q["totalScore"] != total:
        return _val_err(f"qualification.totalScore mismatch: expected {total}.", "qualification_total_mismatch")
    return None


def _validate_evidence(ev: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(ev, dict):
        return _val_err("evidence must be an object with confidence and evidenceSummary.")
    if ev.get("confidence") not in ("low", "medium", "high"):
        return _val_err("evidence.confidence must be one of low, medium, high.")
    if not str(ev.get("evidenceSummary") or "").strip():
        return _val_err("evidence.evidenceSummary is required.")
    return None


def _validate_date(value: Any, field: str) -> Optional[Dict[str, Any]]:
    if value is not None and not DATE_RE.match(str(value).strip()):
        return _val_err(f"{field} must be YYYY-MM-DD.")
    return None


def _validate_month(value: Any, field: str) -> Optional[Dict[str, Any]]:
    if value is not None and not MONTH_RE.match(str(value).strip()):
        return _val_err(f"{field} must be YYYY-MM.")
    return None


def _reject_user_id_override(args: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    if "userId" in args:
        return _val_err("userId cannot be supplied by MCP callers; ownership is server-pinned.", "forbidden_field")
    return None


TOOLS: List[Dict[str, Any]] = [
    # =========================================================================
    # Existing 18 Personal OS Tools (Preserved Verbatim)
    # =========================================================================
    {
        "name": "list_tasks",
        "description": "List tasks from PERSONAL OS with optional view (today, overdue, upcoming, all) and filters.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "view": {"type": "string", "enum": ["today", "overdue", "upcoming", "all"], "default": "today"},
                "status": {"type": "string", "enum": ["todo", "in_progress", "done", "deferred"]},
                "priority": {"type": "string", "enum": ["low", "medium", "high", "urgent"]},
                "goalId": {"type": "string"},
                "category": {"type": "string"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100, "default": 50},
            },
        },
    },
    {
        "name": "create_task",
        "description": "Create a new task in PERSONAL OS (idempotent). Dates must be YYYY-MM-DD in Africa/Lagos timezone.",
        "inputSchema": {
            "type": "object",
            "required": ["title"],
            "properties": {
                "title": {"type": "string"},
                "description": {"type": "string"},
                "notes": {"type": "string"},
                "priority": {"type": "string", "enum": ["low", "medium", "high", "urgent"]},
                "status": {"type": "string", "enum": ["todo", "in_progress", "deferred"]},
                "dueDate": {"type": "string", "description": "YYYY-MM-DD"},
                "scheduledDate": {"type": "string", "description": "YYYY-MM-DD"},
                "estimatedMinutes": {"type": "integer", "minimum": 5, "maximum": 480},
                "category": {"type": "string"},
                "goalId": {"type": "string"},
                "projectId": {"type": "string"},
                "recurrence": {"type": "string", "enum": ["none", "daily", "weekdays", "weekly", "monthly"]},
                "isTopPriority": {"type": "boolean"},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
    {
        "name": "get_task",
        "description": "Retrieve a single task by ID from PERSONAL OS.",
        "inputSchema": {
            "type": "object",
            "required": ["taskId"],
            "properties": {"taskId": {"type": "string"}},
        },
    },
    {
        "name": "update_task",
        "description": "Partially update a task in PERSONAL OS (only provided fields change).",
        "inputSchema": {
            "type": "object",
            "required": ["taskId"],
            "properties": {
                "taskId": {"type": "string"},
                "title": {"type": "string"},
                "description": {"type": ["string", "null"]},
                "notes": {"type": ["string", "null"]},
                "status": {"type": "string", "enum": ["todo", "in_progress", "done", "deferred"]},
                "priority": {"type": "string", "enum": ["low", "medium", "high", "urgent"]},
                "dueDate": {"type": ["string", "null"], "description": "YYYY-MM-DD or null"},
                "scheduledDate": {"type": ["string", "null"], "description": "YYYY-MM-DD or null"},
                "estimatedMinutes": {"type": "integer", "minimum": 5, "maximum": 480},
                "category": {"type": "string"},
                "isTopPriority": {"type": "boolean"},
            },
        },
    },
    {
        "name": "complete_task",
        "description": "Mark a task as done in PERSONAL OS (automatically spawns next occurrence for recurring tasks).",
        "inputSchema": {
            "type": "object",
            "required": ["taskId"],
            "properties": {
                "taskId": {"type": "string"},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
    {
        "name": "list_goals",
        "description": "List goals with progress, milestones, and linked projects/tasks from PERSONAL OS.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "status": {"type": "string", "enum": ["active", "completed", "paused", "archived"]},
                "category": {"type": "string"},
            },
        },
    },
    {
        "name": "list_authorized_notes",
        "description": "List ONLY user-authorized (ayoReadable=true) journal notes from PERSONAL OS. Private entries are never accessible.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "from": {"type": "string", "description": "YYYY-MM-DD"},
                "to": {"type": "string", "description": "YYYY-MM-DD"},
                "type": {"type": "string", "enum": ["reflection", "note", "lesson", "idea"]},
                "query": {"type": "string"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 50, "default": 20},
            },
        },
    },
    {
        "name": "list_commitments",
        "description": "List promises/commitments tracked in PERSONAL OS.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "status": {"type": "string", "enum": ["open", "kept", "renegotiated", "missed", "cancelled"]},
                "dueBefore": {"type": "string", "description": "YYYY-MM-DD"},
                "dueAfter": {"type": "string", "description": "YYYY-MM-DD"},
                "promisedTo": {"type": "string"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100, "default": 50},
            },
        },
    },
    {
        "name": "create_commitment",
        "description": "Record a new commitment/promise in PERSONAL OS.",
        "inputSchema": {
            "type": "object",
            "required": ["title", "promisedTo"],
            "properties": {
                "title": {"type": "string"},
                "description": {"type": "string"},
                "promisedTo": {"type": "string"},
                "channel": {"type": "string", "enum": ["web", "telegram", "whatsapp", "email", "meeting", "other"]},
                "dueDate": {"type": "string", "description": "YYYY-MM-DD"},
                "linkedTaskId": {"type": "string"},
                "linkedGoalId": {"type": "string"},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
    {
        "name": "update_commitment",
        "description": "Update an existing commitment (e.g., mark kept, renegotiated, missed, or change dueDate).",
        "inputSchema": {
            "type": "object",
            "required": ["commitmentId"],
            "properties": {
                "commitmentId": {"type": "string"},
                "title": {"type": "string"},
                "description": {"type": ["string", "null"]},
                "promisedTo": {"type": "string"},
                "dueDate": {"type": ["string", "null"]},
                "status": {"type": "string", "enum": ["open", "kept", "renegotiated", "missed", "cancelled"]},
            },
        },
    },
    {
        "name": "get_executive_summary",
        "description": "Compute real executive analytics from PERSONAL OS for today, 7d, 30d, or custom range.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "period": {"type": "string", "enum": ["today", "7d", "30d", "custom"], "default": "7d"},
                "from": {"type": "string", "description": "YYYY-MM-DD (required if period=custom)"},
                "to": {"type": "string", "description": "YYYY-MM-DD (required if period=custom)"},
            },
        },
    },
    {
        "name": "get_daily_briefing",
        "description": "Retrieve the stored daily executive briefing for a date (defaults to today in Africa/Lagos).",
        "inputSchema": {
            "type": "object",
            "properties": {"date": {"type": "string", "description": "YYYY-MM-DD"}},
        },
    },
    {
        "name": "generate_daily_briefing",
        "description": "Generate and store a daily executive briefing in PERSONAL OS (idempotent).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "date": {"type": "string", "description": "YYYY-MM-DD"},
                "customSummary": {"type": "string"},
                "deliveredVia": {"type": "array", "items": {"type": "string", "enum": ["telegram", "whatsapp", "web"]}},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
    {
        "name": "list_weekly_reviews",
        "description": "List stored weekly executive reviews from PERSONAL OS.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "weekEnd": {"type": "string", "description": "YYYY-MM-DD"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 52, "default": 12},
            },
        },
    },
    {
        "name": "generate_weekly_review",
        "description": "Generate and store a 7-day weekly executive review in PERSONAL OS.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "weekEnd": {"type": "string", "description": "YYYY-MM-DD"},
                "summary": {"type": "string"},
                "accomplishments": {"type": "array", "items": {"type": "string"}},
                "areasNeedingAttention": {"type": "array", "items": {"type": "string"}},
                "nextWeekAdjustments": {"type": "array", "items": {"type": "string"}},
                "accountabilityNotes": {"type": "string"},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
    {
        "name": "list_approvals",
        "description": "List approval requests in PERSONAL OS (e.g., pending, approved, rejected).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "status": {"type": "string", "enum": ["pending", "approved", "rejected", "expired", "executed"]},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100, "default": 50},
            },
        },
    },
    {
        "name": "create_approval_request",
        "description": "Create a human-in-the-loop approval request in PERSONAL OS before executing a sensitive or destructive action.",
        "inputSchema": {
            "type": "object",
            "required": ["actionType"],
            "properties": {
                "actionType": {"type": "string"},
                "summary": {"type": "string", "description": "Short summary (3-280 chars). Alias: title."},
                "rationale": {"type": "string", "description": "Why approval is requested (3-1000 chars). Alias: description."},
                "payload": {"type": "object", "description": "Exact payload bound to approvalHash. Alias: proposedPayload."},
                "expiresInMinutes": {"type": "integer", "minimum": 5, "maximum": 10080, "default": 1440},
                "title": {"type": "string", "description": "Deprecated alias for summary."},
                "description": {"type": "string", "description": "Deprecated alias for rationale."},
                "proposedPayload": {"type": "object", "description": "Deprecated alias for payload."},
                "ttlMinutes": {"type": "integer", "minimum": 5, "maximum": 10080, "description": "Deprecated alias for expiresInMinutes."},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
    {
        "name": "record_workflow_run",
        "description": "Record the execution status of a scheduled Ayo executive workflow in PERSONAL OS.",
        "inputSchema": {
            "type": "object",
            "required": ["workflowKey", "status", "summary"],
            "properties": {
                "workflowKey": {
                    "type": "string",
                    "enum": [
                        "daily_briefing",
                        "evening_checkin",
                        "weekly_executive_review",
                        "overdue_commitment_watchdog",
                        "agency_lead_generation",
                    ],
                },
                "status": {"type": "string", "enum": ["success", "failed", "skipped"]},
                "summary": {"type": "string", "minLength": 1, "maxLength": 400},
                "deliveryChannel": {"type": "string", "enum": ["telegram", "whatsapp", "web"]},
                "runId": {"type": "string"},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
    # =========================================================================
    # Phase 5A: Agency CRM Research Tools (identity: hermes_research)
    # =========================================================================
    {
        "name": "agency_list_opportunities",
        "description": "List Agency CRM opportunities (dedupe check before creating new prospects). Identity: hermes_research.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "stage": {"type": "string"},
                "sourceType": {"type": "string", "enum": ["direct", "freelance", "referral"]},
                "search": {"type": "string"},
                "archived": {"type": "boolean"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100, "default": 50},
            },
        },
    },
    {
        "name": "agency_get_opportunity",
        "description": "Get a single Agency CRM opportunity by ID. Identity: hermes_research.",
        "inputSchema": {
            "type": "object",
            "required": ["opportunityId"],
            "properties": {"opportunityId": {"type": "string"}},
        },
    },
    {
        "name": "agency_create_opportunity",
        "description": "Create a researched Agency CRM opportunity (lead/qualified only, idempotent). Identity: hermes_research.",
        "inputSchema": {
            "type": "object",
            "required": ["sourceType", "companyName", "title", "qualification", "evidence"],
            "properties": {
                "sourceType": {"type": "string", "enum": ["direct", "freelance", "referral"]},
                "sourcePlatform": {"type": "string"},
                "externalRef": {"type": "string"},
                "companyName": {"type": "string"},
                "title": {"type": "string"},
                "stage": {"type": "string", "enum": ["lead", "qualified"]},
                "qualification": {"type": "object"},
                "evidence": {"type": "object"},
                "nextFollowUpDate": {"type": "string"},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
    {
        "name": "agency_update_opportunity",
        "description": "Update permitted fields on an Agency CRM opportunity (cannot mark won/contacted). Identity: hermes_research.",
        "inputSchema": {
            "type": "object",
            "required": ["opportunityId"],
            "properties": {
                "opportunityId": {"type": "string"},
                "expectedVersion": {"type": "integer", "minimum": 1},
                "stage": {"type": "string", "enum": ["lead", "qualified", "disqualified", "paused"]},
                "qualification": {"type": "object"},
                "evidence": {"type": "object"},
                "nextFollowUpDate": {"type": ["string", "null"]},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
    {
        "name": "agency_list_contacts",
        "description": "List Agency CRM contacts (check duplicates and doNotContact status). Identity: hermes_research.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "search": {"type": "string"},
                "isDecisionMaker": {"type": "boolean"},
                "opportunityId": {"type": "string"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100, "default": 50},
            },
        },
    },
    {
        "name": "agency_create_contact",
        "description": "Create an Agency CRM contact (doNotContact defaults safely; never fabricate contact details). Identity: hermes_research.",
        "inputSchema": {
            "type": "object",
            "required": ["fullName"],
            "properties": {
                "fullName": {"type": "string"},
                "companyName": {"type": "string"},
                "roleTitle": {"type": "string"},
                "isDecisionMaker": {"type": "boolean"},
                "email": {"type": "string"},
                "phoneE164": {"type": "string"},
                "whatsappJid": {"type": "string"},
                "linkedinUrl": {"type": "string"},
                "preferredChannel": {"type": "string", "enum": ["whatsapp", "email", "phone", "linkedin", "meeting"]},
                "doNotContact": {"type": "boolean"},
                "doNotContactReason": {"type": "string"},
                "opportunityIds": {"type": "array", "items": {"type": "string"}},
                "notes": {"type": "string"},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
    {
        "name": "agency_update_contact",
        "description": "Update an Agency CRM contact (cannot clear doNotContact=true). Identity: hermes_research.",
        "inputSchema": {
            "type": "object",
            "required": ["contactId"],
            "properties": {
                "contactId": {"type": "string"},
                "expectedVersion": {"type": "integer", "minimum": 1},
                "fullName": {"type": "string"},
                "companyName": {"type": ["string", "null"]},
                "roleTitle": {"type": ["string", "null"]},
                "isDecisionMaker": {"type": "boolean"},
                "email": {"type": ["string", "null"]},
                "phoneE164": {"type": ["string", "null"]},
                "whatsappJid": {"type": ["string", "null"]},
                "linkedinUrl": {"type": ["string", "null"]},
                "preferredChannel": {"type": ["string", "null"]},
                "doNotContact": {"type": "boolean"},
                "doNotContactReason": {"type": ["string", "null"]},
                "notes": {"type": ["string", "null"]},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
    {
        "name": "agency_list_activities",
        "description": "List Agency CRM activities for an opportunity or contact. Identity: hermes_research.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "opportunityId": {"type": "string"},
                "contactId": {"type": "string"},
                "type": {"type": "string"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100, "default": 50},
            },
        },
    },
    {
        "name": "agency_create_activity",
        "description": "Log a research/inbound activity (requires opportunityId or contactId; cannot forge outbound/financial events). Identity: hermes_research.",
        "inputSchema": {
            "type": "object",
            "required": ["type", "channel", "summary"],
            "properties": {
                "opportunityId": {"type": "string"},
                "contactId": {"type": "string"},
                "type": {"type": "string", "enum": ["research_signal", "qualification_update", "whatsapp_in", "email_in", "call", "meeting", "note"]},
                "direction": {"type": "string", "enum": ["inbound", "internal"]},
                "channel": {"type": "string", "enum": ["whatsapp", "email", "marketplace", "phone", "linkedin", "meeting", "web", "system"]},
                "summary": {"type": "string"},
                "externalMessageId": {"type": "string"},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
    # =========================================================================
    # Phase 5A: Agency CRM Coordinator Tools (identity: hermes_coordinator)
    # =========================================================================
    {
        "name": "agency_list_proposals",
        "description": "List Agency CRM proposals. Identity: hermes_coordinator.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "opportunityId": {"type": "string"},
                "status": {"type": "string"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100, "default": 50},
            },
        },
    },
    {
        "name": "agency_create_proposal_draft",
        "description": "Create a proposal draft (supersedes prior draft/negotiating versions; cannot send or accept). Identity: hermes_coordinator.",
        "inputSchema": {
            "type": "object",
            "required": ["opportunityId", "title", "scopeSummary", "amountMinor", "fxSnapshot"],
            "properties": {
                "opportunityId": {"type": "string"},
                "docType": {"type": "string", "enum": ["proposal", "contract", "sow"]},
                "title": {"type": "string"},
                "scopeSummary": {"type": "string"},
                "amountMinor": {"type": "integer", "minimum": 1},
                "fxSnapshot": {"type": "object"},
                "validUntil": {"type": "string"},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
    {
        "name": "agency_get_revenue_summary",
        "description": "Read-only cash-basis WAT revenue summary vs target. Identity: hermes_coordinator.",
        "inputSchema": {
            "type": "object",
            "properties": {"month": {"type": "string", "description": "YYYY-MM"}},
        },
    },
    {
        "name": "agency_list_executions",
        "description": "Read-only list of approved Agency CRM executions (never mutates lease state). Identity: hermes_coordinator.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "status": {"type": "string"},
                "opportunityId": {"type": "string"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100, "default": 50},
            },
        },
    },
    {
        "name": "agency_claim_execution",
        "description": "Claim a pending_execution record and receive a fenced leaseId + fencingToken. Identity: hermes_coordinator.",
        "inputSchema": {
            "type": "object",
            "required": ["executionId"],
            "properties": {
                "executionId": {"type": "string"},
                "leaseOwner": {"type": "string"},
                "leaseSeconds": {"type": "integer", "minimum": 30, "maximum": 600, "default": 120},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
    {
        "name": "agency_retry_claim_execution",
        "description": "Retry-claim a failed_retryable execution (unknown_outcome is ALWAYS rejected server-side). Identity: hermes_coordinator.",
        "inputSchema": {
            "type": "object",
            "required": ["executionId"],
            "properties": {
                "executionId": {"type": "string"},
                "leaseOwner": {"type": "string"},
                "leaseSeconds": {"type": "integer", "minimum": 30, "maximum": 600, "default": 120},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
    {
        "name": "agency_report_execution",
        "description": "Submit a fenced worker outcome report (requires leaseId and fencingToken). Identity: hermes_coordinator.",
        "inputSchema": {
            "type": "object",
            "required": ["executionId", "leaseId", "fencingToken", "outcome"],
            "properties": {
                "executionId": {"type": "string"},
                "leaseId": {"type": "string"},
                "fencingToken": {"type": "integer", "minimum": 1},
                "outcome": {"type": "string", "enum": ["succeeded", "failed_retryable", "failed_terminal"]},
                "providerReceiptId": {"type": "string"},
                "errorCode": {"type": "string"},
                "errorMessage": {"type": "string"},
                "retryAfterSeconds": {"type": "integer", "minimum": 30, "maximum": 86400},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
    {
        "name": "agency_record_late_receipt",
        "description": "Submit a late provider receipt after lease expiry for owner reconciliation (never changes status). Identity: hermes_coordinator.",
        "inputSchema": {
            "type": "object",
            "required": ["executionId", "providerReceiptId", "fencingToken"],
            "properties": {
                "executionId": {"type": "string"},
                "providerReceiptId": {"type": "string"},
                "fencingToken": {"type": "integer", "minimum": 1},
                "notes": {"type": "string"},
            },
        },
    },
    {
        "name": "agency_sweep_expired_executions",
        "description": "Bounded watchdog POST that moves expired executing leases to unknown_outcome. Identity: hermes_coordinator.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "maxBatch": {"type": "integer", "minimum": 1, "maximum": 50, "default": 25},
                "idempotencyKey": {"type": "string"},
            },
        },
    },
]


def _dispatch_tool(name: str, args: Dict[str, Any]) -> Dict[str, Any]:
    args = args or {}

    # Reject userId overrides globally on all Agency CRM tools
    if name.startswith("agency_"):
        err = _reject_user_id_override(args)
        if err:
            return err

    # ---------- Existing 18 Personal OS Tools ----------
    if name == "list_tasks":
        return _api_request("GET", "/api/ayo/v1/tasks", query=_clean_dict({
            "view": args.get("view"), "status": args.get("status"), "priority": args.get("priority"),
            "goalId": args.get("goalId"), "category": args.get("category"), "limit": args.get("limit"),
        }))
    if name == "create_task":
        idem = args.get("idempotencyKey")
        body = _clean_dict({k: v for k, v in args.items() if k != "idempotencyKey"})
        return _api_request("POST", "/api/ayo/v1/tasks", body=body, idempotency_key=idem)
    if name == "get_task":
        tid, err = _require_non_empty_id(args.get("taskId"), "taskId")
        return err or _api_request("GET", f"/api/ayo/v1/tasks/{tid}")
    if name == "update_task":
        tid, err = _require_non_empty_id(args.get("taskId"), "taskId")
        return err or _api_request("PATCH", f"/api/ayo/v1/tasks/{tid}", body={k: v for k, v in args.items() if k != "taskId"})
    if name == "complete_task":
        tid, err = _require_non_empty_id(args.get("taskId"), "taskId")
        return err or _api_request("POST", f"/api/ayo/v1/tasks/{tid}/complete", body={}, idempotency_key=args.get("idempotencyKey"))
    if name == "list_goals":
        return _api_request("GET", "/api/ayo/v1/goals", query=_clean_dict({"status": args.get("status"), "category": args.get("category")}))
    if name == "list_authorized_notes":
        return _api_request("GET", "/api/ayo/v1/notes", query=_clean_dict({
            "from": args.get("from"), "to": args.get("to"), "type": args.get("type"),
            "query": args.get("query"), "limit": args.get("limit"),
        }))
    if name == "list_commitments":
        return _api_request("GET", "/api/ayo/v1/commitments", query=_clean_dict({
            "status": args.get("status"), "dueBefore": args.get("dueBefore"),
            "dueAfter": args.get("dueAfter"), "promisedTo": args.get("promisedTo"), "limit": args.get("limit"),
        }))
    if name == "create_commitment":
        idem = args.get("idempotencyKey")
        return _api_request("POST", "/api/ayo/v1/commitments", body=_clean_dict({k: v for k, v in args.items() if k != "idempotencyKey"}), idempotency_key=idem)
    if name == "update_commitment":
        cid, err = _require_non_empty_id(args.get("commitmentId"), "commitmentId")
        return err or _api_request("PATCH", f"/api/ayo/v1/commitments/{cid}", body={k: v for k, v in args.items() if k != "commitmentId"})
    if name == "get_executive_summary":
        return _api_request("GET", "/api/ayo/v1/executive/summary", query=_clean_dict({
            "period": args.get("period", "7d"), "from": args.get("from"), "to": args.get("to"),
        }))
    if name == "get_daily_briefing":
        return _api_request("GET", "/api/ayo/v1/briefings/daily", query=_clean_dict({"date": args.get("date")}))
    if name == "generate_daily_briefing":
        idem = args.get("idempotencyKey")
        body = _clean_dict({k: v for k, v in args.items() if k != "idempotencyKey"})
        if idem:
            body["idempotencyKey"] = idem
        return _api_request("POST", "/api/ayo/v1/briefings/daily", body=body, idempotency_key=idem)
    if name == "list_weekly_reviews":
        return _api_request("GET", "/api/ayo/v1/reviews/weekly", query=_clean_dict({"weekEnd": args.get("weekEnd"), "limit": args.get("limit")}))
    if name == "generate_weekly_review":
        idem = args.get("idempotencyKey")
        return _api_request("POST", "/api/ayo/v1/reviews/weekly", body=_clean_dict({k: v for k, v in args.items() if k != "idempotencyKey"}), idempotency_key=idem)
    if name == "list_approvals":
        return _api_request("GET", "/api/ayo/v1/approvals", query=_clean_dict({"status": args.get("status"), "limit": args.get("limit")}))
    if name == "create_approval_request":
        action_type = str(args.get("actionType") or "").strip()
        summary = str(args.get("summary") or args.get("title") or "").strip()
        rationale = str(args.get("rationale") or args.get("description") or "").strip()
        payload = args.get("payload") if args.get("payload") is not None else args.get("proposedPayload")
        expires = args.get("expiresInMinutes") if args.get("expiresInMinutes") is not None else args.get("ttlMinutes")
        if not action_type or len(summary) < 3 or len(rationale) < 3 or not isinstance(payload, dict):
            return _val_err("actionType, summary (min 3 chars), rationale (min 3 chars), and payload object are required.")
        idem = args.get("idempotencyKey")
        body = _clean_dict({
            "actionType": action_type,
            "summary": summary[:280],
            "rationale": rationale[:1000],
            "payload": payload,
            "expiresInMinutes": expires,
        })
        identity = "hermes_coordinator" if action_type.startswith("agency.") else "legacy"
        return _api_request("POST", "/api/ayo/v1/approvals", body=body, idempotency_key=idem, identity_profile=identity)
    if name == "record_workflow_run":
        raw_wkey = str(args.get("workflowKey") or "").strip()
        wkey, err = _require_non_empty_id(raw_wkey, "workflowKey")
        if err:
            return err
        summary = str(args.get("summary") or "").strip()
        if not summary:
            return _val_err("summary is required for record_workflow_run.")
        delivery = args.get("deliveryChannel")
        if not delivery and args.get("channel") in ("telegram", "whatsapp", "web"):
            delivery = args.get("channel")
        header_channel = "cron" if args.get("channel") == "cron" else "hermes"
        idem = args.get("idempotencyKey")
        body = _clean_dict({
            "status": args.get("status"),
            "summary": summary[:400],
            "runId": args.get("runId"),
            "deliveryChannel": delivery,
        })
        identity = "hermes_research" if raw_wkey == "agency_lead_generation" else "legacy"
        return _api_request(
            "POST",
            f"/api/ayo/v1/workflows/{wkey}/runs",
            body=body,
            idempotency_key=idem,
            channel=header_channel,
            identity_profile=identity,
        )

    # ---------- Phase 5A: Agency CRM Research Tools (hermes_research) ----------
    if name == "agency_list_opportunities":
        return _api_request(
            "GET", "/api/ayo/v1/agency/opportunities",
            query=_clean_dict({
                "stage": args.get("stage"), "sourceType": args.get("sourceType"),
                "search": args.get("search"),
                "archived": str(args["archived"]).lower() if isinstance(args.get("archived"), bool) else None,
                "limit": args.get("limit"),
            }),
            identity_profile="hermes_research",
        )

    if name == "agency_get_opportunity":
        oid, err = _require_non_empty_id(args.get("opportunityId"), "opportunityId")
        return err or _api_request("GET", f"/api/ayo/v1/agency/opportunities/{oid}", identity_profile="hermes_research")

    if name == "agency_create_opportunity":
        if not str(args.get("companyName") or "").strip() or not str(args.get("title") or "").strip():
            return _val_err("companyName and title are required.")
        if args.get("sourceType") not in ("direct", "freelance", "referral"):
            return _val_err("sourceType must be direct, freelance, or referral.")
        if args.get("stage") not in (None, "lead", "qualified"):
            return _val_err("hermes_research may only create opportunities in lead or qualified stage.", "invalid_initial_stage")
        err = _validate_rubric(args.get("qualification")) or _validate_evidence(args.get("evidence")) or _validate_date(args.get("nextFollowUpDate"), "nextFollowUpDate")
        if err:
            return err
        idem = args.get("idempotencyKey")
        body = _clean_dict({k: v for k, v in args.items() if k != "idempotencyKey"})
        return _api_request("POST", "/api/ayo/v1/agency/opportunities", body=body, idempotency_key=idem, identity_profile="hermes_research")

    if name == "agency_update_opportunity":
        oid, err = _require_non_empty_id(args.get("opportunityId"), "opportunityId")
        if err:
            return err
        if args.get("stage") is not None and args.get("stage") not in ("lead", "qualified", "disqualified", "paused"):
            return _val_err("hermes_research may only transition opportunities to lead, qualified, disqualified, or paused.", "research_stage_restricted")
        if args.get("qualification") is not None:
            q_err = _validate_rubric(args.get("qualification"))
            if q_err:
                return q_err
        if args.get("evidence") is not None:
            e_err = _validate_evidence(args.get("evidence"))
            if e_err:
                return e_err
        idem = args.get("idempotencyKey")
        body = {k: v for k, v in args.items() if k not in ("opportunityId", "idempotencyKey")}
        if not body:
            return _val_err("At least one updatable field must be provided.")
        return _api_request("PATCH", f"/api/ayo/v1/agency/opportunities/{oid}", body=body, idempotency_key=idem, identity_profile="hermes_research")

    if name == "agency_list_contacts":
        return _api_request(
            "GET", "/api/ayo/v1/agency/contacts",
            query=_clean_dict({
                "search": args.get("search"),
                "isDecisionMaker": str(args["isDecisionMaker"]).lower() if isinstance(args.get("isDecisionMaker"), bool) else None,
                "opportunityId": args.get("opportunityId"),
                "limit": args.get("limit"),
            }),
            identity_profile="hermes_research",
        )

    if name == "agency_create_contact":
        if not str(args.get("fullName") or "").strip():
            return _val_err("fullName is required.")
        idem = args.get("idempotencyKey")
        body = _clean_dict({k: v for k, v in args.items() if k != "idempotencyKey"})
        return _api_request("POST", "/api/ayo/v1/agency/contacts", body=body, idempotency_key=idem, identity_profile="hermes_research")

    if name == "agency_update_contact":
        cid, err = _require_non_empty_id(args.get("contactId"), "contactId")
        if err:
            return err
        idem = args.get("idempotencyKey")
        body = {k: v for k, v in args.items() if k != "idempotencyKey"}
        if len(body) <= 1:
            return _val_err("At least one updatable field must be provided.")
        return _api_request("PATCH", "/api/ayo/v1/agency/contacts", body=body, idempotency_key=idem, identity_profile="hermes_research")

    if name == "agency_list_activities":
        return _api_request(
            "GET", "/api/ayo/v1/agency/activities",
            query=_clean_dict({
                "opportunityId": args.get("opportunityId"),
                "contactId": args.get("contactId"),
                "type": args.get("type"),
                "limit": args.get("limit"),
            }),
            identity_profile="hermes_research",
        )

    if name == "agency_create_activity":
        if not args.get("opportunityId") and not args.get("contactId"):
            return _val_err("Activity must reference opportunityId or contactId.", "missing_activity_target")
        allowed = {"research_signal", "qualification_update", "whatsapp_in", "email_in", "call", "meeting", "note"}
        if args.get("type") not in allowed:
            return _val_err(f"Agents may not record activity type '{args.get('type')}'.", "activity_type_forbidden")
        if not str(args.get("summary") or "").strip():
            return _val_err("summary is required.")
        idem = args.get("idempotencyKey")
        body = _clean_dict({k: v for k, v in args.items() if k != "idempotencyKey"})
        return _api_request("POST", "/api/ayo/v1/agency/activities", body=body, idempotency_key=idem, identity_profile="hermes_research")

    # ---------- Phase 5A: Agency CRM Coordinator Tools (hermes_coordinator) ----------
    if name == "agency_list_proposals":
        return _api_request(
            "GET", "/api/ayo/v1/agency/proposals",
            query=_clean_dict({
                "opportunityId": args.get("opportunityId"),
                "status": args.get("status"),
                "limit": args.get("limit"),
            }),
            identity_profile="hermes_coordinator",
        )

    if name == "agency_create_proposal_draft":
        if not str(args.get("opportunityId") or "").strip() or not str(args.get("title") or "").strip():
            return _val_err("opportunityId and title are required.")
        amt = args.get("amountMinor")
        if not isinstance(amt, int) or isinstance(amt, bool) or amt <= 0:
            return _val_err("amountMinor must be a positive integer in minor units.")
        idem = args.get("idempotencyKey")
        body = _clean_dict({k: v for k, v in args.items() if k != "idempotencyKey"})
        return _api_request("POST", "/api/ayo/v1/agency/proposals", body=body, idempotency_key=idem, identity_profile="hermes_coordinator")

    if name == "agency_get_revenue_summary":
        err = _validate_month(args.get("month"), "month")
        if err:
            return err
        return _api_request("GET", "/api/ayo/v1/agency/revenue/summary", query=_clean_dict({"month": args.get("month")}), identity_profile="hermes_coordinator")

    if name == "agency_list_executions":
        return _api_request(
            "GET", "/api/ayo/v1/agency/executions",
            query=_clean_dict({
                "status": args.get("status"),
                "opportunityId": args.get("opportunityId"),
                "limit": args.get("limit"),
            }),
            identity_profile="hermes_coordinator",
        )

    if name == "agency_claim_execution":
        eid, err = _require_non_empty_id(args.get("executionId"), "executionId")
        if err:
            return err
        idem = args.get("idempotencyKey")
        body = _clean_dict({k: v for k, v in args.items() if k not in ("executionId", "idempotencyKey")})
        return _api_request("POST", f"/api/ayo/v1/agency/executions/{eid}/claim", body=body, idempotency_key=idem, identity_profile="hermes_coordinator")

    if name == "agency_retry_claim_execution":
        eid, err = _require_non_empty_id(args.get("executionId"), "executionId")
        if err:
            return err
        idem = args.get("idempotencyKey")
        body = _clean_dict({k: v for k, v in args.items() if k not in ("executionId", "idempotencyKey")})
        return _api_request("POST", f"/api/ayo/v1/agency/executions/{eid}/retry-claim", body=body, idempotency_key=idem, identity_profile="hermes_coordinator")

    if name == "agency_report_execution":
        eid, err = _require_non_empty_id(args.get("executionId"), "executionId")
        if err:
            return err
        ft = args.get("fencingToken")
        if not isinstance(ft, int) or isinstance(ft, bool) or ft < 1:
            return _val_err("fencingToken must be an integer >= 1.")
        if not str(args.get("leaseId") or "").strip():
            return _val_err("leaseId is required.")
        if args.get("outcome") not in ("succeeded", "failed_retryable", "failed_terminal"):
            return _val_err("outcome must be succeeded, failed_retryable, or failed_terminal.")
        idem = args.get("idempotencyKey")
        body = _clean_dict({k: v for k, v in args.items() if k not in ("executionId", "idempotencyKey")})
        return _api_request("POST", f"/api/ayo/v1/agency/executions/{eid}/report", body=body, idempotency_key=idem, identity_profile="hermes_coordinator")

    if name == "agency_record_late_receipt":
        eid, err = _require_non_empty_id(args.get("executionId"), "executionId")
        if err:
            return err
        ft = args.get("fencingToken")
        if not isinstance(ft, int) or isinstance(ft, bool) or ft < 1:
            return _val_err("fencingToken must be an integer >= 1.")
        if not str(args.get("providerReceiptId") or "").strip():
            return _val_err("providerReceiptId is required.")
        body = _clean_dict({k: v for k, v in args.items() if k != "executionId"})
        return _api_request("POST", f"/api/ayo/v1/agency/executions/{eid}/late-receipt", body=body, identity_profile="hermes_coordinator")

    if name == "agency_sweep_expired_executions":
        max_batch = args.get("maxBatch", 25)
        if not isinstance(max_batch, int) or isinstance(max_batch, bool) or max_batch < 1 or max_batch > 50:
            return _val_err("maxBatch must be an integer between 1 and 50.")
        idem = args.get("idempotencyKey")
        return _api_request("POST", "/api/ayo/v1/agency/executions/sweep-expired", body={"maxBatch": max_batch}, idempotency_key=idem, channel="cron", identity_profile="hermes_coordinator")

    return {"ok": False, "status": 400, "error": {"code": "unknown_tool", "message": f"Unknown tool: {name}"}}


def _send(msg: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(msg, separators=(",", ":"), ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _handle_rpc(req: Dict[str, Any]) -> None:
    req_id = req.get("id")
    method = req.get("method")
    params = req.get("params") or {}
    if req_id is None:
        return

    if method == "initialize":
        client_proto = params.get("protocolVersion") or "2024-11-05"
        _send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": client_proto,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            },
        })
        return

    if method == "ping":
        _send({"jsonrpc": "2.0", "id": req_id, "result": {}})
        return

    if method == "tools/list":
        _send({"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}})
        return

    if method == "tools/call":
        tool_name = params.get("name", "")
        tool_args = params.get("arguments") or {}
        try:
            res = _dispatch_tool(tool_name, tool_args)
            is_error = not res.get("ok", False)
            _send({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": json.dumps(res, ensure_ascii=False)}],
                    "isError": is_error,
                },
            })
        except Exception as exc:
            _send({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": json.dumps({"ok": False, "error": str(exc)})}],
                    "isError": True,
                },
            })
        return

    _send({
        "jsonrpc": "2.0",
        "id": req_id,
        "error": {"code": -32601, "message": f"Method not found: {method}"},
    })


def main() -> int:
    for line in sys.stdin:
        s = line.strip()
        if not s:
            continue
        try:
            msg = json.loads(s)
        except json.JSONDecodeError as exc:
            sys.stderr.write(f"[{SERVER_NAME}] invalid JSON on stdin: {exc}\n")
            sys.stderr.flush()
            continue
        if isinstance(msg, dict):
            _handle_rpc(msg)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

