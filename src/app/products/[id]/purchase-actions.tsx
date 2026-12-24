"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { toProduct } from "@/lib/db";

type StoreProduct = ReturnType<typeof toProduct>;
type CartLine = { product: StoreProduct; quantity: number; size?: string; variantId?: string; options?: Record<string, string> };

export function ProductPurchaseActions({ product }: { product: StoreProduct }) {
  const router = useRouter();
  const [options, setOptions] = useState<Record<string, string>>({});
  const variants = Array.isArray(product.variants) ? product.variants : [];
  const configured = variants.some((variant) => Object.keys(variant.options).length > 0);
  const optionKeys = configured
    ? [...new Set(variants.filter((variant) => variant.active).flatMap((variant) => Object.keys(variant.options)))]
    : [
      ...(product.colors.length > 0 ? ["color"] : []),
      ...((product.category === "ملابس" || product.category === "أحذية") && product.sizes.length > 0 ? ["size"] : []),
    ];
  const valuesFor = (key: string) => configured
    ? [...new Set(variants.filter((variant) => variant.active).map((variant) => variant.options[key]).filter((value): value is string => !!value))]
    : key === "size" ? product.sizes : product.colors;
  const variant = configured
    ? variants.find((entry) => entry.active && Object.entries(entry.options).every(([key, value]) => options[key] === value))
    : variants.find((entry) => entry.active);
  const labelFor = (key: string) => key.toLowerCase() === "color" || key === "اللون" ? "اللون" : key.toLowerCase() === "size" || key === "المقاس" ? "المقاس" : key;

  useEffect(() => {
    void fetch("/api/recently-viewed", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ productId: product.id }),
    }).catch(() => undefined);
  }, [product.id]);

  function addToCart() {
    if (optionKeys.some((key) => !options[key]) || !variant || variant.stock < 1) return;
    try {
      const saved = localStorage.getItem("nova-cart-v1");
      const cart = saved ? JSON.parse(saved) as CartLine[] : [];
      if (!Array.isArray(cart)) throw new Error("تعذر قراءة السلة المحفوظة.");
      const selectedSize = options.size ?? "";
      const key = `${product.id}::${variant.id}::${JSON.stringify(options)}`;
      const existing = cart.find((line) =>
        `${line.product?.id}::${line.variantId ?? ""}::${JSON.stringify(line.options ?? {})}` === key);
      const next = existing
        ? cart.map((line) => line === existing
          ? { ...line, quantity: Math.min(line.quantity + 1, variant.stock) }
          : line)
        : [...cart, { product, quantity: 1, variantId: variant.id, options, ...(selectedSize ? { size: selectedSize } : {}) }];
      localStorage.setItem("nova-cart-v1", JSON.stringify(next));
      router.push("/#products");
    } catch {
      window.alert("تعذر تحديث السلة المحفوظة. افتح الصفحة الرئيسية وحاول مجدداً.");
    }
  }

  return (
    <div className="standalone-purchase-actions">
      {optionKeys.map((key) => (
        <label className="product-size-selector" key={key}>
          <b>{labelFor(key)}</b>
          <select required value={options[key] ?? ""} onChange={(event) => setOptions((current) => ({ ...current, [key]: event.target.value }))}>
            <option value="">اختر {labelFor(key)}</option>
            {valuesFor(key).map((value) => (
              <option key={value} value={value} disabled={configured && !variants.some((entry) => entry.active && entry.stock > 0 && entry.options[key] === value && Object.entries(options).every(([selectedKey, selectedValue]) => selectedKey === key || !selectedValue || entry.options[selectedKey] === selectedValue))}>
                {value}
              </option>
            ))}
          </select>
        </label>
      ))}
      {variant && <strong>
        {new Intl.NumberFormat("ar", { maximumFractionDigits: 2 }).format(
          Math.round((variant.priceOverride ?? product.price) * (1 - product.discount / 100) * 100) / 100,
        )} ₪ · المتاح {variant.stock}
      </strong>}
      <button className="button button-outline" onClick={addToCart} disabled={optionKeys.some((key) => !options[key]) || !variant?.stock}>
        أضف إلى السلة
      </button>
    </div>
  );
}
