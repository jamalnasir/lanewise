import { API_URL } from "@/lib/api";
import { getAccessToken } from "@/lib/session";

/** The workspace logo (the token stays in its cookie). */
export async function GET() {
  const token = await getAccessToken();
  if (!token) return new Response("Not signed in", { status: 401 });
  const res = await fetch(`${API_URL}/v1/company/logo`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!res.ok) return new Response("No logo", { status: 404 });
  return new Response(res.body, {
    headers: {
      "Content-Type": res.headers.get("content-type") ?? "image/png",
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
