"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import styles from "../tracking/[orderId]/tracking.module.css";

type Product = {
  id: string;
  name: string;
  price: number;
  discount: number;
  category: string;
  brandName?: string;
  stock: number;
  colors: string[];
  sizes: string[];
  specifications: Record<string, unknown>;
  variants: Array<{ stock: number; options: Record<string, string>; sku: string }>;
};

export default function ComparePage() {
  const [products, setProducts] = useState<Product[]>([]);
  const [ids, setIds] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function compare(rawIds = ids) {
    const list = rawIds.split(",").map((id) => id.trim()).filter(Boolean);
    if (list.length < 2) {
      setError("أدخل معرّفَي منتج أو أكثر مفصولين بفواصل.");
      setProducts([]);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: list }),
      });
      const data = await response.json() as { products?: Product[]; error?: string };
      if (!response.ok) throw new Error(data.error || "تعذر تحميل المقارنة.");
      setProducts(data.products ?? []);
      if ((data.products ?? []).length === 0) setError("لا توجد منتجات منشورة صالحة للمقارنة.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر تحميل المقارنة.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const param = new URLSearchParams(window.location.search).get("ids");
    if (param) {
      queueMicrotask(() => {
        setIds(param);
        void (async () => {
          setLoading(true);
          setError("");
          try {
            const response = await fetch("/api/compare", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ ids: param.split(",").map((id) => id.trim()).filter(Boolean) }),
            });
            const data = await response.json() as { products?: Product[]; error?: string };
            if (!response.ok) throw new Error(data.error || "تعذر تحميل المقارنة.");
            setProducts(data.products ?? []);
            if ((data.products ?? []).length === 0) setError("لا توجد منتجات منشورة صالحة للمقارنة.");
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : "تعذر تحميل المقارنة.");
          } finally {
            setLoading(false);
          }
        })();
      });
    }
  }, []);

  const formatMoney = (value: number) =>
    new Intl.NumberFormat("ar", { maximumFractionDigits: 2 }).format(value);

  return (
    <main className={styles.page} dir="rtl">
      <div className={styles.shell}>
        <header className={styles.header}>
          <Link className={styles.brand} href="/" aria-label="NOVA STORE الرئيسية"><span className={styles.brandMark}>✦</span><span><b>NOVA</b><small>STORE</small></span></Link>
          <Link className={styles.backLink} href="/">العودة إلى المتجر</Link>
        </header>
        <section className={styles.hero}>
          <div className={styles.heroCopy}><span className={styles.eyebrow}><i /> NOVA COMPARE</span><h1>قارن المنتجات من بياناتها الفعلية</h1></div>
        </section>
        <section className={styles.shipmentsSection}>
          <form className="form-stack" onSubmit={(event) => { event.preventDefault(); void compare(); }}>
            <label>معرّفات المنتجات مفصولة بفواصل<input value={ids} onChange={(event) => setIds(event.target.value)} placeholder="id-1,id-2" /></label>
            <button className="button button-gold" type="submit" disabled={loading}>{loading ? "جارٍ المقارنة…" : "قارن"}</button>
          </form>
          {error && <section className={styles.messageCard} role="alert"><p>{error}</p></section>}
          {products.length > 0 && (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", minWidth: "640px", borderCollapse: "collapse" }}>
                <thead><tr><th>الخاصية</th>{products.map((product) => <th key={product.id}>{product.name}</th>)}</tr></thead>
                <tbody>
                  <tr><td>السعر</td>{products.map((product) => <td key={product.id}>{formatMoney(product.price * (1 - product.discount / 100))} ₪</td>)}</tr>
                  <tr><td>القسم</td>{products.map((product) => <td key={product.id}>{product.category}</td>)}</tr>
                  <tr><td>التوفر</td>{products.map((product) => <td key={product.id}>{product.stock > 0 ? `متوفر — ${product.stock}` : "نفد"}</td>)}</tr>
                  <tr><td>العلامة التجارية</td>{products.map((product) => <td key={product.id}>{product.brandName || "غير محددة"}</td>)}</tr>
                  <tr><td>الألوان</td>{products.map((product) => <td key={product.id}>{product.colors.join("، ") || "غير مسجلة"}</td>)}</tr>
                  <tr><td>المقاسات</td>{products.map((product) => <td key={product.id}>{product.sizes.join("، ") || "غير مسجلة"}</td>)}</tr>
                  <tr><td>المواصفات المسجلة</td>{products.map((product) => <td key={product.id}>{Object.keys(product.specifications).length ? JSON.stringify(product.specifications) : "لا توجد مواصفات مسجلة"}</td>)}</tr>
                  <tr><td>عرض</td>{products.map((product) => <td key={product.id}><Link className={styles.storeButton} href={`/products/${encodeURIComponent(product.id)}`}>عرض المنتج</Link></td>)}</tr>
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
