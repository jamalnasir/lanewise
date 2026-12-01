"use client";

import clsx from "clsx";
import { useState, useTransition } from "react";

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
    <div className="flex items-center gap-4 border-b border-line py-3.5">
      <div className="flex-1">
        <p className="text-[14.5px] font-medium">Require for all members</p>
        <p className="text-[13px] text-muted">
          {enrolled} of {total} member{total === 1 ? "" : "s"} enrolled
          {canEdit && !selfEnrolled && !on && " · turn it on for your own account first"}
          {!canEdit && " · owners and admins can change this"}
        </p>
      </div>
      <button
        role="switch"
        aria-checked={on}
        aria-label="Require two-step verification for all members"
        disabled={blocked || pending}
        onClick={toggle}
        className={clsx(
          "relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-40",
          on ? "bg-brand" : "bg-line-strong",
        )}
      >
        <span className={clsx("absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all", on ? "left-6" : "left-1")} />
      </button>
    </div>
  );
}
