# AJN ERP Local Windows Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Convert the existing AJN ERP into a Windows-hosted, LAN-only, internet-independent system using the existing Next.js application, local PostgreSQL, protected filesystem storage, native Windows services, and the existing Electron shell.

**Architecture:** Keep the existing Next.js catch-all API and Drizzle/PostgreSQL business logic authoritative. Add explicit cloud/local runtime modes and a server-only storage-provider boundary, then package the standalone Next.js server, PostgreSQL, and Caddy as native Windows services. Reuse Electron as the administrator control console and preserve all existing business, financial, permission, print, and audit behavior.

**Tech Stack:** Next.js 16 standalone runtime, TypeScript 5.9, React 19, Drizzle ORM, PostgreSQL, Node.js, Electron, Caddy, PowerShell, Windows Services/Task Scheduler, Vitest-free project-native Node/tsx contract tests.

**Spec:** `docs/superpowers/specs/2026-11-23-local-windows-server-design.md`

## Global Constraints

- Do not commit, push, deploy, switch traffic, disconnect production services, or mutate production data.
- Preserve all user-owned working-tree changes and work around them.
- No destructive schema operation, bulk rewrite, production migration, or automatic cutover.
- Any database write test requires `AJN_ENV=test`, `ALLOW_TEST_WRITES=true`, and a separately verified `TEST_DATABASE_URL`.
- Never fall back from test or audit credentials to `DATABASE_URL`.
- Preserve the existing Arabic RTL UI, permissions, financial approvals, audit logs, transactions, canonical payment reconciliation, and durable idempotency.
- API/database/storage failures must use the structured AJN error contract with request IDs; never return false empty data.
- Local mode must be opt-in. Default cloud behavior must remain backward-compatible until explicit cutover.
- Run `pnpm run typecheck`, `pnpm run build`, `pnpm run verify:critical`, and `pnpm run test:payment-state` before completion.
- Run `pnpm run test:save-smoke` only with a verified isolated test database; otherwise report **SKIPPED**.
- Do not create duplicate business APIs or duplicate business tables.
- Do not expose PostgreSQL, Next.js, storage directories, or Windows control IPC directly to the public internet.

## Review Focus

- A missing or misspelled local environment variable must fail startup clearly and must never silently use Supabase or a production database. Covered by Tasks 1 and 2.
- A malicious upload path (`..`, encoded traversal, alternate separators, absolute/UNC paths) must never escape `AJN_DATA_ROOT`. Covered by Task 3.
- A backup that is incomplete, hash-mismatched, or for the wrong database must never be offered as restorable. Covered by Tasks 7 and 8.
- A restore failure at any stage must leave the active database and storage unchanged and retain the pre-restore backup. Covered by Task 8.
- Local-authority mode must not replay legacy Electron financial queue entries into a second authority. Covered by Task 6.

---

## File Structure

### Runtime and configuration

- Create `src/server/local-runtime.ts` - parse, validate, and expose explicit local/cloud runtime settings.
- Create `scripts/test-local-runtime-config.ts` - runtime-mode and fail-closed configuration tests.
- Modify `src/server/production-env.ts` - preserve cloud validation and add local production rules.
- Modify `next.config.mjs` - standalone output and local-safe security headers.
- Modify `.env.example` - documented non-secret local variables.

### Storage boundary

- Create `src/server/storage/contracts.ts` - provider interfaces and shared types.
- Create `src/server/storage/path-safety.ts` - Windows-safe root containment and object-key validation.
- Create `src/server/storage/local-provider.ts` - protected local filesystem implementation.
- Create `src/server/storage/supabase-provider.ts` - current Supabase behavior behind the interface.
- Create `src/server/storage/index.ts` - provider selection with no fallback.
- Create `scripts/test-local-storage-provider.ts` - provider contract, traversal, checksum, resumable upload, and authorization tests.
- Modify `src/server/api.ts`, `src/server/graduation.ts`, `src/server/document-scanner.ts`, `src/server/research-center.ts`, `src/server/telegram.ts`, and `src/server/integration-health.ts` - replace direct storage HTTP calls with the provider.

