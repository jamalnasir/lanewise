import { API_URL } from "@/lib/api";
import { getAccessToken } from "@/lib/session";

/** The Warehouse stock list as a download (Excel or CSV), with the page's customer, search and
 *  low-stock filters. The file can be edited and imported again. */
export async function GET(request: Request) {
  const token = await getAccessToken();
  if (!token) return new Response("Not signed in", { status: 401 });
  const params = new URL(request.url).searchParams;
  const format = params.get("format") === "csv" ? "csv" : "xlsx";
  const qs = new URLSearchParams({ format });
  const customer = params.get("customer");
  if (customer && /^[0-9a-f-]{36}$/i.test(customer)) qs.set("customer_id", customer);
  const q = params.get("q")?.trim();
  if (q) qs.set("q", q.slice(0, 100));
  if (params.get("low") === "1") qs.set("low_stock", "true");
  const res = await fetch(`${API_URL}/v1/products/export?${qs}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!res.ok) return new Response("Not allowed", { status: res.status === 401 ? 401 : 403 });
  return new Response(res.body, {
    headers: {
      "Content-Type": res.headers.get("content-type") ?? "application/octet-stream",
      "Content-Disposition": res.headers.get("content-disposition") ?? `attachment; filename="lanewise-products.${format}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
