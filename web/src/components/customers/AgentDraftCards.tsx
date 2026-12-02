import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { AgentOrb, CompanyMark } from "@/components/ui";
import type { AIDraft } from "@/lib/api";
import { inboxHref } from "@/lib/inbox";

/** The customer agent's pending emails, one card per draft (as the reference's "Customer agent" row).
 *  Every card is a real draft waiting for approval in Communication; nothing here is invented. */
export function AgentDraftCards({ drafts }: { drafts: AIDraft[] }) {
  if (drafts.length === 0) return null;
  return (
    <section className="-mx-1 flex snap-x gap-4 overflow-x-auto px-1 pb-1" aria-label="Customer agent drafts">
      {drafts.slice(0, 3).map((d) => (
        <article key={d.id} className="flex min-w-[300px] flex-1 snap-start flex-col gap-3 rounded-[20px] bg-panel p-4">
          <p className="flex items-center gap-2">
            <AgentOrb size={18} />
            <span className="eyebrow">Customer agent</span>
            {d.impact && <span className="rounded-md bg-warn-bg px-1.5 py-px text-[11px] font-medium tracking-[0.04em] text-warn uppercase">{d.impact}</span>}
          </p>
          <div className="flex min-w-0 items-start gap-2.5">
            <CompanyMark name={d.customer_name || d.to} size={24} />
            <div className="min-w-0 leading-tight">
              <p className="truncate text-[13px] font-medium">{d.customer_name || d.to}</p>
              <p className="mt-1 line-clamp-2 text-[12px] leading-4 text-muted">{d.title}</p>
            </div>
          </div>
          <Link href={inboxHref({ tab: "ai", d: d.id })} className="mt-auto inline-flex w-fit items-center gap-1 text-[12px] font-medium hover:text-brand">
            Review draft <ArrowRight size={13} />
          </Link>
        </article>
      ))}
    </section>
  );
}