### Health, server control, and UI

- Create `src/server/local-server-health.ts` - read-only status aggregation.
- Create `src/server/local-server-control.ts` - narrow privileged command contract and validation.
- Create `src/views/admin/local-server.tsx` - Arabic RTL administration page.
- Create `scripts/test-local-server-health.ts` - health/error contract tests.
- Create `scripts/test-local-server-ui.mjs` - route, permission, and UI contract checks.
- Modify `src/server/api.ts` - local-server admin endpoints.
- Modify `src/views/admin/index.tsx`, `src/views/admin/_layout.tsx`, and `src/views/admin/_lib.ts` - route, navigation, and permission metadata.

### Windows runtime and Electron

- Create `local-server/windows/install.ps1`, `repair.ps1`, `status.ps1`, `uninstall.ps1` - idempotent lifecycle commands.
- Create `local-server/windows/modules/AjnPaths.psm1`, `AjnServices.psm1`, `AjnSecurity.psm1`, `AjnPostgres.psm1`, `AjnCaddy.psm1` - focused setup responsibilities.
- Create `local-server/templates/Caddyfile.template` and `local-server/templates/ajn-server.env.template`.
- Create `local-server/runner/ajn-service-runner.mjs` - production server child process and structured log handling.
- Create `scripts/test-local-windows-assets.mjs` - static contracts for service, ACL, firewall, and uninstall safety.
- Modify `desktop/src/main.ts`, `desktop/src/contracts.ts`, `desktop/src/preload.cts`, `desktop/src/sync.ts`, `desktop/package.json`, `desktop/electron-builder.yml`, and `desktop/README.md`.

### Backup, restore, migration, and reconciliation

- Create `src/server/local-backup.ts` - backup orchestration and manifest model.
- Create `src/server/local-backup-verification.ts` - archive and hash validation.
- Create `scripts/local-server/backup.mjs`, `restore-isolated.mjs`, `reconcile.mjs`, `export-supabase-files.mjs`, and `preflight.mjs`.
- Create `scripts/test-local-backup.ts`, `scripts/test-local-reconciliation.ts`, and `scripts/test-local-restore-guards.mjs`.
- Create `docs/local-server/INSTALL-WINDOWS.md`, `MIGRATION.md`, `BACKUP-RECOVERY.md`, `MOBILE-LAN.md`, `OPERATIONS.md`, and `ACCEPTANCE.md`.
- Modify `package.json` with local-server commands and test gates.

---

### Task 1: Explicit Runtime Modes and Fail-Closed Configuration

**Files:**
- Create: `src/server/local-runtime.ts`
- Create: `scripts/test-local-runtime-config.ts`
- Modify: `src/server/production-env.ts`
- Modify: `.env.example`
- Modify: `package.json`

**Interfaces:**
- Produces: `getAjnRuntimeConfig(env?: NodeJS.ProcessEnv): AjnRuntimeConfig`
- Produces: `AjnRuntimeConfig = CloudRuntimeConfig | LocalRuntimeConfig`
- Local config fields: `mode`, `dataRoot`, `storageProvider`, `appBaseUrl`, `databaseUrl`, `backupRoot`, `logsRoot`, `storageRoot`
- Consumes later: Tasks 2-12 use this as the single runtime-mode authority.

- [ ] **Step 1: Write the failing runtime configuration tests**

Add assertions that cloud remains the default, local mode requires an absolute Windows data root and local PostgreSQL URL, local mode rejects Supabase fallback, cloud production retains current non-local URL restrictions, and secrets never appear in thrown messages.

- [ ] **Step 2: Run the focused test and confirm RED**

Run: `pnpm exec tsx scripts/test-local-runtime-config.ts`

Expected: FAIL because `getAjnRuntimeConfig` does not exist.

- [ ] **Step 3: Implement the discriminated runtime configuration**

Implement strict parsing in `src/server/local-runtime.ts`. Update production validation to branch only on `AJN_RUNTIME_MODE=local`; do not weaken cloud rules.

