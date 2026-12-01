import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { NotificationsButton } from "./Notifications";

export { SearchBox } from "./SearchBox";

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
      <div className="min-w-[220px] flex-1">
        {breadcrumb && <p className="eyebrow mb-2 truncate">{breadcrumb}</p>}
        <div className="flex items-center gap-4">
          <h1 className="display truncate">{title}</h1>
          {titleAddon}
        </div>
        {subtitle && <p className="mt-2 text-[15px] text-muted">{subtitle}</p>}
      </div>
      {/* Many actions wrap onto a second line rather than squeezing the title away. */}
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-3">
        {actions}
        <span className="mx-1 h-8 w-px bg-line" />
        <NotificationsButton />
      </div>
    </header>
  );
}
