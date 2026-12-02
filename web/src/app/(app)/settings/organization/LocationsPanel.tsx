"use client";

import { Pencil, Plus, ShieldCheck, Trash2, Warehouse } from "lucide-react";
import { useState, useTransition, type FormEvent, type ReactNode } from "react";

import { Dialog, Field } from "@/components/fleet/DriverForm";
import { inputClass, Notice } from "@/components/forms";
import { IconTile, SettingsCard, TextButton } from "@/components/settings/ui";
import { toast } from "@/components/shell/Toaster";
import { Button, Pill } from "@/components/ui";
import type { CompanyLocation, LocationIn } from "@/lib/api";

import { removeLocationAction, saveLocationAction } from "../actions";

const KINDS: Record<string, string> = { dc: "Distribution center", hub: "Hub", cross_dock: "Cross-dock", yard: "Yard", office: "Office" };

function LocationDialog({ loc, onClose }: { loc: CompanyLocation | null; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: LocationIn = {
      name: String(f.get("name") ?? "").trim(),
      kind: String(f.get("kind")) as LocationIn["kind"],
      line1: String(f.get("line1") ?? "").trim(),
      city: String(f.get("city") ?? "").trim(),
      region: String(f.get("region") ?? "").trim(),
      postal_code: String(f.get("postal_code") ?? "").trim(),
      country: String(f.get("country") ?? "US").trim().toUpperCase() || "US",
      docks: Number(f.get("docks") || 0),
      is_headquarters: f.get("is_headquarters") === "on",
      notes: String(f.get("notes") ?? "").trim(),
    };
    start(async () => {
      const r = await saveLocationAction(loc?.id ?? null, body);
      if (!r.ok) return setError(r.error);
      toast(r.message ?? "Saved");
      onClose();
    });
  };
  return (
    <Dialog title={loc ? `Edit ${loc.name}` : "Add a location"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice tone="bad">{error}</Notice>}
        <div className="grid grid-cols-2 gap-4">
          <Field label="Name">
            <input name="name" required maxLength={120} defaultValue={loc?.name} placeholder="Oakland DC" className={inputClass} />
          </Field>
          <Field label="Type">
            <select name="kind" defaultValue={loc?.kind ?? "hub"} className={inputClass}>
              {Object.entries(KINDS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Street address" className="col-span-2 block">
            <input name="line1" maxLength={160} defaultValue={loc?.line1} className={inputClass} />
          </Field>
          <Field label="City">
            <input name="city" maxLength={120} defaultValue={loc?.city} className={inputClass} />
          </Field>
          <div className="grid grid-cols-3 gap-2">
            <Field label="State">
              <input name="region" maxLength={40} defaultValue={loc?.region} className={inputClass} />
            </Field>
            <Field label="ZIP">
              <input name="postal_code" maxLength={20} defaultValue={loc?.postal_code} className={inputClass} />
            </Field>
            <Field label="Country">
              <input name="country" maxLength={2} defaultValue={loc?.country ?? "US"} className={inputClass} />
            </Field>
          </div>
          <Field label="Docks">
            <input name="docks" type="number" min={0} max={1000} defaultValue={loc?.docks ?? 0} className={inputClass} />
          </Field>
          <label className="flex items-center gap-2.5 self-end pb-3 text-[13px]">
            <input name="is_headquarters" type="checkbox" defaultChecked={loc?.is_headquarters} className="h-4 w-4 accent-[#5b3cf2]" />
            Headquarters
          </label>
          <Field label="Notes" className="col-span-2 block">
            <input name="notes" maxLength={1000} defaultValue={loc?.notes} placeholder="Gate code, receiving hours…" className={inputClass} />
          </Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? "Saving…" : loc ? "Save" : "Add location"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function LocationsPanel({ locations, canEdit, children }: { locations: CompanyLocation[]; canEdit: boolean; children?: ReactNode }) {
  const [editing, setEditing] = useState<CompanyLocation | "new" | null>(null);
  const [pending, start] = useTransition();
  return (
    <SettingsCard
      title={`Locations · ${locations.length}`}
      action={
        canEdit && (
          <TextButton onClick={() => setEditing("new")}>
            <Plus size={13} /> Add location
          </TextButton>
        )
      }
    >
      <ul className={pending ? "opacity-60" : undefined}>
        {locations.map((l) => (
          <li key={l.id} className="group flex items-center gap-3 border-t border-line py-2.5">
            <IconTile>
              <Warehouse size={15} />
            </IconTile>
            <div className="min-w-0 flex-1 leading-tight">
              <p className="truncate text-[13px] font-medium">{l.name}</p>
              <p className="truncate text-[12px] text-muted">
                {[l.line1, l.city].filter(Boolean).join(", ") || KINDS[l.kind]}
                {[l.line1, l.city].some(Boolean) && ` · ${KINDS[l.kind]}`}
              </p>
            </div>
            <span className="num shrink-0 text-[12px] text-ink-2">
              {l.docks} dock{l.docks === 1 ? "" : "s"} · {l.vehicles} vehicle{l.vehicles === 1 ? "" : "s"}
            </span>
            {l.is_headquarters && (
              <Pill tone="brand" icon={<ShieldCheck size={13} />} className="shrink-0">
                Headquarters
              </Pill>
            )}
            {canEdit && (
              <span className="flex shrink-0 gap-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
                <button onClick={() => setEditing(l)} className="rounded-full p-1.5 text-muted hover:bg-white hover:text-ink" aria-label={`Edit ${l.name}`}>
                  <Pencil size={14} />
                </button>
                <button
                  onClick={() =>
                    confirm(`Remove ${l.name}?`) &&
                    start(async () => {
                      const r = await removeLocationAction(l.id);
                      toast(r.ok ? (r.message ?? "Removed") : "Couldn't remove it", r.ok ? undefined : r.error);
                    })
                  }
                  className="rounded-full p-1.5 text-muted hover:bg-white hover:text-bad"
                  aria-label={`Remove ${l.name}`}
                >
                  <Trash2 size={14} />
                </button>
              </span>
            )}
          </li>
        ))}
        {locations.length === 0 && (
          <li className="border-t border-line py-4 text-center text-[12.5px] text-muted">Add your depots, hubs and yards. Vehicles are counted by their home base.</li>
        )}
      </ul>
      {children}
      {editing && <LocationDialog loc={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </SettingsCard>
  );
}
