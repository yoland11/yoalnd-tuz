# نتائج اختبار السيرفر المحلي

التاريخ: 2026-11-24 إلى 2026-11-25 — Asia/Baghdad  
البيئة: Windows workspace، اختبارات الملفات/النسخ على مجلدات مؤقتة، بدون كتابة على Production.

## ناجح

- `test:local-runtime`
- `test:local-server-runner`
- `test:local-storage`
- `test:storage-provider-selection`
- `test:local-file-serving`
- `test:local-server-health`
- `test:local-server-ui`
- `test:desktop-local-authority`
- `test:local-backup`
- `test:local-restore`
- `test:local-reconciliation`
- `test:local-windows-assets`
- `test:local-update-bundle`
- `pnpm run typecheck`
- `pnpm run build`
- `pnpm run verify:critical`
- `pnpm run test:payment-state`
- `pnpm run verify:strict` و`test:save-smoke` على PostgreSQL 16.16 معزول: **PASS**. رقم الاختبار `TEST-20261125065808-ZOP9F0`، ورمز الخروج 0. اجتازت Phase 2 وPhase 3 واختبارات عدم التكرار والتراجع وموافقات الأقساط.
- تحليل PowerShell: 16 ملفاً `.ps1/.psm1` دون أخطاء syntax، بما فيها سكربت PostgreSQL التجريبي.
- Electron Windows unpacked package: **PASS**.
- Electron NSIS installer: **PASS** — `desktop/release/AJN-Setup.exe`.
- Electron portable executable: **PASS** — `desktop/release/AJN-Portable.exe`.
- الإصدار التجريبي الحالي للسيرفر هو `1.0.3`. تطابقت بصمات 11,666 ملفاً. استجابت نسخة خارج المستودع لفحص الصحة وملفات JavaScript وملف تعريف التطبيق، ثم عادت للاستجابة تلقائياً بعد إيقاف عملية Next التي أنشأها الاختبار.
- حزمة `1.0.3` نفذت `backup.mjs` و`verify-backup.mjs` ضد PostgreSQL 16.16 مؤقت. أُعيدت الاستعادة إلى قاعدة اختبار ثانية واستُرجع صفّان بإجمالي دقيق `54.00`، وتطابقت بصمة المرفق.
- Caddy 2.11.9 قبل الإعداد الناتج من PowerShell على منفذ 8443. تجربة منفصلة مرّرت طلب HTTPS بنجاح إلى حزمة AJN عبر شهادة اختبار تحقّق منها العميل. تثبيت الخدمة وثقة الشهادة على أجهزة المحل ضمن فحص القبول الميداني.

## متوقف بيئياً / SKIPPED

- اختبار Windows VM للخدمات/reboot/firewall/certificate/restore/update: **NOT RUN — isolated VM unavailable**.
- اختبار أجهزة Android/iPhone/iPad والشبكة الفعلية والطابعات: **NOT RUN — hardware/LAN environment unavailable**.

## تجربة جهاز Windows المختار

