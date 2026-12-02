import clsx from "clsx";
import { Plus, Wrench } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { FleetAgentPanel } from "@/components/fleet/FleetAgentPanel";
import { VehicleCard } from "@/components/fleet/FleetCards";
import { Chip, ChipMenu, DotPill, KpiBadge, KpiRow, Meter, Segmented, TableFrame, tdClass, theadRowClass, thClass, trClass } from "@/components/fleet/FleetUI";
import { SearchBox, Topbar } from "@/components/shell/Topbar";
import { Avatar, ButtonLink, driverPhoto } from "@/components/ui";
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

const pctText = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `${Math.round(n * 100)}%`);

const fuelTone = (v: Vehicle) => (v.fuel_pct === null ? "ink" : v.fuel_pct < 20 ? "bad" : v.low_fuel ? "warn" : "ok");

function VehicleTable({ items }: { items: Vehicle[] }) {
  return (
    <TableFrame>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1080px] border-collapse text-[13px]">
          <thead>
            <tr className={theadRowClass}>
              {["Vehicle", "Status", "Driver", "Fuel", "Odometer", "Service", "MPG · 30 d", "Utilization", "Alerts"].map((h) => (
                <th key={h} className={thClass}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map((v) => {
              const st = VEHICLE_STATUS[v.status]!;
              const due = serviceUrgency(v);
              return (
                <tr key={v.id} className={clsx(trClass, "h-15")}>
                  <td className={tdClass}>
                    <Link href={`/vehicles/${v.id}`} className="block leading-tight hover:text-brand">
                      <span className="block font-medium">{v.code}</span>
                      <span className="text-[12px] text-muted">{[v.year, v.make, v.model].filter(Boolean).join(" ") || v.kind || "—"}</span>
                    </Link>
                  </td>
                  <td className={tdClass}>
                    <DotPill tone={st.tone}>{st.label}</DotPill>
                  </td>
                  <td className={tdClass}>
                    {v.driver ? (
                      <Link href={`/drivers/${v.driver.id}`} className="flex items-center gap-2 hover:text-brand">
                        <Avatar name={v.driver.name} size={24} src={driverPhoto(v.driver)} />
                        <span className="truncate">{v.driver.name}</span>
                      </Link>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                  <td className={clsx(tdClass, "w-28")}>
                    <span className="flex flex-col gap-2">
                      <span className="num">{v.fuel_pct !== null ? `${v.fuel_pct}%` : "—"}</span>
                      <Meter value={(v.fuel_pct ?? 0) / 100} tone={fuelTone(v)} className="!w-20" />
                    </span>
                  </td>
                  <td className={clsx(tdClass, "num whitespace-nowrap")}>{fmtInt(v.odometer_mi)} mi</td>
                  <td className={clsx(tdClass, "whitespace-nowrap", URGENCY_CLASS[due.tone])} title={due.text}>
                    {due.text.split(" · ")[0]}
                  </td>
                  <td className={clsx(tdClass, "num whitespace-nowrap")}>{v.mpg_30d !== null ? `${v.mpg_30d.toFixed(1)} mpg` : "—"}</td>
                  <td className={clsx(tdClass, "num")}>{pctText(v.utilization_30d)}</td>
                  <td className={clsx(tdClass, "max-w-[260px] truncate text-[12px] text-warn")} title={v.alerts.join("\n")}>
                    {v.alerts.join(" · ")}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="border-t border-line bg-panel px-5 py-3 text-[12px] text-muted">
        Showing <span className="num font-medium text-ink">{items.length}</span> vehicle{items.length === 1 ? "" : "s"}
      </div>
    </TableFrame>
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

  const needsCheck = items.filter((v) => v.alerts.length > 0).length;

  return (
    <>
      <Topbar
        breadcrumb="Network / Vehicles"
        title="Vehicles"
        actions={
          <>
            <SearchBox />
            <Segmented
              label="View"
              options={[
                { key: "cards", label: "Cards", href: href(sp, { view: "cards" }), active: view === "cards" },
                { key: "table", label: "Table", href: href(sp, { view: "table" }), active: view === "table" },
              ]}
            />
            <ButtonLink href="/vehicles/service">
              <Wrench size={16} /> Service schedule
            </ButtonLink>
            {canOperate(me.role) && (
              <ButtonLink href="/vehicles/new" variant="primary">
                <Plus size={18} /> Add vehicle
              </ButtonLink>
            )}
          </>
        }
      />

      <KpiRow
        items={[
          { label: "Vehicles", value: String(c.all), note: `${c.on_the_road} on the road now` },
          {
            label: "In service",
            value: String(c.in_service),
            badge: c.all ? <KpiBadge>{Math.round((c.in_service / c.all) * 100)}%</KpiBadge> : undefined,
            note: "available now",
          },
          {
            label: "In shop",
            value: String(k.in_shop),
            badge: c.out_of_service ? <KpiBadge tone="bad">{c.out_of_service} out of service</KpiBadge> : undefined,
            note: k.avg_shop_days !== null && k.avg_shop_days !== undefined ? `avg ${k.avg_shop_days} days` : "no shop visits yet",
          },
          {
            label: "Fuel economy",
            value: k.mpg_30d !== null ? `${k.mpg_30d.toFixed(1)} mpg` : "—",
            note: k.mpg_30d !== null ? "30-day fleet avg" : "no fuel logs yet",
          },
          {
            label: "Service due · 7d",
            value: String(c.service_due_7d),
            badge: c.service_due_7d ? <KpiBadge tone="neutral">Due or booked</KpiBadge> : undefined,
            note: "this week",
          },
          {
            label: "Utilization",
            value: pctText(k.utilization_30d),
            note: k.utilization_30d !== null ? "30-day average" : "no loads yet",
          },
        ]}
      />

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            {FILTERS.map((t) => (
              <Chip
                key={t.key}
                href={href(sp, { f: t.key, kind: t.key === "all" ? undefined : sp.kind })}
                active={filter === t.key && (t.key !== "all" || !sp.kind)}
                label={t.label}
                count={counts[t.key] ?? 0}
              />
            ))}
            {Object.keys(c.kinds ?? {}).length > 0 && (
              <ChipMenu
                label="Type"
                value={sp.kind}
                options={[
                  { label: "Any type", href: href(sp, { kind: undefined }), active: !sp.kind },
                  ...Object.entries(c.kinds ?? {})
                    .sort(([a], [b]) => a.localeCompare(b))
                    .map(([kind, n]) => ({ label: kind, href: href(sp, { kind }), active: sp.kind === kind, count: n })),
                ]}
              />
            )}
            <p className="ml-auto text-[12px] text-muted">
              Sorted by attention needed{needsCheck ? ` · ${needsCheck} with alerts` : ""}
              {items.length !== c.all ? ` · ${items.length} of ${c.all}` : ""}
            </p>
          </div>

          {items.length === 0 ? (
            <p className="rounded-3xl bg-panel p-10 text-center text-muted">No vehicles here.</p>
          ) : view === "table" ? (
            <VehicleTable items={items} />
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">
              {items.map((v) => (
                <VehicleCard
                  key={v.id}
                  v={v}
                  canManage={canOperate(me.role)}
                  driverSlot={
                    v.driver ? (
                      <Link href={`/drivers/${v.driver.id}`} title={v.driver.name} className="relative z-[2] shrink-0 rounded-full ring-2 ring-white hover:ring-brand-200">
                        <Avatar name={v.driver.name} size={32} src={driverPhoto(v.driver)} />
                      </Link>
                    ) : (
                      <span className="shrink-0 text-[12px] text-muted">No driver</span>
                    )
                  }
                />
              ))}
            </div>
          )}
        </div>
        <aside className="min-w-0">
          <FleetAgentPanel canAct={canOperate(me.role)} />
        </aside>
      </div>
    </>
  );
}
