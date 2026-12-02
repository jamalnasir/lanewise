import { ApiErrorState } from "@/components/ApiErrorState";
import { api, getMe, type CustomerPage, type Me, type ShippingRule, type ShippingRuleCatalog } from "@/lib/api";
import { isAdmin } from "@/lib/roles";

import { ShippingRulesManager } from "./ShippingRulesManager";

export const metadata = { title: "Shipping rules" };

export default async function ShippingRulesPage() {
  let data: [Me, ShippingRule[], ShippingRuleCatalog, CustomerPage];
  try {
    data = await Promise.all([getMe(), api.shippingRules(), api.shippingRuleCatalog(), api.customers(200)]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  const [me, rules, catalog, customers] = data;
  return (
    <ShippingRulesManager
      rules={rules}
      catalog={catalog}
      customers={customers.items.map((c) => ({ id: c.id, name: c.name }))}
      canEdit={isAdmin(me.role) || me.role === "operations_manager"}
    />
  );
}
