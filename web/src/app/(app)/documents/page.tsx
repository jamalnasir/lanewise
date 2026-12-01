import clsx from "clsx";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DocumentsTable, UploadButton } from "@/components/fleet/Documents";
import { Topbar } from "@/components/shell/Topbar";
import { api, getMe, type DocumentsPage, type Me } from "@/lib/api";
import { DOC_KINDS } from "@/lib/documents";
import { canOperate } from "@/lib/roles";

export const metadata = { title: "Documents" };

const CARDS = ["bill_of_lading", "proof_of_delivery", "shipping_label", "invoice", "rate_confirmation", "driver_document"];

export default async function DocumentsRoute({ searchParams }: { searchParams: Promise<{ kind?: string }> }) {
  const sp = await searchParams;
  let data: DocumentsPage;
  let all: DocumentsPage;
  let me: Me;
  try {
    [data, all, me] = await Promise.all([api.documents({ kind: sp.kind }), sp.kind ? api.documents() : Promise.resolve(null as unknown as DocumentsPage), getMe()]);
    all = all ?? data;
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Intelligence / Documents" title="Documents" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const counts = all.counts as Record<string, number>;
  return (
    <>
      <Topbar
        breadcrumb="Intelligence / Documents"
        title="Documents"
        subtitle="Uploaded paperwork, plus the labels and commercial invoices Lanewise generated."
        actions={canOperate(me.role) ? <UploadButton /> : undefined}
      />

      <div className="mb-6 grid grid-cols-6 gap-3">
        {CARDS.map((k) => (
          <Link
            key={k}
            href={sp.kind === k ? "/documents" : `/documents?kind=${k}`}
            className={clsx("rounded-2xl p-4 transition hover:-translate-y-px", sp.kind === k ? "bg-ink text-white" : "bg-panel hover:shadow-card")}
          >
            <p className={clsx("text-[12px]", sp.kind === k ? "text-white/70" : "text-muted")}>{DOC_KINDS[k]}</p>
            <p className="num mt-1 text-[22px] tracking-[-0.02em]">{counts[k] ?? 0}</p>
          </Link>
        ))}
      </div>

      {(all.needs_review > 0 || all.expiring > 0) && (
        <p className="mb-5 rounded-2xl bg-warn-bg px-5 py-3 text-[13px] text-warn">
          {all.needs_review > 0 && `${all.needs_review} uploaded document${all.needs_review === 1 ? "" : "s"} to review`}
          {all.needs_review > 0 && all.expiring > 0 && " · "}
          {all.expiring > 0 && `${all.expiring} expiring within 30 days`}
        </p>
      )}

      <div className="mb-3 flex items-center justify-between">
        <p className="text-[14px] text-muted">
          {sp.kind ? `${DOC_KINDS[sp.kind] ?? sp.kind} · ` : ""}
          {data.items.length} document{data.items.length === 1 ? "" : "s"}
        </p>
        {sp.kind && (
          <Link href="/documents" className="text-[13px] font-medium text-brand hover:underline">
            Show all
          </Link>
        )}
      </div>
      <DocumentsTable items={data.items} canManage={canOperate(me.role)} />
    </>
  );
}
