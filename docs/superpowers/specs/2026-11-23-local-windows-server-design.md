# AJN ERP Local Windows Server Design

## Intent

Convert AJN ERP into a self-hosted, local-network business system whose authoritative runtime is a Windows 10/11 shop server, while preserving the existing Next.js UI, PostgreSQL/Drizzle schema, API handlers, permissions, financial controls, audit logs, printing, and Arabic RTL experience.

The local system must perform daily operations without internet access. The current Vercel and Supabase services remain untouched and connected until an isolated local restore, application regression test, backup/restore drill, and owner-approved cutover are complete.

## Goals

- Run the existing Next.js application in production mode on the shop Windows server.
- Use a local PostgreSQL database as the authoritative local data store.
- Store new uploads under `C:\AJN-ERP\Data\Storage` with protected application access.
- Allow concurrent access from Windows, Android, iOS, iPadOS, and tablets on the shop LAN.
- Provide trusted local HTTPS, a stable LAN address, and an access QR code.
- Start at Windows boot and restart automatically after failure or power interruption.
- Provide an administrator-only Arabic server dashboard and an Electron control console.
- Back up PostgreSQL and uploaded files daily, manually, and to a selected USB destination.
- Preserve financial transactionality, idempotency, approvals, permissions, sessions, and audit history.
- Provide a safe, read-only export and isolated restore procedure for the current Supabase database and files.

## Non-goals

- No automatic production database migration or production traffic cutover.
- No deletion, reset, mutation, or schema rewrite of the current production database.
- No replacement of working business modules or duplication of their APIs.
- No public internet exposure of the shop server.
- No independent multi-device offline database. Devices use the shared server over the LAN.
- No customer access from outside the shop network in the initial local release. Public-facing modules remain preserved and usable on the LAN, but the server is not exposed to the public internet.
- No automatic bidirectional synchronization between the future local authority and the current production authority in the initial release.
- No commit, push, deployment, or production service disconnection as part of implementation.

## Anti-goals

- Running financial operations independently in both cloud and local databases after cutover.
- Treating Electron's current SQLite queue as the business database.
- Copying Supabase service credentials into browsers or Electron renderers.
- Serving uploaded files directly from an unrestricted Windows directory.
- Restoring a backup over the active local database without an automatic pre-restore backup and explicit administrator confirmation.
- Using destructive migration commands or applying all pending migrations blindly.

## Existing Architecture Findings

- The application is Next.js 16 with a catch-all Next API route that delegates to the existing `handleApi` implementation.
- PostgreSQL access already uses `pg`, Drizzle ORM, the existing schema package, and 129 checked-in migrations.
- Employee authentication already uses bcrypt password hashes, database-backed sessions, account active state, roles, and permission checks. It is not dependent on Supabase Auth.
- The Electron application currently loads the Vercel URL. Its SQLite database contains encrypted queued mutations, settings, and a seven-copy local queue backup; it is not a complete application database.
- Desktop mutation replay already supplies durable idempotency keys and flags financial conflicts for manual review.
- Large uploads use a resumable API contract, but server-side storage implementations call Supabase Storage directly in several modules.
- Printing already supports browser output, Electron printers, A4, 80mm, and 58mm paths.
- Existing working-tree changes are unrelated user work and must be preserved.

## Approaches Considered

### Selected: Native Windows services

PostgreSQL runs as its standard Windows service. The built Next.js standalone server runs as a separate restricted Windows service. Caddy runs as a local reverse-proxy service for HTTPS. Electron becomes the local control console and opens the LAN application URL.

This approach gives the cleanest restart behavior, database tooling, Windows Event Log integration, and recovery after power loss without requiring Docker Desktop or keeping an interactive user logged in.

### Rejected: Docker Desktop

Containers give strong isolation and portability, but Docker Desktop and WSL2 add resource usage, update behavior, licensing/administrative overhead, and another required runtime for a shop workstation.

### Rejected: Embed PostgreSQL and Next.js inside Electron

This offers a superficially simple installer but couples database availability to the desktop shell. It complicates Windows service operation, upgrades, recovery, and least-privilege execution.

## Target Architecture

