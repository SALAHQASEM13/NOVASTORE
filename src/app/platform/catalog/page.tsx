"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import styles from "./catalog.module.css";

type Category = {
  id: string;
  name: string;
  slug: string;
  parentId: string | null;
  parentName: string | null;
  description: string;
  sortOrder: number;
  active: number;
  productCount: number;
};
type Brand = {
  id: string;
  name: string;
  slug: string;
  description: string;
  logoUrl: string;
  active: number;
  productCount: number;
};
type Specification = {
  id: string;
  categoryId: string;
  categoryName: string;
  key: string;
  name: string;
  dataType: "text" | "number" | "boolean";
  unit: string;
  filterable: number;
  required: number;
  sortOrder: number;
  productCount: number;
};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const data = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(data.error || "تعذر إكمال العملية.");
  return data;
}

function requestBody(body: unknown, method = "POST"): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

export default function CatalogAdminPage() {
  const [categories, setCategories] = useState<Category[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [specifications, setSpecifications] = useState<Specification[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [categoryForm, setCategoryForm] = useState({ name: "", slug: "", parentId: "", description: "", sortOrder: "0" });
  const [brandForm, setBrandForm] = useState({ name: "", slug: "", description: "", logoUrl: "" });
  const [specificationForm, setSpecificationForm] = useState({
    categoryId: "", key: "", name: "", dataType: "text" as Specification["dataType"], unit: "",
    filterable: false, required: false, sortOrder: "0",
  });

  const refresh = useCallback(async () => {
    const data = await api<{ categories: Category[]; brands: Brand[]; specifications: Specification[] }>("/api/admin/catalog");
    setCategories(data.categories);
    setBrands(data.brands);
    setSpecifications(data.specifications);
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const data = await api<{ categories: Category[]; brands: Brand[]; specifications: Specification[] }>("/api/admin/catalog");
        if (active) {
          setCategories(data.categories);
          setBrands(data.brands);
          setSpecifications(data.specifications);
        }
      } catch (failure) {
        if (active) setError(failure instanceof Error ? failure.message : "تعذر تحميل بيانات الكتالوج.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [refresh]);

  async function submit(event: FormEvent<HTMLFormElement>, type: "category" | "brand" | "specification", data: unknown) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/admin/catalog", requestBody({ type, ...data as object }));
      await refresh();
      setNotice("تم حفظ العنصر في الكتالوج.");
      if (type === "category") setCategoryForm({ name: "", slug: "", parentId: "", description: "", sortOrder: "0" });
      if (type === "brand") setBrandForm({ name: "", slug: "", description: "", logoUrl: "" });
      if (type === "specification") setSpecificationForm({
        categoryId: "", key: "", name: "", dataType: "text", unit: "", filterable: false, required: false, sortOrder: "0",
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر حفظ العنصر.");
    } finally {
      setBusy(false);
    }
  }

  async function patch(type: "category" | "brand" | "specification", id: string, body: unknown) {
    setBusy(true);
    setError("");
    try {
      await api(`/api/admin/catalog/${encodeURIComponent(id)}`, requestBody({ type, ...body as object }, "PATCH"));
      await refresh();
      setNotice("تم تحديث بيانات الكتالوج.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر تحديث العنصر.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(type: "category" | "brand" | "specification", id: string) {
    if (!window.confirm("سيُحذف العنصر فقط إذا لم تكن له منتجات أو عناصر تابعة. هل تريد المتابعة؟")) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/admin/catalog/${encodeURIComponent(id)}?type=${type}`, { method: "DELETE" });
      await refresh();
      setNotice("تم حذف العنصر غير المرتبط.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر حذف العنصر.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className={styles.shell} dir="rtl">
      <header className={styles.header}>
        <div><span className={styles.kicker}>إدارة NOVA STORE</span><h1>أساس الكتالوج</h1><p>التصنيفات الهرمية والعلامات ومواصفات المنتجات.</p></div>
        <nav><Link href="/">المتجر</Link><Link href="/platform/companies">إدارة الشركات</Link></nav>
      </header>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {notice && <p className={styles.notice} role="status">{notice}</p>}
      {loading ? <p className={styles.empty}>جارٍ تحميل بيانات الكتالوج…</p> : (
        <div className={styles.columns}>
          <section className={styles.panel}>
            <h2>التصنيفات</h2>
            <form className={styles.form} onSubmit={(event) => void submit(event, "category", {
              name: categoryForm.name, slug: categoryForm.slug || undefined, parentId: categoryForm.parentId || null,
              description: categoryForm.description, sortOrder: Number(categoryForm.sortOrder),
            })}>
              <label>اسم التصنيف<input required minLength={2} maxLength={100} value={categoryForm.name} onChange={(event) => setCategoryForm({ ...categoryForm, name: event.target.value })} /></label>
              <label>التصنيف الأب<select value={categoryForm.parentId} onChange={(event) => setCategoryForm({ ...categoryForm, parentId: event.target.value })}><option value="">تصنيف رئيسي</option>{categories.filter((category) => category.active).map((category) => <option key={category.id} value={category.id}>{category.parentName ? `${category.parentName} / ` : ""}{category.name}</option>)}</select></label>
              <label>الرابط المختصر (اختياري)<input maxLength={100} value={categoryForm.slug} onChange={(event) => setCategoryForm({ ...categoryForm, slug: event.target.value })} /></label>
              <label>الوصف<textarea maxLength={500} rows={2} value={categoryForm.description} onChange={(event) => setCategoryForm({ ...categoryForm, description: event.target.value })} /></label>
              <label>ترتيب العرض<input type="number" min="0" max="10000" value={categoryForm.sortOrder} onChange={(event) => setCategoryForm({ ...categoryForm, sortOrder: event.target.value })} /></label>
              <button disabled={busy}>إضافة تصنيف</button>
            </form>
            <div className={styles.list}>
              {categories.map((category) => <article className={styles.item} key={category.id}>
                <form onSubmit={(event) => {
                  event.preventDefault();
                  const form = new FormData(event.currentTarget);
                  void patch("category", category.id, {
                    name: String(form.get("name")), slug: String(form.get("slug")),
                    parentId: String(form.get("parentId") || "") || null,
                    description: String(form.get("description")), sortOrder: Number(form.get("sortOrder")),
                  });
                }}>
                  <small>{category.parentName ? `${category.parentName} / ` : "رئيسي"} · {category.productCount} منتج</small>
                  <input name="name" aria-label="اسم التصنيف" defaultValue={category.name} required minLength={2} maxLength={100} />
                  <input name="slug" aria-label="الرابط المختصر" defaultValue={category.slug} required maxLength={100} />
                  <select name="parentId" defaultValue={category.parentId ?? ""} aria-label="التصنيف الأب"><option value="">تصنيف رئيسي</option>{categories.filter((parent) => parent.id !== category.id && parent.active).map((parent) => <option key={parent.id} value={parent.id}>{parent.name}</option>)}</select>
                  <input name="description" aria-label="الوصف" defaultValue={category.description} maxLength={500} />
                  <input name="sortOrder" aria-label="الترتيب" type="number" min="0" max="10000" defaultValue={category.sortOrder} />
                  <div className={styles.actions}><button disabled={busy}>حفظ</button><button type="button" className={styles.secondary} disabled={busy} onClick={() => void patch("category", category.id, {
                    name: category.name, slug: category.slug, parentId: category.parentId, description: category.description,
                    sortOrder: category.sortOrder, active: !category.active,
                  })}>{category.active ? "تعطيل" : "تفعيل"}</button><button type="button" className={styles.danger} disabled={busy} onClick={() => void remove("category", category.id)}>حذف</button></div>
                </form>
              </article>)}
              {categories.length === 0 && <p className={styles.empty}>لا توجد تصنيفات بعد.</p>}
            </div>
          </section>

          <section className={styles.panel}>
            <h2>العلامات التجارية</h2>
            <form className={styles.form} onSubmit={(event) => void submit(event, "brand", {
              name: brandForm.name, slug: brandForm.slug || undefined, description: brandForm.description, logoUrl: brandForm.logoUrl,
            })}>
              <label>اسم العلامة<input required minLength={2} maxLength={100} value={brandForm.name} onChange={(event) => setBrandForm({ ...brandForm, name: event.target.value })} /></label>
              <label>الرابط المختصر (اختياري)<input maxLength={100} value={brandForm.slug} onChange={(event) => setBrandForm({ ...brandForm, slug: event.target.value })} /></label>
              <label>الوصف<textarea maxLength={1000} rows={2} value={brandForm.description} onChange={(event) => setBrandForm({ ...brandForm, description: event.target.value })} /></label>
              <label>مسار الشعار المحلي<input placeholder="/uploads/brand.png" value={brandForm.logoUrl} onChange={(event) => setBrandForm({ ...brandForm, logoUrl: event.target.value })} /></label>
              <button disabled={busy}>إضافة علامة</button>
            </form>
            <div className={styles.list}>
              {brands.map((brand) => <article className={styles.item} key={brand.id}>
                <form onSubmit={(event) => {
                  event.preventDefault();
                  const form = new FormData(event.currentTarget);
                  void patch("brand", brand.id, {
                    name: String(form.get("name")), slug: String(form.get("slug")),
                    description: String(form.get("description")), logoUrl: String(form.get("logoUrl")),
                  });
                }}>
                  <small>{brand.productCount} منتج · {brand.active ? "مفعّلة" : "معطّلة"}</small>
                  <input name="name" aria-label="اسم العلامة" defaultValue={brand.name} required minLength={2} maxLength={100} />
                  <input name="slug" aria-label="الرابط المختصر" defaultValue={brand.slug} required maxLength={100} />
                  <input name="description" aria-label="الوصف" defaultValue={brand.description} maxLength={1000} />
                  <input name="logoUrl" aria-label="مسار الشعار" defaultValue={brand.logoUrl} />
                  <div className={styles.actions}><button disabled={busy}>حفظ</button><button type="button" className={styles.secondary} disabled={busy} onClick={() => void patch("brand", brand.id, {
                    name: brand.name, slug: brand.slug, description: brand.description, active: !brand.active,
                  })}>{brand.active ? "تعطيل" : "تفعيل"}</button><button type="button" className={styles.danger} disabled={busy} onClick={() => void remove("brand", brand.id)}>حذف</button></div>
                </form>
              </article>)}
              {brands.length === 0 && <p className={styles.empty}>لا توجد علامات بعد.</p>}
            </div>
          </section>

          <section className={styles.panel}>
            <h2>مواصفات المنتجات</h2>
            <form className={styles.form} onSubmit={(event) => void submit(event, "specification", {
              ...specificationForm, sortOrder: Number(specificationForm.sortOrder),
            })}>
              <label>التصنيف<select required value={specificationForm.categoryId} onChange={(event) => setSpecificationForm({ ...specificationForm, categoryId: event.target.value })}><option value="">اختر تصنيفاً</option>{categories.filter((category) => category.active).map((category) => <option key={category.id} value={category.id}>{category.parentName ? `${category.parentName} / ` : ""}{category.name}</option>)}</select></label>
              <label>اسم المواصفة<input required minLength={2} maxLength={100} value={specificationForm.name} onChange={(event) => setSpecificationForm({ ...specificationForm, name: event.target.value })} /></label>
              <label>المفتاح<input required minLength={2} maxLength={60} value={specificationForm.key} onChange={(event) => setSpecificationForm({ ...specificationForm, key: event.target.value })} /></label>
              <label>نوع القيمة<select value={specificationForm.dataType} onChange={(event) => setSpecificationForm({ ...specificationForm, dataType: event.target.value as Specification["dataType"] })}><option value="text">نص</option><option value="number">رقم</option><option value="boolean">نعم / لا</option></select></label>
              <label>وحدة القياس (اختياري)<input maxLength={30} value={specificationForm.unit} onChange={(event) => setSpecificationForm({ ...specificationForm, unit: event.target.value })} /></label>
              <label>ترتيب العرض<input type="number" min="0" max="10000" value={specificationForm.sortOrder} onChange={(event) => setSpecificationForm({ ...specificationForm, sortOrder: event.target.value })} /></label>
              <label className={styles.checkbox}><input type="checkbox" checked={specificationForm.required} onChange={(event) => setSpecificationForm({ ...specificationForm, required: event.target.checked })} />مطلوبة</label>
              <label className={styles.checkbox}><input type="checkbox" checked={specificationForm.filterable} onChange={(event) => setSpecificationForm({ ...specificationForm, filterable: event.target.checked })} />قابلة للتصفية</label>
              <button disabled={busy || categories.length === 0}>إضافة مواصفة</button>
            </form>
            <div className={styles.list}>
              {specifications.map((specification) => <article className={styles.item} key={specification.id}>
                <form onSubmit={(event) => {
                  event.preventDefault();
                  const form = new FormData(event.currentTarget);
                  void patch("specification", specification.id, {
                    name: String(form.get("name")), key: String(form.get("key")),
                    unit: String(form.get("unit")), sortOrder: Number(form.get("sortOrder")),
                  });
                }}>
                  <small>{specification.categoryName} · {specification.productCount} منتج · {specification.dataType}</small>
                  <input name="name" aria-label="اسم المواصفة" defaultValue={specification.name} required minLength={2} maxLength={100} />
                  <input name="key" aria-label="مفتاح المواصفة" defaultValue={specification.key} required minLength={2} maxLength={60} />
                  <input name="unit" aria-label="وحدة القياس" defaultValue={specification.unit} maxLength={30} />
                  <input name="sortOrder" aria-label="الترتيب" type="number" min="0" max="10000" defaultValue={specification.sortOrder} />
                  <div className={styles.actions}><button disabled={busy}>حفظ</button><button type="button" className={styles.danger} disabled={busy} onClick={() => void remove("specification", specification.id)}>حذف</button></div>
                </form>
              </article>)}
              {specifications.length === 0 && <p className={styles.empty}>لا توجد مواصفات معرفة بعد.</p>}
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
