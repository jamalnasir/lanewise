"use client";

import clsx from "clsx";
import { RotateCcw } from "lucide-react";
import { useState, useTransition, type ReactNode } from "react";

import { AgentIcon } from "@/components/agents/SuggestionCard";
import { inputClass } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button, Panel } from "@/components/ui";
import type { AIPolicy, AIPolicyIn, Member } from "@/lib/api";
import { LEVEL_LABELS, LEVELS, levelRank, type Level } from "@/lib/agents";

import { saveAiPolicyAction } from "./actions";

function Section({ eyebrow, title, subtitle, aside, children }: { eyebrow: string; title: string; subtitle?: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <Panel className="p-6">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h2 className="mt-1 text-[15px] font-medium">{title}</h2>
          {subtitle && <p className="mt-0.5 text-[12px] text-muted">{subtitle}</p>}
        </div>
        {aside}
      </div>
      {children}
    </Panel>
  );
}

function Toggle({ checked, onChange, disabled, title, children }: { checked: boolean; onChange: (v: boolean) => void; disabled: boolean; title: string; children: ReactNode }) {
  return (
    <label className={clsx("flex items-start gap-3 rounded-2xl bg-white p-4", disabled ? "cursor-default" : "cursor-pointer")}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={clsx("relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition disabled:opacity-50", checked ? "bg-brand" : "bg-line-strong")}
      >
        <span className={clsx("absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all", checked ? "left-[22px]" : "left-0.5")} />
      </button>
      <span>
        <span className="block text-[13px] font-medium">{title}</span>
        <span className="mt-0.5 block text-[12px] leading-snug text-muted">{children}</span>
      </span>
    </label>
  );
}

