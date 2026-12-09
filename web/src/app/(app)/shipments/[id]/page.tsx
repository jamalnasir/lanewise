import clsx from "clsx";
import { FileText, MapPin, MessageSquare, Navigation, Phone, Satellite, Truck, Warehouse } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ApiErrorState } from "@/components/ApiErrorState";
import { AssignmentEditor } from "@/components/fleet/FleetControls";
import { Topbar } from "@/components/shell/Topbar";
import { ShipmentAgentCard } from "@/components/shipments/ShipmentAgentCard";
import { LoadPlan } from "@/components/shipments/LoadPlan";
import { ShareEtaLink } from "@/components/tracking/ShareEtaLink";
import { DOC_KINDS } from "@/lib/documents";
import { ShipmentHero } from "@/components/shipments/ShipmentHero";
import { ShipmentTimeline } from "@/components/shipments/ShipmentTimeline";
import { Panel } from "@/components/ui";
import {
  api,
  ApiError,
  getMe,
  type DriverPage,
  type Me,
  type Shipment,
  type ShipmentCustoms,
  type ShipmentReturns,
  type Suggestion,
  type VehiclePage,
} from "@/lib/api";
import { fmtDay, fmtInt, fmtWindow, timeAgo } from "@/lib/format";
import { can, canOperate } from "@/lib/roles";
import { ago, ELD_DUTY, hosLine, isFresh, liveIndex, motion, PROVIDER_NAME } from "@/lib/telematics";
import { getTimeZone } from "@/lib/timezone";

import { CustomsPanel } from "./CustomsPanel";
import { LabelPanel } from "./LabelPanel";
import { LoggedExceptions } from "./LoggedExceptions";
import { PredictionPanel } from "./PredictionPanel";
import { TemperaturePanel } from "./TemperaturePanel";
import { ReturnsPanel } from "./ReturnsPanel";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    return { title: (await api.shipment(id)).number };
  } catch {
    return { title: "Shipment" };
  }
}

/** The time this request is rendered (server component: rendered once per request). */
const requestTime = () => Date.now();

const ON_ROAD = ["picked_up", "in_transit", "out_for_delivery"];

function Stop({ kind, name, lines, when }: { kind: "Pickup" | "Delivery"; name: string; lines: string[]; when: string }) {
  const Icon = kind === "Pickup" ? Warehouse : MapPin;
  return (
    <div className="min-w-0 rounded-2xl bg-white p-4">
      <p className="eyebrow flex items-center gap-2">
        <Icon size={13} /> {kind}
      </p>
      <p className="mt-2 truncate text-[13px] font-medium">{name}</p>
      {lines.filter(Boolean).map((l) => (
        <p key={l} className="truncate text-[12px] text-ink-2">
          {l}
        </p>
      ))}
      <p className="num mt-2 text-[12px] text-muted">{when}</p>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="eyebrow">{label}</dt>
      <dd className="mt-1 truncate text-[13px] font-medium">{children}</dd>
    </div>
  );
}

/** "PST" / "GMT+1" for the page's time zone. */
function tzLabel(tz: string) {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? tz;
  } catch {
    return tz;
  }
}

