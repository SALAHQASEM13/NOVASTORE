import type { Metadata } from "next";
import Link from "next/link";
import { projectOwner } from "@/lib/project-identity";
import styles from "../project-info.module.css";

export const metadata: Metadata = {
  title: "من نحن | NOVA STORE",
  description: "تعرّف على صلاح قاسم، مؤسس وصاحب مشروع NOVA STORE.",
};

export default function AboutPage() {
  return (
    <main className={styles.page} dir="rtl">
      <div className={styles.shell}>
        <header className={styles.header}>
          <Link className={styles.brand} href="/" aria-label="العودة إلى NOVA STORE">
            <span className={styles.brandMark}>✦</span>
            <span className={styles.brandText}>NOVA<small>STORE</small></span>
          </Link>
          <Link className={styles.backLink} href="/">العودة إلى المتجر ←</Link>
        </header>

        <section className={styles.content}>
          <div className={styles.copy}>
            <span className={styles.eyebrow}>عن NOVA STORE</span>
            <h1>تجربة تسوّق صُممت بعناية</h1>
            <p>
              NOVA STORE مشروع تجارة إلكترونية متعدد البائعين، يربط تجربة تسوّق
              واضحة بأدوات عملية لإدارة المنتجات والطلبات والشحن.
            </p>
            <div className={styles.ownerName}>
              <strong>{projectOwner.nameAr}</strong>
              <span>{projectOwner.nameEn}</span>
            </div>
            <dl className={styles.ownerRole}>
              <div><dt>الصفة</dt><dd>{projectOwner.title}</dd></div>
              <div><dt>المساهمة</dt><dd>{projectOwner.role} لمشروع NOVA STORE</dd></div>
            </dl>
            <div className={styles.actions}>
              <Link href="/contact">التواصل حول المشروع</Link>
              <Link href="/">استكشف المتجر</Link>
            </div>
          </div>
          <aside className={styles.supportCard}>
            <h2>رؤية NOVA</h2>
            <p>
              مساحة رقمية تجمع المتاجر والزبائن في تجربة تسوّق عربية واضحة
              وخدمات متكاملة لإدارة الطلبات والشحن.
            </p>
          </aside>
        </section>

        <footer className={styles.footer}>NOVA STORE · تجربة تسوّق عربية محلية</footer>
      </div>
    </main>
  );
}