export function AutonomyPolicyForm({ policy, members, canManage }: { policy: AIPolicy; members: Member[]; canManage: boolean }) {
  const [defaultLevel, setDefaultLevel] = useState<Level>(policy.default_level);
  const [maxes, setMaxes] = useState<Record<string, Level>>(() => Object.fromEntries(policy.capabilities.map((c) => [c.kind, c.max_level])));
  const [approvers, setApprovers] = useState(() =>
    Object.fromEntries(policy.approvers.map((a) => [a.area, { user_id: a.user_id ?? "", backup_id: a.backup_id ?? "" }])),
  );
  const [requireReason, setRequireReason] = useState(policy.require_dismiss_reason);
  const [explain, setExplain] = useState(policy.explain_recommendations);
  const [paused, setPaused] = useState(policy.paused);
  const [error, setError] = useState<string | null>(null);
  const [saving, start] = useTransition();
  const disabled = !canManage;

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
      if (r.ok) toast("Autonomy policy saved");
      else setError(r.error);
    });
  };

  return (
    <div className="space-y-5">
      <Section eyebrow="Autonomy" title="Autonomy levels" subtitle="How far an agent may go on its own. The default applies to every capability an agent hasn't set itself, up to the maximums below.">
        <div className="grid gap-2 md:grid-cols-5" role="radiogroup" aria-label="Default autonomy level">
          {policy.levels.map((l, i) => (
            <button
              key={l.id}
              type="button"
              role="radio"
              aria-checked={defaultLevel === l.id}
              disabled={disabled}
              onClick={() => setDefaultLevel(l.id)}
              className={clsx("flex flex-col rounded-2xl border-2 bg-white p-4 text-left transition disabled:cursor-default", defaultLevel === l.id ? "border-brand shadow-card" : "border-transparent enabled:hover:border-line-strong")}
            >
              <span className="flex gap-0.5" aria-hidden>
                {LEVELS.map((x, j) => (
                  <span key={x} className={clsx("h-1.5 w-3.5 rounded-full", j <= i ? (l.id === "autonomous" ? "bg-brand" : "bg-ink") : "bg-panel-2")} />
                ))}
              </span>
              <span className="mt-3 text-[13px] font-medium">{l.label}</span>
              <span className="mt-1 text-[12px] leading-snug text-muted">{l.description}</span>
              {defaultLevel === l.id && <span className="mt-2 text-[11px] font-medium tracking-[0.055em] text-brand uppercase">Workspace default</span>}
            </button>
          ))}
        </div>
        <p className="mt-3 text-[12px] text-muted">Recommend, Draft and Approve first all wait for a person before anything changes; they differ in how much the agent prepares.</p>
      </Section>

      <Section
        eyebrow="Permissions"
        title="Permissions by capability"
        subtitle="The most each capability may do in this workspace. Agent pages can only set it lower."
        aside={
          canManage && (
            <button
              type="button"
              onClick={() => setMaxes(Object.fromEntries(policy.capabilities.map((c) => [c.kind, c.recommended_max])))}
              className="flex items-center gap-1.5 text-[12px] font-medium text-brand hover:underline"
            >
              <RotateCcw size={13} /> Reset to recommended
            </button>
          )
        }
      >
        <ul className="divide-y divide-line rounded-2xl bg-white">
          {policy.capabilities.map((c) => (
            <li key={c.kind} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5">
              <AgentIcon agent={c.agent} size={30} />
              <div className="min-w-[200px] flex-1">
                <p className="text-[13px] font-medium">{c.label}</p>
                <p className="text-[12px] text-muted">
                  {c.agent_label} · {c.description}
                </p>
              </div>
              <div className="grid w-full grid-cols-5 gap-1 rounded-full bg-panel p-1 md:w-[480px]" role="radiogroup" aria-label={`${c.label} maximum`}>
                {LEVELS.map((l) => {
                  const blocked = levelRank(l) > levelRank(c.hard_max);
                  return (
                    <button
                      key={l}
                      type="button"
                      role="radio"
                      aria-checked={maxes[c.kind] === l}
                      disabled={disabled || blocked}
                      title={blocked ? "Not available for this capability: it can't be undone or affects people directly" : undefined}
                      onClick={() => setMaxes((m) => ({ ...m, [c.kind]: l }))}
                      className={clsx(
                        "truncate rounded-full px-2 py-1.5 text-[12px] transition",
                        maxes[c.kind] === l ? (l === "autonomous" ? "bg-brand font-medium text-white" : "bg-ink font-medium text-white") : "text-ink-2 enabled:hover:bg-white",
                        blocked && "cursor-not-allowed text-faint line-through",
                      )}
                    >
                      {LEVEL_LABELS[l]}
                    </button>
                  );
                })}
              </div>
            </li>
          ))}
        </ul>
      </Section>

      <Section eyebrow="Approvals" title="Who approves" subtitle="Approval requests for each area go to the approver and the backup. Without one, everyone who gets AI approval requests is told.">
        <ul className="divide-y divide-line rounded-2xl bg-white">
          {policy.approvers.map((a) => {
            const cur = approvers[a.area] ?? { user_id: "", backup_id: "" };
            const set = (patch: Partial<typeof cur>) => setApprovers((s) => ({ ...s, [a.area]: { ...cur, ...patch } }));
            return (
              <li key={a.area} className="grid items-center gap-3 px-4 py-3.5 md:grid-cols-[180px_1fr_1fr]">
                <p className="text-[13px] font-medium">{a.label}</p>
                <select value={cur.user_id} disabled={disabled} onChange={(e) => set({ user_id: e.target.value })} className={clsx(inputClass, "h-10 text-[13px]")} aria-label={`${a.label} approver`}>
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
                  className={clsx(inputClass, "h-10 text-[13px]")}
                  aria-label={`${a.label} backup approver`}
                >
                  <option value="">No backup</option>
                  {members
                    .filter((m) => m.user_id !== cur.user_id)
                    .map((m) => (
                      <option key={m.user_id} value={m.user_id}>
                        Backup: {m.name}
                      </option>
                    ))}
                </select>
              </li>
            );
          })}
        </ul>
      </Section>

      <Section eyebrow="Policies" title="Policies">
        <div className="grid gap-2 md:grid-cols-3">
          <Toggle checked={requireReason} onChange={setRequireReason} disabled={disabled} title="Require a reason when dismissing">
            Dismissing a suggestion asks why. The reason is kept on it and shown in the activity log.
          </Toggle>
          <Toggle checked={explain} onChange={setExplain} disabled={disabled} title="Explain every recommendation">
            With the LLM engine, the model must say which facts led to each suggestion. Rules always state their reason.
          </Toggle>
          <Toggle checked={paused} onChange={setPaused} disabled={disabled} title="Pause all agents">
            No agent runs, automatically or with Run now, until resumed. Test runs still work.
          </Toggle>
        </div>
      </Section>

      {canManage && (
        <div className="flex items-center justify-end gap-3">
          {error && (
            <span role="alert" className="text-[13px] text-bad">
              {error}
            </span>
          )}
          <Button variant="primary" onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Save policy"}
          </Button>
        </div>
      )}
    </div>
  );
}