- الحزمة `1.0.4` اجتازت تشغيل PostgreSQL من إعداد المنفذ الخاص، والنسخ والاستعادة، وتشغيل Next وإعادته بعد إيقاف العملية، وتسجيل الدخول والخروج وإبطال جلسة المدير عبر HTTPS بشهادة محلية مؤقتة. جرت جميع الكتابات على قاعدة مصطنعة، ثم أُوقفت عمليات الاختبار.
- منفذ PostgreSQL الافتراضي `5432` مستخدم على الجهاز. منفذ `15432` كان متاحاً وقت الفحص، ويدعم المثبت الجديد اختياره وصيانته. تجربة الإعداد رفضت تغيير منفذ قاعدة AJN قائمة بصمت.
- تصنيف Wi-Fi الحالي `Public`. تسجيل خدمات Windows يحتاج نافذة موافقة UAC، واختبار وصول الهواتف ينتظر تأكيد أن الشبكة خاصة بالمحل.
- على جهاز المحل، اشتغلت خدمات `AJN-ERP` و`AJN-Caddy` و`AJN-PostgreSQL` بوضع التشغيل التلقائي، ونجحت تجربة الدخول والنسخ المجدول. عنوان Windows المحلي `https://127.0.0.1:18443`.
- في الإصدار `1.0.5` يقرأ فحص الصحة مجلدات النسخ المكتملة وبيان ملفاتها، ويميز نسخة أحدث غير مكتملة. نجح اختبار الانحدار و`verify:strict` بما فيه `test:save-smoke` على PostgreSQL معزول. طُبّق تحديث ملفات البرنامج على جهاز Windows التجريبي بعد التحقق من النسخة السابقة. أظهر فحص اللوحة من جلسة مدير أن القاعدة والتخزين والنسخ الاحتياطي بحالة `ok` وأن آخر نسخة المجدولة مؤرخة في 2026-11-25. بقيت الخدمات الثلاث مستمعة على loopback أثناء التحقق.
- تفعيل وصول الهواتف إلى شبكة `Alijan` لم يُنفذ. Windows يصنفها `Public`، ورفضت المراجعة التلقائية إضافة قاعدة وصول حتى يتأكد أنها شبكة المحل الخاصة.
- بعد تأكيد المالك أن `Alijan` شبكة المحل الخاصة، ضُبط ملف Windows على `Private` وتحقّقنا عبر HTTPS من صفحة دخول AJN وفحص الصحة على `192.168.0.181:18443`. بقي PostgreSQL على `127.0.0.1:15432` وNext.js على `127.0.0.1:3000`. الاختبار من هاتف فعلي وتثبيت عنوان IP في الراوتر ما زالا معلقين.
- نجح اختبار حزمة `1.0.6` وPostgreSQL معزول مع حجب اتصالات TCP خارج loopback داخل عمليات Node الخاصة بالاختبار. نجح الدخول المحلي، وإنشاء فاتورة بيع وإعادة الطلب دون تسجيل فاتورة ثانية، وظهر خصم المخزون مرة واحدة. نجح فحص 296 منتجاً عبر HTTPS واستعادة نسخة قاعدة اختبار ومرفق. فصل إنترنت المحل الفعلي خارج نطاق هذه المحاكاة.

سجلت تجربة العقود تحذيرات من موفر التخزين السحابي المصطنع عند حفظ نسخ PDF الثانوية، وتحققت من توليد PDF بالخطوط المحلية. اختبار HTTPS والنسخ محليان. اختبار قطع اتصال المحل بالإنترنت ما زال معلقاً.

هذه النتائج تثبت العقود البرمجية والبناء، لكنها لا تثبت جاهزية Cutover الفعلية بدون البنود المتوقفة أعلاه.

## بصمات ملفات Windows

- `AJN-ERP-Local-1.0.3.zip` — SHA-256: `68A8FAC069DA16CD9C053A55F9D499D32C1C58A6E359C1AB7538252C823C1395`
- `AJN-ERP-Local-1.0.4.zip` — SHA-256: `0CB2F87C43A1C8C593FEAD8FDE6A337CFD442DF08EC68B85421A45FA784593D1`. تطابقت بصمات 11,666 ملفاً.
- `AJN-Windows-Runtime-1.0.3.zip` — SHA-256: `82423222DEE996346C04DF068A0114CD89E959B1C62C36F516BDA65B1271D23C`

- `AJN-Setup.exe` — SHA-256: `8E790DB393729D909E44AD27EA26D8793636623C91E62B18BF1E3D9A8EBCB9F5`
- `AJN-Portable.exe` — SHA-256: `205D6C61F51E8BD28DE9D76D4CFC60BE76C9391342D60C8AB90734C03D4F0DB6`

الملفان غير موقعين رقمياً، لذلك قد يعرض Windows SmartScreen تحذيراً إلى أن تتوفر شهادة Code Signing موثوقة.
