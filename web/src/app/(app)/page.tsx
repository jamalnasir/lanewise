import { Plus } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DriverTimeline } from "@/components/DriverTimeline";
import {
  ExpiringSoon,
  FlaggedShipment,
  Kpi,
  NeedsYouToday,
  NoFlaggedShipment,
  OperationsBrief,
  RecentActivity,
  TodaysDeliveries,
  type KpiCompare,
  type TodayItem,
} from "@/components/home/HomeWidgets";
import { NetworkMap } from "@/components/home/NetworkMap";
import { SearchBox, Topbar } from "@/components/shell/Topbar";
import { AgentOrb, ButtonLink, Panel } from "@/components/ui";
import { api, getMe, type DashboardHome } from "@/lib/api";
import { fmtDateWith, fmtInt, greeting } from "@/lib/format";
import { signed } from "@/lib/home";
import { canOperate, isAdmin } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Overview" };

const value = <T,>(r: PromiseSettledResult<T>): T | null => (r.status === "fulfilled" ? r.value : null);

/** "+3 vs 12 last Tuesday", or a plain note when there's no history that old. */
function versus(now: number, then: number | null | undefined, weekday: string, what: string, moreIsGood: boolean): KpiCompare {
  if (then === null || then === undefined) return { text: `No history for last ${weekday} yet` };
  const d = now - then;
  return { chip: signed(d), tone: !moreIsGood || d === 0 ? "neutral" : d > 0 ? "ok" : "warn", text: `vs ${fmtInt(then)} ${what}last ${weekday}` };
}

