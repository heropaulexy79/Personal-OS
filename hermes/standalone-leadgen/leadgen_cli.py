#!/usr/bin/env python3
"""
Standalone Hermes Agency Lead-Generation CLI (v1.4.0 — zero third-party deps).

Decoupled from Personal OS, Firebase, Vercel, and MCP.
NEVER sends emails, WhatsApp messages, or form submissions.

Exit codes:
  0 — Completed cleanly (`overall_status == 'completed'`).
  1 — Atomic database batch ingestion failure (`ingestion_status == 'failed'`, 0 prospect writes).
  2 — Pre-ingestion research/input gate or personal-exclusion configuration error (0 prospect writes).
  3 — Invalid report/mark-failed target state.
  4 — Duplicate run ID or unauthorized/invalid retry attempt (0 DB writes).
  5 — Database ingestion SUCCEEDED, but Markdown or local-digest report write failed
      (`overall_status == 'completed_with_warnings'`; recover via `report --run-id <RUN_ID>`).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from db import (  # noqa: E402
    DAILY_RETRY_ID_RE,
    DAILY_RUN_ID_RE,
    DEFAULT_EXCLUSIONS_PATH,
    DuplicateRunIdError,
    LeadStore,
    RetryNotAuthorizedError,
    RetryPreconditionError,
)
from exclusions import ExclusionConfigError  # noqa: E402
from reporting import (  # noqa: E402
    render_daily_report,
    render_whatsapp_summary,
    write_daily_report,
    write_local_digest,
)
from scoring import (  # noqa: E402
    extract_batch_metadata,
    sanitize_error_message,
    validate_research_batch_ready,
)

DEFAULT_DB = HERE / "data" / "agency_leads.sqlite"
DEFAULT_REPORTS = HERE / "reports"
DEFAULT_BACKUPS = HERE / "backups"

EXIT_OK = 0
EXIT_INGEST_DB_FAILED = 1
EXIT_PRE_INGEST_OR_CONFIG_FAILED = 2
EXIT_INVALID_TARGET_STATE = 3
EXIT_DUPLICATE_OR_RETRY_REFUSED = 4
EXIT_INGEST_OK_REPORT_FAILED = 5


def _today_wat() -> str:
    # Africa/Lagos is fixed UTC+1 (no DST)
    return (datetime.now(timezone.utc) + timedelta(hours=1)).strftime("%Y-%m-%d")


def _compute_adhoc_run_id(research_date: str, seed_text: str) -> str:
    nonce = uuid.uuid4().hex[:8]
    digest = hashlib.sha256(f"{research_date}\n{seed_text}".encode("utf-8")).hexdigest()[:10]
    return f"run_{research_date}_{digest}_{nonce}"


def _make_store(args: argparse.Namespace) -> LeadStore:
    excl = getattr(args, "exclusions_config", None)
    return LeadStore(args.db, exclusions_path=excl)


def cmd_init(args: argparse.Namespace) -> int:
    store = _make_store(args)
    print(json.dumps({"ok": True, "stats": store.get_stats()}, indent=2))
    return EXIT_OK


def cmd_status(args: argparse.Namespace) -> int:
    store = _make_store(args)
    print(json.dumps(store.get_stats(), indent=2))
    return EXIT_OK


def cmd_check_dup(args: argparse.Namespace) -> int:
    store = _make_store(args)
    try:
        excl_hit = store.check_exclusion({
            "company_name": args.company,
            "website_url": args.website,
            "location": args.location,
            "external_ref": args.external_ref,
        })
    except ExclusionConfigError as exc:
        err = sanitize_error_message(f"{exc.code}: {exc.detail}")
        print(json.dumps({"ok": False, "error": err, "code": exc.code}), file=sys.stderr)
        return EXIT_PRE_INGEST_OR_CONFIG_FAILED

    if excl_hit is not None:
        print(json.dumps({
            "duplicate": False,
            "excluded": True,
            "exclusion": {
                "rule_id": excl_hit.rule_id,
                "category": excl_hit.category,
                "matched_field": excl_hit.matched_field,
                "reason": excl_hit.redacted_reason(),
            },
        }, indent=2))
        return EXIT_OK

    dup = store.find_duplicate(
        company_name=args.company,
        website_url=args.website,
        location=args.location,
        external_ref=args.external_ref,
    )
    if dup is None:
        print(json.dumps({"duplicate": False, "excluded": False}))
    else:
        row, reason = dup
        print(json.dumps({
            "duplicate": True,
            "excluded": False,
            "match_reason": reason,
            "prospect_id": row["id"],
            "company_name": row["company_name"],
            "website_url": row["website_url"],
            "status": row["status"],
            "total_score": row["total_score"],
            "last_researched_at": row["last_researched_at"],
        }, indent=2))
    return EXIT_OK


def _generate_reports_for_committed_run(
    store: LeadStore,
    *,
    run_id: str,
    report_dir: str | Path,
    write_markdown: bool = True,
    write_digest: bool = False,
    digest_dir: Optional[str | Path] = None,
) -> Dict[str, Any]:
    """
    Reconstructs and writes requested local report artifacts strictly from
    committed SQLite state, recording Markdown and digest statuses independently.
    NEVER mutates `prospects`, `sources`, `research_history`, or `ingestion_status`.
    """
    run_data = store.get_run_report_data(run_id)
    run_row = run_data["run"]
    research_date = run_row["research_date"]

    md_status: Optional[str] = None
    md_path: Optional[str] = None
    dg_status: Optional[str] = None
    dg_path: Optional[str] = None
    errors: List[str] = []

    render_stats = {
        **run_data["run_stats"],
        "status": "completed",
        "overall_status": "completed",
        "research_status": "succeeded",
        "ingestion_status": "succeeded",
        "reporting_status": "succeeded",
    }

    if write_markdown:
        try:
            report_md = render_daily_report(
                research_date,
                render_stats,
                run_data["created_prospects"],
                run_data["sources_by_prospect"],
                run_data["limitations"],
                run_id=run_id,
                updated_prospects=run_data["updated_prospects"],
                duplicate_events=run_data["duplicate_events"],
                rejected_candidates=run_data["rejected_candidates"],
            )
            out_md = write_daily_report(
                report_dir,
                research_date,
                report_md,
                run_id=run_id,
                avoid_overwrite=True,
            )
            md_status = "succeeded"
            md_path = str(out_md)
        except Exception as exc:
            md_status = "failed"
            errors.append(f"markdown_report_failed: {sanitize_error_message(exc)}")

    if write_digest:
        target_dg_dir = digest_dir if digest_dir is not None else report_dir
        try:
            effective_rep_path = md_path or run_row.get("report_path")
            dg_text = render_whatsapp_summary(
                research_date,
                render_stats,
                run_data["created_prospects"],
                run_data["limitations"],
                run_id=run_id,
                report_path=effective_rep_path,
                updated_prospects=run_data["updated_prospects"],
            )
            out_dg = write_local_digest(
                target_dg_dir,
                research_date,
                dg_text,
                run_id=run_id,
                avoid_overwrite=True,
            )
            dg_status = "succeeded"
            dg_path = str(out_dg)
        except Exception as exc:
            dg_status = "failed"
            errors.append(f"digest_report_failed: {sanitize_error_message(exc)}")

    combined_err = "; ".join(errors) if errors else None
    updated_run = store.finalize_run_reporting(
        run_id,
        markdown_status=md_status,
        report_path=md_path,
        digest_status=dg_status,
        digest_path=dg_path,
        report_error=combined_err,
    )
    return {
        "updated_run": updated_run,
        "run_data": run_data,
        "report_error": combined_err,
    }


def cmd_ingest(args: argparse.Namespace) -> int:
    # 1. Enforce strict mutual exclusion between scheduled execution and retry mechanisms
    if args.scheduled_daily and args.authorize_retry:
        print(
            json.dumps({
                "ok": False,
                "error": "Scheduled daily mode (--scheduled-daily) cannot invoke --authorize-retry.",
            }),
            file=sys.stderr,
        )
        return EXIT_DUPLICATE_OR_RETRY_REFUSED

    if args.scheduled_daily and args.run_id:
        print(
            json.dumps({
                "ok": False,
                "error": "Cannot combine --scheduled-daily with explicit --run-id.",
            }),
            file=sys.stderr,
        )
        return EXIT_DUPLICATE_OR_RETRY_REFUSED

    if args.authorize_retry and args.run_id:
        print(
            json.dumps({
                "ok": False,
                "error": "Retry run IDs are allocated sequentially; do not pass --run-id with --authorize-retry.",
            }),
            file=sys.stderr,
        )
        return EXIT_DUPLICATE_OR_RETRY_REFUSED

    if args.run_id and DAILY_RETRY_ID_RE.match(args.run_id.strip()):
        print(
            json.dumps({
                "ok": False,
                "error": "Retry run IDs require --authorize-retry and cannot be supplied directly via --run-id.",
            }),
            file=sys.stderr,
        )
        return EXIT_DUPLICATE_OR_RETRY_REFUSED

    research_date = args.date or _today_wat()
    if args.run_id:
        m_daily = DAILY_RUN_ID_RE.match(args.run_id.strip())
        if m_daily and args.date and m_daily.group(1) != research_date:
            print(
                json.dumps({
                    "ok": False,
                    "error": f"--run-id '{args.run_id}' date does not match --date '{research_date}'.",
                }),
                file=sys.stderr,
            )
            return EXIT_DUPLICATE_OR_RETRY_REFUSED
        if m_daily and not args.date:
            research_date = m_daily.group(1)

    started_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    store = _make_store(args)
    request_digest = bool(getattr(args, "write_local_digest", False))

    # 2. Atomically claim the run ID BEFORE any mutation so duplicate IDs or
    #    invalid retries NEVER overwrite existing completed or failed runs.
    try:
        if args.authorize_retry:
            claimed = store.claim_authorized_retry_run(
                research_date,
                authorize_retry=True,
                started_at=started_at,
                request_digest=request_digest,
                parent_run_id=args.parent_run_id,
                research_status="pending",
            )
        else:
            if args.scheduled_daily:
                target_run_id = f"run_daily_{research_date}"
                trigger_mode = "scheduled"
            elif args.run_id:
                target_run_id = args.run_id.strip()
                trigger_mode = "scheduled" if DAILY_RUN_ID_RE.match(target_run_id) else "manual"
            else:
                target_run_id = _compute_adhoc_run_id(research_date, str(args.input))
                trigger_mode = "manual"

            claimed = store.claim_run(
                target_run_id,
                research_date,
                started_at=started_at,
                trigger_mode=trigger_mode,
                request_digest=request_digest,
                research_status="pending",
            )
    except (DuplicateRunIdError, RetryNotAuthorizedError, RetryPreconditionError) as exc:
        err = sanitize_error_message(exc)
        print(json.dumps({"ok": False, "error": err, "error_type": type(exc).__name__}), file=sys.stderr)
        return EXIT_DUPLICATE_OR_RETRY_REFUSED

    run_id = claimed["run_id"]

    # 3. Validate input JSON and research-completion gate (research_status stage)
    try:
        raw_text = Path(args.input).read_text(encoding="utf-8")
        raw = json.loads(raw_text)
    except Exception as exc:
        err = sanitize_error_message(f"Invalid input JSON: {exc}")
        failed_run = store._transition_claimed_run_research_failed(run_id, err)
        print(
            json.dumps({
                "ok": False,
                "run_id": run_id,
                "status": "failed",
                "overall_status": failed_run["overall_status"],
                "research_status": failed_run["research_status"],
                "ingestion_status": failed_run["ingestion_status"],
                "reporting_status": failed_run["reporting_status"],
                "error": err,
            }),
            file=sys.stderr,
        )
        return EXIT_PRE_INGEST_OR_CONFIG_FAILED

    try:
        candidates, limitations = validate_research_batch_ready(
            raw, require_flag=bool(args.require_research_complete)
        )
        meta = extract_batch_metadata(raw)
    except ValueError as exc:
        err = sanitize_error_message(str(exc))
        failed_run = store._transition_claimed_run_research_failed(run_id, err)
        print(
            json.dumps({
                "ok": False,
                "run_id": run_id,
                "status": "failed",
                "overall_status": failed_run["overall_status"],
                "research_status": failed_run["research_status"],
                "ingestion_status": failed_run["ingestion_status"],
                "reporting_status": failed_run["reporting_status"],
                "error": err,
            }),
            file=sys.stderr,
        )
        return EXIT_PRE_INGEST_OR_CONFIG_FAILED

    # 4. Execute single atomic database batch ingestion (decoupled from reporting!)
    try:
        batch_out = store.ingest_batch(
            run_id=run_id,
            research_date=research_date,
            candidates=candidates,
            min_qualified_score=args.min_qualified_score,
            candidates_discovered=meta["candidates_discovered"],
            candidates_inspected=meta["candidates_inspected"],
            excluded_duplicates=meta["excluded_duplicates"],
            rejected_candidates=meta["rejected_candidates"],
            limitations=limitations,
            request_digest=request_digest,
        )
    except ExclusionConfigError as exc:
        err = sanitize_error_message(f"{exc.code}: {exc.detail}")
        failed_run = store.get_run(run_id) or {}
        print(
            json.dumps({
                "ok": False,
                "run_id": run_id,
                "status": "failed",
                "overall_status": failed_run.get("overall_status", "failed"),
                "research_status": failed_run.get("research_status", "succeeded"),
                "ingestion_status": failed_run.get("ingestion_status", "failed"),
                "reporting_status": failed_run.get("reporting_status", "skipped"),
                "code": exc.code,
                "error": err,
            }),
            file=sys.stderr,
        )
        return EXIT_PRE_INGEST_OR_CONFIG_FAILED
    except Exception as exc:
        err = sanitize_error_message(exc)
        failed_run = store.get_run(run_id) or {}
        print(
            json.dumps({
                "ok": False,
                "run_id": run_id,
                "status": "failed",
                "overall_status": failed_run.get("overall_status", "failed"),
                "research_status": failed_run.get("research_status", "succeeded"),
                "ingestion_status": failed_run.get("ingestion_status", "failed"),
                "reporting_status": failed_run.get("reporting_status", "skipped"),
                "error": err,
            }),
            file=sys.stderr,
        )
        return EXIT_INGEST_DB_FAILED

    # 5. Database ingestion has COMMITTED (`ingestion_status == 'succeeded'`).
    #    Generate Markdown and (if requested) local digest independently.
    digest_dir = getattr(args, "digest_dir", None) or args.report_dir
    rep_res = _generate_reports_for_committed_run(
        store,
        run_id=run_id,
        report_dir=args.report_dir,
        write_markdown=True,
        write_digest=request_digest,
        digest_dir=digest_dir,
    )
    final_run = rep_res["updated_run"]

    if final_run["overall_status"] == "completed":
        print(json.dumps({"ok": True, "run": final_run, "results": batch_out["results"]}, indent=2))
        return EXIT_OK

    # Ingestion succeeded, reporting failed or partially failed -> never report ingestion failure!
    payload = {
        "ok": False,
        "ingestion_ok": True,
        "reporting_ok": False,
        "run_id": run_id,
        "ingestion_status": final_run["ingestion_status"],
        "reporting_status": final_run["reporting_status"],
        "markdown_report_status": final_run["markdown_report_status"],
        "digest_report_status": final_run["digest_report_status"],
        "overall_status": final_run["overall_status"],
        "report_error": final_run["report_error"],
        "recovery_command": f"python3 leadgen_cli.py --db {args.db} report --run-id {run_id}",
        "run": final_run,
        "results": batch_out["results"],
    }
    print(json.dumps(payload, indent=2))
    return EXIT_INGEST_OK_REPORT_FAILED


def cmd_report(args: argparse.Namespace) -> int:
    store = _make_store(args)
    fmt = getattr(args, "format", "markdown")
    write_digest_flag = bool(getattr(args, "write_local_digest", False))

    if args.run_id:
        run_row = store.get_run(args.run_id)
        if run_row is None:
            print(json.dumps({"ok": False, "error": f"Run not found: {args.run_id}"}), file=sys.stderr)
            return EXIT_INVALID_TARGET_STATE

        ing_status = run_row.get("ingestion_status")
        if ing_status != "succeeded" and run_row.get("status") != "completed":
            print(
                json.dumps({
                    "ok": False,
                    "run_id": args.run_id,
                    "ingestion_status": ing_status,
                    "overall_status": run_row.get("overall_status") or run_row.get("status"),
                    "error": "Cannot reconstruct report for a run whose database ingestion did not succeed.",
                }),
                file=sys.stderr,
            )
            return EXIT_INVALID_TARGET_STATE

        # Read-only stdout preview for `--format whatsapp` when disk write is not requested
        if fmt == "whatsapp" and not write_digest_flag:
            run_data = store.get_run_report_data(args.run_id)
            research_date = run_data["run"]["research_date"]
            text = render_whatsapp_summary(
                research_date,
                run_data["run_stats"],
                run_data["created_prospects"],
                run_data["limitations"],
                run_id=args.run_id,
                report_path=run_data["run"].get("report_path"),
                updated_prospects=run_data["updated_prospects"],
            )
            print(text)
            return EXIT_OK

        # Report-only recovery / reconstruction from committed SQLite data (0 prospect writes)
        need_markdown = (fmt == "markdown")
        need_digest = write_digest_flag or (fmt == "whatsapp" and write_digest_flag) or (
            run_row.get("digest_report_status") == "failed"
        )
        digest_dir = getattr(args, "digest_dir", None) or args.report_dir

        rep_res = _generate_reports_for_committed_run(
            store,
            run_id=args.run_id,
            report_dir=args.report_dir,
            write_markdown=need_markdown,
            write_digest=need_digest,
            digest_dir=digest_dir,
        )
        updated = rep_res["updated_run"]
        run_stats = rep_res["run_data"]["run_stats"]

        out_payload = {
            "ok": updated["overall_status"] == "completed",
            "run_id": args.run_id,
            "report_path": updated["report_path"],
            "digest_path": updated["digest_path"],
            "ingestion_status": updated["ingestion_status"],
            "markdown_report_status": updated["markdown_report_status"],
            "digest_report_status": updated["digest_report_status"],
            "reporting_status": updated["reporting_status"],
            "overall_status": updated["overall_status"],
            "report_error": updated["report_error"],
            "new_count": run_stats["new_count"],
            "updated_count": run_stats["updated_count"],
            "duplicate_count": run_stats["duplicates_excluded"],
        }
        print(json.dumps(out_payload, indent=2))
        return EXIT_OK if updated["overall_status"] == "completed" else EXIT_INGEST_OK_REPORT_FAILED

    research_date = args.date or _today_wat()
    prospects = store.list_prospects(researched_on=research_date, limit=25)
    sources_map = {p["id"]: store.get_sources(p["id"]) for p in prospects}
    run_stats = {
        "status": "completed",
        "overall_status": "completed",
        "candidates_discovered": len(prospects),
        "candidates_inspected": len(prospects),
        "duplicates_excluded": 0,
        "pre_ingest_duplicates": 0,
        "in_ingest_duplicates": 0,
        "discovered_count": len(prospects),
        "verified_count": sum(1 for p in prospects if p["verified_facts_json"] != "[]"),
        "new_count": 0,
        "created_count": 0,
        "updated_count": 0,
        "duplicate_count": 0,
        "qualified_count": sum(1 for p in prospects if p["status"] == "qualified"),
        "review_count": sum(1 for p in prospects if p["status"] == "review"),
        "rejected_count": 0,
    }
    if fmt == "whatsapp":
        print(render_whatsapp_summary(
            research_date,
            run_stats,
            prospects,
            ["Snapshot by date (use --run-id for strict run isolation)."],
        ))
        return EXIT_OK
    md = render_daily_report(
        research_date,
        run_stats,
        prospects,
        sources_map,
        ["Regenerated from existing SQLite snapshot by date (use --run-id for strict run isolation)."],
    )
    out = write_daily_report(args.report_dir, research_date, md, avoid_overwrite=True)
    print(json.dumps({"ok": True, "report_path": str(out), "prospect_count": len(prospects)}, indent=2))
    return EXIT_OK


def cmd_list(args: argparse.Namespace) -> int:
    store = _make_store(args)
    rows = store.list_prospects(status=args.status, min_score=args.min_score, limit=args.limit)
    compact = [
        {
            "id": r["id"],
            "company_name": r["company_name"],
            "website_url": r["website_url"],
            "location": r["location"],
            "status": r["status"],
            "total_score": r["total_score"],
            "evidence_confidence": r["evidence_confidence"],
            "do_not_contact": bool(r["do_not_contact"]),
            "last_researched_at": r["last_researched_at"],
        }
        for r in rows
    ]
    print(json.dumps({"count": len(compact), "prospects": compact}, indent=2))
    return EXIT_OK


def cmd_mark_failed(args: argparse.Namespace) -> int:
    store = _make_store(args)
    research_date = args.date or _today_wat()
    res = store.record_failed_run_once(
        run_id=args.run_id,
        error_message=args.error,
        research_date=research_date,
    )
    stream = sys.stdout if res["ok"] else sys.stderr
    print(json.dumps(res, indent=2), file=stream)
    return EXIT_OK if res["ok"] else EXIT_INVALID_TARGET_STATE


def cmd_backup(args: argparse.Namespace) -> int:
    store = _make_store(args)
    print(json.dumps(store.backup(args.dest), indent=2))
    return EXIT_OK


def cmd_restore(args: argparse.Namespace) -> int:
    if args.confirm_restore != "YES":
        print(json.dumps({"ok": False, "error": "Refusing restore without --confirm-restore=YES"}), file=sys.stderr)
        return EXIT_INGEST_DB_FAILED
    store = _make_store(args)
    print(json.dumps(store.restore(args.backup), indent=2))
    return EXIT_OK


def build_parser() -> argparse.ArgumentParser:
    default_excl = os.environ.get("LEADGEN_EXCLUSIONS_CONFIG") or str(DEFAULT_EXCLUSIONS_PATH)
    p = argparse.ArgumentParser(description="Standalone Hermes Agency Lead-Generation CLI (v1.4.0)")
    p.add_argument("--db", default=str(DEFAULT_DB), help="Path to SQLite database")
    p.add_argument(
        "--exclusions-config",
        default=default_excl,
        help="Path to fail-closed personal_exclusions.json configuration",
    )
    sub = p.add_subparsers(dest="command", required=True)

    sub.add_parser("init").set_defaults(func=cmd_init)
    sub.add_parser("status").set_defaults(func=cmd_status)

    chk = sub.add_parser("check-duplicate")
    chk.add_argument("--company", required=True)
    chk.add_argument("--website")
    chk.add_argument("--location")
    chk.add_argument("--external-ref")
    chk.set_defaults(func=cmd_check_dup)

    ing = sub.add_parser("ingest")
    ing.add_argument("--input", required=True)
    ing.add_argument("--date")
    ing.add_argument("--run-id")
    ing.add_argument(
        "--scheduled-daily",
        action="store_true",
        help="Claim canonical scheduled run_daily_YYYY-MM-DD (incapable of invoking retry allocation)",
    )
    ing.add_argument(
        "--authorize-retry",
        action="store_true",
        help="Explicitly authorize sequential manual retry allocation (run_daily_YYYY-MM-DD_retry_NN) after a failed daily run",
    )
    ing.add_argument(
        "--parent-run-id",
        help="Optional expected latest failed run_id verification when --authorize-retry is used",
    )
    ing.add_argument("--report-dir", default=str(DEFAULT_REPORTS))
    ing.add_argument("--digest-dir", help="Optional separate output directory for local digest file")
    ing.add_argument(
        "--write-local-digest",
        action="store_true",
        help="Also write a local-only WhatsApp-formatted .txt digest file (never sent externally)",
    )
    ing.add_argument("--min-qualified-score", type=int, default=60)
    ing.add_argument("--require-research-complete", action="store_true")
    ing.set_defaults(func=cmd_ingest)

    rep = sub.add_parser("report")
    rep.add_argument("--run-id", help="Reconstruct report(s) strictly from committed SQLite data for this run_id")
    rep.add_argument("--date")
    rep.add_argument("--report-dir", default=str(DEFAULT_REPORTS))
    rep.add_argument("--digest-dir", help="Optional separate output directory for local digest file")
    rep.add_argument("--format", choices=("markdown", "whatsapp"), default="markdown")
    rep.add_argument(
        "--write-local-digest",
        action="store_true",
        help="Write local-only WhatsApp-formatted .txt digest file to disk alongside reconstruction",
    )
    rep.set_defaults(func=cmd_report)

    lst = sub.add_parser("list")
    lst.add_argument("--status")
    lst.add_argument("--min-score", type=int, default=0)
    lst.add_argument("--limit", type=int, default=50)
    lst.set_defaults(func=cmd_list)

    mf = sub.add_parser("mark-failed", help="Record a pre-ingestion or runtime failure safely (never overwrites completed runs)")
    mf.add_argument("--run-id", required=True)
    mf.add_argument("--error", required=True)
    mf.add_argument("--date")
    mf.set_defaults(func=cmd_mark_failed)

    bkp = sub.add_parser("backup")
    bkp.add_argument("--dest", default=str(DEFAULT_BACKUPS))
    bkp.set_defaults(func=cmd_backup)

    rst = sub.add_parser("restore")
    rst.add_argument("--backup", required=True)
    rst.add_argument("--confirm-restore", default="")
    rst.set_defaults(func=cmd_restore)
    return p


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
