"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { useCountryOptions } from "@/lib/use-country-options";
import ShipmentDashboard from "@/components/shipment-dashboard";

type Permission =
  | "products.read" | "products.write" | "inventory.read" | "inventory.write"
  | "orders.read" | "orders.write" | "customers.read" | "finance.read" | "reports.read"
  | "support.manage" | "team.manage" | "locations.manage" | "audit.read";
type CompanyData = {
  company: {
    id: string;
    tradingName?: string;
    verificationStatus: "pending" | "verified" | "rejected";
    reviewReason?: string;
    active?: number;
  };
  role: string;
  permissions: Permission[];
  limits?: {
    maxProducts: number; maxImagesPerProduct: number; maxEmployees: number; maxLocations: number;
    tier: string; usedProducts: number; usedEmployees: number; usedLocations: number;
  };
  documents?: Array<{ id: string; documentType: string; byteSize: number }>;
};
type Product = {
  id: string; name: string; description: string; price: number; discount: number;
  category: string; categoryId?: string | null; brandId?: string | null;
  specifications?: Record<string, string | number | boolean>;
  images: string[]; colors: string[]; sizes: string[]; keywords: string[];
  stock: number; status: string;
  variants: Array<{ id: string; sku: string; options: Record<string, string>; priceOverride: number | null; stock: number; active: boolean }>;
};
type CompanyVariantDraft = {
  key: string;
  options: string;
  sku: string;
  stock: string;
  priceOverride: string;
  allocations: Record<string, string>;
};
type VariantPriceRequest = {
  id: string;
  variantId: string;
  requesterName: string;
  oldPrice: number;
  requestedPrice: number;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  reviewerName: string;
  reviewedAt: string | null;
  reviewReason: string;
};
type CatalogCategory = { id: string; name: string; slug: string; parentId: string | null; path: string };
type CatalogBrand = { id: string; name: string; slug: string };
type CatalogSpecification = { id: string; categoryId: string; name: string; dataType: "text" | "number" | "boolean"; unit: string; required: number };
type CatalogMetadata = { enabled: boolean; categories: CatalogCategory[]; brands: CatalogBrand[]; specifications: CatalogSpecification[] };
type CompanyProductForm = {
  name: string; description: string; price: string; discount: string; category: string;
  categoryId: string; brandId: string; specifications: Record<string, string>;
  colors: string; sizes: string; keywords: string; stock: string; status: string;
};
type Member = { id: string; userId: string; name: string; email: string; role: string; active: number };
type Location = {
  id: string;
  type: "branch" | "warehouse";
  name: string;
  address: string;
  countryCode: string;
  city: string;
  locationVerified: number;
  active: number;
};
type InventoryRow = { locationId: string; locationName: string; productId: string; productName: string; quantity: number };
type VariantInventoryRow={locationId:string;locationName:string;productId:string;productName:string;variantId:string;sku:string;optionsJson:string;quantity:number};
type Order = { id: string; status: string; createdAt: string; customerName: string | null; total: number | null; productNames: string; itemCount: number };
type SupportCase = { id: string; orderId: string; type: string; status: string; message: string; resolution: string; customerName: string; createdAt: string };
type StoreProfile = {
  id: string; storeName: string; storeSlug: string; logoUrl: string; bannerUrl: string;
  description: string; businessType: string; contactEmail: string; contactPhone: string;
  address: string; countryCode: string; city: string; shippingPolicy: string;
  returnPolicy: string; exchangePolicy: string; warrantyPolicy: string; status: string;
};
type ShippingZone = {
  id: string; countryCode: string; city: string; excluded: number; shippingFee: number;
  freeShippingMin: number|null; minimumOrder: number; estimatedDaysMin:number|null; estimatedDaysMax:number|null; active:number;
};
type FinanceData = {
  rules: Array<{id:string;categoryId:string|null;commissionPercent:number;active:number}>;
  ledger: Array<{id:string;orderId:string;grossAmount:number;commissionAmount:number;netAmount:number;status:string;settledAt:string|null}>;
  summary: {gross:number;commission:number;net:number};
};
type InventoryAlerts = {
  alerts:Array<{id:string;variantId:string;alertType:"low"| "out";stockAfter:number;createdAt:string}>;
  lowStock:Array<{variantId:string;sku:string;productName:string;stock:number;threshold:number}>;
  outOfStock:Array<{variantId:string;sku:string;productName:string;stock:number;threshold:number}>;
};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(result.error || "تعذر إكمال العملية.");
  return result;
}

function jsonBody(value: unknown, method = "POST"): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) };
}

function priceRequestStatus(status: VariantPriceRequest["status"]) {
  return status === "pending" ? "قيد موافقة المدير" : status === "approved" ? "مقبول" : "مرفوض";
}

const roleLabels: Record<string, string> = {
  owner: "مالك الشركة",
  company_admin: "مدير الشركة",
  product_manager: "مدير المنتجات",
  inventory_manager: "مسؤول المخزون",
  sales_manager: "مسؤول المبيعات والطلبات",
  customer_support: "خدمة العملاء",
  accountant: "محاسب",
};
const companyRoles = [
  ["company_admin", "مدير الشركة"],
  ["product_manager", "مدير المنتجات"],
  ["inventory_manager", "مسؤول المخزون"],
  ["sales_manager", "المبيعات والطلبات"],
  ["customer_support", "خدمة العملاء"],
  ["accountant", "محاسب"],
];
const categories = ["ملابس", "أحذية", "حقائب", "إلكترونيات", "ساعات", "أثاث"];
const emptyProductForm = (): CompanyProductForm => ({
  name: "", description: "", price: "", discount: "0", category: "ملابس",
  categoryId: "", brandId: "", specifications: {},
  colors: "", sizes: "", keywords: "", stock: "1", status: "published",
});

function applicableCompanySpecifications(metadata: CatalogMetadata, categoryId: string) {
  const ancestors = new Set<string>();
  let current = metadata.categories.find((category) => category.id === categoryId);
  while (current) {
    ancestors.add(current.id);
    current = current.parentId ? metadata.categories.find((category) => category.id === current!.parentId) : undefined;
  }
  return metadata.specifications.filter((specification) => ancestors.has(specification.categoryId));
}

