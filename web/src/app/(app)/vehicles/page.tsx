import clsx from "clsx";
import { AlertTriangle, CalendarClock, LayoutGrid, MapPin, Plus, Rows3, Truck } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar, ButtonLink, Eyebrow, Pill } from "@/components/ui";
import { api, getMe, type Me, type Vehicle, type VehiclePage } from "@/lib/api";
import { serviceUrgency, URGENCY_CLASS, VEHICLE_STATUS } from "@/lib/fleet";
import { fmtInt } from "@/lib/format";
import { canOperate } from "@/lib/roles";

export const metadata = { title: "Vehicles" };

type SP = { f?: string; kind?: string; view?: string };

const FILTERS = [
  { key: "all", label: "All" },
  { key: "in_service", label: "In service" },
  { key: "in_shop", label: "In shop" },
  { key: "service_due", label: "Service due" },
  { key: "low_fuel", label: "Low fuel" },
] as const;

function href(sp: SP, change: Partial<SP>) {
  const next = { ...sp, ...change };
  const qs = new URLSearchParams(
    Object.entries(next).filter(([k, v]) => v && !(k === "f" && v === "all") && !(k === "view" && v === "cards")) as [string, string][],
  );
  const s = qs.toString();
  return s ? `/vehicles?${s}` : "/vehicles";
}

function Kpi({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="min-w-0 flex-1 border-r border-line pr-6 last:border-0">
      <p className="eyebrow">{label}</p>
      <p className="num mt-1 text-[28px] tracking-[-0.02em] font-light">{value}</p>
      <p className="truncate text-[12px] text-muted">{note}</p>
    </div>
  );
}

function Chip({ to, active, label, count }: { to: string; active: boolean; label: string; count: number }) {
  return (
    <Link
      href={to}
      className={clsx(
        "flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[12.5px] transition",
        active ? "border-ink bg-ink text-white" : "border-line-strong bg-white text-ink-2 hover:bg-panel",
      )}
    >
      {label}
      <span className={clsx("num text-[12px]", active ? "text-white/70" : "text-muted")}>{count}</span>
    </Link>
  );
}

const pctText = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `${Math.round(n * 100)}%`);

function FuelBar({ v }: { v: Vehicle }) {
  return (
    <div className="mt-1 h-1.5 rounded-full bg-panel-2">
      <div
        className={clsx("h-full rounded-full", v.fuel_pct === null ? "" : v.fuel_pct < 20 ? "bg-bad" : v.low_fuel ? "bg-warn" : "bg-ok")}
        style={{ width: `${v.fuel_pct ?? 0}%` }}
      />
    </div>
  );
}

