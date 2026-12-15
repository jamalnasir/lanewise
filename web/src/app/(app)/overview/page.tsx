import { Plus } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DriverTimeline } from "@/components/DriverTimeline";
import {
  ExpiringSoon,
  FlaggedShipment,
  Kpi,
  KpiStrip,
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
import { AgentOrb, ButtonLink } from "@/components/ui";
import { api, getMe, type DashboardHome } from "@/lib/api";
import { fmtDateWith, fmtInt, greeting } from "@/lib/format";
import { signed } from "@/lib/home";
import { can, canOperate, isAdmin } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Overview" };
// Moved from the home page: the home page is now the Today queue.

const TIMELINE_ROWS = 6;

const value = <T,>(r: PromiseSettledResult<T>): T | null => (r.status === "fulfilled" ? r.value : null);

/** Chip "+8%" (or "+3" when last week was zero) and "vs 12 last Tuesday", or a plain note without history. */
function versus(now: number, then: number | null | undefined, weekday: string, prefix: string, moreIsGood: boolean): KpiCompare {
  if (then === null || then === undefined) return { text: `${prefix}No history for last ${weekday} yet` };
  const d = now - then;
  const chip = then > 0 ? `${d > 0 ? "+" : d < 0 ? "−" : "±"}${Math.abs(Math.round((d / then) * 100))}%` : signed(d);
  return {
    chip,
    title: `${signed(d)} vs last ${weekday}`,
    tone: !moreIsGood || d === 0 ? "neutral" : d > 0 ? "ok" : "warn",
    text: `${prefix}vs ${fmtInt(then)} last ${weekday}`,
  };
}

export default async function OverviewPage() {
  const tz = await getTimeZone();
  const me = await getMe();
  const firstName = me.user.name.split(" ")[0];
  const now = new Date();
  const dateLine = fmtDateWith(now, tz, { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).replace(
    " at ",
    " · ",
  );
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
    { label: "At risk", count: k.at_risk, note: "May miss their delivery window", href: "/shipments?view=at_risk", area: "shipments", tone: "warn" },
    { label: "Delayed", count: k.delayed, note: "Running behind plan", href: "/shipments?view=delayed", area: "shipments", tone: "warn" },
    { label: "Failed deliveries", count: home.stopped.length, note: "Need a redelivery", href: "/exceptions", area: "exceptions", tone: "bad" },
    { label: "Unread conversations", count: inboxCounts?.unread ?? 0, note: "Customers, drivers and team", href: "/inbox", area: "inbox" },
    { label: "AI drafts to review", count: inboxCounts?.ai_drafts ?? 0, note: "Replies written by the agents", href: "/inbox?tab=ai", area: "inbox" },
    { label: "Orders to ship", count: value(orders)?.counts.open ?? 0, note: "From your stores", href: "/orders", area: "warehouse" },
    { label: "Returns to review", count: value(returns)?.counts.requested ?? 0, note: "Requested by buyers", href: "/returns", area: "returns" },
    {
      label: "Drivers onboarding",
      count: home.attention.drivers_onboarding,
      note: "Checks to finish before dispatch",
      href: "/drivers?status=onboarding",
      area: "fleet",
    },
    {
      label: "Service due",
      count: home.attention.vehicles_service_due,
      note: "Vehicles due within 7 days",
      href: "/vehicles?f=service_due",
      area: "fleet",
      tone: "warn",
    },
  ];
  // Only what this role can open.
  const todayShown = today.filter((i) => !i.area || can(me.access, i.area));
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
            {can(me.access, "agents") && (
              <Link
                href="/agents"
                className="flex h-10 items-center gap-2 rounded-full bg-brand-50 pr-4 pl-2 text-[12px] font-medium hover:bg-brand-100"
                title="Open the AI agents"
              >
                <AgentOrb size={26} />
                <span className="num">
                  Monitoring {fmtInt(k.active)} load{k.active === 1 ? "" : "s"}
                </span>
                <span aria-hidden className="h-3 w-px bg-brand-200" />
                <span className="num text-brand-600">
                  {b.approvals} approval{b.approvals === 1 ? "" : "s"}
                </span>
              </Link>
            )}
            {can(me.access, "shipments", "edit") && (
              <ButtonLink href="/shipments/new" variant="primary">
                <Plus size={18} /> New shipment
              </ButtonLink>
            )}
          </>
        }
      />

      <div className="flex flex-col gap-5">
        <KpiStrip>
          {[
            <Kpi
              key="active"
              label="Active shipments"
              value={fmtInt(k.active)}
              compare={versus(k.active, k.active_last_week, weekday, "", false)}
              href="/shipments"
            />,
            <Kpi
              key="transit"
              label="In transit"
              value={fmtInt(k.in_transit)}
              compare={{
                chip: `${k.active ? Math.round((k.in_transit / k.active) * 100) : 0}%`,
                title: "Share of active shipments",
                text: `${fmtInt(k.vehicles_on_road)} vehicle${k.vehicles_on_road === 1 ? "" : "s"} on road`,
              }}
              href="/shipments?view=in_transit"
            />,
            <Kpi
              key="delivered"
              label="Delivered today"
              value={fmtInt(k.delivered_today)}
              compare={versus(k.delivered_today, k.delivered_last_week, weekday, `of ${fmtInt(k.due_today)} due · `, true)}
              href="/shipments?view=delivered"
            />,
            <Kpi
              key="delayed"
              label="Delayed"
              value={fmtInt(k.delayed)}
              compare={
                k.delayed
                  ? { chip: `+${k.worst_delay_minutes}m`, tone: "bad", title: "Worst delay", text: `worst ${k.worst_delay_minutes} min late` }
                  : { text: "nothing running late" }
              }
              href="/shipments?view=delayed"
            />,
            <Kpi
              key="risk"
              label="At risk"
              value={fmtInt(k.at_risk)}
              compare={b.last_run_at ? { chip: "AI watching", tone: "brandSolid", text: "may miss their window" } : { text: "may miss their window" }}
              href="/shipments?view=at_risk"
            />,
            <Kpi
              key="exceptions"
              label="Exceptions"
              value={fmtInt(k.exceptions)}
              compare={{
                chip: k.exceptions_critical ? `${k.exceptions_critical} critical` : undefined,
                tone: "bad",
                text: `${k.exceptions_high} high · shipments, stores, fleet`,
              }}
              href="/exceptions"
            />,
          ]}
        </KpiStrip>

        <div className="flex flex-col gap-5 xl:flex-row">
          {home.featured ? <FlaggedShipment f={home.featured} tz={tz} /> : <NoFlaggedShipment />}
          <OperationsBrief b={b} tz={tz} canRun={canOperate(me.role)} />
        </div>

        <div className="flex flex-col gap-5 xl:min-h-[420px] xl:flex-row">
          <NetworkMap home={home} locations={value(company)?.locations ?? []} featuredId={home.featured?.shipment.id} />
          {can(me.access, "dispatch") && (
            <section className="flex min-w-0 flex-col gap-2 rounded-3xl bg-panel px-3 pt-4 pb-2 xl:flex-1">
              <div className="flex items-start justify-between gap-4 px-2">
                <div className="min-w-0">
                  <h2 className="text-[15px] font-medium">Dispatch timeline</h2>
                  <p className="truncate text-[12px] text-muted">
                    {td ? `${Math.min(TIMELINE_ROWS, td.rows.length)} of ${fmtInt(td.rows.length)} drivers · ` : ""}Open loads and the latest delivery
                    · AI suggestions are dashed
                  </p>
                </div>
                <Link href="/dispatch" className="mt-1.5 shrink-0 text-[12px] font-medium text-brand">
                  Open dispatch →
                </Link>
              </div>
              {td ? (
                <div className="overflow-x-auto">
                  <div className="min-w-[640px]">
                    <DriverTimeline data={td} maxRows={TIMELINE_ROWS} focus="today" legend={false} />
                  </div>
                </div>
              ) : (
                <p className="rounded-2xl bg-white p-8 text-center text-[13px] text-muted">The dispatch timeline couldn&apos;t load.</p>
              )}
            </section>
          )}
        </div>

        <div className="grid grid-cols-12 gap-5">
          <NeedsYouToday items={todayShown} className={bottom} />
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
      </div>
    </>
  );
}