```text
Shop phones/tablets/computers
          |
          | HTTPS over shop LAN only
          v
  Caddy reverse proxy :443
          |
          v
  AJN Next.js service :3000
       |          |
       |          +--> LocalStorageProvider --> C:\AJN-ERP\Data\Storage
       v
  PostgreSQL service :5432 (localhost only)
          |
          +--> C:\AJN-ERP\Data\PostgreSQL

Electron Control Console
  - Opens local AJN URL
  - Reads service health through admin-only local APIs
  - Start/stop/restart through privileged local helper
  - Manual backup/export to USB
```

Only Caddy's HTTPS port is exposed to the private LAN firewall profile. PostgreSQL and Next.js bind to loopback. No router port forwarding or public DNS is configured.

## Runtime Modes

Introduce explicit runtime configuration rather than detecting locality from hostnames:

- `AJN_RUNTIME_MODE=cloud|local`, defaulting to `cloud` for backward compatibility.
- `AJN_DATA_ROOT=C:\AJN-ERP\Data` in local mode.
- `AJN_STORAGE_PROVIDER=supabase|local`, defaulting to `supabase` unless local mode is explicitly configured.
- `APP_BASE_URL=https://ajn.local` or the approved LAN hostname.
- `DATABASE_URL` points to the local PostgreSQL role and database.
- Existing cloud validation remains unchanged. Local production validation permits localhost PostgreSQL only when `AJN_RUNTIME_MODE=local` and requires the local data root, local storage provider, and strong secrets.

Cloud and local runtime settings must never silently fall back to each other. A missing local dependency returns a structured AJN service-unavailable error with a request ID.

## Next.js Service

- Use Next.js standalone output so the installed server carries only production runtime files.
- Bind the application server to `127.0.0.1:3000`; Caddy owns LAN exposure.
- Run under a dedicated least-privilege Windows account with modify access only to the AJN data, logs, and application runtime directories.
- Use a Windows service wrapper with restart-on-failure and delayed automatic startup.
- Write structured application logs to `C:\AJN-ERP\Data\Logs` with size and age retention.
- Add read-only health checks for application, database, storage, backup scheduler, disk space, and application version.

## Local PostgreSQL

- Install a supported PostgreSQL major version matching the production database major version discovered during migration preflight.
- Listen on loopback only. Do not expose port 5432 to the LAN.
- Create a dedicated database and least-privilege application role; keep the owner role out of the application environment.
- Preserve the existing Drizzle schema and migration history.
- Do not use `drizzle-kit push` for restored production data.
- Apply only reviewed, isolated, forward-compatible migrations required by the local-server feature.
- Preserve existing unique constraints, idempotency records, invoice sequences, foreign keys, transactions, and audit records.

## Production-to-Local Migration Procedure

Migration remains a separately authorized administrative operation.

1. Run a read-only production preflight: PostgreSQL version, extensions, schema version, table inventory, large objects, sequences, and storage bucket inventory.
2. Create a complete custom-format `pg_dump` using the dedicated approved backup credential.
3. Record SHA-256, dump size, timestamp, source database identifier, PostgreSQL version, and command result in a manifest.
4. Validate the archive with `pg_restore --list` and retain the original immutable dump.
5. Restore into a newly created isolated local test database, never the eventual live local database.
6. Restore roles/ownership through a reviewed mapping; never import Supabase platform roles as application owners.
7. Compare per-table record counts, sequences, required constraints, and orphan checks.
8. Compare financial control totals: customer balances, supplier balances, invoice totals, paid/remaining totals, Cash Box totals, ledger debits/credits, inventory quantities, and approval states.
9. Test the application against the isolated restored database.
10. Perform an isolated backup-and-restore drill from that restored database.
11. Produce a signed reconciliation report and request explicit owner authorization before final cutover.

No migration step updates the production database. A failed comparison stops the procedure and preserves all artifacts for diagnosis.

## Storage Abstraction

Add one server-only storage interface and reuse it from existing upload/download flows:

```ts
interface AjnStorageProvider {
  put(input: StoredObjectInput): Promise<StoredObject>;
  putChunk(input: StoredChunkInput): Promise<ChunkResult>;
  status(sessionId: string): Promise<UploadSessionStatus>;
  open(ref: StoredObjectRef, actor: StorageActor): Promise<ReadableObject>;
  exists(ref: StoredObjectRef): Promise<boolean>;
  delete(ref: StoredObjectRef, actor: StorageActor): Promise<void>;
}
```

