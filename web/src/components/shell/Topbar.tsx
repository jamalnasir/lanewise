import clsx from "clsx";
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
    <header className="flex flex-wrap items-end gap-x-5 gap-y-3 pb-5">
      {/* Breadcrumb above; back button, mark and title share one line under it. */}
      <div className="flex min-w-[min(26rem,100%)] flex-1 items-start gap-3">
        {back && (
          <Link
            href={back}
            aria-label="Back"
            className={clsx(
              "flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line-strong text-ink-2 hover:bg-panel",
              breadcrumb ? "mt-[22px]" : "mt-1",
            )}
          >
            <ArrowLeft size={16} />
          </Link>
        )}
        {leading}
        {/* The title keeps room for a typical heading; when the actions don't fit beside it,
            they move to their own line instead of truncating it. */}
        <div className="min-w-0 flex-1">
        {breadcrumb && <p className="eyebrow mb-1.5 truncate">{breadcrumb}</p>}
        <div className="flex items-center gap-4">
          {/* Sub-pages (with a back link) use the smaller title, as on the reference. */}
          <h1 className={clsx("display truncate", back && "!text-[32px] !leading-[38px]")}>{title}</h1>
          {titleAddon}
        </div>
        {subtitle && <p className="mt-1.5 text-[13px] text-muted">{subtitle}</p>}
        </div>
      </div>
      {/* Many actions wrap onto a second line rather than squeezing the title away. */}
      <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-3">
        {actions}
        <span className="mx-1 h-8 w-px bg-line" />
        <NotificationsButton />
      </div>
    </header>
  );
}
