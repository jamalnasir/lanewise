"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type ExceptionRuleIn, type ExceptionRules } from "@/lib/api";

export async function saveExceptionRulesAction(rules: ExceptionRuleIn[]): Promise<{ ok: true; data: ExceptionRules } | { ok: false; error: string }> {
  try {
    const data = await api.saveExceptionRules(rules);
    revalidatePath("/", "layout"); // the exceptions badge and home page read the same list
    return { ok: true, data };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

/** The dialog sends the form fields as JSON plus the photo files; photos go on base64-encoded. */
export async function logExceptionAction(form: FormData): Promise<{ ok: true; done: string[] } | { ok: false; error: string }> {
  const payload = JSON.parse(String(form.get("payload") ?? "{}"));
  const photos = [];
  for (const f of form.getAll("photos")) {
    if (!(f instanceof File) || f.size === 0) continue;
    if (f.size > 10 * 1024 * 1024) return { ok: false, error: `${f.name}: photos can be up to 10 MB` };
    photos.push({ filename: f.name, content_type: f.type || "image/jpeg", data_base64: Buffer.from(await f.arrayBuffer()).toString("base64") });
  }
  try {
    const r = await api.logException({ ...payload, photos });
    revalidatePath("/", "layout");
    return { ok: true, done: r.done };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function resolveReportedAction(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await api.resolveReportedException(id);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}
