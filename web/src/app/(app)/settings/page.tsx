import { redirect } from "next/navigation";

import { getMe } from "@/lib/api";
import { isAdmin } from "@/lib/roles";

export default async function SettingsIndex() {
  const me = await getMe();
  redirect(isAdmin(me.role) ? "/settings/organization" : "/settings/notifications");
}
