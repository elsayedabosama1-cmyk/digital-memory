# الذاكرة الرقمية — Digital Memory

ذاكرة شخصية حقيقية: واجهة عربية RTL، خادم فعلي على Cloudflare Workers، قاعدة D1، تخزين ملفات خاص، بحث نصي ودلالي، تفريغ صوتي، خط زمني، نسخ احتياطي واستعادة.

> كل ما في هذا المستند تم تشغيله والتحقق منه فعليًا. الأرقام والنتائج من تشغيل حقيقي، لا من نيّة.

## المعمارية

| الطبقة | التقنية |
| --- | --- |
| الواجهة | React 19 + TypeScript + Vite (RTL كامل، وضع داكن وفاتح) |
| الخادم | Cloudflare Worker واحد (`worker/index.ts`) يخدم `/api/*` والواجهة الثابتة |
| قاعدة البيانات | Cloudflare D1 (SQLite) مع ترحيلات في `migrations/` |
| تخزين الملفات | R2 عند توفر الربط، وإلا تخزين خاص داخل D1 (`file_blobs`) عبر نفس الواجهة |
| الذكاء الاصطناعي | Workers AI: `@cf/baai/bge-m3` للتضمين، `@cf/openai/whisper-large-v3-turbo` للتفريغ، `@cf/meta/llama-3.1-8b-instruct` للاستخراج والإجابة |
| المعالجة الخلفية | جدول `processing_jobs` + مؤقت كل دقيقة (`triggers.crons`) |
| المصادقة | مالك واحد ثابت + تسجيل أجهزة بدون كلمة مرور: جلسات مخزنة كـhash في القاعدة + كوكي HttpOnly |

## الأمان

- لا كلمات مرور ولا مفاتيح في الكود أو المستودع. الأسرار تُضبط بـ `wrangler secret put`.
- مالك واحد فقط: فهرس فريد يمنع وجود صف ثانٍ في `users`، ولا تسجيل حسابات ولا أدوار ولا مشاركة. كل جدول يحمل `user_id` وكل استعلام يفلتر به، وقيود المفاتيح الأجنبية تمنع أي صف بمالك غير موجود.
- لا تُقبل إلا الأنواع الآمنة: نص عادي فقط، ويرفض `text/html` و`image/svg+xml` والبرمجيات. الملفات تُقدَّم بتنزيل أو وسائط خاملة، مع `Content-Security-Policy: sandbox` و`nosniff` على مسار الملفات.
- ترويسات حماية على كل استجابة: CSP صارمة (بدون أي مصدر خارجي، والخطوط مستضافة داخل التطبيق)، HSTS، `X-Frame-Options: DENY`، Referrer-Policy، Permissions-Policy.
- `/api/health` العام حالة تشغيلية فقط بدون أي تفاصيل؛ فحص الذكاء الاصطناعي على `/api/health/ai` ويتطلب جلسة جهاز ومحدود بـ10 مرات في الساعة.
- الملفات خاصة: التنزيل بجلسة صالحة أو برابط موقّع HMAC صالح 10 دقائق.
- كل طلب تعديل يتطلب ترويسة العميل `x-dm-client` (حماية CSRF) مع كوكي SameSite=Lax.
- تسجيل الأجهزة: كود استرجاع يعمل فقط عند عدم وجود أي جهاز مسجل، وروابط جهاز لمرة واحدة صالحة ساعة، وإلغاء فوري للأجهزة.
- سجل تدقيق للعمليات الحساسة (تسجيل جهاز، إنشاء/حذف، تصدير/استيراد، مسح).

## التشغيل المحلي

```bash
npm ci
cp .dev.vars.example .dev.vars    # SESSION_SECRET و ENROLL_CODE محليين
npm run db:migrate:local
npm run worker:dev                # http://127.0.0.1:8787
npm run dev                       # واجهة Vite على 5173 مع proxy إلى 8787
```

## الفحوصات

```bash
npm run typecheck     # تطبيق + عامل
npm run lint
npm run test:unit     # 20 اختبار وحدة
npm run test:integration  # 32 اختبار تكامل على D1 محلي وعامل حقيقي
npm run build
```

## بيئتان

- الإنتاج: `digital-memory` على قاعدة `digital-memory-db`.
- التجربة: `digital-memory-staging` على قاعدة `digital-memory-db-staging`، تُستخدم للتحقق الحقيقي قبل الإنتاج.

## النشر

```bash
npx wrangler d1 migrations apply digital-memory-db --remote
npx wrangler secret put SESSION_SECRET
npx wrangler secret put ENROLL_CODE
npm run deploy
```

## حدود معروفة

- التفريغ الصوتي والتضمين والاستخراج تعمل على Workers AI فقط عند تشغيل العامل على Cloudflare (أو `wrangler dev --remote`)؛ في التشغيل المحلي يعيد الخادم حالة صريحة «غير متاح» بدل نتيجة وهمية.
- فيديو: يُخزَّن ويُعرض ولا يُفرَّغ (لا استخراج صوت على الحافة).
- تخزين R2 يحتاج تفعيل R2 على الحساب؛ حتى ذلك الحين يعمل التخزين الخاص داخل D1 بنفس الواجهة والصلاحيات.
