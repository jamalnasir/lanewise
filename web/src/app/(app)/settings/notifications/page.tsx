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
  return (
    <>
      <div className="mb-5">
        <h2 className="text-[20px] font-medium tracking-[-0.01em]">Notifications</h2>
        <p className="text-[14px] text-muted">
          Choose what reaches you and where. Quiet hours and digests keep routine updates from drowning out what&apos;s urgent.
        </p>
      </div>
      <NotificationsForm prefs={prefs} sessions={sessions} roleName={roleLabel(me.role)} />
    </>
  );
}
