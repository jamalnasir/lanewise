"use client";

import clsx from "clsx";
import { Check, Lock, RotateCcw, Zap } from "lucide-react";
import Link from "next/link";
import { createContext, use, useState, useTransition, type ReactNode } from "react";

import { KindGlyph } from "@/components/agents/AgentTile";
import { Dialog } from "@/components/fleet/DriverForm";
import { toast } from "@/components/shell/Toaster";
import { Button, Pill } from "@/components/ui";
import type { AgentDetail, AgentDryRun, AgentGuardrail } from "@/lib/api";
import { LEVEL_LABELS, LEVELS, levelRank, type Level } from "@/lib/agents";

import { saveAgentAction, testRunAgentAction } from "../actions";

type Guard = { enabled: boolean; value: string };
type Engine = "default" | "rules" | "llm";
type Editor = {
  detail: AgentDetail;
  canManage: boolean;
  enabled: boolean;
  setEnabled: (v: boolean) => void;
  engine: Engine;
  setEngine: (v: Engine) => void;
  overrides: Record<string, Level>;
  setLevel: (kind: string, level: Level) => void;
  resetLevels: () => void;
  guards: Record<string, Guard>;
  setGuard: (key: string, g: Guard) => void;
  dirty: boolean;
  saving: boolean;
  save: () => void;
};

const Ctx = createContext<Editor | null>(null);
const useEditor = () => use(Ctx)!;

const lowest = (a: string, b: string) => (levelRank(a) <= levelRank(b) ? a : b) as Level;

/** Holds the unsaved switch, levels and guardrails for the header, capabilities and rail. */
export function AgentEditor({ detail, canManage, children }: { detail: AgentDetail; canManage: boolean; children: ReactNode }) {
  const initialOverrides = Object.fromEntries(detail.capabilities.filter((c) => c.overridden).map((c) => [c.kind, c.agent_level as Level]));
  const initialGuards = Object.fromEntries(detail.guardrails.map((g) => [g.key, { enabled: g.enabled, value: g.value }]));
  const [enabled, setEnabled] = useState(detail.enabled);
  const [engine, setEngine] = useState<Engine>(detail.engine_setting as Engine);
  const [overrides, setOverrides] = useState<Record<string, Level>>(initialOverrides);
  const [guards, setGuards] = useState<Record<string, Guard>>(initialGuards);
  const [saving, start] = useTransition();
  const dirty =
    enabled !== detail.enabled ||
    engine !== detail.engine_setting ||
    JSON.stringify(overrides) !== JSON.stringify(initialOverrides) ||
    JSON.stringify(guards) !== JSON.stringify(initialGuards);

  const save = () =>
    start(async () => {
      const r = await saveAgentAction(detail.id, { enabled, engine, levels: overrides, guardrails: guards });
      toast(r.ok ? r.message : "Couldn't save", r.ok ? undefined : r.error);
    });

  const value: Editor = {
    detail,
    canManage,
    enabled,
    setEnabled,
    engine,
    setEngine,
    overrides,
    setLevel: (kind, level) => setOverrides((o) => ({ ...o, [kind]: level })),
    resetLevels: () => setOverrides({}),
    guards,
    setGuard: (key, g) => setGuards((s) => ({ ...s, [key]: g })),
    dirty,
    saving,
    save,
  };
  return <Ctx value={value}>{children}</Ctx>;
}

function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={clsx("relative h-[18px] w-8 shrink-0 rounded-full transition disabled:opacity-50", checked ? "bg-brand" : "bg-line-strong")}
    >
      <span className={clsx("absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white shadow transition-all", checked ? "left-[16px]" : "left-[2px]")} />
    </button>
  );
}

const OUTCOME: Record<string, { label: string; tone: "brand" | "warn" | "neutral" | "ok" }> = {
  info: { label: "Posts as information", tone: "neutral" },
  ask: { label: "Waits for approval", tone: "warn" },
  auto: { label: "Does it on its own", tone: "brand" },
  held: { label: "Held by a guardrail", tone: "neutral" },
};

