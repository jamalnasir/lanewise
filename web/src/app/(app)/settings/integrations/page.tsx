import { ApiErrorState } from "@/components/ApiErrorState";
import { api, getMe, type CustomerPage, type Me, type ShopifyStores } from "@/lib/api";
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
  return (
    <IntegrationsManager
      data={data}
      customers={customers.items.map((c) => ({ id: c.id, name: c.name }))}
      canManage={isAdmin(me.role)}
      canSync={canOperate(me.role)}
    />
  );
}
