"use client";

import { Building2 } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

/** Filters the shipments list to one customer (kept in the URL as ?customer_id=). */
export function CustomerFilter({ customers }: { customers: { id: string; name: string }[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const value = params.get("customer_id") ?? "";
  return (
    <label className="flex h-10 items-center gap-2 rounded-full bg-panel pr-2 pl-4 text-[14px]">
      <Building2 size={15} className="text-muted" />
      <span className="text-faint">Customer</span>
      <select
        value={value}
        onChange={(e) => {
          const next = new URLSearchParams(params);
          if (e.target.value) next.set("customer_id", e.target.value);
          else next.delete("customer_id");
          next.delete("page");
          router.push(`${pathname}${next.size ? `?${next}` : ""}`);
        }}
        className="cursor-pointer bg-transparent pr-1 font-medium outline-none"
        aria-label="Filter by customer"
      >
        <option value="">All</option>
        {customers.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </label>
  );
}
