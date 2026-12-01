import clsx from "clsx";
import { MapPin, Package, Truck, Warehouse } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ApiErrorState } from "@/components/ApiErrorState";
import { AssignmentEditor } from "@/components/fleet/FleetControls";
import { Topbar } from "@/components/shell/Topbar";
import { CompanyMark, Eyebrow, Panel, StatusPill } from "@/components/ui";
import { api, ApiError, getMe, type DriverPage, type Me, type Shipment, type ShipmentCustoms, type ShipmentReturns, type VehiclePage } from "@/lib/api";
import { fmtDay, fmtInt, fmtTime, fmtWindow } from "@/lib/format";
import { canOperate } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

import { CustomsPanel } from "./CustomsPanel";
import { LabelPanel } from "./LabelPanel";
import { ReturnsPanel } from "./ReturnsPanel";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    return { title: (await api.shipment(id)).number };
  } catch {
    return { title: "Shipment" };
  }
}

async function Stop({
  kind,
  name,
  lines,
  windowStart,
  windowEnd,
}: {
  kind: "Pickup" | "Delivery";
  name: string;
  lines: string[];
  windowStart: string;
  windowEnd: string;
}) {
  const tz = await getTimeZone();
  const Icon = kind === "Pickup" ? Warehouse : MapPin;
  return (
    <div className="rounded-2xl bg-white p-4 shadow-card">
      <p className="eyebrow flex items-center gap-2">
        <Icon size={14} /> {kind}
      </p>
      <p className="mt-2 text-[15.5px] font-medium">{name}</p>
      {lines.filter(Boolean).map((l) => (
        <p key={l} className="text-[14px] text-ink-2">
          {l}
        </p>
      ))}
      <p className="num mt-2 text-[13px] text-muted">
        {fmtDay(windowStart, tz)} · {fmtWindow(windowStart, windowEnd, tz)}
      </p>
    </div>
  );
}

