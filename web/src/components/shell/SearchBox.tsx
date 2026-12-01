"use client";

import { Search } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";

const noSubscribe = () => () => {};

/** Searches shipments by number, city, driver or tracking number. Ctrl+K / ⌘K focuses it. */
export function SearchBox({ placeholder = "Search shipments, drivers…" }: { placeholder?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  // Server render says "Ctrl K"; Macs switch to "⌘K" after hydration.
  const mac = useSyncExternalStore(noSubscribe, () => /Mac|iPhone|iPad/.test(navigator.platform), () => false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        ref.current?.focus();
        ref.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <form action="/shipments" className="group relative hidden xl:block">
      <Search size={18} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" />
      <input
        ref={ref}
        name="q"
        placeholder={placeholder}
        aria-label="Search shipments"
        aria-keyshortcuts="Control+K Meta+K"
        className="h-11 w-[340px] rounded-full bg-panel pr-16 pl-11 text-[14.5px] outline-none placeholder:text-faint focus:bg-white focus:ring-2 focus:ring-brand-200"
      />
      <kbd className="absolute top-1/2 right-4 -translate-y-1/2 font-sans text-[12px] text-faint">{mac ? "⌘K" : "Ctrl K"}</kbd>
    </form>
  );
}