function VehicleCard({ v }: { v: Vehicle }) {
  const st = VEHICLE_STATUS[v.status]!;
  const due = serviceUrgency(v);
  return (
    <Link href={`/vehicles/${v.id}`} className="rounded-3xl bg-panel p-5 transition hover:-translate-y-px hover:shadow-pop">
      <div className="flex items-center justify-between gap-3">
        <Pill tone={st.tone}>{st.label}</Pill>
        {v.alerts.length > 0 && (
          <span className="flex min-w-0 items-center gap-1 truncate text-[12px] text-warn" title={v.alerts.join("\n")}>
            <AlertTriangle size={13} className="shrink-0" /> {v.alerts[0]}
            {v.alerts.length > 1 && ` +${v.alerts.length - 1}`}
          </span>
        )}
      </div>
      <div className="mt-4 flex items-center gap-3">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-ink shadow-card">
          <Truck size={22} />
        </span>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="text-[17px] font-medium">{v.code}</p>
          <p className="truncate text-[12px] text-muted">
            {[v.year, v.make, v.model].filter(Boolean).join(" ") || "—"} · {v.kind || "—"}
          </p>
        </div>
        {v.driver && (
          <span className="flex items-center gap-2 text-[12px] text-ink-2" title={v.driver.name}>
            <Avatar name={v.driver.name} size={30} />
            <span className="hidden max-w-[110px] truncate 2xl:inline">{v.driver.name}</span>
          </span>
        )}
      </div>
      <div className="mt-4 grid grid-cols-3 gap-3 text-[12px]">
        <div>
          <Eyebrow>Fuel</Eyebrow>
          <p className="num mt-1 font-medium">{v.fuel_pct !== null ? `${v.fuel_pct}%` : "—"}</p>
          <FuelBar v={v} />
        </div>
        <div>
          <Eyebrow>Odometer</Eyebrow>
          <p className="num mt-1 font-medium">{fmtInt(v.odometer_mi)} mi</p>
        </div>
        <div className="min-w-0">
          <Eyebrow>Service</Eyebrow>
          <p className={clsx("mt-1 truncate font-medium", URGENCY_CLASS[due.tone])} title={due.text}>
            {due.text}
          </p>
        </div>
      </div>
      <p className="mt-4 flex items-center gap-1.5 truncate text-[12px] text-muted">
        <MapPin size={13} className="shrink-0" />
        {v.current_shipment
          ? `${v.current_shipment.number} · ${v.current_shipment.origin_city} → ${v.current_shipment.destination_city}`
          : v.home_base || "No load"}
        {v.driver ? ` · ${v.driver.name}` : " · no regular driver"}
      </p>
    </Link>
  );
}

