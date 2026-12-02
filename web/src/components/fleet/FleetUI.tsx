import clsx from "clsx";
import { Check, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import type { Tone } from "@/components/ui";

/* Building blocks for the fleet pages (drivers, vehicles, documents), sized like the reference. */

/** Compact form control: 40px high, 10px radius, 13px text. */
export const fieldClass =
  "h-10 w-full rounded-[10px] border border-line-strong bg-white px-3 text-[13px] outline-none transition placeholder:text-faint focus:border-brand focus:ring-4 focus:ring-brand-100 disabled:bg-panel disabled:text-muted";

const DOT_TONE: Record<Tone, { pill: string; dot: string }> = {
  neutral: { pill: "bg-panel-2 text-ink-2", dot: "bg-muted" },
  brand: { pill: "bg-brand-50 text-brand-600", dot: "bg-brand-600" },
  brandSolid: { pill: "bg-brand text-white", dot: "bg-white" },
  ok: { pill: "bg-ok-bg text-ok", dot: "bg-ok" },
  warn: { pill: "bg-warn-bg text-warn", dot: "bg-[#f59e0b]" },
  bad: { pill: "bg-bad-bg text-bad", dot: "bg-bad" },
  lime: { pill: "bg-lime text-lime-ink", dot: "bg-lime-ink" },
  dark: { pill: "bg-ink text-white", dot: "bg-white" },
};

/** The reference's status pill: 22px high with a small leading dot (hollow for "off"). */
export function DotPill({ tone = "neutral", hollow, className, children }: { tone?: Tone; hollow?: boolean; className?: string; children: ReactNode }) {
  const t = DOT_TONE[tone];
  return (
    <span className={clsx("inline-flex h-[22px] items-center gap-2 rounded-full px-2 text-[12px] font-medium whitespace-nowrap", t.pill, className)}>
      <span aria-hidden className={clsx("size-1.5 shrink-0 rounded-full", hollow ? "border border-current bg-transparent" : t.dot)} />
      {children}
    </span>
  );
}

/** Small badge beside a KPI number (lime for good news, warn/neutral otherwise). */
export function KpiBadge({ tone = "lime", children }: { tone?: "lime" | "neutral" | "warn" | "bad" | "brand"; children: ReactNode }) {
  const cls = {
    lime: "bg-lime text-lime-ink",
    neutral: "bg-panel-2 text-ink-2",
    warn: "bg-warn-bg text-warn",
    bad: "bg-bad-bg text-bad",
    brand: "bg-brand text-white",
  }[tone];
  return <span className={clsx("num inline-flex h-6 shrink-0 items-center rounded-full px-2 text-[12px] font-medium", cls)}>{children}</span>;
}

export type KpiItem = { label: string; value: string; badge?: ReactNode; note: ReactNode; noteTone?: "warn" | "bad" | "ok" };

/** A row of headline numbers split by hairlines: eyebrow, 36px light number (+ badge), caption. */
export function KpiRow({ items, className }: { items: KpiItem[]; className?: string }) {
  return (
    <div className={clsx("mb-6 flex items-stretch justify-between gap-6", className)}>
      {items.map((k, i) => (
        <div key={k.label} className="contents">
          {i > 0 && <span aria-hidden className="w-px shrink-0 self-stretch bg-line" />}
          <div className="flex min-w-0 flex-col gap-2">
            <p className="eyebrow truncate">{k.label}</p>
            <div className="flex items-center gap-3">
              <span className="num text-[36px] leading-10 font-light tracking-[-0.02em] whitespace-nowrap">{k.value}</span>
              {k.badge}
            </div>
            <p className={clsx("truncate text-[12px]", k.noteTone === "warn" ? "text-warn" : k.noteTone === "bad" ? "text-bad" : k.noteTone === "ok" ? "text-ok" : "text-muted")}>
              {k.note}
            </p>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Thin 4px bar, e.g. on-time rate or fuel level. */
export function Meter({ value, tone = "ok", className }: { value: number; tone?: "ok" | "warn" | "bad" | "ink"; className?: string }) {
  const bar = { ok: "bg-[#16a34a]", warn: "bg-[#f59e0b]", bad: "bg-bad", ink: "bg-ink" }[tone];
  return (
    <span className={clsx("block h-1 w-24 max-w-full overflow-hidden rounded-full bg-panel-2", className)}>
      <span className={clsx("block h-full rounded-full", bar)} style={{ width: `${Math.max(0, Math.min(100, value * 100))}%` }} />
    </span>
  );
}

/** Pill-shaped segmented control (Table · Cards), as in the reference's top bar. */
export function Segmented({ options, label }: { options: { key: string; label: string; href: string; active: boolean; icon?: ReactNode }[]; label: string }) {
  return (
    <nav className="flex h-10 items-center rounded-full bg-panel p-1" aria-label={label}>
      {options.map((o) => (
        <Link
          key={o.key}
          href={o.href}
          aria-current={o.active ? "page" : undefined}
          className={clsx(
            "flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium",
            o.active ? "bg-white text-ink shadow-card" : "text-muted hover:text-ink",
          )}
        >
          {o.icon}
          {o.label}
        </Link>
      ))}
    </nav>
  );
}

/** Rounded filter chip with a count; the active one is dark with a check. */
export function Chip({ href, active, label, count }: { href: string; active: boolean; label: string; count?: number }) {
  return (
    <Link
      href={href}
      aria-current={active ? "true" : undefined}
      className={clsx(
        "flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium whitespace-nowrap transition",
        active ? "border-ink bg-ink text-white" : "border-line-strong bg-white text-ink-2 hover:bg-panel",
      )}
    >
      {active && <Check size={13} strokeWidth={2.5} />}
      {label}
      {count !== undefined && (
        <span className={clsx("num rounded-full px-1.5 text-[11px]", active ? "bg-white/20 text-white" : "bg-panel-2 text-muted")}>{count}</span>
      )}
    </Link>
  );
}

/** A chip that opens a list of link options (no client JS: each option rewrites the URL). */
export function ChipMenu({ label, value, options }: { label: string; value?: string; options: { label: string; href: string; active: boolean; count?: number }[] }) {
  const active = options.find((o) => o.active);
  return (
    <details key={active?.href ?? "none"} className="group relative">
      <summary
        className={clsx(
          "flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium whitespace-nowrap select-none [&::-webkit-details-marker]:hidden",
          value ? "border-ink bg-ink text-white" : "border-line-strong bg-white text-ink-2 hover:bg-panel",
        )}
      >
        {label}
        {value && <span className="max-w-[140px] truncate">· {value}</span>}
        <ChevronDown size={13} className="transition group-open:rotate-180" />
      </summary>
      <div className="absolute top-9 left-0 z-30 max-h-[320px] min-w-[200px] overflow-y-auto rounded-2xl border border-line bg-white p-1.5 shadow-pop">
        {options.map((o) => (
          <Link key={o.href} href={o.href} className={clsx("flex items-center gap-2 rounded-xl px-3 py-2 text-[13px] hover:bg-panel", o.active && "font-medium")}>
            <span className="flex-1 truncate">{o.label}</span>
            {o.count !== undefined && <span className="num text-[12px] text-muted">{o.count}</span>}
            {o.active && <Check size={14} className="text-brand" />}
          </Link>
        ))}
      </div>
    </details>
  );
}

/** White bordered table frame with a shaded header row; put a <TableFooter> as the last child. */
export function TableFrame({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx("relative flex flex-col overflow-hidden rounded-2xl border border-line bg-white", className)}>{children}</div>;
}

export const thClass = "h-10 px-2 whitespace-nowrap text-left text-[11px] font-medium tracking-[0.06em] text-faint uppercase first:pl-4 last:pr-4";
export const theadRowClass = "border-b border-line bg-panel";
export const trClass = "border-b border-line last:border-b-0 transition-colors hover:bg-panel";
export const tdClass = "px-2 py-2.5 align-middle first:pl-4 last:pr-4";

export function pageList(page: number, pages: number): (number | "…")[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const out: (number | "…")[] = [1];
  const from = Math.max(2, page - 1);
  const to = Math.min(pages - 1, page + 1);
  if (from > 2) out.push("…");
  for (let p = from; p <= to; p++) out.push(p);
  if (to < pages - 1) out.push("…");
  out.push(pages);
  return out;
}

/** "Showing 1–10 of 64 drivers" · centred pager · Rows menu. */
export function TableFooter({
  page,
  pages,
  rows,
  rowOptions,
  total,
  noun,
  pageHref,
  rowsHref,
}: {
  page: number;
  pages: number;
  rows: number;
  rowOptions: number[];
  total: number;
  noun: string;
  pageHref: (p: number) => string;
  rowsHref: (r: number) => string;
}) {
  const btn = "inline-flex h-7 min-w-6 items-center justify-center rounded-md px-2 text-[12px] font-medium";
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line bg-panel px-5 py-3 text-[12px] text-muted">
      <span className="min-w-0 flex-1">
        Showing <span className="num font-medium text-ink">{total ? `${(page - 1) * rows + 1}–${Math.min(page * rows, total)}` : "0"}</span> of {total} {noun}
      </span>
      <nav className="flex items-center gap-1" aria-label="Pages">
        {page > 1 ? (
          <Link href={pageHref(page - 1)} aria-label="Previous page" className={clsx(btn, "text-muted hover:bg-white hover:text-ink")}>
            <ChevronLeft size={14} />
          </Link>
        ) : (
          <span className={clsx(btn, "text-faint")}>
            <ChevronLeft size={14} />
          </span>
        )}
        {pageList(page, pages).map((p, n) =>
          p === "…" ? (
            <span key={`gap-${n}`} className="px-1">
              …
            </span>
          ) : (
            <Link key={p} href={pageHref(p)} aria-current={p === page ? "page" : undefined} className={clsx(btn, "num", p === page ? "bg-ink text-white" : "text-ink-2 hover:bg-white")}>
              {p}
            </Link>
          ),
        )}
        {page < pages ? (
          <Link href={pageHref(page + 1)} aria-label="Next page" className={clsx(btn, "text-muted hover:bg-white hover:text-ink")}>
            <ChevronRight size={14} />
          </Link>
        ) : (
          <span className={clsx(btn, "text-faint")}>
            <ChevronRight size={14} />
          </span>
        )}
      </nav>
      <div className="flex flex-1 justify-end">
        <details key={rows} className="group relative">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 select-none [&::-webkit-details-marker]:hidden">
            Rows <span className="num font-medium text-ink">{rows}</span>
            <ChevronDown size={12} className="transition group-open:rotate-180" />
          </summary>
          <div className="absolute right-0 bottom-7 z-30 min-w-[120px] rounded-xl border border-line bg-white p-1 shadow-pop">
            {rowOptions.map((r) => (
              <Link key={r} href={rowsHref(r)} className={clsx("flex items-center justify-between rounded-lg px-3 py-1.5 text-[12px] text-ink hover:bg-panel", r === rows && "font-medium")}>
                {r} rows {r === rows && <Check size={13} className="text-brand" />}
              </Link>
            ))}
          </div>
        </details>
      </div>
    </div>
  );
}

/** Numbered form section: black 28px badge, 15px title, caption, then a 4-column grid. */
export function FormSection({ n, title, note, aside, children, cols = 4 }: { n: string; title: string; note?: string; aside?: ReactNode; children: ReactNode; cols?: 2 | 3 | 4 }) {
  return (
    <section className="rounded-3xl bg-panel p-4">
      <div className="mb-4 flex items-start gap-3">
        <span className="num flex size-7 shrink-0 items-center justify-center rounded-lg bg-ink text-[11px] font-medium text-white">{n}</span>
        <div className="min-w-0 flex-1 leading-tight">
          <h2 className="text-[15px] font-medium">{title}</h2>
          {note && <p className="mt-0.5 text-[12px] text-muted">{note}</p>}
        </div>
        {aside}
      </div>
      <div className={clsx("grid grid-cols-1 gap-x-3 gap-y-3 sm:grid-cols-2", cols === 4 ? "xl:grid-cols-4" : cols === 3 ? "xl:grid-cols-3" : "")}>{children}</div>
    </section>
  );
}

/** Label above a control, 12px medium, as in the reference forms. */
export function FormField({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={clsx("block min-w-0", className)}>
      <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{label}</span>
      {children}
    </label>
  );
}
