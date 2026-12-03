import { API_URL } from "@/lib/api";
import { getAccessToken } from "@/lib/session";

/** A shipment's temperature log PDF (range, chart, excursions and every reading). Opens in the
 *  browser; `?download` saves it instead. */
export async function GET(request: Request, ctx: RouteContext<"/api/shipments/[id]/temperature-log">) {
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
  const token = await getAccessToken();
  if (!token) return new Response("Not signed in", { status: 401 });
  const res = await fetch(`${API_URL}/v1/shipments/${id}/temperature-log`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!res.ok) return new Response("Temperature log not available", { status: res.status === 401 ? 401 : 404 });
  const download = new URL(request.url).searchParams.has("download");
  const disposition = res.headers.get("content-disposition") ?? "inline";
  return new Response(res.body, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": download ? disposition.replace(/^inline/, "attachment") : disposition,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
