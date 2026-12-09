# STeP AI Webapp — Production Security Architecture

This document defines the target hardened Production architecture for STeP AI Webapp on STeP's organization server and the required security boundaries prior to future MIS integration.

---

## 1. Core Security Principles

1. **Deny by Default:** Only HTTPS (`443`) on the reverse proxy is externally reachable; all backend services bind to `127.0.0.1` or Unix sockets; all API endpoints except `/healthz` and `/api/auth/session` require an authenticated, invited identity.
2. **Least Privilege:** Dedicated non-interactive OS service users per component (`step-nginx`, `step-gateway`, `step-ai-gateway`, `step-sidecar`); containers run non-root with `cap_drop: [ALL]`, `read_only: true`, `no-new-privileges`, `pids_limit`, and memory/CPU caps.
3. **Defense in Depth:** Multiple independent layers protect every trust boundary (Nginx TLS/CSP/rate limits + Gateway auth/CSRF/quotas + Bubblewrap/systemd isolation + sidecar Bearer auth + egress proxy).
4. **Fail Closed:** Missing sandbox capability (`STEP_RUNTIME_SANDBOX=systemd`), malformed policy/config, missing sandbox origin (`VITE_HTML_SANDBOX_ORIGIN`), expired approval, or invalid upload magic bytes all refuse the operation instead of falling back insecurely.
5. **Server-Side Authorization & Zero Trust in Runtimes:** Gateway never trusts the browser or a sandboxed Workspace runtime for ownership, admin privilege, quotas, or human confirmation (`googleWrite`).
6. **Workspace Isolation:** Per-user, per-Workspace directories (`0700`), per-Workspace SQLite DBs, OS mount/PID/IPC/user namespaces (`bwrap`), and per-runtime `systemd` cgroup limits (`MemoryMax`, `MemorySwapMax=0`, `CPUQuota`, `TasksMax`).
7. **Secure Secret Management:** Secrets live only in `0600` root/service-owned `EnvironmentFile`s outside the Git checkout and backups; runtimes receive only short-lived memory-only tokens via IPC `connect`, never via `process.env` or SQLite.
8. **Human Approval for External Actions:** Every external write (Google Workspace today, MIS write actions in the future) must be confirmed directly by the authenticated owner through the Gateway bound to the canonical payload digest.

---

## 2. Network Segmentation & Trust Zones

```mermaid
flowchart TB
  subgraph Edge["Zone 0 — Edge / Reverse Proxy (DMZ / Tailscale Ingress)"]
    NGX["Nginx TLS 1.2/1.3 (:443)<br/>ai.step.cmu.ac.th"]
    SNGX["Nginx Sandbox (:443)<br/>sandbox.ai.step.cmu.ac.th"]
  end

  subgraph App["Zone 1 — Control Plane (127.0.0.1 Only, UID: step-gateway)"]
    GW["STeP Gateway (:8787)<br/>Auth, Sessions, Policy, Approvals, Quotas"]
    PREV["Isolated Office Preview Workers<br/>(--max-old-space-size=256, 10s)"]
    AIGW["AI Gateway (:8788, UID: step-ai-gateway)<br/>Upstream API Keys, Budgets, Ledger"]
  end

  subgraph Runtime["Zone 2 — Untrusted Execution (systemd + bwrap)"]
    RT1["Workspace Runtime A<br/>(MemoryMax=1G, CPUQuota=200%, TasksMax=256)"]
    RT2["Workspace Runtime B<br/>(Isolated Mount/PID/IPC/User NS)"]
  end

  subgraph Sidecars["Zone 3 — Isolated Sidecars (Docker, No Host Net)"]
    ASR["Meeting ASR (Unix Socket, network: none)"]
    OCR["Thai OCR (:8766, network: none)"]
    BRW["Chromium Browser (:8895, Bearer Auth, Egress Proxy)"]
    SRCH["Web-Search Front (:8890, Bearer Auth) + SearXNG (shared netns)"]
  end

  subgraph Data["Zone 4 — Persistent Data & Encrypted Backups"]
    STOR["STEP_DATA_ROOT (0700)<br/>SQLite, Files, Encrypted Google Grants"]
    BAK["Encrypted Backups (AES-256-GCM)<br/>Off-volume key, 14-day retention"]
  end

  subgraph FutureMIS["Zone 5 — Future MIS Integration (Separate Segment)"]
    MISProxy["Gateway-Only MIS Connector<br/>(mTLS / Service Account, Per-Action Approval)"]
  end

  NGX --> GW
  NGX --> AIGW
  GW --> PREV
  GW --> RT1
  GW --> RT2
  GW --> ASR
  GW --> OCR
  GW --> STOR
  STOR -.-> BAK
  RT1 --> AIGW
  RT1 --> BRW
  RT1 --> SRCH
  GW -.->|"Future: Gateway only, never from Runtime"| MISProxy
```

