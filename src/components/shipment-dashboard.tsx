"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import styles from "./shipment-dashboard.module.css";

type ParcelStatus =
  | "awaiting_preparation" | "preparing" | "packaging" | "ready_to_ship"
  | "handovered_to_carrier" | "in_transit" | "at_distribution_area"
  | "out_for_delivery" | "delivered" | "delivery_failed" | "cancelled" | "returned";
type ShipmentRow = {
  id: string;
  orderId: string;
  vendorType: "seller" | "company" | "platform";
  vendorName: string;
  parcelStatus: ParcelStatus;
  carrierName: string;
  trackingNumber: string;
  trackingUrl: string;
  deliveryCity: string;
  deliveryIssue: string;
  statusChangedAt: string;
  customerName: string | null;
  itemCount: number;
};
type ShipmentDetails = {
  shipment: ShipmentRow & { internalNotes: string; createdAt: string };
  items: Array<{ id: string; productName: string; quantity: number }>;
  events: Array<{
    id: string;
    parcelStatus: ParcelStatus | null;
    note: string;
    reason: string;
    actorRole: string;
    actorName: string | null;
    occurredAt: string;
  }>;
  returnRecord: null | {
    id: string;
    status: "requested" | "received" | "inspected" | "restocked" | "rejected";
    reason: string;
    requestedAt: string;
  };
  capabilities: { canWrite: boolean; canRestock: boolean };
};
type ListResult = {
  shipments: ShipmentRow[];
  stats: Array<{ status: ParcelStatus; count: number }>;
  performance: {
    delivered: number;
    deliveryFailed: number;
    averageDeliveryHours: number | null;
  };
  pagination: { page: number; pageSize: number; total: number; pages: number };
};
type Filters = {
  q: string;
  status: string;
  city: string;
  carrier: string;
  from: string;
  to: string;
  sellerId: string;
  companyId: string;
};

const statuses: Array<{ value: ParcelStatus; label: string }> = [
  { value: "awaiting_preparation", label: "بانتظار التجهيز" },
  { value: "preparing", label: "قيد التجهيز" },
  { value: "packaging", label: "قيد التغليف" },
  { value: "ready_to_ship", label: "جاهزة للشحن" },
  { value: "handovered_to_carrier", label: "سُلّمت لشركة الشحن" },
  { value: "in_transit", label: "بالطريق" },
  { value: "at_distribution_area", label: "وصلت إلى منطقة التوزيع" },
  { value: "out_for_delivery", label: "خرجت للتسليم" },
  { value: "delivered", label: "تم التسليم" },
  { value: "delivery_failed", label: "تعذّر التسليم" },
  { value: "cancelled", label: "ملغاة" },
  { value: "returned", label: "مرتجعة" },
];

const initialFilters: Filters = {
  q: "", status: "", city: "", carrier: "", from: "", to: "", sellerId: "", companyId: "",
};
const returnStatusLabels: Record<NonNullable<ShipmentDetails["returnRecord"]>["status"], string> = {
  requested: "طلب إرجاع مسجل",
  received: "تم الاستلام وينتظر الفحص",
  inspected: "تم الفحص",
  restocked: "أُعيد المخزون بعد الفحص",
  rejected: "رُفض الإرجاع بعد الفحص",
};

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const body = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(body.error || "تعذر تنفيذ الطلب.");
  return body;
}

