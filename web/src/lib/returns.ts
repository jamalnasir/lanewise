import type { Tone } from "@/components/ui";

/** Return statuses as shown in the app (client-safe: no API calls here). */
export const RETURN_STATUS: Record<string, { label: string; tone: Tone }> = {
  requested: { label: "Requested", tone: "warn" },
  approved: { label: "Approved · needs label", tone: "brand" },
  label_created: { label: "Label sent", tone: "brand" },
  received: { label: "Received", tone: "ok" },
  rejected: { label: "Rejected", tone: "neutral" },
};

export const RETURN_REASONS = [
  { value: "damaged", label: "Arrived damaged" },
  { value: "wrong_item", label: "Wrong item sent" },
  { value: "not_as_described", label: "Not as described" },
  { value: "doesnt_fit", label: "Doesn't fit" },
  { value: "no_longer_needed", label: "No longer needed" },
  { value: "other", label: "Other" },
] as const;
