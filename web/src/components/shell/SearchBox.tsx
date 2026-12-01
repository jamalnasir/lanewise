"use client";

import { Search } from "lucide-react";
import { useSyncExternalStore } from "react";

import { OPEN_PALETTE_EVENT } from "@/lib/search";

const noSubscribe = () => () => {};

/** Looks like a search field; opens the command palette (which also answers Ctrl+K / ⌘K). */
export function SearchBox({ placeholder = "Search shipments, drivers…" }: { placeholder?: string }) {
  // Server render says "Ctrl K"; Macs switch to "⌘K" after hydration.
  const mac = useSyncExternalStore(noSubscribe, () => /Mac|iPhone|iPad/.test(navigator.platform), () => false);
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(OPEN_PALETTE_EVENT))}
      aria-haspopup="dialog"
      aria-keyshortcuts="Control+K Meta+K"
      className="group relative hidden h-11 w-[340px] items-center rounded-full bg-panel pr-16 pl-11 text-left text-[14.5px] text-faint outline-none hover:bg-panel-2 focus-visible:bg-white focus-visible:ring-2 focus-visible:ring-brand-200 xl:flex"
    >
      <Search size={18} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" />
      <span className="truncate">{placeholder}</span>
      <kbd className="absolute top-1/2 right-4 -translate-y-1/2 font-sans text-[12px] text-faint">{mac ? "⌘K" : "Ctrl K"}</kbd>
    </button>
  );
}