- [ ] **Step 4: Document non-secret local variables**

Add `AJN_RUNTIME_MODE`, `AJN_DATA_ROOT`, `AJN_STORAGE_PROVIDER`, `AJN_BACKUP_ROOT`, `AJN_LOG_ROOT`, and local `APP_BASE_URL` examples without real credentials.

- [ ] **Step 5: Add and run the package test command**

Run: `pnpm run test:local-runtime`

Expected: PASS.

- [ ] **Step 6: Record a no-commit checkpoint**

Review `git diff` for Task 1 files only. Do not stage or commit.

### Task 2: Standalone Next.js Local Server Runtime

**Files:**
- Modify: `next.config.mjs`
- Create: `local-server/runner/ajn-service-runner.mjs`
- Create: `scripts/test-local-server-runner.mjs`
- Modify: `package.json`

**Interfaces:**
- Consumes: `AjnRuntimeConfig` from Task 1.
- Produces: standalone build runnable on `127.0.0.1:<AJN_INTERNAL_PORT>`.
- Produces: runner health state `{ state, pid, startedAt, restartCount, lastExit }`.

- [ ] **Step 1: Write failing standalone/runner contract tests**

Assert standalone output is enabled, host defaults to `127.0.0.1`, invalid public bindings are rejected in local mode, logs are written below the configured log root, and failure restart uses bounded exponential delay.

- [ ] **Step 2: Run and confirm RED**

Run: `node scripts/test-local-server-runner.mjs`

Expected: FAIL because the runner and standalone configuration are absent.

- [ ] **Step 3: Enable standalone output without changing cloud routes**

Set `output: "standalone"`; preserve package transpilation, headers, and catch-all routes.

- [ ] **Step 4: Implement the service runner**

Spawn the standalone Next server with the validated local environment, capture stdout/stderr to rotating files, expose process state through a local-only status file, and terminate children cleanly on service stop.

- [ ] **Step 5: Verify focused contracts and build**

Run: `pnpm run test:local-server-runner`

Run: `pnpm run build`

Expected: both PASS and `.next/standalone/server.js` exists.

- [ ] **Step 6: Record a no-commit checkpoint**

Do not stage or commit.

### Task 3: Storage Provider Contract and Safe Local Filesystem

**Files:**
- Create: `src/server/storage/contracts.ts`
- Create: `src/server/storage/path-safety.ts`
- Create: `src/server/storage/local-provider.ts`
- Create: `src/server/storage/index.ts`
- Create: `scripts/test-local-storage-provider.ts`

**Interfaces:**
- Produces: `AjnStorageProvider` from the approved design.
- Produces: `createStorageProvider(config: AjnRuntimeConfig): AjnStorageProvider`.
- Produces: immutable object reference format `ajn-local://<category>/<objectId>`.
- Consumes: Task 1 runtime config.

- [ ] **Step 1: Read `writing-good-tests.md` and define regression causes**

For each test, name the production regression that would make it fail: provider fallback, traversal, partial-file publication, checksum mismatch, unauthorized open, or duplicate session finalization.

- [ ] **Step 2: Write failing provider contract tests**

Use a temporary data root. Test atomic write, original metadata, SHA-256 verification, safe categories, 40 MB streamed file, resumable chunks, duplicate finalization idempotency, traversal variants, unauthorized reads, and cleanup limited to expired temp sessions owned by the test run.

- [ ] **Step 3: Run and confirm RED**

Run: `pnpm exec tsx scripts/test-local-storage-provider.ts`

Expected: FAIL because provider files do not exist.

- [ ] **Step 4: Implement path safety and the local provider**

Use generated object IDs, normalized relative keys, real-path containment checks, exclusive file creation, temp files, fsync where supported, atomic rename, and JSON metadata beside content or in a protected provider index. Never accept client absolute paths.

- [ ] **Step 5: Implement provider selection without fallback**

Local mode + local provider selects filesystem; cloud + Supabase selects the later Supabase adapter. Any invalid combination throws a safe startup error.

- [ ] **Step 6: Run provider tests**

