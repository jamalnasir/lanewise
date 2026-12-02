import { ApiError, api } from "@/lib/api";

const cell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const rows = (r: unknown[][]) => r.map((x) => x.map(cell).join(",")).join("\n");
const rate = (r: number | null | undefined) => (r == null ? "" : (r * 100).toFixed(1));

/** The analytics page as one CSV report: summary, daily series, customers, lanes and drivers. */
export async function GET(request: Request) {
  const days = [7, 30, 90].find((d) => String(d) === new URL(request.url).searchParams.get("days")) ?? 30;
  let a;
  try {
    a = await api.analytics(days);
  } catch (e) {
    return new Response("Not allowed", { status: e instanceof ApiError && e.status === 401 ? 401 : 403 });
  }
  const parts = [
    rows([
      ["Lanewise analytics", `${a.start} to ${a.end}`],
      ["Deliveries", a.delivered],
      ["On-time %", rate(a.on_time_rate)],
      ["On-time % (prior period)", rate(a.on_time_rate_prev)],
      ["Freight revenue", a.revenue],
      ["Freight revenue (prior period)", a.revenue_prev],
      ["Revenue per shipment", a.revenue_per_shipment ?? ""],
      ["Revenue per mile", a.revenue_per_mile ?? ""],
      ["Avg transit minutes", a.avg_transit_minutes ?? ""],
      ["Exceptions per 100 loads", a.exceptions_per_100 ?? ""],
      ["Fleet utilization %", rate(a.fleet_utilization)],
    ]),
    rows([["Day", "Delivered", "On time", "Late", "Revenue"], ...a.series.map((d) => [d.day, d.delivered, d.on_time, d.late, d.revenue])]),
    rows([["Customer", "Shipments", "Revenue"], ...a.by_customer.map((c) => [c.name, c.shipments, c.revenue])]),
    rows([["Lane", "Shipments", "On-time %", "Avg delay min"], ...a.lanes.map((l) => [l.lane, l.shipments, rate(l.on_time_rate), l.avg_delay_minutes])]),
    rows([["Driver", "Deliveries", "On-time %"], ...a.drivers.map((d) => [d.name, d.deliveries, rate(d.on_time_rate)])]),
  ];
  return new Response(parts.join("\n\n") + "\n", {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="analytics-${a.start}-to-${a.end}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
