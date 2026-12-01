import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { api, type CustomerPage } from "@/lib/api";

import { NewShipmentForm } from "./NewShipmentForm";

export const metadata = { title: "New shipment" };

export default async function NewShipmentPage() {
  let customers: CustomerPage;
  try {
    customers = await api.customers(200);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Shipments / New" title="New shipment" back="/shipments" />
        <ApiErrorState error={e} />
      </>
    );
  }
  return (
    <NewShipmentForm
      customers={customers.items.map((c) => ({
        id: c.id,
        name: c.name,
        contacts: c.contacts.map((p) => p.name),
        terms: c.payment_terms,
      }))}
    />
  );
}
