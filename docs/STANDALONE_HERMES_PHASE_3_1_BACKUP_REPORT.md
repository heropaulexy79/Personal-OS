# Phase 3.1 — Pre-Migration Backup Verification Report

**Date:** 2026-12-29  
**Host:** `ayo-vps`  
**Bundle Path:** `/root/.hermes/standalone-leadgen/backups/pre-phase3-20261229-133907`  
**Timestamp (`Africa/Lagos`):** `20261229-133907`  
**Directory Permissions:** `0o700` (owner-only read/write/execute)  
**Verification Result:** **PASS**

---

## 1. Live vs. Backup Database Verification

| Check | Live DB (`agency_leads.sqlite`) | Backup (`agency_leads-20261229-123907Z.sqlite`) | Match |
|---|---|---|---|
| `PRAGMA integrity_check` | `ok` | `ok` | **YES** |
| `prospects` | `8` | `8` | **YES** |
| `sources` | `20` | `20` | **YES** |
| `research_history` | `8` | `8` | **YES** |
| `runs` | `3` | `3` | **YES** |
| Status breakdown | `new: 1, qualified: 2, review: 5` | `new: 1, qualified: 2, review: 5` | **YES** |

Online backup created via `python3 /root/.hermes/standalone-leadgen/leadgen_cli.py backup --dest /root/.hermes/standalone-leadgen/backups/pre-phase3-20261229-133907` (using SQLite `Connection.backup()`). Sidecar `.sha256` matched computed SHA-256 identically.

---

## 2. Verified Artifacts (`manifest.json` — 14/14 Files)

| Artifact (relative to bundle) | Size (bytes) | SHA-256 |
|---|---:|---|
| `agency-freelance.jsonl` | 7,942 | `693c0617676ae2d666e6364f267c2b6336f8d1ea2c99c16df51e82a8ca8634cc` |
| `agency-prospects.jsonl` | 11,262 | `5fa7d4b7af5c6f9054b1ccf1c6cb0585a22393ab0b1449d9eaefd76634377c81` |
| `agency_leads-20261229-123907Z.sqlite` | 90,112 | `455261a76ce4b653e296f09e39f90f06e952441d055a69c933da29c846e06780` |
| `agency_leads-20261229-123907Z.sqlite-shm` | 32,768 | `fd4c9fda9cd3f9ae7c962b0ddf37232294d55580e1aa165aa06129b8549389eb` |
| `agency_leads-20261229-123907Z.sqlite-wal` | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `agency_leads-20261229-123907Z.sqlite.sha256` | 103 | `d5864884f66f952969e459b4dbded0a23e1b0a929cb440c4640c5b74d94637db` |
| `cron-3580d445c8fa-original.json` | 7,018 | `49882f10a3927da62e1a305e38e4a7996490363df60b6270a50875af4eaac2fa` |
| `events.db` | 12,288 | `367a7e864a28df533df2d3ae898a573df27eb9f0770fce048be6eb0fd975431d` |
| `jobs.json` | 96,488 | `aa9d55ec45ac21d617f74accd7ca00aa832fc0ca1e908850cdbc148148594e17` |
| `reports-snapshot/agency-leadgen-2026-12-29-2b1dce3984f3-v2.md` | 8,665 | `6dc7b0158fe6bf41ba9bc3293fa408869f8150737cb0202d4c20c7666fbac735` |
| `reports-snapshot/agency-leadgen-2026-12-29-2b1dce3984f3.md` | 8,665 | `6dc7b0158fe6bf41ba9bc3293fa408869f8150737cb0202d4c20c7666fbac735` |
| `reports-snapshot/agency-leadgen-2026-12-29.md` | 5,311 | `c12bbf5d798b9ff415952753113687dbd1c5d4264a6b4b39407c24bb5d2652ca` |
| `reports-snapshot/autonomous-2026-12-29/agency-leadgen-2026-12-29.md` | 12,182 | `d03064c0865dfbd4824f9fac6b0ab2ce07832d3c98eeba8c5c2a22d7af91d74b` |
| `reports-snapshot/phase-3-migration-readiness.md` | 36,532 | `99dc2900da39256fa152d483e5a5fcfb2a9c8555f9bfc18138b7111f0c291b39` |

All originals remained untouched in place.

---

## 3. Rollback Reference

```bash
# Restore SQLite (only if needed; creates .pre-restore.bak safety copy first)
python3 /root/.hermes/standalone-leadgen/leadgen_cli.py restore \
  --backup /root/.hermes/standalone-leadgen/backups/pre-phase3-20261229-133907/agency_leads-20261229-123907Z.sqlite \
  --confirm-restore=YES
```

For cron job `3580d445c8fa`, restore only that job entry from `cron-3580d445c8fa-original.json` rather than blindly overwriting `jobs.json` (which contains live `last_run_at`/`next_run_at` timestamps for other active cron jobs).

