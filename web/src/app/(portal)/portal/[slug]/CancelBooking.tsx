"use client";

import { useState, useTransition } from "react";

import { portalCancelBookingAction } from "../actions";

/** Withdraw a request the team hasn't acted on yet. */
export function CancelBooking({ slug, id, number }: { slug: string; id: string; number: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex flex-col items-end gap-1">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          confirm(`Withdraw ${number}?`) &&
          start(async () => {
            const r = await portalCancelBookingAction(slug, id);
            if (!r.ok) setError(r.error);
          })
        }
        className="text-[12px] font-medium text-muted hover:text-bad disabled:opacity-50"
      >
        {pending ? "Withdrawing…" : "Withdraw"}
      </button>
      {error && <span className="text-[11.5px] text-bad">{error}</span>}
    </span>
  );
}
