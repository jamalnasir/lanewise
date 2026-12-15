import clsx from "clsx";
import { Check, CheckCircle2, History, Lock, ShieldCheck } from "lucide-react";
import Link from "next/link";

import { AgentTile } from "@/components/agents/AgentTile";
import { AutonomyMeter } from "@/components/agents/AutonomyMeter";
import { ApiErrorState } from "@/components/ApiErrorState";
import { SearchBox } from "@/components/shell/SearchBox";
import { Topbar } from "@/components/shell/Topbar";
import { AgentOrb, ButtonLink } from "@/components/ui";
import { api, getMe, type AgentCard, type AgentCapability, type AgentsOverview, type Me, type Suggestion } from "@/lib/api";
import { DECISION_LABEL, LEVEL_LABELS, PROVIDER_LABELS, runsOnItsOwn, type Level } from "@/lib/agents";
import { fmtDateWith, fmtPct } from "@/lib/format";
import { canOperate, isAdmin } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

import { ApprovalsDrawer } from "./ApprovalsDrawer";
import { PauseButton } from "./PauseButton";
import { RunButton } from "./RunButton";

export const metadata = { title: "AI agents" };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A dot and a word: amber "Needs you · 1", green "Active", grey "Idle" / "Paused". */
function StatusDot({ card }: { card: AgentCard }) {
  const [dot, text, label] =
    card.status === "paused"
      ? ["bg-faint", "text-muted", "Paused"]
      : card.status === "needs_you"
        ? ["bg-[#f59e0b]", "text-[#b45309]", `Needs you · ${card.needs_you}`]
        : card.status === "active"
          ? ["bg-ok", "text-ok", "Active"]
          : ["bg-faint", "text-muted", "Idle"];
  return (
    <span className={clsx("flex items-center gap-1.5 text-[12px] font-medium", text)}>
      <span className={clsx("h-1.5 w-1.5 rounded-full", dot)} /> {label}
    </span>
  );
}

/** "Runs on its own" / "Asks you first", a compact list on the dark band. */
function PolicyPanel({ title, icon, rowIcon, items }: { title: string; icon: React.ReactNode; rowIcon: React.ReactNode; items: AgentCapability[] }) {
  return (
    // Wider for the longer list, so both end at about the same row.
    <div className="min-w-[240px] rounded-2xl bg-white/[0.06] px-4 py-3.5" style={{ flex: `${Math.max(items.length, 1)} 1 260px` }}>
      <p className="flex items-center gap-2 text-[13px] font-semibold text-white">
        {icon} {title}
      </p>
      {/* As many columns as fit, so a long list stays a few rows tall. */}
      <ul className="mt-2.5 gap-x-6 [column-width:200px]">
        {items.map((c) => (
          <li key={c.kind} className="mb-1.5 flex break-inside-avoid items-start gap-2 text-[12px] leading-[18px] text-white/70" title={`${LEVEL_LABELS[c.level as Level]} · ${c.agent}`}>
            <span className="mt-[3px] shrink-0">{rowIcon}</span>
            <span className="min-w-0">{c.label}</span>
          </li>
        ))}
        {items.length === 0 && <li className="text-[12px] text-white/50">Nothing right now.</li>}
      </ul>
    </div>
  );
}

/** Inline figure on the dark band: label over value. */
function BandKpi({ label, value, href, accent }: { label: string; value: string; href?: string; accent?: boolean }) {
  const body = (
    <>
      <span className="block text-[12px] font-medium text-white/55">{label}</span>
      <span className={clsx("num mt-1.5 block text-[24px] leading-none tracking-[-0.02em]", accent ? "text-[#d9f99d]" : "text-white")}>{value}</span>
    </>
  );
  return href ? (
    <Link href={href} scroll={false} className="rounded-lg hover:opacity-80" aria-label={`${label}: ${value}. Open the approvals`}>
      {body}
    </Link>
  ) : (
    <div>{body}</div>
  );
}

