"use client";

import clsx from "clsx";
import { ArrowUpRight, Bell, CreditCard, Lock, Plus } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { Dialog } from "@/components/fleet/DriverForm";
import { inputClass } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";
import type { Wallet } from "@/lib/api";
import { fmtUsd } from "@/lib/format";

import { addCreditAction, confirmCreditAction, saveCreditAlertAction } from "../actions";

const PRESETS = [25, 50, 100, 250];

const usd = fmtUsd;

/** "Add credit": pick an amount, then pay on Stripe's own page. */
export function AddCredit({ wallet, className }: { wallet: Wallet; className?: string }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("50");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const min = Number(wallet.min_top_up);
  const max = Number(wallet.max_top_up);
  const n = Number(amount);
  const valid = Number.isFinite(n) && n >= min && n <= max && /^\d+(\.\d{1,2})?$/.test(amount);
  const fee = Number(wallet.label_fee);

  const pay = () =>
    start(async () => {
      setError(null);
      const r = await addCreditAction(n.toFixed(2));
      if (!r.ok) return setError(r.error);
      window.location.assign(r.url);
    });

  return (
    <>
      <button
        type="button"
        disabled={!wallet.can_add_credit}
        onClick={() => setOpen(true)}
        title={wallet.can_add_credit ? undefined : "Stripe keys aren't set on the server yet"}
        className={clsx(
          "flex h-10 items-center justify-center gap-2 rounded-full bg-lime px-4 text-[13px] font-medium text-ink hover:brightness-95 disabled:opacity-50",
          className,
        )}
      >
        <Plus size={16} /> Add credit
      </button>
      {open && (
        <Dialog title="Add Lanewise credit" onClose={() => setOpen(false)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (valid) pay();
            }}
          >
            <p className="-mt-2 mb-5 text-[13px] text-muted">
              Credit pays the Lanewise fee of {usd(fee)} on each label. Postage is still billed by each carrier to your own carrier
              account.
            </p>
            <div className="grid grid-cols-4 gap-2" role="radiogroup" aria-label="Amount">
              {PRESETS.map((p) => (
                <button
                  key={p}
                  type="button"
                  role="radio"
                  aria-checked={n === p}
                  onClick={() => setAmount(String(p))}
                  className={clsx(
                    "h-12 rounded-xl border text-[15px] font-medium transition",
                    n === p ? "border-ink bg-ink text-white" : "border-line-strong bg-white hover:bg-panel",
                  )}
                >
                  {usd(p, false)}
                </button>
              ))}
            </div>
            <label className="mt-4 block">
              <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">Or another amount</span>
              <div className="relative">
                <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-[14px] text-muted">$</span>
                <input
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
                  aria-invalid={amount !== "" && !valid}
                  aria-label="Amount in US dollars"
                  className={clsx(inputClass, "pl-7")}
                />
              </div>
              <span className="mt-1.5 block text-[12px] text-muted">
                {usd(min, false)} to {usd(max, false)} at a time
                {valid && fee > 0 && <> · covers {Math.floor(n / fee).toLocaleString("en-US")} labels</>}
              </span>
            </label>

            <div className="mt-5 flex items-start gap-3 rounded-2xl bg-panel p-4 text-[12.5px] text-ink-2">
              <Lock size={15} className="mt-0.5 shrink-0 text-brand" />
              <p>
                You&apos;ll pay on Stripe&apos;s secure page; Lanewise never sees your card. Stripe emails a receipt, and the credit appears
                here as soon as the payment goes through.
                {wallet.test_mode && <strong className="mt-1 block font-medium">Test mode: no real card is charged.</strong>}
              </p>
            </div>

            {error && <p className="mt-4 text-[13px] text-bad">{error}</p>}
            <div className="mt-6 flex justify-end gap-2">
              <Button type="button" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={!valid || pending}>
                <CreditCard size={16} /> {pending ? "Opening Stripe…" : `Pay ${valid ? usd(n) : ""}`}
                <ArrowUpRight size={14} />
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}

/** On return from Stripe (?credit=cs_… or ?credit=cancelled): add the credit and tidy the URL. */
export function CreditReturn() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const done = useRef(false);
  const credit = params.get("credit");

  useEffect(() => {
    if (!credit || done.current) return;
    done.current = true;
    if (credit === "cancelled") {
      toast("No payment made", "You left Stripe before paying, so no credit was added.");
      router.replace(path);
      return;
    }
    if (!/^cs_[A-Za-z0-9_]+$/.test(credit)) {
      router.replace(path);
      return;
    }
    void confirmCreditAction(credit).then((r) => {
      if (!r.ok) toast("Couldn't check the payment", r.error);
      else if (r.status === "added") toast(`${usd(r.amount ?? 0)} credit added`, "Thanks, Stripe will email the receipt.");
      else if (r.status === "pending") toast("Payment is processing", "The credit appears here once Stripe confirms it.");
      router.replace(path);
      router.refresh();
    });
  }, [credit, path, router]);
  return null;
}

/** "Email admins when credit drops below …" */
export function CreditAlert({ value }: { value: string }) {
  const [v, setV] = useState(Number(value).toFixed(0));
  const [pending, start] = useTransition();
  const dirty = Number(v) !== Number(value);
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await saveCreditAlertAction(Number(v || 0).toFixed(2));
          toast(r.ok ? (r.message ?? "Saved") : "Couldn't save", r.ok ? undefined : r.error);
        });
      }}
    >
      <Bell size={15} className="shrink-0 text-brand" />
      <span className="text-[13px] text-ink-2">Email owners and admins below</span>
      <div className="relative w-[96px]">
        <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[13px] text-muted">$</span>
        <input
          inputMode="decimal"
          value={v}
          onChange={(e) => setV(e.target.value.replace(/[^\d]/g, "").slice(0, 6))}
          aria-label="Low-credit alert in US dollars"
          className="h-9 w-full rounded-lg border border-line bg-white pr-2 pl-6 text-[13px] outline-none focus:border-brand focus:ring-4 focus:ring-brand-100"
        />
      </div>
      {dirty && (
        <Button type="submit" size="sm" variant="primary" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
      )}
    </form>
  );
}
