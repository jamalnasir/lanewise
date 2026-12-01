"use client";

import { RefreshCw } from "lucide-react";
import { useTransition } from "react";

import { runAgentsAction } from "@/app/(app)/agents/actions";
import { toast } from "@/components/shell/Toaster";

/** Small round "run the agents now" button for the Operations brief header. */
export function RunAgentsIcon() {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      title="Run the agents now"
      aria-label="Run the agents now"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await runAgentsAction();
          toast(r.ok ? r.message : "Couldn't run the agents", r.ok ? undefined : r.error);
        })
      }
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted hover:bg-white hover:text-brand disabled:opacity-50"
    >
      <RefreshCw size={14} className={pending ? "animate-spin" : undefined} />
    </button>
  );
}