Expected: PASS with temporary data fully cleaned after the run.

- [ ] **Step 7: Record a no-commit checkpoint**

Do not stage or commit.

### Task 4: Wrap Existing Supabase Storage and Preserve API Contracts

**Files:**
- Create: `src/server/storage/supabase-provider.ts`
- Create: `scripts/test-storage-provider-selection.ts`
- Modify: `src/server/api.ts`
- Modify: `src/server/graduation.ts`
- Modify: `src/server/document-scanner.ts`
- Modify: `src/server/research-center.ts`
- Modify: `src/server/telegram.ts`
- Modify: `src/server/integration-health.ts`
- Modify: `scripts/verify-large-image-upload.mjs`
- Modify: `scripts/verify-research-center.mjs`
- Modify: `scripts/verify-graduation-media-gallery.mjs`

**Interfaces:**
- Consumes: `AjnStorageProvider` from Task 3.
- Produces: Supabase adapter behavior equivalent to the current HTTP calls.
- Preserves: existing `/api/uploads/images/init|status|chunk` request/response contracts and stored URLs in cloud mode.

- [ ] **Step 1: Inventory every direct storage caller and list blast radius**

Record all direct `/storage/v1` usages before editing. Confirm callers in API, graduation, document scanner, research, Telegram, group photos, and health checks.

- [ ] **Step 2: Write failing provider-selection and cloud compatibility tests**

Assert cloud mode chooses Supabase, local mode chooses filesystem, missing selected credentials fail closed, and current upload response shapes remain unchanged.

- [ ] **Step 3: Run and confirm RED**

Run: `pnpm exec tsx scripts/test-storage-provider-selection.ts`

- [ ] **Step 4: Move current Supabase operations behind the adapter**

Move behavior without changing bucket names, signed/public URL rules, resumable protocol, or authorization.

- [ ] **Step 5: Replace callers incrementally**

Change one module at a time. After each module, run its existing focused verification before proceeding.

- [ ] **Step 6: Add local authenticated file-serving behavior**

Resolve `ajn-local://` references only server-side after the same business authorization used for the owning record. Return streamed responses with safe content headers and no directory disclosure.

- [ ] **Step 7: Run storage and existing upload regression suites**

Run:

```text
pnpm run test:large-image-upload
pnpm run test:graduation-media
pnpm run test:research-center
pnpm run test:staff-portal-auth
```

Expected: PASS.

- [ ] **Step 8: Record a no-commit checkpoint**

Do not stage or commit.

### Task 5: Local Server Health APIs and Administrator Page

**Files:**
- Create: `src/server/local-server-health.ts`
- Create: `src/views/admin/local-server.tsx`
- Create: `scripts/test-local-server-health.ts`
- Create: `scripts/test-local-server-ui.mjs`
- Modify: `src/server/api.ts`
- Modify: `src/views/admin/index.tsx`
- Modify: `src/views/admin/_layout.tsx`
- Modify: `src/views/admin/_lib.ts`
- Modify: `package.json`

**Interfaces:**
- Produces: `getLocalServerHealth(actor): Promise<LocalServerHealth>`.
- API: `GET /api/admin/local-server/status`.
- API: `POST /api/admin/local-server/health-check`.
- Route: `/admin/local-server` labelled `إدارة السيرفر المحلي`.

- [ ] **Step 1: Write failing health and permission tests**

Assert admin permission is required, cloud mode returns 404/feature-disabled without leaking host data, database failure returns structured degraded state rather than empty success, active devices come from authenticated session/device activity, and secrets/absolute private paths are redacted.

- [ ] **Step 2: Run and confirm RED**

Run: `pnpm exec tsx scripts/test-local-server-health.ts`

Run: `node scripts/test-local-server-ui.mjs`

- [ ] **Step 3: Implement read-only health aggregation**

Collect application uptime/version, database latency, storage availability/free space, backup summary, runtime mode, safe local addresses, and recent authenticated devices. Bound every probe with a timeout.

- [ ] **Step 4: Add API endpoints using AJN error contracts**

Use request IDs, safe server logging, correct status codes, and existing admin authorization infrastructure.

