import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { brandStyle } from "@/lib/brand";
import { portalApi } from "@/lib/portal";

import { PortalHeader, PortalSupport } from "../PortalHeader";
import { BookingForm } from "./BookingForm";

export const metadata: Metadata = { title: "Request a shipment · Customer portal", robots: { index: false, follow: false } };

export default async function RequestShipmentPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const me = await portalApi.me(slug);
  if (me.slug !== slug) redirect(`/portal/${me.slug}/request`);
  return (
    <main className="mx-auto w-full max-w-[860px] space-y-6" style={brandStyle(me.brand.color)}>
      <PortalHeader me={me} />
      <Link href={`/portal/${slug}?tab=requests`} className="inline-flex items-center gap-1.5 text-[13px] font-medium hover:underline">
        <ArrowLeft size={15} /> Requests
      </Link>
      <section className="rounded-3xl bg-white p-6 shadow-card">
        <h1 className="text-[22px] font-normal tracking-[-0.02em]">Request a shipment</h1>
        <p className="mt-1 text-[13px] text-muted">
          {me.company} reviews every request and books it, or tells you why not. Times are in your time zone.
        </p>
        <div className="mt-5">
          <BookingForm slug={slug} />
        </div>
      </section>
      <PortalSupport brand={me.brand} company={me.company} />
    </main>
  );
}
