import Link from "next/link";

import { ResetForm } from "./ResetForm";

export const metadata = { title: "Choose a new password" };

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  if (!token) {
    return (
      <>
        <h1 className="text-[28px] leading-tight font-normal tracking-[-0.03em]">This link is incomplete</h1>
        <p className="mt-2 text-[14px] text-muted">Open the link from your email again, or request a new one.</p>
        <Link href="/forgot-password" className="mt-6 text-[13px] font-medium text-brand hover:underline">
          Request a new link
        </Link>
      </>
    );
  }
  return <ResetForm token={token} />;
}
