import { ApiErrorState } from "@/components/ApiErrorState";
import { DriverEditor } from "@/components/fleet/DriverEditor";
import { api, type Company, type VehiclePage } from "@/lib/api";

export const metadata = { title: "Add driver" };

export default async function NewDriverPage() {
  let vehicles: VehiclePage;
  let company: Company;
  try {
    [vehicles, company] = await Promise.all([api.vehicles(), api.company()]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  return <DriverEditor vehicles={vehicles.items.map((v) => ({ id: v.id, code: v.code, kind: v.kind }))} terminals={company.locations.map((l) => l.name)} />;
}
