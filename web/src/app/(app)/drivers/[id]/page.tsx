import clsx from "clsx";
import { AlertTriangle, CheckCircle2, Clock3, FileText, MessageSquareText, Pencil, Phone } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DocumentsTable, UploadButton } from "@/components/fleet/Documents";
import { DriverChecks } from "@/components/fleet/DriverChecks";
import { CurrentLoadCard, StatTile, VehicleCard } from "@/components/fleet/FleetCards";
import { AssignLoadButton, DutyStatusSelect, RemoveButton } from "@/components/fleet/FleetControls";
import { DotPill, Meter } from "@/components/fleet/FleetUI";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar, ButtonLink, CompanyMark, driverPhoto, StatusPill, type Tone } from "@/components/ui";
import { api, ApiError, getMe, type DocumentsPage, type DriverDetail, type Me, type ShipmentPage, type Vehicle } from "@/lib/api";
import { daysUntil, DRIVER_STATUS, DRIVER_TYPES, ENDORSEMENTS, HOS_RULES, pct, PREFERRED_CONTACT } from "@/lib/fleet";
import { fmtDateWith, fmtDay, fmtTime } from "@/lib/format";
import { VehiclePhotoEditor } from "@/components/fleet/VehiclePhotoEditor";
import { canOperate } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  try {
    return { title: (await api.driver((await params).id)).name };
  } catch {
    return { title: "Driver" };
  }
}

const day = (d: string | null | undefined) => (d ? fmtDateWith(d, "UTC", { month: "short", day: "numeric", year: "numeric" }) : "—");