function TestRunDialog({ result, onClose }: { result: AgentDryRun; onClose: () => void }) {
  return (
    <Dialog title="Test run · what it would do now" onClose={onClose} wide>
      <p className="mb-4 text-[13px] text-muted">
        Worked out from your live data with today&apos;s levels and guardrails. Nothing was saved, sent or changed.
        {result.engine_note && ` ${result.engine_note}`}
      </p>
      {result.notes.map((n) => (
        <p key={n} className="mb-3 rounded-xl bg-warn-bg px-4 py-2.5 text-[13px] text-warn">
          {n}
        </p>
      ))}
      <ul className="space-y-2">
        {result.items.map((i, n) => (
          <li key={`${i.kind}-${i.ref}-${n}`} className="rounded-2xl bg-panel p-4">
            <div className="flex flex-wrap items-center gap-2">
              <Pill tone={OUTCOME[i.outcome]?.tone ?? "neutral"}>{OUTCOME[i.outcome]?.label ?? i.outcome}</Pill>
              <span className="text-[12px] text-muted">{LEVEL_LABELS[i.level as Level]}</span>
              {i.ref && <span className="font-mono text-[12px] text-muted">{i.ref}</span>}
            </div>
            <p className="mt-2 text-[13px] font-medium">{i.title}</p>
            <p className="mt-1 line-clamp-3 text-[13px] whitespace-pre-line text-muted">{i.body}</p>
            {i.note && <p className="mt-1.5 text-[12px] text-muted">{i.note}</p>}
          </li>
        ))}
      </ul>
      {result.items.length === 0 && <p className="rounded-2xl bg-panel px-4 py-6 text-center text-[13px] text-muted">Nothing new to suggest right now.</p>}
      <p className="mt-4 text-[12px] text-muted">
        {result.already_open} already open · {result.would_expire} would be closed as resolved
      </p>
    </Dialog>
  );
}

export function HeaderControls({ canTest }: { canTest: boolean }) {
  const e = useEditor();
  const [testing, start] = useTransition();
  const [result, setResult] = useState<AgentDryRun | null>(null);
  return (
    <>
      <label className="flex h-9 items-center gap-1.5 rounded-full bg-panel pr-1 pl-3 text-[12px]" title="Rules are fixed and free; an LLM writes the suggestions. Default follows Settings › AI.">
        <span className="text-muted">Engine</span>
        <select
          value={e.engine}
          disabled={!e.canManage}
          onChange={(ev) => e.setEngine(ev.target.value as Engine)}
          aria-label="Engine for this agent"
          className="h-7 cursor-pointer rounded-full bg-white px-2 font-medium outline-none focus:ring-2 focus:ring-brand-200 disabled:cursor-default"
        >
          <option value="default">Default ({e.detail.workspace_engine === "llm" ? "LLM" : "Rules"})</option>
          <option value="rules">Rules</option>
          <option value="llm">LLM</option>
        </select>
      </label>
      <label className={clsx("flex h-9 items-center gap-2 rounded-full px-3 text-[12px] font-medium", e.enabled ? "bg-[#e7f6ec] text-ok" : "bg-panel text-muted")}>
        <Switch checked={e.enabled} onChange={e.setEnabled} disabled={!e.canManage} label="Agent active" />
        {e.enabled ? "Agent active" : "Agent off"}
      </label>
      {canTest && (
        <Button
          disabled={testing}
          onClick={() =>
            start(async () => {
              const r = await testRunAgentAction(e.detail.id);
              if (r.ok) setResult(r.result);
              else toast("Couldn't run the test", r.error);
            })
          }
        >
          <Zap size={15} /> {testing ? "Testing…" : "Test run"}
        </Button>
      )}
      {e.canManage && (
        <Button variant="dark" onClick={e.save} disabled={!e.dirty || e.saving}>
          <Check size={15} /> {e.saving ? "Saving…" : "Save changes"}
        </Button>
      )}
      {result && <TestRunDialog result={result} onClose={() => setResult(null)} />}
    </>
  );
}

