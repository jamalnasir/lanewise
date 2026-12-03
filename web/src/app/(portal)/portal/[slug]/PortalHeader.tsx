import { LogOut } from "lucide-react";
import Link from "next/link";

import type { PortalMe } from "@/lib/portal";

import { portalLogoutAction } from "../actions";

/** Company and customer names, who is signed in, and sign-out. */
export function PortalHeader({ me }: { me: PortalMe }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-4">
      <Link href={`/portal/${me.slug}`} className="min-w-0">
        <p className="eyebrow truncate">{me.company} · customer portal</p>
        <p className="truncate text-[26px] leading-tight font-normal tracking-[-0.03em]">{me.customer_name}</p>
      </Link>
      <form action={portalLogoutAction} className="flex items-center gap-3">
        <input type="hidden" name="slug" value={me.slug} />
        <span className="text-right text-[12.5px] leading-tight">
          <span className="block font-medium">{me.name || me.email}</span>
          {me.name && <span className="block text-muted">{me.email}</span>}
        </span>
        <button
          type="submit"
          className="flex h-9 items-center gap-1.5 rounded-full border border-line-strong bg-white px-3 text-[12.5px] font-medium hover:bg-panel"
        >
          <LogOut size={14} /> Sign out
        </button>
      </form>
    </header>
  );
}
