"use client";

import clsx from "clsx";
import { Plus, Trash2 } from "lucide-react";
import { useRef, useState, useTransition } from "react";

import { Dialog } from "@/components/fleet/DriverForm";
import { inputClass } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button, Pill } from "@/components/ui";
import type { MessageTemplate, RenderedTemplate } from "@/lib/api";
import { SMS_SEGMENT, TEMPLATE_TOKENS, smsSegments } from "@/lib/inbox";

import { deleteTemplateAction, renderTemplateAction, saveTemplateAction } from "./actions";

type Form = { id: string | null; name: string; channel: "email" | "sms"; subject: string; body: string; auto_send: boolean };

const blank: Form = { id: null, name: "", channel: "email", subject: "", body: "", auto_send: false };
const toForm = (t: MessageTemplate): Form => ({
  id: t.id,
  name: t.name,
  channel: t.channel,
  subject: t.subject,
  body: t.body,
  auto_send: t.auto_send,
});

export function TemplatesDialog({
  templates,
  canWrite,
  onClose,
}: {
  templates: MessageTemplate[];
  canWrite: boolean;
  onClose: () => void;
}) {
  const [list, setList] = useState(templates);
  const [form, setForm] = useState<Form | null>(null);
  const [preview, setPreview] = useState<RenderedTemplate | null>(null);
  const [pending, start] = useTransition();
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Live preview against a real recent shipment (debounced). */
  const schedulePreview = (f: Form) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      if (!f.body.trim()) return setPreview(null);
      const r = await renderTemplateAction({ subject: f.channel === "email" ? f.subject : "", body: f.body, sample: true });
      if (r.ok) setPreview(r.rendered);
    }, 300);
  };

  const edit = (f: Form) => {
    setForm(f);
    schedulePreview(f);
  };
  const change = (patch: Partial<Form>) => {
    if (!form) return;
    const f = { ...form, ...patch };
    setForm(f);
    schedulePreview(f);
  };

  const insertToken = (token: string) => {
    if (!form) return;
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

  const save = () => {
    if (!form) return;
    start(async () => {
      const { id, ...body } = form;
      const r = await saveTemplateAction(id, body);
      if (!r.ok) return toast("Couldn't save the template", r.error);
      setList((l) => (id ? l.map((t) => (t.id === id ? r.template : t)) : [...l, r.template]));
      setForm(toForm(r.template));
      toast("Template saved", r.template.name);
    });
  };

  const remove = () => {
    if (!form?.id) return;
    const id = form.id;
    start(async () => {
      const r = await deleteTemplateAction(id);
      if (!r.ok) return toast("Couldn't delete the template", r.error);
      setList((l) => l.filter((t) => t.id !== id));
      setForm(null);
      setPreview(null);
      toast("Template deleted");
    });
  };

  return (
    <Dialog title="Message templates" onClose={onClose} wide>
      <div className="grid grid-cols-[230px_1fr] gap-5">
        <div className="space-y-1.5">
          {list.map((t) => (
            <button
              key={t.id}
              onClick={() => edit(toForm(t))}
              className={clsx(
                "w-full rounded-2xl px-3.5 py-2.5 text-left transition",
                form?.id === t.id ? "bg-brand-50 ring-2 ring-brand" : "bg-panel hover:bg-panel-2",
              )}
            >
              <p className="truncate text-[14.5px] font-medium">{t.name}</p>
              <p className="text-[12.5px] text-muted">
                {t.channel === "sms" ? "SMS" : "Email"} · used {t.use_count} {t.use_count === 1 ? "time" : "times"}
                {t.auto_send && " · auto-send"}
              </p>
            </button>
          ))}
          {list.length === 0 && <p className="px-1 py-2 text-[13.5px] text-muted">No templates yet.</p>}
          {canWrite && (
            <Button size="sm" variant="ghost" className="w-full" onClick={() => edit({ ...blank })}>
              <Plus size={15} /> New template
            </Button>
          )}
        </div>

        {form ? (
          <div className="space-y-3.5">
            <label className="block">
              <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">Name</span>
              <input value={form.name} onChange={(e) => change({ name: e.target.value })} maxLength={120} className={inputClass} disabled={!canWrite} />
            </label>
            <div>
              <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">Channel</span>
              <div className="flex w-fit rounded-full bg-panel p-0.5 text-[13.5px]">
                {(["sms", "email"] as const).map((ch) => (
                  <button
                    key={ch}
                    onClick={() => change({ channel: ch })}
                    disabled={!canWrite}
                    className={clsx("rounded-full px-4 py-1.5", form.channel === ch ? "bg-white font-medium shadow-card" : "text-muted")}
                  >
                    {ch === "sms" ? "SMS" : "Email"}
                  </button>
                ))}
              </div>
              {form.channel === "sms" && (
                <p className="mt-1.5 text-[12.5px] text-muted">SMS isn&apos;t connected yet; SMS templates can still be inserted into emails.</p>
              )}
            </div>
            {form.channel === "email" && (
              <label className="block">
                <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">Subject</span>
                <input value={form.subject} onChange={(e) => change({ subject: e.target.value })} maxLength={200} className={inputClass} disabled={!canWrite} />
              </label>
            )}
            <div>
              <span className="mb-1.5 flex items-center justify-between text-[13.5px] font-medium text-ink-2">
                Message
                {form.channel === "sms" && (
                  <span className={clsx("num text-[12.5px] font-normal", form.body.length > SMS_SEGMENT ? "text-warn" : "text-muted")}>
                    {form.body.length} / {SMS_SEGMENT} · {smsSegments(form.body)} {smsSegments(form.body) === 1 ? "segment" : "segments"}
                  </span>
                )}
              </span>
              <textarea
                ref={bodyRef}
                value={form.body}
                onChange={(e) => change({ body: e.target.value })}
                rows={7}
                maxLength={5000}
                disabled={!canWrite}
                className="w-full resize-y rounded-xl border border-line bg-white px-3.5 py-3 text-[15px] leading-snug outline-none focus:border-brand focus:ring-4 focus:ring-brand-100"
              />
              {canWrite && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {TEMPLATE_TOKENS.map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => insertToken(t)}
                      className="rounded-full bg-brand-50 px-2.5 py-1 font-mono text-[12.5px] text-brand hover:bg-brand-100"
                    >
                      {`{${t}}`}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="rounded-2xl bg-panel p-4">
              <p className="mb-2 flex items-center justify-between text-[12.5px] font-medium text-muted">
                Preview{preview?.shipment_number ? ` with ${preview.shipment_number}` : ""}
                {preview && preview.missing.length > 0 && (
                  <Pill tone="warn">Not known: {preview.missing.map((m) => `{${m}}`).join(", ")}</Pill>
                )}
              </p>
              {preview ? (
                <>
                  {form.channel === "email" && preview.subject && <p className="mb-1.5 text-[14px] font-medium">{preview.subject}</p>}
                  <p className="whitespace-pre-line text-[14px] leading-snug text-ink-2">{preview.body}</p>
                </>
              ) : (
                <p className="text-[13.5px] text-faint">Write a message to see it filled in with a real recent shipment.</p>
              )}
            </div>
            <label className="flex items-start gap-3 rounded-2xl border border-line p-3.5">
              <input
                type="checkbox"
                checked={form.auto_send}
                onChange={(e) => change({ auto_send: e.target.checked })}
                disabled={!canWrite}
                className="mt-1 h-4 w-4 accent-[#5b3cf2]"
              />
              <span className="text-[13.5px] leading-snug">
                <span className="font-medium">Customer agent may send this on its own</span>
                <span className="block text-muted">Recorded as a preference only. Nothing is sent automatically yet; every send is still approved by a person.</span>
              </span>
            </label>
            {canWrite && (
              <div className="flex items-center gap-2 pt-1">
                {form.id && (
                  <Button variant="ghost" size="sm" onClick={remove} disabled={pending} className="text-bad">
                    <Trash2 size={15} /> Delete
                  </Button>
                )}
                <Button variant="primary" size="sm" className="ml-auto" onClick={save} disabled={pending || !form.name.trim() || !form.body.trim()}>
                  {pending ? "Saving…" : "Save template"}
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="flex min-h-[320px] items-center justify-center rounded-2xl bg-panel p-6 text-center text-[14px] text-muted">
            Pick a template to edit it{canWrite ? ", or create a new one" : ""}.
          </div>
        )}
      </div>
    </Dialog>
  );
}
