import clsx from "clsx";
import { AlertTriangle, Download, MapPin, Plus, Search, Star, Truck } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DotPill, KpiBadge, KpiRow, Meter, Segmented, TableFooter, TableFrame, tdClass, theadRowClass, thClass, trClass } from "@/components/fleet/FleetUI";
import { DriversMap } from "@/components/fleet/DriversMap";
import { Topbar } from "@/components/shell/Topbar";
import { AgentOrb, Avatar, ButtonLink, driverPhoto, TabLink, type Tone } from "@/components/ui";
import { api, getMe, type Driver, type DriverPage, type Me, type Suggestion } from "@/lib/api";
import { DRIVER_STATUS, pct } from "@/lib/fleet";
import { fmtTime } from "@/lib/format";
import { canOperate } from "@/lib/roles";
import { ago, ELD_DUTY, hm, hosLine, liveIndex } from "@/lib/telematics";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Drivers" };

const TABS = ["all", "driving", "assigned", "available", "on_break", "off_duty", "onboarding"] as const;
const ROWS = [10, 25, 50];

type SP = { status?: string; q?: string; view?: string; page?: string; rows?: string };

/** Status pill in the reference's style: a break is neutral, off duty has a hollow dot. */
function DriverStatus({ status }: { status: string }) {
  const st = DRIVER_STATUS[status] ?? { label: status, tone: "neutral" as Tone };
  const tone: Tone = status === "on_break" ? "neutral" : st.tone;
  return (
    <DotPill tone={tone} hollow={status === "off_duty"}>
      {st.label}
    </DotPill>
  );
}

const onTimeTone = (v: number | null) => (v === null ? "ink" : v < 0.9 ? "bad" : v < 0.95 ? "warn" : "ok");

/** Where the driver is in their work: the current load's lane and ETA, or their home terminal. */
function Whereabouts({ d, tz }: { d: Driver; tz: string }) {
  const s = d.current_shipment;
  if (!s)
    return (
      <span className="block leading-tight">
        <span className="block truncate">{d.home_base || "—"}</span>
        <span className="text-[12px] text-muted">{d.onboarding ? "Onboarding" : "No load"}</span>
      </span>
    );
  const late = s.delay_minutes > 0;
  return (
    <span className="block leading-tight">
      <span className="block truncate">
        {s.origin_city} → {s.destination_city}
      </span>
      <span className={clsx("text-[12px]", late ? "text-bad" : s.risk_level !== "low" ? "text-warn" : "text-muted")}>
        {late ? `Late ${s.delay_minutes} min · ` : s.risk_level !== "low" ? "At risk · " : ""}
        {s.eta ? `ETA ${fmtTime(s.eta, tz)}` : "ETA not tracked"}
      </span>
    </span>
  );
}

function Licence({ d }: { d: Driver }) {
  if (d.onboarding) {
    const done = d.checks.filter((c) => c.status === "done").length;
    return (
      <span className="block leading-tight">
        <span className="block text-warn">
          {done} of {d.checks.length} checks
        </span>
        <span className="text-[12px] text-muted">Onboarding</span>
      </span>
    );
  }
  const cls = [d.license_class, ...(d.endorsements ?? []).map((e) => e[0]!.toUpperCase())].filter(Boolean).join(" · ") || "—";
  return d.alerts.length ? (
    <span className="block leading-tight" title={d.alerts.join("\n")}>
      <span className="block">{cls}</span>
      <span className="flex items-center gap-1 truncate text-[12px] text-warn">
        <AlertTriangle size={12} className="shrink-0" /> {d.alerts[0]}
      </span>
    </span>
  ) : (
    <span className="block leading-tight">
      <span className="block">{cls}</span>
      <span className="text-[12px] text-muted">No alerts</span>
    </span>
  );
}

