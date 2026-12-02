import { API_URL } from "@/lib/api";
import { getAccessToken } from "@/lib/session";

/** The Analytics page as a download: a styled Excel workbook (default) or a sectioned CSV,
 *  both built by the API's report exporter. */
export async function GET(request: Request) {
  const token = await getAccessToken();
  if (!token) return new Response("Not signed in", { status: 401 });
  const params = new URL(request.url).searchParams;
  const days = [7, 30, 90].find((d) => String(d) === params.get("days")) ?? 30;
  const format = params.get("format") === "csv" ? "csv" : "xlsx";
  const res = await fetch(`${API_URL}/v1/reports/export?days=${days}&format=${format}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!res.ok) return new Response("Not allowed", { status: res.status === 401 ? 401 : 403 });
  return new Response(res.body, {
    headers: {
      "Content-Type": res.headers.get("content-type") ?? "application/octet-stream",
      "Content-Disposition": res.headers.get("content-disposition") ?? `attachment; filename="analytics.${format}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
