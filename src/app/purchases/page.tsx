"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import styles from "../tracking/[orderId]/tracking.module.css";

type PurchaseItem = {
  id: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  sku: string;
  options: Record<string, string>;
};

type Purchase = {
  id: string;
  total: number;
  status: string;
  createdAt: string;
  items: PurchaseItem[];
};

const statusLabels: Record<string, string> = {
  new: "طلب جديد",
  processing: "قيد التجهيز",
  shipped: "تم الشحن",
  complete: "مكتمل",
  cancelled: "ملغي",
};

export default function PurchasesPage() {
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    void (async () => {
      try {
        const account = await fetch("/api/auth/me", { cache: "no-store" });
        const accountData = await account.json() as { user: { role: string } | null };
        if (!account.ok) throw new Error("تعذر التحقق من الحساب.");
        if (!accountData.user) {
          setError("سجّل الدخول لعرض مشترياتك.");
          return;
        }
        if (accountData.user.role !== "customer") {
          setError("صفحة المشتريات متاحة لحسابات الزبائن فقط.");
          return;
        }
        const response = await fetch("/api/orders", { cache: "no-store" });
        const data = await response.json() as { orders?: Purchase[]; error?: string };
        if (!response.ok) throw new Error(data.error || "تعذر تحميل المشتريات.");
        setPurchases(data.orders ?? []);
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "تعذر تحميل المشتريات.");
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const formatMoney = (value: number) =>
    new Intl.NumberFormat("ar", { maximumFractionDigits: 2 }).format(value);

  return (
    <main className={styles.page} dir="rtl">
      <div className={styles.shell}>
        <header className={styles.header}>
          <Link className={styles.brand} href="/" aria-label="NOVA STORE الرئيسية">
            <span className={styles.brandMark}>✦</span>
            <span><b>NOVA</b><small>STORE</small></span>
          </Link>
          <Link className={styles.backLink} href="/">العودة إلى المتجر <span aria-hidden="true">←</span></Link>
        </header>
        <section className={styles.hero}>
          <div className={styles.heroCopy}>
            <span className={styles.eyebrow}><i /> NOVA MY PURCHASES</span>
            <h1>مشترياتك في NOVA</h1>
            <p>تابع طلباتك السابقة والحالية وتفاصيل كل عنصر في مكان واحد.</p>
          </div>
        </section>
        {loading ? (
          <section className={styles.loadingCard}><span className={styles.loader} /><p>جارٍ جلب مشترياتك…</p></section>
        ) : error ? (
          <section className={styles.messageCard} role="alert"><span className={styles.messageIcon}>!</span><div><h2>تعذر عرض المشتريات</h2><p>{error}</p></div></section>
        ) : purchases.length === 0 ? (
          <section className={styles.messageCard}><span className={styles.messageIcon}>i</span><div><h2>لا توجد مشتريات بعد</h2><p>ستظهر طلباتك هنا بعد تأكيد أول طلب.</p><Link className={styles.storeButton} href="/#products">تسوّق الآن</Link></div></section>
        ) : (
          <section className={styles.shipmentsSection}>
            <div className={styles.shipmentGrid}>
              {purchases.map((purchase) => (
                <article className={styles.shipmentCard} key={purchase.id}>
                  <div className={styles.shipmentHeader}>
                    <span className={styles.shipmentIndex}>طلب #{purchase.id.slice(0, 8)}</span>
                    <span className={styles.statusBadge} data-status={purchase.status}>
                      <i aria-hidden="true" />
                      {statusLabels[purchase.status] ?? purchase.status}
                    </span>
                  </div>
                  <h3>{formatMoney(purchase.total)} ₪</h3>
                  <div className={styles.itemsList}>
                    {purchase.items.map((item) => (
                      <p key={item.id}>
                        <span>{item.productName}{Object.entries(item.options).map(([key, value]) => ` · ${key} ${value}`).join("")}</span>
                        <b>× {item.quantity}</b>
                      </p>
                    ))}
                  </div>
                  <div className={styles.pageActions}>
                    <Link className={styles.storeButton} href={`/tracking/${encodeURIComponent(purchase.id)}`}>تتبع وفاتورة الطلب</Link>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
