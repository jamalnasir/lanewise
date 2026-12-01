"use client";

import clsx from "clsx";
import { AlertTriangle, CheckCircle2, Circle } from "lucide-react";
import { useState, useTransition } from "react";

import { toast } from "@/components/shell/Toaster";
import { Eyebrow, Panel } from "@/components/ui";
import type { DriverCheck } from "@/lib/api";
import { fmtDateWith } from "@/lib/format";

import { setDriverCheckAction } from "@/app/(app)/drivers/actions";

type Status = DriverCheck["status"];

const ICON: Record<Status, React.ReactNode> = {
  done: <CheckCircle2 size={17} className="text-ok" />,
  pending: <Circle size={17} className="text-faint" />,
  attention: <AlertTriangle size={17} className="text-warn" />,
};

/** The driver's onboarding checks. Every change is saved and audited; the driver joins the
 * roster when the last one is done. */
export function DriverChecks({ driverId, onboarding, checks, canEdit }: { driverId: string; onboarding: boolean; checks: DriverCheck[]; canEdit: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [, start] = useTransition();
  const done = checks.filter((c) => c.status === "done").length;

  const save = (key: string, status: Status, text = "") => {
    setBusy(key);
    start(async () => {
      const r = await setDriverCheckAction(driverId, key, status, text);
      setBusy(null);
      setNoteFor(null);
      setNote("");
      if (!r.ok) return toast("Couldn't save", r.error);
      if (onboarding && !r.data.onboarding) toast("Onboarding complete", "The driver is on the roster and can take loads.");
    });
  };

  return (
    <Panel className="p-5">
      <div className="flex items-center justify-between">
        <Eyebrow>Onboarding checks</Eyebrow>
        <span className={clsx("text-[13px]", done === checks.length ? "text-ok" : "text-muted")}>
          {done} of {checks.length} done
        </span>
      </div>
      {onboarding && <p className="mt-2 text-[13px] text-warn">Off the dispatch board until every check is done.</p>}
      <ul className="mt-3 space-y-1">
        {checks.map((c) => (
          <li key={c.key} className="rounded-xl py-2">
            <div className="flex items-start gap-2.5">
              <span className="mt-0.5">{ICON[c.status]}</span>
              <div className="min-w-0 flex-1 leading-tight">
                <p className="text-[14px]">{c.label}</p>
                {(c.at || c.note) && (
                  <p className="mt-0.5 text-[12.5px] text-muted">
                    {[c.note, c.by, c.at ? fmtDateWith(c.at, "UTC", { month: "short", day: "numeric" }) : ""].filter(Boolean).join(" · ")}
                  </p>
                )}
              </div>
              {canEdit && (
                <select
                  aria-label={`Status of ${c.label}`}
                  value={c.status}
                  disabled={busy === c.key}
                  onChange={(e) => {
                    const v = e.target.value as Status;
                    if (v === "attention") {
                      setNoteFor(c.key);
                      setNote("");
                    } else save(c.key, v);
                  }}
                  className="h-8 rounded-full border border-line bg-white px-2.5 text-[12.5px]"
                >
                  <option value="pending">Pending</option>
                  <option value="done">Done</option>
                  <option value="attention">Needs attention</option>
                </select>
              )}
            </div>
            {noteFor === c.key && (
              <form
                className="mt-2 ml-7 flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  save(c.key, "attention", note.trim());
                }}
              >
                <input autoFocus value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="What's missing?" className="h-8 min-w-0 flex-1 rounded-full border border-line bg-white px-3 text-[13px]" />
                <button className="rounded-full bg-ink px-3 text-[12.5px] text-white">Save</button>
                <button type="button" onClick={() => setNoteFor(null)} className="text-[12.5px] text-muted">
                  Cancel
                </button>
              </form>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