The existing API routes remain stable. The Supabase implementation retains current cloud behavior; the local implementation writes to the filesystem. Business modules depend on the interface, not on Supabase HTTP URLs.

### Directory layout

```text
C:\AJN-ERP\Data\
  Backups\Database
  Backups\Files
  Backups\Manifests
  Storage\Customers
  Storage\Bookings
  Storage\Koshas
  Storage\Graduation
  Storage\Photography
  Storage\Products
  Storage\Employees
  Storage\Documents
  Storage\Receipts
  Storage\Tasks
  Temp\Uploads
  Logs
```

- Stored names use generated immutable object identifiers; original names, MIME types, checksums, sizes, and timestamps remain metadata.
- Paths are normalized and verified to remain below the configured root.
- Files are served through authenticated application routes, not unrestricted static hosting.
- Existing public references may remain readable during the pre-cutover migration period. Migrated records receive a deterministic local reference mapping without rewriting unrelated business history.
- Resumable upload sessions are local, checksum-verified, have bounded expiry, and use atomic rename after final validation.
- Image and task-file limits preserve the existing 100 MB image source allowance and at least 40 MB document/video allowance.

## Authentication and Authorization

- Reuse existing staff records, bcrypt hashes, session tables, role checks, and permission infrastructure.
- Preserve session invalidation, device tracking, account disabling, and password reset behavior.
- Cookies remain HTTP-only, secure under local HTTPS, same-site restricted, and rotated according to existing session rules.
- Server control APIs require both administrator permission and a local-server runtime check.
- Windows service credentials, database passwords, and TLS private keys are stored outside the repository with ACLs restricted to administrators and service accounts.
- No password rehash or account mutation occurs during database migration.

## Local HTTPS and LAN Access

- Reserve a stable IPv4 address for the server through router DHCP reservation; document a static-IP fallback.
- Use a stable hostname such as `ajn.local` only after verifying device resolution on the target router and Apple/Android devices.
- Caddy terminates HTTPS with a local CA. The setup workflow exports the CA certificate and provides platform-specific trust instructions.
- The dashboard shows both hostname and IPv4 fallback URLs and renders QR codes.
- Windows Firewall permits HTTPS only on the Private network profile and limits the scope to the shop subnet where practical.
- Camera/PWA/QR features are tested only after the CA is trusted on each device class.

## Electron Control Console

Reuse the current Electron application, printing integration, secure Chromium session, startup setting, and updater-disabled-by-default posture.

Change its packaged default URL to the configured local HTTPS origin. Add an administrator control surface that communicates with a narrow privileged helper using authenticated IPC or named pipes. The web renderer must never execute arbitrary service commands.

Controls:

- Start, stop, and restart the AJN application service.
- Display service, database, and proxy state.
- Open the local application.
- Trigger a manual backup.
- Export a selected backup to USB.
- Open logs and diagnostics.
- Display local hostname, LAN address, and QR code.

The current SQLite sync queue remains available only as a guarded compatibility feature for the Electron client. In local-authority mode, normal operations go directly to the LAN server. Financial mutations must not be queued for later replay into a second authority.

## Administrator Page: إدارة السيرفر المحلي

Add an administrator-only route using the existing AJN design system and RTL layout.

Read-only cards:

- Application service and uptime.
- PostgreSQL connectivity and latency.
- Storage root availability and free space.
- Local hostname and IP address.
- Recently active devices derived from authenticated session/device activity, not raw unauthenticated network scanning.
- Last successful database and file backup.
- Latest backup verification state.
- Application version and runtime mode.

Actions:

- `إنشاء نسخة احتياطية`
- `استعادة نسخة احتياطية`
- `فحص النظام`
- `عرض الأجهزة المتصلة`

Restore is a two-step operation: inspect/validate the selected archive, show its manifest, require typed confirmation, create a pre-restore backup, stop writes, restore into a temporary database/directory, verify it, and only then perform an explicit swap. Failure leaves the active system unchanged.

