# تطبيق أندرويد — غلاف موقّع للتطبيق المنشور

APK رقيق يفتح التطبيق الحقيقي داخل WebView. لا توجد بيانات دخول مضمّنة في الملف:
التطبيق يفتح على الشاشة المقفولة أول مرة، وبعد تسجيل الجهاز مرة واحدة تبقى الجلسة
محفوظة في الكوكيز فيفتح مباشرة في المرات التالية بدون أي كلمة مرور.

- الحزمة: `app.digitalmemory.archive`
- الإصدار: 1.0.0 (versionCode 1)
- minSdk 24، targetSdk 34، compileSdk 34 (معلنة صراحة في AndroidManifest.xml)
- الصلاحيات: INTERNET و ACCESS_NETWORK_STATE فقط
- لا `<uses-feature>` ولا مكتبات أصلية، فلا قيود على المعالج أو الشاشة أو الأجهزة
- رفع الملفات يعمل (منتقي ملفات أصلي)، والتنزيل يعمل عبر DownloadManager بكوكي الجلسة
- روابط النطاقات الأخرى تُفتح في المتصفح الخارجي، والباقي داخل التطبيق

## البناء

```bash
export ANDROID_HOME=$HOME/android/sdk
export JAVA_HOME=$HOME/jdk
./android/build.sh
```

الناتج: `dist/android/digital-memory-1.0.0.apk`

مفتاح التوقيع **خارج المستودع**: `~/.keys/digital-memory.jks` مع كلمة السر في
`~/.keys/digital-memory.pass`، ونسخة منهما في الخزنة. لا تضع المفتاح أو كلمة سره في Git.

## التحقق

```bash
$ANDROID_HOME/build-tools/34.0.0/aapt2 dump badging dist/android/digital-memory-1.0.0.apk
$ANDROID_HOME/build-tools/34.0.0/apksigner verify --verbose --print-certs dist/android/digital-memory-1.0.0.apk
```
