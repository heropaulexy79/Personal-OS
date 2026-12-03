# Ayo VPS — Read-Only Infrastructure Inspection Report

**Date:** 2026-12-03  
**Target Host:** Contabo VPS (`ayo-vps` / `77.216.169.71`, host `vmi3806623`)  
**Scope:** Strictly read-only infrastructure inspection to prepare for Phase 5 integration between **Ayo (Hermes Agent)** and **PERSONAL OS** (`https://personal-operating-system-psi.vercel.app`).  
**Compliance:** No files, services, configs, or credentials were modified, restarted, or exposed during this inspection.

---

## 1. Confirmed Architecture & Running Components

### Host & OS Environment
- **Operating System:** Ubuntu 24.04.5 LTS (`Linux vmi3806623 6.8.0-147-generic #147-Ubuntu SMP x86_64`)
- **System Timezone:** `Europe/Berlin` (`CET, +0100`), NTP synchronized (`active`)
- **Storage:** `96G` root volume (`/dev/sda1`) — `9.1G` used, `87G` available (`10%`)
- **Memory:** `7.8 GiB` RAM (`1.1 GiB` used, `6.6 GiB` available), **`0B` swap**

### Hermes Agent Installation
- **Version:** `Hermes Agent v0.23.5 (2026.9.24)` · `stable`
- **Install Method:** Git checkout at `/root/.hermes/hermes-agent` (commit `a428f5344f77`, detached `HEAD`, clean working tree)
- **CLI Entrypoint:** `/root/.local/bin/hermes`
- **Bundled Runtimes (managed by Hermes):**
  - Python `3.14.9` (`/root/.hermes/tools/python-3.14.9+20261021-linux-x64/bin/python3`)
  - Node `26.12.1` (`/root/.hermes/tools/node-26.12.1-linux-x64/bin/node`)
  - System Python `3.12.3` (`/usr/bin/python3`); no system-wide `node` or `pm2`
- **Configured Models & Providers:**
  - Primary model: `deepseek-v4-pro` (`deepseek`, `https://api.deepseek.com/v1`)
  - Fallback model: `gemini-4-hydrogen` (`gemini`)
  - Configured providers (`hermes status`): Nous Portal, Google AI Studio, DeepSeek

### Active Processes & Listening Ports
All core Ayo processes run under the `hermes-gateway.service` systemd user cgroup:

| PID | Process | Role | Socket / Port |
|---|---|---|---|
| `21573` | `hermes gateway run` (Python 3.14.9) | Main Hermes messaging gateway & scheduler | `127.0.0.1:32935`, `/root/.hermes/gateway.sock` |
| `21678` | `node .../scripts/whatsapp-bridge/bridge.js --port 3000 --session /root/.hermes/whatsapp/session --mode bot` | WhatsApp bridge child process | `127.0.0.1:3000` (loopback only) |
| `21679` | `/bin/sh .../hermes_cli/process_supervisor.sh 21573` | Internal child process supervisor | — |
| `43942` | `python3 -m browser_harness.daemon` | Local browser automation daemon | — |
| `58001` | `sshd` | SSH daemon (only externally bound service) | `0.0.0.0:22`, `[::]:22` |

