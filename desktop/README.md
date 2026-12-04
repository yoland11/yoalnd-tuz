# AJN Windows Desktop

تطبيق Electron يفتح لوحة إدارة AJN الحالية، ويدعم نمطين منفصلين. لا يحتوي التطبيق على Service Role أو أي مفتاح سري:

- `cloud-client`: الوضع القديم المتصل بالخادم السحابي، ويحتفظ بطابور SQLite للمزامنة.
- `local-authority`: يتصل بسيرفر AJN داخل شبكة المحل، ولا يعتمد على Vercel أو Supabase Cloud ولا ينشئ أو يعيد تشغيل طابور مزامنة.

## التشغيل

```bash
pnpm desktop:dev
```

يمكن توجيه وضع العميل السحابي إلى رابط مختلف عند الحاجة:

```bash
AJN_DESKTOP_URL=https://example.com/admin/dashboard pnpm desktop:dev
```

الرابط الافتراضي في النسخة المنشورة هو `https://alijan-koshat.vercel.app/admin/dashboard`.

لتشغيل نسخة السيرفر المحلي استخدم رابط HTTPS محلياً فقط:

```powershell
$env:AJN_DESKTOP_MODE = "local-authority"
$env:AJN_DESKTOP_URL = "https://ajn.local/admin/dashboard"
pnpm desktop:dev
```

يقبل `local-authority` فقط `localhost` أو اسم ينتهي بـ `.local` أو عنوان IPv4 خاصاً داخل الشبكة، ويشترط HTTPS. لا يقبل رابطاً عاماً أو بيانات دخول داخل الرابط.

## البناء

```bash
pnpm run typecheck
pnpm run build
pnpm desktop:build
pnpm desktop:dist
```

النواتج المتوقعة داخل `desktop/release`:

- `AJN-Setup.exe`: مثبت Windows مع اختصار سطح المكتب وقائمة Start.
- `AJN-Portable.exe`: نسخة محمولة.

يمكن بناء ملفات Windows على جهاز Windows أو CI مخصص لـ Windows. بناء `desktop:build` على macOS ينتج حزمة macOS للاختبار المحلي، بينما `desktop:dist` يستهدف Windows x64 صراحة.

لتثبيت التطبيق المخصص لسيرفر AJN على نفس جهاز Windows، استخدم
`AJN-Local-Setup.exe` من `desktop/release-local-workstation`. يضيف اختصار **AJN Local**
إلى سطح المكتب وقائمة ابدأ ويفتح `https://127.0.0.1:18443/admin/login`.
له مجلد تثبيت وملف مستخدم مستقلان عن تطبيق AJN السحابي. لبنائه من `desktop`:

```powershell
pnpm run compile
pnpm exec electron-builder --config electron-builder.local.yml --win nsis --x64
```

## العمل دون إنترنت

في `local-authority` تبقى كل العمليات على سيرفر المحل وقاعدة PostgreSQL المحلية، ويمكن لأجهزة الشبكة العمل دون إنترنت. الطباعة المحلية تبقى متاحة، والتحديث السحابي وطابور إعادة إرسال العمليات معطلان.

في `cloud-client`، بعد فتح صفحات الإدارة مرة واحدة، يحتفظ Service Worker بنسخة واجهة أساسية. داخل Electron تُحفظ عمليات JSON المدعومة محلياً أولاً في SQLite ثم تزامن تلقائياً:

- طلبات المتجر والإيجار.
- حجوزات الكوشات والخدمات والتصوير.
- فواتير المبيعات والمشتريات.
- سندات القبض والصرف والحركات المالية.
- تحويلات المخزون والمهام وتغييرات الحالة الواقعة تحت مسارات هذه الوحدات.

هذه القيود تخص `cloud-client` فقط: رفع الصور والفيديو والملفات يحتاج اتصالاً بالخادم، لأن الملفات الكبيرة لا تدخل Queue النصية. في `local-authority` تُرفع الملفات إلى تخزين السيرفر المحلي.

## التحويل الآمن إلى السيرفر المحلي

قبل تغيير `AJN_DESKTOP_MODE` راجع مركز المزامنة في وضع `cloud-client`. إذا وجد Electron عمليات مالية معلقة أو فاشلة أو متعارضة، يمنع تشغيل `local-authority` ويعرض أنواعها وعددها. بعد مراجعتها وتسويتها يضغط المدير «تسجيل المصالحة بعد المراجعة». هذا الإجراء يسجل وقت المراجعة فقط؛ لا يحذف أي عملية ولا يعيد إرسالها. أي عملية مالية أحدث من وقت المراجعة تمنع التحويل مرة أخرى.

## الأمان والمزامنة

- جلسة الدخول محفوظة في Chromium session الخاصة بالتطبيق وليست في ملف نصي.
- محتوى Queue وإعدادات الجهاز مشفرة عبر `safeStorage`، والذي يستخدم DPAPI على Windows عندما يكون متاحاً.
- كل عملية لها `idempotency_key` وتُقبل مرة واحدة في API.
- التعارضات المالية لا تدمج تلقائياً؛ تظهر في `/admin/sync-center` ليعتمد المدير نسخة الخادم أو يعيد إرسال النسخة المحلية.
- SQLite في مجلد `userData` الخاص بالتطبيق، وتُنشأ نسخة يومية مع الاحتفاظ بآخر 7 نسخ.

## الطباعة والتحديث

الطباعة تستخدم قوالب AJN الحالية وتدعم A4 و80mm و58mm والطابعة الافتراضية والطباعة الصامتة عند تفعيلها من مركز المزامنة. مصمم REPX الحالي يعمل داخل التطبيق ويحوّل القالب إلى HTML/React دون DevExpress Runtime.

بنية `electron-updater` موجودة لكنها معطلة افتراضياً. في `local-authority` تبقى معطلة دائماً ويجب استخدام حزمة تحديث محلية موثوقة. في `cloud-client` لا يتم فحص قناة خارجية إلا عند ضبط `AJN_UPDATE_ENABLED=1` وتجهيز مزود إصدار موثوق.
