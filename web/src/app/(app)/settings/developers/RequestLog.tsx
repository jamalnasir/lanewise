"use client";

import clsx from "clsx";
import { Check, ChevronRight, Copy, FlaskConical, RefreshCw, Search } from "lucide-react";
import { Fragment, useEffect, useRef, useState, useTransition } from "react";

import { SettingsCard, tableFrame, theadRow } from "@/components/settings/ui";
import { useTimeZone } from "@/components/TimeZone";
import type { ApiKey, ApiRequestEntry, ApiRequestFilter, ApiRequestLog } from "@/lib/api";
import { fmtDateWith, timeAgo } from "@/lib/format";

import { apiRequestLogAction } from "./actions";

const METHOD: Record<string, string> = {
  GET: "text-ok",
  POST: "text-brand",
  PUT: "text-warn",
  PATCH: "text-warn",
  DELETE: "text-bad",
};

function StatusPill({ status }: { status: number }) {
  const tone = status >= 500 ? "bg-bad text-white" : status === 429 || status >= 400 ? "bg-warn-bg text-warn" : "bg-ok-bg text-ok";
  return <span className={clsx("num rounded-md px-1.5 py-0.5 font-mono text-[11.5px] font-semibold", tone)}>{status}</span>;
}

function CopyText({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={async (e) => {
        e.stopPropagation();
        await navigator.clipboard.writeText(text).catch(() => undefined);
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[12px] text-ink hover:bg-panel-2"
      title="Copy"
    >
      {text} {done ? <Check size={12} className="text-ok" /> : <Copy size={12} className="text-muted" />}
    </button>
  );
}

function Detail({ r, tz }: { r: ApiRequestEntry; tz: string }) {
  const rows: [string, React.ReactNode][] = [
    ["Request ID", <CopyText key="id" text={r.request_id} />],
    [
      "When",
      fmtDateWith(r.created_at, tz, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" }),
    ],
    ["Request", <code key="u" className="font-mono text-[12px] break-all">{`${r.method} ${r.path}${r.query ? `?${r.query}` : ""}`}</code>],
    ["Key", `${r.key_name}${r.key_mode === "test" ? " (test)" : ""}${r.key_revoked ? " · revoked" : ""}`],
    ["API version", r.api_version || "—"],
    ["Caller", `${r.ip || "unknown"}${r.user_agent ? ` · ${r.user_agent}` : ""}`],
  ];
  if (r.deprecated)
    rows.push([
      "Deprecated",
      <a key="d" href="/developers/changelog#deprecations" target="_blank" className="text-warn hover:underline">
        This endpoint is deprecated: see the changelog
      </a>,
    ]);
  if (r.error)
    rows.push([
      "Error",
      <span key="e" className="text-bad">
        {r.error}
      </span>,
    ]);
  return (
    <dl className="grid gap-x-6 gap-y-2 rounded-xl bg-panel p-4 text-[12.5px] sm:grid-cols-[120px_minmax(0,1fr)]">
      {rows.map(([k, v]) => (
        <Fragment key={k}>
          <dt className="text-muted">{k}</dt>
          <dd className="min-w-0 text-ink-2">{v}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** Recent calls made with the company's API keys: filter, open one for its details, page back. */
export function RequestLog({ keys, initial, initialKey }: { keys: ApiKey[]; initial: ApiRequestLog | null; initialKey?: string }) {
  const tz = useTimeZone();
  const [filter, setFilter] = useState<ApiRequestFilter>({ key_id: initialKey, outcome: "all" });
  const [log, setLog] = useState<ApiRequestLog | null>(initialKey ? null : initial);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [idQuery, setIdQuery] = useState("");
  const [pending, start] = useTransition();

  const load = (f: ApiRequestFilter, append = false) =>
    start(async () => {
      const r = await apiRequestLogAction(f);
      if (!r.ok) return setError(r.error);
      setError(null);
      setLog((prev) => (append && prev ? { ...r.data, items: [...prev.items, ...r.data.items] } : r.data));
    });
  const apply = (next: ApiRequestFilter) => {
    if (!next.request_id) setIdQuery("");
    setFilter(next);
    setOpen(null);
    load(next);
  };

  // Opened from a key's "Log" link: fetch that key's requests once.
  const first = useRef(true);
  useEffect(() => {
    if (first.current && initialKey) load({ key_id: initialKey, outcome: "all" });
    first.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const items = log?.items ?? [];
  const keyName = (id?: string) => keys.find((k) => k.id === id)?.name;
  return (
    <div id="request-log" className="scroll-mt-6">
      <SettingsCard
        title="Request log"
        subtitle={`Every call made with your API keys, newest first. Kept ${log?.retention_days ?? 30} days; request and response bodies are never stored.`}
        action={
          <button
            type="button"
            onClick={() => load(filter)}
            disabled={pending}
            className="flex h-9 items-center gap-1.5 rounded-full border border-line-strong bg-white px-3.5 text-[12.5px] font-medium hover:bg-panel disabled:opacity-60"
          >
            <RefreshCw size={14} className={pending ? "animate-spin" : ""} /> Refresh
          </button>
        }
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <select
            aria-label="Key"
            value={filter.key_id ?? ""}
            onChange={(e) => apply({ ...filter, key_id: e.target.value || undefined, request_id: undefined, before: undefined })}
            className="h-9 rounded-xl border border-line bg-white px-3 text-[13px] outline-none focus:border-brand"
          >
            <option value="">All keys</option>
            {keys.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
                {k.mode === "test" ? " (test)" : ""}
              </option>
            ))}
          </select>
          <div role="radiogroup" aria-label="Outcome" className="flex h-9 items-center rounded-xl bg-panel-2 p-0.5 text-[12.5px] font-medium">
            {(["all", "errors"] as const).map((o) => (
              <button
                key={o}
                type="button"
                role="radio"
                aria-checked={filter.outcome === o}
                onClick={() => apply({ ...filter, outcome: o, request_id: undefined, before: undefined })}
                className={clsx("h-8 rounded-[10px] px-3", filter.outcome === o ? "bg-white text-ink shadow-sm" : "text-muted hover:text-ink")}
              >
                {o === "all" ? "All" : "Errors only"}
              </button>
            ))}
          </div>
          <form
            className="relative ml-auto w-full sm:w-[300px]"
            onSubmit={(e) => {
              e.preventDefault();
              // An ID names one request: look for it across every key and outcome.
              apply({ outcome: "all", request_id: idQuery.trim() || undefined });
            }}
          >
            <Search size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
            <input
              value={idQuery}
              onChange={(e) => setIdQuery(e.target.value)}
              placeholder="Find a Lanewise-Request-Id"
              aria-label="Request ID"
              className="h-9 w-full rounded-xl border border-line bg-white pr-3 pl-8 font-mono text-[12px] outline-none focus:border-brand"
            />
          </form>
        </div>

        {error && <p className="mb-3 rounded-xl bg-bad-bg px-3 py-2 text-[13px] text-bad">{error}</p>}
        <div className={tableFrame}>
          <table className="w-full table-fixed text-left text-[13px]">
            <colgroup>
              <col className="w-[34px]" />
              <col className="w-[120px]" />
              <col className="w-[180px]" />
              <col />
              <col className="w-[76px]" />
              <col className="w-[80px]" />
            </colgroup>
            <thead>
              <tr className={theadRow}>
                <th />
                <th className="font-medium">Time</th>
                <th className="font-medium">Key</th>
                <th className="font-medium">Request</th>
                <th className="font-medium">Status</th>
                <th className="pr-4 text-right font-medium">Duration</th>
              </tr>
            </thead>
            <tbody className={pending && !items.length ? "opacity-50" : ""}>
              {items.map((r) => {
                const isOpen = open === r.id;
                return (
                  <Fragment key={r.id}>
                    <tr
                      onClick={() => setOpen(isOpen ? null : r.id)}
                      className={clsx("h-11 cursor-pointer border-b border-line hover:bg-panel/60", isOpen && "bg-panel/60")}
                    >
                      <td className="pl-3 text-muted">
                        <ChevronRight size={14} className={clsx("transition", isOpen && "rotate-90")} />
                      </td>
                      <td
                        className="whitespace-nowrap text-ink-2"
                        title={fmtDateWith(r.created_at, tz, { dateStyle: "medium", timeStyle: "medium" })}
                      >
                        {timeAgo(r.created_at, tz)}
                      </td>
                      <td className="pr-3">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className={clsx("truncate", r.key_revoked && "text-muted line-through")}>{r.key_name}</span>
                          {r.key_mode === "test" && <FlaskConical size={12} className="shrink-0 text-warn" aria-label="Test key" />}
                        </span>
                      </td>
                      <td className="pr-3">
                        <span className="flex min-w-0 items-baseline gap-2 font-mono text-[12px]">
                          <span className={clsx("w-12 shrink-0 font-semibold", METHOD[r.method])}>{r.method}</span>
                          <span className="truncate text-ink">
                            {r.path}
                            {r.query && <span className="text-muted">?{r.query}</span>}
                          </span>
                        </span>
                        {r.error && !isOpen && <span className="block truncate pl-14 text-[11.5px] text-bad">{r.error}</span>}
                      </td>
                      <td>
                        <StatusPill status={r.status} />
                      </td>
                      <td className="num pr-4 text-right text-ink-2">{r.duration_ms.toLocaleString("en-US")} ms</td>
                    </tr>
                    {isOpen && (
                      <tr className="border-b border-line">
                        <td colSpan={6} className="px-4 py-3">
                          <Detail r={r} tz={tz} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              {!items.length && (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-muted">
                    {pending
                      ? "Loading…"
                      : filter.request_id
                        ? "No request with that ID in the last 30 days."
                        : filter.key_id || filter.outcome === "errors"
                          ? `Nothing matches${keyName(filter.key_id) ? ` for ${keyName(filter.key_id)}` : ""}${filter.outcome === "errors" ? ": no errors" : ""}.`
                          : "No API requests yet. Calls made with any key show up here."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {log?.next_before && (
          <div className="mt-3 flex justify-center">
            <button
              type="button"
              disabled={pending}
              onClick={() => load({ ...filter, before: log.next_before ?? undefined }, true)}
              className="h-9 rounded-full border border-line-strong bg-white px-4 text-[12.5px] font-medium hover:bg-panel disabled:opacity-60"
            >
              {pending ? "Loading…" : "Load older requests"}
            </button>
          </div>
        )}
      </SettingsCard>
    </div>
  );
}
