#!/usr/bin/env python3
"""
Unit & local mock-HTTP tests for hermes/personal-os-mcp/server.py (Phase 5A).
Runs completely offline using localhost ephemeral mock server — NEVER touches production.
"""

from __future__ import annotations

import hashlib
import hmac
import importlib.util
import json
import os
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any, Dict, List

SERVER_PATH = Path(__file__).parent / "server.py"
spec = importlib.util.spec_from_file_location("pos_mcp_server", SERVER_PATH)
assert spec and spec.loader
mcp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mcp)

RESEARCH_KEY = "res_test_key_0123456789abcdef"
RESEARCH_SECRET = "res_test_hmac_secret_0123456789"
COORD_KEY = "crd_test_key_fedcba9876543210"
COORD_SECRET = "crd_test_hmac_secret_9876543210"
LEGACY_KEY = "leg_test_key_1111222233334444"
LEGACY_SECRET = "leg_test_hmac_secret_55556666"


class MockState:
    def __init__(self) -> None:
        self.requests: List[Dict[str, Any]] = []
        self.seen_nonces: set[str] = set()
        self.idem_cache: Dict[str, Dict[str, Any]] = {}


def make_handler(state: MockState):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def _handle(self, method: str) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            raw_body = self.rfile.read(length).decode("utf-8") if length > 0 else ""
            path_only = self.path.split("?", 1)[0]
            key_id = self.headers.get("X-Ayo-Key-Id")
            ts = self.headers.get("X-Ayo-Timestamp", "")
            nonce = self.headers.get("X-Ayo-Nonce", "")
            sig = self.headers.get("X-Ayo-Signature", "")
            auth = self.headers.get("Authorization", "")
            idem = self.headers.get("Idempotency-Key")

            secret = (
                RESEARCH_SECRET if key_id == "hermes_research_v1"
                else COORD_SECRET if key_id == "hermes_coordinator_v1"
                else LEGACY_SECRET
            )
            body_hash = hashlib.sha256(raw_body.encode("utf-8")).hexdigest()
            canonical = f"{method}\n{path_only}\n{ts}\n{nonce}\n{body_hash}"
            expected_sig = hmac.new(secret.encode("utf-8"), canonical.encode("utf-8"), hashlib.sha256).hexdigest()

            state.requests.append({
                "method": method,
                "path": path_only,
                "full_path": self.path,
                "key_id": key_id,
                "nonce": nonce,
                "auth": auth,
                "sig_valid": hmac.compare_digest(sig, expected_sig),
                "idem": idem,
                "body": raw_body,
            })

            if not hmac.compare_digest(sig, expected_sig):
                self._json(401, {"code": "invalid_signature", "error": "Bad HMAC"})
                return

            if nonce in state.seen_nonces:
                self._json(401, {"code": "replayed_nonce", "error": "Replay rejected"})
                return
            state.seen_nonces.add(nonce)

            if idem and idem in state.idem_cache:
                prev = state.idem_cache[idem]
                if prev["path"] != path_only or prev["body"] != raw_body:
                    self._json(409, {"code": "idempotency_key_mismatch"})
                    return
                self._json(200, {"replay": True, "ok": True})
                return

            payload = {"ok": True, "path": path_only, "keyId": key_id}
            if idem:
                state.idem_cache[idem] = {"path": path_only, "body": raw_body}
            self._json(201 if method == "POST" else 200, payload)

        def _json(self, code: int, obj: Dict[str, Any]) -> None:
            data = json.dumps(obj).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:  # noqa: N802
            self._handle("GET")

        def do_POST(self) -> None:  # noqa: N802
            self._handle("POST")

        def do_PATCH(self) -> None:  # noqa: N802
            self._handle("PATCH")

    return Handler


