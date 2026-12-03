"use server";

import { revalidatePath } from "next/cache";

import {
  ApiError,
  api,
  type Customer,
  type CustomerContractIn,
  type CustomerImportPreview,
  type CustomerImportResult,
  type CustomerImportTarget,
  type CustomerIn,
  type CustomerSiteIn,
  type CustomerWeeklyReport,
} from "@/lib/api";

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

async function run<T extends object>(fn: () => Promise<T>, paths: string[]): Promise<Result<T>> {
  let out: T;
  try {
    out = await fn();
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e; // includes Next.js redirects (session ended)
  }
  for (const p of paths) revalidatePath(p);
  return { ok: true, ...out };
}

export type ContactDraft = {
  id?: string;
  name: string;
  title: string;
  role: "primary" | "billing" | "operations" | "other";
  email: string;
  phone: string;
};

export type SiteDraft = CustomerSiteIn & { id?: string };

export type CustomerDraft = {
  name: string;
  legal_name: string;
  website: string;
  industry: string;
  headquarters: string;
  account_owner_id: string | null;
  payment_terms: string;
  credit_limit: string;
  tier: CustomerIn["tier"];
  status: CustomerIn["status"];
  weekly_report: boolean;
  contact_preference: string;
  notes: string;
  contacts: ContactDraft[];
  sites: SiteDraft[];
};

function profile(d: CustomerDraft) {
  const credit = d.credit_limit.replace(/[$,\s]/g, "");
  return {
    name: d.name.trim(),
    legal_name: d.legal_name.trim(),
    website: d.website.trim(),
    industry: d.industry,
    headquarters: d.headquarters.trim(),
    account_owner_id: d.account_owner_id || null,
    payment_terms: d.payment_terms,
    credit_limit: credit ? credit : null,
    tier: d.tier,
    status: d.status,
    weekly_report: d.weekly_report,
    contact_preference: d.contact_preference,
    notes: d.notes,
  };
}

const contactBody = (c: ContactDraft) => ({
  name: c.name.trim(),
  title: c.title.trim(),
  email: c.email.trim(),
  phone: c.phone.trim(),
  role: c.role,
  is_primary: c.role === "primary",
});

const siteBody = ({ id: _id, ...s }: SiteDraft): CustomerSiteIn => {
  void _id;
  return s;
};

/** Creates the customer, or saves its profile, contacts and locations. */
export async function saveCustomerAction(id: string | null, draft: CustomerDraft): Promise<Result<{ id: string }>> {
  const contacts = draft.contacts.filter((c) => c.name.trim());
  const sites = draft.sites.filter((s) => s.name.trim());
  return run(async () => {
    if (!id) {
      const created = await api.createCustomer({
        ...profile(draft),
        locations_summary: "",
        account_owner: "",
        contacts: contacts.map(contactBody),
        locations: sites.map(siteBody),
      });
      return { id: created.id };
    }
    const current: Customer = await api.customer(id);
    const { account_owner_id, ...rest } = profile(draft);
    // Only send the owner when it changed, so an owner from before members existed stays.
    await api.updateCustomer(id, account_owner_id === (current.account_owner_id ?? null) ? rest : { ...rest, account_owner_id });
    // Contacts: removals first, the primary contact last (the API keeps exactly one primary).
    const keep = new Set(contacts.map((c) => c.id).filter(Boolean));
    for (const c of current.contacts) if (!keep.has(c.id)) await api.removeCustomerContact(id, c.id);
    const ordered = [...contacts].sort((a, b) => Number(a.role === "primary") - Number(b.role === "primary"));
    for (const c of ordered) {
      if (c.id) await api.updateCustomerContact(id, c.id, contactBody(c));
      else await api.addCustomerContact(id, contactBody(c));
    }
    const keepSites = new Set(sites.map((s) => s.id).filter(Boolean));
    for (const s of current.locations) if (!keepSites.has(s.id)) await api.removeCustomerSite(id, s.id);
    for (const s of sites) {
      if (s.id) await api.updateCustomerSite(id, s.id, siteBody(s));
      else await api.addCustomerSite(id, siteBody(s));
    }
    return { id };
  }, ["/customers", ...(id ? [`/customers/${id}`] : [])]);
}

export async function saveSiteAction(customerId: string, siteId: string | null, body: CustomerSiteIn) {
  return run(
    async () => {
      if (siteId) await api.updateCustomerSite(customerId, siteId, body);
      else await api.addCustomerSite(customerId, body);
      return {};
    },
    [`/customers/${customerId}`],
  );
}

export async function removeSiteAction(customerId: string, siteId: string) {
  return run(async () => (await api.removeCustomerSite(customerId, siteId), {}), [`/customers/${customerId}`]);
}

export async function saveContractAction(customerId: string, contractId: string | null, body: CustomerContractIn) {
  return run(
    async () => {
      if (contractId) await api.updateCustomerContract(customerId, contractId, body);
      else await api.addCustomerContract(customerId, body);
      return {};
    },
    [`/customers/${customerId}`],
  );
}

export async function removeContractAction(customerId: string, contractId: string) {
  return run(async () => (await api.removeCustomerContract(customerId, contractId), {}), [`/customers/${customerId}`]);
}

export async function invitePortalUserAction(customerId: string, email: string, name: string) {
  return run(async () => ({ user: await api.invitePortalUser(customerId, { email, name }) }), [`/customers/${customerId}`]);
}

export async function removePortalUserAction(customerId: string, id: string) {
  return run(async () => ({ user: await api.removePortalUser(customerId, id) }), [`/customers/${customerId}`]);
}

export async function sendTestReportAction(customerId: string): Promise<Result<{ report: CustomerWeeklyReport }>> {
  return run(async () => ({ report: await api.customerTestReport(customerId) }), []);
}

export async function previewImportAction(
  filename: string,
  data_base64: string,
  mapping?: Record<string, CustomerImportTarget>,
): Promise<Result<{ preview: CustomerImportPreview }>> {
  return run(async () => ({ preview: await api.previewCustomerImport({ filename, data_base64, mapping: mapping ?? null }) }), []);
}

export async function importCustomersAction(
  filename: string,
  data_base64: string,
  mapping: Record<string, CustomerImportTarget>,
): Promise<Result<{ result: CustomerImportResult }>> {
  return run(async () => ({ result: await api.importCustomers({ filename, data_base64, mapping }) }), ["/customers"]);
}
