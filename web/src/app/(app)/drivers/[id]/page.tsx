import clsx from "clsx";
import { AlertTriangle, MessageSquareText, Pencil, Phone } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DocumentsTable, UploadButton } from "@/components/fleet/Documents";
import { DriverChecks } from "@/components/fleet/DriverChecks";
import { AssignLoadButton, DutyStatusSelect, RemoveButton } from "@/components/fleet/FleetControls";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar, ButtonLink, Eyebrow, Panel, Pill, StatusPill } from "@/components/ui";
import { api, ApiError, getMe, type DocumentsPage, type DriverDetail, type Me, type ShipmentPage } from "@/lib/api";
import { DRIVER_STATUS, DRIVER_TYPES, ENDORSEMENTS, HOS_RULES, pct, PREFERRED_CONTACT } from "@/lib/fleet";
import { fmtDateWith, fmtDay, fmtTime, fmtWindow } from "@/lib/format";
import { canOperate } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  try {
    return { title: (await api.driver((await params).id)).name };
  } catch {
    return { title: "Driver" };
  }
}

function Tile({ label, value, note, tone }: { label: string; value: string; note: string; tone?: "warn" | "ok" }) {
  return (
    <div className="rounded-2xl bg-white p-4 shadow-card">
      <Eyebrow>{label}</Eyebrow>
      <p className="num mt-1 text-[26px] tracking-[-0.02em]">{value}</p>
      <p className={clsx("text-[12.5px]", tone === "warn" ? "text-warn" : tone === "ok" ? "text-ok" : "text-muted")}>{note}</p>
    </div>
  );
}

const day = (d: string | null | undefined) => (d ? fmtDateWith(d, "UTC", { month: "short", day: "numeric", year: "numeric" }) : "—");

