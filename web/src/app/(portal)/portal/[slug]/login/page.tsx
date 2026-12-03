import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ApiError } from "@/lib/api";
import { portalApi, type PortalCompany } from "@/lib/portal";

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
    <main className="mx-auto mt-10 w-full max-w-[420px] rounded-[30px] bg-white p-8 shadow-card sm:p-10">
      <PortalLoginForm slug={company.slug} company={company.company} notice={notice} demo={demo} />
    </main>
  );
}