export default async function OverviewPage() {
  const tz = await getTimeZone();
  const me = await getMe();
  const firstName = me.user.name.split(" ")[0];
  const now = new Date();
  const dateLine = fmtDateWith(now, tz, { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).replace(" at ", " · ");
  const title = `${greeting(tz)}, ${firstName}`;
  const admin = isAdmin(me.role);

  let home: DashboardHome;
  try {
    home = await api.dashboardHome(tz);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb={dateLine} title={title} actions={<SearchBox />} />
        <ApiErrorState error={e} />
      </>
    );
  }
  const [timeline, company, inbox, orders, returns, audit] = await Promise.allSettled([
    api.dispatchTimeline(tz),
    api.company(),
    api.inboxCounts(),
    api.orders({ status: "open", limit: 1 }),
    api.returns({ status: "requested", limit: 1 }),
    admin ? api.audit({ days: 30, limit: 8 }) : Promise.resolve(null),
  ]);
  const k = home.kpis;
  const b = home.brief;
  const weekday = fmtDateWith(now, tz, { weekday: "long" });
  const inboxCounts = value(inbox);
  const auditPage = value(audit);

  const today: TodayItem[] = [
    { label: "At risk", count: k.at_risk, note: "May miss their delivery window", href: "/shipments?view=at_risk", tone: "warn" },
    { label: "Delayed", count: k.delayed, note: "Running behind plan", href: "/shipments?view=delayed", tone: "warn" },
    { label: "Failed deliveries", count: home.stopped.length, note: "Need a redelivery", href: "/exceptions", tone: "bad" },
    { label: "Unread conversations", count: inboxCounts?.unread ?? 0, note: "Customers, drivers and team", href: "/inbox" },
    { label: "AI drafts to review", count: inboxCounts?.ai_drafts ?? 0, note: "Replies written by the agents", href: "/inbox?tab=ai" },
    { label: "Orders to ship", count: value(orders)?.counts.open ?? 0, note: "From your stores", href: "/orders" },
    { label: "Returns to review", count: value(returns)?.counts.requested ?? 0, note: "Requested by buyers", href: "/returns" },
    { label: "Drivers onboarding", count: home.attention.drivers_onboarding, note: "Checks to finish before dispatch", href: "/drivers?status=onboarding" },
    { label: "Service due", count: home.attention.vehicles_service_due, note: "Vehicles due within 7 days", href: "/vehicles?f=service_due", tone: "warn" },
  ];
  const bottom = admin ? "col-span-12 md:col-span-6 xl:col-span-3" : "col-span-12 md:col-span-6 xl:col-span-4";
  const td = value(timeline);

  return (
    <>
      <Topbar
        breadcrumb={dateLine}
        title={title}
        subtitle="Here's what needs your attention across today's operation."
        actions={
          <>
            <SearchBox />
            <Link
              href="/agents"
              className="flex h-11 items-center gap-2 rounded-full bg-brand-50 pr-4 pl-1.5 text-[13.5px] font-medium text-brand hover:bg-brand-100"
              title="Open the AI agents"
            >
              <AgentOrb size={30} />
              <span className="num">
                Watching {fmtInt(k.active)} load{k.active === 1 ? "" : "s"} · {b.approvals} approval{b.approvals === 1 ? "" : "s"}
              </span>
            </Link>
            <ButtonLink href="/shipments/new" variant="primary">
              <Plus size={18} /> New shipment
            </ButtonLink>
          </>
        }
      />

      <div className="mb-8 grid grid-cols-2 gap-x-6 gap-y-5 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Active shipments" value={fmtInt(k.active)} note="Booked through out for delivery" compare={versus(k.active, k.active_last_week, weekday, "at this time ", false)} href="/shipments" />
        <Kpi
          label="In transit"
          value={fmtInt(k.in_transit)}
          note={`${k.active ? Math.round((k.in_transit / k.active) * 100) : 0}% of active`}
          compare={{ text: `${k.vehicles_on_road} vehicle${k.vehicles_on_road === 1 ? "" : "s"} on the road` }}
          href="/shipments?view=in_transit"
        />
        <Kpi label="Delivered today" value={fmtInt(k.delivered_today)} note={`of ${fmtInt(k.due_today)} due today`} compare={versus(k.delivered_today, k.delivered_last_week, weekday, "by now ", true)} href="/shipments?view=delivered" />
        <Kpi
          label="Delayed"
          value={fmtInt(k.delayed)}
          note="Running behind plan"
          compare={k.delayed ? { chip: `+${k.worst_delay_minutes}m`, tone: "bad", text: `Worst: ${k.worst_delay_minutes} min late` } : { text: "Nothing running late" }}
          href="/shipments?view=delayed"
        />
        <Kpi label="At risk" value={fmtInt(k.at_risk)} note="May miss their window" compare={{ text: k.at_risk ? "Flagged by risk or delay" : "Every load on plan" }} href="/shipments?view=at_risk" />
        <Kpi
          label="Exceptions"
          value={fmtInt(k.exceptions)}
          note={`${k.exceptions_critical} critical · ${k.exceptions_high} high`}
          compare={k.exceptions_critical ? { chip: `${k.exceptions_critical} critical`, tone: "bad", text: "Shipments, stores, fleet" } : { text: "Shipments, stores, fleet" }}
          href="/exceptions"
        />
      </div>

      <div className="grid grid-cols-12 gap-5">
        {home.featured ? <FlaggedShipment f={home.featured} tz={tz} /> : <NoFlaggedShipment />}
        <OperationsBrief b={b} tz={tz} canRun={canOperate(me.role)} />

        <NetworkMap home={home} locations={value(company)?.locations ?? []} featuredId={home.featured?.shipment.id} />
        <Panel className="col-span-12 min-w-0 p-7 xl:col-span-8">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <p className="text-[18px] font-medium">Dispatch timeline</p>
              <p className="text-[13.5px] text-muted">Today&apos;s loads by driver, from pickup window to ETA</p>
            </div>
            <Link href="/dispatch" className="shrink-0 text-[14px] font-medium text-brand">
              Open dispatch →
            </Link>
          </div>
          {td ? (
            <div className="overflow-x-auto">
              <div className="min-w-[640px]">
                <DriverTimeline data={td} maxRows={6} />
              </div>
            </div>
          ) : (
            <p className="rounded-2xl bg-white p-8 text-center text-[14px] text-muted">The dispatch timeline couldn&apos;t load.</p>
          )}
        </Panel>

        <NeedsYouToday items={today} className={bottom} />
        <TodaysDeliveries
          due={home.deliveries_today.due}
          delivered={home.deliveries_today.delivered}
          onTime={home.deliveries_today.on_time}
          rate={home.deliveries_today.rate}
          series={home.on_time_7d}
          className={bottom}
        />
        <ExpiringSoon items={home.compliance} className={bottom} />
        {admin && <RecentActivity items={auditPage ? auditPage.items : null} tz={tz} className={bottom} />}
      </div>
    </>
  );
}
