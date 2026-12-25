# التثبيت والتشغيل

من مجلد `nova-web`:

```powershell
npm.cmd install
npm.cmd run dev
```

المعاينة المحلية المعتمدة: `http://localhost:3000`.

لا تشغّل خادماً ثانياً على المنفذ نفسه ولا توقف الخادم القائم دون موافقة.

قاعدة البيانات الافتراضية `data/nova-store.sqlite`. لا تعدّلها للاختبارات؛ استخدم `NOVA_DB_PATH` لقواعد مؤقتة وSQLite Backup API للنسخ.
