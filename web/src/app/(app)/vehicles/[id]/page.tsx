import clsx from "clsx";
import { AlertTriangle, Truck } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DocumentsTable, UploadButton } from "@/components/fleet/Documents";
import { RemoveButton, VehicleStatusSelect } from "@/components/fleet/FleetControls";
import { VehicleFormButton } from "@/components/fleet/VehicleForm";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar, Eyebrow, Panel, Pill, StatusPill } from "@/components/ui";
import { api, ApiError, getMe, type DocumentsPage, type Me, type VehicleDetail } from "@/lib/api";
import { VEHICLE_STATUS } from "@/lib/fleet";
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

export default async function VehiclePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const tz = await getTimeZone();
  let v: VehicleDetail;
  let me: Me;
  let docs: DocumentsPage;
  try {
    [v, me, docs] = await Promise.all([api.vehicle(id), getMe(), api.documents({ vehicle_id: id })]);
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
  const serviceLeft = v.next_service_mi !== null ? v.next_service_mi - v.odometer_mi : null;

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
          manage ? (
            <>
              <VehicleStatusSelect vehicleId={v.id} value={v.status} />
              <VehicleFormButton vehicle={v} />
            </>
          ) : undefined
        }
      />

      <div className="grid grid-cols-[1fr_360px] gap-5">
        <div className="min-w-0 space-y-5">
          <div className="grid grid-cols-4 gap-4">
            {[
              { k: "Fuel", v: v.fuel_pct !== null ? `${v.fuel_pct}%` : "—", n: "last reported", warn: (v.fuel_pct ?? 100) < 20 },
              { k: "Odometer", v: `${fmtInt(v.odometer_mi)} mi`, n: "last reported", warn: false },
              { k: "Next service", v: day(v.next_service_on), n: serviceLeft !== null ? `or in ${fmtInt(Math.max(serviceLeft, 0))} mi` : "—", warn: v.alerts.some((a) => a.startsWith("Service")) },
              { k: "Deliveries · 30 days", v: String(v.deliveries_30d), n: "completed", warn: false },
            ].map((t) => (
              <div key={t.k} className="rounded-2xl bg-white p-4 shadow-card">
                <Eyebrow>{t.k}</Eyebrow>
                <p className={clsx("num mt-1 text-[22px] tracking-[-0.02em]", t.warn && "text-warn")}>{t.v}</p>
                <p className="text-[12.5px] text-muted">{t.n}</p>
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
              <p className="mt-2 text-[14px] text-muted">No regular driver. Set one on the driver&apos;s page.</p>
            )}
          </Panel>
          <Panel className="p-5">
            <Eyebrow>Details</Eyebrow>
            <dl className="mt-3 space-y-2.5 text-[14px]">
              {[
                ["Type", v.kind],
                ["Make / model", [v.make, v.model].filter(Boolean).join(" ")],
                ["Year", v.year ? String(v.year) : ""],
                ["Plate", v.plate],
                ["VIN", v.vin],
                ["Capacity", v.capacity_pallets ? `${v.capacity_pallets} pallets` : ""],
                ["Home base", v.home_base],
              ].map(([k, val]) => (
                <div key={k} className="flex justify-between gap-3">
                  <dt className="text-muted">{k}</dt>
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
