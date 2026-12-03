import { Bell, LogOut, ShieldCheck } from "lucide-react";
import Link from "next/link";

import type { PortalMe } from "@/lib/portal";

import { portalLogoutAction } from "../actions";

/** How to reach the company: its phone and reply-to address, when it has set them. */
export function PortalSupport({ brand, company }: { brand: PortalMe["brand"]; company: string }) {
  if (!brand.phone && !brand.email) return null;
  return (
    <p className="text-center text-[12.5px] text-muted">
      Questions about a shipment? Contact {company}
      {brand.phone && (
        <>
          {" "}
          at{" "}
          <a href={`tel:${brand.phone.replace(/[^\d+]/g, "")}`} className="font-medium text-brand hover:underline">
            {brand.phone}
          </a>
        </>
      )}
      {brand.phone && brand.email ? " or " : brand.email ? " at " : ""}
      {brand.email && (
        <a href={`mailto:${brand.email}`} className="font-medium text-brand hover:underline">
          {brand.email}
        </a>
      )}
      .
    </p>
  );
}

/** Company and customer names, who is signed in, and sign-out. */
export function PortalHeader({ me }: { me: PortalMe }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-4">
      <Link href={`/portal/${me.slug}`} className="flex min-w-0 items-center gap-3.5">
        {me.brand.logo_version && (
          // eslint-disable-next-line @next/next/no-img-element -- the company's own logo, served by our route
          <img
            src={`/portal/${me.slug}/logo?v=${me.brand.logo_version}`}
            alt={`${me.company} logo`}
            className="h-12 w-12 shrink-0 rounded-2xl bg-white object-contain p-1 shadow-card"
          />
        )}
        <span className="min-w-0">
          <span className="eyebrow block truncate">{me.company} · customer portal</span>
          <span className="block truncate text-[26px] leading-tight font-normal tracking-[-0.03em]">{me.customer_name}</span>
        </span>
      </Link>
      <form action={portalLogoutAction} className="flex items-center gap-3">
        <Link
          href={`/portal/${me.slug}/security`}
          title="Security"
          aria-label="Security"
          className="flex h-9 w-9 items-center justify-center rounded-full border border-line-strong bg-white text-ink-2 hover:bg-panel"
        >
          <ShieldCheck size={15} />
        </Link>
        <Link
          href={`/portal/${me.slug}/alerts`}
          title="Email alerts"
          aria-label="Email alerts"
          className="flex h-9 w-9 items-center justify-center rounded-full border border-line-strong bg-white text-ink-2 hover:bg-panel"
        >
          <Bell size={15} />
        </Link>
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