## Backup and Recovery

### Backup contents

- PostgreSQL custom-format dump.
- Uploaded-file snapshot.
- Manifest with hashes, versions, counts, source identity, application version, and completion state.
- Configuration inventory with secrets redacted.

### Scheduling and retention

- Windows Task Scheduler or the privileged helper creates a PostgreSQL backup every four hours and a complete PostgreSQL-plus-files backup daily, independently of a logged-in Electron session.
- Write into a new timestamped directory; never overwrite an existing backup.
- Default retention proposal: 14 daily, 8 weekly, and 12 monthly local backups, configurable by administrators.
- USB export copies a completed backup set, verifies hashes at destination, and never deletes the source automatically.
- Backup failure creates an administrator notification and appears prominently on the dashboard.

### Verification

- Every backup validates the PostgreSQL archive listing and all manifest hashes.
- A scheduled restore drill targets an isolated database and isolated storage path.
- Restore tooling refuses Production URLs and refuses a destination equal to the active database unless executing the explicit, confirmed swap phase.

## Installer and Windows Setup

Provide an administrator-run PowerShell setup workflow and package it with the Electron installer where safe. The setup is idempotent and supports install, repair, status, and uninstall-with-data-preservation modes.

The setup workflow:

1. Performs OS, architecture, disk, port, administrator, PostgreSQL, and network-profile preflight checks.
2. Creates `C:\AJN-ERP` directories and ACLs.
3. Installs or configures PostgreSQL without deleting an existing cluster.
4. Creates the application database and restricted role only when absent.
5. Installs the standalone Next.js runtime and Windows service.
6. Installs/configures Caddy and the local CA.
7. Adds narrowly scoped Private-profile firewall rules.
8. Installs the Electron control console.
9. Registers backup scheduling and failure recovery.
10. Runs a read-only health check and prints the local URL and QR code.

Uninstall removes binaries and services only after explicit confirmation. Business data and backups are preserved by default.

The installer assumes an administrator can approve elevation on the server. Router DHCP reservation is preferred; when router administration is unavailable, setup documents and validates a Windows static-IP fallback. Hardware-dependent PostgreSQL and retention tuning is calculated only after setup preflight records CPU, RAM, free disk, database size, and storage size.

## Failure Handling

- Application failure: Windows restarts the Next service; Caddy displays an unavailable state until health returns.
- PostgreSQL failure: application returns structured `DATABASE_ERROR` responses with request IDs; it never presents false empty data.
- Storage failure: uploads fail with a structured retryable error; database references are committed only after durable file completion where the existing transaction boundary permits.
- Low disk: uploads and backups are blocked before exhaustion; existing reads remain available.
- Power interruption: PostgreSQL WAL recovery handles committed transactions; partial upload temp files are ignored and later pruned.
- Backup failure: preserve the prior successful backup, record diagnostics, and alert administrators.
- Split authority: the system refuses cloud replay/sync in local-authority mode unless a separately designed and approved reconciliation workflow is enabled.

## Testing Strategy

All write tests use `AJN_ENV=test`, `ALLOW_TEST_WRITES=true`, and an isolated `TEST_DATABASE_URL`. No destructive test targets production.

### Automated gates

- `pnpm run typecheck`
- `pnpm run build`
- `pnpm run verify:critical`
- `pnpm run test:payment-state`
- `pnpm run test:save-smoke` only when an isolated verified test database is configured; otherwise report **SKIPPED**.
- Storage-provider contract tests run against temporary directories and the existing Supabase adapter with mocked transport only where network access would otherwise be required.
- Migration and restore tests run against isolated local PostgreSQL databases.

### Required scenario tests

- Windows boot startup and automatic recovery after process termination.
- Local PostgreSQL connection loss and recovery.
- Concurrent users creating and reading shared records.
- Complete internet disconnection with LAN still active.
- Booking creation, sales and purchase invoices, expense submission, financial approval, payment reconciliation, Cash Box, inventory, tasks, customer accounts, and reports.
- File uploads above 40 MB where supported, interrupted/resumed upload, unauthorized download denial, and checksum mismatch rejection.
- A4, 80mm, and 58mm printing.
- Employee permission boundaries and administrator-only server controls.
- Database and file backup, checksum verification, isolated restoration, and recovery after power interruption.
- Android, iPhone, iPad, tablet, and Windows access over trusted local HTTPS.