- [ ] **Step 5: Build the RTL page from existing AJN components**

Add cards, status badges, last backup, storage usage, local URL, QR code, and disabled action placeholders until Task 8 supplies the commands.

- [ ] **Step 6: Run tests and focused typecheck**

Expected: PASS.

- [ ] **Step 7: Record a no-commit checkpoint**

Do not stage or commit.

### Task 6: Electron Local-Authority Mode and Safe Queue Cutover

**Files:**
- Create: `scripts/test-desktop-local-authority.mjs`
- Modify: `desktop/src/main.ts`
- Modify: `desktop/src/contracts.ts`
- Modify: `desktop/src/preload.cts`
- Modify: `desktop/src/sync.ts`
- Modify: `desktop/README.md`
- Modify: `desktop/electron-builder.yml`
- Modify: `desktop/package.json`
- Modify: `package.json`

**Interfaces:**
- Produces: `DesktopRuntimeMode = "cloud-client" | "local-authority"`.
- Produces: local control IPC for read-only status and approved service operations.
- Preserves: existing printing and secure Chromium session.

- [ ] **Step 1: Write failing desktop mode tests**

Assert packaged local-authority defaults to the configured local HTTPS origin, rejects non-approved origins, disables cloud replay, refuses startup with pending financial queue entries unless reconciliation status is recorded, and never exposes raw command execution to the renderer.

- [ ] **Step 2: Run and confirm RED**

Run: `node scripts/test-desktop-local-authority.mjs`

- [ ] **Step 3: Add explicit desktop runtime mode**

Preserve current cloud-client behavior for existing installations. Local-authority mode opens the local origin and treats the LAN server as the only authority.

- [ ] **Step 4: Add queue cutover guard**

Expose counts and entity types for review. Require a recorded `queue_reconciled_at` marker before local-authority mode. Never auto-discard or auto-replay queued financial mutations.

- [ ] **Step 5: Preserve print and update behavior**

Keep A4/80mm/58mm printing. Keep online updater disabled; prepare offline bundle metadata only.

- [ ] **Step 6: Run desktop tests and build**

Run: `pnpm run test:desktop-local-authority`

Run: `pnpm desktop:build`

Expected: PASS.

- [ ] **Step 7: Record a no-commit checkpoint**

Do not stage or commit.

### Task 7: Immutable Backups, Manifests, Verification, and Retention

**Files:**
- Create: `src/server/local-backup.ts`
- Create: `src/server/local-backup-verification.ts`
- Create: `scripts/local-server/backup.mjs`
- Create: `scripts/test-local-backup.ts`
- Modify: `package.json`

**Interfaces:**
- Produces: `createBackup(input: BackupRequest): Promise<BackupManifest>`.
- Produces: `verifyBackup(path: string): Promise<BackupVerification>`.
- Backup set contains database dump, file snapshot, manifest, hashes, version, counts, and completion marker.

- [ ] **Step 1: Write failing backup tests**

Test new timestamped directory creation, no overwrite, incomplete-set rejection, hash mismatch rejection, redacted configuration inventory, retention preserving all non-owned/unknown files, and USB copy verification.

- [ ] **Step 2: Run and confirm RED**

Run: `pnpm exec tsx scripts/test-local-backup.ts`

- [ ] **Step 3: Implement manifest and verification first**

Require a final completion marker written only after all hashes verify. Never list incomplete directories as valid backups.

- [ ] **Step 4: Implement PostgreSQL and file backup orchestration**

Use `pg_dump --format=custom` through a fixed executable path and argument array, never a shell-built command. Snapshot local files into the same backup set and preserve metadata needed for restore.

- [ ] **Step 5: Implement retention**

Default to 14 daily, 8 weekly, and 12 monthly completed sets. Delete only backup directories created by AJN whose manifests validate and whose paths are below the configured backup root.

- [ ] **Step 6: Run tests with fake executables/temp roots**

Expected: PASS without touching any real database.

- [ ] **Step 7: Record a no-commit checkpoint**

Do not stage or commit.

