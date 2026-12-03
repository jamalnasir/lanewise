"use client";

import { useState, useTransition } from "react";

import { DefRow, Switch } from "@/components/settings/ui";
import { toast } from "@/components/shell/Toaster";

import { setRequirePortalTwoFactorAction } from "./two-factor/actions";

/** Admin switch: customer portal users must use two-step verification. */
export function RequirePortalTwoFactor({ required, canEdit }: { required: boolean; canEdit: boolean }) {
  const [on, setOn] = useState(required);
  const [pending, start] = useTransition();

  const toggle = () =>
    start(async () => {
      const next = !on;
      if (next && !confirm("Customer portal users without two-step verification will have to set it up before they see anything. Continue?")) return;
      const r = await setRequirePortalTwoFactorAction(next);
      if (r.ok) {
        setOn(next);
        toast(next ? "Two-step verification is now required in the customer portal" : "Two-step verification is optional in the customer portal");
      } else toast("Couldn't change the policy", r.error);
    });

  return (
    <DefRow
      label="Require for customer portal users"
      hint={canEdit ? "They keep their accounts and set it up the next time they sign in" : "Owners and admins can change this"}
    >
      <Switch on={on} onChange={toggle} disabled={!canEdit || pending} label="Require two-step verification for customer portal users" />
    </DefRow>
  );
}
