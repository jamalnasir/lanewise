import { ArrowLeft, Mail } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { brandStyle } from "@/lib/brand";
import { portalApi } from "@/lib/portal";

import { PortalHeader, PortalSupport } from "../PortalHeader";
import { AlertSwitches } from "./AlertSwitches";

export const metadata: Metadata = { title: "Email alerts · Customer portal", robots: { index: false, follow: false } };

export default async function PortalAlertsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const me = await portalApi.me(slug);
  if (me.slug !== slug) redirect(`/portal/${me.slug}/alerts`);
  const alerts = await portalApi.alerts(slug);
  return (
    <main className="mx-auto w-full max-w-[720px] space-y-6" style={brandStyle(me.brand.color)}>
      <PortalHeader me={me} />
      <Link href={`/portal/${slug}`} className="inline-flex items-center gap-1.5 text-[13px] font-medium hover:underline">
        <ArrowLeft size={15} /> Back
      </Link>
      <section className="rounded-3xl bg-white p-6 shadow-card">
        <h1 className="flex items-center gap-2 text-[20px] font-normal tracking-[-0.02em]">
          <Mail size={18} className="text-muted" /> Email alerts
        </h1>
        <p className="mt-1 text-[13px] text-muted">
          Sent to <span className="font-medium text-ink">{me.email}</span> from {me.company}, about {me.customer_name}&apos;s shipments, requests and
          stock.
        </p>
        <div className="mt-4">
          <AlertSwitches slug={slug} initial={alerts} />
        </div>
      </section>
      <PortalSupport brand={me.brand} company={me.company} />
    </main>
  );
}
