import { Check, Clock, X } from "lucide-react";
import Link from "next/link";

import { Recommendation } from "@/components/dispatch/Recommendation";
import { AgentOrb } from "@/components/ui";
import { api, type Suggestion } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import { getTimeZone } from "@/lib/timezone";

import { RunButton } from "@/app/(app)/agents/RunButton";

const DECISION_ICON = {
  automatic: { icon: Check, cls: "text-ok" },
  approved: { icon: Check, cls: "text-ok" },
  failed: { icon: X, cls: "text-bad" },
  dismissed: { icon: X, cls: "text-faint" },
  expired: { icon: Clock, cls: "text-faint" },
  waiting: { icon: Clock, cls: "text-faint" },
} as const;

/** The Fleet agent's open maintenance suggestions and what it last resolved, as on the reference's vehicles page. */
export async function FleetAgentPanel({ canAct }: { canAct: boolean }) {
  const tz = await getTimeZone();
  const [openRes, resolvedRes, agentsRes] = await Promise.allSettled([
    api.suggestions({ agent: "fleet", status: "open", limit: 4 }),
    api.suggestions({ agent: "fleet", status: "resolved", limit: 3 }),
    api.agents(),
  ]);
  const open: Suggestion[] | null = openRes.status === "fulfilled" ? openRes.value.items : null;
  const total = openRes.status === "fulfilled" ? openRes.value.open : 0;
  const resolved = resolvedRes.status === "fulfilled" ? resolvedRes.value.items : [];
  const fleet = agentsRes.status === "fulfilled" ? agentsRes.value.agents.find((a) => a.id === "fleet") : undefined;
  const off = fleet?.enabled === false;
  const latest = open?.[0]?.created_at;

  return (
    <section className="flex flex-col gap-3 rounded-3xl bg-brand-50 p-4">
      <header className="flex items-center gap-3">
        <AgentOrb size={28} />
        <div className="min-w-0 flex-1 leading-tight">
          <h2 className="text-[13px] font-medium">Fleet agent</h2>
          <p className="truncate text-[11px] font-medium tracking-[0.055em] text-brand uppercase">
            Maintenance{latest ? ` · ${fmtTime(latest, tz)}` : ""}
          </p>
        </div>
      </header>
      <p className="text-[13px] leading-[18px]">
        {off
          ? "The Fleet agent is turned off in Settings."
          : open === null
            ? "The agent's suggestions couldn't load."
            : total
              ? `${total} vehicle action${total === 1 ? "" : "s"} waiting for a decision.`
              : "Nothing needs you. The agent watches service due dates, fuel and expiring paperwork."}
      </p>
      {open && open.length > 0 && (
        <ol className="flex flex-col gap-3">
          {open.map((s, i) => (
            <li key={s.id}>
              <Recommendation s={s} index={i + 1} canAct={canAct} />
            </li>
          ))}
        </ol>
      )}
      {resolved.length > 0 && (
        <div className="flex flex-col gap-2 pt-1">
          <h3 className="eyebrow">Recently resolved</h3>
          <ul className="flex flex-col gap-2">
            {resolved.map((s) => {
              const d = DECISION_ICON[s.decision] ?? DECISION_ICON.approved;
              const Icon = d.icon;
              return (
                <li key={s.id} className="flex items-start gap-2 text-[12px]" title={s.decision_text || undefined}>
                  <Icon size={14} className={`mt-px shrink-0 ${d.cls}`} />
                  <span className="min-w-0 flex-1 truncate text-ink-2">{s.title}</span>
                  {s.resolved_at && <time className="num shrink-0 text-muted">{fmtTime(s.resolved_at, tz)}</time>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <div className="mt-1 flex items-center justify-between gap-2">
        <Link href="/agents/fleet" className="text-[12px] font-medium text-brand hover:underline">
          Agent settings and history
        </Link>
        {canAct && !off && <RunButton agent="fleet" label="Run now" size="sm" />}
      </div>
    </section>
  );
}
