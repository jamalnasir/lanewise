import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { api, type CustomerPage, type ShipmentPage } from "@/lib/api";

import { InboxView } from "./InboxView";

export const metadata = { title: "Inbox" };

export default async function InboxPage() {
  let shipments: ShipmentPage;
  let customers: CustomerPage;
  try {
    [shipments, customers] = await Promise.all([api.shipments({ view: "active", limit: 200 }), api.customers(100)]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="CRM / Communication" title="Inbox" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const active = shipments.items.filter((s) => !["delivered", "cancelled", "draft"].includes(s.status));
  return <InboxView shipments={active} customers={customers.items} />;
}
