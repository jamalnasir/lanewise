"use client";

import clsx from "clsx";
import { Plus, ShieldCheck, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";

import { toast } from "@/components/shell/Toaster";
import { AgentOrb, Button } from "@/components/ui";
import type { MessageTemplate, RenderedTemplate } from "@/lib/api";
import { SMS_SEGMENT, TEMPLATE_TOKENS, smsSegments } from "@/lib/inbox";

import { deleteTemplateAction, renderTemplateAction, saveTemplateAction } from "./actions";

type Form = { id: string | null; name: string; channel: "email" | "sms"; subject: string; body: string; auto_send: boolean };

const blank: Form = { id: null, name: "", channel: "sms", subject: "", body: "", auto_send: false };
const toForm = (t: MessageTemplate): Form => ({ id: t.id, name: t.name, channel: t.channel, subject: t.subject, body: t.body, auto_send: t.auto_send });

const fieldClass = "w-full rounded-2xl border border-line bg-panel px-5 text-[15px] outline-none focus:border-brand focus:bg-white focus:ring-4 focus:ring-brand-100 disabled:opacity-70";

/** The message text with {tokens} in brand colour. Drawn behind a transparent textarea so the
 * tokens are highlighted while you type; both share the same font, padding and wrapping. */
function Highlighted({ text }: { text: string }) {
  const parts = text.split(/(\{[^{}\n]+\})/g);
  return (
    <>
      {parts.map((p, i) => (p.startsWith("{") && p.endsWith("}") ? <span key={i} className="text-brand">{p}</span> : <span key={i}>{p}</span>))}
      {/* keeps a trailing newline's empty line in the measured height */}
      {"​"}
    </>
  );
}

function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={clsx("relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-60", on ? "bg-brand" : "bg-line-strong")}
    >
      <span className={clsx("absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-[left]", on ? "left-6" : "left-1")} />
    </button>
  );
}

