import clsx from "clsx";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AgentTile } from "@/components/agents/AgentTile";
import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar, Pill } from "@/components/ui";
import { api, getMe, type AgentDetail, type Me } from "@/lib/api";
import { AGENT_LABELS, DECISION_LABEL } from "@/lib/agents";
import { fmtDateWith } from "@/lib/format";
import { canOperate, isAdmin } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

import { ActionsChart } from "./ActionsChart";
import { AgentEditor, Capabilities, Guardrails, HeaderControls } from "./AgentEditor";

export async function generateMetadata({ params }: { params: Promise<{ agent: string }> }) {
  const { agent } = await params;
  return { title: AGENT_LABELS[agent] ?? "AI agent" };
}

function age(iso: string) {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 60) return `${mins} min`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)} h`;
  return `${Math.round(mins / 1440)} days`;
}

const CHIP: Record<string, string> = {
  approved: "bg-[#e7f6ec] text-ok",
  automatic: "bg-brand-50 text-brand",
  dismissed: "bg-panel-2 text-ink-2",
  waiting: "bg-[#fef3c7] text-[#b45309]",
  expired: "bg-panel-2 text-muted",
  failed: "bg-bad-bg text-bad",
};

export default async function AgentPage({ params }: { params: Promise<{ agent: string }> }) {
  const { agent } = await params;
  if (!(agent in AGENT_LABELS)) notFound();
  const tz = await getTimeZone();
  let d: AgentDetail;
  let me: Me;
  try {
    [d, me] = await Promise.all([api.agentDetail(agent, tz), getMe()]);
  } catch (e) {
    return (
      <>
        <Topbar back="/agents" breadcrumb="AI agents" title={AGENT_LABELS[agent]} />
        <ApiErrorState error={e} />
      </>
    );
  }
  const t = d.today;
  // Approved (green) · automatic (brand) · dismissed (grey) · pending (amber), as one bar.
  const segments = [
    { label: "Approved", n: t.approved, cls: "bg-ok" },
    { label: "Automatic", n: t.automatic, cls: "bg-brand" },
    { label: "Dismissed", n: t.dismissed, cls: "bg-line-strong" },
    { label: "Pending", n: t.pending, cls: "bg-[#f59e0b]" },
  ];
  const barTotal = segments.reduce((n, s) => n + s.n, 0);
  const decided = t.approved + t.dismissed;
  const editorKey = JSON.stringify([d.enabled, d.engine_setting, d.capabilities.map((c) => [c.kind, c.overridden, c.agent_level]), d.guardrails.map((g) => [g.enabled, g.value])]);
  const kpis = [
    { label: "Suggestions today", value: t.suggestions, tone: "", note: d.role },
    { label: "Approved", value: t.approved, tone: "text-ok", note: decided ? `${Math.round((t.approved / decided) * 100)}% of decided today` : "None decided yet" },
    { label: "Automatic", value: t.automatic, tone: "text-brand", note: "Information or done under policy" },
    { label: "Dismissed", value: t.dismissed, tone: "", note: "With who and why, in the log" },
    { label: "Pending", value: t.pending, tone: "text-[#d97706]", note: t.oldest_pending_at ? `Oldest ${age(t.oldest_pending_at)}` : "Nothing waiting" },
  ];

  return (
    <AgentEditor key={editorKey} detail={d} canManage={d.can_manage && isAdmin(me.role)}>
      <Topbar
        back="/agents"
        breadcrumb={`AI agents / ${d.label}`}
        title={d.label}
        titleAddon={d.paused ? <Pill tone="warn">All agents paused</Pill> : undefined}
        actions={<HeaderControls canTest={canOperate(me.role)} />}
      />

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          {/* Dark hero: the agent, how long it has run, and its mission. */}
          <section className="flex items-center gap-5 rounded-3xl bg-ink px-6 py-5 text-white">
            <AgentTile agent={d.id} size={56} tone="brand" />
            <div className="min-w-0">
              <p className="text-[11px] font-medium tracking-[0.055em] text-white/60 uppercase">
                {d.label}
                {d.live_since ? ` · live since ${fmtDateWith(d.live_since, tz, { month: "short", year: "numeric" })}` : " · no suggestions yet"}
                {" · "}
                {d.engine === "llm" ? `LLM · ${d.model}` : "Rules"}
              </p>
              <p className="mt-1.5 text-[18px] leading-snug font-light tracking-[-0.01em]">{d.mission}</p>
            </div>
          </section>

          <section className="rounded-3xl bg-panel px-5 pt-4 pb-5">
            <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
              {kpis.map((k) => (
                <div key={k.label}>
                  <p className="eyebrow">{k.label}</p>
                  <p className={clsx("num mt-1 text-[24px] leading-tight tracking-[-0.03em]", k.tone)}>{k.value}</p>
                  <p className="truncate text-[12px] text-muted" title={k.note}>
                    {k.note}
                  </p>
                </div>
              ))}
            </div>
            <div className="mt-4 flex h-1.5 gap-1" role="img" aria-label={segments.map((s) => `${s.label} ${s.n}`).join(", ")}>
              {barTotal > 0 ? (
                segments.map((s) => (s.n ? <span key={s.label} className={clsx("rounded-full", s.cls)} style={{ flexGrow: s.n }} title={`${s.label}: ${s.n}`} /> : null))
              ) : (
                <span className="flex-1 rounded-full bg-line-strong" />
              )}
            </div>
          </section>

          <Capabilities />

          <section className="rounded-3xl bg-panel p-5">
            <ActionsChart days={d.days} />
          </section>
        </div>

        <aside className="space-y-4">
          <Guardrails />
          <section className="rounded-3xl bg-panel p-4">
            <div className="mb-3 flex items-center justify-between px-1">
              <p className="text-[15px] font-medium">Recent decisions</p>
              <Link href={`/agents/activity?agent=${d.id}`} className="flex items-center gap-1 text-[12px] font-medium text-brand hover:underline">
                All <ArrowRight size={13} />
              </Link>
            </div>
            <ul className="space-y-2">
              {d.recent.map((r) => (
                <li key={r.id} className="flex gap-3 rounded-2xl bg-white p-3">
                  {r.decision === "automatic" || !r.resolved_by ? <AgentTile agent={d.id} size={30} /> : <Avatar name={r.resolved_by} size={30} />}
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-[13px] leading-snug font-medium">{r.title}</p>
                    <p className="mt-0.5 truncate text-[12px] text-muted" title={r.decision_text}>
                      {r.decision_text} · {fmtDateWith(r.resolved_at ?? r.at, tz, { hour: "numeric", minute: "2-digit" })}
                    </p>
                    <span className={clsx("mt-1.5 inline-block rounded-md px-1.5 py-0.5 text-[12px] font-medium", CHIP[r.decision] ?? "bg-panel-2 text-ink-2")}>
                      {r.decision === "automatic" ? "Auto" : DECISION_LABEL[r.decision]}
                    </span>
                  </div>
                </li>
              ))}
              {d.recent.length === 0 && <li className="px-1 text-[13px] text-muted">No decisions yet.</li>}
            </ul>
          </section>
        </aside>
      </div>
    </AgentEditor>
  );
}
