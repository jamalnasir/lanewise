import { Database, ShieldCheck } from "lucide-react";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Pill } from "@/components/ui";
import { api, getMe, type Company, type Me, type OrgDetail } from "@/lib/api";
import { fmtDateWith } from "@/lib/format";
import { isAdmin, roleLabel } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

import { CompanyEditor } from "./CompanyEditor";
import { LocationsPanel } from "./LocationsPanel";
import { OrgNameForm } from "./OrgNameForm";

export const metadata = { title: "Organization" };

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 border-b border-line py-3 text-[14px] last:border-b-0">
      <span className="text-muted">{k}</span>
      <span className="text-right font-medium">{v}</span>
    </div>
  );
}

export default async function OrganizationPage() {
  const tz = await getTimeZone();
  let org: OrgDetail;
  let company: Company;
  let me: Me;
  try {
    [org, company, me] = await Promise.all([api.org(), api.company(), getMe()]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  const canEdit = isAdmin(me.role);
  const created = fmtDateWith(org.created_at, tz, { month: "long", day: "numeric", year: "numeric" });

  return (
    <>
      <div className="mb-5 flex items-start justify-between">
        <div>
          <h2 className="text-[20px] font-medium tracking-[-0.01em]">Organization</h2>
          <p className="text-[14px] text-muted">Company details shown on documents, invoices and customer messages.</p>
        </div>
        <div className="flex gap-2">
          {company.usdot_number && (
            <Pill tone="ok" icon={<ShieldCheck size={14} />}>
              USDOT {company.usdot_number}
            </Pill>
          )}
          <Pill tone="neutral">Workspace · {org.slug}</Pill>
        </div>
      </div>

      <CompanyEditor
        company={company}
        canEdit={canEdit}
        aside={
          <>
            <section className="rounded-3xl bg-panel p-6">
              <OrgNameForm name={org.name} canEdit={canEdit} />
              <div className="mt-4">
                <Row k="Workspace since" v={created} />
                <Row k="Members" v={org.member_count} />
                <Row k="Pending invitations" v={org.pending_invitations} />
                <Row k="Your role" v={roleLabel(me.role)} />
              </div>
              <p className="mt-4 flex gap-2 text-[13px] leading-relaxed text-muted">
                <Database size={15} className="mt-0.5 shrink-0 text-brand" />
                {org.name}&apos;s data is stored in a database of its own, separate from every other company on Lanewise.
              </p>
            </section>
            <LocationsPanel locations={company.locations} canEdit={canEdit} />
          </>
        }
      />
    </>
  );
}
