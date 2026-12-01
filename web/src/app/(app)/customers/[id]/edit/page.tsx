import { notFound } from "next/navigation";

import { ApiErrorState } from "@/components/ApiErrorState";
import { api, ApiError, type Customer, type Member } from "@/lib/api";

import { CustomerEditor } from "../../CustomerEditor";

export const metadata = { title: "Edit customer" };

export default async function EditCustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let customer: Customer;
  let members: Member[];
  try {
    [customer, members] = await Promise.all([api.customer(id), api.members().catch(() => [] as Member[])]);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 422)) notFound();
    return <ApiErrorState error={e} />;
  }
  return <CustomerEditor key={customer.id} customer={customer} members={members.map((m) => ({ id: m.user_id, name: m.name || m.email }))} />;
}
