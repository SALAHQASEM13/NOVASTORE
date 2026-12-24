import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { countryName } from "@/lib/countries";
import { db, getProductVariants, toProduct, type ProductRecord } from "@/lib/db";
import { productShippingLabel } from "@/lib/product-location";
import { ProductPurchaseActions } from "./purchase-actions";

export const instant = false;

type PageProps = { params: Promise<{ id: string }> };

export default async function ProductDetailsPage({ params }: PageProps) {
  const { id } = await params;
  const record = db.prepare(`
    SELECT p.* FROM products p
    WHERE p.id = ? AND p.id NOT LIKE 'seed-%' AND p.status = 'published' AND p.stock > 0
      AND (
        p.seller_id IS NULL OR p.seller_id IN (
          SELECT id FROM users
          WHERE is_active = 1 AND (role != 'seller' OR seller_status = 'approved')
        )
      )
      AND (
        p.company_id IS NULL OR p.company_id IN (
          SELECT id FROM companies WHERE verification_status = 'verified' AND is_active = 1
        )
      )
  `).get(id) as ProductRecord | undefined;
  if (!record) notFound();

  const product = toProduct(record, getProductVariants(record.id));
  const price = Math.round(product.price * (1 - product.discount / 100) * 100) / 100;
  const shippingStatus = productShippingLabel(product, null);

  return (
    <main className="product-detail-page" dir="rtl">
      <Link href="/#products" className="product-detail-back">← العودة إلى المنتجات</Link>
      <article className="product-detail-card">
        <div className="product-detail-image">
          {product.images[0]
            ? <Image src={product.images[0]} alt={product.name} fill sizes="(max-width: 700px) 90vw, 520px" unoptimized priority />
            : <span aria-hidden="true">✦</span>}
        </div>
        <div className="product-detail-copy">
          <span className="section-kicker">{product.category} · {product.sellerName}</span>
          <h1>{product.name}</h1>
          <p>{product.description}</p>
          <div className="product-detail-price">
            <strong>{new Intl.NumberFormat("ar", { maximumFractionDigits: 2 }).format(price)} ₪</strong>
            {product.discount > 0 && <del>{new Intl.NumberFormat("ar", { maximumFractionDigits: 2 }).format(product.price)} ₪</del>}
          </div>
          <div className="product-detail-location">
            <b>{shippingStatus}</b>
            {product.stockCountryCode && <span>بلد المخزون: {countryName(product.stockCountryCode)}</span>}
            {product.stockCity && <span>المدينة: {product.stockCity}</span>}
            <span>المخزون المتاح: {product.stock}</span>
          </div>
          {product.colors.length > 0 && <p>الألوان: {product.colors.join("، ")}</p>}
          {!["ملابس", "أحذية"].includes(product.category) && product.sizes.length > 0 && <p>المقاسات المسجلة: {product.sizes.join("، ")}</p>}
          <ProductPurchaseActions product={product} />
          {product.category === "ملابس" && (
            <Link href={`/try-on?productId=${encodeURIComponent(product.id)}`} className="button button-outline">
              جرّب القطعة افتراضياً
            </Link>
          )}
        </div>
      </article>
    </main>
  );
}
