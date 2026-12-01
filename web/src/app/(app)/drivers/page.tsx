import clsx from "clsx";
import { AlertTriangle, Download, LayoutGrid, List, Plus } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar, ButtonLink, Pill, StatusPill, TabLink } from "@/components/ui";
import { api, getMe, type Driver, type DriverPage, type Me } from "@/lib/api";
import { DRIVER_STATUS, pct } from "@/lib/fleet";
import { fmtTime } from "@/lib/format";
import { canOperate } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Drivers" };

const TABS = ["all", "driving", "assigned", "available", "on_break", "off_duty", "onboarding"] as const;
const ROWS = [10, 25, 50];

type SP = { status?: string; q?: string; view?: string; page?: string; rows?: string };

function Kpi({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="flex-1 border-r border-line pr-6 last:border-0">
      <p className="eyebrow">{label}</p>
      <p className="num mt-1 text-[32px] tracking-[-0.02em]">{value}</p>
      <p className="text-[13px] text-muted">{note}</p>
    </div>
  );
}

function Load({ d, tz }: { d: Driver; tz: string }) {
  const s = d.current_shipment;
  if (!s) return <span className="text-[13.5px] text-muted">{d.home_base || "—"}</span>;
  return (
    <Link href={`/shipments/${s.id}`} className="block leading-tight hover:text-brand">
      <span className="flex items-center gap-2">
        <span className="font-mono text-[13.5px] font-medium">{s.number}</span>
        <StatusPill status={s.status} risk_level={s.risk_level} delay_minutes={s.delay_minutes} />
      </span>
      <span className="text-[13px] text-muted">
        {s.origin_city} → {s.destination_city} · ETA {fmtTime(s.eta, tz)}
      </span>
    </Link>
  );
}

function Licence({ d }: { d: Driver }) {
  if (d.onboarding) {
    const done = d.checks.filter((c) => c.status === "done").length;
    return <span className="text-[13px] text-warn">{done} of {d.checks.length} checks done</span>;
  }
  return d.alerts.length ? (
    <span className="flex items-center gap-1.5 text-[13px] text-warn" title={d.alerts.join("\n")}>
      <AlertTriangle size={14} /> {d.alerts[0]}
    </span>
  ) : (
    <span className="text-[13px] text-muted">{[d.license_class, ...(d.endorsements ?? []).map((e) => e[0]!.toUpperCase())].filter(Boolean).join(" · ") || "—"}</span>
  );
}

