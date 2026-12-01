import clsx from "clsx";
import { AlertTriangle, CheckCircle2, Clock, Download, Pencil, Truck, XCircle } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DocumentsTable, UploadButton } from "@/components/fleet/Documents";
import { RemoveButton, VehicleStatusSelect } from "@/components/fleet/FleetControls";
import { AddFuelForm, DeleteFuelButton, ReassignDriverButton, ScheduleServiceButton, ServiceActions } from "@/components/fleet/VehicleMaintenance";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar, ButtonLink, buttonClass, Eyebrow, Panel, Pill, StatusPill } from "@/components/ui";
import { api, ApiError, getMe, type Company, type DocumentsPage, type DriverPage, type Me, type VehicleDetail } from "@/lib/api";
import { FUEL_TYPES, OWNERSHIP, serviceUrgency, URGENCY_CLASS, VEHICLE_STATUS } from "@/lib/fleet";
import { fmtDateWith, fmtDay, fmtInt, fmtTime } from "@/lib/format";
import { canOperate } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  try {
    return { title: (await api.vehicle((await params).id)).code };
  } catch {
    return { title: "Vehicle" };
  }
}

const day = (d: string | null | undefined) => (d ? fmtDateWith(d, "UTC", { month: "short", day: "numeric", year: "numeric" }) : "—");
const money = (n: number, cents = false) =>
  n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: cents ? 2 : 0,
  });

const SERVICE_ICON = {
  done: <CheckCircle2 size={17} className="text-ok" />,
  scheduled: <Clock size={17} className="text-brand" />,
  cancelled: <XCircle size={17} className="text-faint" />,
};

