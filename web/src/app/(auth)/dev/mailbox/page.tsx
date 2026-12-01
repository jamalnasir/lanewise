import { Inbox } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { authApi } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Dev mailbox" };

/** Local development only: emails the API would have sent (password resets, invitations). */
export default async function DevMailboxPage() {
  const tz = await getTimeZone();
  if (process.env.NODE_ENV === "production") notFound();
  const messages = await authApi.devMailbox().catch(() => null);

  return (
    <>
      <p className="eyebrow">Local development</p>
      <h1 className="mt-2 text-[32px] leading-tight font-normal tracking-[-0.03em]">Dev mailbox</h1>
      <p className="mt-2 text-[14.5px] text-muted">
        Emails stay here instead of being sent. Production uses Amazon SES.
      </p>
      <div className="mt-6 space-y-3">
        {messages === null && <p className="text-[14px] text-bad">The API isn&apos;t running in local mode.</p>}
        {messages?.length === 0 && (
          <p className="flex items-center gap-2 rounded-xl bg-panel px-4 py-6 text-[14px] text-muted">
            <Inbox size={18} /> No emails yet.
          </p>
        )}
        {messages?.map((m, i) => (
          <article key={i} className="rounded-2xl bg-panel p-4">
            <p className="text-[13px] text-muted">
              To <span className="font-medium text-ink-2">{m.to}</span> ·{" "}
              {fmtTime(m.sent_at, tz)}
            </p>
            <p className="mt-1 text-[15px] font-medium">{m.subject}</p>
            {m.link && (
              <Link href={new URL(m.link).pathname + new URL(m.link).search} className="mt-2 inline-block text-[14px] font-medium text-brand hover:underline">
                Open link →
              </Link>
            )}
          </article>
        ))}
      </div>
    </>
  );
}
