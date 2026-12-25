# قاعدة البيانات

المشروع يستخدم SQLite وبetter-sqlite3. قاعدة التشغيل الافتراضية هي `data/nova-store.sqlite`.

## مجموعات الجداول الرئيسية
- الحسابات والجلسات: users، sessions، password_resets.
- المنتجات والكتالوج: products، product_variants، inventory_movements، categories، brands والمواصفات.
- الطلبات: orders، order_items، company_orders.
- الشحن: order_shipments، order_shipment_items، order_status_events.
- الإرجاع: shipment_returns، shipment_stock_restorations.
- الشركات: companies، company_locations، company_inventory، memberships والوثائق.
- الفواتير: invoices بعد تطبيق Migration المعتمد.
- العناوين والإشعارات والمفضلة: saved_addresses، nova_notifications، wishlist_price_alerts، back_in_stock_watch، recently_viewed.
- السجل الأمني: audit_logs.

كل Migration له معاملات/فحوص متى أمكن. لا تُطبّق migrations على الإنتاج إلا بموافقة منفصلة وخطة نسخ احتياطية واستعادة.

Migration التخرج `20261223_graduation_features` لا يُطبق إلا بعد ترحيل Variants `20261207_product_variants` المسجل. يفحص المخطط الجزئي ويرفضه إن وُجد.
