import { ApiErrorState } from "@/components/ApiErrorState";
import { api, getMe, type DeviceT, type Me, type SensorAlertSettingsT } from "@/lib/api";
import { canOperate, isAdmin } from "@/lib/roles";

import { SensorsManager } from "./SensorsManager";

export const metadata = { title: "Sensors" };

export default async function SensorsPage() {
  let me: Me;
  let devices: DeviceT[];
  let alerts: SensorAlertSettingsT;
  try {
    [me, devices, alerts] = await Promise.all([getMe(), api.devices(), api.sensorAlerts()]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  return <SensorsManager devices={devices} alerts={alerts} canAdmin={isAdmin(me.role)} canOperate={canOperate(me.role)} />;
}
