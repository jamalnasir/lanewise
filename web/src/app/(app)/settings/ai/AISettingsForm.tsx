"use client";

import clsx from "clsx";
import { CheckCircle2, ListChecks, PlugZap, Sparkles, XCircle } from "lucide-react";
import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";

import { AgentIcon } from "@/components/agents/SuggestionCard";
import { Field, inputClass, Notice, PasswordInput } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button, Panel } from "@/components/ui";
import type { AISettings, AISettingsIn, AITest } from "@/lib/api";
import { fmtInt } from "@/lib/format";

import { saveAiSettingsAction, testAiSettingsAction } from "./actions";

type Provider = { id: string; label: string; models: { id: string; label: string; note: string }[]; needs_key: boolean; needs_base_url: boolean; help: string };
type AgentEngine = "default" | "rules" | "llm";

function Section({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <Panel className="p-6">
      <h2 className="text-[17px] font-medium">{title}</h2>
      {subtitle && <p className="mt-0.5 mb-4 text-[13.5px] text-muted">{subtitle}</p>}
      {!subtitle && <div className="mb-4" />}
      {children}
    </Panel>
  );
}

function Choice({ active, onClick, disabled, icon, title, children }: { active: boolean; onClick: () => void; disabled?: boolean; icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-pressed={active}
      className={clsx(
        "flex flex-1 gap-3 rounded-2xl border-2 bg-white p-4 text-left transition disabled:cursor-not-allowed",
        active ? "border-brand shadow-card" : "border-transparent hover:border-line-strong",
      )}
    >
      <span className={clsx("flex h-9 w-9 shrink-0 items-center justify-center rounded-xl", active ? "bg-brand text-white" : "bg-panel text-ink-2")}>{icon}</span>
      <span>
        <span className="block text-[15px] font-medium">{title}</span>
        <span className="mt-0.5 block text-[13px] leading-snug text-muted">{children}</span>
      </span>
    </button>
  );
}

