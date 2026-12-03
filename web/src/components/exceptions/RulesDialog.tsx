"use client";

import clsx from "clsx";
import { CircleUserRound, Clock, Gauge, IdCard, Plus, Settings2, ShieldCheck, Store, Thermometer, TriangleAlert, Truck, Undo2, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState, useTransition, type ReactNode } from "react";

import { toast } from "@/components/shell/Toaster";
import { AgentOrb } from "@/components/ui";
import type { ExceptionRuleIn, ExceptionRules } from "@/lib/api";

import { saveExceptionRulesAction } from "@/app/(app)/exceptions/actions";

type Severity = ExceptionRuleIn["severity"];
type Draft = ExceptionRuleIn & { key: string; enabled: boolean };
type Tab = "active" | "suggested" | "off";

const SEVERITIES: Severity[] = ["critical", "high", "medium", "low"];
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const ICON: Record<string, ReactNode> = {
  alert: <TriangleAlert size={18} />,
  clock: <Clock size={18} />,
  gauge: <Gauge size={18} />,
  steering: <CircleUserRound size={18} />,
  truck: <Truck size={18} />,
  id: <IdCard size={18} />,
  store: <Store size={18} />,
  return: <Undo2 size={18} />,
  thermometer: <Thermometer size={18} />,
};
const MODE_CLASS: Record<string, string> = {
  approve_first: "bg-brand-50 text-brand",
  autonomous: "bg-ok-bg text-ok",
  draft: "bg-panel-2 text-ink-2",
  recommend: "bg-panel-2 text-ink-2",
  observe: "bg-panel-2 text-ink-2",
  off: "bg-panel-2 text-muted",
  "": "border border-line text-muted",
};

const keyOf = (r: { trigger: string; threshold?: number | null }) => `${r.trigger}:${r.threshold ?? ""}`;
const toDrafts = (d: ExceptionRules): Draft[] =>
  d.rules.map((r) => ({ key: keyOf(r), trigger: r.trigger, threshold: r.threshold ?? null, severity: r.severity, enabled: r.enabled }));

function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={clsx("relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-60", on ? "bg-brand" : "bg-line-strong")}
    >
      <span className={clsx("absolute top-[3px] h-[18px] w-[18px] rounded-full bg-white shadow transition-[left]", on ? "left-[23px]" : "left-[3px]")} />
    </button>
  );
}

const selectClass =
  "h-11 w-full rounded-2xl border border-transparent bg-panel px-4 text-[14px] outline-none focus:border-brand focus:bg-white focus:ring-4 focus:ring-brand-100";

/** The Rules button on the Exceptions page and the dialog it opens. Rules are edited locally and
 *  saved together, like the reference; they take effect on the exceptions list straight away. */
export function RulesButton({ data, canWrite }: { data: ExceptionRules; canWrite: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-10 items-center gap-2 rounded-full border border-line-strong bg-white px-4 text-[13px] font-medium hover:bg-panel"
      >
        <Settings2 size={16} /> Rules
      </button>
      {open && <RulesDialog data={data} canWrite={canWrite} onClose={() => setOpen(false)} />}
    </>
  );
}

