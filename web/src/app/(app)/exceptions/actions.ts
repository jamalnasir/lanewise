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
