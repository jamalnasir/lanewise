import { API_URL } from "@/lib/api";
import { getAccessToken } from "@/lib/session";

const ALLOWED = ["days", "agent", "decision", "q", "tz"];

/** The agents' activity log as CSV, with the page's filters. */
export async function GET(request: Request) {
  const token = await getAccessToken();
  if (!token) return new Response("Not signed in", { status: 401 });
  const incoming = new URL(request.url).searchParams;
  const qs = new URLSearchParams([...incoming].filter(([k]) => ALLOWED.includes(k)));
  const res = await fetch(`${API_URL}/v1/agents/activity/export?${qs}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!res.ok) return new Response("Not allowed", { status: res.status === 401 ? 401 : 403 });
  return new Response(res.body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": res.headers.get("content-disposition") ?? 'attachment; filename="agent-activity.csv"',
      "Cache-Control": "private, no-store",
    },
  });
}