export function Capabilities() {
  const e = useEditor();
  const { detail } = e;
  return (
    <section className="rounded-3xl bg-panel p-5">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-medium">What this agent can do</h2>
          <p className="text-[12px] text-muted">Pick the highest level of autonomy for each capability. Every decision is logged.</p>
        </div>
        {e.canManage && (
          <button
            type="button"
            onClick={e.resetLevels}
            disabled={Object.keys(e.overrides).length === 0}
            className="flex items-center gap-1.5 text-[12px] font-medium text-ink-2 enabled:hover:text-ink disabled:text-faint"
          >
            <RotateCcw size={13} /> Reset to policy
          </button>
        )}
      </div>
      <ul className="space-y-1.5">
        {detail.capabilities.map((c) => {
          const chosen = e.overrides[c.kind] ?? (detail.default_level as Level);
          const current = lowest(chosen, c.max_level);
          return (
            <li key={c.kind} className="flex flex-wrap items-center gap-3 rounded-xl bg-white px-3.5 py-2.5">
              <KindGlyph kind={c.kind} />
              <div className="min-w-[200px] flex-1">
                <p className="text-[13px] font-medium">{c.label}</p>
                <p className="text-[12px] text-muted">
                  {c.description}
                  {!e.overrides[c.kind] && " · workspace default"}
                </p>
              </div>
              <div className="inline-flex rounded-lg bg-panel p-0.5" role="radiogroup" aria-label={`${c.label} autonomy`}>
                {LEVELS.map((l) => {
                  const above = levelRank(l) > levelRank(c.max_level);
                  const why = above ? (levelRank(l) > levelRank(c.hard_max) ? "Not available for this action" : "Not allowed by your workspace policy") : LEVEL_LABELS[l];
                  return (
                    <button
                      key={l}
                      type="button"
                      role="radio"
                      aria-checked={current === l}
                      disabled={!e.canManage || above}
                      title={why}
                      onClick={() => e.setLevel(c.kind, l)}
                      className={clsx(
                        "flex items-center gap-1 rounded-md px-2.5 py-1 text-[12px] whitespace-nowrap transition",
                        current === l ? "bg-white font-medium text-ink shadow-[0_0_0_1px_var(--color-line-strong)]" : "text-ink-2 enabled:hover:text-ink",
                        above && "cursor-not-allowed text-faint",
                      )}
                    >
                      {l === "approve_first" && <Lock size={10} className={current === l ? "text-brand" : "text-faint"} />}
                      {LEVEL_LABELS[l]}
                    </button>
                  );
                })}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 text-[12px] text-muted">
        Observe posts information only. Recommend, Draft and Approve first wait for a person. Autonomous carries it out and logs it. Your workspace maximum is set in{" "}
        <Link href="/settings/ai" className="text-brand hover:underline">
          AI permissions
        </Link>
        .
      </p>
    </section>
  );
}

// The value reads as part of the sentence (highlighted, like the reference) but stays editable:
// it is a borderless input that shows its outline only on hover and focus.
const tokenInput =
  "rounded-md bg-brand-50 px-1 py-px text-center text-[12px] font-medium text-brand outline-none ring-brand-200 hover:ring-1 focus:bg-white focus:ring-2 disabled:bg-transparent disabled:text-muted disabled:ring-0 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none";

function GuardValue({ g, value, disabled, onChange }: { g: AgentGuardrail; value: string; disabled: boolean; onChange: (v: string) => void }) {
  if (g.kind === "time_range") {
    const [start = "", end = ""] = value.split("-");
    return (
      <>
        <input type="time" value={start} disabled={disabled} onChange={(ev) => onChange(`${ev.target.value}-${end}`)} aria-label={`${g.label} from`} className={clsx(tokenInput, "w-[74px]")} />
        {" to "}
        <input type="time" value={end} disabled={disabled} onChange={(ev) => onChange(`${start}-${ev.target.value}`)} aria-label={`${g.label} to`} className={clsx(tokenInput, "w-[74px]")} />
      </>
    );
  }
  return (
    <>
      <input
        type="number"
        min={g.min ?? undefined}
        max={g.max ?? undefined}
        value={value}
        disabled={disabled}
        onChange={(ev) => onChange(ev.target.value)}
        aria-label={`${g.label} (${g.unit})`}
        className={tokenInput}
        style={{ width: `calc(${Math.max(1, value.length)}ch + 12px)` }}
      />
      <span className={clsx("font-medium", disabled ? "text-muted" : "text-brand")}> {g.unit}</span>
    </>
  );
}

/** The help text's first sentence: what the guardrail does when on. The "Off: …" part goes in
 * the tooltip. */
const firstSentence = (help: string) => help.split(/(?<=\.)\s+/)[0]!.replace(/\.$/, "");

export function Guardrails() {
  const e = useEditor();
  return (
    <section id="guardrails" className="scroll-mt-6 rounded-3xl bg-panel p-4">
      <div className="px-1">
        <p className="text-[15px] font-medium">Guardrails</p>
        <p className="text-[12px] text-muted">Limits the agent works within on every run. Click a value to change it.</p>
      </div>
      <ul className="mt-2 divide-y divide-line">
        {e.detail.guardrails.map((g) => {
          const cur = e.guards[g.key] ?? { enabled: g.enabled, value: g.value };
          return (
            <li key={g.key} className="flex items-center gap-3 px-1 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium">{g.label}</p>
                <p className="mt-0.5 text-[12px] leading-relaxed text-muted" title={g.help}>
                  {g.kind !== "switch" && (
                    <>
                      <GuardValue g={g} value={cur.value} disabled={!e.canManage || !cur.enabled} onChange={(v) => e.setGuard(g.key, { ...cur, value: v })} />
                      {" · "}
                    </>
                  )}
                  {cur.enabled ? firstSentence(g.help) : "Off"}
                </p>
              </div>
              <Switch checked={cur.enabled} disabled={!e.canManage} onChange={(v) => e.setGuard(g.key, { ...cur, enabled: v })} label={g.label} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