function DriverCard({ d }: { d: Driver }) {
  const s = d.current_shipment;
  return (
    <Link href={`/drivers/${d.id}`} className="group flex w-full flex-col gap-3 rounded-[20px] bg-panel p-4 transition-shadow hover:shadow-pop">
      <div className="flex items-center gap-3">
        <Avatar name={d.name} size={44} src={driverPhoto(d)} />
        <div className="flex min-w-0 flex-1 flex-col gap-1 leading-tight">
          <p className="truncate text-[14px] font-medium group-hover:text-brand">{d.name}</p>
          <p className="truncate text-[12px] text-muted">
            {d.code}
            {d.license_class ? ` · ${d.license_class}` : ""}
          </p>
        </div>
        <DriverStatus status={d.status} />
      </div>
      <dl className="flex w-full rounded-[10px] bg-white">
        {[
          ["On-time", pct(d.on_time_30d)],
          ["Loads · 30 d", String(d.deliveries_30d)],
          ["Vehicle", d.vehicle?.code ?? "—"],
        ].map(([k, v]) => (
          <div key={k} className="flex min-w-0 flex-1 flex-col-reverse gap-1 p-3">
            <dt className="truncate text-[12px] text-muted">{k}</dt>
            <dd className="num truncate text-[14px] font-medium">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="flex min-w-0 items-center gap-2 text-[12px] text-ink-2">
        <MapPin size={14} className="shrink-0 text-muted" />
        <span className="truncate">{s ? `${s.number} · ${s.origin_city} → ${s.destination_city}` : d.home_base || "No load"}</span>
      </p>
      <p className={clsx("flex min-w-0 items-center gap-2 text-[12px]", d.alerts.length || d.onboarding ? "text-warn" : "text-ink-2")}>
        {d.alerts.length || d.onboarding ? <AlertTriangle size={14} className="shrink-0" /> : <Truck size={14} className="shrink-0 text-muted" />}
        <span className="truncate">
          {d.onboarding
            ? `${d.checks.filter((c) => c.status === "done").length} of ${d.checks.length} onboarding checks done`
            : d.alerts.length
              ? d.alerts[0]
              : d.vehicle
                ? `${d.vehicle.code}${d.vehicle.kind ? ` · ${d.vehicle.kind}` : ""}`
                : "No usual vehicle"}
        </span>
      </p>
    </Link>
  );
}

/** The time this request is rendered (server component). */
const requestTime = () => Date.now();

export default async function DriversPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  const status = TABS.find((t) => t === sp.status) ?? "all";
  const view = sp.view === "cards" ? "cards" : sp.view === "map" ? "map" : "table";
  const rows = ROWS.includes(Number(sp.rows)) ? Number(sp.rows) : 10;
  let data: DriverPage;
  let me: Me;
  try {
    [data, me] = await Promise.all([api.drivers({ status: status === "all" ? undefined : status, q: sp.q }), getMe()]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Network / Drivers" title="Drivers" />
        <ApiErrorState error={e} />
      </>
    );
  }
  // The Dispatch agent's top open suggestion, shown beside the tabs like the reference's hint.
  const hint: Suggestion | undefined = await api
    .suggestions({ agent: "dispatch", status: "open", limit: 1 })
    .then((r) => r.items[0])
    .catch(() => undefined);
  const c = data.counts;
  const onDuty = c.driving + c.assigned + c.available;
  const roster = c.all - c.onboarding;
  // The KPI is fleet-wide, so a filtered list needs the whole roster for it.
  const everyone = status === "all" && !sp.q ? data.items : ((await api.drivers().catch(() => null))?.items ?? data.items);
  const withAlerts = everyone.filter((d) => d.alerts.length > 0).length;
  // Hours of service and truck GPS from Samsara or Motive, when one is connected.
  const liveData = await api.telematicsLive().catch(() => null);
  const live = liveIndex(liveData);
  const showHos = live.drivers.size > 0;
  const now = requestTime();
  const pages = Math.max(1, Math.ceil(data.items.length / rows));
  const page = Math.min(Math.max(1, Number(sp.page) || 1), pages);
  const shown = data.items.slice((page - 1) * rows, page * rows);
  const href = (patch: Partial<SP>) => {
    const next: SP = { status: status === "all" ? undefined : status, q: sp.q, view: view === "table" ? undefined : view, rows: rows === 10 ? undefined : String(rows), ...patch };
    const p = new URLSearchParams(Object.entries(next).filter(([, v]) => v) as [string, string][]);
    return `/drivers${p.size ? `?${p}` : ""}`;
  };
  const exportQs = new URLSearchParams(Object.entries({ status: status === "all" ? "" : status, q: sp.q ?? "" }).filter(([, v]) => v));

  return (
    <>
      <Topbar
        breadcrumb="Network / Drivers"
        title="Drivers"
        actions={
          <>
            <form action="/drivers" className="relative hidden xl:block" role="search">
              {view !== "table" && <input type="hidden" name="view" value={view} />}
              {status !== "all" && <input type="hidden" name="status" value={status} />}
              <Search size={18} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" />
              <input
                name="q"
                defaultValue={sp.q}
                placeholder="Search drivers…"
                aria-label="Search drivers"
                className="h-11 w-[260px] rounded-full bg-panel pr-4 pl-11 text-[13px] outline-none placeholder:text-faint hover:bg-panel-2 focus:bg-white focus:ring-2 focus:ring-brand-200"
              />
            </form>
            <Segmented
              label="View"
              options={[
                { key: "table", label: "Table", href: href({ view: undefined, page: undefined }), active: view === "table" },
                { key: "cards", label: "Cards", href: href({ view: "cards", page: undefined }), active: view === "cards" },
                { key: "map", label: "Map", href: href({ view: "map", page: undefined }), active: view === "map" },
              ]}
            />
            <a href={`/api/drivers/export?${exportQs}`} className="inline-flex h-11 items-center gap-2 rounded-full border border-line-strong bg-white px-5 text-[13px] font-medium hover:bg-panel">
              <Download size={16} /> Export
            </a>
            {canOperate(me.role) && (
              <ButtonLink href="/drivers/new" variant="primary">
                <Plus size={18} /> Add driver
              </ButtonLink>
            )}
          </>
        }
      />

      <KpiRow
        items={[
          { label: "Drivers", value: String(roster), badge: c.onboarding ? <KpiBadge>+{c.onboarding}</KpiBadge> : undefined, note: c.onboarding ? `${c.onboarding} onboarding` : "on the roster" },
          { label: "On duty now", value: String(onDuty), badge: roster ? <KpiBadge tone="neutral">{Math.round((onDuty / roster) * 100)}%</KpiBadge> : undefined, note: "of roster" },
          { label: "Available", value: String(c.available), note: "ready for loads" },
          { label: "On-time, 30 days", value: pct(data.on_time_30d), note: `${data.deliveries_30d} deliveries` },
          (() => {
            const rated = everyone.filter((d) => d.rating != null && d.ratings > 0);
            const n = rated.reduce((k, d) => k + d.ratings, 0);
            const avg = n ? rated.reduce((k, d) => k + (d.rating ?? 0) * d.ratings, 0) / n : null;
            return { label: "Avg rating · 90 days", value: avg != null ? avg.toFixed(1) : "—", note: n ? `${n} delivery ratings` : "No ratings yet" };
          })(),
          {
            label: "Compliance alerts",
            value: String(withAlerts),
            badge: withAlerts ? <KpiBadge tone="warn">Needs action</KpiBadge> : undefined,
            note: withAlerts ? "licence or medical expiring" : "nothing expiring",
          },
        ]}
      />

      <div className="mb-5 flex items-end justify-between gap-4 border-b border-line">
        <nav className="flex gap-7" aria-label="Driver status">
          {TABS.filter((t) => t !== "onboarding" || c.onboarding > 0).map((t) => (
            <TabLink key={t} href={href({ status: t === "all" ? undefined : t, page: undefined })} active={status === t} count={c[t]}>
              {t === "all" ? "All" : DRIVER_STATUS[t]!.label}
            </TabLink>
          ))}
        </nav>
        {hint && (
          <Link
            href={hint.href || "/dispatch"}
            className="mb-2.5 flex h-7 max-w-[420px] min-w-0 items-center gap-2 rounded-full bg-brand-50 pr-3 pl-1 text-[12px] font-medium text-brand hover:bg-brand-100"
            title={hint.body}
          >
            <AgentOrb size={20} />
            <span className="truncate">Dispatch agent: {hint.title}</span>
          </Link>
        )}
      </div>

      {view === "map" ? (
        <DriversMap drivers={data.items} now={now} gps={live.vehicles} />
      ) : view === "cards" ? (
        <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {shown.map((d) => (
              <DriverCard key={d.id} d={d} />
            ))}
            {shown.length === 0 && <p className="col-span-full rounded-3xl bg-panel py-14 text-center text-muted">No drivers here.</p>}
          </div>
          {pages > 1 && (
            <TableFrame className="mt-4">
              <TableFooter page={page} pages={pages} rows={rows} rowOptions={ROWS} total={data.items.length} noun="drivers" pageHref={(p) => href({ page: p === 1 ? undefined : String(p) })} rowsHref={(r) => href({ rows: r === 10 ? undefined : String(r), page: undefined })} />
            </TableFrame>
          )}
        </>
      ) : (
        <TableFrame>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1080px] table-fixed border-collapse text-[13px]">
              <colgroup>
                <col className="w-[24%]" />
                <col className="w-[110px]" />
                <col />
                <col className="w-[110px]" />
                <col className="w-[120px]" />
                <col className="w-[90px]" />
                <col className="w-[110px]" />
                <col className="w-[22%]" />
              </colgroup>
              <thead>
                <tr className={theadRowClass}>
                  <th className={thClass}>Driver</th>
                  <th className={thClass}>Status</th>
                  <th className={thClass}>Current load</th>
                  <th className={thClass}>Shipment</th>
                  <th className={thClass}>On-time · 30 d</th>
                  <th className={thClass}>Rating</th>
                  {showHos && <th className={thClass}>Drive left</th>}
                  <th className={thClass}>Vehicle</th>
                  <th className={thClass}>Licence</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((d) => (
                  <tr key={d.id} className={clsx(trClass, "h-15")}>
                    <td className={tdClass}>
                      <Link href={`/drivers/${d.id}`} className="group flex min-w-0 items-center gap-3">
                        <Avatar name={d.name} size={28} src={driverPhoto(d)} />
                        <span className="min-w-0 leading-tight">
                          <span className="block truncate font-medium group-hover:text-brand">{d.name}</span>
                          <span className="text-[12px] text-muted">{d.code}</span>
                        </span>
                      </Link>
                    </td>
                    <td className={tdClass}>
                      <DriverStatus status={d.status} />
                    </td>
                    <td className={tdClass}>
                      <Whereabouts d={d} tz={tz} />
                    </td>
                    <td className={tdClass}>
                      {d.current_shipment ? (
                        <Link href={`/shipments/${d.current_shipment.id}`} className="num text-brand hover:underline">
                          {d.current_shipment.number}
                        </Link>
                      ) : (
                        <span className="text-muted">None</span>
                      )}
                    </td>
                    <td className={tdClass}>
                      <span className="flex flex-col gap-2">
                        <span className={clsx("num", d.on_time_30d === null ? "text-muted" : d.on_time_30d < 0.9 ? "text-bad" : d.on_time_30d < 0.95 ? "text-warn" : "")}>
                          {pct(d.on_time_30d)}
                          <span className="ml-1 text-[12px] text-muted">· {d.deliveries_30d}</span>
                        </span>
                        <Meter value={d.on_time_30d ?? 0} tone={onTimeTone(d.on_time_30d)} />
                      </span>
                    </td>
                    <td className={tdClass}>
                      {d.rating != null ? (
                        <span className="num flex items-center gap-1" title={`${d.ratings} delivery ratings, last 90 days`}>
                          <Star size={13} className="fill-[#f5b301] text-[#f5b301]" /> {d.rating.toFixed(1)}
                        </span>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    {showHos && (
                      <td className={tdClass}>
                        {(() => {
                          const h = live.drivers.get(d.id);
                          if (!h) return <span className="text-muted">—</span>;
                          const low = h.drive_left_s != null && h.drive_left_s < 3600;
                          return (
                            <span className="block leading-tight" title={`${hosLine(h)} · from the ELD ${ago(h.recorded_at, now)}`}>
                              <span className={clsx("num block", low && "text-bad")}>{hm(h.drive_left_s)}</span>
                              <span className="block truncate text-[12px] text-muted">{ELD_DUTY[h.duty_status] ?? "ELD"}</span>
                            </span>
                          );
                        })()}
                      </td>
                    )}
                    <td className={tdClass}>
                      {d.vehicle ? (
                        <Link href={`/vehicles/${d.vehicle.id}`} className="block leading-tight hover:text-brand">
                          <span className="block">{d.vehicle.code}</span>
                          <span className="block truncate text-[12px] text-muted">{d.vehicle.kind || "—"}</span>
                        </Link>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td className={tdClass}>
                      <Licence d={d} />
                    </td>
                  </tr>
                ))}
                {shown.length === 0 && (
                  <tr>
                    <td colSpan={showHos ? 9 : 8} className="py-14 text-center text-muted">
                      No drivers here.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <TableFooter page={page} pages={pages} rows={rows} rowOptions={ROWS} total={data.items.length} noun="drivers" pageHref={(p) => href({ page: p === 1 ? undefined : String(p) })} rowsHref={(r) => href({ rows: r === 10 ? undefined : String(r), page: undefined })} />
        </TableFrame>
      )}
    </>
  );
}