export function AISettingsForm({ settings, canManage }: { settings: AISettings; canManage: boolean }) {
  const providers = settings.providers as unknown as Provider[];
  const [engine, setEngine] = useState(settings.engine);
  const [provider, setProvider] = useState<string>(settings.provider);
  const [models, setModels] = useState<Record<string, string>>({ [settings.provider]: settings.model });
  const [baseUrl, setBaseUrl] = useState(settings.base_url);
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [agents, setAgents] = useState(() =>
    Object.fromEntries(settings.agents.map((a) => [a.id, { enabled: a.enabled, engine: a.engine as AgentEngine }])),
  );
  const [autoRun, setAutoRun] = useState(settings.auto_run);
  const [limit, setLimit] = useState(String(settings.monthly_call_limit));
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<AITest | null>(null);
  const [saving, startSave] = useTransition();
  const [testing, startTest] = useTransition();

  const p = providers.find((x) => x.id === provider) ?? providers[0]!;
  const model = models[provider] ?? (p.models[0]?.id ?? "");
  const sameProvider = provider === settings.provider;
  const keySaved = sameProvider && settings.has_key && !clearKey;
  const disabled = !canManage;

  const conn = { provider, model: model.trim(), base_url: p.needs_base_url ? baseUrl.trim() : "" };

  const save = () => {
    setError(null);
    const body: AISettingsIn = {
      engine,
      ...conn,
      provider: provider as AISettingsIn["provider"],
      api_key: apiKey.trim() || null,
      clear_key: clearKey,
      agents: agents as AISettingsIn["agents"],
      auto_run: autoRun,
      monthly_call_limit: Math.max(0, Number(limit) || 0),
    };
    startSave(async () => {
      const r = await saveAiSettingsAction(body);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setApiKey("");
      setClearKey(false);
      toast("AI settings saved", engine === "llm" || Object.values(agents).some((a) => a.engine === "llm") ? `Using ${model}` : "Using the rules engine");
    });
  };

  const runTest = () => {
    setTest(null);
    startTest(async () => setTest(await testAiSettingsAction({ ...conn, api_key: apiKey.trim() || undefined })));
  };

  return (
    <div className="space-y-5">
      {!canManage && <Notice>Only owners and admins can change these settings.</Notice>}

      <Section title="Engine" subtitle="How the AI agents work out what to suggest. You can also choose per agent below.">
        <div className="flex gap-3">
          <Choice active={engine === "rules"} onClick={() => setEngine("rules")} disabled={disabled} icon={<ListChecks size={18} />} title="Rules">
            Fixed rules and templates. Free, instant and predictable; no data leaves Lanewise.
          </Choice>
          <Choice active={engine === "llm"} onClick={() => setEngine("llm")} disabled={disabled} icon={<Sparkles size={18} />} title="LLM">
            A language model writes the suggestions and customer emails, and picks drivers from a shortlist the rules have checked.
            If the model fails, rules take over.
          </Choice>
        </div>
      </Section>

      <Section title="LLM provider" subtitle="Used by the LLM engine. Load and customer details in the suggestion are sent to this provider.">
        <div className="grid grid-cols-4 gap-2">
          {providers.map((x) => (
            <button
              key={x.id}
              type="button"
              disabled={disabled}
              onClick={() => {
                setProvider(x.id);
                setTest(null);
                setApiKey("");
              }}
              aria-pressed={provider === x.id}
              className={clsx(
                "rounded-xl border-2 bg-white px-3 py-2.5 text-left text-[14px] transition disabled:cursor-not-allowed",
                provider === x.id ? "border-brand font-medium" : "border-transparent hover:border-line-strong",
              )}
            >
              {x.label}
              {settings.provider === x.id && settings.has_key && <span className="block text-[12px] font-normal text-muted">Key saved</span>}
            </button>
          ))}
        </div>
        <p className="mt-3 text-[13px] text-muted">{p.help}</p>

        <div className="mt-4 grid grid-cols-2 gap-4">
          <Field label="Model">
            {p.models.length ? (
              <select value={model} disabled={disabled} onChange={(e) => setModels((m) => ({ ...m, [provider]: e.target.value }))} className={inputClass}>
                {p.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} · {m.note}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={model}
                disabled={disabled}
                onChange={(e) => setModels((m) => ({ ...m, [provider]: e.target.value }))}
                placeholder="Model name, exactly as the provider lists it"
                maxLength={120}
                className={inputClass}
              />
            )}
          </Field>
          {p.needs_base_url ? (
            <Field label="Server base URL" hint="The URL up to /v1; Lanewise calls /chat/completions on it.">
              <input value={baseUrl} disabled={disabled} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://ollama:11434/v1" maxLength={300} className={inputClass} />
            </Field>
          ) : (
            <div />
          )}
          <Field
            label={p.needs_key ? "API key" : "API key (optional)"}
            hint={keySaved ? `A key ending in ${settings.key_hint} is saved, encrypted. Leave this blank to keep it.` : "Stored encrypted. It's never shown again."}
            aside={
              keySaved && canManage ? (
                <button type="button" onClick={() => setClearKey(true)} className="text-[12.5px] font-normal text-bad hover:underline">
                  Remove saved key
                </button>
              ) : clearKey ? (
                <button type="button" onClick={() => setClearKey(false)} className="text-[12.5px] font-normal text-brand hover:underline">
                  Keep saved key
                </button>
              ) : undefined
            }
          >
            <PasswordInput
              value={apiKey}
              disabled={disabled}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={keySaved ? `•••• ${settings.key_hint}` : clearKey ? "The saved key will be removed" : "Paste the key"}
              autoComplete="off"
              maxLength={1000}
            />
          </Field>
          <div className="flex items-end gap-3 pb-0.5">
            <Button type="button" onClick={runTest} disabled={disabled || testing || !model.trim()}>
              <PlugZap size={16} /> {testing ? "Testing…" : "Test connection"}
            </Button>
            {test && (
              <span className={clsx("flex items-center gap-1.5 pb-3 text-[13.5px]", test.ok ? "text-ok" : "text-bad")}>
                {test.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
                {test.message}
                {test.ok && test.latency_ms > 0 && <span className="text-muted">· {test.latency_ms} ms</span>}
              </span>
            )}
          </div>
        </div>
      </Section>

      <Section title="Agents" subtitle="Turn agents on or off, and choose rules or LLM for each. “Default” follows the engine above.">
        <ul className="divide-y divide-line rounded-2xl bg-white">
          {settings.agents.map((a) => {
            const cur = agents[a.id]!;
            return (
              <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5">
                <AgentIcon agent={a.id} size={34} />
                <div className="min-w-[220px] flex-1">
                  <p className="text-[15px] font-medium">{a.label}</p>
                  <p className="text-[13px] leading-snug text-muted">{a.description}</p>
                </div>
                <select
                  value={cur.engine}
                  disabled={disabled || !cur.enabled}
                  onChange={(e) => setAgents((s) => ({ ...s, [a.id]: { ...cur, engine: e.target.value as AgentEngine } }))}
                  className={clsx(inputClass, "h-10 w-[170px] text-[14px]")}
                  aria-label={`${a.label} engine`}
                >
                  <option value="default">Default ({engine === "llm" ? "LLM" : "Rules"})</option>
                  <option value="rules">Rules</option>
                  <option value="llm">LLM</option>
                </select>
                <label className="flex items-center gap-2 text-[14px]">
                  <input
                    type="checkbox"
                    checked={cur.enabled}
                    disabled={disabled}
                    onChange={(e) => setAgents((s) => ({ ...s, [a.id]: { ...cur, enabled: e.target.checked } }))}
                    className="h-4 w-4 accent-[#5b3cf2]"
                  />
                  On
                </label>
              </li>
            );
          })}
        </ul>
      </Section>

      <Section title="Automation and limits">
        <div className="grid grid-cols-2 gap-6">
          <div>
            <label className="flex items-start gap-3 text-[14.5px]">
              <input type="checkbox" checked={autoRun} disabled={disabled} onChange={(e) => setAutoRun(e.target.checked)} className="mt-1 h-4 w-4 accent-[#5b3cf2]" />
              <span>
                Run the agents every 15 minutes
                <span className="block text-[13px] text-muted">
                  Otherwise they run when someone presses Run on the <Link href="/agents" className="text-brand hover:underline">AI agents</Link> page.
                </span>
              </span>
            </label>
            <div className="mt-5 max-w-[260px]">
              <Field label="LLM calls per month" hint="When reached, the agents use rules until next month. 0 means rules only.">
                <input type="number" min={0} max={100000} value={limit} disabled={disabled} onChange={(e) => setLimit(e.target.value)} className={inputClass} />
              </Field>
            </div>
          </div>
          <div className="rounded-2xl bg-white p-4">
            <p className="eyebrow">This month · {settings.usage.month}</p>
            <div className="mt-2 grid grid-cols-3 gap-3">
              <div>
                <p className="num text-[24px]">{fmtInt(settings.usage.llm_calls)}</p>
                <p className="text-[12.5px] text-muted">LLM calls</p>
              </div>
              <div>
                <p className="num text-[24px]">{fmtInt(settings.usage.input_tokens)}</p>
                <p className="text-[12.5px] text-muted">input tokens</p>
              </div>
              <div>
                <p className="num text-[24px]">{fmtInt(settings.usage.output_tokens)}</p>
                <p className="text-[12.5px] text-muted">output tokens</p>
              </div>
            </div>
            {settings.last_error && <p className="mt-3 text-[13px] text-warn">Last LLM error: {settings.last_error}</p>}
          </div>
        </div>
      </Section>

      {canManage && (
        <div className="flex items-center justify-end gap-3">
          {error && (
            <span role="alert" className="text-[14px] text-bad">
              {error}
            </span>
          )}
          <Button variant="primary" onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      )}
    </div>
  );
}
