"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import styles from "../tracking/[orderId]/tracking.module.css";

type Address = {
  id: string;
  label: string;
  countryCode: string;
  city: string;
  region: string;
  street: string;
  details: string;
  phone: string;
  isDefault: number;
};

type Notification = {
  id: string;
  type: string;
  title: string;
  body: string;
  isRead: number;
  createdAt: string;
};

type Product = {
  id: string;
  name: string;
  price: number;
  discount: number;
  images: string[];
};

const emptyAddress = {
  label: "",
  countryCode: "",
  city: "",
  region: "",
  street: "",
  details: "",
  phone: "",
  isDefault: false,
};

export default function AccountFeaturesPage() {
  const [addresses, setAddresses] = useState<Address[]>([]);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [recent, setRecent] = useState<Product[]>([]);
  const [addressForm, setAddressForm] = useState(emptyAddress);
  const [editingId, setEditingId] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [signedOut, setSignedOut] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const [addressRes, notificationRes, recentRes] = await Promise.all([
        fetch("/api/addresses", { cache: "no-store" }),
        fetch("/api/notifications", { cache: "no-store" }),
        fetch("/api/recently-viewed", { cache: "no-store" }),
      ]);
      const addressData = await addressRes.json() as { addresses?: Address[] };
      const notificationData = await notificationRes.json() as { notifications?: Notification[] };
      const recentData = await recentRes.json() as { products?: Product[] };
      setAddresses(addressData.addresses ?? []);
      setNotifications(notificationData.notifications ?? []);
      setRecent(recentData.products ?? []);
    } catch {
      setMessage("تعذر تحميل بيانات الحساب الإضافية.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void (async () => {
      try {
        const account = await fetch("/api/auth/me", { cache: "no-store" });
        const accountData = await account.json() as { user: { id: string } | null };
        if (!account.ok) throw new Error("تعذر التحقق من الحساب.");
        if (!accountData.user) {
          setSignedOut(true);
          setLoading(false);
          return;
        }
        const [addressRes, notificationRes, recentRes] = await Promise.all([
      fetch("/api/addresses", { cache: "no-store" }),
      fetch("/api/notifications", { cache: "no-store" }),
      fetch("/api/recently-viewed", { cache: "no-store" }),
        ]);
        const addressData = await addressRes.json() as { addresses?: Address[] };
        const notificationData = await notificationRes.json() as { notifications?: Notification[] };
        const recentData = await recentRes.json() as { products?: Product[] };
        setAddresses(addressData.addresses ?? []);
        setNotifications(notificationData.notifications ?? []);
        setRecent(recentData.products ?? []);
      } catch (failure) {
        setMessage(failure instanceof Error ? failure.message : "تعذر تحميل بيانات الحساب الإضافية.");
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  async function saveAddress(event: React.FormEvent) {
    event.preventDefault();
    setMessage("");
    try {
      const response = await fetch("/api/addresses", {
        method: editingId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editingId ? { id: editingId, ...addressForm } : addressForm),
      });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "تعذر حفظ العنوان.");
      setAddressForm(emptyAddress);
      setEditingId("");
      setMessage("تم حفظ العنوان.");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر حفظ العنوان.");
    }
  }

  function editAddress(address: Address) {
    setEditingId(address.id);
    setAddressForm({
      label: address.label,
      countryCode: address.countryCode,
      city: address.city,
      region: address.region,
      street: address.street,
      details: address.details,
      phone: address.phone,
      isDefault: address.isDefault === 1,
    });
  }

  async function deleteAddress(id: string) {
    setMessage("");
    const response = await fetch("/api/addresses", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const data = await response.json() as { error?: string };
    if (!response.ok) setMessage(data.error || "تعذر حذف العنوان.");
    else {
      setMessage("تم حذف العنوان.");
      await load();
    }
  }

  async function readAll() {
    await fetch("/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ readAll: true }),
    });
    await load();
  }

  async function clearRecent() {
    await fetch("/api/recently-viewed", { method: "DELETE" });
    setRecent([]);
  }

  return (
    <main className={styles.page} dir="rtl">
      <div className={styles.shell}>
        <header className={styles.header}>
          <Link className={styles.brand} href="/" aria-label="NOVA STORE الرئيسية">
            <span className={styles.brandMark}>✦</span>
            <span><b>NOVA</b><small>STORE</small></span>
          </Link>
          <Link className={styles.backLink} href="/">العودة إلى المتجر</Link>
        </header>
        <section className={styles.hero}>
          <div className={styles.heroCopy}>
            <span className={styles.eyebrow}><i /> حساب NOVA الإضافي</span>
            <h1>العناوين والتنبيهات والمشاهدة</h1>
          </div>
        </section>
        {message && <section className={styles.messageCard}><p>{message}</p></section>}
        {loading ? <section className={styles.loadingCard}><p>جارٍ تحميل البيانات…</p></section> : signedOut ? (
          <section className={styles.messageCard} role="alert">
            <span className={styles.messageIcon}>!</span>
            <div><h2>سجّل الدخول أولاً</h2><p>العناوين والإشعارات وسجل المشاهدة مرتبطة بحسابك فقط.</p><Link className={styles.storeButton} href="/">العودة للمتجر وتسجيل الدخول</Link></div>
          </section>
        ) : (
          <>
            <section className={styles.shipmentsSection}>
              <div className={styles.sectionHeading}><h2>العناوين المحفوظة</h2></div>
              <form className="form-stack" onSubmit={saveAddress}>
                <label>اسم العنوان<input maxLength={60} value={addressForm.label} onChange={(event) => setAddressForm({ ...addressForm, label: event.target.value })} /></label>
                <label>رمز البلد<input required maxLength={2} value={addressForm.countryCode} onChange={(event) => setAddressForm({ ...addressForm, countryCode: event.target.value.toUpperCase() })} placeholder="PS" /></label>
                <label>المدينة<input required maxLength={120} value={addressForm.city} onChange={(event) => setAddressForm({ ...addressForm, city: event.target.value })} /></label>
                <label>المنطقة<input maxLength={120} value={addressForm.region} onChange={(event) => setAddressForm({ ...addressForm, region: event.target.value })} /></label>
                <label>الشارع<input required maxLength={300} value={addressForm.street} onChange={(event) => setAddressForm({ ...addressForm, street: event.target.value })} /></label>
                <label>تفاصيل إضافية<input maxLength={300} value={addressForm.details} onChange={(event) => setAddressForm({ ...addressForm, details: event.target.value })} /></label>
                <label>رقم الهاتف<input required maxLength={30} value={addressForm.phone} onChange={(event) => setAddressForm({ ...addressForm, phone: event.target.value })} /></label>
                <label><input type="checkbox" checked={addressForm.isDefault} onChange={(event) => setAddressForm({ ...addressForm, isDefault: event.target.checked })} /> عنوان افتراضي</label>
                <button className="button button-gold" type="submit">{editingId ? "حفظ التعديل" : "إضافة العنوان"}</button>
              </form>
              {addresses.length === 0 ? <p>لا توجد عناوين محفوظة بعد.</p> : (
                <div className={styles.shipmentGrid}>
                  {addresses.map((address) => (
                    <article className={styles.shipmentCard} key={address.id}>
                      <h3>{address.label || "عنوان NOVA"}</h3>
                      <p>{address.countryCode} · {address.city} · {address.region}</p>
                      <p>{address.street} · {address.details}</p>
                      <p>{address.phone}</p>
                      {address.isDefault === 1 && <span className={styles.statusBadge}>افتراضي</span>}
                      <div className={styles.pageActions}>
                        <button type="button" className={styles.storeButton} onClick={() => editAddress(address)}>تعديل</button>
                        <button type="button" className={styles.invoiceButton} onClick={() => void deleteAddress(address.id)}>حذف</button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>

            <section className={styles.shipmentsSection}>
              <div className={styles.sectionHeading}><h2>الإشعارات داخل الحساب</h2><button type="button" className={styles.storeButton} onClick={() => void readAll()}>تحديد الكل مقروءاً</button></div>
              {notifications.length === 0 ? <p>لا توجد إشعارات.</p> : notifications.map((notification) => (
                <article className={styles.shipmentCard} key={notification.id}>
                  <h3>{notification.title}</h3>
                  <p>{notification.body}</p>
                  <small>{notification.isRead ? "مقروء" : "غير مقروء"}</small>
                </article>
              ))}
            </section>

            <section className={styles.shipmentsSection}>
              <div className={styles.sectionHeading}><h2>شوهدت مؤخراً</h2><button type="button" className={styles.invoiceButton} onClick={() => void clearRecent()}>مسح السجل</button></div>
              {recent.length === 0 ? <p>لا توجد منتجات شاهدتها مؤخراً.</p> : (
                <div className={styles.shipmentGrid}>
                  {recent.map((product) => (
                    <article className={styles.shipmentCard} key={product.id}>
                      <h3>{product.name}</h3>
                      <Link className={styles.storeButton} href={`/products/${encodeURIComponent(product.id)}`}>عرض المنتج</Link>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </main>
  );
}