### Active Messaging Channels
- **Telegram:** Active (`hermes_plugins.platforms__telegram.adapter`), configured via `.env` (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALLOWED_USERS`, `TELEGRAM_HOME_CHANNEL`). Built-in reconnect handles transient `httpx.ReadError` disconnects (10-attempt backoff).
- **WhatsApp:** Active (`platforms.whatsapp.enabled: true` in `config.yaml` + `.env` keys `WHATSAPP_ENABLED`, `WHATSAPP_MODE`, `WHATSAPP_ALLOWED_USERS`, `WHATSAPP_HOME_CHANNEL`). Managed as a child process of `hermes-gateway.service`.
- **Access Control:** `gateway.allow_all_users: false` (restricted to allowlisted users).

---

## 2. Important Directory Paths

| Path | Permissions / Size | Purpose |
|---|---|---|
| `/root/.local/bin/hermes` | `0755` | CLI wrapper script |
| `/root/.hermes/hermes-agent/` | `0755` | Hermes core git repository (do not modify directly) |
| `/root/.hermes/config.yaml` | `0600` (`137 KB`) | Main Hermes configuration |
| `/root/.hermes/.env` | `0600` (`27 KB`, 20 set keys) | Provider, channel, and runtime environment variables |
| `/root/.hermes/state.db` | `0600` (`12.9 MB` + `4.1 MB` WAL) | Primary SQLite state store (`journal_mode: wal`) |
| `/root/.hermes/cron/` | `0700` | Scheduler state (`executions.db`, `output/`, `ticker_heartbeat`, locks) |
| `/root/.hermes/plugins/` | `0755` (empty) | User-installed Hermes plugins |
| `/root/.hermes/hooks/` | `0700` (empty) | User shell hooks |
| `/root/.hermes/skills/` | `0700` | Bundled skills + active custom skill `ayo-chief-of-staff/` |
| `/root/.hermes/logs/` | `0700` | Persistent log files (`agent.log`, `gateway.log`, `errors.log`, etc.) |
| `/root/.hermes/backups/config/` | `0755` | Automatic `config.yaml` snapshots (`backup_keep: 5`) |
| `/root/.hermes/.curator_backups/` | `0755` | Skill self-improvement curator backups |
| `/root/.hermes/whatsapp/` | `0755` | WhatsApp bridge `session/` and `bridge.log` |
| `/root/.config/systemd/user/hermes-gateway.service` | User unit | Systemd service definition |

---

## 3. Service & Process Management

- **Unit File:** `/root/.config/systemd/user/hermes-gateway.service` (`enabled`, `active (running)`)
- **Persistence:** `loginctl show-user root` confirmed **`Linger=yes`** and `State=active` (service survives SSH logouts and reboots).
- **Restart & Shutdown Directives:**
  - `Type=simple`
  - `Restart=always`, `RestartSec=5`, `StartLimitIntervalSec=0`
  - `RestartForceExitStatus=75`, `SuccessExitStatus=75`, `RestartPreventExitStatus=78`
  - `KillMode=mixed`, `KillSignal=SIGTERM`, `TimeoutStopSec=70`
  - `ExecReload=/bin/kill -USR1 $MAINPID`
  - `ExecStop=-".../hermes" "--run-module" "gateway.systemd_stop_mark"`
  - `ExecStopPost=-".../hermes" "--run-module" "gateway.cgroup_cleanup"`
- **Internal Watchdogs (`config.yaml`):**
  - `loop_watchdog: true` (30s interval, 10s timeout, 3 strikes)
  - `startup_watchdog: true` (300s timeout)
  - `restart_loop_guard` (max 3 restarts / 60s) and `respawn_storm` (max 5 starts / 120s)
  - `bot_loop_guard.enabled: true` (max 20 events / 300s, max 4 hops)
- **Resource Footprint:** Current cgroup memory `639.9M`, observed peak **`3.0G`**.
- **Update Safety:** Launcher includes an automatic git closure-repair guard for interrupted `hermes update` operations; `updates.non_interactive_local_changes: stash`.

---

## 4. Scheduling Mechanism & Execution History

- **Native Scheduler:** Hermes includes a built-in cron scheduler (`/root/.hermes/hermes-agent/cron/`) running inside `hermes-gateway.service`:
  - Supports missed-run catch-up (`cron.catch_up_missed: true`), detached worker execution, retry/delivery queues, and SQLite execution tracking (`/root/.hermes/cron/executions.db`).
  - Active heartbeat files present: `ticker_heartbeat` and `ticker_last_success`.
- **Current Scheduled Jobs (verified read-only):**
  - `hermes cron list`: **0 jobs** in profile `default`.
  - `/root/.hermes/cron/executions.db` (`executions` table): **0 rows**.
  - `crontab -l` (root): **no crontab**.
  - Systemd timers: no custom timers (only stock `launchpadlib-cache-clean.timer` and `dpkg-db-backup.timer`).

---

## 5. Configuration Structure (Redacted)

- **`.env` Set Variable Names (20 keys, values never read):**
  - Channels: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALLOWED_USERS`, `TELEGRAM_HOME_CHANNEL`, `WHATSAPP_ENABLED`, `WHATSAPP_MODE`, `WHATSAPP_ALLOWED_USERS`, `WHATSAPP_HOME_CHANNEL`
  - Providers: `DEEPSEEK_API_KEY`, `GOOGLE_API_KEY`
  - Runtime/Browser/Debug: `TERMINAL_MODAL_IMAGE`, `TERMINAL_TIMEOUT`, `TERMINAL_LIFETIME_SECONDS`, `BROWSERBASE_PROXIES`, `BROWSERBASE_ADVANCED_STEALTH`, `BROWSER_SESSION_TIMEOUT`, `BROWSER_INACTIVITY_TIMEOUT`, `WEB_TOOLS_DEBUG`, `VISION_TOOLS_DEBUG`, `MOA_TOOLS_DEBUG`, `IMAGE_TOOLS_DEBUG`
- **Key `config.yaml` Settings:**
  - `terminal.backend: local`, `timeout: 180`, `lifetime_seconds: 300`
  - `memory.memory_enabled: true`, `user_profile_enabled: true`
  - `agent.max_turns: 150`, `reasoning_effort: high`
  - `platform_toolsets`: explicitly defined for `cli`, `telegram`, and `whatsapp` (includes `browser`, `clarify`, `code_execution`, `computer_use`, `connections`, `cronjob`, `delegation`, `file`, `image_gen`, `memory`, `session_search`, `skills`, `terminal`, `todo`, `tts`, `video`, `vision`, `web`)
  - `mcp_servers`: **not currently configured** (clean slate)
  - `command_allowlist`: `["pipe remote content to shell"]`

---

## 6. Logging, Backups & Recovery

- **Logging:**
  - Systemd journal (`StandardOutput=journal`, `StandardError=journal`) for `hermes-gateway.service`.
  - File logs in `/root/.hermes/logs/`: `agent.log` (`1.1 MB`), `gateway.log` (`188 KB`), `errors.log` (`18.7 KB`), `gateway-exit-diag.log` (`3.6 KB`), `install.log` (`35 KB`), plus `curator/` and `update_receipts/`.
  - WhatsApp bridge log: `/root/.hermes/whatsapp/bridge.log`.
  - MCP subprocesses automatically log stderr to `/root/.hermes/logs/mcp-stderr.log`.
- **Backups:**
  - Automatic `config.yaml` snapshots in `/root/.hermes/backups/config/` (`backup_keep: 5`).
  - Skill curator backups in `/root/.hermes/.curator_backups/`.
  - **Gap Identified:** No automated or off-host backup exists for `state.db`, `memories/`, `skills/ayo-chief-of-staff/`, `.env`, or `whatsapp/session/`.

---

## 7. Supported Hermes Extension & Tool Registration Options

Verified from `/root/.hermes/hermes-agent/plugins/AGENTS.md` and `/root/.hermes/hermes-agent/tools/mcp_tool*.py`:

1. **MCP Server (`mcp_servers` in `/root/.hermes/config.yaml`) — Recommended Primary Tool Layer**
   - Native, mature MCP client built into Hermes v0.23.5 (`tools/mcp_tool*.py`) supporting stdio and HTTP transports, `${VAR}` environment interpolation from `.env`, schema caching, health/liveness monitoring, and `mcp-stderr.log`.
   - Zero edits to `/root/.hermes/hermes-agent` (fully survives `hermes update`).
   - Cleanly isolates HMAC-SHA256 request signing, nonce generation, idempotency keys, and API credentials inside a dedicated subprocess rather than exposing secrets to LLM shell calls.
2. **User Plugin (`/root/.hermes/plugins/<name>/`)**
   - Supported via `plugins/plugin_loader.py` using Hermes ABCs/hooks without touching core files.
   - Core repo policy (`plugins/AGENTS.md`) explicitly forbids editing core files (`run_agent.py`, `gateway/run.py`, etc.).
3. **Custom Skill (`/root/.hermes/skills/<name>/SKILL.md`) — Recommended Behavioral Layer**
   - Complements MCP tools with executive workflow rules, read-before-write discipline, and approval-gate behavior.
4. **Native Hermes Cron (`hermes cron create`)**
   - Recommended scheduling layer for morning briefings, evening wraps, and weekly review prompts delivered via Telegram/WhatsApp.

---

## 8. Security Observations & Integration Risks

### Security Observations
- **Strong local file permissions:** `/root/.hermes`, `.env`, `config.yaml`, `auth.json`, and `state.db` are `0600`/`0700` owned by `root`.
- **Loopback-only internal services:** WhatsApp bridge (`127.0.0.1:3000`) and gateway (`127.0.0.1:32935`) are not publicly exposed.
- **UFW Firewall is `inactive`:** While only SSH (`:22`) is currently bound externally, enabling UFW (default deny incoming, allow SSH) is recommended hygiene.
- **Root + local terminal execution:** Because Hermes runs as `root` with `terminal.backend: local` and `command_allowlist: ["pipe remote content to shell"]`, Personal OS credentials (`AYO_API_KEY`, `AYO_SIGNING_SECRET`) must stay encapsulated in an MCP server process rather than passed through ad-hoc shell commands.

### Integration Risks
1. **Timezone Mismatch:** VPS OS timezone is **`Europe/Berlin` (CET, +0100)**, whereas Personal OS previously returned **`Europe/London`** in production. All cron schedules and Personal OS date boundaries must be explicitly aligned to your intended timezone before activating scheduled jobs.
2. **No Swap / 3.0G Peak RAM:** `hermes-gateway.service` peaked at `3.0G` on `7.8 GiB` RAM with `0B` swap. Keep the Personal OS MCP server lightweight (e.g., Python using the bundled Python `3.14.9` runtime).
3. **Automated Skill Curator Patches:** Logs show Hermes's self-improvement review automatically patches `/root/.hermes/skills/ayo-chief-of-staff/`. Place Personal OS API usage rules in a dedicated `/root/.hermes/skills/personal-os/` skill (or clearly guarded section) so automated curator edits do not drift API contract rules.
4. **Core Checkout Immutability:** Never modify `/root/.hermes/hermes-agent/` directly — `updates.non_interactive_local_changes: stash` will stash edits on update.

---

## 9. Verified Findings vs. Assumptions

- **Verified:** OS/kernel, disk/RAM/swap, VPS timezone, Hermes version/commit, systemd unit config & `Linger=yes`, running processes & listening sockets, Telegram/WhatsApp active status, `.env` key names (without values), redacted `config.yaml` structure, toolsets, empty user plugins/hooks/cron jobs, `executions.db` schema & 0 rows, log/backup layout, UFW `inactive`, and Hermes MCP/plugin architecture.
- **Assumptions / Intentionally Not Inspected:**
  - Actual values of `.env` secrets, Telegram/WhatsApp allowlist IDs, and prompt contents of `SOUL.md` / `ayo-chief-of-staff/SKILL.md` were not read.
  - Outbound HTTPS reachability from the VPS to `https://personal-operating-system-psi.vercel.app` was not tested to keep the inspection strictly offline/read-only.
  - Your desired canonical timezone across Personal OS Firestore (`userPreferences.timezone`) and VPS cron jobs remains to be confirmed before Phase 5 scheduling.

---

## 10. Recommended Phase 5 Implementation Approach

1. **Create a standalone stdio MCP server (`personal-os-mcp`)** outside `/root/.hermes/hermes-agent` (e.g., `/root/.hermes/tools/personal-os-mcp/`) using bundled Python `3.14.9`:
   - Implements canonical HMAC-SHA256 signing (`X-Ayo-Key`, `X-Ayo-Timestamp`, `X-Ayo-Nonce`, `X-Ayo-Signature`), `Idempotency-Key` generation on mutations, and typed MCP tools mapped 1:1 to `/api/ayo/v1/*`.
   - Reads `PERSONAL_OS_BASE_URL`, `AYO_API_KEY`, and `AYO_SIGNING_SECRET` from `/root/.hermes/.env` via `${VAR}` interpolation in `config.yaml` (never exposing secrets to the LLM).
2. **Register `personal-os` under `mcp_servers` in `/root/.hermes/config.yaml`** and enable its toolset in `platform_toolsets` for `cli`, `telegram`, and `whatsapp`.
3. **Create a dedicated `/root/.hermes/skills/personal-os/SKILL.md`** defining Ayo's executive operating protocol (Personal OS as single source of truth, approval gates for sensitive actions, safe retry handling).
4. **Configure native Hermes cron jobs (`hermes cron create`)** for morning briefings, evening check-ins, and weekly reviews after confirming your target timezone.

