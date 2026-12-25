"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { countryName } from "@/lib/countries";
import { prioritizeProducts, productLocationRank, productShippingLabel } from "@/lib/product-location";
import { useCountryOptions } from "@/lib/use-country-options";
import {
  availableCatalogOptionValues,
  matchesCatalogProduct,
  normalizeSearchText,
  suggestCatalogProducts,
} from "@/lib/catalog-search";
import ShipmentDashboard from "@/components/shipment-dashboard";
import { projectOwner } from "@/lib/project-identity";

const categories = [
  { name: "ملابس", icon: "✦", image: "/categories/clothes.jpg" },
  { name: "أحذية", icon: "◈", image: "/categories/shoes.jpg" },
  { name: "حقائب", icon: "◇", image: "/categories/bags.jpg" },
  { name: "إلكترونيات", icon: "⌘", image: "/categories/electronics.jpg" },
  { name: "ساعات", icon: "◷", image: "/categories/watches.jpg" },
  { name: "أثاث", icon: "⌂", image: "/categories/furniture.jpg" },
];
const allCategories = ["الكل", ...categories.map((category) => category.name)];

type Role = "admin" | "seller" | "customer";
type User = {
  id: string;
  name: string;
  email: string;
  role: Role;
  sellerStatus: "none" | "pending" | "approved" | "rejected";
  accountType?: "platform_admin" | "customer" | "independent_seller" | "company" | "company_employee";
  countryCode: string | null;
  city: string;
  address: string;
  prioritizeLocal: boolean;
  inventoryCountryCode: string | null;
  inventoryCity: string;
  inventoryAddress: string;
  inventoryVerified: boolean;
  shippingCountryCodes: string[];
  shippingVerified: boolean;
};
type Product = {
  id: string;
  sellerId: string | null;
  sellerName: string;
  name: string;
  description: string;
  price: number;
  discount: number;
  category: string;
  categoryId?: string | null;
  categorySlug?: string | null;
  brandId?: string | null;
  brandName?: string | null;
  brandSlug?: string | null;
  specifications?: Record<string, string | number | boolean>;
  images: string[];
  colors: string[];
  sizes: string[];
  keywords: string[];
  stock: number;
  status: "draft" | "published" | "hidden";
  createdAt: string;
  stockCountryCode: string | null;
  stockCity: string;
  stockLocationVerified: boolean;
  shippingCountryCodes: string[];
  shippingVerified: boolean;
  variants: Array<{
    id: string;
    sku: string;
    options: Record<string, string>;
    priceOverride: number | null;
    stock: number;
    active: boolean;
  }>;
};
type CartLine = { product: Product; quantity: number; size?: string; variantId?: string; options?: Record<string, string> };
type VariantDraft = { key: string; options: string; stock: string; priceOverride: string };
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
type InventoryMovement = {
  id: string;
  variantId: string | null;
  type: "opening" | "adjustment" | "sale";
  quantityDelta: number;
  stockBefore: number;
  stockAfter: number;
  referenceId: string;
  createdAt: string;
};
type Order = {
  id: string;
  userId: string;
  customerName: string;
  total: number;
  status: string;
  createdAt: string;
  customerPhone?: string;
  shippingAddress?: string;
  shippingCountryCode?: string;
  shippingCity?: string;
  items: Array<{
    id: string;
    productName: string;
    quantity: number;
    unitPrice: number;
    size: string;
    sku: string;
    options: Record<string, string>;
  }>;
};
type CustomerCase = {
  id: string;
  orderId: string;
  companyName: string;
  type: "return" | "complaint";
  status: string;
  message: string;
  resolution: string;
  createdAt: string;
};
type AdminSummary = {
  users: Array<{
    id: string;
    name: string;
    email: string;
    role: Role;
    sellerStatus: User["sellerStatus"];
    active: number;
    inventoryCountryCode: string | null;
    inventoryCity: string;
    inventoryAddress: string;
    inventoryVerified: number;
    shippingCountryCodes: string;
    shippingVerified: number;
    createdAt: string;
  }>;
  products: Product[];
  totals: { users: number; products: number; orders: number; revenue: number };
};
type ProductFormState = {
  name: string;
  description: string;
  price: string;
  discount: string;
  category: string;
  categoryId: string;
  brandId: string;
  specifications: Record<string, string>;
  colors: string;
  sizes: string;
  keywords: string;
  stock: string;
  status: Product["status"];
  images: string[];
};
type AiMessage = { role: "user" | "assistant"; content: string; products?: Product[] };
type SellerDraft = { name: string; description: string; category: string; keywords: string[] };
type CatalogCategory = { id: string; name: string; slug: string; parentId: string | null; sortOrder: number; depth: number; path: string };
type CatalogBrand = { id: string; name: string; slug: string };
type CatalogSpecification = {
  id: string;
  categoryId: string;
  key: string;
  name: string;
  dataType: "text" | "number" | "boolean";
  unit: string;
  filterable: number;
  required: number;
};
type CatalogMetadata = { enabled: boolean; categories: CatalogCategory[]; brands: CatalogBrand[]; specifications: CatalogSpecification[] };

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(data.error || "تعذر إكمال العملية.");
  return data;
}

function jsonBody(value: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  };
}

function money(value: number) {
  return `${new Intl.NumberFormat("ar", { maximumFractionDigits: 2 }).format(value)} ₪`;
}

function supportsSizeSelection(product: Product) {
  return product.category === "ملابس" || product.category === "أحذية";
}

function needsProductSize(product: Product) {
  return supportsSizeSelection(product) && product.sizes.length > 0;
}

function safeVariants(product: Product) {
  return Array.isArray(product.variants) ? product.variants : [];
}

function productOptionKeys(product: Product) {
  const variants = safeVariants(product);
  const configured = variants.some((variant) => Object.keys(variant.options).length > 0);
  if (configured) return [...new Set(variants.filter((variant) => variant.active)
    .flatMap((variant) => Object.keys(variant.options)))];
  return [
    ...(product.colors.length > 0 ? ["color"] : []),
    ...(needsProductSize(product) ? ["size"] : []),
  ];
}

function optionsLabel(key: string) {
  return ({ color: "اللون", colour: "اللون", size: "المقاس", "اللون": "اللون", "المقاس": "المقاس" } as Record<string, string>)[key.toLocaleLowerCase()] ?? key;
}

function priceRequestStatus(status: VariantPriceRequest["status"]) {
  return status === "pending" ? "بانتظار موافقة المدير" : status === "approved" ? "مقبول" : "مرفوض";
}

function optionValues(product: Product, key: string) {
  const variants = safeVariants(product);
  const configured = variants.some((variant) => Object.keys(variant.options).length > 0);
  if (!configured) return key === "size" ? product.sizes : key === "color" ? product.colors : [];
  return [...new Set(variants.filter((variant) => variant.active)
    .map((variant) => variant.options[key]).filter((value): value is string => !!value))];
}

function optionAvailable(product: Product, key: string, value: string, selected: Record<string, string>) {
  const variants = safeVariants(product);
  const configured = variants.some((variant) => Object.keys(variant.options).length > 0);
  if (!configured) return product.stock > 0;
  return variants.some((variant) => variant.active && variant.stock > 0 &&
    variant.options[key] === value &&
    Object.entries(selected).every(([selectedKey, selectedValue]) =>
      selectedKey === key || !selectedValue || variant.options[selectedKey] === selectedValue));
}

function matchingVariant(product: Product, options: Record<string, string>) {
  const variants = safeVariants(product);
  const configured = variants.some((variant) => Object.keys(variant.options).length > 0);
  if (!configured) return variants.find((variant) => variant.active);
  return variants.find((variant) => variant.active &&
    Object.entries(variant.options).every(([key, value]) => options[key] === value));
}

function lineStock(line: CartLine) {
  return safeVariants(line.product).find((variant) => variant.id === line.variantId)?.stock ?? line.product.stock;
}

function linePrice(line: CartLine) {
  const variant = safeVariants(line.product).find((entry) => entry.id === line.variantId);
  const price = variant?.priceOverride ?? line.product.price;
  return Math.round(price * (1 - line.product.discount / 100) * 100) / 100;
}

function cartLineKey(line: CartLine) {
  return `${line.product.id}::${line.variantId ?? ""}::${JSON.stringify(line.options ?? {})}`;
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "حدث خطأ غير متوقع.";
}

function Brand({ compact = false, large = false }: { compact?: boolean; large?: boolean }) {
  return (
    <span className={`brand-mark${compact ? " brand-mark--compact" : ""}${large ? " brand-mark--large" : ""}`} aria-label="NOVA STORE">
      <span className="brand-star">✦</span>
      <span className="brand-nova">NOVA</span>
      <span className="brand-store"><i />STORE<i /></span>
      {large && <span className="brand-salah">{projectOwner.nameEn}</span>}
    </span>
  );
}

function initialProductForm(product?: Product): ProductFormState {
  return {
    name: product?.name ?? "",
    description: product?.description ?? "",
    price: product ? String(product.price) : "",
    discount: product ? String(product.discount) : "0",
    category: product?.category ?? "ملابس",
    categoryId: product?.categoryId ?? "",
    brandId: product?.brandId ?? "",
    specifications: Object.fromEntries(Object.entries(product?.specifications ?? {}).map(([id, value]) => [id, String(value)])),
    colors: product?.colors.join(", ") ?? "",
    sizes: product?.sizes.join(", ") ?? "",
    keywords: product?.keywords.join(", ") ?? "",
    stock: product ? String(product.stock) : "1",
    status: product?.status ?? "draft",
    images: product?.images ?? [],
  };
}

function applicableSpecifications(metadata: CatalogMetadata, categoryId: string) {
  if (!categoryId) return [];
  const ancestors = new Set<string>();
  let current = metadata.categories.find((category) => category.id === categoryId);
  while (current) {
    ancestors.add(current.id);
    current = current.parentId ? metadata.categories.find((category) => category.id === current!.parentId) : undefined;
  }
  return metadata.specifications.filter((specification) => ancestors.has(specification.categoryId));
}

function pickFeaturedProducts(products: Product[], countryCode: string | null, prioritizeLocal: boolean) {
  const candidates = products.filter((product) =>
    !product.id.startsWith("seed-") &&
    product.status === "published" &&
    product.stock > 0 &&
    product.images.some((image) => typeof image === "string" && image.trim().length > 0),
  );
  for (let index = candidates.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [candidates[index], candidates[swapIndex]] = [candidates[swapIndex], candidates[index]];
  }
  return prioritizeProducts(candidates, countryCode, prioritizeLocal).slice(0, 2);
}

