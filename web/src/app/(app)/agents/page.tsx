import clsx from "clsx";
import { Settings2, Sparkles } from "lucide-react";
import Link from "next/link";

import { AgentIcon, SuggestionCard } from "@/components/agents/SuggestionCard";
import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { ButtonLink, Pill } from "@/components/ui";
import { api, getMe, type AgentsPage, type Me, type SuggestionsPage } from "@/lib/api";
import { PROVIDER_LABELS } from "@/lib/agents";
import { fmtDateWith } from "@/lib/format";
import { canOperate, isAdmin } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

import { RunButton } from "./RunButton";

export const metadata = { title: "AI agents" };

export default async function AgentsRoute({ searchParams }: { searchParams: Promise<{ agent?: string; view?: string }> }) {
  const sp = await searchParams;
  const history = sp.view === "history";
  const tz = await getTimeZone();
  let data: AgentsPage;
  let list: SuggestionsPage;
  let me: Me;
  try {
    [data, list, me] = await Promise.all([
      api.agents(),
      api.suggestions({ agent: sp.agent, status: history ? "resolved" : "open", limit: 100 }),
      getMe(),
    ]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Intelligence / AI agents" title="AI agents" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const usingLlm = data.agents.some((a) => a.enabled && a.engine === "llm");
  const q = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const next = { agent: sp.agent, view: sp.view, ...patch };
    for (const [k, v] of Object.entries(next)) if (v) p.set(k, v);
    return `/agents${p.size ? `?${p}` : ""}`;
  };
  const briefing = list.items.find((s) => s.agent === "briefing" && s.status === "open");
  const items = list.items.filter((s) => s !== briefing);

  return (
    <>
      <Topbar
        breadcrumb="Intelligence / AI agents"
        title="AI agents"
        subtitle="Agents watch your loads, customers and fleet, and suggest what to do. Nothing changes until someone approves."
        actions={
          <>
            {isAdmin(me.role) && (
              <ButtonLink href="/settings/ai">
                <Settings2 size={16} /> Engine & models
              </ButtonLink>
            )}
            {canOperate(me.role) && <RunButton />}
          </>
        }
      />

      <div className="ai-surface mb-5 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-3xl px-6 py-4 text-[14px]">
        <span className="flex items-center gap-2.5">
          <Sparkles size={18} className="text-brand" />
          <span className="font-medium">
            {data.engine === "llm" ? `LLM engine · ${PROVIDER_LABELS[data.provider] ?? data.provider} · ${data.model}` : "Rules engine"}
          </span>
        </span>
        {usingLlm && !data.llm_ready && <Pill tone="warn">LLM not set up · rules are used</Pill>}
        <span className="text-muted">{data.auto_run ? "Runs automatically every 15 minutes" : "Automatic runs are off"}</span>
        <span className="text-muted">
          Last run {data.last_run_at ? fmtDateWith(data.last_run_at, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never"}
        </span>
        {data.last_error && <span className="text-warn">Last LLM error: {data.last_error}</span>}
      </div>

      <div className="mb-6 grid grid-cols-4 gap-3">
        {data.agents.map((a) => (
          <Link
            key={a.id}
            href={q({ agent: sp.agent === a.id ? undefined : a.id })}
            className={clsx(
              "flex flex-col rounded-2xl p-4 transition hover:-translate-y-px",
              sp.agent === a.id ? "bg-ink text-white" : "bg-panel hover:shadow-card",
              !a.enabled && "opacity-55",
            )}
          >
            <div className="flex items-center gap-3">
              <AgentIcon agent={a.id} size={34} />
              <p className="flex-1 text-[15px] font-medium leading-tight">{a.label}</p>
              <span className="num text-[24px] tracking-[-0.02em]">{a.open}</span>
            </div>
            <p className={clsx("mt-2.5 flex-1 text-[13px] leading-snug", sp.agent === a.id ? "text-white/70" : "text-muted")}>{a.description}</p>
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {a.enabled ? (
                <Pill tone={a.engine === "llm" ? "brand" : "neutral"}>{a.engine === "llm" ? "LLM" : "Rules"}</Pill>
              ) : (
                <Pill tone="neutral">Off</Pill>
              )}
              <span className={clsx("text-[12.5px]", sp.agent === a.id ? "text-white/70" : "text-muted")}>
                {a.approved_7d} approved · {a.dismissed_7d} dismissed this week
              </span>
            </div>
          </Link>
        ))}
      </div>

      {briefing && (
        <div className="mb-5">
          <SuggestionCard s={briefing} canAct={canOperate(me.role)} />
        </div>
      )}

      <div className="mb-3 flex items-center justify-between">
        <nav className="flex h-10 items-center rounded-full bg-panel p-1 text-[14px]" aria-label="Suggestions">
          {[
            { key: undefined, label: `Open${history ? "" : ` · ${list.items.length}`}` },
            { key: "history", label: "History" },
          ].map((t) => (
            <Link
              key={t.label}
              href={q({ view: t.key })}
              aria-current={(t.key === "history") === history ? "page" : undefined}
              className={clsx("rounded-full px-4 py-1.5", (t.key === "history") === history ? "bg-white font-medium shadow-card" : "text-muted hover:text-ink")}
            >
              {t.label}
            </Link>
          ))}
        </nav>
        {sp.agent && (
          <Link href={q({ agent: undefined })} className="text-[14px] font-medium text-brand hover:underline">
            Show all agents
          </Link>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        {items.map((s) => (
          <SuggestionCard key={s.id} s={s} canAct={canOperate(me.role)} />
        ))}
      </div>
      {items.length === 0 && !briefing && (
        <p className="rounded-2xl bg-panel px-5 py-10 text-center text-[14px] text-muted">
          {history ? "Nothing approved or dismissed yet." : "No open suggestions. The agents will add more as things come up."}
        </p>
      )}
    </>
  );
}
