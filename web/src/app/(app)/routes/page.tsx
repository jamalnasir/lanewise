import clsx from "clsx";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { Pill } from "@/components/ui";
import { api, getMe, type DriverPage, type Me, type RoutePlan, type RoutePlanSummary, type VehiclePage } from "@/lib/api";
import { hm } from "@/lib/clock";
import { canOperate } from "@/lib/roles";
import { roadPaths } from "@/lib/routing";
import { getTimeZone } from "@/lib/timezone";

import { NewRouteButton, RoutePlanner } from "./RoutePlanner";

export const metadata = { title: "Routes" };

const RANGES = [
  { key: "today", label: "Today", days: [0, 0] },
  { key: "tomorrow", label: "Tomorrow", days: [1, 1] },
  { key: "week", label: "Next 7 days", days: [0, 6] },
] as const;

function localDate(tz: string, offsetDays = 0) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(Date.now() + offsetDays * 86400000),
  );
}

export default async function RoutesPage({ searchParams }: { searchParams: Promise<{ range?: string; plan?: string }> }) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  const range = RANGES.find((r) => r.key === sp.range) ?? RANGES[1];
  const from = localDate(tz, range.days[0]);
  const to = localDate(tz, range.days[1]);
  let plans: RoutePlanSummary[];
  let me: Me;
  let drivers: DriverPage;
  let vehicles: VehiclePage;
  try {
    [plans, me, drivers, vehicles] = await Promise.all([api.routePlans(from, to), getMe(), api.drivers(), api.vehicles()]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Operations / Routes" title="Routes" />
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
  let currentRoad: [number, number][] = [];
  let proposedRoad: [number, number][] | null = null;
  if (plan) {
    const depot: [number, number] = [plan.depot_lng, plan.depot_lat];
    const path = (stops: RoutePlan["current"]) => [depot, ...stops.map((s) => [s.lng, s.lat] as [number, number]), depot];
    const [cur, prop] = await roadPaths(plan.proposed ? [path(plan.current), path(plan.proposed)] : [path(plan.current)]);
    currentRoad = cur ?? [];
    proposedRoad = prop ?? null;
  }
  const driverOptions = drivers.items.filter((d) => !d.onboarding).map((d) => ({ id: d.id, label: d.name }));
  const vehicleOptions = vehicles.items.filter((v) => v.status === "in_service").map((v) => ({ id: v.id, label: v.kind ? `${v.code} · ${v.kind}` : v.code }));
  const now = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
  const nowMinutes = Number(now.slice(0, 2)) * 60 + Number(now.slice(3, 5));

  return (
    <>
      <Topbar
        breadcrumb={`Operations / Routes${plan ? ` / ${plan.code}` : ""}`}
        title="Route optimization"
        actions={
          <>
            <nav className="flex h-11 items-center rounded-full bg-panel p-1 text-[14px]" aria-label="Date range">
              {RANGES.map((r) => (
                <Link
                  key={r.key}
                  href={`/routes?range=${r.key}`}
                  aria-current={range.key === r.key ? "page" : undefined}
                  className={clsx("rounded-full px-4 py-2", range.key === r.key ? "bg-white font-medium shadow-card" : "text-muted hover:text-ink")}
                >
                  {r.label}
                </Link>
              ))}
            </nav>
            {canOperate(me.role) && <NewRouteButton drivers={driverOptions} vehicles={vehicleOptions} defaultDate={localDate(tz, 1)} />}
          </>
        }
      />

      <div className="mb-5 flex gap-2 overflow-x-auto pb-1">
        {plans.map((p) => (
          <Link
            key={p.id}
            href={`/routes?range=${range.key}&plan=${p.id}`}
            className={clsx("shrink-0 rounded-2xl px-4 py-2.5 text-[13.5px] leading-tight", p.id === plan?.id ? "bg-ink text-white" : "bg-panel hover:bg-panel-2")}
          >
            <span className="block font-medium">
              {p.code} · {p.name}
            </span>
            <span className={clsx("text-[12.5px]", p.id === plan?.id ? "text-white/65" : "text-muted")}>
              {p.plan_date} · {hm(p.depart_time)} · {p.stops} stops · {p.driver?.label ?? "no driver"}
              {p.has_proposal && " · better order found"}
            </span>
          </Link>
        ))}
        {plans.length === 0 && (
          <p className="rounded-2xl bg-panel px-5 py-3 text-[14px] text-muted">
            No routes {range.key === "week" ? "in the next 7 days" : range.label.toLowerCase()}. {canOperate(me.role) ? "Create one with New route." : ""}
          </p>
        )}
      </div>

      {plan ? (
        <RoutePlanner
          key={`${plan.id}-${plan.has_proposal}-${plan.current.map((s) => s.id).join()}`}
          plan={plan}
          currentRoad={currentRoad}
          proposedRoad={proposedRoad}
          drivers={driverOptions}
          vehicles={vehicleOptions}
          canManage={canOperate(me.role)}
          isToday={plan.plan_date === localDate(tz)}
          nowMinutes={nowMinutes}
        />
      ) : (
        plans.length > 0 && <Pill tone="warn">That route couldn&apos;t be loaded.</Pill>
      )}
    </>
  );
}
