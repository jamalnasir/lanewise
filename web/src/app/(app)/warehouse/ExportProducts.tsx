import { ChevronDown, Download, FileSpreadsheet, FileText } from "lucide-react";

const FORMATS = [
  ["xlsx", FileSpreadsheet, "Excel workbook", "Edit it and import it again"],
  ["csv", FileText, "CSV", "Plain data for other tools"],
] as const;

/** Downloads the stock list with the page's filters. Stock columns are read-only: the import skips them. */
export function ExportProductsMenu({ customer, q, low }: { customer?: string; q?: string; low?: boolean }) {
  const qs = new URLSearchParams();
  if (customer) qs.set("customer", customer);
  if (q) qs.set("q", q);
  if (low) qs.set("low", "1");
  return (
    <details className="group relative">
      <summary className="flex h-10 cursor-pointer list-none items-center gap-2 rounded-full border border-line-strong bg-white px-4 text-[13px] font-medium select-none hover:bg-panel [&::-webkit-details-marker]:hidden">
        <Download size={16} /> Export
        <ChevronDown size={14} className="text-muted transition group-open:rotate-180" />
      </summary>
      <div className="absolute top-12 right-0 z-30 w-[260px] rounded-2xl border border-line bg-white p-1.5 shadow-pop">
        {FORMATS.map(([format, Icon, label, hint]) => (
          <a
            key={format}
            href={`/api/products/export?${new URLSearchParams([...qs, ["format", format]])}`}
            download
            className="flex items-start gap-3 rounded-xl px-3 py-2.5 hover:bg-panel"
          >
            <Icon size={16} className="mt-0.5 shrink-0 text-brand" />
            <span className="min-w-0">
              <span className="block text-[13px] font-medium">{label}</span>
              <span className="block text-[12px] text-muted">{hint}</span>
            </span>
          </a>
        ))}
        <p className="border-t border-line px-3 pt-2 pb-1.5 text-[11.5px] text-muted">
          {customer || q || low ? "Products matching this page's filters." : "Every active product."} Stock columns are read-only.
        </p>
      </div>
    </details>
  );
}
