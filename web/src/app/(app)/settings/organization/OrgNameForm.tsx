"use client";

import clsx from "clsx";
import { useState, useTransition } from "react";

import { inlineInput } from "@/components/settings/ui";
import { toast } from "@/components/shell/Toaster";

import { renameOrgAction } from "../actions";

/** "Company name" row: the workspace name, saved on its own (it isn't part of the company profile). */
export function OrgNameForm({ name, canEdit }: { name: string; canEdit: boolean }) {
  const [value, setValue] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const dirty = value.trim() !== name && value.trim().length > 0;

  return (
    <form
      className="flex min-h-[43px] items-center justify-between gap-4 border-t border-line py-1.5 text-[13px]"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await renameOrgAction(value.trim());
          if (r.ok) toast(r.message ?? "Saved");
          else setError(r.error);
        });
      }}
    >
      <label className="shrink-0 text-muted" htmlFor="org-name">
        Company name
      </label>
      <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
        {error && <span className="truncate text-[12px] text-bad">{error}</span>}
        {!canEdit && <span className="hidden text-[12px] text-faint 2xl:inline">Owners and admins can rename it</span>}
        <input
          id="org-name"
          className={clsx(inlineInput, "max-w-[340px]")}
          value={value}
          maxLength={160}
          disabled={!canEdit}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
        />
        {canEdit && dirty && (
          <button type="submit" disabled={pending} className="h-7 shrink-0 rounded-full bg-brand px-3 text-[12px] font-medium text-white hover:bg-brand-600 disabled:opacity-50">
            {pending ? "Saving…" : "Save name"}
          </button>
        )}
      </div>
    </form>
  );
}
