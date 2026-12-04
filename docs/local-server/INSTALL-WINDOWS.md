# تثبيت AJN ERP على Windows

> لا تنفذ هذه الخطوات على جهاز المحل قبل نجاح تجربة كاملة على جهاز Windows 10/11 اختباري. لا تغيّر ربط الإنتاج ولا بياناته.

## المتطلبات

- Windows 10/11 x64 محدث، حساب Administrator، عنوان IP محلي ثابت، وقرص NTFS بمساحة كافية.
- حزمة AJN المحلية وأرشيف متطلبات Windows x64، وكلاهما موثق ببصمة SHA-256 في `TEST-RESULTS.md`.
- نسخة مصدر مكتملة ومتحقق منها، وكلمة مرور PostgreSQL محلية قوية غير مكتوبة داخل المستودع.

## ملفات التسليم الحالية

- مثبت تطبيق Windows: `desktop/release/AJN-Setup.exe`.
- نسخة محمولة: `desktop/release/AJN-Portable.exe`.
- حزمة السيرفر المحلي: `output/AJN-ERP-Local-1.0.4.zip`.
- متطلبات التشغيل للتثبيت دون إنترنت: `output/AJN-Windows-Runtime-1.0.3.zip`. يتضمن Node 24.22.1، PostgreSQL 16.16، Caddy 2.11.9، وWinSW 2.14.0.

مثبت Electron يثبت تطبيق سطح المكتب ولا يهيئ PostgreSQL/Caddy وخدمات السيرفر تلقائياً. تهيئة جهاز السيرفر تتم بخطوات PowerShell أدناه بعد وضع متطلبات التشغيل داخل `C:\AJN-ERP\App`. الملفات التنفيذية الحالية غير موقعة رقمياً ومخصصة للاختبار الداخلي إلى حين توقيعها واعتمادها على VM نظيف.

## تجهيز الملفات

1. انسخ الحزمة إلى وسيط محلي وافحص `manifest.json` والهاشات.
2. على جهاز الاختبار، فك ضغط الحزمتين في مجلدات مؤقتة. انقل مجلدات `app` و`tools` و`local-server` من حزمة AJN، ومحتويات أرشيف متطلبات التشغيل، إلى `C:\AJN-ERP\App`. تأكد أن `App\app\server.js` و`App\PostgreSQL\bin\postgres.exe` موجودان.
3. أنشئ `C:\AJN-ERP\Config` بصلاحيات Administrators وSYSTEM. انسخ قالب `ajn-server.env.template` إليه باسم `ajn-server.env`، واضبط رابط PostgreSQL المحلي، ورابط HTTPS المطابق لاسم السيرفر، وسرَّين مستقلين لـ`AUTH_SECRET` و`CRON_SECRET` بطول 32 محرفاً أو أكثر لكل منهما.
4. للتهيئة الأولى فقط، اكتب كلمة PostgreSQL مؤقتاً في `C:\AJN-ERP\Config\postgres-bootstrap-password.txt`. يحذف المثبت الملف بعد `initdb`. استخدم كلمة المرور نفسها داخل رابط PostgreSQL بعد ترميز الرموز الخاصة كجزء من الرابط.
5. حضّر نسخة الاختبار وفق `MIGRATION.md`. بعد تشغيل PostgreSQL لأول مرة، استعد المخطط والبيانات في قاعدة AJN الاختبارية المسماة في `DATABASE_URL` قبل اختبار تسجيل الدخول وعمليات الحفظ.

## التثبيت

من PowerShell كمسؤول:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
& 'C:\AJN-ERP\App\local-server\windows\install.ps1' -Root 'C:\AJN-ERP' -HostName 'ajn.local' -HttpsPort 443
& 'C:\AJN-ERP\App\local-server\windows\status.ps1' -Root 'C:\AJN-ERP'
```

النتيجة المتوقعة: خدمات `AJN-ERP` و`AJN-Caddy` تعمل، مهمة النسخ اليومية موجودة، والجدار الناري يسمح 443 على ملف Private فقط. لا يفتح السكربت PostgreSQL أو Next مباشرة للشبكة.

إذا كان منفذ PostgreSQL الافتراضي مستخدماً، ثبّت AJN بمنفذ مستقل. على جهاز التجربة الحالي، كان `5432` مشغولاً و`15432` متاحاً وقت الفحص. اكتب `127.0.0.1:15432` في `DATABASE_URL` وأضف `-PostgresPort 15432` إلى أوامر التثبيت والإصلاح. يبقى منفذ HTTPS مستقلاً عن منفذ PostgreSQL.

## الإصلاح والإزالة

```powershell
& .\local-server\windows\repair.ps1 -Root 'C:\AJN-ERP'
& .\local-server\windows\uninstall.ps1 -Root 'C:\AJN-ERP' -PreserveData
```

الإزالة توقف وتحذف تسجيل الخدمات والقواعد فقط، وتترك `C:\AJN-ERP\Data` كما هو. حذف البيانات غير مدعوم آلياً.

## نقطة توقف آمنة

إذا فشلت خدمة، شهادة، ACL، Firewall، أو فحص الصحة: لا تنقل الإنتاج. احتفظ بالسجلات والحزمة والنسخ، وشغّل `status.ps1` فقط.
