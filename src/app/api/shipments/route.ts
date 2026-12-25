import { currentSessionToken, requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  listAuthorizedShipments,
  parcelStatuses,
  ShipmentAccessError,
  type ParcelStatus,
} from "@/lib/order-shipping";

export async function GET(request: Request) {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  const search = new URL(request.url).searchParams;
  const rawStatus = search.get("status");
  if (rawStatus && !parcelStatuses.includes(rawStatus as ParcelStatus)) {
    return Response.json({ error: "INVALID_PARCEL_STATUS" }, { status: 400 });
  }
  const numberFilter = (key: string) => {
    const raw = search.get(key);
    if (!raw) return undefined;
    const value = Number(raw);
    return Number.isInteger(value) && value > 0 ? value : null;
  };
  const page = numberFilter("page");
  const pageSize = numberFilter("pageSize");
  if (page === null || pageSize === null) {
    return Response.json({ error: "INVALID_PAGINATION" }, { status: 400 });
  }
  try {
    const result = listAuthorizedShipments(db, {
      sessionToken: await currentSessionToken(),
      permission: "orders.read",
      filters: {
        query: search.get("q") ?? undefined,
        status: rawStatus as ParcelStatus | undefined,
        city: search.get("city") ?? undefined,
        carrier: search.get("carrier") ?? undefined,
        from: search.get("from") ?? undefined,
        to: search.get("to") ?? undefined,
        sellerId: guard.user.role === "admin" ? search.get("sellerId") ?? undefined : undefined,
        companyId: guard.user.role === "admin" ? search.get("companyId") ?? undefined : undefined,
        page,
        pageSize,
      },
    });
    return Response.json(result, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof ShipmentAccessError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof Error && error.message.startsWith("INVALID_")) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}