### Mandatory Firewall & Port Policy

| Port / Socket | Owner            | Binding                     | Allowed Callers                                  | External Exposure     |
| :------------ | :--------------- | :-------------------------- | :----------------------------------------------- | :-------------------- |
| `443/tcp`     | Nginx            | Public / Tailscale          | Staff browsers                                   | **YES (TLS only)**    |
| `10000/tcp`   | Pilot legacy     | **MUST BE CLOSED**          | None                                             | **NO (Decommission)** |
| `8787/tcp`    | STeP Gateway     | `127.0.0.1`                 | Nginx only                                       | **NO**                |
| `8788/tcp`    | AI Gateway       | `127.0.0.1`                 | Nginx (`/ai/`) & Runtimes                        | **NO**                |
| `8895/tcp`    | Browser Sidecar  | `127.0.0.1`                 | Authenticated Runtimes (`STEP_BROWSER_TOKEN`)    | **NO**                |
| `8890/tcp`    | Web-Search Front | `127.0.0.1`                 | Authenticated Runtimes (`STEP_WEB_SEARCH_TOKEN`) | **NO**                |
| `8888/tcp`    | SearXNG          | **Internal container only** | Web-Search Front only (`service:searxng`)        | **NO**                |
| `8766/tcp`    | Thai OCR         | `127.0.0.1`                 | Gateway only                                     | **NO**                |
| `asr.sock`    | Meeting ASR      | Unix Socket (`0660`)        | Gateway only                                     | **NO**                |

---

## 3. HTML & File Upload Security Architecture

### Upload → Storage → Extraction → Preview → Download Pipeline

1. **Upload (`POST /api/workspaces/:ws/files`):**
   - Filename sanitized (`safeFileName`), extension allowlisted (`MIME_TYPES` — no `.html`, `.svg`, `.php`, `.sh`, `.exe`).
   - Actual content verified against magic bytes (`validateUploadBytes`); disguised PHP/HTML/SVG/PE/ELF/shebang/NUL payloads rejected with `415 FILE_UNSUPPORTED`.
   - Streaming size cap + `inFlightBytes` + per-user lock prevent concurrent quota bypass (`507 STORAGE_FULL`).
   - Stored with mode `0600` via atomic `link()` inside `STEP_DATA_ROOT/users/<uid>/workspaces/<ws>/files/` (never served directly by Nginx, never executed server-side).
2. **Preview (`GET /api/workspaces/:ws/files/:name/preview`):**
   - Opened with `O_RDONLY | O_NOFOLLOW` + `fstat()` to block symlink TOCTOU.
   - Office files (`.docx`, `.pptx`, `.xlsx`) and images parsed in an isolated child worker (`preview-worker.mjs`, `--max-old-space-size=256`, 10s timeout, max 2 concurrent) with zero-decompression ZIP pre-flight checks, streaming byte counter, and XXE/DOCTYPE rejection.
   - Uploaded `.md` files rendered in `FilePreviewPane` with `untrusted={true}`, blocking interactive HTML and Mermaid main-DOM SVG injection.
3. **Download (`GET /api/workspaces/:ws/files/:name`):**
   - Always served with `Content-Disposition: attachment; filename*=UTF-8''...`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`.
4. **Separated Static vs. Interactive HTML Preview (`SEC-006`):**
   - **Static Preview (Default):** Rendered in `<iframe sandbox="" referrerPolicy="no-referrer" srcDoc={buildStaticHtmlDocument(...)}>`. All comments, scripts, iframes, forms, event handlers, and external URLs are stripped; strict CSP (`default-src 'none'; script-src 'none'; connect-src 'none';`) is placed at the real `<head>` root.
   - **Interactive Preview (Opt-in, Fail-Closed):** Enabled ONLY when `VITE_HTML_SANDBOX_ORIGIN` is configured to a separate HTTPS origin (`https://sandbox.ai.step.cmu.ac.th`) served via `deploy/production/sandbox-nginx.conf`. Runs inside double-sandboxed `<iframe sandbox="allow-scripts">` (NO `allow-same-origin`, NO `allow-forms`, NO `allow-top-navigation`, NO `allow-popups`) with `connect-src 'none'`, blocking cookies, parent DOM, main API, `localhost`, private IPs, and cloud metadata (`169.254.169.254`).

