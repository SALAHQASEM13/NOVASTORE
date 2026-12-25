import Image from "next/image";
import Link from "next/link";
import styles from "./catalog-page.module.css";
import { catalogSchemaEnabled, db, getProductVariants, productVariantsEnabled, toProduct, type ProductRecord } from "@/lib/db";

type LandingProduct = ReturnType<typeof toProduct>;
type ChildCategory = { id: string; name: string; slug: string };

const publicProductConditions = `
  product.status='published' AND product.stock>0 AND product.id NOT LIKE 'seed-%'
  AND (product.seller_id IS NULL OR product.seller_id IN (
    SELECT id FROM users WHERE is_active=1 AND (role!='seller' OR seller_status='approved')
  ))
  AND (product.company_id IS NULL OR product.company_id IN (
    SELECT id FROM companies WHERE verification_status='verified' AND is_active=1
  ))
  AND (product.brand_id IS NULL OR product.brand_id IN (SELECT id FROM product_brands WHERE is_active=1))
`;

export function getPublicCategoryProducts(categoryId: string): LandingProduct[] {
  if (!catalogSchemaEnabled) return [];
  const variantCondition = productVariantsEnabled
    ? "AND EXISTS (SELECT 1 FROM product_variants available WHERE available.product_id=product.id AND available.active=1 AND available.stock>0)"
    : "";
  const products = dbProducts(`
    WITH RECURSIVE visible_descendants(id,parent_id) AS (
      SELECT id,parent_id FROM product_categories WHERE id=? AND is_active=1
      UNION ALL
      SELECT child.id,child.parent_id FROM product_categories child
      JOIN visible_descendants parent ON child.parent_id=parent.id WHERE child.is_active=1
    )
    SELECT product.* FROM products product
    WHERE ${publicProductConditions} ${variantCondition}
      AND product.category_id IN (SELECT id FROM visible_descendants)
    ORDER BY product.created_at DESC LIMIT 48
  `, categoryId);
  return products.map((product) => toProduct(product, getProductVariants(product.id)));
}

export function getPublicBrandProducts(brandId: string): LandingProduct[] {
  if (!catalogSchemaEnabled) return [];
  const variantCondition = productVariantsEnabled
    ? "AND EXISTS (SELECT 1 FROM product_variants available WHERE available.product_id=product.id AND available.active=1 AND available.stock>0)"
    : "";
  const products = dbProducts(`
    SELECT product.* FROM products product
    WHERE ${publicProductConditions} ${variantCondition}
      AND (product.category_id IS NULL OR product.category_id IN (
        WITH RECURSIVE visible_categories(id,parent_id) AS (
          SELECT id,parent_id FROM product_categories WHERE parent_id IS NULL AND is_active=1
          UNION ALL
          SELECT child.id,child.parent_id FROM product_categories child
          JOIN visible_categories parent ON child.parent_id=parent.id WHERE child.is_active=1
        ) SELECT id FROM visible_categories
      ))
      AND product.brand_id=?
    ORDER BY product.created_at DESC LIMIT 48
  `, brandId);
  return products.map((product) => toProduct(product, getProductVariants(product.id)));
}

function dbProducts(sql: string, value: string) {
  return db.prepare(sql).all(value) as ProductRecord[];
}

export function CatalogLanding({
  title,
  description,
  products,
  subcategories = [],
  logoUrl,
}: {
  title: string;
  description: string;
  products: LandingProduct[];
  subcategories?: ChildCategory[];
  logoUrl?: string;
}) {
  return (
    <main className={styles.page} dir="rtl">
      <header className={styles.header}>
        <Link href="/" className={styles.back}>NOVA STORE <span>← العودة للمتجر</span></Link>
        <div className={styles.title}>
          {logoUrl && <Image src={logoUrl} alt="" width={72} height={72} unoptimized />}
          <div><h1>{title}</h1><p>{description}</p></div>
        </div>
      </header>
      {subcategories.length > 0 && <nav className={styles.children} aria-label="التصنيفات الفرعية">
        {subcategories.map((child) => <Link key={child.id} href={`/categories/${encodeURIComponent(child.slug)}`}>{child.name}</Link>)}
      </nav>}
      <section className={styles.products} aria-label={`منتجات ${title}`}>
        {products.map((product) => <Link className={styles.card} key={product.id} href={`/products/${encodeURIComponent(product.id)}`}>
          <div className={styles.image}>
            {product.images[0]
              ? <Image src={product.images[0]} alt={product.name} fill sizes="(max-width: 640px) 50vw, 240px" unoptimized />
              : <span aria-hidden="true">✦</span>}
          </div>
          <div className={styles.copy}>
            <small>{product.sellerName}</small><b>{product.name}</b>
            <span>{product.discount > 0 ? <><del>{product.price} ₪</del> {Math.round(product.price * (1 - product.discount / 100) * 100) / 100} ₪</> : `${product.price} ₪`}</span>
          </div>
        </Link>)}
        {products.length === 0 && <p className={styles.empty}>لا توجد منتجات منشورة ومتاحة في هذا القسم حالياً.</p>}
      </section>
    </main>
  );
}