function statusLabel(status: ParcelStatus) {
  return statuses.find((item) => item.value === status)?.label ?? status;
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "غير متاح";
  return new Intl.DateTimeFormat("ar", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export default function ShipmentDashboard({ adminView = false }: { adminView?: boolean }) {
  const [filters, setFilters] = useState(initialFilters);
  const [result, setResult] = useState<ListResult | null>(null);
  const [details, setDetails] = useState<ShipmentDetails | null>(null);
  const [draftStatus, setDraftStatus] = useState<ParcelStatus>("awaiting_preparation");
  const [draftFields, setDraftFields] = useState({
    carrierName: "", trackingNumber: "", trackingUrl: "", deliveryCity: "",
    deliveryIssue: "", internalNotes: "",
  });
  const [returnReason, setReturnReason] = useState("");
  const [returnNote, setReturnNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadList = useCallback(async (nextFilters: Filters) => {
    setError("");
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(nextFilters)) {
      if (value) query.set(key, value);
    }
    try {
      setResult(await request<ListResult>(`/api/shipments?${query.toString()}`));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تحميل الطرود.");
    }
  }, []);

  useEffect(() => {
    let active = true;
    void request<ListResult>("/api/shipments")
      .then((value) => {
        if (active) setResult(value);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "تعذر تحميل الطرود.");
      });
    return () => { active = false; };
  }, []);

  async function loadDetails(shipmentId: string) {
    setError("");
    try {
      const value = await request<ShipmentDetails>(`/api/shipments/${encodeURIComponent(shipmentId)}`);
      setDetails(value);
      setDraftStatus(value.shipment.parcelStatus);
      setDraftFields({
        carrierName: value.shipment.carrierName,
        trackingNumber: value.shipment.trackingNumber,
        trackingUrl: value.shipment.trackingUrl,
        deliveryCity: value.shipment.deliveryCity,
        deliveryIssue: value.shipment.deliveryIssue,
        internalNotes: value.shipment.internalNotes,
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تحميل تفاصيل الشحنة.");
    }
  }

  async function refresh() {
    await loadList(filters);
    if (details) await loadDetails(details.shipment.id);
  }

  async function saveStatus(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!details) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(`/api/shipments/${encodeURIComponent(details.shipment.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parcelStatus: draftStatus }),
      });
      setNotice("تم تسجيل تحديث حالة الشحنة.");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تحديث الحالة.");
    } finally {
      setBusy(false);
    }
  }

  async function saveTracking(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!details) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(`/api/shipments/${encodeURIComponent(details.shipment.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draftFields),
      });
      setNotice("تم حفظ بيانات التتبع والملاحظات.");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر حفظ بيانات التتبع.");
    } finally {
      setBusy(false);
    }
  }

  async function returnAction(action: "request" | "receive" | "inspect" | "restock", accepted?: boolean) {
    if (!details) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(`/api/shipments/${encodeURIComponent(details.shipment.id)}/returns`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "request"
          ? { action, reason: returnReason }
          : action === "inspect"
            ? { action, accepted: !!accepted, note: returnNote }
            : { action }),
      });
      setReturnReason("");
      setReturnNote("");
      setNotice("تم تسجيل خطوة الإرجاع في سجل الشحنة.");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تحديث مسار الإرجاع.");
    } finally {
      setBusy(false);
    }
  }

  const total = result?.pagination.total ?? 0;
  return (
    <section className={styles.dashboard} aria-labelledby="parcel-dashboard-title">
      <header className={styles.heading}>
        <div>
          <span>NOVA PARCELS</span>
          <h2 id="parcel-dashboard-title">إدارة الطرود والشحنات</h2>
          <p>التحديثات يدوية؛ لا يوجد تتبع مباشر أو موعد وصول مؤكد دون تكامل مع الناقل.</p>
        </div>
        <button type="button" onClick={() => void refresh()}>تحديث</button>
      </header>

      <div className={styles.stats}>
        <article><span>إجمالي النتائج</span><strong>{total}</strong></article>
        {(result?.stats ?? []).map((item) => (
          <article key={item.status}><span>{statusLabel(item.status)}</span><strong>{item.count}</strong></article>
        ))}
        {result && <>
          <article><span>تم التسليم</span><strong>{result.performance.delivered}</strong></article>
          <article><span>تعذّر التسليم</span><strong>{result.performance.deliveryFailed}</strong></article>
          <article><span>متوسط الوقت المسجل للتسليم</span><strong>
            {result.performance.averageDeliveryHours === null
              ? "—"
              : `${new Intl.NumberFormat("ar", { maximumFractionDigits: 1 }).format(result.performance.averageDeliveryHours)} ساعة`}
          </strong></article>
        </>}
      </div>

      <form className={styles.filters} onSubmit={(event) => {
        event.preventDefault();
        void loadList(filters);
      }}>
        <label className={styles.search}>بحث برقم الطلب أو الشحنة أو العميل أو الناقل
          <input value={filters.q} maxLength={120} onChange={(event) => setFilters({ ...filters, q: event.target.value })} />
        </label>
        <label>الحالة<select value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}>
          <option value="">كل الحالات</option>{statuses.map((status) => <option key={status.value} value={status.value}>{status.label}</option>)}
        </select></label>
        <label>المدينة<input maxLength={120} value={filters.city} onChange={(event) => setFilters({ ...filters, city: event.target.value })} /></label>
        <label>شركة الشحن<input maxLength={120} value={filters.carrier} onChange={(event) => setFilters({ ...filters, carrier: event.target.value })} /></label>
        <label>من تاريخ<input type="date" value={filters.from} onChange={(event) => setFilters({ ...filters, from: event.target.value })} /></label>
        <label>إلى تاريخ<input type="date" value={filters.to} onChange={(event) => setFilters({ ...filters, to: event.target.value })} /></label>
        {adminView && <>
          <label>معرّف البائع<input value={filters.sellerId} onChange={(event) => setFilters({ ...filters, sellerId: event.target.value })} /></label>
          <label>معرّف الشركة<input value={filters.companyId} onChange={(event) => setFilters({ ...filters, companyId: event.target.value })} /></label>
        </>}
        <button type="submit">تطبيق الفلاتر</button>
      </form>

      {error && <p className={styles.error} role="alert">{error}</p>}
      {notice && <p className={styles.notice} role="status">{notice}</p>}

      <div className={styles.shipments}>
        {(result?.shipments ?? []).map((shipment) => (
          <article className={styles.shipment} key={shipment.id}>
            <div className={styles.shipmentTop}>
              <div><strong>طلب #{shipment.orderId.slice(0, 10)}</strong><small>{shipment.vendorName}</small></div>
              <span>{statusLabel(shipment.parcelStatus)}</span>
            </div>
            <div className={styles.facts}>
              <span>الشحنة: <b dir="ltr">{shipment.id.slice(0, 12)}</b></span>
              {shipment.customerName && <span>العميل: <b>{shipment.customerName}</b></span>}
              {shipment.carrierName && <span>الناقل: <b>{shipment.carrierName}</b></span>}
              {shipment.trackingNumber && <span>التتبع: <b dir="ltr">{shipment.trackingNumber}</b></span>}
              {shipment.deliveryCity && <span>المدينة: <b>{shipment.deliveryCity}</b></span>}
              <span>آخر تحديث: <b>{formatDate(shipment.statusChangedAt)}</b></span>
            </div>
            <button type="button" className={styles.detailsButton} onClick={() => void loadDetails(shipment.id)}>
              تفاصيل الشحنة وسجل الحركة
            </button>
          </article>
        ))}
        {result && result.shipments.length === 0 && <p className={styles.empty}>لا توجد شحنات مطابقة للفلاتر.</p>}
      </div>

      {result && result.pagination.pages > 1 && (
        <div className={styles.pagination}>
          <button type="button" disabled={result.pagination.page <= 1} onClick={() => {
            const next = { ...filters, page: String(result.pagination.page - 1) };
            void loadList(next);
          }}>السابق</button>
          <span>صفحة {result.pagination.page} من {result.pagination.pages}</span>
          <button type="button" disabled={result.pagination.page >= result.pagination.pages} onClick={() => {
            const next = { ...filters, page: String(result.pagination.page + 1) };
            void loadList(next);
          }}>التالي</button>
        </div>
      )}

      {details && (
        <section className={styles.details} aria-labelledby="parcel-details-title">
          <div className={styles.detailsHeading}>
            <div><span>شحنة #{details.shipment.id.slice(0, 12)}</span><h3 id="parcel-details-title">{details.shipment.vendorName} · {statusLabel(details.shipment.parcelStatus)}</h3></div>
            <button type="button" onClick={() => setDetails(null)}>إغلاق التفاصيل</button>
          </div>
          <div className={styles.itemList}>
            {details.items.map((item) => <p key={item.id}>{item.productName}<b>× {item.quantity}</b></p>)}
          </div>
          <div className={styles.detailGrid}>
            <form onSubmit={(event) => void saveStatus(event)}>
              <h4>تحديث حالة الشحنة</h4>
              <label>الحالة<select value={draftStatus} onChange={(event) => setDraftStatus(event.target.value as ParcelStatus)}>
                {statuses.filter((status) => status.value !== "returned").map((status) => <option key={status.value} value={status.value}>{status.label}</option>)}
                {details.shipment.parcelStatus === "returned" && <option value="returned" disabled>مرتجعة (تُحدّث عبر مسار الإرجاع)</option>}
              </select></label>
              <button disabled={busy || !details.capabilities.canWrite || draftStatus === details.shipment.parcelStatus || draftStatus === "returned"}>حفظ الحالة</button>
            </form>
            <form onSubmit={(event) => void saveTracking(event)}>
              <h4>بيانات الناقل والتوصيل</h4>
              <label>شركة الشحن<input maxLength={120} value={draftFields.carrierName} onChange={(event) => setDraftFields({ ...draftFields, carrierName: event.target.value })} /></label>
              <label>رقم التتبع<input maxLength={160} dir="ltr" value={draftFields.trackingNumber} onChange={(event) => setDraftFields({ ...draftFields, trackingNumber: event.target.value })} /></label>
              <label>رابط تتبع الناقل<input type="url" maxLength={2048} dir="ltr" value={draftFields.trackingUrl} onChange={(event) => setDraftFields({ ...draftFields, trackingUrl: event.target.value })} /></label>
              <label>مدينة التوصيل<input maxLength={120} value={draftFields.deliveryCity} onChange={(event) => setDraftFields({ ...draftFields, deliveryCity: event.target.value })} /></label>
              <label>مشكلة التوصيل<textarea maxLength={1000} rows={2} value={draftFields.deliveryIssue} onChange={(event) => setDraftFields({ ...draftFields, deliveryIssue: event.target.value })} /></label>
              <label>ملاحظات داخلية<textarea maxLength={2000} rows={2} value={draftFields.internalNotes} onChange={(event) => setDraftFields({ ...draftFields, internalNotes: event.target.value })} /></label>
              <button disabled={busy || !details.capabilities.canWrite}>حفظ البيانات</button>
            </form>
          </div>
          <div className={styles.returnFlow}>
            <h4>الإرجاع وإعادة المخزون</h4>
            {details.returnRecord
              ? <p>{returnStatusLabels[details.returnRecord.status]} · {details.returnRecord.reason}</p>
              : details.shipment.parcelStatus === "delivered" && details.capabilities.canWrite
                ? <form onSubmit={(event) => { event.preventDefault(); void returnAction("request"); }}>
                  <label>سبب الإرجاع<input required minLength={3} maxLength={1000} value={returnReason} onChange={(event) => setReturnReason(event.target.value)} /></label>
                  <button disabled={busy}>تسجيل طلب إرجاع</button>
                </form>
                : <p>لا يوجد طلب إرجاع مسجل لهذه الشحنة.</p>}
            {details.returnRecord?.status === "requested" && details.capabilities.canWrite &&
              <button type="button" disabled={busy} onClick={() => void returnAction("receive")}>تأكيد استلام المنتج المرتجع</button>}
            {details.returnRecord?.status === "received" && details.capabilities.canWrite && <>
              <label>ملاحظة الفحص<input maxLength={2000} value={returnNote} onChange={(event) => setReturnNote(event.target.value)} /></label>
              <div className={styles.returnActions}>
                <button type="button" disabled={busy} onClick={() => void returnAction("inspect", true)}>اجتاز الفحص</button>
                <button type="button" disabled={busy} onClick={() => void returnAction("inspect", false)}>رفض بعد الفحص</button>
              </div>
            </>}
            {details.returnRecord?.status === "inspected" && details.capabilities.canRestock &&
              <button type="button" disabled={busy} onClick={() => void returnAction("restock")}>إعادة المخزون بعد الفحص</button>}
            {details.returnRecord?.status === "inspected" && !details.capabilities.canRestock &&
              <p>إعادة المخزون تتطلب صلاحية الطلبات والمخزون معاً.</p>}
          </div>
          <div className={styles.history}>
            <h4>سجل حركة الشحنة</h4>
            {details.events.map((event) => (
              <article key={event.id}>
                <strong>{event.note || (event.parcelStatus ? statusLabel(event.parcelStatus) : "تحديث قديم")}</strong>
                <span>{event.actorName || event.actorRole || "النظام"} · {formatDate(event.occurredAt)}</span>
                {event.reason && <small>{event.reason}</small>}
              </article>
            ))}
            {details.events.length === 0 && <p>لا توجد أحداث مسجلة.</p>}
          </div>
        </section>
      )}
    </section>
  );
}
