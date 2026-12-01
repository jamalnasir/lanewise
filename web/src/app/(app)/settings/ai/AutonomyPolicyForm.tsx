"use client";

import clsx from "clsx";
import { Check, CheckCircle2, FileText, Lock, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";

import { KindGlyph } from "@/components/agents/AgentTile";
import { toast } from "@/components/shell/Toaster";
import { Avatar, Button } from "@/components/ui";
import type { AIPolicy, AIPolicyIn, Member } from "@/lib/api";
import { LEVEL_LABELS, LEVELS, levelRank, type Level } from "@/lib/agents";

import { saveAiPolicyAction } from "./actions";

function Switch({ checked, onChange, disabled, label, dark }: { checked: boolean; onChange: (v: boolean) => void; disabled: boolean; label: string; dark?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={clsx("relative h-[18px] w-8 shrink-0 rounded-full transition disabled:opacity-50", checked ? "bg-brand" : dark ? "bg-white/25" : "bg-line-strong")}
    >
      <span className={clsx("absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white shadow transition-all", checked ? "left-[16px]" : "left-[2px]")} />
    </button>
  );
}

function RailCard({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <section className="rounded-3xl bg-panel p-4">
      <p className="text-[15px] font-medium">{title}</p>
      {subtitle && <p className="text-[12px] text-muted">{subtitle}</p>}
      <div className="mt-2">{children}</div>
    </section>
  );
}

// What the agents actually read today, and where it can go. Facts about this product, not settings.
const READS = ["Shipments & loads", "Drivers & vehicles", "Customers & contacts", "Exceptions", "Company profile"];

/** Autonomy policy for the whole workspace: default level, the maximum per capability, who
 * approves and the policies. One save, in the header row, like the rest of the page. */
export function AutonomyPolicyForm({ policy, members, canManage, llmOn, provider }: { policy: AIPolicy; members: Member[]; canManage: boolean; llmOn: boolean; provider: string }) {
  const [defaultLevel, setDefaultLevel] = useState<Level>(policy.default_level);
  const [maxes, setMaxes] = useState<Record<string, Level>>(() => Object.fromEntries(policy.capabilities.map((c) => [c.kind, c.max_level])));
  const [approvers, setApprovers] = useState(() => Object.fromEntries(policy.approvers.map((a) => [a.area, { user_id: a.user_id ?? "", backup_id: a.backup_id ?? "" }])));
  const [requireReason, setRequireReason] = useState(policy.require_dismiss_reason);
  const [explain, setExplain] = useState(policy.explain_recommendations);
  const [paused, setPaused] = useState(policy.paused);
  const [error, setError] = useState<string | null>(null);
  const [saving, start] = useTransition();
  const disabled = !canManage;
  const byId = new Map(members.map((m) => [m.user_id, m]));
  const recommended = Object.fromEntries(policy.capabilities.map((c) => [c.kind, c.recommended_max]));
  const atRecommended = JSON.stringify(maxes) === JSON.stringify(recommended);

  const save = () => {
    setError(null);
    const body: AIPolicyIn = {
      default_level: defaultLevel,
      capability_max: maxes,
      approvers: Object.fromEntries(Object.entries(approvers).map(([area, a]) => [area, { user_id: a.user_id || null, backup_id: a.backup_id || null }])) as AIPolicyIn["approvers"],
      require_dismiss_reason: requireReason,
      explain_recommendations: explain,
      paused,
    };
    start(async () => {
      const r = await saveAiPolicyAction(body);
      if (r.ok) toast("AI policy saved");
      else setError(r.error);
    });
  };

  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_300px]">
      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-medium">AI & automation</h2>
            <p className="text-[12px] text-muted">Decide how far each agent can go on its own. Every action is logged with its reason and who decided.</p>
          </div>
          <div className="flex items-center gap-2">
            {error && (
              <span role="alert" className="text-[12px] text-bad">
                {error}
              </span>
            )}
            <Link href="/settings/audit?category=ai" className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line-strong bg-white px-3.5 text-[13px] font-medium hover:bg-panel">
              <FileText size={14} /> View audit log
            </Link>
            {canManage && (
              <Button variant="dark" size="sm" onClick={save} disabled={saving}>
                <Check size={14} /> {saving ? "Saving…" : "Save changes"}
              </Button>
            )}
          </div>
        </div>

        <div className="grid gap-2 md:grid-cols-5" role="radiogroup" aria-label="Default autonomy level">
          {policy.levels.map((l, i) => {
            const on = defaultLevel === l.id;
            return (
              <button
                key={l.id}
                type="button"
                role="radio"
                aria-checked={on}
                disabled={disabled}
                onClick={() => setDefaultLevel(l.id)}
                title={l.description}
                className={clsx(
                  "flex flex-col rounded-2xl border p-3 text-left transition disabled:cursor-default",
                  on ? "border-brand bg-brand-50/60" : "border-transparent bg-panel enabled:hover:border-line-strong",
                )}
              >
                <span className="flex gap-0.5" aria-hidden>
                  {LEVELS.map((x, j) => (
                    <span key={x} className={clsx("h-[3px] w-3 rounded-full", j <= i ? "bg-brand" : "bg-line-strong")} />
                  ))}
                </span>
                <span className="mt-2.5 text-[13px] font-medium">{l.label}</span>
                <span className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-muted">{l.description}</span>
                {on && <span className="mt-2 w-fit rounded-md bg-white px-1.5 py-0.5 text-[11px] font-medium text-brand">Default</span>}
              </button>
            );
          })}
        </div>

        <section className="rounded-3xl bg-panel p-4">
          <div className="mb-3 flex flex-wrap items-start justify-between gap-3 px-1">
            <div>
              <p className="text-[15px] font-medium">Permissions by capability</p>
              <p className="text-[12px] text-muted">The most each capability may do in this workspace. Agent pages can only set it lower.</p>
            </div>
            {canManage && (
              <button type="button" disabled={atRecommended} onClick={() => setMaxes(recommended)} className="flex items-center gap-1.5 text-[12px] font-medium text-ink-2 enabled:hover:text-ink disabled:text-faint">
                <RotateCcw size={13} /> Reset to recommended
              </button>
            )}
          </div>
          <ul className="space-y-1.5">
            {policy.capabilities.map((c) => (
              <li key={c.kind} className="flex flex-wrap items-center gap-3 rounded-xl bg-white px-3.5 py-2.5">
                <KindGlyph kind={c.kind} />
                <div className="min-w-[200px] flex-1">
                  <p className="text-[13px] font-medium">{c.label}</p>
                  <p className="text-[12px] text-muted">{c.agent_label}</p>
                </div>
                <div className="inline-flex rounded-lg bg-panel p-0.5" role="radiogroup" aria-label={`${c.label} maximum`}>
                  {LEVELS.map((l) => {
                    const blocked = levelRank(l) > levelRank(c.hard_max);
                    const on = maxes[c.kind] === l;
                    return (
                      <button
                        key={l}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        disabled={disabled || blocked}
                        title={blocked ? "Not available for this action: it can't be undone or affects people directly" : LEVEL_LABELS[l]}
                        onClick={() => setMaxes((m) => ({ ...m, [c.kind]: l }))}
                        className={clsx(
                          "flex items-center gap-1 rounded-md px-2.5 py-1 text-[12px] whitespace-nowrap transition",
                          on ? "bg-white font-medium text-ink shadow-[0_0_0_1px_var(--color-line-strong)]" : "text-ink-2 enabled:hover:text-ink",
                          blocked && "cursor-not-allowed text-faint",
                        )}
                      >
                        {l === "approve_first" && <Lock size={10} className={on ? "text-brand" : "text-faint"} />}
                        {LEVEL_LABELS[l]}
                      </button>
                    );
                  })}
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="rounded-3xl bg-panel p-4">
          <div className="px-1">
            <p className="text-[15px] font-medium">Data access</p>
            <p className="text-[12px] text-muted">What the agents read to make suggestions</p>
          </div>
          <div className="mt-3 flex flex-wrap gap-2 px-1">
            {READS.map((r) => (
              <span key={r} className="flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-[12px] font-medium">
                <CheckCircle2 size={13} className="text-ok" /> {r}
              </span>
            ))}
            <span className={clsx("flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium", llmOn ? "bg-brand-50 text-brand" : "bg-white text-muted")}>
              {llmOn ? <CheckCircle2 size={13} /> : <Lock size={12} />}
              {llmOn ? `Shared with ${provider} for LLM suggestions` : "Nothing leaves Lanewise (Rules engine)"}
            </span>
          </div>
        </section>
      </div>

      <aside className="space-y-4">
        <section className="rounded-3xl bg-ink p-4 text-white">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[15px] font-medium">{paused ? "All agents paused" : "All agents running"}</p>
              <p className="text-[12px] text-white/60">{paused ? "No agent runs until you turn this back on" : "Runs every 15 minutes and on Run now"}</p>
            </div>
            <Switch checked={!paused} onChange={(v) => setPaused(!v)} disabled={disabled} label="Agents running" dark />
          </div>
          <p className="mt-3 text-[12px] text-white/60">Pausing stops every agent run straight away. Suggestions already made stay visible. Takes effect when you save.</p>
        </section>

        <RailCard title="Who approves" subtitle="Routed by area, with a backup">
          <ul className="divide-y divide-line">
            {policy.approvers.map((a) => {
              const cur = approvers[a.area] ?? { user_id: "", backup_id: "" };
              const set = (patch: Partial<typeof cur>) => setApprovers((s) => ({ ...s, [a.area]: { ...cur, ...patch } }));
              const person = byId.get(cur.user_id);
              return (
                <li key={a.area} className="flex items-start gap-3 py-2.5">
                  {person ? <Avatar name={person.name} size={30} /> : <span className="h-[30px] w-[30px] shrink-0 rounded-full bg-panel-2" />}
                  <div className="min-w-0 flex-1">
                    <p className="text-[12px] text-muted">{a.label}</p>
                    <select
                      value={cur.user_id}
                      disabled={disabled}
                      onChange={(e) => set({ user_id: e.target.value, backup_id: e.target.value ? cur.backup_id : "" })}
                      aria-label={`${a.label} approver`}
                      className="-ml-1 w-full cursor-pointer appearance-none truncate rounded-md bg-transparent px-1 text-[13px] font-medium outline-none hover:bg-white focus:bg-white focus:ring-2 focus:ring-brand-200 disabled:cursor-default"
                    >
                      <option value="">Everyone with approval requests</option>
                      {members.map((m) => (
                        <option key={m.user_id} value={m.user_id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={cur.backup_id}
                      disabled={disabled || !cur.user_id}
                      onChange={(e) => set({ backup_id: e.target.value })}
                      aria-label={`${a.label} backup approver`}
                      className="-ml-1 w-full cursor-pointer appearance-none truncate rounded-md bg-transparent px-1 text-[12px] text-muted outline-none hover:bg-white focus:bg-white focus:ring-2 focus:ring-brand-200 disabled:cursor-default"
                    >
                      <option value="">Backup · none</option>
                      {members
                        .filter((m) => m.user_id !== cur.user_id)
                        .map((m) => (
                          <option key={m.user_id} value={m.user_id}>
                            Backup · {m.name}
                          </option>
                        ))}
                    </select>
                  </div>
                </li>
              );
            })}
          </ul>
        </RailCard>

        <RailCard title="Policies">
          <ul className="divide-y divide-line">
            {[
              { title: "Require a reason when dismissing", note: "Kept on the suggestion and in the log", on: requireReason, set: setRequireReason },
              { title: "Explain every recommendation", note: "LLM names the facts behind it", on: explain, set: setExplain },
            ].map((p) => (
              <li key={p.title} className="flex items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium">{p.title}</p>
                  <p className="text-[12px] text-muted">{p.note}</p>
                </div>
                <Switch checked={p.on} onChange={p.set} disabled={disabled} label={p.title} />
              </li>
            ))}
          </ul>
        </RailCard>
      </aside>
    </div>
  );
}
