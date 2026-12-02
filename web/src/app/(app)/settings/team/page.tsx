import { ApiErrorState } from "@/components/ApiErrorState";
import { api, getMe, type AIPolicy, type AuthEvent, type Invitation, type Me, type Member } from "@/lib/api";
import { isAdmin } from "@/lib/roles";

import { TeamManager } from "./TeamManager";

export const metadata = { title: "Team & roles" };

/** Which agent approvals each person handles (Settings › AI › approvers), by user id. */
function approvalsByUser(policy: AIPolicy | null): Record<string, { area: string; backup: boolean }[]> {
  const out: Record<string, { area: string; backup: boolean }[]> = {};
  for (const a of policy?.approvers ?? []) {
    if (a.user_id) (out[a.user_id] ??= []).push({ area: a.label, backup: false });
    if (a.backup_id) (out[a.backup_id] ??= []).push({ area: a.label, backup: true });
  }
  return out;
}

export default async function TeamPage() {
  let me: Me;
  let members: Member[];
  let invitations: Invitation[];
  let events: AuthEvent[] = [];
  let policy: AIPolicy | null;
  try {
    [me, members, invitations, policy] = await Promise.all([getMe(), api.members(), api.invitations(), api.aiPolicy().catch(() => null)]);
    if (isAdmin(me.role)) events = await api.events();
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  return (
    <TeamManager
      members={members}
      invitations={invitations}
      events={events}
      approvals={approvalsByUser(policy)}
      canManage={isAdmin(me.role)}
      workspaceName={me.organization.name}
    />
  );
}
