import Link from "next/link";

import { ApiError, authApi, type InvitePreview } from "@/lib/api";

import { AcceptInviteForm } from "./AcceptInviteForm";

export const metadata = { title: "Join your team" };

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let invite: InvitePreview | null = null;
  let problem = "";
  try {
    invite = await authApi.previewInvite(token);
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    problem = e.status === 0 ? "We can't reach Lanewise right now. Try again shortly." : e.message;
  }

  if (!invite) {
    return (
      <>
        <h1 className="text-[32px] leading-tight font-normal tracking-[-0.03em]">This invitation can&apos;t be used</h1>
        <p className="mt-2 text-[15px] text-muted">{problem}</p>
        <Link href="/login" className="mt-6 text-[14px] font-medium text-brand hover:underline">
          Go to sign in
        </Link>
      </>
    );
  }
  return <AcceptInviteForm token={token} invite={invite} />;
}
