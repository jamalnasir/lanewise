"use client";

import clsx from "clsx";
import { AlertTriangle, Check, CheckCircle2, Clock3, Download, FileText, Image as ImageIcon, Trash2, Upload, X, XCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent, type ReactNode } from "react";

import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Avatar, Button, type Tone } from "@/components/ui";
import type { DocumentItem } from "@/lib/api";
import { DOC_KINDS } from "@/lib/documents";
import { fmtDateWith } from "@/lib/format";

import { deleteDocumentAction, setDocumentStatusAction, uploadDocumentAction } from "@/app/(app)/documents/actions";

import { Dialog, Field } from "./DriverForm";


const TONE_PILL: Partial<Record<Tone, string>> = {
  ok: "bg-ok-bg text-ok",
  warn: "bg-warn-bg text-warn",
  bad: "bg-bad-bg text-bad",
  neutral: "bg-panel-2 text-ink-2",
  brand: "bg-brand-50 text-brand",
};

const STATUS: Record<string, { label: string; tone: Tone }> = {
  verified: { label: "Verified", tone: "ok" },
  needs_review: { label: "Needs review", tone: "warn" },
  rejected: { label: "Rejected", tone: "bad" },
  requested: { label: "Missing", tone: "bad" },
};

export function UploadButton({
  link,
  kinds = Object.keys(DOC_KINDS).filter((k) => !["shipping_label", "commercial_invoice"].includes(k)),
  defaultKind = "other",
  size,
  fulfils,
}: {
  link?: { shipment_id?: string; driver_id?: string; vehicle_id?: string };
  kinds?: string[];
  defaultKind?: string;
  size?: "sm";
  /** A requested (missing) document this upload completes. */
  fulfils?: { id: string; filename: string };
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    for (const [k, v] of Object.entries(link ?? {})) if (v) form.set(k, v);
    if (fulfils) form.set("fulfils_id", fulfils.id);
    setError(null);
    start(async () => {
      const r = await uploadDocumentAction(form);
      if (!r.ok) return setError(r.error);
      toast("Document uploaded", "It's marked for review.");
      setOpen(false);
    });
  };
  return (
    <>
      <Button variant={size ? "outline" : "primary"} size={size} onClick={() => setOpen(true)}>
        <Upload size={size ? 14 : 17} /> Upload
      </Button>
      {open && (
        <Dialog title={fulfils ? `Upload ${fulfils.filename}` : "Upload a document"} onClose={() => setOpen(false)}>
          <form onSubmit={submit} className="space-y-4">
            {error && <Notice tone="bad">{error}</Notice>}
            <Field label="File (PDF or photo, up to 10 MB)">
              <input name="file" type="file" required accept="application/pdf,image/jpeg,image/png,image/webp,image/heic" className="block w-full text-[13px]" />
            </Field>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Type">
                <select name="kind" defaultValue={defaultKind} className={inputClass}>
                  {kinds.map((k) => (
                    <option key={k} value={k}>
                      {DOC_KINDS[k]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Expires (optional)">
                <input name="expires_on" type="date" className={inputClass} />
              </Field>
            </div>
            <Field label="Notes">
              <input name="notes" maxLength={500} className={inputClass} />
            </Field>
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={pending}>
                {pending ? "Uploading…" : "Upload"}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}

function RowActions({ d, canManage }: { d: DocumentItem; canManage: boolean }) {
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, done: string) =>
    start(async () => {
      const r = await fn();
      toast(r.ok ? done : "Couldn't do that", r.ok ? undefined : r.error);
    });
  if (d.status === "requested") {
    return (
      <span className="flex items-center justify-end gap-1">
        {canManage && <UploadButton size="sm" defaultKind={d.kind} fulfils={{ id: d.id, filename: d.filename }} />}
        {canManage && (
          <button
            onClick={() => confirm(`Cancel the request for ${d.filename}?`) && run(() => deleteDocumentAction(d.id), "Request cancelled")}
            className="rounded-full p-1.5 text-muted hover:bg-panel hover:text-bad"
            title="Cancel the request"
            aria-label={`Cancel the request for ${d.filename}`}
          >
            <Trash2 size={15} />
          </button>
        )}
      </span>
    );
  }
  return (
    <span className={clsx("flex items-center justify-end gap-1", pending && "opacity-50")}>
      {canManage && d.source === "upload" && d.status === "needs_review" && (
        <>
          <button onClick={() => run(() => setDocumentStatusAction(d.id, "verified"), "Marked verified")} className="rounded-full p-1.5 text-ok hover:bg-panel" title="Mark verified" aria-label={`Verify ${d.filename}`}>
            <Check size={16} />
          </button>
          <button onClick={() => run(() => setDocumentStatusAction(d.id, "rejected"), "Marked rejected")} className="rounded-full p-1.5 text-bad hover:bg-panel" title="Reject" aria-label={`Reject ${d.filename}`}>
            <X size={16} />
          </button>
        </>
      )}
      <a href={`${d.download_path}?download=1`} className="rounded-full p-1.5 text-ink-2 hover:bg-panel" title="Download" aria-label={`Download ${d.filename}`}>
        <Download size={16} />
      </a>
      {canManage && d.source === "upload" && (
        <button
          onClick={() => confirm(`Delete ${d.filename}?`) && run(() => deleteDocumentAction(d.id), "Document deleted")}
          className="rounded-full p-1.5 text-muted hover:bg-panel hover:text-bad"
          title="Delete"
          aria-label={`Delete ${d.filename}`}
        >
          <Trash2 size={15} />
        </button>
      )}
    </span>
  );
}

const STATUS_ICON: Record<string, ReactNode> = {
  verified: <CheckCircle2 size={12} />,
  needs_review: <AlertTriangle size={12} />,
  rejected: <XCircle size={12} />,
  requested: <XCircle size={12} />,
};

function kindOf(d: DocumentItem) {
  const ext = d.filename.includes(".") ? d.filename.split(".").pop()!.toUpperCase() : "";
  return d.content_type === "application/pdf" ? "PDF" : ext || (d.content_type.startsWith("image/") ? "Image" : "File");
}

export function DocumentsTable({
  items,
  canManage,
  compact,
  footer,
  empty = "No documents yet.",
}: {
  items: DocumentItem[];
  canManage: boolean;
  compact?: boolean;
  /** Rendered under the rows inside the frame, e.g. a pager. */
  footer?: ReactNode;
  empty?: string;
}) {
  const tz = useTimeZone();
  const router = useRouter();
  if (items.length === 0 && !footer) return <p className="rounded-2xl bg-white px-5 py-8 text-center text-[13px] text-muted">{empty}</p>;
  const th = "h-10 px-2 text-left text-[11px] font-medium tracking-[0.06em] text-faint uppercase first:pl-4 last:pr-4";
  const td = "px-2 py-2.5 align-middle first:pl-4 last:pr-4";
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-white">
      <div className="overflow-x-auto">
        <table className={clsx("w-full border-collapse text-left text-[13px]", !compact && "min-w-[980px]")}>
          <thead>
            <tr className="border-b border-line bg-panel">
              <th className={th}>File</th>
              <th className={th}>Type</th>
              {!compact && <th className={th}>Linked to</th>}
              {!compact && <th className={th}>Uploaded by</th>}
              <th className={th}>Date</th>
              <th className={th}>Status</th>
              <th className={th} />
            </tr>
          </thead>
          <tbody>
            {items.map((d) => {
              const st = STATUS[d.status] ?? { label: d.status, tone: "neutral" as Tone };
              const isImage = d.content_type.startsWith("image/");
              const missing = d.status === "requested";
              // Like the reference, a row opens what the document belongs to (its shipment first);
              // the file name itself still opens the file.
              const owner = d.shipment_id ? `/shipments/${d.shipment_id}` : d.driver_id ? `/drivers/${d.driver_id}` : d.vehicle_id ? `/vehicles/${d.vehicle_id}` : null;
              const go = !compact && owner ? owner : null;
              const tone: Tone = d.expiring ? "warn" : st.tone;
              return (
                <tr
                  key={d.id}
                  className={clsx("border-b border-line transition-colors last:border-b-0 hover:bg-panel", !compact && "h-15", go && "cursor-pointer")}
                  onClick={
                    go
                      ? (e) => {
                          if ((e.target as HTMLElement).closest("a,button,input,select,label,dialog,[role=dialog]")) return;
                          if (e.metaKey || e.ctrlKey) window.open(go, "_blank");
                          else router.push(go);
                        }
                      : undefined
                  }
                >
                  <td className={td}>
                    {missing ? (
                      <span className="flex items-center gap-3">
                        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-panel-2 text-faint">
                          <FileText size={14} />
                        </span>
                        <span className="min-w-0 leading-tight">
                          <span className="block max-w-[320px] truncate text-muted">{d.filename}</span>
                          <span className="block max-w-[320px] truncate text-[12px] text-bad">{d.notes || "Not uploaded yet"}</span>
                        </span>
                      </span>
                    ) : (
                    <a href={d.download_path} target="_blank" rel="noreferrer" className="group flex items-center gap-3">
                      <span className={clsx("flex size-7 shrink-0 items-center justify-center rounded-lg", isImage ? "bg-brand-50 text-brand" : "bg-bad-bg text-bad")}>
                        {isImage ? <ImageIcon size={14} /> : <FileText size={14} />}
                      </span>
                      <span className="min-w-0 leading-tight">
                        <span className="block max-w-[320px] truncate group-hover:text-brand">{d.filename}</span>
                        <span className="block max-w-[360px] truncate text-[12px] text-muted">
                          {kindOf(d)}
                          {d.size_bytes ? ` · ${d.size_bytes >= 1024 * 1024 ? `${(d.size_bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(d.size_bytes / 1024))} KB`}` : d.source !== "upload" ? " · generated by Lanewise" : ""}
                          {d.expires_on && (
                            <span className={d.expiring ? "text-warn" : undefined}>
                              {` · expires ${fmtDateWith(d.expires_on, "UTC", { month: "short", day: "numeric", year: "numeric" })}`}
                            </span>
                          )}
                          {d.notes && <span className={d.status === "needs_review" ? "text-brand" : undefined}>{` · ${d.notes}`}</span>}
                        </span>
                      </span>
                    </a>
                    )}
                  </td>
                  <td className={clsx(td, "text-ink-2")}>{DOC_KINDS[d.kind] ?? d.kind}</td>
                  {!compact && (
                    <td className={td}>
                      <span className="flex flex-col leading-tight">
                        {d.shipment_number && (
                          <a href={`/shipments/${d.shipment_id}`} className="num text-brand hover:underline">
                            {d.shipment_number}
                          </a>
                        )}
                        {d.driver_name && (
                          <a href={`/drivers/${d.driver_id}`} className={clsx("hover:text-brand", d.shipment_number && "text-[12px] text-muted")}>
                            {d.driver_name}
                          </a>
                        )}
                        {d.vehicle_code && (
                          <a href={`/vehicles/${d.vehicle_id}`} className={clsx("hover:text-brand", (d.shipment_number || d.driver_name) && "text-[12px] text-muted")}>
                            {d.vehicle_code}
                          </a>
                        )}
                        {!d.shipment_number && !d.driver_name && !d.vehicle_code && <span className="text-muted">—</span>}
                      </span>
                    </td>
                  )}
                  {!compact && (
                    <td className={td}>
                      {missing ? (
                        <span className="text-muted">Not uploaded yet</span>
                      ) : d.uploaded_by ? (
                        <span className="flex items-center gap-2">
                          <Avatar name={d.uploaded_by} size={24} />
                          <span className="truncate">{d.uploaded_by}</span>
                        </span>
                      ) : (
                        <span className="text-muted">Lanewise</span>
                      )}
                    </td>
                  )}
                  <td className={td}>
                    <span className="block leading-tight">
                      <span className="block">{fmtDateWith(d.created_at, tz, { month: "short", day: "numeric", year: "numeric" })}</span>
                      <span className="text-[12px] text-muted">{fmtDateWith(d.created_at, tz, { hour: "numeric", minute: "2-digit" })}</span>
                    </span>
                  </td>
                  <td className={td}>
                    <span className={clsx("inline-flex h-[22px] items-center gap-1.5 rounded-full px-2 text-[12px] font-medium whitespace-nowrap", TONE_PILL[tone])}>
                      {d.expiring ? <Clock3 size={12} /> : STATUS_ICON[d.status]}
                      {d.expiring ? "Expiring" : st.label}
                    </span>
                  </td>
                  <td className={td}>
                    <RowActions d={d} canManage={canManage} />
                  </td>
                </tr>
              );
            })}
            {items.length === 0 && (
              <tr>
                <td colSpan={compact ? 5 : 7} className="py-12 text-center text-muted">
                  {empty}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {footer}
    </div>
  );
}