class TestPersonalOsMcp(unittest.TestCase):
    def setUp(self) -> None:
        self.state = MockState()
        self.server = HTTPServer(("127.0.0.1", 0), make_handler(self.state))
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self._orig_env = dict(os.environ)
        os.environ["PERSONAL_OS_BASE_URL"] = f"http://127.0.0.1:{self.port}"
        os.environ["AYO_API_KEY"] = LEGACY_KEY
        os.environ["AYO_SIGNING_SECRET"] = LEGACY_SECRET
        os.environ["HERMES_RESEARCH_KEY_ID"] = "hermes_research_v1"
        os.environ["HERMES_RESEARCH_API_KEY"] = RESEARCH_KEY
        os.environ["HERMES_RESEARCH_SIGNING_SECRET"] = RESEARCH_SECRET
        os.environ["HERMES_COORDINATOR_KEY_ID"] = "hermes_coordinator_v1"
        os.environ["HERMES_COORDINATOR_API_KEY"] = COORD_KEY
        os.environ["HERMES_COORDINATOR_SIGNING_SECRET"] = COORD_SECRET

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        os.environ.clear()
        os.environ.update(self._orig_env)

    def test_preserves_18_existing_tools_and_adds_18_agency_tools(self) -> None:
        names = [t["name"] for t in mcp.TOOLS]
        self.assertEqual(len(names), 36)
        self.assertEqual(len(set(names)), 36)
        for existing in ("list_tasks", "create_task", "list_authorized_notes", "record_workflow_run"):
            self.assertIn(existing, names)
        wf_tool = next(t for t in mcp.TOOLS if t["name"] == "record_workflow_run")
        self.assertIn("agency_lead_generation", wf_tool["inputSchema"]["properties"]["workflowKey"]["enum"])

    def test_research_identity_routing_and_hmac_signing(self) -> None:
        res = mcp._dispatch_tool("agency_create_opportunity", {
            "sourceType": "direct",
            "companyName": "Synthetic Co",
            "title": "Booking site rebuild",
            "qualification": {
                "observableNeed": 20, "buyingIntent": 18, "budgetAbility": 15,
                "decisionMakerAccess": 10, "technicalCommercialFit": 12,
            },
            "evidence": {"confidence": "medium", "evidenceSummary": "Synthetic test fixture"},
            "idempotencyKey": "idem-opp-1",
        })
        self.assertTrue(res["ok"])
        req = self.state.requests[-1]
        self.assertEqual(req["key_id"], "hermes_research_v1")
        self.assertTrue(req["sig_valid"])
        self.assertEqual(req["idem"], "idem-opp-1")
        self.assertEqual(req["path"], "/api/ayo/v1/agency/opportunities")

        # Duplicate idempotent retry regenerates a fresh nonce and replays cleanly
        res2 = mcp._dispatch_tool("agency_create_opportunity", {
            "sourceType": "direct",
            "companyName": "Synthetic Co",
            "title": "Booking site rebuild",
            "qualification": {
                "observableNeed": 20, "buyingIntent": 18, "budgetAbility": 15,
                "decisionMakerAccess": 10, "technicalCommercialFit": 12,
            },
            "evidence": {"confidence": "medium", "evidenceSummary": "Synthetic test fixture"},
            "idempotencyKey": "idem-opp-1",
        })
        self.assertTrue(res2["ok"])
        self.assertTrue(res2["data"].get("replay"))
        self.assertNotEqual(self.state.requests[-1]["nonce"], req["nonce"])

    def test_coordinator_identity_routing_for_executions_and_finance(self) -> None:
        r_rev = mcp._dispatch_tool("agency_get_revenue_summary", {"month": "2026-12"})
        self.assertTrue(r_rev["ok"])
        self.assertEqual(self.state.requests[-1]["key_id"], "hermes_coordinator_v1")
        self.assertTrue(self.state.requests[-1]["sig_valid"])

        r_sweep = mcp._dispatch_tool("agency_sweep_expired_executions", {"maxBatch": 10})
        self.assertTrue(r_sweep["ok"])
        self.assertEqual(self.state.requests[-1]["path"], "/api/ayo/v1/agency/executions/sweep-expired")
        self.assertEqual(self.state.requests[-1]["key_id"], "hermes_coordinator_v1")

    def test_fail_closed_missing_identity_config_never_falls_back_to_legacy(self) -> None:
        del os.environ["HERMES_RESEARCH_API_KEY"]
        res = mcp._dispatch_tool("agency_list_opportunities", {})
        self.assertFalse(res["ok"])
        self.assertEqual(res["error"]["code"], "missing_identity_config")
        self.assertEqual(len(self.state.requests), 0)

    def test_client_side_security_and_validation_guards(self) -> None:
        # userId override blocked
        r_uid = mcp._dispatch_tool("agency_list_opportunities", {"userId": "attacker"})
        self.assertFalse(r_uid["ok"])
        self.assertEqual(r_uid["error"]["code"], "forbidden_field")

        # Research restricted stages blocked client-side too
        r_won = mcp._dispatch_tool("agency_update_opportunity", {"opportunityId": "opp_1", "stage": "won"})
        self.assertFalse(r_won["ok"])
        self.assertEqual(r_won["error"]["code"], "research_stage_restricted")

        # Forged outbound activity blocked
        r_act = mcp._dispatch_tool("agency_create_activity", {
            "opportunityId": "opp_1", "type": "whatsapp_out", "channel": "whatsapp", "summary": "sent"
        })
        self.assertFalse(r_act["ok"])
        self.assertEqual(r_act["error"]["code"], "activity_type_forbidden")

        # Rubric total mismatch blocked
        r_rub = mcp._dispatch_tool("agency_create_opportunity", {
            "sourceType": "direct", "companyName": "A", "title": "B",
            "qualification": {
                "observableNeed": 10, "buyingIntent": 10, "budgetAbility": 10,
                "decisionMakerAccess": 5, "technicalCommercialFit": 5, "totalScore": 99,
            },
            "evidence": {"confidence": "low", "evidenceSummary": "test"},
        })
        self.assertFalse(r_rub["ok"])
        self.assertEqual(r_rub["error"]["code"], "qualification_total_mismatch")

        # Path traversal ID blocked
        r_id = mcp._dispatch_tool("agency_get_opportunity", {"opportunityId": "../admin"})
        self.assertFalse(r_id["ok"])
        self.assertEqual(r_id["error"]["code"], "validation_error")

        # Watchdog batch bound > 50 blocked
        r_batch = mcp._dispatch_tool("agency_sweep_expired_executions", {"maxBatch": 51})
        self.assertFalse(r_batch["ok"])

        # Legacy tool still works without X-Ayo-Key-Id
        r_leg = mcp._dispatch_tool("list_tasks", {"view": "today"})
        self.assertTrue(r_leg["ok"])
        self.assertIsNone(self.state.requests[-1]["key_id"])
        self.assertTrue(self.state.requests[-1]["sig_valid"])

    def test_approval_and_workflow_payload_shapes_match_strict_api_schemas(self) -> None:
        # agency.* approval routes through hermes_coordinator with exact strict API keys
        r_apr = mcp._dispatch_tool("create_approval_request", {
            "actionType": "agency.outreach.whatsapp",
            "title": "Send intro message to Acme",
            "description": "High-fit lead verified from public booking page",
            "proposedPayload": {"opportunityId": "opp_1", "contactId": "cnt_1"},
            "ttlMinutes": 720,
            "idempotencyKey": "apr-idem-1",
        })
        self.assertTrue(r_apr["ok"])
        apr_req = self.state.requests[-1]
        self.assertEqual(apr_req["key_id"], "hermes_coordinator_v1")
        apr_body = json.loads(apr_req["body"])
        self.assertEqual(
            set(apr_body.keys()),
            {"actionType", "summary", "rationale", "payload", "expiresInMinutes"},
        )

        # agency_lead_generation workflow routes through hermes_research and uses deliveryChannel (not channel)
        r_wf = mcp._dispatch_tool("record_workflow_run", {
            "workflowKey": "agency_lead_generation",
            "status": "success",
            "summary": "Found 2 qualified leads, skipped 1 duplicate.",
            "channel": "cron",
            "deliveryChannel": "whatsapp",
            "idempotencyKey": "wf-idem-1",
        })
        self.assertTrue(r_wf["ok"])
        wf_req = self.state.requests[-1]
        self.assertEqual(wf_req["key_id"], "hermes_research_v1")
        wf_body = json.loads(wf_req["body"])
        self.assertEqual(
            set(wf_body.keys()),
            {"status", "summary", "deliveryChannel"},
        )
        self.assertNotIn("channel", wf_body)


if __name__ == "__main__":
    unittest.main(verbosity=2)

