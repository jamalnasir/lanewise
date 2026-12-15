"use client";

import clsx from "clsx";
import {
  Archive,
  ArchiveRestore,
  Building2,
  Calendar,
  Check,
  FileText,
  Mail,
  MailOpen,
  MoreHorizontal,
  Package,
  PenLine,
  Phone,
  Plus,
  Search,
  Send,
  Sparkles,
  StickyNote,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { approveSuggestionAction, dismissSuggestionAction } from "@/app/(app)/agents/actions";
import { NotificationsButton } from "@/components/shell/Notifications";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { AgentOrb, Avatar, Button, CompanyMark, Eyebrow, Pill, RiskMeter, StatusPill } from "@/components/ui";
import type {
  AIDraft,
  Conversation,
  ConversationDetail,
  Customer,
  Driver,
  InboxCounts,
  InboxMessage,
  MessageTemplate,
} from "@/lib/api";
import { fmtTime, fmtWindow } from "@/lib/format";
import { INBOX_TABS, TONES, dayLabel, engineLabel, inboxHref, listTime, type InboxTab, type Tone } from "@/lib/inbox";

import { draftAction, noteAction, renderTemplateAction, replyAction, updateConversationAction } from "./actions";
import { NewMessageDialog } from "./NewMessageDialog";
import { TemplatesDialog } from "./TemplatesDialog";

export type ComposePreset = { customerId: string; contactId: string; driverId: string };

type Props = {
  tab: InboxTab;
  q: string;
  archived: boolean;
  items: Conversation[];
  total: number;
  counts: InboxCounts;
  detail: ConversationDetail | null;
  drafts: AIDraft[];
  selectedDraft: string;
  templates: MessageTemplate[];
  customers: Customer[];
  drivers: Driver[];
  me: string;
  canWrite: boolean;
  compose: ComposePreset | null;
};

const TIER: Record<string, string> = { enterprise: "Enterprise", mid_market: "Mid-market", smb: "SMB" };
const CHANNEL: Record<string, string> = { email: "Email", sms: "SMS", note: "Internal" };

export function InboxView(props: Props) {
  const { tab, q, archived, canWrite } = props;
  const router = useRouter();
  const [dialog, setDialog] = useState<"templates" | "new" | null>(props.compose && canWrite ? "new" : null);
  // The reply being written (here so the suggested replies on the right can fill it in).
  const [text, setText] = useState("");

  const closeNew = () => {
    setDialog(null);
    if (props.compose) router.replace(inboxHref({ tab, q, archived: archived ? "1" : null }));
  };

  return (
    <>
      <header className="flex items-center gap-3 pb-5">
        <div className="flex-1">
          <p className="eyebrow mb-2">Network / Communication</p>
          <h1 className="display">Inbox</h1>
        </div>
        <Button onClick={() => setDialog("templates")}>
          <FileText size={16} /> Templates
        </Button>
        {canWrite && (
          <Button variant="primary" onClick={() => setDialog("new")}>
            <PenLine size={16} /> New message
          </Button>
        )}
        <span className="mx-1 h-8 w-px bg-line" />
        <NotificationsButton />
      </header>

      {/* Three columns that fill the window (as on the reference); each scrolls on its own. */}
      <div className="grid min-h-[620px] grid-cols-[320px_minmax(0,1fr)_280px] gap-4 lg:h-[calc(100dvh-148px)] 2xl:grid-cols-[360px_minmax(0,1fr)_300px] 2xl:gap-5">
        <ThreadList {...props} />
        {tab === "ai" ? (
          <DraftPane drafts={props.drafts} selected={props.selectedDraft} canWrite={canWrite} />
        ) : props.detail ? (
          <ThreadPane detail={props.detail} templates={props.templates} me={props.me} canWrite={canWrite} tab={tab} q={q} text={text} setText={setText} />
        ) : (
          <section className="flex min-h-0 flex-col items-center justify-center rounded-3xl bg-panel p-10 text-center text-muted">
            <Mail size={28} className="mb-3 text-faint" />
            <p className="text-[14px]">{q ? "No threads match your search." : "No conversations here yet."}</p>
            {canWrite && (
              <Button className="mt-4" size="sm" onClick={() => setDialog("new")}>
                <Plus size={15} /> New message
              </Button>
            )}
          </section>
        )}
        {tab === "ai" ? <DraftAside drafts={props.drafts} selected={props.selectedDraft} /> : props.detail ? <ContextAside detail={props.detail} onSuggest={canWrite ? setText : null} /> : <aside />}
      </div>

      {dialog === "templates" && <TemplatesDialog templates={props.templates} canWrite={canWrite} onClose={() => setDialog(null)} />}
      {dialog === "new" && (
        <NewMessageDialog
          customers={props.customers}
          drivers={props.drivers}
          templates={props.templates}
          preset={props.compose}
          onClose={closeNew}
          onSent={(id) => {
            setDialog(null);
            router.push(inboxHref({ c: id }));
          }}
        />
      )}
    </>
  );
}

/* ---------- Left column: tabs, search, threads ---------- */

function ThreadList({ tab, q, archived, items, total, counts, drafts, detail, selectedDraft }: Props) {
  const tz = useTimeZone();
  const router = useRouter();
  const [query, setQuery] = useState(q);
  const shownDraft = drafts.find((d) => d.id === selectedDraft) ?? drafts[0];
  return (
    <section className="flex min-h-0 flex-col text-[13px]">
      <div className="grid shrink-0 grid-cols-4 rounded-lg bg-panel p-1 text-[12px]">
        {INBOX_TABS.map((t) => (
          <Link
            key={t.id}
            href={inboxHref({ tab: t.id, q: t.id === "ai" ? null : q })}
            className={clsx("rounded-full py-1.5 text-center whitespace-nowrap", tab === t.id ? "bg-white font-medium shadow-card" : "text-muted hover:text-ink")}
          >
            {t.label}
            <span className={clsx("num ml-1", tab === t.id ? "text-muted" : "text-faint")}>{counts[t.count]}</span>
          </Link>
        ))}
      </div>
      {tab !== "ai" && (
        <form
          className="mt-3 flex shrink-0 items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            router.push(inboxHref({ tab, q: query.trim(), archived: archived ? "1" : null }));
          }}
        >
          <label className="flex h-9 flex-1 items-center gap-2 rounded-lg border border-line bg-white px-3.5 focus-within:border-brand focus-within:ring-2 focus-within:ring-brand-100">
            <Search size={16} className="text-faint" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search names, subjects, messages"
              className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint"
              aria-label="Search conversations"
            />
            {q && (
              <Link href={inboxHref({ tab, archived: archived ? "1" : null })} aria-label="Clear search" className="text-faint hover:text-ink">
                <X size={15} />
              </Link>
            )}
          </label>
          <Link
            href={inboxHref({ tab, q, archived: archived ? null : "1" })}
            className="flex h-9 items-center gap-1.5 rounded-lg px-3 text-[12px] text-muted hover:bg-panel hover:text-ink"
            title={archived ? "Show open threads" : "Show archived threads"}
          >
            {archived ? <ArchiveRestore size={15} /> : <Archive size={15} />} {archived ? "Open" : "Archived"}
          </Link>
        </form>
      )}

      {tab === "ai" ? (
        <ul className="-mx-1 mt-3 min-h-0 flex-1 space-y-2 overflow-y-auto px-1 py-1 [scrollbar-width:none]">
          {drafts.map((d) => (
            <li key={d.id}>
              <Link
                href={inboxHref({ tab: "ai", d: d.id })}
                className={clsx(
                  "flex w-full items-start gap-3 rounded-3xl px-4 py-3 text-left transition",
                  shownDraft?.id === d.id ? "bg-white ring-[1.5px] ring-brand" : "bg-panel hover:bg-panel-2",
                )}
              >
                <AgentOrb size={36} />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate font-semibold">{d.contact_name || d.to}</p>
                    <span className="num shrink-0 text-[12px] text-muted">{listTime(d.created_at, tz)}</span>
                  </div>
                  <p className="truncate text-[12px] font-medium text-brand-600">
                    {d.customer_name}
                    {d.shipment_number && ` · ${d.shipment_number}`}
                  </p>
                  <p className="line-clamp-2 text-[12px] leading-4 text-brand-600">AI draft waiting for approval: {d.body}</p>
                </div>
              </Link>
            </li>
          ))}
          {drafts.length === 0 && (
            <li className="rounded-3xl bg-panel p-6 text-center text-[13px] text-muted">
              No drafts waiting. The customer agent drafts an email when a load runs 30+ minutes late or a delivery fails.
            </li>
          )}
        </ul>
      ) : (
        <>
          <ul className="-mx-1 mt-3 min-h-0 flex-1 space-y-2 overflow-y-auto px-1 py-1 [scrollbar-width:none]">
            {items.map((t) => (
              <li key={t.id}>
                <Link
                  href={inboxHref({ tab, q, archived: archived ? "1" : null, c: t.id })}
                  className={clsx(
                    "flex w-full items-start gap-3 rounded-3xl px-4 py-3 text-left transition",
                    detail?.conversation.id === t.id ? "bg-white ring-[1.5px] ring-brand" : "bg-panel hover:bg-panel-2",
                  )}
                >
                  <span className="relative">
                    <Avatar name={t.name} size={36} />
                    {t.unread && <span className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-brand" aria-label="Unread" />}
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate font-semibold">{t.name}</p>
                      <span className={clsx("num shrink-0 text-[12px]", t.unread ? "font-medium text-brand" : "text-muted")}>
                        {listTime(t.last_message_at, tz)}
                      </span>
                    </div>
                    <p className="truncate text-[12px] font-medium text-brand-600">{threadContext(t)}</p>
                    <p className={clsx("line-clamp-2 text-[12px] leading-4", t.unread ? "text-ink" : "text-ink-2")}>{t.last_preview}</p>
                  </div>
                </Link>
              </li>
            ))}
            {items.length === 0 && (
              <li className="rounded-3xl bg-panel p-6 text-center text-[13px] text-muted">
                {q ? `Nothing matches “${q}”.` : archived ? "No archived threads." : "No threads yet."}
              </li>
            )}
          </ul>
          {total > items.length && <p className="mt-2 shrink-0 text-center text-[12px] text-muted">Showing the {items.length} most recent of {total}.</p>}
        </>
      )}
    </section>
  );
}

