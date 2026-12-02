import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { api, getMe, type Me, type PickListT } from "@/lib/api";
import { canOperate } from "@/lib/roles";

import { PickScreen } from "./PickScreen";

export const metadata = { title: "Pick list" };

export default async function PickPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let me: Me;
  let pl: PickListT;
  try {
    [me, pl] = await Promise.all([getMe(), api.pickList(id)]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Operations / Warehouse" title="Pick list" back="/warehouse?tab=picks" />
        <ApiErrorState error={e} />
      </>
    );
  }
  return (
    <>
      <Topbar breadcrumb={`Warehouse ${pl.warehouse_code} / Pick lists`} title={pl.number} back="/warehouse?tab=picks" />
      <PickScreen initial={pl} canWork={canOperate(me.role)} />
    </>
  );
}
