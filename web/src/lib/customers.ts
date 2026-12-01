import type { Tone } from "@/components/ui";
import type { CustomerImportTarget } from "@/lib/api";

export const CUSTOMER_PAGE_SIZE = 25;

export const TIERS = [
  { value: "enterprise", label: "Enterprise" },
  { value: "mid_market", label: "Mid-market" },
  { value: "smb", label: "Small business" },
] as const;
export const tierLabel: Record<string, string> = { enterprise: "Enterprise", mid_market: "Mid-market", smb: "SMB" };

export const CUSTOMER_STATUSES = [
  { value: "onboarding", label: "Onboarding" },
  { value: "active", label: "Active" },
  { value: "growing", label: "Growing" },
  { value: "at_risk", label: "At risk" },
  { value: "churned", label: "Churned" },
] as const;
export const customerStatusLabel: Record<string, string> = Object.fromEntries(CUSTOMER_STATUSES.map((s) => [s.value, s.label]));
export const customerStatusTone: Record<string, Tone> = {
  active: "ok",
  growing: "brand",
  at_risk: "warn",
  onboarding: "brand",
  churned: "neutral",
};

export const INDUSTRIES = ["Grocery · chilled", "Retail", "Food service", "Healthcare supply", "Manufacturing", "Other"];
export const PAYMENT_TERMS = ["Net 15", "Net 30", "Net 45", "Net 60", "Prepaid"];
export const CONTACT_PREFERENCES = ["Email", "Phone", "SMS", "Portal"];

export const CONTACT_ROLES = [
  { value: "primary", label: "Primary" },
  { value: "billing", label: "Billing" },
  { value: "operations", label: "Operations" },
  { value: "other", label: "Other" },
] as const;
export type ContactRoleValue = (typeof CONTACT_ROLES)[number]["value"];
export const contactRoleLabel: Record<string, string> = Object.fromEntries(CONTACT_ROLES.map((r) => [r.value, r.label]));

export const IMPORT_TARGETS: { value: CustomerImportTarget; label: string }[] = [
  { value: "name", label: "Company name" },
  { value: "legal_name", label: "Legal name" },
  { value: "website", label: "Website" },
  { value: "industry", label: "Industry" },
  { value: "headquarters", label: "Headquarters" },
  { value: "payment_terms", label: "Payment terms" },
  { value: "credit_limit", label: "Credit limit" },
  { value: "primary_contact_name", label: "Primary contact name" },
  { value: "primary_contact_email", label: "Primary contact email" },
  { value: "primary_contact_phone", label: "Primary contact phone" },
  { value: "billing_contact_email", label: "Billing contact email" },
  { value: "notes", label: "Notes" },
  { value: "skip", label: "Don't import" },
];

export const CUSTOMER_TABS = [
  { key: "overview", label: "Overview" },
  { key: "shipments", label: "Shipments" },
  { key: "communication", label: "Communication" },
  { key: "documents", label: "Documents" },
  { key: "contracts", label: "Contracts" },
  { key: "addresses", label: "Addresses" },
] as const;
export type CustomerTab = (typeof CUSTOMER_TABS)[number]["key"];

/** Deep link to a new message to a customer contact (Communication's compose). */
export function composeHref(customerId: string, contactId?: string | null) {
  const qs = new URLSearchParams({ compose: "1", customer_id: customerId });
  if (contactId) qs.set("contact_id", contactId);
  return `/inbox?${qs}`;
}

export const channelLabel: Record<string, string> = { email: "Email", sms: "SMS", note: "Note", phone: "Phone" };
