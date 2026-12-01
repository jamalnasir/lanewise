import { ExternalLink } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { TabLink } from "@/components/ui";
import { api, getMe, type Me, type ReturnPage } from "@/lib/api";
import { canOperate } from "@/lib/roles";

import { ReturnsTable } from "./ReturnsTable";

export const metadata = { title: "Returns" };

const tabs = [
  { key: "requested", label: "To review" },
  { key: "approved", label: "Needs label" },
  { key: "label_created", label: "Label sent" },
  { key: "received", label: "Received" },
  { key: "rejected", label: "Rejected" },
  { key: "all", label: "All" },
] as const;

export default async function ReturnsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const sp = await searchParams;
  const status = tabs.some((t) => t.key === sp.status) ? sp.status! : "requested";

  let me: Me;
  let data: ReturnPage;
  try {
    [me, data] = await Promise.all([
      getMe(),
      api.returns({ status: status === "all" ? undefined : status, limit: 100 }),
    ]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Operations / Returns" title="Returns" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const c = data.counts;
  const counts: Record<string, number> = { ...c, all: c.requested + c.approved + c.label_created + c.received + c.rejected };

  return (
    <>
      <Topbar
        breadcrumb="Operations / Returns"
        title="Returns"
        subtitle="Buyers ask on your return page; you approve, buy the label, and it's emailed to them."
        actions={
          <Link
            href="/return"
            target="_blank"
            className="flex h-11 items-center gap-2 rounded-full border border-line-strong px-5 text-[14.5px] font-medium hover:bg-panel"
          >
            Buyers&apos; return page <ExternalLink size={15} />
          </Link>
        }
      />
      <nav className="mb-5 flex gap-9 border-b border-line" aria-label="Return views">
        {tabs.map((t) => (
          <TabLink
            key={t.key}
            href={t.key === "requested" ? "/returns" : `/returns?status=${t.key}`}
            active={status === t.key}
            count={counts[t.key]}
          >
            {t.label}
          </TabLink>
        ))}
      </nav>
      <ReturnsTable items={data.items} canManage={canOperate(me.role)} />
    </>
  );
}
