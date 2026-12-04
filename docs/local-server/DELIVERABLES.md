# مخرجات تحويل AJN المحلي

## البنية

أجهزة الموظفين → Caddy HTTPS داخل Private LAN → Next.js standalone على `127.0.0.1:3000` → PostgreSQL محلي على loopback + تخزين ملفات تحت `C:\AJN-ERP\Data`. Electron يعمل `local-authority` ولا يعيد تشغيل طابور Cloud. لا يتطلب التشغيل اليومي Vercel أو Supabase Cloud.

## الملفات الرئيسية المعدلة/المضافة

- Runtime/Storage: `src/server/local-runtime.ts`, `src/server/storage/*`, `src/server/local-server-health.ts`.
- Backup/Restore/Reconciliation: `src/server/local-backup.ts`, `local-backup-verification.ts`, `local-server-control.ts`, `local-reconciliation.ts`, و`scripts/local-server/*`.
- واجهة/API: `src/views/admin/local-server.tsx`, `src/views/admin/sync-center.tsx`, `src/server/api.ts`.
- Electron: `desktop/src/runtime.ts`, `main.ts`, `sync.ts`, `database.ts`, `contracts.ts`, `preload.cts`, و`electron-builder.yml`.
- Windows: `local-server/windows/*.ps1`, `modules/*.psm1`, `local-server/templates/*`.
- Update: `scripts/build-local-server-bundle.mjs`, `local-server/manifest.schema.json`, `windows/update.ps1`.
- Tests: `scripts/test-local-*.ts|mjs`.
- Runbooks: جميع ملفات `docs/local-server/`.
- Windows artifacts: `desktop/release/AJN-Setup.exe`, `desktop/release/AJN-Portable.exe`.
- Offline server bundle: `output/AJN-ERP-Local-1.0.4.zip` مع `manifest.json` وبصمات SHA-256 لكل ملف.
- Offline Windows x64 dependencies: `output/AJN-Windows-Runtime-1.0.3.zip`.

## ما أعيد استخدامه

- واجهة AJN العربية RTL ومكونات الإدارة الحالية.
- Next.js API/business logic وDrizzle/PostgreSQL schema.
- صلاحيات الموظفين، الموافقات المالية، audit logs، idempotency والمصالحة القياسية للمدفوعات.
- قوالب الطباعة A4/80mm/58mm وجسر Electron الآمن.
- عقود رفع الملفات الحالية مع اختيار Supabase في cloud وfilesystem في local.

## إجراءات التشغيل

- التثبيت: `INSTALL-WINDOWS.md`.
- النقل والمقارنة: `MIGRATION.md`.
- النسخ والاستعادة: `BACKUP-RECOVERY.md`.
- الهواتف والشهادة: `MOBILE-LAN.md`.
- التشغيل والتحديث: `OPERATIONS.md`.
- القبول والنتائج: `ACCEPTANCE.md`, `TEST-RESULTS.md`, `KNOWN-LIMITATIONS.md`, `GO-NO-GO.md`.

لم يحدث Commit أو Push أو Deploy أو تغيير Production أو Cutover.
