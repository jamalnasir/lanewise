import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ApiError } from "@/lib/api";
import { brandStyle } from "@/lib/brand";
import { portalApi, type PortalCompany } from "@/lib/portal";

import { PortalSupport } from "../PortalHeader";
import { PortalLoginForm } from "./PortalLoginForm";

export const metadata: Metadata = { title: "Customer portal", robots: { index: false, follow: false } };

export default async function PortalLoginPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ ended?: string; signed_out?: string }>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  let company: PortalCompany;
  try {
    company = await portalApi.company(slug);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) notFound();
    throw e;
  }
  // Local demo only: the API answers 404 elsewhere, and then no buttons show.
  const demo = await portalApi.demoAccounts(company.slug).catch(() => []);
  const notice = sp.ended ? "Your session ended. Sign in again." : sp.signed_out ? "You're signed out." : undefined;
  return (
    <main className="mx-auto mt-10 w-full max-w-[420px] space-y-5" style={brandStyle(company.brand.color)}>
      <div className="rounded-2xl border border-line bg-white p-8 sm:p-10">
        {company.brand.logo_version && (
          // eslint-disable-next-line @next/next/no-img-element -- the company's own logo, served by our route
          <img
            src={`/portal/${company.slug}/logo?v=${company.brand.logo_version}`}
            alt={`${company.company} logo`}
            className="mb-6 h-14 max-w-[200px] object-contain"
          />
        )}
        <PortalLoginForm slug={company.slug} company={company.company} notice={notice} demo={demo} />
      </div>
      <PortalSupport brand={company.brand} company={company.company} />
    </main>
  );
}
