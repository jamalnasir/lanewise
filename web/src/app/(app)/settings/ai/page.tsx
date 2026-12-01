import { ApiErrorState } from "@/components/ApiErrorState";
import { api, getMe, type AIPolicy, type AISettings, type Me, type Member } from "@/lib/api";
import { canOperate, isAdmin } from "@/lib/roles";

import { AISettingsForm } from "./AISettingsForm";
import { AutonomyPolicyForm } from "./AutonomyPolicyForm";

export const metadata = { title: "AI & automation" };

export default async function AISettingsPage() {
  let me: Me;
  let settings: AISettings;
  let policy: AIPolicy;
  let members: Member[];
  try {
    [me, settings, policy, members] = await Promise.all([getMe(), api.aiSettings(), api.aiPolicy(), api.members()]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  return (
    <div className="space-y-8">
      {/* Only people who can act on a suggestion can approve one: read-only members are left out. */}
      <AutonomyPolicyForm policy={policy} members={members.filter((m) => canOperate(m.role))} canManage={isAdmin(me.role)} />
      <AISettingsForm settings={settings} canManage={isAdmin(me.role)} />
    </div>
  );
}
