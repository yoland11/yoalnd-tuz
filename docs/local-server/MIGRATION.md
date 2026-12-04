# نقل AJN إلى السيرفر المحلي

النقل عملية قراءة ونسخ ومقارنة. الأدوات لا تحدّث إنتاج Supabase ولا تنفذ Cutover.

1. صفّر طابور Electron القديم أو راجعه وسجّل المصالحة من مركز المزامنة.
2. استخدم اعتماد مصدر مخصصاً للقراءة فقط، مختلفاً عن `DATABASE_URL` و`TEST_DATABASE_URL`.
3. أنشئ تقرير preflight جديداً (المسار يجب ألا يكون موجوداً):

```powershell
$env:AJN_MIGRATION_SOURCE_ACCESS='read-only'
$env:AJN_MIGRATION_SOURCE_DATABASE_URL='postgresql://READ_ONLY@SOURCE/ajn'
$env:AJN_MIGRATION_SOURCE_ID='supabase-production-reviewed'
pnpm run local:migration:preflight -- C:\AJN-Staging\preflight.json
```

4. أنشئ نسخة مصدر كاملة وتحقق منها قبل أي استعادة.
5. صدّر قائمة الملفات التاريخية ثم الملفات إلى Staging باستخدام اعتماد تخزين للقراءة فقط:

```powershell
$env:AJN_MIGRATION_STORAGE_ACCESS='read-only'
$env:AJN_MIGRATION_STORAGE_URL='https://PROJECT.supabase.co'
$env:AJN_MIGRATION_STORAGE_READ_TOKEN='READ_ONLY_TOKEN'
pnpm run local:migration:export-files -- C:\AJN-Staging\inventory.json C:\AJN-Staging\files
```

6. استعد قاعدة البيانات والملفات إلى أسماء ومسارات معزولة فقط عبر `restore-isolated.mjs`.
7. أنشئ Snapshot للمصدر والنسخة المعزولة، ثم شغّل:

```powershell
pnpm run local:migration:reconcile -- source.json target.json C:\AJN-Staging\files\export-manifest.json reconciliation.json
```

يجب أن ينجح: أعداد الجداول، sequences، الأيتام، أرصدة الزبائن والموردين، إجماليات الفواتير والمدفوع والمتبقي، توازن القيود، الصندوق، المخزون، الموافقات، idempotency والملفات.

أي اختلاف يعني **NO-GO**. لا تصلح الإنتاج آلياً ولا تبدّل مسار العمل. التبديل يحتاج موافقة المالك بعد تجربة Windows كاملة ونسخة ما قبل التبديل.