export default async function ShipmentPage({ params }: { params: Promise<{ id: string }> }) {
  const tz = await getTimeZone();
  const { id } = await params;
  let s: Shipment;
  let me: Me;
  let customs: ShipmentCustoms;
  let returns: ShipmentReturns;
  let drivers: DriverPage["items"] = [];
  let vehicles: VehiclePage["items"] = [];
  try {
    [s, me, customs, returns] = await Promise.all([api.shipment(id), getMe(), api.shipmentCustoms(id), api.shipmentReturns(id)]);
    // The fleet lists only for roles that see drivers and vehicles (dispatch work).
    if (can(me.access, "fleet")) {
      [drivers, vehicles] = await Promise.all([api.drivers().then((p) => p.items), api.vehicles().then((p) => p.items)]);
    }
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 422)) notFound();
    return (
      <>
        <Topbar breadcrumb="Shipments" title="Shipment" back="/shipments" />
        <ApiErrorState error={e} />
      </>
    );
  }
  // The newest open agent suggestion about this load, if any (suggestions name it in `ref`);
  // actionable proposals before information-only notes.
  // The delivery address against the company's history (before a label is bought).
  const addressCheck = await api.shipmentAddressCheck(s.id).catch(() => null);
  // Why it may be late, when it's at risk: what's happening now, and loads like it before.
  const atRisk = s.risk_level !== "low" || Number(s.late_probability ?? 0) >= 0.3;
  const why = atRisk ? await api.shipmentRiskReasons(s.id).catch(() => null) : null;
  // Its temperature range and sensor readings (cold chain), and sensors free to ride with it.
  const [sensors, devices, logged] = await Promise.all([
    api.shipmentSensors(s.id).catch(() => null),
    api.devices().catch(() => []),
    api.reportedExceptions(s.id).catch(() => []),
  ]);
  const [suggestion, docs] = await Promise.all([
    api
      .suggestions({ status: "open", limit: 100 })
      .then((r) => {
        const mine = r.items.filter((x) => x.ref === s.number);
        return mine.find((x) => Object.keys(x.action ?? {}).length) ?? mine[0];
      })
      .catch(() => undefined) as Promise<Suggestion | undefined>,
    api.documents({ shipment_id: s.id }).catch(() => null),
  ]);
  // Live truck GPS and the driver's hours of service, from Samsara or Motive when connected.
  const onRoad = !["delivered", "cancelled"].includes(s.status);
  const live = liveIndex(onRoad ? await api.telematicsLive().catch(() => null) : null);
  const gps = s.vehicle_id ? live.vehicles.get(s.vehicle_id) : undefined;
  const hos = s.driver_id ? live.drivers.get(s.driver_id) : undefined;

  const canAct = canOperate(me.role);
  const canAssign = can(me.access, "dispatch", "edit"); // drivers and vehicles are dispatch work
  const seesFleet = can(me.access, "fleet");
  const driver = s.driver_id ? drivers.find((d) => d.id === s.driver_id) : undefined;
  const vehicle = s.vehicle_id ? vehicles.find((v) => v.id === s.vehicle_id) : undefined;
  const tel = driver?.phone ? `tel:${driver.phone.replace(/[^\d+]/g, "")}` : null;
  const dims = s.length_in && s.width_in && s.height_in ? `${Number(s.length_in)} × ${Number(s.width_in)} × ${Number(s.height_in)} in` : "Not set";
  const now = requestTime();

  return (
    <>
      <Topbar
        back="/shipments"
        breadcrumb={`Shipments / ${s.customer_name} / ${s.number}`}
        title={`Shipment ${s.number}`}
        actions={
          <>
            {s.driver_id && (
              <Link
                href={`/inbox?compose=1&driver_id=${s.driver_id}`}
                className="flex h-10 items-center gap-2 rounded-full border border-line-strong bg-white px-4 text-[13px] font-medium hover:bg-panel"
              >
                <MessageSquare size={15} /> Message driver
              </Link>
            )}
            {s.share_url && <ShareEtaLink number={s.number} route={`${s.origin_city} → ${s.destination_city}`} url={s.share_url} />}
            {tel && (
              <a href={tel} title={driver?.phone} className="flex h-10 items-center gap-2 rounded-full border border-line-strong bg-white px-4 text-[13px] font-medium hover:bg-panel">
                <Phone size={15} /> Call driver
              </a>
            )}
            {ON_ROAD.includes(s.status) && (
              <Link href={`/tracking?selected=${s.id}`} className="flex h-10 items-center gap-2 rounded-full bg-ink px-4 text-[13px] font-medium text-white hover:bg-ink-2">
                <Navigation size={15} /> Track on map
              </Link>
            )}
          </>
        }
      />

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,0.6fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-5">
          <ShipmentHero s={s} driver={driver} vehicle={vehicle} suggestion={suggestion} tz={tz} now={now} />

          {/* As on the reference: the load plan with the paperwork column beside it. */}
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-[minmax(0,1fr)_170px]">
            <LoadPlan
              pallets={s.pallets}
              weightLb={s.weight_lb}
              capacity={vehicle?.capacity_pallets ?? null}
              equipment={s.equipment}
              vehicle={vehicle?.code ?? ""}
              commodity={s.commodity}
            />
            <Panel className="p-5">
              <dl className="space-y-4">
                <Fact label="Customer PO">{s.customer_reference || "—"}</Fact>
                <Fact label="Customer">
                  <Link href={`/customers/${s.customer_id}`} className="hover:text-brand hover:underline">
                    {s.customer_name}
                  </Link>
                </Fact>
                <Fact label="Carrier">{s.carrier ? `${s.carrier}${s.service ? ` · ${s.service}` : ""}` : "Own fleet"}</Fact>
                <Fact label="Tracking #">{s.tracking_number || "No label yet"}</Fact>
                {s.rate_amount != null && <Fact label="Charge">{new Intl.NumberFormat("en-US", { style: "currency", currency: s.rate_currency || "USD" }).format(Number(s.rate_amount))}</Fact>}
              </dl>
              <div className="mt-4 border-t border-line pt-4">
                <p className="eyebrow">Handling</p>
                <p className="mt-1 text-[12px] text-ink-2">{s.special_instructions || "No special instructions."}</p>
              </div>
              <div className="mt-4 border-t border-line pt-4">
                <p className="eyebrow">Documents · {docs?.items.length ?? 0}</p>
                <ul className="mt-2 space-y-1.5">
                  {(docs?.items ?? []).slice(0, 6).map((d) => {
                    const missing = d.status === "requested";
                    return (
                      <li key={d.id}>
                        <a
                          href={missing ? "/documents?status=requested" : d.download_path}
                          target={missing ? undefined : "_blank"}
                          rel="noreferrer"
                          className="flex items-start gap-2 rounded-xl bg-white px-2.5 py-2 hover:bg-panel-2"
                          title={d.filename}
                        >
                          <FileText size={14} className={clsx("mt-0.5 shrink-0", missing ? "text-faint" : "text-ink-2")} />
                          <span className="min-w-0 leading-tight">
                            <span className="block truncate text-[12px] font-medium">{DOC_KINDS[d.kind] ?? d.kind}</span>
                            <span className={clsx("block text-[11px]", missing ? "text-bad" : d.status === "needs_review" ? "text-warn" : d.status === "rejected" ? "text-bad" : "text-ok")}>
                              {missing ? "Requested" : d.status === "needs_review" ? "To review" : d.status === "rejected" ? "Rejected" : "Verified"}
                            </span>
                          </span>
                        </a>
                      </li>
                    );
                  })}
                  {!docs?.items.length && <li className="text-[12px] text-muted">None yet.</li>}
                </ul>
                {(docs?.items.length ?? 0) > 6 && (
                  <Link href={`/documents?q=${s.number}`} className="mt-2 inline-block text-[12px] font-medium text-brand hover:underline">
                    All {docs!.items.length} →
                  </Link>
                )}
              </div>
            </Panel>
          </div>

          {customs.required && (
            <CustomsPanel
              key={customs.declaration ? `${customs.declaration.invoice_number}-${customs.locked}` : "new"}
              shipmentId={s.id}
              shipmentNumber={s.number}
              shipmentWeightLb={s.weight_lb}
              destinationCountry={s.destination_country}
              data={customs}
              canEdit={canAct}
            />
          )}
        </div>

        <aside className="min-w-0 space-y-5">
          {suggestion && <ShipmentAgentCard s={suggestion} canAct={canAct} ago={timeAgo(suggestion.created_at, tz)} />}
          <ShipmentTimeline s={s} tz={tz} tzLabel={tzLabel(tz)} />

            <Panel className="p-5">
              <div className="mb-4">
                <h2 className="text-[15px] font-medium">Pickup and delivery</h2>
                <p className="text-[12px] text-muted">
                  {[s.distance_mi ? `${fmtInt(s.distance_mi)} mi` : "", s.route_label, s.equipment].filter(Boolean).join(" · ") || "Route not set"}
                </p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Stop
                  kind="Pickup"
                  name={s.origin_name}
                  lines={[s.origin_line1, `${s.origin_city}, ${s.origin_region} ${s.origin_postal_code}`.trim(), s.origin_phone]}
                  when={`${fmtDay(s.pickup_window_start, tz)} · ${fmtWindow(s.pickup_window_start, s.pickup_window_end, tz)}`}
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
                  when={`${fmtDay(s.delivery_window_start, tz)} · ${fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}`}
                />
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-3 rounded-2xl bg-white p-4 sm:grid-cols-4">
                <Fact label="Weight">{fmtInt(s.weight_lb)} lb</Fact>
                <Fact label="Dimensions">{dims}</Fact>
                <Fact label="Pallets">{fmtInt(s.pallets)}</Fact>
                <Fact label="Commodity">{s.commodity || "—"}</Fact>
              </dl>
            </Panel>
          <div className="grid grid-cols-1 gap-5 2xl:grid-cols-2 2xl:items-start">
            <Panel className="p-5">
              <p className="flex items-center gap-2 text-[15px] font-medium">
                <Truck size={16} /> Driver and vehicle
              </p>
              {canAssign && !["delivered", "cancelled"].includes(s.status) ? (
                <div className="mt-3">
                  <AssignmentEditor
                    key={`${s.driver_id}-${s.vehicle_id}`}
                    shipmentId={s.id}
                    driverId={s.driver_id ?? null}
                    vehicleId={s.vehicle_id ?? null}
                    drivers={drivers.filter((d) => !d.onboarding).map((d) => ({ id: d.id, name: d.name, status: d.status, vehicle_id: d.vehicle?.id ?? null }))}
                    vehicles={vehicles.map((v) => ({ id: v.id, label: v.kind ? `${v.code} · ${v.kind}` : v.code, available: v.status === "in_service" }))}
                  />
                </div>
              ) : (
                <p className="mt-2 text-[13px]">
                  {s.driver_id && seesFleet ? (
                    <Link href={`/drivers/${s.driver_id}`} className="font-medium hover:text-brand">
                      {s.driver_name}
                    </Link>
                  ) : (
                    s.driver_name || "No driver"
                  )}
                  {s.vehicle_label && <span className="text-muted"> · {s.vehicle_label}</span>}
                </p>
              )}
              {(gps || hos) && (
                <dl className="mt-4 space-y-2 border-t border-line pt-3 text-[12.5px]">
                  {gps && (
                    <div className="flex items-start gap-2" title={`Reported by ${PROVIDER_NAME[gps.provider] ?? gps.provider}`}>
                      <Satellite size={14} className={clsx("mt-0.5 shrink-0", isFresh(gps, now) ? "text-ok" : "text-muted")} />
                      <div className="min-w-0">
                        <dt className="sr-only">Truck GPS</dt>
                        <dd className="font-medium">
                          {motion(gps)}
                          {gps.location ? ` · ${gps.location}` : ""}
                        </dd>
                        <dd className="text-[12px] text-muted">
                          GPS {ago(gps.recorded_at, now)}
                          {isFresh(gps, now) ? "" : " · last known"}
                          {gps.fuel_pct != null ? ` · fuel ${gps.fuel_pct}%` : ""}
                        </dd>
                      </div>
                    </div>
                  )}
                  {hos && (
                    <div className="flex items-start gap-2" title="Time left on each hours-of-service clock, from the driver's ELD">
                      <span className="eyebrow mt-0.5 w-[14px] shrink-0 text-[9px]">HOS</span>
                      <div className="min-w-0">
                        <dt className="sr-only">Hours of service</dt>
                        <dd className="num font-medium">{hosLine(hos)}</dd>
                        <dd className="text-[12px] text-muted">
                          {ELD_DUTY[hos.duty_status] ?? "Status not reported"} · ELD {ago(hos.recorded_at, now)}
                        </dd>
                      </div>
                    </div>
                  )}
                </dl>
              )}
            </Panel>
            <LoggedExceptions items={logged} canAct={canAct} tz={tz} />
            <PredictionPanel s={s} check={addressCheck} why={why} tz={tz} />
            {sensors && (
              <TemperaturePanel
                shipmentId={s.id}
                rec={sensors}
                idle={devices.filter((d) => d.is_active && !d.shipment_id)}
                canAct={canAct}
                active={!["delivered", "cancelled", "failed"].includes(s.status)}
                tz={tz}
              />
            )}
            <LabelPanel shipment={s} canBuy={canAct} customs={{ required: customs.required, declared: !!customs.declaration }} />
          </div>
          <ReturnsPanel shipmentId={s.id} data={returns} canManage={canAct} />
        </aside>
      </div>
    </>
  );
}
