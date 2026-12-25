"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { countryName } from "@/lib/countries";

type Company = {
  id: string; ownerUserId: string; legalName: string; tradingName: string;
  registrationNumber: string; businessActivity: string; verificationStatus: string;
  active: number; reviewReason: string; ownerName: string; ownerEmail: string;
  documentsCount: number;
};
type Document = { id: string; companyId: string; documentType: string; byteSize: number };
type CompanyLocation = {
  id: string; companyId: string; type: "branch" | "warehouse"; name: string;
  address: string; countryCode: string; city: string; locationVerified: number; active: number;
};
type Limit = { ownerUserId: string; tier: string; maxProducts: number; maxImagesPerProduct: number; maxEmployees: number; maxLocations: number };
type Approval = { id: string; companyId: string; companyName: string; productId: string; productName: string; requesterName: string; changes: unknown };
type VariantPriceRequest = {
  id: string;
  productId: string;
  productName: string;
  variantId: string;
  sku: string;
  options: Record<string, string>;
  ownerName: string;
  requesterName: string;
  oldPrice: number;
  requestedPrice: number;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  reviewerName: string;
  reviewedAt: string | null;
  reviewReason: string;
};
type StoreRecord={id:string;ownerUserId:string;companyId:string|null;storeName:string;storeSlug:string;status:string;reviewReason:string;reviewedAt:string|null;ownerName:string;ownerEmail:string;productCount:number};
type CommissionRule={id:string;storeProfileId:string;storeName:string|null;categoryId:string|null;commissionPercent:number;active:number;createdAt:string};
type CommissionLedger={id:string;storeProfileId:string;storeName:string;orderId:string;grossAmount:number;commissionAmount:number;netAmount:number;status:string;settledAt:string|null;createdAt:string};
type InventoryMovement={id:string;productId:string;variantId:string|null;movementType:string;quantityDelta:number;stockBefore:number|null;stockAfter:number|null;referenceId:string|null;createdAt:string;productName:string|null;companyName:string|null};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const value = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(value.error || "تعذر إكمال العملية.");
  return value;
}

function jsonBody(value: unknown): RequestInit {
  return { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) };
}

