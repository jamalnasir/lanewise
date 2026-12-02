"use client";

import clsx from "clsx";
import { Star } from "lucide-react";
import { useState, useTransition } from "react";

import { sendFeedbackAction } from "@/app/(public)/track/[token]/actions";

type Saved = { rating: number; nps?: number | null; comment: string } | null;

/** "How did we do?" on a delivered load's public tracking page: stars for the delivery, and
 *  optionally how likely they'd recommend the sender (0-10) and a comment. Sending again
 *  replaces the earlier answer. */
export function DeliveryFeedback({ token, company, saved }: { token: string; company: string; saved: Saved }) {
  const [rating, setRating] = useState(saved?.rating ?? 0);
  const [hover, setHover] = useState(0);
  const [nps, setNps] = useState<number | null>(saved?.nps ?? null);
  const [comment, setComment] = useState(saved?.comment ?? "");
  const [done, setDone] = useState(!!saved);
  const [editing, setEditing] = useState(!saved);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  if (done && !editing) {
    return (
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-medium">Thanks for your feedback</h2>
          <p className="mt-1 flex items-center gap-1 text-[13px] text-ink-2" aria-label={`You rated ${rating} of 5`}>
            {[1, 2, 3, 4, 5].map((n) => (
              <Star key={n} size={16} className={n <= rating ? "fill-[#f5b301] text-[#f5b301]" : "text-line-strong"} />
            ))}
          </p>
        </div>
        <button type="button" onClick={() => setEditing(true)} className="text-[13px] font-medium text-brand hover:underline">
          Change
        </button>
      </div>
    );
  }

  const send = () => {
    if (!rating) return setError("Choose a number of stars");
    setError(null);
    start(async () => {
      const r = await sendFeedbackAction(token, { rating, nps, comment });
      if (!r.ok) return setError(r.error);
      setDone(true);
      setEditing(false);
    });
  };

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-[15px] font-medium">How did the delivery go?</h2>
        <div className="mt-3 flex gap-1" role="radiogroup" aria-label="Rating" onMouseLeave={() => setHover(0)}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={rating === n}
              aria-label={`${n} star${n === 1 ? "" : "s"}`}
              onMouseEnter={() => setHover(n)}
              onClick={() => setRating(n)}
              className="rounded-lg p-1 hover:bg-panel"
            >
              <Star size={30} className={n <= (hover || rating) ? "fill-[#f5b301] text-[#f5b301]" : "text-line-strong"} />
            </button>
          ))}
        </div>
      </div>
      <div>
        <p className="text-[13px] text-ink-2">How likely are you to recommend {company}? (optional)</p>
        <div className="mt-2 grid grid-cols-11 gap-1" role="radiogroup" aria-label="Likelihood to recommend, 0 to 10">
          {Array.from({ length: 11 }, (_, n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={nps === n}
              onClick={() => setNps(nps === n ? null : n)}
              className={clsx("num h-9 rounded-lg text-[13px] font-medium", nps === n ? "bg-ink text-white" : "bg-panel text-ink-2 hover:bg-panel-2")}
            >
              {n}
            </button>
          ))}
        </div>
        <p className="mt-1 flex justify-between text-[11px] text-muted">
          <span>Not likely</span>
          <span>Very likely</span>
        </p>
      </div>
      <label className="block">
        <span className="text-[13px] text-ink-2">Anything we should know? (optional)</span>
        <textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          maxLength={1000}
          rows={3}
          className="mt-2 w-full resize-none rounded-2xl border border-line px-4 py-3 text-[14px] outline-none focus:border-brand focus:ring-4 focus:ring-brand-100"
        />
      </label>
      {error && <p className="text-[13px] text-bad">{error}</p>}
      <button
        type="button"
        disabled={pending}
        onClick={send}
        className="h-11 rounded-full bg-brand px-6 text-[14px] font-medium text-white hover:bg-brand-600 disabled:opacity-50"
      >
        {pending ? "Sending…" : saved || done ? "Update feedback" : "Send feedback"}
      </button>
    </div>
  );
}
