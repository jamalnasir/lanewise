import { ApiErrorState } from "@/components/ApiErrorState";
import { api, getMe, type Me, type NotificationPrefs, type SessionInfo } from "@/lib/api";
import { roleLabel } from "@/lib/roles";

import { NotificationsForm } from "./NotificationsForm";

export const metadata = { title: "Notifications" };

export default async function NotificationsPage() {
  let prefs: NotificationPrefs;
  let sessions: SessionInfo[];
  let me: Me;
  try {
    [prefs, sessions, me] = await Promise.all([api.notificationPrefs(), api.sessions(), getMe()]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  return <NotificationsForm prefs={prefs} sessions={sessions} roleName={roleLabel(me.role)} />;
}
