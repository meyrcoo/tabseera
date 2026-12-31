# تبسيرة

هذا مجلد مشروع واجهة تبسيرة: صفحة اللعبة وملفات التنسيق والأوراق والأصوات، مع خادم WebSocket جديد للغرف.

## مهم قبل النشر

خادم الغرف يستخدم Upstash Redis لحفظ ومزامنة حالة الغرفة بين نسخ Vercel. قبل اللعب، اربطي قاعدة Redis بالمشروع من لوحة Vercel ثم أعيدي النشر حتى تتوفر متغيرات الاتصال.

يمكن رفع مجلد المشروع من صفحة Vercel Drop بدون GitHub أو أوامر طرفية: https://vercel.com/drop

## الملفات

- `index.html`, `style.css`, `app.js`, `cards.js`, `sounds.js`: واجهة اللعبة.
- `cards/`: صور الأوراق ورخصة مجموعة الرسوم.
- `sfx/`: مؤثرات الصوت.
- `api/ws.js`: نقطة بداية لخادم الغرف.

## النشر على كلاودفلير

- `wrangler.jsonc` و`cloudflare/worker.js`: نسخة كلاودفلير، وما تحتاج Redis ولا متغيرات.
- أمر النشر: `npx wrangler deploy`، ومن الربط مع GitHub ينزل كل تعديل على `main` وحده.
- `api/ws.js` و`vercel.json`: نسخة Vercel القديمة، وتحتاج Upstash Redis.
