"use client";

import clsx from "clsx";
import { Check, Download, FileText, Image as ImageIcon, Trash2, Upload, X } from "lucide-react";
import { useState, useTransition, type FormEvent } from "react";

import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Button, Pill, type Tone } from "@/components/ui";
import type { DocumentItem } from "@/lib/api";
import { DOC_KINDS } from "@/lib/documents";
import { fmtDateWith } from "@/lib/format";

import { deleteDocumentAction, setDocumentStatusAction, uploadDocumentAction } from "@/app/(app)/documents/actions";

import { Dialog, Field } from "./DriverForm";


const STATUS: Record<string, { label: string; tone: Tone }> = {
  verified: { label: "Verified", tone: "ok" },
  needs_review: { label: "Needs review", tone: "warn" },
  rejected: { label: "Rejected", tone: "bad" },
};

export function UploadButton({
  link,
  kinds = Object.keys(DOC_KINDS).filter((k) => !["shipping_label", "commercial_invoice"].includes(k)),
  defaultKind = "other",
  size,
}: {
  link?: { shipment_id?: string; driver_id?: string; vehicle_id?: string };
  kinds?: string[];
  defaultKind?: string;
  size?: "sm";
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    for (const [k, v] of Object.entries(link ?? {})) if (v) form.set(k, v);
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
        <Dialog title="Upload a document" onClose={() => setOpen(false)}>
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

export function DocumentsTable({ items, canManage, compact }: { items: DocumentItem[]; canManage: boolean; compact?: boolean }) {
  const tz = useTimeZone();
  if (items.length === 0) return <p className="rounded-2xl bg-panel px-5 py-8 text-center text-[13px] text-muted">No documents yet.</p>;
  return (
    <div className="overflow-hidden rounded-2xl bg-white shadow-card">
      <table className="w-full text-left text-[13px]">
        <thead>
          <tr className="eyebrow border-b border-line">
            <th className="py-3 pl-4 font-medium">File</th>
            <th className="py-3 pr-3 font-medium">Type</th>
            {!compact && <th className="py-3 pr-3 font-medium">Linked to</th>}
            {!compact && <th className="py-3 pr-3 font-medium">Added by</th>}
            <th className="py-3 pr-3 font-medium">Date</th>
            <th className="py-3 pr-3 font-medium">Status</th>
            <th className="py-3 pr-4" />
          </tr>
        </thead>
        <tbody>
          {items.map((d) => {
            const st = STATUS[d.status] ?? { label: d.status, tone: "neutral" as Tone };
            const isImage = d.content_type.startsWith("image/");
            return (
              <tr key={d.id} className="border-b border-line last:border-0">
                <td className="py-3 pl-4">
                  <a href={d.download_path} target="_blank" rel="noreferrer" className="flex items-center gap-2.5 hover:text-brand">
                    {isImage ? <ImageIcon size={17} className="shrink-0 text-brand" /> : <FileText size={17} className="shrink-0 text-bad" />}
                    <span className="leading-tight">
                      <span className="block max-w-[280px] truncate font-medium">{d.filename}</span>
                      <span className="text-[11.5px] text-muted">
                        {d.size_bytes ? `${Math.max(1, Math.round(d.size_bytes / 1024))} KB` : "Generated"}
                        {d.expires_on && ` · expires ${fmtDateWith(d.expires_on, "UTC", { month: "short", day: "numeric", year: "numeric" })}`}
                      </span>
                    </span>
                  </a>
                </td>
                <td className="py-3 pr-3 text-ink-2">{DOC_KINDS[d.kind] ?? d.kind}</td>
                {!compact && (
                  <td className="py-3 pr-3 text-[12.5px]">
                    {d.shipment_number && (
                      <a href={`/shipments/${d.shipment_id}`} className="block font-mono text-brand hover:underline">
                        {d.shipment_number}
                      </a>
                    )}
                    {d.driver_name && (
                      <a href={`/drivers/${d.driver_id}`} className="block hover:text-brand">
                        {d.driver_name}
                      </a>
                    )}
                    {d.vehicle_code && (
                      <a href={`/vehicles/${d.vehicle_id}`} className="block hover:text-brand">
                        {d.vehicle_code}
                      </a>
                    )}
                    {!d.shipment_number && !d.driver_name && !d.vehicle_code && <span className="text-muted">—</span>}
                  </td>
                )}
                {!compact && <td className="py-3 pr-3 text-[12.5px] text-ink-2">{d.uploaded_by || "—"}</td>}
                <td className="py-3 pr-3 text-[12.5px] text-muted">{fmtDateWith(d.created_at, tz, { month: "short", day: "numeric" })}</td>
                <td className="py-3 pr-3">
                  {d.expiring ? <Pill tone="warn">Expiring</Pill> : <Pill tone={st.tone}>{st.label}</Pill>}
                </td>
                <td className="py-3 pr-4">
                  <RowActions d={d} canManage={canManage} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
