import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import {
  api,
  getMe,
  type AIDraft,
  type ConversationDetail,
  type ConversationPage,
  type Customer,
  type Driver,
  type MessageTemplate,
} from "@/lib/api";
import { INBOX_TABS, isInboxTab, type InboxTab } from "@/lib/inbox";
import { canOperate } from "@/lib/roles";

import { InboxView, type ComposePreset } from "./InboxView";

export const metadata = { title: "Communication" };

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function InboxPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const q = one(sp.q);
  const archived = one(sp.archived) === "1";
  const wanted = one(sp.c);
  const compose: ComposePreset | null =
    one(sp.compose) === "1"
      ? { customerId: one(sp.customer_id), contactId: one(sp.contact_id), driverId: one(sp.driver_id) }
      : null;
  let me, page: ConversationPage, drafts: AIDraft[], templates: MessageTemplate[], customers: Customer[], drivers: Driver[];
  let detail: ConversationDetail | null = null;
  let tab: InboxTab = "customers";
  try {
    if (wanted) detail = await api.conversation(wanted).catch(() => null);
    // A deep link to a thread opens the tab it belongs to.
    const fromThread = INBOX_TABS.find((t) => t.kind === detail?.conversation.kind)?.id;
    tab = isInboxTab(one(sp.tab)) ? (one(sp.tab) as InboxTab) : (fromThread ?? "customers");
    const kind = INBOX_TABS.find((t) => t.id === tab)!.kind;
    [me, page, drafts, templates, customers, drivers] = await Promise.all([
      getMe(),
      // AI drafts tab: list the customer threads too, so a deep link still has a list behind it.
      api.conversations({ kind: kind ?? "customer", q, status: archived ? "archived" : "open", limit: 100 }),
      api.aiDrafts().then((r) => r.items),
      api.messageTemplates(),
      api.customers(200).then((r) => r.items),
      // Drivers to message, for roles that see the fleet (others message customers).
      api.drivers().then(
        (r) => r.items,
        () => [],
      ),
    ]);
    if (!detail && tab !== "ai" && page.items[0]) {
      detail = await api.conversation(page.items[0].id);
    }
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Network / Communication" title="Communication" />
        <ApiErrorState error={e} />
      </>
    );
  }
  return (
    <InboxView
      key={`${tab}:${detail?.conversation.id ?? one(sp.d)}`}
      tab={tab}
      q={q}
      archived={archived}
      items={page.items}
      total={page.total}
      counts={page.counts}
      detail={detail}
      drafts={drafts}
      selectedDraft={one(sp.d)}
      templates={templates}
      customers={customers}
      drivers={drivers}
      me={me.user.name}
      canWrite={canOperate(me.role)}
      compose={compose}
    />
  );
}
