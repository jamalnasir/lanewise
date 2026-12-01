import { ApiErrorState } from "@/components/ApiErrorState";
import { api, getMe, type AuthEvent, type Invitation, type Me, type Member } from "@/lib/api";
import { isAdmin } from "@/lib/roles";

import { TeamManager } from "./TeamManager";

export const metadata = { title: "Team & roles" };

export default async function TeamPage() {
  let me: Me;
  let members: Member[];
  let invitations: Invitation[];
  let events: AuthEvent[] = [];
  try {
    [me, members, invitations] = await Promise.all([getMe(), api.members(), api.invitations()]);
    if (isAdmin(me.role)) events = await api.events();
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  return (
    <TeamManager
      members={members}
      invitations={invitations}
      events={events}
      canManage={isAdmin(me.role)}
      workspaceName={me.organization.name}
    />
  );
}
