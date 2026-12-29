# استعادة تقنية الاتصال القديمة

تم استبدال طبقة الاتصال الجديدة بآلية المشروع القديم:
- RedisStore باستخدام ioredis واتصالين منفصلين للنشر والاستماع (Redis Pub/Sub).
- حفظ الغرف بإصدارات CAS عبر Lua بدل القفل + الاستطلاع الدوري.
- نبضات اتصال كل 10 ثوانٍ، مع اكتشاف الاتصالات المنقطعة.
- رسائل الحالة الفورية عبر Pub/Sub، مع heartbeat لاستدراك أي تحديث فائت.
- تجديد اتصال Vercel قبل انتهاء عمر الاتصال.

ملفات backend المضافة:
- game.cjs
- rooms.cjs
- store.cjs
- api/ws.js (ESM adapter لتوافق Next.js)

المتغير المطلوب في Vercel: KV_URL أو REDIS_URL، ويجب أن يكون عنوان Redis بصيغة اتصال ioredis (redis:// أو rediss://)، وليس REST URL/REST token.
