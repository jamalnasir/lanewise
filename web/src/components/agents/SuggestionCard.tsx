"use client";

import clsx from "clsx";
import { AlertTriangle, Bot, Building2, ChevronDown, Globe, Handshake, Inbox, Info, Package, Route, Send, ShoppingCart, Sparkles, Thermometer, Undo2, Wallet, Wrench } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";

import { inputClass } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Pill } from "@/components/ui";
import type { Suggestion } from "@/lib/api";
import { APPROVE_LABEL, EMAIL_KINDS, engineLabel } from "@/lib/agents";
import { fmtDateWith } from "@/lib/format";

import { approveSuggestionAction } from "@/app/(app)/agents/actions";

import { DismissButton } from "./DismissButton";

const AGENT_ICON = {
  dispatch: { icon: Send, cls: "bg-ink text-white" },
  customer: { icon: Building2, cls: "bg-[#16a34a] text-white" },
  fleet: { icon: Wrench, cls: "bg-[#f59e0b] text-white" },
  route: { icon: Route, cls: "bg-[#0ea5e9] text-white" },
  exception: { icon: AlertTriangle, cls: "bg-[#dc2626] text-white" },
  briefing: { icon: Sparkles, cls: "bg-brand text-white" },
  stock: { icon: Package, cls: "bg-[#7c3aed] text-white" },
  returns: { icon: Undo2, cls: "bg-[#0d9488] text-white" },
  orders: { icon: ShoppingCart, cls: "bg-[#ea580c] text-white" },
  coldchain: { icon: Thermometer, cls: "bg-[#0284c7] text-white" },
  inbox: { icon: Inbox, cls: "bg-[#16a34a] text-white" },
  account: { icon: Handshake, cls: "bg-[#4f46e5] text-white" },
  credit: { icon: Wallet, cls: "bg-ink text-white" },
  customs: { icon: Globe, cls: "bg-[#b45309] text-white" },
} as const;

export function AgentIcon({ agent, size = 36 }: { agent: string; size?: number }) {
  const m = AGENT_ICON[agent as keyof typeof AGENT_ICON] ?? { icon: Bot, cls: "bg-panel-2 text-ink" };
  const Icon = m.icon;
  return (
    <span className={clsx("flex shrink-0 items-center justify-center rounded-xl", m.cls)} style={{ width: size, height: size }}>
      <Icon size={size * 0.48} />
    </span>
  );
}

export function EnginePill({ engine, model, note }: { engine: string; model: string; note?: string }) {
  return (
    <span title={note || undefined}>
      <Pill tone={engine === "llm" ? "brand" : engine === "rules_fallback" ? "warn" : "neutral"} icon={engine === "llm" ? <Sparkles size={12} /> : undefined}>
        {engineLabel(engine, model)}
      </Pill>
    </span>
  );
}

const STATUS_TONE = { approved: "ok", dismissed: "neutral", failed: "bad", expired: "neutral", open: "brand" } as const;

export function SuggestionCard({
  s,
  canAct,
  compact,
  showAgent = true,
  onDone,
}: {
  s: Suggestion;
  canAct: boolean;
  compact?: boolean;
  showAgent?: boolean;
  onDone?: (id: string) => void;
}) {
  const tz = useTimeZone();
  const [pending, start] = useTransition();
  const isEmail = EMAIL_KINDS.includes(s.kind);
  const [editing, setEditing] = useState(false);
  const [subject, setSubject] = useState(String(s.action.subject ?? ""));
  const [body, setBody] = useState(s.body);
  const open = s.status === "open";
  const act = (fn: () => ReturnType<typeof approveSuggestionAction>) =>
    start(async () => {
      const r = await fn();
      if (r.ok) {
        toast(r.message);
        onDone?.(s.id);
      } else toast("Couldn't do that", r.error);
    });

  return (
    <article className={clsx("rounded-2xl bg-white p-4", !compact && "shadow-card", pending && "opacity-60")}>
      <div className="flex items-start gap-3">
        {showAgent && <AgentIcon agent={s.agent} size={compact ? 32 : 36} />}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted">
            {showAgent && <span className="font-medium text-ink-2">{s.agent_label}</span>}
            <span className="num">{fmtDateWith(s.created_at, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
            {s.ref &&
              (s.href ? (
                <Link href={s.href} className="font-mono text-brand hover:underline">
                  {s.ref}
                </Link>
              ) : (
                <span>{s.ref}</span>
              ))}
          </div>
          <p className="mt-1 text-[14px] leading-snug font-medium">{s.title}</p>
          {isEmail ? (
            <div className="mt-2 rounded-xl bg-panel p-3 text-[12.5px]">
              <p className="text-muted">
                To {String(s.action.to ?? "")} · <span className="text-ink-2">{subject}</span>
              </p>
              {editing && open ? (
                <div className="mt-2 space-y-2">
                  <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} className={clsx(inputClass, "h-10 text-[13px]")} aria-label="Subject" />
                  <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={8} className={clsx(inputClass, "h-auto py-2.5 text-[13px] leading-relaxed")} aria-label="Email text" />
                </div>
              ) : (
                <p className={clsx("mt-2 whitespace-pre-line leading-relaxed text-ink-2", compact && "line-clamp-4")}>{body}</p>
              )}
            </div>
          ) : (
            <p className={clsx("mt-1.5 whitespace-pre-line text-[13px] leading-snug text-muted", compact && "line-clamp-4")}>{s.body}</p>
          )}
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {s.impact && <Pill tone="ok">{s.impact}</Pill>}
            <EnginePill engine={s.engine} model={s.model} note={s.note} />
            {!open && <Pill tone={STATUS_TONE[s.status]}>{s.status === "failed" ? "Couldn't do it" : s.status}</Pill>}
          </div>
          {s.note && (open || s.status === "failed") && (
            <p className="mt-2 flex gap-1.5 text-[12px] text-muted">
              <Info size={13} className="mt-0.5 shrink-0" />
              {s.note}
            </p>
          )}
          {!open && s.resolved_by && (
            <p className="mt-2 text-[12px] text-muted">
              {s.status === "approved" ? "Approved" : s.status === "dismissed" ? "Dismissed" : "Tried"} by {s.resolved_by}
              {s.dismiss_reason && ` · ${s.dismiss_reason}`}
              {s.resolved_at && ` · ${fmtDateWith(s.resolved_at, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`}
            </p>
          )}
          {open && canAct && (
            <div className="mt-3.5 flex flex-wrap items-center gap-2">
              <button
                disabled={pending}
                onClick={() => act(() => approveSuggestionAction(s.id, isEmail ? { subject, body } : undefined))}
                className="h-9 rounded-lg bg-ink px-4 text-[12.5px] font-medium text-white hover:bg-ink-2 disabled:opacity-50"
              >
                {APPROVE_LABEL[s.kind] ?? "Approve"}
              </button>
              {isEmail && (
                <button onClick={() => setEditing((e) => !e)} className="flex h-9 items-center gap-1 rounded-lg border border-line-strong bg-white px-3.5 text-[12.5px] font-medium hover:bg-panel">
                  {editing ? "Done editing" : "Edit"} <ChevronDown size={14} className={clsx(editing && "rotate-180")} />
                </button>
              )}
              <DismissButton id={s.id} onDone={onDone} />
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
