"use client";

import clsx from "clsx";
import { BarChart3, CalendarClock, Check, ChevronDown, Clock3, Pause, Play, Send, ShieldCheck, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";

import { toast } from "@/components/shell/Toaster";
import { AgentOrb, Avatar } from "@/components/ui";
import type { ReportOptions, ReportPreview, ReportSchedule } from "@/lib/api";

import {
  deleteReportScheduleAction,
  reportDialogAction,
  reportPreviewAction,
  scheduleReportAction,
  sendReportNowAction,
  toggleReportScheduleAction,
} from "@/app/(app)/analytics/actions";

type Frequency = "daily" | "weekly" | "monthly";
type Format = "pdf" | "xlsx" | "csv" | "link";
type Report = "operations" | "on_time" | "revenue";

const WEEKDAYS = ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"];
const TIMES = Array.from({ length: 34 }, (_, i) => {
  const mins = 5 * 60 + i * 30; // 5:00 AM to 9:30 PM
  return `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
});
const FORMATS: [Format, string][] = [
  ["pdf", "PDF"],
  ["xlsx", "Excel"],
  ["csv", "CSV"],
  ["link", "Link only"],
];

function clock(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

function ordinal(n: number) {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${s}`;
}

/** "Mon, Oct 5 at 7:00 AM" in the schedule's time zone. */
function firstRun(iso: string, tz: string) {
  const d = new Date(iso);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(d);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(d);
  return `${day} at ${time}`;
}

function zoneAbbr(tz: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? tz;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="mb-2 text-[13px] text-ink-2">{label}</p>
      {children}
    </div>
  );
}

const box = "relative flex h-12 items-center gap-2.5 rounded-2xl bg-panel px-4 text-[14px]";
const bareSelect = "absolute inset-0 cursor-pointer opacity-0";

function Recipients({ options, value, onChange }: { options: ReportOptions; value: string[]; onChange: (ids: string[]) => void }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const byId = useMemo(() => new Map(options.members.map((m) => [m.user_id, m])), [options.members]);
  const matches = options.members.filter((m) => !value.includes(m.user_id) && `${m.name} ${m.email}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 6);
  return (
    <div className="relative">
      <div className="flex min-h-12 flex-wrap items-center gap-2 rounded-2xl border border-line p-1.5" onClick={() => input.current?.focus()}>
        {value.map((id) => {
          const m = byId.get(id);
          if (!m) return null;
          return (
            <span key={id} className="flex h-9 items-center gap-2 rounded-full bg-panel py-1 pr-2 pl-1 text-[13px] font-medium">
              <Avatar name={m.name} size={26} />
              {m.name}
              <button type="button" onClick={() => onChange(value.filter((x) => x !== id))} className="rounded-full p-0.5 text-muted hover:bg-white hover:text-ink" aria-label={`Remove ${m.name}`}>
                <X size={14} />
              </button>
            </span>
          );
        })}
        <input
          ref={input}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && matches[0]) {
              e.preventDefault();
              onChange([...value, matches[0].user_id]);
              setQ("");
            }
            if (e.key === "Backspace" && !q && value.length) onChange(value.slice(0, -1));
          }}
          placeholder="Add people"
          aria-label="Add people"
          className="h-9 min-w-[120px] flex-1 bg-transparent px-2 text-[14px] outline-none placeholder:text-faint"
        />
      </div>
      {open && matches.length > 0 && (
        <ul className="absolute top-full right-0 left-0 z-10 mt-1 overflow-hidden rounded-2xl border border-line bg-white py-1 shadow-pop">
          {matches.map((m) => (
            <li key={m.user_id}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange([...value, m.user_id]);
                  setQ("");
                }}
                className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-[13px] hover:bg-panel"
              >
                <Avatar name={m.name} size={26} />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{m.name}</span>
                  <span className="block truncate text-[12px] text-muted">{m.email}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && matches.length === 0 && q.trim() && <p className="mt-1 px-2 text-[12px] text-muted">Only teammates can receive reports. Invite people in Settings › Team.</p>}
    </div>
  );
}

function Existing({ schedules, onChanged }: { schedules: ReportSchedule[]; onChanged: (s: ReportSchedule[]) => void }) {
  const [pending, start] = useTransition();
  if (!schedules.length) return null;
  const act = (fn: () => Promise<{ ok: boolean; error?: string }>, after: (list: ReportSchedule[]) => ReportSchedule[], done: string) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) return toast("Couldn't do that", r.error);
      onChanged(after(schedules));
      toast(done);
    });
  return (
    <details className="rounded-2xl border border-line px-4 py-3 text-[13px]">
      <summary className="cursor-pointer font-medium">
        Already scheduled · {schedules.length}
      </summary>
      <ul className={clsx("mt-3 space-y-2", pending && "opacity-60")}>
        {schedules.map((s) => (
          <li key={s.id} className="flex items-center gap-3 rounded-xl bg-panel px-3 py-2">
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate font-medium">
                {s.name} {!s.active && <span className="font-normal text-muted">· paused</span>}
              </span>
              <span className="block truncate text-[12px] text-muted">
                {s.schedule} · {s.recipients.map((r) => r.name).join(", ") || "no one on the team"} · {FORMATS.find(([f]) => f === s.format)?.[1] ?? s.format}
                {s.last_error ? ` · ${s.last_error}` : ""}
              </span>
            </span>
            {s.can_edit && (
              <>
                <button type="button" title="Send now" aria-label={`Send ${s.name} now`} disabled={pending} className="rounded-full p-1.5 text-muted hover:bg-white hover:text-ink" onClick={() => act(() => sendReportNowAction(s.id), (l) => l, "Report sent")}>
                  <Send size={14} />
                </button>
                <button
                  type="button"
                  title={s.active ? "Pause" : "Resume"}
                  aria-label={s.active ? `Pause ${s.name}` : `Resume ${s.name}`}
                  disabled={pending}
                  className="rounded-full p-1.5 text-muted hover:bg-white hover:text-ink"
                  onClick={() => act(() => toggleReportScheduleAction(s.id, !s.active), (l) => l.map((x) => (x.id === s.id ? { ...x, active: !s.active } : x)), s.active ? "Report paused" : "Report resumed")}
                >
                  {s.active ? <Pause size={14} /> : <Play size={14} />}
                </button>
                <button
                  type="button"
                  title="Remove"
                  aria-label={`Remove ${s.name}`}
                  disabled={pending}
                  className="rounded-full p-1.5 text-muted hover:bg-white hover:text-bad"
                  onClick={() => {
                    if (confirm(`Stop sending ${s.name}?`)) act(() => deleteReportScheduleAction(s.id), (l) => l.filter((x) => x.id !== s.id), "Report removed");
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Dialog({ onClose }: { onClose: () => void }) {
  const [options, setOptions] = useState<ReportOptions | null>(null);
  const [schedules, setSchedules] = useState<ReportSchedule[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [report, setReport] = useState<Report>("operations");
  const [frequency, setFrequency] = useState<Frequency>("weekly");
  const [weekday, setWeekday] = useState(0);
  const [monthDay, setMonthDay] = useState(1);
  const [time, setTime] = useState("07:00");
  const [recipients, setRecipients] = useState<string[]>([]);
  const [format, setFormat] = useState<Format>("pdf");
  const [summary, setSummary] = useState(true);
  const [preview, setPreview] = useState<ReportPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSave] = useTransition();

  useEffect(() => {
    let live = true;
    reportDialogAction().then((r) => {
      if (!live) return;
      if (!r.ok) return setLoadError(r.error);
      setOptions(r.data.options);
      setSchedules(r.data.schedules);
      setRecipients([r.data.options.me]);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    reportPreviewAction({ report, frequency, weekday, month_day: monthDay, send_time: time }).then((r) => {
      if (live && r.ok) setPreview(r.data);
    });
    return () => {
      live = false;
    };
  }, [report, frequency, weekday, monthDay, time]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const tz = options?.time_zone ?? "UTC";
  const submit = () => {
    setError(null);
    if (!recipients.length) return setError("Add at least one person to send it to");
    startSave(async () => {
      const r = await scheduleReportAction({
        report,
        frequency,
        weekday,
        month_day: monthDay,
        send_time: time,
        time_zone: tz,
        recipients,
        format,
        include_summary: summary,
      });
      if (!r.ok) return setError(r.error);
      toast("Report scheduled", `${r.data.name} · ${r.data.schedule}`);
      onClose();
    });
  };

  const name = (k: string) => `${frequency[0]!.toUpperCase()}${frequency.slice(1)} ${(options?.reports[k] ?? k).toLowerCase()}`;
  const dayLabel = frequency === "weekly" ? WEEKDAYS[weekday] : frequency === "monthly" ? `The ${ordinal(monthDay)}` : "Every day";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal aria-labelledby="schedule-title">
      <button className="absolute inset-0 bg-ink/25 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      <div className="relative flex max-h-[calc(100dvh-2rem)] w-full max-w-[640px] flex-col overflow-hidden rounded-[32px] bg-white shadow-pop">
        <div className="space-y-6 overflow-y-auto px-9 pt-9 pb-6">
          <div className="flex items-start gap-4">
            <div className="flex-1">
              <h2 id="schedule-title" className="text-[30px] leading-9 font-normal tracking-[-0.03em]">
                Schedule a report
              </h2>
              <p className="mt-2 text-[15px] leading-6 text-ink-2">Send this view to your team on a schedule. Everyone gets the same numbers you see here.</p>
            </div>
            <button type="button" onClick={onClose} className="-mt-1 -mr-2 rounded-full p-2 hover:bg-panel" aria-label="Close">
              <X size={22} />
            </button>
          </div>

          {loadError && <p className="rounded-xl bg-bad-bg px-3.5 py-2.5 text-[13px] text-bad">{loadError}</p>}

          <Field label="Report">
            <label className={box}>
              <BarChart3 size={17} className="shrink-0 text-ink-2" />
              <span className="flex-1">{name(report)}</span>
              <ChevronDown size={18} className="text-muted" />
              <select aria-label="Report" value={report} onChange={(e) => setReport(e.target.value as Report)} className={bareSelect}>
                {Object.keys(options?.reports ?? { operations: "", on_time: "", revenue: "" }).map((k) => (
                  <option key={k} value={k}>
                    {name(k)}
                  </option>
                ))}
              </select>
            </label>
          </Field>

          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Frequency">
              <div role="radiogroup" aria-label="Frequency" className="flex h-14 rounded-full bg-panel p-1.5">
                {(["daily", "weekly", "monthly"] as Frequency[]).map((f) => (
                  <button
                    key={f}
                    type="button"
                    role="radio"
                    aria-checked={frequency === f}
                    onClick={() => setFrequency(f)}
                    className={clsx("flex-1 rounded-full text-[14px] capitalize", frequency === f ? "bg-white font-medium shadow-card" : "text-ink-2 hover:text-ink")}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Send at">
              <div className={clsx(box, "h-14 pr-3")}>
                <Clock3 size={17} className="shrink-0 text-ink-2" />
                <span className="flex min-w-0 flex-1 items-center">
                  {frequency !== "daily" ? (
                    <label className="relative truncate">
                      {dayLabel}
                      <select
                        aria-label={frequency === "weekly" ? "Day of the week" : "Day of the month"}
                        value={frequency === "weekly" ? weekday : monthDay}
                        onChange={(e) => (frequency === "weekly" ? setWeekday(Number(e.target.value)) : setMonthDay(Number(e.target.value)))}
                        className={bareSelect}
                      >
                        {frequency === "weekly"
                          ? WEEKDAYS.map((d, i) => (
                              <option key={d} value={i}>
                                {d}
                              </option>
                            ))
                          : Array.from({ length: 28 }, (_, i) => (
                              <option key={i} value={i + 1}>
                                The {ordinal(i + 1)} of each month
                              </option>
                            ))}
                      </select>
                    </label>
                  ) : (
                    <span>{dayLabel}</span>
                  )}
                  <span className="px-1.5 text-muted">·</span>
                  <label className="relative truncate">
                    {clock(time)} {zoneAbbr(tz)}
                    <select aria-label="Time" value={time} onChange={(e) => setTime(e.target.value)} className={bareSelect}>
                      {TIMES.map((t) => (
                        <option key={t} value={t}>
                          {clock(t)}
                        </option>
                      ))}
                    </select>
                  </label>
                </span>
                <ChevronDown size={18} className="shrink-0 text-muted" />
              </div>
            </Field>
          </div>

          <Field label="Send to">{options ? <Recipients options={options} value={recipients} onChange={setRecipients} /> : <div className="h-12 animate-pulse rounded-2xl bg-panel" />}</Field>

          <Field label="Format">
            <div role="radiogroup" aria-label="Format" className="flex flex-wrap gap-2">
              {FORMATS.map(([k, l]) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={format === k}
                  onClick={() => setFormat(k)}
                  className={clsx("flex h-11 items-center gap-2 rounded-full px-5 text-[14px]", format === k ? "bg-ink font-medium text-white" : "border border-line text-ink-2 hover:bg-panel")}
                >
                  {format === k && <Check size={16} />} {l}
                </button>
              ))}
            </div>
          </Field>

          <section className="rounded-3xl bg-brand-50 p-5">
            <div className="flex items-start gap-4">
              <AgentOrb size={30} />
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-medium">Add a written summary at the top</p>
                <p className="text-[13px] text-muted">Written by the Operations analyst from the same numbers. Nothing in it is estimated.</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={summary}
                aria-label="Add a written summary"
                onClick={() => setSummary((v) => !v)}
                className={clsx("relative mt-1 h-7 w-12 shrink-0 rounded-full transition-colors", summary ? "bg-brand" : "bg-line-strong")}
              >
                <span className={clsx("absolute top-1 h-5 w-5 rounded-full bg-white shadow-sm transition-all", summary ? "left-6" : "left-1")} />
              </button>
            </div>
            {summary && (
              <div className="mt-4 rounded-2xl bg-white px-5 py-4">
                <p className="text-[12px] font-medium tracking-[0.06em] text-muted uppercase">Preview · {preview ? preview.period : "…"}</p>
                <p className={clsx("mt-2 text-[15px] leading-6", !preview && "text-muted")}>{preview ? preview.summary : "Reading the numbers…"}</p>
              </div>
            )}
          </section>

          <Existing schedules={schedules} onChanged={setSchedules} />
          {error && <p className="rounded-xl bg-bad-bg px-3.5 py-2.5 text-[13px] text-bad">{error}</p>}
        </div>

        <footer className="flex flex-wrap items-center gap-3 border-t border-line px-9 py-5">
          <p className="flex min-w-0 flex-1 items-center gap-2 text-[13px] text-muted">
            <ShieldCheck size={16} className="shrink-0" />
            {preview ? `First one goes out ${firstRun(preview.first_run_at, tz)}` : "Working out the first send…"}
          </p>
          <button type="button" onClick={onClose} className="h-12 rounded-full border border-line-strong px-6 text-[15px] font-medium hover:bg-panel">
            Cancel
          </button>
          <button type="button" onClick={submit} disabled={saving || !options} className="h-12 rounded-full bg-brand px-7 text-[15px] font-medium text-white hover:bg-brand-600 disabled:opacity-60">
            {saving ? "Scheduling…" : "Schedule report"}
          </button>
        </footer>
      </div>
    </div>
  );
}

/** A button that opens the Schedule a report dialog (Analytics topbar and the analyst panel). */
export function ScheduleReportButton({ className, children, icon = true }: { className?: string; children?: ReactNode; icon?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className}>
        {icon && <CalendarClock size={16} />} {children ?? "Schedule report"}
      </button>
      {open && <Dialog onClose={() => setOpen(false)} />}
    </>
  );
}
