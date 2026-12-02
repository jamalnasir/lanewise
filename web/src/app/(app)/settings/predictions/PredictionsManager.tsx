"use client";

import { BrainCircuit, CheckCircle2, CircleSlash, RefreshCw } from "lucide-react";
import { useState, useTransition } from "react";

import { DefRow, SettingsCard, SettingsHeader } from "@/components/settings/ui";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Button, Pill } from "@/components/ui";
import type { PredictionModelT, PredictionModelsT } from "@/lib/api";
import { fmtDateWith } from "@/lib/format";

import { saveLateCostAction, trainAction } from "./actions";

const KIND: Record<string, { title: string; what: string }> = {
  transit: { title: "Delivery time", what: "Hours from pickup to delivery: sets each active shipment's predicted arrival." },
  late: {
    title: "Late deliveries",
    what: "Chance of arriving after the delivery window: sets the at-risk level and each rate quote's on-time chance.",
  },
};

function score(m: PredictionModelT) {
  if (m.kind === "transit")
    return (
      <>
        Typically off by <span className="num font-medium">{String(m.metrics.mae_hours)} h</span>; {String(m.baseline.name)} is off by{" "}
        <span className="num">{String(m.baseline.mae_hours)} h</span>.
      </>
    );
  return (
    <>
      Brier score <span className="num font-medium">{String(m.metrics.brier)}</span> vs <span className="num">{String(m.baseline.brier)}</span> for{" "}
      {String(m.baseline.name)}
      {m.metrics.auc != null && (
        <>
          {" "}
          · tells late from on-time right <span className="num">{Math.round(Number(m.metrics.auc) * 100)}%</span> of the time
        </>
      )}
      . Lower Brier is better.
    </>
  );
}

export function PredictionsManager({ data, canAdmin }: { data: PredictionModelsT; canAdmin: boolean }) {
  const tz = useTimeZone();
  const [pending, start] = useTransition();
  const [cost, setCost] = useState(data.late_cost ?? "");
  const latest = (["transit", "late"] as const).map((k) => ({ kind: k, model: data.models.find((m) => m.kind === k) }));
  const enough = data.history >= data.min_history;
  return (
    <>
      <SettingsHeader
        title="Predictions"
        subtitle="Delivery-time models trained only on your own delivered shipments, retrained every day and used only when they beat a simple baseline."
        badges={
          <Pill tone={enough ? "ok" : "neutral"} icon={<BrainCircuit size={13} />}>
            {data.history} delivered shipments to learn from
          </Pill>
        }
      />
      <div className="space-y-5">
        {!enough && (
          <p className="rounded-3xl bg-panel p-5 text-[13px] text-ink-2">
            Models start learning at {data.min_history} delivered shipments; you have {data.history}. Until then, risk levels and quotes work as
            before.
          </p>
        )}
        <div className="grid gap-5 lg:grid-cols-2">
          {latest.map(({ kind, model }) => (
            <SettingsCard
              key={kind}
              title={KIND[kind]!.title}
              subtitle={KIND[kind]!.what}
              action={
                model ? (
                  model.active ? (
                    <Pill tone="ok" icon={<CheckCircle2 size={13} />}>
                      In use · v{model.version}
                    </Pill>
                  ) : (
                    <Pill tone="neutral" icon={<CircleSlash size={13} />}>
                      Not used · v{model.version}
                    </Pill>
                  )
                ) : (
                  <Pill tone="neutral">Not trained</Pill>
                )
              }
            >
              {model ? (
                <div className="space-y-2 text-[13px] text-ink-2">
                  <p>{score(model)}</p>
                  {model.note && <p className="text-muted">{model.note}</p>}
                  <p className="text-[12px] text-muted">
                    Trained {fmtDateWith(model.trained_at, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} on{" "}
                    {model.samples} shipments, tested on the newest {model.tested_on} it didn&apos;t learn from.
                  </p>
                </div>
              ) : (
                <p className="text-[13px] text-muted">
                  {kind === "late" && data.models.some((m) => m.kind === "transit")
                    ? "Needs at least 10 late and 10 on-time deliveries in your history."
                    : "Trains once there's enough history."}
                </p>
              )}
            </SettingsCard>
          ))}
        </div>

        <SettingsCard title="Comparing carrier quotes" subtitle="How the late-delivery model weighs price against punctuality">
          <DefRow label="Cost of a late delivery">
            {canAdmin ? (
              <form
                className="flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  start(async () => {
                    const r = await saveLateCostAction(cost === "" ? null : String(cost));
                    toast(r.ok ? "Saved" : "Couldn't save", r.ok ? undefined : r.error);
                  });
                }}
              >
                <span className="relative w-32">
                  <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[13px] text-muted">$</span>
                  <input
                    inputMode="decimal"
                    value={cost}
                    onChange={(e) => setCost(e.target.value.replace(/[^\d.]/g, ""))}
                    placeholder="Not set"
                    aria-label="Cost of a late delivery in US dollars"
                    className="h-9 w-full rounded-lg border border-line bg-white pr-2 pl-6 text-[13px] outline-none focus:border-brand"
                  />
                </span>
                <Button size="sm" type="submit" disabled={pending}>
                  Save
                </Button>
              </form>
            ) : (
              <span>{data.late_cost ? `$${data.late_cost}` : "Not set"}</span>
            )}
          </DefRow>
          <p className="mt-3 text-[12.5px] text-muted">
            Refunds, penalties and goodwill a late delivery costs you. Set, quotes are compared by price plus chance of lateness × this, and the
            lowest is marked Best value. Unset, quotes just show their on-time chance. Carriers you have no history with get no prediction.
          </p>
        </SettingsCard>

        {canAdmin && (
          <div className="flex items-center justify-between rounded-3xl bg-panel px-5 py-4">
            <p className="text-[13px] text-ink-2">Models retrain every day. Train now after importing history or a busy week.</p>
            <Button
              variant="primary"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await trainAction();
                  if (!r.ok) return toast("Couldn't train", r.error);
                  const used = r.data.trained.filter((m) => m.active).length;
                  toast(
                    r.data.trained.length
                      ? `Trained ${r.data.trained.length} model${r.data.trained.length === 1 ? "" : "s"}, ${used} in use`
                      : "Not enough history yet",
                    r.data.note || (r.data.shipments_scored ? `${r.data.shipments_scored} active shipments updated` : undefined),
                  );
                })
              }
            >
              <RefreshCw size={15} className={pending ? "animate-spin" : ""} /> {pending ? "Training…" : "Train now"}
            </Button>
          </div>
        )}
      </div>
    </>
  );
}