export default async function DriversPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  const status = TABS.find((t) => t === sp.status) ?? "all";
  const view = sp.view === "cards" ? "cards" : "table";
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
  const c = data.counts;
  const onDuty = c.driving + c.assigned + c.available;
  const roster = c.all - c.onboarding;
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
            <form action="/drivers" className="relative hidden xl:block">
              {view === "cards" && <input type="hidden" name="view" value="cards" />}
              <input
                name="q"
                defaultValue={sp.q}
                placeholder="Search drivers…"
                aria-label="Search drivers"
                className="h-11 w-[240px] rounded-full bg-panel px-5 text-[14.5px] outline-none placeholder:text-faint focus:bg-white focus:ring-2 focus:ring-brand-200"
              />
            </form>
            <nav className="flex h-11 items-center rounded-full bg-panel p-1" aria-label="View">
              {[
                { v: "table", icon: <List size={16} />, label: "Table" },
                { v: "cards", icon: <LayoutGrid size={16} />, label: "Cards" },
              ].map((o) => (
                <Link key={o.v} href={href({ view: o.v === "table" ? undefined : o.v, page: undefined })} aria-current={view === o.v} className={clsx("flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[13.5px]", view === o.v ? "bg-white font-medium shadow-card" : "text-muted hover:text-ink")}>
                  {o.icon} {o.label}
                </Link>
              ))}
            </nav>
            <a href={`/api/drivers/export?${exportQs}`} className="inline-flex h-11 items-center gap-2 rounded-full border border-line-strong bg-white px-5 text-[14.5px] font-medium hover:bg-panel">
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

      <div className="mb-7 flex gap-6">
        <Kpi label="Drivers" value={String(roster)} note={c.onboarding ? `+${c.onboarding} onboarding` : "On the roster"} />
        <Kpi label="On duty now" value={String(onDuty)} note={roster ? `${Math.round((onDuty / roster) * 100)}% of roster` : "—"} />
        <Kpi label="Available" value={String(c.available)} note="Ready for a load" />
        <Kpi label="On-time, 30 days" value={pct(data.on_time_30d)} note={`${data.deliveries_30d} deliveries`} />
        <Kpi label="Driving" value={String(c.driving)} note="On a load right now" />
      </div>

      <nav className="mb-5 flex gap-8 border-b border-line" aria-label="Driver status">
        {TABS.filter((t) => t !== "onboarding" || c.onboarding > 0).map((t) => (
          <TabLink key={t} href={href({ status: t === "all" ? undefined : t, page: undefined })} active={status === t} count={c[t]}>
            {t === "all" ? "All" : DRIVER_STATUS[t]!.label}
          </TabLink>
        ))}
      </nav>

      {view === "cards" ? (
        <div className="grid grid-cols-3 gap-4 2xl:grid-cols-4">
          {shown.map((d) => {
            const st = DRIVER_STATUS[d.status]!;
            return (
              <Link key={d.id} href={`/drivers/${d.id}`} className="group rounded-3xl bg-panel p-5 hover:bg-panel-2">
                <div className="flex items-start gap-3">
                  <Avatar name={d.name} size={44} />
                  <div className="min-w-0 flex-1 leading-tight">
                    <p className="truncate font-medium group-hover:text-brand">{d.name}</p>
                    <p className="font-mono text-[12.5px] text-muted">
                      {d.code}
                      {d.license_class ? ` · ${d.license_class}` : ""}
                    </p>
                  </div>
                  <Pill tone={st.tone}>{st.label}</Pill>
                </div>
                <div className="mt-4 grid grid-cols-3 gap-2 rounded-2xl bg-white p-3 text-center">
                  <div>
                    <p className="eyebrow">On-time</p>
                    <p className="num mt-0.5 text-[15px]">{pct(d.on_time_30d)}</p>
                  </div>
                  <div>
                    <p className="eyebrow">Loads</p>
                    <p className="num mt-0.5 text-[15px]">{d.deliveries_30d}</p>
                  </div>
                  <div>
                    <p className="eyebrow">Vehicle</p>
                    <p className="mt-0.5 text-[15px]">{d.vehicle?.code ?? "—"}</p>
                  </div>
                </div>
                <p className="mt-3 truncate text-[13px] text-muted">
                  {d.current_shipment ? `${d.current_shipment.number} · ${d.current_shipment.origin_city} → ${d.current_shipment.destination_city}` : d.home_base || "No load"}
                </p>
                <div className="mt-2">
                  <Licence d={d} />
                </div>
              </Link>
            );
          })}
          {shown.length === 0 && <p className="col-span-full rounded-3xl bg-panel py-14 text-center text-muted">No drivers here.</p>}
        </div>
      ) : (
        <div className="overflow-hidden rounded-3xl bg-panel p-1.5">
          <table className="w-full border-separate border-spacing-0 text-left text-[14.5px]">
            <thead>
              <tr className="eyebrow">
                <th className="py-4 pl-5 font-medium">Driver</th>
                <th className="py-4 pr-4 font-medium">Status</th>
                <th className="py-4 pr-4 font-medium">Current load</th>
                <th className="py-4 pr-4 font-medium">On-time · 30 d</th>
                <th className="py-4 pr-4 font-medium">Vehicle</th>
                <th className="py-4 pr-5 font-medium">Licence</th>
              </tr>
            </thead>
            <tbody className="bg-white">
              {shown.map((d, i) => {
                const st = DRIVER_STATUS[d.status]!;
                const td = clsx("py-3.5 pr-4 align-middle", i > 0 && "border-t border-line");
                return (
                  <tr key={d.id} className="hover:bg-[#fafafb]">
                    <td className={clsx(td, "pl-5")}>
                      <Link href={`/drivers/${d.id}`} className="group flex items-center gap-3">
                        <Avatar name={d.name} size={36} />
                        <span className="leading-tight">
                          <span className="block font-medium group-hover:text-brand">{d.name}</span>
                          <span className="font-mono text-[12.5px] text-muted">{d.code}</span>
                        </span>
                      </Link>
                    </td>
                    <td className={td}>
                      <Pill tone={st.tone}>{st.label}</Pill>
                    </td>
                    <td className={td}>
                      <Load d={d} tz={tz} />
                    </td>
                    <td className={td}>
                      <span className={clsx("num", d.on_time_30d !== null && d.on_time_30d < 0.95 && "text-warn")}>{pct(d.on_time_30d)}</span>
                      <span className="block text-[12.5px] text-muted">{d.deliveries_30d} deliveries</span>
                    </td>
                    <td className={td}>
                      {d.vehicle ? (
                        <Link href={`/vehicles/${d.vehicle.id}`} className="leading-tight hover:text-brand">
                          <span className="block font-medium">{d.vehicle.code}</span>
                          <span className="text-[12.5px] text-muted">{d.vehicle.kind}</span>
                        </Link>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td className={clsx(td, "pr-5")}>
                      <Licence d={d} />
                    </td>
                  </tr>
                );
              })}
              {shown.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-14 text-center text-muted">
                    No drivers here.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-4 flex items-center justify-between px-2 text-[13.5px] text-muted">
        <span>
          Showing <span className="num font-medium text-ink">{data.items.length ? `${(page - 1) * rows + 1}–${Math.min(page * rows, data.items.length)}` : 0}</span> of {data.items.length} drivers
        </span>
        <span className="flex items-center gap-1">
          <span className="mr-2 flex items-center gap-1">
            Rows
            {ROWS.map((r) => (
              <Link key={r} href={href({ rows: r === 10 ? undefined : String(r), page: undefined })} className={clsx("rounded-full px-2.5 py-1", r === rows ? "bg-panel font-medium text-ink" : "hover:bg-panel")}>
                {r}
              </Link>
            ))}
          </span>
          {page > 1 && (
            <Link href={href({ page: String(page - 1) })} className="rounded-full px-3 py-1.5 hover:bg-panel hover:text-ink">
              Previous
            </Link>
          )}
          <span className="px-2">
            Page {page} of {pages}
          </span>
          {page < pages && (
            <Link href={href({ page: String(page + 1) })} className="rounded-full px-3 py-1.5 font-medium text-ink hover:bg-panel">
              Next
            </Link>
          )}
        </span>
      </div>
    </>
  );
}
