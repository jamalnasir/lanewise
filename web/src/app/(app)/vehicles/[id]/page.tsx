import clsx from "clsx";
import { AlertTriangle, Check, Clock, Download, Pencil, XCircle } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Recommendation } from "@/components/dispatch/Recommendation";
import { DocumentsTable, UploadButton } from "@/components/fleet/Documents";
import { CurrentLoadCard } from "@/components/fleet/FleetCards";
import { RemoveButton, VehicleStatusSelect } from "@/components/fleet/FleetControls";
import { DotPill, tdClass, theadRowClass, thClass, trClass } from "@/components/fleet/FleetUI";
import { AddFuelForm, DeleteFuelButton, ReassignDriverButton, ScheduleServiceButton, ServiceActions } from "@/components/fleet/VehicleMaintenance";
import { Topbar } from "@/components/shell/Topbar";
import { TruckArt, VehiclePhoto } from "@/components/tracking/TruckArt";
import { VehiclePhotoEditor } from "@/components/fleet/VehiclePhotoEditor";
import { AgentOrb, Avatar, ButtonLink, buttonClass, CompanyMark, StatusPill } from "@/components/ui";
import { api, ApiError, getMe, type Company, type DocumentsPage, type DriverPage, type Me, type Suggestion, type VehicleDetail } from "@/lib/api";
import { FUEL_TYPES, OWNERSHIP, serviceUrgency, URGENCY_CLASS, VEHICLE_STATUS } from "@/lib/fleet";
import { fmtDateWith, fmtDay, fmtInt } from "@/lib/format";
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
  done: <Check size={15} className="text-ok" />,
  scheduled: <Clock size={15} className="text-warn" />,
  cancelled: <XCircle size={15} className="text-faint" />,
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
  // Fleet-agent suggestions about this vehicle (matched by its code or its page link).
  const agentTips: Suggestion[] = await api
    .suggestions({ agent: "fleet", status: "open", limit: 50 })
    .then((r) => r.items.filter((x) => x.ref === v.code || x.href.includes(v.id)))
    .catch(() => []);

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
      k: "Utilization · 30d",
      v: v.utilization_30d !== null ? `${Math.round(v.utilization_30d * 100)}%` : "—",
      n: v.utilization_30d ? `${Math.round(v.utilization_30d * 30)} of 30 days on a load` : "no loads in 30 days",
    },
    {
      k: "Fuel economy · 30d",
      v: v.mpg_30d !== null ? `${v.mpg_30d.toFixed(1)} mpg` : "—",
      n: v.mpg_30d !== null ? `from ${v.fuel_fills_30d} fills` : v.fuel_fills_30d < 2 ? "needs 2+ fills in 30 days" : "fills need odometer readings",
    },
    {
      k: "Cost per mile",
      v: v.cost_per_mile_30d !== null ? money(v.cost_per_mile_30d, true) : "—",
      n: v.cost_per_mile_30d !== null ? "fuel + service, 30 days" : "needs 2+ odometer readings",
    },
    {
      k: "Next service",
      v: v.next_service_on ? fmtDateWith(v.next_service_on, "UTC", { month: "short", day: "numeric" }) : v.next_service_mi !== null ? `${fmtInt(v.next_service_mi)} mi` : "—",
      n: urgency.text,
      tone: urgency.tone === "bad" || urgency.tone === "warn" ? URGENCY_CLASS[urgency.tone] : undefined,
    },
  ];

  const facts: [string, ReactNode][] = [
    [
      "Assigned driver",
      v.driver ? (
        <Link href={`/drivers/${v.driver.id}`} className="inline-flex items-center gap-2 hover:text-brand">
          <Avatar name={v.driver.name} size={22} /> {v.driver.name}
        </Link>
      ) : (
        <span className="text-muted">No regular driver</span>
      ),
    ],
    [
      "Current load",
      s ? (
        <Link href={`/shipments/${s.id}`} className="hover:text-brand">
          <span className="num">{s.number}</span> · {s.origin_city} → {s.destination_city}
        </Link>
      ) : (
        <span className="text-muted">Not on a load</span>
      ),
    ],
    ["Plate · VIN", [v.plate ? `${v.plate_state ? `${v.plate_state} ` : ""}${v.plate}` : "", v.vin].filter(Boolean).join(" · ") || "—"],
    ["Model year · make", [v.year, [v.make, v.model].filter(Boolean).join(" ")].filter(Boolean).join(" · ") || "—"],
    ["Home base", v.home_base || "—"],
  ];

  const details: [string, string][] = [
    ["Type", v.kind],
    ["Engine", v.engine],
    ["Fuel type", FUEL_TYPES[v.fuel_type] ?? v.fuel_type],
    ["Registration expires", v.registration_expires_on ? day(v.registration_expires_on) : ""],
    ["GVWR", v.gvwr_lb ? `${fmtInt(v.gvwr_lb)} lb` : ""],
    ["Axles", v.axles ? String(v.axles) : ""],
    ["Capacity", v.capacity_pallets ? `${v.capacity_pallets} pallets` : ""],
    ["Ownership", OWNERSHIP[v.ownership] ?? v.ownership],
    ["In service since", v.in_service_on ? day(v.in_service_on) : ""],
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
        breadcrumb={`Vehicles / ${v.code}`}
        title={v.kind ? `${v.kind} · ${v.code}` : v.code}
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
                <ButtonLink href={`/vehicles/${v.id}/edit`}>
                  <Pencil size={16} /> Edit
                </ButtonLink>
                <VehicleStatusSelect vehicleId={v.id} value={v.status} />
                <ScheduleServiceButton vehicleId={v.id} vehicleCode={v.code} shops={shops} hasDriver={!!v.driver} defaultShop={v.home_base} variant="primary" />
              </>
            )}
          </>
        }
      />

      <div className="flex flex-col gap-5 xl:flex-row">
        <div className="flex min-w-0 flex-1 flex-col gap-5">
          <section className="grid gap-5 rounded-3xl bg-panel p-4 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
            <div
              className={clsx(
                "relative flex aspect-[42/26] items-end justify-center overflow-hidden rounded-2xl bg-[linear-gradient(180deg,#f3f2f7_0%,#e4e3ea_100%)]",
                !v.has_photo && "px-8 pb-6",
              )}
            >
              {v.has_photo ? (
                <VehiclePhoto id={v.id} version={v.photo_version} label={v.code} className="absolute inset-0 h-full w-full object-cover" />
              ) : (
                <TruckArt equipment={v.kind} vehicle={v} />
              )}
              {manage && <VehiclePhotoEditor id={v.id} code={v.code} hasPhoto={v.has_photo} />}
            </div>
            <div className="flex min-w-0 flex-col">
              <div className="flex items-center gap-3 pb-2">
                <DotPill tone={st.tone}>{st.label}</DotPill>
                {v.alerts.length > 0 && (
                  <span className="flex min-w-0 items-center gap-1 truncate text-[12px] text-warn" title={v.alerts.join("\n")}>
                    <AlertTriangle size={13} className="shrink-0" /> {v.alerts[0]}
                    {v.alerts.length > 1 && ` +${v.alerts.length - 1}`}
                  </span>
                )}
              </div>
              <dl>
                {facts.map(([k, val]) => (
                  <div key={k} className="flex items-center justify-between gap-4 border-b border-line py-2.5 text-[13px] last:border-0">
                    <dt className="shrink-0 text-[12px] text-muted">{k}</dt>
                    <dd className="min-w-0 truncate text-right">{val}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-auto pt-2 text-[11px] text-faint">{v.has_photo ? "Photo uploaded by your team." : "The picture is an illustration of the vehicle class, not a photo. Upload a photo of this truck to show it instead."}</p>
            </div>
          </section>

          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 2xl:grid-cols-6">
            {tiles.map((t) => (
              <div key={t.k} className="flex min-w-0 flex-col gap-1 rounded-[20px] bg-panel p-4">
                <p className="eyebrow truncate">{t.k}</p>
                <p className={clsx("num truncate text-[24px] leading-7 tracking-[-0.02em]", t.tone)}>{t.v}</p>
                <p className="truncate text-[12px] text-muted" title={t.n}>
                  {t.n}
                </p>
              </div>
            ))}
          </div>

          <CurrentLoadCard s={s} tz={tz} lead={<span className="eyebrow">Current load</span>} extra={s ? (v.driver?.name ?? undefined) : "Not on a load."} />

          <section className="flex flex-col gap-3 rounded-3xl bg-panel p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-medium">Fuel log</h2>
              {v.mpg_30d !== null && <p className="text-[12px] text-muted">{v.mpg_30d.toFixed(1)} mpg over 30 days</p>}
            </div>
            {manage && <AddFuelForm vehicleId={v.id} odometer={v.odometer_mi} />}
            <div className="overflow-hidden rounded-2xl border border-line bg-white">
              <table className="w-full border-collapse text-[13px]">
                <thead>
                  <tr className={theadRowClass}>
                    <th className={thClass}>Date</th>
                    <th className={clsx(thClass, "text-right")}>Gallons</th>
                    <th className={clsx(thClass, "text-right")}>Cost</th>
                    <th className={clsx(thClass, "text-right")}>$/gal</th>
                    <th className={clsx(thClass, "text-right")}>Odometer</th>
                    <th className={thClass}>Location</th>
                    <th className={thClass} />
                  </tr>
                </thead>
                <tbody>
                  {v.fuel_logs.map((f) => (
                    <tr key={f.id} className={trClass}>
                      <td className={tdClass}>{day(f.filled_on)}</td>
                      <td className={clsx(tdClass, "num text-right")}>{f.gallons.toFixed(1)}</td>
                      <td className={clsx(tdClass, "num text-right")}>{f.cost !== null ? money(f.cost, true) : "—"}</td>
                      <td className={clsx(tdClass, "num text-right text-muted")}>{f.cost !== null && f.gallons ? money(f.cost / f.gallons, true) : "—"}</td>
                      <td className={clsx(tdClass, "num text-right")}>{f.odometer_mi !== null ? fmtInt(f.odometer_mi) : "—"}</td>
                      <td className={clsx(tdClass, "truncate text-muted")}>{f.location || "—"}</td>
                      <td className={clsx(tdClass, "w-10 text-right")}>{manage && <DeleteFuelButton vehicleId={v.id} fill={f} />}</td>
                    </tr>
                  ))}
                  {v.fuel_logs.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-6 text-muted">
                        No fills logged yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="flex flex-col rounded-3xl bg-panel px-5 pt-4 pb-2">
            <h2 className="pb-2 text-[15px] font-medium">Recent loads</h2>
            <ul>
              {v.recent_shipments.map((r) => (
                <li key={r.id} className="border-t border-line">
                  <Link href={`/shipments/${r.id}`} className="flex items-center gap-3 py-2.5 hover:text-brand">
                    <CompanyMark name={r.customer_name} size={24} />
                    <span className="min-w-0 flex-1 leading-tight">
                      <span className="block truncate text-[13px] font-medium">
                        {r.customer_name} · {r.origin_city} → {r.destination_city}
                      </span>
                      <span className="text-[12px] text-muted">
                        {r.number} · {fmtDay(r.delivery_window_start, tz)} · {r.driver_name || "no driver"}
                      </span>
                    </span>
                    <StatusPill {...r} />
                  </Link>
                </li>
              ))}
              {v.recent_shipments.length === 0 && <li className="border-t border-line py-6 text-[13px] text-muted">No loads yet.</li>}
            </ul>
          </section>

          <section className="flex flex-col gap-3 rounded-3xl bg-panel p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-medium">Documents</h2>
              {manage && <UploadButton link={{ vehicle_id: v.id }} defaultKind="vehicle_document" size="sm" />}
            </div>
            <DocumentsTable items={docs.items} canManage={manage} compact />
          </section>
        </div>

        <aside className="flex w-full shrink-0 flex-col gap-5 xl:w-[360px]">
          {agentTips.length > 0 ? (
            <section className="flex flex-col gap-3 rounded-3xl bg-brand-50 p-4">
              <p className="flex items-center gap-2 text-[11px] font-medium tracking-[0.055em] text-brand uppercase">
                <AgentOrb size={22} /> Fleet agent · maintenance
              </p>
              {agentTips.slice(0, 2).map((t, i) => (
                <Recommendation key={t.id} s={t} index={i + 1} canAct={manage} />
              ))}
            </section>
          ) : (
            v.alerts.length > 0 && (
              <section className="flex flex-col gap-2 rounded-3xl bg-warn-bg p-4 text-[13px] text-warn">
                {v.alerts.map((a) => (
                  <p key={a} className="flex items-center gap-2">
                    <AlertTriangle size={15} className="shrink-0" /> {a}
                  </p>
                ))}
              </section>
            )
          )}

          <section className="flex flex-col rounded-3xl bg-panel px-5 pt-4 pb-2">
            <div className="flex items-center justify-between pb-2">
              <h2 className="text-[15px] font-medium">Service history</h2>
              <p className="text-[12px] text-muted">
                Lifetime <span className="num">{money(v.lifetime_service_cost)}</span>
              </p>
            </div>
            <ul>
              {v.service_records.map((r) => (
                <li key={r.id} className="flex flex-col gap-2 border-t border-line py-2.5">
                  <div className="flex items-center gap-3">
                    <span className={clsx("flex size-7 shrink-0 items-center justify-center rounded-lg", r.status === "done" ? "bg-ok-bg" : r.status === "scheduled" ? "bg-warn-bg" : "bg-panel-2")}>
                      {SERVICE_ICON[r.status]}
                    </span>
                    <span className="min-w-0 flex-1 leading-tight">
                      <span className={clsx("block truncate text-[13px] font-medium", r.status === "cancelled" && "text-muted line-through")}>{r.title}</span>
                      <span className="block truncate text-[12px] text-muted">
                        {r.status === "done"
                          ? [r.cost !== null ? money(r.cost) : null, r.odometer_mi !== null ? `${fmtInt(r.odometer_mi)} mi` : null, r.shop || null].filter(Boolean).join(" · ")
                          : `${r.status === "scheduled" ? "Scheduled" : "Cancelled"}${r.shop ? ` · ${r.shop}` : ""}`}
                        {r.extra_items.length > 0 && ` · also ${r.extra_items.join(", ").toLowerCase()}`}
                      </span>
                    </span>
                    <span className="num shrink-0 text-[12px] text-muted">
                      {r.status === "done" && r.completed_on ? fmtDateWith(r.completed_on, "UTC", { month: "short", day: "numeric" }) : fmtDay(r.scheduled_for, tz)}
                    </span>
                  </div>
                  {manage && r.status === "scheduled" && (
                    <div className="pl-10">
                      <ServiceActions vehicleId={v.id} recordId={r.id} title={r.title} odometer={v.odometer_mi} />
                    </div>
                  )}
                </li>
              ))}
              {v.service_records.length === 0 && <li className="border-t border-line py-6 text-[13px] text-muted">No service recorded yet.</li>}
            </ul>
          </section>

          <section className="flex flex-col rounded-3xl bg-panel px-5 pt-4 pb-2">
            <p className="eyebrow">Details</p>
            <dl className="mt-1">
              {details.map(([k, val]) => (
                <div key={k} className="flex items-center justify-between gap-3 border-b border-line py-2.5 last:border-0">
                  <dt className="shrink-0 text-[12px] text-muted">{k}</dt>
                  <dd className="truncate text-right text-[13px]" title={val || undefined}>
                    {val || "—"}
                  </dd>
                </div>
              ))}
            </dl>
            {v.notes && <p className="mb-3 rounded-xl bg-white px-3 py-2 text-[12px] text-ink-2">{v.notes}</p>}
          </section>
          {manage && <RemoveButton kind="vehicle" id={v.id} name={v.code} />}
        </aside>
      </div>
    </>
  );
}
