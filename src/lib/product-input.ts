import type { ProductStatus } from "@/lib/db";

export type ProductInput = {
  name: string;
  description: string;
  price: number;
  discount: number;
  category: string;
  categoryId?: string | null;
  brandId?: string | null;
  specifications?: Record<string, string | number | boolean>;
  images: string[];
  colors: string[];
  sizes: string[];
  keywords: string[];
  stock: number;
  status: ProductStatus;
};

const categories = new Set(["ملابس", "أحذية", "حقائب", "إلكترونيات", "ساعات", "أثاث"]);

function stringList(value: unknown, limit: number) {
  if (!Array.isArray(value) || value.length > limit || value.some((entry) => typeof entry !== "string")) {
    return null;
  }
  const cleaned = value.map((entry) => (entry as string).trim()).filter(Boolean);
  return cleaned.length === value.length ? cleaned : null;
}

export function parseProductInput(value: unknown): ProductInput | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  const images = stringList(input.images, 5);
  const colors = stringList(input.colors, 20);
  const sizes = stringList(input.sizes, 20);
  const keywords = stringList(input.keywords ?? [], 20);
  const categoryId = input.categoryId === undefined
    ? undefined
    : input.categoryId === null ? null
      : typeof input.categoryId === "string" && input.categoryId.trim().length <= 100
        ? input.categoryId.trim() || null
        : undefined;
  const brandId = input.brandId === undefined
    ? undefined
    : input.brandId === null ? null
      : typeof input.brandId === "string" && input.brandId.trim().length <= 100
        ? input.brandId.trim() || null
        : undefined;
  let specifications: ProductInput["specifications"];
  if (input.specifications !== undefined) {
    if (!input.specifications || typeof input.specifications !== "object" || Array.isArray(input.specifications)) return null;
    const entries = Object.entries(input.specifications as Record<string, unknown>);
    if (entries.length > 100 || entries.some(([key, item]) =>
      key.length < 1 || key.length > 100 ||
      !(typeof item === "string" || (typeof item === "number" && Number.isFinite(item)) || typeof item === "boolean"))) return null;
    specifications = Object.fromEntries(entries) as ProductInput["specifications"];
  }
  const validImage = (image: string) =>
    /^\/(?:uploads\/[a-zA-Z0-9-]+\.(?:png|jpe?g|webp)|products\/[a-zA-Z0-9._-]+|categories\/[a-zA-Z0-9._-]+)$/.test(image);

  if (
    typeof input.name !== "string" ||
    input.name.trim().length < 2 ||
    input.name.trim().length > 120 ||
    typeof input.description !== "string" ||
    input.description.trim().length < 2 ||
    input.description.trim().length > 2000 ||
    typeof input.price !== "number" ||
    !Number.isFinite(input.price) ||
    input.price < 0 ||
    input.price > 10_000_000 ||
    typeof input.discount !== "number" ||
    !Number.isFinite(input.discount) ||
    input.discount < 0 ||
    input.discount > 100 ||
    typeof input.category !== "string" ||
    input.category.trim().length < 2 ||
    input.category.trim().length > 100 ||
    (!categories.has(input.category) && !categoryId) ||
    (input.categoryId !== undefined && categoryId === undefined) ||
    (input.brandId !== undefined && brandId === undefined) ||
    !images ||
    images.some((image) => !validImage(image)) ||
    !colors ||
    !sizes ||
    !keywords ||
    keywords.some((keyword) => keyword.length > 60) ||
    !Number.isInteger(input.stock) ||
    (input.stock as number) < 0 ||
    (input.status !== "draft" && input.status !== "published" && input.status !== "hidden")
  ) {
    return null;
  }

  return {
    name: input.name.trim(),
    description: input.description.trim(),
    price: input.price,
    discount: input.discount,
    category: input.category.trim(),
    ...(input.categoryId !== undefined ? { categoryId } : {}),
    ...(input.brandId !== undefined ? { brandId } : {}),
    ...(specifications !== undefined ? { specifications } : {}),
    images,
    colors,
    sizes,
    keywords,
    stock: input.stock as number,
    status: input.status,
  };
}
