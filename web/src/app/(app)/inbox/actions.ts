"use server";

import { revalidatePath } from "next/cache";

import {
  ApiError,
  api,
  type ConversationDetail,
  type ConversationIn,
  type MessageTemplate,
  type MessageTemplateIn,
  type RenderIn,
  type RenderedTemplate,
  type ReplyDraft,
} from "@/lib/api";
import type { Tone } from "@/lib/inbox";

type Fail = { ok: false; error: string };

async function attempt<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | Fail> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

function refresh() {
  revalidatePath("/inbox");
  revalidatePath("/", "layout"); // the sidebar's unread badge
}

export async function replyAction(
  id: string,
  body: string,
  templateId: string | null,
): Promise<{ ok: true; detail: ConversationDetail } | Fail> {
  const r = await attempt(() => api.replyConversation(id, { body, template_id: templateId }));
  if (!r.ok) {
    refresh(); // a failed send is kept on the thread
    return r;
  }
  refresh();
  return { ok: true, detail: r.value };
}

export async function noteAction(id: string, body: string): Promise<{ ok: true } | Fail> {
  const r = await attempt(() => api.noteConversation(id, body));
  if (!r.ok) return r;
  refresh();
  return { ok: true };
}

export async function updateConversationAction(
  id: string,
  patch: { unread?: boolean; status?: "open" | "archived" },
): Promise<{ ok: true } | Fail> {
  const r = await attempt(() => api.updateConversation(id, patch));
  if (!r.ok) return r;
  refresh();
  return { ok: true };
}

export async function draftAction(id: string, tone: Tone): Promise<{ ok: true; draft: ReplyDraft } | Fail> {
  const r = await attempt(() => api.draftReply(id, tone));
  return r.ok ? { ok: true, draft: r.value } : r;
}

export async function draftNewAction(body: {
  tone: Tone;
  contact_id?: string | null;
  driver_id?: string | null;
  shipment_id?: string | null;
}): Promise<{ ok: true; draft: ReplyDraft } | Fail> {
  const r = await attempt(() => api.draftNewMessage(body));
  return r.ok ? { ok: true, draft: r.value } : r;
}

export async function createConversationAction(body: ConversationIn): Promise<{ ok: true; id: string } | Fail> {
  const r = await attempt(() => api.createConversation(body));
  if (!r.ok) return r;
  refresh();
  return { ok: true, id: r.value.conversation.id };
}

export async function renderTemplateAction(
  body: Partial<RenderIn>,
): Promise<{ ok: true; rendered: RenderedTemplate } | Fail> {
  const r = await attempt(() => api.renderTemplate({ subject: "", body: "", sample: false, ...body }));
  return r.ok ? { ok: true, rendered: r.value } : r;
}

export async function saveTemplateAction(
  id: string | null,
  body: MessageTemplateIn,
): Promise<{ ok: true; template: MessageTemplate } | Fail> {
  const r = await attempt(() => (id ? api.updateMessageTemplate(id, body) : api.createMessageTemplate(body)));
  if (!r.ok) return r;
  revalidatePath("/inbox");
  return { ok: true, template: r.value };
}

export async function deleteTemplateAction(id: string): Promise<{ ok: true } | Fail> {
  const r = await attempt(() => api.deleteMessageTemplate(id));
  if (!r.ok) return r;
  revalidatePath("/inbox");
  return { ok: true };
}

export type ShipmentOption = { id: string; number: string; label: string };

/** Recent shipments to write about: a customer's, or the active loads a driver is on. */
export async function recipientShipmentsAction(
  who: { customerId: string } | { driverName: string },
): Promise<{ ok: true; items: ShipmentOption[] } | Fail> {
  const r = await attempt(() =>
    "customerId" in who
      ? api.shipments({ customer_id: who.customerId, view: "all", limit: 15 })
      : api.shipments({ view: "active", limit: 200 }),
  );
  if (!r.ok) return r;
  const rows = "customerId" in who ? r.value.items : r.value.items.filter((s) => s.driver_name === who.driverName);
  return {
    ok: true,
    items: rows.slice(0, 15).map((s) => ({
      id: s.id,
      number: s.number,
      label: `${s.number} · ${s.origin_city} → ${s.destination_city} · ${s.status.replace(/_/g, " ")}`,
    })),
  };
}
