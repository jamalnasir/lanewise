import { API_URL } from "@/lib/api";
import { getAccessToken } from "@/lib/session";

/**
 * Label download (PDF or ZPL) for the signed-in user's workspace. The access token stays
 * in its httpOnly cookie; this handler adds it and streams the API's response through.
 * ?download=1 saves the file instead of opening it (for ZPL printers and PDF archiving).
 */
export async function GET(request: Request, ctx: RouteContext<"/api/labels/[id]">) {
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
  const token = await getAccessToken();
  if (!token) return new Response("Not signed in", { status: 401 });

  const res = await fetch(`${API_URL}/v1/shipments/${id}/label`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!res.ok) return new Response("Label not available", { status: res.status === 401 ? 401 : 404 });

  const download = new URL(request.url).searchParams.has("download");
  const disposition = res.headers.get("content-disposition") ?? "inline";
  return new Response(res.body, {
    headers: {
      "Content-Type": res.headers.get("content-type") ?? "application/octet-stream",
      "Content-Disposition": download ? disposition.replace(/^inline/, "attachment") : disposition,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
