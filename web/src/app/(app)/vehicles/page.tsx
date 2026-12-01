import clsx from "clsx";
import { AlertTriangle, MapPin, Truck } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { VehicleFormButton } from "@/components/fleet/VehicleForm";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar, Eyebrow, Pill, TabLink } from "@/components/ui";
import { api, getMe, type Me, type VehiclePage } from "@/lib/api";
import { VEHICLE_STATUS } from "@/lib/fleet";
import { fmtDateWith, fmtInt } from "@/lib/format";
import { canOperate } from "@/lib/roles";

export const metadata = { title: "Vehicles" };

const TABS = [
  { key: "all", label: "All" },
  { key: "on_the_road", label: "On the road" },
  { key: "in_service", label: "In service" },
  { key: "in_shop", label: "In shop" },
  { key: "out_of_service", label: "Out of service" },
  { key: "needs_attention", label: "Needs attention" },
] as const;

function Kpi({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="flex-1 border-r border-line pr-6 last:border-0">
      <p className="eyebrow">{label}</p>
      <p className="num mt-1 text-[32px] tracking-[-0.02em]">{value}</p>
      <p className="text-[13px] text-muted">{note}</p>
    </div>
  );
}

const MOVING = ["picked_up", "in_transit", "out_for_delivery"];

export default async function VehiclesPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const sp = await searchParams;
  const tab = TABS.find((t) => t.key === sp.tab)?.key ?? "all";
  let data: VehiclePage;
  let me: Me;
  try {
    [data, me] = await Promise.all([api.vehicles(), getMe()]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Network / Vehicles" title="Vehicles" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const c = data.counts;
  const items = data.items.filter((v) =>
    tab === "all"
      ? true
      : tab === "on_the_road"
        ? !!v.current_shipment && MOVING.includes(v.current_shipment.status)
        : tab === "needs_attention"
          ? v.alerts.length > 0
          : v.status === tab,
  );
  const avgFuel = data.items.filter((v) => v.fuel_pct !== null);

  return (
    <>
      <Topbar breadcrumb="Network / Vehicles" title="Vehicles" actions={canOperate(me.role) ? <VehicleFormButton /> : undefined} />

      <div className="mb-7 flex gap-6">
        <Kpi label="Vehicles" value={String(c.all)} note="In the fleet" />
        <Kpi label="In service" value={String(c.in_service)} note={c.all ? `${Math.round((c.in_service / c.all) * 100)}% available` : "—"} />
        <Kpi label="On the road" value={String(c.on_the_road)} note="On a moving load" />
        <Kpi label="In shop" value={String(c.in_shop)} note={`${c.out_of_service} out of service`} />
        <Kpi label="Needs attention" value={String(c.needs_attention)} note="Service, fuel or status" />
        <Kpi
          label="Average fuel"
          value={avgFuel.length ? `${Math.round(avgFuel.reduce((n, v) => n + (v.fuel_pct ?? 0), 0) / avgFuel.length)}%` : "—"}
          note="Last reported"
        />
      </div>

      <nav className="mb-5 flex gap-8 border-b border-line" aria-label="Vehicle filter">
        {TABS.map((t) => (
          <TabLink key={t.key} href={t.key === "all" ? "/vehicles" : `/vehicles?tab=${t.key}`} active={tab === t.key} count={c[t.key]}>
            {t.label}
          </TabLink>
        ))}
      </nav>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">
        {items.map((v) => {
          const st = VEHICLE_STATUS[v.status]!;
          const serviceLeft = v.next_service_mi !== null ? v.next_service_mi - v.odometer_mi : null;
          return (
            <Link key={v.id} href={`/vehicles/${v.id}`} className="rounded-3xl bg-panel p-5 transition hover:-translate-y-px hover:shadow-pop">
              <div className="flex items-center justify-between">
                <Pill tone={st.tone}>{st.label}</Pill>
                {v.alerts.length > 0 && (
                  <span className="flex items-center gap-1 text-[12.5px] text-warn" title={v.alerts.join("\n")}>
                    <AlertTriangle size={13} /> {v.alerts[0]}
                  </span>
                )}
              </div>
              <div className="mt-4 flex items-center gap-3">
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-ink shadow-card">
                  <Truck size={22} />
                </span>
                <div className="min-w-0 flex-1 leading-tight">
                  <p className="text-[19px] font-medium">{v.code}</p>
                  <p className="truncate text-[13px] text-muted">
                    {[v.year, v.make, v.model].filter(Boolean).join(" ") || "—"} · {v.kind || "—"}
                  </p>
                </div>
                {v.driver && <Avatar name={v.driver.name} size={34} />}
              </div>
              <div className="mt-4 grid grid-cols-3 gap-3 text-[13px]">
                <div>
                  <Eyebrow>Fuel</Eyebrow>
                  <p className="num mt-1 font-medium">{v.fuel_pct !== null ? `${v.fuel_pct}%` : "—"}</p>
                  <div className="mt-1 h-1.5 rounded-full bg-panel-2">
                    <div className={clsx("h-full rounded-full", (v.fuel_pct ?? 100) < 20 ? "bg-bad" : "bg-ok")} style={{ width: `${v.fuel_pct ?? 0}%` }} />
                  </div>
                </div>
                <div>
                  <Eyebrow>Odometer</Eyebrow>
                  <p className="num mt-1 font-medium">{fmtInt(v.odometer_mi)} mi</p>
                </div>
                <div>
                  <Eyebrow>Service</Eyebrow>
                  <p className={clsx("mt-1 font-medium", v.alerts.some((a) => a.startsWith("Service")) && "text-warn")}>
                    {v.next_service_on ? fmtDateWith(v.next_service_on, "UTC", { month: "short", day: "numeric" }) : "—"}
                  </p>
                  {serviceLeft !== null && <p className="num text-[12px] text-muted">in {fmtInt(Math.max(serviceLeft, 0))} mi</p>}
                </div>
              </div>
              <p className="mt-4 flex items-center gap-1.5 truncate text-[13px] text-muted">
                <MapPin size={13} />
                {v.current_shipment
                  ? `${v.current_shipment.number} · ${v.current_shipment.origin_city} → ${v.current_shipment.destination_city}`
                  : v.home_base || "No load"}
                {v.driver && ` · ${v.driver.name}`}
              </p>
            </Link>
          );
        })}
        {items.length === 0 && <p className="col-span-full rounded-3xl bg-panel p-10 text-center text-muted">No vehicles here.</p>}
      </div>
    </>
  );
}
