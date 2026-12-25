import { currentSessionToken, requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  getAuthorizedShipmentDetails,
  ParcelTransitionError,
  parcelStatuses,
  ShipmentAccessError,
  updateShipmentParcelStatus,
  updateShipmentTrackingDetails,
  type ParcelStatus,
  type ShipmentTrackingFields,
} from "@/lib/order-shipping";

type RouteContext = { params: Promise<{ shipmentId: string }> };

function handleShipmentError(error: unknown) {
  if (error instanceof ShipmentAccessError) {
    return Response.json({ error: error.message }, { status: error.status });
  }
  if (error instanceof ParcelTransitionError) {
    return Response.json({ error: error.code }, { status: 409 });
  }
  if (error instanceof Error) {
    if (error.message.startsWith("INVALID_") || error.message === "TRACKING_FIELD_TOO_LONG") {
      return Response.json({ error: error.message }, { status: 400 });
    }
  }
  throw error;
}

export async function GET(_request: Request, context: RouteContext) {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  const { shipmentId } = await context.params;
  try {
    const result = getAuthorizedShipmentDetails(db, {
      sessionToken: await currentSessionToken(),
      shipmentId,
      permission: "orders.read",
    });
    return Response.json(result, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return handleShipmentError(error);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  const { shipmentId } = await context.params;
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return Response.json({ error: "INVALID_REQUEST_BODY" }, { status: 400 });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return Response.json({ error: "INVALID_REQUEST_BODY" }, { status: 400 });
  }

  const allowedFields = new Set([
    "parcelStatus", "note", "reason", "carrierName", "trackingNumber",
    "trackingUrl", "deliveryCity", "deliveryIssue", "internalNotes",
  ]);
  if (Object.keys(body).some((key) => !allowedFields.has(key))) {
    return Response.json({ error: "INVALID_REQUEST_BODY" }, { status: 400 });
  }

  const token = await currentSessionToken();
  try {
    if (Object.prototype.hasOwnProperty.call(body, "parcelStatus")) {
      if (typeof body.parcelStatus !== "string" ||
          !parcelStatuses.includes(body.parcelStatus as ParcelStatus)) {
        return Response.json({ error: "INVALID_PARCEL_STATUS" }, { status: 400 });
      }
      if (Object.keys(body).some((key) => !["parcelStatus", "note", "reason"].includes(key))) {
        return Response.json({ error: "MIXED_SHIPMENT_UPDATES" }, { status: 400 });
      }
      if ((body.note !== undefined && typeof body.note !== "string") ||
          (body.reason !== undefined && typeof body.reason !== "string")) {
        return Response.json({ error: "INVALID_REQUEST_BODY" }, { status: 400 });
      }
      updateShipmentParcelStatus(db, {
        sessionToken: token,
        shipmentId,
        nextStatus: body.parcelStatus as ParcelStatus,
        note: body.note as string | undefined,
        reason: body.reason as string | undefined,
      });
    } else {
      const fieldNames: Array<keyof ShipmentTrackingFields> = [
        "carrierName", "trackingNumber", "trackingUrl",
        "deliveryCity", "deliveryIssue", "internalNotes",
      ];
      const fields: ShipmentTrackingFields = {};
      for (const field of fieldNames) {
        if (Object.prototype.hasOwnProperty.call(body, field)) {
          if (typeof body[field] !== "string") {
            return Response.json({ error: "INVALID_TRACKING_FIELDS" }, { status: 400 });
          }
          fields[field] = body[field] as string;
        }
      }
      updateShipmentTrackingDetails(db, { sessionToken: token, shipmentId, fields });
    }

    return Response.json(
      getAuthorizedShipmentDetails(db, {
        sessionToken: token,
        shipmentId,
        permission: "orders.read",
      }),
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return handleShipmentError(error);
  }
}
