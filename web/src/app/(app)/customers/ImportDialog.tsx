"use client";

import clsx from "clsx";
import { FileUp, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Dialog } from "@/components/fleet/DriverForm";
import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";
import type { CustomerImportPreview, CustomerImportResult, CustomerImportTarget } from "@/lib/api";
import { IMPORT_TARGETS } from "@/lib/customers";

import { importCustomersAction, previewImportAction } from "./actions";

const MAX_BYTES = 2 * 1024 * 1024;

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "warn" }) {
  return (
    <div className="flex-1 rounded-2xl bg-panel px-4 py-3">
      <p className="text-[12.5px] text-muted">{label}</p>
      <p className={clsx("num text-[24px] leading-tight", tone === "warn" && value > 0 && "text-warn")}>{value}</p>
    </div>
  );
}

function ImportFlow({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [preview, setPreview] = useState<CustomerImportPreview | null>(null);
  const [mapping, setMapping] = useState<Record<string, CustomerImportTarget>>({});
  const [result, setResult] = useState<CustomerImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const pick = (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_BYTES) return setError("CSV files can be up to 2 MB.");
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
    return (
      <div className="space-y-4">
        <div className="flex gap-3">
          <Stat label="Created" value={result.created} />
          <Stat label="Merged" value={result.merged} />
          <Stat label="Skipped" value={result.skipped.length} tone="warn" />
        </div>
        {result.skipped.length > 0 && (
          <ul className="max-h-48 overflow-y-auto rounded-2xl bg-panel px-4 py-3 text-[13.5px]">
            {result.skipped.map((s) => (
              <li key={s.row} className="py-1">
                <span className="num font-medium">Row {s.row}</span> · {s.reason}
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end">
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {error && <Notice tone="bad">{error}</Notice>}
      {!preview ? (
        <label
          className={clsx(
            "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-line-strong bg-panel px-6 py-10 text-center hover:bg-panel-2",
            pending && "pointer-events-none opacity-60",
          )}
        >
          <FileUp size={26} className="text-muted" />
          <span className="font-medium">{pending ? "Reading…" : "Choose a CSV file"}</span>
          <span className="text-[13px] text-muted">Up to 2 MB and 5,000 rows. Existing customers are matched by name and merged, never duplicated.</span>
          <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => pick(e.target.files?.[0])} />
        </label>
      ) : (
        <>
          <p className="text-[14px] text-muted">
            <span className="font-medium text-ink">{file?.name}</span> · {preview.rows} rows. Check where each column goes.
          </p>
          <div className="flex gap-3">
            <Stat label="New" value={preview.new} />
            <Stat label="Existing (merged)" value={preview.existing} />
            <Stat label="Needs fix (skipped)" value={preview.needs_fix} tone="warn" />
          </div>
          {preview.problems.length > 0 && (
            <ul className="rounded-2xl bg-warn-bg px-4 py-3 text-[13px] text-warn">
              {preview.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          <div className="max-h-[340px] overflow-y-auto rounded-2xl border border-line">
            <table className="w-full text-left text-[14px]">
              <thead className="sticky top-0 bg-white">
                <tr className="eyebrow">
                  <th className="px-4 py-3 font-medium">CSV column</th>
                  <th className="py-3 font-medium">Sample</th>
                  <th className="py-3 font-medium">Import as</th>
                  <th className="px-4 py-3 text-right font-medium">Match</th>
                </tr>
              </thead>
              <tbody>
                {preview.columns.map((c) => (
                  <tr key={c.column} className="border-t border-line">
                    <td className="px-4 py-2.5 font-medium">{c.column}</td>
                    <td className="max-w-[160px] truncate py-2.5 text-muted" title={c.samples.join(", ")}>
                      {c.samples[0] ?? "—"}
                    </td>
                    <td className="py-2.5">
                      <select
                        aria-label={`Import ${c.column} as`}
                        value={mapping[c.column] ?? "skip"}
                        onChange={(e) => remap(c.column, e.target.value as CustomerImportTarget)}
                        className={clsx(inputClass, "h-10 text-[14px]")}
                      >
                        {IMPORT_TARGETS.map((t) => (
                          <option key={t.value} value={t.value}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className={clsx("num px-4 py-2.5 text-right", c.match >= 90 ? "text-ok" : c.match ? "text-warn" : "text-faint")}>
                      {mapping[c.column] === c.target && c.match ? `${c.match}%` : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button
              onClick={() => {
                setPreview(null);
                setFile(null);
              }}
            >
              Choose another file
            </Button>
            <Button variant="primary" onClick={run} disabled={pending || !hasName || !!duplicate}>
              <Upload size={16} /> {pending ? "Importing…" : `Import ${importable} customer${importable === 1 ? "" : "s"}`}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

export function ImportButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Upload size={17} /> Import
      </Button>
      {open && (
        <Dialog title="Import customers" wide onClose={() => setOpen(false)}>
          <ImportFlow onClose={() => setOpen(false)} />
        </Dialog>
      )}
    </>
  );
}
