"use client";

import { Check, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";

import { bookRequestAction, declineRequestAction } from "./actions";

/** Book a request as asked (creates the shipment), or decline it with a note the customer sees. */
export function RequestActions({ id, number }: { id: string; number: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState("");

  if (declining) {
    return (
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await declineRequestAction(id, note);
            if (!r.ok) return toast("Couldn't decline it", r.error);
            toast(`${number} declined`, "The customer sees your note in the portal.");
          });
        }}
      >
        <textarea
          required
          autoFocus
          maxLength={500}
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Why, for the customer (e.g. no trucks that day; can we pick up Thursday?)"
          aria-label={`Why ${number} is declined`}
          className="w-[260px] rounded-xl border border-line bg-white px-3 py-2 text-[12.5px] outline-none focus:border-brand focus:ring-4 focus:ring-brand-100"
        />
        <span className="flex justify-end gap-2">
          <button type="button" onClick={() => setDeclining(false)} className="px-2 text-[12px] text-muted hover:text-ink">
            Cancel
          </button>
          <Button type="submit" size="sm" disabled={pending || !note.trim()}>
            Decline
          </Button>
        </span>
      </form>
    );
  }
  return (
    <span className="flex justify-end gap-2">
      <Button size="sm" onClick={() => setDeclining(true)} disabled={pending}>
        <X size={14} /> Decline
      </Button>
      <Button
        size="sm"
        variant="primary"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await bookRequestAction(id);
            if (!r.ok) return toast("Couldn't book it", r.error);
            toast(`${number} booked`, "The shipment is created; change it like any other.");
            if (r.shipmentId) router.push(`/shipments/${r.shipmentId}`);
          })
        }
      >
        <Check size={14} /> {pending ? "Booking…" : "Book it"}
      </Button>
    </span>
  );
}
