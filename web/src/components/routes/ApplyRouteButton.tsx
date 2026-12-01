"use client";

import { Check } from "lucide-react";
import { useTransition } from "react";

import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";

import { approveSuggestionAction } from "@/app/(app)/agents/actions";
import { applyAction } from "@/app/(app)/routes/actions";

/** Top-bar "Apply optimized route": applies the proposed order. When the Route agent proposed
 *  the same order, approving its suggestion does the apply and closes the suggestion too. */
export function ApplyRouteButton({ planId, code, suggestionId }: { planId: string; code: string; suggestionId?: string }) {
  const [pending, start] = useTransition();
  const apply = () =>
    start(async () => {
      if (suggestionId) {
        const r = await approveSuggestionAction(suggestionId);
        return toast(r.ok ? `${code} reordered` : "Couldn't do that", r.ok ? undefined : r.error);
      }
      const r = await applyAction(planId);
      toast(r.ok ? `${r.plan.code} reordered` : "Couldn't do that", r.ok ? undefined : r.error);
    });
  return (
    <Button variant="primary" disabled={pending} onClick={apply}>
      <Check size={16} /> {pending ? "Applying…" : "Apply optimized route"}
    </Button>
  );
}
