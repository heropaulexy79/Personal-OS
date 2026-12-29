"""
Daily & run-specific Markdown and local-digest report generator for Standalone
Hermes Agency Lead-Generation (v1.4.0).

Never sends emails, WhatsApp messages, or form submissions. Local artifacts only.
Remains useful even when zero qualified prospects are found.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List, Optional


def _parse_list(raw: Any) -> List[str]:
    if isinstance(raw, list):
        return [str(x) for x in raw if str(x).strip()]
    if isinstance(raw, str):
        try:
            data = json.loads(raw)
            if isinstance(data, list):
                return [str(x) for x in data if str(x).strip()]
        except json.JSONDecodeError:
            pass
    return []


def _render_prospect_block(
    idx: int,
    p: Dict[str, Any],
    srcs: List[Dict[str, Any]],
) -> List[str]:
    facts = _parse_list(p.get("verified_facts_json"))
    obs = _parse_list(p.get("observations_json"))
    unver = _parse_list(p.get("unverified_json"))
    missing = _parse_list(p.get("missing_info_json"))

    status_val = p.get("status") or "new"
    status_display = status_val if status_val == "qualified" else f"{status_val} (not qualified)"
    lines: List[str] = [
        f"### {idx}. {p['company_name']} — `{p['total_score']}/100` (`{p['evidence_confidence']}` confidence)",
        "",
        f"- **Industry:** {p.get('industry') or 'Unavailable'}",
        f"- **Website:** {p.get('website_url') or 'Not located'}",
        f"- **Location:** {p.get('location') or 'Unknown'}",
        f"- **Status:** `{status_display}` | **DNC:** `{'RESTRICTED (do not contact)' if p.get('do_not_contact', 1) else 'Cleared by owner'}`",
        f"- **Score Breakdown:** Opportunity `{p['business_opportunity_score']}/25` · Digital Gap `{p['digital_presence_gap_score']}/25` · Commercial `{p['commercial_potential_score']}/20` · Evidence `{p['evidence_of_need_score']}/15` · Accessibility `{p['accessibility_score']}/15`",
        f"- **Identified Opportunity:** {p.get('opportunity_summary') or 'None recorded'}",
        f"- **Suggested Service Offering:** {p.get('suggested_service') or 'To be confirmed in discovery'}",
        f"- **Contact Info (public only):** "
        + (
            " · ".join(
                x for x in [
                    p.get("contact_name"),
                    p.get("contact_email"),
                    p.get("contact_phone"),
                    p.get("contact_whatsapp"),
                ] if x
            ) or "None verified"
        ),
        "",
    ]

    if facts:
        lines.append("**Verified Facts:**")
        for f in facts:
            lines.append(f"- {f}")
        lines.append("")
    if obs:
        lines.append("**Reasonable Observations:**")
        for o in obs:
            lines.append(f"- {o}")
        lines.append("")
    if unver:
        lines.append("**Unverified / Caution:**")
        for u in unver:
            lines.append(f"- {u}")
        lines.append("")
    if missing:
        lines.append("**Missing Information:**")
        for m in missing:
            lines.append(f"- {m}")
        lines.append("")

    lines.append("**Sources Collected in This Run:**")
    if srcs:
        for s in srcs:
            lines.append(f"- {s['url']} (observed {s['observed_date']})")
    elif p.get("primary_source_url"):
        lines.append(f"- {p['primary_source_url']}")
    else:
        lines.append("- _No valid source URL recorded (confidence capped to low)._")
    lines.append("")

    draft = p.get("outreach_draft")
    if draft:
        lines.extend([
            "**Suggested Personalised Outreach Draft (OWNER APPROVAL REQUIRED — NOT SENT):**",
            "> " + draft.replace("\n", "\n> "),
            "",
        ])
    lines.append("---")
    lines.append("")
    return lines


def render_daily_report(
    research_date: str,
    run_stats: Dict[str, Any],
    top_prospects: List[Dict[str, Any]],
    sources_by_prospect: Dict[str, List[Dict[str, Any]]],
    limitations: List[str],
    *,
    run_id: Optional[str] = None,
    updated_prospects: Optional[List[Dict[str, Any]]] = None,
    duplicate_events: Optional[List[Dict[str, Any]]] = None,
    rejected_candidates: Optional[List[Dict[str, Any]]] = None,
) -> str:
    header_suffix = f" (Run `{run_id}`)" if run_id else ""
    overall_raw = run_stats.get("overall_status") or run_stats.get("status") or "completed"
    run_status = str(overall_raw).upper()
    created_count = run_stats.get("created_count", run_stats.get("new_count", len(top_prospects)))
    updated_count = run_stats.get("updated_count", len(updated_prospects or []))
    candidates_discovered = run_stats.get("candidates_discovered", run_stats.get("discovered_count", 0))
    candidates_inspected = run_stats.get("candidates_inspected", run_stats.get("discovered_count", 0))
    pre_dups = run_stats.get("pre_ingest_duplicates", 0)
    in_dups = run_stats.get("in_ingest_duplicates", run_stats.get("duplicate_count", 0))
    duplicates_excluded = run_stats.get("duplicates_excluded", pre_dups + in_dups)
    review_count = run_stats.get(
        "review_count",
        sum(1 for p in top_prospects + (updated_prospects or []) if p.get("status") == "review"),
    )

    lines: List[str] = [
        f"# Daily Agency Lead-Generation Report — {research_date}{header_suffix}",
        "",
        f"> **Mode:** Standalone SQLite (Personal OS decoupled) | **Run status:** `{run_status}`  ",
        "> **Outreach policy:** DRAFT ONLY — zero automated emails, WhatsApp messages, or form submissions.",
        "",
    ]

    if "ingestion_status" in run_stats or "reporting_status" in run_stats:
        res_st = run_stats.get("research_status") or "succeeded"
        ing_st = run_stats.get("ingestion_status") or "succeeded"
        rep_st = run_stats.get("reporting_status") or "succeeded"
        lines.extend([
            f"- **Pipeline Stages:** Research `{res_st}` · Ingestion `{ing_st}` · Reporting `{rep_st}` · Overall `{overall_raw}`",
            "",
        ])

    if run_status == "FAILED" and (run_stats.get("error_message") or run_stats.get("ingestion_error")):
        err_msg = run_stats.get("ingestion_error") or run_stats.get("error_message")
        lines.extend([
            "## Run Failure Details",
            "",
            f"- **Error:** `{err_msg}`",
            "- **Recovery note:** Failed run history is preserved immutably; retry only with an explicitly authorized retry run ID (`--authorize-retry`).",
            "",
        ])
    elif run_status == "COMPLETED_WITH_WARNINGS" and run_stats.get("report_error"):
        lines.extend([
            "## Reporting Warning Details",
            "",
            f"- **Warning:** `{run_stats['report_error']}`",
            "- **Recovery note:** Database ingestion succeeded and is already committed; recover missing report artifacts via `leadgen_cli.py report --run-id <RUN_ID>` without re-ingesting.",
            "",
        ])

    lines.extend([
        "## Summary Metrics (8-Stage Funnel)",
        "",
        "| Metric | Count |",
        "|---|---:|",
        f"| 1. Candidates discovered (`candidates_discovered`) | {candidates_discovered} |",
        f"| 2. Candidates inspected (`candidates_inspected`) | {candidates_inspected} |",
        f"| 3. Duplicates excluded (`duplicates_excluded`) | {duplicates_excluded} (pre-ingest: {pre_dups}, in-ingest: {in_dups}) |",
        f"| 4. New prospects created (`created_count`) | {created_count} |",
        f"| 5. Existing prospects updated (`updated_count`) | {updated_count} |",
        f"| 6. Qualified prospects (`qualified_count`) | {run_stats.get('qualified_count', 0)} |",
        f"| 7. Review prospects (`review_count`) | {review_count} |",
        f"| 8. Rejected candidates (`rejected_count`) | {run_stats.get('rejected_count', 0)} |",
        "",
    ])

    if not top_prospects:
        lines.extend([
            "## New Prospects Created in This Run",
            "",
            "_No new prospects were created in this run._",
            "",
            "**Why this is healthy:** Zero fabricated fallback prospects are generated when research yields insufficient evidence.",
            "",
        ])
    else:
        lines.extend(["## New Prospects Created in This Run (Ranked by Score)", ""])
        for idx, p in enumerate(top_prospects, start=1):
            lines.extend(_render_prospect_block(idx, p, sources_by_prospect.get(p["id"], [])))

    if updated_prospects:
        lines.extend(["## Existing Prospects Legitimately Updated in This Run", ""])
        for idx, p in enumerate(updated_prospects, start=1):
            lines.extend(_render_prospect_block(idx, p, sources_by_prospect.get(p["id"], [])))

    if duplicate_events:
        lines.extend(["## Duplicates Excluded / Skipped in This Run", ""])
        for dup in duplicate_events:
            stage = dup.get("stage") or "in_ingest"
            pid_part = f" (`{dup.get('prospect_id')}`)" if dup.get("prospect_id") else ""
            lines.append(
                f"- **{dup.get('company_name')}**{pid_part} — stage `{stage}`, matched by `{dup.get('match_reason') or 'existing_record'}`: {dup.get('summary')}"
            )
        lines.append("")

    if rejected_candidates:
        lines.extend(["## Rejected Candidates in This Run", ""])
        for rej in rejected_candidates:
            if isinstance(rej, dict):
                lines.append(
                    f"- **{rej.get('company_name') or 'Unknown'}** ({rej.get('website_url') or 'no URL'}) — {rej.get('reason') or 'rejected'}"
                )
            else:
                lines.append(f"- {rej}")
        lines.append("")

    all_run_urls: List[str] = []
    seen_u = set()
    for p in top_prospects + (updated_prospects or []):
        for s in sources_by_prospect.get(p["id"], []):
            if s["url"] not in seen_u:
                seen_u.add(s["url"])
                all_run_urls.append(s["url"])

    if all_run_urls:
        lines.extend(["## All Sources Collected in This Run", ""])
        for u in all_run_urls:
            lines.append(f"- {u}")
        lines.append("")

    lines.extend(["## Research Limitations & Notes", ""])
    if limitations:
        for item in limitations:
            lines.append(f"- {item}")
    else:
        lines.append("- None recorded for this run.")
    lines.append("")
    return "\n".join(lines)


def render_whatsapp_summary(
    research_date: str,
    run_stats: Dict[str, Any],
    top_prospects: List[Dict[str, Any]],
    limitations: List[str],
    *,
    run_id: Optional[str] = None,
    report_path: Optional[str] = None,
    updated_prospects: Optional[List[Dict[str, Any]]] = None,
    max_prospects: int = 5,
    max_chars: int = 3500,
) -> str:
    """
    Produces a concise, WhatsApp-friendly summary string as a LOCAL artifact only.
    NEVER sends messages or calls any external API.
    The Markdown report remains the authoritative record.
    """
    status = str(run_stats.get("overall_status") or run_stats.get("status") or "completed").upper()
    disc = run_stats.get("candidates_discovered", run_stats.get("discovered_count", 0))
    insp = run_stats.get("candidates_inspected", run_stats.get("discovered_count", 0))
    dups = run_stats.get("duplicates_excluded", run_stats.get("duplicate_count", 0))
    created = run_stats.get("created_count", run_stats.get("new_count", len(top_prospects)))
    updated = run_stats.get("updated_count", len(updated_prospects or []))
    qual = run_stats.get("qualified_count", 0)
    rev = run_stats.get(
        "review_count",
        sum(1 for p in top_prospects + (updated_prospects or []) if p.get("status") == "review"),
    )
    rej = run_stats.get("rejected_count", 0)

    lines: List[str] = [
        f"*Agency Lead-Gen — {research_date} ({status})*",
        f"Run: {run_id or 'snapshot'}",
        f"Report: {report_path or 'not written'}",
        f"Funnel: Disc {disc} | Insp {insp} | DupEx {dups} | New {created} | Upd {updated} | Qual {qual} | Rev {rev} | Rej {rej}",
    ]

    if status == "FAILED":
        err = str(run_stats.get("ingestion_error") or run_stats.get("error_message") or "Unknown error").strip()
        lines.append(f"FAILURE: {err}")

    ranked = sorted(
        list(top_prospects) + list(updated_prospects or []),
        key=lambda r: (-(r.get("total_score") or 0), r.get("company_name") or ""),
    )

    lines.append("")
    if not ranked:
        lines.append("Top prospects: none recorded in this run (zero fabricated fallback leads).")
    else:
        lines.append("Top prospects:")
        for idx, p in enumerate(ranked[:max_prospects], start=1):
            dnc_label = "DNC=RESTRICTED" if p.get("do_not_contact", 1) else "DNC=CLEARED"
            industry_label = p.get("industry") or "industry unavailable"
            raw_status = p.get("status") or "new"
            status_label = raw_status if raw_status == "qualified" else f"{raw_status} · not qualified"
            obs_raw = p.get("opportunity_summary")
            obs = str(obs_raw).strip() if obs_raw else "No opportunity summary recorded."
            obs = " ".join(obs.split())
            if len(obs) > 120:
                obs = obs[:117] + "..."
            lines.append(
                f"{idx}. {p.get('company_name') or 'Unknown'} ({industry_label}) — "
                f"{p.get('total_score', 0)}/100 | {p.get('evidence_confidence', 'low')} | "
                f"{status_label} | {dnc_label}"
            )
            lines.append(f"   {obs}")

    if limitations:
        lines.append("")
        lines.append("Notes:")
        for lim in limitations[:3]:
            txt = " ".join(str(lim).split())
            if len(txt) > 140:
                txt = txt[:137] + "..."
            lines.append(f"- {txt}")

    lines.append("")
    lines.append("DRAFT ONLY — NO OUTREACH SENT.")
    out = "\n".join(lines)
    if len(out) > max_chars:
        out = out[: max_chars - 30].rstrip() + "\n... [truncated; see report]"
    return out


def _run_file_suffix(research_date: str, run_id: str) -> str:
    cleaned = run_id
    for prefix in (f"run_daily_{research_date}_", f"run_{research_date}_"):
        if cleaned.startswith(prefix):
            cleaned = cleaned[len(prefix):]
            break
    if cleaned == f"run_daily_{research_date}":
        cleaned = "daily"
    return cleaned[:24] or "run"


def write_daily_report(
    report_dir: str | Path,
    research_date: str,
    content: str,
    *,
    run_id: Optional[str] = None,
    avoid_overwrite: bool = True,
) -> Path:
    """
    Writes a dated Markdown report without ever overwriting historical reports
    when `avoid_overwrite=True`.
    """
    out_dir = Path(report_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    default_path = out_dir / f"agency-leadgen-{research_date}.md"
    if run_id:
        suffix = _run_file_suffix(research_date, run_id)
        candidate = out_dir / f"agency-leadgen-{research_date}-{suffix}.md"
        if avoid_overwrite and candidate.exists():
            n = 2
            while (out_dir / f"agency-leadgen-{research_date}-{suffix}-v{n}.md").exists():
                n += 1
            candidate = out_dir / f"agency-leadgen-{research_date}-{suffix}-v{n}.md"
        candidate.write_text(content, encoding="utf-8")
        return candidate

    target = default_path
    if avoid_overwrite and target.exists():
        n = 2
        while (out_dir / f"agency-leadgen-{research_date}-v{n}.md").exists():
            n += 1
        target = out_dir / f"agency-leadgen-{research_date}-v{n}.md"
    target.write_text(content, encoding="utf-8")
    return target


def write_local_digest(
    report_dir: str | Path,
    research_date: str,
    content: str,
    *,
    run_id: Optional[str] = None,
    avoid_overwrite: bool = True,
) -> Path:
    """
    Writes a local-only WhatsApp-formatted digest `.txt` artifact to disk without
    overwriting historical files. NEVER transmits externally.
    """
    out_dir = Path(report_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    if run_id:
        suffix = _run_file_suffix(research_date, run_id)
        candidate = out_dir / f"agency-leadgen-{research_date}-{suffix}-whatsapp.txt"
        if avoid_overwrite and candidate.exists():
            n = 2
            while (out_dir / f"agency-leadgen-{research_date}-{suffix}-whatsapp-v{n}.txt").exists():
                n += 1
            candidate = out_dir / f"agency-leadgen-{research_date}-{suffix}-whatsapp-v{n}.txt"
        candidate.write_text(content, encoding="utf-8")
        return candidate

    target = out_dir / f"agency-leadgen-{research_date}-whatsapp.txt"
    if avoid_overwrite and target.exists():
        n = 2
        while (out_dir / f"agency-leadgen-{research_date}-whatsapp-v{n}.txt").exists():
            n += 1
        target = out_dir / f"agency-leadgen-{research_date}-whatsapp-v{n}.txt"
    target.write_text(content, encoding="utf-8")
    return target
