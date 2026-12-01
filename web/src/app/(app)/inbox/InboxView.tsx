"use client";

import clsx from "clsx";
import { Calendar, Check, FileText, MoreHorizontal, Package, PenSquare, Phone, Send } from "lucide-react";
import { useState } from "react";

import { NotificationsButton } from "@/components/shell/Notifications";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { AgentOrb, Avatar, Button, CompanyMark, Eyebrow, RiskMeter, StatusPill } from "@/components/ui";
import type { Customer, Shipment } from "@/lib/api";
import { conversation, threads } from "@/lib/demo";
import { fmtTime } from "@/lib/format";

const tabs = ["Customers", "Drivers", "Internal", "AI drafts"] as const;
const tones = ["Professional", "Concise", "Reassuring"] as const;

const MOVING = ["picked_up", "in_transit", "out_for_delivery"];
const riskRank = (s: Shipment) => (s.risk_level === "high" ? 0 : s.risk_level === "medium" ? 1 : 2);

/** The thread's most urgent shipment that is still on the road, else its most urgent one. */
function contextShipment(shipments: Shipment[], company: string) {
  const mine = shipments.filter((s) => s.customer_name === company).sort((a, b) => riskRank(a) - riskRank(b));
  return mine.find((s) => MOVING.includes(s.status)) ?? mine[0] ?? null;
}

