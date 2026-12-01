import clsx from "clsx";
import { Download } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { ApplyRouteButton } from "@/components/routes/ApplyRouteButton";
import { Topbar } from "@/components/shell/Topbar";
import { buttonClass, Pill } from "@/components/ui";
import { api, getMe, type DriverPage, type Me, type RoutePlan, type RoutePlanSummary, type Suggestion, type VehiclePage } from "@/lib/api";
import { hm } from "@/lib/clock";
import { canOperate } from "@/lib/roles";
import { roadPaths } from "@/lib/routing";
import { getTimeZone } from "@/lib/timezone";

import { NewRouteButton, RoutePlanner } from "./RoutePlanner";

export const metadata = { title: "Routes" };

const RANGES = [
  { key: "today", label: "Today", title: "Today", days: [0, 0] },
  { key: "tomorrow", label: "Tomorrow", title: "Tomorrow", days: [1, 1] },
  { key: "week", label: "Week", title: "Today and the next 6 days", days: [0, 6] },
] as const;
type Range = (typeof RANGES)[number];

function localDate(tz: string, offsetDays = 0) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(Date.now() + offsetDays * 86400000),
  );
}

/** "Today, Dec 2", "Tomorrow, Dec 3" or "Fri, Dec 4" for a plan date (YYYY-MM-DD). */
function dayLabel(date: string, today: string, tomorrow: string) {
  const d = new Date(`${date}T12:00:00Z`);
  const md = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(d);
  if (date === today) return `Today, ${md}`;
  if (date === tomorrow) return `Tomorrow, ${md}`;
  return `${new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short" }).format(d)}, ${md}`;
}

/** The Route agent's open suggestion for a plan ("resequence_route"), if any. */
function routeSuggestion(suggestions: Suggestion[], plan: { id: string; code: string }) {
  return suggestions.find((s) => s.kind === "resequence_route" && (s.action.plan_id === plan.id || s.ref === plan.code));
}

