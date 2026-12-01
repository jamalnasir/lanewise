import { notFound } from "next/navigation";

import { ApiErrorState } from "@/components/ApiErrorState";
import { VehicleEditor } from "@/components/fleet/VehicleEditor";
import { api, ApiError, type Company, type DriverPage, type VehicleDetail } from "@/lib/api";

export const metadata = { title: "Edit vehicle" };

export default async function EditVehiclePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let vehicle: VehicleDetail;
  let drivers: DriverPage;
  let company: Company;
  try {
    [vehicle, drivers, company] = await Promise.all([api.vehicle(id), api.drivers(), api.company()]);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 422)) notFound();
    return <ApiErrorState error={e} />;
  }
  return (
    <VehicleEditor
      vehicle={vehicle}
      drivers={drivers.items.map((d) => ({
        id: d.id,
        name: d.name,
        code: d.code,
      }))}
      terminals={company.locations.map((l) => l.name)}
    />
  );
}