/** Time left on a document, drawn as a bar over the last year before it expires. */
function ExpiryRow({ label, date }: { label: string; date: string | null }) {
  const left = date ? daysUntil(date) : null;
  const tone = left === null ? "ink" : left < 0 ? "bad" : left <= 30 ? "warn" : "ink";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3 text-[13px]">
        <span>{label}</span>
        <span className={clsx("num", tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : "text-ink")}>
          {left === null ? "No expiry on file" : left < 0 ? `Expired ${day(date)}` : `${day(date)} · in ${left} day${left === 1 ? "" : "s"}`}
        </span>
      </div>
      <Meter value={left === null ? 0 : Math.min(1, Math.max(0, left / 365))} tone={tone} className="!w-full !bg-white" />
    </div>
  );
}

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
  const vehicle: Vehicle | null = d.vehicle ? await api.vehicle(d.vehicle.id).catch(() => null) : null;
  const st = DRIVER_STATUS[d.status] ?? { label: d.status, tone: "neutral" as Tone };
  const s = d.current_shipment;
  const manage = canOperate(me.role);
  const unassigned = open.items
    .filter((x) => !x.driver_name && ["booked", "draft"].includes(x.status))
    .map((x) => ({ id: x.id, number: x.number, lane: `${x.origin_city} → ${x.destination_city}`, pickup: `${fmtDay(x.pickup_window_start, tz)} ${fmtTime(x.pickup_window_start, tz)}` }));
  // The current load's customer, from the active list (the brief on the driver has only its id).
  const live = s ? open.items.find((x) => x.id === s.id) : undefined;
  const loadNote = live ? [live.customer_name, live.pallets ? `${live.pallets} pallets` : ""].filter(Boolean).join(" · ") : undefined;
  const done = d.checks.filter((c) => c.status === "done").length;
  const years = d.hired_on ? Math.floor(-daysUntil(d.hired_on) / 365) : null;

  const profile: [string, string, string?][] = [
    ["Phone", d.phone],
    ["Email", d.email],
    ["Prefers", PREFERRED_CONTACT[d.preferred_contact] ?? ""],
    ["Home terminal", d.home_base],
    ["Hired", d.hired_on ? `${day(d.hired_on)}${years !== null && years > 0 ? ` · ${years} yr${years === 1 ? "" : "s"}` : ""}` : ""],
    ["Licence", d.license_class ? `${d.license_class} · ${day(d.license_expires_on)}` : ""],
    ["CDL number", [d.cdl_number, d.cdl_state].filter(Boolean).join(" · ")],
    ["Endorsements", (d.endorsements ?? []).map((e) => ENDORSEMENTS[e] ?? e).join(", ")],
    ["Restrictions", d.restrictions],
    ["Medical card", day(d.medical_expires_on), d.alerts.some((a) => /medical/i.test(a)) ? "text-warn" : undefined],
    ["Languages", d.languages],
    ["Born", day(d.date_of_birth)],
    ["Driver type", DRIVER_TYPES[d.driver_type] ?? ""],
    ["Team", d.team === "team" ? "Team driving" : "Solo"],
    ["Pay rate", d.pay_rate],
    ["Hours of service", HOS_RULES[d.hos_rule] ?? ""],
    ["Fuel card", d.fuel_card],
  ];

  return (
    <>
      <Topbar
        back="/drivers"
        leading={<Avatar name={d.name} size={56} src={driverPhoto(d)} />}
        breadcrumb={`Drivers / ${d.code}${d.license_class ? ` · ${d.license_class}` : ""}${d.home_base ? ` · ${d.home_base}` : ""}`}
        title={d.name}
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
            {manage && (
              <VehiclePhotoEditor
                of="driver"
                id={d.id}
                code={d.name}
                hasPhoto={d.has_photo}
                className="flex items-center gap-1.5 [&>button]:h-10 [&>button]:border [&>button]:border-line-strong [&>button]:shadow-none"
              />
            )}
            {manage && <DutyStatusSelect driverId={d.id} value={d.duty_status} />}
            {manage && !d.onboarding && <AssignLoadButton driverId={d.id} driverName={d.name} open={unassigned} variant="dark" />}
          </>
        }
      />

      <div className="flex flex-col gap-5 xl:flex-row">
        <div className="flex min-w-0 flex-1 flex-col gap-5">
          <CurrentLoadCard
            s={s}
            tz={tz}
            lead={
              <DotPill tone={d.status === "on_break" ? "neutral" : st.tone} hollow={d.status === "off_duty"}>
                {st.label}
              </DotPill>
            }
            extra={s ? loadNote : `No load right now.${manage && unassigned.length ? ` ${unassigned.length} booked shipment${unassigned.length === 1 ? " has" : "s have"} no driver.` : ""}`}
          />

          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
            <section className="flex flex-col gap-4 rounded-3xl bg-panel p-5">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-[15px] font-medium">Licence and compliance</h2>
                <span className={clsx("text-[12px]", d.alerts.length ? "text-warn" : "text-muted")}>
                  {d.alerts.length ? `${d.alerts.length} alert${d.alerts.length === 1 ? "" : "s"}` : "All current"}
                </span>
              </div>
              <ExpiryRow label={`Licence${d.license_class ? ` · ${d.license_class}` : ""}`} date={d.license_expires_on} />
              <ExpiryRow label="Medical card" date={d.medical_expires_on} />
              <div className="flex flex-col gap-2">
                <div className="flex items-baseline justify-between gap-3 text-[13px]">
                  <span>Onboarding checks</span>
                  <span className={clsx("num", done === d.checks.length ? "text-ink" : "text-warn")}>
                    {done} of {d.checks.length} done
                  </span>
                </div>
                <Meter value={d.checks.length ? done / d.checks.length : 1} tone={done === d.checks.length ? "ok" : "warn"} className="!w-full !bg-white" />
              </div>
              {d.alerts.map((a) => (
                <p key={a} className="flex items-center gap-2 rounded-xl bg-warn-bg px-3 py-2 text-[12px] text-warn">
                  <AlertTriangle size={14} className="shrink-0" /> {a}
                </p>
              ))}
            </section>
            <div className="grid grid-cols-2 gap-4">
              <StatTile label="On-time" value={pct(d.on_time_30d)} note="last 30 days" tone={d.on_time_30d === null ? undefined : d.on_time_30d < 0.95 ? "warn" : "ok"} />
              <StatTile label="Deliveries" value={String(d.deliveries_30d)} note="last 30 days" />
              <StatTile label="Years driving" value={d.years_driving !== null && d.years_driving !== undefined ? String(d.years_driving) : "—"} note={d.hired_on ? `hired ${fmtDateWith(d.hired_on, "UTC", { month: "short", year: "numeric" })}` : "no hire date"} />
              <StatTile label="Endorsements" value={String((d.endorsements ?? []).length)} note={(d.endorsements ?? []).map((e) => (ENDORSEMENTS[e] ?? e).replace(/ \(.\)$/, "")).join(" · ") || "none on file"} />
            </div>
          </div>

          <section className="flex flex-col rounded-3xl bg-panel px-5 pt-4 pb-2">
            <div className="flex items-center justify-between pb-2">
              <h2 className="text-[15px] font-medium">Recent deliveries</h2>
              <span className="text-[12px] text-muted">Last {d.recent_shipments.length}</span>
            </div>
            <ul>
              {d.recent_shipments.map((r) => (
                <li key={r.id} className="border-t border-line">
                  <Link href={`/shipments/${r.id}`} className="flex items-center gap-3 py-2.5 hover:text-brand">
                    <CompanyMark name={r.customer_name} size={24} />
                    <span className="min-w-0 flex-1 leading-tight">
                      <span className="block truncate text-[13px] font-medium">
                        {r.customer_name} · {r.origin_city} → {r.destination_city}
                      </span>
                      <span className="text-[12px] text-muted">
                        {r.number} · {fmtDay(r.delivery_window_start, tz)} · {fmtTime(r.delivery_window_end, tz)}
                      </span>
                    </span>
                    {r.status === "delivered" ? (
                      r.delay_minutes > 0 ? (
                        <DotPill tone="bad">Late · {r.delay_minutes} min</DotPill>
                      ) : (
                        <DotPill tone="ok">On time</DotPill>
                      )
                    ) : (
                      <StatusPill {...r} />
                    )}
                  </Link>
                </li>
              ))}
              {d.recent_shipments.length === 0 && <li className="border-t border-line py-6 text-[13px] text-muted">No loads yet.</li>}
            </ul>
          </section>

          <section className="flex flex-col gap-3 rounded-3xl bg-panel p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-medium">Documents</h2>
              {manage && <UploadButton link={{ driver_id: d.id }} defaultKind="driver_document" size="sm" />}
            </div>
            <DocumentsTable items={docs.items} canManage={manage} compact />
          </section>
        </div>

        <aside className="flex w-full shrink-0 flex-col gap-5 xl:w-[320px]">
          {vehicle ? (
            <VehicleCard v={vehicle} />
          ) : (
            <section className="rounded-3xl border border-line bg-white p-5">
              <p className="eyebrow">Vehicle</p>
              <p className="mt-2 text-[13px] text-muted">{d.vehicle ? d.vehicle.code : "No usual vehicle."}</p>
            </section>
          )}

          <section className="flex flex-col rounded-3xl bg-panel px-5 pt-4 pb-2">
            <div className="flex items-center justify-between">
              <p className="eyebrow">Profile</p>
              {manage && (
                <ButtonLink href={`/drivers/${d.id}/edit`} size="sm" className="!h-8 !px-3">
                  <Pencil size={13} /> Edit
                </ButtonLink>
              )}
            </div>
            <dl className="mt-1">
              {profile.map(([k, v, cls]) => (
                <div key={k} className="flex items-center justify-between gap-3 border-b border-line py-3 last:border-0">
                  <dt className="shrink-0 text-[12px] text-muted">{k}</dt>
                  <dd className={clsx("truncate text-right text-[13px]", cls)} title={v || undefined}>
                    {v || "—"}
                  </dd>
                </div>
              ))}
            </dl>
            {d.notes && <p className="mb-3 rounded-xl bg-white px-3 py-2 text-[12px] text-ink-2">{d.notes}</p>}
            {docs.items.length > 0 && (
              <div className="mb-3">
                <p className="eyebrow mb-2">Documents</p>
                <ul className="flex flex-col gap-2">
                  {docs.items.slice(0, 4).map((doc) => (
                    <li key={doc.id}>
                      <a href={doc.download_path} target="_blank" rel="noreferrer" className="flex items-center gap-2 rounded-[10px] bg-white px-3 py-2 text-[12px] hover:text-brand">
                        <FileText size={14} className="shrink-0 text-muted" />
                        <span className="min-w-0 flex-1 truncate">{doc.filename}</span>
                        {doc.expiring ? (
                          <span className="shrink-0 text-warn">Expiring</span>
                        ) : doc.status === "verified" ? (
                          <span className="flex shrink-0 items-center gap-1 text-ok">
                            <CheckCircle2 size={12} /> Verified
                          </span>
                        ) : doc.status === "needs_review" ? (
                          <span className="flex shrink-0 items-center gap-1 text-warn">
                            <Clock3 size={12} /> Review
                          </span>
                        ) : (
                          <span className="shrink-0 text-muted">{doc.status}</span>
                        )}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <DriverChecks driverId={d.id} onboarding={d.onboarding} checks={d.checks} canEdit={manage} />
          {manage && <RemoveButton kind="driver" id={d.id} name={d.name} />}
        </aside>
      </div>
    </>
  );
}
