"use client";

import clsx from "clsx";
import { Boxes, CheckCircle2, ExternalLink, Lock, Plug, Plus, RefreshCcw, Satellite, ShoppingBag, Store, Tag, TriangleAlert, Truck, Webhook, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, useTransition, type FormEvent, type ReactNode } from "react";

import { inputClass, Notice, PasswordInput } from "@/components/forms";
import { SettingsActions } from "@/components/settings/SettingsTopbar";
import { SettingsCard, SettingsHeader } from "@/components/settings/ui";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Button, Pill } from "@/components/ui";
import type { ChannelPlatform, SalesChannel, SalesChannels, TelematicsConnection, TelematicsProvider } from "@/lib/api";
import { PLATFORMS } from "@/lib/channels";
import { timeAgo } from "@/lib/format";

import {
  connectChannelAction,
  connectTelematicsAction,
  disconnectChannelAction,
  disconnectTelematicsAction,
  syncChannelAction,
  syncTelematicsAction,
} from "./actions";
import { setStockSyncAction, syncStockNowAction } from "../../warehouse/actions";

type CustomerOption = { id: string; name: string };

const PLATFORM_ICON: Record<ChannelPlatform, typeof ShoppingBag> = { shopify: ShoppingBag, woocommerce: Store, magento: Boxes };

export function ChannelMark({ size = 44, platform = "shopify" }: { size?: number; platform?: ChannelPlatform }) {
  const Icon = PLATFORM_ICON[platform];
  return (
    <span
      className={clsx("flex shrink-0 items-center justify-center rounded-xl", PLATFORMS[platform].tint)}
      style={{ width: size, height: size }}
      aria-hidden
    >
      <Icon size={Math.round(size * 0.5)} strokeWidth={2} />
    </span>
  );
}

const link = "inline-flex items-center gap-0.5 font-medium text-brand hover:underline";

/** How to make the keys, on each platform. */
function SetupSteps({ platform, scopes }: { platform: ChannelPlatform; scopes: string[] }) {
  if (platform === "woocommerce")
    return (
      <>
        <li>
          In WordPress, open <strong className="font-medium">WooCommerce › Settings › Advanced › REST API</strong> and add a key.
        </li>
        <li>
          Give it <strong className="font-medium">Read/Write</strong> permission, then copy the consumer key and secret here.
        </li>
        <li>Permalinks must not be set to &ldquo;Plain&rdquo; (Settings › Permalinks): WooCommerce&apos;s API needs them.</li>
      </>
    );
  if (platform === "magento")
    return (
      <>
        <li>
          In the Magento admin, open <strong className="font-medium">System › Extensions › Integrations</strong> and add an integration.
        </li>
        <li>
          Under API, allow <strong className="font-medium">Sales</strong> (orders and shipments) and{" "}
          <strong className="font-medium">Stores › Settings</strong>, save, then Activate it and copy the access token.
        </li>
        <li>
          On Magento 2.4.4 or later, set <strong className="font-medium">Stores › Configuration › Services › OAuth</strong> › &ldquo;Allow OAuth Access
          Tokens to be used as standalone Bearer tokens&rdquo; to Yes.
        </li>
      </>
    );
  return (
    <>
      <li>
        In the{" "}
        <a href="https://dev.shopify.com/dashboard" target="_blank" rel="noopener noreferrer" className={link}>
          Shopify Dev Dashboard <ExternalLink size={12} />
        </a>{" "}
        of the organization that owns the store, create an app.
      </li>
      <li>
        Give it the scopes <span className="font-mono text-[12px]">{scopes.join(", ")}</span>.
      </li>
      <li>Install it on your store, then copy its client ID and secret here.</li>
    </>
  );
}

function field(label: string, input: ReactNode, hint?: ReactNode) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{label}</span>
      {input}
      {hint && <span className="mt-1 block text-[12px] text-muted">{hint}</span>}
    </label>
  );
}

