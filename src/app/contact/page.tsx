import type { Metadata } from "next";
import Link from "next/link";
import { customerService, projectOwner } from "@/lib/project-identity";
import styles from "../project-info.module.css";

export const metadata: Metadata = {
  title: "التواصل | NOVA STORE",
  description: "قنوات التواصل الخاصة بمشروع NOVA STORE ودعم الطلبات.",
};

export default function ContactPage() {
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
          <div className={styles.card}>
            <span className={styles.eyebrow}>تواصل حول المشروع</span>
            <h1>صاحب ومؤسس NOVA STORE</h1>
            <div className={styles.ownerName}>
              <strong>{projectOwner.nameAr}</strong>
              <span>{projectOwner.nameEn} · {projectOwner.title}</span>
            </div>
            <p>للتواصل بشأن المشروع أو التصميم والتطوير:</p>
            <div className={styles.contactList}>
              <a className={styles.contactLink} href={`mailto:${projectOwner.email}`}>
                <span>البريد</span>{projectOwner.email}
              </a>
              <a className={styles.contactLink} href={`tel:${projectOwner.phone}`}>
                <span>الهاتف</span>{projectOwner.phone}
              </a>
            </div>
          </div>
          <aside className={styles.supportCard}>
            <h2>{customerService.title}</h2>
            <p>{customerService.description}</p>
            <Link href="/">العودة إلى NOVA STORE</Link>
          </aside>
        </section>

        <footer className={styles.footer}>
          بيانات التواصل الشخصية لصاحب المشروع منفصلة عن خدمة العملاء والبائع المسؤول عن الطلب.
        </footer>
      </div>
    </main>
  );
}
