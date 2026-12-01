import clsx from "clsx";
import { AlertTriangle } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DriverFormButton } from "@/components/fleet/DriverForm";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar, Pill, StatusPill, TabLink } from "@/components/ui";
import { api, getMe, type DriverPage, type Me, type VehiclePage } from "@/lib/api";
import { DRIVER_STATUS, pct } from "@/lib/fleet";
import { fmtTime } from "@/lib/format";
import { canOperate } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Drivers" };

const TABS = ["all", "driving", "assigned", "available", "on_break", "off_duty"] as const;

function Kpi({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="flex-1 border-r border-line pr-6 last:border-0">
      <p className="eyebrow">{label}</p>
      <p className="num mt-1 text-[32px] tracking-[-0.02em]">{value}</p>
      <p className="text-[13px] text-muted">{note}</p>
    </div>
  );
}

export default async function DriversPage({ searchParams }: { searchParams: Promise<{ status?: string; q?: string }> }) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  const status = TABS.find((t) => t === sp.status) ?? "all";
  let data: DriverPage;
  let vehicles: VehiclePage;
  let me: Me;
  try {
    [data, vehicles, me] = await Promise.all([api.drivers({ status: status === "all" ? undefined : status, q: sp.q }), api.vehicles(), getMe()]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Network / Drivers" title="Drivers" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const c = data.counts;
  const onDuty = c.driving + c.assigned + c.available;
  const vehicleOptions = vehicles.items.map((v) => ({ id: v.id, code: v.code, kind: v.kind }));

  return (
    <>
      <Topbar
        breadcrumb="Network / Drivers"
        title="Drivers"
        actions={
          <>
            <form action="/drivers" className="relative hidden xl:block">
              <input
                name="q"
                defaultValue={sp.q}
                placeholder="Search drivers…"
                aria-label="Search drivers"
                className="h-11 w-[260px] rounded-full bg-panel px-5 text-[14.5px] outline-none placeholder:text-faint focus:bg-white focus:ring-2 focus:ring-brand-200"
              />
            </form>
            {canOperate(me.role) && <DriverFormButton vehicles={vehicleOptions} />}
          </>
        }
      />

      <div className="mb-7 flex gap-6">
        <Kpi label="Drivers" value={String(c.all)} note="On the roster" />
        <Kpi label="On duty now" value={String(onDuty)} note={c.all ? `${Math.round((onDuty / c.all) * 100)}% of roster` : "—"} />
        <Kpi label="Available" value={String(c.available)} note="Ready for a load" />
        <Kpi label="On-time, 30 days" value={pct(data.on_time_30d)} note={`${data.deliveries_30d} deliveries`} />
        <Kpi label="Driving" value={String(c.driving)} note="On a load right now" />
      </div>

      <nav className="mb-5 flex gap-8 border-b border-line" aria-label="Driver status">
        {TABS.map((t) => (
          <TabLink key={t} href={t === "all" ? "/drivers" : `/drivers?status=${t}`} active={status === t} count={c[t]}>
            {t === "all" ? "All" : DRIVER_STATUS[t]!.label}
          </TabLink>
        ))}
      </nav>

      <div className="overflow-hidden rounded-3xl bg-panel p-1.5">
        <table className="w-full border-separate border-spacing-0 text-left text-[14.5px]">
          <thead>
            <tr className="eyebrow">
              <th className="py-4 pl-5 font-medium">Driver</th>
              <th className="py-4 pr-4 font-medium">Status</th>
              <th className="py-4 pr-4 font-medium">Current load</th>
              <th className="py-4 pr-4 font-medium">On-time · 30 d</th>
              <th className="py-4 pr-4 font-medium">Vehicle</th>
              <th className="py-4 pr-5 font-medium">Licence</th>
            </tr>
          </thead>
          <tbody className="bg-white">
            {data.items.map((d, i) => {
              const st = DRIVER_STATUS[d.status]!;
              const s = d.current_shipment;
              const td = clsx("py-3.5 pr-4 align-middle", i > 0 && "border-t border-line");
              return (
                <tr key={d.id} className="hover:bg-[#fafafb]">
                  <td className={clsx(td, "pl-5")}>
                    <Link href={`/drivers/${d.id}`} className="group flex items-center gap-3">
                      <Avatar name={d.name} size={36} />
                      <span className="leading-tight">
                        <span className="block font-medium group-hover:text-brand">{d.name}</span>
                        <span className="font-mono text-[12.5px] text-muted">{d.code}</span>
                      </span>
                    </Link>
                  </td>
                  <td className={td}>
                    <Pill tone={st.tone}>{st.label}</Pill>
                  </td>
                  <td className={td}>
                    {s ? (
                      <Link href={`/shipments/${s.id}`} className="block leading-tight hover:text-brand">
                        <span className="flex items-center gap-2">
                          <span className="font-mono text-[13.5px] font-medium">{s.number}</span>
                          <StatusPill status={s.status} risk_level={s.risk_level} delay_minutes={s.delay_minutes} />
                        </span>
                        <span className="text-[13px] text-muted">
                          {s.origin_city} → {s.destination_city} · ETA {fmtTime(s.eta, tz)}
                        </span>
                      </Link>
                    ) : (
                      <span className="text-[13.5px] text-muted">{d.home_base || "—"}</span>
                    )}
                  </td>
                  <td className={td}>
                    <span className={clsx("num", d.on_time_30d !== null && d.on_time_30d < 0.95 && "text-warn")}>{pct(d.on_time_30d)}</span>
                    <span className="block text-[12.5px] text-muted">{d.deliveries_30d} deliveries</span>
                  </td>
                  <td className={td}>
                    {d.vehicle ? (
                      <Link href={`/vehicles/${d.vehicle.id}`} className="leading-tight hover:text-brand">
                        <span className="block font-medium">{d.vehicle.code}</span>
                        <span className="text-[12.5px] text-muted">{d.vehicle.kind}</span>
                      </Link>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                  <td className={clsx(td, "pr-5")}>
                    {d.alerts.length ? (
                      <span className="flex items-center gap-1.5 text-[13px] text-warn" title={d.alerts.join("\n")}>
                        <AlertTriangle size={14} /> {d.alerts[0]}
                      </span>
                    ) : (
                      <span className="text-[13px] text-muted">{d.license_class || "—"}</span>
                    )}
                  </td>
                </tr>
              );
            })}
            {data.items.length === 0 && (
              <tr>
                <td colSpan={6} className="py-14 text-center text-muted">
                  No drivers here.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
