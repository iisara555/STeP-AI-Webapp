# STeP AI Webapp — Production Hardening Checklist, Deployment & Rollback Guide

For STeP IT and DevSecOps operators preparing the Production server before go-live and future MIS integration.

> **Do not apply network or firewall changes on an active server without scheduled maintenance approval and console/out-of-band SSH recovery access.**

---

## 1. Pre-Production Hardening Checklist

### A. OS, Service Accounts & Host Permissions

- [ ] Create dedicated non-interactive service users: `step-gateway`, `step-ai-gateway`, `step-sidecar` (do NOT run production services under a personal interactive login UID `1000`).
- [ ] Deploy clean release code to `/opt/step-ai/releases/<tag>` (owned by `root:root`, `0755`), symlink `/opt/step-ai/current`, with **zero** `.env`, `.local/`, or key files inside the release directory.
- [ ] Store secrets in `/etc/step-ai/gateway.env`, `/etc/step-ai/ai-gateway.env`, `/etc/step-ai/sidecars.env` owned by `root:<service-group>`, mode `0640`.
- [ ] Verify `STEP_DATA_ROOT` is owned by `step-gateway:step-gateway`, mode `0700`, on an encrypted disk/volume.
- [ ] Set `STEP_REQUIRE_RUNTIME_SANDBOX=1` and verify `STEP_RUNTIME_SANDBOX=systemd` with `STEP_RUNTIME_MEMORY_MAX=1G`, `STEP_RUNTIME_CPU_QUOTA=200%`, `STEP_RUNTIME_TASKS_MAX=256`.

### B. Secrets & Authentication

- [ ] Set `STEP_REQUIRE_SIDECAR_AUTH=1` in the Production Gateway environment (or `NODE_ENV=production`). Configure matching distinct randomly generated tokens on both sides before starting any configured browser/search service. New sidecar entrypoints refuse production or non-loopback startup without a printable 32–512 character token; Compose refuses missing tokens. Length/format validation is not proof of entropy or a matching remote token: verify authenticated requests and rejection of missing/wrong tokens before accepting deployment. Local development on literal loopback may still omit tokens. OCR, ASR and local LLM remain separate review items. Rollback must not disable this production requirement.

- [ ] Generate fresh, unique 32+ byte random secrets for Production (never reuse Pilot/Dev keys):
  - `STEP_GOOGLE_TOKEN_KEY=$(openssl rand -base64 32)`
  - `STEP_AI_INTERNAL_SECRET=$(openssl rand -hex 32)`
  - `STEP_BROWSER_TOKEN=$(openssl rand -hex 32)`
  - `STEP_WEB_SEARCH_TOKEN=$(openssl rand -hex 32)`
  - Backup encryption key `/etc/step-ai/backup.key`: `(umask 077; set -C; openssl rand -base64 32 > /etc/step-ai/backup.key)` (`set -C` so a second run fails instead of overwriting the key old backups need)
- [ ] Configure dedicated Production Google OAuth Client ID(s) restricted to `https://ai.step.cmu.ac.th`.
- [ ] Verify `STEP_ALLOWED_DOMAINS=step.cmu.ac.th` and review `STEP_ADMINS` + `invites.txt` (`0600`).
- [ ] Confirm `STEP_SESSION_TTL_DAYS=15` (absolute max 30 days enforced automatically).

### C. Reverse Proxy, TLS & Port 10000 Lockdown

- [ ] Issue valid TLS certificates for `ai.step.cmu.ac.th` AND `sandbox.ai.step.cmu.ac.th`.
- [ ] Install [`deploy/production/nginx.conf`](../deploy/production/nginx.conf) and [`deploy/production/sandbox-nginx.conf`](../deploy/production/sandbox-nginx.conf).
- [ ] Verify the dedicated sandbox origin serves only the trusted wrapper, no user content, cookies, credentials, redirects or API. Test exact-origin parent/child messaging, opaque inner isolation and browser egress with synthetic data. Do not enable interactive rendering for confidential artifacts or claim full network isolation from CSP alone.
- [ ] Build `web/dist` with `VITE_HTML_SANDBOX_ORIGIN=https://sandbox.ai.step.cmu.ac.th` (or omit to keep Static-only Preview fail-closed).
- [ ] Verify `https://ai.step.cmu.ac.th/html-sandbox.html` returns `404` and `https://sandbox.ai.step.cmu.ac.th/html-sandbox.html` returns `200` with `connect-src 'none'`.
- [ ] **Lock down Port 10000:** Remove Tailscale Serve/Funnel or firewall rules exposing `:10000` directly; allow only `443/tcp` (and `80/tcp` redirect to HTTPS) on external/Tailscale interfaces.
- [ ] Verify loopback services (`8787`, `8788`, `8895`, `8890`, `8766`) listen strictly on `127.0.0.1` (`ss -tulpn`).
- [ ] Verify `/ai/` is NOT exposed via public Tailscale Funnel without rate limiting and access control.

### D. Sidecars & Egress Firewall

