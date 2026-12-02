"use client";

import { usePathname } from "next/navigation";
import { useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { Topbar } from "@/components/shell/Topbar";

const SECTIONS: Record<string, string> = {
  organization: "Organization",
  team: "Team & roles",
  carriers: "Carriers",
  "shipping-rules": "Shipping rules",
  notifications: "Notifications",
  integrations: "Integrations",
  developers: "API and webhooks",
  ai: "AI & automation",
  predictions: "Predictions",
  billing: "Billing",
  security: "Security",
  audit: "Audit logs",
};
const SUB_PAGES: Record<string, string> = { "two-factor": "Two-step verification" };

const ACTIONS_ID = "settings-header-actions";

/** The Settings page header: "SETTINGS / <SECTION>" over the title, with a slot pages can fill. */
export function SettingsTopbar() {
  const [, , section, sub] = usePathname().split("/");
  const crumbs = ["Settings", section && SECTIONS[section], sub && SUB_PAGES[sub]].filter(Boolean).join(" / ");
  return <Topbar breadcrumb={crumbs} title="Settings" actions={<div id={ACTIONS_ID} className="flex flex-wrap items-center gap-3 empty:hidden" />} />;
}

const noSubscribe = () => () => {};

/**
 * Puts a settings page's own buttons into the page header, as on the reference.
 * Optional: a page that doesn't render it (e.g. AI & automation) keeps its actions in its content.
 */
export function SettingsActions({ children }: { children: ReactNode }) {
  const target = useSyncExternalStore(
    noSubscribe,
    () => document.getElementById(ACTIONS_ID),
    () => null,
  );
  return target ? createPortal(children, target) : null;
}
