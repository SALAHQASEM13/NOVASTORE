import { currentSessionToken, requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  inspectShipmentReturn,
  receiveShipmentReturn,
  requestShipmentReturn,
  restockInspectedShipmentReturn,
  ShipmentAccessError,
  ShipmentReturnError,
} from "@/lib/order-shipping";

type RouteContext = { params: Promise<{ shipmentId: string }> };

export async function POST(request: Request, context: RouteContext) {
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
  const token = await currentSessionToken();

  try {
    let result: unknown;
    if (body.action === "request" && typeof body.reason === "string" &&
        Object.keys(body).every((key) => ["action", "reason"].includes(key))) {
      result = requestShipmentReturn(db, { sessionToken: token, shipmentId, reason: body.reason });
    } else if (body.action === "receive" && Object.keys(body).length === 1) {
      result = receiveShipmentReturn(db, { sessionToken: token, shipmentId });
    } else if (body.action === "inspect" &&
        typeof body.accepted === "boolean" &&
        (body.note === undefined || typeof body.note === "string") &&
        Object.keys(body).every((key) => ["action", "accepted", "note"].includes(key))) {
      result = inspectShipmentReturn(db, {
        sessionToken: token,
        shipmentId,
        accepted: body.accepted,
        note: body.note as string | undefined,
      });
    } else if (body.action === "restock" && Object.keys(body).length === 1) {
      result = restockInspectedShipmentReturn(db, { sessionToken: token, shipmentId });
    } else {
      return Response.json({ error: "INVALID_RETURN_ACTION" }, { status: 400 });
    }
    return Response.json({ result });
  } catch (error) {
    if (error instanceof ShipmentAccessError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof ShipmentReturnError) {
      return Response.json({ error: error.code }, { status: 409 });
    }
    if (error instanceof Error && error.message.startsWith("INVALID_")) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof Error && error.message === "RETURN_EVENT_TEXT_TOO_LONG") {
      return Response.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}
