"use client";

import clsx from "clsx";
import { Search, Send, Sparkles, StickyNote, Truck, X } from "lucide-react";
import { useState, useTransition } from "react";

import { Dialog } from "@/components/fleet/DriverForm";
import { inputClass } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Avatar, Button } from "@/components/ui";
import type { Customer, Driver, MessageTemplate } from "@/lib/api";
import { TONES, engineLabel, type Tone } from "@/lib/inbox";

import {
  createConversationAction,
  draftNewAction,
  recipientShipmentsAction,
  renderTemplateAction,
  type ShipmentOption,
} from "./actions";
import type { ComposePreset } from "./InboxView";

type Recipient =
  | { type: "contact"; customerId: string; contactId: string; name: string; company: string; email: string }
  | { type: "driver"; driverId: string; name: string; email: string; code: string }
  | { type: "internal" };

function fromPreset(preset: ComposePreset | null, customers: Customer[], drivers: Driver[]): Recipient | null {
  if (!preset) return null;
  if (preset.driverId) {
    const d = drivers.find((x) => x.id === preset.driverId);
    return d ? { type: "driver", driverId: d.id, name: d.name, email: d.email, code: d.code } : null;
  }
  const c = customers.find((x) => x.id === preset.customerId) ?? customers.find((x) => x.contacts.some((k) => k.id === preset.contactId));
  if (!c) return null;
  const k = c.contacts.find((x) => x.id === preset.contactId) ?? c.contacts.find((x) => x.is_primary) ?? c.contacts[0];
  return k ? { type: "contact", customerId: c.id, contactId: k.id, name: k.name, company: c.name, email: k.email } : null;
}

