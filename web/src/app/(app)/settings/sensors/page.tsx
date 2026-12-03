import { ApiErrorState } from "@/components/ApiErrorState";
import { api, getMe, type DeviceT, type Me } from "@/lib/api";
import { canOperate, isAdmin } from "@/lib/roles";

import { SensorsManager } from "./SensorsManager";

export const metadata = { title: "Sensors" };

export default async function SensorsPage() {
  let me: Me;
  let devices: DeviceT[];
  try {
    [me, devices] = await Promise.all([getMe(), api.devices()]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  return <SensorsManager devices={devices} canAdmin={isAdmin(me.role)} canOperate={canOperate(me.role)} />;
}