export default function CompanyDashboard() {
  const router = useRouter();
  const countries = useCountryOptions();
  const [data, setData] = useState<CompanyData | null>(null);
  const [catalogMetadata, setCatalogMetadata] = useState<CatalogMetadata>({
    enabled: false, categories: [], brands: [], specifications: [],
  });
  const [tab, setTab] = useState("overview");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [products, setProducts] = useState<Product[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [inventory, setInventory] = useState<InventoryRow[]>([]);
  const [variantInventory,setVariantInventory]=useState<VariantInventoryRow[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [cases, setCases] = useState<SupportCase[]>([]);
  const [report, setReport] = useState<unknown>(null);
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, unknown>>>([]);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [teamForm, setTeamForm] = useState({ email: "", role: "product_manager" });
  const [locationForm, setLocationForm] = useState({ type: "warehouse", name: "", countryCode: "", city: "", address: "" });
  const [inventoryForm, setInventoryForm] = useState({ locationId: "", productId: "", quantity: "0" });
  const [productForm, setProductForm] = useState<CompanyProductForm>(emptyProductForm);
  const [productImages, setProductImages] = useState<FileList | null>(null);
  const [currentImages, setCurrentImages] = useState<string[]>([]);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [variantEditing, setVariantEditing] = useState<Product | null>(null);
  const [variantLocations, setVariantLocations] = useState<Array<{ locationId: string; locationName: string }>>([]);
  const [variantDrafts, setVariantDrafts] = useState<CompanyVariantDraft[]>([]);
  const [variantPriceRequests, setVariantPriceRequests] = useState<VariantPriceRequest[]>([]);
  const [draftNotes, setDraftNotes] = useState("");
  const [draftBusy, setDraftBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [storeProfile, setStoreProfile] = useState<StoreProfile|null>(null);
  const [shippingZones, setShippingZones] = useState<ShippingZone[]>([]);
  const [finance, setFinance] = useState<FinanceData|null>(null);
  const [inventoryAlerts, setInventoryAlerts] = useState<InventoryAlerts|null>(null);
  const [transferForm,setTransferForm]=useState({fromLocationId:"",toLocationId:"",variantId:"",quantity:"1"});
  const [storeForm,setStoreForm]=useState({storeName:"",description:"",businessType:"",contactEmail:"",contactPhone:"",address:"",countryCode:"",city:"",shippingPolicy:"",returnPolicy:"",exchangePolicy:"",warrantyPolicy:""});
  const [shippingForm,setShippingForm]=useState({countryCode:"PS",city:"",shippingFee:"20",freeShippingMin:"",minimumOrder:"0",estimatedDaysMin:"1",estimatedDaysMax:"3",excluded:false});
  const [commissionPercent,setCommissionPercent]=useState("10");

  useEffect(() => {
    let active = true;
    void Promise.all([
      api<CompanyData>("/api/company/profile"),
      api<CatalogMetadata>("/api/catalog/metadata"),
    ])
      .then(([profile, metadata]) => {
        if (active) {
          setData(profile);
          setCatalogMetadata(metadata);
          setError("");
        }
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "تعذر تحميل الشركة.");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const can = useCallback((permission: Permission) => !!data?.permissions.includes(permission), [data]);
  const tabs = useMemo(() => [
    ["overview", "نظرة عامة", true],
    ["store", "متجري", can("team.manage")],
    ["shipping", "الشحن", can("locations.manage")],
    ["finance", "العمولات والمستحقات", can("finance.read")],
    ["inventory-alerts", "تنبيهات المخزون", can("inventory.read")],
    ["products", "المنتجات", can("products.read")],
    ["inventory", "الفروع والمخزون", can("inventory.read") || can("locations.manage")],
    ["orders", "الطلبات والتقارير", can("orders.read") || can("reports.read")],
    ["shipments", "الطرود", can("orders.read")],
    ["team", "الموظفون", can("team.manage")],
    ["cases", "المرتجعات والشكاوى", can("support.manage")],
    ["audit", "سجل النشاط", can("audit.read")],
    ["assistant", "مساعد الشركة", true],
  ].filter((item) => item[2]) as Array<[string, string, boolean]>, [can]);

  const loadTab = useCallback(async (nextTab: string) => {
    setTab(nextTab);
    setError("");
    try {
      if (nextTab === "store") {
        const result=await api<{profile:StoreProfile}>("/api/seller/store");
        setStoreProfile(result.profile);
        setStoreForm({
          storeName:result.profile.storeName,description:result.profile.description,
          businessType:result.profile.businessType,contactEmail:result.profile.contactEmail,
          contactPhone:result.profile.contactPhone,address:result.profile.address,
          countryCode:result.profile.countryCode||"",city:result.profile.city,
          shippingPolicy:result.profile.shippingPolicy,returnPolicy:result.profile.returnPolicy,
          exchangePolicy:result.profile.exchangePolicy,warrantyPolicy:result.profile.warrantyPolicy,
        });
      } else if(nextTab==="shipping"){
        setShippingZones((await api<{zones:ShippingZone[]}>("/api/company/shipping-zones")).zones);
      } else if(nextTab==="finance"){
        setFinance(await api<FinanceData>("/api/company/finance"));
      } else if(nextTab==="inventory-alerts"){
        setInventoryAlerts(await api<InventoryAlerts>("/api/company/inventory/alerts"));
      } else if (nextTab === "products" && can("products.read")) {
        setProducts((await api<{ products: Product[] }>("/api/company/products")).products);
      } else if (nextTab === "inventory") {
        const [locationData, inventoryData] = await Promise.all([
          can("inventory.read") ? api<{ locations: Location[] }>("/api/company/locations") : Promise.resolve({ locations: [] }),
          can("inventory.read") ? api<{ inventory: InventoryRow[];variantInventory:VariantInventoryRow[] }>("/api/company/inventory") : Promise.resolve({ inventory: [],variantInventory:[] }),
        ]);
        setLocations(locationData.locations);
        setInventory(inventoryData.inventory);
        setVariantInventory(inventoryData.variantInventory);
        if (!inventoryForm.locationId && locationData.locations.length) {
          setInventoryForm((current) => ({ ...current, locationId: locationData.locations.find((item) => item.type === "warehouse" && item.active)?.id ?? "" }));
        }
        if (can("products.read")) setProducts((await api<{ products: Product[] }>("/api/company/products")).products);
      } else if (nextTab === "orders") {
        const requests: Promise<void>[] = [];
        if (can("orders.read")) {
          requests.push(api<{ orders: Order[] }>("/api/company/orders").then((value) => setOrders(value.orders)));
        }
        if (can("reports.read")) {
          requests.push(api("/api/company/reports?type=sales").then(setReport));
        }
        await Promise.all(requests);
      } else if (nextTab === "team") {
        setMembers((await api<{ members: Member[] }>("/api/company/team")).members);
      } else if (nextTab === "cases") {
        setCases((await api<{ cases: SupportCase[] }>("/api/company/cases")).cases);
      } else if (nextTab === "audit") {
        setAuditLogs((await api<{ logs: Array<Record<string, unknown>> }>("/api/company/audit")).logs);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تحميل بيانات هذا القسم.");
    }
  }, [can, inventoryForm.locationId]);

  async function submitTeam(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await api<{ invitation: { email: string; role: string; expiresAt: string }; token: string }>(
        "/api/company/team", jsonBody(teamForm),
      );
      setNotice(`أنشئت الدعوة لـ ${result.invitation.email}. رمز قبول الدعوة المحلي: ${result.token}`);
      setTeamForm({ email: "", role: "product_manager" });
      await loadTab("team");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر إنشاء الدعوة.");
    } finally {
      setBusy(false);
    }
  }

  async function updateMember(member: Member, updates: { role?: string; active?: boolean }) {
    try {
      await api(`/api/company/team/${member.id}`, jsonBody(updates, "PATCH"));
      await loadTab("team");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تعديل الموظف.");
    }
  }

  async function submitLocation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      await api("/api/company/locations", jsonBody(locationForm));
      setLocationForm({ type: "warehouse", name: "", countryCode: "", city: "", address: "" });
      await loadTab("inventory");
      setNotice("تمت إضافة الموقع.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذرت إضافة الموقع.");
    } finally {
      setBusy(false);
    }
  }

  async function setStock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      await api("/api/company/inventory", jsonBody({
        ...inventoryForm,
        quantity: Number(inventoryForm.quantity),
      }));
      await loadTab("inventory");
      setNotice("تم تحديث المخزون وتسجيل العملية.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تحديث المخزون.");
    } finally {
      setBusy(false);
    }
  }

  async function saveStore(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      await api("/api/seller/store",jsonBody(storeForm,"PATCH"));
      await loadTab("store");
      setNotice("تم حفظ بيانات المتجر.");
    } catch(reason) {
      setError(reason instanceof Error?reason.message:"تعذر حفظ بيانات المتجر.");
    } finally {setBusy(false);}
  }

  async function saveShippingZone(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      await api("/api/company/shipping-zones",jsonBody({
        countryCode:shippingForm.countryCode,
        city:shippingForm.city,
        excluded:shippingForm.excluded,
        shippingFee:Number(shippingForm.shippingFee),
        freeShippingMin:shippingForm.freeShippingMin?Number(shippingForm.freeShippingMin):null,
        minimumOrder:Number(shippingForm.minimumOrder),
        estimatedDaysMin:Number(shippingForm.estimatedDaysMin),
        estimatedDaysMax:Number(shippingForm.estimatedDaysMax),
      }));
      await loadTab("shipping");
      setNotice("تمت إضافة منطقة الشحن.");
    } catch(reason) {
      setError(reason instanceof Error?reason.message:"تعذر حفظ منطقة الشحن.");
    } finally {setBusy(false);}
  }

  async function saveCommission(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      await api("/api/company/finance",jsonBody({commissionPercent:Number(commissionPercent)}));
      await loadTab("finance");
      setNotice("تمت إضافة قاعدة العمولة.");
    } catch(reason) {
      setError(reason instanceof Error?reason.message:"تعذر حفظ قاعدة العمولة.");
    } finally {setBusy(false);}
  }

  async function transferInventory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      await api("/api/company/inventory/transfer",jsonBody({
        fromLocationId:transferForm.fromLocationId,
        toLocationId:transferForm.toLocationId,
        variantId:transferForm.variantId,
        quantity:Number(transferForm.quantity),
      }));
      await loadTab("inventory");
      setNotice("تم نقل المخزون وتسجيل حركة النقل.");
    } catch(reason) {
      setError(reason instanceof Error?reason.message:"تعذر نقل المخزون.");
    } finally {setBusy(false);}
  }

  async function saveProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const images = [...currentImages];
      if (productImages?.length) {
        const formData = new FormData();
        Array.from(productImages).forEach((file) => formData.append("files", file));
        const upload = await api<{ images: string[] }>("/api/uploads", { method: "POST", body: formData });
        images.push(...upload.images);
      }
      const specificationValues: Record<string, string | number | boolean> = {};
      if (catalogMetadata.enabled) {
        for (const specification of applicableCompanySpecifications(catalogMetadata, productForm.categoryId)) {
          const value = productForm.specifications[specification.id];
          if (value === undefined || value === "") continue;
          specificationValues[specification.id] = specification.dataType === "number"
            ? Number(value)
            : specification.dataType === "boolean" ? value === "true" : value;
        }
      }
      const payload = {
        ...productForm,
        ...(catalogMetadata.enabled ? {
          categoryId: productForm.categoryId || null,
          brandId: productForm.brandId || null,
          specifications: specificationValues,
        } : {}),
        price: Number(productForm.price),
        discount: Number(productForm.discount),
        stock: editingProduct ? editingProduct.stock : Number(productForm.stock),
        images,
        colors: productForm.colors.split(",").map((value) => value.trim()).filter(Boolean),
        sizes: productForm.sizes.split(",").map((value) => value.trim()).filter(Boolean),
        keywords: productForm.keywords.split(",").map((value) => value.trim()).filter(Boolean),
        status: productForm.status,
      };
      await api(
        editingProduct ? `/api/company/products/${editingProduct.id}` : "/api/company/products",
        jsonBody(payload, editingProduct ? "PATCH" : "POST"),
      );
      setEditingProduct(null);
      setProductForm(emptyProductForm());
      setProductImages(null);
      setCurrentImages([]);
      await loadTab("products");
      setNotice("تم حفظ المنتج؛ النشر أو تغيير السعر ينتظر موافقة مدير المنصة.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر حفظ المنتج.");
    } finally {
      setBusy(false);
    }
  }

  async function beginVariantEdit(product: Product) {
    setError("");
    setVariantPriceRequests([]);
    try {
      const result = await api<{
        locations: Array<{ locationId: string; locationName: string; quantity: number }>;
        variants: Array<{ id: string; sku: string; options: Record<string, string>; priceOverride: number | null; stock: number; active: boolean }>;
        allocations: Record<string, Array<{ locationId: string; quantity: number }>>;
        priceRequests: VariantPriceRequest[];
      }>(`/api/company/products/${product.id}/variants`);
      const locations = result.locations.map(({ locationId, locationName }) => ({ locationId, locationName }));
      setVariantLocations(locations);
      setVariantDrafts(result.variants.filter((variant) => variant.active).map((variant) => {
        const optionsKey = JSON.stringify(Object.fromEntries(Object.entries(variant.options).sort(([a], [b]) => a.localeCompare(b))));
        const perLocation = new Map((result.allocations[optionsKey] ?? []).map((row) => [row.locationId, String(row.quantity)]));
        return {
          key: variant.id,
          options: Object.entries(variant.options).map(([name, value]) => `${name}=${value}`).join("; "),
          sku: variant.sku,
          stock: String(variant.stock),
          priceOverride: variant.priceOverride === null ? "" : String(variant.priceOverride),
          allocations: Object.fromEntries(locations.map((location) => [location.locationId, perLocation.get(location.locationId) ?? "0"])),
        };
      }));
      setVariantPriceRequests(result.priceRequests);
      setVariantEditing(product);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تحميل خيارات المنتج.");
    }
  }

  async function saveCompanyVariants(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!variantEditing) return;
    setBusy(true);
    setError("");
    try {
      const variants: Array<{ options: Record<string, string>; stock: number; priceOverride: number | null }> = [];
      const allocations: Record<string, Array<{ locationId: string; quantity: number }>> = {};
      for (const draft of variantDrafts) {
        const options: Record<string, string> = {};
        for (const pair of draft.options.split(";")) {
          const separator = pair.indexOf("=");
          if (separator <= 0) throw new Error("اكتب الخيارات بصيغة الاسم=القيمة وافصل بينها بفاصلة منقوطة.");
          options[pair.slice(0, separator).trim()] = pair.slice(separator + 1).trim();
        }
        const optionsKey = JSON.stringify(Object.fromEntries(Object.entries(options).sort(([a], [b]) => a.localeCompare(b))));
        variants.push({
          options,
          stock: Number(draft.stock),
          priceOverride: draft.priceOverride.trim() ? Number(draft.priceOverride) : null,
        });
        allocations[optionsKey] = variantLocations.map((location) => ({
          locationId: location.locationId,
          quantity: Number(draft.allocations[location.locationId] ?? 0),
        }));
      }
      const result = await api<{ approvalRequired: boolean }>(
        `/api/company/products/${variantEditing.id}/variants`,
        jsonBody({ variants, allocations }, "PUT"),
      );
      setVariantEditing(null);
      await loadTab("products");
      setNotice(result.approvalRequired
        ? "تم حفظ المخزون؛ أُرسل تغيير السعر إلى مدير المنصة ولم يُفعّل بعد."
        : "تم حفظ خيارات المنتج وتوزيع مخزونها على المستودعات.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر حفظ خيارات المنتج.");
    } finally {
      setBusy(false);
    }
  }

  function beginEdit(product: Product) {
    setEditingProduct(product);
    setProductForm({
      name: product.name, description: product.description, price: String(product.price),
      discount: String(product.discount), category: product.category,
      categoryId: product.categoryId ?? "", brandId: product.brandId ?? "",
      specifications: Object.fromEntries(Object.entries(product.specifications ?? {}).map(([id, value]) => [id, String(value)])),
      colors: product.colors.join(", "), sizes: product.sizes.join(", "),
      keywords: product.keywords.join(", "), stock: String(product.stock),
      status: product.status === "hidden" ? "hidden" : "published",
    });
    setCurrentImages(product.images);
    setProductImages(null);
  }

  async function requestDelete(product: Product) {
    if (!window.confirm(`إرسال طلب إخفاء المنتج «${product.name}» للمراجعة؟`)) return;
    try {
      await api(`/api/company/products/${product.id}`, { method: "DELETE" });
      await loadTab("products");
      setNotice("تم إرسال طلب الإخفاء إلى مدير المنصة.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر إرسال الطلب.");
    }
  }

  async function generateDraft() {
    setDraftBusy(true);
    setError("");
    try {
      const draft = await api<{ name: string; description: string; category: string; keywords: string[] }>(
        "/api/ai/seller-draft", jsonBody({ notes: draftNotes }),
      );
      const suggestedCategory = catalogMetadata.categories.find((category) => category.name === draft.category);
      setProductForm((current) => ({
        ...current, name: draft.name, description: draft.description,
        category: draft.category,
        ...(suggestedCategory ? { categoryId: suggestedCategory.id } : {}),
        keywords: draft.keywords.join(", "),
      }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر توليد المسودة.");
    } finally {
      setDraftBusy(false);
    }
  }

  async function askCompanyAi(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAiBusy(true);
    setError("");
    try {
      const result = await api<{ reply: string }>("/api/ai/company", jsonBody({ question }));
      setAnswer(result.reply);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر الاتصال بمساعد الشركة.");
    } finally {
      setAiBusy(false);
    }
  }

  async function updateOrder(orderId: string, status: string) {
    try {
      await api("/api/company/orders", jsonBody({ orderId, status }, "PATCH"));
      await loadTab("orders");
      setNotice("تم تحديث حالة طلب شركتك.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تحديث الطلب.");
    }
  }

  async function updateCase(caseId: string, status: string) {
    try {
      await api("/api/company/cases", jsonBody({ caseId, status }, "PATCH"));
      await loadTab("cases");
      setNotice("تم تحديث حالة الطلب.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تحديث الحالة.");
    }
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/");
    router.refresh();
  }

  if (loading) return <main className="company-page"><p className="company-muted">جارٍ تحميل لوحة الشركة…</p></main>;
  if (error && !data) {
    return     <main className="company-page"><section className="company-card"><h1>لوحة الشركة</h1><p className="company-error">{error}</p><Link className="company-back-link" href="/">العودة إلى المتجر</Link></section></main>;
  }
  if (!data) return null;

  return (
    <main className="company-page">
      <header className="company-header">
        <Link className="company-brand" href="/">NOVA <span>STORE</span></Link>
        <div><small>{roleLabels[data.role] ?? data.role}</small><strong>{data.company.tradingName}</strong></div>
        <button className="company-secondary" onClick={() => void logout()}>تسجيل الخروج</button>
      </header>
      <section className="company-main">
        <div className="company-title-row">
          <div><p className="company-kicker">منصة الأعمال</p><h1>إدارة الشركة</h1></div>
          <span className={`company-status ${data.company.verificationStatus}`}>
            {data.company.verificationStatus === "verified" ? "موثقة" : data.company.verificationStatus === "rejected" ? "مرفوضة" : "قيد المراجعة"}
          </span>
        </div>
        {data.company.verificationStatus !== "verified" && (
          <div className="company-notice">
            <strong>حساب الشركة بانتظار التفعيل.</strong>
            <span>{data.company.reviewReason || "يمكنك متابعة الملف والموظفين، لكن العمليات التجارية متوقفة لحين مراجعة الوثائق."}</span>
          </div>
        )}
        {data.limits && <div className="company-limit-line">
          الباقة {data.limits.tier} · المنتجات {data.limits.usedProducts}/{data.limits.maxProducts} · الموظفون/الدعوات {data.limits.usedEmployees}/{data.limits.maxEmployees} · المواقع {data.limits.usedLocations}/{data.limits.maxLocations}
        </div>}
        <nav className="company-tabs">
          {tabs.map(([id, label]) => <button key={id} className={tab === id ? "active" : ""} onClick={() => void loadTab(id)}>{label}</button>)}
        </nav>
        {error && <p className="company-error" role="alert">{error}</p>}
        {notice && <p className="company-success" role="status">{notice}</p>}

        {tab === "overview" && <section className="company-card">
          <h2>{data.company.tradingName || "ملف الشركة"}</h2>
          <p>الصلاحيات الحالية: {data.permissions.map((permission) => permissionLabels[permission] ?? permission).join("، ") || "لا توجد صلاحيات تشغيلية."}</p>
          {data.documents && <p>الوثائق المرفوعة: {data.documents.length}</p>}
          <div className="company-overview-grid">
            {tabs.filter(([id]) => id !== "overview").map(([id, label]) => <button key={id} onClick={() => void loadTab(id)}>{label}<span>←</span></button>)}
          </div>
        </section>}

        {tab === "products" && <section className="company-section-grid">
          {can("products.write") && <form className="company-card company-form" onSubmit={(event) => void saveProduct(event)}>
            <h2>{editingProduct ? "تعديل بيانات المنتج" : "إضافة منتج"}</h2>
            <label>مساعد البائع المحلي<textarea rows={2} value={draftNotes} onChange={(event) => setDraftNotes(event.target.value)} placeholder="مثال: حقيبة جلدية عملية بلون بني…" /></label>
            <button type="button" className="company-secondary" onClick={() => void generateDraft()} disabled={draftBusy}>{draftBusy ? "جارٍ الكتابة…" : "اقتراح عنوان ووصف وتصنيف بالكلمات المفتاحية"}</button>
            <label>اسم المنتج<input required minLength={2} maxLength={120} value={productForm.name} onChange={(event) => setProductForm({ ...productForm, name: event.target.value })} /></label>
            <label>الوصف<textarea required minLength={2} maxLength={2000} value={productForm.description} onChange={(event) => setProductForm({ ...productForm, description: event.target.value })} /></label>
            <div className="company-form-grid">
              <label>السعر<input type="number" min="0" step="0.01" required value={productForm.price} onChange={(event) => setProductForm({ ...productForm, price: event.target.value })} /></label>
              <label>الخصم %<input type="number" min="0" max="100" step="0.1" value={productForm.discount} onChange={(event) => setProductForm({ ...productForm, discount: event.target.value })} /></label>
              <label>القسم{catalogMetadata.enabled
                ? <select required value={productForm.categoryId} onChange={(event) => {
                  const selected = catalogMetadata.categories.find((category) => category.id === event.target.value);
                  const allowed = new Set(applicableCompanySpecifications(catalogMetadata, selected?.id ?? "").map((specification) => specification.id));
                  setProductForm({
                    ...productForm, category: selected?.name ?? productForm.category,
                    categoryId: selected?.id ?? "",
                    specifications: Object.fromEntries(Object.entries(productForm.specifications).filter(([id]) => allowed.has(id))),
                  });
                }}><option value="">اختر تصنيفاً</option>{catalogMetadata.categories.map((category) => <option key={category.id} value={category.id}>{category.path}</option>)}</select>
                : <select value={productForm.category} onChange={(event) => setProductForm({ ...productForm, category: event.target.value })}>{categories.map((category) => <option key={category}>{category}</option>)}</select>}</label>
              {!editingProduct && <label>المخزون الأولي<input type="number" min="0" max="1000000" required value={productForm.stock} onChange={(event) => setProductForm({ ...productForm, stock: event.target.value })} /></label>}
              <label>الألوان<input value={productForm.colors} onChange={(event) => setProductForm({ ...productForm, colors: event.target.value })} placeholder="أسود، أزرق" /></label>
              <label>المقاسات<input value={productForm.sizes} onChange={(event) => setProductForm({ ...productForm, sizes: event.target.value })} placeholder="S، M، L" /></label>
            </div>
            {catalogMetadata.enabled && <>
              <label>العلامة التجارية (اختياري)<select value={productForm.brandId} onChange={(event) => setProductForm({ ...productForm, brandId: event.target.value })}><option value="">بدون علامة محددة</option>{catalogMetadata.brands.map((brand) => <option key={brand.id} value={brand.id}>{brand.name}</option>)}</select></label>
              {applicableCompanySpecifications(catalogMetadata, productForm.categoryId).map((specification) => (
                <label key={specification.id}>{specification.name}{specification.unit ? ` (${specification.unit})` : ""}{specification.required ? " *" : ""}
                  {specification.dataType === "boolean"
                    ? <select required={!!specification.required} value={productForm.specifications[specification.id] ?? ""} onChange={(event) => setProductForm({
                      ...productForm, specifications: { ...productForm.specifications, [specification.id]: event.target.value },
                    })}><option value="">اختر</option><option value="true">نعم</option><option value="false">لا</option></select>
                    : <input required={!!specification.required} type={specification.dataType === "number" ? "number" : "text"} value={productForm.specifications[specification.id] ?? ""} onChange={(event) => setProductForm({
                      ...productForm, specifications: { ...productForm.specifications, [specification.id]: event.target.value },
                    })} />}
                </label>
              ))}
            </>}
            <label>كلمات مفتاحية<input value={productForm.keywords} onChange={(event) => setProductForm({ ...productForm, keywords: event.target.value })} /></label>
            <label>حالة النشر<select value={productForm.status} onChange={(event) => setProductForm({ ...productForm, status: event.target.value })}><option value="published">طلب نشر</option><option value="hidden">طلب إخفاء</option></select></label>
            <label>صور إضافية<input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={(event) => setProductImages(event.target.files)} /><small>حد الباقة يطبق على الخادم.</small></label>
            {currentImages.length > 0 && <div className="company-image-list">{currentImages.map((image, index) => <div key={`${image}-${index}`}><Image src={image} alt="" width={58} height={65} unoptimized /><button type="button" className="company-danger" onClick={() => setCurrentImages((items) => items.filter((_, itemIndex) => itemIndex !== index))}>إزالة الصورة</button></div>)}</div>}
            {editingProduct && <p className="company-muted">المخزون: {editingProduct.stock} — غيّره من تبويب المخزون.</p>}
            <div className="company-button-row">
              <button className="company-primary" disabled={busy}>{busy ? "جارٍ الحفظ…" : editingProduct ? "حفظ التعديلات" : "إرسال المنتج للمراجعة"}</button>
              {editingProduct && <button type="button" className="company-secondary" onClick={() => { setEditingProduct(null); setProductForm(emptyProductForm()); setCurrentImages([]); }}>إلغاء</button>}
            </div>
          </form>}
          <div className="company-product-list">
            {products.map((product) => <article className="company-card company-product-row" key={product.id}>
              {product.images[0] && <Image src={product.images[0]} alt="" width={58} height={65} unoptimized />}
              <div><strong>{product.name}</strong><small>{product.category} · {product.price} ₪ · مخزون {product.stock}</small><small>الحالة: {product.status}</small></div>
              {can("products.write") && <div className="company-button-row"><button className="company-secondary" onClick={() => beginEdit(product)}>تعديل</button>{can("inventory.write") && <button className="company-secondary" onClick={() => void beginVariantEdit(product)}>الخيارات والمخزون</button>}<button className="company-danger" onClick={() => void requestDelete(product)}>طلب إخفاء</button></div>}
            </article>)}
            {products.length === 0 && <p className="company-muted">لا توجد منتجات بعد.</p>}
          </div>
          {variantEditing && <form className="company-card company-form" onSubmit={(event) => void saveCompanyVariants(event)}>
            <h2>خيارات ومخزون: {variantEditing.name}</h2>
            <p className="company-muted">يجب أن يساوي مجموع كل خيار مخزونه، وأن تبقى كمية كل مستودع كما هي. أسعار الخيارات تخضع لموافقة المنصة.</p>
            {variantLocations.length === 0 && <p className="company-error">أنشئ مستودعًا نشطًا قبل إعداد خيارات مستقلة.</p>}
            {variantDrafts.map((draft) => <div className="company-card company-form" key={draft.key}>
              <label>الخيارات<input required value={draft.options} onChange={(event) => setVariantDrafts((current) => current.map((entry) => entry.key === draft.key ? { ...entry, options: event.target.value } : entry))} placeholder="المقاس=M; اللون=أزرق" /></label>
              <label>SKU<input readOnly value={draft.sku || "يُنشأ عند الحفظ"} /></label>
              <label>مجموع المخزون<input type="number" min="0" max="1000000" required value={draft.stock} onChange={(event) => setVariantDrafts((current) => current.map((entry) => entry.key === draft.key ? { ...entry, stock: event.target.value } : entry))} /></label>
              <label>سعر التركيبة (₪)<input type="number" min="0" max="10000000" step="0.01" value={draft.priceOverride} onChange={(event) => setVariantDrafts((current) => current.map((entry) => entry.key === draft.key ? { ...entry, priceOverride: event.target.value } : entry))} placeholder={`سعر المنتج: ${variantEditing.price}`} /></label>
              {variantPriceRequests.filter((request) => request.variantId === draft.key).map((request) => (
                <p className="company-notice" key={request.id}>
                  طلب السعر: {request.oldPrice} ← {request.requestedPrice} ₪ · {priceRequestStatus(request.status)}
                  {request.requesterName && ` · ${request.requesterName}`}
                  {request.reviewedAt && ` · ${request.reviewerName} · ${request.reviewedAt}`}
                  {request.reviewReason && <span> · السبب: {request.reviewReason}</span>}
                </p>
              ))}
              {variantLocations.map((location) => <label key={location.locationId}>{location.locationName}
                <input type="number" min="0" max="1000000" required value={draft.allocations[location.locationId] ?? "0"} onChange={(event) => setVariantDrafts((current) => current.map((entry) => entry.key === draft.key ? { ...entry, allocations: { ...entry.allocations, [location.locationId]: event.target.value } } : entry))} />
              </label>)}
              <button type="button" className="company-danger" onClick={() => setVariantDrafts((current) => current.filter((entry) => entry.key !== draft.key))}>إزالة الخيار</button>
            </div>)}
            <div className="company-button-row">
              <button type="button" className="company-secondary" disabled={variantLocations.length === 0} onClick={() => setVariantDrafts((current) => [...current, {
                key: crypto.randomUUID(), options: "", sku: "", stock: "0", priceOverride: "",
                allocations: Object.fromEntries(variantLocations.map((location) => [location.locationId, "0"])),
              }])}>إضافة تركيبة</button>
              <button className="company-primary" disabled={busy || variantDrafts.length === 0 || variantLocations.length === 0}>{busy ? "جارٍ الحفظ…" : "حفظ الخيارات والمخزون"}</button>
              <button type="button" className="company-secondary" onClick={() => setVariantEditing(null)}>إلغاء</button>
            </div>
          </form>}
        </section>}

        {tab === "inventory" && <section className="company-section-grid">
          {can("locations.manage") && <form className="company-card company-form" onSubmit={(event) => void submitLocation(event)}>
            <h2>إضافة فرع أو مستودع</h2>
            <label>النوع<select value={locationForm.type} onChange={(event) => setLocationForm({ ...locationForm, type: event.target.value })}><option value="warehouse">مستودع</option><option value="branch">فرع</option></select></label>
            <label>الاسم<input required minLength={2} maxLength={120} value={locationForm.name} onChange={(event) => setLocationForm({ ...locationForm, name: event.target.value })} /></label>
            <label>بلد الموقع<select value={locationForm.countryCode} onChange={(event) => setLocationForm({ ...locationForm, countryCode: event.target.value })}><option value="">اختر البلد</option>{countries.map((country) => <option key={country.code} value={country.code}>{country.name}</option>)}</select></label>
            <label>المدينة<input maxLength={120} value={locationForm.city} onChange={(event) => setLocationForm({ ...locationForm, city: event.target.value })} /></label>
            <label>العنوان<input maxLength={300} value={locationForm.address} onChange={(event) => setLocationForm({ ...locationForm, address: event.target.value })} /></label>
            <button className="company-primary" disabled={busy}>إضافة الموقع</button>
          </form>}
          {can("inventory.write") && <form className="company-card company-form" onSubmit={(event) => void setStock(event)}>
            <h2>تحديث مخزون مستودع</h2>
            <label>المستودع<select required value={inventoryForm.locationId} onChange={(event) => setInventoryForm({ ...inventoryForm, locationId: event.target.value })}><option value="">اختر مستودعاً</option>{locations.filter((location) => location.type === "warehouse" && location.active).map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
            <label>المنتج<select required value={inventoryForm.productId} onChange={(event) => setInventoryForm({ ...inventoryForm, productId: event.target.value })}><option value="">اختر منتجاً</option>{products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}</select></label>
            <label>الكمية الجديدة<input type="number" min="0" max="1000000" required value={inventoryForm.quantity} onChange={(event) => setInventoryForm({ ...inventoryForm, quantity: event.target.value })} /></label>
            <button className="company-primary" disabled={busy}>حفظ المخزون</button>
          </form>}
          <div className="company-card company-list-card"><h2>المواقع</h2>{locations.map((location) => <div className="company-list-row" key={location.id}>
            <span>{location.type === "warehouse" ? "مستودع" : "فرع"} · {location.name}<small>{[location.countryCode, location.city, location.address].filter(Boolean).join(" · ") || "بدون موقع"} · {location.locationVerified ? "موقع موثق" : "موقع غير موثق"} · {location.active ? "نشط" : "متوقف"}</small></span>
            {location.active && can("locations.manage") && <button className="company-secondary" onClick={async () => { try { await api(`/api/company/locations/${location.id}`, { method: "DELETE" }); await loadTab("inventory"); } catch (reason) { setError(reason instanceof Error ? reason.message : "تعذر إيقاف الموقع."); } }}>إيقاف</button>}
          </div>)}</div>
          <div className="company-card company-list-card"><h2>كميات المخزون</h2>{variantInventory.map((row)=><div className="company-list-row" key={`${row.locationId}-${row.variantId}`}><span>{row.productName}<small>{row.locationName} · {row.sku} · {Object.entries(JSON.parse(row.optionsJson||"{}") as Record<string,string>).map(([name,value])=>`${name}=${value}`).join(" · ")}</small></span><strong>{row.quantity}</strong></div>)}{variantInventory.length===0&&inventory.map((row)=><div className="company-list-row" key={`${row.locationId}-${row.productId}`}><span>{row.productName}<small>{row.locationName}</small></span><strong>{row.quantity}</strong></div>)}{variantInventory.length===0&&inventory.length===0&&<p className="company-muted">أنشئ مستودعاً لإدارة المخزون حسب الموقع.</p>}</div>
         {can("inventory.write") && <form className="company-card company-form" onSubmit={(event)=>void transferInventory(event)}>
           <h2>نقل المخزون بين المستودعات</h2>
           <label>من المستودع<select required value={transferForm.fromLocationId} onChange={(event)=>setTransferForm({...transferForm,fromLocationId:event.target.value})}><option value="">اختر المستودع</option>{locations.filter((location)=>location.type==="warehouse"&&location.active).map((location)=><option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
           <label>إلى المستودع<select required value={transferForm.toLocationId} onChange={(event)=>setTransferForm({...transferForm,toLocationId:event.target.value})}><option value="">اختر المستودع</option>{locations.filter((location)=>location.type==="warehouse"&&location.active).map((location)=><option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
           <label>التركيبة<select required value={transferForm.variantId} onChange={(event)=>setTransferForm({...transferForm,variantId:event.target.value})}><option value="">اختر التركيبة</option>{products.flatMap((product)=>product.variants.filter((variant)=>variant.active).map((variant)=><option key={variant.id} value={variant.id}>{product.name} · {variant.sku} · {Object.entries(variant.options).map(([name,value])=>`${name}=${value}`).join("; ")}</option>))}</select></label>
           <label>الكمية<input type="number" min="1" required value={transferForm.quantity} onChange={(event)=>setTransferForm({...transferForm,quantity:event.target.value})} /></label>
           <button className="company-primary" disabled={busy}>نقل المخزون</button>
         </form>}
        </section>}

        {tab === "store" && <section className="company-section-grid">
          {storeProfile && <div className="company-card company-list-card"><h2>بيانات المتجر العامة</h2><strong>{storeProfile.storeName}</strong><small>/stores/{storeProfile.storeSlug} · الحالة: {storeProfile.status}</small></div>}
          <form className="company-card company-form" onSubmit={(event)=>void saveStore(event)}>
            <h2>تعديل ملف المتجر</h2>
            <label>اسم المتجر<input required value={storeForm.storeName} onChange={(event)=>setStoreForm({...storeForm,storeName:event.target.value})}/></label>
            <label>الوصف<textarea value={storeForm.description} onChange={(event)=>setStoreForm({...storeForm,description:event.target.value})}/></label>
            <label>نوع النشاط<input value={storeForm.businessType} onChange={(event)=>setStoreForm({...storeForm,businessType:event.target.value})}/></label>
            <label>بريد التواصل<input type="email" value={storeForm.contactEmail} onChange={(event)=>setStoreForm({...storeForm,contactEmail:event.target.value})}/></label>
            <label>هاتف التواصل<input value={storeForm.contactPhone} onChange={(event)=>setStoreForm({...storeForm,contactPhone:event.target.value})}/></label>
            <label>العنوان<input value={storeForm.address} onChange={(event)=>setStoreForm({...storeForm,address:event.target.value})}/></label>
            <label>سياسة الشحن<textarea value={storeForm.shippingPolicy} onChange={(event)=>setStoreForm({...storeForm,shippingPolicy:event.target.value})}/></label>
            <label>سياسة الإرجاع<textarea value={storeForm.returnPolicy} onChange={(event)=>setStoreForm({...storeForm,returnPolicy:event.target.value})}/></label>
            <label>سياسة الاستبدال<textarea value={storeForm.exchangePolicy} onChange={(event)=>setStoreForm({...storeForm,exchangePolicy:event.target.value})}/></label>
            <label>الضمان<textarea value={storeForm.warrantyPolicy} onChange={(event)=>setStoreForm({...storeForm,warrantyPolicy:event.target.value})}/></label>
            <button className="company-primary" disabled={busy}>حفظ بيانات المتجر</button>
          </form>
        </section>}

        {tab === "shipping" && <section className="company-section-grid">
          <form className="company-card company-form" onSubmit={(event)=>void saveShippingZone(event)}>
            <h2>إضافة منطقة شحن</h2>
            <label>رمز البلد<input required value={shippingForm.countryCode} onChange={(event)=>setShippingForm({...shippingForm,countryCode:event.target.value})}/></label>
            <label>المدينة<input value={shippingForm.city} onChange={(event)=>setShippingForm({...shippingForm,city:event.target.value})}/></label>
            <label>رسوم الشحن<input type="number" min="0" value={shippingForm.shippingFee} onChange={(event)=>setShippingForm({...shippingForm,shippingFee:event.target.value})}/></label>
            <label>الشحن المجاني من<input type="number" min="0" value={shippingForm.freeShippingMin} onChange={(event)=>setShippingForm({...shippingForm,freeShippingMin:event.target.value})}/></label>
            <label>الحد الأدنى للطلب<input type="number" min="0" value={shippingForm.minimumOrder} onChange={(event)=>setShippingForm({...shippingForm,minimumOrder:event.target.value})}/></label>
            <label>المدة الدنيا للأيام<input type="number" min="0" value={shippingForm.estimatedDaysMin} onChange={(event)=>setShippingForm({...shippingForm,estimatedDaysMin:event.target.value})}/></label>
            <label>المدة القصوى للأيام<input type="number" min="0" value={shippingForm.estimatedDaysMax} onChange={(event)=>setShippingForm({...shippingForm,estimatedDaysMax:event.target.value})}/></label>
            <label><input type="checkbox" checked={shippingForm.excluded} onChange={(event)=>setShippingForm({...shippingForm,excluded:event.target.checked})}/> استبعاد هذه المنطقة من الشحن</label>
            <button className="company-primary" disabled={busy}>حفظ منطقة الشحن</button>
          </form>
          <div className="company-card company-list-card"><h2>مناطق الشحن</h2>{shippingZones.map((zone)=><div className="company-list-row" key={zone.id}><span>{zone.countryCode}{zone.city?` · ${zone.city}`:""}<small>رسوم {zone.shippingFee} ₪ · الحد الأدنى {zone.minimumOrder} ₪{zone.freeShippingMin!==null?` · مجاني عند ${zone.freeShippingMin} ₪`: ""}</small></span><strong>{zone.active?"نشطة":"متوقفة"}</strong></div>)}{shippingZones.length===0&&<p className="company-muted">لا توجد مناطق شحن بعد.</p>}</div>
        </section>}

        {tab === "finance" && <section className="company-section-grid">
          {can("finance.read") && <form className="company-card company-form" onSubmit={(event)=>void saveCommission(event)}>
            <h2>قاعدة عمولة عامة</h2>
            <label>نسبة العمولة (%)<input type="number" min="0" max="100" value={commissionPercent} onChange={(event)=>setCommissionPercent(event.target.value)}/></label>
            <button className="company-primary" disabled={busy}>حفظ العمولة</button>
          </form>}
          {finance&&<div className="company-card company-list-card"><h2>المستحقات والعمولات</h2><p>الإجمالي: {finance.summary.gross} ₪ · العمولة: {finance.summary.commission} ₪ · الصافي: {finance.summary.net} ₪</p>{finance.ledger.map((row)=><div className="company-list-row" key={row.id}><span>طلب {row.orderId}<small>صافي {row.netAmount} ₪ · عمولة {row.commissionAmount} ₪</small></span><strong>{row.status}</strong></div>)}</div>}
        </section>}

        {tab === "inventory-alerts" && <section className="company-section-grid">
          {inventoryAlerts&&<div className="company-card company-list-card"><h2>تنبيهات المخزون</h2>{inventoryAlerts.lowStock.map((row)=><div className="company-list-row" key={row.variantId}><span>{row.productName}<small>{row.sku} · مخزون منخفض</small></span><strong>{row.stock}</strong></div>)}{inventoryAlerts.outOfStock.map((row)=><div className="company-list-row" key={row.variantId}><span>{row.productName}<small>{row.sku} · نفد المخزون</small></span><strong>0</strong></div>)}{inventoryAlerts.lowStock.length===0&&inventoryAlerts.outOfStock.length===0&&<p className="company-muted">لا توجد تنبيهات منخفضة حالياً.</p>}</div>}
        </section>}

        {tab === "orders" && <section className="company-section-grid">
          {can("reports.read") && <div className="company-card company-list-card"><h2>ملخص المبيعات</h2><pre>{report ? JSON.stringify(report, null, 2) : "لا توجد بيانات تقرير."}</pre></div>}
          {can("orders.read") && <div className="company-card company-list-card"><h2>طلبات الشركة</h2>{orders.map((order) => <article className="company-order-row" key={order.id}>
            <div><strong>طلب {order.id.slice(0, 8)}</strong><small>{order.customerName || "بيانات العميل محدودة"} · {order.productNames} · {order.itemCount} قطعة</small>{order.total !== null && <small>المجموع: {order.total} ₪</small>}</div>
            {can("orders.write") ? <select value={order.status} onChange={(event) => void updateOrder(order.id, event.target.value)}>{["new", "processing", "shipped", "complete", "cancelled"].map((status) => <option key={status} value={status}>{statusLabels[status]}</option>)}</select> : <span>{statusLabels[order.status] ?? order.status}</span>}
          </article>)}{orders.length === 0 && <p className="company-muted">لا توجد طلبات مرتبطة بمنتجات الشركة.</p>}</div>}
        </section>}

        {tab === "shipments" && can("orders.read") && <ShipmentDashboard />}

        {tab === "team" && <section className="company-section-grid">
          <form className="company-card company-form" onSubmit={(event) => void submitTeam(event)}>
            <h2>دعوة موظف</h2>
            <label>بريد الموظف<input type="email" required value={teamForm.email} onChange={(event) => setTeamForm({ ...teamForm, email: event.target.value })} /></label>
            <label>الدور<select value={teamForm.role} onChange={(event) => setTeamForm({ ...teamForm, role: event.target.value })}>{companyRoles.map(([role, label]) => <option key={role} value={role}>{label}</option>)}</select></label>
            <button className="company-primary" disabled={busy}>إنشاء دعوة</button>
            <small>لأن المتجر محلي، شارك رمز الدعوة الذي يظهر بعد الإنشاء مع الموظف.</small>
          </form>
          <div className="company-card company-list-card"><h2>الموظفون</h2>{members.map((member) => <div className="company-list-row" key={member.id}>
            <span>{member.name}<small>{member.email} · {roleLabels[member.role] ?? member.role} · {member.active ? "نشط" : "موقوف"}</small></span>
            <select value={member.role} disabled={!member.active} onChange={(event) => void updateMember(member, { role: event.target.value })}>{companyRoles.map(([role, label]) => <option key={role} value={role}>{label}</option>)}</select>
            <button className={member.active ? "company-danger" : "company-secondary"} onClick={() => void updateMember(member, { active: !member.active })}>{member.active ? "تعطيل" : "تفعيل"}</button>
          </div>)}{members.length === 0 && <p className="company-muted">لم تتم إضافة موظفين.</p>}</div>
        </section>}

        {tab === "cases" && <section className="company-card company-list-card"><h2>المرتجعات والشكاوى</h2>{cases.map((item) => <article className="company-case-row" key={item.id}>
          <div><strong>{item.type === "return" ? "طلب إرجاع" : "شكوى"} · {statusLabels[item.status] ?? item.status}</strong><small>طلب {item.orderId.slice(0, 8)} · {item.customerName}</small><p>{item.message}</p>{item.resolution && <small>المعالجة: {item.resolution}</small>}</div>
          <select value={item.status} onChange={(event) => void updateCase(item.id, event.target.value)}>{["in_review", "resolved", "rejected"].map((status) => <option key={status} value={status}>{statusLabels[status]}</option>)}</select>
        </article>)}{cases.length === 0 && <p className="company-muted">لا توجد حالات دعم حالياً.</p>}</section>}

        {tab === "audit" && <section className="company-card company-list-card"><h2>سجل النشاط غير القابل للتعديل</h2>{auditLogs.map((log, index) => <div className="company-list-row" key={String(log.id ?? index)}>
          <span>{String(log.action)}<small>{String(log.actorName ?? "حساب غير متاح")} · {String(log.actorRole)} · {String(log.createdAt)}</small></span><code>{String(log.entityType)}:{String(log.entityId)}</code>
        </div>)}</section>}

        {tab === "assistant" && <section className="company-card company-ai-card">
          <p className="company-kicker">Ollama المحلي · بيانات حسب الصلاحية</p><h2>مساعد الشركة والموظفين</h2>
          <p className="company-muted">يقرأ فقط المنتجات والطلبات والمخزون والتقارير وسجل النشاط المسموح لدورك. لا يتلقى معرّف شركة من المتصفح.</p>
          <form className="company-form" onSubmit={(event) => void askCompanyAi(event)}>
            <label>اسأل عن العمل<textarea rows={3} minLength={3} maxLength={2000} required value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="مثال: ما المنتجات الأقل مخزوناً؟ أو لخّص مبيعات شركتنا." /></label>
            <button className="company-primary" disabled={aiBusy}>{aiBusy ? "يحلل بيانات الشركة…" : "اسأل مساعد NOVA"}</button>
          </form>
          {answer && <div className="company-ai-answer">{answer}</div>}
        </section>}
      </section>
    </main>
  );
}

const permissionLabels: Record<Permission, string> = {
  "products.read": "عرض المنتجات", "products.write": "إدارة المنتجات",
  "inventory.read": "عرض المخزون", "inventory.write": "تحديث المخزون",
  "orders.read": "عرض الطلبات", "orders.write": "إدارة الطلبات",
  "customers.read": "بيانات العملاء الضرورية", "finance.read": "البيانات المالية",
  "reports.read": "التقارير", "support.manage": "خدمة العملاء",
  "team.manage": "إدارة الموظفين", "locations.manage": "إدارة الفروع",
  "audit.read": "سجل النشاط",
};
const statusLabels: Record<string, string> = {
  new: "جديد", processing: "قيد التجهيز", shipped: "تم الشحن", complete: "مكتمل",
  cancelled: "ملغي", open: "مفتوح", in_review: "قيد المعالجة",
  resolved: "تم الحل", rejected: "مرفوض",
};
