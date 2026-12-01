"use client";

import { useState, useTransition } from "react";

import { inputClass } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";

import { renameOrgAction } from "../actions";

export function OrgNameForm({ name, canEdit }: { name: string; canEdit: boolean }) {
  const [value, setValue] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const dirty = value.trim() !== name && value.trim().length > 0;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await renameOrgAction(value.trim());
          if (r.ok) toast(r.message ?? "Saved");
          else setError(r.error);
        });
      }}
    >
      <label className="mb-1.5 block text-[13.5px] font-medium text-ink-2" htmlFor="org-name">
        Company name
      </label>
      <div className="flex gap-2">
        <input
          id="org-name"
          className={inputClass}
          value={value}
          maxLength={160}
          disabled={!canEdit}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
        />
        {canEdit && (
          <Button variant="primary" disabled={!dirty || pending} type="submit">
            {pending ? "Saving…" : "Save"}
          </Button>
        )}
      </div>
      {!canEdit && <p className="mt-1.5 text-[12.5px] text-muted">Only owners and admins can rename the workspace.</p>}
      {error && <p className="mt-1.5 text-[13px] text-bad">{error}</p>}
    </form>
  );
}
