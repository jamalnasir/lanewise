import clsx from "clsx";
import { ArrowRight, CheckCircle2, Plus } from "lucide-react";
import Link from "next/link";

import { SuggestionCard } from "@/components/agents/SuggestionCard";
import { ApiErrorState } from "@/components/ApiErrorState";
import { ExpiringSoon, NeedsYouToday, TodaysDeliveries, type TodayItem } from "@/components/home/HomeWidgets";
import { SearchBox, Topbar } from "@/components/shell/Topbar";
import { ButtonLink } from "@/components/ui";
import { api, getMe, type DashboardHome, type ExceptionItem } from "@/lib/api";
import { fmtDateWith, fmtInt, greeting } from "@/lib/format";
import { can, canOperate } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Today" };

/** How many of each kind of decision the queue shows before linking to the full list. */
const MAX_SUGGESTIONS = 5;
const MAX_EXCEPTIONS = 8;

const value = <T,>(r: PromiseSettledResult<T>): T | null => (r.status === "fulfilled" ? r.value : null);

const SEVERITY: Record<ExceptionItem["severity"], { label: string; stripe: string; text: string }> = {
  critical: { label: "Critical", stripe: "border-l-bad", text: "text-bad" },
  high: { label: "High", stripe: "border-l-warn", text: "text-warn" },
  medium: { label: "Medium", stripe: "border-l-brand", text: "text-brand" },
  low: { label: "Low", stripe: "border-l-line-strong", text: "text-muted" },
};

/** One exception as one decision: what happened, why it matters, and the button that opens it. */
function ExceptionCard({ e }: { e: ExceptionItem }) {
  const s = SEVERITY[e.severity];
  return (
    <li className={clsx("rounded-r-xl border border-l-[3px] border-line bg-white px-4 py-3", s.stripe)}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline gap-x-2 text-[14px] font-medium">
            <span>{e.title}</span>
            {e.ref && <span className="font-mono text-[12px] font-normal text-muted">{e.ref}</span>}
          </p>
          <p className="mt-0.5 text-[13px] text-ink-2">{e.detail}</p>
          {e.impact && <p className="mt-0.5 text-[12px] text-muted">{e.impact}</p>}
        </div>
        <span className={clsx("shrink-0 text-[12px] font-medium", s.text)}>{s.label}</span>
      </div>
      <div className="mt-2.5 flex items-center gap-2">
        <Link href={e.href} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand px-3 text-[12px] font-medium text-white hover:bg-brand-600">
          Open <ArrowRight size={13} />
        </Link>
        {e.owner && <span className="text-[12px] text-muted">Owner: {e.owner}</span>}
      </div>
    </li>
  );
}

function Stat({ label, value, href, tone }: { label: string; value: number; href: string; tone?: "warn" | "bad" }) {
  return (
    <Link href={href} className="flex min-w-[140px] flex-1 flex-col rounded-xl border border-line px-4 py-3 hover:border-line-strong hover:bg-panel">
      <span className="text-[12px] text-muted">{label}</span>
      <span className={clsx("num text-[22px] font-semibold", value > 0 && tone === "warn" && "text-warn", value > 0 && tone === "bad" && "text-bad")}>
        {fmtInt(value)}
      </span>
    </Link>
  );
}

function SectionHead({ title, note, href, link }: { title: string; note?: string; href?: string; link?: string }) {
  return (
    <div className="mb-2.5 flex items-end justify-between gap-4">
      <div>
        <h2 className="text-[15px] font-semibold">{title}</h2>
        {note && <p className="text-[12px] text-muted">{note}</p>}
      </div>
      {href && (
        <Link href={href} className="shrink-0 text-[12px] font-medium text-brand hover:underline">
          {link}
        </Link>
      )}
    </div>
  );
}

/**
 * Today: one queue of what needs a person, each with the button that settles it.
 * Built only from what the app already produces (agent suggestions, exceptions and the
 * counts on the overview), filtered to what this role can open. The charts live on Overview.
 */