export default async function ShipmentPage({ params }: { params: Promise<{ id: string }> }) {
  const tz = await getTimeZone();
  const { id } = await params;
  let s: Shipment;
  let me: Me;
  let customs: ShipmentCustoms;
  let returns: ShipmentReturns;
  let drivers: DriverPage;
  let vehicles: VehiclePage;
  try {
    [s, me, customs, returns, drivers, vehicles] = await Promise.all([
      api.shipment(id),
      getMe(),
      api.shipmentCustoms(id),
      api.shipmentReturns(id),
      api.drivers(),
      api.vehicles(),
    ]);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 422)) notFound();
    return (
      <>
        <Topbar breadcrumb="Shipments" title="Shipment" back="/shipments" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const dims = s.length_in && s.width_in && s.height_in ? `${Number(s.length_in)} × ${Number(s.width_in)} × ${Number(s.height_in)} in` : "Not set";
  const events = [...s.events].reverse();

  return (
    <>
      <Topbar
        back="/shipments"
        breadcrumb={`Shipments / ${s.customer_name}`}
        title={<span className="font-mono tracking-[-0.04em]">{s.number}</span>}
        titleAddon={<StatusPill {...s} />}
      />

      <div className="grid grid-cols-[1fr_420px] gap-5">
        <div className="min-w-0 space-y-5">
          <Panel className="p-6">
            <div className="mb-4 flex items-center gap-3">
              <CompanyMark name={s.customer_name} size={36} />
              <div className="flex-1 leading-tight">
                <p className="text-[16px] font-medium">{s.customer_name}</p>
                <p className="text-[13px] text-muted">
                  {s.customer_reference ? `Ref ${s.customer_reference} · ` : ""}
                  {s.distance_mi ? `${s.distance_mi} mi` : ""}
                  {s.route_label ? ` · ${s.route_label}` : ""}
                </p>
              </div>
              {s.eta && (
                <div className="text-right leading-tight">
                  <p className="eyebrow">ETA</p>
                  <p className="num text-[20px]">{fmtTime(s.eta, tz)}</p>
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Stop
                kind="Pickup"
                name={s.origin_name}
                lines={[s.origin_line1, `${s.origin_city}, ${s.origin_region} ${s.origin_postal_code}`.trim(), s.origin_phone]}
                windowStart={s.pickup_window_start}
                windowEnd={s.pickup_window_end}
              />
              <Stop
                kind="Delivery"
                name={s.destination_name}
                lines={[
                  s.destination_contact,
                  s.destination_line1,
                  `${s.destination_city}, ${s.destination_region} ${s.destination_postal_code}`.trim() +
                    (s.destination_country !== "US" ? ` · ${s.destination_country}` : ""),
                  s.destination_phone,
                ]}
                windowStart={s.delivery_window_start}
                windowEnd={s.delivery_window_end}
              />
            </div>
            <div className="mt-3 grid grid-cols-4 gap-3">
              {[
                { k: "Weight", v: `${fmtInt(s.weight_lb)} lb` },
                { k: "Dimensions", v: dims },
                { k: "Pallets", v: String(s.pallets) },
                { k: "Commodity", v: s.commodity || "—" },
              ].map((t) => (
                <div key={t.k} className="rounded-2xl bg-white px-4 py-3 shadow-card">
                  <Eyebrow>{t.k}</Eyebrow>
                  <p className="mt-1 truncate text-[14.5px] font-medium">{t.v}</p>
                </div>
              ))}
            </div>
          </Panel>

          {customs.required && (
            <CustomsPanel
              key={customs.declaration ? `${customs.declaration.invoice_number}-${customs.locked}` : "new"}
              shipmentId={s.id}
              shipmentNumber={s.number}
              shipmentWeightLb={s.weight_lb}
              destinationCountry={s.destination_country}
              data={customs}
              canEdit={canOperate(me.role)}
            />
          )}

          <Panel className="p-6">
            <p className="text-[17px] font-medium">Tracking timeline</p>
            <ol className="relative mt-4 space-y-4 pl-7">
              <span className="absolute top-2 bottom-2 left-[7px] w-px bg-line-strong" aria-hidden />
              {events.map((e, i) => (
                <li key={e.id} className="relative">
                  <span
                    className={clsx(
                      "absolute top-1.5 -left-7 h-[15px] w-[15px] rounded-full border-[3px]",
                      i === 0 ? "border-brand bg-white" : "border-ink bg-ink",
                    )}
                    aria-hidden
                  />
                  <p className="text-[14.5px] font-medium">{e.description}</p>
                  <p className="num text-[13px] text-muted">
                    {fmtDay(e.occurred_at, tz)} · {fmtTime(e.occurred_at, tz)}
                    {e.location ? ` · ${e.location}` : ""}
                  </p>
                </li>
              ))}
              {events.length === 0 && <li className="text-[14px] text-muted">No events yet.</li>}
            </ol>
          </Panel>
        </div>

        <aside className="space-y-5">
          <Panel className="p-6">
            <p className="flex items-center gap-2 text-[15px] font-medium">
              <Truck size={16} /> Driver and vehicle
            </p>
            {canOperate(me.role) && !["delivered", "cancelled"].includes(s.status) ? (
              <div className="mt-3">
                <AssignmentEditor
                  key={`${s.driver_id}-${s.vehicle_id}`}
                  shipmentId={s.id}
                  driverId={s.driver_id ?? null}
                  vehicleId={s.vehicle_id ?? null}
                  drivers={drivers.items.filter((d) => !d.onboarding).map((d) => ({ id: d.id, name: d.name, status: d.status, vehicle_id: d.vehicle?.id ?? null }))}
                  vehicles={vehicles.items.map((v) => ({ id: v.id, label: v.kind ? `${v.code} · ${v.kind}` : v.code, available: v.status === "in_service" }))}
                />
              </div>
            ) : (
              <p className="mt-2 text-[14px]">
                {s.driver_id ? (
                  <Link href={`/drivers/${s.driver_id}`} className="font-medium hover:text-brand">
                    {s.driver_name}
                  </Link>
                ) : (
                  s.driver_name || "No driver"
                )}
                {s.vehicle_label && <span className="text-muted"> · {s.vehicle_label}</span>}
              </p>
            )}
          </Panel>
          <LabelPanel
            shipment={s}
            canBuy={canOperate(me.role)}
            customs={{ required: customs.required, declared: !!customs.declaration }}
          />
          <ReturnsPanel shipmentId={s.id} data={returns} canManage={canOperate(me.role)} />
          <Panel className="p-6">
            <p className="flex items-center gap-2 text-[15px] font-medium">
              <Package size={16} /> Handling
            </p>
            <p className="mt-2 text-[14px] text-ink-2">{s.special_instructions || "No special instructions."}</p>
            <p className="mt-3 text-[13px] text-muted">
              Equipment: {s.equipment || "—"}
              {s.driver_name ? ` · Driver ${s.driver_name}` : ""}
            </p>
          </Panel>
        </aside>
      </div>
    </>
  );
}
