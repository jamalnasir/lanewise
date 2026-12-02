"use server";

import { revalidatePath } from "next/cache";

import {
  ApiError,
  api,
  type AnalystInsight,
  type ReportOptions,
  type ReportPreview,
  type ReportSchedule,
  type ReportScheduleFields,
  type ReportScheduleIn,
} from "@/lib/api";
import { getTimeZone } from "@/lib/timezone";

export async function askAnalystAction(question: string, days: number, shipmentId?: string | null): Promise<{ ok: true; data: AnalystInsight } | { ok: false; error: string }> {
  try {
    return { ok: true, data: await api.askAnalyst(question, days, shipmentId, await getTimeZone()) };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

type R<T> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>, revalidate = false): Promise<R<T>> {
  try {
    const data = await fn();
    if (revalidate) revalidatePath("/analytics");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

/** Everything the Schedule a report dialog needs when it opens. */
export async function reportDialogAction(): Promise<R<{ options: ReportOptions; schedules: ReportSchedule[] }>> {
  return run(async () => {
    const [options, schedules] = await Promise.all([api.reportOptions(), api.reportSchedules()]);
    return { options, schedules };
  });
}

export async function reportPreviewAction(body: Partial<ReportScheduleFields>): Promise<R<ReportPreview>> {
  return run(() => api.reportPreview(body));
}

export async function scheduleReportAction(body: ReportScheduleIn): Promise<R<ReportSchedule>> {
  return run(() => api.scheduleReport(body), true);
}

export async function toggleReportScheduleAction(id: string, active: boolean): Promise<R<ReportSchedule>> {
  return run(() => api.updateReportSchedule(id, { active }), true);
}

export async function deleteReportScheduleAction(id: string): Promise<R<void>> {
  return run(() => api.deleteReportSchedule(id), true);
}

export async function sendReportNowAction(id: string): Promise<R<{ sent: number }>> {
  return run(() => api.sendReportNow(id));
}