function VehicleTable({ items }: { items: Vehicle[] }) {
  return (
    <div className="overflow-x-auto rounded-3xl bg-panel p-2">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="text-left text-[12px] text-muted">
            {["Vehicle", "Status", "Driver", "Fuel", "Odometer", "Service", "Fuel economy · 30 d", "Utilization · 30 d", "Alerts"].map((h) => (
              <th key={h} className="px-3 py-2.5 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {items.map((v) => {
            const st = VEHICLE_STATUS[v.status]!;
            const due = serviceUrgency(v);
            return (
              <tr key={v.id} className="hover:bg-white/60">
                <td className="px-3 py-3">
                  <Link href={`/vehicles/${v.id}`} className="block leading-tight hover:text-brand">
                    <span className="block font-medium">{v.code}</span>
                    <span className="text-[12px] text-muted">{[v.year, v.make, v.model].filter(Boolean).join(" ") || v.kind || "—"}</span>
                  </Link>
                </td>
                <td className="px-3 py-3">
                  <Pill tone={st.tone}>{st.label}</Pill>
                </td>
                <td className="px-3 py-3">{v.driver?.name ?? <span className="text-muted">—</span>}</td>
                <td className="w-28 px-3 py-3">
                  <span className="num">{v.fuel_pct !== null ? `${v.fuel_pct}%` : "—"}</span>
                  <FuelBar v={v} />
                </td>
                <td className="num px-3 py-3">{fmtInt(v.odometer_mi)} mi</td>
                <td className={clsx("px-3 py-3", URGENCY_CLASS[due.tone])}>{due.text}</td>
                <td className="num px-3 py-3">{v.mpg_30d !== null ? `${v.mpg_30d.toFixed(1)} mpg` : "—"}</td>
                <td className="num px-3 py-3">{pctText(v.utilization_30d)}</td>
                <td className="max-w-[260px] truncate px-3 py-3 text-[12px] text-warn" title={v.alerts.join("\n")}>
                  {v.alerts.join(" · ")}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default async function VehiclesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const filter = FILTERS.find((t) => t.key === sp.f)?.key ?? "all";
  const view = sp.view === "table" ? "table" : "cards";
  let data: VehiclePage;
  let me: Me;
  try {
    [data, me] = await Promise.all([
      api.vehicles({
        status: filter === "in_service" || filter === "in_shop" ? filter : undefined,
        service_due: filter === "service_due",
        low_fuel: filter === "low_fuel",
        kind: sp.kind,
      }),
      getMe(),
    ]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Network / Vehicles" title="Vehicles" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const c = data.counts;
  const k = data.kpis;
  const counts: Record<string, number> = {
    all: c.all,
    in_service: c.in_service,
    in_shop: c.in_shop,
    service_due: c.service_due_7d,
    low_fuel: c.low_fuel,
  };
  const items = data.items;

  return (
    <>
      <Topbar
        breadcrumb="Network / Vehicles"
        title="Vehicles"
        actions={
          <>
            <ButtonLink href="/vehicles/service">
              <CalendarClock size={16} /> Service schedule
            </ButtonLink>
            {canOperate(me.role) && (
              <ButtonLink href="/vehicles/new" variant="primary">
                <Plus size={18} /> Add vehicle
              </ButtonLink>
            )}
          </>
        }
      />

      <div className="mb-7 flex gap-6">
        <Kpi label="Vehicles" value={String(c.all)} note={`${c.on_the_road} on the road now`} />
        <Kpi label="In service" value={String(c.in_service)} note={c.all ? `${Math.round((c.in_service / c.all) * 100)}% available` : "—"} />
        <Kpi
          label="In shop"
          value={String(k.in_shop)}
          note={k.avg_shop_days !== null && k.avg_shop_days !== undefined ? `${k.avg_shop_days} days average visit` : `${c.out_of_service} out of service`}
        />
        <Kpi
          label="Fuel economy"
          value={k.mpg_30d !== null ? `${k.mpg_30d.toFixed(1)}` : "—"}
          note={k.mpg_30d !== null ? "mpg · fleet, 30 days" : "no fuel logs yet"}
        />
        <Kpi label="Service due · 7 days" value={String(c.service_due_7d)} note="Due or booked this week" />
        <Kpi
          label="Utilization · 30 days"
          value={pctText(k.utilization_30d)}
          note={k.utilization_30d !== null ? "Days with a load, average" : "no loads yet"}
        />
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        {FILTERS.map((t) => (
          <Chip
            key={t.key}
            to={href(sp, {
              f: t.key,
              kind: t.key === "all" ? undefined : sp.kind,
            })}
            active={filter === t.key && (t.key !== "all" || !sp.kind)}
            label={t.label}
            count={counts[t.key] ?? 0}
          />
        ))}
        {Object.keys(c.kinds ?? {}).length > 0 && <span className="mx-1 h-6 w-px bg-line" />}
        {Object.entries(c.kinds ?? {})
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([kind, n]) => (
            <Chip key={kind} to={href(sp, { kind: sp.kind === kind ? undefined : kind })} active={sp.kind === kind} label={kind} count={n} />
          ))}
      </div>

      <div className="mb-5 flex items-center justify-between">
        <p className="text-[12px] text-muted">
          Sorted by attention: alerts first, then vehicles in the shop
          {items.length !== c.all ? ` · showing ${items.length} of ${c.all}` : ""}
        </p>
        <div className="flex rounded-full border border-line-strong bg-white p-0.5" role="group" aria-label="View">
          {(
            [
              ["cards", "Cards", LayoutGrid],
              ["table", "Table", Rows3],
            ] as const
          ).map(([key, label, Icon]) => (
            <Link
              key={key}
              href={href(sp, { view: key })}
              aria-current={view === key ? "page" : undefined}
              className={clsx(
                "flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px]",
                view === key ? "bg-ink text-white" : "text-ink-2 hover:bg-panel",
              )}
            >
              <Icon size={14} /> {label}
            </Link>
          ))}
        </div>
      </div>

      {items.length === 0 ? (
        <p className="rounded-3xl bg-panel p-10 text-center text-muted">No vehicles here.</p>
      ) : view === "table" ? (
        <VehicleTable items={items} />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {items.map((v) => (
            <VehicleCard key={v.id} v={v} />
          ))}
        </div>
      )}
    </>
  );
}
