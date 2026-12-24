"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

type FavoriteProduct = {
  id: string;
  name: string;
  description: string;
  price: number;
  discount: number;
  category: string;
  images: string[];
  colors: string[];
  sizes: string[];
};

type PageState = "loading" | "signed-out" | "ready" | "error";
type EngineStatus = { available: boolean; message: string };

function money(value: number) {
  return `${new Intl.NumberFormat("ar", { maximumFractionDigits: 2 }).format(value)} ₪`;
}

export default function TryOnPage() {
  const [pageState, setPageState] = useState<PageState>("loading");
  const [favoriteProducts, setFavoriteProducts] = useState<FavoriteProduct[]>([]);
  const [selectedProductId, setSelectedProductId] = useState("");
  const [engineStatus, setEngineStatus] = useState<EngineStatus | null>(null);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState("");
  const [photoError, setPhotoError] = useState("");
  const [tryOnMessage, setTryOnMessage] = useState("");
  const [removingId, setRemovingId] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  const clothingFavorites = useMemo(
    () => favoriteProducts.filter((product) => product.category === "ملابس" && product.images.length > 0),
    [favoriteProducts],
  );
  const selectedProduct = clothingFavorites.find((product) => product.id === selectedProductId) ?? null;

  useEffect(() => {
    let active = true;

    async function loadFavorites() {
      try {
        const accountResponse = await fetch("/api/auth/me", { cache: "no-store" });
        if (!accountResponse.ok) throw new Error("تعذر التحقق من الحساب.");
        const account = (await accountResponse.json()) as { user: { id: string } | null };
        if (!active) return;
        if (!account.user) {
          setPageState("signed-out");
          return;
        }

        const [favoritesResponse, engineResponse] = await Promise.all([
          fetch("/api/favorites", { cache: "no-store" }),
          fetch("/api/ai/try-on", { cache: "no-store" }),
        ]);
        if (!favoritesResponse.ok) {
          const data = (await favoritesResponse.json()) as { error?: string };
          throw new Error(data.error || "تعذر تحميل مفضلتك.");
        }
        if (!engineResponse.ok) throw new Error("تعذر التحقق من محرك التجربة المحلي.");

        const favorites = (await favoritesResponse.json()) as { products: FavoriteProduct[] };
        const engine = (await engineResponse.json()) as EngineStatus;
        if (!active) return;

        const garments = favorites.products.filter(
          (product) => product.category === "ملابس" && product.images.length > 0,
        );
        const requestedProductId = new URLSearchParams(window.location.search).get("productId");
        setFavoriteProducts(favorites.products);
        setSelectedProductId(
          requestedProductId && garments.some((product) => product.id === requestedProductId)
            ? requestedProductId
            : garments[0]?.id ?? "",
        );
        setEngineStatus(engine);
        setPageState("ready");
      } catch (error) {
        if (active) {
          setTryOnMessage(error instanceof Error ? error.message : "تعذر تحميل صفحة التجربة.");
          setPageState("error");
        }
      }
    }

    void loadFavorites();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (photoPreview) URL.revokeObjectURL(photoPreview);
    };
  }, [photoPreview]);

  function choosePhoto(file?: File) {
    setPhotoError("");
    setTryOnMessage("");
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024) {
      setPhotoFile(null);
      setPhotoPreview("");
      if (fileInput.current) fileInput.current.value = "";
      setPhotoError("اختر صورة JPG أو PNG أو WEBP لا يتجاوز حجمها 10 ميغابايت.");
      return;
    }
    setPhotoFile(file);
    setPhotoPreview(URL.createObjectURL(file));
  }

  async function removeFavorite(productId: string) {
    setRemovingId(productId);
    setTryOnMessage("");
    try {
      const response = await fetch("/api/favorites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productId }),
      });
      const data = (await response.json()) as { favorite?: boolean; error?: string };
      if (!response.ok) throw new Error(data.error || "تعذر إزالة المنتج من المفضلة.");
      if (data.favorite !== false) throw new Error("تعذر إزالة المنتج من المفضلة. حدّث الصفحة وحاول مجدداً.");

      const remaining = favoriteProducts.filter((product) => product.id !== productId);
      setFavoriteProducts(remaining);
      if (selectedProductId === productId) {
        const next = remaining.find((product) => product.category === "ملابس" && product.images.length > 0);
        setSelectedProductId(next?.id ?? "");
      }
    } catch (error) {
      setTryOnMessage(error instanceof Error ? error.message : "تعذر إزالة المنتج من المفضلة.");
    } finally {
      setRemovingId("");
    }
  }

  function startTryOn() {
    if (!photoFile || !selectedProduct) {
      setTryOnMessage("اختر قطعة من مفضلتك وارفع صورتك أولاً.");
      return;
    }
    if (!engineStatus?.available) {
      setTryOnMessage(engineStatus?.message || "محرك التجربة الافتراضية المحلي غير متاح.");
      return;
    }
    setTryOnMessage("محرك التجربة لم يعلن عن نقطة توليد صور صالحة؛ لم يتم إرسال الصورة ولم تُنشأ نتيجة.");
  }

  return (
    <main className="store-shell tryon-page-shell" dir="rtl">
      <header className="tryon-page-header">
        <Link className="brand-link" href="/" aria-label="العودة إلى NOVA STORE">
          <span className="brand-mark">
            <span className="brand-star">✦</span>
            <span className="brand-nova">NOVA</span>
            <span className="brand-store"><i />STORE<i /></span>
          </span>
        </Link>
        <Link className="tryon-back-link" href="/#products">العودة إلى المتجر <span>←</span></Link>
      </header>

      <section className="tryon-page-intro">
        <span className="section-kicker">NOVA VIRTUAL TRY-ON</span>
        <h1>مساحة تجربة <em>مفضلاتك</em></h1>
        <p>تظهر هنا الملابس التي أضفتها إلى مفضلتك في حسابك فقط. لا تُعرض بقية منتجات المتجر.</p>
      </section>

      {pageState === "loading" && <div className="tryon-page-message">جارٍ تحميل مفضلتك الخاصة…</div>}
      {pageState === "signed-out" && (
        <section className="tryon-page-message tryon-page-empty">
          <span>♡</span>
          <h2>سجّل الدخول لعرض مفضلتك</h2>
          <p>قائمة التجربة خاصة بحسابك ولا يمكن عرضها قبل تسجيل الدخول.</p>
          <Link className="button button-gold" href="/">العودة للمتجر وتسجيل الدخول</Link>
        </section>
      )}
      {pageState === "error" && (
        <section className="tryon-page-message tryon-page-empty" role="alert">
          <h2>تعذر فتح مساحة التجربة</h2>
          <p>{tryOnMessage}</p>
          <button className="button button-outline" onClick={() => window.location.reload()}>إعادة المحاولة</button>
        </section>
      )}
      {pageState === "ready" && clothingFavorites.length === 0 && (
        <section className="tryon-page-message tryon-page-empty">
          <span>♡</span>
          <h2>لا توجد ملابس في مفضلتك بعد</h2>
          <p>أضف قطع الملابس إلى المفضلة من بطاقات المتجر، وستظهر هنا وحدها.</p>
          <Link className="button button-gold" href="/#products">تصفّح الملابس</Link>
        </section>
      )}
      {pageState === "ready" && clothingFavorites.length > 0 && (
        <section className="tryon-workspace">
          <div className="tryon-selection-column">
            <article className="tryon-selected-product">
              <span className="section-kicker">القطعة المختارة</span>
              {selectedProduct ? (
                <>
                  <div className="tryon-selected-image">
                    <Image src={selectedProduct.images[0]} alt={selectedProduct.name} fill sizes="(max-width: 760px) 90vw, 360px" unoptimized />
                  </div>
                  <h2>{selectedProduct.name}</h2>
                  <strong>{money(selectedProduct.price * (1 - selectedProduct.discount / 100))}</strong>
                  {selectedProduct.description && <p>{selectedProduct.description}</p>}
                  {selectedProduct.colors.length > 0 && <small><b>الألوان:</b> {selectedProduct.colors.join("، ")}</small>}
                  {selectedProduct.sizes.length > 0 && <small><b>المقاسات:</b> {selectedProduct.sizes.join("، ")}</small>}
                </>
              ) : (
                <p className="tryon-muted">اختر قطعة من مفضلتك.</p>
              )}
            </article>

            <div className="tryon-favorite-picker">
              <div className="tryon-picker-heading">
                <h2>ملابسك المفضلة</h2>
                <span>{clothingFavorites.length} قطع</span>
              </div>
              <div className="tryon-favorite-list">
                {clothingFavorites.map((product) => (
                  <article className={`tryon-favorite-item${selectedProductId === product.id ? " selected" : ""}`} key={product.id}>
                    <button className="tryon-favorite-select" onClick={() => { setSelectedProductId(product.id); setTryOnMessage(""); }}>
                      <Image src={product.images[0]} alt="" width={66} height={76} unoptimized />
                      <span>{product.name}<small>{money(product.price * (1 - product.discount / 100))}</small></span>
                    </button>
                    <button
                      className="tryon-favorite-remove"
                      onClick={() => void removeFavorite(product.id)}
                      disabled={removingId === product.id}
                      aria-label={`إزالة ${product.name} من المفضلة`}
                      title="إزالة من المفضلة"
                    >{removingId === product.id ? "…" : "×"}</button>
                  </article>
                ))}
              </div>
            </div>
          </div>

          <div className="tryon-result-column">
            <section className="tryon-output-panel" aria-live="polite">
              <div className="tryon-output-heading">
                <div><span className="section-kicker">نتيجة التجربة</span><h2>صورتك بالقطعة المختارة</h2></div>
                <span className="tryon-output-status">{engineStatus?.available ? "المحرك متاح" : "المحرك غير مثبت"}</span>
              </div>
              <div className="tryon-output-stage">
                <div className="tryon-output-placeholder">
                  <span aria-hidden="true">✦</span>
                  <h3>ستظهر النتيجة الحقيقية هنا</h3>
                  <p>{engineStatus?.message || "لا توجد نتيجة حتى الآن."}</p>
                  <small>لن نعرض صورتك الأصلية أو صورة المنتج على أنها تجربة ملابس.</small>
                </div>
              </div>
              <div className="tryon-upload-panel">
                <div className="tryon-upload-control">
                  <label htmlFor="tryon-user-photo">صورتك الشخصية</label>
                  <input
                    ref={fileInput}
                    id="tryon-user-photo"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(event) => choosePhoto(event.target.files?.[0])}
                  />
                  <small>JPG أو PNG أو WEBP · حتى 10 MB. تبقى الصورة في هذا المتصفح.</small>
                  {photoError && <small className="tryon-error" role="alert">{photoError}</small>}
                </div>
                {photoPreview && (
                  <div className="tryon-photo-preview">
                    <Image src={photoPreview} alt="صورتك الشخصية قبل التجربة" width={72} height={84} unoptimized />
                    <span>الصورة الأصلية · ليست نتيجة تجربة</span>
                    <button onClick={() => { setPhotoFile(null); setPhotoPreview(""); setTryOnMessage(""); if (fileInput.current) fileInput.current.value = ""; }}>إزالة</button>
                  </div>
                )}
                <button className="button button-gold tryon-generate-button" onClick={startTryOn} disabled={!photoFile || !selectedProduct}>
                  جرّب الملابس
                </button>
              </div>
              {tryOnMessage && <p className="tryon-feedback" role="status">{tryOnMessage}</p>}
              <p className="tryon-engine-note">توليد صورة واقعية يحتاج نموذج تجربة محلياً متخصصاً، وهو غير مثبت حالياً. لا تُرسل صورتك إلى أي خدمة خارجية.</p>
            </section>
          </div>
        </section>
      )}
    </main>
  );
}
