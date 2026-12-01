import { ApiErrorState } from "@/components/ApiErrorState";
import { api, getMe, type AISettings, type Me } from "@/lib/api";
import { isAdmin } from "@/lib/roles";

import { AISettingsForm } from "./AISettingsForm";

export const metadata = { title: "AI & automation" };

export default async function AISettingsPage() {
  let me: Me;
  let settings: AISettings;
  try {
    [me, settings] = await Promise.all([getMe(), api.aiSettings()]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  return <AISettingsForm settings={settings} canManage={isAdmin(me.role)} />;
}