---

## 4. Environment Separation & Immutable Production Policy

- **Development / Staging / Production Separation:**
  - Separate hosts (or isolated VMs), separate Google OAuth Client IDs, separate `STEP_GOOGLE_TOKEN_KEY` / `STEP_AI_INTERNAL_SECRET`, separate `STEP_DATA_ROOT` and `invites.txt`, and distinct origins (`staging-ai.step.cmu.ac.th` vs `ai.step.cmu.ac.th`).
  - Never copy Production `STEP_DATA_ROOT` or real employee data into Development/Staging.
- **Immutable Production Security Policy:**
  - Production policy files (`/etc/step-ai/gateway.env`, `/etc/step-ai/ai-gateway.json`, `STEP_WEB_BLOCK_DOMAINS`, `STEP_WEB_BLOCK_RANGES`) are owned by `root:step-gateway` (`0640`), readable by the service but unwritable by both general staff and Workspace runtimes.
  - Admin-editable runtime policy (`admin-policy.json`) is stored outside every Workspace (`0600`) and modifiable exclusively by `STEP_ADMINS` via audited admin routes (`PUT /api/admin/policy`).

---

## 5. Egress Control, Encrypted Backup & Security Monitoring

- **Host Egress Control:** Apply host `nftables`/`ufw` outbound rules allowing `step-gateway` / `step-ai-gateway` / `step-sidecar` ONLY to required HTTPS endpoints (OpenRouter, Google OAuth/APIs, public DNS/HTTPS for browser/SearXNG) and **explicitly denying** RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local/metadata (`169.254.0.0/16`), Tailscale CGNAT (`100.64.0.0/10`) internal nodes, and CMU intranet (`cmu.ac.th` except explicitly allowed public sites).
- **Encrypted Backups:** Run `scripts/backup-workspace-data.mjs backup --encrypt-key-file /etc/step-ai/backup.key --keep 14` daily via systemd timer; store `/etc/step-ai/backup.key` (`0600`, root-only) separately from backup volumes and replicate encrypted snapshots off-host. Verify restores weekly with `verify --encrypt-key-file`.
- **Monitoring & Security Audit Log:**
  - Metadata-only JSONL audit logs (`audit/YYYY-MM.jsonl`) record authentication (`session.login`, `session.logout`), admin policy changes, invite additions/cascading revocations (`invite.revoke_cascade`), Google reads/writes/cancellations (`google.write`), file operations, and run outcomes — never chat content, prompts, or secrets.
  - Ship Nginx access/error logs, systemd journald logs, and Gateway audit JSONL to STeP's central log collector with 90-day retention and alerts on: repeated `401`/`429` spikes, `ORIGIN_DENIED`, `GOOGLE_WRITE_DISABLED`, `invite.revoke_cascade`, `SANDBOX_NOT_ISOLATED`, and worker OOM kills.

---

## 6. Future MIS Integration Guardrails

When STeP connects this Webapp to MIS in a future phase:

1. **Gateway-Only Connector:** MIS credentials and network reachability MUST belong strictly to the Gateway (or a dedicated MIS proxy service) — **never** accessible from Workspace runtimes (`bwrap` processes) or sidecars.
2. **Per-User Identity & RBAC:** Map verified STeP Google identity to MIS RBAC on every request; never use a shared super-admin MIS token without per-user authorization checks.
3. **Read/Write Separation + Mandatory Approval:** Expose read-only MIS tools first; every MIS state-changing action MUST reuse `RunService.confirmHostAction` with canonical digest binding and immutable audit logging.
4. **Data Minimization:** Apply STeP's Privacy Gate before sending MIS records to external AI providers, or route sensitive MIS queries exclusively to STeP's local on-premise LLM (`localAi`).