function RulesDialog({ data: initial, canWrite, onClose }: { data: ExceptionRules; canWrite: boolean; onClose: () => void }) {
  const [data, setData] = useState(initial);
  const [rules, setRules] = useState<Draft[]>(() => toDrafts(initial));
  const [saved, setSaved] = useState<Draft[]>(rules);
  const [tab, setTab] = useState<Tab>("active");
  const [form, setForm] = useState<{ trigger: string; threshold: string; severity: Severity } | null>(null);
  const [pending, start] = useTransition();
  const triggers = useMemo(() => Object.fromEntries(data.triggers.map((t) => [t.key, t])), [data.triggers]);
  // Saved rules carry their own action text (an agent may only act past its guardrail).
  const saved_ = useMemo(() => Object.fromEntries(data.rules.map((r) => [keyOf(r), r])), [data.rules]);
  const dirty = JSON.stringify(rules) !== JSON.stringify(saved);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const have = new Set(rules.map((r) => r.key));
  const suggested = data.suggested.filter((s) => !have.has(keyOf(s)));
  const active = rules.filter((r) => r.enabled);
  const off = rules.filter((r) => !r.enabled);
  const shown = tab === "off" ? off : active;

  const when = (trigger: string, threshold: number | null | undefined) => triggers[trigger]?.when.replace("{n}", String(threshold ?? 0)) ?? trigger;
  const add = (r: { trigger: string; threshold: number | null; severity: Severity }) => {
    const key = keyOf(r);
    if (have.has(key)) return toast("That rule is already in the list");
    setRules((list) => [...list, { key, trigger: r.trigger, threshold: r.threshold, severity: r.severity, enabled: true }]);
    setTab("active");
  };
  const update = (key: string, patch: Partial<Draft>) => setRules((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const formTrigger = form ? triggers[form.trigger] : undefined;
  const formThreshold = form && formTrigger?.unit ? Number(form.threshold) : null;
  const formValid =
    !!form &&
    !!formTrigger &&
    (!formTrigger.unit || (Number.isInteger(formThreshold) && formThreshold! >= (formTrigger.min ?? 1) && formThreshold! <= (formTrigger.max ?? 999))) &&
    !have.has(keyOf({ trigger: form.trigger, threshold: formThreshold }));

  const save = () =>
    start(async () => {
      const r = await saveExceptionRulesAction(rules.map(({ trigger, threshold, severity, enabled }) => ({ trigger, threshold, severity, enabled })));
      if (!r.ok) return toast("Couldn't save the rules", r.error);
      setData(r.data);
      const next = toDrafts(r.data);
      setRules(next);
      setSaved(next);
      toast("Rules saved", "The exceptions list follows them now");
      onClose();
    });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal aria-label="Exception rules">
      <button className="absolute inset-0 bg-ink/25 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      <div className="relative flex max-h-[calc(100dvh-2rem)] w-[min(760px,calc(100vw-2rem))] flex-col overflow-hidden rounded-[32px] bg-white shadow-pop">
        <div className="min-h-0 flex-1 overflow-y-auto px-9 pt-8 pb-6">
          <div className="flex items-start justify-between gap-6">
            <span className="inline-flex items-center gap-2 rounded-full bg-brand-50 py-1 pr-3.5 pl-1.5 text-[13px] font-medium text-brand">
              <AgentOrb size={20} /> Exception Agent
            </span>
            <button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-1.5 text-ink hover:bg-panel">
              <X size={20} />
            </button>
          </div>
          <h2 className="mt-3 text-[32px] leading-[38px] font-light tracking-[-0.02em]">Exception rules</h2>
          <p className="mt-2 max-w-[620px] text-[15px] leading-relaxed text-muted">
            Rules decide when an exception opens and how severe it is. What happens next is the owning agent&apos;s job, at the autonomy you set on its page.
          </p>

          <div className="mt-6 inline-flex rounded-full bg-panel p-1" role="tablist">
            {(
              [
                ["active", `Active · ${active.length}`],
                ["suggested", `Suggested · ${suggested.length}`],
                ["off", `Off · ${off.length}`],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                onClick={() => setTab(k)}
                className={clsx("h-9 rounded-full px-5 text-[14px] font-medium", tab === k ? "bg-white text-ink shadow-card" : "text-muted hover:text-ink")}
              >
                {label}
              </button>
            ))}
          </div>

          {tab !== "suggested" && (
            <div className="mt-5 rounded-3xl border border-line px-5">
              {shown.map((r, i) => {
                const t = saved_[r.key] ?? triggers[r.trigger];
                const m = t?.mode ?? "";
                return (
                  <div key={r.key} className={clsx("flex items-center gap-4 py-4", i > 0 && "border-t border-line")}>
                    <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-panel text-ink">{ICON[triggers[r.trigger]?.icon ?? "alert"]}</span>
                    <div className="min-w-0 flex-1 text-[14px] leading-6">
                      <p className="truncate">
                        <span className="mr-3 text-[12px] font-medium tracking-[0.08em] text-faint">WHEN</span>
                        <span className="font-medium">{when(r.trigger, r.threshold)}</span>
                      </p>
                      <p className="flex min-w-0 items-center text-ink-2">
                        <span className="mr-3 text-[12px] font-medium tracking-[0.08em] text-faint">THEN</span>
                        {canWrite ? (
                          <select
                            aria-label="Severity"
                            value={r.severity}
                            onChange={(e) => update(r.key, { severity: e.target.value as Severity })}
                            className="-ml-1 cursor-pointer rounded-md bg-transparent px-1 hover:bg-panel focus:outline-none"
                          >
                            {SEVERITIES.map((s) => (
                              <option key={s} value={s}>
                                {cap(s)}
                              </option>
                            ))}
                          </select>
                        ) : (
                          cap(r.severity)
                        )}
                        <span className="truncate">&nbsp;· {t?.action || "flag it on the exceptions list"}</span>
                      </p>
                    </div>
                    {t?.agent ? (
                      <Link
                        href={`/agents/${t.agent}`}
                        title={`${t.agent_label}: set how it acts on its page`}
                        className={clsx("inline-flex h-8 shrink-0 items-center rounded-full px-3 text-[13px] font-medium hover:opacity-80", MODE_CLASS[m] ?? MODE_CLASS[""])}
                      >
                        {t.mode_label}
                      </Link>
                    ) : (
                      <span className={clsx("inline-flex h-8 shrink-0 items-center rounded-full px-3 text-[13px] font-medium", MODE_CLASS[""])}>Flag only</span>
                    )}
                    <Toggle on={r.enabled} onChange={(v) => update(r.key, { enabled: v })} disabled={!canWrite} label={`Rule: ${when(r.trigger, r.threshold)}`} />
                  </div>
                );
              })}
              {shown.length === 0 && <p className="py-10 text-center text-[14px] text-muted">{tab === "off" ? "No rules are switched off." : "No active rules."}</p>}
            </div>
          )}

          {(tab === "suggested" ? suggested : suggested.slice(0, tab === "active" ? 1 : 0)).map((s) => (
            <div key={keyOf(s)} className="mt-5 flex items-center gap-4 rounded-3xl bg-brand-50 px-6 py-5">
              <AgentOrb size={36} />
              <div className="min-w-0 flex-1">
                <p className="text-[12px] font-medium tracking-[0.08em] text-brand uppercase">{s.source_ref ? `Suggested from ${s.source_ref}` : "Built-in rule"}</p>
                <p className="mt-1 text-[15px] leading-snug">
                  {s.when}: {cap(s.severity)}
                  {s.action ? ` · ${s.action}` : ""}.
                </p>
                <p className="mt-0.5 text-[12px] text-muted">{s.reason}</p>
              </div>
              {canWrite && (
                <button
                  type="button"
                  onClick={() => add({ trigger: s.trigger, threshold: s.threshold ?? null, severity: s.severity })}
                  className="flex h-11 shrink-0 items-center gap-2 rounded-full border border-line-strong bg-white px-5 text-[14px] font-medium hover:bg-panel"
                >
                  <Plus size={16} /> Add rule
                </button>
              )}
            </div>
          ))}
          {tab === "suggested" && suggested.length === 0 && (
            <p className="mt-5 rounded-3xl border border-line py-10 text-center text-[14px] text-muted">Nothing to suggest from today&apos;s exceptions.</p>
          )}

          {canWrite && tab !== "off" && (
            <div className="mt-5">
              {form ? (
                <div className="rounded-3xl border border-line p-6">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="block">
                      <span className="mb-2 block text-[14px] text-ink-2">When</span>
                      <div className="flex gap-2">
                        <select
                          value={form.trigger}
                          onChange={(e) => {
                            const t = triggers[e.target.value];
                            setForm({ ...form, trigger: e.target.value, threshold: t?.default != null ? String(t.default) : "" });
                          }}
                          className={selectClass}
                        >
                          {data.triggers.map((t) => (
                            <option key={t.key} value={t.key}>
                              {t.when.replace("{n}", "N")}
                            </option>
                          ))}
                        </select>
                        {formTrigger?.unit && (
                          <input
                            type="number"
                            inputMode="numeric"
                            aria-label={formTrigger.unit === "min" ? "Minutes" : "Hours"}
                            min={formTrigger.min ?? 1}
                            max={formTrigger.max ?? undefined}
                            value={form.threshold}
                            onChange={(e) => setForm({ ...form, threshold: e.target.value })}
                            className={clsx(selectClass, "!w-24 shrink-0")}
                          />
                        )}
                      </div>
                    </label>
                    <label className="block">
                      <span className="mb-2 block text-[14px] text-ink-2">Then</span>
                      <select value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value as Severity })} className={selectClass}>
                        {SEVERITIES.map((s) => (
                          <option key={s} value={s}>
                            {cap(s)}
                            {formTrigger?.action ? ` · ${formTrigger.action}` : " · flag it"}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <p className="mt-3 text-[13px] text-muted">
                    {formTrigger && form && `${when(form.trigger, formThreshold)} → ${cap(form.severity)}. `}
                    {formTrigger?.agent ? `${formTrigger.agent_label} then acts: ${formTrigger.mode_label.toLowerCase()}.` : "Nothing acts on it automatically."}
                    {form && formTrigger && have.has(keyOf({ trigger: form.trigger, threshold: formThreshold })) && " A rule with that condition already exists."}
                  </p>
                  <div className="mt-4 flex items-center justify-end gap-3">
                    <button type="button" onClick={() => setForm(null)} className="h-11 rounded-full px-4 text-[14px] text-ink-2 hover:bg-panel">
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={!formValid}
                      onClick={() => {
                        add({ trigger: form.trigger, threshold: formThreshold, severity: form.severity });
                        setForm(null);
                      }}
                      className="flex h-11 items-center gap-2 rounded-full bg-brand px-5 text-[14px] font-medium text-white hover:bg-brand-600 disabled:opacity-40"
                    >
                      <Plus size={16} /> Add rule
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setForm({ trigger: "late", threshold: "45", severity: "medium" })}
                  className="flex items-center gap-2 text-[15px] font-medium text-brand hover:underline"
                >
                  <Plus size={18} /> Write a new rule
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-4 border-t border-line px-9 py-5">
          <p className="flex items-center gap-2 text-[14px] text-muted">
            <ShieldCheck size={16} /> {canWrite ? "Saved rules apply to the exceptions list right away" : "Only operators and admins can change rules"}
          </p>
          <div className="flex items-center gap-3">
            <button type="button" onClick={onClose} className="h-12 rounded-full border border-line-strong px-6 text-[15px] font-medium hover:bg-panel">
              Cancel
            </button>
            {canWrite && (
              <button
                type="button"
                disabled={!dirty || pending}
                onClick={save}
                className="h-12 rounded-full bg-brand px-7 text-[15px] font-medium text-white hover:bg-brand-600 disabled:opacity-50"
              >
                {pending ? "Saving…" : "Save rules"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
