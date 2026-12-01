import clsx from "clsx";
import { AlertTriangle, CalendarCheck2, Clock } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { ServiceActions } from "@/components/fleet/VehicleMaintenance";
import { Topbar } from "@/components/shell/Topbar";
import { Eyebrow, Panel, Pill } from "@/components/ui";
import { api, getMe, type Me, type ServiceSchedule } from "@/lib/api";
import { serviceUrgency, URGENCY_CLASS, VEHICLE_STATUS } from "@/lib/fleet";
import { fmtDay, fmtTime } from "@/lib/format";
import { canOperate } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Service schedule" };

export default async function ServiceSchedulePage() {
  const tz = await getTimeZone();
  let data: ServiceSchedule;
  let me: Me;
  try {
    [data, me] = await Promise.all([api.serviceSchedule(), getMe()]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Vehicles" title="Service schedule" back="/vehicles" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const manage = canOperate(me.role);

  return (
    <>
      <Topbar
        breadcrumb="Network / Vehicles"
        title="Service schedule"
        back="/vehicles"
        subtitle="Every booked visit across the fleet, and the vehicles that are due."
      />

      <div className="grid grid-cols-[minmax(0,1fr)_400px] gap-5">
        <Panel className="p-6">
          <div className="flex items-center gap-2">
            <CalendarCheck2 size={18} />
            <p className="text-[18px] font-medium">Booked visits</p>
            <span className="num text-[14px] text-muted">{data.scheduled.length}</span>
          </div>
          <ul className="mt-3 divide-y divide-line">
            {data.scheduled.map((r) => {
              const st = VEHICLE_STATUS[r.vehicle.status]!;
              return (
                <li key={r.id} className="flex items-center gap-4 py-3.5">
                  <span className="w-[92px] shrink-0 leading-tight">
                    <span className="block font-medium">{fmtDay(r.scheduled_for, tz)}</span>
                    <span className="num text-[12.5px] text-muted">{fmtTime(r.scheduled_for, tz)}</span>
                  </span>
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block truncate font-medium">
                      <Link href={`/vehicles/${r.vehicle.id}`} className="hover:text-brand">
                        {r.vehicle.code}
                      </Link>{" "}
                      · {r.title}
                    </span>
                    <span className="block truncate text-[12.5px] text-muted">
                      {[r.vehicle.kind, r.shop, r.extra_items.length ? `also ${r.extra_items.join(", ").toLowerCase()}` : null].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  {r.vehicle.status !== "in_service" && <Pill tone={st.tone}>{st.label}</Pill>}
                  {manage && (
                    <ServiceActions vehicleId={r.vehicle.id} recordId={r.id} title={`${r.vehicle.code} ${r.title}`} odometer={r.vehicle.odometer_mi} />
                  )}
                </li>
              );
            })}
            {data.scheduled.length === 0 && <li className="py-8 text-[14px] text-muted">No service visits booked. Book one from a vehicle&apos;s page.</li>}
          </ul>
        </Panel>

        <aside className="space-y-5 self-start">
          <Panel className="p-5">
            <div className="flex items-center gap-2">
              <AlertTriangle size={16} className="text-warn" />
              <Eyebrow>Due by date, mileage or inspection</Eyebrow>
            </div>
            <ul className="mt-3 divide-y divide-line">
              {data.due.map((v) => {
                const u = serviceUrgency(v);
                return (
                  <li key={v.id} className="py-3">
                    <div className="flex items-center justify-between gap-3">
                      <Link href={`/vehicles/${v.id}`} className="font-medium hover:text-brand">
                        {v.code} <span className="font-normal text-muted">· {v.kind || "—"}</span>
                      </Link>
                      {v.booked ? (
                        <span className="flex items-center gap-1 text-[12.5px] text-ok">
                          <Clock size={13} /> Booked
                        </span>
                      ) : (
                        <Link href={`/vehicles/${v.id}`} className="text-[12.5px] text-brand hover:underline">
                          Book
                        </Link>
                      )}
                    </div>
                    <p className={clsx("mt-0.5 text-[13px]", URGENCY_CLASS[u.tone])}>{v.reasons.join(" · ")}</p>
                  </li>
                );
              })}
              {data.due.length === 0 && <li className="py-6 text-[14px] text-muted">Nothing due in the next two weeks.</li>}
            </ul>
          </Panel>
        </aside>
      </div>
    </>
  );
}
