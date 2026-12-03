"use client";

import { useState, useTransition } from "react";

import { Switch } from "@/components/settings/ui";
import type { PortalAlert } from "@/lib/portal";

import { portalAlertsAction } from "../../actions";

/** One switch per alert; each change is saved at once. */
export function AlertSwitches({ slug, initial }: { slug: string; initial: PortalAlert[] }) {
  const [items, setItems] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();

  const toggle = (kind: PortalAlert["kind"], on: boolean) => {
    const before = items;
    setItems(items.map((a) => (a.kind === kind ? { ...a, on } : a)));
    setSaved(false);
    start(async () => {
      const r = await portalAlertsAction(slug, { [kind]: on });
      if (!r.ok) {
        setItems(before);
        setError(r.error);
      } else {
        setError(null);
        setSaved(true);
      }
    });
  };

  return (
    <div>
      <ul className="divide-y divide-line">
        {items.map((a) => (
          <li key={a.kind} className="flex items-center justify-between gap-4 py-3.5">
            <span className="text-[13.5px]">{a.label}</span>
            <Switch on={a.on} disabled={pending} onChange={(v) => toggle(a.kind, v)} label={a.label} />
          </li>
        ))}
      </ul>
      <p className="mt-3 h-4 text-[12px]" aria-live="polite">
        {error ? <span className="text-bad">{error}</span> : saved ? <span className="text-ok">Saved</span> : null}
      </p>
    </div>
  );
}
