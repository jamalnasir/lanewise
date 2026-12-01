import { Database, KeyRound, ShieldCheck, Users } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { CompanyMark, Eyebrow, Pill } from "@/components/ui";
import { api, getMe, type Me, type OrgDetail } from "@/lib/api";
import { fmtDateWith } from "@/lib/format";
import { isAdmin, roleLabel } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

import { OrgNameForm } from "./OrgNameForm";

export const metadata = { title: "Organization" };

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 border-b border-line py-3.5 text-[14.5px] last:border-b-0">
      <span className="text-muted">{k}</span>
      <span className="text-right font-medium">{v}</span>
    </div>
  );
}

export default async function OrganizationPage() {
  const tz = await getTimeZone();
  let org: OrgDetail;
  let me: Me;
  try {
    [org, me] = await Promise.all([api.org(), getMe()]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  const created = fmtDateWith(org.created_at, tz, { month: "long", day: "numeric", year: "numeric" });

  return (
    <>
      <div className="mb-5 flex items-start justify-between">
        <div>
          <h2 className="text-[20px] font-medium tracking-[-0.01em]">Organization</h2>
          <p className="text-[14px] text-muted">Company details shown to your team and on customer messages.</p>
        </div>
        <div className="flex gap-2">
          <Pill tone="ok" icon={<ShieldCheck size={14} />}>
            Dedicated database
          </Pill>
          <Pill tone="neutral">Workspace · {org.slug}</Pill>
        </div>
      </div>

      <div className="grid grid-cols-[1fr_380px] gap-5">
        <section className="rounded-3xl bg-panel p-6">
          <div className="flex items-center gap-4 rounded-2xl bg-white p-4 shadow-card">
            <CompanyMark name={org.name} size={52} />
            <div className="flex-1">
              <p className="text-[17px] font-medium">{org.name}</p>
              <p className="text-[13.5px] text-muted">Workspace since {created}</p>
            </div>
          </div>
          <div className="mt-5">
            <OrgNameForm name={org.name} canEdit={isAdmin(me.role)} />
          </div>
          <div className="mt-5">
            <Row k="Workspace address" v={<span className="font-mono text-[13.5px]">{org.slug}</span>} />
            <Row k="Members" v={org.member_count} />
            <Row k="Pending invitations" v={org.pending_invitations} />
            <Row k="Your role" v={roleLabel(me.role)} />
          </div>
        </section>

        <div className="space-y-5">
          <section className="rounded-3xl bg-panel p-6">
            <div className="flex items-center gap-2.5">
              <Database size={18} className="text-brand" />
              <p className="text-[16px] font-medium">Data isolation</p>
            </div>
            <p className="mt-2 text-[14px] leading-relaxed text-ink-2">
              {org.name}&apos;s shipments, customers and messages are stored in a database of their own, separate
              from every other company on Lanewise. Sign-in accounts are kept in a shared directory so one person
              can belong to several workspaces.
            </p>
          </section>
          <section className="rounded-3xl bg-panel p-6">
            <Eyebrow>Next steps</Eyebrow>
            <div className="mt-3 space-y-2">
              <Link href="/settings/team" className="flex items-center gap-3 rounded-xl bg-white px-4 py-3 text-[14.5px] hover:shadow-card">
                <Users size={17} className="text-brand" /> Invite your team
              </Link>
              <Link href="/settings/security" className="flex items-center gap-3 rounded-xl bg-white px-4 py-3 text-[14.5px] hover:shadow-card">
                <KeyRound size={17} className="text-brand" /> Review devices and sign-in activity
              </Link>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
