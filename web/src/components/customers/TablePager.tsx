import clsx from "clsx";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";

import { fmtInt } from "@/lib/format";

/** The footer row of a bordered table: "Showing 1–8 of 48 accounts", page numbers, rows per page. */
export function TablePager({
  page,
  total,
  pageSize,
  noun,
  href,
}: {
  page: number;
  total: number;
  pageSize: number;
  noun: string;
  href: (page: number) => string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(total, page * pageSize);
  const shown = Array.from({ length: pages }, (_, i) => i + 1).filter((p) => p === 1 || p === pages || Math.abs(p - page) <= 1);
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-4 border-t border-line px-4 py-3 text-[12px] text-muted">
      <p>
        Showing <span className="num font-medium text-ink">{from}–{to}</span> of {fmtInt(total)} {noun}
      </p>
      <nav className="flex items-center gap-1" aria-label="Pagination">
        <Link
          href={href(Math.max(1, page - 1))}
          aria-label="Previous page"
          aria-disabled={page <= 1}
          className={clsx("flex h-6 w-6 items-center justify-center rounded-md", page <= 1 ? "pointer-events-none text-faint" : "text-ink hover:bg-panel")}
        >
          <ChevronLeft size={14} />
        </Link>
        {shown.map((p, i) => (
          <span key={p} className="flex items-center">
            {i > 0 && p - shown[i - 1]! > 1 && <span className="px-1">…</span>}
            <Link
              href={href(p)}
              aria-current={p === page ? "page" : undefined}
              className={clsx("num flex h-6 min-w-6 items-center justify-center rounded-md px-1.5", p === page ? "bg-ink font-medium text-white" : "text-ink-2 hover:bg-panel")}
            >
              {p}
            </Link>
          </span>
        ))}
        <Link
          href={href(Math.min(pages, page + 1))}
          aria-label="Next page"
          aria-disabled={page >= pages}
          className={clsx("flex h-6 w-6 items-center justify-center rounded-md", page >= pages ? "pointer-events-none text-faint" : "text-ink hover:bg-panel")}
        >
          <ChevronRight size={14} />
        </Link>
      </nav>
      <p className="text-right">
        Rows <span className="num font-medium text-ink">{pageSize}</span>
      </p>
    </div>
  );
}
