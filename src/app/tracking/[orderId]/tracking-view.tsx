"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import styles from "./tracking.module.css";
import { projectOwner } from "@/lib/project-identity";

type TrackingStatus =
  | "awaiting_preparation" | "preparing" | "packaging" | "ready_to_ship"
  | "handovered_to_carrier" | "in_transit" | "at_distribution_area"
  | "out_for_delivery" | "delivered" | "delivery_failed" | "cancelled" | "returned";

type ShipmentEvent = {
  id: string;
  status: string;
  parcelStatus: TrackingStatus | null;
  note: string;
  occurredAt: string;
};

type Shipment = {
  id: string;
  vendorName: string;
  parcelStatus: TrackingStatus;
  shippingFee: number;
  shippingFeeStatus: "known" | "pending";
  carrierName: string;
  trackingNumber: string;
  trackingUrl: string;
  deliveryCity: string;
  items: Array<{ id: string; productName: string; quantity: number }>;
  events: ShipmentEvent[];
};

type TrackingData = {
  order: {
    id: string;
    status: string;
    createdAt: string;
    total: number;
    paymentStatus?: string;
  };
  shipments: Shipment[];
};

type InvoiceData = {
  invoiceNumber: string;
  orderNumber: string;
  createdAt: string;
  buyer: {
    name: string;
    email: string;
    phone: string;
    country: string;
    city: string;
    address: string;
  };
  items: Array<{
    id: string;
    productName: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    sku: string;
    options: Record<string, string>;
  }>;
  shipping: { status: "known" | "pending"; fee: number };
  subtotal: number;
  total: number;
  payment: { method: "COD"; status: "pending_collection" };
};

const statusLabels: Record<TrackingStatus, string> = {
  awaiting_preparation: "بانتظار التجهيز",
  preparing: "قيد التجهيز",
  packaging: "قيد التغليف",
  ready_to_ship: "جاهزة للشحن",
  handovered_to_carrier: "سُلّمت لشركة الشحن",
  in_transit: "بالطريق",
  at_distribution_area: "وصلت إلى منطقة التوزيع",
  out_for_delivery: "خرجت للتسليم",
  delivered: "تم التسليم",
  delivery_failed: "تعذّر التسليم",
  cancelled: "ملغاة",
  returned: "مرتجعة",
};