export default async function DriverPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const tz = await getTimeZone();
  let d: DriverDetail;
  let me: Me;
  let docs: DocumentsPage;
  let open: ShipmentPage;
  try {
    [d, me, docs, open] = await Promise.all([
      api.driver(id),
      getMe(),
      api.documents({ driver_id: id }),
      api.shipments({ view: "active", limit: 200 }),
    ]);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 422)) notFound();
    return (
      <>
        <Topbar breadcrumb="Drivers" title="Driver" back="/drivers" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const st = DRIVER_STATUS[d.status]!;
  const s = d.current_shipment;
  const manage = canOperate(me.role);
  const unassigned = open.items
    .filter((x) => !x.driver_name && ["booked", "draft"].includes(x.status))
    .map((x) => ({ id: x.id, number: x.number, lane: `${x.origin_city} → ${x.destination_city}`, pickup: `${fmtDay(x.pickup_window_start, tz)} ${fmtTime(x.pickup_window_start, tz)}` }));

  return (
    <>
      <Topbar
        back="/drivers"
        leading={<Avatar name={d.name} size={56} />}
        breadcrumb={`Drivers / ${d.code}${d.license_class ? ` · ${d.license_class}` : ""}${d.home_base ? ` · ${d.home_base}` : ""}`}
        title={d.name}
        titleAddon={<Pill tone={st.tone}>{st.label}</Pill>}
        actions={
          <>
            <ButtonLink href={`/inbox?compose=1&driver_id=${d.id}`}>
              <MessageSquareText size={16} /> Message
            </ButtonLink>
            {d.phone && (
              <ButtonLink href={`tel:${d.phone.replace(/[^\d+]/g, "")}`}>
                <Phone size={16} /> Call
              </ButtonLink>
            )}
            {manage && <DutyStatusSelect driverId={d.id} value={d.duty_status} />}
            {manage && !d.onboarding && <AssignLoadButton driverId={d.id} driverName={d.name} open={unassigned} />}
          </>
        }
      />

      <div className="grid grid-cols-[1fr_360px] gap-5">
        <div className="min-w-0 space-y-5">
          <Panel className="p-6">
            {s ? (
              <Link href={`/shipments/${s.id}`} className="block">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <Eyebrow>Current load</Eyebrow>
                    <p className="mt-2 flex items-center gap-3 text-[22px] tracking-[-0.01em]">
                      {s.origin_city} → {s.destination_city}
                      <StatusPill status={s.status} risk_level={s.risk_level} delay_minutes={s.delay_minutes} />
                    </p>
                    <p className="mt-1 text-[14px] text-muted">
                      <span className="font-mono">{s.number}</span>
                      {s.route_label ? ` · ${s.route_label}` : ""}
                      {s.distance_mi ? ` · ${s.distance_mi} mi` : ""}
                    </p>
                  </div>
                  <div className="text-right">
                    <Eyebrow>ETA</Eyebrow>
                    <p className={clsx("num mt-1 text-[28px]", s.delay_minutes > 0 && "text-bad")}>{fmtTime(s.eta, tz)}</p>
                    {s.delay_minutes > 0 && <p className="text-[13px] text-bad">+{s.delay_minutes} min vs plan</p>}
                  </div>
                </div>
                <p className="mt-3 text-[13.5px] text-muted">
                  Pickup {fmtDay(s.pickup_window_start, tz)} {fmtTime(s.pickup_window_start, tz)} · deliver by {fmtTime(s.delivery_window_end, tz)}
                </p>
              </Link>
            ) : (
              <p className="text-[15px] text-muted">No load right now.{manage && unassigned.length ? ` ${unassigned.length} booked shipments have no driver.` : ""}</p>
            )}
          </Panel>

          <div className="grid grid-cols-4 gap-4">
            <Tile label="On-time · 30 days" value={pct(d.on_time_30d)} note="delivered in window" tone={d.on_time_30d !== null && d.on_time_30d < 0.95 ? "warn" : "ok"} />
            <Tile label="Deliveries · 30 days" value={String(d.deliveries_30d)} note="completed" />
            <Tile label="Licence" value={d.license_class || "—"} note={d.license_expires_on ? `expires ${day(d.license_expires_on)}` : "no expiry on file"} />
            <Tile label="Medical card" value={d.medical_expires_on ? "On file" : "—"} note={d.medical_expires_on ? `expires ${day(d.medical_expires_on)}` : "no expiry on file"} />
          </div>

          <Panel className="p-6">
            <div className="flex items-center justify-between">
              <p className="text-[18px] font-medium">Recent loads</p>
              <span className="text-[13px] text-muted">last {d.recent_shipments.length}</span>
            </div>
            <ul className="mt-2 divide-y divide-line">
              {d.recent_shipments.map((r) => (
                <li key={r.id}>
                  <Link href={`/shipments/${r.id}`} className="flex items-center gap-4 py-3 hover:bg-white/60">
                    <span className="min-w-0 flex-1 leading-tight">
                      <span className="block font-medium">
                        {r.customer_name} · {r.origin_city} → {r.destination_city}
                      </span>
                      <span className="font-mono text-[12.5px] text-muted">
                        {r.number} · {fmtDay(r.delivery_window_start, tz)} {fmtWindow(r.delivery_window_start, r.delivery_window_end, tz)}
                      </span>
                    </span>
                    {r.status === "delivered" ? (
                      r.delay_minutes > 0 ? <Pill tone="bad">Late · {r.delay_minutes} min</Pill> : <Pill tone="ok">On time</Pill>
                    ) : (
                      <StatusPill {...r} />
                    )}
                  </Link>
                </li>
              ))}
              {d.recent_shipments.length === 0 && <li className="py-6 text-[14px] text-muted">No loads yet.</li>}
            </ul>
          </Panel>

          <Panel className="p-6">
            <div className="mb-3 flex items-center justify-between">
              <p className="text-[18px] font-medium">Documents</p>
              {manage && <UploadButton link={{ driver_id: d.id }} defaultKind="driver_document" size="sm" />}
            </div>
            <DocumentsTable items={docs.items} canManage={manage} compact />
          </Panel>
        </div>

        <aside className="space-y-5">
          {d.alerts.length > 0 && (
            <div className="rounded-2xl bg-warn-bg p-4 text-[14px] text-warn">
              {d.alerts.map((a) => (
                <p key={a} className="flex items-center gap-2">
                  <AlertTriangle size={15} /> {a}
                </p>
              ))}
            </div>
          )}
          <Panel className="p-5">
            <Eyebrow>Vehicle</Eyebrow>
            {d.vehicle ? (
              <Link href={`/vehicles/${d.vehicle.id}`} className="mt-2 block hover:text-brand">
                <p className="text-[18px] font-medium">{d.vehicle.code}</p>
                <p className="text-[13.5px] text-muted">{d.vehicle.kind || "—"}</p>
              </Link>
            ) : (
              <p className="mt-2 text-[14px] text-muted">No usual vehicle.</p>
            )}
          </Panel>
          <DriverChecks driverId={d.id} onboarding={d.onboarding} checks={d.checks} canEdit={manage} />
          <Panel className="p-5">
            <div className="flex items-center justify-between">
              <Eyebrow>Profile</Eyebrow>
              {manage && (
                <ButtonLink href={`/drivers/${d.id}/edit`} size="sm">
                  <Pencil size={14} /> Edit
                </ButtonLink>
              )}
            </div>
            <dl className="mt-3 space-y-2.5 text-[14px]">
              {[
                ["Phone", d.phone],
                ["Email", d.email],
                ["Prefers", PREFERRED_CONTACT[d.preferred_contact] ?? ""],
                ["Languages", d.languages],
                ["Born", day(d.date_of_birth)],
                ["Home terminal", d.home_base],
                ["Driver type", DRIVER_TYPES[d.driver_type] ?? ""],
                ["Team", d.team === "team" ? "Team driving" : "Solo"],
                ["Pay rate", d.pay_rate],
                ["Hours of service", HOS_RULES[d.hos_rule] ?? ""],
                ["Fuel card", d.fuel_card],
                ["Licence", d.license_class ? `${d.license_class} · ${day(d.license_expires_on)}` : ""],
                ["CDL number", [d.cdl_number, d.cdl_state].filter(Boolean).join(" · ")],
                ["Endorsements", (d.endorsements ?? []).map((e) => ENDORSEMENTS[e] ?? e).join(", ")],
                ["Restrictions", d.restrictions],
                ["Years driving", d.years_driving !== null && d.years_driving !== undefined ? String(d.years_driving) : ""],
                ["Medical card", day(d.medical_expires_on)],
                ["Hired", day(d.hired_on)],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3">
                  <dt className="text-muted">{k}</dt>
                  <dd className="truncate text-right">{v || "—"}</dd>
                </div>
              ))}
            </dl>
            {d.notes && <p className="mt-3 rounded-xl bg-white px-3 py-2 text-[13.5px] text-ink-2">{d.notes}</p>}
          </Panel>
          {manage && <RemoveButton kind="driver" id={d.id} name={d.name} />}
        </aside>
      </div>
    </>
  );
}