export default async function VehiclePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const tz = await getTimeZone();
  let v: VehicleDetail;
  let me: Me;
  let docs: DocumentsPage;
  let company: Company | null;
  let drivers: DriverPage | null;
  try {
    [v, me, docs, company, drivers] = await Promise.all([
      api.vehicle(id),
      getMe(),
      api.documents({ vehicle_id: id }),
      api.company().catch(() => null),
      api.drivers().catch(() => null),
    ]);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 422)) notFound();
    return (
      <>
        <Topbar breadcrumb="Vehicles" title="Vehicle" back="/vehicles" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const st = VEHICLE_STATUS[v.status]!;
  const manage = canOperate(me.role);
  const s = v.current_shipment;
  const urgency = serviceUrgency(v);
  const shops = (company?.locations ?? []).map((l) => l.name);
  const vehicleCodes = new Map<string, string>();
  for (const d of drivers?.items ?? []) if (d.vehicle) vehicleCodes.set(d.id, d.vehicle.code);

  const tiles: { k: string; v: string; n: string; tone?: string }[] = [
    {
      k: "Odometer",
      v: v.odometer_mi ? `${fmtInt(v.odometer_mi)} mi` : "—",
      n: v.odometer_mi ? "last reported" : "no reading yet",
    },
    {
      k: "Fuel",
      v: v.fuel_pct !== null ? `${v.fuel_pct}%` : "—",
      n: v.fuel_pct !== null ? "last reported" : "not reported",
      tone: v.low_fuel ? "text-warn" : undefined,
    },
    {
      k: "Utilization · 30 d",
      v: v.utilization_30d !== null ? `${Math.round(v.utilization_30d * 100)}%` : "—",
      n: v.utilization_30d ? `${Math.round(v.utilization_30d * 30)} of 30 days on a load` : "no loads in 30 days",
    },
    {
      k: "Fuel economy · 30 d",
      v: v.mpg_30d !== null ? `${v.mpg_30d.toFixed(1)} mpg` : "—",
      n: v.mpg_30d !== null ? `from ${v.fuel_fills_30d} fills` : v.fuel_fills_30d < 2 ? "needs 2+ fills in 30 days" : "fills need odometer readings",
    },
    {
      k: "Cost per mile · 30 d",
      v: v.cost_per_mile_30d !== null ? money(v.cost_per_mile_30d, true) : "—",
      n: v.cost_per_mile_30d !== null ? "fuel + completed service" : "needs 2+ odometer readings",
    },
    {
      k: "Next service",
      v: v.next_service_on ? day(v.next_service_on) : v.next_service_mi !== null ? `${fmtInt(v.next_service_mi)} mi` : "—",
      n: urgency.text,
      tone: urgency.tone === "bad" || urgency.tone === "warn" ? URGENCY_CLASS[urgency.tone] : undefined,
    },
  ];

  const details: [string, string][] = [
    ["Type", v.kind],
    ["Make / model", [v.make, v.model].filter(Boolean).join(" ")],
    ["Year", v.year ? String(v.year) : ""],
    ["Engine", v.engine],
    ["Fuel type", FUEL_TYPES[v.fuel_type] ?? v.fuel_type],
    ["Plate", v.plate ? `${v.plate}${v.plate_state ? ` · ${v.plate_state}` : ""}` : ""],
    ["Registration expires", v.registration_expires_on ? day(v.registration_expires_on) : ""],
    ["VIN", v.vin],
    ["GVWR", v.gvwr_lb ? `${fmtInt(v.gvwr_lb)} lb` : ""],
    ["Axles", v.axles ? String(v.axles) : ""],
    ["Capacity", v.capacity_pallets ? `${v.capacity_pallets} pallets` : ""],
    ["Ownership", OWNERSHIP[v.ownership] ?? v.ownership],
    ["In service since", v.in_service_on ? day(v.in_service_on) : ""],
    ["Home terminal", v.home_base],
    ["Trailer", v.trailer],
    ["ELD device", v.eld_device],
    ["PM interval", v.pm_interval_mi ? `${fmtInt(v.pm_interval_mi)} mi` : ""],
    ["DOT inspection due", v.inspection_due_on ? day(v.inspection_due_on) : ""],
    ["Insurance", v.insurance_policy],
    ["Insurance expires", v.insurance_expires_on ? day(v.insurance_expires_on) : ""],
    ["Toll tag", v.toll_tag],
  ];

  return (
    <>
      <Topbar
        back="/vehicles"
        leading={
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-panel">
            <Truck size={26} />
          </span>
        }
        breadcrumb={`Vehicles / ${[v.year, v.make, v.model].filter(Boolean).join(" ") || "Vehicle"}`}
        title={v.code}
        titleAddon={<Pill tone={st.tone}>{st.label}</Pill>}
        actions={
          <>
            <a href={`/api/vehicles/${v.id}/report`} className={buttonClass("outline")} download>
              <Download size={16} /> Vehicle report
            </a>
            {manage && (
              <>
                <ReassignDriverButton
                  vehicleId={v.id}
                  current={v.driver?.id ?? null}
                  drivers={(drivers?.items ?? []).map((d) => ({
                    id: d.id,
                    name: d.name,
                    code: d.code,
                    vehicle: d.vehicle && d.vehicle.id !== v.id ? d.vehicle.code : null,
                  }))}
                />
                <ScheduleServiceButton vehicleId={v.id} vehicleCode={v.code} shops={shops} hasDriver={!!v.driver} defaultShop={v.home_base} />
                <ButtonLink href={`/vehicles/${v.id}/edit`}>
                  <Pencil size={16} /> Edit
                </ButtonLink>
                <VehicleStatusSelect vehicleId={v.id} value={v.status} />
              </>
            )}
          </>
        }
      />

      <div className="grid grid-cols-[1fr_360px] gap-5">
        <div className="min-w-0 space-y-5">
          <div className="grid grid-cols-3 gap-4 2xl:grid-cols-6">
            {tiles.map((t) => (
              <div key={t.k} className="rounded-2xl bg-white p-4 shadow-card">
                <Eyebrow>{t.k}</Eyebrow>
                <p className={clsx("num mt-1 text-[22px] tracking-[-0.02em]", t.tone)}>{t.v}</p>
                <p className="truncate text-[12.5px] text-muted">{t.n}</p>
              </div>
            ))}
          </div>

          <Panel className="p-6">
            <Eyebrow>Current load</Eyebrow>
            {s ? (
              <Link href={`/shipments/${s.id}`} className="mt-2 flex items-center justify-between gap-4 hover:text-brand">
                <span>
                  <span className="flex items-center gap-3 text-[19px]">
                    {s.origin_city} → {s.destination_city}
                    <StatusPill status={s.status} risk_level={s.risk_level} delay_minutes={s.delay_minutes} />
                  </span>
                  <span className="font-mono text-[13px] text-muted">{s.number}</span>
                </span>
                <span className="text-right">
                  <span className="eyebrow block">ETA</span>
                  <span className="num text-[22px]">{fmtTime(s.eta, tz)}</span>
                </span>
              </Link>
            ) : (
              <p className="mt-2 text-[14px] text-muted">Not on a load.</p>
            )}
          </Panel>

          <Panel className="p-6">
            <div className="flex items-center justify-between">
              <p className="text-[18px] font-medium">Service history</p>
              <p className="text-[13.5px] text-muted">
                Lifetime cost <span className="num font-medium text-ink">{money(v.lifetime_service_cost)}</span>
              </p>
            </div>
            <ul className="mt-2 divide-y divide-line">
              {v.service_records.map((r) => (
                <li key={r.id} className="flex items-center gap-3 py-3">
                  {SERVICE_ICON[r.status]}
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className={clsx("block font-medium", r.status === "cancelled" && "text-muted line-through")}>
                      {r.title}
                      {r.shop && <span className="font-normal text-muted"> · {r.shop}</span>}
                    </span>
                    <span className="text-[12.5px] text-muted">
                      {r.status === "done"
                        ? [
                            r.cost !== null ? money(r.cost) : null,
                            r.odometer_mi !== null ? `${fmtInt(r.odometer_mi)} mi` : null,
                            r.completed_on ? day(r.completed_on) : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")
                        : `${r.status === "scheduled" ? "Booked for" : "Was booked for"} ${fmtDay(r.scheduled_for, tz)} · ${fmtTime(r.scheduled_for, tz)}`}
                      {r.extra_items.length > 0 && ` · also ${r.extra_items.join(", ").toLowerCase()}`}
                    </span>
                  </span>
                  {manage && r.status === "scheduled" && <ServiceActions vehicleId={v.id} recordId={r.id} title={r.title} odometer={v.odometer_mi} />}
                </li>
              ))}
              {v.service_records.length === 0 && <li className="py-6 text-[14px] text-muted">No service recorded yet.</li>}
            </ul>
          </Panel>

          <Panel className="p-6">
            <div className="mb-3 flex items-center justify-between">
              <p className="text-[18px] font-medium">Fuel log</p>
              {v.mpg_30d !== null && <p className="text-[13.5px] text-muted">{v.mpg_30d.toFixed(1)} mpg over 30 days</p>}
            </div>
            {manage && <AddFuelForm vehicleId={v.id} odometer={v.odometer_mi} />}
            <table className="mt-3 w-full text-[14px]">
              <thead>
                <tr className="text-left text-[12.5px] text-muted">
                  <th className="py-2 font-medium">Date</th>
                  <th className="py-2 text-right font-medium">Gallons</th>
                  <th className="py-2 text-right font-medium">Cost</th>
                  <th className="py-2 text-right font-medium">$/gal</th>
                  <th className="py-2 text-right font-medium">Odometer</th>
                  <th className="py-2 pl-4 font-medium">Location</th>
                  <th />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {v.fuel_logs.map((f) => (
                  <tr key={f.id}>
                    <td className="py-2.5">{day(f.filled_on)}</td>
                    <td className="num py-2.5 text-right">{f.gallons.toFixed(1)}</td>
                    <td className="num py-2.5 text-right">{f.cost !== null ? money(f.cost, true) : "—"}</td>
                    <td className="num py-2.5 text-right text-muted">{f.cost !== null && f.gallons ? money(f.cost / f.gallons, true) : "—"}</td>
                    <td className="num py-2.5 text-right">{f.odometer_mi !== null ? fmtInt(f.odometer_mi) : "—"}</td>
                    <td className="truncate py-2.5 pl-4 text-muted">{f.location || "—"}</td>
                    <td className="w-8 py-2.5 text-right">{manage && <DeleteFuelButton vehicleId={v.id} fill={f} />}</td>
                  </tr>
                ))}
                {v.fuel_logs.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-6 text-muted">
                      No fills logged yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </Panel>

          <Panel className="p-6">
            <p className="text-[18px] font-medium">Recent loads</p>
            <ul className="mt-2 divide-y divide-line">
              {v.recent_shipments.map((r) => (
                <li key={r.id}>
                  <Link href={`/shipments/${r.id}`} className="flex items-center gap-4 py-3 hover:bg-white/60">
                    <span className="min-w-0 flex-1 leading-tight">
                      <span className="block font-medium">
                        {r.origin_city} → {r.destination_city} · {r.driver_name || "no driver"}
                      </span>
                      <span className="font-mono text-[12.5px] text-muted">
                        {r.number} · {fmtDay(r.delivery_window_start, tz)}
                      </span>
                    </span>
                    <StatusPill {...r} />
                  </Link>
                </li>
              ))}
              {v.recent_shipments.length === 0 && <li className="py-6 text-[14px] text-muted">No loads yet.</li>}
            </ul>
          </Panel>

          <Panel className="p-6">
            <div className="mb-3 flex items-center justify-between">
              <p className="text-[18px] font-medium">Documents</p>
              {manage && <UploadButton link={{ vehicle_id: v.id }} defaultKind="vehicle_document" size="sm" />}
            </div>
            <DocumentsTable items={docs.items} canManage={manage} compact />
          </Panel>
        </div>

        <aside className="space-y-5">
          {v.alerts.length > 0 && (
            <div className="rounded-2xl bg-warn-bg p-4 text-[14px] text-warn">
              {v.alerts.map((a) => (
                <p key={a} className="flex items-center gap-2">
                  <AlertTriangle size={15} /> {a}
                </p>
              ))}
            </div>
          )}
          <Panel className="p-5">
            <Eyebrow>Driver</Eyebrow>
            {v.driver ? (
              <Link href={`/drivers/${v.driver.id}`} className="mt-2 flex items-center gap-3 hover:text-brand">
                <Avatar name={v.driver.name} size={38} />
                <span className="leading-tight">
                  <span className="block font-medium">{v.driver.name}</span>
                  <span className="font-mono text-[12.5px] text-muted">{v.driver.code}</span>
                </span>
              </Link>
            ) : (
              <p className="mt-2 text-[14px] text-muted">
                No regular driver.
                {manage ? " Use Reassign driver to set one." : ""}
              </p>
            )}
          </Panel>
          <Panel className="p-5">
            <Eyebrow>Details</Eyebrow>
            <dl className="mt-3 space-y-2.5 text-[14px]">
              {details.map(([k, val]) => (
                <div key={k} className="flex justify-between gap-3">
                  <dt className="shrink-0 text-muted">{k}</dt>
                  <dd className="truncate text-right font-medium">{val || "—"}</dd>
                </div>
              ))}
            </dl>
            {v.notes && <p className="mt-3 rounded-xl bg-white px-3 py-2 text-[13.5px] text-ink-2">{v.notes}</p>}
          </Panel>
          {manage && <RemoveButton kind="vehicle" id={v.id} name={v.code} />}
        </aside>
      </div>
    </>
  );
}
