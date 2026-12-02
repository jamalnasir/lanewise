"use client";

import clsx from "clsx";
import { ArrowDown, ArrowUp, CheckCircle2, CircleDashed, ListOrdered, Pencil, Plus, Search, Trash2, X, XCircle } from "lucide-react";
import { useEffect, useState, useTransition, type FormEvent, type ReactNode } from "react";

import { inputClass, Notice } from "@/components/forms";
import { SettingsActions } from "@/components/settings/SettingsTopbar";
import { SettingsCard, SettingsHeader, Switch } from "@/components/settings/ui";
import { toast } from "@/components/shell/Toaster";
import { Button, Pill } from "@/components/ui";
import type { ShippingRule, ShippingRuleAction, ShippingRuleCatalog, ShippingRuleCondition, ShippingRulePreview } from "@/lib/api";

import {
  deleteShippingRuleAction,
  previewShippingRulesAction,
  reorderShippingRulesAction,
  saveShippingRuleAction,
  toggleShippingRuleAction,
} from "./actions";

type Customer = { id: string; name: string };
type Field = { field: string; label: string; kind: "number" | "text" | "bool" | "customer"; unit?: string };
type Draft = { field: string; op: string; value: string | string[] | boolean };

const LIST_OPS = new Set(["in", "not_in"]);

function label(text: string, input: ReactNode, hint?: ReactNode) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{text}</span>
      {input}
      {hint && <span className="mt-1 block text-[12px] text-muted">{hint}</span>}
    </label>
  );
}

function toDraft(c: ShippingRuleCondition, kind: Field["kind"]): Draft {
  if (kind === "bool") return { field: c.field, op: c.op, value: c.value === true };
  if (kind === "customer") return { field: c.field, op: c.op, value: Array.isArray(c.value) ? c.value : [String(c.value)] };
  return { field: c.field, op: c.op, value: Array.isArray(c.value) ? c.value.join(", ") : String(c.value) };
}

function fromDraft(d: Draft, kind: Field["kind"]): ShippingRuleCondition {
  if (kind === "number") return { field: d.field, op: d.op, value: Number(d.value) };
  if (kind === "bool") return { field: d.field, op: d.op, value: d.value === true };
  if (kind === "customer") return { field: d.field, op: d.op, value: d.value as string[] };
  const text = String(d.value);
  const value = LIST_OPS.has(d.op) || d.op === "starts_with" ? text.split(",").map((x) => x.trim()).filter(Boolean) : text.trim();
  return { field: d.field, op: d.op, value };
}

