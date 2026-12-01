import { ArrowLeft, HelpCircle, Search } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { NotificationsButton } from "./Notifications";

export function SearchBox({ placeholder = "Search shipments, drivers…" }: { placeholder?: string }) {
  return (
    <form action="/shipments" className="group relative hidden xl:block">
      <Search size={18} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" />
      <input
        name="q"
        placeholder={placeholder}
        aria-label="Search"
        className="h-11 w-[340px] rounded-full bg-panel pr-14 pl-11 text-[14.5px] outline-none placeholder:text-faint focus:bg-white focus:ring-2 focus:ring-brand-200"
      />
      <kbd className="absolute top-1/2 right-4 -translate-y-1/2 font-sans text-[12px] text-faint">⌘K</kbd>
    </form>
  );
}

export function Topbar({
  breadcrumb,
  title,
  subtitle,
  back,
  leading,
  titleAddon,
  actions,
}: {
  breadcrumb?: string;
  title: ReactNode;
  subtitle?: ReactNode;
  back?: string;
  leading?: ReactNode;
  titleAddon?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex items-center gap-5 pb-7">
      {back && (
        <Link
          href={back}
          aria-label="Back"
          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-line-strong text-ink-2 hover:bg-panel"
        >
          <ArrowLeft size={20} />
        </Link>
      )}
      {leading}
      <div className="min-w-0 flex-1">
        {breadcrumb && <p className="eyebrow mb-2 truncate">{breadcrumb}</p>}
        <div className="flex items-center gap-4">
          <h1 className="display truncate">{title}</h1>
          {titleAddon}
        </div>
        {subtitle && <p className="mt-2 text-[15px] text-muted">{subtitle}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-3">
        {actions}
        <span className="mx-1 h-8 w-px bg-line" />
        <NotificationsButton />
        <button
          className="flex h-11 w-11 items-center justify-center rounded-full border border-line-strong bg-white hover:bg-panel"
          aria-label="Help"
        >
          <HelpCircle size={20} fill="currentColor" className="text-ink [&>path]:stroke-white" />
        </button>
      </div>
    </header>
  );
}