export function TemplatesDialog({ templates, canWrite, onClose }: { templates: MessageTemplate[]; canWrite: boolean; onClose: () => void }) {
  const [list, setList] = useState(templates);
  // Open on the first template, so the dialog never starts as an empty, differently sized pane.
  const [form, setForm] = useState<Form>(() => (templates[0] ? toForm(templates[0]) : { ...blank }));
  const [saved, setSaved] = useState<Form>(form);
  const [preview, setPreview] = useState<RenderedTemplate | null>(null);
  const [pending, start] = useTransition();
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  /** Live preview against a real recent shipment (debounced). */
  const schedulePreview = (f: Form) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      if (!f.body.trim()) return setPreview(null);
      const r = await renderTemplateAction({ subject: f.channel === "email" ? f.subject : "", body: f.body, sample: true });
      if (r.ok) setPreview(r.rendered);
    }, 250);
  };
  useEffect(() => {
    schedulePreview(form);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
    // Only the first template's preview on open; later changes go through change().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = (f: Form) => {
    setForm(f);
    setSaved(f);
    schedulePreview(f);
  };
  const change = (patch: Partial<Form>) => {
    const f = { ...form, ...patch };
    setForm(f);
    schedulePreview(f);
  };

  const insertToken = (token: string) => {
    const el = bodyRef.current;
    const tag = `{${token}}`;
    const at = el ? el.selectionStart : form.body.length;
    const end = el ? el.selectionEnd : form.body.length;
    change({ body: form.body.slice(0, at) + tag + form.body.slice(end) });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + tag.length, at + tag.length);
    });
  };

  const save = () =>
    start(async () => {
      const { id, ...body } = form;
      const r = await saveTemplateAction(id, body);
      if (!r.ok) return toast("Couldn't save the template", r.error);
      setList((l) => (id ? l.map((t) => (t.id === id ? r.template : t)) : [...l, r.template]));
      const next = toForm(r.template);
      setForm(next);
      setSaved(next);
      toast("Template saved", r.template.name);
    });

  const remove = () => {
    const id = form.id;
    if (!id) return;
    start(async () => {
      const r = await deleteTemplateAction(id);
      if (!r.ok) return toast("Couldn't delete the template", r.error);
      const rest = list.filter((t) => t.id !== id);
      setList(rest);
      pick(rest[0] ? toForm(rest[0]) : { ...blank });
      toast("Template deleted");
    });
  };

  const chars = form.body.length;
  const segments = smsSegments(form.body);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal aria-label="Message templates">
      <button className="absolute inset-0 bg-ink/25 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      {/* Fixed size: picking a template or switching channel never resizes the dialog. */}
      <div className="relative flex h-[min(860px,calc(100dvh-2rem))] w-[min(1180px,calc(100vw-2rem))] flex-col overflow-hidden rounded-[32px] bg-white shadow-pop">
        <div className="shrink-0 px-9 pt-8 pb-6">
          <div className="flex items-start justify-between gap-6">
            <div>
              <span className="inline-flex items-center gap-2 rounded-full bg-brand-50 py-1 pr-3.5 pl-1.5 text-[13px] font-medium text-brand">
                <AgentOrb size={20} /> Customer Agent
              </span>
              <h2 className="mt-3 text-[30px] leading-tight font-normal tracking-[-0.02em]">Message templates</h2>
              <p className="mt-2 max-w-[760px] text-[15px] leading-relaxed text-muted">
                Reusable messages for customers and drivers. The Customer Agent fills in the details from the real shipment, and a person approves every send.
              </p>
            </div>
            <button type="button" onClick={onClose} className="rounded-full p-2 hover:bg-panel" aria-label="Close">
              <X size={22} />
            </button>
          </div>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[340px_minmax(0,1fr)] gap-7 px-9 pb-6">
          <nav className="flex min-h-0 flex-col overflow-y-auto rounded-3xl bg-panel p-3" aria-label="Templates">
            {list.map((t) => {
              const active = form.id === t.id;
              return (
                <button
                  key={t.id}
                  onClick={() => pick(toForm(t))}
                  aria-current={active}
                  className={clsx("flex w-full items-center gap-3 rounded-2xl px-5 py-4 text-left transition", active ? "bg-white shadow-card" : "hover:bg-white/60")}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium">{t.name}</span>
                    <span className="block truncate text-[13px] text-muted">
                      {t.channel === "sms" ? "SMS" : "Email"} · sent {t.use_count} {t.use_count === 1 ? "time" : "times"}
                      {!t.auto_send && " · asks first"}
                    </span>
                  </span>
                  {t.auto_send && <span className="rounded-full bg-[#e7f6ec] px-3 py-1 text-[12.5px] font-medium text-ok">Auto</span>}
                </button>
              );
            })}
            {list.length === 0 && <p className="px-5 py-4 text-[13px] text-muted">No templates yet.</p>}
            {canWrite && (
              <button onClick={() => pick({ ...blank })} className={clsx("mt-1 flex items-center gap-2 rounded-2xl px-5 py-4 text-[15px] font-medium text-brand hover:bg-white/60", form.id === null && "bg-white shadow-card")}>
                <Plus size={18} /> New template
              </button>
            )}
          </nav>

          <div className="min-h-0 overflow-y-auto pr-1 [scrollbar-width:thin]">
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-6">
              <label className="block">
                <span className="mb-2 block text-[14px] font-medium text-ink-2">Name</span>
                <input value={form.name} onChange={(e) => change({ name: e.target.value })} maxLength={120} disabled={!canWrite} placeholder="e.g. ETA update" className={clsx(fieldClass, "h-[58px]")} />
              </label>
              <div>
                <span className="mb-2 block text-[14px] font-medium text-ink-2">Channel</span>
                <div className="flex h-[58px] items-center rounded-full bg-panel p-1.5 text-[15px]">
                  {(["sms", "email"] as const).map((ch) => (
                    <button
                      key={ch}
                      onClick={() => change({ channel: ch })}
                      disabled={!canWrite}
                      aria-pressed={form.channel === ch}
                      className={clsx("h-full rounded-full px-6", form.channel === ch ? "bg-white font-medium shadow-card" : "text-muted hover:text-ink")}
                    >
                      {ch === "sms" ? "SMS" : "Email"}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {form.channel === "email" && (
              <label className="mt-5 block">
                <span className="mb-2 block text-[14px] font-medium text-ink-2">Subject</span>
                <input value={form.subject} onChange={(e) => change({ subject: e.target.value })} maxLength={200} disabled={!canWrite} className={clsx(fieldClass, "h-[52px]")} />
              </label>
            )}

            <span className="mt-5 mb-2 block text-[14px] font-medium text-ink-2">Message</span>
            <div className="relative rounded-2xl border border-line bg-white focus-within:border-brand focus-within:ring-4 focus-within:ring-brand-100">
              <div aria-hidden className="min-h-[96px] px-5 py-4 text-[15px] leading-[1.65] break-words whitespace-pre-wrap text-ink">
                <Highlighted text={form.body} />
              </div>
              <textarea
                ref={bodyRef}
                value={form.body}
                onChange={(e) => change({ body: e.target.value })}
                maxLength={5000}
                disabled={!canWrite}
                placeholder="Hi {first name}, {shipment} is on the way…"
                spellCheck
                className="absolute inset-0 h-full w-full resize-none overflow-hidden bg-transparent px-5 py-4 text-[15px] leading-[1.65] break-words whitespace-pre-wrap text-transparent caret-ink outline-none placeholder:text-faint"
              />
            </div>
            <p className={clsx("num mt-2.5 text-[13px]", form.channel === "sms" && chars > SMS_SEGMENT ? "text-warn" : "text-muted")}>
              {form.channel === "sms"
                ? `${chars} of ${SMS_SEGMENT} characters · ${segments} SMS${segments > 1 ? " messages" : ""}`
                : `${chars} characters`}
            </p>

            {canWrite && (
              <div className="mt-4 flex flex-wrap gap-2.5">
                {TEMPLATE_TOKENS.map((t) => (
                  <button key={t} type="button" onClick={() => insertToken(t)} className="rounded-xl bg-brand-50 px-3.5 py-1.5 text-[14px] text-brand hover:bg-brand-100">
                    {`{${t}}`}
                  </button>
                ))}
              </div>
            )}

            <div className="mt-5 rounded-3xl bg-panel p-6">
              <p className="eyebrow mb-3 truncate">
                Preview{preview?.recipient ? ` · ${preview.recipient}` : preview?.shipment_number ? ` · ${preview.shipment_number}` : ""}
              </p>
              <div className="min-h-[72px] rounded-2xl bg-white px-6 py-4 text-[15px] leading-relaxed">
                {preview ? (
                  <>
                    {form.channel === "email" && preview.subject && <p className="mb-1.5 font-medium">{preview.subject}</p>}
                    <p className="whitespace-pre-line text-ink-2">{preview.body}</p>
                  </>
                ) : (
                  <p className="text-faint">Write a message to see it filled in with a real recent shipment.</p>
                )}
              </div>
              {preview && preview.missing.length > 0 && (
                <p className="mt-3 text-[12.5px] text-warn">Not known for this shipment, left as written: {preview.missing.map((m) => `{${m}}`).join(", ")}</p>
              )}
            </div>

            <div className="mt-6 flex items-center gap-6">
              <div className="flex-1">
                <p className="text-[15px] font-medium">Customer Agent may send this on its own</p>
                <p className="text-[13px] text-muted">Saved as a preference. For now a person still approves every send.</p>
              </div>
              <Toggle on={form.auto_send} onChange={(v) => change({ auto_send: v })} disabled={!canWrite} label="Customer Agent may send this on its own" />
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-3 border-t border-line px-9 py-5">
          <span className="flex flex-1 items-center gap-2 text-[13px] text-muted">
            <ShieldCheck size={17} /> Edits apply to future messages only
          </span>
          {canWrite && form.id && (
            <Button variant="ghost" onClick={remove} disabled={pending} className="text-bad">
              <Trash2 size={16} /> Delete
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          {canWrite && (
            <Button variant="primary" onClick={save} disabled={pending || !dirty || !form.name.trim() || !form.body.trim()}>
              {pending ? "Saving…" : "Save template"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