function RuleDialog({
  rule,
  catalog,
  customers,
  onClose,
}: {
  rule: ShippingRule | null;
  catalog: ShippingRuleCatalog;
  customers: Customer[];
  onClose: () => void;
}) {
  const fields = catalog.fields as unknown as Field[];
  const kindOf = (f: string) => fields.find((x) => x.field === f)?.kind ?? "text";
  const firstOp = (f: string) => Object.keys(catalog.ops[kindOf(f)] ?? {})[0] ?? "is";
  const blank = (f = "weight_lb"): Draft => {
    const kind = kindOf(f);
    return { field: f, op: firstOp(f), value: kind === "bool" ? true : kind === "customer" ? [] : "" };
  };
  const a = (rule?.action ?? {}) as Partial<ShippingRuleAction>;
  const [name, setName] = useState(rule?.name ?? "");
  const [conds, setConds] = useState<Draft[]>(() =>
    (rule?.conditions ?? []).map((c) => toDraft(c as ShippingRuleCondition, kindOf(String(c.field)))),
  );
  const [select, setSelect] = useState<"cheapest" | "fastest" | "service">((a.select as "cheapest") ?? "cheapest");
  const [allowed, setAllowed] = useState<string[]>(a.carriers ?? []);
  const [maxDays, setMaxDays] = useState(a.max_transit_days ? String(a.max_transit_days) : "");
  const [carrier, setCarrier] = useState(a.carrier || catalog.carriers.find((c) => c.connected)?.code || catalog.carriers[0]?.code || "");
  const [service, setService] = useState(a.service_code ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const services = catalog.carriers.find((c) => c.code === carrier)?.services ?? [];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const set = (i: number, patch: Partial<Draft>) => setConds((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const bad = conds.find((c) => (kindOf(c.field) === "customer" ? !(c.value as string[]).length : kindOf(c.field) !== "bool" && !String(c.value).trim()));
    if (bad) return setError("Fill in every condition, or remove the empty one");
    const action: ShippingRuleAction = {
      select,
      carriers: select === "service" ? [] : allowed,
      max_transit_days: maxDays ? Number(maxDays) : null,
      carrier: select === "service" ? carrier : "",
      service_code: select === "service" ? service : "",
    };
    start(async () => {
      const r = await saveShippingRuleAction(rule?.id ?? null, {
        name: name.trim(),
        enabled: rule?.enabled ?? true,
        conditions: conds.map((c) => fromDraft(c, kindOf(c.field))),
        action,
      });
      if (r.ok) {
        toast(rule ? "Rule saved" : "Rule added", r.data.summary);
        onClose();
      } else setError(r.error);
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal aria-labelledby="rule-title">
      <button className="absolute inset-0 bg-ink/20 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      <form onSubmit={submit} className="relative max-h-[calc(100dvh-2rem)] w-full max-w-[680px] space-y-5 overflow-y-auto rounded-[28px] bg-white p-7 shadow-pop">
        <div className="flex items-start gap-4">
          <div className="flex-1">
            <h2 id="rule-title" className="text-[20px] font-medium tracking-[-0.02em]">
              {rule ? "Edit shipping rule" : "New shipping rule"}
            </h2>
            <p className="text-[13px] text-muted">When a shipment matches every condition, this rule picks the quote to recommend.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-2 hover:bg-panel" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {error && <Notice tone="bad">{error}</Notice>}

        {label("Name", <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} placeholder="e.g. Heavy freight by LTL" className={inputClass} />)}

        <fieldset className="space-y-2">
          <legend className="mb-1.5 text-[13px] font-medium">When</legend>
          {conds.length === 0 && <p className="rounded-2xl bg-panel px-4 py-3 text-[12.5px] text-muted">No conditions: the rule applies to every shipment.</p>}
          {conds.map((c, i) => {
            const kind = kindOf(c.field);
            const meta = fields.find((f) => f.field === c.field);
            const ops = catalog.ops[kind] ?? {};
            return (
              <div key={i} className="flex flex-wrap items-start gap-2 rounded-2xl bg-panel p-2 sm:flex-nowrap">
                <div className="w-full sm:w-[190px]">
                <select aria-label="Field" value={c.field} onChange={(e) => set(i, blank(e.target.value))} className={clsx(inputClass, "h-9")}>
                  {fields.map((f) => (
                    <option key={f.field} value={f.field}>
                      {f.label}
                    </option>
                  ))}
                </select>
                </div>
                <div className="w-[calc(50%-4px)] sm:w-[140px]">
                <select aria-label="Comparison" value={c.op} onChange={(e) => set(i, { op: e.target.value })} className={clsx(inputClass, "h-9")}>
                  {Object.entries(ops).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
                </div>
                <div className="min-w-[120px] flex-1">
                  {kind === "bool" ? (
                    <select aria-label="Value" value={c.value ? "yes" : "no"} onChange={(e) => set(i, { value: e.target.value === "yes" })} className={clsx(inputClass, "h-9")}>
                      <option value="yes">Yes</option>
                      <option value="no">No</option>
                    </select>
                  ) : kind === "customer" ? (
                    <select
                      aria-label="Customers"
                      multiple
                      value={c.value as string[]}
                      onChange={(e) => set(i, { value: [...e.target.selectedOptions].map((o) => o.value) })}
                      className={clsx(inputClass, "h-24 py-1")}
                    >
                      {customers.map((cu) => (
                        <option key={cu.id} value={cu.id}>
                          {cu.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      aria-label="Value"
                      value={String(c.value)}
                      onChange={(e) => set(i, { value: e.target.value })}
                      type={kind === "number" ? "number" : "text"}
                      min={kind === "number" ? 0 : undefined}
                      step="any"
                      placeholder={kind === "number" ? (meta?.unit ? `Number, in ${meta.unit}` : "Number") : LIST_OPS.has(c.op) || c.op === "starts_with" ? "Separate values with commas" : c.field.endsWith("country") ? "Two letters, e.g. US" : "Value"}
                      className={clsx(inputClass, "h-9")}
                    />
                  )}
                </div>
                <button type="button" onClick={() => setConds((cs) => cs.filter((_, j) => j !== i))} className="mt-1.5 rounded-full p-1.5 text-muted hover:bg-white hover:text-bad" aria-label="Remove condition">
                  <X size={15} />
                </button>
              </div>
            );
          })}
          {conds.length < 10 && (
            <button type="button" onClick={() => setConds((cs) => [...cs, blank()])} className="inline-flex items-center gap-1 text-[12.5px] font-medium text-brand hover:underline">
              <Plus size={14} /> Add condition
            </button>
          )}
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="mb-1.5 text-[13px] font-medium">Then recommend</legend>
          <div role="radiogroup" className="grid gap-2 sm:grid-cols-3">
            {(Object.entries(catalog.selects) as ["cheapest" | "fastest" | "service", string][]).map(([k, v]) => (
              <label key={k} className={clsx("flex cursor-pointer items-center gap-2 rounded-2xl border px-3 py-2.5 text-[13px]", select === k ? "border-brand bg-brand-50" : "border-line hover:bg-panel")}>
                <input type="radio" name="select" value={k} checked={select === k} onChange={() => setSelect(k)} className="accent-[var(--color-brand)]" />
                {v[0]!.toUpperCase() + v.slice(1)} {k === "service" ? "" : "quote"}
              </label>
            ))}
          </div>

          {select === "service" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {label(
                "Carrier",
                <select
                  value={carrier}
                  onChange={(e) => {
                    setCarrier(e.target.value);
                    setService("");
                  }}
                  className={inputClass}
                >
                  {catalog.carriers.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name}
                      {c.connected ? "" : " (not connected)"}
                    </option>
                  ))}
                </select>,
              )}
              {label(
                "Service",
                <select value={service} onChange={(e) => setService(e.target.value)} required className={inputClass}>
                  <option value="" disabled>
                    Choose a service
                  </option>
                  {services.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.name}
                    </option>
                  ))}
                </select>,
                "If it doesn't quote, the cheapest allowed quote is suggested instead.",
              )}
            </div>
          ) : (
            <div>
              <p className="mb-1.5 text-[12.5px] font-medium text-ink-2">From carriers</p>
              <div className="flex flex-wrap gap-2">
                {catalog.carriers.map((c) => {
                  const on = allowed.includes(c.code);
                  return (
                    <button
                      key={c.code}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setAllowed((xs) => (on ? xs.filter((x) => x !== c.code) : [...xs, c.code]))}
                      className={clsx("rounded-full border px-3 py-1.5 text-[12.5px]", on ? "border-brand bg-brand-50 font-medium text-brand" : "border-line text-ink-2 hover:bg-panel", !c.connected && "opacity-60")}
                      aria-label={c.connected ? c.name : `${c.name} (not connected yet)`}
                      title={c.connected ? undefined : "Not connected yet"}
                    >
                      {c.name}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1 text-[12px] text-muted">{allowed.length ? "Only these carriers' quotes can be recommended." : "None picked: any carrier."}</p>
            </div>
          )}
          {label(
            "Arrives within",
            <div className="flex items-center gap-2">
              <div className="w-28">
                <input type="number" min={1} max={30} value={maxDays} onChange={(e) => setMaxDays(e.target.value)} placeholder="Any" className={inputClass} />
              </div>
              <span className="text-[13px] text-muted">days</span>
            </div>,
            "Quotes that take longer, or don't say, are set aside.",
          )}
        </fieldset>

        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? "Saving…" : rule ? "Save rule" : "Add rule"}
          </Button>
        </div>
      </form>
    </div>
  );
}

function Tester() {
  const [number, setNumber] = useState("");
  const [result, setResult] = useState<ShippingRulePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    start(async () => {
      const r = await previewShippingRulesAction(number);
      if (r.ok) setResult(r.data);
      else {
        setResult(null);
        setError(r.error);
      }
    });
  };
  return (
    <SettingsCard title="Try a shipment" subtitle="See which rule a shipment matches, condition by condition. No carrier is asked.">
      <form onSubmit={submit} className="flex gap-2">
        <input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="Shipment number, e.g. SL-49147" className={clsx(inputClass, "h-9 flex-1 bg-white")} />
        <Button type="submit" disabled={pending} className="h-9">
          <Search size={15} /> {pending ? "Checking…" : "Check"}
        </Button>
      </form>
      {error && <Notice tone="bad">{error}</Notice>}
      {result && (
        <div className="space-y-2 text-[12.5px]">
          <p className="font-medium">
            {result.shipment_number}:{" "}
            {result.matched ? <span className="text-ok">matches “{result.matched.name}”</span> : <span className="text-muted">no rule matches; quotes are shown cheapest first</span>}
          </p>
          <ol className="space-y-1.5">
            {result.rules.map((r, i) => (
              <li key={r.id} className={clsx("rounded-2xl bg-white px-3 py-2", r.matched && "ring-2 ring-ok/40")}>
                <p className="flex items-center gap-2 font-medium">
                  <span className="num text-muted">{i + 1}</span> {r.name}
                  {!r.enabled && <span className="text-[11px] font-normal text-muted">· off</span>}
                  {r.matched && <span className="text-[11px] font-normal text-ok">· used</span>}
                </p>
                <ul className="mt-1 space-y-0.5">
                  {r.checks.length === 0 && <li className="text-muted">Every shipment</li>}
                  {r.checks.map((c, j) => (
                    <li key={j} className={clsx("flex items-center gap-1.5", c.ok ? "text-ink-2" : "text-muted")}>
                      {c.ok ? <CheckCircle2 size={13} className="text-ok" /> : <XCircle size={13} className="text-bad" />} {c.text}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        </div>
      )}
    </SettingsCard>
  );
}

export function ShippingRulesManager({
  rules,
  catalog,
  customers,
  canEdit,
}: {
  rules: ShippingRule[];
  catalog: ShippingRuleCatalog;
  customers: Customer[];
  canEdit: boolean;
}) {
  const [editing, setEditing] = useState<ShippingRule | "new" | null>(null);
  const [pending, start] = useTransition();
  const active = rules.filter((r) => r.enabled).length;
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, done?: string) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) toast("Couldn't do that", r.error);
      else if (done) toast(done);
    });
  const move = (i: number, by: -1 | 1) => {
    const ids = rules.map((r) => r.id);
    const [x] = ids.splice(i, 1);
    ids.splice(i + by, 0, x!);
    run(() => reorderShippingRulesAction(ids));
  };

  return (
    <>
      {canEdit && (
        <SettingsActions>
          <Button variant="primary" className="h-10" onClick={() => setEditing("new")}>
            <Plus size={16} /> New rule
          </Button>
        </SettingsActions>
      )}
      <SettingsHeader
        title="Shipping rules"
        subtitle="Checked top to bottom when a shipment's rates are fetched. The first rule that matches marks the quote to buy and sets aside the ones it doesn't allow. People can still choose any quote."
        badges={
          <Pill tone={active ? "ok" : "neutral"} icon={<ListOrdered size={13} />}>
            {active} active
          </Pill>
        }
      />

      <div className="grid gap-5 2xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className={clsx("flex flex-col gap-3", pending && "opacity-60")}>
          {rules.length === 0 && (
            <SettingsCard>
              <div className="flex flex-col items-center gap-2 py-8 text-center">
                <CircleDashed size={22} className="text-muted" />
                <p className="text-[14px] font-medium">No shipping rules yet</p>
                <p className="max-w-md text-[12.5px] text-muted">
                  Without rules, quotes are listed cheapest first and nothing is recommended. Add a rule such as “over 150 lb → cheapest from the LTL carriers” or “to Canada → UPS Standard”.
                </p>
                {canEdit && (
                  <Button variant="primary" className="mt-2" onClick={() => setEditing("new")}>
                    <Plus size={16} /> New rule
                  </Button>
                )}
              </div>
            </SettingsCard>
          )}
          {rules.map((r, i) => (
            <SettingsCard key={r.id} className={clsx(!r.enabled && "opacity-70")}>
              <div className="flex items-start gap-3">
                <span className="num flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white text-[12px] font-medium shadow-card">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-medium">{r.name}</p>
                  <p className="mt-0.5 text-[12.5px] text-ink-2">{r.summary}</p>
                </div>
                <Switch on={r.enabled} disabled={!canEdit || pending} label={r.enabled ? `Switch off ${r.name}` : `Switch on ${r.name}`} onChange={(v) => run(() => toggleShippingRuleAction(r.id, v), v ? "Rule switched on" : "Rule switched off")} />
              </div>
              {canEdit && (
                <div className="flex items-center justify-end gap-1 border-t border-line pt-2 text-[12px]">
                  <IconButton label="Move up" disabled={i === 0 || pending} onClick={() => move(i, -1)}>
                    <ArrowUp size={14} />
                  </IconButton>
                  <IconButton label="Move down" disabled={i === rules.length - 1 || pending} onClick={() => move(i, 1)}>
                    <ArrowDown size={14} />
                  </IconButton>
                  <IconButton label="Edit" onClick={() => setEditing(r)}>
                    <Pencil size={14} />
                  </IconButton>
                  <IconButton
                    label="Remove"
                    danger
                    disabled={pending}
                    onClick={() => {
                      if (confirm(`Remove the rule “${r.name}”?`)) run(() => deleteShippingRuleAction(r.id), "Rule removed");
                    }}
                  >
                    <Trash2 size={14} />
                  </IconButton>
                </div>
              )}
            </SettingsCard>
          ))}
          {rules.length > 0 && <p className="px-1 text-[12px] text-muted">Shipments no rule matches get no recommendation; their quotes stay cheapest first.</p>}
        </div>
        <div className="flex flex-col gap-3">
          <Tester />
        </div>
      </div>

      {editing && <RuleDialog rule={editing === "new" ? null : editing} catalog={catalog} customers={customers} onClose={() => setEditing(null)} />}
    </>
  );
}

function IconButton({ label, children, onClick, disabled, danger }: { label: string; children: ReactNode; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={clsx("rounded-full p-2 text-muted hover:bg-white disabled:opacity-35", danger ? "hover:text-bad" : "hover:text-ink")}
    >
      {children}
    </button>
  );
}
