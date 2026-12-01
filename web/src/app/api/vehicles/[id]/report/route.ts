import { API_URL } from "@/lib/api";
import { getAccessToken } from "@/lib/session";

/** One vehicle's details, service history and fuel log as CSV. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const token = await getAccessToken();
  if (!token) return new Response("Not signed in", { status: 401 });
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
  const res = await fetch(`${API_URL}/v1/vehicles/${id}/report.csv`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!res.ok)
    return new Response("Not available", {
      status: res.status === 401 ? 401 : res.status === 404 ? 404 : 403,
    });
  return new Response(res.body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": res.headers.get("content-disposition") ?? 'attachment; filename="vehicle-report.csv"',
      "Cache-Control": "private, no-store",
    },
  });
}
