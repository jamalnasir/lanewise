import { API_URL } from "@/lib/api";
import { portalToken } from "@/lib/portal";

/**
 * Portal downloads (documents, labels, CSV exports): forwarded to the API with the portal
 * session, which only ever reaches the signed-in customer's own files. Only these paths pass.
 */
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ALLOWED = [
  /^shipments\.csv$/,
  /^stock\.csv$/,
  new RegExp(`^shipments/${UUID}/(label|commercial-invoice|temperature-log)$`),
  new RegExp(`^shipments/${UUID}/documents/${UUID}$`),
];
const QUERY = ["view", "q", "low_stock"];

export async function GET(request: Request, { params }: { params: Promise<{ slug: string; path: string[] }> }) {
  const { path } = await params;
  const rest = path.join("/");
  if (!ALLOWED.some((re) => re.test(rest))) return new Response("Not found", { status: 404 });
  const token = await portalToken();
  if (!token) return new Response("Sign in to the portal", { status: 401 });
  const incoming = new URL(request.url).searchParams;
  const qs = new URLSearchParams([...incoming].filter(([k]) => QUERY.includes(k)));
  const res = await fetch(`${API_URL}/v1/portal/${rest}${qs.size ? `?${qs}` : ""}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!res.ok) return new Response(res.status === 401 ? "Sign in to the portal" : "Not found", { status: res.status === 401 ? 401 : 404 });
  return new Response(res.body, {
    headers: {
      "Content-Type": res.headers.get("content-type") ?? "application/octet-stream",
      "Content-Disposition": res.headers.get("content-disposition") ?? "attachment",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