export default async function RoutesPage({ searchParams }: { searchParams: Promise<{ range?: string; plan?: string }> }) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  const span = (r: Range) => [localDate(tz, r.days[0]), localDate(tz, r.days[1])] as const;
  let plans: RoutePlanSummary[];
  let me: Me;
  let drivers: DriverPage;
  let vehicles: VehiclePage;
  let suggestions: Suggestion[];
  let range: Range = RANGES.find((r) => r.key === sp.range) ?? RANGES[1];
  try {
    [plans, me, drivers, vehicles, suggestions] = await Promise.all([
      api.routePlans(...span(range)),
      getMe(),
      api.drivers(),
      api.vehicles(),
      api
        .suggestions({ agent: "route", status: "open", limit: 50 })
        .then((p) => p.items)
        .catch(() => [] as Suggestion[]),
    ]);
    // With no range picked, show tomorrow's routes as the reference does; when there are none,
    // fall back to today's and then the week's so the planner doesn't open empty.
    if (!sp.range && plans.length === 0) {
      for (const r of [RANGES[0], RANGES[2]]) {
        const found = await api.routePlans(...span(r));
        if (found.length) {
          range = r;
          plans = found;
          break;
        }
      }
    }
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Operations / Routes" title="Route optimization" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const selectedId = plans.find((p) => p.id === sp.plan)?.id ?? sp.plan ?? plans[0]?.id;
  let plan: RoutePlan | null = null;
  if (selectedId) {
    try {
      plan = await api.routePlan(selectedId);
    } catch {
      plan = null;
    }
  }
  const suggestion = plan ? routeSuggestion(suggestions, plan) : undefined;
  let currentRoad: [number, number][] = [];
  let proposedRoad: [number, number][] | null = null;
  let agentRoad: [number, number][] | null = null;
  if (plan) {
    const depot: [number, number] = [plan.depot_lng, plan.depot_lat];
    const path = (stops: RoutePlan["current"]) => [depot, ...stops.map((s) => [s.lng, s.lat] as [number, number]), depot];
    // The Route agent's order (stop ids), drawn on the map until Compare computes its numbers.
    const byId = new Map(plan.current.map((s) => [s.id, s]));
    const order = Array.isArray(suggestion?.action.order) ? (suggestion.action.order as string[]) : [];
    const agentStops = order.map((id) => byId.get(id)).filter((s) => s !== undefined);
    const showAgent = !plan.proposed && agentStops.length === plan.current.length && agentStops.length > 1;
    const [cur, second] = await roadPaths(plan.proposed ? [path(plan.current), path(plan.proposed)] : showAgent ? [path(plan.current), path(agentStops)] : [path(plan.current)]);
    currentRoad = cur ?? [];
    if (plan.proposed) proposedRoad = second ?? null;
    else if (showAgent) agentRoad = second ?? null;
  }
  const driverOptions = drivers.items.filter((d) => !d.onboarding).map((d) => ({ id: d.id, label: d.name }));
  const vehicleOptions = vehicles.items.filter((v) => v.status === "in_service").map((v) => ({ id: v.id, label: v.kind ? `${v.code} · ${v.kind}` : v.code }));
  const now = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
  const nowMinutes = Number(now.slice(0, 2)) * 60 + Number(now.slice(3, 5));
  const today = localDate(tz);
  const tomorrow = localDate(tz, 1);
  const canManage = canOperate(me.role);
  // The agent's suggestion and the planner's proposal are the same change when the orders match.
  const sameOrder =
    !!plan?.proposed && !!suggestion && JSON.stringify(plan.proposed.map((s) => s.id)) === JSON.stringify(suggestion.action.order);
  const choices = plans.map((p) => ({
    id: p.id,
    href: `/routes?range=${range.key}&plan=${p.id}`,
    title: `${p.code} · ${p.name}`,
    detail: `${dayLabel(p.plan_date, today, tomorrow)} · ${hm(p.depart_time)} · ${p.stops} stops · ${p.driver?.label ?? "no driver"}`,
    flagged: p.has_proposal || !!routeSuggestion(suggestions, p),
  }));

  return (
    <>
      <Topbar
        breadcrumb={`Operations / Routes${plan ? ` / ${plan.code}` : ""}`}
        title="Route optimization"
        actions={
          <>
            <nav className="flex h-10 items-center rounded-full bg-panel p-1 text-[12px]" aria-label="Date range">
              {RANGES.map((r) => (
                <Link
                  key={r.key}
                  href={`/routes?range=${r.key}`}
                  title={r.title}
                  aria-current={range.key === r.key ? "page" : undefined}
                  className={clsx("flex h-8 items-center rounded-full px-3.5", range.key === r.key ? "bg-white font-medium shadow-card" : "text-muted hover:text-ink")}
                >
                  {r.label}
                </Link>
              ))}
            </nav>
            {plan && (
              <a href={`/api/route-plans/${plan.id}/manifest`} className={buttonClass("outline", "md", "!h-10 !px-4 !text-[12px]")}>
                <Download size={15} /> Export manifest
              </a>
            )}
            {canManage && plan && (plan.proposed || suggestion) && (
              <ApplyRouteButton planId={plan.id} code={plan.code} suggestionId={plan.proposed ? (sameOrder ? suggestion?.id : undefined) : suggestion?.id} />
            )}
            {canManage && <NewRouteButton drivers={driverOptions} vehicles={vehicleOptions} defaultDate={tomorrow} quiet={!!plan && !!(plan.proposed || suggestion)} />}
          </>
        }
      />

      {plan ? (
        <RoutePlanner
          key={`${plan.id}-${plan.has_proposal}-${plan.current.map((s) => s.id).join()}`}
          plan={plan}
          plans={choices}
          dayLabel={dayLabel(plan.plan_date, today, tomorrow)}
          applyLabel={plan.plan_date === today ? "Apply to today" : plan.plan_date === tomorrow ? "Apply to tomorrow" : "Apply new order"}
          suggestion={suggestion ?? null}
          sameOrder={sameOrder}
          currentRoad={currentRoad}
          proposedRoad={proposedRoad}
          agentRoad={agentRoad}
          drivers={driverOptions}
          vehicles={vehicleOptions}
          canManage={canManage}
          isToday={plan.plan_date === today}
          nowMinutes={nowMinutes}
        />
      ) : plans.length > 0 ? (
        <Pill tone="warn">That route couldn&apos;t be loaded.</Pill>
      ) : (
        <section className="flex min-h-[420px] flex-col items-center justify-center gap-1 rounded-3xl bg-panel p-10 text-center">
          <p className="text-[15px] font-medium">No routes {range.key === "week" ? "this week" : range.label.toLowerCase()}</p>
          <p className="text-[13px] text-muted">{canManage ? "Create one with New route, then add its stops." : "Routes appear here once they're planned."}</p>
        </section>
      )}
    </>
  );
}
