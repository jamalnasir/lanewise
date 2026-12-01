import { ApiErrorState } from "@/components/ApiErrorState";
import { VehicleEditor } from "@/components/fleet/VehicleEditor";
import { api, type Company, type DriverPage } from "@/lib/api";

export const metadata = { title: "Add vehicle" };

export default async function NewVehiclePage() {
  let drivers: DriverPage;
  let company: Company;
  try {
    [drivers, company] = await Promise.all([api.drivers(), api.company()]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  return (
    <VehicleEditor
      drivers={drivers.items.map((d) => ({
        id: d.id,
        name: d.name,
        code: d.code,
      }))}
      terminals={company.locations.map((l) => l.name)}
    />
  );
}