export default async function TodayPage() {
  const tz = await getTimeZone();
  const me = await getMe();
  const firstName = me.user.name.split(" ")[0];
  const dateLine = fmtDateWith(new Date(), tz, { weekday: "long", month: "long", day: "numeric" });
  const title = `${greeting(tz)}, ${firstName}`;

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

  const none = Promise.reject(new Error("not this role's area"));
  none.catch(() => undefined);
  const [suggestions, exceptions, inbox, orders, returns] = await Promise.allSettled([
    can(me.access, "agents") ? api.suggestions({ status: "open", actionable: true, limit: MAX_SUGGESTIONS }) : none,
    can(me.access, "exceptions") ? api.exceptions({ tz }) : none,
    can(me.access, "inbox") ? api.inboxCounts() : none,
    can(me.access, "warehouse") ? api.orders({ status: "open", limit: 1 }) : none,
    can(me.access, "returns") ? api.returns({ status: "requested", limit: 1 }) : none,
  ]);

  const k = home.kpis;
  const sug = value(suggestions);
  const exc = value(exceptions);
  const RANK = { critical: 0, high: 1, medium: 2, low: 3 } as const;
  // Low-severity items stay on the Exceptions page; the queue is for what needs doing today.
  const urgent = (exc?.items ?? []).filter((e) => e.severity !== "low").sort((a, b) => RANK[a.severity] - RANK[b.severity]);
  const shownExceptions = urgent.slice(0, MAX_EXCEPTIONS);
  const decisions = (sug?.open ?? 0) + urgent.length;
  const inboxCounts = value(inbox);

  // Smaller things waiting, as counts that open their list.
  const waiting: TodayItem[] = [
    { label: "Orders to ship", count: value(orders)?.counts.open ?? 0, note: "From your stores", href: "/orders", area: "warehouse" },
    { label: "Returns to review", count: value(returns)?.counts.requested ?? 0, note: "Requested by buyers", href: "/returns", area: "returns" },
    { label: "Unread conversations", count: inboxCounts?.unread ?? 0, note: "Customers, drivers and team", href: "/inbox", area: "inbox" },
    { label: "AI drafts to review", count: inboxCounts?.ai_drafts ?? 0, note: "Replies written by the agents", href: "/inbox?tab=ai", area: "inbox" },
    { label: "Drivers onboarding", count: home.attention.drivers_onboarding, note: "Checks to finish before dispatch", href: "/drivers?status=onboarding", area: "fleet" },
    { label: "Service due", count: home.attention.vehicles_service_due, note: "Vehicles due within 7 days", href: "/vehicles?f=service_due", area: "fleet", tone: "warn" },
  ].filter((i) => can(me.access, i.area!)) as TodayItem[];

  return (
    <>
      <Topbar
        breadcrumb={dateLine}
        title={title}
        subtitle={
          decisions
            ? `${fmtInt(decisions)} thing${decisions === 1 ? "" : "s"} need${decisions === 1 ? "s" : ""} a decision · ${fmtInt(k.in_transit)} load${k.in_transit === 1 ? "" : "s"} on the road`
            : `Nothing needs a decision right now · ${fmtInt(k.in_transit)} load${k.in_transit === 1 ? "" : "s"} on the road`
        }
        actions={
          <>
            <SearchBox />
            {can(me.access, "shipments", "edit") && (
              <ButtonLink href="/shipments/new" variant="primary">
                <Plus size={18} /> New shipment
              </ButtonLink>
            )}
          </>
        }
      />

      {can(me.access, "shipments") && (
        <div className="mb-6 flex flex-wrap gap-3">
          <Stat label="Active shipments" value={k.active} href="/shipments" />
          <Stat label="At risk" value={k.at_risk} href="/shipments?view=at_risk" tone="warn" />
          <Stat label="Delayed" value={k.delayed} href="/shipments?view=delayed" tone="warn" />
          <Stat label="Delivered today" value={k.delivered_today} href="/shipments?view=delivered" />
          <Stat label="Open exceptions" value={k.exceptions} href="/exceptions" tone="bad" />
        </div>
      )}

      <div className="grid grid-cols-12 gap-6">
        <div className="col-span-12 flex flex-col gap-7 xl:col-span-8">
          {sug && (
            <section>
              <SectionHead
                title="Suggested by the agents"
                note="Approve to carry it out, or dismiss it"
                href={sug.open > MAX_SUGGESTIONS ? "/agents" : undefined}
                link={`All ${fmtInt(sug.open)} suggestions`}
              />
              {sug.items.length ? (
                <div className="flex flex-col gap-2.5">
                  {sug.items.map((s) => (
                    <SuggestionCard key={s.id} s={s} canAct={canOperate(me.role)} compact />
                  ))}
                </div>
              ) : (
                <p className="rounded-xl border border-dashed border-line-strong px-4 py-5 text-[13px] text-muted">No suggestions waiting for you.</p>
              )}
            </section>
          )}

          {exc && (
            <section>
              <SectionHead
                title="Needs attention"
                note="Most urgent first"
                href="/exceptions"
                link={urgent.length > MAX_EXCEPTIONS ? `All ${fmtInt(urgent.length)} exceptions` : "Exceptions list"}
              />
              {shownExceptions.length ? (
                <ul className="flex flex-col gap-2.5">
                  {shownExceptions.map((e) => (
                    <ExceptionCard key={e.id} e={e} />
                  ))}
                </ul>
              ) : (
                <p className="flex items-center gap-2 rounded-xl border border-dashed border-line-strong px-4 py-5 text-[13px] text-muted">
                  <CheckCircle2 size={16} className="text-ok" /> Nothing urgent. Every load is on plan.
                </p>
              )}
            </section>
          )}

          {!sug && !exc && (
            <p className="rounded-xl border border-dashed border-line-strong px-4 py-8 text-center text-[13px] text-muted">
              Your role has no decision queue. Use the menu to open your pages.
            </p>
          )}
        </div>

        <aside className="col-span-12 flex flex-col gap-5 xl:col-span-4">
          {waiting.length > 0 && <NeedsYouToday items={waiting} />}
          {can(me.access, "shipments") && (
            <TodaysDeliveries
              due={home.deliveries_today.due}
              delivered={home.deliveries_today.delivered}
              onTime={home.deliveries_today.on_time}
              rate={home.deliveries_today.rate}
              series={home.on_time_7d}
            />
          )}
          {can(me.access, "fleet") && <ExpiringSoon items={home.compliance} />}
          <Link href="/overview" className="text-[12px] font-medium text-brand hover:underline">
            Charts, map and dispatch timeline on the Overview →
          </Link>
        </aside>
      </div>
    </>
  );
}