### Task 8: Isolated Restore and Two-Step Active Swap

**Files:**
- Create: `scripts/local-server/restore-isolated.mjs`
- Create: `scripts/test-local-restore-guards.mjs`
- Create: `src/server/local-server-control.ts`
- Modify: `src/server/api.ts`
- Modify: `src/views/admin/local-server.tsx`

**Interfaces:**
- Produces: `inspectRestoreCandidate(path): RestoreCandidate`.
- Produces: `restoreToIsolation(candidate, target): RestoreReport`.
- Produces: explicit `prepare-swap` and `confirm-swap` control flow; no one-call active restore.

- [ ] **Step 1: Write failing restore safety tests**

Assert rejection of active/production database targets, invalid manifests, path escape, PostgreSQL version mismatch without override, missing pre-restore backup, wrong typed confirmation, and simulated restore failure leaving active paths untouched.

- [ ] **Step 2: Run and confirm RED**

Run: `node scripts/test-local-restore-guards.mjs`

- [ ] **Step 3: Implement inspect and isolated restore**

Create a unique temporary database and storage root owned by the exact restore run. Run `pg_restore --list`, restore, storage hash verification, schema checks, health checks, and reconciliation before producing a candidate report.

- [ ] **Step 4: Implement privileged two-step swap**

Create and verify a pre-restore backup, enter maintenance mode, stop writes, confirm the prepared candidate identity, swap by explicit service/helper operation, start services, and verify. On failure, retain current authority and the candidate for diagnosis.

- [ ] **Step 5: Enable dashboard actions**

Wire manual backup, candidate inspection, health check, and device viewing. Keep active restore behind typed confirmation and local administrator permission.

- [ ] **Step 6: Run safety tests**

Expected: PASS.

- [ ] **Step 7: Record a no-commit checkpoint**

Do not stage or commit.

### Task 9: Production Export, File Migration, and Financial Reconciliation Tooling

**Files:**
- Create: `scripts/local-server/preflight.mjs`
- Create: `scripts/local-server/export-supabase-files.mjs`
- Create: `scripts/local-server/reconcile.mjs`
- Create: `scripts/test-local-reconciliation.ts`
- Modify: `package.json`

**Interfaces:**
- Produces read-only preflight report.
- Produces immutable source backup/file manifests.
- Produces reconciliation report with pass/fail per invariant.
- Does not perform cutover.

- [ ] **Step 1: Write failing reconciliation tests with synthetic snapshots**

Cover table counts, sequences, orphan checks, customer/supplier balances, invoice totals, paid/remaining totals, ledger balance, Cash Box, inventory, approvals, duplicate idempotency keys, and missing file references.

- [ ] **Step 2: Run and confirm RED**

Run: `pnpm exec tsx scripts/test-local-reconciliation.ts`

- [ ] **Step 3: Implement read-only preflight guards**

Require the dedicated approved source backup/read credential. Refuse write-capable migration actions, test URLs, missing source identity, and any implicit credential fallback.

- [ ] **Step 4: Implement complete historical file export**

Inventory referenced Supabase objects, download to a staging root, preserve metadata, validate checksums/content lengths, and produce deterministic local reference mappings. Never update production records.

- [ ] **Step 5: Implement reconciliation reports**

Compare source manifest/snapshot to the isolated local restore. A mismatch returns non-zero and prevents go/no-go approval.

- [ ] **Step 6: Run synthetic tests only**

Do not point the tool at production during implementation.

- [ ] **Step 7: Record a no-commit checkpoint**

Do not stage or commit.

### Task 10: Native Windows Services, Caddy, ACLs, and Installer

**Files:**
- Create: `local-server/windows/install.ps1`
- Create: `local-server/windows/repair.ps1`
- Create: `local-server/windows/status.ps1`
- Create: `local-server/windows/uninstall.ps1`
- Create: `local-server/windows/modules/AjnPaths.psm1`
- Create: `local-server/windows/modules/AjnServices.psm1`
- Create: `local-server/windows/modules/AjnSecurity.psm1`
- Create: `local-server/windows/modules/AjnPostgres.psm1`
- Create: `local-server/windows/modules/AjnCaddy.psm1`
- Create: `local-server/templates/Caddyfile.template`
- Create: `local-server/templates/ajn-server.env.template`
- Create: `scripts/test-local-windows-assets.mjs`

