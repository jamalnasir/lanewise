import type { Metadata } from "next";

import { Notice } from "@/components/forms";
import { ApiError } from "@/lib/api";
import { portalApi, type PortalLink } from "@/lib/portal";

import { SetPasswordForm } from "./SetPasswordForm";

export const metadata: Metadata = { title: "Set your password", robots: { index: false, follow: false } };

export default async function PortalSetPasswordPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let link: PortalLink | null = null;
  let error = "";
  try {
    link = await portalApi.link(token);
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    error = e.message;
  }
  return (
    <main className="mx-auto mt-10 w-full max-w-[420px] rounded-2xl border border-line bg-white p-8 sm:p-10">
      {link ? (
        <>
          <p className="eyebrow">{link.company}</p>
          <h1 className="mt-2 text-[28px] leading-tight font-normal tracking-[-0.02em]">
            {link.purpose === "invite" ? "Welcome to the customer portal" : "Set a new password"}
          </h1>
          <p className="mt-2 text-[14px] text-muted">
            Signing in as <span className="font-medium text-ink">{link.email}</span>.
          </p>
          <SetPasswordForm token={token} name={link.name} askName={link.purpose === "invite"} needsCode={link.two_factor} />
        </>
      ) : (
        <>
          <h1 className="text-[28px] leading-tight font-normal tracking-[-0.02em]">This link doesn&apos;t work</h1>
          <div className="mt-6">
            <Notice tone="bad">{error}</Notice>
          </div>
        </>
      )}
    </main>
  );
}
