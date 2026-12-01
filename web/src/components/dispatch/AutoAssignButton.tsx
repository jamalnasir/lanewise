"use client";

import { useTransition } from "react";

import { toast } from "@/components/shell/Toaster";

import { approveAllAction } from "@/app/(app)/agents/actions";

/** Approves every open "assign driver" suggestion from the Dispatch agent in one go. */
export function AutoAssignButton({ ids }: { ids: string[] }) {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      title="Approve every driver assignment the Dispatch agent is proposing"
      onClick={() => {
        if (!confirm(`Assign drivers to ${ids.length} load${ids.length === 1 ? "" : "s"} as the Dispatch agent proposes?`)) return;
        start(async () => {
          const r = await approveAllAction(ids);
          toast(r.ok ? r.message : "Couldn't assign", r.ok ? undefined : r.error);
        });
      }}
      className="num flex h-10 items-center rounded-full border border-line-strong bg-white px-5 text-[13px] font-medium hover:bg-panel disabled:opacity-50"
    >
      {pending ? "Assigning…" : `Auto-assign ${ids.length}`}
    </button>
  );
}
