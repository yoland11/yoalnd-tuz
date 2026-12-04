# النسخ الاحتياطي والاستعادة

## النسخ

اضبط `AJN_BACKUP_ROOT`, `AJN_STORAGE_ROOT`, `AJN_PG_DUMP_PATH`, و`DATABASE_URL` المحلي ثم:

```powershell
pnpm run local:backup
```

كل حزمة تحتوي `database.dump`، نسخة الملفات، `manifest.json`، SHA-256، و`AJN_BACKUP_COMPLETE`. غياب العلامة أو اختلاف هاش يجعلها غير صالحة. الاحتفاظ الافتراضي: 14 يومية، 8 أسبوعية، 12 شهرية، ولا يحذف مجلدات مجهولة أو تالفة.

انسخ الحزمة المكتملة إلى USB ثم أعد فحصها. لا تكتب فوق نسخة سابقة.

## تدريب الاستعادة

```powershell
$env:AJN_RESTORE_CANDIDATE='C:\AJN-ERP\Data\Backups\AJN-...'
$env:AJN_RESTORE_ISOLATION_ROOT='C:\AJN-ERP\Data\Restore-Isolation'
$env:AJN_STORAGE_ROOT='C:\AJN-ERP\Data\Storage'
$env:AJN_ACTIVE_DATABASE_NAME='ajn'
$env:AJN_RESTORE_DATABASE_NAME='ajn_restore_drill_001'
$env:AJN_PG_RESTORE_PATH='C:\Program Files\PostgreSQL\16\bin\pg_restore.exe'
$env:AJN_CREATEDB_PATH='C:\Program Files\PostgreSQL\16\bin\createdb.exe'
$env:AJN_DROPDB_PATH='C:\Program Files\PostgreSQL\16\bin\dropdb.exe'
$env:AJN_LOCAL_DB_USER='ajn_restore_operator'
$env:AJN_LOCAL_DB_PASSWORD='SET_FOR_THIS_PROCESS_ONLY'
$env:AJN_RESTORE_VERIFY_PATH='C:\AJN-ERP\App\tools\ajn-restore-verifier.exe'
$env:AJN_BACKUP_PG_MAJOR='16'; $env:AJN_LOCAL_PG_MAJOR='16'
node .\scripts\run-tsx.mjs --tsconfig .\tsconfig.json .\scripts\local-server\restore-isolated.mjs
```

أداة التحقق المحددة يجب أن تعيد JSON يثبت `ok`, `schema`, و`reconciliation` بالقيمة `true`، وإلا تفشل الاستعادة المعزولة ولا تُصدر مرشحاً جاهزاً. لا يوجد أمر Web للاستعادة الفعالة. التبديل يحتاج نسخة ما قبل الاستعادة، Maintenance، إيقاف الكتابة، هوية مرشح وتأكيد مكتوب عبر مساعد Windows المراجع.

عند الفشل تبقى القاعدة والمسارات الفعالة كما هي. لا ترجع بيانات قاعدة البيانات آلياً عند فشل تحديث برنامج.

## التبديل ذو المرحلتين

بعد نجاح الاستعادة المعزولة والمصالحة فقط، ومن PowerShell كمسؤول:

```powershell
& .\local-server\windows\prepare-swap.ps1 -Root 'C:\AJN-ERP' -RestoreReportPath 'C:\AJN-Staging\restore-report.json' -PreRestoreBackupPath 'C:\AJN-ERP\Data\Backups\AJN-...'
& .\local-server\windows\confirm-swap.ps1 -Root 'C:\AJN-ERP' -Confirmation 'SWAP candidate-id preparation-id'
```

المرحلة الأولى تتحقق من النسخة وتربط العبارة بهوية المرشح وهاش الإعداد الفعّال. الثانية ترفض أي تغيير حدث بعد التحضير، توقف الكتابة، تبدّل إعداد قاعدة البيانات والتخزين، ثم تفحص الصحة. عند الفشل تعيد ملف الإعداد السابق وتعيد تشغيل الخدمات؛ لا تحذف القاعدة أو الملفات القديمة.
