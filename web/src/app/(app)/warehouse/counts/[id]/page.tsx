import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { api, getMe, type CountT, type Me } from "@/lib/api";
import { canOperate } from "@/lib/roles";

import { CountScreen } from "./CountScreen";

export const metadata = { title: "Cycle count" };

export default async function CountPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let me: Me;
  let count: CountT;
  try {
    [me, count] = await Promise.all([getMe(), api.cycleCount(id)]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Operations / Warehouse" title="Cycle count" back="/warehouse?tab=counts" />
        <ApiErrorState error={e} />
      </>
    );
  }
  return (
    <>
      <Topbar breadcrumb={`Warehouse ${count.warehouse_code} / Cycle counts`} title={count.number} back="/warehouse?tab=counts" />
      <CountScreen initial={count} canWork={canOperate(me.role)} />
    </>
  );
}