export default function PlatformCompaniesPage() {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [documents, setDocuments] = useState<Document[]>([]);
  const [locations, setLocations] = useState<CompanyLocation[]>([]);
  const [limits, setLimits] = useState<Limit[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [variantPriceRequests, setVariantPriceRequests] = useState<VariantPriceRequest[]>([]);
  const [priceRequestStatus, setPriceRequestStatus] = useState<"all" | "pending" | "approved" | "rejected">("all");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [stores,setStores]=useState<StoreRecord[]>([]);
  const [rules,setRules]=useState<CommissionRule[]>([]);
  const [ledger,setLedger]=useState<CommissionLedger[]>([]);
  const [inventoryMovements,setInventoryMovements]=useState<InventoryMovement[]>([]);

  async function refresh() {
    try {
      const result = await api<{ companies: Company[]; documents: Document[]; limits: Limit[]; locations: CompanyLocation[]; productApprovals: Approval[] }>("/api/admin/companies");
      const approvalResult = await api<{ approvals: Approval[] }>("/api/admin/product-approvals");
      const variantRequestResult = await api<{ requests: VariantPriceRequest[] }>(`/api/admin/variant-price-requests?status=${priceRequestStatus}`);
      const storeResult=await api<{stores:StoreRecord[];rules:CommissionRule[];ledger:CommissionLedger[];inventoryMovements:InventoryMovement[]}>("/api/admin/stores");
      setCompanies(result.companies);
      setDocuments(result.documents);
      setLocations(result.locations);
      setLimits(result.limits);
      setApprovals(approvalResult.approvals);
      setVariantPriceRequests(variantRequestResult.requests);
      setStores(storeResult.stores);setRules(storeResult.rules);setLedger(storeResult.ledger);setInventoryMovements(storeResult.inventoryMovements);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تحميل بيانات الإدارة. يلزم تسجيل الدخول كمدير.");
    }
  }

  useEffect(() => {
    let active = true;
    void Promise.all([
      api<{ companies: Company[]; documents: Document[]; limits: Limit[]; locations: CompanyLocation[] }>("/api/admin/companies"),
      api<{ approvals: Approval[] }>("/api/admin/product-approvals"),
      api<{stores:StoreRecord[];rules:CommissionRule[];ledger:CommissionLedger[];inventoryMovements:InventoryMovement[]}>("/api/admin/stores"),
    ]).then(([result, approvalResult,storeResult]) => {
      if (!active) return;
      setCompanies(result.companies);
      setDocuments(result.documents);
      setLocations(result.locations);
      setLimits(result.limits);
      setApprovals(approvalResult.approvals);
      setStores(storeResult.stores);setRules(storeResult.rules);setLedger(storeResult.ledger);setInventoryMovements(storeResult.inventoryMovements);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "تعذر تحميل بيانات الإدارة.");
    });
    return () => { active = false; };
  }, [priceRequestStatus]);

  async function review(company: Company, verificationStatus: "verified" | "rejected") {
    const reason = verificationStatus === "rejected" ? window.prompt("اكتب سبب رفض توثيق الشركة:")?.trim() ?? "" : "";
    if (verificationStatus === "rejected" && reason.length < 3) return;
    try {
      await api(`/api/admin/companies/${company.id}`, jsonBody({ verificationStatus, reason }));
      setNotice(verificationStatus === "verified" ? "تم توثيق الشركة." : "تم رفض الشركة مع حفظ السبب.");
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذرت مراجعة الشركة.");
    }
  }

  async function toggleCompany(company: Company) {
    try {
      await api(`/api/admin/companies/${company.id}`, jsonBody({ active: company.active !== 1 }));
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر تغيير حالة الشركة.");
    }
  }

  async function reviewStore(store:StoreRecord,status:"active"|"suspended"|"rejected"|"pending") {
    const reason=(status==="suspended"||status==="rejected")
      ? window.prompt(status==="rejected"?"سبب رفض المتجر:":"سبب إيقاف المتجر:")?.trim()??"" : "";
    if((status==="suspended"||status==="rejected")&&reason.length<3)return;
    try {
      await api("/api/admin/stores",jsonBody({id:store.id,status,reason}));
      setNotice(status==="active"?"تم تفعيل المتجر.":"تم تحديث حالة المتجر مع حفظ القرار.");
      await refresh();
    } catch(failure) {
      setError(failure instanceof Error?failure.message:"تعذر تحديث المتجر.");
    }
  }

  async function verifyLocation(location: CompanyLocation) {
    try {
      await api(`/api/admin/companies/${location.companyId}/locations/${location.id}`, jsonBody({
        verified: location.locationVerified !== 1,
      }));
      setNotice(location.locationVerified ? "تم إلغاء توثيق موقع المستودع." : "تم توثيق موقع المستودع.");
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذرت مراجعة موقع المستودع.");
    }
  }

  async function saveLimits(event: FormEvent<HTMLFormElement>, company: Company) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const values = {
      tier: String(form.get("tier") || "standard"),
      maxProducts: Number(form.get("maxProducts")),
      maxImagesPerProduct: Number(form.get("maxImagesPerProduct")),
      maxEmployees: Number(form.get("maxEmployees")),
      maxLocations: Number(form.get("maxLocations")),
    };
    try {
      await api(`/api/admin/companies/${company.id}`, jsonBody({
        limits: {
          tier: values.tier,
          maxProducts: values.maxProducts,
          maxImagesPerProduct: values.maxImagesPerProduct,
          maxEmployees: values.maxEmployees,
          maxLocations: values.maxLocations,
        },
      }));
      setNotice("تم حفظ الحدود المسموح بها.");
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر حفظ الحدود.");
    }
  }

  async function decideApproval(approvalId: string, decision: "approved" | "rejected") {
    const reason = decision === "rejected" ? window.prompt("سبب رفض التغيير:")?.trim() ?? "" : "";
    if (decision === "rejected" && reason.length < 3) return;
    try {
      await api(`/api/admin/product-approvals/${approvalId}`, jsonBody({ decision, reason }));
      await refresh();
      setNotice("تمت معالجة طلب مراجعة المنتج.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر معالجة الطلب.");
    }
  }

  async function decideVariantPriceRequest(requestId: string, decision: "approved" | "rejected") {
    const reason = decision === "rejected" ? window.prompt("سبب رفض سعر التركيبة:")?.trim() ?? "" : "";
    if (decision === "rejected" && reason.length < 3) return;
    try {
      await api(`/api/admin/variant-price-requests/${requestId}`, jsonBody({ decision, reason }));
      setNotice(decision === "approved" ? "تم اعتماد سعر التركيبة." : "تم رفض طلب السعر مع حفظ السبب.");
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذرت مراجعة سعر التركيبة.");
    }
  }

  function openDocument(documentId: string) {
    window.open(`/api/company/documents/${documentId}`, "_blank", "noopener,noreferrer");
  }

  return (
    <main className="company-page">
      <header className="company-header">
        <Link className="company-brand" href="/">NOVA <span>STORE</span></Link>
        <div><small>إدارة المنصة</small><strong>الشركات والتوثيق</strong></div>
        <Link className="company-secondary" href="/">العودة للمتجر</Link>
      </header>
      <section className="company-main">
        <div className="company-title-row"><div><p className="company-kicker">لوحة مدير المنصة</p><h1>إدارة الشركات</h1></div><button className="company-secondary" onClick={() => void refresh()}>تحديث البيانات</button></div>
        {error && <p className="company-error" role="alert">{error}</p>}
        {notice && <p className="company-success" role="status">{notice}</p>}
        <div className="company-card company-list-card">
          <h2>متاجر البائعين وطلبات الانضمام</h2>
          {stores.map((store)=><article className="company-admin-card" key={store.id}>
            <div className="company-admin-title"><div><strong>{store.storeName}</strong><small>{store.ownerName} · {store.ownerEmail} · /stores/{store.storeSlug}</small></div><span className={`company-status ${store.status}`}>{store.status}</span></div>
            {store.reviewReason&&<p className="company-error">سبب القرار: {store.reviewReason}</p>}
            <p>المنتجات المنشورة المتاحة: {store.productCount}</p>
            <div className="company-button-row">
              {store.status!=="active"&&<button className="company-primary" onClick={()=>void reviewStore(store,"active")}>موافقة وتفعيل</button>}
              {store.status==="active"&&<button className="company-danger" onClick={()=>void reviewStore(store,"suspended")}>إيقاف المتجر</button>}
              {store.status!=="rejected"&&<button className="company-secondary" onClick={()=>void reviewStore(store,"rejected")}>رفض المتجر</button>}
            </div>
          </article>)}
          {stores.length===0&&<p className="company-muted">لا توجد متاجر مسجلة اصطناعياً بعد.</p>}
        </div>
        <div className="company-card company-list-card">
          <h2>قواعد العمولات والمستحقات</h2>
          {rules.map((rule)=><div className="company-list-row" key={rule.id}><span>{rule.storeName||"قاعدة عامة"}<small>{rule.categoryId?"تصنيف محدد":"عمولة عامة"}</small></span><strong>{rule.commissionPercent}%</strong></div>)}
          {ledger.map((row)=><div className="company-list-row" key={row.id}><span>{row.storeName} · طلب {row.orderId}<small>الإجمالي {row.grossAmount} ₪ · الصافي {row.netAmount} ₪</small></span><strong>{row.status}</strong></div>)}
          {rules.length===0&&ledger.length===0&&<p className="company-muted">لا توجد بيانات عمولات أو مستحقات حتى الآن.</p>}
        </div>
        <div className="company-card company-list-card">
          <h2>نشاط المستودعات والمخزون</h2>
          {inventoryMovements.map((movement)=><div className="company-list-row" key={movement.id}>
            <span>{movement.companyName||"شركة غير متاحة"} · {movement.productName||"منتج"}<small>{movement.movementType} · التغيير {movement.quantityDelta} · قبل {movement.stockBefore ?? "-"} · بعد {movement.stockAfter ?? "-"} · {movement.createdAt}</small></span>
            <strong>{movement.referenceId ? movement.referenceId.slice(0,8) : "بدون مرجع"}</strong>
          </div>)}
          {inventoryMovements.length===0&&<p className="company-muted">لا توجد حركات مخزون مسجلة حتى الآن.</p>}
        </div>
        <div className="company-card company-list-card">
          <h2>طلبات تسجيل الشركات والوثائق</h2>
          {companies.map((company) => {
            const companyLimit = limits.find((limit) => limit.ownerUserId === company.ownerUserId);
            return <article className="company-admin-card" key={company.id}>
              <div className="company-admin-title">
                <div><strong>{company.tradingName}</strong><small>{company.legalName} · {company.ownerName} · {company.ownerEmail}</small></div>
                <span className={`company-status ${company.verificationStatus}`}>{verificationLabels[company.verificationStatus] ?? company.verificationStatus}</span>
              </div>
              <p>السجل: {company.registrationNumber} · النشاط: {company.businessActivity}</p>
              {company.reviewReason && <p className="company-error">سبب الرفض: {company.reviewReason}</p>}
              <div className="company-button-row">
                {documents.filter((document) => document.companyId === company.id).map((document) => <button key={document.id} className="company-secondary" onClick={() => openDocument(document.id)}>{documentLabels[document.documentType] ?? "وثيقة"} · فتح</button>)}
                {company.verificationStatus !== "verified" && <button className="company-primary" onClick={() => void review(company, "verified")}>توثيق الشركة</button>}
                {company.verificationStatus !== "rejected" && <button className="company-danger" onClick={() => void review(company, "rejected")}>رفض مع السبب</button>}
                <button className="company-secondary" onClick={() => void toggleCompany(company)}>{company.active ? "إيقاف الشركة" : "إعادة تفعيل الشركة"}</button>
              </div>
              <div className="company-location-review">
                <strong>مواقع الفروع والمستودعات</strong>
                {locations.filter((location) => location.companyId === company.id).map((location) => (
                  <div className="company-admin-location" key={location.id}>
                    <span>{location.type === "warehouse" ? "مستودع" : "فرع"} · {location.name}
                      <small>{[countryName(location.countryCode), location.city, location.address].filter(Boolean).join(" · ") || "الموقع غير مكتمل"}</small>
                      <small>{location.locationVerified ? "موثق" : "غير موثق"} · {location.active ? "نشط" : "متوقف"}</small>
                    </span>
                    {location.type === "warehouse" && <button className={location.locationVerified ? "company-danger" : "company-primary"} onClick={() => void verifyLocation(location)}>{location.locationVerified ? "إلغاء التوثيق" : "توثيق المخزون"}</button>}
                  </div>
                ))}
                {locations.every((location) => location.companyId !== company.id) && <small className="company-muted">لم تُسجل مواقع بعد.</small>}
              </div>
              <form className="company-limit-form" onSubmit={(event) => void saveLimits(event, company)}>
                <label>الباقة<input name="tier" defaultValue={companyLimit?.tier ?? "standard"} maxLength={40} /></label>
                <label>المنتجات<input name="maxProducts" type="number" min="0" max="10000" defaultValue={companyLimit?.maxProducts ?? 100} /></label>
                <label>الصور/منتج<input name="maxImagesPerProduct" type="number" min="0" max="20" defaultValue={companyLimit?.maxImagesPerProduct ?? 5} /></label>
                <label>الموظفون<input name="maxEmployees" type="number" min="0" max="10000" defaultValue={companyLimit?.maxEmployees ?? 5} /></label>
                <label>المواقع<input name="maxLocations" type="number" min="0" max="10000" defaultValue={companyLimit?.maxLocations ?? 3} /></label>
                <button className="company-secondary">حفظ الحدود</button>
              </form>
            </article>;
          })}
          {companies.length === 0 && !error && <p className="company-muted">لا توجد شركات مسجلة.</p>}
        </div>
        <div className="company-card company-list-card company-admin-approvals">
          <h2>طلبات اعتماد المنتجات والتغييرات الحساسة</h2>
          {approvals.map((approval) => <article className="company-admin-card" key={approval.id}>
            <strong>{approval.productName} · {approval.companyName}</strong>
            <small>مقدم الطلب: {approval.requesterName}</small>
            <pre>{JSON.stringify(approval.changes, null, 2)}</pre>
            <div className="company-button-row"><button className="company-primary" onClick={() => void decideApproval(approval.id, "approved")}>موافقة</button><button className="company-danger" onClick={() => void decideApproval(approval.id, "rejected")}>رفض</button></div>
          </article>)}
          {approvals.length === 0 && <p className="company-muted">لا توجد تغييرات بانتظار المراجعة.</p>}
        </div>
        <div className="company-card company-list-card company-admin-approvals">
          <div className="company-title-row">
            <h2>سجل أسعار تركيبات المنتجات</h2>
            <label>الحالة<select value={priceRequestStatus} onChange={(event) => setPriceRequestStatus(event.target.value as typeof priceRequestStatus)}>
              <option value="all">الكل</option><option value="pending">معلقة</option><option value="approved">مقبولة</option><option value="rejected">مرفوضة</option>
            </select></label>
          </div>
          {variantPriceRequests.map((request) => (
            <article className="company-admin-card" key={request.id}>
              <div className="company-admin-title">
                <div><strong>{request.productName} · {request.ownerName}</strong><small>SKU: {request.sku} · {Object.entries(request.options).map(([key, value]) => `${key}: ${value}`).join(" · ") || "تركيبة أساسية"}</small></div>
                <span className={`company-status ${request.status}`}>{priceRequestLabels[request.status]}</span>
              </div>
              <p>{request.oldPrice} ₪ ← {request.requestedPrice} ₪ · مقدم الطلب: {request.requesterName} · {request.createdAt}</p>
              {request.reviewedAt && <p>قرار {request.reviewerName} · {request.reviewedAt}{request.reviewReason ? ` · السبب: ${request.reviewReason}` : ""}</p>}
              {request.status === "pending" && <div className="company-button-row">
                <button className="company-primary" onClick={() => void decideVariantPriceRequest(request.id, "approved")}>موافقة السعر</button>
                <button className="company-danger" onClick={() => void decideVariantPriceRequest(request.id, "rejected")}>رفض مع السبب</button>
              </div>}
            </article>
          ))}
          {variantPriceRequests.length === 0 && <p className="company-muted">لا توجد طلبات أسعار بهذه الحالة.</p>}
        </div>
      </section>
    </main>
  );
}

const verificationLabels: Record<string, string> = { pending: "قيد المراجعة", verified: "موثقة", rejected: "مرفوضة" };
const documentLabels: Record<string, string> = { commercial_registration: "السجل التجاري", tax_document: "وثيقة ضريبية", other: "وثيقة أخرى" };
const priceRequestLabels: Record<VariantPriceRequest["status"], string> = { pending: "معلقة", approved: "مقبولة", rejected: "مرفوضة" };
