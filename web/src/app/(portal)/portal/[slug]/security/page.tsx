import { ArrowLeft, MonitorSmartphone, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { brandStyle } from "@/lib/brand";
import { portalApi } from "@/lib/portal";

import { PortalHeader, PortalSupport } from "../PortalHeader";
import { DevicesPanel } from "./DevicesPanel";
import { TwoStepPanel } from "./TwoStepPanel";

export const metadata: Metadata = { title: "Security · Customer portal", robots: { index: false, follow: false } };

export default async function PortalSecurityPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const me = await portalApi.me(slug);
  if (me.slug !== slug) redirect(`/portal/${me.slug}/security`);
  const [status, devices] = await Promise.all([portalApi.twoStep(slug), portalApi.devices(slug)]);
  return (
    <main className="mx-auto w-full max-w-[720px] space-y-6" style={brandStyle(me.brand.color)}>
      <PortalHeader me={me} />
      <Link href={`/portal/${slug}`} className="inline-flex items-center gap-1.5 text-[13px] font-medium hover:underline">
        <ArrowLeft size={15} /> Back
      </Link>
      {me.two_factor_setup_required && (
        <p className="rounded-2xl bg-warn-bg px-4 py-3 text-[13px] text-warn">
          {me.company} requires two-step verification. Turn it on below to see your shipments, orders and stock.
        </p>
      )}
      <section className="rounded-3xl bg-white p-6 shadow-card">
        <h1 className="flex items-center gap-2 text-[20px] font-normal tracking-[-0.02em]">
          <ShieldCheck size={18} className="text-muted" /> Two-step verification
        </h1>
        <p className="mt-1 mb-5 text-[13px] text-muted">
          A code from an app on your phone, on top of your password, so a stolen password alone can&apos;t open {me.customer_name}&apos;s account.
        </p>
        <TwoStepPanel slug={slug} status={status} />
      </section>
      <section className="rounded-3xl bg-white p-6 shadow-card">
        <h2 className="flex items-center gap-2 text-[20px] font-normal tracking-[-0.02em]">
          <MonitorSmartphone size={18} className="text-muted" /> Signed-in devices
        </h2>
        <p className="mt-1 mb-3 text-[13px] text-muted">Browsers signed in to {me.email}. Each stays signed in for up to 12 hours.</p>
        <DevicesPanel slug={slug} devices={devices} />
      </section>
      <PortalSupport brand={me.brand} company={me.company} />
    </main>
  );
}
