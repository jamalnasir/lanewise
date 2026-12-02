import { ApiErrorState } from "@/components/ApiErrorState";
import { SettingsHeader } from "@/components/settings/ui";
import { api, getMe, type ApiKey, type ApiRequestLog, type WebhookEndpoint, type WebhookTopic } from "@/lib/api";
import { isAdmin } from "@/lib/roles";

import { DevelopersManager } from "./DevelopersManager";

export const metadata = { title: "API and webhooks" };

export default async function DevelopersPage() {
  const me = await getMe();
  if (!isAdmin(me.role)) {
    return (
      <>
        <SettingsHeader title="API and webhooks" subtitle="Connect other systems to Lanewise." />
        <p className="rounded-3xl bg-panel p-6 text-[13px] text-muted">Owners and admins manage API keys and webhooks.</p>
      </>
    );
  }
  let data: [ApiKey[], WebhookEndpoint[], WebhookTopic[]];
  try {
    data = await Promise.all([api.apiKeys(), api.webhooks(), api.webhookTopics()]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  const [keys, endpoints, topics] = data;
  // The log is extra: if it can't load, the page still works and the card offers Refresh.
  const requests: ApiRequestLog | null = await api.apiRequestLog().catch(() => null);
  return <DevelopersManager keys={keys} endpoints={endpoints} topics={topics} requests={requests} />;
}
