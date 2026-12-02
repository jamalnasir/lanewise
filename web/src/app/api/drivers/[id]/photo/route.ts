import { API_URL } from "@/lib/api";
import { getAccessToken } from "@/lib/session";

/** A driver's uploaded headshot (the token stays in its cookie). The ?v= version in the URL
 *  changes with each upload, so the photo can be cached. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
  const token = await getAccessToken();
  if (!token) return new Response("Not signed in", { status: 401 });
  const res = await fetch(`${API_URL}/v1/drivers/${id}/photo`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!res.ok) return new Response("No photo", { status: res.status === 401 ? 401 : 404 });
  return new Response(res.body, {
    headers: {
      "Content-Type": res.headers.get("content-type") ?? "image/jpeg",
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
