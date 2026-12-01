import clsx from "clsx";
import { Check, Download, Info, MoreHorizontal, Warehouse } from "lucide-react";

import { MapView, type MapPoint } from "@/components/MapView";
import { Topbar } from "@/components/shell/Topbar";
import { AgentOrb, Avatar, Button, CompanyMark, Panel } from "@/components/ui";
import { routePlan } from "@/lib/demo";
import { roadPaths } from "@/lib/routing";

export const metadata = { title: "Route optimization" };

export default async function RoutesPage() {
  const r = routePlan;
  const depot: [number, number] = [r.depot.lng, r.depot.lat];
  const byN = new Map(r.stops.map((s) => [s.n, [s.lng, s.lat] as [number, number]]));
  const optimized = [depot, ...r.stops.map((s) => [s.lng, s.lat] as [number, number]), depot];
  const current = [depot, ...r.currentOrder.map((n) => byN.get(n)!), depot];
  // Both orders drawn along the roads (straight lines if routing is off).
  const [currentRoad, optimizedRoad] = await roadPaths([current, optimized]);
  const points: MapPoint[] = [
    { lng: r.depot.lng, lat: r.depot.lat, kind: "depot" },
    ...r.stops.map((s) => ({ lng: s.lng, lat: s.lat, label: String(s.n), kind: "stop" as const, tone: "dark" as const })),
  ];

  return (
    <>
      <Topbar
        breadcrumb={`Planning / Routes / ${r.id}`}
        title="Route optimization"
        actions={
          <>
            <div className="flex h-11 items-center rounded-full bg-panel p-1 text-[14px]">
              {["Today", "Tomorrow", "Week"].map((m) => (
                <span key={m} className={clsx("rounded-full px-4 py-2", m === "Tomorrow" ? "bg-white font-medium shadow-card" : "text-muted")}>
                  {m}
                </span>
              ))}
            </div>
            <Button>
              <Download size={17} /> Export manifest
            </Button>
            <Button variant="primary">
              <Check size={18} strokeWidth={2.6} /> Apply optimized route
            </Button>
          </>
        }
      />

      <div className="grid grid-cols-[420px_1fr] gap-5">
        <Panel className="p-6">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-[19px] font-medium">
                {r.id} · {r.name}
              </p>
              <p className="text-[13.5px] text-muted">
                Tomorrow · {r.stops.length} stops · departs {r.departs}
              </p>
            </div>
            <MoreHorizontal size={18} className="text-muted" />
          </div>
          <div className="mt-4 flex items-center gap-3 rounded-2xl bg-white p-3.5 shadow-card">
            <Avatar name={r.driver} size={40} />
            <div className="leading-tight">
              <p className="font-medium">{r.driver}</p>
              <p className="text-[13px] text-muted">{r.vehicle}</p>
            </div>
          </div>
          <ol className="mt-4 divide-y divide-line">
            {r.stops.map((s) => (
              <li key={s.n} className="flex items-center gap-3 py-3">
                <span className={clsx("num flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold text-white", s.note ? "bg-brand" : "bg-ink")}>
                  {s.n}
                </span>
                <CompanyMark name={s.customer} size={30} />
                <div className="min-w-0 flex-1 leading-tight">
                  <p className="truncate text-[15px] font-medium">
                    {s.customer} · {s.city}
                  </p>
                  <p className={clsx("num truncate text-[13px]", s.note ? "text-brand" : "text-muted")}>
                    Window {s.window}
                    {s.note && ` · ${s.note}`}
                  </p>
                </div>
                <div className="text-right leading-tight">
                  <p className="num text-[15px] font-medium">{s.eta}</p>
                  <p className="text-[12px] text-muted">ETA</p>
                </div>
              </li>
            ))}
            <li className="flex items-center gap-3 py-3 text-[15px]">
              <Warehouse size={20} className="mx-1.5 text-ink-2" />
              <span className="flex-1">Return to {r.depot.name}</span>
              <span className="num font-medium">2:41 PM</span>
            </li>
          </ol>
        </Panel>

        <Panel className="relative min-h-[760px] overflow-hidden">
          <MapView
            className="absolute inset-0"
            points={points}
            lines={[
              { coords: currentRoad!, color: "#8a8a94", width: 3, dashed: true },
              { coords: optimizedRoad!, color: "#5b3cf2", width: 4 },
            ]}
            padding={{ top: 90, bottom: 90, left: 70, right: 700 }}
          />
          <div className="absolute top-4 left-4 flex items-center gap-5 rounded-full bg-white px-4 py-2.5 text-[14px] shadow-card">
            <span className="flex items-center gap-2">
              <span className="w-6 border-t-2 border-dashed border-[#8a8a94]" /> Current plan · 86.0 mi
            </span>
            <span className="flex items-center gap-2">
              <span className="h-[3px] w-6 rounded-full bg-brand" /> AI optimized · 79.8 mi
            </span>
          </div>

          <div className="absolute right-20 bottom-6 w-[540px] rounded-3xl bg-white p-6 shadow-pop">
            <div className="flex items-center gap-3">
              <AgentOrb size={40} />
              <div>
                <p className="text-[19px] font-medium">A better route is available</p>
                <p className="text-[12px] font-semibold uppercase tracking-[0.08em] text-brand">Route agent · 94% confidence</p>
              </div>
            </div>
            <table className="mt-5 w-full text-[15px]">
              <thead>
                <tr className="eyebrow text-left">
                  <th className="pb-2 font-medium">Metric</th>
                  <th className="pb-2 text-right font-medium">Current</th>
                  <th className="pb-2 text-right font-medium text-brand">Optimized</th>
                  <th className="pb-2 text-right font-medium">Change</th>
                </tr>
              </thead>
              <tbody>
                {r.comparison.map((c) => (
                  <tr key={c.metric} className="border-t border-line">
                    <td className="py-3">{c.metric}</td>
                    <td className="num py-3 text-right text-muted">{c.current}</td>
                    <td className="num py-3 text-right font-semibold">{c.optimized}</td>
                    <td className="py-3 text-right">
                      <span className="num rounded-full bg-[#ecf9d4] px-2.5 py-1 text-[13px] font-semibold text-lime-ink">{c.change}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-4 flex gap-2.5 rounded-2xl bg-brand-50 p-4 text-[14px] leading-snug text-ink-2">
              <Info size={17} className="mt-0.5 shrink-0 text-brand" /> {r.reason}
            </p>
            <div className="mt-4 flex items-center gap-2">
              <Button variant="dark" size="sm">
                <Check size={16} /> Apply to tomorrow
              </Button>
              <Button size="sm">Edit stops</Button>
              <Button variant="ghost" size="sm">
                Keep current
              </Button>
            </div>
          </div>
        </Panel>
      </div>
    </>
  );
}
