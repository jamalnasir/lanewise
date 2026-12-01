"use client";

import clsx from "clsx";
import { useState, useTransition } from "react";

import { inputClass } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";

import { dismissSuggestionAction } from "@/app/(app)/agents/actions";

/** Dismiss, asking for a reason when the workspace policy requires one (known up front via
 *  `askReason`, or learned from the API's answer). */
export function DismissButton({
  id,
  askReason = false,
  onDone,
  className,
}: {
  id: string;
  askReason?: boolean;
  onDone?: (id: string) => void;
  className?: string;
}) {
  const [pending, start] = useTransition();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");

  const submit = (why?: string) =>
    start(async () => {
      const r = await dismissSuggestionAction(id, why);
      if (r.ok) {
        toast(r.message);
        setAsking(false);
        onDone?.(id);
      } else if ("needsReason" in r) setAsking(true);
      else toast("Couldn't dismiss it", r.error);
    });

  if (asking) {
    return (
      <form
        className="flex w-full flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (reason.trim()) submit(reason.trim());
        }}
      >
        <input
          autoFocus
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={500}
          placeholder="Why dismiss it? (required by your workspace)"
          aria-label="Reason for dismissing"
          className={clsx(inputClass, "h-9 min-w-[200px] flex-1 text-[13px]")}
        />
        <button type="submit" disabled={pending || !reason.trim()} className="h-9 rounded-full bg-ink px-4 text-[12px] font-medium text-white disabled:opacity-50">
          Dismiss
        </button>
        <button type="button" onClick={() => setAsking(false)} className="h-9 px-2 text-[12px] text-muted hover:text-ink">
          Cancel
        </button>
      </form>
    );
  }
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => (askReason ? setAsking(true) : submit())}
      className={clsx("h-9 px-3 text-[12px] text-muted hover:text-ink disabled:opacity-50", className)}
    >
      Dismiss
    </button>
  );
}