## Controlled Delivery Phases

### Phase 1: Architecture and configuration foundation

Add explicit runtime modes, local-safe environment validation, standalone build support, health contracts, and detailed deployment documentation. No production behavior changes by default.

### Phase 2: Local storage provider

Introduce the storage interface, wrap the existing Supabase behavior, add the local provider, and migrate each existing storage caller to the interface while preserving API contracts.

### Phase 3: Native Windows runtime

Add service runner configuration, Caddy configuration generation, ACL/firewall/setup scripts, log management, and Electron local-origin control.

### Phase 4: Backup, restore, and migration tooling

Add immutable backup sets, manifests, validation, isolated restore, reconciliation reports, USB export, and production read-only export instructions.

### Phase 5: Server dashboard

Add the restricted Arabic dashboard, read-only health/device/storage data, and privileged actions through narrow server-control APIs/helper IPC.

### Phase 6: Full regression and acceptance

Run automated gates, isolated write-path tests, Windows service tests, LAN/mobile/HTTPS tests, offline-internet tests, printing tests, and backup/restore drills. Produce a go/no-go report. Production cutover remains a separate explicit approval.

## Cutover Safety

The first local release is installed and tested against an isolated restored copy. Vercel and Supabase remain operational. Immediately before an approved cutover, normal writes must be paused, a final read-only export taken, reconciliation rerun, and the chosen authority clearly declared. The previous cloud system becomes read-only or remains disconnected only after explicit owner authorization.

Rollback before local writes begin is simply returning users to the unchanged cloud URL. After local writes begin, rollback requires an approved data-reconciliation procedure; blindly pointing users back to the stale cloud database is forbidden.

Before cutover, all historical Supabase-hosted files referenced by retained records must be downloaded, checksum-verified, and mapped to local storage. A lazy migration that still needs internet after cutover is not accepted for the initial release.

The Electron mutation queue must be drained and reconciled against the cloud authority before the final export. Any remaining operation is reviewed individually; financial operations are never replayed automatically across authorities. In local-authority mode, the legacy cloud queue is disabled for normal operations.

Application updates are delivered as versioned, checksum-verified offline installation bundles, normally transferred by USB. The update workflow takes a pre-update backup, verifies package provenance, updates the Next.js service and Electron console as one compatible release, runs health checks, and retains the previous application binaries for rollback. No Vercel subscription or online update channel is required.

## Deliverables

- Modified-file inventory and blast-radius notes.
- Reused component/API inventory.
- Local architecture and security documentation.
- Database export, restore, reconciliation, and cutover runbooks.
- Backup, verification, retention, USB export, and recovery runbooks.
- Windows installation/repair/uninstall instructions.
- Android/iOS/iPadOS/Windows LAN and certificate instructions.
- Automated and manual test evidence.
- Known limitations and explicit go/no-go status.

## Known Initial Limitations

- External integrations such as WhatsApp providers, Telegram, AI research providers, geocoding/weather, and remote update feeds still require internet. They must fail gracefully without blocking core business operations.
- Push notifications outside the LAN may not work without an internet-accessible push service.
- Local CA trust must be installed on each mobile device for secure-camera/PWA features.
- `.local` hostname resolution depends on device/router multicast DNS support; the stable IPv4 URL remains the fallback.
- The initial design intentionally avoids automatic cloud/local bidirectional synchronization because it creates unacceptable financial split-brain risk.
- Customers outside the shop network cannot open store, tracking, invitation, gallery, or account pages in the initial local-only release. Adding external access later requires a separately approved public-edge design and must not expose the local database or Windows server directly.

## Owner Decision Recorded

On 2026-11-23, the owner selected the native Windows-services approach over Docker Desktop and an Electron-embedded server.

On 2026-11-23, the owner prioritized complete independence from Vercel and paid cloud subscriptions. The initial release is therefore LAN-only, migrates all required historical files before cutover, uses four-hour database backups plus daily full backups, distributes updates through offline verified bundles, and disables cross-authority Electron replay after queue reconciliation.
