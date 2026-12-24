import "server-only";

type JsonSchema = Record<string, unknown>;
type LocalAiFailure = "configuration" | "unavailable" | "timeout" | "model" | "response";

export class LocalAiError extends Error {
  constructor(readonly reason: LocalAiFailure) {
    super("Local AI request failed.");
  }
}

export async function createLocalAiJson(
  instructions: string,
  input: string,
  schema: JsonSchema,
) {
  const { endpoint, model } = getOllamaSettings();

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: instructions },
          { role: "user", content: input },
        ],
        stream: false,
        format: schema,
        think: false,
        options: {
          num_ctx: 4096,
          num_predict: 600,
          temperature: 0.2,
        },
      }),
      signal: AbortSignal.timeout(240_000),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new LocalAiError("timeout");
    }
    throw new LocalAiError("unavailable");
  }

  if (response.status === 404) throw new LocalAiError("model");
  if (!response.ok) throw new LocalAiError("response");

  const payload: unknown = await response.json().catch(() => null);
  const output = readMessageContent(payload);
  if (!output) throw new LocalAiError("response");

  try {
    return JSON.parse(output) as unknown;
  } catch {
    throw new LocalAiError("response");
  }
}

export function localAiErrorResponse(error: unknown) {
  if (!(error instanceof LocalAiError)) throw error;

  if (error.reason === "configuration") {
    return Response.json({ error: "إعداد OLLAMA_BASE_URL غير صالح؛ يجب أن يشير إلى Ollama على هذا الجهاز." }, { status: 500 });
  }
  if (error.reason === "unavailable") {
    return Response.json({ error: "تعذر الاتصال بـ Ollama المحلي. ثبّت Ollama وشغّله ثم أعد المحاولة." }, { status: 503 });
  }
  if (error.reason === "timeout") {
    return Response.json({ error: "استغرق النموذج المحلي وقتاً طويلاً. جرّب نموذجاً أصغر أو أعد المحاولة." }, { status: 504 });
  }
  if (error.reason === "model") {
    return Response.json({ error: `النموذج المحلي غير مثبت. نفّذ: ollama pull ${getModelName()}` }, { status: 503 });
  }
  return Response.json({ error: "أعاد Ollama استجابة غير صالحة. أعد المحاولة أو تحقق من النموذج المحلي." }, { status: 502 });
}

function getOllamaSettings() {
  const baseUrl = process.env.OLLAMA_BASE_URL?.trim() || "http://127.0.0.1:11434";
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new LocalAiError("configuration");
  }

  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password
  ) {
    throw new LocalAiError("configuration");
  }

  return {
    endpoint: new URL("/api/chat", url).toString(),
    model: getModelName(),
  };
}

function getModelName() {
  return process.env.OLLAMA_MODEL?.trim() || "qwen3.5:4b";
}

function readMessageContent(payload: unknown) {
  if (
    !payload ||
    typeof payload !== "object" ||
    !("message" in payload) ||
    !payload.message ||
    typeof payload.message !== "object" ||
    !("content" in payload.message) ||
    typeof payload.message.content !== "string"
  ) {
    return "";
  }
  return payload.message.content;
}
