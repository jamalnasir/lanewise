"use client";

import clsx from "clsx";
import { AlertTriangle, ArrowUpRight, BookOpen, Check, Copy, FlaskConical, KeyRound, Plus, RefreshCw, Send, Trash2, Webhook } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";

import { SettingsCard, SettingsHeader, tableFrame, theadRow } from "@/components/settings/ui";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Button, Pill } from "@/components/ui";
import type { ApiKey, ApiRequestLog, WebhookDelivery, WebhookEndpoint, WebhookTopic } from "@/lib/api";
import { fmtDateWith, fmtInt, timeAgo } from "@/lib/format";

import {
  createApiKeyAction,
  createWebhookAction,
  deleteWebhookAction,
  retryWebhookDeliveryAction,
  revokeApiKeyAction,
  setApiKeyVersionAction,
  rotateWebhookSecretAction,
  testWebhookAction,
  updateWebhookAction,
  webhookDeliveriesAction,
} from "./actions";
import { RequestLog } from "./RequestLog";

const field = "h-10 w-full rounded-xl border border-line bg-white px-3 text-[13px] outline-none focus:border-brand focus:ring-4 focus:ring-brand-100";

/** A secret shown once, with a copy button. */
function SecretOnce({ label, secret, onDone }: { label: string; secret: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="rounded-2xl border border-brand-200 bg-brand-50 p-4">
      <p className="text-[13px] font-medium">{label}</p>
      <p className="mt-0.5 text-[12px] text-muted">Copy it now. It won&apos;t be shown again.</p>
      <div className="mt-3 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-lg bg-white px-3 py-2 font-mono text-[12px]">{secret}</code>
        <button
          type="button"
          onClick={async () => {
            await navigator.clipboard.writeText(secret).catch(() => undefined);
            setCopied(true);
          }}
          className="flex h-9 items-center gap-1.5 rounded-full border border-line-strong bg-white px-3 text-[12px] font-medium hover:bg-panel"
        >
          {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" onClick={onDone} className="h-9 rounded-full bg-ink px-3 text-[12px] font-medium text-white">
          Done
        </button>
      </div>
    </div>
  );
}

/** Requests per day over the last 14 days; errors drawn in red on top. */
function UsageBars({ usage }: { usage: ApiKey["usage"] }) {
  const peak = Math.max(1, ...usage.days.map((d) => d.requests));
  return (
    <span className="flex h-6 items-end gap-[2px]" aria-hidden>
      {usage.days.map((d) => (
        <span key={d.day} title={`${d.day}: ${d.requests} requests, ${d.errors} errors`} className="flex h-full w-[5px] flex-col justify-end">
          <span className="block rounded-t-[1px] bg-bad" style={{ height: `${(d.errors / peak) * 100}%` }} />
          <span
            className={clsx("block", d.requests ? "bg-brand" : "bg-line")}
            style={{ height: d.requests ? `${((d.requests - d.errors) / peak) * 100}%` : "2px" }}
          />
        </span>
      ))}
    </span>
  );
}

function ApiKeys({ keys, onShowLog }: { keys: ApiKey[]; onShowLog: (keyId: string) => void }) {
  const tz = useTimeZone();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [access, setAccess] = useState<"read" | "write">("read");
  const [mode, setMode] = useState<"live" | "test">("test");
  const [secret, setSecret] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <SettingsCard
      title="API keys"
      subtitle="Other systems call the API with Authorization: Bearer <key>. Test keys only reach carrier sandbox accounts, so they never buy a real label."
      action={
        !adding && (
          <Button variant="primary" className="h-9" onClick={() => setAdding(true)}>
            <Plus size={15} /> Create key
          </Button>
        )
      }
    >
      {secret && <SecretOnce label={secret.startsWith("lw_test_") ? "Your new test key" : "Your new live key"} secret={secret} onDone={() => setSecret(null)} />}
      {adding && (
        <form
          className="flex flex-wrap items-end gap-3 rounded-2xl bg-white p-4"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await createApiKeyAction(name, access, mode);
              if (!r.ok) return toast("Couldn't create the key", r.error);
              setSecret(r.data.secret);
              setAdding(false);
              setName("");
            });
          }}
        >
          <label className="min-w-[220px] flex-1">
            <span className="mb-1 block text-[12px] text-muted">Name</span>
            <input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Warehouse system" className={field} />
          </label>
          <label>
            <span className="mb-1 block text-[12px] text-muted">Access</span>
            <select value={access} onChange={(e) => setAccess(e.target.value as "read" | "write")} className={clsx(field, "w-44")}>
              <option value="read">Read only</option>
              <option value="write">Read and write</option>
            </select>
          </label>
          <label>
            <span className="mb-1 block text-[12px] text-muted">Mode</span>
            <select value={mode} onChange={(e) => setMode(e.target.value as "live" | "test")} className={clsx(field, "w-56")}>
              <option value="test">Test (sandbox carriers only)</option>
              <option value="live">Live (real labels and fees)</option>
            </select>
          </label>
          <Button type="button" className="h-10" onClick={() => setAdding(false)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" className="h-10" disabled={pending || !name.trim()}>
            Create
          </Button>
        </form>
      )}
      <div className={tableFrame}>
        <table className="w-full text-left text-[13px]">
          <thead>
            <tr className={theadRow}>
              <th className="pl-4 font-medium">Name</th>
              <th className="font-medium">Key</th>
              <th className="font-medium">Access</th>
              <th className="font-medium">Requests, 14 days</th>
              <th className="font-medium">Limit · version</th>
              <th className="font-medium">Last used</th>
              <th className="pr-4" />
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.id} className="h-14 border-b border-line last:border-b-0">
                <td className="pr-3 pl-4">
                  <span className="flex items-center gap-2 font-medium">
                    {k.name}
                    {k.mode === "test" && (
                      <Pill tone="warn" icon={<FlaskConical size={12} />}>
                        Test
                      </Pill>
                    )}
                  </span>
                  <span className="block text-[12px] text-muted">
                    {fmtDateWith(k.created_at, tz, { month: "short", day: "numeric", year: "numeric" })} · {k.created_by}
                  </span>
                  {k.deprecated_calls > 0 && (
                    <a
                      href="/developers/changelog#deprecations"
                      target="_blank"
                      className="mt-0.5 inline-flex items-center gap-1 text-[12px] font-medium text-warn hover:underline"
                    >
                      <AlertTriangle size={12} /> {fmtInt(k.deprecated_calls)} call{k.deprecated_calls === 1 ? "" : "s"} to deprecated endpoints (30 days)
                    </a>
                  )}
                </td>
                <td className="pr-3 font-mono text-[12px] whitespace-nowrap text-ink-2">{k.prefix}…</td>
                <td className="pr-3">
                  <Pill tone={k.access === "write" ? "brand" : "neutral"}>{k.access === "write" ? "Read and write" : "Read only"}</Pill>
                </td>
                <td className="pr-3">
                  <span className="flex items-center gap-3">
                    <UsageBars usage={k.usage} />
                    <span className="text-[12px] leading-tight whitespace-nowrap">
                      <span className="num block">{fmtInt(k.usage.last_7_days)} this week</span>
                      <span className={clsx("block", k.usage.errors_7_days ? "text-bad" : "text-muted")}>
                        {fmtInt(k.usage.errors_7_days)} error{k.usage.errors_7_days === 1 ? "" : "s"}
                        {k.usage.limited_7_days > 0 && ` · ${fmtInt(k.usage.limited_7_days)} over limit`}
                      </span>
                    </span>
                  </span>
                </td>
                <td className="pr-3 whitespace-nowrap text-ink-2">
                  <span className="num block">{k.rate_limit}/min</span>
                  <span className="block font-mono text-[11.5px] text-muted" title="API version used when a request sends no Lanewise-Version header">
                    {k.api_version}
                  </span>
                  {k.api_version !== k.latest_version && (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() =>
                        confirm(
                          `Move "${k.name}" to API version ${k.latest_version}? Requests without a Lanewise-Version header get the newer response shapes at once. Check the changelog first.`,
                        ) &&
                        start(async () => {
                          const r = await setApiKeyVersionAction(k.id, k.latest_version);
                          toast(r.ok ? `Now on ${k.latest_version}` : "Couldn't change the version", r.ok ? undefined : r.error);
                        })
                      }
                      className="text-[11.5px] font-medium text-brand hover:underline"
                    >
                      Upgrade to {k.latest_version}
                    </button>
                  )}
                </td>
                <td className="pr-3 whitespace-nowrap text-ink-2">{k.last_used_at ? timeAgo(k.last_used_at, tz) : "Never"}</td>
                <td className="pr-4 text-right whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => onShowLog(k.id)}
                    className="rounded-full px-3 py-1.5 text-[12px] font-medium text-brand hover:bg-brand-50"
                  >
                    Log
                  </button>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() =>
                      confirm(`Revoke "${k.name}"? Systems using it stop working at once.`) &&
                      start(async () => {
                        const r = await revokeApiKeyAction(k.id);
                        toast(r.ok ? "Key revoked" : "Couldn't revoke it", r.ok ? undefined : r.error);
                      })
                    }
                    className="rounded-full px-3 py-1.5 text-[12px] font-medium text-bad hover:bg-bad-bg"
                  >
                    Revoke
                  </button>
                </td>
              </tr>
            ))}
            {keys.length === 0 && (
              <tr>
                <td colSpan={7} className="py-8 text-center text-muted">
                  No API keys yet. Start with a test key: it can only use carrier sandbox accounts.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </SettingsCard>
  );
}

