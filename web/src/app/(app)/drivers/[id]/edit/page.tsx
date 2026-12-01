import { notFound } from "next/navigation";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DriverEditor } from "@/components/fleet/DriverEditor";
import { api, ApiError, type Company, type DriverDetail, type VehiclePage } from "@/lib/api";

export const metadata = { title: "Edit driver" };

export default async function EditDriverPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let driver: DriverDetail;
  let vehicles: VehiclePage;
  let company: Company;
  try {
    [driver, vehicles, company] = await Promise.all([api.driver(id), api.vehicles(), api.company()]);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 422)) notFound();
    return <ApiErrorState error={e} />;
  }
  return <DriverEditor driver={driver} vehicles={vehicles.items.map((v) => ({ id: v.id, code: v.code, kind: v.kind }))} terminals={company.locations.map((l) => l.name)} />;
}
