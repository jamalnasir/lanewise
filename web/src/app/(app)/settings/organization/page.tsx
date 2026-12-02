import { Building2, Database, ExternalLink, ShieldCheck } from "lucide-react";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DefRow, SettingsCard, SettingsHeader } from "@/components/settings/ui";
import { Pill } from "@/components/ui";
import { SettingsActions } from "@/components/settings/SettingsTopbar";
import { buttonClass } from "@/components/ui";
import { api, getMe, type Company, type Me, type OrgDetail, type ShipmentPage } from "@/lib/api";
import { fmtDateWith } from "@/lib/format";
import { isAdmin, roleLabel } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

import { CompanyEditor } from "./CompanyEditor";
import { OrgNameForm } from "./OrgNameForm";

export const metadata = { title: "Organization" };

export default async function OrganizationPage() {
  const tz = await getTimeZone();
  let org: OrgDetail;
  let company: Company;
  let me: Me;
  let sample: ShipmentPage | null;
  try {
    [org, company, me, sample] = await Promise.all([
      api.org(),
      api.company(),
      getMe(),
      api.shipments({ view: "in_transit", limit: 1 }).catch(() => null),
    ]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  const canEdit = isAdmin(me.role);
  // A real shipment's public ETA page: name, logo and sender as customers see them.
  const previewUrl = sample?.items[0]?.share_url || "";
  const created = fmtDateWith(org.created_at, tz, { month: "long", day: "numeric", year: "numeric" });

  return (
    <>
      {previewUrl && (
        <SettingsActions>
          <a
            href={previewUrl}
            target="_blank"
            rel="noreferrer"
            title={`The public tracking page your customers see, for ${sample?.items[0]?.number}`}
            className={buttonClass("outline", "md", "h-10")}
          >
            <ExternalLink size={16} /> Preview tracking page
          </a>
        </SettingsActions>
      )}
      <SettingsHeader
        title="Organization"
        subtitle="Company details shown on documents, invoices and customer messages."
        badges={
          <>
            {company.usdot_number && (
              <Pill tone="ok" icon={<ShieldCheck size={13} />}>
                USDOT {company.usdot_number}
              </Pill>
            )}
            <Pill tone="neutral" icon={<Building2 size={13} />}>
              Workspace · {org.slug}
            </Pill>
          </>
        }
      />

      <CompanyEditor
        company={company}
        canEdit={canEdit}
        nameRow={<OrgNameForm name={org.name} canEdit={canEdit} />}
        aside={
          <SettingsCard title="Workspace" subtitle="Who is in it and where its data lives">
            <div>
              <DefRow label="Workspace since">{created}</DefRow>
              <DefRow label="Members">{org.member_count}</DefRow>
              <DefRow label="Pending invitations">{org.pending_invitations}</DefRow>
              <DefRow label="Your role">{roleLabel(me.role)}</DefRow>
            </div>
            <p className="flex gap-2 border-t border-line pt-3 text-[12px] leading-relaxed text-muted">
              <Database size={14} className="mt-0.5 shrink-0 text-brand" />
              {org.name}&apos;s data is stored in a database of its own, separate from every other company on Lanewise.
            </p>
          </SettingsCard>
        }
      />
    </>
  );
}
