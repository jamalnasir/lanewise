import { ApiErrorState } from "@/components/ApiErrorState";
import { api, getMe, type CarrierAccounts, type CustomerPage, type Me, type ShopifyStores } from "@/lib/api";
import { canOperate, isAdmin } from "@/lib/roles";

import { IntegrationsManager } from "./IntegrationsManager";

export const metadata = { title: "Integrations" };

export default async function IntegrationsPage() {
  let me: Me;
  let data: ShopifyStores;
  let customers: CustomerPage;
  try {
    [me, data, customers] = await Promise.all([getMe(), api.shopifyStores(), api.customers(200)]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  // Carrier accounts get their own page; here they're one tile. If they can't be read, the tile is left out.
  const carriers: CarrierAccounts | null = await api.carrierAccounts().catch(() => null);
  // GPS / ELD connections are managed by owners and admins; others don't see the tiles' state.
  const telematics = isAdmin(me.role) ? await api.telematicsConnections().catch(() => null) : null;
  return (
    <IntegrationsManager
      data={data}
      customers={customers.items.map((c) => ({ id: c.id, name: c.name }))}
      carriers={carriers && { connected: carriers.accounts.length, attention: carriers.accounts.filter((a) => a.last_error).length }}
      telematics={telematics}
      canManage={isAdmin(me.role)}
      canSync={canOperate(me.role)}
    />
  );
}