function Deliveries({ endpointId }: { endpointId: string }) {
  const tz = useTimeZone();
  const [rows, setRows] = useState<WebhookDelivery[] | null>(null);
  const [pending, start] = useTransition();
  const load = () =>
    start(async () => {
      const r = await webhookDeliveriesAction(endpointId);
      if (r.ok) setRows(r.data);
    });
  if (rows === null) {
    return (
      <button type="button" onClick={load} disabled={pending} className="text-[12px] font-medium text-brand hover:underline">
        {pending ? "Loading…" : "Show delivery log"}
      </button>
    );
  }
  return (
    <div className="mt-2 rounded-xl bg-panel p-3">
      <div className="mb-2 flex items-center justify-between">
        <p className="eyebrow">Last {rows.length} deliveries</p>
        <button type="button" onClick={load} className="flex items-center gap-1 text-[12px] text-muted hover:text-ink">
          <RefreshCw size={12} /> Refresh
        </button>
      </div>
      <ul className="space-y-1">
        {rows.map((d) => (
          <li key={d.id} className="flex items-center gap-3 rounded-lg bg-white px-3 py-2 text-[12px]">
            <Pill tone={d.status === "succeeded" ? "ok" : d.status === "failed" ? "bad" : "warn"}>{d.status}</Pill>
            <span className="font-mono">{d.topic}</span>
            <span className="text-muted">
              {fmtDateWith(d.created_at, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · {d.attempts} attempt{d.attempts === 1 ? "" : "s"}
              {d.last_status_code ? ` · HTTP ${d.last_status_code}` : ""}
            </span>
            {d.last_error && <span className="min-w-0 flex-1 truncate text-bad" title={d.last_error}>{d.last_error}</span>}
            {d.status !== "succeeded" && (
              <button
                type="button"
                className="ml-auto font-medium text-brand hover:underline"
                onClick={() =>
                  start(async () => {
                    const r = await retryWebhookDeliveryAction(d.id);
                    toast(r.ok ? "Queued to send again" : "Couldn't retry", r.ok ? undefined : r.error);
                    if (r.ok) load();
                  })
                }
              >
                Retry
              </button>
            )}
          </li>
        ))}
        {rows.length === 0 && <li className="py-3 text-center text-[12px] text-muted">Nothing sent yet.</li>}
      </ul>
    </div>
  );
}

function Webhooks({ endpoints, topics }: { endpoints: WebhookEndpoint[]; topics: WebhookTopic[] }) {
  const tz = useTimeZone();
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [events, setEvents] = useState<string[]>(["*"]);
  const [secret, setSecret] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const all = events.includes("*");
  const toggle = (t: string) => setEvents((ev) => (ev.includes(t) ? ev.filter((x) => x !== t) : [...ev.filter((x) => x !== "*"), t]));

  return (
    <SettingsCard
      title="Webhooks"
      subtitle="Lanewise POSTs events to your URL as JSON, signed with your endpoint's secret. Failed deliveries are retried for about a day."
      action={
        !adding && (
          <Button variant="primary" className="h-9" onClick={() => setAdding(true)}>
            <Plus size={15} /> Add endpoint
          </Button>
        )
      }
    >
      {secret && <SecretOnce label="Signing secret for this endpoint" secret={secret} onDone={() => setSecret(null)} />}
      {adding && (
        <form
          className="flex flex-col gap-3 rounded-2xl bg-white p-4"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await createWebhookAction(url, description, all ? ["*"] : events);
              if (!r.ok) return toast("Couldn't add the endpoint", r.error);
              setSecret(r.data.secret);
              setAdding(false);
              setUrl("");
              setDescription("");
              setEvents(["*"]);
            });
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <label>
              <span className="mb-1 block text-[12px] text-muted">Endpoint URL</span>
              <input required type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/lanewise" className={field} />
            </label>
            <label>
              <span className="mb-1 block text-[12px] text-muted">Description (optional)</span>
              <input maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. ERP shipment sync" className={field} />
            </label>
          </div>
          <div>
            <span className="mb-1 block text-[12px] text-muted">Events</span>
            <label className="mb-2 flex items-center gap-2 text-[13px]">
              <input type="checkbox" checked={all} onChange={(e) => setEvents(e.target.checked ? ["*"] : [])} /> All events
            </label>
            {!all && (
              <div className="grid gap-1.5 sm:grid-cols-2">
                {topics.map((t) => (
                  <label key={t.topic} className="flex items-start gap-2 text-[12px]">
                    <input type="checkbox" className="mt-0.5" checked={events.includes(t.topic)} onChange={() => toggle(t.topic)} />
                    <span>
                      <span className="font-mono">{t.topic}</span> <span className="text-muted">· {t.description}</span>
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" className="h-10" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" className="h-10" disabled={pending || !url || (!all && events.length === 0)}>
              Add endpoint
            </Button>
          </div>
        </form>
      )}
      <ul className="space-y-2">
        {endpoints.map((ep) => (
          <li key={ep.id} className="rounded-2xl bg-white p-4">
            <div className="flex flex-wrap items-start gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-panel">
                <Webhook size={16} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-[13px]" title={ep.url}>
                  {ep.url}
                </p>
                <p className="text-[12px] text-muted">
                  {ep.description ? `${ep.description} · ` : ""}
                  {ep.events.includes("*") ? "All events" : ep.events.join(", ")} · secret …{ep.secret_hint}
                </p>
                <p className="mt-1 text-[12px] text-ink-2">
                  Last 24 h: {ep.delivered_24h} delivered{ep.failed_24h ? `, ${ep.failed_24h} failed` : ""}
                  {ep.last_delivery_at && ` · last ${timeAgo(ep.last_delivery_at, tz)}${ep.last_status_code ? ` (HTTP ${ep.last_status_code})` : ""}`}
                </p>
                {ep.disabled_reason && <p className="mt-1 text-[12px] text-bad">{ep.disabled_reason}</p>}
              </div>
              <Pill tone={ep.active ? "ok" : "neutral"}>{ep.active ? "Active" : "Off"}</Pill>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3 text-[12px]">
              <button
                type="button"
                disabled={pending || !ep.active}
                onClick={() =>
                  start(async () => {
                    const r = await testWebhookAction(ep.id);
                    toast(r.ok ? "Test event queued" : "Couldn't send a test", r.ok ? "It's sent within a few seconds; check the delivery log." : r.error);
                  })
                }
                className="flex h-8 items-center gap-1.5 rounded-full border border-line-strong px-3 font-medium hover:bg-panel disabled:opacity-50"
              >
                <Send size={13} /> Send test
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const r = await updateWebhookAction(ep.id, { active: !ep.active });
                    toast(r.ok ? (ep.active ? "Endpoint switched off" : "Endpoint switched on") : "Couldn't change it", r.ok ? undefined : r.error);
                  })
                }
                className="h-8 rounded-full border border-line-strong px-3 font-medium hover:bg-panel"
              >
                {ep.active ? "Switch off" : "Switch on"}
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  confirm("Rotate the signing secret? Your receiver must use the new one from now on.") &&
                  start(async () => {
                    const r = await rotateWebhookSecretAction(ep.id);
                    if (r.ok) setSecret(r.data.secret);
                    else toast("Couldn't rotate it", r.error);
                  })
                }
                className="flex h-8 items-center gap-1.5 rounded-full border border-line-strong px-3 font-medium hover:bg-panel"
              >
                <KeyRound size={13} /> Rotate secret
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  confirm(`Remove ${ep.url}? Its delivery log goes too.`) &&
                  start(async () => {
                    const r = await deleteWebhookAction(ep.id);
                    toast(r.ok ? "Endpoint removed" : "Couldn't remove it", r.ok ? undefined : r.error);
                  })
                }
                className="ml-auto flex h-8 items-center gap-1.5 rounded-full px-3 font-medium text-bad hover:bg-bad-bg"
              >
                <Trash2 size={13} /> Remove
              </button>
            </div>
            <div className="mt-2">
              <Deliveries endpointId={ep.id} />
            </div>
          </li>
        ))}
        {endpoints.length === 0 && <li className="rounded-2xl bg-white py-8 text-center text-[13px] text-muted">No webhook endpoints yet.</li>}
      </ul>
    </SettingsCard>
  );
}