const legacyOrderStatusLabels: Record<string, string> = {
  new: "طلب جديد",
  processing: "قيد المعالجة",
  shipped: "تم شحن الطلب",
  in_transit: "بالطريق",
  complete: "مكتمل",
  cancelled: "ملغى",
};

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("ar", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function formatMoney(value: number) {
  return new Intl.NumberFormat("ar", { maximumFractionDigits: 2 }).format(value);
}

function WarehouseIllustration({ idPrefix }: { idPrefix: string }) {
  const boxGradientId = `nova-box-${idPrefix}`;
  const floorGradientId = `nova-floor-${idPrefix}`;
  return (
    <svg
      className={styles.scene}
      viewBox="0 0 360 240"
      role="img"
      aria-label="صندوق NOVA داخل مستودع"
    >
      <defs>
        <linearGradient id={boxGradientId} x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stopColor="#d7f7ff" />
          <stop offset="1" stopColor="#7edcf4" />
        </linearGradient>
        <linearGradient id={floorGradientId} x1="0" x2="1">
          <stop offset="0" stopColor="#123a52" />
          <stop offset="1" stopColor="#0b2638" />
        </linearGradient>
      </defs>
      <ellipse cx="180" cy="216" rx="136" ry="16" fill="#03111b" opacity=".7" />
      <path d="M31 40h91v8H31zm207 0h91v8h-91zM39 48h8v130h-8zm76 0h8v130h-8zm119 0h8v130h-8zm76 0h8v130h-8z" fill="#23536a" />
      <path d="M37 91h88v7H37zm197 0h88v7h-88zM37 145h88v7H37zm197 0h88v7h-88z" fill="#39819a" />
      <path d="m23 184 159-30 155 30-157 34z" fill={`url(#${floorGradientId})`} />
      <path d="m54 187 126-24 124 24-126 27z" fill="#153e54" opacity=".8" />
      <g className={styles.floatingPackage}>
        <path d="m103 115 77-37 77 37-77 39z" fill="#e8fbff" />
        <path d="m103 115 77 39v59l-77-39z" fill="#3ba5c4" />
        <path d="m180 154 77-39v59l-77 39z" fill={`url(#${boxGradientId})`} />
        <path d="m180 78 23 12-77 39-23-14z" fill="#fff" opacity=".88" />
        <path d="m180 154 18-9v59l-18 8z" fill="#fff4d8" />
        <path d="m122 125 58 29v45l-58-30z" fill="#167b9b" opacity=".45" />
        <text x="218" y="176" fill="#08334a" fontSize="13" fontWeight="900" textAnchor="middle" letterSpacing="2">NOVA</text>
        <path d="m180 78 8 4-77 39-8-5z" fill="#e4b85e" />
      </g>
      <path d="M37 39h83m204 0h-81" stroke="#d9b866" strokeOpacity=".7" strokeWidth="2" />
      <circle cx="290" cy="27" r="3" fill="#d9b866" />
      <circle cx="306" cy="34" r="2" fill="#8de8ff" opacity=".75" />
    </svg>
  );
}

function ShipmentCard({ shipment, index }: { shipment: Shipment; index: number }) {
  return (
    <article className={styles.shipmentCard}>
      <div className={styles.shipmentHeader}>
        <span className={styles.shipmentIndex}>شحنة {index + 1}</span>
        <span className={styles.statusBadge} data-status={shipment.parcelStatus}>
          <i aria-hidden="true" />
          {statusLabels[shipment.parcelStatus]}
        </span>
      </div>
      <h3>{shipment.vendorName}</h3>

      <div className={styles.shipmentFacts}>
        {shipment.carrierName && (
          <p><span>شركة الشحن</span><strong>{shipment.carrierName}</strong></p>
        )}
        {shipment.trackingNumber && (
          <p><span>رقم التتبع</span><strong dir="ltr">{shipment.trackingNumber}</strong></p>
        )}
        {shipment.deliveryCity && (
          <p><span>مدينة التوصيل</span><strong>{shipment.deliveryCity}</strong></p>
        )}
        {shipment.trackingUrl && (
          <p><span>رابط الناقل</span><strong><a href={shipment.trackingUrl} target="_blank" rel="noopener noreferrer">فتح صفحة الناقل</a></strong></p>
        )}
        <p>
          <span>رسوم الشحن</span>
          <strong>
            {shipment.shippingFeeStatus === "pending"
              ? "بانتظار التحديد"
              : `${formatMoney(shipment.shippingFee)} ₪`}
          </strong>
        </p>
      </div>

      {shipment.items.length > 0 && (
        <div className={styles.itemsList}>
          <h4>محتويات الشحنة</h4>
          {shipment.items.map((item) => (
            <p key={item.id}>
              <span>{item.productName}</span>
              <b>× {item.quantity}</b>
            </p>
          ))}
        </div>
      )}

      <div className={styles.events}>
        <h4>تحديثات الشحنة</h4>
        {shipment.events.length > 0 ? shipment.events.map((event) => (
          <div className={styles.event} key={event.id}>
            <span className={styles.eventDot} aria-hidden="true" />
            <div>
              <strong>{event.note || (event.parcelStatus ? statusLabels[event.parcelStatus] : event.status)}</strong>
              <time dateTime={event.occurredAt}>{formatDate(event.occurredAt)}</time>
            </div>
          </div>
        )) : (
          <p className={styles.muted}>لا توجد تحديثات إضافية لهذه الشحنة بعد.</p>
        )}
      </div>
    </article>
  );
}

export default function TrackingView({ orderId }: { orderId: string }) {
  const [result, setResult] = useState<{ orderId: string; data: TrackingData } | null>(
    null,
  );
  const [failure, setFailure] = useState<{ orderId: string; message: string } | null>(null);
  const [invoiceOrderId, setInvoiceOrderId] = useState<string | null>(null);
  const [invoice, setInvoice] = useState<InvoiceData | null>(null);
  const [invoiceError, setInvoiceError] = useState("");
  const invoiceOpen = invoiceOrderId === orderId;

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/orders/${encodeURIComponent(orderId)}/tracking`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const result = await response.json() as TrackingData & { error?: string };
        if (!response.ok) throw new Error(result.error || "تعذر تحميل بيانات التتبع.");
        setResult({ orderId, data: result });
      })
      .catch((failure: unknown) => {
        if (failure instanceof DOMException && failure.name === "AbortError") return;
        setFailure({
          orderId,
          message: failure instanceof Error ? failure.message : "تعذر تحميل بيانات التتبع.",
        });
      });
    return () => controller.abort();
  }, [orderId]);

  useEffect(() => {
    if (!invoiceOpen) return;
    const controller = new AbortController();
    void fetch(`/api/orders/${encodeURIComponent(orderId)}/invoice`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = await response.json() as { invoice?: InvoiceData; error?: string };
        if (!response.ok) throw new Error(payload.error || "تعذر تحميل الفاتورة.");
        if (!payload.invoice) throw new Error("تعذر تحميل بيانات الفاتورة.");
        setInvoice(payload.invoice);
      })
      .catch((failure: unknown) => {
        if (failure instanceof DOMException && failure.name === "AbortError") return;
        setInvoiceError(failure instanceof Error ? failure.message : "تعذر تحميل الفاتورة.");
      });
    return () => controller.abort();
  }, [invoiceOpen, orderId]);

  const data = result?.orderId === orderId ? result.data : null;
  const error = failure?.orderId === orderId ? failure.message : "";
  const orderStatusLabel = data
      ? legacyOrderStatusLabels[data.order.status] ?? data.order.status
      : "";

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
            <span className={styles.eyebrow}><i /> NOVA TRACK</span>
            <h1>كل خطوة أقرب إليك</h1>
            <p>تابع سجل التحديثات الفعلي لكل شحنة مرتبطة بطلبك.</p>
            {data && (
              <div className={styles.orderMeta}>
                <div>
                  <span>رقم الطلب</span>
                  <strong dir="ltr">#{data.order.id}</strong>
                </div>
                <div>
                  <span>حالة الطلب</span>
                  <strong className={styles.orderStatus}>
                    {orderStatusLabel}
                  </strong>
                </div>
                <div>
                  <span>تاريخ الطلب</span>
                  <strong>{formatDate(data.order.createdAt)}</strong>
                </div>
                <div>
                  <span>إجمالي الطلب</span>
                  <strong>{formatMoney(data.order.total)} ₪</strong>
                </div>
              </div>
            )}
          </div>
          <div className={styles.heroArt}>
            <div className={styles.artGlow} />
            <WarehouseIllustration idPrefix="hero" />
            <span className={styles.artCaption}>رحلتك مع NOVA، خطوة بخطوة</span>
          </div>
        </section>

        {error ? (
          <section className={styles.messageCard} role="alert">
            <span className={styles.messageIcon}>!</span>
            <div><h2>تعذر عرض التتبع</h2><p>{error}</p></div>
          </section>
        ) : !data ? (
          <section className={styles.loadingCard} aria-live="polite">
            <span className={styles.loader} aria-hidden="true" />
            <p>جارٍ جلب آخر تحديثات طلبك…</p>
          </section>
        ) : (
          <>
            <section className={styles.progressSection} aria-labelledby="progress-title">
              <div className={styles.sectionHeading}>
                <div><span className={styles.sectionKicker}>حالة مستقلة</span><h2 id="progress-title">الطلب والشحن</h2></div>
                <span className={styles.total}>{data.shipments.length} شحنات مستقلة</span>
              </div>
              <p className={styles.muted}>حالة الطلب: {orderStatusLabel}. حالات الشحن مستقلة عن حالة الطلب والدفع والاسترداد.</p>
              <p className={styles.muted}>التحديثات المسجلة يدوية؛ لا يتوفر موقع مباشر أو موعد وصول دقيق دون تكامل فعلي مع شركة الشحن.</p>
            </section>

            <section className={styles.shipmentsSection} aria-labelledby="shipments-title">
              <div className={styles.sectionHeading}>
                <div><span className={styles.sectionKicker}>تفاصيل التوصيل</span><h2 id="shipments-title">شحنات طلبك</h2></div>
                <span className={styles.shipmentCount}>{data.shipments.length} {data.shipments.length === 1 ? "شحنة" : "شحنات"}</span>
              </div>
              {data.shipments.length > 0 ? (
                <div className={styles.shipmentGrid}>
                  {data.shipments.map((shipment, index) => (
                    <ShipmentCard shipment={shipment} index={index} key={shipment.id} />
                  ))}
                </div>
              ) : (
                <div className={styles.messageCard}>
                  <span className={styles.messageIcon}>i</span>
                  <div><h2>تفاصيل الشحنات غير متاحة بعد</h2><p>لم تُسجّل شحنات منفصلة لهذا الطلب.</p></div>
                </div>
              )}
            </section>
          </>
        )}

        {data && (
          <div className={styles.pageActions}>
            <button
              type="button"
              className={styles.invoiceButton}
              onClick={() => setInvoiceOrderId(orderId)}
              aria-expanded={invoiceOpen}
              aria-controls={invoiceOpen ? "nova-invoice" : undefined}
            >
              <span aria-hidden="true">▤</span> عرض الفاتورة
            </button>
            <Link className={styles.storeButton} href="/">العودة إلى المتجر <span aria-hidden="true">←</span></Link>
          </div>
        )}

        <footer className={styles.footer}>NOVA STORE <span>·</span> توصيل واضح، من البداية حتى الوصول</footer>
      </div>
      {data && invoiceOpen && (
        <section id="nova-invoice" className={`${styles.printInvoice} ${styles.invoicePreview}`} aria-label="فاتورة NOVA INVOICE">
          <div className={styles.invoiceControls}>
            <button type="button" onClick={() => window.print()}>طباعة أو حفظ PDF</button>
            <button type="button" onClick={() => setInvoiceOrderId(null)}>إغلاق</button>
          </div>
          {invoiceError && <p role="alert" className={styles.muted}>{invoiceError}</p>}
          {!invoice && !invoiceError && <p className={styles.muted}>جارٍ تجهيز بيانات الفاتورة الثابتة…</p>}
          {invoice && (
            <>
          <header>
            <div className={styles.printBrand}>✦ NOVA STORE</div>
            <h1>NOVA INVOICE <span>فاتورة الطلب</span></h1>
          </header>
          <div className={styles.printMeta}>
            <p><span>رقم الفاتورة</span><b dir="ltr">{invoice.invoiceNumber}</b></p>
            <p><span>رقم الطلب</span><b dir="ltr">#{invoice.orderNumber}</b></p>
            <p><span>تاريخ الإنشاء</span><b>{formatDate(invoice.createdAt)}</b></p>
            <p><span>حالة الطلب</span><b>{orderStatusLabel}</b></p>
          </div>
          <section className={styles.invoiceOwnerSection} aria-label="بيانات المشتري">
            <div><span>المشتري</span><strong>{invoice.buyer.name}</strong><b>{invoice.buyer.email}</b></div>
            <div><span>التوصيل</span><strong>{invoice.buyer.phone}</strong><b>{[invoice.buyer.country, invoice.buyer.city, invoice.buyer.address].filter(Boolean).join(" · ")}</b></div>
          </section>
          <section>
            <h2>تفاصيل المنتجات</h2>
            {invoice.items.map((item) => (
              <p className={styles.printItem} key={item.id}>
                <span>
                  {item.productName}
                  {Object.entries(item.options).map(([key, value]) => ` · ${key}: ${value}`).join("")}
                  {item.sku ? ` · SKU: ${item.sku}` : ""}
                  × {item.quantity}
                  <small>سعر الوحدة وقت الشراء: {formatMoney(item.unitPrice)} ₪</small>
                </span>
                <b>{formatMoney(item.lineTotal)} ₪</b>
              </p>
            ))}
          </section>
          <div className={styles.printMeta}>
            <p><span>إجمالي المنتجات</span><b>{formatMoney(invoice.subtotal)} ₪</b></p>
            <p><span>رسوم الشحن</span><b>{invoice.shipping.status === "pending" ? "بانتظار التحديد" : `${formatMoney(invoice.shipping.fee)} ₪`}</b></p>
            <p><span>الدفع</span><b>الدفع عند الاستلام — لم يُحصّل بعد</b></p>
          </div>
          <strong className={styles.printTotal}>الإجمالي النهائي: {formatMoney(invoice.total)} ₪</strong>
          <section className={styles.invoiceOwnerSection} aria-label="هوية صاحب المشروع ومصمم المتجر">
            <div className={styles.invoiceOwner}>
              <span>صاحب المشروع ومصمم المتجر</span>
              <strong>{projectOwner.nameAr}</strong>
              <b>{projectOwner.nameEn}</b>
              <small>{projectOwner.title} · {projectOwner.role}</small>
            </div>
            <div className={styles.invoiceSignature}>
              <span>التوقيع</span>
              <strong>{projectOwner.nameAr}</strong>
              <small>{projectOwner.nameEn}</small>
            </div>
            <div className={styles.ownerStamp} role="img" aria-label="ختم هوية شخصي لصلاح قاسم، غير حكومي">
              <span>NOVA STORE</span>
              <strong>{projectOwner.nameAr}</strong>
              <b>{projectOwner.nameEn}</b>
              <small>هوية مؤسس شخصية · غير حكومي</small>
            </div>
          </section>
            </>
          )}
        </section>
      )}
    </main>
  );
}