**Interfaces:**
- Produces commands: `install`, `repair`, `status`, and data-preserving `uninstall`.
- Installs services: AJN Next runner, PostgreSQL, Caddy, and backup schedule.

- [ ] **Step 1: Write failing static Windows safety tests**

Assert explicit absolute targets, path containment, administrator preflight, Private-profile firewall scope, loopback PostgreSQL/Next bindings, idempotent service creation, restart-on-failure, no wildcard recursive deletion, no secret logging, and default data preservation on uninstall.

- [ ] **Step 2: Run and confirm RED**

Run: `node scripts/test-local-windows-assets.mjs`

- [ ] **Step 3: Implement focused PowerShell modules**

Use native cmdlets and argument arrays. Resolve and verify every recursive move/delete target below `C:\AJN-ERP`. Never pass filesystem lists across shells.

- [ ] **Step 4: Implement install/repair/status/uninstall workflows**

Preflight OS/admin/disk/ports/network, create ACLs, configure existing-or-new PostgreSQL safely, install app/Caddy services, schedule backups, set firewall rules, and print the LAN URL. Preserve all data by default on uninstall.

- [ ] **Step 5: Implement local CA and Caddy configuration**

Bind Caddy on the private LAN HTTPS endpoint, proxy to loopback Next.js, and export the CA certificate plus a fingerprint for device enrollment.

- [ ] **Step 6: Run static safety tests on every script**

Expected: PASS.

- [ ] **Step 7: Run installation in an isolated Windows test VM**

Verify install, repair, service restart, reboot startup, certificate generation, firewall scope, status, and uninstall-with-data-preservation. Never run installer tests against the production shop machine during implementation.

- [ ] **Step 8: Record a no-commit checkpoint**

Do not stage or commit.

### Task 11: Offline Update Bundle and Rollback

**Files:**
- Create: `local-server/windows/update.ps1`
- Create: `local-server/manifest.schema.json`
- Create: `scripts/build-local-server-bundle.mjs`
- Create: `scripts/test-local-update-bundle.mjs`
- Modify: `desktop/electron-builder.yml`
- Modify: `package.json`

**Interfaces:**
- Produces a versioned bundle containing compatible Next.js runtime, Electron installer, service configuration, checksums, and manifest.
- Produces offline update with pre-update backup and binary rollback.

- [ ] **Step 1: Write failing bundle/update tests**

Assert checksum verification, version compatibility, downgrade refusal without override, pre-update backup requirement, previous-binary retention, health-check rollback, and no online update dependency.

- [ ] **Step 2: Run and confirm RED**

Run: `node scripts/test-local-update-bundle.mjs`

- [ ] **Step 3: Implement deterministic bundle creation**

Build standalone Next and Electron artifacts, generate checksums and manifest, and exclude secrets/data/backups.

- [ ] **Step 4: Implement safe offline update**

Verify package, back up, enter maintenance, replace versioned binaries, restart, health-check, and revert binaries on failure. Never roll back database data automatically.

- [ ] **Step 5: Verify in isolated Windows VM**

Test upgrade, interrupted upgrade, invalid bundle, and health-failure rollback.

- [ ] **Step 6: Record a no-commit checkpoint**

Do not stage or commit.

### Task 12: Documentation and Operator Runbooks

**Files:**
- Create: `docs/local-server/INSTALL-WINDOWS.md`
- Create: `docs/local-server/MIGRATION.md`
- Create: `docs/local-server/BACKUP-RECOVERY.md`
- Create: `docs/local-server/MOBILE-LAN.md`
- Create: `docs/local-server/OPERATIONS.md`
- Create: `docs/local-server/ACCEPTANCE.md`
- Modify: `desktop/README.md`

