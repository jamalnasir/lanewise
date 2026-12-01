"use client";

import clsx from "clsx";
import { CheckCircle2, ExternalLink, Lock, Plug, RefreshCcw, ShoppingBag, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, useTransition, type FormEvent, type ReactNode } from "react";

import { inputClass, Notice, PasswordInput } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Button } from "@/components/ui";
import type { ShopifyStore, ShopifyStores } from "@/lib/api";
import { timeAgo } from "@/lib/format";

import { connectShopifyAction, disconnectShopifyAction, syncShopifyAction } from "./actions";

type CustomerOption = { id: string; name: string };

export function ChannelMark({ size = 44 }: { size?: number }) {
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-xl bg-[#e3f1df] text-[#3d7a2c]"
      style={{ width: size, height: size }}
      aria-hidden
    >
      <ShoppingBag size={Math.round(size * 0.5)} strokeWidth={2} />
    </span>
  );
}

function field(label: string, input: ReactNode, hint?: ReactNode) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">{label}</span>
      {input}
      {hint && <span className="mt-1 block text-[12.5px] text-muted">{hint}</span>}
    </label>
  );
}

function ConnectDialog({
  customers,
  scopes,
  onClose,
}: {
  customers: CustomerOption[];
  scopes: string[];
  onClose: () => void;
}) {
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
      const r = await connectShopifyAction({
        shop_domain: get("shop_domain"),
        client_id: get("client_id"),
        client_secret: get("client_secret"),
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
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal aria-labelledby="shopify-title">
      <button className="absolute inset-0 bg-ink/20 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      <form
        onSubmit={submit}
        className="relative max-h-[calc(100dvh-2rem)] w-full max-w-[600px] space-y-4 overflow-y-auto rounded-[28px] bg-white p-7 shadow-pop"
      >
        <div className="flex items-start gap-4">
          <ChannelMark />
          <div className="flex-1">
            <h2 id="shopify-title" className="text-[22px] font-medium tracking-[-0.02em]">
              Connect a Shopify store
            </h2>
            <p className="text-[14px] text-muted">Import unfulfilled orders and send tracking numbers back.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-2 hover:bg-panel" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <ol className="list-decimal space-y-1 rounded-2xl bg-panel py-3 pr-4 pl-9 text-[13.5px] text-ink-2">
          <li>
            In the{" "}
            <a
              href="https://dev.shopify.com/dashboard"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 font-medium text-brand hover:underline"
            >
              Shopify Dev Dashboard <ExternalLink size={12} />
            </a>{" "}
            of the organization that owns the store, create an app.
          </li>
          <li>
            Give it the scopes <span className="font-mono text-[12.5px]">{scopes.join(", ")}</span>.
          </li>
          <li>Install it on your store, then copy its client ID and secret here.</li>
        </ol>

        {error && <Notice tone="bad">{error}</Notice>}

        <div className="grid grid-cols-2 gap-4">
          <div className="col-span-2">
            {field(
              "Store address",
              <input
                name="shop_domain"
                required
                placeholder="your-store.myshopify.com"
                autoComplete="off"
                spellCheck={false}
                className={`${inputClass} font-mono`}
              />,
              "The myshopify.com address, shown in Shopify under Settings › Domains",
            )}
          </div>
          {field("Client ID", <input name="client_id" required autoComplete="off" spellCheck={false} className={`${inputClass} font-mono`} />)}
          {field("Client secret", <PasswordInput name="client_secret" required autoComplete="off" className="font-mono" />)}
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
          <legend className="mb-2 text-[14.5px] font-medium">Ship from</legend>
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

        <label className="flex items-center gap-2.5 text-[14px]">
          <input type="checkbox" name="notify_customer" defaultChecked className="h-4 w-4 accent-[var(--color-brand)]" />
          Let Shopify email buyers their tracking number
        </label>

        <p className="flex items-start gap-2 rounded-xl bg-panel px-3.5 py-2.5 text-[13px] text-ink-2">
          <Lock size={15} className="mt-0.5 shrink-0 text-ok" />
          Lanewise checks these keys with Shopify before saving, stores them encrypted in your company&apos;s database,
          and never shows the secret again.
        </p>

        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={pending || customers.length === 0}>
            <Plug size={16} /> {pending ? "Checking with Shopify…" : "Connect"}
          </Button>
        </div>
      </form>
    </div>
  );
}

function StoreRow({ s, canManage, canSync }: { s: ShopifyStore; canManage: boolean; canSync: boolean }) {
  const tz = useTimeZone();
  const [pending, start] = useTransition();
  const run = (fn: () => ReturnType<typeof syncShopifyAction>) =>
    start(async () => {
      const r = await fn();
      toast(r.ok ? r.message : "Couldn't do that", r.ok ? undefined : r.error);
    });
  const from = s.ship_from;
  return (
    <li className={clsx("flex items-center gap-4 rounded-2xl bg-white p-4 shadow-card", pending && "opacity-60")}>
      <ChannelMark />
      <div className="min-w-0 flex-1 leading-tight">
        <p className="text-[15.5px] font-medium">
          {s.name} <span className="font-mono text-[13px] font-normal text-muted">{s.shop_domain}</span>
        </p>
        <p className="mt-1 truncate text-[13px] text-muted">
          For {s.customer_name} · ships from {from.city}, {from.region} {from.country} ·{" "}
          <Link href="/orders" className="font-medium text-brand hover:underline">
            {s.open_orders} open order{s.open_orders === 1 ? "" : "s"}
          </Link>
        </p>
        {s.last_error ? (
          <p className="mt-1 flex items-center gap-1.5 text-[13px] text-bad">
            <TriangleAlert size={14} className="shrink-0" /> {s.last_error}
          </p>
        ) : (
          <p className="mt-1 flex items-center gap-1.5 text-[13px] text-ok">
            <CheckCircle2 size={14} /> Connected · synced {timeAgo(s.last_synced_at, tz).toLowerCase()}
          </p>
        )}
      </div>
      <div className="flex gap-2">
        {canSync && (
          <Button size="sm" disabled={pending} onClick={() => run(() => syncShopifyAction(s.id))}>
            <RefreshCcw size={14} /> Sync now
          </Button>
        )}
        {canManage && (
          <Button
            size="sm"
            variant="ghost"
            className="text-bad hover:bg-bad-bg"
            disabled={pending}
            onClick={() => {
              if (confirm(`Disconnect ${s.name}? Imported orders and shipments stay; no new orders come in.`)) {
                run(() => disconnectShopifyAction(s.id));
              }
            }}
          >
            Disconnect
          </Button>
        )}
      </div>
    </li>
  );
}

export function IntegrationsManager({
  data,
  customers,
  canManage,
  canSync,
}: {
  data: ShopifyStores;
  customers: CustomerOption[];
  canManage: boolean;
  canSync: boolean;
}) {
  const [connecting, setConnecting] = useState(false);
  return (
    <>
      <div className="mb-5 flex items-start justify-between gap-6">
        <div>
          <h2 className="text-[20px] font-medium tracking-[-0.01em]">Integrations</h2>
          <p className="text-[14px] text-muted">
            Sales channels whose orders become shipments. Buying the label sends the tracking number back to the store.
          </p>
        </div>
        {canManage && data.stores.length > 0 && (
          <Button variant="primary" className="shrink-0" onClick={() => setConnecting(true)}>
            <Plug size={17} /> Connect store
          </Button>
        )}
      </div>

      <ul className="space-y-3">
        {data.stores.map((s) => (
          <StoreRow key={s.id} s={s} canManage={canManage} canSync={canSync} />
        ))}
      </ul>

      {data.stores.length === 0 && (
        <div className="flex flex-col items-center rounded-3xl bg-panel px-8 py-14 text-center">
          <ChannelMark size={56} />
          <p className="mt-4 text-[17px] font-medium">No stores connected</p>
          <p className="mt-1 max-w-md text-[14px] text-muted">
            Connect a Shopify store to import its unfulfilled orders, turn them into shipments, and send tracking numbers
            back automatically.
          </p>
          {canManage ? (
            customers.length > 0 ? (
              <Button variant="primary" className="mt-6" onClick={() => setConnecting(true)}>
                <Plug size={17} /> Connect Shopify
              </Button>
            ) : (
              <p className="mt-4 text-[13px] text-muted">
                Add a <Link href="/customers" className="font-medium text-brand hover:underline">customer</Link> first:
                store orders are booked for one.
              </p>
            )
          ) : (
            <p className="mt-4 text-[13px] text-muted">Ask an owner or admin to connect one.</p>
          )}
        </div>
      )}

      <p className="mt-5 text-[13px] text-muted">
        More channels (WooCommerce, Amazon, eBay) are planned. Stores are checked for new orders every few minutes; use
        Sync now to check right away.
      </p>

      {connecting && <ConnectDialog customers={customers} scopes={data.required_scopes} onClose={() => setConnecting(false)} />}
    </>
  );
}