export function InboxView({ shipments, customers }: { shipments: Shipment[]; customers: Customer[] }) {
  const tz = useTimeZone();
  const [tab, setTab] = useState<(typeof tabs)[number]>("Customers");
  const [active, setActive] = useState(threads[1]!.id);
  const [tone, setTone] = useState<(typeof tones)[number]>("Professional");
  const [draft, setDraft] = useState("");
  const [sent, setSent] = useState<string[]>([]);
  const thread = threads.find((t) => t.id === active)!;
  const shipment = contextShipment(shipments, thread.company);
  const customer = customers.find((c) => c.name === thread.company) ?? null;
  const detourEta = shipment?.eta ? fmtTime(new Date(new Date(shipment.eta).getTime() - 31 * 60000).toISOString(), tz) : "3:18 PM";
  const shown = tab === "AI drafts" ? threads.filter((t) => t.aiDraft) : tab === "Customers" ? threads : [];

  const suggestions = [
    { icon: <Check size={16} />, label: `Confirm ${detourEta} arrival`, text: `Hi ${thread.name.split(" ")[0]}, good news: we rerouted via I-680 and the load now arrives at ${detourEta}, inside your window. I'll confirm when the driver is 30 minutes out.` },
    { icon: <Calendar size={16} />, label: "Offer 8:00 AM tomorrow instead", text: `Hi ${thread.name.split(" ")[0]}, if you prefer certainty, we can deliver tomorrow at 8:00 AM instead. Just reply and we'll lock it in.` },
    { icon: <Send size={16} />, label: "Share live tracking link", text: `Hi ${thread.name.split(" ")[0]}, here is a live tracking link so your receiving team can follow the truck in real time.` },
  ];

  const send = () => {
    if (!draft.trim()) return;
    setSent((s) => [...s, draft.trim()]);
    setDraft("");
    toast(`Reply sent to ${thread.name}`, shipment ? `${shipment.number} arrives ${detourEta}, inside the window` : undefined);
  };

  return (
    <>
      <header className="flex items-center gap-5 pb-7">
        <div className="flex-1">
          <p className="eyebrow mb-2">CRM / Communication</p>
          <h1 className="display">Inbox</h1>
        </div>
        <Button>
          <FileText size={17} /> Templates
        </Button>
        <Button variant="primary">
          <PenSquare size={17} /> New message
        </Button>
        <span className="mx-1 h-8 w-px bg-line" />
        <NotificationsButton />
      </header>

      <div className="grid grid-cols-[420px_1fr_380px] gap-5">
        <section>
          <div className="grid grid-cols-4 rounded-full bg-panel p-1 text-[14px]">
            {tabs.map((t) => (
              <button key={t} onClick={() => setTab(t)} className={clsx("rounded-full py-2", tab === t ? "bg-white font-medium shadow-card" : "text-muted hover:text-ink")}>
                {t}
                {t === "AI drafts" && ` · ${threads.filter((x) => x.aiDraft).length}`}
              </button>
            ))}
          </div>
          <ul className="mt-4 space-y-3">
            {shown.map((t) => (
              <li key={t.id}>
                <button
                  onClick={() => {
                    setActive(t.id);
                    setSent([]);
                    setDraft("");
                  }}
                  className={clsx(
                    "flex w-full gap-3 rounded-2xl p-4 text-left transition",
                    active === t.id ? "bg-white ring-2 ring-brand" : "bg-panel hover:bg-panel-2",
                  )}
                >
                  <Avatar name={t.name} size={42} />
                  <div className="min-w-0 flex-1">
                    <div className="flex justify-between">
                      <p className="font-medium">{t.name}</p>
                      <span className="num text-[13px] text-muted">{t.at}</span>
                    </div>
                    <p className="text-[13.5px] text-brand">
                      {t.company} · {t.ref}
                    </p>
                    <p className={clsx("mt-0.5 line-clamp-2 text-[13.5px] leading-snug", t.aiDraft ? "text-brand" : "text-ink-2")}>{t.preview}</p>
                  </div>
                </button>
              </li>
            ))}
            {shown.length === 0 && <li className="rounded-2xl bg-panel p-6 text-center text-[14px] text-muted">No {tab.toLowerCase()} threads yet.</li>}
          </ul>
        </section>

        <section className="flex min-h-[760px] flex-col rounded-3xl bg-panel">
          <div className="flex items-center gap-3 border-b border-line px-6 py-4">
            <Avatar name={thread.name} size={44} />
            <div className="flex-1 leading-tight">
              <p className="text-[16px] font-medium">{thread.name}</p>
              <p className="text-[13.5px] text-muted">
                {thread.company} · {thread.channel}
              </p>
            </div>
            {shipment && (
              <span className="flex items-center gap-2 rounded-full bg-white px-3.5 py-2 font-mono text-[13.5px] shadow-card">
                <Package size={15} /> {shipment.number}
              </span>
            )}
            <button className="flex h-10 w-10 items-center justify-center rounded-full bg-white shadow-card" aria-label="Call">
              <Phone size={17} />
            </button>
            <button className="flex h-10 w-10 items-center justify-center rounded-full" aria-label="More">
              <MoreHorizontal size={18} />
            </button>
          </div>

          <div className="flex-1 space-y-5 overflow-y-auto px-6 py-6">
            <p className="eyebrow text-center">Today</p>
            {conversation.map((m, i) =>
              m.from === "event" ? (
                <p key={i} className="mx-auto flex w-fit items-center gap-2 rounded-full bg-brand-50 px-4 py-2 text-[13.5px] text-brand">
                  <AgentOrb size={20} /> {m.text}
                </p>
              ) : m.from === "them" ? (
                <div key={i} className="flex max-w-[78%] gap-3">
                  <Avatar name={thread.name} size={34} className="mt-auto" />
                  <div>
                    <p className="rounded-2xl rounded-bl-md bg-white px-4 py-3 text-[15px] leading-snug shadow-card">{m.text}</p>
                    <p className="num mt-1 text-[12.5px] text-muted">{m.at}</p>
                  </div>
                </div>
              ) : (
                <div key={i} className="ml-auto max-w-[78%] text-right">
                  <p className="rounded-2xl rounded-br-md bg-ink px-4 py-3 text-left text-[15px] leading-snug text-white">{m.text}</p>
                  <p className="mt-1 flex items-center justify-end gap-1.5 text-[12.5px] text-muted">
                    <AgentOrb size={16} /> {"meta" in m ? m.meta : ""} · {m.at}
                  </p>
                </div>
              ),
            )}
            {sent.map((text, i) => (
              <div key={`s${i}`} className="ml-auto max-w-[78%] text-right">
                <p className="rounded-2xl rounded-br-md bg-ink px-4 py-3 text-left text-[15px] leading-snug text-white">{text}</p>
                <p className="mt-1 text-[12.5px] text-muted">You · just now</p>
              </div>
            ))}
          </div>

          <div className="m-4 rounded-2xl bg-white p-4 shadow-card">
            <div className="flex items-center justify-between text-[13.5px]">
              <span className="flex items-center gap-2 font-medium text-brand">
                <AgentOrb size={18} /> Customer Agent · Draft
              </span>
              <span className="flex items-center gap-2 text-muted">
                To <Avatar name={thread.name} size={22} /> <span className="font-medium text-ink">{thread.name}</span>
              </span>
            </div>
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Pick a suggested reply or write your own…"
              rows={3}
              className="mt-3 w-full resize-none rounded-xl bg-panel px-3.5 py-3 text-[15px] outline-none focus:ring-2 focus:ring-brand-200"
            />
            <div className="mt-3 flex items-center gap-2">
              <span className="text-[13.5px] text-muted">Tone</span>
              {tones.map((t) => (
                <button key={t} onClick={() => setTone(t)} className={clsx("rounded-full px-3 py-1.5 text-[13.5px]", tone === t ? "bg-ink text-white" : "bg-panel text-ink-2")}>
                  {t}
                </button>
              ))}
              <Button variant="primary" size="sm" className="ml-auto" onClick={send} disabled={!draft.trim()}>
                <Check size={16} /> Send
              </Button>
            </div>
          </div>
        </section>

        <aside className="space-y-5">
          {shipment && (
            <section>
              <Eyebrow className="mb-2.5">Shipment</Eyebrow>
              <div className="rounded-3xl bg-panel p-5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[14px] font-medium">{shipment.number}</span>
                  <StatusPill {...shipment} />
                </div>
                <div className="mt-3 flex items-center gap-2.5">
                  <CompanyMark name={shipment.customer_name} size={30} />
                  <span className="font-medium">{shipment.customer_name}</span>
                  <span className="text-[13.5px] text-muted">· {shipment.pallets} pallets</span>
                </div>
                <div className="mt-3 space-y-2 rounded-2xl bg-white p-4 text-[14.5px]">
                  <p className="flex justify-between">
                    {shipment.origin_city}, {shipment.origin_region}
                    <span className="num text-muted">{fmtTime(shipment.pickup_window_start, tz)}</span>
                  </p>
                  <p className="flex justify-between">
                    {shipment.destination_city}, {shipment.destination_region}
                    <span className="num text-warn">{fmtTime(shipment.eta, tz)}</span>
                  </p>
                </div>
                <div className="mt-3 flex items-center justify-between">
                  <span className="flex items-center gap-2 text-[14px]">
                    <Avatar name={shipment.driver_name || "Unassigned"} size={26} /> {shipment.driver_name || "Unassigned"}
                  </span>
                  <RiskMeter level={shipment.risk_level} />
                </div>
              </div>
            </section>
          )}

          {customer && (
            <section>
              <Eyebrow className="mb-2.5">Customer</Eyebrow>
              <div className="rounded-3xl bg-panel px-5 py-2 text-[14.5px]">
                {[
                  ["Account", `${customer.name} · ${customer.tier === "enterprise" ? "Enterprise" : "Mid-market"}`],
                  ["Prefers", customer.contact_preference || "—"],
                  ["Health", `${customer.health_score} / 100`],
                  ["Open threads", "2"],
                ].map(([k, v]) => (
                  <p key={k} className="flex justify-between border-b border-line py-3 last:border-b-0">
                    <span className="text-muted">{k}</span>
                    <span className={clsx("font-medium", k === "Health" && "text-ok")}>{v}</span>
                  </p>
                ))}
              </div>
            </section>
          )}

          <section className="ai-surface rounded-3xl p-5">
            <p className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.08em] text-brand">
              <AgentOrb size={22} /> Thread summary
            </p>
            <p className="mt-3 text-[14.5px] leading-snug text-ink-2">
              {thread.name.split(" ")[0]} needs arrival before 3:30 PM or a move to 8:00 AM tomorrow. The reroute meets the window, so the draft confirms {detourEta}.
            </p>
          </section>

          <section>
            <Eyebrow className="mb-2.5">Suggested replies</Eyebrow>
            <div className="space-y-2">
              {suggestions.map((s) => (
                <button key={s.label} onClick={() => setDraft(s.text)} className="flex w-full items-center gap-3 rounded-2xl border border-line bg-white px-4 py-3 text-left text-[14.5px] font-medium hover:border-brand-200 hover:bg-brand-50">
                  <span className="text-brand">{s.icon}</span> {s.label}
                </button>
              ))}
            </div>
          </section>
        </aside>
      </div>
    </>
  );
}
