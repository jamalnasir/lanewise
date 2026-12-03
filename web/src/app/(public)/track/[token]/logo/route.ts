import { API_URL } from "@/lib/api";

/** The shipping company's logo on its public tracking page. */
export async function GET(_: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(token)) return new Response("Not found", { status: 404 });
  const res = await fetch(`${API_URL}/v1/public/track/${token}/logo`, { cache: "no-store" });
  if (!res.ok) return new Response("Not found", { status: 404 });
  return new Response(res.body, {
    headers: {
      "Content-Type": res.headers.get("content-type") ?? "image/png",
      "Cache-Control": "public, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