**Interfaces:**
- Produces install, repair, migration, backup, restore, mobile trust, daily operations, and acceptance instructions matching implemented commands.

- [ ] **Step 1: Write docs from verified commands only**

Document prerequisites, exact commands, expected output, safe stop points, rollback, and prohibited production actions.

- [ ] **Step 2: Document mobile enrollment**

Provide Android, iPhone, iPad, and Windows certificate trust instructions, hostname and IP fallback, QR access, camera/PWA verification, and certificate removal.

- [ ] **Step 3: Document migration and reconciliation**

Make backup, validation, isolated restore, record/financial comparison, file migration, queue drain, approval, and cutover separate explicit steps.

- [ ] **Step 4: Dry-run every non-destructive command in a clean checkout/VM**

Correct documentation that differs from actual behavior.

- [ ] **Step 5: Record a no-commit checkpoint**

Do not stage or commit.

### Task 13: Full Regression, Offline Acceptance, and Release Decision

**Files:**
- Create: `docs/local-server/TEST-RESULTS.md`
- Create: `docs/local-server/KNOWN-LIMITATIONS.md`
- Create: `docs/local-server/GO-NO-GO.md`
- Modify: `docs/local-server/ACCEPTANCE.md`

**Interfaces:**
- Produces evidence-backed go/no-go report.
- Does not deploy or cut over.

- [ ] **Step 1: Run focused local-server suites**

Run all tests added in Tasks 1-11 and record command, timestamp, result, environment, and artifact version.

- [ ] **Step 2: Run mandatory repository gates**

Run:

```text
pnpm run typecheck
pnpm run build
pnpm run verify:critical
pnpm run test:payment-state
```

Expected: PASS. Any failure blocks completion and release.

- [ ] **Step 3: Evaluate isolated database write coverage**

If `AJN_ENV=test`, `ALLOW_TEST_WRITES=true`, and a separately verified `TEST_DATABASE_URL` are configured, run `pnpm run test:save-smoke` and `pnpm run verify:strict`. Otherwise record both as **SKIPPED - isolated test database unavailable**, never passed.

- [ ] **Step 4: Run Windows service and recovery acceptance**

In the isolated VM: boot startup, kill/restart, PostgreSQL interruption, power interruption simulation, low-disk behavior, Caddy/HTTPS, backup schedule, USB export, restore drill, update rollback, and data preservation on uninstall.

- [ ] **Step 5: Run complete internet-disconnection workflows**

Disconnect WAN while retaining LAN. Test booking creation, sales invoice, purchase invoice, expense, financial approval, canonical payment state, Cash Box, inventory, tasks, customer accounts, reports, uploads, and A4/80mm/58mm printing.

- [ ] **Step 6: Run multi-device LAN acceptance**

Test Windows, Android, iPhone, iPad, and tablet access; concurrent changes; trusted HTTPS; camera/QR; session/permission isolation; and shared current data.

- [ ] **Step 7: Reconcile the isolated restored dataset**

Require all financial and record invariants to pass. Record exact mismatches if any; do not repair production or approve cutover automatically.

- [ ] **Step 8: Produce the final deliverables**

List modified files, reused APIs/components, architecture, migration, backup/recovery, Windows install, mobile connection, test results, and limitations.

- [ ] **Step 9: Issue go/no-go without release action**

Mark **NO-GO** unless every mandatory gate and isolated restore drill passes. Even **GO** means ready for owner review only; do not commit, push, deploy, migrate production, or switch traffic.

---

## Self-Review Result

- Every design section maps to Tasks 1-13.
- Cloud behavior remains the backward-compatible default until explicit local configuration.
- Storage callers are migrated through one boundary, not duplicated APIs.
- Database migration is export/restore/reconciliation only; no production writes are authorized.
- Financial, permission, audit, idempotency, payment-state, and structured-error requirements have explicit tests and release gates.
- Windows services, LAN HTTPS, Electron, backup/restore, updates, migration, mobile access, printing, offline WAN operation, and recovery are independently testable.
- User prohibition on commits overrides the usual frequent-commit workflow; every task ends in a no-commit diff checkpoint.
