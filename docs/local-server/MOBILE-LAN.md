# اتصال الهواتف والأجهزة بشبكة المحل

1. ثبّت IP ثابتاً لجهاز السيرفر من DHCP reservation.
2. اتصل بنفس Wi‑Fi الخاص بالمحل وافتح `https://ajn.local` أو عنوان HTTPS الظاهر في «إدارة السيرفر المحلي».
3. امسح QR من الصفحة بعد التحقق أن العنوان خاص بالشبكة.

## الوثوق بالشهادة المحلية

- Windows: استورد شهادة CA المعروضة من المثبت إلى Trusted Root Certification Authorities بعد مقارنة بصمة SHA-256.
- Android: Settings → Security → Encryption & credentials → Install a certificate → CA certificate. تختلف التسمية حسب الجهاز.
- iPhone/iPad: افتح ملف CA، ثبّت Profile، ثم Settings → General → About → Certificate Trust Settings وفعّل الثقة للشهادة المطابقة للبصمة.

بعد الثقة اختبر تسجيل الدخول، الكاميرا، QR وPWA. لا تتجاوز تحذير شهادة ولا تثبت شهادة ببصمة مختلفة. لإلغاء الجهاز، احذف ملف CA من مخزن الشهادات/Profiles.

إذا لم يعمل `ajn.local` استخدم عنوان IP الخاص المعروض، بشرط أن تغطيه الشهادة. لا تفتح Port Forwarding ولا تجعل الشبكة Public.