export default function Home() {
  const router = useRouter();
  const countries = useCountryOptions();
  const [products, setProducts] = useState<Product[]>([]);
  const [catalogMetadata, setCatalogMetadata] = useState<CatalogMetadata>({
    enabled: false, categories: [], brands: [], specifications: [],
  });
  const [catalogSearchProducts, setCatalogSearchProducts] = useState<Product[]>([]);
  const [catalogSearchSuggestions, setCatalogSearchSuggestions] = useState<Product[]>([]);
  const [catalogSearchBusy, setCatalogSearchBusy] = useState(false);
  const [catalogSearchError, setCatalogSearchError] = useState("");
  const [catalogPagination, setCatalogPagination] = useState({ page: 1, pageSize: 24, total: 0, pages: 1 });
  const [catalogPage, setCatalogPage] = useState(1);
  const [featuredProducts, setFeaturedProducts] = useState<Product[]>([]);
  const [failedFeaturedImages, setFailedFeaturedImages] = useState<string[]>([]);
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [search, setSearch] = useState("");
  const [aiSearchIds, setAiSearchIds] = useState<string[] | null>(null);
  const [aiSearchExplanation, setAiSearchExplanation] = useState("");
  const [aiSearchBusy, setAiSearchBusy] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState("الكل");
  const [selectedCategoryId, setSelectedCategoryId] = useState("");
  const [selectedBrandId, setSelectedBrandId] = useState("");
  const [selectedSpecifications, setSelectedSpecifications] = useState<Record<string, string>>({});
  const [sort, setSort] = useState("recent");
  const [minimumPrice, setMinimumPrice] = useState("");
  const [maximumPrice, setMaximumPrice] = useState("");
  const [selectedColor, setSelectedColor] = useState("");
  const [selectedSize, setSelectedSize] = useState("");
  const [discountedOnly, setDiscountedOnly] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [shippingFilter, setShippingFilter] = useState("all");
  const [stockCountryFilter, setStockCountryFilter] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [customerCases, setCustomerCases] = useState<CustomerCase[]>([]);
  const [managedProducts, setManagedProducts] = useState<Product[]>([]);
  const [adminSummary, setAdminSummary] = useState<AdminSummary | null>(null);
  const [accountModal, setAccountModal] = useState<"login" | "register" | "forgot" | null>(null);
  const [dashboardOpen, setDashboardOpen] = useState(false);
  const [dashboardTab, setDashboardTab] = useState<"overview" | "products" | "users" | "orders" | "shipments">("overview");
  const [cartOpen, setCartOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [productModal, setProductModal] = useState<Product | null | false>(false);
  const [detailsProduct, setDetailsProduct] = useState<Product | null>(null);
  const [selectedProductOptions, setSelectedProductOptions] = useState<Record<string, string>>({});
  const [variantProduct, setVariantProduct] = useState<Product | null>(null);
  const [variantDrafts, setVariantDrafts] = useState<VariantDraft[]>([]);
  const [inventoryMovements, setInventoryMovements] = useState<InventoryMovement[]>([]);
  const [variantPriceRequests, setVariantPriceRequests] = useState<VariantPriceRequest[]>([]);
  const [productForm, setProductForm] = useState<ProductFormState>(initialProductForm());
  const [authForm, setAuthForm] = useState({
    name: "",
    email: "",
    password: "",
    requestedRole: "customer",
    countryCode: "",
    city: "",
    address: "",
  });
  const [profileForm, setProfileForm] = useState({
    countryCode: "",
    city: "",
    address: "",
    prioritizeLocal: true,
    inventoryCountryCode: "",
    inventoryCity: "",
    inventoryAddress: "",
    shippingCountryCodes: "",
  });
  const [checkoutForm, setCheckoutForm] = useState({ phone: "", city: "", address: "" });
  const [aiMessages, setAiMessages] = useState<AiMessage[]>([]);
  const [aiInput, setAiInput] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [sellerAiNotes, setSellerAiNotes] = useState("");
  const [sellerDraft, setSellerDraft] = useState<SellerDraft | null>(null);
  const [sellerAiBusy, setSellerAiBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [noticeError, setNoticeError] = useState(false);
  const [checkoutOrderId, setCheckoutOrderId] = useState<string | null>(null);
  const uploadInput = useRef<HTMLInputElement>(null);

  const searchQuery = normalizeSearchText(search);
  const minPrice = minimumPrice.trim() ? Number(minimumPrice) : null;
  const maxPrice = maximumPrice.trim() ? Number(maximumPrice) : null;
  const invalidPriceRange = minPrice !== null && maxPrice !== null && minPrice > maxPrice;
  const filterOptions = useMemo(() => ({
    colors: [...new Set(products.flatMap((product) => availableCatalogOptionValues(product, "color")))].sort((left, right) => left.localeCompare(right, "ar")),
    sizes: [...new Set(products.flatMap((product) => availableCatalogOptionValues(product, "size")))].sort((left, right) => left.localeCompare(right, "ar")),
  }), [products]);
  const filteredProducts = useMemo(() => {
    const candidates = aiSearchIds === null
      ? products
      : aiSearchIds.map((id) => products.find((product) => product.id === id)).filter((product): product is Product => !!product);
    let result = candidates.filter((product) =>
      !invalidPriceRange &&
      product.status === "published" &&
      product.stock > 0 &&
      (selectedCategory === "الكل" || product.category === selectedCategory) &&
      (!selectedCategoryId || product.categoryId === selectedCategoryId) &&
      (!selectedBrandId || product.brandId === selectedBrandId) &&
      Object.entries(selectedSpecifications).every(([definitionId, value]) =>
        !value || String(product.specifications?.[definitionId] ?? "") === value) &&
      (minPrice === null || actualPrice(product) >= minPrice) &&
      (maxPrice === null || actualPrice(product) <= maxPrice) &&
      (!selectedColor || availableCatalogOptionValues(product, "color").includes(selectedColor)) &&
      (!selectedSize || availableCatalogOptionValues(product, "size").includes(selectedSize)) &&
      (!discountedOnly || product.discount > 0) &&
      (!stockCountryFilter || (product.stockLocationVerified && product.stockCountryCode === stockCountryFilter)) &&
      (shippingFilter === "all" ||
        (shippingFilter === "local" && !!user?.countryCode && product.stockLocationVerified && product.stockCountryCode === user.countryCode) ||
        (shippingFilter === "international" && product.stockLocationVerified && (!user?.countryCode || product.stockCountryCode !== user.countryCode)) ||
        (shippingFilter === "ships-here" && !!user?.countryCode && product.shippingVerified && product.shippingCountryCodes.includes(user.countryCode))) &&
      (aiSearchIds !== null || !searchQuery || matchesCatalogProduct(product, search)),
    );
    if (user?.prioritizeLocal && user.countryCode) {
      result = prioritizeProducts(result, user.countryCode, true);
    }
    if (sort === "price-asc" || sort === "price-desc" || sort === "discount-desc") {
      result.sort((left, right) =>
        (user?.prioritizeLocal && user.countryCode
          ? productLocationRank(left, user.countryCode) - productLocationRank(right, user.countryCode)
          : 0) ||
        (sort === "discount-desc"
          ? right.discount - left.discount
          : (actualPrice(left) - actualPrice(right)) * (sort === "price-asc" ? 1 : -1)),
      );
    }
    return result;
  }, [products, search, searchQuery, selectedCategory, selectedCategoryId, selectedBrandId, selectedSpecifications,
    sort, aiSearchIds, stockCountryFilter, shippingFilter, user, minPrice, maxPrice, invalidPriceRange,
    selectedColor, selectedSize, discountedOnly]);
  const exactSearchSuggestions = useMemo(() => {
    if (!searchQuery) return [];
    return products.filter((product) => matchesCatalogProduct(product, search)).slice(0, 5);
  }, [products, search, searchQuery]);
  const spellingSuggestions = useMemo(() =>
    searchQuery && exactSearchSuggestions.length === 0
      ? suggestCatalogProducts(search, products)
      : [],
  [search, searchQuery, products, exactSearchSuggestions.length]);
  const visibleProducts = catalogMetadata.enabled && aiSearchIds === null ? catalogSearchProducts : filteredProducts;
  const visibleSuggestions = catalogMetadata.enabled && aiSearchIds === null
    ? catalogSearchSuggestions
    : exactSearchSuggestions.length > 0 ? exactSearchSuggestions : spellingSuggestions;
  const availableSpecifications = applicableSpecifications(catalogMetadata, selectedCategoryId);
  const rootCategories = catalogMetadata.categories.filter((category) => category.depth === 0);
  const categoryFilterOptions = catalogMetadata.enabled ? catalogMetadata.categories : [];
  const cartCount = cart.reduce((total, item) => total + item.quantity, 0);
  const cartTotal = cart.reduce((total, item) => total + linePrice(item) * item.quantity, 0);
  const cartOptionsValid = cart.every((line) => {
    const keys = productOptionKeys(line.product);
    return keys.every((key) => !!line.options?.[key]) && !!matchingVariant(line.product, line.options ?? {});
  });

  function showNotice(message: string, isError = false) {
    setCheckoutOrderId(null);
    setNotice(message);
    setNoticeError(isError);
    window.setTimeout(() => setNotice(""), 3800);
  }

  async function loadStore() {
    const data = await api<{ products: Product[] }>("/api/products");
    setProducts(data.products);
    setCart((current) => current.map((line) => {
      const product = data.products.find((entry) => entry.id === line.product.id);
      if (!product) return line;
      const options = line.options ?? (line.size ? { size: line.size } : {});
      const variants = safeVariants(product);
      const variant = variants.find((entry) => entry.id === line.variantId) ??
        (variants.length === 1 ? variants[0] : undefined);
      return { ...line, product, options, ...(variant ? { variantId: variant.id } : {}) };
    }));
    setFeaturedProducts(pickFeaturedProducts(data.products, user?.countryCode ?? null, user?.prioritizeLocal ?? true));
    setFailedFeaturedImages([]);
  }

  function refreshFeaturedProducts() {
    setFeaturedProducts(pickFeaturedProducts(products, user?.countryCode ?? null, user?.prioritizeLocal ?? true));
    setFailedFeaturedImages([]);
  }

  async function loadAccountLists(activeUser: User) {
    const [favoriteData, orderData] = await Promise.all([
      api<{ productIds: string[] }>("/api/favorites"),
      api<{ orders: Order[] }>("/api/orders"),
    ]);
    setFavorites(favoriteData.productIds);
    setOrders(orderData.orders);
    if (activeUser.role === "seller" && activeUser.sellerStatus === "approved") {
      const managed = await api<{ products: Product[] }>("/api/products?manage=1");
      setManagedProducts(managed.products);
    }
    if (activeUser.role === "admin") {
      const summary = await api<AdminSummary>("/api/admin/summary");
      setAdminSummary(summary);
      setManagedProducts(summary.products);
    }
  }

  useEffect(() => {
    let active = true;
    async function initialize() {
      try {
        const [store, account, metadata] = await Promise.all([
          api<{ products: Product[] }>("/api/products"),
          api<{ user: User | null }>("/api/auth/me"),
          api<CatalogMetadata>("/api/catalog/metadata"),
        ]);
        if (!active) return;
        setProducts(store.products);
        setCatalogMetadata(metadata);
        setUser(account.user);
        if (account.user) {
          setCheckoutForm((current) => ({
            ...current,
            city: account.user!.city || current.city,
            address: account.user!.address || current.address,
          }));
          setProfileForm({
            countryCode: account.user.countryCode ?? "",
            city: account.user.city,
            address: account.user.address,
            prioritizeLocal: account.user.prioritizeLocal,
            inventoryCountryCode: account.user.inventoryCountryCode ?? "",
            inventoryCity: account.user.inventoryCity,
            inventoryAddress: account.user.inventoryAddress,
            shippingCountryCodes: account.user.shippingCountryCodes.join(", "),
          });
        }
        setFeaturedProducts(pickFeaturedProducts(
          store.products,
          account.user?.countryCode ?? null,
          account.user?.prioritizeLocal ?? true,
        ));
        setFailedFeaturedImages([]);
        if (account.user) {
          await loadAccountLists(account.user);
        }
      } catch (error) {
        if (active) showNotice(errorText(error), true);
      } finally {
        if (active) setReady(true);
      }

      try {
        const savedCart = localStorage.getItem("nova-cart-v1");
        if (savedCart) {
          const parsed = JSON.parse(savedCart) as CartLine[];
          if (Array.isArray(parsed)) setCart(parsed
            .filter((line) => line?.product?.id && Number.isInteger(line.quantity) && line.quantity > 0)
            .map((line) => ({
              ...line,
              options: line.options ?? (line.size ? { size: line.size } : {}),
            })));
          else throw new Error("تعذر قراءة السلة المحفوظة.");
        }
      } catch {
        localStorage.removeItem("nova-cart-v1");
        showNotice("تعذر قراءة السلة السابقة، وتم بدء سلة جديدة.", true);
      }
    }
    void initialize();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (ready) localStorage.setItem("nova-cart-v1", JSON.stringify(cart));
  }, [cart, ready]);

  useEffect(() => {
    if (!ready || !catalogMetadata.enabled || aiSearchIds !== null || invalidPriceRange) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({
        q: search,
        page: String(catalogPage),
        sort,
        shipping: shippingFilter,
        prioritizeLocal: String(user?.prioritizeLocal ?? true),
      });
      if (selectedCategoryId) params.set("category", selectedCategoryId);
      if (selectedBrandId) params.set("brand", selectedBrandId);
      if (minimumPrice) params.set("minPrice", minimumPrice);
      if (maximumPrice) params.set("maxPrice", maximumPrice);
      if (selectedColor) params.set("color", selectedColor);
      if (selectedSize) params.set("size", selectedSize);
      if (discountedOnly) params.set("discounted", "true");
      if (stockCountryFilter) params.set("stockCountry", stockCountryFilter);
      if (user?.countryCode) params.set("country", user.countryCode);
      const specifications = Object.fromEntries(Object.entries(selectedSpecifications).filter(([, value]) => value !== ""));
      if (Object.keys(specifications).length > 0) params.set("specifications", JSON.stringify(specifications));
      setCatalogSearchBusy(true);
      setCatalogSearchError("");
      void api<{
        products: Product[];
        suggestions: Product[];
        pagination: typeof catalogPagination;
      }>(`/api/catalog/search?${params.toString()}`, { signal: controller.signal })
        .then((data) => {
          setCatalogSearchProducts(data.products);
          setCatalogSearchSuggestions(data.suggestions);
          setCatalogPagination(data.pagination);
        })
        .catch((failure) => {
          if (controller.signal.aborted) return;
          setCatalogSearchError(errorText(failure));
          setCatalogSearchProducts([]);
          setCatalogSearchSuggestions([]);
        })
        .finally(() => {
          if (!controller.signal.aborted) setCatalogSearchBusy(false);
        });
    }, 220);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    ready, catalogMetadata.enabled, aiSearchIds, invalidPriceRange, search, catalogPage, sort, shippingFilter,
    user?.prioritizeLocal, user?.countryCode, selectedCategoryId, selectedBrandId, minimumPrice, maximumPrice,
    selectedColor, selectedSize, discountedOnly, stockCountryFilter, selectedSpecifications,
  ]);

  async function submitAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accountModal) return;
    setBusy(true);
    try {
      if (accountModal === "forgot") {
        const data = await api<{ message: string; otpRequired?: boolean }>("/api/auth/forgot-password", jsonBody({ email: authForm.email }));
        showNotice(data.message);
        setAccountModal(null);
        if (data.otpRequired) {
          router.push(`/verify-email?purpose=password_reset&email=${encodeURIComponent(authForm.email)}`);
        }
      } else {
        const endpoint = accountModal === "register" ? "/api/auth/register" : "/api/auth/login";
        const payload = accountModal === "register"
          ? authForm
          : { email: authForm.email, password: authForm.password };
        const data = await api<{
          user?: User;
          verificationRequired?: boolean;
          purpose?: string;
          emailVerified?: boolean | null;
        }>(
          endpoint,
          {
            ...jsonBody(payload),
            signal: AbortSignal.timeout(15_000),
          },
        );
        if (data.verificationRequired) {
          setAccountModal(null);
          showNotice(data.purpose === "login"
            ? "أدخل رمز التحقق لتسجيل الدخول."
            : "تم إنشاء الحساب. أدخل رمز التحقق بالبريد.");
          router.push(`/verify-email?purpose=${encodeURIComponent(data.purpose ?? "register")}&email=${encodeURIComponent(authForm.email)}`);
          return;
        }
        const authenticatedUser = data.user;
        if (!authenticatedUser) throw new Error("تعذر إكمال المصادقة.");
        setUser(authenticatedUser);
        setCheckoutForm((current) => ({
          ...current,
          city: authenticatedUser.city || current.city,
          address: authenticatedUser.address || current.address,
        }));
        setProfileForm({
          countryCode: authenticatedUser.countryCode ?? "",
          city: authenticatedUser.city,
          address: authenticatedUser.address,
          prioritizeLocal: authenticatedUser.prioritizeLocal,
          inventoryCountryCode: authenticatedUser.inventoryCountryCode ?? "",
          inventoryCity: authenticatedUser.inventoryCity,
          inventoryAddress: authenticatedUser.inventoryAddress,
          shippingCountryCodes: authenticatedUser.shippingCountryCodes.join(", "),
        });
        if (authenticatedUser.accountType === "company" || authenticatedUser.accountType === "company_employee") {
          setAccountModal(null);
          router.push("/company");
          showNotice("أهلاً بك في لوحة الشركة.");
          return;
        }
        await loadAccountLists(authenticatedUser);
        setAccountModal(null);
        showNotice(accountModal === "register"
          ? authenticatedUser.role === "seller"
            ? "تم إنشاء حساب البائع وتفعيل البيع."
            : data.emailVerified === false
              ? "تم إنشاء الحساب وتسجيل الدخول مباشرة. بريدك الإلكتروني غير موثق حالياً."
              : "تم إنشاء الحساب وتسجيل الدخول مباشرة."
          : "أهلاً بك في NOVA STORE.");
      }
    } catch (error) {
      showNotice(errorText(error), true);
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    try {
      await api("/api/auth/logout", { method: "POST" });
      setUser(null);
      setProfileForm({
        countryCode: "",
        city: "",
        address: "",
        prioritizeLocal: true,
        inventoryCountryCode: "",
        inventoryCity: "",
        inventoryAddress: "",
        shippingCountryCodes: "",
      });
      setFavorites([]);
      setOrders([]);
      setCustomerCases([]);
      setManagedProducts([]);
      setAdminSummary(null);
      setDashboardOpen(false);
      setAiMessages([]);
      showNotice("تم تسجيل الخروج.");
    } catch (error) {
      showNotice(errorText(error), true);
    }
  }

  function showProductDetails(product: Product) {
    setDetailsProduct(product);
    setSelectedProductOptions({});
  }

  function addToCart(product: Product, options = selectedProductOptions) {
    const optionKeys = productOptionKeys(product);
    const variant = matchingVariant(product, options);
    if (optionKeys.some((key) => !options[key]) || !variant) {
      showProductDetails(product);
      showNotice("اختر الخيارات المسجلة لهذا المنتج قبل إضافته إلى السلة.", true);
      return;
    }
    if (variant.stock < 1) {
      showNotice("هذا الخيار غير متوفر حالياً.", true);
      return;
    }
    const size = options.size ?? "";
    const line: CartLine = {
      product,
      quantity: 1,
      ...(size ? { size } : {}),
      variantId: variant.id,
      options,
    };
    const key = cartLineKey(line);
    setCart((current) => {
      const existing = current.find((entry) => cartLineKey(entry) === key);
      if (existing) {
        return current.map((line) =>
          cartLineKey(line) === key
            ? { ...line, quantity: Math.min(line.quantity + 1, variant.stock) }
            : line,
        );
      }
      return [...current, line];
    });
    showNotice("أضيف المنتج إلى سلتك.");
    setDetailsProduct(null);
  }

  function changeQuantity(target: CartLine, amount: number) {
    const key = cartLineKey(target);
    setCart((current) =>
      current
        .map((line) => cartLineKey(line) === key
          ? { ...line, quantity: Math.min(line.quantity + amount, lineStock(line)) }
          : line)
        .filter((line) => line.quantity > 0),
    );
  }

  function changeCartOption(line: CartLine, optionKey: string, value: string) {
    setCart((current) => {
      const key = cartLineKey(line);
      const existing = current.find((entry) => cartLineKey(entry) === key);
      if (!existing) return current;
      const remaining = current.filter((entry) => cartLineKey(entry) !== key);
      const options = { ...existing.options, [optionKey]: value };
      const variant = matchingVariant(existing.product, options);
      const changed = {
        ...existing,
        options,
        ...(optionKey === "size" ? { size: value } : {}),
        ...(variant ? { variantId: variant.id, quantity: Math.min(existing.quantity, variant.stock) } : {}),
      };
      const matching = remaining.find((entry) => cartLineKey(entry) === cartLineKey(changed));
      if (matching) return remaining.map((entry) => cartLineKey(entry) === cartLineKey(matching)
        ? { ...entry, quantity: Math.min(entry.quantity + changed.quantity, variant?.stock ?? 0) }
        : entry);
      return [...remaining, changed];
    });
  }

  async function toggleFavorite(productId: string) {
    if (!user) {
      setAccountModal("login");
      return false;
    }
    try {
      const data = await api<{ favorite: boolean }>("/api/favorites", jsonBody({ productId }));
      setFavorites((current) => data.favorite
        ? [...new Set([...current, productId])]
        : current.filter((id) => id !== productId));
      showNotice(data.favorite ? "أضيف المنتج إلى المفضلة." : "أزيل المنتج من المفضلة.");
      return data.favorite;
    } catch (error) {
      showNotice(errorText(error), true);
      return false;
    }
  }

  async function startTryOn(product: Product) {
    if (!user) {
      setAccountModal("login");
      showNotice("سجّل الدخول لحفظ المفضلة واستخدام صفحة التجربة.", true);
      return;
    }
    if (product.category !== "ملابس" || product.images.length === 0) {
      showNotice("التجربة متاحة لمنتجات الملابس المنشورة التي تحتوي على صورة.", true);
      return;
    }
    if (!favorites.includes(product.id)) {
      const added = await toggleFavorite(product.id);
      if (!added) return;
    }
    setDetailsProduct(null);
    router.push(`/try-on?productId=${encodeURIComponent(product.id)}`);
  }

  async function runSmartSearch() {
    const query = search.trim();
    if (query.length < 2) {
      showNotice("اكتب وصفاً أطول قليلاً لتشغيل البحث الذكي.", true);
      return;
    }

    setAiSearchBusy(true);
    try {
      const result = await api<{ explanation: string; products: Product[] }>("/api/ai/search", jsonBody({
        query,
        countryCode: user?.countryCode,
        prioritizeLocal: user?.prioritizeLocal ?? true,
      }));
      setAiSearchIds(result.products.map((product) => product.id));
      setAiSearchExplanation(result.explanation);
    } catch (error) {
      showNotice(errorText(error), true);
    } finally {
      setAiSearchBusy(false);
    }
  }

  async function sendAssistantMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = aiInput.trim();
    if (!content || aiBusy) return;

    const nextMessages = [...aiMessages, { role: "user" as const, content }].slice(-10);
    setAiMessages(nextMessages);
    setAiInput("");
    setAiBusy(true);
    try {
      const result = await api<{ reply: string; products: Product[] }>("/api/ai/assistant", jsonBody({
        messages: nextMessages.map(({ role, content: message }) => ({ role, content: message })),
        countryCode: user?.countryCode,
        prioritizeLocal: user?.prioritizeLocal ?? true,
      }));
      setAiMessages([...nextMessages, { role: "assistant", content: result.reply, products: result.products }]);
    } catch (error) {
      showNotice(errorText(error), true);
    } finally {
      setAiBusy(false);
    }
  }

  async function generateSellerDraft() {
    const notes = sellerAiNotes.trim();
    if (notes.length < 3) {
      showNotice("اكتب معلومات أساسية عن المنتج أولاً.", true);
      return;
    }

    setSellerAiBusy(true);
    try {
      const draft = await api<SellerDraft>("/api/ai/seller-draft", jsonBody({ notes }));
      setSellerDraft(draft);
    } catch (error) {
      showNotice(errorText(error), true);
    } finally {
      setSellerAiBusy(false);
    }
  }

  function applySellerDraft() {
    if (!sellerDraft) return;
    const suggestedCategory = catalogMetadata.categories.find((category) => category.name === sellerDraft.category);
    setProductForm((current) => ({
      ...current,
      name: sellerDraft.name,
      description: sellerDraft.description,
      category: sellerDraft.category,
      ...(suggestedCategory ? { categoryId: suggestedCategory.id } : {}),
      keywords: sellerDraft.keywords.join(", "),
    }));
    setSellerDraft(null);
  }

  async function checkout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user) {
      setCheckoutOpen(false);
      setAccountModal("login");
      return;
    }
    if (user.role !== "customer") {
      setCheckoutOpen(false);
      showNotice("إنشاء الطلب متاح لحسابات المشترين فقط. سجّل الدخول بحساب مشتري.", true);
      return;
    }
    if (!cartOptionsValid || cart.some((line) => line.quantity > lineStock(line))) {
      setCheckoutOpen(false);
      setCartOpen(true);
      showNotice("تحقق من الخيارات والكمية المتاحة لكل منتج في السلة.", true);
      return;
    }

    setBusy(true);
    try {
      const data = await api<{ orderId: string }>("/api/orders", jsonBody({
        items: cart.map((line) => ({
          productId: line.product.id,
          quantity: line.quantity,
          variantId: line.variantId,
          options: line.options,
          ...(line.size ? { size: line.size } : {}),
        })),
        phone: checkoutForm.phone,
        city: checkoutForm.city,
        address: checkoutForm.address,
      }));
      setCart([]);
      setCheckoutOpen(false);
      setCartOpen(false);
      showNotice(`تم تسجيل طلبك بنجاح · ${data.orderId.slice(0, 8)}`);
      setCheckoutOrderId(data.orderId);
      try {
        await loadStore();
        const orderData = await api<{ orders: Order[] }>("/api/orders");
        setOrders(orderData.orders);
        const caseData = await api<{ cases: CustomerCase[] }>("/api/customer/cases");
        setCustomerCases(caseData.cases);
      } catch {
        setNotice("تم تسجيل الطلب، لكن تعذر تحديث بعض بيانات الصفحة. استخدم زر تتبع الطلب لمتابعته.");
        setNoticeError(true);
      }
    } catch (error) {
      showNotice(errorText(error), true);
    } finally {
      setBusy(false);
    }
  }

  async function submitCustomerCase(event: FormEvent<HTMLFormElement>, orderId: string) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    try {
      await api("/api/customer/cases", jsonBody({
        orderId,
        orderItemId: form.get("orderItemId"),
        type: form.get("type"),
        message: form.get("message"),
      }));
      formElement.reset();
      const caseData = await api<{ cases: CustomerCase[] }>("/api/customer/cases");
      setCustomerCases(caseData.cases);
      showNotice("تم إرسال طلبك إلى الشركة المرتبطة بالمنتج.");
    } catch (error) {
      showNotice(errorText(error), true);
    }
  }

  async function openDashboard(tab: typeof dashboardTab = "overview") {
    setDashboardTab(tab);
    setDashboardOpen(true);
    if (!user) return;
    try {
      const orderData = await api<{ orders: Order[] }>("/api/orders");
      setOrders(orderData.orders);
      if (user.role === "admin") {
        const summary = await api<AdminSummary>("/api/admin/summary");
        setAdminSummary(summary);
        setManagedProducts(summary.products);
      } else if (user.role === "seller" && user.sellerStatus === "approved") {
        const productData = await api<{ products: Product[] }>("/api/products?manage=1");
        setManagedProducts(productData.products);
      }
    } catch (error) {
      showNotice(errorText(error), true);
    }
  }

  async function saveProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || productModal === false) return;
    setBusy(true);
    try {
      let images = productForm.images;
      const files = uploadInput.current?.files;
      if (files && files.length) {
        const formData = new FormData();
        Array.from(files).slice(0, 5 - images.length).forEach((file) => formData.append("files", file));
        const uploaded = await api<{ images: string[] }>("/api/uploads", { method: "POST", body: formData });
        images = [...images, ...uploaded.images];
      }
      const specificationValues: Record<string, string | number | boolean> = {};
      if (catalogMetadata.enabled) {
        for (const specification of applicableSpecifications(catalogMetadata, productForm.categoryId)) {
          const value = productForm.specifications[specification.id];
          if (value === undefined || value === "") continue;
          specificationValues[specification.id] = specification.dataType === "number"
            ? Number(value)
            : specification.dataType === "boolean" ? value === "true" : value;
        }
      }
      const productPayload = {
        name: productForm.name,
        description: productForm.description,
        price: Number(productForm.price),
        discount: Number(productForm.discount),
        category: productForm.category,
        ...(catalogMetadata.enabled ? {
          categoryId: productForm.categoryId || null,
          brandId: productForm.brandId || null,
          specifications: specificationValues,
        } : {}),
        images,
        colors: productForm.colors.split(",").map((value) => value.trim()).filter(Boolean),
        sizes: productForm.sizes.split(",").map((value) => value.trim()).filter(Boolean),
        keywords: productForm.keywords.split(",").map((value) => value.trim()).filter(Boolean),
        stock: Number(productForm.stock),
        status: productForm.status,
      };
      await api(productModal === null ? "/api/products" : `/api/products/${productModal.id}`, {
        method: productModal === null ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(productPayload),
      });
      setProductModal(false);
      if (uploadInput.current) uploadInput.current.value = "";
      await loadStore();
      await openDashboard("products");
      showNotice(productModal === null ? "تمت إضافة المنتج." : "تم تحديث المنتج.");
    } catch (error) {
      showNotice(errorText(error), true);
    } finally {
      setBusy(false);
    }
  }

  async function openVariantManager(product: Product) {
    setVariantProduct(product);
    setInventoryMovements([]);
    setVariantPriceRequests([]);
    setVariantDrafts(safeVariants(product).filter((variant) => variant.active).map((variant) => ({
      key: variant.id,
      options: Object.entries(variant.options).map(([name, value]) => `${name}=${value}`).join("; "),
      stock: String(variant.stock),
      priceOverride: variant.priceOverride === null ? "" : String(variant.priceOverride),
    })));
    setDashboardOpen(false);
    try {
      const data = await api<{
        product: Product;
        movements: InventoryMovement[];
        priceRequests: VariantPriceRequest[];
      }>(`/api/products/${product.id}/variants`);
      setVariantProduct(data.product);
      setInventoryMovements(data.movements);
      setVariantPriceRequests(data.priceRequests);
    } catch (error) {
      showNotice(errorText(error), true);
    }
  }

  async function saveVariants(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!variantProduct) return;
    setBusy(true);
    try {
      const variants = variantDrafts.map((draft) => {
        const options: Record<string, string> = {};
        for (const pair of draft.options.split(";")) {
          const separator = pair.indexOf("=");
          if (separator <= 0) throw new Error("اكتب كل خيار بصيغة الاسم=القيمة وافصل بين الخيارات بفاصلة منقوطة.");
          options[pair.slice(0, separator).trim()] = pair.slice(separator + 1).trim();
        }
        return {
          options,
          stock: Number(draft.stock),
          priceOverride: draft.priceOverride.trim() ? Number(draft.priceOverride) : null,
        };
      });
      const result = await api<{ approvalRequired: boolean }>(`/api/products/${variantProduct.id}/variants`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ variants }),
      });
      await loadStore();
      const updated = await api<{
        product: Product;
        movements: InventoryMovement[];
        priceRequests: VariantPriceRequest[];
      }>(`/api/products/${variantProduct.id}/variants`);
      setVariantProduct(updated.product);
      setInventoryMovements(updated.movements);
      setVariantPriceRequests(updated.priceRequests);
      setVariantDrafts(updated.product.variants.filter((variant) => variant.active).map((variant) => ({
        key: variant.id,
        options: Object.entries(variant.options).map(([name, value]) => `${name}=${value}`).join("; "),
        stock: String(variant.stock),
        priceOverride: variant.priceOverride === null ? "" : String(variant.priceOverride),
      })));
      showNotice(result.approvalRequired
        ? "حُفظ المخزون وأُرسل طلب السعر للمدير؛ ما زال السعر الحالي ظاهراً للمشترين."
        : "تم حفظ التركيبات والمخزون وسجلت حركات التعديل.");
    } catch (error) {
      showNotice(errorText(error), true);
    } finally {
      setBusy(false);
    }
  }

  async function deleteProduct(product: Product) {
    if (!window.confirm(`هل تريد حذف «${product.name}»؟`)) return;
    try {
      await api(`/api/products/${product.id}`, { method: "DELETE" });
      await loadStore();
      await openDashboard("products");
      showNotice("تم حذف المنتج.");
    } catch (error) {
      showNotice(errorText(error), true);
    }
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user) return;
    const shippingCountryCodes = profileForm.shippingCountryCodes
      .split(",")
      .map((value) => value.trim().toUpperCase())
      .filter(Boolean);
    try {
      const data = await api<{ user: User }>("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          countryCode: profileForm.countryCode,
          city: profileForm.city,
          address: profileForm.address,
          prioritizeLocal: profileForm.prioritizeLocal,
          ...(user.role === "seller" ? {
            inventoryCountryCode: profileForm.inventoryCountryCode,
            inventoryCity: profileForm.inventoryCity,
            inventoryAddress: profileForm.inventoryAddress,
            shippingCountryCodes,
          } : {}),
        }),
      });
      setUser(data.user);
      setProfileForm({
        countryCode: data.user.countryCode ?? "",
        city: data.user.city,
        address: data.user.address,
        prioritizeLocal: data.user.prioritizeLocal,
        inventoryCountryCode: data.user.inventoryCountryCode ?? "",
        inventoryCity: data.user.inventoryCity,
        inventoryAddress: data.user.inventoryAddress,
        shippingCountryCodes: data.user.shippingCountryCodes.join(", "),
      });
      setFeaturedProducts(pickFeaturedProducts(products, data.user.countryCode, data.user.prioritizeLocal));
      setFailedFeaturedImages([]);
      showNotice("تم حفظ إعدادات الموقع والشحن. يحتاج تغيير موقع المخزون إلى مراجعة المدير.");
    } catch (error) {
      showNotice(errorText(error), true);
    }
  }

  async function updateUser(id: string, patch: {
    role?: Role;
    sellerStatus?: User["sellerStatus"];
    active?: boolean;
    inventoryVerified?: boolean;
    shippingVerified?: boolean;
  }) {
    try {
      await api(`/api/admin/users/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      await openDashboard("users");
      showNotice("تم تحديث صلاحيات الحساب.");
    } catch (error) {
      showNotice(errorText(error), true);
    }
  }

  async function handleSellerJoin() {
    if (!user) {
      setAuthForm((current) => ({ ...current, requestedRole: "seller" }));
      setAccountModal("register");
      return;
    }
    if (user.role === "seller" || user.role === "admin") {
      await openDashboard(user.role === "seller" ? "products" : "overview");
      return;
    }
    if (!window.confirm("سيتم تحويل حساب الزبون إلى حساب بائع مستقل وتفعيل البيع مباشرة. هل تريد المتابعة؟")) return;
    try {
      const data = await api<{ user: User }>("/api/seller/apply", { method: "POST" });
      setUser(data.user);
      setDashboardTab("overview");
      setDashboardOpen(true);
      showNotice("تم تحويل حسابك إلى بائع وتفعيل البيع.");
    } catch (error) {
      showNotice(errorText(error), true);
    }
  }

  async function updateOrder(orderId: string, status: string) {
    try {
      await api("/api/orders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId, status }),
      });
      const data = await api<{ orders: Order[] }>("/api/orders");
      setOrders(data.orders);
      showNotice("تم تحديث حالة الطلب.");
    } catch (error) {
      showNotice(errorText(error), true);
    }
  }

  async function moderateProduct(product: Product) {
    const updated = { ...product, status: product.status === "published" ? "hidden" : "published" };
    try {
      await api(`/api/products/${product.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updated),
      });
      await openDashboard("products");
      await loadStore();
      showNotice("تم تحديث حالة المنتج.");
    } catch (error) {
      showNotice(errorText(error), true);
    }
  }

  function startProductEdit(product: Product | null) {
    setProductForm(initialProductForm(product ?? undefined));
    setSellerAiNotes("");
    setSellerDraft(null);
    setProductModal(product);
    setDashboardOpen(false);
  }

  return (
    <main className="store-shell" dir="rtl">
      <div className="announcement">
        <span>✦</span> أهلاً بك في NOVA STORE <span className="announcement-separator">—</span> تسوّق بأسلوبك الخاص
      </div>
      <header className="site-header">
        <a className="brand-link" href="#" aria-label="الرئيسية"><Brand /></a>
        <nav className="main-nav" aria-label="التنقل الرئيسي">
          <a className="active" href="#">الرئيسية</a>
          <a href="#categories">الأقسام</a>
          <a href="#products">المتجر</a>
          <a href="#ai">مساعد NOVA</a>
          {user?.role === "admin" && <Link href="/platform/catalog">إدارة الكتالوج</Link>}
          {user?.role === "admin" && <Link href="/platform/companies">إدارة الشركات</Link>}
          {user?.role === "customer" && <Link href="/purchases">مشترياتي</Link>}
          {user?.role === "customer" && <Link href="/account-features">عناوينى وتنبيهاتي</Link>}
          {user?.role === "customer" && user.accountType === "customer" && <Link href="/company/invitation">قبول دعوة موظف</Link>}
          <a href="/try-on">التجربة الافتراضية</a>
        </nav>
        <div className="header-actions">
          <button className="icon-button favorite-link" onClick={() => user ? openDashboard("overview") : setAccountModal("login")} aria-label="المفضلة">
            ♡<span className="action-label">المفضلة</span>
          </button>
          {user ? (
            <div className="user-actions">
              <button className="text-button" onClick={() => user.accountType === "company" || user.accountType === "company_employee" ? router.push("/company") : openDashboard(user.role === "customer" ? "orders" : "overview")}>
                <span className="avatar">{user.name.slice(0, 1)}</span>
                <span>{user.name.split(" ")[0]}</span>
              </button>
              <button className="logout-button" onClick={() => void logout()} aria-label="تسجيل الخروج">↪</button>
            </div>
          ) : (
            <button className="text-button login-button" onClick={() => setAccountModal("login")}>دخول / حساب جديد</button>
          )}
          <button className="cart-button" onClick={() => setCartOpen(true)}>السلة <span>({cartCount})</span><b>⌑</b></button>
        </div>
      </header>

      <section className="hero">
        <div className="hero-copy">
          <span className="eyebrow"><i /> وجهتك للتسوق العصري</span>
          <h1>اكتشف أسلوبك،<br /><em>واختر ما يشبهك.</em></h1>
          <p>تسوّق من متاجر متنوعة تجمع لك الأزياء، الإكسسوارات، الإلكترونيات وأكثر — في تجربة عربية واحدة.</p>
          <div className="hero-actions">
            <a className="button button-gold" href="#products">تسوّق الآن <span>←</span></a>
            <a className="button button-outline" href="#categories">اكتشف الأقسام</a>
          </div>
          <div className="hero-trust"><span>✦</span> خيارات مختارة <i /> <span>♧</span> بائعون محليون <i /> <span>↗</span> تسوّق بثقة</div>
        </div>
        <div className="hero-art">
          <div className="hero-glow" />
          <div className="hero-frame">
            <span className="hero-orbit hero-orbit-one" />
            <span className="hero-orbit hero-orbit-two" />
            <div className="hero-brand"><Brand large /></div>
            {featuredProducts.length > 0 ? featuredProducts.map((product, index) => (
              <Link
                key={product.id}
                href={`/products/${encodeURIComponent(product.id)}`}
                className={`hero-product hero-product-${index === 0 ? "one" : "two"}`}
                aria-label={`عرض ${product.name} بسعر ${money(actualPrice(product))}`}
              >
                {product.images[0] && !failedFeaturedImages.includes(product.id)
                  ? <Image
                    src={product.images[0]}
                    alt={product.name}
                    fill
                    sizes="(max-width: 720px) 118px, 175px"
                    unoptimized
                    priority={index === 0}
                    onError={() => setFailedFeaturedImages((current) => [...current, product.id])}
                  />
                  : <span className="hero-product-placeholder" aria-hidden="true">✦</span>}
                <span className="hero-product-caption"><b>{product.name}</b><small>{money(actualPrice(product))}</small></span>
              </Link>
            )) : (
              <div className="hero-products-empty">
                {ready ? "لا توجد منتجات متاحة حالياً" : "جارٍ تحميل المنتجات…"}
              </div>
            )}
            <span className="floating-label">اختيارات من المتجر <b>✦</b></span>
          </div>
          <div className="hero-note"><span>01</span><div><b>تجربة NOVA</b><small>تفاصيل تصنع الفرق</small></div></div>
          <div className="hero-featured-actions">
            <a href="#products" className="quiet-link">اكتشف المزيد <span>←</span></a>
            <button type="button" className="quiet-link" onClick={refreshFeaturedProducts}>اكتشف اختيارات جديدة <span>↻</span></button>
          </div>
        </div>
        <a className="scroll-cue" href="#categories">استكشف <span>↓</span></a>
      </section>

      <section className="benefit-strip">
        <div><span>↗</span><p><b>خيارات متنوعة</b><small>كل ما تحتاجه في مكان واحد</small></p></div>
        <div><span>◇</span><p><b>بائعون موثوقون</b><small>متاجر محلية ومنتجات مختارة</small></p></div>
        <div><span>♧</span><p><b>تسوّق آمن</b><small>بياناتك محفوظة محلياً</small></p></div>
        <div><span>✧</span><p><b>تجربة أسهل</b><small>ابحث، أضف للسلة، واطلب</small></p></div>
      </section>

      <section id="categories" className="section-wrap category-section">
        <div className="section-heading">
          <div><span className="section-kicker">تصفّح ما تحب</span><h2>تسوّق حسب القسم</h2></div>
          <a href="#products" className="quiet-link">كل المنتجات <span>←</span></a>
        </div>
        <div className="category-grid">
          {catalogMetadata.enabled ? rootCategories.map((category, index) => (
            <Link
              key={category.id}
              href={`/categories/${encodeURIComponent(category.slug)}`}
              className={`category-card category-card-${index + 1}`}
            >
              <span className="category-overlay" />
              <span className="category-icon">✦</span>
              <span className="category-content"><b>{category.name}</b><small>اكتشف التشكيلة <i>←</i></small></span>
            </Link>
          )) : categories.map((category, index) => (
            <button
              key={category.name}
              className={`category-card category-card-${index + 1}`}
              onClick={() => {
                setSelectedCategory(category.name);
                setSelectedCategoryId("");
                setCatalogPage(1);
                document.getElementById("products")?.scrollIntoView({ behavior: "smooth" });
              }}
            >
              <Image src={category.image} alt="" fill sizes="(max-width: 720px) 50vw, 190px" unoptimized />
              <span className="category-overlay" />
              <span className="category-icon">{category.icon}</span>
              <span className="category-content"><b>{category.name}</b><small>اكتشف التشكيلة <i>←</i></small></span>
            </button>
          ))}
        </div>
      </section>

      <section id="products" className="section-wrap product-section">
        <div className="section-heading product-heading">
          <div><span className="section-kicker">من متاجر NOVA</span><h2>{selectedCategory === "الكل" ? "منتجات مختارة" : `منتجات ${selectedCategory}`}</h2><p>اكتشف منتجات البائعين المنشورة في المتجر.</p></div>
          <div className="catalog-tools">
            <label className="search-field">
              <span aria-hidden="true">⌕</span>
              <input
                role="combobox"
                aria-label="ابحث عن منتج"
                aria-autocomplete="list"
                aria-haspopup="listbox"
                aria-controls="catalog-search-suggestions"
                aria-expanded={searchFocused && visibleSuggestions.length > 0}
                type="search"
                maxLength={400}
                value={search}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setSearchFocused(false)}
                onChange={(event) => { setSearch(event.target.value); setCatalogPage(1); setAiSearchIds(null); setAiSearchExplanation(""); }}
                onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); setSearchFocused(false); void runSmartSearch(); } }}
                placeholder="ابحث بالاسم أو الوصف أو المقاس أو اللون..."
              />
              {searchFocused && visibleSuggestions.length > 0 && (
                <div className="search-suggestions" id="catalog-search-suggestions" role="listbox" aria-label="اقتراحات البحث">
                  {visibleSuggestions.map((product) => (
                    <button
                      type="button"
                      role="option"
                      aria-selected="false"
                      key={product.id}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => { setSearch(product.name); setCatalogPage(1); setSearchFocused(false); setAiSearchIds(null); setAiSearchExplanation(""); }}
                    >
                      <b>{product.name}</b><small>{product.category} · {product.sellerName}</small>
                    </button>
                  ))}
                </div>
              )}
            </label>
            <button className="ai-search-button" onClick={() => void runSmartSearch()} disabled={aiSearchBusy}>{aiSearchBusy ? "جارٍ البحث…" : "بحث ذكي ✦"}</button>
            {catalogMetadata.enabled && <select aria-label="فلترة حسب التصنيف" value={selectedCategoryId} onChange={(event) => {
              const selected = catalogMetadata.categories.find((category) => category.id === event.target.value);
              setSelectedCategoryId(selected?.id ?? "");
              setSelectedCategory(selected?.name ?? "الكل");
              setCatalogPage(1);
            }}>
              <option value="">كل التصنيفات</option>{catalogMetadata.categories.map((category) => <option key={category.id} value={category.id}>{category.path}</option>)}
            </select>}
            {catalogMetadata.enabled && <select aria-label="فلترة حسب العلامة التجارية" value={selectedBrandId} onChange={(event) => { setSelectedBrandId(event.target.value); setCatalogPage(1); }}>
              <option value="">كل العلامات التجارية</option>{catalogMetadata.brands.map((brand) => <option key={brand.id} value={brand.id}>{brand.name}</option>)}
            </select>}
            <select aria-label="ترتيب المنتجات" value={sort} onChange={(event) => { setSort(event.target.value); setCatalogPage(1); }}>
              <option value="recent">الأحدث</option><option value="price-asc">السعر: الأقل أولاً</option><option value="price-desc">السعر: الأعلى أولاً</option><option value="discount-desc">الخصم الأعلى</option>
            </select>
            <select aria-label="فلترة حسب الشحن" value={shippingFilter} onChange={(event) => { setShippingFilter(event.target.value); setCatalogPage(1); }}>
              <option value="all">كل خيارات الشحن</option><option value="local">مخزون محلي</option><option value="international">مخزون دولي</option><option value="ships-here">يشحن إلى بلدي</option>
            </select>
            <select aria-label="فلترة حسب بلد المخزون" value={stockCountryFilter} onChange={(event) => { setStockCountryFilter(event.target.value); setCatalogPage(1); }}>
              <option value="">كل بلدان المخزون</option>{countries.map((country) => <option key={country.code} value={country.code}>{country.name}</option>)}
            </select>
          </div>
        </div>
        <div className="catalog-filters" aria-label="فلاتر المنتجات">
          <label>السعر الأدنى (₪)<input aria-label="السعر الأدنى" type="number" min="0" step="0.01" value={minimumPrice} onChange={(event) => { setMinimumPrice(event.target.value); setCatalogPage(1); }} /></label>
          <label>السعر الأعلى (₪)<input aria-label="السعر الأعلى" type="number" min="0" step="0.01" value={maximumPrice} onChange={(event) => { setMaximumPrice(event.target.value); setCatalogPage(1); }} /></label>
          <label>اللون<select aria-label="فلترة حسب اللون" value={selectedColor} onChange={(event) => { setSelectedColor(event.target.value); setCatalogPage(1); }}><option value="">كل الألوان</option>{filterOptions.colors.map((color) => <option key={color} value={color}>{color}</option>)}</select></label>
          <label>المقاس<select aria-label="فلترة حسب المقاس" value={selectedSize} onChange={(event) => { setSelectedSize(event.target.value); setCatalogPage(1); }}><option value="">كل المقاسات</option>{filterOptions.sizes.map((size) => <option key={size} value={size}>{size}</option>)}</select></label>
          {availableSpecifications.filter((specification) => specification.filterable).map((specification) => (
            <label key={specification.id}>{specification.name}{specification.unit ? ` (${specification.unit})` : ""}
              {specification.dataType === "boolean"
                ? <select aria-label={`فلترة ${specification.name}`} value={selectedSpecifications[specification.id] ?? ""} onChange={(event) => {
                  setSelectedSpecifications((current) => ({ ...current, [specification.id]: event.target.value }));
                  setCatalogPage(1);
                }}><option value="">الكل</option><option value="true">نعم</option><option value="false">لا</option></select>
                : <input aria-label={`فلترة ${specification.name}`} type={specification.dataType === "number" ? "number" : "search"} value={selectedSpecifications[specification.id] ?? ""} onChange={(event) => {
                  setSelectedSpecifications((current) => ({ ...current, [specification.id]: event.target.value }));
                  setCatalogPage(1);
                }} />}
            </label>
          ))}
          <label className="discount-filter"><input type="checkbox" checked={discountedOnly} onChange={(event) => { setDiscountedOnly(event.target.checked); setCatalogPage(1); }} /> العروض فقط</label>
          {(minimumPrice || maximumPrice || selectedColor || selectedSize || discountedOnly || invalidPriceRange ||
            selectedBrandId || selectedCategoryId || Object.values(selectedSpecifications).some(Boolean)) && (
            <button type="button" className="clear-catalog-filters" onClick={() => {
              setMinimumPrice("");
              setMaximumPrice("");
              setSelectedColor("");
              setSelectedSize("");
              setDiscountedOnly(false);
              setSelectedBrandId("");
              setSelectedCategory("الكل");
              setSelectedCategoryId("");
              setSelectedSpecifications({});
              setCatalogPage(1);
            }}>مسح الفلاتر</button>
          )}
        </div>
        {invalidPriceRange && <p className="catalog-filter-error" role="alert">يجب ألا يتجاوز السعر الأدنى السعر الأعلى.</p>}
        <div className="filter-row">
          {catalogMetadata.enabled ? <>
            <button className={!selectedCategoryId ? "filter-chip selected" : "filter-chip"} onClick={() => { setSelectedCategory("الكل"); setSelectedCategoryId(""); setCatalogPage(1); }}>الكل</button>
            {categoryFilterOptions.map((category) => (
              <button key={category.id} className={selectedCategoryId === category.id ? "filter-chip selected" : "filter-chip"} onClick={() => {
                setSelectedCategory(category.name);
                setSelectedCategoryId(category.id);
                setCatalogPage(1);
              }}>{category.path}</button>
            ))}
          </> : allCategories.map((category) => (
            <button key={category} className={selectedCategory === category ? "filter-chip selected" : "filter-chip"} onClick={() => { setSelectedCategory(category); setCatalogPage(1); }}>{category}</button>
          ))}
          <span className="result-count">{catalogMetadata.enabled ? catalogPagination.total : filteredProducts.length} منتج</span>
        </div>
        {aiSearchIds !== null && (
          <div className="ai-search-status" aria-live="polite">
            <span><b>نتائج البحث الذكي:</b> {aiSearchExplanation || "ترتيب المنتجات الأقرب إلى وصفك."}</span>
            <button onClick={() => { setAiSearchIds(null); setAiSearchExplanation(""); }}>إلغاء البحث الذكي</button>
          </div>
        )}
        {catalogSearchError && <p className="catalog-filter-error" role="alert">{catalogSearchError}</p>}
        {ready && visibleProducts.length === 0 && visibleSuggestions.length > 0 && (
          <div className="search-correction" role="status">
            <span>لم نجد تطابقاً حرفياً. هل تقصد:</span>
            {visibleSuggestions.map((product) => (
              <button type="button" className="quiet-link" key={product.id} onClick={() => {
                setSearch(product.name);
                setSelectedCategory("الكل");
                setSelectedCategoryId("");
                setCatalogPage(1);
                setAiSearchIds(null);
                setAiSearchExplanation("");
              }}>{product.name}</button>
            ))}
          </div>
        )}
        {catalogSearchBusy && aiSearchIds === null && <div className="loading-state">جارٍ البحث في الكتالوج…</div>}
        {ready && visibleProducts.length > 0 ? (
          <div className="product-grid">
            {visibleProducts.map((product) => (
              <article className="product-card" id={`product-${product.id}`} key={product.id}>
                <div className="product-image-wrap">
                  {product.images[0] ? <Image src={product.images[0]} alt={product.name} className="product-image" fill sizes="(max-width: 720px) 50vw, 280px" unoptimized /> : <div className="product-placeholder">✦</div>}
                  {product.discount > 0 && <span className="discount-tag">خصم {product.discount}%</span>}
                  <button className={`heart-button${favorites.includes(product.id) ? " is-favorite" : ""}`} onClick={() => void toggleFavorite(product.id)} aria-label={favorites.includes(product.id) ? "إزالة من المفضلة" : "أضف للمفضلة"}>{favorites.includes(product.id) ? "♥" : "♡"}</button>
                </div>
                <div className="product-info">
                  <div className="product-meta"><span>{product.category}</span><small>{product.sellerName}</small></div>
                  {product.brandName && <Link className="brand-product-link" href={`/brands/${encodeURIComponent(product.brandSlug ?? "")}`}>{product.brandName}</Link>}
                  <h3>{product.name}</h3>
                  <small className="product-location-label">
                    {productShippingLabel(product, user?.countryCode ?? null)}
                    {product.stockCountryCode ? ` · ${countryName(product.stockCountryCode)}` : ""}
                  </small>
                  <p className="product-description">{product.description}</p>
                  {product.colors.length > 0 && <div className="product-options"><span>الألوان:</span> {product.colors.slice(0, 3).join("، ")}</div>}
                  {product.sizes.length > 0 && <div className="product-options"><span>المقاسات:</span> {product.sizes.slice(0, 4).join("، ")}</div>}
                  <button className="product-detail-button" onClick={() => showProductDetails(product)}>عرض التفاصيل</button>
                  <div className="product-bottom">
                    <div className="price-block"><b>{money(actualPrice(product))}</b>{product.discount > 0 && <del>{money(product.price)}</del>}</div>
                    <button className="add-cart-button" onClick={() => addToCart(product)} aria-label={`أضف ${product.name} للسلة`}>＋</button>
                  </div>
                  <small className="stock-label">{product.stock > 5 ? "متوفر" : `متبقي ${product.stock} فقط`}</small>
                </div>
              </article>
            ))}
          </div>
        ) : ready && !catalogSearchBusy ? (
          <div className="empty-products"><span>⌕</span><b>لم نعثر على منتجات</b><p>جرّب كلمة بحث أخرى أو اختر قسماً مختلفاً.</p><button className="quiet-link" onClick={() => { setSearch(""); setSelectedCategory("الكل"); }}>عرض كل المنتجات ←</button></div>
        ) : <div className="loading-state">جارٍ تحميل منتجات المتاجر…</div>}
        {catalogMetadata.enabled && aiSearchIds === null && catalogPagination.pages > 1 && <nav className="catalog-pagination" aria-label="صفحات المنتجات">
          <button disabled={catalogPagination.page <= 1 || catalogSearchBusy} onClick={() => setCatalogPage((page) => page - 1)}>السابق</button>
          <span>صفحة {catalogPagination.page} من {catalogPagination.pages}</span>
          <button disabled={catalogPagination.page >= catalogPagination.pages || catalogSearchBusy} onClick={() => setCatalogPage((page) => page + 1)}>التالي</button>
        </nav>}
      </section>

      <section id="ai" className="ai-section">
        <div className="ai-card">
          <div className="ai-copy">
            <span className="section-kicker">NOVA SMART SHOPPING</span>
            <h2>مساعدك الذكي<br /><em>لاختيار ما يناسبك</em></h2>
            <p>اسأل بالعربية عن الملابس والأحذية والحقائب، قارن الأسعار والمقاسات، واحصل على اقتراحات مبنية على المنتجات المتوفرة فعلياً.</p>
            <div className="ai-chat-panel" aria-live="polite" aria-busy={aiBusy}>
              {aiMessages.map((message, index) => (
                <div className={`ai-message ${message.role}`} key={`${message.role}-${index}`}>
                  <p>{message.content}</p>
                  {message.products && message.products.length > 0 && (
                    <div className="ai-recommendations">
                      {message.products.map((product) => (
                        <a className="ai-product-suggestion" href={`#product-${product.id}`} key={product.id}>
                          {product.images[0] && <Image src={product.images[0]} alt="" width={46} height={50} unoptimized />}
                          <span><b>{product.name}</b><small>{product.category} · {money(actualPrice(product))} · {productShippingLabel(product, user?.countryCode ?? null)}{product.stockCountryCode ? ` · ${countryName(product.stockCountryCode)}` : ""}</small></span>
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              ))}
              {aiBusy && <p className="ai-thinking">يفكر مساعد NOVA…</p>}
            </div>
            <form className="ai-prompt" onSubmit={(event) => void sendAssistantMessage(event)}>
              <span>✦</span>
              <input value={aiInput} onChange={(event) => setAiInput(event.target.value)} maxLength={1200} placeholder="مثال: أريد حقيبة سوداء بأقل من 50 ₪" aria-label="رسالة مساعد التسوق" disabled={aiBusy} />
              <button type="submit" disabled={aiBusy || !aiInput.trim()}>{aiBusy ? "يرد…" : "إرسال"}</button>
            </form>
            <small className="integration-note">يعمل المساعد عبر Ollama على جهازك، ويستخدم المنتجات المنشورة من قاعدة المتجر. لا تُرسل المحادثة إلى خدمة خارجية.</small>
          </div>
          <div className="ai-visual"><span className="ai-spark">✦</span><div className="ai-orb"><span>N</span><i /><b /></div><div className="ai-caption"><i /> تجربة تسوّق أكثر ذكاءً</div></div>
        </div>
      </section>

      <section className="section-wrap tryon-teaser">
        <div><span className="section-kicker">NOVA VIRTUAL TRY-ON</span><h2>تجربة الملابس من <em>مفضلاتك فقط</em></h2><p>اختر قطعة أضفتها إلى مفضلتك، ثم افتح مساحة التجربة الخاصة بحسابك.</p></div>
        <a className="button button-gold" href="/try-on">افتح صفحة التجربة <span>←</span></a>
      </section>

      <section className="seller-callout">
        <div><span className="section-kicker">لديك متجر؟</span><h2>اعرض منتجاتك في NOVA</h2><p>أنشئ حساب بائع، وبعد اعتماد المدير ابدأ بإدارة منتجاتك وطلباتك.</p></div>
        <button className="button button-outline" onClick={() => void handleSellerJoin()}>
          {!user ? "انضم كبائع" : user.role === "seller" ? "لوحة البائع" : user.role === "admin" ? "لوحة الإدارة" : "قدّم كبائع"} <span>←</span>
        </button>
      </section>

      <footer className="site-footer">
        <div className="footer-main">
          <div><Brand large /><p>تسوّق بأسلوبك الخاص.</p></div>
          <div><b>تصفّح</b><a href="#categories">الأقسام</a><a href="#products">المنتجات</a><a href="#ai">مساعد NOVA</a><Link href="/about">من نحن</Link><Link href="/contact">التواصل</Link></div>
          <div><b>حسابك</b><button onClick={() => user ? void openDashboard("orders") : setAccountModal("login")}>طلباتي</button><button onClick={() => user ? void openDashboard("overview") : setAccountModal("register")}>انضم كبائع</button></div>
          <div className="footer-stamp">NOVA <span>✦</span><small>STORE · 2026</small></div>
        </div>
        <div className="footer-bottom"><span>© 2026 NOVA STORE · جميع الحقوق محفوظة</span><span>تصميم وتطوير: <Link href="/about">{projectOwner.nameAr}</Link></span></div>
      </footer>

      {detailsProduct && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setDetailsProduct(null); }}>
          <section className="dialog-card product-detail-dialog" role="dialog" aria-modal="true" aria-labelledby="product-detail-title">
            <div className="dialog-heading">
              <div><span className="section-kicker">تفاصيل المنتج</span><h2 id="product-detail-title">{detailsProduct.name}</h2></div>
              <button className="dialog-close inline-close" onClick={() => setDetailsProduct(null)} aria-label="إغلاق">×</button>
            </div>
            <div className="product-detail-layout">
              <div className="product-detail-image">
                {detailsProduct.images[0]
                  ? <Image src={detailsProduct.images[0]} alt={detailsProduct.name} fill sizes="(max-width: 720px) 90vw, 360px" unoptimized />
                  : <span>✦</span>}
              </div>
              <div className="product-detail-copy">
                <span className="product-detail-category">{detailsProduct.category} · {detailsProduct.sellerName}</span>
                <div className="product-detail-price"><b>{money(actualPrice(detailsProduct))}</b>{detailsProduct.discount > 0 && <del>{money(detailsProduct.price)}</del>}</div>
                <p>{detailsProduct.description}</p>
                {detailsProduct.colors.length > 0 && <small><b>الألوان:</b> {detailsProduct.colors.join("، ")}</small>}
                {productOptionKeys(detailsProduct).map((key) => (
                  <label className="product-size-selector" key={key}>
                    <b>{optionsLabel(key)}</b>
                    <select value={selectedProductOptions[key] ?? ""} onChange={(event) =>
                      setSelectedProductOptions((current) => ({ ...current, [key]: event.target.value }))}>
                      <option value="">اختر {optionsLabel(key)}</option>
                      {optionValues(detailsProduct, key).map((value) => (
                        <option key={value} value={value} disabled={!optionAvailable(detailsProduct, key, value, selectedProductOptions)}>
                          {value}{optionAvailable(detailsProduct, key, value, selectedProductOptions) ? "" : " · نفد المخزون"}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                <small><b>المخزون:</b> {matchingVariant(detailsProduct, selectedProductOptions)?.stock ?? detailsProduct.stock} قطعة</small>
                {matchingVariant(detailsProduct, selectedProductOptions)?.priceOverride !== null &&
                  matchingVariant(detailsProduct, selectedProductOptions)?.priceOverride !== undefined &&
                  <small><b>سعر الخيار:</b> {money(matchingVariant(detailsProduct, selectedProductOptions)!.priceOverride!)}</small>}
                <div className="product-detail-actions">
                  <button className={`button button-outline${favorites.includes(detailsProduct.id) ? " favorite-active" : ""}`} onClick={() => void toggleFavorite(detailsProduct.id)}>
                    {favorites.includes(detailsProduct.id) ? "♥ إزالة من المفضلة" : "♡ أضف للمفضلة"}
                  </button>
                  {detailsProduct.category === "ملابس" && detailsProduct.images.length > 0 && (
                    <button className="button button-gold" onClick={() => void startTryOn(detailsProduct)}>جرّب افتراضياً</button>
                  )}
                  <button className="button button-outline" onClick={() => addToCart(detailsProduct)}
                    disabled={productOptionKeys(detailsProduct).some((key) => !selectedProductOptions[key]) ||
                      !matchingVariant(detailsProduct, selectedProductOptions)?.stock}>
                    أضف إلى السلة
                  </button>
                </div>
                {detailsProduct.category === "ملابس" && !favorites.includes(detailsProduct.id) && <small className="tryon-detail-note">ستُضاف القطعة إلى مفضلتك عند بدء التجربة لتظهر ضمن منتجات حسابك فقط.</small>}
              </div>
            </div>
          </section>
        </div>
      )}

      {notice && <div className={`toast${noticeError ? " toast-error" : ""}`} role="status">{noticeError ? "!" : "✓"} {notice}</div>}
      {checkoutOrderId && <div className="checkout-tracking-cta" role="status">
        <span>تم تسجيل طلبك. يمكنك متابعة شحناته من NOVA TRACK.</span>
        <Link href={`/tracking/${encodeURIComponent(checkoutOrderId)}`} onClick={() => setCheckoutOrderId(null)}>تتبع الطلب</Link>
        <button type="button" onClick={() => setCheckoutOrderId(null)} aria-label="إغلاق">×</button>
      </div>}

      {accountModal && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setAccountModal(null); }}>
          <section className="dialog-card account-dialog" role="dialog" aria-modal="true" aria-labelledby="account-title">
            <button className="dialog-close" onClick={() => setAccountModal(null)} aria-label="إغلاق">×</button>
            <Brand compact />
            <span className="section-kicker">حساب NOVA</span>
            <h2 id="account-title">{accountModal === "login" ? "مرحباً بعودتك" : accountModal === "forgot" ? "استعادة كلمة المرور" : "أنشئ حسابك"}</h2>
            <p className="dialog-description">{accountModal === "register"
              ? authForm.requestedRole === "seller"
                ? "يمكنك إنشاء حساب بائع والبدء بالبيع مباشرة دون انتظار موافقة المدير."
                : "يمكنك استخدام حساب الزبون فوراً. البريد الإلكتروني يبقى غير موثق حالياً."
              : accountModal === "forgot"
                ? "سيظهر رابط الاستعادة في نافذة تشغيل الخادم المحلية."
                : "سجّل الدخول لمتابعة المفضلة والطلبات."}</p>
            <form className="form-stack" onSubmit={(event) => void submitAccount(event)}>
              {accountModal === "register" && <label>الاسم الكامل<input required minLength={2} value={authForm.name} onChange={(event) => setAuthForm({ ...authForm, name: event.target.value })} autoComplete="name" /></label>}
              <label>البريد الإلكتروني<input type="email" required value={authForm.email} onChange={(event) => setAuthForm({ ...authForm, email: event.target.value })} autoComplete="email" /></label>
              {accountModal !== "forgot" && <label>كلمة المرور<input type="password" required minLength={8} value={authForm.password} onChange={(event) => setAuthForm({ ...authForm, password: event.target.value })} autoComplete={accountModal === "login" ? "current-password" : "new-password"} /></label>}
              {accountModal === "register" && (
                <label>نوع الحساب<select value={authForm.requestedRole} onChange={(event) => setAuthForm({ ...authForm, requestedRole: event.target.value })}><option value="customer">زبون</option><option value="seller">بائع مستقل — بيع مباشر</option></select></label>
              )}
              {accountModal === "register" && (
                <>
                  <label>البلد<select required value={authForm.countryCode} onChange={(event) => setAuthForm({ ...authForm, countryCode: event.target.value })}><option value="">اختر البلد</option>{countries.map((country) => <option key={country.code} value={country.code}>{country.name}</option>)}</select></label>
                  <label>المدينة أو المنطقة<input maxLength={120} value={authForm.city} onChange={(event) => setAuthForm({ ...authForm, city: event.target.value })} autoComplete="address-level2" /></label>
                  <label>عنوان التوصيل<input maxLength={300} value={authForm.address} onChange={(event) => setAuthForm({ ...authForm, address: event.target.value })} autoComplete="street-address" /></label>
                </>
              )}
              <button className="button button-gold submit-button" disabled={busy}>{busy ? "جارٍ التنفيذ…" : accountModal === "login" ? "تسجيل الدخول" : accountModal === "forgot" ? "إرسال رابط الاستعادة" : "إنشاء الحساب"}</button>
            </form>
            <div className="account-switch">
              {accountModal === "login" && <button onClick={() => setAccountModal("forgot")}>نسيت كلمة المرور؟</button>}
              {accountModal !== "login" && <button onClick={() => setAccountModal("login")}>لديك حساب؟ تسجيل الدخول</button>}
              {accountModal !== "register" && accountModal !== "forgot" && <button onClick={() => setAccountModal("register")}>إنشاء حساب جديد</button>}
              <Link href="/company/register">تسجيل شركة أو مؤسسة</Link>
              <Link href="/company/invitation">قبول دعوة موظف</Link>
            </div>
          </section>
        </div>
      )}

      {cartOpen && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setCartOpen(false); }}>
          <section className="dialog-card cart-dialog" role="dialog" aria-modal="true" aria-labelledby="cart-title">
            <div className="dialog-heading"><div><span className="section-kicker">اختياراتك</span><h2 id="cart-title">سلة المشتريات <small>({cartCount})</small></h2></div><button className="dialog-close inline-close" onClick={() => setCartOpen(false)} aria-label="إغلاق">×</button></div>
            {cart.length === 0 ? <div className="empty-dialog"><span>⌑</span><b>سلتك فارغة</b><p>اكتشف منتجات المتاجر وأضف ما يعجبك.</p><button className="button button-gold" onClick={() => setCartOpen(false)}>تسوّق الآن</button></div> : (
              <>
                <div className="cart-lines">
                  {cart.map((line) => (
                    <div className="cart-line" key={cartLineKey(line)}>
                      {line.product.images[0] ? <Image src={line.product.images[0]} alt="" width={70} height={76} unoptimized /> : <span className="cart-placeholder">✦</span>}
                      <div className="cart-line-info"><b>{line.product.name}</b><small>{line.product.sellerName}</small><strong>{money(linePrice(line))}</strong>
                        {productOptionKeys(line.product).map((key) => (
                          <label className="cart-size-selector" key={key}>{optionsLabel(key)}
                            <select required value={line.options?.[key] ?? ""} onChange={(event) => changeCartOption(line, key, event.target.value)}>
                              <option value="">اختر {optionsLabel(key)}</option>
                              {optionValues(line.product, key).map((value) => (
                                <option key={value} value={value} disabled={!optionAvailable(line.product, key, value, line.options ?? {})}>
                                  {value}{optionAvailable(line.product, key, value, line.options ?? {}) ? "" : " · نفد المخزون"}
                                </option>
                              ))}
                            </select>
                          </label>
                        ))}
                        <small>SKU: {safeVariants(line.product).find((variant) => variant.id === line.variantId)?.sku ?? ""} · المتاح: {lineStock(line)}</small>
                        <div className="quantity-control"><button onClick={() => changeQuantity(line, -1)} aria-label="تقليل">−</button><span>{line.quantity}</span><button onClick={() => changeQuantity(line, 1)} aria-label="زيادة" disabled={line.quantity >= lineStock(line)}>＋</button></div>
                      </div>
                      <button className="remove-line" onClick={() => setCart((current) => current.filter((entry) => cartLineKey(entry) !== cartLineKey(line)))} aria-label="حذف">×</button>
                    </div>
                  ))}
                </div>
                <div className="cart-summary"><div><span>الإجمالي</span><b>{money(cartTotal)}</b></div><small>السعر النهائي محسوب حسب الخصم المتاح. لا يوجد دفع إلكتروني في النسخة المحلية.</small><button className="button button-gold submit-button" disabled={!cartOptionsValid || cart.some((line) => line.quantity > lineStock(line)) || (user !== null && user.role !== "customer")} onClick={() => { setCartOpen(false); setCheckoutOpen(true); }}>تأكيد الطلب</button>{!cartOptionsValid && <small>اختر كل الخيارات المطلوبة قبل تأكيد الطلب.</small>}{user && user.role !== "customer" && <small>تأكيد الطلب متاح لحساب المشتري فقط.</small>}</div>
              </>
            )}
          </section>
        </div>
      )}

      {checkoutOpen && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setCheckoutOpen(false); }}>
          <section className="dialog-card checkout-dialog" role="dialog" aria-modal="true" aria-labelledby="checkout-title">
            <button className="dialog-close" onClick={() => setCheckoutOpen(false)} aria-label="إغلاق">×</button>
            <span className="section-kicker">الخطوة الأخيرة</span><h2 id="checkout-title">بيانات توصيل الطلب</h2>
            {!user && <p className="dialog-description">سجّل الدخول كزبون لتسجيل الطلب ومتابعته.</p>}
            <form className="form-stack" onSubmit={(event) => void checkout(event)}>
              <small>بلد التوصيل: {countryName(user?.countryCode) || "غير محدد"}</small>
              <label>المدينة أو المنطقة<input required maxLength={120} value={checkoutForm.city} onChange={(event) => setCheckoutForm({ ...checkoutForm, city: event.target.value })} /></label>
              <label>رقم الهاتف<input type="tel" required minLength={6} maxLength={30} value={checkoutForm.phone} onChange={(event) => setCheckoutForm({ ...checkoutForm, phone: event.target.value })} /></label>
              <label>عنوان التوصيل<textarea required minLength={5} maxLength={300} rows={3} value={checkoutForm.address} onChange={(event) => setCheckoutForm({ ...checkoutForm, address: event.target.value })} /></label>
              <div className="checkout-total"><span>إجمالي الطلب</span><b>{money(cartTotal)}</b></div>
              <button className="button button-gold submit-button" disabled={busy}>{busy ? "جارٍ حفظ الطلب…" : "تأكيد الطلب محلياً"}</button>
              <small>طريقة الدفع: الدفع عند الاستلام (COD). لا يتم تحصيل أو تسجيل أي مبلغ الآن في النسخة المحلية.</small>
            </form>
          </section>
        </div>
      )}

      {dashboardOpen && user && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setDashboardOpen(false); }}>
          <section className="dialog-card dashboard-dialog" role="dialog" aria-modal="true" aria-labelledby="dashboard-title">
            <div className="dialog-heading dashboard-heading"><div><span className="section-kicker">{user.role === "admin" ? "إدارة NOVA" : user.role === "seller" ? "متجرك" : "حسابك"}</span><h2 id="dashboard-title">{user.role === "admin" ? "لوحة المدير" : user.role === "seller" ? "لوحة البائع" : "حسابي"}</h2></div><button className="dialog-close inline-close" onClick={() => setDashboardOpen(false)} aria-label="إغلاق">×</button></div>
            <div className="dashboard-tabs">
              {(user.role === "admin" ? [["overview", "نظرة عامة"], ["users", "الحسابات"], ["products", "المنتجات"], ["orders", "الطلبات"], ["shipments", "الطرود"]] : user.role === "seller" ? [["overview", "نظرة عامة"], ["products", "منتجاتي"], ["orders", "الطلبات"], ["shipments", "الطرود"]] : [["overview", "المفضلة"], ["orders", "طلباتي"]]).map(([tab, title]) => (
                <button key={tab} className={dashboardTab === tab ? "dashboard-tab active" : "dashboard-tab"} onClick={() => void openDashboard(tab as typeof dashboardTab)}>{title}</button>
              ))}
            </div>
            <div className="dashboard-content">
              {user.role === "seller" && user.sellerStatus !== "approved" && dashboardTab !== "overview" ? (
                <div className="seller-pending"><span>◷</span><h3>{user.sellerStatus === "rejected" ? "طلب البائع غير معتمد" : "حساب الشركة قيد المراجعة"}</h3><p>{user.accountType === "company" ? "سيتمكن حساب الشركة من العمل بعد استكمال مراجعة مستنداتها." : "يرجى التواصل مع الدعم لمراجعة حالة الحساب."}</p></div>
              ) : (
                <>
                  {dashboardTab === "overview" && (
                    <>
                      {user.role !== "admin" && (
                        <form className="form-stack profile-settings" onSubmit={(event) => void saveProfile(event)}>
                          <span className="section-kicker">إعدادات البلد والتوصيل</span>
                          <label>بلد الإقامة<select value={profileForm.countryCode} onChange={(event) => setProfileForm({ ...profileForm, countryCode: event.target.value })}><option value="">غير محدد</option>{countries.map((country) => <option key={country.code} value={country.code}>{country.name}</option>)}</select></label>
                          <label>المدينة أو المنطقة<input maxLength={120} value={profileForm.city} onChange={(event) => setProfileForm({ ...profileForm, city: event.target.value })} /></label>
                          <label>عنوان التوصيل<textarea maxLength={300} rows={2} value={profileForm.address} onChange={(event) => setProfileForm({ ...profileForm, address: event.target.value })} /></label>
                          <label className="checkbox-setting"><input type="checkbox" checked={profileForm.prioritizeLocal} onChange={(event) => setProfileForm({ ...profileForm, prioritizeLocal: event.target.checked })} /> أعطِ أولوية للمنتجات المحلية</label>
                          {user.role === "seller" && (
                            <>
                              <span className="section-kicker">موقع المخزون ونطاق الشحن</span>
                              <p className="profile-note">لن تظهر منتجاتك على أنها محلية قبل مراجعة المدير لموقع المخزون. لا تدخل إلا مواقع المخزون الفعلية.</p>
                              <label>بلد المستودع<select value={profileForm.inventoryCountryCode} onChange={(event) => setProfileForm({ ...profileForm, inventoryCountryCode: event.target.value })}><option value="">غير محدد</option>{countries.map((country) => <option key={country.code} value={country.code}>{country.name}</option>)}</select></label>
                              <label>مدينة المستودع<input maxLength={120} value={profileForm.inventoryCity} onChange={(event) => setProfileForm({ ...profileForm, inventoryCity: event.target.value })} /></label>
                              <label>عنوان أو منطقة المستودع<input maxLength={300} value={profileForm.inventoryAddress} onChange={(event) => setProfileForm({ ...profileForm, inventoryAddress: event.target.value })} /></label>
                              <label>بلدان الشحن (رموز ISO مفصولة بفواصل)<input maxLength={200} value={profileForm.shippingCountryCodes} onChange={(event) => setProfileForm({ ...profileForm, shippingCountryCodes: event.target.value })} placeholder="مثال: PS, JO, EG" /></label>
                              <p className="profile-note">المخزون موثق: {user.inventoryVerified ? "نعم" : "لا"} · نطاق الشحن موثق: {user.shippingVerified ? "نعم" : "لا"}</p>
                            </>
                          )}
                          <button className="button button-gold submit-button">حفظ الإعدادات</button>
                        </form>
                      )}
                      {user.role === "admin" && adminSummary ? (
                        <>
                          <div className="stat-grid"><div><small>الحسابات</small><b>{adminSummary.totals.users}</b></div><div><small>المنتجات</small><b>{adminSummary.totals.products}</b></div><div><small>الطلبات</small><b>{adminSummary.totals.orders}</b></div><div><small>قيمة الطلبات</small><b>{money(adminSummary.totals.revenue)}</b></div></div>
                          <section className="project-owner-admin" aria-label="هوية صاحب المشروع">
                            <div>
                              <span className="section-kicker">هوية المشروع</span>
                              <strong>{projectOwner.nameAr} · {projectOwner.nameEn}</strong>
                              <p>{projectOwner.title} · {projectOwner.role}</p>
                            </div>
                            <div className="project-owner-admin-links">
                              <a href={`mailto:${projectOwner.email}`}>{projectOwner.email}</a>
                              <a href={`tel:${projectOwner.phone}`}>{projectOwner.phone}</a>
                              <Link href="/about">صفحة من نحن</Link>
                            </div>
                          </section>
                        </>
                      ) : user.role === "seller" ? (
                        <div className="stat-grid"><div><small>منتجات متجري</small><b>{managedProducts.length}</b></div><div><small>الطلبات</small><b>{orders.length}</b></div><div><small>الحالة</small><b className="stat-word">{sellerStatusLabel(user.sellerStatus)}</b></div></div>
                      ) : user.role === "customer" ? (
                        <div className="favorite-list">{products.filter((product) => favorites.includes(product.id)).map((product) => <div className="dashboard-product" key={product.id}><Image src={product.images[0] || "/categories/clothes.jpg"} alt="" width={47} height={51} unoptimized /><span>{product.name}</span><b>{money(actualPrice(product))}</b><button className="favorite-remove-button" onClick={() => void toggleFavorite(product.id)} aria-label={`إزالة ${product.name} من المفضلة`}>×</button></div>)}{favorites.length === 0 && <p className="muted-empty">لم تضف منتجات للمفضلة بعد.</p>}</div>
                      ) : null}
                    </>
                  )}
                  {dashboardTab === "users" && user.role === "admin" && (
                    <div className="management-list">
                      {(adminSummary?.users ?? []).map((account) => (
                        <div className="management-row" key={account.id}>
                          <div className="management-main"><b>{account.name}</b><small>{account.email}</small><span className="status-pill">{account.role === "admin" ? "مدير" : account.role === "seller" ? "بائع" : "زبون"}{account.role === "seller" ? ` · ${sellerStatusLabel(account.sellerStatus)}` : ""}{account.active ? "" : " · موقوف"}</span></div>
                          <div className="management-actions">
                              <select aria-label={`دور ${account.name}`} value={account.role} onChange={(event) => void updateUser(account.id, { role: event.target.value as Role })}><option value="customer">زبون</option><option value="seller">بائع</option><option value="admin">مدير</option></select>
                              {account.role === "seller" && account.sellerStatus !== "approved" && <button onClick={() => void updateUser(account.id, { sellerStatus: "approved" })}>اعتماد بائع</button>}
                            {account.role === "seller" && account.inventoryCountryCode && account.inventoryCity && account.inventoryAddress && <button onClick={() => void updateUser(account.id, { inventoryVerified: account.inventoryVerified !== 1 })}>{account.inventoryVerified ? "إلغاء توثيق المخزون" : "توثيق المخزون"}</button>}
                            {account.role === "seller" && JSON.parse(account.shippingCountryCodes).length > 0 && <button onClick={() => void updateUser(account.id, { shippingVerified: account.shippingVerified !== 1 })}>{account.shippingVerified ? "إلغاء توثيق الشحن" : "توثيق الشحن"}</button>}
                            {account.id !== user.id && <button className="danger-action" onClick={() => void updateUser(account.id, { active: account.active === 0 })}>{account.active ? "إيقاف" : "تفعيل"}</button>}
                          </div>
                          {account.role === "seller" && <small className="seller-location-summary">المخزون: {account.inventoryCountryCode ? `${countryName(account.inventoryCountryCode)} · ${account.inventoryCity}` : "غير محدد"} · الشحن: {JSON.parse(account.shippingCountryCodes).map((code: string) => countryName(code)).join("، ") || "غير محدد"}</small>}
                        </div>
                      ))}
                    </div>
                  )}
                  {dashboardTab === "products" && (
                    <>
                      {(user.role === "seller" || user.role === "admin") && <button className="button button-gold add-product-cta" onClick={() => startProductEdit(null)}>＋ إضافة منتج</button>}
                      <div className="management-list">
                        {(user.role === "admin" ? adminSummary?.products ?? [] : managedProducts).map((product) => (
                          <div className="management-row" key={product.id}>
                            <div className="management-main with-image"><Image src={product.images[0] || "/categories/clothes.jpg"} alt="" width={47} height={51} unoptimized /><div><b>{product.name}</b><small>{product.sellerName} · {product.category} · المخزون {product.stock}</small><span className="status-pill">{product.status === "published" ? "منشور" : product.status === "draft" ? "مسودة" : "مخفي"}</span></div></div>
                            <div className="management-actions">
                              {user.role === "admin" ? <button onClick={() => void moderateProduct(product)}>{product.status === "published" ? "إخفاء" : "نشر"}</button> : <button onClick={() => startProductEdit(product)}>تعديل</button>}
                              {(user.role === "admin" || product.sellerId === user.id) && <button onClick={() => void openVariantManager(product)}>الخيارات والمخزون</button>}
                              {(user.role === "admin" || product.sellerId === user.id) && <button className="danger-action" onClick={() => void deleteProduct(product)}>حذف</button>}
                            </div>
                          </div>
                        ))}
                        {(user.role === "admin" ? adminSummary?.products.length : managedProducts.length) === 0 && <p className="muted-empty">لا توجد منتجات بعد. أضف منتجك الأول.</p>}
                      </div>
                    </>
                  )}
                  {dashboardTab === "orders" && (
                    <div className="management-list">
                      {orders.map((order) => (
                        <div className="order-card" key={order.id}>
                          <div className="order-header"><div><b>طلب #{order.id.slice(0, 8)}</b><small>{user.role !== "customer" ? order.customerName : new Date(order.createdAt).toLocaleDateString("ar")}</small></div><span className="status-pill">{orderStatusLabel(order.status)}</span></div>
                          {user.role === "customer" && <Link className="quiet-link" href={`/tracking/${encodeURIComponent(order.id)}`}>تتبع الطلب</Link>}
                          {user.role === "admin" && <div className="order-items"><span>{order.customerPhone}</span><span>{[countryName(order.shippingCountryCode), order.shippingCity, order.shippingAddress].filter(Boolean).join(" · ")}</span></div>}
                          <div className="order-items">{order.items.map((item) => <span key={item.id}>
                            {item.productName}{Object.entries(item.options ?? {}).map(([key, value]) => ` · ${optionsLabel(key)} ${value}`).join("")} × {item.quantity} · SKU {item.sku}
                          </span>)}</div>
                          <div className="order-footer">
                            <b>{money(order.total)}</b>
                            {user.role !== "customer" && <select value={order.status} onChange={(event) => void updateOrder(order.id, event.target.value)} aria-label="تغيير حالة الطلب">{(user.role === "admin" ? ["new", "processing", "shipped", "complete", "cancelled"] : ["new", "processing", "shipped", "complete"]).map((status) => <option key={status} value={status}>{orderStatusLabel(status)}</option>)}</select>}
                            {user.role === "customer" && ["new", "processing"].includes(order.status) && (
                              <button
                                type="button"
                                className="danger-action"
                                onClick={() => void updateOrder(order.id, "cancelled")}
                              >
                                إلغاء الطلب
                              </button>
                            )}
                          </div>
                          {user.role === "customer" &&                           <form className="customer-case-form" onSubmit={(event) => void submitCustomerCase(event, order.id)}>
                            <select name="orderItemId" required aria-label="المنتج"><option value="">اختر المنتج</option>{order.items.map((item) => <option key={item.id} value={item.id}>{item.productName}</option>)}</select>
                            <select name="type" aria-label="نوع الطلب"><option value="complaint">شكوى</option><option value="return">طلب إرجاع</option></select>
                            <textarea name="message" rows={2} minLength={5} maxLength={2000} required placeholder="اكتب تفاصيل طلبك أو الشكوى" />
                            <button className="button button-outline">إرسال للشركة</button>
                          </form>}
                        </div>
                      ))}
                      {orders.length === 0 && <p className="muted-empty">لا توجد طلبات لعرضها حالياً.</p>}
                      {user.role === "customer" && <section className="customer-case-history">
                        <h3>متابعة الشكاوى والمرتجعات</h3>
                        {customerCases.map((item) => <div key={item.id}><b>{item.type === "return" ? "طلب إرجاع" : "شكوى"} · {item.companyName}</b><small>طلب #{item.orderId.slice(0, 8)} · {orderStatusLabel(item.status)}</small><p>{item.message}</p>{item.resolution && <small>رد الشركة: {item.resolution}</small>}</div>)}
                        {customerCases.length === 0 && <small>لا توجد طلبات دعم سابقة.</small>}
                      </section>}
                    </div>
                  )}
                  {dashboardTab === "shipments" && user.role !== "customer" && <ShipmentDashboard adminView={user.role === "admin"} />}
                </>
              )}
            </div>
          </section>
        </div>
      )}

      {productModal !== false && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setProductModal(false); }}>
          <section className="dialog-card product-dialog" role="dialog" aria-modal="true" aria-labelledby="product-form-title">
            <div className="dialog-heading"><div><span className="section-kicker">إدارة المتجر</span><h2 id="product-form-title">{productModal ? "تعديل المنتج" : "إضافة منتج"}</h2></div><button className="dialog-close inline-close" onClick={() => setProductModal(false)} aria-label="إغلاق">×</button></div>
            <form className="form-stack product-form" onSubmit={(event) => void saveProduct(event)}>
              <div className="seller-ai-box">
                <b>مساعد NOVA للبائع</b>
                <label>معلومات أولية عن المنتج
                  <textarea rows={2} maxLength={1500} value={sellerAiNotes} onChange={(event) => setSellerAiNotes(event.target.value)} placeholder="مثال: قميص كتان صيفي، أزرق فاتح، أزرار أمامية، مقاسات S إلى XL" />
                </label>
                <button type="button" className="button button-outline" onClick={() => void generateSellerDraft()} disabled={sellerAiBusy}>
                  {sellerAiBusy ? "يكتب الاقتراح…" : "اكتب عنواناً ووصفاً وكلمات مفتاحية ✦"}
                </button>
                {sellerDraft && (
                  <div className="seller-ai-suggestion" aria-live="polite">
                    <b>{sellerDraft.name}</b>
                    <p>{sellerDraft.description}</p>
                    <small>القسم المقترح: {sellerDraft.category}</small>
                    <div className="keyword-list">{sellerDraft.keywords.map((keyword) => <span className="keyword-chip" key={keyword}>{keyword}</span>)}</div>
                    <button type="button" className="quiet-link" onClick={applySellerDraft}>استخدام الاقتراح في النموذج</button>
                  </div>
                )}
              </div>
              <label className="product-full-width">اسم المنتج<input required minLength={2} maxLength={120} value={productForm.name} onChange={(event) => setProductForm({ ...productForm, name: event.target.value })} /></label>
              <label className="product-full-width">الوصف<textarea rows={3} minLength={2} maxLength={2000} required value={productForm.description} onChange={(event) => setProductForm({ ...productForm, description: event.target.value })} /></label>
              <div className="form-grid"><label>السعر (₪)<input type="number" min="0" step="0.01" required value={productForm.price} onChange={(event) => setProductForm({ ...productForm, price: event.target.value })} /></label><label>الخصم (%)<input type="number" min="0" max="100" step="1" value={productForm.discount} onChange={(event) => setProductForm({ ...productForm, discount: event.target.value })} /></label></div>
              <div className="form-grid"><label>القسم{catalogMetadata.enabled
                ? <select required value={productForm.categoryId} onChange={(event) => {
                  const selected = catalogMetadata.categories.find((category) => category.id === event.target.value);
                  const specificationIds = new Set(applicableSpecifications(catalogMetadata, selected?.id ?? "").map((specification) => specification.id));
                  setProductForm({
                    ...productForm,
                    category: selected?.name ?? productForm.category,
                    categoryId: selected?.id ?? "",
                    specifications: Object.fromEntries(Object.entries(productForm.specifications).filter(([id]) => specificationIds.has(id))),
                  });
                }}><option value="">اختر تصنيفاً</option>{catalogMetadata.categories.map((category) => <option key={category.id} value={category.id}>{category.path}</option>)}</select>
                : <select value={productForm.category} onChange={(event) => setProductForm({ ...productForm, category: event.target.value })}>{categories.map((category) => <option key={category.name}>{category.name}</option>)}</select>}</label>
                <label>المخزون{productModal && safeVariants(productModal).some((variant) => Object.keys(variant.options).length > 0) ? <small>يدار لكل تركيبة من شاشة الخيارات</small> : null}<input type="number" min="0" step="1" required disabled={!!productModal && productModal.variants.some((variant) => Object.keys(variant.options).length > 0)} value={productForm.stock} onChange={(event) => setProductForm({ ...productForm, stock: event.target.value })} /></label></div>
              {catalogMetadata.enabled && <>
                <label className="product-full-width">العلامة التجارية (اختياري)<select value={productForm.brandId} onChange={(event) => setProductForm({ ...productForm, brandId: event.target.value })}><option value="">بدون علامة محددة</option>{catalogMetadata.brands.map((brand) => <option key={brand.id} value={brand.id}>{brand.name}</option>)}</select></label>
                {applicableSpecifications(catalogMetadata, productForm.categoryId).map((specification) => (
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
              <div className="form-grid"><label>الألوان (افصل بفاصلة)<input placeholder="أسود، أبيض" value={productForm.colors} onChange={(event) => setProductForm({ ...productForm, colors: event.target.value })} /></label><label>المقاسات (افصل بفاصلة)<input placeholder="S، M، L" value={productForm.sizes} onChange={(event) => setProductForm({ ...productForm, sizes: event.target.value })} /></label></div>
              <label className="product-full-width">الكلمات المفتاحية (افصل بفاصلة)<input maxLength={1200} value={productForm.keywords} onChange={(event) => setProductForm({ ...productForm, keywords: event.target.value })} placeholder="قميص، كتان، صيفي" /></label>
              <label className="product-full-width">صور المنتج (حتى 5، JPG/PNG/WEBP)<input ref={uploadInput} type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={productForm.images.length >= 5} /></label>
              {productForm.images.length > 0 && <div className="image-chip-row">{productForm.images.map((image) => <span className="image-chip" key={image}><Image src={image} alt="" fill sizes="54px" unoptimized /><button type="button" onClick={() => setProductForm({ ...productForm, images: productForm.images.filter((value) => value !== image) })} aria-label="إزالة الصورة">×</button></span>)}</div>}
              <label className="product-full-width">حالة المنتج<select value={productForm.status} onChange={(event) => setProductForm({ ...productForm, status: event.target.value as Product["status"] })}><option value="draft">مسودة</option><option value="published">نشر في المتجر</option><option value="hidden">مخفي</option></select></label>
              <button className="button button-gold submit-button" disabled={busy}>{busy ? "جارٍ الحفظ…" : productModal ? "حفظ التعديلات" : "إضافة المنتج"}</button>
            </form>
          </section>
        </div>
      )}

      {variantProduct && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setVariantProduct(null); }}>
          <section className="dialog-card product-dialog" role="dialog" aria-modal="true" aria-labelledby="variant-manager-title">
            <div className="dialog-heading">
              <div><span className="section-kicker">SKU ومخزون مستقل</span><h2 id="variant-manager-title">{variantProduct.name}</h2></div>
              <button className="dialog-close inline-close" onClick={() => setVariantProduct(null)} aria-label="إغلاق">×</button>
            </div>
            <form className="form-stack product-form" onSubmit={(event) => void saveVariants(event)}>
              <small>الرصيد الحالي: {variantProduct.stock}. عند تحويل منتج قديم يجب أن يساوي مجموع الكميات هذا الرصيد. اكتب الخيارات بصيغة «المقاس=M; اللون=أزرق». اترك السعر فارغًا لاستخدام سعر المنتج.</small>
              <div className="management-list">
                {variantDrafts.map((draft) => (
                  <div className="variant-editor-row" key={draft.key}>
                    <label>الخيارات<input required value={draft.options} onChange={(event) => setVariantDrafts((current) => current.map((entry) => entry.key === draft.key ? { ...entry, options: event.target.value } : entry))} placeholder="المقاس=M; اللون=أزرق" /></label>
                    <div className="form-grid">
                      <label>SKU<input readOnly value={safeVariants(variantProduct).find((variant) => variant.id === draft.key)?.sku ?? "سيُنشأ عند الحفظ"} /></label>
                      <label>المخزون<input type="number" min="0" max="1000000" step="1" required value={draft.stock} onChange={(event) => setVariantDrafts((current) => current.map((entry) => entry.key === draft.key ? { ...entry, stock: event.target.value } : entry))} /></label>
                      <label>سعر التركيبة (₪)<input type="number" min="0" max="10000000" step="0.01" value={draft.priceOverride} onChange={(event) => setVariantDrafts((current) => current.map((entry) => entry.key === draft.key ? { ...entry, priceOverride: event.target.value } : entry))} placeholder={`سعر المنتج: ${money(variantProduct.price)}`} /></label>
                    </div>
                    <small>السعر الحالي للمشتري: {money(safeVariants(variantProduct).find((variant) => variant.id === draft.key)?.priceOverride ?? variantProduct.price)}</small>
                    {variantPriceRequests.filter((request) => request.variantId === draft.key).map((request) => (
                      <div className="seller-ai-suggestion" key={request.id}>
                        <small>طلب السعر: {money(request.oldPrice)} ← {money(request.requestedPrice)} · {priceRequestStatus(request.status)}</small>
                        <small>مقدم الطلب: {request.requesterName} · {request.createdAt}</small>
                        {request.reviewedAt && <small>قرار المدير: {request.reviewerName} · {request.reviewedAt}{request.reviewReason ? ` · ${request.reviewReason}` : ""}</small>}
                      </div>
                    ))}
                    <button type="button" className="danger-action" onClick={() => setVariantDrafts((current) => current.filter((entry) => entry.key !== draft.key))}>إزالة التركيبة</button>
                  </div>
                ))}
              </div>
              <div className="management-list">
                <b>آخر حركات المخزون</b>
                {inventoryMovements.map((movement) => (
                  <div className="management-row" key={movement.id}>
                    <span>{movement.type === "sale" ? "بيع" : movement.type === "opening" ? "رصيد افتتاحي" : "تعديل"}</span>
                    <span>{movement.quantityDelta > 0 ? "+" : ""}{movement.quantityDelta}</span>
                    <small>{movement.stockBefore} ← {movement.stockAfter} · {movement.createdAt}</small>
                  </div>
                ))}
                {inventoryMovements.length === 0 && <small>لا توجد حركات مسجلة بعد.</small>}
              </div>
              <button type="button" className="button button-outline" onClick={() => setVariantDrafts((current) => [...current, {
                key: crypto.randomUUID(), options: "", stock: "0", priceOverride: "",
              }])}>＋ إضافة تركيبة</button>
              <button className="button button-gold submit-button" disabled={busy || variantDrafts.length === 0}>{busy ? "جارٍ الحفظ…" : "حفظ الخيارات والمخزون"}</button>
            </form>
          </section>
        </div>
      )}
    </main>
  );
}

function actualPrice(product: Product) {
  return Math.round(product.price * (1 - product.discount / 100) * 100) / 100;
}

function sellerStatusLabel(status: User["sellerStatus"]) {
  return status === "approved" ? "معتمد" : status === "rejected" ? "مرفوض" : status === "pending" ? "قيد المراجعة" : "غير مفعّل";
}

function orderStatusLabel(status: string) {
  return ({ new: "جديد", processing: "قيد التجهيز", shipped: "تم الشحن", complete: "مكتمل", cancelled: "ملغي" } as Record<string, string>)[status] ?? status;
}
