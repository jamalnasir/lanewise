import { ApiErrorState } from "@/components/ApiErrorState";
import { api, getMe, type CarrierAccounts, type Me } from "@/lib/api";
import { isAdmin } from "@/lib/roles";

import { CarriersManager } from "./CarriersManager";

export const metadata = { title: "Carriers" };

export default async function CarriersPage() {
  let me: Me;
  let data: CarrierAccounts;
  try {
    [me, data] = await Promise.all([getMe(), api.carrierAccounts()]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  return <CarriersManager data={data} canManage={isAdmin(me.role)} />;
}
