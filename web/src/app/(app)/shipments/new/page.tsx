import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { api, type CustomerPage, type DriverPage, type VehiclePage } from "@/lib/api";

import { NewShipmentForm } from "./NewShipmentForm";

export const metadata = { title: "New shipment" };

export default async function NewShipmentPage({ searchParams }: { searchParams: Promise<{ customer_id?: string }> }) {
  const { customer_id } = await searchParams;
  let customers: CustomerPage;
  let drivers: DriverPage;
  let vehicles: VehiclePage;
  try {
    [customers, drivers, vehicles] = await Promise.all([api.customers(200), api.drivers(), api.vehicles()]);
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
      initialCustomerId={customer_id}
      customers={customers.items.map((c) => ({
        id: c.id,
        name: c.name,
        contacts: c.contacts.map((p) => p.name),
        terms: c.payment_terms,
      }))}
      drivers={drivers.items.filter((d) => !d.onboarding).map((d) => ({ id: d.id, name: d.name, status: d.status, vehicle_id: d.vehicle?.id ?? null }))}
      vehicles={vehicles.items.filter((v) => v.status === "in_service").map((v) => ({ id: v.id, label: v.kind ? `${v.code} · ${v.kind}` : v.code }))}
    />
  );
}
