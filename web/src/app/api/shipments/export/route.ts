import type { ShipmentPage } from "@/lib/api";
import { API_URL } from "@/lib/api";
import { getAccessToken } from "@/lib/session";
import { csvFilename, shipmentsCsv } from "@/lib/shipments-csv";

const PAGE = 200;
const MAX_ROWS = 10_000;

/**
 * Shipments list export (the page's Export button): every shipment matching the current view,
 * search and customer, as CSV. The access token stays in its httpOnly cookie.
 */
export async function GET(request: Request) {
  const token = await getAccessToken();
  if (!token) return new Response("Not signed in", { status: 401 });

  const params = new URL(request.url).searchParams;
  const filters = new URLSearchParams();
  for (const key of ["view", "q", "customer_id"]) {
    const value = params.get(key);
    if (value) filters.set(key, value);
  }

  const rows: ShipmentPage["items"] = [];
  for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
    filters.set("limit", String(PAGE));
    filters.set("offset", String(offset));
    const res = await fetch(`${API_URL}/v1/shipments?${filters}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    if (!res.ok) return new Response("Export failed", { status: res.status === 401 ? 401 : 502 });
    const page = (await res.json()) as ShipmentPage;
    rows.push(...page.items);
    if (rows.length >= page.total || page.items.length < PAGE) break;
  }

  return new Response(shipmentsCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${csvFilename()}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
