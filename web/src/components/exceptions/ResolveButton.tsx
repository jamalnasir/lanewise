"use client";

import { useTransition } from "react";

import { toast } from "@/components/shell/Toaster";

import { resolveReportedAction } from "@/app/(app)/exceptions/actions";

/** Closes an exception someone logged by hand. */
export function ResolveButton({ id, label }: { id: string; label: string }) {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await resolveReportedAction(id);
          toast(r.ok ? `${label} resolved` : "Couldn't resolve it", r.ok ? undefined : r.error);
        })
      }
      className="font-medium text-brand hover:underline disabled:opacity-50"
    >
      {pending ? "Resolving…" : "Mark resolved"}
    </button>
  );
}
