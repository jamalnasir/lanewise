"use client";

import clsx from "clsx";
import { ArrowRight, FileSpreadsheet, FileUp, ShieldCheck, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";

import { SheetDialog } from "@/components/customers/SheetDialog";
import { Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";
import type { CustomerImportPreview, CustomerImportResult, CustomerImportTarget } from "@/lib/api";
import { IMPORT_TARGETS } from "@/lib/customers";

import { importCustomersAction, previewImportAction } from "./actions";

const MAX_BYTES = 2 * 1024 * 1024;
const ACCEPT = ".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function Chip({ tone, children }: { tone: "ok" | "neutral" | "warn"; children: ReactNode }) {
  return (
    <span
      className={clsx(
        "num rounded-full px-2 py-0.5 text-[12px] font-medium",
        tone === "ok" ? "bg-ok-bg text-ok" : tone === "warn" ? "bg-warn-bg text-warn" : "bg-panel-2 text-ink-2",
      )}
    >
      {children}
    </span>
  );
}

const DESCRIPTION = "Upload a CSV or Excel (.xlsx) export. Each column is matched to a customer field, and customers you already have are merged, never duplicated.";
const NOTE = (
  <span className="flex items-center gap-1.5">
    <ShieldCheck size={14} /> Existing customers are matched by name
  </span>
);

function ImportFlow({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [preview, setPreview] = useState<CustomerImportPreview | null>(null);
  const [mapping, setMapping] = useState<Record<string, CustomerImportTarget>>({});
  const [result, setResult] = useState<CustomerImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const shell = (body: ReactNode, footer: ReactNode) => (
    <SheetDialog title="Import customers" description={DESCRIPTION} width={640} onClose={onClose} footerNote={NOTE} footer={footer}>
      {body}
    </SheetDialog>
  );

  const pick = (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_BYTES) return setError("Files can be up to 2 MB.");
    setError(null);
    start(async () => {
      const data = await toBase64(f);
      const r = await previewImportAction(f.name, data);
      if (!r.ok) return setError(r.error);
      setFile({ name: f.name, data });
      setPreview(r.preview);
      setMapping(Object.fromEntries(r.preview.columns.map((c) => [c.column, c.target])));
    });
  };

  const remap = (column: string, target: CustomerImportTarget) => {
    const next = { ...mapping, [column]: target };
    setMapping(next);
    if (!file || !preview) return;
    start(async () => {
      // Recount new / existing / needs fix with this mapping; keep the suggestions shown.
      const r = await previewImportAction(file.name, file.data, next);
      if (r.ok) setPreview({ ...r.preview, columns: preview.columns });
    });
  };

  const used = Object.values(mapping).filter((t) => t !== "skip");
  const duplicate = used.find((t, i) => used.indexOf(t) !== i);
  const hasName = used.includes("name");
  const importable = preview ? preview.new + preview.existing : 0;

  const run = () => {
    if (!file) return;
    if (!hasName) return setError("Map one column to Company name.");
    if (duplicate) return setError(`Two columns are mapped to ${IMPORT_TARGETS.find((t) => t.value === duplicate)?.label}.`);
    setError(null);
    start(async () => {
      const r = await importCustomersAction(file.name, file.data, mapping);
      if (!r.ok) return setError(r.error);
      setResult(r.result);
      toast(`Imported ${r.result.created + r.result.merged} customers`, `${r.result.created} new, ${r.result.merged} merged`);
      router.refresh();
    });
  };

  if (result) {
    return shell(
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <Chip tone="ok">{result.created} created</Chip>
          <Chip tone="neutral">{result.merged} merged</Chip>
          <Chip tone="warn">{result.skipped.length} skipped</Chip>
        </div>
        {result.skipped.length > 0 && (
          <ul className="max-h-48 overflow-y-auto rounded-2xl bg-panel px-4 py-3 text-[12px]">
            {result.skipped.map((s) => (
              <li key={s.row} className="py-1">
                <span className="num font-medium">Row {s.row}</span> · {s.reason}
              </li>
            ))}
          </ul>
        )}
      </div>,
      <Button variant="primary" onClick={onClose}>
        Done
      </Button>,
    );
  }

  if (!preview) {
    return shell(
      <div className="space-y-4">
        {error && <Notice tone="bad">{error}</Notice>}
        <label
          className={clsx(
            "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-line-strong bg-panel px-6 py-10 text-center hover:bg-panel-2",
            pending && "pointer-events-none opacity-60",
          )}
        >
          <FileUp size={24} className="text-muted" />
          <span className="text-[13px] font-medium">{pending ? "Reading…" : "Choose a CSV or Excel file"}</span>
          <span className="text-[12px] text-muted">Up to 2 MB and 5,000 rows.</span>
          <input type="file" accept={ACCEPT} className="sr-only" onChange={(e) => pick(e.target.files?.[0])} />
        </label>
      </div>,
      <Button onClick={onClose}>Cancel</Button>,
    );
  }

  return shell(
    <div className="space-y-4">
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="flex items-center gap-3 rounded-2xl bg-panel p-3">
        <span className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-white text-ok">
          <FileSpreadsheet size={18} />
        </span>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-[13px] font-medium">{file?.name}</p>
          <p className="num mt-0.5 text-[12px] text-muted">
            {preview.rows} rows · {preview.columns.length} columns
          </p>
        </div>
        <Button
          size="sm"
          onClick={() => {
            setPreview(null);
            setFile(null);
          }}
        >
          Replace
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <Chip tone="ok">{preview.new} new</Chip>
        <Chip tone="neutral">{preview.existing} already in Lanewise</Chip>
        {preview.needs_fix > 0 && <Chip tone="warn">{preview.needs_fix} need a fix</Chip>}
      </div>
      {preview.problems.length > 0 && (
        <ul className="rounded-2xl bg-warn-bg px-4 py-3 text-[12px] text-warn">
          {preview.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <div className="max-h-[340px] overflow-y-auto rounded-2xl border border-line px-3">
        <table className="w-full text-left text-[13px]">
          <thead className="sticky top-0 bg-white">
            <tr className="eyebrow">
              <th className="py-3 font-medium">Your column</th>
              <th className="w-6" />
              <th className="py-3 font-medium">Maps to</th>
              <th className="py-3 text-right font-medium">Match</th>
            </tr>
          </thead>
          <tbody>
            {preview.columns.map((c) => {
              const target = mapping[c.column] ?? "skip";
              const confident = target === c.target && c.match >= 80;
              return (
                <tr key={c.column} className="border-t border-line">
                  <td className="max-w-[180px] py-2.5 pr-2 leading-tight">
                    <p className="truncate">{c.column}</p>
                    {c.samples[0] && (
                      <p className="mt-0.5 truncate text-[12px] text-muted" title={c.samples.join(", ")}>
                        {c.samples[0]}
                      </p>
                    )}
                  </td>
                  <td className="text-faint">
                    <ArrowRight size={13} />
                  </td>
                  <td className="py-2.5">
                    <select
                      aria-label={`Import ${c.column} as`}
                      value={target}
                      onChange={(e) => remap(c.column, e.target.value as CustomerImportTarget)}
                      className={clsx(
                        "h-10 w-full rounded-[10px] border px-3 text-[13px] outline-none focus:ring-4 focus:ring-brand-100",
                        target === "skip" ? "border-line bg-white text-muted" : confident ? "border-brand-200 bg-brand-50" : "border-[#f3c98b] bg-warn-bg",
                      )}
                    >
                      {IMPORT_TARGETS.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className={clsx("num py-2.5 pl-3 text-right", c.match >= 90 ? "text-ok" : c.match ? "text-warn" : "text-faint")}>
                    {target === c.target && c.match ? `${c.match}%` : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>,
    <>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" onClick={run} disabled={pending || !hasName || !!duplicate}>
        <Upload size={16} /> {pending ? "Importing…" : `Import ${importable} customer${importable === 1 ? "" : "s"}`}
      </Button>
    </>,
  );
}

export function ImportButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Upload size={17} /> Import
      </Button>
      {open && <ImportFlow onClose={() => setOpen(false)} />}
    </>
  );
}