function ConnectDialog({
  platform,
  customers,
  scopes,
  onClose,
}: {
  platform: ChannelPlatform;
  customers: CustomerOption[];
  scopes: string[];
  onClose: () => void;
}) {
  const p = PLATFORMS[platform];
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const get = (k: string) => String(f.get(k) ?? "").trim();
    setError(null);
    start(async () => {
      const r = await connectChannelAction({
        platform,
        address: get("address"),
        credentials: Object.fromEntries(p.keys.map((k) => [k.name, get(k.name)])),
        customer_id: get("customer_id"),
        notify_customer: f.get("notify_customer") === "on",
        ship_from: {
          name: get("from_name"),
          line1: get("from_line1"),
          city: get("from_city"),
          region: get("from_region"),
          postal_code: get("from_postal_code"),
          country: get("from_country").toUpperCase(),
          phone: get("from_phone"),
        },
      });
      if (r.ok) {
        toast(r.message, "New orders are imported every few minutes.");
        onClose();
      } else setError(r.error);
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal aria-labelledby="channel-title">
      <button className="absolute inset-0 bg-ink/20 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      <form
        onSubmit={submit}
        className="relative max-h-[calc(100dvh-2rem)] w-full max-w-[600px] space-y-4 overflow-y-auto rounded-[28px] bg-white p-7 shadow-pop"
      >
        <div className="flex items-start gap-4">
          <ChannelMark platform={platform} />
          <div className="flex-1">
            <h2 id="channel-title" className="text-[20px] font-medium tracking-[-0.02em]">
              Connect a {p.name} store
            </h2>
            <p className="text-[13px] text-muted">Import orders waiting to ship and send tracking numbers back.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-2 hover:bg-panel" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <ol className="list-decimal space-y-1 rounded-2xl bg-panel py-3 pr-4 pl-9 text-[12.5px] text-ink-2">
          <SetupSteps platform={platform} scopes={scopes} />
        </ol>

        {error && <Notice tone="bad">{error}</Notice>}

        <div className="grid grid-cols-2 gap-4">
          <div className="col-span-2">
            {field(
              p.addressLabel,
              <input
                name="address"
                required
                placeholder={p.addressPlaceholder}
                autoComplete="off"
                spellCheck={false}
                className={`${inputClass} font-mono`}
              />,
              p.addressHint,
            )}
          </div>
          {p.keys.map((k) => (
            <div key={k.name} className={p.keys.length === 1 ? "col-span-2" : undefined}>
              {field(
                k.label,
                k.secret ? (
                  <PasswordInput name={k.name} required autoComplete="off" className="font-mono" />
                ) : (
                  <input name={k.name} required autoComplete="off" spellCheck={false} className={`${inputClass} font-mono`} />
                ),
              )}
            </div>
          ))}
          <div className="col-span-2">
            {field(
              "Book shipments for",
              <select name="customer_id" required className={inputClass} defaultValue={customers[0]?.id}>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>,
              "The customer whose shipments these orders become",
            )}
          </div>
        </div>

        <fieldset className="space-y-3">
          <legend className="mb-2 text-[13px] font-medium">Ship from</legend>
          <div className="grid grid-cols-6 gap-3">
            <div className="col-span-3">{field("Name", <input name="from_name" required maxLength={160} placeholder="Warehouse or business name" className={inputClass} />)}</div>
            <div className="col-span-3">{field("Phone", <input name="from_phone" maxLength={30} className={inputClass} />)}</div>
            <div className="col-span-6">{field("Street address", <input name="from_line1" required maxLength={160} className={inputClass} />)}</div>
            <div className="col-span-2">{field("City", <input name="from_city" required maxLength={120} className={inputClass} />)}</div>
            <div className="col-span-1">{field("State", <input name="from_region" maxLength={40} className={inputClass} />)}</div>
            <div className="col-span-2">{field("Postal code", <input name="from_postal_code" required maxLength={20} className={inputClass} />)}</div>
            <div className="col-span-1">
              {field(
                "Country",
                <input name="from_country" required defaultValue="US" minLength={2} maxLength={2} className={`${inputClass} uppercase`} />,
              )}
            </div>
          </div>
        </fieldset>

        <label className="flex items-center gap-2.5 text-[13px]">
          <input type="checkbox" name="notify_customer" defaultChecked className="h-4 w-4 accent-[var(--color-brand)]" />
          {p.notify}
        </label>
        {platform === "woocommerce" && (
          <p className="-mt-2 text-[12px] text-muted">
            Shipping marks the order Completed, so WooCommerce also sends its own &ldquo;order complete&rdquo; email if that email is turned on in
            WooCommerce › Settings › Emails.
          </p>
        )}

        <p className="flex items-start gap-2 rounded-xl bg-panel px-3.5 py-2.5 text-[12px] text-ink-2">
          <Lock size={15} className="mt-0.5 shrink-0 text-ok" />
          Lanewise checks these keys with {p.name} before saving, stores them encrypted in your company&apos;s database, and never
          shows them again.
        </p>

        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={pending || customers.length === 0}>
            <Plug size={16} /> {pending ? `Checking with ${p.name}…` : "Connect"}
          </Button>
        </div>
      </form>
    </div>
  );
}

function StatusPill({ tone }: { tone: "connected" | "attention" | "available" | "planned" }) {
  if (tone === "connected")
    return (
      <Pill tone="ok" icon={<CheckCircle2 size={13} />}>
        Connected
      </Pill>
    );
  if (tone === "attention")
    return (
      <Pill tone="warn" icon={<TriangleAlert size={13} />}>
        Needs attention
      </Pill>
    );
  if (tone === "available")
    return (
      <Pill tone="neutral" icon={<Plus size={13} />}>
        Available
      </Pill>
    );
  return <Pill tone="neutral">Planned</Pill>;
}

/** One integration tile: mark and status, name and kind, what it does, then a footer with its state and action. */
function Tile({
  mark,
  status,
  name,
  kind,
  children,
  footer,
  action,
  className,
}: {
  mark: ReactNode;
  status: ReactNode;
  name: ReactNode;
  kind: string;
  children: ReactNode;
  footer: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <SettingsCard className={className}>
      <div className="flex items-start justify-between gap-3">
        {mark}
        {status}
      </div>
      <div className="leading-tight">
        <p className="truncate text-[13px] font-medium">{name}</p>
        <p className="mt-0.5 text-[12px] text-muted">{kind}</p>
      </div>
      <div className="text-[13px] text-ink-2">{children}</div>
      <div className="mt-auto flex items-center justify-between gap-3 border-t border-line pt-3 text-[12px]">
        <span className="min-w-0 truncate text-muted">{footer}</span>
        {action && <span className="flex shrink-0 items-center gap-3">{action}</span>}
      </div>
    </SettingsCard>
  );
}

function Mark({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={clsx("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-ink text-white", className)}>{children}</span>;
}

const SHOPIFY_STOCK_SCOPES = "read_products, read_inventory, write_inventory, read_locations";

/** Stock sync: the store is told how many of each product the warehouse can still sell. */
function StockSync({ s, canManage, canSync }: { s: SalesChannel; canManage: boolean; canSync: boolean }) {
  const tz = useTimeZone();
  const [pending, start] = useTransition();
  return (
    <span className="mt-2 block border-t border-line pt-2 text-[12.5px]">
      <span className="flex items-center gap-2">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={s.sync_stock}
            disabled={!canManage || pending}
            onChange={(e) =>
              start(async () => {
                const r = await setStockSyncAction(s.id, e.target.checked);
                toast(r.ok ? (r.data.sync_stock ? "Stock sync on" : "Stock sync off") : "Couldn't change it", r.ok ? undefined : r.error);
              })
            }
            className="h-4 w-4 accent-[var(--color-brand)]"
          />
          Sync warehouse stock to this store
        </label>
        {s.sync_stock && canSync && (
          <button
            type="button"
            disabled={pending}
            className="ml-auto font-medium text-brand hover:underline disabled:opacity-50"
            onClick={() =>
              start(async () => {
                const r = await syncStockNowAction(s.id);
                if (!r.ok) return toast("Couldn't sync stock", r.error);
                const d = r.data;
                toast(`${d.sent} product${d.sent === 1 ? "" : "s"} updated`, [d.not_in_store && `${d.not_in_store} not sold in this store`, d.failed && `${d.failed} failed`].filter(Boolean).join(" · ") || undefined);
              })
            }
          >
            Sync now
          </button>
        )}
      </span>
      {s.sync_stock && (
        <span className={clsx("mt-1 block text-[12px]", s.stock_error ? "text-warn" : "text-muted")}>
          {s.stock_error || (s.stock_synced_at ? `Stock sent ${timeAgo(s.stock_synced_at, tz).toLowerCase()}` : "Not sent yet")}
        </span>
      )}
      {s.sync_stock && s.platform === "shopify" && (
        <span className="mt-1 block text-[11.5px] text-muted">
          The Shopify app also needs the scopes <span className="font-mono">{SHOPIFY_STOCK_SCOPES}</span>.
        </span>
      )}
    </span>
  );
}

function StoreCard({ s, canManage, canSync }: { s: SalesChannel; canManage: boolean; canSync: boolean }) {
  const tz = useTimeZone();
  const [pending, start] = useTransition();
  const run = (fn: () => ReturnType<typeof syncChannelAction>) =>
    start(async () => {
      const r = await fn();
      toast(r.ok ? r.message : "Couldn't do that", r.ok ? undefined : r.error);
    });
  const from = s.ship_from;
  return (
    <Tile
      className={clsx(pending && "opacity-60")}
      mark={<ChannelMark size={40} platform={s.platform} />}
      status={<StatusPill tone={s.last_error ? "attention" : "connected"} />}
      name={
        <>
          {s.name} <span className="font-mono text-[12px] font-normal text-muted">{s.address.replace(/^https:\/\//, "")}</span>
        </>
      }
      kind={`${s.platform_name} · sales channel`}
      footer={
        s.last_error ? (
          <span className="text-warn" title={s.last_error}>
            {s.last_error}
          </span>
        ) : (
          `Synced ${timeAgo(s.last_synced_at, tz).toLowerCase()}`
        )
      }
      action={
        <>
          {canManage && (
            <button
              type="button"
              disabled={pending}
              className="font-medium text-muted hover:text-bad disabled:opacity-50"
              onClick={() => {
                if (confirm(`Disconnect ${s.name}? Imported orders and shipments stay; no new orders come in.`)) {
                  run(() => disconnectChannelAction(s.id));
                }
              }}
            >
              Disconnect
            </button>
          )}
          {canSync && (
            <button type="button" disabled={pending} className="inline-flex items-center gap-1 font-medium text-ink hover:text-brand disabled:opacity-50" onClick={() => run(() => syncChannelAction(s.id))}>
              <RefreshCcw size={12} /> Sync now
            </button>
          )}
        </>
      }
    >
      Orders for {s.customer_name}, shipped from {from.city}
      {from.region ? `, ${from.region}` : ""} ·{" "}
      <Link href="/orders" className="font-medium text-brand hover:underline">
        {s.open_orders} open order{s.open_orders === 1 ? "" : "s"}
      </Link>
      <StockSync s={s} canManage={canManage} canSync={canSync} />
    </Tile>
  );
}

const ELD: Record<TelematicsProvider, { name: string; token: string; where: ReactNode; scopes: string }> = {
  samsara: {
    name: "Samsara",
    token: "API token",
    where: (
      <>
        In the Samsara dashboard, open Settings › Organization › API Tokens and create a token.
      </>
    ),
    scopes: "Read Vehicles, Read Vehicle Statistics and Read ELD Compliance Settings (US)",
  },
  motive: {
    name: "Motive",
    token: "API key",
    where: <>In the Motive dashboard, open the admin menu › Developers › Create an API Key.</>,
    scopes: "read access to vehicle locations and drivers' available time",
  },
};

function TelematicsDialog({ provider, onClose }: { provider: TelematicsProvider; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const p = ELD[provider];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const region = (String(f.get("region") ?? "us") as "us" | "eu" | "ca") || "us";
    setError(null);
    start(async () => {
      const r = await connectTelematicsAction(provider, String(f.get("token") ?? "").trim(), region);
      if (r.ok) {
        toast(r.message, "Positions and hours of service refresh every two minutes.");
        onClose();
      } else setError(r.error);
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal aria-labelledby="eld-title">
      <button className="absolute inset-0 bg-ink/20 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      <form onSubmit={submit} className="relative w-full max-w-[520px] space-y-4 rounded-[28px] bg-white p-7 shadow-pop">
        <div className="flex items-start gap-4">
          <Mark>
            <Satellite size={18} />
          </Mark>
          <div className="flex-1">
            <h2 id="eld-title" className="text-[20px] font-medium tracking-[-0.02em]">
              Connect {p.name}
            </h2>
            <p className="text-[13px] text-muted">Live GPS, speed and hours of service for your trucks and drivers.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-2 hover:bg-panel" aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <ol className="list-decimal space-y-1 rounded-2xl bg-panel py-3 pr-4 pl-9 text-[12.5px] text-ink-2">
          <li>{p.where}</li>
          <li>Give it {p.scopes}.</li>
          <li>
            Trucks are matched by VIN, or by the {p.name} vehicle name equal to the Lanewise vehicle code or plate. Drivers are
            matched by email or full name.
          </li>
        </ol>
        {error && <Notice tone="bad">{error}</Notice>}
        {field(p.token, <PasswordInput name="token" required minLength={8} autoComplete="off" className="font-mono" />)}
        {provider === "samsara" &&
          field(
            "Data region",
            <select name="region" defaultValue="us" className={inputClass}>
              <option value="us">United States (api.samsara.com)</option>
              <option value="eu">Europe (api.eu.samsara.com)</option>
              <option value="ca">Canada (api.ca.samsara.com)</option>
            </select>,
          )}
        <p className="flex items-start gap-2 rounded-xl bg-panel px-3.5 py-2.5 text-[12px] text-ink-2">
          <Lock size={15} className="mt-0.5 shrink-0 text-ok" />
          Lanewise checks the {p.token.toLowerCase()} with {p.name} before saving, stores it encrypted in your company&apos;s
          database, and never shows it again.
        </p>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={pending}>
            <Plug size={16} /> {pending ? `Checking with ${p.name}…` : "Connect"}
          </Button>
        </div>
      </form>
    </div>
  );
}

function TelematicsTile({ c, canManage, onConnect }: { c: TelematicsConnection; canManage: boolean; onConnect: () => void }) {
  const tz = useTimeZone();
  const [pending, start] = useTransition();
  const provider = c.provider as TelematicsProvider;
  const p = ELD[provider];
  const run = (fn: () => ReturnType<typeof syncTelematicsAction>) =>
    start(async () => {
      const r = await fn();
      toast(r.ok ? r.message : "Couldn't do that", r.ok ? undefined : r.error);
    });
  return (
    <Tile
      className={clsx(pending && "opacity-60")}
      mark={
        <Mark>
          <Satellite size={18} />
        </Mark>
      }
      status={<StatusPill tone={!c.connected ? "available" : c.last_error ? "attention" : "connected"} />}
      name={p.name}
      kind="GPS and ELD"
      footer={
        !c.connected ? (
          "Not connected"
        ) : c.last_error ? (
          <span className="text-warn" title={c.last_error}>
            {c.last_error}
          </span>
        ) : (
          `Synced ${timeAgo(c.last_synced_at ?? null, tz).toLowerCase()}`
        )
      }
      action={
        !canManage ? (
          !c.connected && <span className="text-faint">Ask an owner or admin</span>
        ) : c.connected ? (
          <>
            <button
              type="button"
              disabled={pending}
              className="font-medium text-muted hover:text-bad disabled:opacity-50"
              onClick={() => {
                if (confirm(`Disconnect ${p.name}? Its positions and hours of service are removed from Lanewise.`)) {
                  run(() => disconnectTelematicsAction(provider));
                }
              }}
            >
              Disconnect
            </button>
            <button
              type="button"
              disabled={pending}
              className="inline-flex items-center gap-1 font-medium text-ink hover:text-brand disabled:opacity-50"
              onClick={() => run(() => syncTelematicsAction(provider))}
            >
              <RefreshCcw size={12} /> Sync now
            </button>
          </>
        ) : (
          <button type="button" onClick={onConnect} className="font-medium text-brand hover:underline">
            Connect
          </button>
        )
      }
    >
      {c.connected ? (
        <>
          {c.vehicles_matched} of {c.vehicles_seen} vehicles and {c.drivers_matched} of {c.drivers_seen} drivers matched to your fleet.
        </>
      ) : (
        <>Live truck positions and speed on Tracking, and drivers&apos; hours of service on Drivers and shipments.</>
      )}
    </Tile>
  );
}

export function IntegrationsManager({
  data,
  customers,
  carriers,
  telematics,
  canManage,
  canSync,
}: {
  data: SalesChannels;
  customers: CustomerOption[];
  carriers: { connected: number; attention: number } | null;
  telematics: TelematicsConnection[] | null;
  canManage: boolean;
  canSync: boolean;
}) {
  const [connecting, setConnecting] = useState<ChannelPlatform | null>(null);
  const [eld, setEld] = useState<TelematicsProvider | null>(null);
  const eldOn = (telematics ?? []).filter((c) => c.connected);
  const attention = data.channels.filter((s) => s.last_error).length + (carriers?.attention ?? 0) + eldOn.filter((c) => c.last_error).length;
  const connected = data.channels.length + (carriers?.connected ?? 0) + eldOn.length;
  const canConnect = canManage && customers.length > 0;
  return (
    <>
      {canConnect && (
        <SettingsActions>
          <details className="group relative">
            <summary className="flex h-10 cursor-pointer list-none items-center gap-2 rounded-full bg-ink px-4 text-[13px] font-medium text-white hover:bg-ink-2 [&::-webkit-details-marker]:hidden">
              <Plus size={16} /> Connect store
            </summary>
            <div className="absolute right-0 z-20 mt-2 w-56 rounded-2xl border border-line bg-white p-1.5 shadow-pop">
              {(Object.keys(PLATFORMS) as ChannelPlatform[]).map((platform) => (
                <button
                  key={platform}
                  type="button"
                  onClick={(e) => {
                    e.currentTarget.closest("details")?.removeAttribute("open");
                    setConnecting(platform);
                  }}
                  className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left text-[13px] hover:bg-panel"
                >
                  <ChannelMark size={28} platform={platform} />
                  {PLATFORMS[platform].name}
                </button>
              ))}
            </div>
          </details>
        </SettingsActions>
      )}
      <SettingsHeader
        title="Integrations"
        subtitle="Sales channels whose orders become shipments, carrier accounts, and GPS / ELD providers for live truck positions."
        badges={
          <>
            <Pill tone={connected ? "ok" : "neutral"} icon={<CheckCircle2 size={13} />}>
              {connected} connected
            </Pill>
            {attention > 0 && (
              <Pill tone="warn" icon={<TriangleAlert size={13} />}>
                {attention} need{attention === 1 ? "s" : ""} attention
              </Pill>
            )}
          </>
        }
      />

      <div className="grid gap-5 md:grid-cols-2 2xl:grid-cols-3">
        {data.channels.map((s) => (
          <StoreCard key={s.id} s={s} canManage={canManage} canSync={canSync} />
        ))}

        {(Object.keys(PLATFORMS) as ChannelPlatform[]).map((platform) => {
          const p = PLATFORMS[platform];
          const count = data.channels.filter((c) => c.platform === platform).length;
          return (
            <Tile
              key={platform}
              mark={<ChannelMark size={40} platform={platform} />}
              status={<StatusPill tone="available" />}
              name={count ? `Another ${p.name} store` : p.name}
              kind="Sales channel"
              footer={count ? `${count} store${count === 1 ? "" : "s"} connected` : "Not connected"}
              action={
                canConnect ? (
                  <button type="button" onClick={() => setConnecting(platform)} className="font-medium text-brand hover:underline">
                    Connect
                  </button>
                ) : canManage ? (
                  <Link href="/customers" className="font-medium text-brand hover:underline">
                    Add a customer first
                  </Link>
                ) : (
                  <span className="text-faint">Ask an owner or admin</span>
                )
              }
            >
              Import orders waiting to ship as shipments and send tracking numbers back automatically.
            </Tile>
          );
        })}

        {carriers && (
          <Tile
            mark={
              <Mark>
                <Truck size={18} />
              </Mark>
            }
            status={<StatusPill tone={carriers.attention ? "attention" : carriers.connected ? "connected" : "available"} />}
            name="Carrier accounts"
            kind="UPS, FedEx, USPS and DHL Express"
            footer={`${carriers.connected} account${carriers.connected === 1 ? "" : "s"} connected`}
            action={
              <Link href="/settings/carriers" className="font-medium text-ink hover:text-brand">
                Manage
              </Link>
            }
          >
            Live rates on every shipment and labels billed to your own accounts.
          </Tile>
        )}

        {telematics?.map((c) => (
          <TelematicsTile key={c.provider} c={c} canManage={canManage} onConnect={() => setEld(c.provider as TelematicsProvider)} />
        ))}

        {[
          { name: "Amazon", icon: <ShoppingBag size={18} /> },
          { name: "eBay", icon: <Tag size={18} /> },
        ].map((p) => (
          <Tile
            key={p.name}
            mark={<Mark className="bg-panel-2 text-ink-2">{p.icon}</Mark>}
            status={<StatusPill tone="planned" />}
            name={p.name}
            kind="Sales channel"
            footer="Not available yet"
          >
            Orders would become shipments the same way other store orders do.
          </Tile>
        ))}
      </div>

      {canManage && (
        <Link
          href="/settings/developers"
          className="mt-4 flex items-center gap-4 rounded-3xl bg-panel px-5 py-4 transition-colors hover:bg-panel-2"
        >
          <Mark>
            <Webhook size={18} />
          </Mark>
          <span className="min-w-0 flex-1">
            <span className="block text-[14px] font-medium">API and webhooks</span>
            <span className="block text-[12px] text-muted">API keys for other systems, and events pushed to your own endpoints, signed.</span>
          </span>
          <span className="text-[12px] font-medium text-brand">Manage keys and endpoints →</span>
        </Link>
      )}

      <p className="mt-5 flex items-center gap-1.5 text-[12px] text-muted">
        <Lock size={13} className="text-ok" /> Keys and tokens are checked with the provider before saving and stored encrypted. Stores are checked
        for new orders every few minutes and GPS / ELD readings every two minutes; use Sync now to check right away.
      </p>

      {eld && <TelematicsDialog provider={eld} onClose={() => setEld(null)} />}
      {connecting && <ConnectDialog platform={connecting} customers={customers} scopes={data.shopify_scopes} onClose={() => setConnecting(null)} />}
    </>
  );
}
