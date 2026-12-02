"use client";

import clsx from "clsx";
import {
  ArrowRight,
  Box,
  Building2,
  Car,
  Clock,
  FileText,
  Loader2,
  MessageSquareText,
  Plus,
  Route,
  Search,
  Send,
  Settings,
  Sparkles,
  SquarePen,
  TriangleAlert,
  Truck,
  type LucideIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { askAnalystAction } from "@/app/(app)/analytics/actions";
import { searchAction } from "@/app/actions/search";
import { AgentOrb, Pill } from "@/components/ui";
import type { SearchResults } from "@/lib/api";
import {
  OPEN_PALETTE_EVENT,
  SEARCH_GROUPS,
  badgeLabel,
  badgeTone,
  matchQuickActions,
  readRecent,
  rememberRecent,
  type RecentItem,
  type SearchKind,
} from "@/lib/search";

const KIND_ICON: Record<SearchKind, LucideIcon> = {
  shipment: Box,
  customer: Building2,
  driver: Car,
  vehicle: Truck,
  route_plan: Route,
  exception: TriangleAlert,
  document: FileText,
  conversation: MessageSquareText,
};

const ACTION_ICON: Record<string, LucideIcon> = {
  "new-shipment": Plus,
  "add-driver": Plus,
  "add-vehicle": Plus,
  "new-customer": Plus,
  "new-message": SquarePen,
  dispatch: Send,
  exceptions: TriangleAlert,
  agents: Sparkles,
  settings: Settings,
};

type Row = {
  key: string;
  icon: LucideIcon;
  title: string;
  subtitle?: string;
  badge?: string | null;
  /** A photo instead of the icon (drivers with a headshot). */
  image?: string | null;
  href: string;
  /** What to remember in "Recent" when opened (null: not remembered). */
  recent: RecentItem | null;
};
type Section = { key: string; title: string; rows: Row[] };

const normalize = (q: string) => q.trim().replace(/\s+/g, " ").slice(0, 100);

/** ⌘K / Ctrl+K command palette: global search plus "Jump to" actions. Mounted once in the app layout. */
export function CommandPalette() {
  const router = useRouter();
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<SearchKind | "all">("all");
  const [active, setActive] = useState(0);
  const [recent, setRecent] = useState<RecentItem[]>([]);
  const [results, setResults] = useState<SearchResults | null>(null);
  const [failure, setFailure] = useState<{ q: string; message: string } | null>(null);
  // "Ask the Operations Analyst" (Tab): the answer for the question asked, shown in place.
  const [asked, setAsked] = useState<{ question: string; loading: boolean; answer?: string; note?: string; error?: string } | null>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const show = useCallback(() => {
    const focused = document.activeElement;
    restoreRef.current = focused instanceof HTMLElement && focused !== document.body ? focused : null;
    setRecent(readRecent());
    setQuery("");
    setFilter("all");
    setActive(0);
    setAsked(null);
    setOpen(true);
  }, []);

  const close = useCallback((restore = true) => {
    setOpen(false);
    const el = restoreRef.current;
    restoreRef.current = null;
    if (restore && el) requestAnimationFrame(() => el.focus());
  }, []);

  // ⌘K / Ctrl+K anywhere toggles; SearchBox (or anything else) opens it with an event.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (open) close();
        else show();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_PALETTE_EVENT, show);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_PALETTE_EVENT, show);
    };
  }, [open, show, close]);

  const q = normalize(query);

  // Debounced search; stale responses are ignored.
  useEffect(() => {
    if (!open || !q) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await searchAction(q);
        if (cancelled) return;
        if (res.ok) {
          setResults(res.value);
          setFailure(null);
        } else setFailure({ q, message: res.error });
      } catch {
        if (!cancelled) setFailure({ q, message: "Search is unavailable right now." });
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, q]);

  const current = results && results.query === q ? results : null;
  const failed = failure && failure.q === q ? failure.message : null;
  const loading = !!q && !current && !failed;

  // Sections in display order; rows are numbered across sections for keyboard navigation.
  const sections: Section[] = [];
  if (!q && recent.length) {
    sections.push({
      key: "recent",
      title: "Recent",
      rows: recent.map((r) => ({
        key: `recent-${r.href}`,
        icon: r.kind === "action" ? (ACTION_ICON[r.id] ?? ArrowRight) : (KIND_ICON[r.kind] ?? Clock),
        title: r.title,
        subtitle: r.subtitle,
        href: r.href,
        recent: r,
      })),
    });
  }
  const actions = filter === "all" ? matchQuickActions(q) : [];
  if (actions.length) {
    sections.push({
      key: "actions",
      title: "Jump to",
      rows: actions.map((a) => ({
        key: `action-${a.id}`,
        icon: ACTION_ICON[a.id] ?? ArrowRight,
        title: a.label,
        href: a.href,
        recent: { kind: "action", id: a.id, title: a.label, subtitle: "Jump to", href: a.href },
      })),
    });
  }
  // Groups whose best hit starts with the query come first: "harbor" shows the Harborline
  // Retail account before its 32 shipments. Otherwise the server's group order holds.
  const lowered = q.toLowerCase();
  const leads = (g: { items: { title: string }[] }) => (lowered && g.items[0]?.title.toLowerCase().startsWith(lowered) ? 0 : 1);
  const ordered = [...(current?.groups ?? [])].sort((a, b) => leads(a) - leads(b));
  for (const group of ordered) {
    if (filter !== "all" && filter !== group.kind) continue;
    const meta = SEARCH_GROUPS.find((g) => g.kind === group.kind);
    const rows: Row[] = group.items.map((hit) => ({
      key: `${hit.kind}-${hit.id}`,
      icon: KIND_ICON[hit.kind],
      title: hit.title,
      subtitle: hit.subtitle,
      badge: hit.badge,
      image: hit.image,
      href: hit.href,
      recent: { kind: hit.kind, id: hit.id, title: hit.title, subtitle: hit.subtitle, href: hit.href },
    }));
    if (meta?.listHref && group.count > group.items.length) {
      rows.push({
        key: `more-${group.kind}`,
        icon: ArrowRight,
        title: `See all ${group.count} ${meta.label.toLowerCase()}`,
        href: meta.listHref(q),
        recent: null,
      });
    }
    sections.push({ key: group.kind, title: meta?.label ?? group.kind, rows });
  }
  const rows = sections.flatMap((s) => s.rows);
  const activeIndex = rows.length ? Math.min(active, rows.length - 1) : -1;
  const optionId = (i: number) => `${uid}-opt-${i}`;
  const listId = `${uid}-list`;

  const starts = sections.map((_, si) => sections.slice(0, si).reduce((n, s) => n + s.rows.length, 0));

  useEffect(() => {
    if (open && activeIndex >= 0) document.getElementById(`${uid}-opt-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex, uid]);

  const go = (row: Row) => {
    if (row.recent) rememberRecent(row.recent);
    close(false);
    router.push(row.href);
  };

  // The question offered for this search: about the shipment named, or the query as typed.
  const question = current?.ask ?? (q.length >= 3 ? `What should I know about ${q}?` : null);
  const askAnalyst = async () => {
    if (!question) return;
    setAsked({ question, loading: true });
    const r = await askAnalystAction(question, 30, current?.ask_shipment_id ?? null);
    setAsked(
      r.ok
        ? { question, loading: false, answer: r.data.answer, note: r.data.engine === "llm" ? `Written by ${r.data.model || "your LLM"}` : r.data.basis }
        : { question, loading: false, error: r.error },
    );
  };

  const onInputKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Tab" && !e.shiftKey && question) {
      e.preventDefault();
      e.stopPropagation();
      void askAnalyst();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!rows.length) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((activeIndex + step + rows.length) % rows.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (activeIndex >= 0) go(rows[activeIndex]);
    }
  };

  // Esc closes; Tab cycles inside the dialog.
  const onPanelKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key !== "Tab" || !panelRef.current) return;
    const focusable = Array.from(panelRef.current.querySelectorAll<HTMLElement>("input, button:not([disabled])"));
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  if (!open) return null;

  const chips: { kind: SearchKind | "all"; label: string; count: number }[] = [
    { kind: "all", label: "All", count: current?.total ?? 0 },
    ...SEARCH_GROUPS.map((g) => ({ kind: g.kind, label: g.chip, count: current?.counts[g.kind] ?? 0 })),
  ];

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center p-4 pt-[12vh]">
      <button type="button" tabIndex={-1} aria-hidden className="absolute inset-0 cursor-default bg-ink/20 backdrop-blur-[2px]" onClick={() => close()} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Search and jump to"
        onKeyDown={onPanelKey}
        className="relative flex max-h-[min(720px,80dvh)] w-full max-w-[780px] flex-col overflow-hidden rounded-[28px] bg-white shadow-pop"
      >
        <div className="flex items-center gap-3 border-b border-line px-5">
          <Search size={19} className="shrink-0 text-muted" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
              setAsked(null);
            }}
            onKeyDown={onInputKey}
            placeholder="Search shipments, customers, drivers, vehicles…"
            role="combobox"
            aria-expanded={rows.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
            aria-label="Search"
            spellCheck={false}
            autoComplete="off"
            className="h-16 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
          />
          {loading && <Loader2 size={17} className="shrink-0 animate-spin text-faint" aria-label="Searching" />}
          <kbd className="shrink-0 rounded-lg border border-line bg-panel px-2 py-1 font-sans text-[12px] text-muted">Esc</kbd>
        </div>

        {q && (
          <div className="flex flex-wrap gap-1.5 border-b border-line px-4 py-2.5" role="group" aria-label="Filter results">
            {chips.map((c) => (
              <button
                key={c.kind}
                type="button"
                aria-pressed={filter === c.kind}
                onClick={() => {
                  setFilter(c.kind);
                  setActive(0);
                }}
                className={clsx(
                  "flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] transition-colors",
                  filter === c.kind ? "bg-ink text-white" : "bg-panel text-ink-2 hover:bg-panel-2",
                  filter !== c.kind && c.kind !== "all" && current && c.count === 0 && "opacity-50",
                )}
              >
                {c.label}
                {current && <span className={clsx("tabular-nums", filter === c.kind ? "text-white/65" : "text-faint")}>{c.count}</span>}
              </button>
            ))}
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2">
          {question && filter === "all" && (
            <div className="mb-1 rounded-2xl bg-brand-50">
              <button type="button" onClick={() => void askAnalyst()} className="flex w-full items-center gap-3 px-4 py-3 text-left">
                <AgentOrb size={30} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[12px] font-medium text-brand">Ask the Operations Analyst</span>
                  <span className="block truncate text-[14px]">{question}</span>
                </span>
                <kbd className="shrink-0 rounded-lg border border-line bg-white px-2 py-1 font-sans text-[12px] text-muted">Tab</kbd>
              </button>
              {asked && asked.question === question && (
                <div className="border-t border-brand-100 px-4 py-3 text-[13px] leading-5" role="status">
                  {asked.loading ? (
                    <span className="flex items-center gap-2 text-muted">
                      <Loader2 size={14} className="animate-spin" /> Thinking…
                    </span>
                  ) : asked.error ? (
                    <span className="text-bad">{asked.error}</span>
                  ) : (
                    <>
                      <p>{asked.answer}</p>
                      {asked.note && <p className="mt-1 text-[11px] text-muted">{asked.note}</p>}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
          <ul id={listId} role="listbox" aria-label="Results">
            {sections.map((section, si) => (
              <li key={section.key} role="presentation">
                <ul role="group" aria-labelledby={`${uid}-${section.key}`}>
                  <li role="presentation" id={`${uid}-${section.key}`} className="eyebrow px-3 pt-3 pb-1.5">
                    {section.title}
                  </li>
                  {section.rows.map((row, ri) => {
                    const i = starts[si] + ri;
                    const Icon = row.icon;
                    const selected = i === activeIndex;
                    return (
                      <li
                        key={row.key}
                        id={optionId(i)}
                        role="option"
                        aria-selected={selected}
                        onMouseMove={() => i !== activeIndex && setActive(i)}
                        onClick={() => go(row)}
                        className={clsx("flex cursor-pointer items-center gap-3 rounded-2xl px-3 py-2.5 text-ink", selected && "bg-panel")}
                      >
                        {row.image ? (
                          // eslint-disable-next-line @next/next/no-img-element -- the driver's headshot from our own route
                          <img src={row.image} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover" />
                        ) : (
                          <span
                            className={clsx(
                              "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
                              row.key.startsWith("customer-") ? "bg-brand text-white" : selected ? "bg-white text-ink" : "bg-panel text-ink",
                            )}
                          >
                            <Icon size={17} />
                          </span>
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14px] font-medium">{row.title}</span>
                          {row.subtitle && <span className="block truncate text-[12px] text-muted">{row.subtitle}</span>}
                        </span>
                        {row.badge && (
                          <Pill tone={badgeTone(row.badge)} className="shrink-0">
                            {badgeLabel(row.badge)}
                          </Pill>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
          {q && !rows.length && (
            <p className="px-3 py-10 text-center text-[13px] text-muted" role="status">
              {failed ?? (loading ? "Searching…" : `No matches for “${q}”.`)}
            </p>
          )}
          {failed && rows.length > 0 && (
            <p className="px-3 py-3 text-[12px] text-bad" role="status">
              {failed}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line px-5 py-3 text-[12px] text-muted">
          {[
            ["\u2191\u2193", "Navigate"],
            ["Enter", "Open"],
            ["Ctrl K", "Search anywhere"],
            ["Tab", "Ask AI"],
          ].map(([k, label]) => (
            <span key={k} className="flex items-center gap-2">
              <kbd className="rounded-lg border border-line bg-panel px-2 py-0.5 font-sans text-[12px] text-ink-2">{k}</kbd> {label}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