- [ ] Start `deploy/browser/compose.yml` and `deploy/web-search/compose.yml` pointing `STEP_REPO` to `/opt/step-ai/current` with `STEP_BROWSER_TOKEN` and `STEP_WEB_SEARCH_TOKEN` set.
- [ ] Verify unauthenticated calls fail closed:
  - `curl -s -o /dev/null -w "%{http_code}\n" -X POST http://127.0.0.1:8895/render -H "Content-Type: application/json" -d '{"url":"https://www.step.cmu.ac.th"}'` → expects `401`.
  - `curl -s -o /dev/null -w "%{http_code}\n" "http://127.0.0.1:8890/search?q=step"` → expects `401`.
- [ ] Apply host outbound `nftables`/`ufw` rules blocking Workspace runtime / sidecar egress to RFC1918, `169.254.0.0/16`, internal Tailscale nodes, and CMU intranet (except explicitly allowed public endpoints).

### E. Backups, Monitoring & Verification

- [ ] Schedule daily encrypted backup timer:
      `node /opt/step-ai/current/scripts/backup-workspace-data.mjs backup --data /var/lib/step-ai/data --out /var/backups/step-ai --keep 14 --encrypt-key-file /etc/step-ai/backup.key`
- [ ] Run weekly automated restore verification (`verify --encrypt-key-file /etc/step-ai/backup.key`) and test off-host copy.
- [ ] Enable log forwarding for Nginx, `systemd` units, and `STEP_DATA_ROOT/audit/*.jsonl` with alerts on `401`/`429` spikes, `invite.revoke_cascade`, and OOM events.

---

## 2. Production Deployment Procedure

1. **Pre-Flight Check (CI & Staging):**
   - Confirm all 4 security PRs are merged to `main` and GitHub Actions `Verify PWA` CI is 100% green (including `npm audit --omit=dev --audit-level=high`, `npm run check`, `npm test`, `npm run test:db`, `npm run test:engine`, `npm run build`, `npm run test:e2e`).
   - Run an encrypted pre-deploy backup and verify it:
     ```bash
     node /opt/step-ai/current/scripts/backup-workspace-data.mjs backup \
       --data /var/lib/step-ai/data --out /var/backups/step-ai --keep 14 \
       --encrypt-key-file /etc/step-ai/backup.key
     ```
2. **Stage New Release:**
   ```bash
   RELEASE="v$(date +%Y%m%d-%H%M)"
   git clone --recurse-submodules --depth 1 --branch main https://github.com/iisara555/STeP-AI-Webapp.git "/opt/step-ai/releases/$RELEASE"
   cd "/opt/step-ai/releases/$RELEASE"
   npm ci
   VITE_HTML_SANDBOX_ORIGIN="https://sandbox.ai.step.cmu.ac.th" npm run build
   ```
3. **Atomic Cutover:**
   ```bash
   ln -sfn "/opt/step-ai/releases/$RELEASE" /opt/step-ai/current
   sudo nginx -t && sudo systemctl reload nginx
   sudo systemctl restart step-ai-gateway step-gateway
   docker compose -f /opt/step-ai/current/deploy/browser/compose.yml up -d --build
   docker compose -f /opt/step-ai/current/deploy/web-search/compose.yml up -d
   ```
4. **Post-Deploy Smoke Verification (Synthetic Test Account Only):**
   - Check `curl -fsS https://ai.step.cmu.ac.th/gateway/healthz` (HTTP 200 + `X-Frame-Options: DENY`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`).
   - Check `systemctl status step-gateway step-ai-gateway` (`active (running)`).
   - Verify unauthenticated `GET https://ai.step.cmu.ac.th/gateway/api/workspaces` returns `401`.
   - Verify `https://ai.step.cmu.ac.th/html-sandbox.html` returns `404` and `https://sandbox.ai.step.cmu.ac.th/html-sandbox.html` returns `200`.
   - Verify direct port `10000` is unreachable from an external/Tailscale client.
   - Verify a synthetic test login, file upload/preview, chat run, and logout succeed cleanly.

---

## 3. Rollback Procedure (< 5 Minutes)

If a regression or outage occurs after cutover:

1. **Revert Release Symlink:**
   ```bash
   PREVIOUS="<previous-release-dir>"
   ln -sfn "/opt/step-ai/releases/$PREVIOUS" /opt/step-ai/current
   sudo systemctl restart step-ai-gateway step-gateway
   docker compose -f /opt/step-ai/current/deploy/browser/compose.yml up -d
   docker compose -f /opt/step-ai/current/deploy/web-search/compose.yml up -d
   sudo nginx -t && sudo systemctl reload nginx
   ```
2. **Restore Data (Only if SQLite/Data Corruption Occurred):**
   - Stop `step-gateway` first (`sudo systemctl stop step-gateway`).
   - Verify the latest known-good encrypted backup (`verify --encrypt-key-file /etc/step-ai/backup.key`).
   - Decrypt and restore into `/var/lib/step-ai/data`, re-apply `chown -R step-gateway:step-gateway` and `chmod 700`, then start `step-gateway`.
3. **Post-Rollback Audit:**
   - Record incident timestamp, failing release SHA, and root cause in `docs/progress.md` before attempting a new rollout.
   - Never roll back security fixes by disabling authentication, CSRF, or `STEP_RUNTIME_SANDBOX=systemd`.

### MIS readiness blocker

- [ ] Complete the real-runtime network migration in [runtime-sandbox.md](runtime-sandbox.md). Resource scopes do not prevent runtime access to the Host network. Do not enable MIS connectivity while the real runtime uses shared networking.