export function DevelopersManager({
  keys,
  endpoints,
  topics,
  requests,
}: {
  keys: ApiKey[];
  endpoints: WebhookEndpoint[];
  topics: WebhookTopic[];
  requests: ApiRequestLog | null;
}) {
  const [logKey, setLogKey] = useState<string | undefined>();
  const showLog = (keyId: string) => {
    setLogKey(keyId);
    requestAnimationFrame(() => document.getElementById("request-log")?.scrollIntoView({ behavior: "smooth" }));
  };
  return (
    <>
      <SettingsHeader
        title="API and webhooks"
        subtitle="Connect other systems to Lanewise: call the API with a key, and get events pushed to your own endpoints."
        badges={
          <>
            <Link
              href="/developers"
              target="_blank"
              className="flex h-7 items-center gap-1.5 rounded-full bg-ink px-3 text-[12px] font-medium text-white hover:bg-ink-2"
            >
              <BookOpen size={13} /> API docs <ArrowUpRight size={12} />
            </Link>
            <Pill tone={keys.length ? "ok" : "neutral"}>
              {keys.length} key{keys.length === 1 ? "" : "s"}
            </Pill>
            <Pill tone={endpoints.some((e) => e.active) ? "ok" : "neutral"}>
              {endpoints.filter((e) => e.active).length} active endpoint{endpoints.filter((e) => e.active).length === 1 ? "" : "s"}
            </Pill>
          </>
        }
      />
      <div className="flex flex-col gap-5">
        <ApiKeys keys={keys} onShowLog={showLog} />
        <RequestLog key={logKey ?? "all"} keys={keys} initial={requests} initialKey={logKey} />
        <Webhooks endpoints={endpoints} topics={topics} />
        <SettingsCard title="Verifying a webhook" subtitle="Each request carries a Lanewise-Signature header: t=<unix time>,v1=<HMAC-SHA256>.">
          <pre className="overflow-x-auto rounded-2xl bg-ink p-4 font-mono text-[12px] leading-5 text-white">
            {`expected = HMAC_SHA256(secret, t + "." + raw_request_body)  // hex
accept if expected == v1 and |now - t| < 300 seconds
dedupe on the body's "id" (deliveries can repeat after a retry)`}
          </pre>
        </SettingsCard>
      </div>
    </>
  );
}
