"use client";

import { History, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import type { ProductImportSummaryT } from "@/lib/api";
import { timeAgo } from "@/lib/format";

import { productImportsAction, undoProductImportAction } from "./actions";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What an import did, in a few words. */
export function importSummary(b: { created: number; updated: number; units: number; stock_set: number }) {
  return [
    b.created && `${b.created} new`,
    b.updated && `${b.updated} updated`,
    b.units && `${b.units.toLocaleString("en-US")} units received`,
    b.stock_set && `${plural(b.stock_set, "stock level")} set`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Asks, then undoes an import; reports what was reversed. */
export function useUndoImport(onDone: () => void) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const undo = (id: string, filename: string) => {
    if (
      !confirm(
        `Undo the import of ${filename}? Stock it added or set is reversed (as adjustments), details it changed are put back, and products it created are retired.`,
      )
    )
      return;
    start(async () => {
      const r = await undoProductImportAction(id);
      if (!r.ok) return toast("Couldn't undo the import", r.error);
      toast(
        `Import of ${filename} undone`,
        [
          r.data.retired && `${plural(r.data.retired, "product")} retired`,
          r.data.restored && `${plural(r.data.restored, "product")} restored`,
          r.data.units_reversed && `${r.data.units_reversed.toLocaleString("en-US")} units reversed`,
        ]
          .filter(Boolean)
          .join(", ") || undefined,
      );
      onDone();
      router.refresh();
    });
  };
  return { undo, pending };
}

/** The last few imports, with Undo where it's still safe (and why not, where it isn't). */
export function RecentImports() {
  const tz = useTimeZone();
  const [items, setItems] = useState<ProductImportSummaryT[] | null>(null);
  const load = () =>
    productImportsAction().then((r) => {
      if (r.ok) setItems(r.data.slice(0, 5));
    });
  const { undo, pending } = useUndoImport(load);
  useEffect(() => {
    load();
  }, []);
  if (!items?.length) return null;
  return (
    <section className="border-t border-line pt-4">
      <p className="mb-2 flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2">
        <History size={14} /> Recent imports
      </p>
      <ul className="space-y-1.5">
        {items.map((b) => (
          <li key={b.id} className="flex items-center gap-3 rounded-xl bg-panel px-3 py-2 text-[12.5px]">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{b.filename}</span>
              <span className="block truncate text-muted">
                {timeAgo(b.created_at, tz)}
                {b.created_by_name ? ` · ${b.created_by_name}` : ""} · {importSummary(b) || "no changes"}
              </span>
            </span>
            {b.undone_at ? (
              <span className="shrink-0 text-muted" title={b.undone_by_name ? `By ${b.undone_by_name}` : undefined}>
                Undone {timeAgo(b.undone_at, tz)}
              </span>
            ) : b.can_undo ? (
              <button
                type="button"
                disabled={pending}
                onClick={() => undo(b.id, b.filename)}
                className="flex shrink-0 items-center gap-1 font-medium text-brand hover:underline disabled:opacity-50"
              >
                <Undo2 size={13} /> Undo
              </button>
            ) : (
              <span className="shrink-0 cursor-help text-muted" title={b.blocked_by.join(". ")}>
                Can&apos;t undo
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