export function NewMessageDialog({
  customers,
  drivers,
  templates,
  preset,
  onClose,
  onSent,
}: {
  customers: Customer[];
  drivers: Driver[];
  templates: MessageTemplate[];
  preset: ComposePreset | null;
  onClose: () => void;
  onSent: (conversationId: string) => void;
}) {
  const [to, setTo] = useState<Recipient | null>(() => fromPreset(preset, customers, drivers));
  const [search, setSearch] = useState("");
  const [shipments, setShipments] = useState<ShipmentOption[] | null>(null);
  const [about, setAbout] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [engine, setEngine] = useState("");
  const [tones, setTones] = useState(false);
  const [pending, start] = useTransition();
  const internal = to?.type === "internal";

  const options = (() => {
    const needle = search.trim().toLowerCase();
    const match = (...parts: string[]) => !needle || parts.some((p) => p.toLowerCase().includes(needle));
    const contacts = customers.flatMap((c) =>
      c.contacts
        .filter((k) => match(k.name, c.name, k.email))
        .map((k) => ({ key: k.id, r: { type: "contact", customerId: c.id, contactId: k.id, name: k.name, company: c.name, email: k.email } as Recipient, sub: `${c.name}${k.title ? ` · ${k.title}` : ""}`, email: k.email })),
    );
    const drv = drivers
      .filter((d) => match(d.name, d.code, "driver"))
      .map((d) => ({ key: d.id, r: { type: "driver", driverId: d.id, name: d.name, email: d.email, code: d.code } as Recipient, sub: `Driver · ${d.code}`, email: d.email }));
    return [...contacts, ...drv].slice(0, 40);
  })();

  const loadShipments = (r: Recipient | null) => {
    if (!r || r.type === "internal") return setShipments([]);
    start(async () => {
      const res = await recipientShipmentsAction(r.type === "contact" ? { customerId: r.customerId } : { driverName: r.name });
      setShipments(res.ok ? res.items : []);
    });
  };

  const choose = (r: Recipient) => {
    setTo(r);
    setAbout("");
    setShipments(null);
    loadShipments(r);
  };

  const ctx = () => ({
    contact_id: to?.type === "contact" ? to.contactId : null,
    driver_id: to?.type === "driver" ? to.driverId : null,
    shipment_id: about || null,
  });

  const insertTemplate = (id: string) => {
    if (!id) return;
    start(async () => {
      const r = await renderTemplateAction({ template_id: id, ...ctx() });
      if (!r.ok) return toast("Couldn't use the template", r.error);
      setBody(r.rendered.body);
      if (r.rendered.subject) setSubject(r.rendered.subject);
      setTemplateId(id);
      setEngine("");
      if (r.rendered.missing.length)
        toast("Fill in before sending", r.rendered.missing.map((t) => `{${t}}`).join(", ") + " isn't known yet. Pick the shipment first?");
    });
  };

  const draft = (tone: Tone) =>
    start(async () => {
      const r = await draftNewAction({ tone, ...ctx() });
      if (!r.ok) return toast("Couldn't draft a message", r.error);
      setBody(r.draft.text);
      setTemplateId(null);
      setEngine(engineLabel(r.draft.engine, r.draft.model) + (r.draft.note ? ` · ${r.draft.note}` : ""));
      setTones(false);
    });

  const send = () => {
    if (!to || !body.trim()) return;
    start(async () => {
      const r = await createConversationAction({
        kind: to.type === "contact" ? "customer" : to.type,
        ...ctx(),
        channel: internal ? "note" : "email",
        subject,
        body,
        template_id: templateId,
      });
      if (!r.ok) return toast("Couldn't send", r.error);
      toast(to.type === "internal" ? "Note posted for the team" : `Emailed ${to.name}`);
      onSent(r.id);
    });
  };

  const noEmail = to && to.type !== "internal" && !to.email;

  return (
    <Dialog title="New message" onClose={onClose} wide>
      <div className="space-y-4">
        <div>
          <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">To</span>
          {to ? (
            <div className="flex items-center gap-3 rounded-xl border border-line bg-white px-3.5 py-2.5">
              {to.type === "internal" ? (
                <StickyNote size={20} className="text-warn" />
              ) : (
                <Avatar name={to.name} size={30} />
              )}
              <div className="min-w-0 flex-1 leading-tight">
                <p className="truncate font-medium">{to.type === "internal" ? "Internal (your team)" : to.name}</p>
                <p className="truncate text-[13px] text-muted">
                  {to.type === "contact" ? `${to.company} · ${to.email || "no email"}` : to.type === "driver" ? `Driver · ${to.code} · ${to.email || "no email"}` : "A note only your team sees; nothing is sent"}
                </p>
              </div>
              <button onClick={() => setTo(null)} className="rounded-full p-1.5 text-muted hover:bg-panel" aria-label="Change recipient">
                <X size={16} />
              </button>
            </div>
          ) : (
            <div className="rounded-xl border border-line bg-white">
              <label className="flex items-center gap-2 border-b border-line px-3.5">
                <Search size={16} className="text-faint" />
                <input
                  autoFocus
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search a customer contact or a driver"
                  className="h-11 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
                />
              </label>
              <ul className="max-h-64 overflow-y-auto p-1.5">
                {!search && (
                  <li>
                    <button onClick={() => choose({ type: "internal" })} className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-panel">
                      <StickyNote size={18} className="text-warn" />
                      <span className="text-[14.5px] font-medium">Internal note for the team</span>
                    </button>
                  </li>
                )}
                {options.map((o) => (
                  <li key={o.key}>
                    <button onClick={() => choose(o.r)} className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-panel">
                      {o.r.type === "driver" ? <Truck size={18} className="text-muted" /> : <Avatar name={o.r.type === "contact" ? o.r.name : ""} size={26} />}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14.5px] font-medium">{o.r.type !== "internal" && o.r.name}</span>
                        <span className="block truncate text-[12.5px] text-muted">{o.sub}</span>
                      </span>
                      <span className={clsx("truncate text-[12.5px]", o.email ? "text-faint" : "text-warn")}>{o.email || "no email"}</span>
                    </button>
                  </li>
                ))}
                {options.length === 0 && <li className="px-2.5 py-3 text-[13.5px] text-muted">No contact or driver matches.</li>}
              </ul>
            </div>
          )}
        </div>

        {to && !internal && (
          <div className="grid grid-cols-2 gap-4">
            <div>
              <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">Channel</span>
              <div className="flex w-fit rounded-full bg-panel p-0.5 text-[13.5px]">
                <span className="rounded-full bg-white px-4 py-1.5 font-medium shadow-card">Email</span>
                <span className="cursor-not-allowed px-4 py-1.5 text-faint" title="SMS isn't connected yet">
                  SMS · not connected
                </span>
              </div>
            </div>
            <label className="block">
              <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">About</span>
              <select
                value={about}
                onChange={(e) => setAbout(e.target.value)}
                onFocus={() => shipments === null && loadShipments(to)}
                className={clsx(inputClass, "h-11")}
              >
                <option value="">General</option>
                {(shipments ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}

        {to && (
          <>
            <label className="block">
              <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">Subject</span>
              <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} className={inputClass} placeholder={internal ? "What it's about" : "Leave empty to use the shipment number"} />
            </label>
            <div>
              <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">Message</span>
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={7}
                maxLength={10000}
                className="w-full resize-y rounded-xl border border-line bg-white px-3.5 py-3 text-[15px] leading-snug outline-none focus:border-brand focus:ring-4 focus:ring-brand-100"
              />
              {engine && (
                <p className="mt-1 flex items-center gap-1.5 text-[12.5px] text-brand">
                  <Sparkles size={13} /> {engine}. Review before sending.
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!internal && (
                <>
                  <select
                    value=""
                    onChange={(e) => insertTemplate(e.target.value)}
                    disabled={pending || templates.length === 0}
                    className="h-9 rounded-full border border-line-strong bg-white px-3 text-[13.5px]"
                    aria-label="Insert a template"
                  >
                    <option value="">{templates.length ? "Insert template…" : "No templates"}</option>
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  {tones ? (
                    <span className="flex items-center gap-1 rounded-full bg-brand-50 p-0.5">
                      {TONES.map((t) => (
                        <button key={t.id} onClick={() => draft(t.id)} disabled={pending} className="rounded-full px-3 py-1.5 text-[13px] font-medium text-brand hover:bg-white">
                          {t.label}
                        </button>
                      ))}
                    </span>
                  ) : (
                    <Button size="sm" variant="soft" className="text-brand" onClick={() => setTones(true)} disabled={pending}>
                      <Sparkles size={15} /> Draft with AI
                    </Button>
                  )}
                </>
              )}
              {noEmail && <span className="text-[13px] text-warn">No email address on file</span>}
              <Button variant="primary" size="sm" className="ml-auto" onClick={send} disabled={pending || !body.trim() || !!noEmail}>
                <Send size={15} /> {pending ? "Working…" : internal ? "Post note" : "Send email"}
              </Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
