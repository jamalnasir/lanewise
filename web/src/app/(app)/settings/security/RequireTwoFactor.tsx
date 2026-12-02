"use client";

import { useState, useTransition } from "react";

import { DefRow, Switch } from "@/components/settings/ui";
import { toast } from "@/components/shell/Toaster";

import { setRequireTwoFactorAction } from "./two-factor/actions";

/** Admin switch for the workspace policy "everyone must use two-step verification". */
export function RequireTwoFactor({
  required,
  enrolled,
  total,
  canEdit,
  selfEnrolled,
}: {
  required: boolean;
  enrolled: number;
  total: number;
  canEdit: boolean;
  selfEnrolled: boolean;
}) {
  const [on, setOn] = useState(required);
  const [pending, start] = useTransition();
  const blocked = !canEdit || (!on && !selfEnrolled);

  const toggle = () =>
    start(async () => {
      const next = !on;
      if (next && enrolled < total) {
        const ok = confirm(
          `${total - enrolled} member${total - enrolled === 1 ? "" : "s"} without two-step verification will have to set it up before they can use this workspace. Continue?`,
        );
        if (!ok) return;
      }
      const r = await setRequireTwoFactorAction(next);
      if (r.ok) {
        setOn(next);
        toast(next ? "Two-step verification is now required" : "Two-step verification is optional");
      } else toast("Couldn't change the policy", r.error);
    });

  return (
    <DefRow
      label="Require for all members"
      hint={
        <>
          {enrolled} of {total} member{total === 1 ? "" : "s"} enrolled
          {canEdit && !selfEnrolled && !on && " · turn it on for your own account first"}
          {!canEdit && " · owners and admins can change this"}
        </>
      }
    >
      <Switch on={on} onChange={toggle} disabled={blocked || pending} label="Require two-step verification for all members" />
    </DefRow>
  );
}
