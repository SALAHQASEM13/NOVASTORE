const unavailableMessage = "لا يوجد محرك تجربة افتراضية محلي مثبت. لم تُنشأ صورة، ولن نعرض نتيجة وهمية.";

export async function GET() {
  return Response.json({ available: false, message: unavailableMessage });
}

export async function POST() {
  return Response.json({ error: unavailableMessage }, { status: 503 });
}
