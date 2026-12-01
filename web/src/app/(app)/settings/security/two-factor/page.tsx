import { ArrowLeft, Lock } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { api, getMe, type Me, type TwoFactorStatus } from "@/lib/api";

import { ManageTwoFactor, SetupWizard } from "./TwoFactorClient";

export const metadata = { title: "Two-step verification" };

export default async function TwoFactorPage({ searchParams }: { searchParams: Promise<{ required?: string }> }) {
  const { required } = await searchParams;
  let me: Me;
  let status: TwoFactorStatus;
  try {
    [me, status] = await Promise.all([getMe(), api.twoFactor()]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }

  return (
    <>
      <Link href="/settings/security" className="mb-4 inline-flex items-center gap-2 text-[14px] text-muted hover:text-ink">
        <ArrowLeft size={16} /> Security
      </Link>
      <div className="mb-5">
        <h2 className="text-[20px] font-medium tracking-[-0.01em]">Two-step verification</h2>
        <p className="text-[14px] text-muted">
          After your password, Lanewise also asks for a 6-digit code from an authenticator app on your phone. It
          applies to your account in every workspace.
        </p>
      </div>

      {(required || me.two_factor_setup_required) && !status.enabled && (
        <div className="mb-5 flex items-start gap-3 rounded-2xl bg-warn-bg px-5 py-4 text-[14.5px] text-warn">
          <Lock size={18} className="mt-0.5 shrink-0" />
          <p>
            <span className="font-medium">{me.organization.name} requires two-step verification.</span> Set it up to
            keep using this workspace; the rest of Lanewise unlocks as soon as you&apos;re done.
          </p>
        </div>
      )}

      {status.enabled ? <ManageTwoFactor status={status} /> : <SetupWizard />}
    </>
  );
}
