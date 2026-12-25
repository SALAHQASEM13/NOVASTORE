import { readFile } from "node:fs/promises";
import path from "node:path";

type RouteContext = { params: Promise<{ filename: string }> };

const contentTypes: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

export async function GET(_request: Request, context: RouteContext) {
  const { filename } = await context.params;
  const match = /^([a-f0-9-]{36})\.(jpg|jpeg|png|webp)$/i.exec(filename);
  if (!match) return new Response(null, { status: 404 });

  let image: Buffer;
  try {
    image = await readFile(path.join(process.cwd(), "public", "uploads", filename));
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return new Response(null, { status: 404 });
    }
    throw error;
  }

  return new Response(new Uint8Array(image), {
    headers: {
      "Content-Type": contentTypes[match[2].toLowerCase()],
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