function threadContext(t: Conversation) {
  const about = t.shipment_number || t.subject;
  if (t.kind === "driver") return `Driver · ${about}`;
  if (t.kind === "internal") return `Team · ${t.subject}`;
  return [t.company, about].filter(Boolean).join(" · ");
}

/* ---------- Middle column: one thread ---------- */

function ThreadPane({
  detail,
  templates,
  me,
  canWrite,
  tab,
  q,
  text,
  setText,
}: {
  detail: ConversationDetail;
  templates: MessageTemplate[];
  me: string;
  canWrite: boolean;
  tab: InboxTab;
  q: string;
  text: string;
  setText: (v: string) => void;
}) {
  const tz = useTimeZone();
  const router = useRouter();
  const c = detail.conversation;
  const person = detail.contact ?? detail.driver;
  const phone = person?.phone ?? "";
  const [menu, setMenu] = useState(false);
  const [busy, startBusy] = useTransition();

  // Opening a thread marks it read (once; "Mark as unread" afterwards sticks).
  useEffect(() => {
    if (c.unread && canWrite) void updateConversationAction(c.id, { unread: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.id]);

  const update = (patch: { unread?: boolean; status?: "open" | "archived" }, done: string) => {
    setMenu(false);
    startBusy(async () => {
      const r = await updateConversationAction(c.id, patch);
      if (!r.ok) return toast("Couldn't update the thread", r.error);
      toast(done);
      if (patch.status) router.push(inboxHref({ tab, q }));
    });
  };

  const groups: { day: string; items: InboxMessage[] }[] = [];
  for (const m of detail.messages) {
    const day = dayLabel(m.sent_at, tz);
    const last = groups.at(-1);
    if (last && last.day === day) last.items.push(m);
    else groups.push({ day, items: [m] });
  }

  return (
    <section className="flex min-h-0 flex-col overflow-hidden rounded-3xl bg-panel text-[13px]">
      <div className="flex shrink-0 items-center gap-3 border-b border-line px-5 py-4">
        <Avatar name={c.name} size={40} />
        <div className="flex min-w-0 flex-1 flex-col gap-1 leading-tight">
          <p className="truncate text-[15px] font-medium">{c.name}</p>
          <p className="truncate text-[12px] text-muted">
            {[c.role, c.company, CHANNEL[c.channel]].filter(Boolean).join(" · ")}
            {c.status === "archived" && " · Archived"}
          </p>
        </div>
        {detail.shipment && (
          <Link
            href={`/shipments/${detail.shipment.id}`}
            className="num flex h-8 items-center gap-1.5 rounded-lg bg-white px-3 text-[12px] font-medium hover:ring-2 hover:ring-brand-200"
          >
            <Package size={14} /> {detail.shipment.number}
          </Link>
        )}
        {phone && (
          <a
            href={`tel:${phone.replace(/[^\d+]/g, "")}`}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-white hover:ring-2 hover:ring-brand-200"
            aria-label={`Call ${person?.name}`}
            title={`Call ${phone}`}
          >
            <Phone size={15} />
          </a>
        )}
        <div className="relative">
          <button
            onClick={() => setMenu((v) => !v)}
            className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-white"
            aria-label="More actions"
            aria-expanded={menu}
            disabled={busy}
          >
            <MoreHorizontal size={18} />
          </button>
          {menu && (
            <>
              <button className="fixed inset-0 z-10 cursor-default" aria-label="Close menu" onClick={() => setMenu(false)} />
              <div className="absolute right-0 z-20 mt-2 w-56 rounded-2xl bg-white p-1.5 text-[13px] shadow-pop">
                {c.customer_id && (
                  <MenuLink href={`/customers/${c.customer_id}`} icon={<Building2 size={16} />}>
                    Open account
                  </MenuLink>
                )}
                {detail.shipment && (
                  <MenuLink href={`/shipments/${detail.shipment.id}`} icon={<Package size={16} />}>
                    Open shipment
                  </MenuLink>
                )}
                {c.driver_id && (
                  <MenuLink href={`/drivers/${c.driver_id}`} icon={<Phone size={16} />}>
                    Open driver
                  </MenuLink>
                )}
                {canWrite && (
                  <>
                    <MenuButton icon={<MailOpen size={16} />} onClick={() => update({ unread: true }, "Marked as unread")}>
                      Mark as unread
                    </MenuButton>
                    {c.status === "open" ? (
                      <MenuButton icon={<Archive size={16} />} onClick={() => update({ status: "archived" }, "Archived")}>
                        Archive
                      </MenuButton>
                    ) : (
                      <MenuButton icon={<ArchiveRestore size={16} />} onClick={() => update({ status: "open" }, "Moved back to the inbox")}>
                        Unarchive
                      </MenuButton>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-5 [scrollbar-width:thin]">
        {c.subject && <p className="text-center text-[12px] font-medium text-ink-2">{c.subject}</p>}
        {groups.map((g) => (
          <div key={g.day} className="space-y-4">
            <p className="eyebrow text-center">{g.day}</p>
            {g.items.map((m) => (
              <MessageRow key={m.id} m={m} name={c.name} me={me} tz={tz} />
            ))}
          </div>
        ))}
      </div>

      {canWrite && <Composer detail={detail} templates={templates} text={text} setText={setText} />}
    </section>
  );
}

function MenuLink({ href, icon, children }: { href: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <Link href={href} className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 hover:bg-panel">
      <span className="text-muted">{icon}</span> {children}
    </Link>
  );
}

function MenuButton({ icon, onClick, children }: { icon: React.ReactNode; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left hover:bg-panel">
      <span className="text-muted">{icon}</span> {children}
    </button>
  );
}

function attribution(m: InboxMessage, me: string) {
  if (m.author_kind === "agent") return `${m.author_name}${m.approved_by ? ` · approved by ${m.approved_by === me ? "you" : m.approved_by}` : ""}`;
  if (m.author_kind === "system") return m.author_name || "Lanewise";
  return m.author_name === me ? "You" : m.author_name;
}

function MessageRow({ m, name, me, tz }: { m: InboxMessage; name: string; me: string; tz: string }) {
  if (m.direction === "event")
    return (
      <p className="mx-auto flex w-fit items-center gap-2 rounded-lg bg-brand-50 px-3 py-1.5 text-[12px] font-medium text-brand-600">
        <AgentOrb size={18} /> {m.body} · {fmtTime(m.sent_at, tz)}
      </p>
    );
  if (m.direction === "note")
    return (
      <div className="mx-auto max-w-[86%] rounded-2xl border border-dashed border-[#e9c46a] bg-[#fff8e1] px-4 py-3">
        <p className="mb-1 flex items-center gap-1.5 text-[12px] font-medium text-warn">
          <StickyNote size={14} /> Internal note · {attribution(m, me)} · {fmtTime(m.sent_at, tz)}
        </p>
        <p className="whitespace-pre-line text-[13px] leading-[18px] text-ink-2">{m.body}</p>
      </div>
    );
  if (m.direction === "in")
    return (
      <div className="flex max-w-[min(78%,520px)] gap-2.5">
        <Avatar name={m.author_name || name} size={28} className="mt-auto mb-5" />
        <div>
          <p className="rounded-3xl bg-white px-4 py-3 text-[13px] leading-[18px] whitespace-pre-line">{m.body}</p>
          <p className="num mt-1 text-[12px] text-muted">
            {m.author_name || name} · {fmtTime(m.sent_at, tz)}
          </p>
        </div>
      </div>
    );
  return (
    <div className="ml-auto max-w-[min(78%,520px)] text-right">
      <p
        className={clsx(
          "rounded-3xl px-4 py-3 text-left text-[13px] leading-[18px] whitespace-pre-line",
          m.status === "failed" ? "bg-bad-bg text-ink" : "bg-ink text-white",
        )}
      >
        {m.body}
      </p>
      <p className="mt-1 flex items-center justify-end gap-1.5 text-[12px] text-muted">
        {m.author_kind === "agent" && <AgentOrb size={16} />}
        {attribution(m, me)} · {m.channel === "email" ? "emailed" : "sent"} {fmtTime(m.sent_at, tz)}
      </p>
      {m.status === "failed" && <p className="mt-0.5 text-[12px] text-bad">Not sent: {m.error || "the email failed"}</p>}
    </div>
  );
}

/* ---------- Composer ---------- */

function Composer({
  detail,
  templates,
  text,
  setText,
}: {
  detail: ConversationDetail;
  templates: MessageTemplate[];
  text: string;
  setText: (v: string) => void;
}) {
  const c = detail.conversation;
  const internal = c.kind === "internal";
  const person = detail.contact ?? detail.driver;
  const [mode, setMode] = useState<"reply" | "note">(internal ? "note" : "reply");
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [engine, setEngine] = useState("");
  const [tones, setTones] = useState(false);
  const [pending, start] = useTransition();
  const sms = c.channel === "sms";
  const canEmail = !internal && !sms && !!person?.email;

  const insertTemplate = (id: string) => {
    if (!id) return;
    start(async () => {
      const r = await renderTemplateAction({ template_id: id, conversation_id: c.id });
      if (!r.ok) return toast("Couldn't use the template", r.error);
      setText(r.rendered.body);
      setTemplateId(id);
      setEngine("");
      if (r.rendered.missing.length)
        toast("Fill in before sending", r.rendered.missing.map((t) => `{${t}}`).join(", ") + " isn't known for this thread");
    });
  };

  const draft = (tone: Tone) => {
    start(async () => {
      const r = await draftAction(c.id, tone);
      if (!r.ok) return toast("Couldn't draft a reply", r.error);
      setText(r.draft.text);
      setTemplateId(null);
      setEngine(engineLabel(r.draft.engine, r.draft.model) + (r.draft.note ? ` · ${r.draft.note}` : ""));
      setTones(false);
    });
  };

  const send = () => {
    const body = text.trim();
    if (!body) return;
    start(async () => {
      if (mode === "note") {
        const r = await noteAction(c.id, body);
        if (!r.ok) return toast("Couldn't add the note", r.error);
        toast("Note added", "Only your team sees it");
      } else {
        const r = await replyAction(c.id, body, templateId);
        if (!r.ok) return toast("Couldn't send", r.error);
        toast(`Emailed ${person?.name ?? c.name}`, person?.email);
      }
      setText("");
      setTemplateId(null);
      setEngine("");
    });
  };

  return (
    <div className={clsx("mx-4 mb-4 shrink-0 rounded-[20px] border p-4", mode === "note" ? "border-[#f3d98b] bg-[#fffbeb]" : "border-brand-200 bg-white")}>
      <div className="flex items-center justify-between gap-3 text-[12px]">
        <div className="flex rounded-lg bg-panel p-0.5">
          {!internal && (
            <button onClick={() => setMode("reply")} className={clsx("rounded-full px-3 py-1", mode === "reply" ? "bg-white font-medium shadow-card" : "text-muted")}>
              Reply by email
            </button>
          )}
          <button onClick={() => setMode("note")} className={clsx("rounded-full px-3 py-1", mode === "note" ? "bg-white font-medium shadow-card" : "text-muted")}>
            {internal ? "Message the team" : "Internal note"}
          </button>
        </div>
        {mode === "reply" ? (
          canEmail ? (
            <span className="flex min-w-0 items-center gap-2 text-muted">
              To <Avatar name={person!.name} size={22} /> <span className="truncate font-medium text-ink">{person!.name}</span>
              <span className="truncate text-faint">{person!.email}</span>
            </span>
          ) : (
            <span className="text-warn">
              {sms ? "SMS isn't connected yet; add a note or call." : person ? `${person.name} has no email address` : "This thread's contact no longer exists"}
            </span>
          )
        ) : (
          <span className="text-muted">Only your team sees notes</span>
        )}
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={mode === "note" ? "Write a note for the team…" : "Write a reply, pick a template, or draft one with AI…"}
        rows={3}
        className="mt-3 w-full resize-y rounded-[10px] bg-panel p-3 text-[13px] leading-[18px] outline-none focus:ring-2 focus:ring-brand-200"
      />
      {engine && (
        <p className="mt-1.5 flex items-center gap-1.5 text-[12px] text-brand">
          <Sparkles size={13} /> {engine}. Review before sending.
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {mode === "reply" && (
          <>
            <select
              value=""
              onChange={(e) => insertTemplate(e.target.value)}
              disabled={pending || templates.length === 0}
              className="h-8 rounded-lg border border-line-strong bg-white px-3 text-[12px]"
              aria-label="Insert a template"
            >
              <option value="">{templates.length ? "Template…" : "No templates"}</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            {tones ? (
              <span className="flex items-center gap-1 rounded-lg bg-brand-50 p-0.5">
                {TONES.map((t) => (
                  <button key={t.id} onClick={() => draft(t.id)} disabled={pending} className="rounded-lg px-3 py-1.5 text-[12px] font-medium text-brand hover:bg-white">
                    {t.label}
                  </button>
                ))}
                <button onClick={() => setTones(false)} className="rounded-lg p-1.5 text-brand hover:bg-white" aria-label="Close tones">
                  <X size={14} />
                </button>
              </span>
            ) : (
              <Button size="sm" variant="soft" onClick={() => setTones(true)} disabled={pending} className="text-brand">
                <Sparkles size={15} /> Draft with AI
              </Button>
            )}
          </>
        )}
        <Button
          variant={mode === "note" ? "dark" : "primary"}
          size="sm"
          className="ml-auto"
          onClick={send}
          disabled={!text.trim() || pending || (mode === "reply" && !canEmail)}
        >
          {mode === "note" ? <PenLine size={15} /> : <Send size={15} />}
          {pending ? "Working…" : mode === "note" ? "Add note" : "Send"}
        </Button>
      </div>
    </div>
  );
}

/* ---------- Right column ---------- */

function ContextAside({ detail, onSuggest }: { detail: ConversationDetail; onSuggest: ((text: string) => void) | null }) {
  const tz = useTimeZone();
  const s = detail.shipment;
  const customer = detail.customer;
  const contact = detail.contact;
  const driver = detail.driver;
  const person = contact ?? driver;
  const first = (person?.name ?? detail.conversation.name).split(" ")[0];

  // Suggested replies use the shipment's real ETA, window and tracking number, never invented ones.
  const suggestions: { icon: React.ReactNode; label: string; text: string }[] = [];
  if (s?.status === "delivered") {
    suggestions.push({ icon: <Check size={16} />, label: "Confirm the delivery", text: `Hi ${first}, ${s.number} has been delivered to ${s.destination_name}. Thanks for shipping with us.` });
  } else if (s?.status === "failed") {
    suggestions.push({
      icon: <Calendar size={16} />,
      label: "Apologise and rebook",
      text: `Hi ${first}, we weren't able to complete the delivery of ${s.number}${s.status_note ? ` (${s.status_note.toLowerCase()})` : ""}. We're arranging a redelivery and will confirm the new time shortly.`,
    });
  } else if (s) {
    if (s.eta)
      suggestions.push({
        icon: <Check size={16} />,
        label: `Confirm ${fmtTime(s.eta, tz)} arrival`,
        text: `Hi ${first}, ${s.number} is on its way to ${s.destination_city} and due at ${fmtTime(s.eta, tz)}. I'll let you know if anything changes.`,
      });
    suggestions.push({
      icon: <Calendar size={16} />,
      label: "Confirm the delivery window",
      text: `Hi ${first}, ${s.number} is scheduled for delivery between ${fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}.`,
    });
  }
  if (s?.tracking_number)
    suggestions.push({
      icon: <Send size={16} />,
      label: "Share the tracking number",
      text: `Hi ${first}, the tracking number for ${s.number} is ${s.tracking_number}${s.carrier ? ` (${s.carrier.toUpperCase()})` : ""}.`,
    });

  return (
    <aside className="-mx-1 min-h-0 space-y-4 overflow-y-auto px-1 text-[13px] [scrollbar-width:none]">
      {s && (
        <section>
          <Eyebrow className="mb-2">Shipment</Eyebrow>
          <Link href={`/shipments/${s.id}`} className="block rounded-[20px] bg-panel p-4 hover:bg-panel-2">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[13px] font-medium">{s.number}</span>
              <StatusPill {...s} />
            </div>
            <div className="mt-3 flex items-center gap-2.5">
              <CompanyMark name={s.customer_name} size={30} />
              <span className="font-medium">{s.customer_name}</span>
              <span className="text-[12px] text-muted">· {s.pallets} pallets</span>
            </div>
            <div className="mt-3 space-y-2 rounded-2xl bg-white p-4 text-[13px]">
              <p className="flex justify-between">
                {s.origin_city}, {s.origin_region}
                <span className="num text-muted">{fmtTime(s.pickup_window_start, tz)}</span>
              </p>
              <p className="flex justify-between">
                {s.destination_city}, {s.destination_region}
                <span className={clsx("num", s.delay_minutes > 0 ? "text-warn" : "text-muted")}>{fmtTime(s.eta ?? s.delivery_window_start, tz)}</span>
              </p>
            </div>
            <div className="mt-3 flex items-center justify-between">
              <span className="flex items-center gap-2 text-[13px]">
                <Avatar name={s.driver_name || "Unassigned"} size={26} /> {s.driver_name || "Unassigned"}
              </span>
              <RiskMeter level={s.risk_level} />
            </div>
          </Link>
        </section>
      )}

      {customer && (
        <section>
          <Eyebrow className="mb-2">Customer</Eyebrow>
          <div className="rounded-[20px] bg-panel px-4 py-1 text-[13px]">
            {[
              ["Account", `${customer.name} · ${TIER[customer.tier] ?? customer.tier}`],
              ["Prefers", customer.contact_preference || "—"],
              ["Health", `${customer.health_score} / 100`],
              ["Open threads", String(customer.open_threads)],
            ].map(([k, v]) => (
              <p key={k} className="flex justify-between gap-3 border-b border-line py-3 last:border-b-0">
                <span className="text-[12px] text-muted">{k}</span>
                <span className={clsx("truncate font-medium", k === "Health" && (customer.health_score >= 80 ? "text-ok" : customer.health_score >= 65 ? "text-warn" : "text-bad"))}>
                  {v}
                </span>
              </p>
            ))}
          </div>
        </section>
      )}

      {person && (
        <section>
          <Eyebrow className="mb-2">{driver && !contact ? "Driver" : "Contact"}</Eyebrow>
          <div className="rounded-[20px] bg-panel p-4 text-[13px]">
            <div className="flex items-center gap-3">
              <Avatar name={person.name} size={38} />
              <div className="min-w-0 leading-tight">
                <p className="truncate font-medium">{person.name}</p>
                <p className="truncate text-[12px] text-muted">{contact ? contact.title || "Contact" : `${driver!.code}${driver!.home_base ? ` · ${driver!.home_base}` : ""}`}</p>
              </div>
            </div>
            <div className="mt-3 space-y-1.5 text-[13px]">
              {person.email ? (
                <p className="flex items-center gap-2 truncate">
                  <Mail size={14} className="text-muted" /> {person.email}
                </p>
              ) : (
                <p className="text-muted">No email address</p>
              )}
              {person.phone && (
                <a href={`tel:${person.phone.replace(/[^\d+]/g, "")}`} className="flex items-center gap-2 hover:text-brand">
                  <Phone size={14} className="text-muted" /> {person.phone}
                </a>
              )}
            </div>
          </div>
        </section>
      )}

      {onSuggest && suggestions.length > 0 && detail.conversation.kind !== "internal" && (
        <section>
          <Eyebrow className="mb-2">Suggested replies</Eyebrow>
          <div className="space-y-2">
            {suggestions.map((x) => (
              <button
                key={x.label}
                onClick={() => onSuggest(x.text)}
                title={x.text}
                className="flex w-full items-center gap-2.5 rounded-xl border border-line px-3 py-2 text-left text-[12px] font-medium hover:border-brand-200 hover:bg-brand-50"
              >
                <span className="text-brand [&_svg]:h-3.5 [&_svg]:w-3.5">{x.icon}</span> {x.label}
              </button>
            ))}
          </div>
        </section>
      )}
    </aside>
  );
}

/* ---------- AI drafts ---------- */

function DraftPane({ drafts, selected, canWrite }: { drafts: AIDraft[]; selected: string; canWrite: boolean }) {
  const d = drafts.find((x) => x.id === selected) ?? drafts[0];
  if (!d)
    return (
      <section className="flex min-h-0 flex-col items-center justify-center rounded-3xl bg-panel p-10 text-center text-muted">
        <AgentOrb size={40} />
        <p className="mt-3 text-[14px]">No AI drafts are waiting for approval.</p>
      </section>
    );
  return <DraftEditor key={d.id} d={d} canWrite={canWrite} />;
}

function DraftEditor({ d, canWrite }: { d: AIDraft; canWrite: boolean }) {
  const router = useRouter();
  const [subject, setSubject] = useState(d.subject);
  const [body, setBody] = useState(d.body);
  const [pending, start] = useTransition();
  const edited = subject !== d.subject || body !== d.body;

  const approve = () =>
    start(async () => {
      const r = await approveSuggestionAction(d.id, edited ? { subject, body } : undefined);
      if (!r.ok) return toast("Couldn't send", r.error);
      toast(r.message, "Logged in the customer's thread");
      router.push(inboxHref({ tab: "ai" }));
    });
  const dismiss = () =>
    start(async () => {
      const r = await dismissSuggestionAction(d.id);
      if (!r.ok) return toast("Couldn't dismiss", r.error);
      toast("Draft dismissed");
      router.push(inboxHref({ tab: "ai" }));
    });

  return (
    <section className="flex min-h-0 flex-col overflow-hidden rounded-3xl bg-panel text-[13px]">
      <div className="flex shrink-0 items-center gap-3 border-b border-line px-5 py-4">
        <Avatar name={d.contact_name || d.to} size={40} />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-[15px] font-medium">{d.contact_name || d.to}</p>
          <p className="truncate text-[12px] text-muted">{[d.customer_name, "Email", d.to].filter(Boolean).join(" · ")}</p>
        </div>
        {d.shipment_id && (
          <Link
            href={`/shipments/${d.shipment_id}`}
            className="num flex h-8 items-center gap-1.5 rounded-lg bg-white px-3 text-[12px] font-medium hover:ring-2 hover:ring-brand-200"
          >
            <Package size={15} /> {d.shipment_number}
          </Link>
        )}
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-5 [scrollbar-width:thin]">
        <p className="mx-auto flex w-fit items-center gap-2 rounded-lg bg-brand-50 px-3 py-1.5 text-[12px] font-medium text-brand-600">
          <AgentOrb size={20} /> {d.agent_label} drafted this · {d.impact}
        </p>
        <label className="block">
          <span className="mb-1.5 block text-[12px] font-medium text-ink-2">Subject</span>
          <input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            disabled={!canWrite}
            className="h-10 w-full rounded-[10px] border border-line bg-white px-3 text-[13px] outline-none focus:ring-2 focus:ring-brand-200"
          />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-[12px] font-medium text-ink-2">Message</span>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            disabled={!canWrite}
            rows={12}
            className="w-full resize-y rounded-[10px] border border-line bg-white p-3 text-[13px] leading-[18px] outline-none focus:ring-2 focus:ring-brand-200"
          />
        </label>
        <p className="flex items-center gap-1.5 text-[12px] text-brand">
          <Sparkles size={13} /> {engineLabel(d.engine, d.model)}
          {d.note && <span className="text-muted">· {d.note}</span>}
        </p>
      </div>
      {canWrite && (
        <div className="mx-4 mb-4 flex shrink-0 items-center gap-2 rounded-[20px] border border-brand-200 bg-white p-4">
          <span className="text-[12px] text-muted">{edited ? "Your edits will be sent." : "Nothing is sent until you approve."}</span>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={dismiss} disabled={pending}>
            Dismiss
          </Button>
          <Button size="sm" variant="primary" onClick={approve} disabled={pending || !body.trim()}>
            <Send size={15} /> {pending ? "Sending…" : "Approve & send"}
          </Button>
        </div>
      )}
    </section>
  );
}

function DraftAside({ drafts, selected }: { drafts: AIDraft[]; selected: string }) {
  const tz = useTimeZone();
  const d = drafts.find((x) => x.id === selected) ?? drafts[0];
  if (!d) return <aside />;
  return (
    <aside className="-mx-1 min-h-0 space-y-4 overflow-y-auto px-1 text-[13px] [scrollbar-width:none]">
      <section>
        <Eyebrow className="mb-2">Why this draft</Eyebrow>
        <div className="rounded-[20px] bg-panel px-4 py-1 text-[13px]">
          {[
            ["Situation", d.impact],
            ["Customer", d.customer_name || "—"],
            ["To", d.to],
            ["Shipment", d.shipment_number || "—"],
            ["Drafted", listTime(d.created_at, tz)],
          ].map(([k, v]) => (
            <p key={k} className="flex justify-between gap-3 border-b border-line py-3 last:border-b-0">
              <span className="text-[12px] text-muted">{k}</span>
              <span className="truncate font-medium">{v}</span>
            </p>
          ))}
        </div>
      </section>
      <div className="flex flex-wrap gap-2">
        {d.customer_id && (
          <Link href={`/customers/${d.customer_id}`}>
            <Pill icon={<Building2 size={13} />}>Open account</Pill>
          </Link>
        )}
        {d.shipment_id && (
          <Link href={`/shipments/${d.shipment_id}`}>
            <Pill icon={<Package size={13} />}>Open shipment</Pill>
          </Link>
        )}
      </div>
      <p className="text-[12px] leading-relaxed text-muted">
        Approving sends the email from your company&apos;s customer sender and logs it in {d.contact_name || "the contact"}&apos;s thread as
        {d.agent === "inbox" ? "your reply, noting the Inbox agent drafted it." : `“${d.agent_label} · approved by you”.`}
      </p>
    </aside>
  );
}