export default async function AgentsRoute({ searchParams }: { searchParams: Promise<{ drawer?: string }> }) {
  const sp = await searchParams;
  const drawerOpen = sp.drawer === "approvals";
  const tz = await getTimeZone();
  let data: AgentsOverview;
  let me: Me;
  let engine: Awaited<ReturnType<typeof api.agents>>;
  try {
    [data, me, engine] = await Promise.all([api.agentsOverview(tz), getMe(), api.agents()]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Insights / AI agents" title="AI agents" />
        <ApiErrorState error={e} />
      </>
    );
  }
  let approvals: Suggestion[] = [];
  let askReason = false;
  if (drawerOpen) {
    try {
      const [list, policy] = await Promise.all([api.suggestions({ status: "open", actionable: true, limit: 100 }), api.aiPolicy()]);
      approvals = list.items;
      askReason = policy.require_dismiss_reason;
    } catch (e) {
      return <ApiErrorState error={e} />;
    }
  }
  const own = data.capabilities.filter((c) => c.info_only || runsOnItsOwn(c.level));
  const asks = data.capabilities.filter((c) => !c.info_only && !runsOnItsOwn(c.level));
  const operator = canOperate(me.role);
  const admin = isAdmin(me.role);

  return (
    <>
      <Topbar
        breadcrumb="Insights / AI agents"
        title="AI agents"
        actions={
          <>
            <SearchBox />
            <ButtonLink href="/agents/activity">
              <History size={16} /> Activity log
            </ButtonLink>
            {admin && (
              <ButtonLink href="/settings/ai">
                <ShieldCheck size={16} /> Permissions
              </ButtonLink>
            )}
            {operator && !data.paused && <RunButton label="Run now" />}
            {admin && <PauseButton paused={data.paused} />}
          </>
        }
      />

      {data.paused && (
        <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-warn-bg px-5 py-3 text-[13px] text-warn">
          <span className="font-medium">All agents are paused.</span>
          <span>
            No agent runs, automatically or with Run now
            {data.paused_by && `, since ${data.paused_by} paused them`}
            {data.paused_at && ` ${fmtDateWith(data.paused_at, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`}.
          </span>
        </div>
      )}

      {/* Dark summary band: what the agents did today, the figures that matter, and the policy. */}
      <section className="mb-4 rounded-3xl bg-ink p-6 text-white">
        <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-5">
        <div className="min-w-[300px] flex-1">
          <p className="flex items-center gap-2 text-[12px] font-medium text-white/60">
            <AgentOrb size={18} />
            {data.paused ? "All agents paused" : `${plural(data.agents_active, "agent")} active`}
            {" · "}
            {engine.engine === "llm" ? `LLM · ${PROVIDER_LABELS[engine.provider] ?? engine.provider}` : "Rules"}
            {engine.auto_run && !data.paused ? " · every 15 min" : ""}
          </p>
          <h2 className="mt-5 max-w-[680px] text-[22px] leading-snug font-semibold tracking-[-0.02em]">
            {plural(data.actions_today, "action")} today.{" "}
            {data.actions_today ? `${Math.round((data.no_person_today / data.actions_today) * 100)}% needed no person` : "Nothing needed a person"}, and{" "}
            {data.awaiting ? `${plural(data.awaiting, "decision is", "decisions are")} waiting for you.` : "nothing is waiting for you."}
          </h2>
        </div>
          <div className="flex flex-wrap gap-x-9 gap-y-4">
            <BandKpi label="Approved · 30 d" value={String(data.approved_30d)} />
            <BandKpi label="Dismissed · 30 d" value={String(data.dismissed_30d)} />
            <BandKpi label="Acceptance · 30 d" value={data.acceptance_rate_30d === null || data.acceptance_rate_30d === undefined ? "—" : fmtPct(data.acceptance_rate_30d, 0)} />
            <BandKpi label="Awaiting you" value={String(data.awaiting)} href={data.awaiting ? "/agents?drawer=approvals" : undefined} accent />
          </div>
        </div>
        <div className="mt-6 flex flex-wrap gap-3">
          <PolicyPanel title="Runs on its own" icon={<CheckCircle2 size={15} className="text-[#4ade80]" />} rowIcon={<Check size={12} className="shrink-0 text-[#4ade80]" />} items={own} />
          <PolicyPanel title="Asks you first" icon={<Lock size={14} className="text-[#93c5fd]" />} rowIcon={<Lock size={11} className="shrink-0 text-[#93c5fd]" />} items={asks} />
        </div>
      </section>

      <div className="mb-8 grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">
        {data.agents.map((a) => (
          <Link key={a.id} href={`/agents/${a.id}`} className={clsx("flex flex-col rounded-2xl bg-panel p-4 transition hover:shadow-card", a.status === "paused" && "opacity-70")}>
            <div className="flex items-start justify-between gap-2">
              <AgentTile agent={a.id} />
              <StatusDot card={a} />
            </div>
            <p className="mt-2.5 text-[13px] font-medium">{a.label}</p>
            <p className="text-[12px] leading-snug text-muted">{a.role}</p>
            <dl className="mt-3 grid grid-cols-2 gap-3">
              {a.stats.map((s) => (
                <div key={s.label}>
                  <dd className="num text-[22px] leading-tight tracking-[-0.02em]">{s.value}</dd>
                  <dt className="text-[12px] leading-tight text-muted">{s.label}</dt>
                </div>
              ))}
            </dl>
            <div className="mt-3 flex min-h-[36px] items-center gap-2.5 rounded-xl bg-white px-3 py-2 text-[12px]">
              {a.latest ? (
                <>
                  <span className="num shrink-0 text-muted">{fmtDateWith(a.latest.at, tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</span>
                  <span className="min-w-0 flex-1 truncate font-medium" title={a.latest.title}>
                    {a.latest.title}
                  </span>
                  <span
                    className={clsx(
                      "shrink-0 rounded-md px-1.5 py-0.5 font-medium",
                      a.latest.decision === "automatic" ? "bg-brand-50 text-brand" : a.latest.decision === "waiting" ? "bg-[#fef3c7] text-[#b45309]" : "bg-panel text-ink-2",
                    )}
                  >
                    {a.latest.decision === "automatic" ? "Auto" : DECISION_LABEL[a.latest.decision]}
                  </span>
                </>
              ) : (
                <span className="text-muted">No actions yet</span>
              )}
            </div>
            <AutonomyMeter level={a.max_level} wide className="mt-3" />
          </Link>
        ))}
      </div>

      {drawerOpen && <ApprovalsDrawer items={approvals} askReason={askReason} canAct={operator} closeHref="/agents" />}
    </>
  );
}
