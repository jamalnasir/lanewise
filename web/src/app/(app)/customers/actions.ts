"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api } from "@/lib/api";

export type NewCustomer = {
  name: string;
  tier: "enterprise" | "mid_market" | "smb";
  payment_terms: string;
  contact: { name: string; title: string; email: string; phone: string };
};

export async function createCustomerAction(
  body: NewCustomer,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const c = body.contact;
    const customer = await api.createCustomer({
      name: body.name,
      tier: body.tier,
      payment_terms: body.payment_terms,
      status: "onboarding",
      locations_summary: "",
      account_owner: "",
      contact_preference: "",
      contacts: c.name ? [{ name: c.name, title: c.title, email: c.email, phone: c.phone, is_primary: true }] : [],
    });
    revalidatePath("/customers");
    return { ok: true, id: customer.id };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}
